/**
 * 要確認の「直す」の飛び先 (#1767)。指摘の種類ごとに、開く画面・選ぶもの・印を付ける欄・どこまで届くかを確かめる。
 * 飛び先は位置 (location) と対象 (ref) から引く。人向けの文・機械向けの文を変えても、飛び先は変わらない。
 * 種類ごとの表は docs/spec/design-check.md「要確認の飛び先」。
 */
import { describe, expect, it } from "vitest";
import type { DocIssue } from "../designDocument.js";
import { issueFixPlace, issueJump, itemFieldFromPointer } from "./issueJump.js";

const issue = (x: Partial<DocIssue>): DocIssue => ({ severity: "warning", section: "s", message: "人向けの文", detail: "機械向けの文", location: {}, ...x });

describe("画面", () => {
  // 画面の設計を 1 つにしたので、画面項目の欄は、デザインの右の詳細の欄まで届く (screen-unified-editor.md 2.7.3。#1768 の 3 で替えた)
  it("項目の欄 → 画面のデザインで項目 (置いた部品) を選び、右の詳細の欄に印", () => {
    const j = issueJump(issue({ ref: { kind: "screen", id: "customer-edit" }, location: { field: "maxLength", ids: { itemId: "phone", screenId: "customer-edit" } } }))!;
    expect(j).toMatchObject({ path: "/screen/design/customer-edit", select: { kind: "item", id: "phone", field: "maxLength" }, reach: "field", fieldLabel: "最大桁" });
    expect(j.screenField).toMatchObject({ tab: "data", field: "maxLength" });
  });
  it("入力例・イベントの呼ぶ処理フロー・入力の誤りの文・項目の ID・選択肢・状態も欄まで", () => {
    for (const [field, label, tab] of [["placeholder", "入力例", "look"], ["events[0].handlerFlowId", "呼ぶ処理フロー", "behavior"], ["errorMessages.required", "入力の誤りのときの文", "data"], ["id", "項目 ID", "look"], ["options", "選択肢", "data"], ["visibleWhen", "表示する条件", "data"]] as const) {
      const j = issueJump(issue({ ref: { kind: "screen", id: "a" }, location: { field, ids: { itemId: "x" } } }))!;
      expect(j.reach, field).toBe("field");
      expect(j.fieldLabel, field).toBe(label);
      expect(j.select?.field, field).toBe(field);
      expect(j.screenField?.tab, field).toBe(tab);
    }
  });
  it("値の出所と保存先 (binding)・表示書式: 入出力に関わらず、データの欄まで (入力の項目にも欄がある。仕様 5.2)", () => {
    for (const field of ["binding.ref.columnId", "binding", "displayFormat"]) {
      const j = issueJump(issue({ ref: { kind: "screen", id: "a" }, location: { field, ids: { itemId: "phone", columnId: "c1" } } }))!;
      expect(j, field).toMatchObject({ path: "/screen/design/a", select: { kind: "item", id: "phone" }, reach: "field" });
      expect(j.screenField?.tab, field).toBe("data");
    }
  });
  it("今の画面では直せない欄 (refKey など) は、データの「その他の欄」(読むだけ) まで。直せないことを知らせる", () => {
    const j = issueJump(issue({ ref: { kind: "screen", id: "a" }, location: { field: "refKey", ids: { itemId: "x" } } }))!;
    expect(j).toMatchObject({ reach: "field", fieldLabel: "その他の欄" });
    expect(j.note).toContain("直せない");
  });
  it("設計の中の位置があれば、どのイベントの欄かまで引く (位置の欄 handlerFlowId だけでは、イベントの欄と分からない)", () => {
    const j = issueJump(issue({ ref: { kind: "screen", id: "a" }, location: { field: "handlerFlowId", path: "/items/1/events/0/handlerFlowId", ids: { itemId: "mail" } } }))!;
    expect(j).toMatchObject({ select: { kind: "item", id: "mail", field: "events[0].handlerFlowId" }, reach: "field", fieldLabel: "呼ぶ処理フロー" });
    expect(itemFieldFromPointer("/items/0/binding/ref/columnId")).toBe("binding.ref.columnId");
    expect(itemFieldFromPointer("/actions/0/steps/1")).toBeUndefined();
  });
  it("位置の欄が無いときは、機械向けの文の終わりの (欄の道) で引く。人向けの文は読まない", () => {
    const j = issueJump(issue({ ref: { kind: "screen", id: "a" }, message: "長さ (maxLength)", detail: "項目「x」の何か (pattern)", location: { ids: { itemId: "x" } } }))!;
    expect(j.select?.field).toBe("pattern");
  });
  it("欄の分からない項目の指摘は、項目を選んで「チェック」を開くまで", () => {
    const j = issueJump(issue({ ref: { kind: "screen", id: "a" }, location: { ids: { itemId: "x" } } }))!;
    expect(j).toMatchObject({ reach: "element", select: { kind: "item", id: "x" } });
    expect(j.note).toContain("チェック");
  });
  it("部品の指摘 (配置) → 部品を選ぶ。部品の欄 (行き先など) なら、その欄まで", () => {
    const j = issueJump(issue({ ref: { kind: "screen", id: "a" }, location: { ids: { nodeId: "n1", itemId: "gone" } } }))!;
    expect(j).toMatchObject({ path: "/screen/design/a", select: { kind: "node", id: "n1" }, reach: "element" });
    const k = issueJump(issue({ ref: { kind: "screen", id: "a" }, location: { field: "props.screenRef", ids: { nodeId: "save" } } }))!;
    expect(k).toMatchObject({ select: { kind: "node", id: "save", field: "props.screenRef" }, reach: "field", fieldLabel: "押したら移る画面 / 終わったら" });
    expect(k.screenField?.tab).toBe("behavior");
  });
  it("画面全体の指摘 → 画面デザインを開くまで", () => {
    expect(issueJump(issue({ ref: { kind: "screen", id: "a b" }, location: { ids: { screenId: "a b" } } }))).toMatchObject({ path: "/screen/design/a%20b", reach: "design" });
  });
});

describe("テーブル", () => {
  it("列の欄 → 列を選び、欄に印", () => {
    expect(issueJump(issue({ ref: { kind: "table", id: "t" }, location: { field: "scale", ids: { columnId: "c1", tableId: "t" } } }))).toMatchObject({ path: "/table/edit/t", select: { kind: "column", id: "c1", field: "scale" }, reach: "field", fieldLabel: "スケール" });
  });
  it("外部キーの参照先の列 (列の ID は参照先のテーブルのもの) → 制約を選び、要約に印", () => {
    const j = issueJump(issue({ ref: { kind: "table", id: "t" }, location: { field: "referencedColumnIds", path: "/constraints/1/referencedColumnIds", ids: { constraintId: "fk2", columnId: "other", tableId: "t" } } }))!;
    expect(j).toMatchObject({ select: { kind: "constraint", id: "fk2", field: "referencedColumnIds" }, reach: "field" });
  });
  it("欄の分からない列の指摘は列まで、テーブル全体の指摘はテーブルを開くまで", () => {
    expect(issueJump(issue({ ref: { kind: "table", id: "t" }, location: { ids: { columnId: "c1" } } }))?.reach).toBe("element");
    expect(issueJump(issue({ ref: { kind: "table", id: "t" }, location: { ids: { tableId: "t" } } }))).toMatchObject({ path: "/table/edit/t", reach: "design" });
  });
});

describe("処理フロー", () => {
  it("工程の欄 → アクションを添えて工程を選び、欄に印 (出ていれば)", () => {
    expect(issueJump(issue({ ref: { kind: "processFlow", id: "f" }, location: { field: "tableId", ids: { actionId: "a1", stepId: "s1" } } }))).toMatchObject({ path: "/process-flow/edit/f", select: { kind: "step", id: "s1", field: "tableId", within: "a1" }, reach: "field" });
  });
  it("欄の無い工程の指摘は工程まで。アクションの指摘はアクションまで。試験シナリオ・処理フロー全体は開くまで", () => {
    expect(issueJump(issue({ ref: { kind: "processFlow", id: "f" }, location: { ids: { actionId: "a1", stepId: "s1" } } }))?.reach).toBe("element");
    expect(issueJump(issue({ ref: { kind: "processFlow", id: "f" }, location: { field: "inputs", ids: { actionId: "a1" } } }))).toMatchObject({ select: { kind: "action", id: "a1" }, reach: "element" });
    expect(issueJump(issue({ ref: { kind: "processFlow", id: "f" }, location: { path: "/authoring/testScenarios/0/then/0", ids: { scenarioId: "x" } } }))).toMatchObject({ reach: "design" });
    expect(issueJump(issue({ ref: { kind: "processFlow", id: "f" }, location: { field: "meta.screenId" } }))?.reach).toBe("design");
  });
});

describe("業務フロー・帳票・ビュー定義・汎用定義・開く画面の無い指摘", () => {
  it("業務フローの工程の欄・レーン", () => {
    expect(issueJump(issue({ ref: { kind: "businessFlow", id: "b" }, location: { field: "lane", ids: { stepId: "s1", laneId: "L" } } }))).toMatchObject({ path: "/business-flow/edit/b", select: { kind: "step", id: "s1", field: "lane" }, reach: "field", fieldLabel: "レーン" });
    expect(issueJump(issue({ ref: { kind: "businessFlow", id: "b" }, location: { field: "roleRef", ids: { laneId: "L" } } }))).toMatchObject({ select: { kind: "lane", id: "L" }, reach: "field" });
    expect(issueJump(issue({ ref: { kind: "businessFlow", id: "b" }, location: {} }))?.reach).toBe("design");
  });
  it("帳票の項目・部 (見本を選ぶまで)", () => {
    expect(issueJump(issue({ ref: { kind: "report", id: "r" }, location: { ids: { sectionId: "sec", fieldId: "f1" } } }))).toMatchObject({ path: "/report/edit/r", select: { kind: "item", id: "f1", within: "sec" }, reach: "element" });
    expect(issueJump(issue({ ref: { kind: "report", id: "r" }, location: { ids: { sectionId: "sec" } } }))).toMatchObject({ select: { kind: "section", id: "sec" } });
  });
  it("ビュー定義・汎用定義は、位置の ID で開く", () => {
    expect(issueJump(issue({ location: { ids: { viewDefinitionId: "board" } } }))).toMatchObject({ path: "/view-definition/edit/board", reach: "design" });
    expect(issueJump(issue({ location: { ids: { definitionKind: "state-machine", definitionName: "OrderStatus" } } }))).toMatchObject({ path: "/generic-definition/state-machine/OrderStatus", reach: "design" });
  });
  it("開く画面の無い指摘 (権限の表・カタログのイベントなど) は null。代わりに、どこで直すか (ファイル・設定の名前) を短く出す", () => {
    expect(issueJump(issue({ section: "権限 price.view" }))).toBeNull();
    expect(issueFixPlace(issue({ section: "権限 price.view" }))).toContain("規約カタログ");
    expect(issueFixPlace(issue({ section: "イベント order.created" }))).toContain("規約カタログ");
    expect(issueFixPlace(issue({ section: "独自部品 検索バー" }))).toContain("layout-components.json");
    expect(issueFixPlace(issue({ section: "読み込み", location: { path: "tables/broken.json" } }))).toBe("ファイル tables/broken.json を直す");
    expect(issueFixPlace(issue({ section: "なにか 新しい区分" }))).toBe("「なにか 新しい区分」の設定・ファイル");
    // 「直す」が出る指摘には出さない
    expect(issueFixPlace(issue({ ref: { kind: "table", id: "t" } }))).toBeUndefined();
  });
  it("対象の無い運用の指摘 (承認) も、位置の ID で開く", () => {
    expect(issueJump(issue({ location: { field: "maturity", ids: { reportId: "r1" } } }))?.path).toBe("/report/edit/r1");
    expect(issueJump(issue({ location: { ids: { sequenceId: "q" } } }))?.path).toBe("/sequence/edit/q");
    expect(issueJump(issue({ location: { ids: { viewId: "v" } } }))?.path).toBe("/view/edit/v");
    expect(issueJump(issue({ location: { ids: { businessFlowId: "b" } } }))?.path).toBe("/business-flow/edit/b");
  });
});
