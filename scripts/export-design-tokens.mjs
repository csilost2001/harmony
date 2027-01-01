#!/usr/bin/env node
/**
 * export-design-tokens — ワークスペースの見た目の決めごと (汎用定義 design-tokens) を、CSS の変数か Tailwind の theme に書き出す (#1859)。
 * 作るコードは色・字の大きさ・余白・角を直書きせず、この変数で受ける (手順は ai-skills/generate-code/SKILL.md の「見た目の決めごと」)。
 *
 * 使い方:
 *   node scripts/export-design-tokens.mjs <workspace-dir> [--format css|tailwind] [--out <file>]
 *     --format  css (既定): :root の CSS の変数・暗い配色・押せる部品の class / tailwind: theme.extend の TypeScript の module
 *     --out     ファイルに書く (省略すると標準出力)
 * 決めごとが無いときは、既定の値で書く (画面のコードは同じ変数で受けられる)。決めごとが 2 つ以上あるときは、名前の順で最初の 1 つを使う。
 * 決めごとの点検の指摘 (明るさの比・形の誤りなど) は標準エラーに出す。形の誤った値は使わずに書く (点検と同じ扱い)。
 * 終了コード: 0 = 書き出した / 2 = 使い方・読めない
 */
import fs from "node:fs";
import { designTokensProblems, designTokensToCss, designTokensToTailwindModule, pickDesignTokens } from "@harmony/shared";
import { loadWorkspaceInputOrExit } from "./lib/load-workspace.mjs";

const args = process.argv.slice(2);
const VALUE_OPTS = new Set(["--out", "--format"]);
const dir = args.find((a, i) => !a.startsWith("--") && !VALUE_OPTS.has(args[i - 1]));
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const usage = "usage: export-design-tokens.mjs <workspace-dir> [--format css|tailwind] [--out file]";
if (!dir) { console.error(usage); process.exit(2); }
const format = opt("--format") ?? "css";
if (format !== "css" && format !== "tailwind") { console.error(`✗ --format は css か tailwind です (${format})\n${usage}`); process.exit(2); }
const loaded = loadWorkspaceInputOrExit(dir, (m) => console.error(m));
if (!loaded) { console.error(`harmony.json が読めません: ${dir}`); process.exit(2); }

const { def, others } = pickDesignTokens(loaded.input.genericDefinitions ?? []);
if (!def) console.error("見た目の決めごと (汎用定義 design-tokens) がありません。既定の値で書き出します");
if (others.length) console.error(`見た目の決めごとが ${others.length + 1} つあります。「${def.name}」を使います (ほか: ${others.map((o) => o.name).join("・")})`);
for (const p of def ? designTokensProblems(def, []) : []) console.error(`${p.severity === "info" ? "・" : "△"} ${p.message}`);
const text = format === "css" ? designTokensToCss(def, { sourceName: def?.name }) : designTokensToTailwindModule(def, { sourceName: def?.name });
const out = opt("--out");
if (out) { fs.writeFileSync(out, text); console.log(`書き出しました: ${out} (${format === "css" ? "CSS の変数" : "Tailwind の theme"}${def ? `・決めごと「${def.name}」` : "・既定の値"})`); } else process.stdout.write(text);
