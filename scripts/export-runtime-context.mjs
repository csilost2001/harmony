#!/usr/bin/env node
/**
 * export-runtime-context — 処理フローの式の名前空間 (@identity / @request / @setting / @fn) の読み替えを書き出す (#1648)。
 * 対象は TypeScript の NestJS (Prisma)。同じ設計からは同じ出力になる。
 *
 * 使い方:
 *   node scripts/export-runtime-context.mjs <workspace-dir> --out <dir>
 *     --out  出力先 (server の根)。src/common/ と runtime-context-report.md を書く。
 *            生成したファイルは上書きする。手書きの雛形 (src/common/fn.handwritten.ts) は、無いときだけ書く
 */
import fs from "node:fs";
import path from "node:path";
import { generateRuntimeContext } from "@harmony/shared";
import { loadWorkspaceInputOrExit } from "./lib/load-workspace.mjs";

const args = process.argv.slice(2);
const outAt = args.indexOf("--out");
const out = outAt >= 0 ? args[outAt + 1] : undefined;
const dir = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--out");
if (!dir || !out) {
  console.error("usage: export-runtime-context.mjs <workspace-dir> --out <dir>");
  process.exit(2);
}

const loaded = loadWorkspaceInputOrExit(dir, (m) => console.error(m));
if (!loaded) { console.error(`harmony.json が読めません: ${dir}`); process.exit(2); }
// 読めないファイルがあると、その分の設定・関数が黙って抜けるので、書き出さない
if (loaded.problems.some((p) => p.severity === "error")) process.exit(1);

const result = generateRuntimeContext(loaded.input);
const kept = [];
for (const f of result.files) {
  const file = path.join(out, f.path);
  if (f.writeOnce && fs.existsSync(file)) { kept.push(f.path); continue; }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, f.content);
}
for (const p of result.problems) console.error(`警告: ${p}`);
for (const k of kept) console.error(`残しました (手書き): ${k}`);
console.log(`書き出しました: ${out} (設定 ${result.settings} キー / 標準の関数 ${result.standardFunctions.length} / 手書きの関数 ${result.handwrittenFunctions.length}。runtime-context-report.md を読んでください)`);
