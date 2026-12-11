/**
 * 長い文を行の配列でも書ける (dbAccess.sql / dbAccess.naturalQuery / compute.expression) と、
 * action.transaction: "mandatory" の schema の受け付けと拒否 (#1686)。
 * 文字列 1 つの形は、そのまま通る (後方互換)。空の配列・文字列でない行は拒否する。
 */
import { describe, it, expect, beforeAll } from "vitest";
import Ajv2020, { type ValidateFunction } from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { readFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";

const repoRoot = resolve(__dirname, "../../../");
const v3Dir = join(repoRoot, "schemas/v3");

function loadJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf-8"));
}

let validateProcessFlow: ValidateFunction;

beforeAll(() => {
  const ajv = new Ajv2020({ allErrors: true, strict: false });
  addFormats(ajv);
  for (const f of readdirSync(v3Dir)) {
    if (!f.endsWith(".json")) continue;
    const schemaObj = loadJson(join(v3Dir, f)) as { $id?: string };
    if (typeof schemaObj.$id !== "string") continue;
    ajv.addSchema(schemaObj as object, schemaObj.$id);
  }
  const v = ajv.getSchema(
    "https://raw.githubusercontent.com/csilost2001/harmony/main/schemas/v3/process-flow.v3.schema.json",
  );
  if (!v) throw new Error("process-flow.v3.schema.json not loaded");
  validateProcessFlow = v;
});

function dumpErrors(): string {
  return (validateProcessFlow.errors ?? [])
    .slice(0, 10)
    .map((e) => `  ${e.instancePath || "<root>"} ${e.keyword}: ${e.message ?? ""}`)
    .join("\n");
}

function envelope(action: object) {
  return {
    $schema: "../../../../schemas/v3/process-flow.v3.schema.json",
    meta: {
      id: "multiline-fixture",
      uuid: "00000000-0000-4000-8000-000000000001",
      name: "Test",
      description: "test fixture for multiline text",
      flowType: "common" as const,
      maturity: "draft" as const,
      createdAt: "2026-05-24T00:00:00.000Z",
      updatedAt: "2026-05-24T00:00:00.000Z",
    },
    actions: [action],
  };
}

const baseAction = (steps: unknown[]) => ({
  id: "act-001",
  name: "Test action",
  trigger: "submit" as const,
  description: "test",
  maturity: "draft" as const,
  inputs: [],
  outputs: [],
  responses: [{ id: "200-ok", status: 200, description: "ok" }],
  steps,
});


const db = (extra: Record<string, unknown>) => ({ id: "step-01", kind: "dbAccess", description: "d", tableId: "orders", operation: "SELECT", ...extra });
const compute = (expression: unknown) => ({ id: "step-02", kind: "compute", description: "c", expression });
const check = (steps: unknown[], actionExtra: Record<string, unknown> = {}) => validateProcessFlow(envelope({ ...baseAction(steps), ...actionExtra }));

describe("長い文の配列形 (#1686)", () => {
  it("dbAccess.sql: 文字列 1 つも、行の配列も通る", () => {
    expect(check([db({ sql: "SELECT 1" })]), dumpErrors()).toBe(true);
    expect(check([db({ sql: ["SELECT *", "  FROM orders", " WHERE id = @id"] })]), dumpErrors()).toBe(true);
    expect(check([db({ sql: ["SELECT 1"] })]), dumpErrors()).toBe(true);
  });
  it("dbAccess.naturalQuery と compute.expression も、配列で書ける", () => {
    expect(check([db({ naturalQuery: ["在庫数を取得", "product_id で絞る"] })]), dumpErrors()).toBe(true);
    expect(check([compute(["@a +", "@b"])]), dumpErrors()).toBe(true);
    expect(check([compute("@a + @b")]), dumpErrors()).toBe(true);
  });
  it("空の配列は拒否する", () => {
    expect(check([db({ sql: [] })])).toBe(false);
    expect(check([db({ naturalQuery: [] })])).toBe(false);
    expect(check([compute([])])).toBe(false);
  });
  it("文字列でない行・数値・入れ子の配列は拒否する", () => {
    expect(check([db({ sql: ["SELECT 1", 2] })])).toBe(false);
    expect(check([db({ sql: 3 })])).toBe(false);
    expect(check([db({ sql: [["a"]] })])).toBe(false);
    expect(check([compute([1])])).toBe(false);
  });
});

describe("action.transaction: mandatory (#1686)", () => {
  it('"mandatory" を受け付ける', () => {
    expect(check([db({ sql: "UPDATE orders SET a = 1" })], { transaction: "mandatory" }), dumpErrors()).toBe(true);
  });
  it("それ以外の値は拒否する", () => {
    expect(check([db({})], { transaction: "required" })).toBe(false);
    expect(check([db({})], { transaction: true })).toBe(false);
    expect(check([db({})], { transaction: "" })).toBe(false);
  });
  it("省略できる", () => { expect(check([db({})]), dumpErrors()).toBe(true); });
});
