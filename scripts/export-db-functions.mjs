#!/usr/bin/env node
/**
 * export-db-functions — ワークスペースの DB の関数 (汎用定義 db-function) を、CREATE OR REPLACE FUNCTION の SQL に書き出す (#1687)。
 * 対象は PostgreSQL だけ。移行に入れる手順は ai-skills/generate-code/SKILL.md。
 *
 * 使い方:
 *   node scripts/export-db-functions.mjs <workspace-dir> [--out <file>] [--name <関数の名前>]
 *     --out   ファイルに書く (省略すると標準出力)
 *     --name  その関数だけに絞る (複数指定可)
 * 並びは、呼ばれる側が先 (独立なものは名前の順)。先頭に SET check_function_bodies = false;
 * 終了コード: 0 = 書き出した (関数が無いときも 0 で、空の出力) / 2 = 使い方・読めない / 1 = 書き出せない (書き出さない): 関数の定義の誤り・同じ名前・呼び出しの引数の数の食い違い・--name の誤り
 */
import fs from "node:fs";
import { dbFunctionSetProblems, dbFunctionsToSql } from "@harmony/shared";
import { loadWorkspaceInputOrExit } from "./lib/load-workspace.mjs";

const args = process.argv.slice(2);
const VALUE_OPTS = new Set(["--out", "--name"]);
const dir = args.find((a, i) => !a.startsWith("--") && !VALUE_OPTS.has(args[i - 1]));
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
if (!dir) { console.error("usage: export-db-functions.mjs <workspace-dir> [--out file] [--name 関数の名前]"); process.exit(2); }
const loaded = loadWorkspaceInputOrExit(dir, (m) => console.error(m));
if (!loaded) { console.error(`harmony.json が読めません: ${dir}`); process.exit(2); }

// --name は 1 つ以上の関数の名前を取る。値が無い・無い名前を渡したときは、空の出力を作らず、終了コード 1 で止める
const nameFlags = args.flatMap((a, i) => (a === "--name" ? [i] : []));
const only = [];
let bad = 0;
for (const i of nameFlags) {
  const v = args[i + 1];
  if (v === undefined || v.startsWith("--")) { console.error("✗ --name には、関数の名前を続けてください"); bad++; } else only.push(v);
}
const fns = (loaded.input.genericDefinitions ?? []).filter((g) => g.kind === "db-function" && (nameFlags.length === 0 || only.includes(g.name)));
for (const n of only) if (!fns.some((g) => g.name === n)) { console.error(`✗ DB の関数「${n}」がありません`); bad++; }
// 1 つずつの定義の問題・同じ名前の関数 (あとの定義が前の定義を上書きする。オーバーロードは、いまは許さない)・関数どうしの呼び出しの引数の数
for (const p of dbFunctionSetProblems(fns)) { console.error(`✗ ${p}`); bad++; }
if (bad) process.exit(1);
if (!fns.length) console.error("DB の関数 (汎用定義 db-function) がありません");
const text = dbFunctionsToSql(fns);
const out = opt("--out");
if (out) { fs.writeFileSync(out, text); console.log(`書き出しました: ${out} (DB の関数 ${fns.length} 件)`); } else process.stdout.write(text);
