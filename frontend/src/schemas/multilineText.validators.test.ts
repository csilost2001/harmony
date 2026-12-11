/**
 * 長い文を行の配列でも書ける (#1686): 点検が、配列の形でも文字列 1 つと同じに働くこと。
 * 配列は "\n" でつないだ 1 つの文字列と同じ意味。
 */
import { describe, expect, it } from "vitest";
import { checkAntipatterns } from "./processFlowAntipatternValidator";
import { checkSqlColumns, type TableDefinition } from "./sqlColumnValidator";
import { checkSqlOrder, type OrderTableDefinition } from "./sqlOrderValidator";
import { checkIdentifierScopes } from "./identifierScope";
import { checkConventionReferences, type ConventionsCatalog } from "./conventionsValidator";
import { collectExpressions } from "../utils/expressionEval";
import { stepResultResolver } from "../utils/reference-completer/processFlowScopeResolver";
import { suggestIndexes } from "../utils/indexSuggestion";
import type { Table } from "../types/v3";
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

// ── 配列の式・SQL を読む所の後戻り防止 (#1686 の差し戻し)。どれも、配列は文字列 1 つと同じ結果になること ──
const flowOf = (steps: unknown[], action: Record<string, unknown> = {}): ProcessFlow => ({
  meta: { id: "f", uuid: "11111111-1111-4111-8111-111111111111", name: "x", flowType: "screen", createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z" },
  actions: [{ id: "a1", name: "f", trigger: "click", inputs: [], steps, ...action }],
}) as unknown as ProcessFlow;

describe("配列の sql・式を読む所の後戻り防止 (#1686)", () => {
  it("sqlOrderValidator: NOT NULL の列への NULL を、配列の INSERT でも見つける", () => {
    const tables: OrderTableDefinition[] = [{ id: "tbl-users", physicalName: "users", columns: [{ id: "c1", physicalName: "name", notNull: true }, { id: "c2", physicalName: "email", notNull: true }], constraints: [] }];
    const lines = ["INSERT INTO users (name, email)", "VALUES (NULL, @inputs.email)"];
    const run = (sql: unknown) => checkSqlOrder(flowOf([{ id: "s1", kind: "dbAccess", description: "d", tableId: "tbl-users", operation: "INSERT", sql }]), tables).filter((i) => i.code === "NULL_NOT_ALLOWED_AT_INSERT").map((i) => i.message);
    expect(run(lines.join("\n")).length).toBeGreaterThan(0);
    expect(run(lines)).toEqual(run(lines.join("\n")));
  });

  it("identifierScope: 配列の compute.expression の、宣言のない識別子を指摘する", () => {
    const run = (expression: unknown) => checkIdentifierScopes(flowOf([{ id: "s1", kind: "compute", description: "", expression, outputBinding: "x" }])).map((i) => i.message);
    expect(run("@nope + 1").length).toBeGreaterThan(0);
    expect(run(["@nope +", "1"])).toEqual(run("@nope +\n1"));
  });

  it("conventionsValidator: 配列の compute.expression の、未定義の @conv 参照を指摘する", () => {
    const catalog = { version: "1.0.0", msg: {}, regex: {}, limit: {} } as unknown as ConventionsCatalog;
    const run = (expression: unknown) => checkConventionReferences(flowOf([{ id: "s1", kind: "compute", description: "", expression }]), catalog).map((i) => `${i.code}`);
    expect(run("@conv.msg.unknownKey").length).toBeGreaterThan(0);
    expect(run(["@conv.msg.unknownKey", "+ ''"])).toEqual(run("@conv.msg.unknownKey\n+ ''"));
  });

  it("collectExpressions: 配列の compute.expression を、つないだ 1 つの式として集める", () => {
    const r = collectExpressions([{ id: "a", kind: "compute", expression: ["@x +", "1"] }]);
    expect(r).toEqual([{ stepId: "a", where: "式", text: "@x +\n1" }]);
  });

  it("processFlowScopeResolver: 配列の sql の AS の別名を、補完の候補にする (コメント内は除く)", () => {
    const flow = flowOf([{ id: "q", kind: "dbAccess", description: "d", operation: "SELECT", sql: ["SELECT id /* AS bad */,", "       name AS goodAlias", "  FROM t"], outputBinding: { name: "r" } }]);
    const v = "@stepResult.q.";
    const res = stepResultResolver.match(v, v.length, { flow });
    expect(res?.phase).toBe("active");
    if (res?.phase === "active") {
      const vals = res.candidates.map((c) => c.value);
      expect(vals).toContain("goodAlias");
      expect(vals).not.toContain("bad");
    }
  });

  it("indexSuggestion: 配列の sql の WHERE から、索引の提案を作る (文字列と同じ)", () => {
    const table = { id: "inv", physicalName: "inv", columns: [{ id: "c-id", physicalName: "id", name: "id", dataType: "BIGINT", primaryKey: true }, { id: "c-p", physicalName: "product_id", name: "p", dataType: "BIGINT" }, { id: "c-s", physicalName: "store_id", name: "s", dataType: "BIGINT" }], indexes: [], constraints: [] } as unknown as Table;
    const run = (sql: unknown) => suggestIndexes(table, [{ meta: { id: "f1", name: "在庫" }, actions: [{ steps: [{ id: "s1", kind: "dbAccess", tableId: "inv", operation: "SELECT", sql }] }] }]).map((s) => s.columns.join(","));
    expect(run("SELECT * FROM inv WHERE product_id = @a AND store_id = @b")).toContain("product_id,store_id");
    expect(run(["SELECT *", "  FROM inv", " WHERE product_id = @a", "   AND store_id = @b"])).toEqual(run("SELECT * FROM inv WHERE product_id = @a AND store_id = @b"));
  });
});
