/**
 * 長い文を行の配列でも書ける (#1686): 点検が、配列の形でも文字列 1 つと同じに働くこと。
 * 配列は "\n" でつないだ 1 つの文字列と同じ意味。
 */
import { describe, expect, it } from "vitest";
import { checkAntipatterns } from "./processFlowAntipatternValidator";
import { checkSqlColumns, type TableDefinition } from "./sqlColumnValidator";
import type { ProcessFlow } from "../types/v3";

function makeFlow(steps: unknown[]): ProcessFlow {
  return ({
    meta: { id: "test-flow", uuid: "11111111-1111-4111-8111-111111111111", name: "Test Flow", flowType: "screen", createdAt: "2026-01-01", updatedAt: "2026-01-01" },
    context: {},
    actions: [{ id: "action-1", name: "Action 1", steps }],
    authoring: { createdAt: "2026-01-01", updatedAt: "2026-01-01" },
  } as unknown) as ProcessFlow;
}

const codes = (flow: ProcessFlow) => checkAntipatterns(flow, JSON.stringify(flow, null, 2)).map((i) => i.code);

describe("配列の sql / naturalQuery の点検 (#1686)", () => {
  it("複数文 (MULTIPLE_STATEMENTS_IN_SQL) を、配列の sql でも見つける", () => {
    const sql = ["DELETE FROM cart_items WHERE cart_id = @cartId;", "UPDATE carts SET status = 'ordered' WHERE id = @cartId"];
    expect(codes(makeFlow([{ kind: "dbAccess", id: "s1", sql }]))).toContain("MULTIPLE_STATEMENTS_IN_SQL");
    expect(codes(makeFlow([{ kind: "dbAccess", id: "s1", sql: sql.join("\n") }]))).toContain("MULTIPLE_STATEMENTS_IN_SQL");
  });

  it("末尾の ; だけの配列は、複数文ではない", () => {
    expect(codes(makeFlow([{ kind: "dbAccess", id: "s1", sql: ["SELECT *", "  FROM orders", " WHERE id = @orderId;"] }]))).not.toContain("MULTIPLE_STATEMENTS_IN_SQL");
  });

  it("committed の工程は、配列の sql があれば sql 必須の指摘が出ない", () => {
    const withSql = codes(makeFlow([{ kind: "dbAccess", id: "s1", maturity: "committed", sql: ["SELECT 1"] }]));
    expect(withSql.filter((c) => /SQL|MATURITY/i.test(c) && /COMMITTED/i.test(c))).toEqual(codes(makeFlow([{ kind: "dbAccess", id: "s1", maturity: "committed", sql: "SELECT 1" }])).filter((c) => /SQL|MATURITY/i.test(c) && /COMMITTED/i.test(c)));
  });
});

describe("配列の sql の列の点検 (#1686)", () => {
  const tables = [{ id: "customers", name: "customers", columns: [{ id: "c1", name: "id" }, { id: "c2", name: "name" }] }] as unknown as TableDefinition[];
  const unknownCols = (sql: unknown) => checkSqlColumns(makeFlow([{ kind: "dbAccess", id: "s1", sql }]), tables).filter((i) => i.code === "UNKNOWN_COLUMN").map((i) => i.value);

  it("存在しない列を、配列の sql でも見つける (文字列と同じ結果)", () => {
    const lines = ["SELECT id,", "       fake_col", "  FROM customers"];
    expect(unknownCols(lines.join("\n")).some((v) => v.includes("fake_col"))).toBe(true);
    expect(unknownCols(lines)).toEqual(unknownCols(lines.join("\n")));
  });

  it("正しい列は、配列でも指摘されない", () => {
    expect(unknownCols(["SELECT id, name", "  FROM customers"])).toEqual([]);
  });
});
