/**
 * 長い文を行の配列でも書ける (#1686): 設計の点検・分析・生成の材料が、配列の形でも文字列 1 つと同じに働くこと。
 * 配列は "\n" でつないだ 1 つの文字列と同じ意味。
 */
import { describe, expect, it } from "vitest";
import { analyzeImpact, buildDesignGraph, checkDesignLint, checkIntegrity, deriveColumnMap, deriveSqlCatalog, issueHint, type DesignDocInput } from "../index.js";
import { buildStateMachinePlans } from "../stateMachineGen.js";
import { generateRuntimeContext } from "../runtimeContextGen.js";

type Rec = Record<string, unknown>;

const SQL_LINES = ["SELECT id,", "       amount", "  FROM orders", " WHERE id IN (@ids.map(x => x))"];

const flowInput = (steps: Rec[], actionExtra: Rec = {}): DesignDocInput => ({
  project: { name: "t" },
  screens: [],
  tables: [{ id: "orders", name: "注文", physicalName: "orders", columns: [{ id: "o-id", physicalName: "id", dataType: "BIGINT", primaryKey: true }, { id: "o-amount", physicalName: "amount", dataType: "INTEGER" }, { id: "o-memo", physicalName: "memo", dataType: "TEXT" }] }],
  flows: [{ meta: { id: "f1", name: "処理1" }, actions: [{ id: "a1", name: "a", trigger: "click", inputs: [], steps, ...actionExtra }] }],
} as unknown as DesignDocInput);

describe("配列の sql (#1686)", () => {
  it("SQL の中の JavaScript の式を、配列でも見つける (文字列と同じ指摘)", () => {
    const msg = (sql: unknown) => checkDesignLint(flowInput([{ id: "s1", kind: "dbAccess", tableId: "orders", sql }])).map((i) => (i.detail ?? i.message)).filter((m) => m.includes("JavaScript"));
    expect(msg(SQL_LINES.join("\n")).length).toBe(1);
    expect(msg(SQL_LINES)).toEqual(msg(SQL_LINES.join("\n")));
  });

  it("コメントの行も、行をまたいで除く (行ごとではなく、つないだ 1 つの文として見る)", () => {
    const sql = ["SELECT id", "  FROM orders /* ids.map(", "  x) */"];
    const issues = checkDesignLint(flowInput([{ id: "s1", kind: "dbAccess", tableId: "orders", sql }])).filter((i) => (i.detail ?? i.message).includes("JavaScript"));
    expect(issues).toEqual([]);
  });

  it("SQL の対応表 (deriveSqlCatalog) に、配列の sql も載る", () => {
    const e = deriveSqlCatalog(flowInput([{ id: "s1", kind: "dbAccess", tableId: "orders", operation: "SELECT", sql: SQL_LINES }]));
    expect(e).toHaveLength(1);
    expect(e[0].sql).toBe(SQL_LINES.join("\n"));
  });

  it("列の使用 (deriveColumnMap) と影響分析 (analyzeImpact) が、配列の sql を読む", () => {
    const input = flowInput([{ id: "s1", kind: "dbAccess", tableId: "orders", operation: "SELECT", sql: ["SELECT id", "  FROM orders"] }]);
    const unused = (i: DesignDocInput) => deriveColumnMap(i).unusedColumns.map((c) => c.column.physicalName).sort();
    const asString = flowInput([{ id: "s1", kind: "dbAccess", tableId: "orders", operation: "SELECT", sql: "SELECT id\nFROM orders" }]);
    expect(unused(input)).toEqual(unused(asString));
    expect(unused(input)).toContain("amount");
    expect(unused(input)).not.toContain("id");
    const impact = (i: DesignDocInput) => JSON.stringify(analyzeImpact(i, "table", "orders", {}, buildDesignGraph(i)));
    expect(impact(input)).toBe(impact(asString));
  });

  it("結果の形・工程の点検 (checkIntegrity) が、配列の式でも働く (一覧を項目名で読む)", () => {
    const steps = (expression: unknown) => [
      { id: "s1", kind: "dbAccess", tableId: "orders", operation: "SELECT", sql: "SELECT 1", outputBinding: { name: "rows", shape: "list" } },
      { id: "s2", kind: "compute", expression },
    ];
    const msgs = (expr: unknown) => checkIntegrity(flowInput(steps(expr))).map((i) => (i.detail ?? i.message)).filter((m) => m.includes("項目名で読んでいます"));
    expect(msgs("@rows.name").length).toBe(1);
    expect(msgs(["@rows", "  .name"]).length).toBe(msgs("@rows\n  .name").length);
    expect(msgs(["@rows.name"]).length).toBe(1);
  });
});

describe("状態遷移の生成の材料が、配列の sql を読む (#1686)", () => {
  const card = { id: "card", physicalName: "card", name: "カード", columns: [{ id: "col-id", physicalName: "id", primaryKey: true, dataType: "BIGINT" }, { id: "col-state", physicalName: "state" }, { id: "col-version", physicalName: "version" }] };
  const plansFor = (sql: unknown) => buildStateMachinePlans({
    project: { name: "p" }, screens: [], tables: [card],
    flows: [{ meta: { id: "card-transition", name: "動かす" }, actions: [{ id: "act-001", inputs: [{ name: "id", required: true }, { name: "to", required: true }], steps: [{ id: "s2", kind: "dbAccess", operation: "UPDATE", sql }] }] }],
    genericDefinitions: [{ kind: "state-machine", name: "CardState", stateColumn: { tableId: "card", columnId: "col-state" }, states: [], transitions: [{ from: "Draft", to: "Ready", trigger: "t", processFlowId: "card-transition", actionId: "act-001" }] }],
  } as unknown as DesignDocInput);

  it("状態に入れる入力 (SET state = @inputs.to) を、配列の sql から見つける (文字列と同じ)", () => {
    const lines = ["UPDATE card", "   SET state = @inputs.to,", "       version = version + 1", " WHERE id = @inputs.id"];
    const fromString = plansFor(lines.join("\n"));
    expect(fromString[0].flowInputs[0].toInput).toBe("to");
    expect(plansFor(lines)).toEqual(fromString);
  });
});

// ── commonProcess と取引 (#1686 の 2) ──
const callee = (id: string, steps: Rec[], actionExtra: Rec = {}) => ({ meta: { id, name: `共通 ${id}`, flowType: "common" }, actions: [{ id: "act-1", name: id, trigger: "auto", steps, ...actionExtra }] });
const call = (refId: string, id = "c1"): Rec => ({ id, kind: "commonProcess", description: "呼ぶ", refId });
const ext = (id: string, extra: Rec = {}): Rec => ({ id, kind: "externalSystem", description: "外へ", ...extra });
const txScope = (steps: Rec[], extra: Rec = {}): Rec => ({ id: "tx", kind: "transactionScope", description: "取引", steps, ...extra });
const withFlows = (caller: Rec[], callerAction: Rec, ...others: unknown[]): DesignDocInput => ({
  project: { name: "t" }, screens: [], tables: [],
  flows: [{ meta: { id: "main", name: "呼び元" }, actions: [{ id: "a1", name: "a", trigger: "click", steps: caller, ...callerAction }] }, ...others],
} as unknown as DesignDocInput);
const issues = (i: DesignDocInput, includes: string) => checkIntegrity(i).filter((x) => (x.detail ?? x.message).includes(includes));

describe("transaction: mandatory の処理を、取引の外から呼ぶと error (#1686)", () => {
  const mandatory = callee("audit-log", [{ id: "w", kind: "dbAccess", description: "d", tableId: "t", operation: "INSERT" }], { transaction: "mandatory" });

  it("取引の外から呼ぶと error", () => {
    const r = issues(withFlows([call("audit-log")], {}, mandatory), "取引の中でだけ");
    expect(r).toHaveLength(1);
    expect(r[0].severity).toBe("error");
    expect((r[0].detail ?? r[0].message)).toContain("共通 audit-log");
    expect(r[0].ref).toEqual({ kind: "processFlow", id: "main" });
  });

  it("transactionScope の steps の中から呼ぶなら出ない (入れ子の道の中でも)", () => {
    expect(issues(withFlows([txScope([call("audit-log")])], {}, mandatory), "取引の中でだけ")).toEqual([]);
    const branch: Rec = { id: "b", kind: "branch", description: "分岐", branches: [{ id: "x", code: "A", condition: { kind: "expression", expression: "1 == 1" }, steps: [call("audit-log")] }] };
    expect(issues(withFlows([txScope([branch])], {}, mandatory), "取引の中でだけ")).toEqual([]);
  });

  it("呼び元の action 自身が mandatory なら、取引の中とみなす", () => {
    expect(issues(withFlows([call("audit-log")], { transaction: "mandatory" }, mandatory), "取引の中でだけ")).toEqual([]);
  });

  it("onCommit・onRollback の中は、取引の外 (error)", () => {
    expect(issues(withFlows([txScope([], { onCommit: [call("audit-log")] })], {}, mandatory), "取引の中でだけ")).toHaveLength(1);
    expect(issues(withFlows([txScope([], { onRollback: [call("audit-log")] })], {}, mandatory), "取引の中でだけ")).toHaveLength(1);
  });

  it("mandatory でない処理を外から呼んでも出ない / 呼び先がなければ参照の検査に任せる", () => {
    expect(issues(withFlows([call("plain")], {}, callee("plain", [])), "取引の中でだけ")).toEqual([]);
    expect(issues(withFlows([call("nope")], {}), "取引の中でだけ")).toEqual([]);
  });

  it("呼び先のアクションが複数で、mandatory が一部だけなら、どれを呼ぶか決められないので見ない", () => {
    const two = { meta: { id: "two", name: "二つ", flowType: "common" }, actions: [{ id: "x", name: "x", trigger: "auto", steps: [], transaction: "mandatory" }, { id: "y", name: "y", trigger: "auto", steps: [] }] };
    expect(issues(withFlows([call("two")], {}, two), "取引の中でだけ")).toEqual([]);
  });
});

describe("取引の中で呼ぶ処理が外部システムを含むと warning (#1686)", () => {
  const WORD = "外部システム";
  const run = (calleeSteps: Rec[], caller?: Rec[]) => issues(withFlows(caller ?? [txScope([call("pay")])], {}, callee("pay", calleeSteps)), WORD);

  it("呼び先に externalSystem があると warning。文言に、呼ぶ先の処理フローと外部呼び出しの工程を入れる", () => {
    const r = run([ext("charge")]);
    expect(r).toHaveLength(1);
    expect(r[0].severity).toBe("warning");
    expect((r[0].detail ?? r[0].message)).toContain("共通 pay");
    expect((r[0].detail ?? r[0].message)).toContain("charge");
    expect(r[0].ref).toEqual({ kind: "processFlow", id: "main" });
  });

  it("入れ子の工程の中・さらに呼ぶ先 (再帰) にある外部呼び出しも見つける", () => {
    const nested: Rec = { id: "b", kind: "branch", description: "分岐", branches: [{ id: "x", code: "A", condition: { kind: "expression", expression: "1 == 1" }, steps: [ext("charge")] }] };
    expect(run([nested])).toHaveLength(1);
    const inner = callee("inner", [ext("deep")]);
    const r = issues(withFlows([txScope([call("outer")])], {}, callee("outer", [call("inner", "c2")]), inner), WORD);
    expect(r).toHaveLength(1);
    expect((r[0].detail ?? r[0].message)).toContain("deep");
  });

  it("呼ぶ先の onCommit の中・fireAndForget の外部呼び出しは除く", () => {
    expect(run([txScope([], { onCommit: [ext("notify")] })])).toEqual([]);
    expect(run([ext("notify", { fireAndForget: true })])).toEqual([]);
    expect(run([txScope([ext("mail", { fireAndForget: true })], { onCommit: [ext("after")] })])).toEqual([]);
  });

  it("onRollback の中の外部呼び出し (補償) も、取引の外なので除く", () => {
    expect(run([txScope([], { onRollback: [ext("undo")] })])).toEqual([]);
  });

  it("呼ぶ側が取引の外なら出ない / 呼び元の action が mandatory のときは中とみなす", () => {
    expect(run([ext("charge")], [call("pay")])).toEqual([]);
    const i = withFlows([call("pay")], { transaction: "mandatory" }, callee("pay", [ext("charge")]));
    expect(issues(i, WORD)).toHaveLength(1);
  });

  it("呼び合いのループでも止まる", () => {
    const a = callee("a", [call("b", "c2")]); const b = callee("b", [call("a", "c3"), ext("x")]);
    expect(issues(withFlows([txScope([call("a")])], {}, a, b), WORD)).toHaveLength(1);
  });
});

describe("取引の点検の指摘には、直し方の案内 (hint) が付く (#1686)", () => {
  it("2 つの指摘とも hint がある", () => {
    const mandatory = callee("audit-log", [], { transaction: "mandatory" });
    const e = issues(withFlows([call("audit-log")], {}, mandatory), "取引の中でだけ")[0];
    expect(issueHint(e)).toContain("transactionScope");
    const w = issues(withFlows([txScope([call("pay")])], {}, callee("pay", [ext("charge")])), "外部システム")[0];
    expect(issueHint(w)).toContain("fireAndForget");
  });
});

describe("配列の式・SQL を読む所の後戻り防止 (#1686)", () => {
  it("designLint: 配列の compute.expression の、式にない関数も指摘する (文字列と同じ)", () => {
    const msgs = (expression: unknown) => checkDesignLint(flowInput([{ id: "s1", kind: "compute", expression }])).map((i) => (i.detail ?? i.message)).filter((m) => m.includes("parseInt"));
    expect(msgs("parseInt(@a) + 1").length).toBe(1);
    expect(msgs(["parseInt(@a)", "  + 1"])).toEqual(msgs("parseInt(@a)\n  + 1"));
    expect(msgs(["parseInt(@a)", "  + 1"]).length).toBe(1);
  });

  it("runtimeContextGen: 配列の式が読む @identity・@setting を、文字列と同じに集める", () => {
    const gen = (expression: unknown) => generateRuntimeContext({
      project: { name: "p" }, screens: [], tables: [],
      flows: [{ meta: { id: "f", name: "f" }, actions: [{ id: "a", name: "a", trigger: "click", steps: [{ id: "s", kind: "compute", description: "", expression }] }] }],
    } as unknown as DesignDocInput);
    const lines = ["@identity.sub +", "@setting.retryMax"];
    expect(gen(lines).uses).toEqual(gen(lines.join("\n")).uses);
    expect(gen(lines).uses.identity).toBe(true);
    expect(gen(lines).uses.setting).toBe(true);
  });
});

describe("共通処理と取引の点検の補足 (#1686 の差し戻し)", () => {
  it("呼ぶ先のアクションが複数のとき、外部呼び出しの warning は、どのアクションにあっても出す (error は全アクションが mandatory のときだけ)", () => {
    const two = { meta: { id: "two", name: "二つ", flowType: "common" }, actions: [{ id: "x", name: "x", trigger: "auto", steps: [], transaction: "mandatory" }, { id: "y", name: "y", trigger: "auto", steps: [ext("charge")] }] };
    expect(issues(withFlows([txScope([call("two")])], {}, two), "外部システム")).toHaveLength(1);
    expect(issues(withFlows([call("two")], {}, two), "取引の中でだけ")).toEqual([]);
  });

  it("呼ぶ先の onCommit の下に、さらに transactionScope を書けば、その取引の中の外部呼び出しは対象になる", () => {
    const inner = txScope([ext("charge")]);
    const r = issues(withFlows([txScope([call("pay")])], {}, callee("pay", [txScope([], { onCommit: [inner] })])), "外部システム");
    expect(r).toHaveLength(1);
    expect((r[0].detail ?? r[0].message)).toContain("charge");
  });

  it("対象は externalSystem だけ (aiCall・eventPublish は指摘しない)。mandatory を HTTP の入口のアクションに付けても指摘しない", () => {
    const others = callee("pay", [{ id: "ai", kind: "aiCall", description: "AI" }, { id: "ev", kind: "eventPublish", description: "発行", topic: "t" }]);
    expect(issues(withFlows([txScope([call("pay")])], {}, others), "外部システム")).toEqual([]);
    const http = withFlows([{ id: "w", kind: "dbAccess", description: "d" }], { transaction: "mandatory", httpRoute: { method: "POST", path: "/x" } });
    expect(checkIntegrity(http).filter((i) => (i.detail ?? i.message).includes("取引"))).toEqual([]);
  });
});
