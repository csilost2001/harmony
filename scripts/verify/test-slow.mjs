#!/usr/bin/env node
/**
 * test-slow — 単体試験 (vitest。shared・frontend・backend) の、遅い試験・遅いファイルの上位を一覧にする (#1557 の 34)。
 * どこを直せば `npm run check` の単体試験の時間が縮むかを見る道具。毎回は流さない (`npm run check` には入れない)。
 *
 * 使い方:
 *   npm run test:slow                          3 つの workspace の vitest を流し、遅い順の上位 20 件 (試験・ファイル) を出す
 *   npm run test:slow -- --top 40              上位の件数を変える
 *   npm run test:slow -- --only backend,shared  流す workspace を絞る (shared・frontend・backend)
 *   npm run test:slow -- --no-run              流さず、前回の結果 (.tmp/test-slow/<workspace>.json) から出し直す
 * 出力: 端末の表と、.tmp/test-slow/ の JSON (<workspace>.json = vitest の生の結果、summary.json = 上位の一覧。あとで比べられる)。
 * vitest は --reporter=json --outputFile で流す (新しい依存なし)。
 */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

export const WORKSPACES = ["shared", "frontend", "backend"];
export const DEFAULT_TOP = 20;

/** 引数を読む。不正なら { error } */
export function parseSlowArgs(argv) {
  const out = { top: DEFAULT_TOP, only: [...WORKSPACES], run: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--top") {
      const n = Number(argv[++i]);
      if (!Number.isInteger(n) || n < 1) return { error: "--top は 1 以上の整数で指定してください" };
      out.top = n;
    } else if (a === "--only") {
      const names = String(argv[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
      const unknown = names.filter((n) => !WORKSPACES.includes(n));
      if (names.length === 0 || unknown.length) return { error: `--only は ${WORKSPACES.join(",")} のどれか (コンマ区切り) で指定してください${unknown.length ? ` (知らない名前: ${unknown.join(",")})` : ""}` };
      out.only = names;
    } else if (a === "--no-run") out.run = false;
    else return { error: `知らない引数です: ${a} (--top N / --only a,b / --no-run)` };
  }
  return out;
}

const toMs = (v) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
/** 作業フォルダ (workspace) からの相対のパスにする (区切りは /) */
const rel = (workspaceDir, file) => (workspaceDir && file.startsWith(workspaceDir) ? path.relative(workspaceDir, file) : file).split(path.sep).join("/");

/**
 * vitest の JSON の結果 (jest 互換: testResults[].assertionResults[]) から、試験 1 件ごとの一覧とファイルごとの一覧を作る。
 * - 試験: { workspace, file, name, ms, status }
 * - ファイル: { workspace, file, tests, testMs (試験の時間の合計), wallMs (ファイルの開始から終わりまで) }
 */
export function summarizeReport(workspace, report, workspaceDir = "") {
  const tests = [], files = [];
  for (const f of report?.testResults ?? []) {
    const file = rel(workspaceDir, String(f.name ?? ""));
    let testMs = 0, count = 0;
    for (const a of f.assertionResults ?? []) {
      const ms = toMs(a.duration);
      testMs += ms; count++;
      tests.push({ workspace, file, name: String(a.fullName ?? ([...(a.ancestorTitles ?? []), a.title].join(" "))), ms, status: String(a.status ?? "") });
    }
    files.push({ workspace, file, tests: count, testMs, wallMs: Math.max(toMs(f.endTime) - toMs(f.startTime), 0) });
  }
  return { tests, files };
}

/** 時間の長い順に、上位 n 件 (同じ時間は、workspace・ファイル・名前の順で決まった並びにする) */
export function topSlowest(items, key, n) {
  return [...items].sort((a, b) => b[key] - a[key] || a.workspace.localeCompare(b.workspace) || a.file.localeCompare(b.file) || String(a.name ?? "").localeCompare(String(b.name ?? ""))).slice(0, n);
}

const secs = (ms) => (ms / 1000).toFixed(2).padStart(7);
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** 端末に出す表 (文字列) */
export function formatTables({ tests, files }, top) {
  const lines = [];
  lines.push(`遅い試験 上位 ${Math.min(top, tests.length)} (試験 1 件ごと。秒):`);
  for (const t of topSlowest(tests, "ms", top)) lines.push(`  ${secs(t.ms)} 秒  ${t.workspace.padEnd(8)} ${t.file}  › ${clip(t.name, 90)}`);
  lines.push("");
  lines.push(`遅いファイル 上位 ${Math.min(top, files.length)} (ファイルごと。全体 = ファイルの開始から終わりまで / 試験 = 試験の時間の合計。秒):`);
  for (const f of topSlowest(files, "wallMs", top)) lines.push(`  全体 ${secs(f.wallMs)}  試験 ${secs(f.testMs)}  ${String(f.tests).padStart(4)} 件  ${f.workspace.padEnd(8)} ${f.file}`);
  return lines.join("\n");
}

/** .tmp/test-slow/summary.json に書く内容 (あとで比べられるように、上位と合計) */
export function buildSummary({ tests, files }, top, at = new Date().toISOString()) {
  const sum = (xs, k) => xs.reduce((s, x) => s + x[k], 0);
  return {
    at, top,
    totals: { files: files.length, tests: tests.length, testMs: Math.round(sum(files, "testMs")), wallMs: Math.round(sum(files, "wallMs")) },
    byWorkspace: Object.fromEntries(WORKSPACES.map((w) => [w, { files: files.filter((f) => f.workspace === w).length, tests: files.filter((f) => f.workspace === w).reduce((s, f) => s + f.tests, 0), testMs: Math.round(sum(files.filter((f) => f.workspace === w), "testMs")), wallMs: Math.round(sum(files.filter((f) => f.workspace === w), "wallMs")) }]).filter(([, v]) => v.files > 0)),
    slowestTests: topSlowest(tests, "ms", top).map((t) => ({ ...t, ms: Math.round(t.ms) })),
    slowestFiles: topSlowest(files, "wallMs", top).map((f) => ({ ...f, testMs: Math.round(f.testMs), wallMs: Math.round(f.wallMs) })),
  };
}

// ── 実行 ───────────────────────────────────────────────────────────────

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const args = parseSlowArgs(process.argv.slice(2));
  if (args.error) { console.error(args.error); process.exit(2); }
  const outDir = path.join(root, ".tmp", "test-slow");
  fs.mkdirSync(outDir, { recursive: true });
  const all = { tests: [], files: [] };
  let failed = false;
  for (const w of args.only) {
    const dir = path.join(root, w), out = path.join(outDir, `${w}.json`);
    if (args.run) {
      console.log(`${w}: vitest を流しています…`);
      const r = spawnSync("npx", ["vitest", "run", "--reporter=json", `--outputFile=${out}`], { cwd: dir, stdio: ["ignore", "ignore", "inherit"], shell: process.platform === "win32" });
      if (!fs.existsSync(out)) { console.error(`${w}: 結果の JSON ができませんでした (vitest が起動しなかった・途中で止まった)`); process.exit(1); }
      if (r.status !== 0) { failed = true; console.error(`${w}: 失敗した試験があります (時間は出します。直してから比べてください)`); }
    } else if (!fs.existsSync(out)) { console.error(`${out} がありません (--no-run を外して流してください)`); process.exit(2); }
    const part = summarizeReport(w, JSON.parse(fs.readFileSync(out, "utf8")), dir + path.sep);
    all.tests.push(...part.tests); all.files.push(...part.files);
  }
  console.log(`\n${formatTables(all, args.top)}`);
  const summary = buildSummary(all, args.top);
  fs.writeFileSync(path.join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  console.log(`\n試験 ${summary.totals.tests} 件・ファイル ${summary.totals.files} 件 / 試験の時間の合計 ${(summary.totals.testMs / 1000).toFixed(1)} 秒 / ファイルの全体の合計 ${(summary.totals.wallMs / 1000).toFixed(1)} 秒 (並べて流すので、実際の経過より長い)`);
  console.log(`JSON: ${path.relative(root, path.join(outDir, "summary.json"))} (生の結果は同じフォルダの <workspace>.json)`);
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
