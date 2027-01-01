#!/usr/bin/env node
/**
 * hardcoded-colors — 作ったコード (業務アプリのフロント) の直書きの色を数える (#1859)。
 * 画面のコードは、見た目の決めごと (汎用定義 design-tokens) から書き出した CSS の変数で色を受ける。直書きが 1 件でもあれば終了コード 1。
 *
 * 使い方:
 *   node scripts/verify/hardcoded-colors.mjs <dir|file>... [--json] [--exclude <名前>]...
 *     書き出した design-tokens.css / design-tokens.theme.ts と node_modules・.next・dist は数えない
 * 終了コード: 0 = 0 件 / 1 = 直書きあり / 2 = 使い方・読めない
 */
import fs from "node:fs";
import path from "node:path";
import { findHardcodedColors, HARDCODED_COLOR_EXTENSIONS, TOKEN_FILE_NAMES } from "../lib/hardcoded-colors.mjs";

const args = process.argv.slice(2);
const json = args.includes("--json");
const exclude = new Set([...TOKEN_FILE_NAMES, "node_modules", ".next", "dist", "build", "coverage"]);
const targets = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--json") continue;
  if (args[i] === "--exclude") { if (args[i + 1]) exclude.add(args[++i]); continue; }
  targets.push(args[i]);
}
if (!targets.length) { console.error("usage: hardcoded-colors.mjs <dir|file>... [--json] [--exclude 名前]"); process.exit(2); }

const files = [];
const walk = (p) => {
  const base = path.basename(p);
  if (exclude.has(base)) return;
  const st = fs.statSync(p);
  if (st.isDirectory()) { for (const e of fs.readdirSync(p).sort()) walk(path.join(p, e)); return; }
  if (HARDCODED_COLOR_EXTENSIONS.includes(path.extname(p))) files.push(p);
};
for (const t of targets) {
  if (!fs.existsSync(t)) { console.error(`✗ 見つかりません: ${t}`); process.exit(2); }
  walk(t);
}
const found = [];
for (const f of files) for (const h of findHardcodedColors(fs.readFileSync(f, "utf8"))) found.push({ file: f, ...h });
if (json) {
  process.stdout.write(`${JSON.stringify({ files: files.length, count: found.length, found }, null, 2)}\n`);
} else {
  for (const h of found) console.log(`${h.file}:${h.line}  ${h.text}  (${h.kind === "tailwind" ? "Tailwind の色の段" : h.kind === "hex" ? "16 進の色" : h.kind === "function" ? "色の関数" : "色の名前"})`);
  console.log(`直書きの色: ${found.length} 件 (ファイル ${files.length} 個を見ました)`);
}
process.exit(found.length ? 1 : 0);
