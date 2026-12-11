#!/usr/bin/env node
/**
 * export-db-functions — ワークスペースの DB の関数 (汎用定義 db-function) を、CREATE OR REPLACE FUNCTION の SQL に書き出す (#1687)。
 * 対象は PostgreSQL だけ。移行に入れる手順は ai-skills/generate-code/SKILL.md。
 *
 * 使い方:
 *   node scripts/export-db-functions.mjs <workspace-dir> [--out <file>] [--name <関数の名前>]
 *     --out   ファイルに書く (省略すると標準出力)
 *     --name  その関数だけに絞る (複数指定可)
 * 並びは名前の順。終了コード: 0 = 書き出した (関数が無いときも 0 で、空の出力) / 2 = 使い方・読めない / 1 = 書き出せない関数がある (書き出さない)
 */
import fs from "node:fs";
import { dbFunctionProblems, dbFunctionsToSql } from "@harmony/shared";
import { loadWorkspaceInput } from "./lib/load-workspace.mjs";

const args = process.argv.slice(2);
const VALUE_OPTS = new Set(["--out", "--name"]);
const dir = args.find((a, i) => !a.startsWith("--") && !VALUE_OPTS.has(args[i - 1]));
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const all = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
if (!dir) { console.error("usage: export-db-functions.mjs <workspace-dir> [--out file] [--name 関数の名前]"); process.exit(2); }
const loaded = loadWorkspaceInput(dir, (m) => console.error(m));
if (!loaded) { console.error(`harmony.json が読めません: ${dir}`); process.exit(2); }

const only = all("--name");
const fns = (loaded.input.genericDefinitions ?? []).filter((g) => g.kind === "db-function" && (only.length === 0 || only.includes(g.name)));
for (const n of only) if (!fns.some((g) => g.name === n)) console.error(`警告: DB の関数「${n}」がありません`);
let bad = 0;
for (const g of fns) for (const p of dbFunctionProblems(g)) { console.error(`✗ DB の関数「${g.name}」: ${p}`); bad++; }
// 名前が重なると、あとの定義が前の定義を上書きする (オーバーロードは、いまは許さない)
const seen = new Map();
for (const g of fns) { const k = g.name.toLowerCase(); if (seen.has(k)) { console.error(`✗ DB の関数「${g.name}」: 同じ名前の関数が 2 つあります (${seen.get(k)}・${g.name})`); bad++; } else seen.set(k, g.name); }
if (bad) process.exit(1);
if (!fns.length) console.error("DB の関数 (汎用定義 db-function) がありません");
const text = dbFunctionsToSql(fns);
const out = opt("--out");
if (out) { fs.writeFileSync(out, text); console.log(`書き出しました: ${out} (DB の関数 ${fns.length} 件)`); } else process.stdout.write(text);
