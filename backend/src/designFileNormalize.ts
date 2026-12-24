/**
 * designFileNormalize.ts — いまの設計のファイルを、1 回で共通の書き方 (欄の並び・字下げ・改行) にそろえる (#1803)。
 *
 * ふだんの保存は、中身を直したファイルだけをそろえる (変えない保存では書かない)。そのままだと、並びをそろえる差分が、
 * あとで中身を直したときの差分に混じる。使う側が「並びだけの差分」を 1 回のコミットに分けられるように、この命令でまとめてそろえる。
 *
 * - 既定は予行 (書かずに、変わるファイルの数と名前を返す)。apply: true で書く
 * - そろえるのは欄の並びと書き方だけ。配列の並び・名前が自由な表の並び・文字列と数の値は変えない
 * - 書く前に、ファイルごとに「読んで書き直しても意味の同じ JSON か」を確かめる。重なった欄・書き直すと書き方が変わる数があるファイル・
 *   書き直した中身が元と同じ値にならないファイルは、書かずに理由を返す
 * - 書く直前に読み直し、確かめたときから変わっていれば書かない。上書きの前の内容は、保存前の版に残る (戻せる)
 *
 * 仕様: docs/spec/design-file-format.md「7. いまのファイルを 1 回でそろえる」
 */
import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { findLossyJson, formatDesignJson, freeKeyOrders, sameJsonValue } from "./designFileFormat.js";
import { backupBeforeOverwrite } from "./fileBackup.js";
import { guardedFileWriteWith } from "./writeExpectations.js";
import { resolveDataRoot } from "./storageCore.js";

export interface NormalizeReport {
  applied: boolean;
  /** 見たファイルの数 */
  total: number;
  /** そろえる (そろえた) ファイル (ワークスペースからの道) */
  changed: string[];
  /** すでにそろっているファイルの数 */
  unchanged: number;
  /** 書かなかったファイルと、その理由 */
  skipped: Array<{ file: string; reason: string }>;
}

/** 作業用のフォルダ (版の控え・編集セッション・旧デザインの HTML など) は除く: `.` で始まるフォルダ */
async function listJsonFiles(dir: string, out: string[]): Promise<void> {
  let entries: import("node:fs").Dirent[];
  try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith(".")) continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) await listJsonFiles(abs, out);
    else if (e.isFile() && e.name.endsWith(".json")) out.push(abs);
  }
}

/** 書き直したものが、元と意味の同じ JSON で、並びが変わるのはスキーマが名前を決めた欄だけか。違えば理由 */
function checkSameMeaning(file: string, text: string, parsed: unknown, next: string): string | null {
  const lossy = findLossyJson(text);
  if (lossy.length) return `読んで書き直すと変わるものがあります (${lossy.length} 件。${lossy[0].line} 行: ${lossy[0].detail})`;
  let back: unknown;
  try { back = JSON.parse(next); } catch { return "書き直した中身を JSON として読めません"; }
  if (!sameJsonValue(back, parsed)) return "書き直した中身が、元と同じ値になりません";
  const a = freeKeyOrders(file, parsed);
  const b = freeKeyOrders(file, back);
  for (const [ptr, keys] of a) if (JSON.stringify(b.get(ptr)) !== JSON.stringify(keys)) return `名前が自由な表の並びが変わります (${ptr || "/"})`;
  return null;
}

/**
 * ワークスペースの harmony.json と、データフォルダの中の JSON をそろえる。apply が false なら書かない (予行)
 */
export async function normalizeDesignFiles(root: string, opts: { apply?: boolean } = {}): Promise<NormalizeReport> {
  const apply = opts.apply === true;
  const files: string[] = [path.join(root, "harmony.json")];
  const dataRoot = await resolveDataRoot(root);
  await listJsonFiles(dataRoot, files);
  const report: NormalizeReport = { applied: apply, total: 0, changed: [], unchanged: 0, skipped: [] };
  const rel = (f: string) => path.relative(root, f).split(path.sep).join("/");
  for (const file of [...new Set(files)]) {
    let text: string;
    try { text = await fs.readFile(file, "utf-8"); } catch { continue; }
    report.total++;
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch { report.skipped.push({ file: rel(file), reason: "JSON として読めません" }); continue; }
    const next = formatDesignJson(file, parsed, parsed);
    if (next === text) { report.unchanged++; continue; }
    const why = checkSameMeaning(file, text, parsed, next);
    if (why) { report.skipped.push({ file: rel(file), reason: why }); continue; }
    if (!apply) { report.changed.push(rel(file)); continue; }
    let wrote = false;
    await guardedFileWriteWith(file, async () => {
      const now = await fs.readFile(file, "utf-8").catch(() => null);
      if (now !== text) return now ?? "";
      const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${crypto.randomUUID()}.tmp`);
      try {
        await fs.writeFile(tmp, next, "utf-8");
        await backupBeforeOverwrite(file, next);
        await fs.rename(tmp, file);
      } catch (e) {
        await fs.rm(tmp, { force: true }).catch(() => undefined);
        throw e;
      }
      // 中身は変えていないので、「書いた」に数えない (一覧の要約の更新の目印にしない)
      wrote = true;
      return next;
    });
    if (wrote) report.changed.push(rel(file));
    else report.skipped.push({ file: rel(file), reason: "確かめている間に、ほかの書き込みで中身が変わりました (書いていません)" });
  }
  return report;
}
