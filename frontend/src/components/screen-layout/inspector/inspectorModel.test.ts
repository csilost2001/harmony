/**
 * 右の詳細の 4 つのタブの決まり (#1768 仕様 2.2・2.3・2.7.3)。ブラウザなし。
 */
import { describe, expect, it } from "vitest";
import type { DocIssue, LayoutIssue, LayoutNode } from "@harmony/shared";
import type { ScreenItem } from "../../../types/v3/screen-item";
import { collectCheckEntries, designIssueTarget, detailTabs, fieldKeyTarget, layoutIssueTarget, readOnlyItemFields, showItemField, usableTab } from "./inspectorModel";
import { paramItemId } from "./behaviorModel";
import { fillFromColumn } from "../../../utils/itemColumnMismatch";
import { removalMessage, removalSummary } from "../useLayoutOps";

const item = (x: Partial<ScreenItem> & { id: string }): ScreenItem => ({ label: x.id, type: "string", ...x } as ScreenItem);
const node = (type: LayoutNode["type"], x: Partial<LayoutNode> = {}): LayoutNode => ({ id: `${type}1`, type, ...x } as LayoutNode);
const reasons = (n: LayoutNode, i?: ScreenItem) => Object.fromEntries(detailTabs(n, i).map((t) => [t.id, t.disabledReason ?? null]));

describe("タブを押せるか (2.2)", () => {
  it("4 つのタブの名前は 見た目 / データ / 動き / チェック (「押したとき」のタブは作らない)", () => {
    expect(detailTabs(node("field"), item({ id: "a" })).map((t) => t.label)).toEqual(["見た目", "データ", "動き", "チェック"]);
  });
  it("入力の項目の「動き」は押せる (決まったこと 3)", () => {
    expect(reasons(node("field", { itemRef: "a" }), item({ id: "a", direction: "in" })).behavior).toBeNull();
  });
  it("項目の無い部品は「見た目」「動き」(リンク・ボタン)「チェック」だけ。押せないタブには理由", () => {
    expect(reasons(node("heading"))).toMatchObject({ look: null, data: "見出しには値がありません", check: null });
    expect(reasons(node("heading")).behavior).toContain("動きがありません");
    expect(reasons(node("link"))).toMatchObject({ behavior: null });
    expect(reasons(node("link")).data).toContain("値がありません");
    // ボタンは項目を割り当てられるので、データ (画面項目) も押せる
    expect(reasons(node("button"))).toMatchObject({ data: null, behavior: null });
    // 項目の無い入力の部品: データで割り当てるまで、動きは押せない (理由つき)
    expect(reasons(node("field")).behavior).toContain("画面項目を割り当てる");
  });
  it("選んでいたタブが別の部品で押せないときは「見た目」", () => {
    expect(usableTab(detailTabs(node("heading")), "data")).toBe("look");
    expect(usableTab(detailTabs(node("field", { itemRef: "a" }), item({ id: "a" })), "behavior")).toBe("behavior");
  });
});

describe("指摘の直す欄 (2.7.3)", () => {
  it("欄の道から、タブとイベントの添字", () => {
    expect(fieldKeyTarget("maxLength")).toEqual({ tab: "data", field: "maxLength" });
    expect(fieldKeyTarget("events[1].handlerFlowId")).toEqual({ tab: "behavior", field: "events[1].handlerFlowId", eventIndex: 1 });
    expect(fieldKeyTarget("props.screenRef")).toMatchObject({ tab: "behavior" });
    expect(fieldKeyTarget(undefined)).toBeNull();
  });
  it("画面の点検: 文の終わりの欄の道 → 無ければ種類から", () => {
    expect(layoutIssueTarget({ code: "missing-item", message: "部品「x」の画面項目「y」がありません" })).toMatchObject({ tab: "data", field: "itemRef" });
    expect(layoutIssueTarget({ code: "screen-nav", navCode: "link-param-missing", message: "「id」に渡す値がありません" } as Parameters<typeof layoutIssueTarget>[0])).toMatchObject({ tab: "behavior" });
    expect(layoutIssueTarget({ code: "screen-nav", navCode: "hidden-everywhere", message: "どの幅でも出ません" } as Parameters<typeof layoutIssueTarget>[0])).toMatchObject({ tab: "look", field: "props.hideOn" });
    expect(layoutIssueTarget({ code: "empty-container", message: "中が空です" })).toEqual({ tab: "check" });
  });
  it("設計の点検: 設計の中の位置 (どのイベントか) → 機械向けの文の (欄の道)", () => {
    expect(designIssueTarget({ message: "人", detail: "機械", location: { path: "/items/2/events/1/argumentMapping" } })).toMatchObject({ tab: "behavior", eventIndex: 1 });
    expect(designIssueTarget({ message: "人", detail: "項目の何か (binding.ref.columnId)", location: {} })).toMatchObject({ tab: "data", field: "binding.ref.columnId" });
  });
});

describe("出す欄 (2.2)", () => {
  it("一覧では型・入出力・入力の決まりを出さない。表示の項目では必須・桁・入力例・選択肢を出さない", () => {
    const list = item({ id: "l" });
    expect(showItemField("type", { ...list, type: undefined } as unknown as ScreenItem, true)).toBe(false);
    const out = item({ id: "o", direction: "out", type: undefined } as Partial<ScreenItem> & { id: string });
    expect(showItemField("required", out, false)).toBe(false);
    expect(showItemField("placeholder", out, false)).toBe(false);
    expect(showItemField("helperText", out, false)).toBe(true);
  });
  it("原本に値があれば、出さない規則より値を優先して出す (値があるのに見えない欄を作らない)", () => {
    expect(showItemField("required", item({ id: "o", direction: "out", required: true }), false)).toBe(true);
    expect(showItemField("maxLength", item({ id: "l", maxLength: 10 }), true)).toBe(true);
  });
  it("今の画面では直せない欄は、値のあるものだけ読むだけで並べる", () => {
    const x = item({ id: "a", refKey: "k1", defaultValue: "0", binding: { kind: "tableColumn", ref: { tableId: "t", columnId: "c" }, formatHint: "YYYY" } } as unknown as Partial<ScreenItem> & { id: string });
    expect(readOnlyItemFields(x).map((r) => r[1])).toEqual(["refKey", "defaultValue", "binding.formatHint"]);
    expect(readOnlyItemFields(item({ id: "b" }))).toEqual([]);
  });
});

describe("チェックの指摘 (2.2)", () => {
  const n = node("field", { id: "nameField", itemRef: "name" });
  const it1 = item({ id: "name", label: "氏名" });
  it("この部品・項目の指摘だけ。設計の点検の同じ指摘は 2 つ出さない。重い順", () => {
    const layoutIssues: LayoutIssue[] = [
      { severity: "warning", code: "missing-screen", message: "ボタンの行き先が無い", nodeId: "nameField" },
      { severity: "error", code: "duplicate-id", message: "ほかの部品", nodeId: "other" },
    ];
    const designIssues: DocIssue[] = [
      { severity: "warning", section: "s", message: "人向け", detail: "ボタンの行き先が無い", location: { ids: { nodeId: "nameField" } } },
      { severity: "error", section: "s", message: "最大桁が列の長さを超えています", detail: "x (maxLength)", location: { ids: { itemId: "name" } } },
      { severity: "info", section: "s", message: "ほかの項目", detail: "y", location: { ids: { itemId: "zip" } } },
    ];
    const e = collectCheckEntries({ node: n, item: it1, itemIndex: 0, layoutIssues, designIssues, convIssues: [{ path: "items[0].pattern", message: "規約に無い", value: "@conv.regex.x" }, { path: "items[1].pattern", message: "別の項目" }], mismatches: [{ message: "型が違います", fix: { type: "date" } }] });
    expect(e.map((x) => [x.severity, x.source])).toEqual([["error", "design"], ["warning", "layout"], ["warning", "conv"], ["warning", "column"]]);
    expect(e[0].target).toMatchObject({ tab: "data", field: "maxLength" });
    expect(e.find((x) => x.source === "conv")!.target).toMatchObject({ tab: "data", field: "pattern" });
    expect(e.find((x) => x.source === "column")!.fix).toEqual({ label: "列に合わせる", patch: { type: "date" } });
  });
});

describe("小道具", () => {
  it("渡す値の式が、この画面のどの項目の値か", () => {
    expect(paramItemId("@screen.inventory-list.item.storeFilter", "inventory-list")).toBe("storeFilter");
    expect(paramItemId("@screen.other.item.storeFilter", "inventory-list")).toBeUndefined();
    expect(paramItemId("@screen.occurredOn")).toBe("occurredOn");
    expect(paramItemId("@this.item.phone")).toBe("phone");
    expect(paramItemId("@screen.a.item.b + 1", "a")).toBeUndefined();
  });
  it("あとから列に結ぶと、まだ入っていない型・最大桁・必須だけを列から入れる (5.2)", () => {
    const col = { id: "c", physicalName: "phone", name: "電話番号", dataType: "VARCHAR", length: 20, notNull: true } as never;
    expect(fillFromColumn(item({ id: "p", type: undefined } as Partial<ScreenItem> & { id: string }), col)).toEqual({ patch: { type: "string", maxLength: 20, required: true }, filled: ["型 文字", "最大桁 20", "必須 あり"] });
    // すでに入っている値は変えない (食い違いは「列に合わせる」に出る)
    expect(fillFromColumn(item({ id: "p", type: "integer", maxLength: 50, required: false }), col)).toEqual({ patch: {}, filled: [] });
  });
  it("部品を消したときの知らせ (X-11)", () => {
    const items = [item({ id: "a", events: [{ id: "click", handlerFlowId: "f" }] as never }), item({ id: "b", binding: { kind: "queryParam", path: "b" } } as Partial<ScreenItem> & { id: string }), item({ id: "c" })];
    const r = removalSummary(items, ["a", "b"], 1, false);
    expect(r).toEqual({ nodes: 1, items: 2, withEvents: 1, withBinding: 1, keptItems: false });
    expect(removalMessage(r)).toContain("画面項目 2 件も消しました (イベントあり 1 件・結びあり 1 件)");
    expect(removalMessage(removalSummary(items, [], 1, false))).toBeNull();
    expect(removalMessage(removalSummary(items, [], 1, true))).toContain("画面項目は残っています");
  });
});
