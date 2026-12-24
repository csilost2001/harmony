#!/usr/bin/env tsx
/**
 * format-design-files — ワークスペースのいまの設計のファイルを、1 回で共通の書き方 (欄の並び・字下げ・改行) にそろえる (#1803)。
 *
 * 使い方:
 *   npm run format:design -- <workspace-dir> [--apply]
 *     既定は予行 (書かずに、そろえるファイルの数と名前を表示する)。--apply を付けると書く
 *     そろえるのは欄の並びと書き方だけ (配列の並び・名前が自由な表の並び・文字列と数の値は変えない)。
 *     読んで書き直すと意味が変わるファイル (重なった欄・書き方が変わる数 1.0 など) は、書かずに理由を表示する
 *     書き換える前の内容は、<workspace-dir>/.harmony-backups/ に世代で残る (戻せる)
 *
 * そろえた差分は、中身の変更と分けて 1 回でコミットしておくと、あとの差分が読みやすい。
 * 終了コード: 0 = 予行・適用に成功 (書かなかったファイルがあっても) / 2 = 使い方・読み込みの失敗
 * 仕様: docs/spec/design-file-format.md
 */
import path from "node:path";
import { normalizeDesignFiles } from "../backend/src/designFileNormalize.js";

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith("--"));
if (!dir) {
  console.error("usage: format-design-files.mts <workspace-dir> [--apply]");
  process.exit(2);
}
const apply = args.includes("--apply");
try {
  const r = await normalizeDesignFiles(path.resolve(dir), { apply });
  for (const f of r.changed) console.log(`  ${apply ? "そろえた" : "そろえる"}: ${f}`);
  for (const s of r.skipped) console.log(`  書かない: ${s.file} (${s.reason})`);
  console.log(`${r.total} ファイルのうち、${r.unchanged} ファイルはそろっています。${r.changed.length} ファイルを${apply ? "そろえました" : "そろえます"}。${r.skipped.length} ファイルは書きません`);
  if (!apply && r.changed.length) console.log("予行です。書くには --apply を付けてください");
} catch (e) {
  console.error(`そろえられません: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(2);
}
