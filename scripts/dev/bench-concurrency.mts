#!/usr/bin/env tsx
/**
 * bench-concurrency — 重い読み取りをいっせいに N 本出したとき、軽い操作 (1 件の読み書き) の応答が、どれだけ待たされるかを測る (#1557 の 51)。
 *
 * 使い方:
 *   node scripts/dev/make-large-workspace.mjs examples/retail .tmp/perf/retail-x100 100
 *   npx tsx scripts/dev/bench-concurrency.mts .tmp/perf/retail-x100 [本数 ...]   (既定: 1 4 20 50)
 *
 * 重い読み取り: 本文検索 (語を変えて、使い回しを避ける)・スキーマ違反の検査・ファイルの健全性。
 * 軽い操作: テーブル 1 件を読んで、同じ中身を書き戻す (保存の代わり)。重い読み取りが走っている間に、50 ms ごとに繰り返し、応答の最大・p95 を出す。
 */
import fs from "node:fs";
import path from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { collectSchemaIssues } from "../../backend/src/schemaIssues.js";
import { scanWorkspaceHealth } from "../../backend/src/workspaceHealth.js";
import { searchDesign } from "../../backend/src/designSearch.js";

const root = path.resolve(process.argv[2] ?? "");
if (!process.argv[2] || !fs.existsSync(path.join(root, "harmony.json"))) { console.error("使い方: bench-concurrency.mts <ワークスペース> [本数 ...]"); process.exit(2); }
const counts = process.argv.slice(3).map(Number).filter((n) => n > 0);
if (!counts.length) counts.push(1, 4, 20, 50);
const dir = path.join(root, JSON.parse(fs.readFileSync(path.join(root, "harmony.json"), "utf-8")).dataDir ?? "harmony", "tables");
const file = path.join(dir, fs.readdirSync(dir).filter((x) => x.endsWith(".json"))[0]);
const ms = (n: number) => `${Math.round(n)} ms`;
const heavy = (i: number) => [() => searchDesign(root, `在庫引当${i}`, 30), () => collectSchemaIssues(root), () => scanWorkspaceHealth(root)][i % 3]();
const light = async () => { const s = performance.now(); const b = await fs.promises.readFile(file); await fs.promises.writeFile(file, b); return performance.now() - s; };

await heavy(0); // 暖機 (ファイルの読み込みの初回の差を除く)
const base: number[] = []; for (let i = 0; i < 20; i++) base.push(await light());
console.log(`軽い操作 (何も走っていない): 中央 ${ms(base.sort((a, b) => a - b)[10])} / 最大 ${ms(base[19])}`);
console.log("本数 | 重い読み取りの全部が終わるまで | 軽い操作 (回数) の中央・p95・最大 | イベントループの最大の停止 | 最大のメモリ(RSS)");
for (const n of counts) {
  const lat: number[] = []; let done = false; let peak = 0;
  const h = monitorEventLoopDelay({ resolution: 5 }); h.enable();
  const start = performance.now();
  const all = Promise.all(Array.from({ length: n }, (_, i) => heavy(i))).finally(() => { done = true; });
  while (!done) { lat.push(await light()); peak = Math.max(peak, process.memoryUsage().rss); await new Promise((r) => setTimeout(r, 50)); }
  await all; h.disable();
  const total = performance.now() - start;
  lat.sort((a, b) => a - b);
  console.log(`${String(n).padStart(3)} | ${ms(total).padStart(9)} | ${ms(lat[Math.floor(lat.length / 2)])} / ${ms(lat[Math.floor(lat.length * 0.95)])} / ${ms(lat[lat.length - 1])} (${lat.length} 回) | ${ms(h.max / 1e6)} | ${Math.round(peak / 1048576)} MB`);
}
