import { describe, expect, it } from "vitest";
import type { LayoutNode } from "@harmony/shared";
import type { Marker } from "../types/v3";
import { isScreenMarkerOrphan, markerAnchorForNode, screenMarkerAnchorChoices, unresolvedMarkerCountByNode } from "./screenMarkerAnchors";

// 項目に結んだ部品 (field・button) と、結んでいない部品 (見出し・ボタン・区画)・並べ方の入れ物 (段組・段)・区切り線
const nodes: LayoutNode[] = [
  { id: "h1", type: "heading", props: { text: "カートの確認" } },
  { id: "form1", type: "form", children: [
    { id: "n-qty", type: "field", itemRef: "qty" },
    { id: "cols", type: "columns", children: [
      { id: "col-a", type: "column", children: [{ id: "btn-cart", type: "button", props: { label: "カートへ進む" } }] },
    ] },
    { id: "hr", type: "divider" },
    { id: "n-save", type: "button", itemRef: "save", props: { label: "保存" } },
  ] },
];
const doc = { items: [{ id: "qty", label: "数量" }, { id: "save", label: "保存" }], layout: { nodes } };

const marker = (id: string, fieldPath?: string, resolved = false): Marker => ({
  id, kind: "chat", body: "b", author: "human", createdAt: "2027-01-01T00:00:00.000Z",
  ...(fieldPath ? { anchor: { fieldPath } } : {}),
  ...(resolved ? { resolvedAt: "2027-01-01T00:00:00.000Z", resolution: "x" } : {}),
} as Marker);

describe("screenMarkerAnchorChoices (#1853)", () => {
  it("画面項目のあとに、項目に結んでいない部品 (ボタン・見出し・入れ物) を $.layout.nodes[<id>] の形で足す", () => {
    const choices = screenMarkerAnchorChoices(doc);
    expect(choices).toEqual([
      { value: "$.items[qty]", label: "数量 (qty)" },
      { value: "$.items[save]", label: "保存 (save)" },
      { value: "$.layout.nodes[h1]", label: "部品: 見出し「カートの確認」 (h1)" },
      { value: "$.layout.nodes[form1]", label: "部品: 入力フォーム (form1)" },
      { value: "$.layout.nodes[btn-cart]", label: "部品: ボタン「カートへ進む」 (btn-cart)" },
    ]);
  });

  it("項目に結んだ部品・段組・段・区切り線は、部品としては出さない", () => {
    const values = screenMarkerAnchorChoices(doc).map((c) => c.value);
    for (const id of ["n-qty", "n-save", "cols", "col-a", "hr"]) expect(values).not.toContain(`$.layout.nodes[${id}]`);
  });

  it("配置の無い画面は、画面項目だけ", () => {
    expect(screenMarkerAnchorChoices({ items: doc.items })).toHaveLength(2);
    expect(screenMarkerAnchorChoices(null)).toEqual([]);
  });
});

describe("markerAnchorForNode", () => {
  it("項目に結んだ部品は項目、結んでいない部品は部品、入れ物は全体 (空)", () => {
    expect(markerAnchorForNode({ id: "n-qty", type: "field", itemRef: "qty" })).toBe("$.items[qty]");
    expect(markerAnchorForNode({ id: "btn-cart", type: "button" })).toBe("$.layout.nodes[btn-cart]");
    expect(markerAnchorForNode({ id: "col-a", type: "column" })).toBe("");
    expect(markerAnchorForNode(null)).toBe("");
  });
});

describe("isScreenMarkerOrphan", () => {
  it("項目・部品が設計に無いときだけ、該当なし", () => {
    expect(isScreenMarkerOrphan(marker("a", "$.layout.nodes[btn-cart]"), doc)).toBe(false);
    expect(isScreenMarkerOrphan(marker("b", "$.layout.nodes[gone]"), doc)).toBe(true);
    expect(isScreenMarkerOrphan(marker("c", "$.items[qty]"), doc)).toBe(false);
    expect(isScreenMarkerOrphan(marker("d", "$.items[gone]"), doc)).toBe(true);
    expect(isScreenMarkerOrphan(marker("e"), doc)).toBe(false);
  });
});

describe("unresolvedMarkerCountByNode", () => {
  it("部品を指すものはその部品に、項目を指すものはその項目の部品に数える (解決済みは数えない)", () => {
    const m = unresolvedMarkerCountByNode([
      marker("1", "$.layout.nodes[btn-cart]"),
      marker("2", "$.layout.nodes[btn-cart]"),
      marker("3", "$.items[qty]"),
      marker("4", "$.layout.nodes[h1]", true),
      marker("5"),
    ], nodes);
    expect(Object.fromEntries(m)).toEqual({ "btn-cart": 2, "n-qty": 1 });
  });
});
