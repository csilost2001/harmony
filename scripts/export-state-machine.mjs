#!/usr/bin/env node
/**
 * export-state-machine — 状態遷移 (汎用定義 state-machine) の生成の材料を JSON に書き出す (#1646)。
 * 遷移の条件の式 (guardExpression) を生成のコード (TypeScript の式) に写したものと、処理フローを持つ遷移の入力の分け方。
 * /generate-code の STATE_MACHINE.md が、この出力をそのまま写す (AI が式を書き写さない)。
 *
 * 使い方:
 *   node scripts/export-state-machine.mjs <workspace-dir> [--name <状態遷移の名前>] [--out <file>]
 *     --name  その状態遷移だけに絞る (複数指定可)
 *     --prisma-naming camel  Prisma のフィールド名を camelCase (@map) にしたプロジェクト。rowColumnSpecs[].prismaField を camelCase で出す (既定は物理名)
 * 終了コード: 0 = 書き出した / 2 = 使い方・読めない / 1 = 読めない条件の式がある (書き出しはする)
 */
import fs from "node:fs";
import { buildStateMachinePlans } from "@harmony/shared";
import { loadWorkspaceInputOrExit } from "./lib/load-workspace.mjs";

const args = process.argv.slice(2);
const VALUE_OPTS = new Set(["--out", "--name", "--prisma-naming"]);
const dir = args.find((a, i) => !a.startsWith("--") && !VALUE_OPTS.has(args[i - 1]));
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const all = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
if (!dir) { console.error("usage: export-state-machine.mjs <workspace-dir> [--name 名前] [--prisma-naming physical|camel] [--out file]"); process.exit(2); }
const loaded = loadWorkspaceInputOrExit(dir, (m) => console.error(m));
if (!loaded) { console.error(`harmony.json が読めません: ${dir}`); process.exit(2); }

const only = all("--name");
const naming = all("--prisma-naming").at(-1);
if (naming && naming !== "camel" && naming !== "physical") { console.error("--prisma-naming は physical か camel"); process.exit(2); }
const plans = buildStateMachinePlans(loaded.input, only, naming ? { prismaNaming: naming } : {});
for (const n of only) if (!plans.some((p) => p.name === n)) console.error(`警告: 状態遷移「${n}」がありません`);
let bad = 0;
for (const p of plans) {
  for (const g of p.guards) for (const e of g.errors) { console.error(`✗ ${p.name} ${g.from} → ${g.to}: ${e}`); bad++; }
  for (const f of p.flowInputs) for (const n of f.notes) console.error(`! ${p.name} ${f.processFlowId}: ${n}`);
}
const text = JSON.stringify(plans, null, 2) + "\n";
const out = opt("--out");
if (out) { fs.writeFileSync(out, text); console.log(`書き出しました: ${out} (状態遷移 ${plans.length} 件)`); } else process.stdout.write(text);
process.exit(bad ? 1 : 0);
