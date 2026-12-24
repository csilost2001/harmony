#!/usr/bin/env node
/**
 * export-kanban — カンバン (ビュー定義 kind = kanban の kanban) を、React の部品と設定に書き出す (#1636)。
 * 部品 (Kanban.tsx・kanban-model.ts) は雛形 (ai-skills/generate-code/templates/frontend/react-tailwind-next/kanban/) の写し、
 * 設定 (<ビュー定義の id>.kanban.ts) は列・人が引いて動かせる遷移・その呼び先・カードのリンク・読むだけの条件・携帯の幅の並べ方 (#1684)。/generate-code の KANBAN.md が使う (AI が書き写さない)。
 *
 * 使い方:
 *   node scripts/export-kanban.mjs <workspace-dir> [--id <ビュー定義の id>] [--out <dir>] [--plan]
 *     --id    そのビュー定義だけに絞る (複数指定可)
 *     --out   書き出す先のフォルダ (例: web/components/kanban)。無ければ材料 (JSON) を標準出力へ
 *     --plan  材料 (JSON) を標準出力へ (--out と一緒なら、書き出しもする)
 * 終了コード: 0 = 書き出した / 2 = 使い方・読めない / 1 = 設定に error がある (呼び先の決まらない動きは設定に入れない。書き出しはする)
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildKanbanPlans, generateKanbanConfig } from "@harmony/shared";
import { loadWorkspaceInputOrExit } from "./lib/load-workspace.mjs";

const args = process.argv.slice(2);
const VALUE_OPTS = new Set(["--out", "--id"]);
const dir = args.find((a, i) => !a.startsWith("--") && !VALUE_OPTS.has(args[i - 1]));
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const all = (name) => args.flatMap((a, i) => (a === name ? [args[i + 1]] : []));
if (!dir) { console.error("usage: export-kanban.mjs <workspace-dir> [--id ビュー定義の id] [--out dir] [--plan]"); process.exit(2); }
const loaded = loadWorkspaceInputOrExit(dir, (m) => console.error(m));
if (!loaded) { console.error(`harmony.json が読めません: ${dir}`); process.exit(2); }

const only = all("--id");
const plans = buildKanbanPlans(loaded.input, only);
for (const n of only) if (!plans.some((p) => p.viewDefinitionId === n)) console.error(`警告: カンバンのビュー定義「${n}」がありません (kind = kanban で kanban の設定があるもの)`);
let bad = 0;
for (const p of plans) for (const x of p.problems) {
  if (x.severity === "info") continue;
  console.error(`${x.severity === "error" ? "✗" : "!"} ${p.viewDefinitionId}: ${x.message}`);
  if (x.severity === "error") bad++;
}
const out = opt("--out");
if (out) {
  const templates = path.join(path.dirname(fileURLToPath(import.meta.url)), "../ai-skills/generate-code/templates/frontend/react-tailwind-next/kanban");
  fs.mkdirSync(out, { recursive: true });
  for (const f of fs.readdirSync(templates)) fs.copyFileSync(path.join(templates, f), path.join(out, f));
  for (const p of plans) fs.writeFileSync(path.join(out, `${p.viewDefinitionId}.kanban.ts`), generateKanbanConfig(p));
  console.log(`書き出しました: ${out} (部品 2 つ・カンバン ${plans.length} 件)`);
}
if (!out || args.includes("--plan")) process.stdout.write(JSON.stringify(plans, null, 2) + "\n");
process.exit(bad ? 1 : 0);
