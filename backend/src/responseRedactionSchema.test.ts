/**
 * 外部システムの応答の伏せ字 (#1653): externalSystem 工程の responseRedaction を、
 * スキーマが正しい形で受け付け、誤った形を拒否すること。
 */
import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildHarmonyAjv } from "@harmony/shared";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SCHEMAS = path.join(ROOT, "schemas", "v3");
const read = (p: string) => JSON.parse(fs.readFileSync(p, "utf-8"));

let flowValid: (d: unknown) => boolean;
beforeAll(() => {
  const ajv = buildHarmonyAjv();
  for (const f of fs.readdirSync(SCHEMAS).filter((n) => n.endsWith(".json"))) ajv.addSchema(read(path.join(SCHEMAS, f)));
  const f = ajv.getSchema(read(path.join(SCHEMAS, "process-flow.v3.schema.json")).$id)!;
  flowValid = (d) => f(d) as boolean;
});

const withStep = (responseRedaction: unknown) => {
  const f = read(path.join(ROOT, "examples/retail/harmony/process-flows/cart-add.json"));
  f.context = { ...(f.context ?? {}), catalogs: { ...(f.context?.catalogs ?? {}), externalSystems: { runner: { name: "ランナー" } } } };
  f.actions[0].steps = [
    { id: "step-read", kind: "externalSystem", description: "画面を読む", systemRef: "runner", httpCall: { method: "POST", path: "/rpc/sessions.read" }, outputBinding: { name: "screen" }, responseRedaction },
    ...f.actions[0].steps,
  ];
  return f;
};

describe("externalSystem 工程の応答の伏せ字 (responseRedaction) のスキーマ (#1653)", () => {
  it("正しい形を受け付ける", () => {
    expect(flowValid(withStep({ preset: "secretLike" }))).toBe(true);
    expect(flowValid(withStep({ preset: "secretLike", patterns: ["ata_", "atd_"], fields: ["screen"] }))).toBe(true);
    expect(flowValid(withStep({ patterns: ["ata_\\w+"], scope: "match", replacement: "***", ignoreCase: false }))).toBe(true);
    expect(flowValid(withStep({ preset: "secretLike", terminal: true }))).toBe(true);
    expect(flowValid(withStep({ preset: "secretAssign", fields: ["screen"], terminal: true }))).toBe(true);
    expect(flowValid(withStep({ preset: "secretNone" }))).toBe(false);
  });
  it("誤った形を拒否する", () => {
    for (const bad of [
      {},
      { patterns: [] },
      { patterns: [""] },
      { preset: "all" },
      { preset: "secretLike", scope: "word" },
      { preset: "secretLike", fields: [] },
      { preset: "secretLike", fields: ["a[0]"] },
      { preset: "secretLike", mode: "line" },
      { preset: "secretLike", terminal: "yes" },
    ]) expect(flowValid(withStep(bad)), JSON.stringify(bad)).toBe(false);
  });
});

const withStreamRedaction = (redaction: unknown) => {
  const f = read(path.join(ROOT, "examples/retail/harmony/process-flows/cart-add.json"));
  f.actions[0].responses = [{ id: "200-stream", status: 200, contentType: "text/event-stream", stream: {
    relay: { systemRef: "runner", path: "/rpc/sessions.read", redaction },
    lineFilter: { module: "server/src/stream/screen-filter.ts", export: "maskScreenLine" }, events: ["screen", "bye"],
  } }];
  return f;
};

describe("応答の流しの上流の行の伏せ字 (relay.redaction) のスキーマ (#1653)", () => {
  it("harbor のコンソールの流しの伏せ方を受け付ける", () => {
    expect(flowValid(withStreamRedaction({ preset: "secretLike", patterns: ["ata_", "atd_"], fields: ["screen"], terminal: true }))).toBe(true);
  });
  it("誤った形を拒否する", () => {
    for (const bad of [{}, { preset: "secretLike", extra: 1 }, "secretLike"]) expect(flowValid(withStreamRedaction(bad)), JSON.stringify(bad)).toBe(false);
  });
});
