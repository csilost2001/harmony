#!/usr/bin/env node
// scripts/verify/regression-trace-check.mjs
// #1346 (case A): full-suite Playwright failure ↔ trace ISSUE の機械照合 gate.
//
// #1299 Round 12-14 で「full regression に failure が残ったまま merge-ready 判定」
// 「単一 spec の strict-mode 違反を isolation pass = flake と誤判定」の事故が
// 連続再発したことを受け、private memory ベースの完了判定ルールを repo tracked
// な script に昇格したもの。
//
// === 目的 ===
//
// 1. Playwright JSON reporter 出力を parse し、unexpected な (= 期待 passed なのに
//    failed/timedOut した) test を抽出する。
// 2. 各 failure について `gh issue list --search "<spec-basename>"` で OPEN ISSUE が
//    trace 済か照合する。spec ファイル名または `file:line` が title / body に存在する
//    OPEN ISSUE が 1 件以上あれば「trace 済」と判定。
// 3. flake 扱いするには `--flake <spec>` flag を明示し、isolation 3 回連続 pass の
//    証跡 (frontend/test-results/isolation-<sanitized>.json) または `--auto-isolation-rerun`
//    での自動再走を要件化する。
// 4. trace なし fail が 1 件でも残れば exit 1 (gate fail)。
//
// === Usage ===
//
//   node scripts/verify/regression-trace-check.mjs <results.json> [options]
//   node scripts/verify/regression-trace-check.mjs --auto-run [options]
//   cat results.json | node scripts/verify/regression-trace-check.mjs - [options]
//
// === Options ===
//
//   --flake <spec>            Failed spec を flake 扱いする (例: e2e/foo.spec.ts)。
//                             repeat 可能。isolation 3x pass 証跡を要求。
//   --auto-run                regression suite を JSON reporter で先に走らせる
//                             (`npm run test:e2e:regression -- --reporter=json`)
//   --auto-isolation-rerun    --flake 指定の spec を自動で isolation 3 回走らせる
//                             (`npx playwright test <spec> --workers=1`)。3 回全 pass で
//                             flake 確定、それ以外は実 fail と判定。
//   --isolation-evidence-dir <dir>
//                             isolation 3x pass 証跡 JSON の格納先 (default:
//                             frontend/test-results)。
//   --no-gh                   gh CLI 呼び出しを skip (オフライン / test 用)。
//                             この場合 trace 済判定は外部 input (--traced) に依存。
//   --traced <spec>:<issue#>  trace 済として手動 mark (例: e2e/foo.spec.ts:1342)。
//                             gate の意図を破らないように **issue 番号必須** + useGh 時は
//                             `gh issue view <N> --json state` で OPEN を機械検証する
//                             (CLOSED や存在しない番号は trace と認めない)。repeat 可能。
//   --json                    machine-readable JSON で出力。
//   --verbose, -v             詳細出力 (gh 呼出しの引数 / 反復ループ等)。
//   --help, -h                このヘルプ。
//
// === Exit codes ===
//
//   0  すべての failure が trace 済 (OPEN ISSUE 参照あり) または flake 確認済
//   1  trace なし fail が 1 件以上残る (= gate fail)
//   2  入力 / 設定エラー (results 読めない、gh コマンドなし、等)
//
// === 出力例 ===
//
// (人間 format)
//   ⚠ 8 failed tests detected:
//     ✓ e2e/foo.spec.ts:10 — TRACED to #1342, #1344
//     ✓ e2e/bar.spec.ts:25 — FLAKE confirmed (isolation 3/3 pass at frontend/test-results/...)
//     ✗ e2e/baz.spec.ts:42 — UNTRACED: no OPEN ISSUE found
//   Result: 2 traced, 1 flake-confirmed, 5 UNTRACED → gate FAILED.
//
// === AGENTS.md / PR template から呼ばれる前提 ===
//
// PR 作成 / merge 判断時、AI orchestrator は本 script を必ず通過させる。

import { devPorts } from "../lib/dev-ports.mjs";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, existsSync, mkdirSync, writeFileSync, rmSync, copyFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, basename, join } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, "../..");
const FRONTEND_DIR = join(REPO_ROOT, "frontend");
const DEFAULT_EVIDENCE_DIR = join(FRONTEND_DIR, "test-results");
const ISOLATION_REQUIRED_PASS_COUNT = 3;

// ─────────────────────────────────────────────────────────────
// CLI parsing
// ─────────────────────────────────────────────────────────────

/**
 * @typedef {Object} TracedRef
 * @property {string} spec         spec の相対 path or basename (parseArgs で両方 set される)
 * @property {number} issueNumber  trace 先 OPEN ISSUE 番号 (整数)
 */

/**
 * @typedef {Object} CliOptions
 * @property {string|null} resultsPath
 * @property {string[]} flakeSpecs
 * @property {TracedRef[]} tracedSpecs    manual trace (<spec>:<issue#> 形式必須)
 * @property {boolean} autoRun
 * @property {boolean} autoIsolationRerun
 * @property {string} isolationEvidenceDir
 * @property {boolean} useGh
 * @property {boolean} jsonOutput
 * @property {boolean} verbose
 * @property {boolean} help
 */

/**
 * @param {string[]} argv
 * @returns {CliOptions}
 */
export function parseArgs(argv) {
  /** @type {CliOptions} */
  const opt = {
    resultsPath: null,
    flakeSpecs: [],
    tracedSpecs: [],
    autoRun: false,
    autoIsolationRerun: false,
    isolationEvidenceDir: DEFAULT_EVIDENCE_DIR,
    useGh: true,
    jsonOutput: false,
    verbose: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--flake") {
      const v = argv[++i];
      if (!v) throw new Error("--flake requires a spec path");
      opt.flakeSpecs.push(v);
      continue;
    }
    if (a === "--traced") {
      const v = argv[++i];
      if (!v) throw new Error("--traced requires <spec>:<issue#> (例: e2e/foo.spec.ts:1342)");
      // spec path に `:` を含めない前提 (Playwright spec path には通常 colon は出現しない)。
      // 末尾の `:<整数>` を issue 番号として切り出す。
      const m = /^(.+):(\d+)$/.exec(v);
      if (!m) {
        throw new Error(
          `--traced requires <spec>:<issue#> format with integer issue number (got: ${v}). ` +
          `例: --traced e2e/foo.spec.ts:1342`,
        );
      }
      // parseInt は 2^53 を超える値で silent precision loss を起こすため、
      // Number.isSafeInteger で安全整数範囲内であることを明示的に保証する
      // (将来 GitHub の issue 番号が JS safe integer 上限を越える可能性は実質ゼロだが
      //  edge を明示することで anti-fuzzing 兼ねる)。
      const issueNumber = parseInt(m[2], 10);
      if (!Number.isSafeInteger(issueNumber) || issueNumber <= 0) {
        throw new Error(
          `--traced issue number must be a positive safe integer (got: ${m[2]}). ` +
          `Number.MAX_SAFE_INTEGER = ${Number.MAX_SAFE_INTEGER}`,
        );
      }
      opt.tracedSpecs.push({ spec: m[1], issueNumber });
      continue;
    }
    if (a === "--auto-run") { opt.autoRun = true; continue; }
    if (a === "--auto-isolation-rerun") { opt.autoIsolationRerun = true; continue; }
    if (a === "--isolation-evidence-dir") {
      const v = argv[++i];
      if (!v) throw new Error("--isolation-evidence-dir requires a path");
      opt.isolationEvidenceDir = resolve(REPO_ROOT, v);
      continue;
    }
    if (a === "--no-gh") { opt.useGh = false; continue; }
    if (a === "--json") { opt.jsonOutput = true; continue; }
    if (a === "--keep-workspaces") { opt.keepWorkspaces = true; continue; }
    if (a === "--save-report") {
      const v = argv[++i];
      if (!v) throw new Error("--save-report requires a path");
      opt.saveReportPath = resolve(REPO_ROOT, v);
      continue;
    }
    if (a === "--max-skipped-ratio") {
      const v = Number(argv[++i]);
      if (!Number.isFinite(v) || v < 0 || v > 1) throw new Error("--max-skipped-ratio は 0〜1 の数で指定してください (例: 0.3)");
      opt.maxSkippedRatio = v; continue;
    }
    if (a === "--verbose" || a === "-v") { opt.verbose = true; continue; }
    if (a === "--help" || a === "-h") { opt.help = true; continue; }
    if (a.startsWith("--")) { throw new Error(`Unknown option: ${a}`); }
    if (!opt.resultsPath) { opt.resultsPath = a; continue; }
    throw new Error(`Unexpected positional argument: ${a}`);
  }

  return opt;
}

// ─────────────────────────────────────────────────────────────
// Playwright JSON 解析
// ─────────────────────────────────────────────────────────────

/**
 * @typedef {Object} FailedTest
 * @property {string} file         spec ファイル path (例: "e2e/foo.spec.ts")
 * @property {number} line         test 行番号
 * @property {string} title        spec title
 * @property {string} status       "failed" | "timedOut"
 * @property {string|null} errorMessage
 */

/**
 * Playwright JSON reporter 出力から failed test を抽出。
 * `ok: false` の spec のうち、test results に "failed" / "timedOut" を含むものを採用。
 *
 * spec.file は Playwright が testDir 起点の相対 path で出力する (e.g., "e2e/foo.spec.ts")。
 * 古い report が "foo.spec.ts" のように prefix なしの場合は呼び出し側で補正する。
 *
 * @param {unknown} report
 * @returns {FailedTest[]}
 */
/** そのポートで、何かが待ち受けているか (この PC の中)。確かめられなければ、使われているものとして扱う (消さない側に倒す) */
export function portInUse(port) {
  const r = spawnSync(process.execPath, ["-e", `const s=require("node:net").connect(${Number(port)},"127.0.0.1");s.on("connect",()=>{s.destroy();process.exit(0)});s.on("error",()=>process.exit(1));setTimeout(()=>process.exit(0),1500)`], { timeout: 4000 });
  if (r.error) return true;
  return r.status === 0;
}

/**
 * 実行の内訳 (Playwright の JSON の stats)。passed は、期待どおり通った数 (やり直しで通った flaky を含む)
 * @param {unknown} report
 * @returns {{ passed: number, skipped: number, failed: number, total: number } | null} stats が無い報告は null
 */
export function runSummary(report) {
  const st = /** @type {any} */ (report)?.stats;
  if (!st || typeof st !== "object") return null;
  const n = (v) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const passed = n(st.expected) + n(st.flaky), skipped = n(st.skipped), failed = n(st.unexpected);
  return { passed, skipped, failed, total: passed + skipped + failed };
}

/** skip の割合の上限 (既定)。backend が起動していないと、E2E の大半が「backend 未起動」で skip され、失敗 0 件のまま通ってしまう */
export const DEFAULT_MAX_SKIPPED_RATIO = 0.3;

/**
 * 「失敗は無いが、実は動いていない」実行を見つける。問題があれば、その文。なければ null。
 * - 1 件も通っていない (全部 skip・対象なし)
 * - skip が多すぎる (既定で全体の 3 割超)。E2E の skip の大半は「backend 未起動」の条件つきなので、多いときは backend が起動できていない
 * @param {{ passed: number, skipped: number, failed: number, total: number } | null} sum
 * @param {number} [maxRatio]
 * @returns {string | null}
 */
export function skipProblem(sum, maxRatio = DEFAULT_MAX_SKIPPED_RATIO) {
  if (!sum) return null; // stats の無い報告 (古い形・手で作った報告) は判定しない
  if (sum.total === 0) return "試験が 1 件も実行されていません (対象の指定・@regression の印を確かめてください)";
  if (sum.passed === 0 && sum.failed === 0) return `試験が 1 件も通っていません (${sum.skipped} 件すべて skip)。backend が起動できていない可能性があります (npm run kill のあと、もう一度実行してください)`;
  if (sum.skipped / sum.total > maxRatio) return `skip が多すぎます (${sum.skipped} / ${sum.total} 件。上限 ${Math.round(maxRatio * 100)}%)。E2E の skip の大半は「backend 未起動」の条件つきなので、backend が起動できていない可能性があります (意図した skip なら --max-skipped-ratio で上限を上げる)`;
  return null;
}

/**
 * 失敗した試験の trace (Playwright の JSON の attachments の name="trace") を集める (#1698)。
 * @param {unknown} report
 * @returns {{ file: string, line: number, title: string, path: string }[]}
 */
export function collectFailureTraces(report) {
  /** @type {{ file: string, line: number, title: string, path: string }[]} */
  const out = [];
  /** @param {any} suite */
  const walk = (suite) => {
    if (!suite || typeof suite !== "object") return;
    for (const spec of Array.isArray(suite.specs) ? suite.specs : []) {
      if (!spec || spec.ok !== false) continue;
      for (const t of Array.isArray(spec.tests) ? spec.tests : []) {
        for (const r of Array.isArray(t?.results) ? t.results : []) {
          if (r?.status !== "failed" && r?.status !== "timedOut") continue;
          for (const a of Array.isArray(r.attachments) ? r.attachments : []) {
            if (a?.name === "trace" && typeof a.path === "string") {
              out.push({ file: String(spec.file ?? ""), line: Number(spec.line ?? 0), title: String(spec.title ?? ""), path: a.path });
            }
          }
        }
      }
    }
    for (const child of Array.isArray(suite.suites) ? suite.suites : []) walk(child);
  };
  for (const top of Array.isArray(/** @type {any} */ (report)?.suites) ? /** @type {any} */ (report).suites : []) walk(top);
  return out;
}

/**
 * 失敗した試験の trace を destDir へ写す (#1698)。flake の確かめ (--auto-isolation-rerun) の単独の実行は、
 * Playwright の出力先 (frontend/test-results) を消してから走るので、写さないと揺れた試験の trace が消える。
 * 写せなかったもの (ファイルが無いなど) は飛ばす。
 * @param {unknown} report
 * @param {string} destDir
 * @param {(from: string, to: string) => void} [copy]
 * @returns {{ file: string, line: number, title: string, saved: string }[]}
 */
export function preserveFailureTraces(report, destDir, copy = copyFileSync) {
  const traces = collectFailureTraces(report);
  /** @type {{ file: string, line: number, title: string, saved: string }[]} */
  const saved = [];
  if (traces.length === 0) return saved;
  mkdirSync(destDir, { recursive: true });
  traces.forEach((t, i) => {
    const to = join(destDir, `${sanitizeSpecName(`${t.file}:${t.line}`)}-${i + 1}.zip`);
    try { copy(t.path, to); saved.push({ file: t.file, line: t.line, title: t.title, saved: to }); } catch { /* 写せない trace は飛ばす */ }
  });
  return saved;
}

/** 残しておく trace の写しの回数 (.tmp/regression-traces/<時刻>/ の数)。これより古いものは消す */
export const KEEP_TRACE_RUNS = 5;

/**
 * root の下の、照合ごとのフォルダ (<時刻>) を新しい順に keep 個だけ残し、古いものを消す (#1698)。
 * 時刻の名前 (ISO 形式の : と . を - にしたもの) は、文字の順が時刻の順になる。消したフォルダの名前を返す。
 * @param {string} root
 * @param {number} [keep]
 * @param {{ list?: (dir: string) => string[], remove?: (dir: string) => void }} [io]
 * @returns {string[]}
 */
export function pruneTraceRuns(root, keep = KEEP_TRACE_RUNS, io = {}) {
  const list = io.list ?? ((dir) => (existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : []));
  const remove = io.remove ?? ((dir) => rmSync(dir, { recursive: true, force: true }));
  const names = list(root).sort().reverse();
  const old = names.slice(Math.max(0, keep));
  for (const n of old) remove(join(root, n));
  return old;
}

export function extractFailedTests(report) {
  /** @type {FailedTest[]} */
  const failed = [];
  if (!report || typeof report !== "object") return failed;
  const suites = /** @type {any} */ (report).suites;
  if (!Array.isArray(suites)) return failed;

  /** @param {any} suite */
  const walk = (suite) => {
    if (!suite || typeof suite !== "object") return;
    if (Array.isArray(suite.specs)) {
      for (const spec of suite.specs) {
        if (!spec || typeof spec !== "object") continue;
        if (spec.ok !== false) continue;
        const tests = Array.isArray(spec.tests) ? spec.tests : [];
        let status = null;
        let errorMessage = null;
        for (const t of tests) {
          const results = Array.isArray(t?.results) ? t.results : [];
          for (const r of results) {
            if (r?.status === "failed" || r?.status === "timedOut") {
              status = r.status;
              if (!errorMessage) {
                const err = r.error ?? (Array.isArray(r.errors) ? r.errors[0] : null);
                if (err) {
                  errorMessage = typeof err === "string" ? err : (err.message ?? err.value ?? null);
                }
              }
            }
          }
        }
        if (status) {
          failed.push({
            file: typeof spec.file === "string" ? spec.file : "",
            line: typeof spec.line === "number" ? spec.line : 0,
            title: typeof spec.title === "string" ? spec.title : "(no title)",
            status,
            errorMessage,
          });
        }
      }
    }
    if (Array.isArray(suite.suites)) {
      for (const child of suite.suites) walk(child);
    }
  };

  for (const top of suites) walk(top);
  return failed;
}

// ─────────────────────────────────────────────────────────────
// gh issue list 照合
// ─────────────────────────────────────────────────────────────

/**
 * @typedef {Object} IssueRef
 * @property {number} number
 * @property {string} title
 * @property {string} url
 */

/**
 * 課題が、この試験の「落ちること」を書いているか。試験の名前が出ているだけの課題 (これから直す作業の、通す試験の一覧など) は数えない
 * (数えると、別の話の課題があるだけで、新しい失敗が「記録あり」になって通ってしまう)。
 *   - `<spec>:<行>` がある、または
 *   - 題に試験の名前がある、または
 *   - 試験の名前と同じ行に、落ちる・失敗・揺れなどの言葉がある (題に言葉があれば、本文のどこに名前があってもよい)
 */
export function tracesFailure(text, name, line) {
  const FAIL = /落ち|失敗|揺れ|不安定|再現|flak|fail|repro|timeout|timed ?out/i;
  const [title = "", ...body] = text.split("\n");
  if (line && new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:${line}(?!\\d)`).test(text)) return true;
  return title.includes(name) || (FAIL.test(title) && text.includes(name)) || body.some((l) => l.includes(name) && FAIL.test(l));
}

/**
 * gh issue list を spec basename で検索し、title / body に
 * この試験の落ちることを書いた OPEN ISSUE を返す (判定は tracesFailure。名前が出ているだけでは数えない)。
 *
 * GitHub search はトークン化 (`/` で分割等) されるため、search で取得後
 * client side で本文を見て必ず絞る。
 * comment 内まで照合したい場合は別途 `gh issue view --comments` を呼ぶ必要があるが、
 * 現状の規約 (docs/conventions/completion-gate.md §2) では title/body のみを trace 対象とする。
 *
 * @param {string} specFile             spec の相対 path (e.g., "e2e/foo.spec.ts")
 * @param {number} line                 spec の行番号 (0 なら無視)
 * @param {(cmd: string, args: string[]) => string} runGh  injectable for testing
 * @returns {IssueRef[]}
 */
export function findTracingIssues(specFile, line, runGh) {
  const name = basename(specFile);
  if (!name) return [];
  const out = runGh("gh", [
    "issue", "list",
    "--state", "open",
    "--search", name,
    "--json", "number,title,body,url",
    "--limit", "50",
  ]);
  /** @type {Array<{number:number,title:string,body?:string,url:string}>} */
  let issues;
  try {
    issues = JSON.parse(out);
  } catch (err) {
    throw new Error(`gh issue list output was not JSON: ${err.message}`);
  }
  /** @type {IssueRef[]} */
  const matches = [];
  for (const issue of issues) {
    const text = `${issue.title || ""}\n${issue.body || ""}`;
    if (tracesFailure(text, name, line)) {
      matches.push({ number: issue.number, title: issue.title || "", url: issue.url });
    }
  }
  return matches;
}

/**
 * gh issue view <N> --json state --jq .state を呼び、OPEN / CLOSED / null を返す。
 * `--traced <spec>:<issue#>` の手動 trace 検証用 (gate の意図上 CLOSED は trace と認めない)。
 *
 * @param {number} issueNumber
 * @param {(cmd: string, args: string[]) => string} runGh
 * @returns {"OPEN"|"CLOSED"|null}
 */
export function checkIssueState(issueNumber, runGh) {
  try {
    const out = runGh("gh", [
      "issue", "view", String(issueNumber),
      "--json", "state",
      "--jq", ".state",
    ]);
    const trimmed = (out || "").trim().toUpperCase();
    if (trimmed === "OPEN" || trimmed === "CLOSED") return trimmed;
    return null;
  } catch {
    return null;
  }
}

/**
 * gh CLI 実行 (sync)。stderr は捨てる。non-zero exit でも stdout を返す
 * (gh は 0 件ヒットでも 0 exit するため、err 判定は呼び出し側で JSON parse fail に委ねる)。
 *
 * @param {string} cmd
 * @param {string[]} args
 * @returns {string}
 */
function runGhCli(cmd, args) {
  const result = spawnSync(cmd, args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    timeout: 30_000,
  });
  if (result.error) {
    throw new Error(`Failed to run ${cmd}: ${result.error.message}`);
  }
  if (typeof result.status === "number" && result.status !== 0) {
    // gh search が miss でも status 0 のはずだが、念のため err message を含めて throw
    const tail = (result.stderr || "").trim().slice(0, 400);
    throw new Error(`${cmd} exited with status ${result.status}: ${tail}`);
  }
  return result.stdout || "";
}

// ─────────────────────────────────────────────────────────────
// isolation 証跡 / 自動再走
// ─────────────────────────────────────────────────────────────

/**
 * spec path を file system safe な sanitized 名に変換 (証跡 file 名用)。
 * @param {string} spec
 * @returns {string}
 */
export function sanitizeSpecName(spec) {
  return spec.replace(/[^a-zA-Z0-9._-]+/g, "_");
}

/**
 * isolation 証跡 JSON を読み、ISOLATION_REQUIRED_PASS_COUNT 回連続 pass を確認。
 *
 * 証跡 file format:
 *   { "spec": "e2e/foo.spec.ts", "runs": [ { "status": "passed", "duration": 1234 }, ... ] }
 *
 * @param {string} spec
 * @param {string} dir
 * @returns {{ ok: boolean, reason: string, evidencePath: string }}
 */
export function checkIsolationEvidence(spec, dir) {
  const path = join(dir, `isolation-${sanitizeSpecName(spec)}.json`);
  if (!existsSync(path)) {
    return { ok: false, reason: `evidence file not found: ${path}`, evidencePath: path };
  }
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    return { ok: false, reason: `evidence file is not JSON: ${err.message}`, evidencePath: path };
  }
  const runs = Array.isArray(parsed?.runs) ? parsed.runs : null;
  if (!runs || runs.length < ISOLATION_REQUIRED_PASS_COUNT) {
    return {
      ok: false,
      reason: `expected at least ${ISOLATION_REQUIRED_PASS_COUNT} runs, found ${runs?.length ?? 0}`,
      evidencePath: path,
    };
  }
  const lastN = runs.slice(-ISOLATION_REQUIRED_PASS_COUNT);
  const allPass = lastN.every((r) => r?.status === "passed");
  if (!allPass) {
    return {
      ok: false,
      reason: `last ${ISOLATION_REQUIRED_PASS_COUNT} runs not all passed: ${lastN.map((r) => r?.status).join(", ")}`,
      evidencePath: path,
    };
  }
  return { ok: true, reason: `isolation ${ISOLATION_REQUIRED_PASS_COUNT}/${ISOLATION_REQUIRED_PASS_COUNT} pass`, evidencePath: path };
}

/**
 * spec を isolation で 3 回走らせ、証跡 file に書き出す。
 * 既存 evidence が 3 回連続 pass なら skip。
 *
 * @param {string} spec
 * @param {string} dir
 * @param {(cmd: string, args: string[], opts?: {cwd?:string}) => {status: number, stdout: string, stderr: string}} runProc
 * @param {boolean} verbose
 * @returns {{ ok: boolean, reason: string, evidencePath: string }}
 */
export function runIsolationLoop(spec, dir, runProc, verbose) {
  mkdirSync(dir, { recursive: true });
  const evidencePath = join(dir, `isolation-${sanitizeSpecName(spec)}.json`);
  /** @type {Array<{status: string, duration: number, ranAt: string}>} */
  const runs = [];
  for (let i = 1; i <= ISOLATION_REQUIRED_PASS_COUNT; i++) {
    if (verbose) console.error(`  isolation run ${i}/${ISOLATION_REQUIRED_PASS_COUNT}: ${spec}`);
    const r = runProc("npx", [
      "playwright", "test", spec,
      "--workers=1",
      "--reporter=json",
    ], { cwd: FRONTEND_DIR });
    let status = "failed";
    let duration = 0;
    if (r.status === 0) {
      try {
        const report = JSON.parse(r.stdout);
        const fails = extractFailedTests(report);
        if (fails.length === 0) status = "passed";
        duration = report?.stats?.duration ?? 0;
      } catch {
        status = "failed";
      }
    }
    runs.push({ status, duration, ranAt: new Date().toISOString() });
    if (status !== "passed") {
      // fail at any run → cease, write evidence anyway
      writeFileSync(evidencePath, JSON.stringify({ spec, runs }, null, 2));
      return {
        ok: false,
        reason: `isolation run ${i} did not pass (status=${status})`,
        evidencePath,
      };
    }
  }
  writeFileSync(evidencePath, JSON.stringify({ spec, runs }, null, 2));
  return { ok: true, reason: `isolation ${ISOLATION_REQUIRED_PASS_COUNT}/${ISOLATION_REQUIRED_PASS_COUNT} pass`, evidencePath };
}

// ─────────────────────────────────────────────────────────────
// strict-mode 違反検出 (#1346 case C — flake 扱い禁止の機械化)
// ─────────────────────────────────────────────────────────────

/**
 * Playwright の strict-mode locator violation error pattern を検出する。
 *
 * 規約: locator selector が strict-mode に違反する可能性がある fail は
 * 「先行 test の状態残留 + 並列 race」由来の flake ではなく **locator 設計バグ** に
 * 由来する可能性が高く、isolation pass を flake 根拠にすると同じ事象が次の round で
 * 必ず再現する (#1299 Round 12 の `presence-list:110` 事故そのもの)。
 *
 * 本関数が true を返す failure は、--flake + isolation 3x pass 証跡があっても
 * flake-confirmed に降格してはならず、`.first()` / `.last()` / scope 限定の付与
 * または別 ISSUE での実バグ trace を要求する。
 *
 * 検出パターン (Playwright の error message から抽出):
 * - "strict mode violation"   (canonical message)
 * - "resolved to N elements"  (英語 fallback。N が 2 以上のときだけ。strict-mode は locator が
 *                              2 件以上に当たったときだけ起きる。"resolved to 1 element" は
 *                              toHaveCount 等の通常の失敗の経過にも出るので除く)
 * - "strict mode"             (緩めの match、誤検出より見逃し回避を優先)
 *
 * @param {string|null|undefined} errorMessage
 * @returns {boolean}
 */
export function isStrictModeViolation(errorMessage) {
  if (!errorMessage || typeof errorMessage !== "string") return false;
  const lc = errorMessage.toLowerCase();
  if (lc.includes("strict mode violation")) return true;
  if (lc.includes("strict mode")) return true;
  // Playwright の strict-mode error の構造化 message が変わった場合の fallback
  // N が 1 (単数) の場合は strict-mode にならないので除く (#1576 の toHaveCount 失敗の誤判定)
  for (const m of errorMessage.matchAll(/resolved to (\d+) elements?/gi)) {
    if (Number(m[1]) >= 2) return true;
  }
  return false;
}

// ─────────────────────────────────────────────────────────────
// main pipeline
// ─────────────────────────────────────────────────────────────

/**
 * @typedef {Object} Evaluation
 * @property {FailedTest} failed
 * @property {"traced"|"flake-confirmed"|"untraced"} verdict
 * @property {string} detail
 * @property {IssueRef[]} tracingIssues
 */

/**
 * @typedef {Object} Pipeline
 * @property {CliOptions} options
 * @property {(path: string) => unknown} loadReport
 * @property {() => unknown} runRegressionSuite
 * @property {(cmd: string, args: string[]) => string} runGh
 * @property {(cmd: string, args: string[], opts?: {cwd?: string}) => {status: number, stdout: string, stderr: string}} runProc
 */

/**
 * core pipeline. injectable for testing。
 *
 * @param {Pipeline} ctx
 * @returns {{ evaluations: Evaluation[], gateOk: boolean }}
 */
export function evaluate(ctx) {
  const { options, loadReport, runRegressionSuite, runGh, runProc } = ctx;

  let report;
  if (options.autoRun) {
    report = runRegressionSuite();
  } else {
    if (!options.resultsPath) {
      throw new Error("results path is required unless --auto-run is set");
    }
    // stdin ("-" or "/dev/stdin") は loadReport 側で readFileSync(0, "utf8") で処理する
    report = loadReport(options.resultsPath);
  }

  const failed = extractFailedTests(report);
  /** @type {Evaluation[]} */
  const evaluations = [];

  /** flake spec の正規化 (basename / 相対 path 両対応) */
  const flakeSet = new Set();
  for (const s of options.flakeSpecs) {
    flakeSet.add(s);
    flakeSet.add(basename(s));
  }
  /** manual traced: spec 名 (両形態) → issueNumber */
  const tracedManualMap = new Map();
  for (const t of options.tracedSpecs) {
    tracedManualMap.set(t.spec, t.issueNumber);
    tracedManualMap.set(basename(t.spec), t.issueNumber);
  }

  for (const f of failed) {
    const fileKeys = [f.file, basename(f.file)];

    // 1. manual traced (要 issue 番号 + useGh=true 時は OPEN 検証)
    {
      let manualIssue = null;
      for (const k of fileKeys) {
        if (tracedManualMap.has(k)) {
          manualIssue = tracedManualMap.get(k);
          break;
        }
      }
      if (manualIssue !== null) {
        if (options.useGh) {
          const state = checkIssueState(manualIssue, runGh);
          if (state !== "OPEN") {
            evaluations.push({
              failed: f,
              verdict: "untraced",
              detail:
                `--traced #${manualIssue} REJECTED: state=${state ?? "unknown"} (must be OPEN). ` +
                `CLOSED ISSUE は trace と認めない (docs/conventions/completion-gate.md §2)`,
              tracingIssues: [],
            });
            continue;
          }
        }
        evaluations.push({
          failed: f,
          verdict: "traced",
          detail: options.useGh
            ? `manually traced via --traced (#${manualIssue} verified OPEN)`
            : `manually traced via --traced (#${manualIssue}, --no-gh: OPEN unverified)`,
          tracingIssues: [{ number: manualIssue, title: "(via --traced)", url: "" }],
        });
        continue;
      }
    }

    // 2. flake (要証跡)
    if (fileKeys.some((k) => flakeSet.has(k))) {
      // 2a. strict-mode violation は locator 設計バグ由来のため flake 扱いを拒否
      //     (docs/conventions/completion-gate.md §3 — case C 機械化)
      if (isStrictModeViolation(f.errorMessage)) {
        evaluations.push({
          failed: f,
          verdict: "untraced",
          detail:
            "flake claim REJECTED: error indicates strict-mode locator violation — " +
            "isolation pass cannot be used as flake evidence (see docs/conventions/completion-gate.md §3). " +
            "Fix the locator (`.first()` / `.last()` / scope) and trace via OPEN ISSUE.",
          tracingIssues: [],
        });
        continue;
      }
      let result;
      if (options.autoIsolationRerun) {
        result = runIsolationLoop(f.file, options.isolationEvidenceDir, runProc, options.verbose);
      } else {
        result = checkIsolationEvidence(f.file, options.isolationEvidenceDir);
      }
      evaluations.push({
        failed: f,
        verdict: result.ok ? "flake-confirmed" : "untraced",
        detail: result.ok
          ? `flake-confirmed (${result.reason}, evidence: ${result.evidencePath})`
          : `flake claim REJECTED: ${result.reason}`,
        tracingIssues: [],
      });
      continue;
    }

    // 3. gh issue trace
    if (options.useGh) {
      const issues = findTracingIssues(f.file, f.line, runGh);
      if (issues.length > 0) {
        evaluations.push({
          failed: f,
          verdict: "traced",
          detail: `OPEN ISSUE: ${issues.map((i) => `#${i.number}`).join(", ")}`,
          tracingIssues: issues,
        });
        continue;
      }
    }

    evaluations.push({
      failed: f,
      verdict: "untraced",
      detail: options.useGh
        ? "no OPEN ISSUE found referencing this spec"
        : "--no-gh mode and no --traced / --flake mark",
      tracingIssues: [],
    });
  }

  const gateOk = evaluations.every((e) => e.verdict !== "untraced");
  return { evaluations, gateOk, report };
}

// ─────────────────────────────────────────────────────────────
// CLI entry
// ─────────────────────────────────────────────────────────────

function printHelp() {
  // top コメントから抽出するのは面倒なので簡易版を出す
  console.log(`Usage:
  node scripts/verify/regression-trace-check.mjs <results.json> [options]
  node scripts/verify/regression-trace-check.mjs --auto-run [options]
  cat results.json | node scripts/verify/regression-trace-check.mjs - [options]

Options:
  --flake <spec>             failed spec を flake 扱い (isolation 3x pass 証跡必須)
  --auto-run                 regression suite を JSON reporter で先に走らせる (推奨)
  --auto-isolation-rerun     --flake 指定 spec を自動 isolation 3 回再走
  --isolation-evidence-dir   証跡 dir (default: frontend/test-results)
  --no-gh                    gh CLI 呼び出し skip (オフライン / test 用)
  --traced <spec>:<issue#>   手動 trace mark (issue 番号必須 + useGh 時 OPEN 検証)
                             例: --traced e2e/foo.spec.ts:1342
  --max-skipped-ratio <0-1>  skip の割合の上限 (既定 0.3)。超えると失敗 (backend 未起動の見逃しを防ぐ)
  --keep-workspaces          通っても、E2E の試験用のワークスペース (.tmp/e2e-workspaces) を消さない
  --save-report <path>       読んだ Playwright の JSON の結果を、このファイルにも保存する (--auto-run の結果を、あとで見返す・PR に示すため)
  --json                     JSON 出力
  --verbose, -v              詳細出力
  --help, -h                 このヘルプ

Exit codes:
  0  全 failure が trace 済 or flake 確認済
  1  trace なし fail が 1 件以上
  2  入力 / 設定エラー

詳細: scripts/verify/regression-trace-check.mjs top コメント参照。`);
}

/**
 * 照合するコミット (と、コミットしていない変更の有無) の 1 行。git が使えないときは、そう書く
 * @returns {string}
 */
export function describeCommit(run = (args) => execFileSync("git", args, { cwd: REPO_ROOT, encoding: "utf8" })) {
  try {
    const head = run(["log", "-1", "--format=%h %s"]).trim();
    const dirty = run(["status", "--porcelain", "--untracked-files=no"]).trim() !== "";
    return `照合するコミット: ${head}${dirty ? " (コミットしていない変更あり)" : ""}`;
  } catch {
    return "照合するコミット: (git で読めませんでした)";
  }
}

/**
 * @param {string} path
 * @returns {unknown}
 */
function loadReportFromFile(path) {
  if (path === "-" || path === "/dev/stdin") {
    return JSON.parse(readFileSync(0, "utf8"));
  }
  const resolved = resolve(REPO_ROOT, path);
  return JSON.parse(readFileSync(resolved, "utf8"));
}

/**
 * @returns {unknown}
 */
function runRegressionSuiteImpl() {
  const r = spawnSync(
    "npx",
    // 失敗した試験だけ trace を残す (設定は on-first-retry で、照合は retry 0 なので、そのままでは残らない。#1698)。
    // HARMONY_E2E_TRACE=failure で、playwright.config.ts が画面の連続写真 (screenshots) と sources を省いた軽い trace にする
    ["playwright", "test", "--grep", "@regression", "--reporter=json"],
    { cwd: FRONTEND_DIR, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, HARMONY_E2E_TRACE: "failure" } },
  );
  if (r.error) {
    throw new Error(`Failed to run playwright: ${r.error.message}`);
  }
  // playwright は fail 時に non-zero で抜けるが JSON は stdout に出る
  return JSON.parse(r.stdout);
}

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {{cwd?: string}} [opts]
 */
function runProcImpl(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd ?? REPO_ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return {
    status: typeof r.status === "number" ? r.status : (r.error ? 127 : 1),
    stdout: r.stdout || "",
    stderr: r.stderr || "",
  };
}

/**
 * エラーの本文から、色の符号を除いた最初の空でない行を返す (長すぎる行は切る)。
 * @param {string | null | undefined} message
 * @returns {string | null}
 */
export function firstErrorLine(message) {
  if (typeof message !== "string") return null;
  // eslint-disable-next-line no-control-regex -- 端末の色の符号 (ESC [ … m) を除くため
  const plain = message.replace(/\u001b\[[0-9;]*m/g, "");
  const line = plain.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0);
  if (!line) return null;
  return line.length > 200 ? `${line.slice(0, 200)}…` : line;
}

/**
 * @param {Evaluation[]} evaluations
 * @param {boolean} gateOk
 * @param {boolean} jsonOutput
 * @param {{ file: string, line: number, title: string, saved: string }[]} [traces]
 */
function emitReport(evaluations, gateOk, jsonOutput, traces = []) {
  if (jsonOutput) {
    console.log(JSON.stringify({
      gateOk,
      // 失敗した試験の trace の写し (--auto-run のとき。#1698)
      traces: traces.map((t) => ({ file: t.file, line: t.line, title: t.title, path: t.saved })),
      summary: {
        total: evaluations.length,
        traced: evaluations.filter((e) => e.verdict === "traced").length,
        flakeConfirmed: evaluations.filter((e) => e.verdict === "flake-confirmed").length,
        untraced: evaluations.filter((e) => e.verdict === "untraced").length,
      },
      evaluations: evaluations.map((e) => ({
        file: e.failed.file,
        line: e.failed.line,
        title: e.failed.title,
        status: e.failed.status,
        verdict: e.verdict,
        detail: e.detail,
        tracingIssues: e.tracingIssues,
        errorFirstLine: firstErrorLine(e.failed.errorMessage),
      })),
    }, null, 2));
    return;
  }
  if (evaluations.length === 0) {
    console.log("✓ No failed tests in report — gate PASS.");
    return;
  }
  console.log(`⚠ ${evaluations.length} failed tests detected:`);
  for (const e of evaluations) {
    const icon = e.verdict === "untraced" ? "✗" : "✓";
    const tag =
      e.verdict === "traced" ? "TRACED"
      : e.verdict === "flake-confirmed" ? "FLAKE confirmed"
      : "UNTRACED";
    console.log(`  ${icon} ${e.failed.file}:${e.failed.line} [${e.failed.status}] — ${tag}: ${e.detail}`);
    // 失敗の要点 (エラーの 1 行目)。全件の実行でだけ落ちる試験を、あとで調べられるように残す (#1627)
    const first = firstErrorLine(e.failed.errorMessage);
    if (first) console.log(`      ↳ ${first}`);
  }
  const summary = {
    traced: evaluations.filter((e) => e.verdict === "traced").length,
    flake: evaluations.filter((e) => e.verdict === "flake-confirmed").length,
    untraced: evaluations.filter((e) => e.verdict === "untraced").length,
  };
  console.log(
    `\nResult: ${summary.traced} traced, ${summary.flake} flake-confirmed, ${summary.untraced} UNTRACED → gate ${gateOk ? "PASS" : "FAILED"}.`,
  );
}

/** CLI entry — `node scripts/verify/regression-trace-check.mjs ...` で直接起動された時のみ走る */
async function main() {
  /** @type {CliOptions} */
  let opt;
  try {
    opt = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`Error: ${err.message}`);
    printHelp();
    process.exit(2);
  }
  if (opt.help) {
    printHelp();
    process.exit(0);
  }
  if (!opt.autoRun && !opt.resultsPath) {
    console.error("Error: results.json path or --auto-run is required.");
    printHelp();
    process.exit(2);
  }

  // 何を照合したかを、出力の先頭に残す (log を PR に示したとき、どのコミットの結果かを確かめられるように。#1627)
  if (opt.autoRun && !opt.jsonOutput) console.log(describeCommit());

  /** @type {{ file: string, line: number, title: string, saved: string }[]} */
  let keptTraces = [];
  try {
    const result = evaluate({
      options: opt,
      loadReport: loadReportFromFile,
      // --auto-run の結果は標準出力から読むだけで残らないので、頼まれたらファイルにも残す (照合の結果を PR に示すため。#1627)。
      // 失敗の確かめ (gh など) で止まっても残るよう、走らせた直後に書く
      runRegressionSuite: () => {
        const report = runRegressionSuiteImpl();
        if (opt.saveReportPath && report) {
          mkdirSync(dirname(opt.saveReportPath), { recursive: true });
          writeFileSync(opt.saveReportPath, JSON.stringify(report), "utf8");
          if (!opt.jsonOutput) console.log(`Playwright の結果を保存しました: ${opt.saveReportPath}`);
        }
        // 失敗した試験の trace を、flake の確かめの単独の実行に消される前に .tmp/regression-traces/ へ写す (#1698)
        // 写しは、新しい照合の KEEP_TRACE_RUNS 回分だけ残す (溜まり続けないように)
        const stamp = new Date().toISOString().replace(/[:.]/g, "-");
        const traceRoot = resolve(REPO_ROOT, ".tmp", "regression-traces");
        keptTraces = preserveFailureTraces(report, join(traceRoot, stamp));
        pruneTraceRuns(traceRoot);
        if (!opt.jsonOutput) for (const k of keptTraces) console.log(`失敗した試験の trace: ${k.file}:${k.line} → ${k.saved} (npx playwright show-trace で開く)`);
        return report;
      },
      runGh: runGhCli,
      runProc: runProcImpl,
    });
    // 失敗が無くても、動いていない実行 (全部 skip・skip が多すぎる) は通さない
    const sum = runSummary(result.report);
    const problem = skipProblem(sum, opt.maxSkippedRatio);
    if (opt.jsonOutput && problem) {
      // JSON でも、判定 (gateOk) と理由を食い違わせない
      console.log(JSON.stringify({ gateOk: false, skipProblem: problem, run: sum, evaluations: result.evaluations.length, traces: keptTraces.map((t) => ({ file: t.file, line: t.line, title: t.title, path: t.saved })) }, null, 2));
      process.exit(1);
    }
    emitReport(result.evaluations, result.gateOk, opt.jsonOutput, keptTraces);
    if (sum && !opt.jsonOutput) console.log(`実行の内訳: 通過 ${sum.passed} / skip ${sum.skipped} / 失敗 ${sum.failed} (計 ${sum.total} 件)`);
    if (problem) {
      console.error(`✗ ${problem} → gate FAILED.`);
      process.exit(1);
    }
    // 通ったら、E2E が残した試験用のワークスペース (.tmp/e2e-workspaces) を消す。途中で止めた実行の残りがたまって、数 GB になっていた (#1611)。
    // 失敗したときは、調べるために残す。--keep-workspaces で、通っても残す
    if (result.gateOk && opt.autoRun && !opt.keepWorkspaces) {
      const dir = resolve(REPO_ROOT, ".tmp", "e2e-workspaces");
      const say = (m) => { if (!opt.jsonOutput) console.log(m); };
      // 同じフォルダで、別の E2E が動いていることがある (dev server を使い回す設定なので、並行して動かせる)。そのワークスペースまで消さないよう、
      // この作業フォルダの dev server (本体は 5173) か backend (本体は 5179) がまだ応答するなら、消さない。この実行が起動したサーバは、Playwright が終わるときに止めている
      // (口は作業フォルダごと。#1703、scripts/lib/dev-ports.mjs)
      const ports = devPorts({ cwd: REPO_ROOT });
      if (portInUse(ports.frontend) || portInUse(ports.backend)) say("E2E の試験用のワークスペースは消していません (dev server か backend がまだ動いています。ほかの E2E が使っているかもしれません)。あとで npm run clean:tmp -- --apply で消せます");
      else {
        try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); say("E2E の試験用のワークスペース (.tmp/e2e-workspaces) を消しました"); }
        catch (e) { say(`E2E の試験用のワークスペースを消せませんでした (${e.message})。npm run clean:tmp -- --apply で消せます`); }
      }
    }
    process.exit(result.gateOk ? 0 : 1);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    if (opt.verbose) console.error(err.stack);
    process.exit(2);
  }
}

// import される時 (test から) は main() を起動しない
const invokedDirectly = (() => {
  try {
    return resolve(process.argv[1] ?? "") === resolve(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();
if (invokedDirectly) {
  main();
}
