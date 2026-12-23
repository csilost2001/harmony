/**
 * 項目定義で画面項目の ID を変えたときの、同じ画面の中の参照の付け替え (#1775 の 5)。参照の種類ごとに確かめる。
 */
import { describe, it, expect } from "vitest";
import { renameItemInDocument } from "./renameItemInDocument";
import type { ScreenItemsDocument } from "../../store/screenItemsStore";
import type { LayoutComponentDef } from "@harmony/shared";

const doc = (over: Record<string, unknown> = {}): ScreenItemsDocument => ({
  screenId: "orders",
  updatedAt: "2026-01-01T00:00:00Z",
  items: [
    { id: "customerId", label: "顧客", type: "string" },
    { id: "search", label: "検索", type: "string", events: [{ id: "click", handlerFlowId: "f",
      argumentMapping: { c: "@screen.orders.item.customerId", s: "@this.item.customerId", other: "@screen.other.item.customerId", near: "@this.item.customerIdx" },
      effects: [{ kind: "clear", target: "customerId" }, { kind: "setEnabled", target: "search", value: "@this.item.customerId != ''" }] }] },
    { id: "rows", label: "一覧", type: "string", presentation: { kind: "table", rowLink: { screenRef: "detail", params: { id: "@row.id", c: "@item.customerId" } } } },
  ],
  ...over,
} as unknown as ScreenItemsDocument);

const DEFS = [{ id: "who-box", name: "誰", params: [{ id: "who", kind: "item", label: "誰" }], nodes: [] }] as unknown as LayoutComponentDef[];

describe("renameItemInDocument", () => {
  it("項目そのものの ID を変える (ほかの項目はそのまま)", () => {
    const r = renameItemInDocument(doc(), "customerId", "custId", []);
    expect(r.doc.items.map((i) => i.id)).toEqual(["custId", "search", "rows"]);
  });

  it("デザインの部品の itemRef と、独自部品の差し込み口 (画面項目) の値", () => {
    const d = doc({ layout: { version: 1, nodes: [
      { id: "form", type: "form", children: [{ id: "f1", type: "field", itemRef: "customerId" }, { id: "f2", type: "field", itemRef: "search" }] },
      { id: "box", type: "component", componentRef: "who-box", args: { who: "customerId" } },
    ] } });
    const r = renameItemInDocument(d, "customerId", "custId", DEFS);
    const nodes = r.doc.layout!.nodes as unknown as Array<{ children?: Array<{ itemRef?: string }>; args?: Record<string, string> }>;
    expect(nodes[0].children!.map((c) => c.itemRef)).toEqual(["custId", "search"]);
    expect(nodes[1].args).toEqual({ who: "custId" });
  });

  it("リンクの引数 (部品の props.params) と一覧の行のリンクの @item.<旧>", () => {
    const d = doc({ layout: { version: 1, nodes: [{ id: "lnk", type: "link", props: { params: { c: "@item.customerId", k: "固定" } } }] } });
    const r = renameItemInDocument(d, "customerId", "custId", []);
    expect((r.doc.layout!.nodes[0] as unknown as { props: { params: Record<string, string> } }).props.params).toEqual({ c: "@item.custId", k: "固定" });
    expect((r.doc.items[2] as unknown as { presentation: { rowLink: { params: Record<string, string> } } }).presentation.rowLink.params).toEqual({ id: "@row.id", c: "@item.custId" });
  });

  it("自分のイベントの参照: 渡す値・効果の対象・効果の値。ほかの画面を名指すもの・名前が続くものは変えない", () => {
    const r = renameItemInDocument(doc(), "customerId", "custId", []);
    const ev = (r.doc.items[1] as unknown as { events: Array<{ argumentMapping: Record<string, string>; effects: Array<{ target: string; value?: string }> }> }).events[0];
    expect(ev.argumentMapping).toEqual({ c: "@screen.orders.item.custId", s: "@this.item.custId", other: "@screen.other.item.customerId", near: "@this.item.customerIdx" });
    expect(ev.effects).toEqual([{ kind: "clear", target: "custId" }, { kind: "setEnabled", target: "search", value: "@this.item.custId != ''" }]);
  });

  it("画面の流しの置き換え先・問い合わせ", () => {
    const d = doc({ stream: { processFlowId: "f", actionId: "a", query: { c: "@item.customerId" }, liveTarget: "customerId", on: [{ event: "x", set: [{ target: "customerId", from: "$.v" }] }] } });
    const r = renameItemInDocument(d, "customerId", "custId", []);
    expect(r.doc.stream).toMatchObject({ query: { c: "@item.custId" }, liveTarget: "custId", on: [{ set: [{ target: "custId" }] }] });
  });

  it("付け替えた参照の数を返し、渡した文書は変えない", () => {
    const d = doc({ layout: { version: 1, nodes: [{ id: "f1", type: "field", itemRef: "customerId" }] } });
    const before = JSON.stringify(d);
    const r = renameItemInDocument(d, "customerId", "custId", []);
    // 部品 1・渡す値 2・効果の対象 1・効果の値 1・行のリンク 1
    expect(r.refs).toBe(6);
    expect(JSON.stringify(d)).toBe(before);
  });

  it("同じ ID・空の ID では何もしない", () => {
    const d = doc();
    expect(renameItemInDocument(d, "customerId", "customerId", []).doc).toBe(d);
    expect(renameItemInDocument(d, "", "x", []).doc).toBe(d);
  });
});
