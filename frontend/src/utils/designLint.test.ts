/**
 * 設計の書き間違いの検査 (shared/src/analysis/designLint.ts)。shared には試験の実行がないので、ここに置く。
 */
import { describe, expect, it } from "vitest";
import { checkDesignLint, issueHint, jsInSql, unknownExpressionFunctions, type DesignDocInput } from "@harmony/shared";

const base = (): DesignDocInput => ({
  project: { name: "t" },
  screens: [{ id: "s1", name: "画面1", items: [{ id: "i1" }, { id: "i2" }] }],
  tables: [
    { id: "customers", name: "顧客", physicalName: "customers", columns: [{ id: "c-id", physicalName: "id", dataType: "BIGINT", primaryKey: true }, { id: "c-code", physicalName: "code", dataType: "VARCHAR", length: 10 }] },
    { id: "orders", name: "注文", physicalName: "orders",
      columns: [{ id: "o-id", physicalName: "id", dataType: "BIGINT", primaryKey: true }, { id: "o-cust", physicalName: "customer_id", dataType: "BIGINT" }, { id: "o-amount", physicalName: "amount", dataType: "DECIMAL", length: 12, scale: 0 }],
      indexes: [{ physicalName: "idx_orders_customer", columns: [{ columnId: "o-cust" }] }],
      constraints: [{ id: "fk", kind: "foreignKey", columnIds: ["o-cust"], referencedTableId: "customers", referencedColumnIds: ["c-id"] }] },
  ],
  flows: [{
    meta: { id: "f1", name: "処理1" },
    actions: [{ id: "a1", inputs: [{ name: "orderId" }], steps: [
      { id: "s-1", kind: "dbAccess", tableId: "orders", sql: "SELECT COALESCE(amount, 0) AS amount FROM orders WHERE id = @inputs.orderId AND note <> 'a => b'" },
      { id: "s-2", kind: "compute", expression: "Math.floor(@rows.map(r => r.amount).length * 1.1) + @fn.tax(@rows[0].amount)" },
      { id: "s-3", kind: "branch", branches: [{ id: "b", code: "A", condition: { kind: "expression", expression: "@amount > 0" }, steps: [{ id: "s-4", kind: "return", bodyExpression: "{ at: @now + duration('P1D') }" }] }] },
    ] }],
  }],
} as unknown as DesignDocInput);

const msgs = (i: DesignDocInput) => checkDesignLint(i).map((x) => `${x.severity}|${x.section}|${x.message}`).join("\n");
type AnyFlow = { actions: Array<{ inputs: Array<{ name: string }>; steps: Array<Record<string, any>> }> };
const flowOf = (i: DesignDocInput) => i.flows[0] as unknown as AnyFlow;
type AnyTable = { columns: Array<Record<string, unknown>>; indexes?: Array<Record<string, unknown>>; constraints?: Array<Record<string, unknown>> };
const tableOf = (i: DesignDocInput, n: number) => i.tables[n] as unknown as AnyTable;

describe("checkDesignLint (設計の書き間違い)", () => {
  it("整った設計は 0 件 (SQL の中の SQL の関数・文字列の中の矢印・Math・@fn・一覧の関数・duration は指摘しない)", () => {
    expect(checkDesignLint(base())).toEqual([]);
  });

  it("桁数のない DECIMAL / NUMERIC を警告する (#1598)。桁数があれば出ない", () => {
    const i = base();
    tableOf(i, 1).columns.push({ id: "o-rate", physicalName: "rate", dataType: "DECIMAL" }, { id: "o-r2", physicalName: "rate2", dataType: "NUMERIC" });
    const out = msgs(i);
    expect(out).toContain("warning|テーブル 注文|カラム「rate」の DECIMAL に桁数がありません");
    expect(out).toContain("カラム「rate2」の NUMERIC に桁数がありません");
    expect(out).not.toContain("「amount」");
  });

  it("外部キーの列と参照先の列: 型・長さの食い違い、列の数の食い違い", () => {
    const i = base();
    tableOf(i, 1).columns[1].dataType = "INTEGER";
    expect(msgs(i)).toContain("外部キーの列「customer_id」(INTEGER) と、参照先「customers.id」(BIGINT) の型が違います");

    const j = base();
    tableOf(j, 1).columns.push({ id: "o-code", physicalName: "customer_code", dataType: "VARCHAR", length: 20 });
    tableOf(j, 1).constraints!.push({ id: "fk2", kind: "foreignKey", columnIds: ["o-code"], referencedTableId: "customers", referencedColumnIds: ["c-code"] });
    expect(msgs(j)).toContain("外部キーの列「customer_code」VARCHAR(20) と、参照先「customers.code」VARCHAR(10) の長さが違います");

    const k = base();
    tableOf(k, 1).constraints![0].columnIds = ["o-cust", "o-id"];
    expect(msgs(k)).toContain("列の数が、参照先と合っていません (2 列 → 1 列)");
  });

  it("索引: 同じ並びは警告、主キー・一意制約と同じ並びと、ほかの索引の先頭と同じ並びは info。一意の索引は残す", () => {
    const i = base();
    const t = tableOf(i, 1);
    t.indexes!.push(
      { physicalName: "idx_dup", columns: [{ columnId: "o-cust" }] },
      { physicalName: "idx_pk", columns: [{ columnId: "o-id" }] },
      { physicalName: "idx_long", columns: [{ columnId: "o-amount" }, { columnId: "o-cust" }] },
      { physicalName: "idx_short", columns: [{ columnId: "o-amount" }] },
      { physicalName: "idx_uq", columns: [{ columnId: "o-amount" }, { columnId: "o-id" }] },
    );
    t.constraints!.push({ id: "uq", kind: "unique", columnIds: ["o-amount", "o-id"] });
    const out = msgs(i);
    expect(out).toContain("warning|テーブル 注文|索引「idx_dup」は、索引「idx_orders_customer」と同じ列の並びです (customer_id)");
    expect(out).toContain("info|テーブル 注文|索引「idx_pk」は、主キーと同じ列の並びです (id)");
    expect(out).toContain("info|テーブル 注文|索引「idx_short」(amount) は、索引「idx_long」(amount, customer_id) の先頭の並びと同じです");
    expect(out).toContain("info|テーブル 注文|索引「idx_uq」は、一意制約と同じ列の並びです (amount, id)");
    // 一意の索引は、ほかの索引の先頭と同じでも、制約の役目があるので指摘しない
    const j = base();
    tableOf(j, 1).indexes = [{ physicalName: "uq_short", unique: true, columns: [{ columnId: "o-cust" }] }, { physicalName: "idx_long", columns: [{ columnId: "o-cust" }, { columnId: "o-amount" }] }];
    expect(checkDesignLint(j)).toEqual([]);
  });

  it("名前の重複: 表示名 (同じ種類の中)・テーブルとカラムの物理名・画面項目の ID", () => {
    const i = base();
    (i.screens as unknown as Array<Record<string, unknown>>).push({ id: "s2", name: "画面1", items: [{ id: "x" }, { id: "x" }] });
    (i.tables as unknown as Array<Record<string, unknown>>).push({ id: "orders2", name: "注文", physicalName: "ORDERS", columns: [{ id: "a", physicalName: "id" }, { id: "b", physicalName: "ID" }] });
    (i.flows as unknown as Array<Record<string, unknown>>).push({ meta: { id: "f2", name: "処理1" }, actions: [] });
    const out = msgs(i);
    expect(out).toContain("画面の名前「画面1」が 2 件にあります (s1、s2)");
    expect(out).toContain("処理フローの名前「処理1」が 2 件にあります (f1、f2)");
    expect(out).toContain("テーブルの名前「注文」が 2 件にあります (orders、orders2)");
    expect(out).toContain("テーブルの物理名「orders」が 2 件にあります");
    expect(out).toContain("カラムの物理名「id」が 2 回使われています");
    expect(out).toContain("画面項目の ID「x」が 2 回使われています");
    // 種類が違えば、同じ名前でも指摘しない (画面「注文」とテーブル「注文」)
    const j = base();
    (j.screens[0] as unknown as Record<string, unknown>).name = "注文";
    expect(checkDesignLint(j)).toEqual([]);
  });

  it("式の欄の、式の言語にない関数を警告する (#1598)。SQL の関数には、SQL の側で書く案内を出す", () => {
    const i = base();
    const steps = flowOf(i).actions[0].steps;
    steps[1].expression = "COALESCE(@amount, 0) + round2(@x)";
    steps[2].branches[0].condition.expression = "Date(@at) > @now && new Date().toISOString() != ''";
    steps[2].branches[0].steps[0].bodyExpression = "{ label: 'COALESCE(a)', n: lower(@name) }";
    const out = msgs(i);
    expect(out).toContain("アクション a1 の工程 s-2: 式に、式の言語にない関数「COALESCE(」があります (expression)。SQL の関数は、DB アクセスの SQL の中だけで使えます");
    expect(out).toContain("関数「round2(」があります (expression)。使えるのは");
    expect(out).toContain("アクション a1 の工程 s-3: 式に、式の言語にない関数「Date(」があります (branches[0].condition.expression)");
    expect(out).toContain("アクション a1 の工程 s-4: 式に、式の言語にない関数「lower(」があります (bodyExpression)");
    // 文字列の値の中は、式ではない
    expect(out).not.toContain("工程 s-4: 式に、式の言語にない関数「COALESCE(」");
    // 道の中の工程を、道の持ち主の工程として二重に指摘しない
    expect(out.match(/関数「lower\(」/g)).toHaveLength(1);
  });

  it("人向けの自由記述 (validation の conditions・説明) は、式として見ない", () => {
    const i = base();
    flowOf(i).actions[0].steps.push({ id: "s-9", kind: "validation", conditions: "数量は SUM(明細) 以下 (上限は max(…) を参照)", description: "check(必須)" });
    expect(checkDesignLint(i)).toEqual([]);
  });

  it("SQL の中の JavaScript の式を警告する (#1598)", () => {
    const i = base();
    flowOf(i).actions[0].steps[0].sql = "SELECT * FROM orders WHERE account_id IN (@inputs.items.map(i => i.accountId)) -- @inputs.orderId";
    const out = msgs(i);
    expect(out).toContain("アクション a1 の工程 s-1: SQL の中に JavaScript の式 (.map() があります");
    expect(jsInSql("SELECT 1 -- a => b\n/* x.map(y) */ FROM t WHERE a = 'x => y'")).toBeNull();
    expect(jsInSql("SELECT * FROM t WHERE id IN (@ids.filter (x => x > 0))")).toBe(".filter (");
    expect(jsInSql("SELECT a >= 1, b <= 2 FROM t")).toBeNull();
  });

  it("どの工程からも読まれていない入力を info で知らせる。@inputs をまるごと渡すとき・工程が無いときは見ない", () => {
    const i = base();
    flowOf(i).actions[0].inputs.push({ name: "memo" }, { name: "order" });
    const out = msgs(i);
    expect(out).toContain("info|処理フロー 処理1|アクション a1 の入力のうち、どの工程からも読まれていないものがあります: memo、order");
    expect(out).not.toContain("orderId、");
    const j = base();
    flowOf(j).actions[0].inputs.push({ name: "memo" });
    flowOf(j).actions[0].steps.push({ id: "s-8", kind: "commonProcess", refId: "x", argumentMapping: { all: "@inputs" } });
    expect(checkDesignLint(j)).toEqual([]);
    const k = base();
    flowOf(k).actions[0].steps = [];
    expect(checkDesignLint(k)).toEqual([]);
  });

  it("unknownExpressionFunctions: 前に . @ の付く呼び出し・語は関数として数えない", () => {
    expect(unknownExpressionFunctions("@managerOf(@id) && @items.some(i => i.q > 0) && Math.max(1, 2) > 0 && typeof (@x) == 'string'")).toEqual([]);
    expect(unknownExpressionFunctions("parseInt(@a) + parseInt(@b) + Number (@c)")).toEqual(["parseInt", "Number"]);
  });

  it("警告には、直し方の案内 (hint) が付く", () => {
    const i = base();
    tableOf(i, 1).columns.push({ id: "o-rate", physicalName: "rate", dataType: "DECIMAL" }, { id: "o-dup", physicalName: "RATE", dataType: "DECIMAL", length: 5, scale: 4 });
    tableOf(i, 1).columns[1].dataType = "INTEGER";
    tableOf(i, 1).indexes!.push({ physicalName: "idx_dup", columns: [{ columnId: "o-cust" }] });
    (i.screens as unknown as Array<Record<string, unknown>>).push({ id: "s2", name: "画面1", items: [{ id: "x" }, { id: "x" }] });
    (i.tables as unknown as Array<Record<string, unknown>>).push({ id: "orders2", name: "注文2", physicalName: "orders", columns: [] });
    const steps = flowOf(i).actions[0].steps;
    steps[0].sql = "SELECT * FROM t WHERE id IN (@ids.map(x => x))";
    steps[1].expression = "COALESCE(@a, 0)";
    flowOf(i).actions[0].inputs.push({ name: "memo" });
    const issues = checkDesignLint(i);
    expect(issues.length).toBeGreaterThanOrEqual(10);
    for (const x of issues) expect(issueHint(x), x.message).toBeTruthy();
  });
});
