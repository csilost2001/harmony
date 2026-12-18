/**
 * MCP の tool: 宣言 (inputSchema) が handler より厳しくないか、全部の tool を機械で照らす (#1619 の 3 の 3 つ目)。
 *
 * 宣言が handler より厳しいと、handler なら受けられる呼び出しを、引数の検査 (mcpGuard.validateArgs) が先に断る。
 * AI は理由の分からない失敗に会う。ここでは、引数の検査を通さずに handler を直に呼んで、次の 2 つを照らす:
 *  1. 宣言で必須の引数を 1 つずつ抜く → handler が成功するなら、その引数は必須でなくてよい (宣言が厳しい)
 *  2. 宣言が配列の引数に、文字 1 つ (id 1 つ) を渡す → handler が受けるなら、型の宣言が厳しい
 *  3. 宣言が数・整数の引数に、数の形の文字 ("5") を渡す → 引数の検査が断るなら、宣言が厳しい (引数の検査は "5" を通す決まり。
 *     handler 側は、数でなければ既定の値で動くので、検査が通れば足りる。ここでは「通す決まり」が崩れないことを見張る)
 * 照らさない道具は SKIP_WHY に訳を書く。書き込む tool は、examples/retail の複製の中だけで呼ぶ (呼ぶたびに作り直す)。
 * わざと厳しくしているものは、下の ALLOW 表に理由を書く (黙って許さない)。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const gate = vi.hoisted(() => ({ bypass: false }));
/** 本物の引数の検査 (宣言が、その呼び出しを断るかを知るため) */
const realValidate = vi.hoisted(() => ({ fn: null as null | ((t: never, a: Record<string, unknown>) => string | null) }));
// 引数の検査だけを、この試験の間だけ素通りさせる (ほかの守りは、本物のまま)
vi.mock("./mcpGuard.js", async (orig) => {
  const real = await orig<typeof import("./mcpGuard.js")>();
  realValidate.fn = real.validateArgs as never;
  return { ...real, validateArgs: (...a: Parameters<typeof real.validateArgs>) => (gate.bypass ? null : real.validateArgs(...a)) };
});

import { createMcpServer } from "./mcpServer.js";
import { tools } from "./tools.js";
import { connect as wsConnect, disconnect as wsDisconnect, setActivePath } from "./workspaceState.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SESSION = `mcp-decl-${process.pid}`;
const TMP = path.join(os.tmpdir(), `mcp-decl-${process.pid}-${Date.now()}`);

type Prop = { type?: unknown; enum?: unknown[]; items?: { type?: unknown } };
type Schema = { properties?: Record<string, Prop>; required?: string[] };
const schemaOf = (t: { inputSchema?: unknown }): Schema => (t.inputSchema ?? {}) as Schema;

/** retail にある実在の id (名前から引く)。無いものは、存在しない id で呼ぶ */
const REAL: Record<string, unknown> = {
  processFlowId: "cart-add", flowId: "cart-add", actionId: "act-001", screenId: "cart-confirm", tableId: "cart-item",
  viewId: "v-customer", id: "cart-add",
};

function validArgs(t: { name: string; inputSchema?: unknown }): Record<string, unknown> {
  const s = schemaOf(t);
  const out: Record<string, unknown> = {};
  for (const k of s.required ?? []) {
    const p = s.properties?.[k] ?? {};
    const type = Array.isArray(p.type) ? p.type[0] : p.type;
    if (Array.isArray(p.enum) && p.enum.length) out[k] = p.enum[0];
    else if (k in REAL) out[k] = REAL[k];
    else if (type === "number" || type === "integer") out[k] = 1;
    else if (type === "boolean") out[k] = false;
    else if (type === "array") out[k] = [];
    else if (type === "object") out[k] = {};
    else out[k] = /Id$|^id$/.test(k) ? "no-such-id" : "x";
  }
  return out;
}

/** 照らさない道具と、その訳 (「全部の道具を照らす」の例外。訳なしには足さない) */
const SKIP_WHY: Record<string, string> = {
  "designer__check_harmony_update": "GitHub へネットワークで問い合わせる (試験を外の状態に依存させない)",
  "designer__workspace_open": "作業先のワークスペースを切り替える (この試験の複製の前提を壊す)",
  "designer__workspace_close": "作業先のワークスペースを閉じる (この試験の複製の前提を壊す)",
  "designer__workspace_remove": "ワークスペースを一覧から外す (この試験の複製の前提を壊す)",
};
const SKIP = new Set(Object.keys(SKIP_WHY));

let n = 0;
async function freshRetail(): Promise<void> {
  const ws = path.join(TMP, `ws-${n++}`);
  await fs.mkdir(ws, { recursive: true });
  await fs.copyFile(path.join(REPO, "examples/retail/harmony.json"), path.join(ws, "harmony.json"));
  await fs.cp(path.join(REPO, "examples/retail/harmony"), path.join(ws, "harmony"), { recursive: true });
  setActivePath(SESSION, ws);
}

let client: Client; let close: () => Promise<void>;
beforeAll(async () => {
  await fs.mkdir(TMP, { recursive: true });
  wsConnect(SESSION);
  const server = createMcpServer(SESSION);
  client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  close = async () => { await client.close(); await server.close(); };
});
afterAll(async () => { await close(); wsDisconnect(SESSION); await fs.rm(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

/** 引数の検査を通さずに handler を呼び、成功したか */
let calls = 0;
async function handlerAccepts(name: string, args: Record<string, unknown>): Promise<boolean> {
  // 宣言が断らない呼び出しは、食い違いではない
  const def = tools.find((x) => x.name === name)!;
  if (realValidate.fn!(def as never, args) === null) return false;
  calls++;
  await freshRetail();
  gate.bypass = true;
  try {
    const r = await client.callTool({ name, arguments: args });
    return !r.isError;
  } catch { return false; } finally { gate.bypass = false; }
}

/**
 * わざと宣言を厳しくしている (handler は受けるが、宣言で断る) ものの許しの表。キーは `<tool>:<必須|配列>:<引数>`、値は理由。
 * 理由なしには足さない。「判断待ち」は、道具の意味が変わるので、利用者に聞いている (report ask) もの。
 * 食い違いが解消したのに表に残っているものは、下の試験が知らせる (表を掃除する)。
 */
const ALLOW: Record<string, string> = {};

describe("宣言が handler より厳しい tool", () => {
  it("必須の引数を抜く・配列の引数に文字 1 つを渡す: 宣言が断る呼び出しを、handler が受けない (許しの表にある以外)", async () => {
    const found: string[] = [];
    for (const t of tools.filter((x) => !SKIP.has(x.name))) {
      const s = schemaOf(t);
      const base = validArgs(t);
      for (const k of s.required ?? []) {
        const { [k]: _omit, ...rest } = base;
        if (await handlerAccepts(t.name, rest)) found.push(`${t.name}:必須:${k}`);
      }
      for (const [k, p] of Object.entries(s.properties ?? {})) {
        const type = Array.isArray(p.type) ? p.type[0] : p.type;
        if ((type === "number" || type === "integer") && realValidate.fn!(t as never, { ...base, [k]: "5" }) !== null) found.push(`${t.name}:数:${k}`);
        if (type === "array" && (p.items?.type === "string" || p.items?.type === undefined) && await handlerAccepts(t.name, { ...base, [k]: "x" })) found.push(`${t.name}:配列:${k}`);
      }
    }
    // 照らした回数が少なすぎるときは、照らせていない (引数の検査の素通しが効いていない)
    expect(calls).toBeGreaterThan(100);
    const unexplained = found.filter((f) => !(f in ALLOW));
    expect(unexplained, "宣言が handler より厳しい tool があります。宣言を handler に合わせて緩める (必須を外す・型を足す) か、わざとなら ALLOW に理由を書いてください").toEqual([]);
    const stale = Object.keys(ALLOW).filter((k) => !found.includes(k));
    expect(stale, "ALLOW に、もう食い違っていないものが残っています。表から消してください").toEqual([]);
  }, 600_000);
});

describe("id の一覧の引数は、文字 1 つでも配列と同じに働く (指定を黙って無視しない)", () => {
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    return { failed: !!r.isError, json: JSON.parse((r.content as Array<{ text?: string }>)[0]?.text ?? "{}") as Record<string, unknown> };
  };
  it("designer__import_ddl: ids に文字 1 つ → その 1 テーブルだけ", async () => {
    await freshRetail();
    const sql = "CREATE TABLE aaa (id int primary key); CREATE TABLE bbb (id int primary key);";
    const all = await call("designer__import_ddl", { sql });
    expect(all.json.total).toBe(2);
    const one = await call("designer__import_ddl", { sql, ids: "aaa" });
    expect(one.failed).toBe(false);
    expect(one.json.total).toBe(1);
    expect((await call("designer__import_ddl", { sql, ids: ["aaa"] })).json.total).toBe(1);
  });
  it("designer__import_openapi: ids に文字 1 つ → その 1 本だけ", async () => {
    await freshRetail();
    const spec = { openapi: "3.0.0", info: { title: "t", version: "1" }, paths: { "/a": { get: { operationId: "opA", responses: { 200: { description: "ok" } } } }, "/b": { get: { operationId: "opB", responses: { 200: { description: "ok" } } } } } };
    const all = await call("designer__import_openapi", { spec });
    expect(all.json.total).toBe(2);
    const id = ((all.json.flows as Array<{ id: string }>)[0]).id;
    const one = await call("designer__import_openapi", { spec, ids: id });
    expect(one.failed).toBe(false);
    expect(one.json.total).toBe(1);
  });
});
