/**
 * 表で見るで行を消すとき、置いた部品をどうするかを聞くか (#1768 X-12)。
 *
 * 消す行の全部を合わせて考える: 消したあとも同じ ID の項目がほかの行に残るなら、部品はその項目のものなので聞かない
 * (その行だけを消す。元に戻すで戻せる)。同じ ID の行を全部消すときと、部品のある項目の最後の行を消すときだけ、
 * その ID を参照する部品を返す (呼ぶ側が「部品も消す / 項目だけ消して部品を残す / やめる」を聞く)。
 */
import { walkLayout, type LayoutNode } from "@harmony/shared";

export function nodesOrphanedByDelete(items: ReadonlyArray<{ id?: unknown }>, indices: readonly number[], nodes: readonly LayoutNode[] | undefined): string[] {
  if (!nodes?.length || indices.length === 0) return [];
  const gone = new Set(indices);
  const remaining = new Set(items.filter((_, i) => !gone.has(i)).map((it) => it.id));
  const ids = new Set(indices.map((i) => items[i]?.id).filter((id): id is string => typeof id === "string" && id !== "" && !remaining.has(id)));
  if (ids.size === 0) return [];
  const out: string[] = [];
  walkLayout(nodes as LayoutNode[], (n) => { if (n.itemRef && ids.has(n.itemRef)) out.push(n.id); });
  return out;
}
