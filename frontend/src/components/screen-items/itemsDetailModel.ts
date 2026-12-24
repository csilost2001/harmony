/**
 * 表で見るの右の詳細で、項目を開く部品を決める (#1768 仕様 2.1・2.4)。
 */
import { walkLayout, type LayoutNode } from "@harmony/shared";
import type { ScreenItem } from "../../types/v3/screen-item";
import { nodeTypeForItem } from "../screen-layout/layoutModel";

/** 項目を開く部品: 参照する部品のうち見た目の順で最初の部品。無ければ仮の部品 (画面に置いていない) */
export function nodeForDetail(item: ScreenItem, nodes: readonly LayoutNode[]): { node: LayoutNode; placed: boolean; count: number } {
  let first: LayoutNode | null = null;
  let count = 0;
  walkLayout(nodes as LayoutNode[], (n) => { if (n.itemRef === item.id) { count++; if (!first) first = n; } });
  if (first) return { node: first, placed: true, count };
  // 仮の部品: 一覧の項目は一覧 (列の欄を出すため)、ほかは入力の項目 (ボタンの部品の欄は、置いてから決める)
  const type = nodeTypeForItem(item) === "table" ? "table" : "field";
  return { node: { id: item.id as string, type, itemRef: item.id as string }, placed: false, count: 0 };
}

