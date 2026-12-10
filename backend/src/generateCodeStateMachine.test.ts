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
