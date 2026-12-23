/**
 * 項目定義で画面項目の ID を変えたとき、同じ画面の中の参照を一緒に付け替える (#1775 の 5)。
 *
 * - デザインの部品の木 (layout) の itemRef と、独自部品の差し込み口 (画面項目) の値
 * - 画面の流しの置き換え先・つながっているかを渡す先・問い合わせの `@item.<旧>`
 * - リンクの引数・一覧の行のリンクの `@item.<旧>`
 * - 同じ画面のイベントの、渡す値・効果の値の `@this.item.<旧>` / `@screen.<この画面>.item.<旧>` と、効果の対象
 *
 * ほかの設計 (処理フロー) からの参照は、ここでは変えない (サーバの改名 renameScreenItem が書き換える)。
 * サーバの改名 (backend/src/renameScreenItem.ts) と同じ関数 (@harmony/shared) を使う。
 */
import {
  renameEventItemRefs, renameLayoutItemRefs, renameNavItemRefs, renameStreamTargets,
  type LayoutComponentDef, type LayoutNode,
} from "@harmony/shared";
import type { ScreenItemsDocument } from "../../store/screenItemsStore";
import type { Identifier } from "../../types/v3";

export interface RenameItemResult {
  doc: ScreenItemsDocument;
  /** 付け替えた参照の数 (項目そのものの ID は数えない) */
  refs: number;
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
  let refs = 0;
  let next: ScreenItemsDocument = {
    ...doc,
    items: doc.items.map((it) => (it.id === oldId ? { ...it, id: newId as Identifier } : it)),
  };
  if (next.layout && Array.isArray(next.layout.nodes)) {
    const r = renameLayoutItemRefs(next.layout.nodes as unknown as LayoutNode[], { [oldId]: newId }, defs);
    if (r.count > 0) { next = { ...next, layout: { ...next.layout, nodes: r.nodes as unknown as typeof next.layout.nodes } }; refs += r.count; }
  }
  if (next.stream) {
    const st = renameStreamTargets(next.stream, { [oldId]: newId });
    if (st.count > 0) { next = { ...next, stream: st.stream }; refs += st.count; }
  }
  const nav = renameNavItemRefs(next, oldId, newId);
  if (nav.count > 0) { next = nav.screen; refs += nav.count; }
  const ev = renameEventItemRefs(next, screenIds, oldId, newId);
  if (ev.count > 0) { next = ev.screen; refs += ev.count; }
  return { doc: next, refs };
}
