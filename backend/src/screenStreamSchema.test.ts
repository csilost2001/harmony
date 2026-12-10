/**
 * 流し (SSE) の形 (#1635 の 2 段目): 処理フローのアクションの応答の stream と、画面の stream が、
 * スキーマで正しい形を受け付け、誤った形を拒否すること。
 */
import { describe, it, expect, beforeAll } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { buildHarmonyAjv } from "@harmony/shared";

const ROOT = path.resolve(import.meta.dirname, "../..");
const SCHEMAS = path.join(ROOT, "schemas", "v3");
const read = (p: string) => JSON.parse(fs.readFileSync(p, "utf-8"));

let flowValid: (d: unknown) => boolean;
let screenValid: (d: unknown) => boolean;
beforeAll(() => {
  const ajv = buildHarmonyAjv();
  for (const f of fs.readdirSync(SCHEMAS).filter((n) => n.endsWith(".json"))) ajv.addSchema(read(path.join(SCHEMAS, f)));
  const f = ajv.getSchema(read(path.join(SCHEMAS, "process-flow.v3.schema.json")).$id)!;
  const s = ajv.getSchema(read(path.join(SCHEMAS, "screen.v3.schema.json")).$id)!;
  flowValid = (d) => f(d) as boolean;
  screenValid = (d) => s(d) as boolean;
});

const flow = () => read(path.join(ROOT, "examples/retail/harmony/process-flows/cart-add.json"));
const screen = () => read(path.join(ROOT, "examples/retail/harmony/screens/cart.json"));
const withResponse = (stream: unknown) => {
  const f = flow();
  f.actions[0].responses = [{ id: "200-stream", status: 200, contentType: "text/event-stream", stream }];
  return f;
};
const goodStream = { relay: { systemRef: "runner", path: "/rpc/sessions.read" }, lineFilter: { module: "server/src/stream/redact.ts", export: "redactSecrets" }, events: ["screen", "run", "bye"], heartbeatSeconds: 15, maxDurationSeconds: 600 };
const goodScreenStream = {
  processFlowId: "session-screen-stream", actionId: "stream",
  on: [{ event: "screen", set: [{ target: "console", from: "$.payload.text" }] }, { event: "bye", reload: true }],
  fallback: { useRefreshInterval: true, retryAfterSeconds: 60 },
};

describe("応答の stream (process-flow)", () => {
  it("正しい形を受け付ける (最小は relay だけ)", () => {
    expect(flowValid(flow())).toBe(true);
    expect(flowValid(withResponse(goodStream))).toBe(true);
    expect(flowValid(withResponse({ relay: { systemRef: "runner", path: "/x" } }))).toBe(true);
  });
  it("relay が無い・使えない欄・0 秒・名前の形でない関数・重なる出来事を拒否する", () => {
    for (const bad of [
      {},
      { ...goodStream, extra: 1 },
      { ...goodStream, relay: { systemRef: "runner" } },
      { ...goodStream, heartbeatSeconds: 0 },
      { ...goodStream, lineFilter: { module: "x.ts", export: "2bad" } },
      { ...goodStream, lineFilter: { export: "f" } },
      { ...goodStream, events: ["a", "a"] },
    ]) expect(flowValid(withResponse(bad)), JSON.stringify(bad)).toBe(false);
  });
});

describe("画面の stream (screen)", () => {
  it("正しい形を受け付ける", () => {
    expect(screenValid(screen())).toBe(true);
    expect(screenValid({ ...screen(), stream: goodScreenStream })).toBe(true);
    expect(screenValid({ ...screen(), stream: { processFlowId: "f", actionId: "a", on: [{ event: "e" }] } })).toBe(true);
  });
  it("on が空・$ で始まらない元・0 秒・使えない欄を拒否する", () => {
    for (const bad of [
      { ...goodScreenStream, on: [] },
      { ...goodScreenStream, on: [{ event: "e", set: [{ target: "t", from: "payload.text" }] }] },
      { ...goodScreenStream, fallback: { retryAfterSeconds: 0 } },
      { ...goodScreenStream, extra: 1 },
      { processFlowId: "f", on: [{ event: "e" }] },
    ]) expect(screenValid({ ...screen(), stream: bad }), JSON.stringify(bad)).toBe(false);
  });
});

describe("流しの形の足し (#1673)", () => {
  const src = { event: "run", tableId: "run", where: "id = @run.id", watchColumns: ["state", "last_input_at"], intervalSeconds: 1, payload: { lastInput: "last_input_at" }, closeOnChange: { column: "session_id", reason: "session" } };
  it("relay.query・sources・画面の query・liveTarget を受け付ける", () => {
    expect(flowValid(withResponse({ ...goodStream, relay: { ...goodStream.relay, query: { id: "@session.id", lines: "300" } }, sources: [src] }))).toBe(true);
    expect(screenValid({ ...screen(), stream: { ...goodScreenStream, query: { ansi: "1", id: "@route.id" }, liveTarget: "console.live" } })).toBe(true);
  });
  it("誤った形を拒否する", () => {
    for (const bad of [
      { ...goodStream, relay: { ...goodStream.relay, query: { "bad name": "x" } } },
      { ...goodStream, relay: { ...goodStream.relay, query: { id: "" } } },
      { ...goodStream, sources: [{ ...src, intervalSeconds: 0 }] },
      { ...goodStream, sources: [{ ...src, watchColumns: [] }] },
      { ...goodStream, sources: [{ ...src, closeOnChange: { column: "x" } }] },
      { ...goodStream, sources: [{ ...src, extra: 1 }] },
    ]) expect(flowValid(withResponse(bad)), JSON.stringify(bad)).toBe(false);
    expect(screenValid({ ...screen(), stream: { ...goodScreenStream, liveTarget: "" } })).toBe(false);
  });
});
