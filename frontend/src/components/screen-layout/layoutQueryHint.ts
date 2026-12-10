/**
 * 「一覧の絞り込みにする」の案内を出す場面 (#1650)。返すのはいまの結びつきの種類 (出さないときは null)。
 * - 対象: 別の結びつき (form など) を持つ入力の項目。経路・セッション (routeParam / session) は、読むアクションの入力を渡す役なので外す
 * - 場面: 検索条件 (search-panel) の中の項目か、同じ画面に絞り込みの入力 (queryParam) が既にあるとき。登録画面のふつうの入力には出さない
 */
import { findParent, type LayoutNode } from "@harmony/shared";

const EXCLUDED = new Set(["queryParam", "routeParam", "session"]);

export function queryHintKind(
  item: { binding?: { kind?: string } },
  nodeId: string,
  nodes: readonly LayoutNode[],
  items: ReadonlyArray<{ id: string; binding?: { kind?: string } }>,
): string | null {
  const kind = item.binding?.kind;
  if (!kind || EXCLUDED.has(kind)) return null;
  let inSearch = false;
  for (let cur = findParent(nodes, nodeId)?.parent; cur; cur = findParent(nodes, cur.id)?.parent) {
    if (cur.type === "search-panel") { inSearch = true; break; }
  }
  const hasFilters = items.some((i) => i.binding?.kind === "queryParam");
  return inSearch || hasFilters ? kind : null;
}
