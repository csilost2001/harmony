#!/usr/bin/env node
// scripts/verify/ 内 script の自動テスト。
// #1346 case A で導入された regression-trace-check.mjs の parse / 照合 /
// flake 判定ロジックを fixture と stub で検証する。
//
// Usage: node scripts/verify/test.mjs
// Exit code: 0 = pass, 1 = fail

import { readFileSync, mkdtempSync, writeFileSync, mkdirSync, existsSync, cpSync, rmSync, utimesSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { countOutlineNone } from "./no-new-outline-none.mjs";
import { scanText } from "./no-secrets.mjs";
import { forbiddenEntries, measure as measureHygiene } from "./hygiene.mjs";
import { licenseOk, latestLts } from "../dev/deps-report.mjs";
import { parseSlowArgs, summarizeReport, topSlowest, formatTables, buildSummary } from "./test-slow.mjs";
import {
  parseArgs,
  describeCommit,
  extractFailedTests,
  findTracingIssues,
  sanitizeSpecName,
  checkIsolationEvidence,
  runIsolationLoop,
  isStrictModeViolation,
  checkIssueState,
  evaluate,
  runSummary,
  skipProblem,
  firstErrorLine,
  collectFailureTraces,
  preserveFailureTraces,
  pruneTraceRuns,
  KEEP_TRACE_RUNS,
} from "./regression-trace-check.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const FIXTURES = join(__dirname, "fixtures");

let pass = 0;
let fail = 0;

function assert(name, cond, detail = "") {
  if (cond) {
    console.log(`  ✓ ${name}`);
    pass++;
  } else {
    console.log(`  ✗ ${name}${detail ? `: ${detail}` : ""}`);
    fail++;
  }
}

async function group(title, fn) {
  console.log(`\n• ${title}`);
  // 同期の試験は、その場で最後まで動く。非同期の試験は、呼び出し側が await する。例外は失敗として数える
  try { await fn(); } catch (e) { fail++; console.log(`  ✗ (群の途中で例外) ${e && e.stack ? e.stack.split("\n").slice(0, 3).join(" / ") : e}`); }
}

// ─────────────────────────────────────────────────────────────
// 動いていない実行の検出 (skip が多すぎる・1 件も通っていない)
// ─────────────────────────────────────────────────────────────
await group("runSummary / skipProblem", async () => {
  const sum = (expected, skipped, unexpected = 0, flaky = 0) => runSummary({ stats: { expected, skipped, unexpected, flaky } });
  assert("内訳: 通過は expected + flaky", JSON.stringify(sum(10, 2, 1, 3)) === JSON.stringify({ passed: 13, skipped: 2, failed: 1, total: 16 }));
  assert("stats の無い報告は null (判定しない)", runSummary({ suites: [] }) === null && skipProblem(null) === null);
  assert("ふつうの実行 (skip が少ない) は問題なし", skipProblem(sum(300, 20)) === null);
  assert("全部 skip は問題 (backend が起動していない)", /1 件も通っていません \(158 件すべて skip\)/.test(skipProblem(sum(0, 158)) ?? ""));
  assert("1 件も無い実行は問題", /1 件も実行されていません/.test(skipProblem(sum(0, 0)) ?? ""));
  assert("skip が 3 割を超えると問題", /skip が多すぎます \(40 \/ 100 件。上限 30%\)/.test(skipProblem(sum(60, 40)) ?? ""));
  assert("ちょうど 3 割は問題なし", skipProblem(sum(70, 30)) === null);
  assert("上限は引数で変えられる", skipProblem(sum(60, 40), 0.5) === null && skipProblem(sum(95, 5), 0.01) !== null);
  assert("失敗だけの実行は、skip の問題ではない (失敗の判定に任せる)", skipProblem(sum(0, 0, 5)) === null);
  {
    const fake = (dirty) => (args) => (args[0] === "log" ? "abc1234 件名\n" : dirty ? " M a.ts\n" : "");
    assert("describeCommit: コミットを出す", describeCommit(fake(false)) === "照合するコミット: abc1234 件名");
    assert("describeCommit: コミットしていない変更を示す", describeCommit(fake(true)) === "照合するコミット: abc1234 件名 (コミットしていない変更あり)");
    assert("describeCommit: git が使えなくても止まらない", describeCommit(() => { throw new Error("x"); }).includes("読めませんでした"));
  }
  assert("--max-skipped-ratio を読む", parseArgs(["r.json", "--max-skipped-ratio", "0.5"]).maxSkippedRatio === 0.5);
  assert("--save-report を読む (リポジトリの根からの場所にする)", parseArgs(["--auto-run", "--save-report", ".tmp/logs/r.json"]).saveReportPath?.endsWith("/.tmp/logs/r.json") === true);
  { let threw = false; try { parseArgs(["--auto-run", "--save-report"]); } catch { threw = true; } assert("--save-report は場所が要る", threw); }
  let threw = false;
  try { parseArgs(["r.json", "--max-skipped-ratio", "2"]); } catch { threw = true; }
  assert("範囲の外の --max-skipped-ratio は断る", threw);
  assert("--keep-workspaces を読む", parseArgs(["r.json", "--keep-workspaces"]).keepWorkspaces === true);
  const { portInUse } = await import("./regression-trace-check.mjs");
  assert("portInUse: 誰も待ち受けていないポートは false (自動の掃除をしてよい)", portInUse(59997) === false);
  const net = await import("node:net");
  const srv = net.createServer(); await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  assert("portInUse: 待ち受けているポートは true (ほかの E2E が使っているかもしれないので、掃除しない)", portInUse(srv.address().port) === true);
  await new Promise((r) => srv.close(r));
});

// ─────────────────────────────────────────────────────────────
// 失敗した試験の trace を残す (#1698)
// ─────────────────────────────────────────────────────────────
await group("collectFailureTraces / preserveFailureTraces", async () => {
  const report = {
    suites: [{
      suites: [{
        specs: [
          { file: "e2e/list-ops.spec.ts", line: 72, title: "並べ替え", ok: false, tests: [{ results: [
            { status: "failed", attachments: [{ name: "screenshot", path: "/x/a.png" }, { name: "trace", path: "/x/trace-a.zip" }] },
          ] }] },
          { file: "e2e/ok.spec.ts", line: 3, title: "通る", ok: true, tests: [{ results: [{ status: "passed", attachments: [{ name: "trace", path: "/x/ok.zip" }] }] }] },
          { file: "e2e/slow.spec.ts", line: 9, title: "時間切れ", ok: false, tests: [{ results: [{ status: "timedOut", attachments: [{ name: "trace", path: "/x/trace-b.zip" }] }] }] },
        ],
      }],
    }],
  };
  const got = collectFailureTraces(report);
  assert("失敗・時間切れの試験の trace だけを集める", JSON.stringify(got.map((t) => t.path)) === JSON.stringify(["/x/trace-a.zip", "/x/trace-b.zip"]));
  assert("trace の無い報告・壊れた報告は空", collectFailureTraces({ suites: [] }).length === 0 && collectFailureTraces(null).length === 0);
  const dest = mkdtempSync(join(tmpdir(), "reg-traces-"));
  const copied = [];
  const saved = preserveFailureTraces(report, join(dest, "run"), (from, to) => {
    if (from === "/x/trace-b.zip") throw new Error("ENOENT");
    copied.push([from, to]);
  });
  assert("写せたものだけを返す (写せないものは飛ばす)", saved.length === 1 && saved[0].file === "e2e/list-ops.spec.ts" && saved[0].line === 72);
  assert("写し先は spec と行の名前", copied.length === 1 && copied[0][1] === join(dest, "run", "e2e_list-ops.spec.ts_72-1.zip"));
  assert("失敗が無ければ、写し先のフォルダも作らない", preserveFailureTraces({ suites: [] }, join(dest, "none")).length === 0 && !existsSync(join(dest, "none")));
  rmSync(dest, { recursive: true, force: true });
  {
    const names = ["2026-12-10T01-00-00-000Z", "2026-12-12T03-00-00-000Z", "2026-12-11T09-00-00-000Z", "2026-12-12T01-00-00-000Z", "2026-12-09T00-00-00-000Z", "2026-12-12T02-00-00-000Z", "2026-12-08T00-00-00-000Z"];
    const removed = [];
    const old = pruneTraceRuns("/r", 5, { list: () => [...names], remove: (d) => removed.push(d) });
    assert("pruneTraceRuns: 新しい 5 回分を残し、古いものから消す", JSON.stringify(old) === JSON.stringify(["2026-12-09T00-00-00-000Z", "2026-12-08T00-00-00-000Z"]) && removed.length === 2 && removed[0] === join("/r", "2026-12-09T00-00-00-000Z"));
    assert("pruneTraceRuns: 残す数より少なければ何も消さない", pruneTraceRuns("/r", 5, { list: () => names.slice(0, 3), remove: () => { throw new Error("消してはいけない"); } }).length === 0);
    assert("pruneTraceRuns: 既定は KEEP_TRACE_RUNS (5) 回分", KEEP_TRACE_RUNS === 5);
    const real = mkdtempSync(join(tmpdir(), "reg-prune-"));
    for (const n of names) mkdirSync(join(real, n));
    pruneTraceRuns(real, 2);
    assert("pruneTraceRuns: 本物のフォルダでも新しい 2 回分だけ残る", existsSync(join(real, "2026-12-12T03-00-00-000Z")) && existsSync(join(real, "2026-12-12T02-00-00-000Z")) && !existsSync(join(real, "2026-12-12T01-00-00-000Z")));
    assert("pruneTraceRuns: フォルダが無くても止まらない", pruneTraceRuns(join(real, "none")).length === 0);
    rmSync(real, { recursive: true, force: true });
  }
});

// ─────────────────────────────────────────────────────────────
// Dockerfile の簡易検査
// ─────────────────────────────────────────────────────────────
await group("dockerfile-check", async () => {
  const { checkDockerfile, parseDockerfile, isIgnored } = await import("./dockerfile-check.mjs");
  const GOOD = ["FROM node:26-alpine AS build", "RUN npm ci \\", "  && npm run build", "FROM node:26-alpine AS runtime", "COPY --from=build /app/dist ./dist", "COPY scripts/hc.mjs ./hc.mjs", "HEALTHCHECK CMD [\"node\", \"hc.mjs\"]", "USER node", "CMD [\"node\", \"dist/index.js\"]"].join("\n");
  assert("行の継続をつなげて、命令に分ける", parseDockerfile(GOOD).filter((x) => x.op === "RUN")[0].args.includes("npm ci") && parseDockerfile(GOOD).filter((x) => x.op === "RUN")[0].args.includes("npm run build"));
  assert("正しい Dockerfile は 0 件", checkDockerfile(GOOD, { engineNodeMajor: 26 }).length === 0);
  const has = (text, opts, word) => checkDockerfile(text, opts).some((p) => p.includes(word));
  assert("USER が無い (root のまま) を見つける", has(GOOD.replace("USER node\n", ""), { engineNodeMajor: 26 }, "root のまま"));
  assert("USER root も、root のまま", has(GOOD.replace("USER node", "USER root"), { engineNodeMajor: 26 }, "root のまま"));
  assert("build の段の USER は、実行の段の代わりにならない", has(GOOD.replace("RUN npm ci", "USER node\nRUN npm ci").replace("HEALTHCHECK CMD [\"node\", \"hc.mjs\"]\nUSER node\n", "HEALTHCHECK CMD [\"node\", \"hc.mjs\"]\n"), { engineNodeMajor: 26 }, "root のまま"));
  assert("HEALTHCHECK が無い・NONE を見つける", has(GOOD.replace(/HEALTHCHECK.*\n/, ""), {}, "HEALTHCHECK がありません") && has(GOOD.replace(/HEALTHCHECK.*\n/, "HEALTHCHECK NONE\n"), {}, "HEALTHCHECK がありません"));
  assert("Node の版が engines と違う・latest・タグなしを見つける", has(GOOD, { engineNodeMajor: 28 }, "engines (>=28)") && has(GOOD.replace("FROM node:26-alpine AS runtime", "FROM node:latest AS runtime"), {}, "版の決まったタグ") && has(GOOD.replace("FROM node:26-alpine AS runtime", "FROM node AS runtime"), {}, "版の決まったタグ"));
  assert("前の段の名前と scratch は、image として検査しない", checkDockerfile("FROM scratch AS notes\nFROM node:26-alpine AS build\nFROM build AS runtime\nHEALTHCHECK CMD true\nUSER node\nCMD true", { engineNodeMajor: 26 }).length === 0);
  assert("COPY の元が無い・.dockerignore で除かれている、を見つける (--from は見ない)", has(GOOD, { exists: () => false }, "COPY scripts/hc.mjs: リポジトリにありません") && has(GOOD, { ignoreText: "scripts\n" }, ".dockerignore で除かれています") && !has(GOOD, { ignoreText: "scripts\n!scripts/hc.mjs\n" }, ".dockerignore"));
  assert("isIgnored: フォルダ・どの階層でも・戻す", isIgnored("docs/spec", "docs\n") && !isIgnored("docs/spec", "docs\n!docs/spec\n") && isIgnored("a/b/node_modules/x", "**/node_modules\n") && !isIgnored("schemas", "docs\n"));
  assert("URL からの ADD・秘密らしい ENV を見つける", has(GOOD + "\nADD https://example.com/x.tgz /x", {}, "URL から取り込まない") && has(GOOD + "\nENV HARMONY_AUTH_TOKEN=abcdefghijklmnop", {}, "秘密らしい値") && !has(GOOD + "\nENV NODE_ENV=production", {}, "秘密らしい値"));
  assert("USER root:root・0:0 も root のまま", has(GOOD.replace("USER node", "USER root:root"), { engineNodeMajor: 26 }, "root のまま") && has(GOOD.replace("USER node", "USER 0:0"), { engineNodeMajor: 26 }, "root のまま") && !has(GOOD.replace("USER node", "USER node:node"), { engineNodeMajor: 26 }, "root のまま"));
  assert("engines より新しい土台は通す (>= の意味)。古い土台は見つける", !has(GOOD, { engineNodeMajor: 24 }, "engines") && has(GOOD, { engineNodeMajor: 28 }, "engines"));
  assert("JSON の形の COPY を読む", checkDockerfile(GOOD.replace("COPY scripts/hc.mjs ./hc.mjs", 'COPY ["scripts/hc.mjs", "./hc.mjs"]'), { exists: (p) => p === "scripts/hc.mjs" }).length === 0);
  assert("古い書き方の ENV (空白区切り) の秘密も見つける", has(GOOD + "\nENV API_KEY abcdefghijklmnop", {}, "秘密らしい値"));
  assert("行の継続の途中のコメント行は読み飛ばす", parseDockerfile("RUN a \\\n  # 途中のコメント\n  && b").length === 1 && !parseDockerfile("RUN a \\\n  # 途中のコメント\n  && b")[0].args.includes("#"));
  const real = spawnSync(process.execPath, [join(__dirname, "dockerfile-check.mjs")], { encoding: "utf8" });
  assert("このリポジトリの Dockerfile は通る", real.status === 0, real.stderr);
});

// ─────────────────────────────────────────────────────────────
// .tmp の掃除
// ─────────────────────────────────────────────────────────────
await group("clean-tmp", async () => {
  const { planClean, applyClean, human, REGENERABLE, KEEP } = await import("../dev/clean-tmp.mjs");
  const tmp = mkdtempSync(join(tmpdir(), "clean-tmp-"));
  for (const d of ["e2e-workspaces/w1/harmony", "coverage", "html-qa/topic", "review-cache", "screenshots", "unknown-dir"]) mkdirSync(join(tmp, d), { recursive: true });
  writeFileSync(join(tmp, "e2e-workspaces/w1/harmony/a.json"), "x".repeat(2048));
  writeFileSync(join(tmp, "html-qa/topic/v1.answer.json"), "{}");
  writeFileSync(join(tmp, "perf"), "ファイル (フォルダではない)");
  const plan = planClean(tmp);
  assert("消すのは、作り直せるフォルダだけ (あるものだけ・ファイルは対象外)", plan.map((t) => t.name).sort().join() === "coverage,e2e-workspaces");
  assert("大きさを数える", plan.find((t) => t.name === "e2e-workspaces").bytes === 2048 && human(2048) === "2 KB" && human(3 * 1024 ** 3) === "3.0 GB");
  assert("--screenshots で、スクリーンショットも対象に", planClean(tmp, { screenshots: true }).some((t) => t.name === "screenshots"));
  assert("人の作業の跡は、消す一覧に無い", KEEP.every((k) => !(k in REGENERABLE)));
  applyClean(plan);
  assert("消したあと: 作り直せるものは無くなり、html-qa・レビューの出力・知らない名前は残る", !existsSync(join(tmp, "e2e-workspaces")) && !existsSync(join(tmp, "coverage")) && existsSync(join(tmp, "html-qa/topic/v1.answer.json")) && existsSync(join(tmp, "review-cache")) && existsSync(join(tmp, "unknown-dir")) && existsSync(join(tmp, "screenshots")));
  assert(".tmp が無くても落ちない", planClean(join(tmp, "no-such")).length === 0);
  rmSync(tmp, { recursive: true, force: true });
});

// ─────────────────────────────────────────────────────────────
// tz-check (複数のタイムゾーンで単体試験)
// ─────────────────────────────────────────────────────────────
await group("tz-check", async () => {
  const tz = await import("./tz-check.mjs");
  assert("既定は 4 つ (UTC・日本・夏時間のある地域・日付が最も先の地域)", tz.DEFAULT_ZONES.length === 4 && tz.DEFAULT_ZONES.includes("UTC") && tz.DEFAULT_ZONES.includes("Asia/Tokyo"));
  const o = tz.parseArgs(["--tz", "UTC, Asia/Tokyo", "--only", "backend"]);
  assert("--tz と --only を読む", o.zones.join() === "UTC,Asia/Tokyo" && o.only === "backend");
  let threw = 0;
  for (const bad of [["--only", "shared"], ["--tz", ""], ["--x"]]) { try { tz.parseArgs(bad); } catch { threw++; } }
  assert("誤った引数は断る", threw === 3);
  const s = tz.summarize(" FAIL  src/a.test.ts > 期限の判定\n      Tests  1 failed | 10 passed (11)\n");
  assert("件数の行と失敗した試験を取り出す", s.tests === "Tests  1 failed | 10 passed (11)" && s.failed.length === 1 && s.failed[0].includes("期限の判定"));
});

// ─────────────────────────────────────────────────────────────
// parseArgs
// ─────────────────────────────────────────────────────────────
group("parseArgs", () => {
  const opt = parseArgs(["results.json", "--flake", "e2e/a.spec.ts", "--flake", "e2e/b.spec.ts", "--verbose"]);
  assert("resultsPath captured", opt.resultsPath === "results.json");
  assert("flakeSpecs collected", opt.flakeSpecs.length === 2 && opt.flakeSpecs[1] === "e2e/b.spec.ts");
  assert("verbose flag", opt.verbose === true);
  assert("default useGh = true", opt.useGh === true);
  assert("default autoRun = false", opt.autoRun === false);

  const opt2 = parseArgs(["--auto-run", "--no-gh", "--json", "--traced", "e2e/x.spec.ts:1234"]);
  assert("autoRun without positional", opt2.autoRun === true && opt2.resultsPath === null);
  assert("--no-gh flips useGh", opt2.useGh === false);
  assert("--json flag", opt2.jsonOutput === true);
  assert(
    "--traced collected as TracedRef",
    opt2.tracedSpecs[0]?.spec === "e2e/x.spec.ts" && opt2.tracedSpecs[0]?.issueNumber === 1234,
  );

  let threw = false;
  try { parseArgs(["--flake"]); } catch (e) { threw = e.message.includes("requires a spec path"); }
  assert("--flake without value throws", threw);

  let threw2 = false;
  try { parseArgs(["--unknown-flag"]); } catch (e) { threw2 = e.message.includes("Unknown option"); }
  assert("unknown option throws", threw2);

  // --traced format requirements
  let threwT1 = false;
  try { parseArgs(["dummy", "--traced", "e2e/foo.spec.ts"]); }
  catch (e) { threwT1 = e.message.includes("<issue#>"); }
  assert("--traced without issue# throws", threwT1);

  let threwT2 = false;
  try { parseArgs(["dummy", "--traced", "e2e/foo.spec.ts:abc"]); }
  catch (e) { threwT2 = e.message.includes("<issue#>"); }
  assert("--traced non-numeric issue throws", threwT2);

  let threwT3 = false;
  try { parseArgs(["dummy", "--traced", "e2e/foo.spec.ts:0"]); }
  catch (e) { threwT3 = e.message.includes("positive safe integer"); }
  assert("--traced zero issue throws", threwT3);

  // unsafe integer rejection (#1346 Codex Round 2 Nit guard)
  let threwT4 = false;
  try { parseArgs(["dummy", "--traced", "e2e/foo.spec.ts:9007199254740993"]); }
  catch (e) { threwT4 = e.message.includes("safe integer"); }
  assert("--traced > MAX_SAFE_INTEGER throws", threwT4);

  // ok-path: large but safe integer
  const optLarge = parseArgs(["dummy", "--traced", "e2e/foo.spec.ts:9007199254740991"]);
  assert(
    "--traced MAX_SAFE_INTEGER accepted",
    optLarge.tracedSpecs[0]?.issueNumber === Number.MAX_SAFE_INTEGER,
  );

  // Windows-style paths: regex takes last `:<digits>` so backslash paths work
  const optWin = parseArgs(["dummy", "--traced", "e2e\\foo.spec.ts:42"]);
  assert(
    "--traced Windows path parsed (last :<digits> wins)",
    optWin.tracedSpecs[0]?.spec === "e2e\\foo.spec.ts" && optWin.tracedSpecs[0]?.issueNumber === 42,
  );
});

// ─────────────────────────────────────────────────────────────
// extractFailedTests
// ─────────────────────────────────────────────────────────────
group("extractFailedTests", () => {
  const allPass = JSON.parse(readFileSync(join(FIXTURES, "playwright-report-all-pass.json"), "utf8"));
  assert("all-pass report → empty array", extractFailedTests(allPass).length === 0);

  const mixed = JSON.parse(readFileSync(join(FIXTURES, "playwright-report-mixed.json"), "utf8"));
  const failed = extractFailedTests(mixed);
  assert("mixed report → 3 failures", failed.length === 3, `got ${failed.length}`);

  const presence = failed.find((f) => f.file === "e2e/presence-list.spec.ts");
  assert("presence-list captured", presence !== undefined);
  assert("presence-list line = 110", presence?.line === 110);
  assert("presence-list status = failed", presence?.status === "failed");
  assert("error message captured", presence?.errorMessage?.includes("strict mode") === true);

  const folder = failed.find((f) => f.file === "e2e/folder-picker.spec.ts");
  assert("folder-picker captured as timedOut", folder?.status === "timedOut");
  assert("folder-picker errors[] handled", folder?.errorMessage?.includes("timeout") === true);

  // Edge: malformed input
  assert("null report → empty", extractFailedTests(null).length === 0);
  assert("undefined report → empty", extractFailedTests(undefined).length === 0);
  assert("missing suites → empty", extractFailedTests({}).length === 0);
});

// ─────────────────────────────────────────────────────────────
// findTracingIssues (gh stub)
// ─────────────────────────────────────────────────────────────
group("findTracingIssues with gh stub", () => {
  const stubResults = JSON.stringify([
    { number: 1342, title: "follow-up for e2e/presence-list.spec.ts:110", body: "details", url: "https://x/1342" },
    { number: 1999, title: "unrelated", body: "", url: "https://x/1999" },
  ]);
  const captured = { args: null };
  const runGh = (cmd, args) => {
    captured.args = args;
    return stubResults;
  };
  const matches = findTracingIssues("e2e/presence-list.spec.ts", 110, runGh);
  assert("gh args contain --state open", captured.args?.includes("open") === true);
  assert("gh search arg = basename", captured.args?.[captured.args.indexOf("--search") + 1] === "presence-list.spec.ts");
  assert("only matching issue returned", matches.length === 1 && matches[0].number === 1342);

  // No match scenario
  const runGhEmpty = () => JSON.stringify([{ number: 999, title: "other", body: "no spec ref", url: "" }]);
  const m2 = findTracingIssues("e2e/foo.spec.ts", 10, runGhEmpty);
  assert("non-matching issue filtered out", m2.length === 0);

  // body match
  const runGhBody = () => JSON.stringify([
    { number: 555, title: "general issue", body: "see e2e/foo.spec.ts for repro", url: "" },
  ]);
  const m3 = findTracingIssues("e2e/foo.spec.ts", 1, runGhBody);
  assert("body containing spec path → match", m3.length === 1 && m3[0].number === 555);

  // 試験の名前が出ているだけ (これから直す作業の、通す試験の一覧) は、失敗の記録ではない
  const only = (title, body) => findTracingIssues("e2e/foo.spec.ts", 45, () => JSON.stringify([{ number: 7, title, body, url: "" }])).length;
  assert("通す試験の一覧に名前があるだけの課題は数えない", only("前の版のための仕組みを外す", "## 通る試験\n- E2E: `e2e/foo.spec.ts` の組\n- 前の形の保存が失敗したときの扱い") === 0);
  assert("名前と同じ行に、落ちることが書いてあれば数える", only("試験の直し", "`e2e/foo.spec.ts` がときどき落ちる") === 1);
  assert("行まで書いてあれば数える。別の行の番号は数えない", only("メモ", "foo.spec.ts:45") === 1 && only("メモ", "foo.spec.ts:450") === 0);
});

// ─────────────────────────────────────────────────────────────
// firstErrorLine (#1627: 照合の出力に失敗の要点を残す)
// ─────────────────────────────────────────────────────────────
group("firstErrorLine", () => {
  assert("null → null", firstErrorLine(null) === null);
  assert("空 → null", firstErrorLine("\n  \n") === null);
  assert(
    "色の符号を除いて最初の行",
    firstErrorLine("\u001b[31mError: expect(locator).toBeVisible() failed\u001b[39m\n\nLocator: x") === "Error: expect(locator).toBeVisible() failed",
  );
  const long = firstErrorLine("x".repeat(300));
  assert("長い行は 200 字で切る", long !== null && long.length === 201 && long.endsWith("…"));
});

// ─────────────────────────────────────────────────────────────
// isStrictModeViolation (#1346 case C 機械化)
// ─────────────────────────────────────────────────────────────
group("isStrictModeViolation", () => {
  assert(
    "canonical Playwright message detected",
    isStrictModeViolation("Error: strict mode violation: locator('.btn') resolved to 3 elements"),
  );
  assert(
    "loose match (just 'strict mode')",
    isStrictModeViolation("got strict mode error from playwright"),
  );
  assert(
    "resolved to N elements fallback",
    isStrictModeViolation("Locator resolved to 2 elements: foo, bar"),
  );
  assert(
    "resolved to 1 element (単数) は strict-mode ではない",
    isStrictModeViolation("locator resolved to 1 element") === false,
  );
  assert(
    "toHaveCount の失敗 (14 × locator resolved to 1 element) は strict-mode ではない (#1576 business-flow.spec.ts:230)",
    isStrictModeViolation(
      [
        "Error: expect(locator).toHaveCount(expected) failed",
        "Locator:  getByTestId('bf-dirty')",
        "Expected: 0",
        "Received: 1",
        "Call log:",
        '  - Expect "toHaveCount" with timeout 5000ms',
        "  - waiting for getByTestId('bf-dirty')",
        "    14 × locator resolved to 1 element",
        '       - unexpected value "1"',
      ].join("\n"),
    ) === false,
  );
  assert("regular timeout not strict-mode", isStrictModeViolation("Test timeout of 30000ms exceeded") === false);
  assert("null / undefined safe", isStrictModeViolation(null) === false && isStrictModeViolation(undefined) === false);
  assert("empty string safe", isStrictModeViolation("") === false);
});

// ─────────────────────────────────────────────────────────────
// checkIssueState (gh issue view stub)
// ─────────────────────────────────────────────────────────────
group("checkIssueState", () => {
  const ghOpen = () => "OPEN\n";
  const ghClosed = () => "CLOSED\n";
  const ghEmpty = () => "";
  const ghThrow = () => { throw new Error("gh: issue not found"); };
  const ghOther = () => "DRAFT\n";

  assert("OPEN state", checkIssueState(1234, ghOpen) === "OPEN");
  assert("CLOSED state", checkIssueState(1234, ghClosed) === "CLOSED");
  assert("empty output → null", checkIssueState(1234, ghEmpty) === null);
  assert("gh throws → null", checkIssueState(1234, ghThrow) === null);
  assert("unknown state → null", checkIssueState(1234, ghOther) === null);

  // Validate args
  let captured;
  const ghCapture = (cmd, args) => { captured = { cmd, args }; return "OPEN"; };
  checkIssueState(1346, ghCapture);
  assert("gh issue view called", captured?.args?.[0] === "issue" && captured?.args?.[1] === "view" && captured?.args?.[2] === "1346");
  assert("gh --jq .state passed", captured?.args?.includes("--jq") && captured?.args?.includes(".state"));
});

// ─────────────────────────────────────────────────────────────
// sanitizeSpecName
// ─────────────────────────────────────────────────────────────
group("sanitizeSpecName", () => {
  assert("slash → underscore", sanitizeSpecName("e2e/foo.spec.ts") === "e2e_foo.spec.ts");
  assert("colon → underscore", sanitizeSpecName("foo:bar:baz") === "foo_bar_baz");
  assert("dot preserved", sanitizeSpecName("a.b.c") === "a.b.c");
});

// ─────────────────────────────────────────────────────────────
// checkIsolationEvidence / runIsolationLoop
// ─────────────────────────────────────────────────────────────
group("checkIsolationEvidence", () => {
  const dir = mkdtempSync(join(tmpdir(), "isolation-evidence-"));
  const spec = "e2e/presence-list.spec.ts";
  // 1. file 不存在
  const r1 = checkIsolationEvidence(spec, dir);
  assert("absent evidence → ok=false", r1.ok === false && r1.reason.includes("not found"));

  // 2. invalid JSON
  writeFileSync(join(dir, `isolation-${sanitizeSpecName(spec)}.json`), "{ not json");
  const r2 = checkIsolationEvidence(spec, dir);
  assert("invalid JSON → ok=false", r2.ok === false && r2.reason.includes("not JSON"));

  // 3. runs < 3
  writeFileSync(
    join(dir, `isolation-${sanitizeSpecName(spec)}.json`),
    JSON.stringify({ spec, runs: [{ status: "passed" }, { status: "passed" }] }),
  );
  const r3 = checkIsolationEvidence(spec, dir);
  assert("runs < 3 → ok=false", r3.ok === false && r3.reason.includes("at least"));

  // 4. 3 runs but last has fail
  writeFileSync(
    join(dir, `isolation-${sanitizeSpecName(spec)}.json`),
    JSON.stringify({ spec, runs: [{ status: "passed" }, { status: "passed" }, { status: "failed" }] }),
  );
  const r4 = checkIsolationEvidence(spec, dir);
  assert("last 3 not all pass → ok=false", r4.ok === false && r4.reason.includes("not all passed"));

  // 5. all 3 pass → ok=true
  writeFileSync(
    join(dir, `isolation-${sanitizeSpecName(spec)}.json`),
    JSON.stringify({ spec, runs: [{ status: "passed" }, { status: "passed" }, { status: "passed" }] }),
  );
  const r5 = checkIsolationEvidence(spec, dir);
  assert("3 consecutive pass → ok=true", r5.ok === true);

  // 6. 5 runs with last 3 passed → ok=true (前段の fail があっても last 3 で判定)
  writeFileSync(
    join(dir, `isolation-${sanitizeSpecName(spec)}.json`),
    JSON.stringify({ spec, runs: [{ status: "failed" }, { status: "failed" }, { status: "passed" }, { status: "passed" }, { status: "passed" }] }),
  );
  const r6 = checkIsolationEvidence(spec, dir);
  assert("last 3 pass after earlier fails → ok=true", r6.ok === true);
});

group("runIsolationLoop", () => {
  const dir = mkdtempSync(join(tmpdir(), "isolation-loop-"));
  const spec = "e2e/foo.spec.ts";
  // stub runProc: 3 回連続 passed report を返す
  let calls = 0;
  const stubPass = () => {
    calls++;
    return {
      status: 0,
      stdout: JSON.stringify({ suites: [], stats: { duration: 100 } }),
      stderr: "",
    };
  };
  const r = runIsolationLoop(spec, dir, stubPass, false);
  assert("3 pass runs → ok=true", r.ok === true);
  assert("runProc called 3 times", calls === 3);
  const ev = JSON.parse(readFileSync(r.evidencePath, "utf8"));
  assert("evidence file persisted", ev.runs.length === 3 && ev.runs.every((x) => x.status === "passed"));

  // 2 回目で fail
  let calls2 = 0;
  const stubFail = () => {
    calls2++;
    if (calls2 === 2) {
      return {
        status: 1,
        stdout: JSON.stringify({
          suites: [{ specs: [{ ok: false, file: "e2e/foo.spec.ts", line: 1, tests: [{ results: [{ status: "failed", error: { message: "x" } }] }] }] }],
          stats: { duration: 100 },
        }),
        stderr: "",
      };
    }
    return { status: 0, stdout: JSON.stringify({ suites: [], stats: { duration: 100 } }), stderr: "" };
  };
  const dir2 = mkdtempSync(join(tmpdir(), "isolation-loop-fail-"));
  const r2 = runIsolationLoop(spec, dir2, stubFail, false);
  assert("fail at run 2 → ok=false", r2.ok === false);
  assert("stops early (calls=2)", calls2 === 2);
});

// ─────────────────────────────────────────────────────────────
// evaluate (E2E)
// ─────────────────────────────────────────────────────────────
group("evaluate end-to-end", () => {
  const mixed = JSON.parse(readFileSync(join(FIXTURES, "playwright-report-mixed.json"), "utf8"));
  const loadReport = () => mixed;
  const runRegressionSuite = () => { throw new Error("should not auto-run"); };

  // Scenario A: gh stub returns issue for presence-list, --flake folder-picker (no evidence) → step-ops UNTRACED
  const dir = mkdtempSync(join(tmpdir(), "eval-scenarioA-"));
  const ghStubA = (cmd, args) => {
    const searchTerm = args[args.indexOf("--search") + 1];
    if (searchTerm === "presence-list.spec.ts") {
      return JSON.stringify([{ number: 1342, title: "presence-list strict mode @ e2e/presence-list.spec.ts:110", body: "", url: "" }]);
    }
    return JSON.stringify([]);
  };
  const optA = parseArgs(["dummy", "--flake", "e2e/folder-picker.spec.ts", "--isolation-evidence-dir", dir]);
  const resA = evaluate({
    options: optA,
    loadReport,
    runRegressionSuite,
    runGh: ghStubA,
    runProc: () => ({ status: 1, stdout: "", stderr: "" }),
  });
  assert("3 evaluations", resA.evaluations.length === 3);
  const presenceEv = resA.evaluations.find((e) => e.failed.file === "e2e/presence-list.spec.ts");
  const folderEv = resA.evaluations.find((e) => e.failed.file === "e2e/folder-picker.spec.ts");
  const stepEv = resA.evaluations.find((e) => e.failed.file === "e2e/step-ops.spec.ts");
  assert("presence-list traced via gh", presenceEv?.verdict === "traced");
  assert("folder-picker flake rejected (no evidence)", folderEv?.verdict === "untraced");
  assert("step-ops untraced", stepEv?.verdict === "untraced");
  assert("gateOk = false", resA.gateOk === false);

  // Scenario B: provide isolation evidence for folder-picker, gh trace for step-ops → all green
  const dir2 = mkdtempSync(join(tmpdir(), "eval-scenarioB-"));
  writeFileSync(
    join(dir2, `isolation-${sanitizeSpecName("e2e/folder-picker.spec.ts")}.json`),
    JSON.stringify({ spec: "e2e/folder-picker.spec.ts", runs: [{ status: "passed" }, { status: "passed" }, { status: "passed" }] }),
  );
  const ghStubB = (cmd, args) => {
    const term = args[args.indexOf("--search") + 1];
    if (term === "presence-list.spec.ts") return JSON.stringify([{ number: 1342, title: "tracks e2e/presence-list.spec.ts", body: "", url: "" }]);
    if (term === "step-ops.spec.ts") return JSON.stringify([{ number: 1888, title: "step-ops follow up (e2e/step-ops.spec.ts)", body: "", url: "" }]);
    return JSON.stringify([]);
  };
  const optB = parseArgs(["dummy", "--flake", "e2e/folder-picker.spec.ts", "--isolation-evidence-dir", dir2]);
  const resB = evaluate({
    options: optB,
    loadReport,
    runRegressionSuite,
    runGh: ghStubB,
    runProc: () => ({ status: 1, stdout: "", stderr: "" }),
  });
  assert("B: gateOk = true", resB.gateOk === true);
  assert(
    "B: folder-picker flake confirmed",
    resB.evaluations.find((e) => e.failed.file === "e2e/folder-picker.spec.ts")?.verdict === "flake-confirmed",
  );

  // Scenario C: no failures → gateOk = true, evaluations empty
  const optC = parseArgs(["dummy"]);
  const resC = evaluate({
    options: optC,
    loadReport: () => JSON.parse(readFileSync(join(FIXTURES, "playwright-report-all-pass.json"), "utf8")),
    runRegressionSuite,
    runGh: () => JSON.stringify([]),
    runProc: () => ({ status: 0, stdout: "", stderr: "" }),
  });
  assert("C: no failures → empty evaluations", resC.evaluations.length === 0);
  assert("C: gateOk = true", resC.gateOk === true);

  // Scenario D: --no-gh & no --traced → all UNTRACED unless --flake with evidence
  const optD = parseArgs(["dummy", "--no-gh"]);
  const resD = evaluate({
    options: optD,
    loadReport,
    runRegressionSuite,
    runGh: () => { throw new Error("should not call gh"); },
    runProc: () => ({ status: 0, stdout: "", stderr: "" }),
  });
  assert("D: gateOk = false (all untraced)", resD.gateOk === false);
  assert("D: every verdict = untraced", resD.evaluations.every((e) => e.verdict === "untraced"));

  // Scenario E: --traced manual mark with issue numbers (--no-gh, skip OPEN check)
  const optE = parseArgs([
    "dummy", "--no-gh",
    "--traced", "e2e/presence-list.spec.ts:1342",
    "--traced", "e2e/folder-picker.spec.ts:9999",
    "--traced", "e2e/step-ops.spec.ts:8888",
  ]);
  const resE = evaluate({
    options: optE,
    loadReport,
    runRegressionSuite,
    runGh: () => { throw new Error("should not call gh"); },
    runProc: () => ({ status: 0, stdout: "", stderr: "" }),
  });
  assert("E: all traced manually (no-gh) → gateOk = true", resE.gateOk === true);
  const presenceE = resE.evaluations.find((ev) => ev.failed.file === "e2e/presence-list.spec.ts");
  assert(
    "E: tracingIssues contains #1342 from --traced",
    presenceE?.tracingIssues?.[0]?.number === 1342,
  );

  // Scenario F: strict-mode violation + --flake + isolation evidence → still UNTRACED (case C)
  const dirF = mkdtempSync(join(tmpdir(), "eval-scenarioF-"));
  writeFileSync(
    join(dirF, `isolation-${sanitizeSpecName("e2e/presence-list.spec.ts")}.json`),
    JSON.stringify({
      spec: "e2e/presence-list.spec.ts",
      runs: [{ status: "passed" }, { status: "passed" }, { status: "passed" }],
    }),
  );
  const optF = parseArgs([
    "dummy", "--no-gh",
    "--flake", "e2e/presence-list.spec.ts",
    "--flake", "e2e/folder-picker.spec.ts",
    "--flake", "e2e/step-ops.spec.ts",
    "--isolation-evidence-dir", dirF,
  ]);
  // Also provide isolation evidence for folder-picker and step-ops (these are NOT strict-mode)
  writeFileSync(
    join(dirF, `isolation-${sanitizeSpecName("e2e/folder-picker.spec.ts")}.json`),
    JSON.stringify({
      spec: "e2e/folder-picker.spec.ts",
      runs: [{ status: "passed" }, { status: "passed" }, { status: "passed" }],
    }),
  );
  writeFileSync(
    join(dirF, `isolation-${sanitizeSpecName("e2e/step-ops.spec.ts")}.json`),
    JSON.stringify({
      spec: "e2e/step-ops.spec.ts",
      runs: [{ status: "passed" }, { status: "passed" }, { status: "passed" }],
    }),
  );
  const resF = evaluate({
    options: optF,
    loadReport,
    runRegressionSuite,
    runGh: () => { throw new Error("should not call gh"); },
    runProc: () => ({ status: 0, stdout: "", stderr: "" }),
  });
  const presenceF = resF.evaluations.find((ev) => ev.failed.file === "e2e/presence-list.spec.ts");
  assert(
    "F: strict-mode failure with isolation evidence → UNTRACED (case C guard)",
    presenceF?.verdict === "untraced" && presenceF?.detail?.includes("strict-mode") === true,
  );
  const folderF = resF.evaluations.find((ev) => ev.failed.file === "e2e/folder-picker.spec.ts");
  assert(
    "F: non strict-mode timedOut + isolation 3x pass → flake-confirmed",
    folderF?.verdict === "flake-confirmed",
  );
  assert(
    "F: gateOk = false (strict-mode 1 件 untraced)",
    resF.gateOk === false,
  );

  // Scenario G: --traced with gh validation (OPEN / CLOSED) — uses useGh path
  const optG_open = parseArgs(["dummy", "--traced", "e2e/presence-list.spec.ts:1342"]);
  // For this test, treat folder-picker / step-ops as gh-traced via title match (or via --traced too)
  const optG_open2 = parseArgs([
    "dummy",
    "--traced", "e2e/presence-list.spec.ts:1342",
    "--traced", "e2e/folder-picker.spec.ts:9999",
    "--traced", "e2e/step-ops.spec.ts:8888",
  ]);
  // gh stub: 1342 = OPEN, 9999 / 8888 = OPEN as well
  const ghAllOpen = (cmd, args) => {
    if (args[1] === "view") return "OPEN";
    return "[]";
  };
  const resG_open = evaluate({
    options: optG_open2,
    loadReport,
    runRegressionSuite,
    runGh: ghAllOpen,
    runProc: () => ({ status: 0, stdout: "", stderr: "" }),
  });
  assert("G-open: all OPEN issue traces → gateOk = true", resG_open.gateOk === true);

  // gh stub: 1342 = CLOSED
  const ghClosedForPresence = (cmd, args) => {
    if (args[1] === "view") {
      const issueNum = args[2];
      if (issueNum === "1342") return "CLOSED";
      return "OPEN";
    }
    return "[]";
  };
  const resG_closed = evaluate({
    options: optG_open2,
    loadReport,
    runRegressionSuite,
    runGh: ghClosedForPresence,
    runProc: () => ({ status: 0, stdout: "", stderr: "" }),
  });
  const presenceG = resG_closed.evaluations.find((ev) => ev.failed.file === "e2e/presence-list.spec.ts");
  assert(
    "G-closed: CLOSED issue rejected as traced",
    presenceG?.verdict === "untraced" && presenceG?.detail?.includes("CLOSED"),
  );
  assert("G-closed: gateOk = false", resG_closed.gateOk === false);
});

// ─────────────────────────────────────────────────────────────
// check-design.mjs (設計書の要確認事項をコマンドで検査)
// ─────────────────────────────────────────────────────────────
group("check-design", () => {
  const repo = resolve(__dirname, "../..");
  const run = (...args) => spawnSync("node", ["scripts/check-design.mjs", ...args], { cwd: repo, encoding: "utf8" });
  const retail = run("examples/retail", "--strict");
  assert("retail (警告なし) は --strict でも終了コード 0", retail.status === 0, retail.stdout + retail.stderr);
  assert("--json は構造化して返す", (() => { try { const j = JSON.parse(run("examples/retail", "--json").stdout); return j.summary.error === 0 && Array.isArray(j.issues); } catch { return false; } })());
  assert("使い方の誤り (引数なし) は終了コード 2", run().status === 2);
  assert("harmony.json がない場所は終了コード 2", run("examples").status === 2);

  const tmp = mkdtempSync(join(tmpdir(), "check-design-"));
  try {
    const ws = join(tmp, "retail");
    cpSync(join(repo, "examples/retail"), ws, { recursive: true });
    writeFileSync(join(ws, "harmony/reports/broken.json"), "{ not json");
    const broken = run(ws);
    assert("壊れた JSON は error として終了コード 1", broken.status === 1 && broken.stdout.includes("broken.json"), broken.stdout);
    // 警告は既定では失敗にせず、--strict で失敗にする
    const rp = JSON.parse(readFileSync(join(ws, "harmony/reports/delivery-note.json"), "utf8"));
    rmSync(join(ws, "harmony/reports/broken.json"));
    rp.sections.find((x) => x.kind === "detail").fields.push({ id: "noSrc", label: "出どころなし", kind: "field" });
    writeFileSync(join(ws, "harmony/reports/delivery-note.json"), JSON.stringify(rp));
    assert("警告だけなら既定は終了コード 0", run(ws).status === 0);
    assert("警告は --strict で終了コード 1", run(ws, "--strict").status === 1);

    // harmony.json に登録されていないテーブルは、設計書・検査に含めたうえで、情報として知らせる (#1487。警告ではないので --strict でも失敗にしない)
    writeFileSync(join(ws, "harmony/reports/delivery-note.json"), JSON.stringify(JSON.parse(readFileSync(join(repo, "examples/retail/harmony/reports/delivery-note.json"), "utf8"))));
    const hj = JSON.parse(readFileSync(join(ws, "harmony.json"), "utf8"));
    const droppedTable = hj.entities.tables.shift();
    writeFileSync(join(ws, "harmony.json"), JSON.stringify(hj));
    const unreg = run(ws, "--strict", "--info");
    assert("未登録のテーブルは、検査に含めたうえで、情報として理由が出る (--strict でも失敗にしない)", unreg.status === 0 && unreg.stdout.includes(droppedTable.id) && unreg.stdout.includes("一覧に載っていません"), unreg.stdout);
    hj.entities.tables.unshift(droppedTable);
    writeFileSync(join(ws, "harmony.json"), JSON.stringify(hj));

    // design-check.json: 抑制は要確認を外し、独自ルールの違反は要確認に出る。読めない項目は警告、JSON が壊れていれば error
    const checkFile = join(ws, "harmony/design-check.json");
    const issueMsg = JSON.parse(run(ws, "--json", "--info").stdout).issues.find((i) => i.section.startsWith("CRUD"));
    assert("(前提) CRUD の所見がある", !!issueMsg);
    const rules = { version: 1, suppressions: [], rules: [{ id: "tbl-prefix", name: "テーブルは zz_ で始める", target: "table", path: "physicalName", check: { type: "pattern", pattern: "^zz_" }, severity: "warning" }] };
    writeFileSync(checkFile, JSON.stringify(rules));
    const ruled = run(ws, "--strict");
    assert("独自ルールの違反は要確認に出て、--strict で終了コード 1", ruled.status === 1 && ruled.stdout.includes("ルール「テーブルは zz_ で始める」"), ruled.stdout);
    writeFileSync(checkFile, JSON.stringify({ version: 1, suppressions: [{ key: "i-0000000000000000", reason: "", at: "x", severity: "warning" }], rules: [] }));
    const bad = run(ws, "--strict");
    assert("読めない項目 (理由が空の抑制) は、警告として知らせる", bad.status === 1 && bad.stdout.includes("design-check.json: 抑制 1 件目"), bad.stdout);
    writeFileSync(checkFile, "{ not json");
    const broken2 = run(ws);
    assert("design-check.json が壊れていたら、error (終了コード 1)", broken2.status === 1 && broken2.stdout.includes("design-check.json を読めない"), broken2.stdout);
    rmSync(checkFile);

    // 規約カタログ・独自部品の JSON が壊れていたら、原因 (ファイルが壊れている) を error として示す
    const lc = join(ws, "harmony/layout-components.json");
    writeFileSync(lc, "{ not json");
    const lcRes = run(ws);
    assert("独自部品の JSON が壊れていたら、原因を示す error (終了コード 1)", lcRes.status === 1 && lcRes.stdout.includes("layout-components.json を読めない"), lcRes.stdout);
    rmSync(lc);
    // 独自部品の 1 件 1 ファイルの形 (#1801) でも同じに読む。両方の形があれば、保存の形の警告 (--strict で終了コード 1)
    const lcOrig = JSON.parse(readFileSync(join(repo, "examples/retail/harmony/layout-components.json"), "utf8"));
    const lcDir = join(ws, "harmony/layout-components");
    mkdirSync(lcDir, { recursive: true });
    lcOrig.components.forEach((c, i) => writeFileSync(join(lcDir, `${c.id}.json`), JSON.stringify({ version: 1, order: i * 10, component: c })));
    const splitRes = run(ws, "--info");
    assert("1 件 1 ファイルの形の独自部品を読む (定義が見つからない・保存の形の指摘が出ない)", !splitRes.stdout.includes("の定義が見つかりません") && !splitRes.stdout.includes("独自部品の保存"), splitRes.stdout);
    writeFileSync(lc, JSON.stringify({ ...lcOrig, components: lcOrig.components.map((c) => ({ ...c, label: `${c.label} (前の形)` })) }));
    const bothRes = run(ws, "--strict");
    assert("両方の形があり中身が違えば、保存の形の警告 (--strict で終了コード 1)", bothRes.status === 1 && bothRes.stdout.includes("両方にあります") && bothRes.stdout.includes("中身が、layout-components.json と"), bothRes.stdout);
    rmSync(lc);
    rmSync(lcDir, { recursive: true });
    writeFileSync(join(ws, "harmony/conventions/catalog.json"), "{ not json");
    const cvRes = run(ws);
    assert("規約カタログの JSON が壊れていたら、原因を示す error (終了コード 1)", cvRes.status === 1 && cvRes.stdout.includes("conventions/catalog.json を読めない"), cvRes.stdout);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ─────────────────────────────────────────────────────────────
// export-test-viewpoints.mjs (テスト観点表の書き出し)
// ─────────────────────────────────────────────────────────────
group("export-test-viewpoints", () => {
  const repo = resolve(__dirname, "../..");
  const run = (...args) => spawnSync("node", ["scripts/export-test-viewpoints.mjs", ...args], { cwd: repo, encoding: "utf8" });
  const json = run("examples/retail", "--format", "json");
  let sheet = null;
  try { sheet = JSON.parse(json.stdout); } catch { /* 下で失敗にする */ }
  assert("--format json は観点表を返す", json.status === 0 && sheet && sheet.total > 0, json.stderr);
  const ids = sheet ? [...sheet.screens.flatMap((s) => s.cases.map((c) => c.id)), ...sheet.flows.flatMap((f) => f.cases.map((c) => c.id))] : [];
  assert("ID は重複しない", ids.length > 0 && new Set(ids).size === ids.length);
  assert("同じ入力からは同じ結果 (決定的)", run("examples/retail", "--format", "json").stdout === json.stdout);
  const only = run("examples/retail", "--format", "json", "--screen", "cart");
  const onlySheet = JSON.parse(only.stdout);
  assert("--screen で画面を絞れる (処理は絞った画面に関係なく出る)", onlySheet.screens.length === 1 && onlySheet.screens[0].screenId === "cart");
  const csv = run("examples/retail");
  assert("既定は CSV (BOM つき・見出し行つき)", csv.stdout.startsWith("\uFEFFID,対象,区分"));
  assert("規約の上限 (@conv.limit) を解いて境界値を出す (cart.addQuantity の 1000)", /cart\.addQuantity\.max-over,.*,1000\r?\n/.test(csv.stdout));
  assert("--format が不正なら終了コード 2", run("examples/retail", "--format", "xls").status === 2);
  assert("引数なしは終了コード 2", run().status === 2);
});

// ─────────────────────────────────────────────────────────────
// export-db-functions.mjs (DB の関数の書き出し。#1687)
// ─────────────────────────────────────────────────────────────
group("export-db-functions", () => {
  const repo = resolve(__dirname, "../..");
  const tmp = mkdtempSync(join(tmpdir(), "db-functions-"));
  try {
    cpSync(join(repo, "examples/retail"), join(tmp, "ws"), { recursive: true });
    const dirOf = join(tmp, "ws/harmony/generic-definitions/db-function");
    mkdirSync(dirOf, { recursive: true });
    const def = (name, extra = {}) => ({ kind: "db-function", name, purpose: "試験用", responsibilities: ["試験"], targets: ["backend"], returns: "integer", body: ["SELECT 1"], ...extra });
    const put = (d) => writeFileSync(join(dirOf, `${d.name}.json`), JSON.stringify(d));
    const run = (...args) => spawnSync("node", ["scripts/export-db-functions.mjs", join(tmp, "ws"), ...args], { cwd: repo, encoding: "utf8" });
    assert("関数が無ければ、空の出力 (終了コード 0)", run().status === 0 && run().stdout === "");
    put(def("b_fn", { params: [{ name: "p_id", type: "integer" }], volatility: "stable" }));
    put(def("a_fn", { language: "plpgsql", body: "BEGIN RETURN $$x$$::integer; END" }));
    const r = run();
    assert("名前の順に CREATE OR REPLACE FUNCTION を書き出す", r.status === 0 && r.stdout.indexOf("a_fn(") >= 0 && r.stdout.indexOf("a_fn(") < r.stdout.indexOf("b_fn("), r.stderr);
    assert("引数・印・言語が載り、本体の $$ とぶつからない区切りになる", r.stdout.includes("FUNCTION b_fn(p_id integer) RETURNS integer LANGUAGE sql STABLE AS $$") && r.stdout.includes("LANGUAGE plpgsql VOLATILE AS $fn$"));
    assert("--name で絞れる", run("--name", "b_fn").stdout.includes("b_fn(") && !run("--name", "b_fn").stdout.includes("a_fn("));
    const out = join(tmp, "fn.sql");
    assert("--out でファイルに書く", run("--out", out).status === 0 && readFileSync(out, "utf8") === r.stdout);
    put(def("bad_fn", { returns: "integer; DROP TABLE t" }));
    const bad = run();
    assert("書き出せない関数があれば、理由を出して終了コード 1 (何も書かない)", bad.status === 1 && bad.stdout === "" && bad.stderr.includes("bad_fn") && bad.stderr.includes("返りの型"), bad.stderr);
    rmSync(join(dirOf, "bad_fn.json"));
    const missing = run("--name", "no_such_fn");
    assert("--name に無い名前を渡したら、終了コード 1 (何も書かない)", missing.status === 1 && missing.stdout === "" && missing.stderr.includes("no_such_fn"), missing.stderr);
    const outMissing = join(tmp, "missing.sql");
    run("--name", "no_such_fn", "--out", outMissing);
    assert("--name に無い名前のとき、空のファイルを書かない", !existsSync(outMissing));
    const noValue = run("--name");
    assert("--name に値が無ければ、終了コード 1", noValue.status === 1 && noValue.stdout === "", noValue.stderr);
    put(def("caller_fn", { body: "SELECT b_fn(1, 2)" }));
    const arity = run();
    assert("関数どうしの呼び出しの引数の数が合わなければ、終了コード 1", arity.status === 1 && arity.stdout === "" && arity.stderr.includes("caller_fn") && arity.stderr.includes("引数 2 つ"), arity.stderr);
    rmSync(join(dirOf, "caller_fn.json"));
    assert("引数なしは終了コード 2", spawnSync("node", ["scripts/export-db-functions.mjs"], { cwd: repo, encoding: "utf8" }).status === 2);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

// ─────────────────────────────────────────────────────────────
// export-design-doc.mjs + document-template.json (CLI の設計書にも、体裁・改訂履歴が効く)
// ─────────────────────────────────────────────────────────────
group("export-design-doc (体裁・改訂履歴)", () => {
  const repo = resolve(__dirname, "../..");
  const tmp = mkdtempSync(join(tmpdir(), "doc-template-"));
  try {
    cpSync(join(repo, "examples/retail"), join(tmp, "ws"), { recursive: true });
    writeFileSync(join(tmp, "ws/harmony/document-template.json"), JSON.stringify({ version: 1, documentTitle: "要件定義書 (CLI)", excludeChapters: ["crud"], revisions: [{ version: "1.0", date: "2026-10-01", summary: "初版 (CLI)" }] }));
    const out = join(tmp, "doc.html");
    const r = spawnSync("node", ["scripts/export-design-doc.mjs", join(tmp, "ws"), "--out", out], { cwd: repo, encoding: "utf8" });
    const html = existsSync(out) ? readFileSync(out, "utf8") : "";
    assert("書き出せる", r.status === 0 && html.length > 1000, r.stderr);
    assert("文書名・改訂履歴が載る", html.includes("要件定義書 (CLI)") && html.includes("初版 (CLI)") && html.includes('id="revisions"'));
    assert("載せない章 (CRUD 図) は載らない", !html.includes('id="crud"'));
    writeFileSync(join(tmp, "ws/harmony/document-template.json"), "{壊れた");
    const broken = spawnSync("node", ["scripts/export-design-doc.mjs", join(tmp, "ws"), "--out", out], { cwd: repo, encoding: "utf8" });
    assert("体裁の JSON が壊れていたら、理由を知らせる (体裁なしで書き出す)", (broken.stderr + broken.stdout).includes("document-template.json を読めない"), broken.stderr);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

// ─────────────────────────────────────────────────────────────
// docs-freshness.mjs (資料の鮮度検査)
// ─────────────────────────────────────────────────────────────
const { brokenLinks, unknownNpmScripts, appRoutes, docRoutes, routeTableDrift, uiReferenceIssues, skillIssues, specIndexGaps, playwrightDrift, specFrontmatterIssues, aiIndexToolIssues, unlistedToolIssues, mcpToolNames, removedToolNames, generatedIssues, jsonExampleIssues, codemapPathIssues, normRoute, runChecks } = await import("./docs-freshness.mjs");
const { pickTargets, DOC_SHOT_NAMES } = await import("../dev/docs-shots.mjs");
const { planSetup, versionAtLeast, requiredNode, requiredEngine, nvmrcMajor, runtimeFindings, enginesCheck, dependencyFindings, collectDependencyFacts, playwrightBrowsersDir, diskNotice, portNotices, MIN_FREE_BYTES } = await import("../lib/setup.mjs");
const { toNoteLine, renderNotes } = await import("../release/notes.mjs");

function docsFixture() {
  const tmp = mkdtempSync(join(tmpdir(), "docs-fresh-"));
  const w = (rel, text) => { mkdirSync(dirname(join(tmp, rel)), { recursive: true }); writeFileSync(join(tmp, rel), text); };
  w("package.json", JSON.stringify({ scripts: { check: "x", "check:docs": "y" } }));
  w("frontend/package.json", JSON.stringify({ scripts: { dev: "vite" } }));
  w("frontend/src/components/AppShell.tsx", '<Route path="/w/:wsId" element={<X />}>\n<Route path="screen/list" element={<A />} />\n<Route path="table/edit/:tableId" element={<B />} />\n<Route path="analysis" element={<C />} />\n</Route>\n<Route path="/workspace/list" element={<D />} />\n<Route path="*" element={<E />} />');
  w("AGENTS.md", "# A\n\n### Routing\n\n| Path | 画面 |\n|---|---|\n| `/` | top |\n| `/screen/list` | 一覧 |\n| `/table/edit/:tableId` | 編集 |\n| `/analysis` | 分析 |\n| `/workspace/*` | ワークスペース |\n\n### Key\n");
  w("CLAUDE.md", "# C\n\n### Skills\n\n| コマンド | 用途 |\n|---|---|\n| `/issues <N>` | a |\n| `/ghost` | b |\n\n### Memory\n");
  w("ai-skills/issues/SKILL.md", "x");
  w("ai-skills/extra/SKILL.md", "x");
  w("docs/spec/README.md", "# s\n- [a](a.md)\n");
  w("docs/spec/a.md", "# a\n`npm run dev` と npm run check と [ok](../../AGENTS.md)\n");
  w("docs/spec/b.md", "# b\n");
  w("docs/user-guide/ui-reference/list.md", "# L\n\n> **対象画面**: `ListView` (`frontend/src/components/list.tsx`)\n> **ルート**: `/w/:wsId/screen/list`\n\n![x](../../ui-screenshots/ui-reference/list/01-default.png)\n");
  return tmp;
}

group("docs-freshness (資料の鮮度検査)", () => {
  const tmp = docsFixture();
  try {
    const files = [join(tmp, "docs/spec/a.md"), join(tmp, "AGENTS.md")];
    assert("正しい相対リンク・コードの中のリンクは、問題にしない", brokenLinks(files, tmp).length === 0);
    writeFileSync(join(tmp, "docs/spec/a.md"), "# a\n[壊れ](../nothing.md) [外部](https://example.com/x) [内](#h) `[コード](none.md)`\n```\n[ブロック](none2.md)\n```\n");
    const broken = brokenLinks(files, tmp);
    assert("リンクの先がなければ検出する (外部・ページ内・コードの中は除く)", broken.length === 1 && broken[0].link === "../nothing.md", JSON.stringify(broken));
    writeFileSync(join(tmp, "docs/spec/a.md"), "npm run dev / npm run check:docs / npm run ghost:task / npm run check\n");
    const un = unknownNpmScripts([join(tmp, "docs/spec/a.md")], tmp);
    assert("どの package.json にもない npm run を検出する (ルート・ワークスペースの両方を見る)", un.length === 1 && un[0].script === "ghost:task", JSON.stringify(un));

    const shell = readFileSync(join(tmp, "frontend/src/components/AppShell.tsx"), "utf8");
    const routes = appRoutes(shell);
    assert("画面の経路: ワークスペース配下は /w/:wsId を除き、パラメータ名をそろえ、* は除く", [...routes].sort().join(",") === "/analysis,/screen/list,/table/edit/:x,/workspace/list", [...routes].join(","));
    const agents = readFileSync(join(tmp, "AGENTS.md"), "utf8");
    assert("表と画面が合っていれば、食い違いなし (/workspace/* は、前方一致)", routeTableDrift(shell, agents).missingInDocs.length === 0 && routeTableDrift(shell, agents).missingInApp.length === 0);
    const drift = routeTableDrift(shell + '<Route path="/w/:wsId/new/page" element={<Z />} />', agents.replace("| `/analysis` | 分析 |\n", "| `/gone/page` | 消えた |\n"));
    assert("表にない画面・画面にない表の行を、両方向で検出する", drift.missingInDocs.includes("/analysis") && drift.missingInDocs.includes("/new/page") && drift.missingInApp.includes("/gone/page"), JSON.stringify(drift));
    assert("[/:k[/:n]] の省略形・/* を展開する", (() => { const d = docRoutes("### Routing\n| `/g[/:kind[/:name]]` | x |\n| `/s/*` | y |\n"); return d.exact.has("/g") && d.exact.has("/g/:x") && d.exact.has("/g/:x/:x") && d.prefixes[0] === "/s"; })());
    assert("normRoute", normRoute("/w/:wsId/table/edit/:tableId") === "/table/edit/:x" && normRoute("/w/:wsId/") === "/");

    const ui = uiReferenceIssues(tmp, routes);
    assert("UI 操作リファレンス: 対象画面のファイル・スクリーンショットがなければ検出する", ui.errors.some((e) => e.message.includes("対象画面のファイルがありません")) && ui.errors.some((e) => e.message.includes("スクリーンショットがありません")), JSON.stringify(ui.errors));
    assert("UI 操作リファレンスのない画面を、知らせる", ui.infos.some((i) => i.message.includes("/analysis")) && !ui.infos.some((i) => i.message.includes("/screen/list")));
    writeFileSync(join(tmp, "docs/user-guide/ui-reference/list.md"), "> **対象画面**: `V` (`frontend/src/components/AppShell.tsx`)\n> **ルート**: `/w/:wsId/screen/nothing`\n");
    assert("ルートが画面にないものを検出する", uiReferenceIssues(tmp, routes).errors.some((e) => e.message.includes("ルートが、画面にありません")));

    const sk = skillIssues(readFileSync(join(tmp, "CLAUDE.md"), "utf8"), tmp);
    assert("スキル表のスキルが ai-skills/ になければ error、表にないスキルは知らせる", sk.errors.length === 1 && sk.errors[0].message.includes("/ghost") && sk.infos.some((i) => i.message.includes("ai-skills/extra")), JSON.stringify(sk));
    assert("仕様書の索引にない仕様書を知らせる", specIndexGaps(tmp).length === 1 && specIndexGaps(tmp)[0].message.includes("b.md"));
    const fm = specFrontmatterIssues(tmp);
    assert("仕様書の frontmatter がなければ検出する", fm.length === 3 && fm.every((f) => f.message.includes("frontmatter")), JSON.stringify(fm));
    writeFileSync(join(tmp, "docs/spec/README.md"), '---\ndescription: "索引"\nstatus: current\ncategory: guide\n---\n# README\n| [a.md](a.md) | [b.md](b.md) |\n');
    writeFileSync(join(tmp, "docs/spec/a.md"), '---\ndescription: "A"\nstatus: current\ncategory: ui\n---\n# a\n');
    writeFileSync(join(tmp, "docs/spec/b.md"), '---\ndescription: "B"\nstatus: bogus\ncategory: ui\n---\n# b\n');
    assert("status が決まった値でなければ検出する", specFrontmatterIssues(tmp).some((f) => f.message.includes("status")));
    writeFileSync(join(tmp, "docs/spec/b.md"), '---\ndescription: "B"\nstatus: record\ncategory: record\n---\n# b\n');
    assert("frontmatter が揃っていて索引がなければ、索引のずれを検出する", specFrontmatterIssues(tmp).length === 1 && specFrontmatterIssues(tmp)[0].file === "docs/spec/index.json");
    spawnSync(process.execPath, ["-e", `import("${resolve(dirname(fileURLToPath(import.meta.url)), "../docs/spec-index.mjs").replace(/\\/g, "/")}").then(async (m) => { const fs = await import("node:fs"); const { entries } = m.buildSpecIndex(${JSON.stringify(tmp)}); fs.writeFileSync(${JSON.stringify(join(tmp, "docs/spec/index.json"))}, m.renderIndex(entries)); })`]);
    assert("索引を作り直せば、食い違いなし", specFrontmatterIssues(tmp).length === 0, JSON.stringify(specFrontmatterIssues(tmp)));
    mkdirSync(join(tmp, "backend/src"), { recursive: true });
    writeFileSync(join(tmp, "backend/src/tools.ts"), 'export const tools = [{ name: "designer__check_design" }];');
    writeFileSync(join(tmp, "docs/AI-INDEX.md"), "`check_design` と `designer__check_design` と `designer__ghost_tool` と `other_ghost` と `apply: true` と `HARMONY_MCP_MODE`");
    const ai = aiIndexToolIssues(tmp);
    assert("AI 向けの入口にある tool の名前が MCP になければ検出する (ほかの `…` は見ない)", ai.length === 2 && ai.some((a) => a.message.includes(": ghost_tool")) && ai.some((a) => a.message.includes("other_ghost")), JSON.stringify(ai));
    // 12. 手引きに名前の出ない道具 (両方向: 名前を消すと落ち、書けば通る)
    writeFileSync(join(tmp, "backend/src/toolsExtra.ts"), 'export const extraTools = [{ name: "designer__lonely_tool" }, { name: "editSession__list" }, { name: "designer__workspace_open" }];');
    writeFileSync(join(tmp, "backend/src/mcpRemovedTools.ts"), 'export const REMOVED_TOOLS = Object.fromEntries(["create", "save"].map((n) => [\n    `editSession__${n}`, { since: "x" }]));');
    assert("道具の一覧: tools.ts と分けた tools*.ts の定義を全部読む", JSON.stringify(mcpToolNames(tmp).sort()) === JSON.stringify(["designer__check_design", "designer__lonely_tool", "designer__workspace_open", "editSession__list"]), JSON.stringify(mcpToolNames(tmp)));
    assert("外した道具の名前: map で作る形も読む", JSON.stringify(removedToolNames(tmp).sort()) === JSON.stringify(["editSession__create", "editSession__save"]), JSON.stringify(removedToolNames(tmp)));
    writeFileSync(join(tmp, "docs/AI-INDEX.md"), "`check_design` と `list` (1 語は道具と数えない)");
    const unl = unlistedToolIssues(tmp);
    assert("手引きのどれにも名前の出ない道具を検出する (editSession__ は接頭辞つきでだけ数える)。直し方を日本語で書く", unl.length === 3 && ["designer__lonely_tool", "editSession__list", "designer__workspace_open"].every((n) => unl.some((u) => u.message.includes(`: ${n}。`))) && unl.every((u) => /手引きの行に/.test(u.message)), JSON.stringify(unl));
    mkdirSync(join(tmp, "docs/spec"), { recursive: true });
    writeFileSync(join(tmp, "docs/spec/ai-recipes.md"), "`lonely_tool` と editSession__list (引用符の外の接頭辞つきも数える) と `designer__workspace_*` (まとめての書き方は 1 つずつの名前に数えない)。外した editSession__create は書いてよい");
    const unl2 = unlistedToolIssues(tmp);
    assert("手引きに書けば消える。まとめての書き方 (designer__workspace_*) は 1 つずつの名前に数えない", unl2.length === 1 && unl2[0].message.includes(": designer__workspace_open。"), JSON.stringify(unl2));
    const ai2 = aiIndexToolIssues(tmp);
    assert("外した道具の名前と、道具のあるまとめての書き方は、無い名前にしない", ai2.length === 0, JSON.stringify(ai2));
    writeFileSync(join(tmp, "docs/spec/ai-recipes.md"), "designer__ghost_tool (引用符の外) と `designer__nothing_*`");
    const ai3 = aiIndexToolIssues(tmp);
    assert("引用符の外の designer__ の名前と、どの道具の頭でもないまとめての書き方も、無い名前として検出する", ai3.length === 2 && ai3.some((a) => a.message.includes(": ghost_tool")) && ai3.some((a) => a.message.includes("nothing_*")), JSON.stringify(ai3));
    const allowed = unlistedToolIssues(tmp, { designer__lonely_tool: "試しの理由", designer__gone_tool: "消えた道具", designer__workspace_open: " " });
    assert("載せない道具の許しは、理由が要り、消えた道具が残っていれば検出する", allowed.some((u) => u.message.includes("もうありません: designer__gone_tool")) && allowed.some((u) => u.message.includes("designer__workspace_open に、手引きに載せない理由がありません")) && !allowed.some((u) => u.message.includes(": designer__lonely_tool。")), JSON.stringify(allowed));
    const all = runChecks(tmp);
    assert("runChecks: 全体を通して、error と知らせを返す", all.errors.length > 0 && all.infos.length > 0 && all.docCount >= 4);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
  const real = runChecks();
  assert("このリポジトリの資料に、食い違いがない", real.errors.length === 0, real.errors.slice(0, 3).map((e) => `${e.file}: ${e.message}`).join(" / "));
});

await group("AI 向けの資料の自動生成と検査 (generated / json-examples / codemap)", async () => {
  const { buildSchemaIndex, buildStepKinds, buildPitfalls, buildGlossary, buildPatterns, firstSentence: fs1, checkGenerated, CORE_TERMS } = await import("../docs/generated.mjs");
  const { collectExamples, checkJsonExamples } = await import("../docs/json-examples.mjs");
  assert("firstSentence: 括弧の中の。では切らない", fs1("汎用定義 (genericDefinition。メッセージ)。次。") === "汎用定義 (genericDefinition。メッセージ)。");
  const kinds = buildStepKinds();
  assert("工程の種類の一覧: 25 の組み込みの種類と拡張が載り、日本語名が付く", /\| `validation` \| 入力チェック \|/.test(kinds) && /\| `setGlobal` \| グローバル設定 \|/.test(kinds) && /namespace:StepName/.test(kinds) && (kinds.match(/^\| `/gm) ?? []).length === 26);
  assert("工程の種類の一覧: 条件つきの必須 (loop は loopKind=count のとき countExpression ほか) を載せ、見出しは『常に必須』", /常に必須の項目/.test(kinds) && /\| `loop` \|[^\n]*`loopKind=count` のとき `countExpression`/.test(kinds) && /`pattern=approval-quorum` のとき `quorum`/.test(kinds));
  const idx = JSON.parse(buildSchemaIndex());
  assert("スキーマの索引: ルートの必須の項目と、汎用定義のスキーマも載る", idx.schemas.find((s) => s.kind === "process-flow").rootRequired?.join() === "meta,actions" && idx.schemas.some((s) => s.kind.startsWith("generic-definitions/")));
  assert("スキーマの索引: 全ファイルと $defs、BranchStep の必須の項目", idx.schemas.length >= 15 && idx.schemas.find((s) => s.kind === "process-flow").defs.some((d) => d.name === "BranchStep" && d.required?.includes("branches")));
  assert("self-check ルールの一覧: 33 件以上、番号と題", (buildPitfalls().match(/^\| \d+[a-z]? \|/gm) ?? []).length >= 33);
  const gl = JSON.parse(buildGlossary());
  assert("用語集: 中心の用語と、工程の種類の用語が両方ある。tool の名前は実在する (作れること自体が検査)", gl.terms.length > CORE_TERMS.length && gl.terms.some((t) => t.term === "判定表") && gl.terms.some((t) => t.generated && t.term === "分岐 (工程の種類)"));
  const names = JSON.parse(buildGlossary()).terms.map((t) => t.term);
  assert("用語集: 用語が重複しない (生成の用語は、中心の用語と同名なら『(工程の種類)』を付ける)", new Set(names).size === names.length && names.includes("分岐 (工程の種類)") && names.includes("分岐"), names.filter((n, i) => names.indexOf(n) !== i).join());
  assert("self-check ルールの題: 注記 (#486 など) と山括弧が残らない", !/#486|schema 制約|<camelCase>/.test(buildPitfalls()));
  assert("サンプルのパターン: 拡張の行にも日本語名が付く", /\| `namespace:StepName` \| 拡張 \|/.test(buildPatterns()));
  assert("サンプルのパターン: 種類ごとの例の場所", /\| `branch` \| 分岐 \| `examples\//.test(buildPatterns()));
  assert("このリポジトリの生成物が、正本と合っている", checkGenerated().length === 0, JSON.stringify(checkGenerated()));
  const tmp = mkdtempSync(join(tmpdir(), "gen-"));
  try {
    mkdirSync(join(tmp, "schemas/v3"), { recursive: true }); mkdirSync(join(tmp, "docs"), { recursive: true }); mkdirSync(join(tmp, "ai-skills/create-flow"), { recursive: true });
    writeFileSync(join(tmp, "schemas/v3/x.v3.schema.json"), JSON.stringify({ $id: "https://example.com/x.v3.schema.json", $defs: { T: { type: "object", required: ["a"], properties: { a: { type: "string" } }, additionalProperties: false } } }));
    writeFileSync(join(tmp, "docs/a.md"), "<!-- schema: x#/$defs/T -->\n```json\n{ \"a\": \"ok\" }\n```\n\n<!-- schema: x#/$defs/T -->\n```json\n{ \"a\": 1 }\n```\n\n<!-- schema: nope -->\n```json\n{}\n```\n\n<!-- schema: x#/$defs/Missing -->\n```json\n{}\n```\n\n<!-- schema: x -->\n\n本文\n\n<!-- schema: x#/$defs/T -->\n```json\n{ 壊れ\n```\n\n```json\n{ \"印のないものは検査しない\": 1 }\n```\n");
    const r = checkJsonExamples(tmp);
    assert("JSON の例: 合うものは通り、合わない・スキーマがない・定義がない・印の次がコードブロックでない・JSON として壊れているものを検出し、印のないものは見ない", r.checked === 2 && r.problems.length === 5 && r.problems.some((p) => p.includes("a.md:6") && p.includes("に合いません")) && r.problems.some((p) => p.includes("スキーマ「nope」")) && r.problems.some((p) => p.includes("x#/$defs/Missing")) && r.problems.some((p) => p.includes("```json のコードブロックではありません")) && r.problems.some((p) => p.includes("JSON として読めません")), JSON.stringify(r));
    assert("collectExamples: 行番号と検査先", collectExamples("a\n<!-- schema: x#/$defs/T -->\n```json\n{}\n```\n")[0].line === 2);
    writeFileSync(join(tmp, "docs/codemap.md"), "`schemas/v3/x.v3.schema.json` と `docs/nope.md` と `npm run check` と `a/*.ts`\n");
    const cm = codemapPathIssues(tmp);
    assert("コードの地図: 実在しないパスだけを検出する (npm の例・ワイルドカードは見ない)", cm.length === 1 && cm[0].message.includes("docs/nope.md"), JSON.stringify(cm));
    writeFileSync(join(tmp, "docs/AI-INDEX.md"), "ツールなし");
    assert("鮮度検査の関数は、材料のないディレクトリでは何も言わない", generatedIssues(tmp).length === 0 && jsonExampleIssues(join(tmp, "nowhere")).length === 0);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

group("docs-shots (スクリーンショットの撮り直しの対象)", () => {
  const existing = () => true;
  assert("--only は、対応のあるものだけ", pickTargets({ all: false, only: ["table-list", "nothing"], staleDocs: [], existing }).join() === "table-list");
  assert("既定は、古くなっているものだけ", pickTargets({ all: false, staleDocs: ["tech-stack", "dashboard"], existing }).join() === "tech-stack,dashboard");
  assert("--all は、対応するものすべて", pickTargets({ all: true, staleDocs: [], existing }).length === Object.keys(DOC_SHOT_NAMES).length);
  assert("撮影済みの画像がない資料は、対象にしない (新しい資料は、手で最初の 1 枚を置く)", pickTargets({ all: true, staleDocs: [], existing: (n) => n === "dashboard" }).join() === "dashboard");
});

group("setup (初回セットアップの計画)", () => {
  const has = (set) => (rel) => set.includes(rel);
  assert("版の比較", versionAtLeast("v22.1.0", "20") && versionAtLeast("20.0.0", "20") && !versionAtLeast("18.19.0", "20") && versionAtLeast("v20.10", "20.9.5"));
  assert("engines が無ければ Node 26 (#1571 で 20 から変更)", requiredNode({}) === "26" && requiredNode({ engines: { node: ">=22.1" } }) === "22.1");
  const none = planSetup({ root: "/r", nodeVersion: "v26.1.0", pkg: {}, has: has([]) });
  assert("何もなければ、install → shared のビルド → workspaces/ の作成", none.steps.map((s) => s.id).join() === "install,build-shared,mkdir-workspaces" && none.problems.length === 0);
  const done = planSetup({ root: "/r", nodeVersion: "v26.1.0", pkg: {}, has: has(["node_modules", "shared/dist/index.js", "workspaces"]) });
  assert("そろっていれば、何もしない", done.steps.length === 0 && done.problems.length === 0);
  assert("Node が古ければ問題にする", planSetup({ root: "/r", nodeVersion: "v20.20.2", pkg: {}, has: has(["node_modules", "shared/dist/index.js", "workspaces"]) }).problems[0].includes("26 以上"));
  assert("--skip-install で node_modules が無ければ問題にする (install はしない)", (() => { const p = planSetup({ root: "/r", nodeVersion: "v26.1.0", pkg: {}, has: has(["shared/dist/index.js", "workspaces"]), skipInstall: true }); return !p.steps.some((s) => s.id === "install") && p.problems.length === 1; })());
  assert("サンプルは、examples/ にあれば複製する・なければ問題・複製済みなら何もしない", (() => {
    const base = ["node_modules", "shared/dist/index.js", "workspaces"];
    const a = planSetup({ root: "/r", nodeVersion: "v26.1.0", pkg: {}, has: has([...base, "examples/retail/harmony.json"]), sample: "retail" });
    const b = planSetup({ root: "/r", nodeVersion: "v26.1.0", pkg: {}, has: has(base), sample: "retail" });
    const c = planSetup({ root: "/r", nodeVersion: "v26.1.0", pkg: {}, has: has([...base, "examples/retail/harmony.json", "workspaces/retail"]), sample: "retail" });
    return a.steps.some((s) => s.id === "copy-sample") && b.problems.length === 1 && c.steps.length === 0;
  })());
});

group("setup (依存のそろい・口・ディスクの診断 #1557 の 96)", () => {
  const ok = { hasNodeModules: true, sharedDistMs: 2000, sharedSrcMs: 1000, playwright: { version: "1.60.0", revision: "1223", installed: ["chromium-1223", "ffmpeg-1011"] } };
  const ids = (o) => dependencyFindings({ ...ok, ...o }).map((d) => d.id).join();
  assert("そろっていれば、問題なし", dependencyFindings(ok).length === 0);
  assert("node_modules が無ければ問題 (npm ci の直し方つき)。ほかは見ない", (() => { const r = dependencyFindings({ ...ok, hasNodeModules: false, sharedDistMs: 0 }); return r.length === 1 && r[0].id === "node-modules" && r[0].text.includes("npm ci"); })());
  assert("shared の dist が無ければ問題 (ビルドの直し方つき)", (() => { const r = dependencyFindings({ ...ok, sharedDistMs: 0 }); return r.length === 1 && r[0].id === "shared-dist" && r[0].text.includes("npm run build --workspace=@harmony/shared"); })());
  assert("shared の dist が src より古ければ問題 (同じ時刻・新しければ問題なし)", ids({ sharedSrcMs: 3000 }) === "shared-stale" && ids({ sharedSrcMs: 2000 }) === "" && dependencyFindings({ ...ok, sharedSrcMs: 3000 })[0].text.includes("古い型"));
  assert("Playwright のブラウザが、入っている版の revision と合わなければ問題 (install の直し方つき)。headless shell だけでも合えばよい", (() => {
    const bad = dependencyFindings({ ...ok, playwright: { ...ok.playwright, installed: ["chromium-1181"] } });
    const none = dependencyFindings({ ...ok, playwright: { ...ok.playwright, installed: [] } });
    const shell = dependencyFindings({ ...ok, playwright: { ...ok.playwright, installed: ["chromium_headless_shell-1223"] } });
    return bad.length === 1 && bad[0].id === "playwright-browser" && bad[0].text.includes("1223") && bad[0].text.includes("npx playwright install chromium") && none.length === 1 && shell.length === 0;
  })());
  assert("Playwright の版が読めない (null) ときは、見ない", ids({ playwright: null }) === "");
  assert("ブラウザの置き場: 環境の値 → OS ごとの既定", playwrightBrowsersDir({ env: { PLAYWRIGHT_BROWSERS_PATH: "/pw" }, platform: "linux", home: "/h" }) === "/pw" && playwrightBrowsersDir({ env: {}, platform: "linux", home: "/h" }).replace(/\\/g, "/") === "/h/.cache/ms-playwright" && playwrightBrowsersDir({ env: {}, platform: "darwin", home: "/h" }).replace(/\\/g, "/") === "/h/Library/Caches/ms-playwright" && playwrightBrowsersDir({ env: { LOCALAPPDATA: "C:/L" }, platform: "win32", home: "/h" }).replace(/\\/g, "/") === "C:/L/ms-playwright");
  assert("ディスクの空きが 2GB 未満なら知らせる (GB と直し方つき)。足りる・取れないなら知らせない", (() => { const n = diskNotice(1.5 * 1024 ** 3); return MIN_FREE_BYTES === 2 * 1024 ** 3 && n.includes("1.5 GB") && n.includes("clean:tmp") && diskNotice(2 * 1024 ** 3) === null && diskNotice(undefined) === null && diskNotice(Number.NaN) === null; })());
  assert("口の使用は、使われている口をその番号で知らせる (空きなら知らせない)", (() => {
    const n = portNotices([{ port: 25627, name: "backend", busy: true }, { port: 25626, name: "frontend", busy: false }]);
    return n.length === 1 && n[0].includes("25627 (backend)") && !n[0].includes("25626") && n[0].includes("npm run kill") && portNotices([{ port: 1, name: "backend", busy: false }]).length === 0;
  })());
  assert("ファイルからの読み出し: node_modules・shared の dist と src の時刻・Playwright の revision と入っているブラウザ", (() => {
    const dir = mkdtempSync(join(tmpdir(), "setup-deps-"));
    try {
      const w = (rel, text, mtimeSec) => { const f = join(dir, rel); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); if (mtimeSec) utimesSync(f, mtimeSec, mtimeSec); };
      w("shared/dist/index.js", "", 2000); w("shared/src/a.ts", "", 1000); w("shared/src/sub/b.ts", "", 3000); w("shared/src/sub/b.test.ts", "", 9000);
      w("node_modules/playwright-core/browsers.json", JSON.stringify({ browsers: [{ name: "chromium", revision: "1223" }] })); w("node_modules/playwright-core/package.json", JSON.stringify({ version: "1.60.0" }));
      mkdirSync(join(dir, "pw", "chromium-1223"), { recursive: true });
      const f = collectDependencyFacts(dir, { env: { PLAYWRIGHT_BROWSERS_PATH: join(dir, "pw") } });
      const empty = collectDependencyFacts(join(dir, "none"));
      return f.hasNodeModules && f.sharedDistMs === 2000000 && f.sharedSrcMs === 3000000 && f.playwright.revision === "1223" && f.playwright.version === "1.60.0" && f.playwright.installed.join() === "chromium-1223"
        && dependencyFindings(f).map((d) => d.id).join() === "shared-stale" && !empty.hasNodeModules && empty.playwright === null && empty.sharedDistMs === 0;
    } finally { rmSync(dir, { recursive: true, force: true }); }
  })());
});

group("setup (Node と npm の版の判定 #1571)", () => {
  const pkg = { engines: { node: ">=26", npm: ">=12" } };
  const rel = [{ version: "v27.0.0", lts: false }, { version: "v26.13.0", lts: "Lithium" }, { version: "v26.12.0", lts: "Lithium" }, { version: "v24.15.0", lts: "Krypton" }];
  const base = { nodeVersion: "v26.13.0", npmVersion: "12.2.1", nvmrc: "26\n", pkg };
  const f = (o) => runtimeFindings({ ...base, ...o });
  assert("engines の下限と .nvmrc のメジャーを読む", requiredEngine(pkg, "npm") === "12" && requiredEngine({}, "npm") === null && requiredEngine({ engines: { node: "^22.22.2 || >=26.0.0" } }, "node") === "22.22.2" && nvmrcMajor("v26.1.0\n") === 26 && nvmrcMajor("lts/*") === null && nvmrcMajor(undefined) === null);
  assert("そろっていれば、問題も知らせもない (オフライン)", (() => { const r = f({}); return r.problems.length === 0 && r.notices.length === 0; })());
  assert("Node が engines 未満なら問題。includeNodeEngines: false なら重ねない", f({ nodeVersion: "v20.20.2", nvmrc: "20" }).problems.length === 1 && f({ nodeVersion: "v20.20.2", nvmrc: "20", includeNodeEngines: false }).problems.length === 0);
  assert("npm が engines 未満なら問題 (直し方と libc の理由を書く)", (() => { const p = f({ npmVersion: "10.8.2" }).problems; return p.length === 1 && p[0].includes("npm install -g npm@latest") && p[0].includes("libc"); })());
  assert("Node のメジャーが .nvmrc と違うのは知らせだけ (問題にしない)。nvm use と VS Code を書く", (() => { const r = f({ nodeVersion: "v24.15.0", pkg: {} }); return r.problems.length === 0 && r.notices.length === 1 && r.notices[0].includes("nvm use") && r.notices[0].includes("VS Code"); })());
  assert("lts/* の .nvmrc や .nvmrc なしは、メジャーの比較をしない", f({ nodeVersion: "v24.15.0", nvmrc: "lts/*", pkg: {} }).notices.length === 0 && f({ nodeVersion: "v24.15.0", nvmrc: undefined, pkg: {} }).notices.length === 0);
  assert("最新の LTS のメジャーが .nvmrc より新しければ問題 (LTS でない v27 は数えない)", (() => { const ok = f({ releases: rel }); const up = f({ releases: [...rel, { version: "v28.0.0", lts: "Next" }] }); return ok.problems.length === 0 && up.problems.length === 1 && up.problems[0].includes("Node のメジャーを上げる手順"); })());
  assert("同じメジャーの最新パッチより古ければ問題", (() => { const old = f({ nodeVersion: "v26.12.0", releases: rel }); return old.problems.length === 1 && old.problems[0].includes("v26.13.0") && f({ releases: rel }).problems.length === 0; })());
  assert("新しいパッチが出て 14 日までは知らせ、過ぎたら問題 (上流の image が追いつくまでの猶予)", (() => {
    const dated = [{ version: "v26.13.0", lts: "Lithium", date: "2026-10-28" }, { version: "v26.12.1", lts: "Lithium", date: "2026-10-21" }];
    const soon = f({ nodeVersion: "v26.12.1", releases: dated, now: Date.parse("2026-10-30") });
    const late = f({ nodeVersion: "v26.12.1", releases: dated, now: Date.parse("2026-11-12") });
    const older = f({ nodeVersion: "v26.11.0", releases: [...dated, { version: "v26.11.0", lts: false, date: "2026-10-07" }], now: Date.parse("2026-10-30") });
    return soon.problems.length === 0 && soon.notices.length === 1 && soon.notices[0].includes("2 日") && late.problems.length === 1 && older.problems.length === 0 && older.notices.length === 1;
  })());
  assert("npm が最新より古ければ問題・同じか新しければ問題なし", f({ latestNpm: "12.3.0" }).problems.length === 1 && f({ latestNpm: "12.2.1" }).problems.length === 0 && f({ latestNpm: "12.0.0" }).problems.length === 0);
  assert("nvmrcAsProblem なら、.nvmrc との違いを問題にする (check:deps -- runtime)", (() => { const r = f({ nodeVersion: "v24.15.0", pkg: {}, nvmrcAsProblem: true }); return r.problems.length === 1 && r.notices.length === 0 && f({ nvmrcAsProblem: true }).problems.length === 0; })());
  assert("engines の判定 (Node と npm。npm が足りなければ失敗・engines.npm が無ければ見ない)", enginesCheck({ nodeVersion: "v26.13.0", npmVersion: "12.2.1", pkg }).ok && !enginesCheck({ nodeVersion: "v26.13.0", npmVersion: "10.8.2", pkg }).ok && !enginesCheck({ nodeVersion: "v20.20.2", npmVersion: "12.2.1", pkg }).ok && !enginesCheck({ nodeVersion: "v26.13.0", npmVersion: null, pkg }).ok && enginesCheck({ nodeVersion: "v26.13.0", npmVersion: null, pkg: { engines: { node: ">=26" } } }).ok && !enginesCheck({ nodeVersion: "v26.13.0", npmVersion: "12.2.1", pkg: {} }).ok && enginesCheck({ nodeVersion: "v26.13.0", npmVersion: "10.8.2", pkg }).lines.some((l) => l.includes("10.8.2")));
  assert("最新の LTS の表示は、LTS のうち版がいちばん大きいもの (一覧の並びに依らない)", latestLts([{ version: "v24.15.0", lts: "Krypton" }, { version: "v26.13.0", lts: "Lithium" }, { version: "v27.0.0", lts: false }, { version: "v26.12.0", lts: "Lithium" }]) === "v26.13.0 (Lithium)" && latestLts([{ version: "v27.0.0", lts: false }]).includes("見つかりません"));
  assert("一覧が空・取れなかった (undefined) ときは、ネットワークの比較を飛ばす", f({ releases: [], latestNpm: undefined }).problems.length === 0 && f({ releases: undefined }).problems.length === 0);
});

group("開発コンテナの Playwright の版 (#1571)", () => {
  const lock = { packages: { "node_modules/playwright-core": { version: "1.60.0" } } };
  assert("Dockerfile と lock の版が同じなら問題なし", playwrightDrift("RUN npx -y playwright@1.60.0 install --with-deps chromium \\\n  && chown", lock) === null);
  assert("違えば、両方の版と直し方を書く", (() => { const m = playwrightDrift("RUN npx -y playwright@1.59.1 install --with-deps chromium", lock); return m.includes("1.59.1") && m.includes("1.60.0") && m.includes("出し直"); })());
  assert("版が読めない (Dockerfile に無い・lock に無い) ときは何も言わない", playwrightDrift("FROM x", lock) === null && playwrightDrift("playwright@1.59.1 install", {}) === null);
});

group("release:notes (リリースノート)", () => {
  assert("日付・件名・PR 番号 (複数なら最後) を 1 行にする", toNoteLine("2026-10-14\x1f設計の品質 (#1498) (#1500)") === "- 2026-10-14 設計の品質 (#1500)");
  assert("PR 番号がなければ、番号なし", toNoteLine("2026-10-14\x1f直接のコミット") === "- 2026-10-14 直接のコミット");
  assert("マージコミット・空の件名・壊れた行は除く", toNoteLine("2026-10-14\x1fMerge pull request #1 from x") === null && toNoteLine("2026-10-14\x1f (#1)") === null && toNoteLine("壊れた") === null);
  assert("見出しと行を出す", renderNotes(["- 2026-10-14 a (#1)"]).startsWith("# リリースノート") && renderNotes(["- 2026-10-14 a (#1)"]).includes("\n- 2026-10-14 a (#1)\n"));
});

group("no-new-outline-none (フォーカス輪郭の検査)", () => {
  assert("outline: none / 0 を数える (空白の違いも)", countOutlineNone(".a{outline:none}.b{ outline : 0 }.c{outline: 2px solid red}") === 2);
  assert("コメントの中は数えない。outline-offset などは数えない", countOutlineNone("/* outline: none */ .a{outline-offset:0;outline-style:none}") === 0);
});

group("no-secrets (秘密らしい文字列の検査)", () => {
  const fake = (parts) => parts.join("");
  assert("AWS のキー・GitHub のトークン・秘密鍵・JWT を見つける", scanText(fake(["AK", "IA", "ABCDEFGHIJKLMNOP"])).length === 1 && scanText(fake(["gh", "p_", "a".repeat(36)])).length === 1 && scanText(fake(["-----BEGIN ", "PRIVATE KEY-----"])).length === 1 && scanText(fake(["ey", "J", "a".repeat(12), ".ey", "J", "b".repeat(12), ".", "c".repeat(12)])).length === 1);
  assert("ふつうの文字・短い sk- の文字は見つけない。出力には全文を出さない", scanText("sk-learn and AKIA short and ghp_short").length === 0 && !JSON.stringify(scanText(fake(["gh", "p_", "a".repeat(36)]))).includes("a".repeat(20)));
});

group("hygiene (コードの衛生の検査)", () => {
  const files = ["backend/src/a.ts", "backend/src/a.test.ts", "frontend/src/b.tsx"];
  const body = {
    "backend/src/a.ts": "console.log(1);\n// eslint-disable-next-line x -- 理由\n// eslint-disable-next-line y\n// TODO: あとで\n// TODO(#1): ok\nconst s = `// TODO: 文字列`;",
    "backend/src/a.test.ts": "console.log(2);\ndescribe.only('x', () => {});",
    "frontend/src/b.tsx": "const a = 1;",
  };
  const m = measureHygiene(files, (f) => body[f]);
  assert("理由なしの eslint-disable・番号なしの TODO・.only・backend の console を数える (試験の console は除く・理由つき・番号つき・文字列の中は除く)", m.disableWithoutReason.length === 1 && m.badTodo.length === 1 && m.only.length === 1 && m.backendConsole.length === 1, JSON.stringify(m));
  const big = measureHygiene(["backend/src/big.ts", "backend/src/big.test.ts"], () => "x\n".repeat(1600));
  assert("1500 行を超える (試験以外の) ファイルを数える", Object.keys(big.big).join() === "backend/src/big.ts");
  assert("node_modules (フォルダの中・リンク) と、絶対の道のリンクを見つける。リポジトリの中の相対のリンクは通す", forbiddenEntries([
    { file: "backend/node_modules", link: "/w/backend/node_modules" }, { file: "a/node_modules/x.js", link: null }, { file: "tools/x", link: "/home/x" },
    { file: ".claude/skills/html-qa", link: "../../ai-skills/html-qa" }, { file: "docs/node_modules_memo.md", link: null },
  ]).join(" | ") === "backend/node_modules → /w/backend/node_modules | a/node_modules/x.js | tools/x → /home/x");
});

group("deps-report (ライセンスの判定)", () => {
  assert("許可リストの SPDX・OR・AND を判定する", licenseOk("MIT") && licenseOk("(MIT OR GPL-3.0)") && licenseOk("(MPL-2.0 OR Apache-2.0)") && licenseOk("MIT AND BSD-3-Clause") && !licenseOk("GPL-3.0") && !licenseOk("(GPL-3.0 AND MIT)") && !licenseOk(undefined) && !licenseOk("UNLICENSED"));
});

group("test-slow (遅い単体試験の上位の一覧。#1557 の 34)", () => {
  const rep = (files) => ({ testResults: files.map(([name, start, end, ts]) => ({ name, startTime: start, endTime: end, assertionResults: ts.map(([t, ms, st]) => ({ ancestorTitles: ["外"], title: t, fullName: `外 ${t}`, status: st ?? "passed", duration: ms })) })) });
  const a = summarizeReport("backend", rep([["/r/backend/src/a.test.ts", 1000, 4000, [["遅い", 2500], ["速い", 10]]], ["/r/backend/src/b.test.ts", 0, 500, [["中", 400]]]]), "/r/backend/");
  const b = summarizeReport("frontend", rep([["/r/frontend/src/c.test.tsx", 0, 9000, [["とても遅い", 8000], ["時間なし", undefined], ["負", -5], ["skip", null, "skipped"]]]]), "/r/frontend/");
  const all = { tests: [...a.tests, ...b.tests], files: [...a.files, ...b.files] };
  assert("試験とファイルを、workspace からの相対のパスで読む。時間の無い・負・null は 0 として扱う", a.tests[0].file === "src/a.test.ts" && a.files[0].wallMs === 3000 && a.files[0].testMs === 2510 && b.tests.every((t) => t.ms >= 0) && b.tests[1].ms === 0 && b.tests[2].ms === 0 && b.files[0].testMs === 8000 && b.tests[0].name === "外 とても遅い", JSON.stringify([a, b]).slice(0, 400));
  assert("試験ごとの上位は時間の長い順 (同じ時間は workspace・ファイル・名前の順で決まった並び)・件数で切る", topSlowest(all.tests, "ms", 3).map((t) => t.name).join("|") === "外 とても遅い|外 遅い|外 中" && topSlowest(all.tests, "ms", 99).length === 7);
  const same = topSlowest([{ workspace: "frontend", file: "z", name: "n", ms: 5 }, { workspace: "backend", file: "z", name: "n", ms: 5 }, { workspace: "backend", file: "a", name: "n", ms: 5 }], "ms", 3);
  assert("同じ時間の並びは、入れ替えても同じ (backend の a → backend の z → frontend)", same.map((t) => `${t.workspace}:${t.file}`).join() === "backend:a,backend:z,frontend:z");
  assert("ファイルごとの上位は、全体の時間 (wallMs) の長い順", topSlowest(all.files, "wallMs", 3).map((f) => f.file).join() === "src/c.test.tsx,src/a.test.ts,src/b.test.ts");
  const text = formatTables(all, 2);
  assert("表は、試験・ファイルの両方で、workspace・ファイル・名前・秒数を出す", text.includes("遅い試験 上位 2") && text.includes("8.00 秒  frontend src/c.test.tsx  › 外 とても遅い") && text.includes("遅いファイル 上位 2") && text.includes("全体    9.00") && !text.includes("外 中"), text);
  const s = buildSummary(all, 2, "2026-12-20T00:00:00.000Z");
  assert("JSON の要約は、合計・workspace ごと・上位を持つ", s.totals.tests === 7 && s.totals.files === 3 && s.byWorkspace.backend.files === 2 && s.byWorkspace.frontend.testMs === 8000 && !("shared" in s.byWorkspace) && s.slowestTests.length === 2 && s.slowestFiles[0].file === "src/c.test.tsx" && s.at === "2026-12-20T00:00:00.000Z", JSON.stringify(s).slice(0, 300));
  assert("空の結果でも落ちない", formatTables(summarizeReport("shared", {}), 5).includes("上位 0") && summarizeReport("shared", undefined).tests.length === 0);
  assert("引数: 既定は上位 20・3 つ全部・流す。--top / --only / --no-run を読み、不正な値は error", (() => {
    const d = parseSlowArgs([]), t = parseSlowArgs(["--top", "5", "--only", "backend,shared", "--no-run"]);
    return d.top === 20 && d.only.join() === "shared,frontend,backend" && d.run === true && t.top === 5 && t.only.join() === "backend,shared" && t.run === false && parseSlowArgs(["--top", "0"]).error && parseSlowArgs(["--top", "x"]).error && parseSlowArgs(["--only", "e2e"]).error && parseSlowArgs(["--only"]).error && parseSlowArgs(["--what"]).error;
  })());
  // 実際の vitest の JSON の形 (jest 互換) を 1 つ通す: 道具が読む欄名が、vitest の出力と合っているか
  const dir = mkdtempSync(join(tmpdir(), "test-slow-"));
  try {
    writeFileSync(join(dir, "a.test.mjs"), "import { test } from 'vitest'; test('眠る', async () => { await new Promise((r) => setTimeout(r, 120)); }); test('すぐ', () => {});\n");
    const out = join(dir, "out.json");
    const r = spawnSync("npx", ["vitest", "run", "--reporter=json", `--outputFile=${out}`, "--root", dir], { cwd: resolve(__dirname, "../../shared"), encoding: "utf8" });
    const real = r.status === 0 && existsSync(out) ? summarizeReport("shared", JSON.parse(readFileSync(out, "utf8")), dir + "/") : null;
    assert("vitest の本物の JSON を読める (試験 2 件・遅いほうが先頭・ファイル名・時間)", real && real.tests.length === 2 && topSlowest(real.tests, "ms", 1)[0].name === "眠る" && topSlowest(real.tests, "ms", 1)[0].ms >= 100 && real.files[0].file === "a.test.mjs" && real.files[0].wallMs >= 100, r.stderr?.slice(0, 300));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

await group("image-build (配布 image の組み立ての段を、Docker なしで確かめる)", async () => {
  const { buildStage, contextFiles, outsideImports, relativeSpecifiers, runtimeCopies } = await import("./image-build.mjs");
  const df = [
    "FROM scratch AS releasenotes", "COPY docs/release-notes.md /release-notes.md",
    "FROM node:26 AS build", "COPY package.json package-lock.json ./", "COPY frontend ./frontend", "RUN npm run build --workspace=a \\", "    && npm run build --workspace=frontend",
    "FROM node:26 AS runtime", "COPY --from=build /app/frontend/dist ./frontend/dist", "COPY docs/AI-INDEX.md docs/x.md ./docs/", "COPY --from=releasenotes /release-notes.md ./docs/release-notes.md",
  ].join("\n");
  const st = buildStage(df);
  assert("build の段だけの COPY の元と、npm run build の並びを読む", st.sources.join() === "package.json,package-lock.json,frontend" && st.builds.join() === "a,frontend", JSON.stringify(st));
  assert("動かす段の COPY を読む (build の段から・リポジトリから・フォルダへ・リリースノート)", JSON.stringify(runtimeCopies(df)) === JSON.stringify([
    { from: "build", src: "frontend/dist", dest: "./frontend/dist" }, { from: null, src: "docs/AI-INDEX.md", dest: "docs/AI-INDEX.md" }, { from: null, src: "docs/x.md", dest: "docs/x.md" }, { from: null, src: "docs/release-notes.md", dest: "./docs/release-notes.md" },
  ]), JSON.stringify(runtimeCopies(df)));
  assert("import・export from・動的 import・new URL の相対の行き先を読む", relativeSpecifiers('import a from "../a"; import "./b.css"; export { c } from \'../c.mjs\'; await import("./d"); new URL("../e/", import.meta.url); import x from "react";').sort().join() === "../a,../c.mjs,../e/,./b.css,./d");
  const text = { "frontend/vite.config.ts": 'import x from "../scripts/lib/p.mjs";', "frontend/src/a.ts": 'import y from "../../ai-skills/s.json"; const t = `import z from "../../../nai"`;', "frontend/src/a.test.ts": 'import y from "../../ai-skills/s.json";' };
  const all = [...Object.keys(text), "scripts/lib/p.mjs", "ai-skills/s.json"];
  const out = (sources) => outsideImports(contextFiles(all, sources, ""), sources, (f) => text[f] ?? "", all).join(" / ");
  assert("COPY していないファイルを読む import を見つける (試験のファイルと、リポジトリに無い行き先は数えない)", out(["frontend"]) === "frontend/vite.config.ts → scripts/lib/p.mjs / frontend/src/a.ts → ai-skills/s.json", out(["frontend"]));
  assert("COPY を足すと 0 件", out(["frontend", "scripts/lib", "ai-skills"]) === "");
  const real = spawnSync(process.execPath, [join(__dirname, "image-build.mjs"), "--static"], { encoding: "utf8" });
  assert("本物の Dockerfile で通る", real.status === 0, real.stderr);
});

// ─────────────────────────────────────────────────────────────
// Result summary
// ─────────────────────────────────────────────────────────────
console.log(`\n────────────────────────────────────────────`);
console.log(`Result: ${pass} pass, ${fail} fail`);
if (fail > 0) process.exit(1);
