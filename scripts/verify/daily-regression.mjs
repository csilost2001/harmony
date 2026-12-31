#!/usr/bin/env node
// scripts/verify/daily-regression.mjs
// 回帰 E2E の照合を 1 日 1 回流すための台本 (#1850)。タイマー (cron など) から 1 行で呼ぶ:
//
//   node scripts/verify/daily-regression.mjs
//
// することの順:
//   1. `git fetch origin main` のあと、`origin/main` の commit を調べる
//   2. 前回流した commit (logs/daily-regression/latest.json) と同じなら、流さずに「変わっていないので流さなかった」と残して終わる
//   3. この作業フォルダの HEAD が `origin/main` と違えば、流さない (`--ff` を付けると、作業ツリーがきれいなときだけ `git merge --ff-only` で進める)
//   4. この作業フォルダの口のプロセスだけを止め (`npm run kill`)、回帰の照合 (`regression-trace-check.mjs --auto-run`) を流す。
//      最長 60 分 (`--timeout-min`) で打ち切る (子のプロセスの組ごと止める)。終わったら、もう一度この作業フォルダの口だけを止める
//   5. 結果を logs/daily-regression/latest.json (最新の 1 か所) と logs/daily-regression/<日時>.json (履歴) に書く
//
// 結果の形 (latest.json):
//   { status: "passed" | "failed" | "timed-out" | "skipped-unchanged" | "skipped-head-mismatch" | "error",
//     ranAt, finishedAt, commit, mainCommit, ran, timedOut, passed, failed, skipped, failedTests: [名前…], gateExitCode, message,
//     lastRunCommit (照合を終えた回の commit。流さなかった回は前回の値を引き継ぐ),
//     lastRun (最後に流した回の状態・日時・commit・通った数・落ちた数と試験の名前。流さなかった回も引き継ぐ) }
//   - 打ち切った回・結果を読めなかった回 (timed-out / error。環境の問題のことが多い) は lastRunCommit を進めない (次の日に流し直す)
//   - 流さなかった回 (skipped-unchanged) も、前回流した回が passed でなければ終了コード 1 (落ちたままであることが、最新の結果から消えない)
//
// 選択:
//   --timeout-min <分>   打ち切りまでの分 (既定 60)
//   --force              main が変わっていなくても流す
//   --ff                 HEAD が origin/main より古く、作業ツリーがきれいなら、fast-forward で進めてから流す
//   --no-fetch           git fetch をしない (試験・オフライン用)
//   --ref <ref>          比べる main (既定 origin/main)
//   --log-dir <dir>      結果の置き場 (既定 logs/daily-regression)
//
// 終了コード: 0 = 通った・流さなかった (変わっていない) / 1 = 落ちた・打ち切った・流せなかった / 2 = 台本の誤り

import { spawn, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
export const DEFAULT_TIMEOUT_MIN = 60;
export const DEFAULT_LOG_DIR = join(REPO_ROOT, "logs", "daily-regression");

/** @param {string[]} argv */
export function parseDailyArgs(argv) {
  const opt = { timeoutMin: DEFAULT_TIMEOUT_MIN, force: false, ff: false, fetch: true, ref: "origin/main", logDir: DEFAULT_LOG_DIR, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--timeout-min") {
      const v = Number(argv[++i]);
      if (!Number.isFinite(v) || v <= 0 || v > 24 * 60) throw new Error("--timeout-min は 1〜1440 の分で指定してください");
      opt.timeoutMin = v;
    } else if (a === "--force") opt.force = true;
    else if (a === "--ff") opt.ff = true;
    else if (a === "--no-fetch") opt.fetch = false;
    else if (a === "--ref") { const v = argv[++i]; if (!v) throw new Error("--ref には比べる ref を書いてください"); opt.ref = v; }
    else if (a === "--log-dir") { const v = argv[++i]; if (!v) throw new Error("--log-dir には置き場を書いてください"); opt.logDir = resolve(REPO_ROOT, v); }
    else if (a === "--help" || a === "-h") opt.help = true;
    else throw new Error(`知らない選択です: ${a}`);
  }
  return opt;
}

/** 前回の結果 (無い・読めないなら null) */
export function readLatest(logDir, read = (p) => readFileSync(p, "utf8")) {
  try {
    const j = JSON.parse(read(join(logDir, "latest.json")));
    return j && typeof j === "object" ? j : null;
  } catch { return null; }
}

/**
 * 流すかどうか。
 * @param {{ mainCommit: string, head: string, lastRunCommit: string | null, force: boolean }} p
 * @returns {{ run: true } | { run: false, status: "skipped-unchanged" | "skipped-head-mismatch", message: string }}
 */
export function decideRun({ mainCommit, head, lastRunCommit, force }) {
  if (!force && lastRunCommit && lastRunCommit === mainCommit) {
    return { run: false, status: "skipped-unchanged", message: `main が前回 (${mainCommit.slice(0, 12)}) から変わっていないので、流しませんでした` };
  }
  if (head !== mainCommit) {
    return { run: false, status: "skipped-head-mismatch", message: `この作業フォルダの HEAD (${head.slice(0, 12)}) が main (${mainCommit.slice(0, 12)}) と違うので、流しませんでした。main の作業フォルダで流すか、--ff を付けてください` };
  }
  return { run: true };
}

/**
 * Playwright の JSON の結果から、通った数・落ちた数・落ちた試験の名前を取り出す。
 * @param {any} report
 */
export function summarizePlaywright(report) {
  const st = report?.stats ?? {};
  const n = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const failedTests = [];
  const walk = (suite, titles) => {
    const here = suite.title && !/\.spec\.[jt]sx?$/.test(suite.title) ? [...titles, suite.title] : titles;
    for (const spec of suite.specs ?? []) {
      for (const t of spec.tests ?? []) {
        const last = (t.results ?? []).at(-1);
        if (t.status === "unexpected" || last?.status === "failed" || last?.status === "timedOut") {
          failedTests.push(`${spec.file ?? suite.file ?? ""}:${spec.line ?? ""} ${[...here, spec.title].join(" › ")}`.trim());
          break;
        }
      }
    }
    for (const s of suite.suites ?? []) walk(s, here);
  };
  for (const s of report?.suites ?? []) walk(s, []);
  return { passed: n(st.expected) + n(st.flaky), failed: n(st.unexpected), skipped: n(st.skipped), failedTests };
}

/**
 * 子のプロセスを流し、上限の時間で打ち切る (プロセスの組ごと止める)。
 * @returns {Promise<{ exitCode: number | null, timedOut: boolean }>}
 */
export function runWithTimeout(cmd, args, { timeoutMs, cwd = REPO_ROOT, env = process.env, onOutput } = {}) {
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, { cwd, env, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
    let timedOut = false;
    const killGroup = (sig) => {
      try { if (process.platform !== "win32" && child.pid) process.kill(-child.pid, sig); else child.kill(sig); } catch { /* もう終わっている */ }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup("SIGTERM");
      setTimeout(() => killGroup("SIGKILL"), 10_000).unref();
    }, timeoutMs);
    child.stdout?.on("data", (d) => onOutput?.(String(d)));
    child.stderr?.on("data", (d) => onOutput?.(String(d)));
    child.on("close", (code) => { clearTimeout(timer); resolvePromise({ exitCode: code, timedOut }); });
    child.on("error", () => { clearTimeout(timer); resolvePromise({ exitCode: null, timedOut }); });
  });
}

/** 結果を書く (最新の 1 か所と、日時つきの履歴) */
export function writeResult(logDir, result, io = { mkdirSync, writeFileSync, renameSync }) {
  io.mkdirSync(logDir, { recursive: true });
  const stamp = result.ranAt.replace(/[:.]/g, "-");
  const body = `${JSON.stringify(result, null, 2)}\n`;
  io.writeFileSync(join(logDir, `${stamp}.json`), body, "utf8");
  const tmp = join(logDir, `.latest.${process.pid}.tmp`);
  io.writeFileSync(tmp, body, "utf8");
  io.renameSync(tmp, join(logDir, "latest.json"));
  return join(logDir, "latest.json");
}

const defaultGit = (args) => execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" }).trim();

/**
 * 台本の本体。外の動き (git・口を止める・照合を流す・時計・書き出し) は deps で差し替えられる (試験用)。
 * @param {ReturnType<typeof parseDailyArgs>} opt
 */
export async function runDaily(opt, deps = {}) {
  const git = deps.git ?? defaultGit;
  const now = deps.now ?? (() => new Date());
  const killPorts = deps.killPorts ?? (() => runWithTimeout(process.execPath, [join(REPO_ROOT, "scripts", "kill-ports.mjs")], { timeoutMs: 60_000 }));
  const reportPath = join(opt.logDir, "playwright-report.json");
  const runGate = deps.runGate ?? ((timeoutMs) => runWithTimeout(process.execPath, [join(REPO_ROOT, "scripts", "verify", "regression-trace-check.mjs"), "--auto-run", "--save-report", reportPath], {
    timeoutMs, onOutput: (s) => process.stdout.write(s),
  }));
  const readReport = deps.readReport ?? (() => (existsSync(reportPath) ? JSON.parse(readFileSync(reportPath, "utf8")) : null));
  const write = deps.writeResult ?? ((r) => writeResult(opt.logDir, r));
  const removeReport = deps.removeReport ?? (() => { try { renameSync(reportPath, `${reportPath}.prev`); } catch { /* 無い */ } });

  const ranAt = now().toISOString();
  const latest = deps.readLatest ? deps.readLatest() : readLatest(opt.logDir);
  const lastRunCommit = typeof latest?.lastRunCommit === "string" ? latest.lastRunCommit : null;
  const lastRun = latest && typeof latest.lastRun === "object" && latest.lastRun ? latest.lastRun : null;
  const base = { ranAt, ran: false, timedOut: false, passed: 0, failed: 0, skipped: 0, failedTests: [], timeoutMin: opt.timeoutMin };
  const finish = (r) => { const out = { ...base, ...(lastRun ? { lastRun } : {}), ...r, finishedAt: now().toISOString() }; const where = write(out); return { result: out, where }; };

  let mainCommit, head;
  try {
    if (opt.fetch) git(["fetch", "--quiet", "origin", "main"]);
    mainCommit = git(["rev-parse", opt.ref]);
    head = git(["rev-parse", "HEAD"]);
    if (opt.ff && head !== mainCommit) {
      const dirty = git(["status", "--porcelain"]);
      if (!dirty) { git(["merge", "--ff-only", "--quiet", mainCommit]); head = git(["rev-parse", "HEAD"]); }
    }
  } catch (e) {
    return finish({ status: "error", commit: null, mainCommit: mainCommit ?? null, lastRunCommit, message: `git で main を調べられませんでした: ${String(e?.message ?? e).split("\n")[0]}` });
  }

  const d = decideRun({ mainCommit, head, lastRunCommit, force: opt.force });
  if (!d.run) {
    const still = lastRun && lastRun.status !== "passed" ? `。前回流した回 (${lastRun.ranAt}) は ${lastRun.status} のままです` : "";
    return finish({ status: d.status, commit: head, mainCommit, lastRunCommit, message: `${d.message}${d.status === "skipped-unchanged" ? still : ""}` });
  }

  removeReport();
  await killPorts();
  let gate;
  try { gate = await runGate(opt.timeoutMin * 60_000); }
  finally { await killPorts(); }
  let sum = { passed: 0, failed: 0, skipped: 0, failedTests: [] };
  let report = null;
  try { report = gate.timedOut ? null : readReport(); } catch { report = null; }
  if (report) sum = summarizePlaywright(report);
  const status = gate.timedOut ? "timed-out" : !report ? "error" : gate.exitCode === 0 && sum.failed === 0 ? "passed" : "failed";
  const message = gate.timedOut ? `${opt.timeoutMin} 分を越えたので打ち切りました`
    : !report ? `照合の結果を読めませんでした (終了コード ${gate.exitCode})`
    : status === "passed" ? `通りました (${sum.passed} 件)` : `落ちた試験があります (${sum.failed} 件。照合の終了コード ${gate.exitCode})`;
  const run = { status, ranAt, commit: head, passed: sum.passed, failed: sum.failed, failedTests: sum.failedTests, timedOut: gate.timedOut };
  // 打ち切り・結果の読めない回は、照合を終えていないので lastRunCommit を進めない (次の日に、同じ commit でも流し直す)
  const settled = status === "passed" || status === "failed";
  return finish({ status, commit: head, mainCommit, lastRunCommit: settled ? head : lastRunCommit, lastRun: run, ran: true, timedOut: gate.timedOut, gateExitCode: gate.exitCode, ...sum, message });
}

/** 終了コード。流さなかった回 (変わっていない) は、前回流した回が passed のときだけ 0 */
export const exitCodeOf = (status, lastRun) => (status === "passed" || (status === "skipped-unchanged" && (!lastRun || lastRun.status === "passed")) ? 0 : 1);

async function main() {
  let opt;
  try { opt = parseDailyArgs(process.argv.slice(2)); } catch (e) { console.error(e.message); process.exit(2); }
  if (opt.help) { console.log(readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").filter((l) => l.startsWith("//")).map((l) => l.slice(3)).join("\n")); return; }
  const { result, where } = await runDaily(opt);
  console.log(`回帰の照合 (1 日 1 回): ${result.message}`);
  console.log(`結果: ${where}`);
  if (result.status === "skipped-unchanged" && result.lastRun && result.lastRun.status !== "passed") console.log(`前回流した回 (${result.lastRun.ranAt}) は ${result.lastRun.status} のままです (落ちた試験 ${result.lastRun.failed} 件)`);
  process.exit(exitCodeOf(result.status, result.lastRun));
}

const invokedDirectly = (() => { try { return resolve(process.argv[1] ?? "") === resolve(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (invokedDirectly) main();
