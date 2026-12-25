#!/usr/bin/env tsx
/**
 * migrate-storage — ワークスペースの保存の形 (設計のファイルの分け方) を、種類を選んでまとめて移す (#1829)。
 *
 * 使い方:
 *   npm run migrate:storage -- <workspace-dir> [--to split|single] [--only <種類>,...] [--apply] [--list-files]
 *     種類: entity-lists,layout-components,conventions,screen-transitions,screen-flow-positions,er-layout,
 *           approvals,review-comments,generation,design-check,extension-steps,extension-field-types,extension-triggers,extension-db-operations,extension-response-types
 *     まとめの名前: ops-records (= approvals,review-comments,generation)・extensions (= extension-* の 5 つ)
 *     --to split  (既定): 新しい形 (entity-lists = harmony.json に設計の一覧を持たず各設計のファイルの order で並べる / layout-components = 独自部品を 1 件 1 ファイル /
 *                         conventions = 規約を 1 件 1 ファイル conventions/<区分>/<キー>.json /
 *                         screen-transitions・screen-flow-positions・er-layout = 画面の遷移・画面フローの配置・ER 図の配置を 1 件 1 ファイル /
 *                         approvals・review-comments・generation = 運用の記録を 1 件 1 ファイル / design-check = 点検の抑制・独自ルールを 1 件 1 ファイル /
 *                         extension-* = 拡張を 1 件 1 ファイル extension-entries/<種類>/<名前>.json)
 *     --to single       : 前の形に戻す (前の版の Harmony と並べて使う間など)
 *     --only            : 移す種類 (カンマ区切り。省略すると全部。--to single で省くと、もう新しい形の独自部品なども前の形に戻る)
 *     --list-files      : 書く・作る・消すファイルの名前を全部表示する (既定は種類ごとに先頭の数件と数)
 *     既定は予行 (書かずに、書く・作るファイル、一覧とファイルで違う値、移せない理由を表示する)。--apply を付けると書く
 *     (backend が動いているときは拒否。--even-if-running で実行)。書き換えるファイルの直前の内容は <workspace-dir>/.harmony-backups/ に残る
 *   npm run migrate:layout-components -- <workspace-dir> [--to split|single] [--apply] は、--only layout-components と同じ
 *
 * 終了コード: 0 = 予行・適用に成功、またはもう望みの形 / 1 = 移せない理由がある (何も書いていない) / 2 = 使い方・読み込みの失敗
 * MCP からは designer__migrate_storage。仕様: docs/spec/entity-lists-from-files.md 4 章・docs/spec/conventions-storage.md 4 章・docs/spec/diagram-layout-storage.md 4 章・docs/spec/records-storage.md 4 章
 */
import path from "node:path";
import { migrateStorage, STORAGE_KINDS, STORAGE_KIND_GROUPS } from "../backend/src/storageMigration.js";

const args = process.argv.slice(2);
const valueOf = (name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const dir = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--to" && args[i - 1] !== "--only");
const toArg = valueOf("--to") ?? "split";
const onlyArg = valueOf("--only");
const only = onlyArg ? onlyArg.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
if (!dir || (toArg !== "split" && toArg !== "single") || (only && only.some((k) => !(STORAGE_KINDS as readonly string[]).includes(k) && !STORAGE_KIND_GROUPS[k]))) {
  console.error(`usage: migrate-storage.mts <workspace-dir> [--to split|single] [--only ${STORAGE_KINDS.join(",")}] [--apply] (まとめの名前: ${Object.keys(STORAGE_KIND_GROUPS).join(",")})`);
  process.exit(2);
}
const apply = args.includes("--apply");

// backend が動いていると、画面が古い一覧で上書き保存することがある。動いているあいだは --apply しない (MCP の designer__migrate_storage を使う)
if (apply && !args.includes("--even-if-running")) {
  const port = process.env.DESIGNER_MCP_PORT ?? "5179";
  const running = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(800) }).then((r) => r.ok, () => false);
  if (running) {
    console.error(`backend (port ${port}) が動いています。backend を止めてから実行するか、MCP の designer__migrate_storage を使ってください (確かめた上で、このまま実行するなら --even-if-running を付けます)`);
    process.exit(2);
  }
}

const COLLECTION_LABELS: Record<string, [string, string]> = {
  "screen-transitions": ["画面の遷移を 1 本 1 ファイル (screen-transitions/<遷移の id>.json)", "画面の遷移を harmony.json に持つ形 (前の形)"],
  "screen-flow-positions": ["画面フローの配置を 1 つ 1 ファイル (screen-flow-positions/positions/・transitions/)", "画面フローの配置を 1 つのファイル (screen-flow-positions.json)"],
  "er-layout": ["ER 図の配置を 1 つ 1 ファイル (er-layout/positions/・logical-relations/)", "ER 図の配置を 1 つのファイル (er-layout.json)"],
  approvals: ["承認を 1 件 1 ファイル (approvals/<種類>.<id>.json)", "承認を 1 つのファイル (approvals.json)"],
  "review-comments": ["レビューのコメントを 1 件 1 ファイル (review-comments/<スレッドの id>.json)", "レビューのコメントを 1 つのファイル (review-comments.json)"],
  generation: ["生成の記録を 1 件 1 ファイル (generation/<道の後ろ>--<印>.json)", "生成の記録を 1 つのファイル (generation.json)"],
  "design-check": ["点検の設定を 1 件 1 ファイル (design-check/suppressions/・rules/)", "点検の設定を 1 つのファイル (design-check.json)"],
  "extension-steps": ["拡張の工程の種類を 1 件 1 ファイル (extension-entries/steps/)", "拡張の工程の種類を 1 つのファイル (extensions/steps.json)"],
  "extension-field-types": ["拡張の項目の型を 1 件 1 ファイル (extension-entries/field-types/)", "拡張の項目の型を 1 つのファイル (extensions/field-types.json)"],
  "extension-triggers": ["拡張のきっかけを 1 件 1 ファイル (extension-entries/triggers/)", "拡張のきっかけを 1 つのファイル (extensions/triggers.json)"],
  "extension-db-operations": ["拡張の DB 操作を 1 件 1 ファイル (extension-entries/db-operations/)", "拡張の DB 操作を 1 つのファイル (extensions/db-operations.json)"],
  "extension-response-types": ["拡張の応答の型を 1 件 1 ファイル (extension-entries/response-types/)", "拡張の応答の型を 1 つのファイル (extensions/response-types.json)"],
};
const label = (kind: string): string => COLLECTION_LABELS[kind] ? COLLECTION_LABELS[kind][toArg === "split" ? 0 : 1] : kind === "entity-lists"
  ? (toArg === "split" ? "設計の一覧を各設計のファイルから作る形 (harmony.json に一覧を持たない)" : "設計の一覧を harmony.json に持つ形 (前の形)")
  : kind === "conventions"
    ? (toArg === "split" ? "規約を 1 件 1 ファイル (conventions/<区分>/<キー>.json)" : "規約を 1 つのファイル (conventions/catalog.json)")
    : (toArg === "split" ? "独自部品を 1 件 1 ファイル (layout-components/<id>.json)" : "独自部品を 1 つのファイル (layout-components.json)");

try {
  const r = await migrateStorage(path.resolve(dir), toArg, { apply, only, listFiles: args.includes("--list-files") });
  if (r.blocked) {
    console.error("移せません (何も書いていません):");
    for (const x of r.results) for (const b of x.blockers) console.error(`  - [${x.kind}] ${b}`);
    process.exit(1);
  }
  for (const n of r.notices) console.log(`移す前に: ${n}`);
  for (const x of r.results) {
    if (x.noop) { console.log(`[${x.kind}] もう ${label(x.kind)} です`); continue; }
    console.log(`[${x.kind}] ${label(x.kind)} へ${r.dryRun ? "移します (予行)" : "移しました"}`);
    for (const f of x.write) console.log(`  ${r.dryRun ? "書く" : "書いた"}: ${f}`);
    if ("create" in x) for (const f of x.create) console.log(`  ${r.dryRun ? "作る" : "作った"}: ${f}`);
    if ("remove" in x) for (const f of x.remove) console.log(`  ${r.dryRun ? "消す" : "消した"}: ${f}`);
    if (x.kind === "entity-lists") {
      for (const d of x.differences) console.log(`  一覧とファイルで違う値: ${d.listKey} ${d.id} の ${d.field} (一覧 ${JSON.stringify(d.listValue)} / ファイル ${JSON.stringify(d.fileValue)}) → ${d.used === "list" ? "一覧" : "ファイル"}の値を残す`);
      for (const [k, n] of Object.entries(x.renumbered)) console.log(`  番号 (No) が変わる設計: ${k} ${n} 件 (前の一覧の番号に欠番・重なりがあり、新しい形では並びの順に 1..N と数え直すため。並びは変わらない)`);
    } else if (x.kind in COLLECTION_LABELS) {
      console.log(`  件数: ${Object.entries(x.counts).map(([k, n]) => `${k} ${n} 件`).join("・")}`);
      for (const d of x.differences) console.log(`  前の形と新しい形で違う値: ${d.part} ${d.id} (前の形 ${JSON.stringify(d.singleValue) ?? "(無い)"} / ファイル ${JSON.stringify(d.fileValue) ?? "(無い)"}) → ${d.used === "single" ? "前の形" : "ファイル"}の値を残す`);
    } else if (x.kind === "conventions") {
      console.log(`  規約: ${x.counts.entries} 件 (${x.counts.categories} 区分)`);
      for (const d of x.differences) console.log(`  前の形と新しい形で違う値: ${d.category}.${d.key} (catalog.json ${JSON.stringify(d.catalogValue) ?? "(無い)"} / ファイル ${JSON.stringify(d.fileValue) ?? "(無い)"}) → ${d.used === "catalog" ? "catalog.json" : "ファイル"}の値を残す`);
    } else {
      for (const d of x.differences) console.log(`  中身の違う部品: ${d.id} (違う欄: ${d.fields.join(", ")})。${d.used} の中身を使い、${d.unused} の中身は版に残${r.dryRun ? "します" : "しました"}`);
    }
    for (const b of x.backups) console.log(`  使わなかった側の控え: ${b.place}`);
    if (x.fileCounts && r.filesTruncated) console.log(`  ファイルの数: 書く ${x.fileCounts.write}${x.fileCounts.create !== undefined ? `・作る ${x.fileCounts.create}` : ""}${x.fileCounts.remove !== undefined ? `・消す ${x.fileCounts.remove}` : ""} (名前を全部出すには --list-files)`);
  }
  if (r.dryRun) console.log("予行です。適用するには --apply を付けてください");
} catch (e) {
  console.error(`移せません: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}
