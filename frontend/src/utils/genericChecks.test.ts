/**
 * 状態遷移・初期データ・非機能要件・ジョブ (#1499) の点検 (shared/src/analysis/genericChecks.ts) と、
 * テーブル・処理フローへの参照 (x-ref-kind) の検査、サンプル (retail) の整合。shared には試験の実行がないので、ここに置く。
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { checkGenericDefinitions, checkIntegrity, dbFunctionProblems, DB_FUNCTION_NAME_SCHEMA_PATTERN, DB_FUNCTION_PARAM_NAME_SCHEMA_PATTERN, DB_FUNCTION_PARAM_TYPE_PATTERN, DB_FUNCTION_RETURNS_PATTERN, type DesignDocInput } from "@harmony/shared";
import { validateGenericDefinition } from "../schemas/genericDefinitionValidator";
import type { GenericDefinition } from "../types/v3";

const base = (): DesignDocInput => ({
  project: { name: "t" },
  screens: [],
  tables: [{
    id: "t1", name: "表1",
    columns: [
      { id: "c-id", physicalName: "id", dataType: "BIGINT", notNull: true, primaryKey: true, autoIncrement: true },
      { id: "c-code", physicalName: "code", dataType: "VARCHAR", length: 5, notNull: true },
      { id: "c-qty", physicalName: "qty", dataType: "INTEGER" },
      { id: "c-st", physicalName: "status", dataType: "VARCHAR" },
    ],
  }],
  flows: [{ meta: { id: "f1", name: "処理1" }, actions: [{ id: "a1" }] }],
  genericDefinitions: [],
} as unknown as DesignDocInput);
const msgs = (i: DesignDocInput) => [...checkGenericDefinitions(i), ...checkIntegrity(i)].map((x) => `${x.severity}|${x.section}|${x.detail ?? x.message}`);
const withDef = (g: Record<string, unknown>) => { const i = base(); i.genericDefinitions = [g as never]; return i; };

const goodSm = () => ({
  kind: "state-machine", name: "S",
  states: [{ name: "A", initial: true }, { name: "B" }, { name: "C", final: true }],
  transitions: [{ from: "A", to: "B", trigger: "進む", processFlowId: "f1", actionId: "a1" }, { from: "B", to: "C", trigger: "終える" }],
  stateColumn: { tableId: "t1", columnId: "c-st" },
});

describe("状態遷移 (state-machine)", () => {
  it("整った定義は指摘なし", () => { expect(msgs(withDef(goodSm()))).toEqual([]); });

  it("条件の式 (#1646) はスキーマに通り、読めない式・表に無いカラム・処理フローの無い @inputs・入力に無い名前・読めない参照を警告する", () => {
    const sm = goodSm();
    sm.transitions = [
      { from: "A", to: "B", trigger: "進む", processFlowId: "f1", actionId: "a1", guardExpression: "@row.qty > 0 && ['admin'].includes(@identity.role)" },
      { from: "B", to: "C", trigger: "終える", guard: "数が上限の内", guardExpression: "@row.qty <= @setting.maxQty" },
    ] as never;
    expect(validateGenericDefinition({ ...sm, purpose: "p", responsibilities: ["r"], targets: ["backend"] } as never)).toEqual([]);
    expect(msgs(withDef(sm))).toEqual([]);
    sm.transitions = [
      { from: "A", to: "B", trigger: "進む", processFlowId: "f1", actionId: "a1", guardExpression: "@inputs.version == 1" },
      { from: "B", to: "C", trigger: "終える", guardExpression: "@row.nothing > 0 && @project.x == 1" },
      { from: "B", to: "A", trigger: "戻す", guardExpression: "@inputs.reason != null" },
      { from: "A", to: "C", trigger: "閉じる", guardExpression: "@row.qty === 0" },
    ] as never;
    const out = msgs(withDef(sm)).join("\n");
    expect(out).toContain("error|状態遷移 S|遷移「進む」(A → B) の条件の式: @inputs.version が、処理フロー「処理1」の入力にありません");
    expect(out).toContain("遷移「終える」(B → C) の条件の式: 条件の式で読めるのは");
    expect(out).toContain("@project.x");
    expect(out).toContain("@row.nothing のカラムが、テーブル「表1」にありません");
    expect(out).toContain("遷移「戻す」(B → A) の条件の式: @inputs を読むには、遷移を起こす処理フロー (processFlowId) が要ります");
    expect(out).toContain("遷移「閉じる」(A → C) の条件の式: 「===」は書けません");
  });

  it("レビューの指摘 (#1677): 読めない条件の式は error。列の id で書いた @row も error", () => {
    const sm = goodSm();
    sm.transitions = [
      { from: "A", to: "B", trigger: "進む", processFlowId: "f1", actionId: "a1", guardExpression: "@row.c-qty > 0" },
      { from: "B", to: "C", trigger: "終える", guardExpression: "@row.c_qty > 0" },
    ] as never;
    const i = withDef(sm);
    (i.tables[0].columns as unknown[]).push({ id: "c_qty", physicalName: "qty2", dataType: "INTEGER" });
    const out = msgs(i);
    expect(out.some((m) => m.startsWith("error|状態遷移 S|遷移「進む」(A → B) の条件の式:"))).toBe(true);
    expect(out).toContain("error|状態遷移 S|遷移「終える」(B → C) の条件の式: @row.c_qty は列の id です。@row には物理名を書きます (@row.qty2)");
  });

  it("レビューの指摘 (#1677): 同じ元と先の遷移が複数あると warning (どの遷移の判定か決まらない)", () => {
    const sm = goodSm();
    sm.transitions = [...sm.transitions, { from: "A", to: "B", trigger: "別の契機" }] as never;
    expect(msgs(withDef(sm))).toContain("warning|状態遷移 S|状態「A」から「B」への遷移が 2 つあります (契機: 進む・別の契機)。生成のコードは元と先で遷移を引くので、1 つにまとめてください");
  });

  it("レビューの指摘 (#1677 M1): 外への副作用が状態の更新より前にあり、条件の式を先に確かめられない処理フローは warning", () => {
    const sm = goodSm();
    sm.transitions = [{ from: "A", to: "B", trigger: "進む", processFlowId: "f1", actionId: "a1", guardExpression: "@row.qty > 0" }, { from: "B", to: "C", trigger: "終える" }] as never;
    const i = withDef(sm);
    (i.flows[0].actions[0] as unknown as Record<string, unknown>).inputs = [{ name: "id", required: true }];
    (i.flows[0].actions[0] as unknown as Record<string, unknown>).steps = [
      { id: "x1", kind: "externalSystem" },
      { id: "u1", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE t1 SET status = CASE WHEN qty > 0 THEN 'B' ELSE 'A' END WHERE id = @inputs.id" },
    ];
    expect(msgs(i).join("\n")).toContain("warning|状態遷移 S|処理フロー「処理1」: 外への副作用 (x1) の前に、条件の式を先に確かめられません");
    (i.flows[0].actions[0] as unknown as Record<string, unknown>).steps = [
      { id: "x1", kind: "externalSystem" },
      { id: "u1", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE t1 SET status = 'B' WHERE id = @inputs.id" },
    ];
    expect(msgs(i).join("\n")).not.toContain("先に確かめられません");
  });

  it("再レビュー (#1677 v2 の 1): 枝ごとに別の状態へ変える処理フローは、先の判定を出せないので warning", () => {
    const sm = goodSm();
    sm.transitions = [{ from: "A", to: "B", trigger: "進む", processFlowId: "f1", actionId: "a1", guardExpression: "@row.qty > 0" }, { from: "A", to: "C", trigger: "却下", processFlowId: "f1", actionId: "a1" }] as never;
    const i = withDef(sm);
    (i.flows[0].actions[0] as unknown as Record<string, unknown>).inputs = [{ name: "id", required: true }];
    (i.flows[0].actions[0] as unknown as Record<string, unknown>).steps = [
      { id: "x1", kind: "eventPublish" },
      { id: "u1", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE t1 SET status = 'B' WHERE id = @inputs.id" },
      { id: "u2", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE t1 SET status = 'C' WHERE id = @inputs.id" },
    ];
    expect(msgs(i).join("\n")).toContain("warning|状態遷移 S|処理フロー「処理1」: 外への副作用 (x1) の前に、条件の式を先に確かめられません (状態を変える UPDATE が複数あり、値が違います (B・C)。");
  });

  it("再レビュー (#1677 v2): 遷移に結ばれていない処理フローが状態を変えると info (先の判定・入力の対象外)", () => {
    const sm = goodSm();
    sm.transitions = [{ from: "A", to: "B", trigger: "進む", guardExpression: "@row.qty > 0" }, { from: "B", to: "C", trigger: "終える" }] as never;
    const i = withDef(sm);
    (i.flows[0].actions[0] as unknown as Record<string, unknown>).steps = [{ id: "u1", kind: "dbAccess", operation: "UPDATE", sql: "UPDATE t1 SET status = 'B' WHERE id = 1" }];
    expect(msgs(i).join("\n")).toContain("info|状態遷移 S|処理フロー「処理1」は状態のカラムを変えますが、どの遷移の processFlowId にもありません");
  });

  it("言葉だけの条件で、処理フローも式も無い遷移は info で知らせる (#1646)", () => {
    const sm = goodSm();
    sm.transitions = [
      { from: "A", to: "B", trigger: "進む", guard: "処理フローが確かめる", processFlowId: "f1", actionId: "a1" },
      { from: "B", to: "C", trigger: "終える", guard: "数が上限の内" },
    ] as never;
    const out = msgs(withDef(sm));
    expect(out).toEqual(["info|状態遷移 S|遷移「終える」(B → C) の条件「数が上限の内」を確かめる所がありません (処理フローが無く、式 (guardExpression) もありません)。行の値・設定・呼び出し元・入力で決まる条件なら式で書くと、生成のコードが判定します"]);
  });

  it("条件の式があれば、同じ契機の遷移が複数でも「条件なし」に数えない (#1646)", () => {
    const sm = goodSm();
    sm.states = [{ name: "A", initial: true }, { name: "B", final: true }, { name: "C", final: true }] as never;
    sm.transitions = [{ from: "A", to: "B", trigger: "進む", guardExpression: "@row.qty > 0" }, { from: "A", to: "C", trigger: "進む", guardExpression: "@row.qty <= 0" }] as never;
    expect(msgs(withDef(sm))).toEqual([]);
  });

  it("作るときに使える状態 (#1644) はたどり着ける起点に数え、最初の状態に付けた印は info", () => {
    const sm = goodSm();
    // C は A からたどれないが、作るときに使える状態なので、たどり着けないとは言わない
    sm.states = [{ name: "A", initial: true, creatable: true }, { name: "B" }, { name: "C", creatable: true }, { name: "D", final: true }] as never;
    sm.transitions = [{ from: "A", to: "B", trigger: "t1" }, { from: "B", to: "D", trigger: "t2" }, { from: "C", to: "D", trigger: "t3" }] as never;
    const out = msgs(withDef(sm)).join("\n");
    expect(out).not.toContain("たどり着けません");
    expect(out).toContain("状態「A」は最初の状態なので、「作るときに使える」の印は要りません");
    sm.states = [{ name: "A", initial: true }, { name: "B" }, { name: "C" }, { name: "D", final: true }] as never;
    expect(msgs(withDef(sm)).join("\n")).toContain("状態「C」は、最初の状態からたどり着けません");
  });

  it("最初の状態がない・複数・重複・存在しない状態への遷移・到達できない状態・行き止まり・終わりからの遷移を指摘する", () => {
    const sm = goodSm();
    sm.states = [{ name: "A" }, { name: "B", initial: true }, { name: "B" }, { name: "D" }, { name: "C", final: true }] as never;
    sm.transitions = [{ from: "A", to: "X", trigger: "t1" }, { from: "C", to: "A", trigger: "t2" }, { from: "B", to: "C", trigger: "t3" }] as never;
    const out = msgs(withDef(sm)).join("\n");
    for (const w of ["状態「B」が重複しています", "先の状態「X」が、状態の一覧にありません", "終わりの状態「C」から、遷移が出ています", "状態「D」は、行き先の遷移がなく", "状態「D」は、最初の状態からたどり着けません"]) expect(out, w).toContain(w);
    const two = goodSm(); two.states = [{ name: "A", initial: true }, { name: "B", initial: true }] as never; two.transitions = [{ from: "A", to: "B", trigger: "t" }] as never;
    expect(msgs(withDef(two)).join("\n")).toContain("最初の状態 (initial) が 2 つあります (A・B)");
    const none = goodSm(); none.states = [{ name: "A" }, { name: "B" }] as never; none.transitions = [{ from: "A", to: "B", trigger: "t" }] as never;
    expect(msgs(withDef(none)).join("\n")).toContain("最初の状態 (initial) がありません");
  });

  it("同じ状態から同じ契機の、条件なしの遷移が複数あれば指摘する (条件があれば指摘しない)", () => {
    const sm = goodSm();
    sm.transitions = [{ from: "A", to: "B", trigger: "進む" }, { from: "A", to: "C", trigger: "進む" }, { from: "B", to: "C", trigger: "終える" }] as never;
    expect(msgs(withDef(sm)).join("\n")).toContain("契機「進む」で、条件なしの遷移が 2 つあります");
    sm.transitions = [{ from: "A", to: "B", trigger: "進む", guard: "x" }, { from: "A", to: "C", trigger: "進む", guard: "y" }, { from: "B", to: "C", trigger: "終える" }] as never;
    expect(msgs(withDef(sm)).join("\n")).not.toContain("条件なしの遷移");
  });

  it("自分への遷移だけの状態は行き止まり。アクションだけ書いて処理フローがない遷移は指摘する", () => {
    const sm = goodSm();
    sm.states = [{ name: "A", initial: true }, { name: "B" }] as never;
    sm.transitions = [{ from: "A", to: "B", trigger: "進む", actionId: "a1" }, { from: "B", to: "B", trigger: "待つ" }] as never;
    const out = msgs(withDef(sm)).join("\n");
    expect(out).toContain("状態「B」は、行き先の遷移がなく");
    expect(out).toContain("アクション「a1」がありますが、処理フロー (processFlowId) がありません");
  });

  it("処理フロー・アクション・テーブル・カラムが、ないものを指せば指摘する", () => {
    const sm = goodSm();
    (sm.transitions[0] as Record<string, unknown>).processFlowId = "gone";
    sm.stateColumn = { tableId: "gone-table", columnId: "c-st" };
    const out = msgs(withDef(sm)).join("\n");
    expect(out).toContain("処理フロー「gone」がありません (processFlowId)");
    expect(out).toContain("テーブル「gone-table」がありません (tableId)");
    const sm2 = goodSm();
    (sm2.transitions[0] as Record<string, unknown>).actionId = "a-gone";
    sm2.stateColumn = { tableId: "t1", columnId: "c-gone" };
    const out2 = msgs(withDef(sm2)).join("\n");
    expect(out2).toContain("アクション「a-gone」が、処理フロー「処理1」にありません");
    expect(out2).toContain("状態を入れるカラム「c-gone」が、テーブル「表1」にありません");
  });
});

describe("初期データ (seed-data)", () => {
  const seed = (rows: unknown[]) => ({ kind: "seed-data", name: "Seed", tableId: "t1", rows });

  it("整った行は指摘なし (カラムは id でも物理名でもよい)", () => {
    expect(msgs(withDef(seed([{ id: 1, code: "A", qty: 3 }, { "c-id": 2, "c-code": "B", qty: "5" }])))).toEqual([]);
  });

  it("ないカラム・必須の欠け・null・数でない値・長さ超過・主キーの重複を指摘する (自動採番の主キーは必須にしない)", () => {
    const out = msgs(withDef(seed([{ code: "A", extra: 1 }, { qty: "abc" }, { code: null }, { code: "TOOLONG" }, { id: 1, code: "A" }, { id: 1, code: "B" }]))).join("\n");
    for (const w of ["カラム「extra」が、テーブル「表1」にありません", "必須のカラム「code」の値がありません", "の、必須のカラム「code」が null です", "カラム「qty」(INTEGER) の値が数ではありません", "カラム「code」の値が、長さ 5 を超えています", "6 行目は、5 行目と主キー (c-id) が重複しています"]) expect(out, w).toContain(w);
    expect(out).not.toContain("必須のカラム「id」");
  });

  it("型の判定: INTERVAL は数ではない。真偽は数のカラムに入れてよい。DECIMAL の length は桁数。主キーは必須として見る", () => {
    const i = base();
    (i.tables[0] as unknown as { columns: unknown[] }).columns.push(
      { id: "c-iv", physicalName: "iv", dataType: "INTERVAL" }, { id: "c-flag", physicalName: "flag", dataType: "TINYINT" }, { id: "c-amt", physicalName: "amt", dataType: "DECIMAL", length: 5 },
      { id: "c-pk", physicalName: "pk2", dataType: "VARCHAR", primaryKey: true });
    i.genericDefinitions = [{ kind: "seed-data", name: "S", tableId: "t1", rows: [{ code: "A", pk2: "k", iv: "1 day", flag: true, amt: "1234.56" }, { code: "B", iv: "x" }] }] as never;
    const out = msgs(i).join("\n");
    expect(out).not.toContain("「iv」");
    expect(out).not.toContain("「flag」");
    expect(out).not.toContain("「amt」");
    expect(out).toContain("2 行目に、必須のカラム「pk2」の値がありません");
  });

  it("テーブルがなければ、行の中身は見ずに、参照の指摘だけ。行の値は参照として見ない", () => {
    const i = withDef({ kind: "seed-data", name: "S", tableId: "gone", rows: [{ screenId: "nowhere", tableId: "nowhere" }] });
    const out = msgs(i).join("\n");
    expect(out).toContain("テーブル「gone」がありません (tableId)");
    expect(out).not.toContain("nowhere");
  });

  it("同じテーブルへの初期データが複数あれば指摘する", () => {
    const i = base();
    i.genericDefinitions = [seed([{ id: 1, code: "A" }]), { ...seed([{ id: 2, code: "B" }]), name: "Seed2" }] as never;
    expect(msgs(i).join("\n")).toContain("テーブル「t1」への初期データが 2 つあります (Seed・Seed2)");
  });
});

describe("非機能要件 (requirement)", () => {
  it("対象の処理フローに SLA の宣言がなければ知らせ、あれば黙る。測るものが空なら警告", () => {
    const req = { kind: "requirement", name: "R", processFlowId: "f1", measure: { metric: "応答時間", operator: "<=", value: 1, unit: "s" } };
    expect(msgs(withDef(req)).join("\n")).toContain("info|非機能要件 R|対象の処理フロー「処理1」に、SLA の宣言がありません");
    const i = withDef(req);
    (i.flows[0].meta as Record<string, unknown>).sla = { timeoutMs: 1000 };
    expect(msgs(i)).toEqual([]);
    expect(msgs(withDef({ ...req, measure: { metric: " ", operator: "<=", value: 1 } })).join("\n")).toContain("warning|非機能要件 R|測るもの (measure.metric) が空です");
  });
});

describe("ジョブ (job-definition)", () => {
  const job = (schedule: unknown, retry?: unknown) => ({ kind: "job-definition", name: "J", processFlowId: "f1", schedule, ...(retry ? { retry } : {}) });

  it("同時に動かさない組 (#1645): 1 つのジョブにしか無い名前と、ジョブ以外に付けた名前は info。2 つ以上で同じなら指摘なし", () => {
    const sched = { kind: "cron", expression: "0 2 * * *" };
    const withDefs = (...gs: Record<string, unknown>[]) => { const i = base(); i.genericDefinitions = gs as never; return i; };
    expect(msgs(withDefs({ ...job(sched), name: "A", exclusionGroup: "card-state" }, { ...job(sched), name: "B", exclusionGroup: "card-state" }))).toEqual([]);
    const one = msgs(withDefs({ ...job(sched), name: "A", exclusionGroup: "card-state" }, { ...job(sched), name: "B", exclusionGroup: "card-stat" })).join("\n");
    expect(one).toContain("info|ジョブ A|同時に動かさない組「card-state」のジョブが、ほかにありません");
    expect(one).toContain("info|ジョブ B|同時に動かさない組「card-stat」のジョブが、ほかにありません");
    const sm = { kind: "state-machine", name: "S", states: [{ name: "a", initial: true, final: true }], transitions: [], exclusionGroup: "x" };
    expect(msgs(withDefs(sm)).join("\n")).toContain("同時に動かさない組 (exclusionGroup「x」) は、ジョブでだけ使います");
    // 点検の 4 種類の外 (メッセージなど) に付けたものも見る
    expect(msgs(withDefs({ kind: "message", name: "M", exclusionGroup: "y" })).join("\n")).toContain("同時に動かさない組 (exclusionGroup「y」) は、ジョブでだけ使います");
  });

  it("cron は 5 つの欄・interval は ISO 8601 の期間・event は名前を見る", () => {
    expect(msgs(withDef(job({ kind: "cron", expression: "0 2 * * *" })))).toEqual([]);
    expect(msgs(withDef(job({ kind: "cron", expression: "*/15 0-6 1,15 * MON-FRI" })))).toEqual([]);
    expect(msgs(withDef(job({ kind: "cron", expression: "0 2 * *" }))).join("\n")).toContain("5 つの欄");
    expect(msgs(withDef(job({ kind: "cron", expression: "0 2 * * !" }))).join("\n")).toContain("5 つの欄");
    expect(msgs(withDef(job({ kind: "cron", expression: "@daily" })))).toEqual([]);
    expect(msgs(withDef(job({ kind: "cron", expression: "30 4 * JAN-MAR MON-FRI" })))).toEqual([]);
    for (const bad of ["99 99 99 99 99", "60 * * * *", "* 24 * * *", "* * 0 * *", "* * * 13 *", "* * * * 8", "5-1 * * * *", "*/x * * * *"]) expect(msgs(withDef(job({ kind: "cron", expression: bad }))).join("\n"), bad).toContain("5 つの欄");
    expect(msgs(withDef(job({ kind: "interval", expression: "PT15M" })))).toEqual([]);
    for (const ok of ["P1W", "PT0.5S", "P1DT12H", "P1Y2M"]) expect(msgs(withDef(job({ kind: "interval", expression: ok }))), ok).toEqual([]);
    for (const bad of ["P", "PT", "P1DT", "1H"]) expect(msgs(withDef(job({ kind: "interval", expression: bad }))).join("\n"), bad).toContain("ISO 8601");
    expect(msgs(withDef(job({ kind: "interval", expression: "15分" }))).join("\n")).toContain("ISO 8601 の期間");
    expect(msgs(withDef(job({ kind: "event", expression: "" }))).join("\n")).toContain("出来事の名前");
    expect(msgs(withDef(job({ kind: "manual" })))).toEqual([]);
  });

  it("起動のとき (startup): 式は使わない (知らせる)。流れの項目は stream だけ", () => {
    expect(msgs(withDef(job({ kind: "startup" })))).toEqual([]);
    expect(msgs(withDef(job({ kind: "startup", expression: "0 2 * * *" }))).join("\n")).toContain("info|ジョブ J|起動のときのジョブでは、式 (expression「0 2 * * *」) は使いません");
    expect(msgs(withDef(job({ kind: "cron", expression: "0 2 * * *", systemRef: "x" }))).join("\n")).toContain("stream) でだけ使います");
    expect(msgs(withDef(job({ kind: "startup", timezone: "Asia/Tokyo" }))).join("\n")).toContain("タイムゾーン (timezone「Asia/Tokyo」) は使いません");
    const streamRetry = { ...job({ kind: "stream", systemRef: "w", path: "/s" }), retry: { maxAttempts: 3 } };
    expect(msgs(withDef(streamRetry)).join("\n")).toContain("再実行の方針 (retry) は使いません");
  });

  it("流れを受ける (stream): つなぐ先・道・出来事の名前・重なり・処理フローの有無", () => {
    const ok = { kind: "stream", systemRef: "workerApi", path: "/v1/events/stream", events: [{ event: "task.completed", processFlowId: "f1" }] };
    expect(msgs(withDef(job(ok)))).toEqual([]);
    const all = msgs(withDef(job({ kind: "stream" }))).join("\n");
    expect(all).toContain("つなぐ先の外部システム (systemRef) がありません");
    expect(all).toContain("流れの道 (path。例: /v1/events/stream) がありません");
    expect(msgs(withDef(job({ ...ok, events: [{ event: "a", processFlowId: "f1" }, { event: "a", processFlowId: "f1" }] }))).join("\n")).toContain("出来事「a」が、出来事ごとの処理フロー (events) に 2 度あります");
    expect(msgs(withDef(job({ ...ok, events: [{ event: " ", processFlowId: "f1" }] }))).join("\n")).toContain("出来事の名前 (event) が空白だけ");
    // 空の名前・空の処理フローは、スキーマの違反として出る (点検では重ねて出さない)
    expect(msgs(withDef(job({ ...ok, events: [{ event: "", processFlowId: "" }] })))).toEqual([]);
    // 処理フローの有無は、スキーマの参照の宣言 (x-ref-kind) による一般の検査が見る (1 度だけ)
    const gone = msgs(withDef(job({ ...ok, events: [{ event: "a", processFlowId: "gone" }] })));
    expect(gone.filter((m) => m.includes("「gone」"))).toHaveLength(1);
  });

  it("実行する処理フローがなければ参照の指摘。再実行で間隔の取り方だけ決めていれば知らせる", () => {
    expect(msgs(withDef({ ...job({ kind: "manual" }), processFlowId: "gone" })).join("\n")).toContain("処理フロー「gone」がありません (processFlowId)");
    expect(msgs(withDef(job({ kind: "manual" }, { maxAttempts: 3, backoff: "exponential" }))).join("\n")).toContain("最初の間隔 (intervalSeconds) がありません");
  });
});

describe("スキーマ (4 種類) とサンプル (retail)", () => {
  const retail = path.resolve(__dirname, "../../../examples/retail/harmony/generic-definitions");
  const read = (kind: string, name: string): GenericDefinition => JSON.parse(fs.readFileSync(path.join(retail, kind, `${name}.json`), "utf-8")) as GenericDefinition;

  it("サンプルの 4 つは、スキーマに合う", () => {
    for (const [k, n] of [["state-machine", "OrderStatus"], ["seed-data", "StoreMasterSeed"], ["requirement", "OrderConfirmResponseTime"], ["job-definition", "DashboardKpiNightly"]]) {
      expect(validateGenericDefinition(read(k, n)), `${k}/${n}`).toEqual([]);
    }
  });

  it("種類に必須の項目が欠ければ、スキーマが指摘する / 不正な値も弾く", () => {
    const sm = { ...read("state-machine", "OrderStatus") } as Record<string, unknown>;
    delete sm.transitions;
    expect(validateGenericDefinition(sm as never).some((x) => x.message.includes("transitions"))).toBe(true);
    const seed = { ...read("seed-data", "StoreMasterSeed"), rows: [] } as never;
    expect(validateGenericDefinition(seed).length).toBeGreaterThan(0);
    const req = { ...read("requirement", "OrderConfirmResponseTime"), measure: { metric: "x", operator: "~", value: 1 } } as never;
    expect(validateGenericDefinition(req).length).toBeGreaterThan(0);
    const job = { ...read("job-definition", "DashboardKpiNightly"), retry: { maxAttempts: 0 } } as never;
    expect(validateGenericDefinition(job).length).toBeGreaterThan(0);
  });

  it("サンプルの状態遷移・初期データは、retail の設計と整合している (警告 0)", () => {
    const tbl = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../examples/retail/harmony/tables/store-master.json"), "utf-8"));
    const order = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../examples/retail/harmony/tables/order.json"), "utf-8"));
    const flow = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../examples/retail/harmony/process-flows/shipment-dispatch.json"), "utf-8"));
    const i = { project: { name: "r" }, screens: [], tables: [tbl, order], flows: [flow, { meta: { id: "order-confirm" }, actions: [] }, { meta: { id: "dashboard-kpi-summary" }, actions: [] }], genericDefinitions: [read("state-machine", "OrderStatus"), read("seed-data", "StoreMasterSeed"), read("job-definition", "DashboardKpiNightly")] } as unknown as DesignDocInput;
    // 最小の入力なので、画面・ほかのテーブルがない指摘は除き、汎用定義に関わる指摘だけを見る
    expect(msgs(i).filter((m) => m.startsWith("warning") && /状態遷移|初期データ|ジョブ|汎用定義/.test(m))).toEqual([]);
  });
});

describe("影響分析・未使用の検出が、4 種類を読む", () => {
  it("テーブル・処理フローを変えたときに影響を受けるものとして、初期データ・ジョブ・要件・状態遷移が出る。ジョブからだけ呼ばれる処理フローは、未使用ではない", async () => {
    const { buildDesignGraph, findUnused } = await import("@harmony/shared");
    const i = base();
    i.flows = [{ meta: { id: "f1", name: "処理1", flowType: "common" }, actions: [{ id: "a1" }] }, { meta: { id: "f2", name: "処理2", flowType: "common" }, actions: [{ id: "a1" }] }] as never;
    i.genericDefinitions = [
      { kind: "seed-data", name: "Seed", tableId: "t1", rows: [{ code: "A" }] },
      { kind: "job-definition", name: "Job", processFlowId: "f1", schedule: { kind: "manual" } },
      { kind: "requirement", name: "Req", processFlowId: "f1", measure: { metric: "x", operator: "<=", value: 1 } },
      { kind: "state-machine", name: "SM", states: [{ name: "A", initial: true }], transitions: [{ from: "A", to: "A", trigger: "t", processFlowId: "f1" }], stateColumn: { tableId: "t1", columnId: "c-st" } },
    ] as never;
    const g = buildDesignGraph(i);
    const into = (key: string) => (g.dependents.get(key) ?? []).map((e) => e.from).sort();
    expect(into("table:t1")).toEqual(["genericDefinition:seed-data/Seed", "genericDefinition:state-machine/SM"]);
    expect(into("processFlow:f1")).toEqual(["genericDefinition:job-definition/Job", "genericDefinition:requirement/Req", "genericDefinition:state-machine/SM"]);
    const unused = findUnused(i, g).map((u) => `${u.kind}:${u.id}`);
    expect(unused).not.toContain("processFlow:f1");
    expect(unused).toContain("processFlow:f2");
  });

  it("流れを受けるジョブの出来事の処理フローも、つながりに載る (どこからも使われていない、と出さない。#1632)", async () => {
    const { buildDesignGraph, findUnused } = await import("@harmony/shared");
    const i = base();
    i.flows = [{ meta: { id: "f1", name: "既定", flowType: "common" }, actions: [{ id: "a1" }] }, { meta: { id: "f3", name: "完了の処理", flowType: "common" }, actions: [{ id: "a1" }] }] as never;
    i.genericDefinitions = [{ kind: "job-definition", name: "Stream", processFlowId: "f1", schedule: { kind: "stream", systemRef: "w", path: "/s", events: [{ event: "task.completed", processFlowId: "f3" }] } }];
    const g = buildDesignGraph(i);
    expect((g.dependents.get("processFlow:f3") ?? []).map((e) => e.label)).toEqual(["流れの出来事「task.completed」で動かす処理"]);
    expect(findUnused(i, g).map((u) => `${u.kind}:${u.id}`)).not.toContain("processFlow:f3");
  });
});

describe("DB の関数 (db-function、#1687)", () => {
  const fnDef = (extra: Record<string, unknown> = {}) => ({
    kind: "db-function", name: "get_stock", purpose: "在庫数を返す", responsibilities: ["引当可能な在庫を数える"], targets: ["backend"],
    params: [{ name: "p_item_id", type: "integer" }, { name: "p_at", type: "timestamptz" }], returns: "integer",
    volatility: "stable", language: "sql", body: ["SELECT 1", " WHERE p_item_id IS NOT NULL"], ...extra,
  });
  const flowWith = (sql: unknown, extra: Record<string, unknown> = {}) => ({ meta: { id: "f1", name: "処理1" }, actions: [{ id: "a1", steps: [{ id: "s1", kind: "dbAccess", tableId: "t1", operation: "SELECT", sql, ...extra }] }] });
  const inputWith = (defs: unknown[], flows: unknown[] = []) => { const i = base(); i.genericDefinitions = defs as never; i.flows = flows as never; return i; };
  const errs = (i: DesignDocInput) => msgs(i).filter((m) => m.startsWith("error|") || m.startsWith("warning|"));

  it("スキーマ: 整った定義は通り、印・言語・名前・引数の形・返りの型の誤りは誤り。本体は行の配列でもよい", () => {
    expect(validateGenericDefinition(fnDef() as never)).toEqual([]);
    expect(validateGenericDefinition(fnDef({ body: "SELECT 1", params: undefined, volatility: undefined, language: undefined, description: "説明" }) as never)).toEqual([]);
    expect(validateGenericDefinition(fnDef({ volatility: "fast" }) as never).length).toBeGreaterThan(0);
    expect(validateGenericDefinition(fnDef({ language: "c" }) as never).length).toBeGreaterThan(0);
    expect(validateGenericDefinition(fnDef({ name: "GetStock" }) as never).length).toBeGreaterThan(0);
    expect(validateGenericDefinition(fnDef({ params: [{ name: "p" }] }) as never).length).toBeGreaterThan(0);
    expect(validateGenericDefinition(fnDef({ params: [{ name: "p", type: "integer", extra: 1 }] }) as never).length).toBeGreaterThan(0);
    expect(validateGenericDefinition(fnDef({ returns: "integer; DROP TABLE t" }) as never).length).toBeGreaterThan(0);
    expect(validateGenericDefinition(fnDef({ returns: undefined }) as never).length).toBeGreaterThan(0);
    expect(validateGenericDefinition(fnDef({ body: [] }) as never).length).toBeGreaterThan(0);
  });

  it("整った定義と、引数の数が合う呼び出し (スキーマ修飾・行の配列の SQL も) は指摘なし", () => {
    expect(errs(inputWith([fnDef()], [flowWith("SELECT get_stock(1, now())")]))).toEqual([]);
    expect(errs(inputWith([fnDef()], [flowWith(["SELECT public.get_stock(1,", "  now())"])]))).toEqual([]);
    expect(errs(inputWith([fnDef()], [flowWith("SELECT GET_STOCK(1, 'a,b')")]))).toEqual([]);
  });

  it("引数の数が定義と違う呼び出しは error。処理フローと工程が分かる", () => {
    const out = msgs(inputWith([fnDef()], [flowWith("SELECT get_stock(1)")]));
    expect(out).toContain("error|処理フロー 処理1|工程「s1」の SQL が、DB の関数「get_stock」を引数 1 つで呼んでいますが、定義は引数 2 つです (get_stock(p_item_id, p_at))");
    const issues = checkGenericDefinitions(inputWith([fnDef()], [flowWith("SELECT get_stock(1)")]));
    expect(issues.find((x) => x.severity === "error")?.ref).toEqual({ kind: "processFlow", id: "f1" });
    // 修飾つき・行の配列・引数なし
    expect(msgs(inputWith([fnDef()], [flowWith("SELECT public.get_stock(1, 2, 3)")])).join("\n")).toContain("引数 3 つで呼んでいますが、定義は引数 2 つです");
    expect(msgs(inputWith([fnDef({ params: undefined })], [flowWith(["SELECT get_stock(1)"])])).join("\n")).toContain("定義は引数 0 つです (get_stock())");
  });

  it("定義に無い名前の呼び出し (組み込みの関数など) は、知らせない", () => {
    expect(errs(inputWith([fnDef()], [flowWith("SELECT coalesce(a, b), now(), lower(x) FROM t1 WHERE other_fn(1) > 0")]))).toEqual([]);
  });

  it("同じ名前の関数が 2 つあれば error (引数の違うオーバーロードは、いまは許さない)", () => {
    const out = msgs(inputWith([fnDef(), fnDef({ name: "Get_Stock", params: [{ name: "p", type: "integer" }] })]));
    expect(out.some((m) => m.startsWith("error|DB の関数 ") && m.includes("同じ名前の DB の関数が 2 つあります"))).toBe(true);
  });

  it("本体が空なら warning (空白だけ・未設定も)", () => {
    for (const body of [undefined, "", "  \n ", ["", " "]]) {
      expect(msgs(inputWith([fnDef({ body })]))).toContain("warning|DB の関数 get_stock|本体 (body) が空です");
    }
  });

  it("未使用: どの SQL からも呼ばれない関数は出し、処理フローの SQL・別の関数の本体から呼ばれていれば出さない", async () => {
    const { buildDesignGraph, findUnused } = await import("@harmony/shared");
    const unusedOf = (i: DesignDocInput) => findUnused(i, buildDesignGraph(i)).filter((u) => u.kind === "genericDefinition").map((u) => u.id);
    expect(unusedOf(inputWith([fnDef()], [flowWith("SELECT 1")]))).toContain("db-function/get_stock");
    expect(unusedOf(inputWith([fnDef()], [flowWith("SELECT get_stock(1, 2)")]))).not.toContain("db-function/get_stock");
    expect(unusedOf(inputWith([fnDef()], [flowWith(["SELECT public.get_stock(1, 2)"])]))).not.toContain("db-function/get_stock");
    // 呼ぶ側は、引数の数が違っていても「使っている」(数の違いは別の指摘)
    expect(unusedOf(inputWith([fnDef()], [flowWith("SELECT get_stock(1)")]))).not.toContain("db-function/get_stock");
    const caller = fnDef({ name: "get_stock_total", params: [], body: "SELECT get_stock(1, now())" });
    const u = unusedOf(inputWith([fnDef(), caller]));
    expect(u).not.toContain("db-function/get_stock");
    expect(u).toContain("db-function/get_stock_total"); // 呼ばれていない側は出る
    // 自分自身の再帰の呼び出しだけでは、使われているとは言えない
    expect(unusedOf(inputWith([fnDef({ body: "SELECT get_stock(1, now())" })]))).toContain("db-function/get_stock");
  });

  it("つながり: SQL から呼ぶ処理フローは、影響分析に出る", async () => {
    const { buildDesignGraph } = await import("@harmony/shared");
    const g = buildDesignGraph(inputWith([fnDef()], [flowWith("SELECT get_stock(1, 2)")]));
    expect((g.dependents.get("genericDefinition:db-function/get_stock") ?? []).map((e) => e.from)).toEqual(["processFlow:f1"]);
  });

  it("トリガーの関数 (返りが trigger): テーブルのトリガーの EXECUTE FUNCTION の引数 (TG_ARGV の文字列) は、宣言した引数と照らさない。普通の SQL から呼んだら error", () => {
    const trg = fnDef({ name: "tg_audit", params: [], returns: "trigger", language: "plpgsql", body: "BEGIN RETURN NEW; END" });
    const withTrigger = (body: string): DesignDocInput => { const i = inputWith([trg]); i.tables = [{ ...i.tables[0], triggers: [{ id: "tr1", physicalName: "tr_x", timing: "BEFORE", events: ["INSERT"], body }] }] as never; return i; };
    expect(errs(withTrigger("EXECUTE FUNCTION tg_audit('a', 'b')"))).toEqual([]);
    expect(errs(withTrigger("EXECUTE FUNCTION tg_audit()"))).toEqual([]);
    const fromFlow = msgs(inputWith([trg], [flowWith("SELECT tg_audit()")]));
    expect(fromFlow.some((m) => m.startsWith("error|処理フロー 処理1|") && m.includes("トリガーの関数「tg_audit」") && m.includes("SQL からは呼べません"))).toBe(true);
    const fromCheck = inputWith([trg]); fromCheck.tables = [{ ...fromCheck.tables[0], constraints: [{ id: "ck1", kind: "check", expression: "tg_audit() > 0" }] }] as never;
    expect(msgs(fromCheck).some((m) => m.startsWith("error|テーブル ") && m.includes("トリガーの関数「tg_audit」"))).toBe(true);
    // 普通の関数は、トリガーの外の呼び出しで、引数の数を照らす (これまでどおり)
    expect(msgs(inputWith([fnDef()], [flowWith("SELECT get_stock(1)")])).some((m) => m.includes("引数 1 つで呼んでいますが"))).toBe(true);
  });

  it("スキーマ: 関数の名前に、呼び出しの読み取りが関数と見なさない語 (update・insert・join・like など) は使えない", () => {
    for (const n of ["update", "insert", "delete", "set", "if", "return", "returns", "over", "by", "join", "like", "conflict"]) expect(validateGenericDefinition(fnDef({ name: n }) as never).length).toBeGreaterThan(0);
    expect(validateGenericDefinition(fnDef({ params: [{ name: "by", type: "int" }] }) as never)).toEqual([]);
  });

  it("スキーマ: interval の区間・%TYPE は通り、語の重ねがけ・%ROWTYPE は誤り", () => {
    const invalid = (type: string) => validateGenericDefinition(fnDef({ params: [{ name: "p", type }] }) as never).length > 0;
    for (const ok of ["interval day to second(3)", "users.id%TYPE", "timestamp with time zone"]) expect(invalid(ok)).toBe(false);
    for (const ng of ["int with with with", "precision", "varying", "int with time zone", "users%ROWTYPE"]) expect(invalid(ng)).toBe(true);
  });

  it("つながり: ビュー定義の query から呼ぶ関数は、影響分析 (つながり) に出る。未使用にも出ない", async () => {
    const { buildDesignGraph, findUnused } = await import("@harmony/shared");
    const i = inputWith([fnDef()]);
    (i as unknown as { viewDefinitions: unknown[] }).viewDefinitions = [{ id: "vd1", name: "在庫の一覧", kind: "list", query: { sql: "SELECT get_stock(1, now()) AS qty" } }];
    const g = buildDesignGraph(i);
    expect((g.dependents.get("genericDefinition:db-function/get_stock") ?? []).map((e) => e.from)).toEqual(["viewDefinition:vd1"]);
    expect(findUnused(i, g).map((u) => u.id)).not.toContain("db-function/get_stock");
  });

  it("スキーマ: 返りの型・引数の型の属性の注入、引数の名前・関数の名前の予約語は誤り (書き出し側 dbFunctionProblems と同じ決まり)", () => {
    const invalid = (extra: Record<string, unknown>) => validateGenericDefinition(fnDef(extra) as never).length > 0;
    expect(invalid({ returns: "int STRICT SECURITY DEFINER SET search_path TO public" })).toBe(true);
    expect(invalid({ params: [{ name: "a", type: "int, b int" }] })).toBe(true);
    expect(invalid({ params: [{ name: "a", type: "int DEFAULT 5" }] })).toBe(true);
    expect(invalid({ params: [{ name: "out", type: "int" }] })).toBe(true);
    expect(invalid({ params: [{ name: "VARIADIC", type: "int" }] })).toBe(true);
    expect(invalid({ params: [{ name: "select", type: "int" }] })).toBe(true);
    expect(invalid({ name: "user" })).toBe(true);
    expect(invalid({ name: "select" })).toBe(true);
    for (const t of ["double precision", "character varying(20)", "timestamp(3) with time zone", "int[]", "numeric(10,2)"]) expect(invalid({ params: [{ name: "p", type: t }], returns: t })).toBe(false);
    for (const r of ["setof record", "TABLE(id integer, name text)", "SETOF public.my_type", "void"]) expect(invalid({ returns: r })).toBe(false);
  });

  it("引数の名前の重複は error", () => {
    const out = msgs(inputWith([fnDef({ params: [{ name: "a", type: "int" }, { name: "a", type: "text" }] })]));
    expect(out.some((m) => m.startsWith("error|DB の関数 get_stock|") && m.includes("引数の名前「a」が重複しています"))).toBe(true);
  });

  it("自分自身の再帰の呼び出しも、引数の数を点検する", () => {
    const out = msgs(inputWith([fnDef({ language: "plpgsql", body: "BEGIN RETURN get_stock(1); END" })]));
    expect(out.some((m) => m.startsWith("error|DB の関数 get_stock|") && m.includes("本体の SQL が、DB の関数「get_stock」を引数 1 つで呼んでいますが、定義は引数 2 つです"))).toBe(true);
  });

  it("未使用: テーブルのトリガー・CHECK 式・列の既定値・既定の定義から呼ばれる関数は、使われている。トリガーの関数は出さない", async () => {
    const { buildDesignGraph, findUnused } = await import("@harmony/shared");
    const unusedOf = (i: DesignDocInput) => findUnused(i, buildDesignGraph(i)).filter((u) => u.kind === "genericDefinition").map((u) => u.id);
    const noParam = (name: string, extra: Record<string, unknown> = {}) => fnDef({ name, params: [], ...extra });
    const withTable = (patch: Record<string, unknown>, defs: unknown[]) => { const i = inputWith(defs); i.tables = [{ ...i.tables[0], ...patch }] as never; return i; };
    const defs = () => [noParam("f_trg_body"), noParam("f_check"), noParam("f_default"), noParam("f_default2"), noParam("f_unused")];
    const u = unusedOf(withTable({
      triggers: [{ id: "tr1", physicalName: "tr_x", timing: "BEFORE", events: ["INSERT"], whenCondition: "f_when()", body: "BEGIN PERFORM f_trg_body(); RETURN NEW; END" }],
      constraints: [{ id: "ck1", kind: "check", expression: "f_check() > 0" }],
      columns: [{ id: "c-code", physicalName: "code", dataType: "VARCHAR", defaultValue: "f_default()" }],
      defaults: [{ columnId: "c-qty", kind: "function", value: "f_default2()" }],
    }, [...defs(), noParam("f_when")]));
    expect(u).toEqual(["db-function/f_unused"]);
    // トリガーの関数 (返りが trigger) は、テーブルの CREATE TRIGGER から呼ぶので、未使用に出さない
    expect(unusedOf(inputWith([noParam("tg_audit", { returns: "trigger", language: "plpgsql", body: "BEGIN RETURN NEW; END" })]))).toEqual([]);
  });
});

describe("DB の関数: スキーマの pattern は、書き出し側の決まりと同じ (食い違いを防ぐ)", () => {
  const read = (rel: string) => JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../schemas/v3", rel), "utf8"));
  const fnDef = (extra: Record<string, unknown> = {}) => ({ kind: "db-function", name: "get_stock", purpose: "p", responsibilities: ["r"], targets: ["backend"], returns: "integer", body: "SELECT 1", ...extra });
  const parent = read("generic-definition.v3.schema.json");
  const kind = read("generic-definitions/db-function.v3.schema.json");

  it("返りの型・引数の型・引数の名前・関数の名前の pattern が一致する", () => {
    expect(parent.$defs.GenericDefinition.properties.returns.pattern).toBe(DB_FUNCTION_RETURNS_PATTERN);
    expect(parent.$defs.GenericDbFunctionParam.properties.type.pattern).toBe(DB_FUNCTION_PARAM_TYPE_PATTERN);
    expect(parent.$defs.GenericDbFunctionParam.properties.name.pattern).toBe(DB_FUNCTION_PARAM_NAME_SCHEMA_PATTERN);
    expect(kind.properties.name.pattern).toBe(DB_FUNCTION_NAME_SCHEMA_PATTERN);
  });

  it("pattern と dbFunctionProblems が、同じ例に同じ答えを出す", () => {
    const rets = ["integer", "setof record", "TABLE(id integer, name text)", "int STRICT", "int, b int", "table(select int)", "setof int; x", "double precision", "numeric(10,2)[]"];
    for (const r of rets) {
      const bySchema = new RegExp(parent.$defs.GenericDefinition.properties.returns.pattern).test(r);
      const byProblems = !dbFunctionProblems(fnDef({ returns: r })).some((m) => m.includes("返りの型") && !m.includes("予約語"));
      expect(`${r}: ${bySchema}`).toBe(`${r}: ${byProblems}`);
    }
  });
});
