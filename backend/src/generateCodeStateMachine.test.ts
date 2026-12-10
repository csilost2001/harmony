/**
 * generate-code の状態遷移の見本と手順書の検査 (#1646)。
 * 見本 (retail-runtime-nestjs の order-status.machine.ts) の条件の式と判定のコードが、設計 (examples/retail の OrderStatus) と
 * `npm run export:state-machine` の出力 (buildStateMachinePlans) にそろっていることを確かめる (AI が式を書き写さない)。
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildStateMachinePlans, type DesignDocInput } from "@harmony/shared";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SKILL = path.join(ROOT, "ai-skills/generate-code");
const MACHINE = path.join(SKILL, "golden-examples/retail-runtime-nestjs/src/state-machines/order-status.machine.ts");
const STORE = path.join(SKILL, "golden-examples/retail-runtime-nestjs/src/state-machines/order-status.store.ts");

async function retail(): Promise<DesignDocInput> {
  const mod = (await import(/* @vite-ignore */ pathToFileURL(path.join(ROOT, "scripts/lib/load-workspace.mjs")).href)) as {
    loadWorkspaceInput(dir: string, warn?: (m: string) => void): { input: DesignDocInput } | null;
  };
  const loaded = mod.loadWorkspaceInput(path.join(ROOT, "examples/retail"), () => undefined);
  if (!loaded) throw new Error("examples/retail が読めません");
  return loaded.input;
}

describe("状態遷移の見本 OrderStatus (#1646)", () => {
  it("条件の式は、設計の guardExpression と export:state-machine の ts をそのまま写している", async () => {
    const [plan] = buildStateMachinePlans(await retail(), ["OrderStatus"]);
    expect(plan.guards.length).toBeGreaterThan(0);
    const machine = fs.readFileSync(MACHINE, "utf8");
    const columns = new Set<string>();
    for (const g of plan.guards) {
      expect(g.errors, `${g.from}>${g.to}`).toEqual([]);
      const block = new RegExp(`'${g.from}>${g.to}': \\{([\\s\\S]*?)\\n  \\},`).exec(machine)?.[1] ?? "";
      expect(block, `${g.from}>${g.to} の判定が見本にありません`).not.toBe("");
      expect(block).toContain(`expression: ${JSON.stringify(g.guardExpression)},`);
      expect(block).toContain(`columns: [${g.rowColumns.map((c) => `'${c}'`).join(", ")}],`);
      expect(block).toContain(`test: (g) => ${g.ts},`);
      // 遷移の表にも、同じ式が載る
      expect(machine).toContain(`{ from: '${g.from}', to: '${g.to}'`);
      expect(machine).toContain(`guardExpression: ${JSON.stringify(g.guardExpression)}`);
      g.rowColumns.forEach((c) => columns.add(c));
    }
    // 式の無い遷移の判定は見本に無い
    const keys = [...machine.matchAll(/^  '(\w+)>(\w+)': \{/gm)].map((m) => `${m[1]}>${m[2]}`);
    expect(keys.sort()).toEqual(plan.guards.map((g) => `${g.from}>${g.to}`).sort());
    // store は、状態と一緒に、式が読むカラムを読み、更新の前に判定する
    expect(machine).toContain(`ORDER_STATUS_GUARD_COLUMNS = [${[...columns].map((c) => `'${c}'`).join(", ")}] as const`);
    const store = fs.readFileSync(STORE, "utf8");
    for (const c of columns) expect(store).toContain(`${c}: true`);
    expect(store.indexOf("assertOrderStatusGuard(")).toBeLessThan(store.indexOf("updateMany("));
  });

  it("処理フローを持つ遷移の入力: 主キーは orderId、状態はリテラルなので状態に入れる入力は無く、残りを呼び手が渡す", async () => {
    const [plan] = buildStateMachinePlans(await retail(), ["OrderStatus"]);
    expect(plan.flowInputs).toEqual([expect.objectContaining({
      processFlowId: "shipment-dispatch", idInput: "orderId", toInput: null, notes: [],
      callerInputs: [{ name: "carrierId", required: true }, { name: "preferredDate", required: false }, { name: "timeSlot", required: false }],
    })]);
    const transitions = fs.readFileSync(path.join(SKILL, "golden-examples/retail-runtime-nestjs/src/state-machines/order-status.transitions.ts"), "utf8");
    expect(transitions).toContain("Omit<ShipmentDispatchRequestDto, 'orderId'>");
  });

  it("手順書は、条件の式と入力の分け方を export:state-machine から写すと書いている", () => {
    const tmpl = fs.readFileSync(path.join(SKILL, "templates/backend/typescript-nestjs/STATE_MACHINE.md"), "utf8");
    expect(tmpl).toContain("npm run export:state-machine");
    expect(tmpl).toContain("TRANSITION_GUARD_FAILED");
    expect(tmpl).toContain("toInput");
  });
});

describe("レビューの指摘 (#1677) の見本", () => {
  const GV = path.join(SKILL, "golden-examples/retail-runtime-nestjs/src/common/guard-values.ts");
  const loadGv = async () => (await import(/* @vite-ignore */ pathToFileURL(GV).href)) as {
    guardInteger(v: unknown, column: string): number | null;
    guardNumber(v: unknown, column: string): number | null;
    guardBoolean(v: unknown, column: string): boolean | null;
  };

  it("M3: 数の列は number にそろえる (pg の文字列・bigint・Decimal)。範囲外・数でない値は RangeError", async () => {
    const { guardInteger, guardNumber } = await loadGv();
    expect(guardNumber("1000.50", "total_amount")).toBe(1000.5);
    expect(guardNumber({ toNumber: () => 12.5 }, "total_amount")).toBe(12.5);
    expect(guardNumber(null, "total_amount")).toBeNull();
    expect(guardInteger("42", "attempts")).toBe(42);
    expect(guardInteger(7n, "attempts")).toBe(7);
    expect(() => guardInteger(2n ** 60n, "attempts")).toThrow(RangeError);
    expect(() => guardInteger("9007199254740993", "attempts")).toThrow(RangeError);
    expect(() => guardNumber("abc", "total_amount")).toThrow(RangeError);
    expect(() => guardInteger("1.5", "attempts")).toThrow(RangeError);
  });

  it("再レビュー (#1677 v2): 真偽の列は boolean にそろえる (MySQL の BIT は Buffer・TINYINT(1) は数)。ほかの値は RangeError", async () => {
    const { guardBoolean } = await loadGv();
    expect(guardBoolean(Buffer.from([1]), "flag")).toBe(true);
    expect(guardBoolean(Buffer.from([0]), "flag")).toBe(false);
    expect(guardBoolean(1, "flag")).toBe(true);
    expect(guardBoolean(0, "flag")).toBe(false);
    expect(guardBoolean("1", "flag")).toBe(true);
    expect(guardBoolean("f", "flag")).toBe(false);
    expect(guardBoolean(true, "flag")).toBe(true);
    expect(guardBoolean(null, "flag")).toBeNull();
    expect(() => guardBoolean(2, "flag")).toThrow(RangeError);
    expect(() => guardBoolean("yes", "flag")).toThrow(RangeError);
  });

  it("M3: 見本の行のそろえ方は、export の列の種類と、Prisma のフィールド名から作る", async () => {
    const [plan] = buildStateMachinePlans(await retail(), ["OrderStatus"]);
    const machine = fs.readFileSync(MACHINE, "utf8");
    const specs = new Map(plan.guards.flatMap((g) => g.rowColumnSpecs).map((c) => [c.column, c] as const));
    expect([...specs.keys()].sort()).toEqual(["shipping_address", "total_amount"]);
    for (const c of specs.values()) {
      const conv = c.kind === "number" ? `guardNumber(row.${c.prismaField}, '${c.column}')` : c.kind === "integer" ? `guardInteger(row.${c.prismaField}, '${c.column}')` : `row.${c.prismaField}`;
      expect(machine).toContain(`${c.column}: ${conv},`);
    }
  });

  it("M1: 配送指示は、外のキャリアを呼ぶ前 (step-05 の前) に、条件の式を先に確かめる", async () => {
    const [plan] = buildStateMachinePlans(await retail(), ["OrderStatus"]);
    // 再レビュー (#1677 v2 の 4): 監査 (step-04) も副作用。断られた指示を「指示した」と監査に残さない
    expect(plan.flowInputs[0].precheck).toEqual({ beforeStepId: "step-04", toLiteral: "shipped" });
    const svc = fs.readFileSync(path.join(SKILL, "golden-examples/retail-external-nestjs/shipment-dispatch.service.ts"), "utf8");
    const pre = svc.indexOf("await this.store.assertCanShip(");
    expect(pre).toBeGreaterThan(0);
    expect(pre).toBeLessThan(svc.indexOf("this.carrierApi.dispatchShipment("));
    expect(pre).toBeLessThan(svc.indexOf("// step-04"));
    const store = fs.readFileSync(STORE, "utf8");
    expect(store).toContain("async assertCanTransition(");
  });

  it("再レビュー (#1677 v2 の 3): 条件つき更新の WHERE には、その遷移の式が読む列だけ (日時の列は入れない)。export の whereColumns と見本の表がそろう", async () => {
    const [plan] = buildStateMachinePlans(await retail(), ["OrderStatus"]);
    const machine = fs.readFileSync(path.join(SKILL, "golden-examples/retail-runtime-nestjs/src/state-machines/order-status.machine.ts"), "utf8");
    for (const g of plan.guards) expect(machine).toContain(`'${g.from}>${g.to}': {\n    expression: ${JSON.stringify(g.guardExpression)},\n    columns: ${JSON.stringify(g.rowColumns).replace(/"/g, "'").replace(/,/g, ", ")},\n    where: ${JSON.stringify(g.whereColumns.map((c) => c.prismaField)).replace(/"/g, "'").replace(/,/g, ", ")},`);
    const store = fs.readFileSync(STORE, "utf8");
    expect(store).toContain("where: { id: orderId, status: row.status, ...guardWhere(transition, row) }");
    expect(store).not.toMatch(/where: \{ id: orderId, status: row\.status, shipping_address/);
  });
});

