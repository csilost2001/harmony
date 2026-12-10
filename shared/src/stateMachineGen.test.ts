import { describe, expect, it } from "vitest";
import type { DesignDocInput } from "./designDocument.js";
import { analyzeGuardExpression, buildStateMachinePlans } from "./stateMachineGen.js";

/** 生成のコード (`(g) => <ts>`) を、その場で動かす (試験だけ。生成物はこの文をそのまま写す) */
function run(ts: string, g: Record<string, unknown>): unknown {
  return new Function("g", `return (${ts});`)(g);
}

describe("遷移の条件の式 (#1646)", () => {
  it("@row・@setting・@identity・@inputs を集め、== / != を === / !== に、参照の先を ?. に写す", () => {
    const a = analyzeGuardExpression("@row.title != null && @row.title.trim() != '' && ['operator', 'admin'].includes(@identity.role) && @inputs.version == @row.version && @row.review_rounds <= @setting.reviewMaxRounds");
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    expect(a.rowColumns).toEqual(["title", "version", "review_rounds"]);
    expect(a.settings).toEqual(["reviewMaxRounds"]);
    expect(a.identity).toEqual(["role"]);
    expect(a.inputs).toEqual(["version"]);
    expect(a.otherRefs).toEqual([]);
    expect(a.ts).toBe("((((g.row.title != null) && (g.row.title?.trim() !== \"\")) && [\"operator\", \"admin\"]?.includes(g.identity.role)) && (g.inputs.version === g.row.version)) && (g.row.review_rounds <= g.setting.reviewMaxRounds)");
  });

  it("写したコードは、式の言葉と同じに判定する (null の先は undefined・型を変えずに比べる)", () => {
    const ts = analyzeGuardExpression("@row.title != null && @row.title.trim() != '' && ['operator', 'admin'].includes(@identity.role)").ok
      ? (analyzeGuardExpression("@row.title != null && @row.title.trim() != '' && ['operator', 'admin'].includes(@identity.role)") as { ts: string }).ts : "";
    expect(run(ts, { row: { title: "題" }, identity: { role: "operator" } })).toBe(true);
    expect(run(ts, { row: { title: "  " }, identity: { role: "operator" } })).toBe(false);
    expect(run(ts, { row: { title: null }, identity: { role: "admin" } })).toBe(false);
    expect(run(ts, { row: { title: "題" }, identity: { role: "writer" } })).toBe(false);
    expect(run(ts, { row: { title: "題" }, identity: { role: null } })).toBe(false);
    // ?. の先 (undefined) も、null と比べると「値が無い」(式の言葉では null)
    const missing = (analyzeGuardExpression("@identity.claims.team == null") as { ts: string }).ts;
    expect(run(missing, { identity: { claims: null } })).toBe(true);
    expect(run(missing, { identity: { claims: { team: "a" } } })).toBe(false);
    const neg = analyzeGuardExpression("- -@row.a > 0");
    expect(neg.ok && neg.ts).toBe("-(-g.row.a) > 0");
    expect(run((neg as { ts: string }).ts, { row: { a: 2 } })).toBe(true);
    const eq = (analyzeGuardExpression("@row.n == 1") as { ts: string }).ts;
    expect(run(eq, { row: { n: "1" } })).toBe(false);
    const claims = analyzeGuardExpression("@identity.claims.team == 'core' ? Math.max(@row.a, 0) > 1 : -@row.a < 0");
    expect(claims.ok && claims.identity).toEqual(["claims.team"]);
    expect(run((claims as { ts: string }).ts, { row: { a: 2 }, identity: { claims: { team: "core" } } })).toBe(true);
    expect(run((claims as { ts: string }).ts, { row: { a: -1 }, identity: { claims: null } })).toBe(false);
  });

  it("書けない式は理由を返す (アロー関数・添字・関数・=== ・閉じていない括弧・空)", () => {
    for (const [expr, word] of [
      ["@row.items.some(i => i.x)", "アロー"],
      ["@row.tags[0] == 'a'", "添字"],
      ["@fn.roleAtLeast(@identity, 'operator')", "関数の呼び出し"],
      ["@row.a === 1", "=="],
      ["(@row.a == 1", ")"],
      ["  ", "空"],
      ["count(*) > 0", "count"],
    ] as const) {
      const a = analyzeGuardExpression(expr);
      expect(a.ok, expr).toBe(false);
      if (!a.ok) expect(a.error, expr).toContain(word);
    }
  });

  it("名前空間の外・@identity の一覧に無い名前・名前の無い参照は、読めない参照として返し、コードにしない", () => {
    const a = analyzeGuardExpression("@project.final_check == true && @identity.deviceId != null && @identity.claims != null && @row != null");
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    expect(a.otherRefs).toEqual(["@project.final_check", "@identity.deviceId", "@identity.claims", "@row"]);
    expect(a.ts).toBeNull();
  });
});

const card = {
  id: "card", physicalName: "card", name: "カード",
  columns: [
    { id: "col-id", physicalName: "id", primaryKey: true, dataType: "BIGINT" },
    { id: "col-title", physicalName: "title" },
    { id: "col-state", physicalName: "state" },
    { id: "col-review-rounds", physicalName: "review_rounds" },
    { id: "col-version", physicalName: "version" },
  ],
};
const flow = {
  meta: { id: "card-transition", name: "カードを動かす" },
  actions: [{
    id: "act-001",
    inputs: [{ name: "id", required: true }, { name: "to", required: true }, { name: "version", required: true }, { name: "reason" }],
    steps: [
      { id: "s1", kind: "branch", branches: [{ id: "b", steps: [
        { id: "s2", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE card SET state = @inputs.to, version = version + 1 WHERE id = @inputs.id AND version = @inputs.version" },
      ] }] },
    ],
  }],
};
const input = (transitions: unknown[]): DesignDocInput => ({
  project: { name: "p" }, screens: [], tables: [card], flows: [flow] as unknown as DesignDocInput["flows"],
  genericDefinitions: [{ kind: "state-machine", name: "CardState", stateColumn: { tableId: "card", columnId: "col-state" }, states: [], transitions }],
});

describe("状態遷移の生成の材料 (#1646)", () => {
  it("条件の式を、表のカラムと処理フローの入力に照らす", () => {
    const [plan] = buildStateMachinePlans(input([
      { from: "Draft", to: "Ready", trigger: "t", guardExpression: "@row.title != null && @identity.role == 'admin'" },
      { from: "Reviewing", to: "Ready", trigger: "t", guardExpression: "@row.review_rounds <= @setting.reviewMaxRounds" },
      { from: "Ready", to: "Draft", trigger: "t", guardExpression: "@row.nothing == 1" },
      { from: "Ready", to: "Done", trigger: "t", guardExpression: "@inputs.version == 1" },
      { from: "Ready", to: "Stopped", trigger: "t", processFlowId: "card-transition", actionId: "act-001", guardExpression: "@inputs.version == @row.version && @inputs.nope == 1" },
      { from: "Ready", to: "Waiting", trigger: "t", guard: "言葉だけ" },
    ]));
    expect(plan.stateTable).toEqual({ id: "card", physicalName: "card", primaryKey: "id", stateColumn: "state" });
    expect(plan.guards.map((g) => [g.to, g.ts !== null, g.errors.length])).toEqual([
      ["Ready", true, 0], ["Ready", true, 0], ["Draft", false, 1], ["Done", false, 1], ["Stopped", false, 1],
    ]);
    expect(plan.guards[0].identity).toEqual(["role"]);
    expect(plan.guards[2].errors[0]).toContain("@row.nothing");
    expect(plan.guards[3].errors[0]).toContain("processFlowId");
    expect(plan.guards[4].errors[0]).toContain("@inputs.nope");
  });

  it("処理フローを持つ遷移の入力: 主キーと状態に入れる入力を除き、版・理由は呼び手が渡す", () => {
    const [plan] = buildStateMachinePlans(input([
      { from: "Draft", to: "Ready", trigger: "人が動かす", processFlowId: "card-transition", actionId: "act-001" },
      { from: "Ready", to: "Draft", trigger: "人が止める", processFlowId: "card-transition", actionId: "act-001" },
    ]));
    expect(plan.flowInputs).toEqual([{
      processFlowId: "card-transition", actionId: "act-001",
      transitions: [{ from: "Draft", to: "Ready" }, { from: "Ready", to: "Draft" }],
      idInput: "id", toInput: "to",
      callerInputs: [{ name: "version", required: true }, { name: "reason", required: false }],
      notes: [],
    }]);
  });

  it("主キーの入力は <表>Id でも見つけ、状態がリテラルなら状態に入れる入力は無い", () => {
    const orders = { id: "order", physicalName: "orders", columns: [{ id: "c1", physicalName: "id", primaryKey: true }, { id: "c2", physicalName: "status" }] };
    const ship = { meta: { id: "ship" }, actions: [{ id: "a", inputs: [{ name: "orderId", required: true }, { name: "carrierId", required: true }], steps: [{ id: "s", kind: "dbAccess", sql: "UPDATE orders SET status = 'shipped' WHERE id = @inputs.orderId" }] }] };
    const [plan] = buildStateMachinePlans({
      project: { name: "p" }, screens: [], tables: [orders], flows: [ship] as unknown as DesignDocInput["flows"],
      genericDefinitions: [{ kind: "state-machine", name: "OrderStatus", stateColumn: { tableId: "order", columnId: "c2" }, transitions: [{ from: "a", to: "b", trigger: "t", processFlowId: "ship" }] }],
    });
    expect(plan.flowInputs[0]).toMatchObject({ idInput: "orderId", toInput: null, callerInputs: [{ name: "carrierId", required: true }], notes: [] });
  });
});
