/**
 * 画面項目の ID を変えたとき、同じ画面の中の参照を一緒に付け替える (#1775 の 5・#1768)。
 *
 * 中身は shared の `renameItemInScreen` (仕様 docs/spec/screen-unified-editor.md 2.6・4.5) に寄せた。同じ処理を 2 つ持たない:
 * - デザインの部品の木 (layout) の itemRef と、独自部品の差し込み口 (画面項目) の値
 * - 画面の流しの置き換え先・つながっているかを渡す先・問い合わせの `@item.<旧>`
 * - リンクの引数・一覧の行のリンクの `@item.<旧>`
 * - 同じ画面のイベントの、渡す値・効果の値の `@this.item.<旧>` / `@screen.<この画面>.item.<旧>` と、効果の対象
 * - 部品の ID が古い項目の ID と同じ部品 (多くても 1 つ) の部品の ID と、マーカーの位置
 *
 * ほかの設計 (処理フロー) からの参照は、ここでは変えない (サーバの改名 renameScreenItem が書き換える)。
 */
import { renameItemInScreen, type LayoutComponentDef } from "@harmony/shared";
import type { ScreenItemsDocument } from "../../store/screenItemsStore";

export interface RenameItemResult {
  doc: ScreenItemsDocument;
  /** 付け替えた参照の数 (項目そのものの ID は数えない。部品の ID・マーカーの位置は数える) */
  refs: number;
  /** 部品の ID も一緒に変えたとき、その部品の ID (変えたあとの ID) */
  renamedNodeId?: string;
}

/** 画面項目 `oldId` を `newId` にした文書を新しく返す (渡した文書は変えない)。項目が無ければ、項目の ID はそのまま */
export function renameItemInDocument(
  doc: ScreenItemsDocument,
  oldId: string,
  newId: string,
  defs: readonly LayoutComponentDef[],
  screenIds: readonly string[] = [doc.screenId],
): RenameItemResult {
  if (!oldId || oldId === newId) return { doc, refs: 0 };
  const r = renameItemInScreen(doc, oldId, newId, defs, screenIds);
  return { doc: r.screen, refs: r.refs, ...(r.renamedNodeId ? { renamedNodeId: r.renamedNodeId } : {}) };
}
