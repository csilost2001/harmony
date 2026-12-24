#!/usr/bin/env tsx
/**
 * migrate-layout-components — プロジェクト独自部品の保存の形を移す (#1801)。
 *
 * 使い方:
 *   npm run migrate:layout-components -- <workspace-dir> [--to split|single] [--apply]
 *     --to split  (既定): 1 件 1 ファイル (<データフォルダ>/layout-components/<id>.json)。枝を分けて別々の部品を直しても、git の取り込みがぶつからない
 *     --to single       : 1 つのファイル (<データフォルダ>/layout-components.json。前の形) に戻す
 *     既定は予行 (書かずに、書くファイル・消すファイルを表示する)。--apply を付けると書く (backend が動いているときは拒否。--even-if-running で実行)
 *     消すファイルの直前の内容は、<workspace-dir>/.harmony-backups/ に残る (戻せる)
 *
 * 終了コード: 0 = 予行・適用に成功、またはもう望みの形 / 1 = 移せない理由がある (何も書いていない) / 2 = 使い方・読み込みの失敗
 * MCP からは designer__migrate_layout_components。仕様: docs/spec/layout-components.md「保存の形」
 */
import path from "node:path";
import { migrateLayoutComponentsStorage } from "../backend/src/projectStorageLayoutComponents.js";

const args = process.argv.slice(2);
const dir = args.find((a, i) => !a.startsWith("--") && args[i - 1] !== "--to");
const toArg = args.includes("--to") ? args[args.indexOf("--to") + 1] : "split";
if (!dir || (toArg !== "split" && toArg !== "single")) {
  console.error("usage: migrate-layout-components.mts <workspace-dir> [--to split|single] [--apply]");
  process.exit(2);
}
const apply = args.includes("--apply");

// backend が動いていると、画面が古い一覧で上書き保存することがある。動いているあいだは、--apply しない (MCP の designer__migrate_layout_components を使う)
if (apply && !args.includes("--even-if-running")) {
  const port = process.env.DESIGNER_MCP_PORT ?? "5179";
  const running = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(800) }).then((r) => r.ok, () => false);
  if (running) {
    console.error(`backend (port ${port}) が動いています。backend を止めてから実行するか、MCP の designer__migrate_layout_components を使ってください (確かめた上で、このまま実行するなら --even-if-running を付けます)`);
    process.exit(2);
  }
}

try {
  const r = await migrateLayoutComponentsStorage(path.resolve(dir), toArg, { apply });
  const label = toArg === "split" ? "1 件 1 ファイル (layout-components/<id>.json)" : "1 つのファイル (layout-components.json)";
  if (r.blockers.length) {
    console.error(`移せません (何も書いていません):`);
    for (const b of r.blockers) console.error(`  - ${b}`);
    process.exit(1);
  }
  if (r.noop) { console.log(`もう ${label} の形です (独自部品 ${r.components} 件)`); process.exit(0); }
  console.log(`独自部品 ${r.components} 件を ${label} の形へ${apply ? "移しました" : "移します (予行)"}`);
  for (const f of r.write) console.log(`  ${apply ? "書いた" : "書く"}: ${f}`);
  for (const f of r.remove) console.log(`  ${apply ? "消した" : "消す"}: ${f}`);
  for (const d of r.differences) console.log(`  中身の違う部品: ${d.id} (違う欄: ${d.fields.join(", ")})。${d.used} の中身を使い、${d.unused} の中身は版に残${apply ? "しました" : "します"}`);
  for (const b of r.backups) console.log(`  使わなかった側の控え: ${b.place}`);
  if (!apply) console.log("予行です。適用するには --apply を付けてください");
} catch (e) {
  console.error(`移せません: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}
