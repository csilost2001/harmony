#!/usr/bin/env node
/**
 * tz-check — 単体試験を、複数のタイムゾーンで動かす (時刻・日付に依存する試験とコードを見つける)。
 *
 * 開発は日本時間 (JST) で行うが、配布 image・CI・利用者の PC は UTC やほかの地域のことがある。「今日の日付」「期限の判定」「ファイル名の日付」は、
 * タイムゾーンで 1 日ずれる。JST でだけ通る試験は、UTC の 0〜9 時に落ちる。
 *
 * 動かすタイムゾーン: UTC / Asia/Tokyo (+9) / America/Los_Angeles (-8/-7。夏時間あり) / Pacific/Kiritimati (+14。日付が最も先)
 * 使い方: npm run test:tz [-- --only backend|frontend] [-- --tz UTC,Asia/Tokyo]
 * `npm run check` には含めない (単体試験を 4 回動かすので、約 4 分かかる)。日付・時刻を扱う変更のあとと、リリースの前に動かす。
 */
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_ZONES = ["UTC", "Asia/Tokyo", "America/Los_Angeles", "Pacific/Kiritimati"];

export function parseArgs(argv) {
  const opt = { zones: DEFAULT_ZONES, only: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--tz") opt.zones = String(argv[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (argv[i] === "--only") { const v = argv[++i]; if (v !== "backend" && v !== "frontend") throw new Error("--only は backend か frontend"); opt.only = v; }
    else throw new Error(`知らない引数: ${argv[i]}`);
  }
  if (opt.zones.length === 0) throw new Error("--tz にタイムゾーンを 1 つ以上指定してください (例: UTC,Asia/Tokyo)");
  return opt;
}

/** vitest の出力から、件数の行と失敗した試験の行を取り出す */
export function summarize(output) {
  const lines = output.split("\n");
  const tests = lines.find((l) => /^\s*Tests\s/.test(l))?.trim() ?? "(件数の行なし)";
  const failed = lines.filter((l) => /^\s*(FAIL|×)\s/.test(l)).map((l) => l.trim()).slice(0, 20);
  return { tests, failed };
}

function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  let opt;
  try { opt = parseArgs(process.argv.slice(2)); } catch (e) { console.error(`Error: ${e.message}`); process.exit(2); }
  const targets = ["backend", "frontend"].filter((t) => !opt.only || opt.only === t);
  let bad = 0;
  for (const tz of opt.zones) {
    for (const t of targets) {
      const r = spawnSync("npx", ["vitest", "run"], { cwd: path.join(root, t), env: { ...process.env, TZ: tz }, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, shell: process.platform === "win32" }); // Windows では npx が npx.cmd なので、shell 経由で起動する
      const s = summarize(`${r.stdout ?? ""}\n${r.stderr ?? ""}`);
      const ok = r.status === 0;
      if (!ok) bad++;
      console.log(`${ok ? "✓" : "✗"} TZ=${tz.padEnd(22)} ${t.padEnd(9)} ${s.tests}`);
      for (const f of s.failed) console.log(`    ${f}`);
    }
  }
  if (bad) { console.error(`\n${bad} 個の組み合わせで失敗しました。タイムゾーンで結果が変わる試験 (またはコード) があります。Date の「地域の時刻」(getDate・toLocaleDateString など) を使っている所を、UTC か、渡された日付で計算するように直してください`); process.exit(1); }
  console.log("\nどのタイムゾーンでも通りました");
}

if (path.resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) main();
