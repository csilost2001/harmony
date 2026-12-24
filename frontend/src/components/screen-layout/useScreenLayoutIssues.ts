/**
 * 画面の点検 (部品の木・一覧の行のリンク・リンクの引数・幅ごとの出し分け) の指摘。デザインと表で見るの右の詳細が同じものを使う (#1768 仕様 2.2 の「チェック」)。
 */
import { useMemo } from "react";
import { validateLayoutWithComponents, walkLayout, screenNavProblems, type NavScreenLike, type LayoutIssue, type LayoutComponentDef } from "@harmony/shared";
import type { ScreenItem } from "../../types/v3/screen-item";
import type { ScreenItemsDocument } from "../../store/screenItemsStore";

export function useScreenLayoutIssues(
  doc: ScreenItemsDocument | null | undefined, items: readonly ScreenItem[], components: readonly LayoutComponentDef[],
  screens: ReadonlyArray<{ id: string; name: string; path?: string }>, screenId: string,
): LayoutIssue[] {
  // 遷移先の画面一覧を読み込むまでは遷移先の存在確認をしない (読み込み前に警告が出ないように)
  const screenIds = useMemo(() => (screens.length ? new Set(screens.map((s) => s.id)) : undefined), [screens]);
  return useMemo(() => {
    const base = validateLayoutWithComponents(doc?.layout, items as ScreenItem[], components as LayoutComponentDef[], screenIds);
    if (!screens.length || !doc) return base;
    // 一覧の行のリンク・選択・リンクの引数・幅ごとの出し分け (#1650)。行き先の道は画面の一覧の path で見る
    const self = screens.find((s) => s.id === screenId);
    const nav = screenNavProblems({ id: screenId, uuid: (doc as { uuid?: unknown }).uuid as string | undefined, path: self?.path, items: items as unknown as NavScreenLike["items"], layout: doc.layout }, screens);
    // 一覧 (画面項目) の指摘は、その項目を置いた部品に結びつける (部品の印と右の欄に出すため)
    const nodeOfItem = new Map<string, string>();
    walkLayout(doc.layout?.nodes ?? [], (n) => { if (n.itemRef && !nodeOfItem.has(n.itemRef)) nodeOfItem.set(n.itemRef, n.id); });
    return [...base, ...nav.map((p): LayoutIssue => {
      const nodeId = p.nodeId ?? (p.itemId ? nodeOfItem.get(p.itemId) : undefined);
      return { severity: p.severity, code: "screen-nav", navCode: p.code, rowLink: !p.nodeId && !!p.itemId, message: p.message, ...(p.human ? { human: p.human } : {}), ...(nodeId ? { nodeId } : {}), ...(p.itemId ? { itemId: p.itemId } : {}) } as LayoutIssue;
    })];
  }, [doc, items, components, screenIds, screens, screenId]);
}
