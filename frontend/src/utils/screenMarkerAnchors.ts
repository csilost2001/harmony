/**
 * 画面の設計のマーカーの「場所」(#1853)。
 *
 * - 場所の候補: 画面項目 (`$.items[<項目の id>]`) と、項目に結んでいない部品 (`$.layout.nodes[<部品の id>]`。ボタン・見出しなど)。
 *   形は MCP (designer__add_marker) と同じ `anchorPath*` (shared/src/markers.ts)。schema の既存の欄 anchor.fieldPath に入る
 * - 項目に結んだ部品は、項目の候補で指せるので、部品としては出さない (同じものが 2 度並ばない)
 * - 段組・段・区切り線は、部品の並べ方の入れ物・飾りで、指す意味が薄いので出さない
 */
import { LAYOUT_NODE_LABELS, anchorPathItem, anchorPathLayoutNode, walkLayout, type LayoutNode, type LayoutNodeType } from "@harmony/shared";
import type { Marker } from "../types/v3";
import type { MarkerAnchorChoice } from "../components/common/MarkerListPanel";

interface ScreenAnchorDoc {
  items?: ReadonlyArray<{ id?: string | null; label?: string | null }>;
  layout?: { nodes?: readonly LayoutNode[] } | null;
}

/** 部品として場所に出さない種類 (並べ方の入れ物・飾り) */
const SKIP_NODE_TYPES: ReadonlySet<LayoutNodeType> = new Set(["columns", "column", "divider"]);

const NAME_MAX = 24;
function shortName(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.replace(/\s+/g, " ").trim();
  if (!t) return undefined;
  return t.length > NAME_MAX ? `${t.slice(0, NAME_MAX)}…` : t;
}

/** 部品の、人に見せる名前 (例: ボタン「カートへ進む」)。文言が無ければ種類の名前だけ */
export function layoutNodeAnchorLabel(node: LayoutNode): string {
  const p = node.props ?? {};
  const name = shortName(p.title) ?? shortName(p.text) ?? shortName(p.label);
  const kind = LAYOUT_NODE_LABELS[node.type] ?? node.type;
  return name ? `${kind}「${name}」` : kind;
}

/** 項目に結んでいない部品 (見た目の順) */
export function unboundLayoutNodes(nodes: readonly LayoutNode[] | undefined): LayoutNode[] {
  const out: LayoutNode[] = [];
  walkLayout(nodes ?? [], (n) => { if (!n.itemRef && !SKIP_NODE_TYPES.has(n.type)) out.push(n); });
  return out;
}

/** マーカーの「場所」の候補: 画面項目のあとに、項目に結んでいない部品 */
export function screenMarkerAnchorChoices(doc: ScreenAnchorDoc | null | undefined): MarkerAnchorChoice[] {
  const items: MarkerAnchorChoice[] = (doc?.items ?? [])
    .filter((it): it is { id: string; label?: string | null } => !!it.id)
    .map((it) => ({ value: anchorPathItem(it.id), label: `${it.label || it.id} (${it.id})` }));
  const nodes: MarkerAnchorChoice[] = unboundLayoutNodes(doc?.layout?.nodes)
    .map((n) => ({ value: anchorPathLayoutNode(n.id), label: `部品: ${layoutNodeAnchorLabel(n)} (${n.id})` }));
  return [...items, ...nodes];
}

/** 場所 (項目・部品) が、もう設計に無いマーカーか */
export function isScreenMarkerOrphan(m: Marker, doc: ScreenAnchorDoc | null | undefined): boolean {
  const p = m.anchor?.fieldPath;
  if (!p) return false;
  const it = p.match(/^\$\.items\[([^\]]+)\]$/);
  if (it) return !(doc?.items ?? []).some((x) => x.id === it[1]);
  const nd = p.match(/^\$\.layout\.nodes\[([^\]]+)\]$/);
  if (nd) {
    let found = false;
    walkLayout(doc?.layout?.nodes ?? [], (n) => { if (n.id === nd[1]) found = true; });
    return !found;
  }
  return false;
}

/**
 * 紙面の部品ごとの、未解決のマーカーの数。部品を指すものはその部品に、項目を指すものはその項目を参照する部品に数える。
 */
export function unresolvedMarkerCountByNode(markers: readonly Marker[] | undefined, nodes: readonly LayoutNode[] | undefined): Map<string, number> {
  const byPath = new Map<string, number>();
  for (const m of markers ?? []) {
    const p = m.anchor?.fieldPath;
    if (!p || m.resolvedAt) continue;
    byPath.set(p, (byPath.get(p) ?? 0) + 1);
  }
  const out = new Map<string, number>();
  if (byPath.size === 0) return out;
  walkLayout(nodes ?? [], (n) => {
    const c = (byPath.get(anchorPathLayoutNode(n.id)) ?? 0) + (n.itemRef ? byPath.get(anchorPathItem(n.itemRef)) ?? 0 : 0);
    if (c > 0) out.set(n.id, c);
  });
  return out;
}

/** 紙面で選んだ部品を指す場所 (項目に結んだ部品は項目、結んでいない部品は部品。候補に無い種類は「全体」= 空) */
export function markerAnchorForNode(node: LayoutNode | null | undefined): string {
  if (!node) return "";
  if (node.itemRef) return anchorPathItem(node.itemRef);
  return SKIP_NODE_TYPES.has(node.type) ? "" : anchorPathLayoutNode(node.id);
}
