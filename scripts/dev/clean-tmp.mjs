#!/usr/bin/env node
/**
 * clean-tmp — `.tmp/` の、作り直せるものを消す (改善提案 50 件 第 5 弾、#1611)。
 *
 * `.tmp/` には、E2E の試験用のワークスペース・カバレッジ・ビルドの確認・スクリーンショットがたまる (E2E を途中で止めると、試験用のワークスペースが残る。
 * 数 GB になっていた)。消してよいもの (コマンドで作り直せるもの) だけを消す。人の作業の跡 (html-qa の議題と回答・レビューの出力・worktree) は消さない。
 *
 * 使い方:
 *   npm run clean:tmp              消すものと大きさを出す (消さない)
 *   npm run clean:tmp -- --apply   実際に消す
 *   npm run clean:tmp -- --apply --screenshots   スクリーンショット (.tmp/screenshots) も消す
 * E2E・dev server が動いている間は、動かさない (使っているワークスペースを消してしまう)。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** いつでも消してよいもの (名前 → 何で作り直せるか) */
export const REGENERABLE = {
  "e2e-workspaces": "E2E が、実行のたびに作る試験用のワークスペース",
  "shots-ws": "npm run ui:shots / docs:shots が作る撮影用のワークスペース",
  "bundle-check": "npm run check の「ビルドサイズの予算」が作るビルド",
  coverage: "npm run coverage / coverage:changed の結果",
  "cov-handlers": "カバレッジの一時の結果",
  perf: "性能の確認用の大きなワークスペース (scripts/dev/make-large-workspace.mjs)",
};
/** --screenshots を付けたときだけ消すもの */
export const OPTIONAL = { screenshots: "npm run ui:shots の出力 (見比べに使っていることがある)" };
/** 消さないもの (人の作業の跡。ここに無い名前も、消さない) */
export const KEEP = ["html-qa", "review-cache", "worktrees"];

export function dirSize(p) {
  let total = 0;
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const f = path.join(d, e.name);
      if (e.isSymbolicLink()) continue; // リンクの先は数えない・たどらない
      if (e.isDirectory()) walk(f);
      else { try { total += fs.statSync(f).size; } catch { /* 消えた */ } }
    }
  };
  walk(p);
  return total;
}

export const human = (n) => (n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(0)} MB` : `${Math.ceil(n / 1024)} KB`);

/** 消す対象の一覧 (.tmp の直下にあるものだけ。リンクは対象にしない) */
export function planClean(tmpDir, { screenshots = false } = {}) {
  const names = { ...REGENERABLE, ...(screenshots ? OPTIONAL : {}) };
  const out = [];
  for (const [name, why] of Object.entries(names)) {
    const p = path.join(tmpDir, name);
    let st;
    try { st = fs.lstatSync(p); } catch { continue; }
    if (!st.isDirectory()) continue;
    out.push({ name, path: p, why, bytes: dirSize(p) });
  }
  return out;
}

export function applyClean(plan) {
  let freed = 0;
  for (const t of plan) {
    fs.rmSync(t.path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    freed += t.bytes;
  }
  return freed;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const args = process.argv.slice(2);
  const unknown = args.filter((a) => !["--apply", "--screenshots"].includes(a));
  if (unknown.length) { console.error(`知らない引数: ${unknown.join(" ")} (--apply / --screenshots)`); process.exit(2); }
  const plan = planClean(path.join(root, ".tmp"), { screenshots: args.includes("--screenshots") });
  if (plan.length === 0) { console.log(".tmp/ に、消せるものはありません"); process.exit(0); }
  for (const t of plan) console.log(`${human(t.bytes).padStart(9)}  .tmp/${t.name}  — ${t.why}`);
  const total = plan.reduce((n, t) => n + t.bytes, 0);
  if (!args.includes("--apply")) { console.log(`\n合計 ${human(total)}。消すには: npm run clean:tmp -- --apply  (E2E・dev server が動いていないときに)`); process.exit(0); }
  console.log(`\n${human(applyClean(plan))} を消しました (残したもの: ${KEEP.map((k) => `.tmp/${k}`).join("・")} ほか)`);
}
