#!/usr/bin/env node
/**
 * export-validation — ワークスペースの設計データから、入力の検証のコードを書き出す (#1647)。
 * サーバ (class-validator の DTO) と画面 (依存の無い確かめの関数)。同じ設計からは同じ出力になる。
 *
 * 使い方:
 *   node scripts/export-validation.mjs <workspace-dir> --out <dir>
 *     --out  出力先。backend/ frontend/ と validation-report.md を書く (同じ名前のファイルは上書き。ほかは消さない)
 */
import fs from "node:fs";
import path from "node:path";
import { generateValidation } from "@harmony/shared";
import { loadWorkspaceInputOrExit } from "./lib/load-workspace.mjs";

const args = process.argv.slice(2);
const outAt = args.indexOf("--out");
const out = outAt >= 0 ? args[outAt + 1] : undefined;
const dir = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--out");
if (!dir || !out) {
  console.error("usage: export-validation.mjs <workspace-dir> --out <dir>");
  process.exit(2);
}

const loaded = loadWorkspaceInputOrExit(dir, (m) => console.error(m));
if (!loaded) { console.error(`harmony.json が読めません: ${dir}`); process.exit(2); }
// 読めないファイルがあると、その分の検証が黙って抜けるので、書き出さない
if (loaded.problems.some((p) => p.severity === "error")) process.exit(1);

const result = generateValidation(loaded.input);
for (const f of result.files) {
  const file = path.join(out, f.path);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, f.content);
}
for (const p of result.problems) console.error(`警告: ${p}`);
console.log(`書き出しました: ${out} (DTO ${result.dtos} 件 / 画面 ${result.screens} 件 / Service に書く確かめ ${result.manual} 件。validation-report.md を読んでください)`);
