/**
 * U-7 (#1768 X-11): 部品を消すと、その部品だけが使っていた項目も消える。黙って消さず、数を知らせる。「部品だけ外す」は項目を残す。
 */
import { describe, expect, it } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { LayoutNode } from "@harmony/shared";
import type { ScreenItem } from "../../types/v3/screen-item";
import { useLayoutOps, type RemovedSummary } from "./useLayoutOps";
import type { LayoutDoc } from "./layoutModel";

const items = [
  { id: "phone", label: "電話番号", type: "string", binding: { kind: "tableColumn", ref: { tableId: "t", columnId: "c" } } },
  { id: "save", label: "登録", type: "string", events: [{ id: "click", handlerFlowId: "f" }] },
] as unknown as ScreenItem[];
const nodes: LayoutNode[] = [{ id: "form", type: "form", children: [{ id: "phone", type: "field", itemRef: "phone" }, { id: "save", type: "button", itemRef: "save" }] }];

function setup(selected: string[]) {
  let doc: LayoutDoc = { items, layout: { version: 1, nodes } };
  const removed: RemovedSummary[] = [];
  const h = renderHook(() => useLayoutOps({
    apply: (fn) => { doc = fn(doc); }, nodes, items, tables: [], components: [], selectedId: selected.at(-1) ?? null, setSelectedId: () => undefined,
    selectedIds: selected, setSelection: () => undefined, onRemoved: (r) => removed.push(r),
  }));
  return { h, removed, doc: () => doc };
}

describe("部品の削除の知らせ (U-7)", () => {
  it("部品を消すと、その部品だけが使っていた項目も消え、数とイベント・結びの数を知らせる", () => {
    const t = setup(["form"]);
    act(() => t.h.result.current.deleteSelected());
    expect(t.doc().items).toEqual([]);
    expect(t.removed).toEqual([{ nodes: 1, items: 2, withEvents: 1, withBinding: 1, keptItems: false }]);
  });
  it("「部品だけ外す」は、項目を残す (未配置になる)", () => {
    const t = setup(["phone"]);
    act(() => t.h.result.current.deleteSelected(true));
    expect(t.doc().items.map((i) => i.id)).toEqual(["phone", "save"]);
    expect(JSON.stringify(t.doc().layout)).not.toContain('"phone"');
    expect(t.removed[0]).toMatchObject({ items: 0, keptItems: true });
  });
  it("2 つ以上を選んでも同じ", () => {
    const t = setup(["phone", "save"]);
    act(() => t.h.result.current.deleteSelected());
    expect(t.removed[0]).toMatchObject({ nodes: 2, items: 2 });
  });
});
