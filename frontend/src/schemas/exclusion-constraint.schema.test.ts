/**
 * 排他制約 (ExclusionConstraint) のスキーマ (#1846)。Constraint.oneOf の 1 つ。
 * - 要素は 列 (columnId) か 式 (expression) のどちらか 1 つと、演算子
 * - 要素が 1 つ以上・索引の種類は gist / spgist・知らない欄は不可
 */
import { describe, it, expect, beforeAll } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { buildHarmonyAjv } from "@harmony/shared";
import type Ajv2020 from "ajv/dist/2020";

const v3Dir = resolve(__dirname, "../../../schemas/v3");
const loadJson = (p: string): object => JSON.parse(readFileSync(p, "utf-8"));
let validate: ReturnType<InstanceType<typeof Ajv2020>["compile"]>;
beforeAll(() => {
  const ajv = buildHarmonyAjv();
  ajv.addSchema(loadJson(join(v3Dir, "common.v3.schema.json")));
  validate = ajv.compile(loadJson(join(v3Dir, "table.v3.schema.json")));
});

const table = (constraint: Record<string, unknown>) => ({
  id: "contracts", uuid: "11111111-1111-4111-8111-111111111111", name: "契約", physicalName: "contracts",
  createdAt: "2026-12-31T00:00:00.000Z", updatedAt: "2026-12-31T00:00:00.000Z",
  columns: [
    { id: "target-id", no: 1, physicalName: "target_id", name: "対象", dataType: "BIGINT" },
    { id: "valid-from", no: 2, physicalName: "valid_from", name: "開始", dataType: "DATE" },
    { id: "valid-to", no: 3, physicalName: "valid_to", name: "終了", dataType: "DATE" },
  ],
  constraints: [{ id: "no-overlap", kind: "exclusion", ...constraint }],
});
const ok = (c: Record<string, unknown>) => { const r = validate(table(c)); return { r, e: JSON.stringify(validate.errors) }; };

describe("ExclusionConstraint schema (#1846)", () => {
  it("同じ対象 ID で期間が重ならない (列 = と、範囲の式 &&)・条件つき・spgist が通る", () => {
    const base = { elements: [{ columnId: "target-id", operator: "=" }, { expression: "daterange(valid_from, valid_to, '[]')", operator: "&&" }] };
    for (const c of [base, { ...base, where: "deleted_at IS NULL" }, { ...base, method: "spgist", physicalName: "contracts_no_overlap", description: "重ならない" }]) {
      const { r, e } = ok(c);
      expect(r, e).toBe(true);
    }
  });
  it("要素が無い・列と式の両方・どちらも無い・演算子の形が違う・知らない索引の種類・知らない欄は通らない", () => {
    const bad: Array<Record<string, unknown>> = [
      { elements: [] },
      { elements: [{ columnId: "target-id", expression: "x", operator: "=" }] },
      { elements: [{ operator: "=" }] },
      { elements: [{ columnId: "target-id", operator: "WITH" }] },
      { elements: [{ columnId: "target-id" }] },
      { elements: [{ columnId: "target-id", operator: "=" }], method: "btree" },
      { elements: [{ columnId: "target-id", operator: "=" }], columnIds: ["target-id"] },
    ];
    for (const c of bad) expect(validate(table(c)), JSON.stringify(c)).toBe(false);
  });
});
