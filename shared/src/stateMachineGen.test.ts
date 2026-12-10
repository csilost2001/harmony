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
      precheck: null,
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

describe("レビューの指摘 (#1677)", () => {
  it("M2: @row は物理名で書く。列の id で書いたらエラー (読む列と生成のコードが食い違うため)", () => {
    const [plan] = buildStateMachinePlans(input([{ from: "A", to: "B", trigger: "t", guardExpression: "@row.col-title != null" }, { from: "B", to: "C", trigger: "t", guardExpression: "@row.title != null" }]));
    // col-title は - を含むので読めない。id と物理名の違う列で確かめる
    expect(plan.guards[1].errors).toEqual([]);
    const tbl = { ...card, columns: [...card.columns, { id: "qty1", physicalName: "qty" }] };
    const [p2] = buildStateMachinePlans({ ...input([{ from: "A", to: "B", trigger: "t", guardExpression: "@row.qty1 > 0" }]), tables: [tbl] });
    expect(p2.guards[0].ts).toBeNull();
    expect(p2.guards[0].errors.join()).toContain("@row.qty1 は列の id です。@row には物理名を書きます (@row.qty)");
  });

  it("M3: 式が読む列ごとに、Prisma のフィールド名・TypeORM のプロパティ名・値の種類を出す", () => {
    const tbl = { ...card, columns: [...card.columns, { id: "c-amt", physicalName: "total_amount", dataType: "DECIMAL" }, { id: "c-n", physicalName: "attempt_count", dataType: "BIGINT" }, { id: "c-ok", physicalName: "is_ok", dataType: "BOOLEAN" }, { id: "c-at", physicalName: "merged_at", dataType: "TIMESTAMP" }] };
    const [p] = buildStateMachinePlans({ ...input([{ from: "A", to: "B", trigger: "t", guardExpression: "@row.total_amount > 0 && @row.attempt_count < 3 && @row.is_ok && @row.merged_at != null && @row.title != null" }]), tables: [tbl] });
    expect(p.guards[0].rowColumnSpecs).toEqual([
      { column: "total_amount", prismaField: "total_amount", typeormProperty: "totalAmount", kind: "number" },
      { column: "attempt_count", prismaField: "attempt_count", typeormProperty: "attemptCount", kind: "integer" },
      { column: "is_ok", prismaField: "is_ok", typeormProperty: "isOk", kind: "boolean" },
      { column: "merged_at", prismaField: "merged_at", typeormProperty: "mergedAt", kind: "datetime" },
      { column: "title", prismaField: "title", typeormProperty: "title", kind: "string" },
    ]);
  });

  it("M1: 条件の式のある遷移の処理フローに、最初の副作用の前で先に判定する所と to を出す", () => {
    const sideFlow = { meta: { id: "ship", name: "出荷" }, actions: [{ id: "a", inputs: [{ name: "orderId", required: true }], steps: [
      { id: "s1", kind: "dbAccess", operation: "SELECT", sql: "SELECT * FROM orders WHERE id = @inputs.orderId" },
      { id: "s2", kind: "branch", branches: [{ id: "b", steps: [{ id: "s2a", kind: "externalSystem" }] }] },
      { id: "s3", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE orders SET status = 'shipped' WHERE id = @inputs.orderId" },
    ] }] };
    const orders = { id: "order", physicalName: "orders", columns: [{ id: "c1", physicalName: "id", primaryKey: true }, { id: "c2", physicalName: "status" }, { id: "c3", physicalName: "addr" }] };
    const mk = (tr: Record<string, unknown>[], flows: unknown[] = [sideFlow]) => buildStateMachinePlans({
      project: { name: "p" }, screens: [], tables: [orders], flows: flows as DesignDocInput["flows"],
      genericDefinitions: [{ kind: "state-machine", name: "O", stateColumn: { tableId: "order", columnId: "c2" }, transitions: tr }],
    })[0];
    const p = mk([{ from: "a", to: "shipped", trigger: "t", processFlowId: "ship", guardExpression: "@row.addr != null" }]);
    expect(p.flowInputs[0].precheck).toEqual({ beforeStepId: "s2", toLiteral: "shipped" });
    // 条件の式が無ければ、先の判定は要らない
    expect(mk([{ from: "a", to: "shipped", trigger: "t", processFlowId: "ship" }]).flowInputs[0].precheck).toBeNull();
    // to が入力: 状態に入れる入力から
    const byInput = { ...sideFlow, actions: [{ ...sideFlow.actions[0], inputs: [{ name: "orderId", required: true }, { name: "to", required: true }], steps: [sideFlow.actions[0].steps[1], { id: "s3", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE orders SET status = @inputs.to WHERE id = @inputs.orderId" }] }] };
    expect(mk([{ from: "a", to: "shipped", trigger: "t", processFlowId: "ship", guardExpression: "@row.addr != null" }], [byInput]).flowInputs[0].precheck).toEqual({ beforeStepId: "s2", toInput: "to" });
    // to が CASE で決まらない: 先に判定できないので、知らせる
    const byCase = { ...sideFlow, actions: [{ ...sideFlow.actions[0], steps: [sideFlow.actions[0].steps[1], { id: "s3", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE orders SET status = CASE WHEN 1 = 1 THEN 'shipped' END WHERE id = @inputs.orderId" }] }] };
    const pc = mk([{ from: "a", to: "shipped", trigger: "t", processFlowId: "ship", guardExpression: "@row.addr != null" }], [byCase]).flowInputs[0];
    expect(pc.precheck).toBeNull();
    expect(pc.notes.join()).toContain("外への副作用 (s2a) の前に、条件の式を先に確かめられません");
  });

  it("6: 同じ元 → 先の遷移が 2 つあり、どちらかに式があれば、判定の鍵がぶつかるのでエラー", () => {
    const [p] = buildStateMachinePlans(input([{ from: "A", to: "B", trigger: "t1", guardExpression: "@row.title != null" }, { from: "A", to: "B", trigger: "t2" }]));
    expect(p.guards[0].errors.join()).toContain("同じ元と先 (A → B) の遷移が 2 つあります");
  });
});

describe("再レビューの指摘 (#1677 v2)", () => {
  const orders = { id: "order", physicalName: "orders", columns: [
    { id: "c1", physicalName: "id", primaryKey: true }, { id: "c2", physicalName: "status" }, { id: "c3", physicalName: "amount", dataType: "DECIMAL" },
    { id: "c4", physicalName: "addr" }, { id: "c5", physicalName: "checked_at", dataType: "TIMESTAMP" },
    { id: "c6", physicalName: "flag", dataType: "TINYINT", length: 1 }, { id: "c7", physicalName: "bits", dataType: "BIT" },
    { id: "c8", physicalName: "ship_to" },
  ] };
  const mk = (steps: unknown[], tr: Record<string, unknown>[], opts?: { prismaNaming?: "physical" | "camel" }, extraFlows: unknown[] = []) => buildStateMachinePlans({
    project: { name: "p" }, screens: [], tables: [orders],
    flows: [{ meta: { id: "f", name: "流れ" }, actions: [{ id: "a", inputs: [{ name: "orderId", required: true }, { name: "addr" }], steps }] }, ...extraFlows] as unknown as DesignDocInput["flows"],
    genericDefinitions: [{ kind: "state-machine", name: "O", stateColumn: { tableId: "order", columnId: "c2" }, transitions: tr }],
  }, undefined, opts)[0];

  it("1: 枝ごとに別の状態へ変える処理フローは、先の判定を出さずに知らせる (最初の UPDATE の状態で判定すると、正しい却下が 409 で止まる)", () => {
    const p = mk([
      { id: "s1", kind: "eventPublish" },
      { id: "s2", kind: "branch", branches: [
        { id: "b1", steps: [{ id: "u1", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE orders SET status = 'approved' WHERE id = @inputs.orderId" }] },
        { id: "b2", steps: [{ id: "u2", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE orders SET status = 'rejected' WHERE id = @inputs.orderId" }] },
      ] },
    ], [
      { from: "pending", to: "approved", trigger: "t", processFlowId: "f", guardExpression: "@row.amount > 0" },
      { from: "pending", to: "rejected", trigger: "t", processFlowId: "f" },
    ]);
    expect(p.flowInputs[0].precheck).toBeNull();
    expect(p.flowInputs[0].notes.join()).toContain("状態を変える UPDATE が複数あり、値が違います (approved・rejected)");
  });

  it("2: 状態の更新より前に、式の読む列を書く工程があれば、先の判定を出さずに知らせる", () => {
    const p = mk([
      { id: "s1", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE orders SET addr = @inputs.addr WHERE id = @inputs.orderId" },
      { id: "s2", kind: "externalSystem" },
      { id: "s3", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE orders SET status = 'shipped' WHERE id = @inputs.orderId" },
    ], [{ from: "a", to: "shipped", trigger: "t", processFlowId: "f", guardExpression: "@row.addr != null" }]);
    expect(p.flowInputs[0].precheck).toBeNull();
    expect(p.flowInputs[0].notes.join()).toContain("状態の更新より前の工程 (s1) が、条件の式の読む列 (addr) を書きます");
  });

  it("3: 条件つき更新の WHERE に入れる列は、その遷移の式が読む列から日時を除いたもの", () => {
    const p = mk([], [{ from: "a", to: "b", trigger: "t", guardExpression: "@row.addr != null && @row.checked_at != null" }, { from: "b", to: "c", trigger: "t" }]);
    expect(p.guards[0].whereColumns.map((c) => c.column)).toEqual(["addr"]);
  });

  it("4: audit / auditLog も副作用に数える (断られた指示が監査に残らないように)。LOCK は数えない", () => {
    const p = mk([
      { id: "s0", kind: "dbAccess", operation: "LOCK", sql: "LOCK TABLE orders" },
      { id: "s1", kind: "audit" },
      { id: "s2", kind: "externalSystem" },
      { id: "s3", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE orders SET status = 'shipped' WHERE id = @inputs.orderId" },
    ], [{ from: "a", to: "shipped", trigger: "t", processFlowId: "f", guardExpression: "@row.addr != null" }]);
    expect(p.flowInputs[0].precheck).toEqual({ beforeStepId: "s1", toLiteral: "shipped" });
  });

  it("細かい: TINYINT(1) と BIT は真偽の列。Prisma を camelCase にしたプロジェクトでは prismaField も camelCase", () => {
    const p = mk([], [{ from: "a", to: "b", trigger: "t", guardExpression: "@row.flag == true && @row.bits == true && @row.checked_at != null" }], { prismaNaming: "camel" });
    expect(p.guards[0].rowColumnSpecs.map((c) => [c.column, c.kind, c.prismaField])).toEqual([["flag", "boolean", "flag"], ["bits", "boolean", "bits"], ["checked_at", "datetime", "checkedAt"]]);
  });

  it("細かい: 遷移に結ばれていない処理フローが状態を変えると、先の判定の対象外として知らせる", () => {
    const other = { meta: { id: "g", name: "別の流れ" }, actions: [{ id: "a", steps: [{ id: "x", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE orders SET status = 'b' WHERE id = 1" }] }] };
    const p = mk([], [{ from: "a", to: "b", trigger: "t", processFlowId: "f", guardExpression: "@row.addr != null" }], undefined, [other]);
    expect(p.unlinkedFlows).toEqual([{ processFlowId: "g", name: "別の流れ" }]);
  });

  it("差し戻し 3 の (1): 状態を変える同じ UPDATE の SET が式の列も書くなら、先の判定を出さずに知らせる", () => {
    const p = mk([
      { id: "s1", kind: "eventPublish" },
      { id: "s3", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE orders SET addr = @inputs.addr, status = 'B' WHERE id = @inputs.orderId" },
    ], [{ from: "a", to: "B", trigger: "t", processFlowId: "f", guardExpression: "@row.addr != null" }]);
    expect(p.flowInputs[0].precheck).toBeNull();
    expect(p.flowInputs[0].notes.join()).toContain("状態を変える工程 (s3) が、同じ SET で条件の式の読む列 (addr) も書きます");
  });

  it("差し戻し 3 の (2): whereColumns は rowColumnSpecs と同じ形 (camelCase の Prisma・TypeORM でも WHERE の鍵が引ける)", () => {
    const p = mk([], [{ from: "a", to: "b", trigger: "t", guardExpression: "@row.ship_to != null && @row.checked_at != null" }], { prismaNaming: "camel" });
    expect(p.guards[0].whereColumns).toEqual([{ column: "ship_to", prismaField: "shipTo", typeormProperty: "shipTo", kind: "string" }]);
  });

  it("差し戻し 3 の (b): catch と失敗の枝の UPDATE は、先の判定の行き先に数えない (本筋の行き先で判定する)", () => {
    const upd = (id: string, st: string) => ({ id, kind: "dbAccess", operation: "UPDATE", sql: `UPDATE orders SET status = '${st}' WHERE id = @inputs.orderId` });
    const p = mk([
      { id: "s1", kind: "externalSystem", errorHandling: { outcomes: { failure: { action: "continue", sideEffects: [upd("o1", "failed")] }, timeout: { action: "continue", sideEffects: [upd("o2", "failed")] } } } },
      { id: "s2", kind: "branch", branches: [
        { id: "b1", code: "A", condition: { kind: "tryCatch", errorCode: "E" }, steps: [upd("c1", "failed")] },
        { id: "b2", code: "B", condition: { kind: "externalOutcome", stepId: "s1", outcome: "failure" }, steps: [upd("c2", "failed")] },
        { id: "b3", code: "C", condition: { kind: "externalOutcome", stepId: "s1", outcome: "success" }, steps: [upd("u1", "shipped")] },
      ] },
      { id: "s3", kind: "transactionScope", steps: [upd("u2", "shipped")], onRollback: [upd("r1", "failed")] },
    ], [
      { from: "a", to: "shipped", trigger: "t", processFlowId: "f", guardExpression: "@row.addr != null" },
      { from: "a", to: "failed", trigger: "t2", processFlowId: "f" },
    ]);
    expect(p.flowInputs[0].precheck).toEqual({ beforeStepId: "s1", toLiteral: "shipped" });
  });

  it("最後の Nit (1): 失敗の後片付けが式の列を書いても、先の判定を止めない (行き先の数えとそろえる)", () => {
    const p = mk([
      { id: "s1", kind: "externalSystem", errorHandling: { outcomes: { failure: { action: "continue", sideEffects: [{ id: "o1", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE orders SET addr = NULL WHERE id = @inputs.orderId" }] } } } },
      { id: "s2", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE orders SET status = 'shipped' WHERE id = @inputs.orderId" },
    ], [{ from: "a", to: "shipped", trigger: "t", processFlowId: "f", guardExpression: "@row.addr != null" }]);
    expect(p.flowInputs[0].notes).toEqual([]);
    expect(p.flowInputs[0].precheck).toEqual({ beforeStepId: "s1", toLiteral: "shipped" });
  });
});
