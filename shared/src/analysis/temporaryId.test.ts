/**
 * 仮の ID (作成の窓が入れる `screen-001` の形) と、点検の「仮の ID が残っています」(#1763)。
 */
import { describe, expect, it } from "vitest";
import { checkDesignLint, isTemporaryId, isTemporaryPhysicalName, nextTemporaryId, temporaryKindOfLabel, temporaryPhysicalNameOf, TEMPORARY_ID_PREFIX, type DesignDocInput } from "../index.js";

describe("nextTemporaryId: いちばん大きい番号の次 (既存の ID と重ならず、番号を使い回さない)", () => {
  it("何も無ければ 001。種類ごとの頭", () => {
    expect(nextTemporaryId("screen", [])).toBe("screen-001");
    expect(nextTemporaryId("table", [])).toBe("table-001");
    expect(nextTemporaryId("processFlow", [])).toBe("flow-001");
    expect(nextTemporaryId("report", [])).toBe("report-001");
    expect(nextTemporaryId("businessFlow", [])).toBe("business-flow-001");
  });
  it("いちばん大きい番号の次にする。抜けた番号 (消した設計の番号) は使い回さない", () => {
    expect(nextTemporaryId("screen", ["screen-001", "screen-002", "cart"])).toBe("screen-003");
    expect(nextTemporaryId("screen", ["screen-001", "screen-003"])).toBe("screen-004");
    expect(nextTemporaryId("screen", ["screen-007"])).toBe("screen-008");
  });
  it("ほかの頭の仮の ID は数えない (view-definition-005 は view の番号ではない)", () => {
    expect(nextTemporaryId("view", ["view-definition-005", "view-002"])).toBe("view-003");
  });
  it("テーブルは、物理名 table_00N の番号も数える (大文字・小文字を問わない)", () => {
    expect(nextTemporaryId("table", ["table-001"], ["TABLE_004"])).toBe("table-005");
  });
  it("出した ID は、既存のどれとも重ならない (多数・3 桁を超えても)", () => {
    const existing = Array.from({ length: 250 }, (_, i) => `screen-${String(i * 2 + 1).padStart(3, "0")}`);
    const id = nextTemporaryId("screen", existing);
    expect(existing).not.toContain(id);
    expect(id).toBe("screen-500");
    const full = Array.from({ length: 1200 }, (_, i) => `flow-${String(i + 1).padStart(3, "0")}`);
    expect(nextTemporaryId("processFlow", full)).toBe("flow-1201");
    expect(isTemporaryId("flow-1201")).toBe(true);
  });
  it("仮の物理名は、ID のハイフンを下線にしたもの", () => {
    expect(temporaryPhysicalNameOf("table-001")).toBe("table_001");
    expect(isTemporaryPhysicalName("table_001")).toBe(true);
    expect(isTemporaryPhysicalName("tables_001")).toBe(false);
  });
});

describe("仮の ID の見分け (作成の窓の自動の仮 ID・「仮の ID を付ける」・点検が同じ決まりを使う)", () => {
  it("どの種類の頭でも、`<頭>-<3 桁以上の数>` は仮", () => {
    for (const prefix of Object.values(TEMPORARY_ID_PREFIX)) expect(isTemporaryId(`${prefix}-001`)).toBe(true);
  });
  it("以前の「仮の ID を付ける」の形 (`<頭>-<16 進 8 桁>`) も仮と分かる", () => {
    expect(isTemporaryId("report-3fa9c2e1")).toBe(true);
    expect(isTemporaryId("business-flow-0b7d4a11")).toBe(true);
  });
  it("意味のある ID は仮ではない (日付・英単語・頭の違うもの)", () => {
    for (const id of ["screen-list", "screen-01", "screen001", "my-screen-001", "flow-abc", "report-20261231", "item-deadbeef", "loan-3fa9c2e1", "", undefined]) expect(isTemporaryId(id)).toBe(false);
  });
  it("作成の窓の呼び名から種類を決める (「仮の ID を付ける」の頭)", () => {
    expect(temporaryKindOfLabel("画面")).toBe("screen");
    expect(temporaryKindOfLabel("テーブル定義")).toBe("table");
    expect(temporaryKindOfLabel("処理フロー")).toBe("processFlow");
    expect(temporaryKindOfLabel("業務フロー")).toBe("businessFlow");
    expect(temporaryKindOfLabel("帳票")).toBe("report");
    expect(temporaryKindOfLabel("ビュー定義")).toBe("viewDefinition");
    expect(temporaryKindOfLabel("ビュー")).toBe("view");
    expect(temporaryKindOfLabel("ページレイアウト")).toBe("pageLayout");
    expect(temporaryKindOfLabel("ガジェット画面")).toBe("gadget");
    expect(temporaryKindOfLabel("ほか")).toBe("item");
  });
});

describe("点検: 仮の ID が残っています (情報)", () => {
  const input = (): DesignDocInput => ({
    project: { name: "t" },
    screens: [{ id: "screen-001", name: "備品貸出", items: [] }, { id: "cart", name: "カート", items: [] }],
    tables: [
      { id: "table-001", name: "備品台帳", physicalName: "table_001", columns: [{ id: "c1", physicalName: "id", dataType: "BIGINT", primaryKey: true }] },
      { id: "table-002", name: "貸出", physicalName: "loans", columns: [{ id: "c1", physicalName: "id", dataType: "BIGINT", primaryKey: true }] },
    ],
    flows: [{ meta: { id: "flow-001", name: "貸出の登録" }, actions: [] }, { meta: { id: "loan-register", name: "x" }, actions: [] }],
    businessFlows: [{ id: "business-flow-001", name: "貸出の業務", lanes: [], steps: [] }],
    reports: [{ id: "report-3fa9c2e1", name: "貸出票" }],
  } as unknown as DesignDocInput);

  it("画面・テーブル・処理フロー・業務フロー・帳票の仮の ID を、情報で 1 件ずつ出す。直し方 (ID 変更) と対象を添える", () => {
    const got = checkDesignLint(input()).filter((x) => /仮の/.test(x.message));
    expect(got.map((x) => [x.severity, x.ref?.kind, x.ref?.id])).toEqual([
      ["info", "screen", "screen-001"],
      ["info", "table", "table-001"],
      ["info", "table", "table-002"],
      ["info", "processFlow", "flow-001"],
      ["info", "businessFlow", "business-flow-001"],
      ["info", "report", "report-3fa9c2e1"],
    ]);
    expect(got[0].message).toMatch(/^仮の ID「screen-001」が残っています。.*「ID 変更」/);
    expect(got[1].message).toMatch(/仮の ID「table-001」と仮の物理名「table_001」が残っています/);
    expect(got[2].message).toMatch(/^仮の ID「table-002」が残っています/);
    expect(got[2].message).not.toMatch(/物理名「/);
  });
  it("意味のある ID だけなら出ない", () => {
    const i = input();
    i.screens.splice(0, 1);
    i.tables.splice(0, 2);
    i.flows.splice(0, 1);
    i.businessFlows = [];
    i.reports = [];
    expect(checkDesignLint(i).filter((x) => /仮の/.test(x.message))).toEqual([]);
  });
});
