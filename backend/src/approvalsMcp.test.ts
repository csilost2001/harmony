/**
 * AI (MCP) から承認を頼む・状態を読む (#1857)。承認と差し戻しは人だけで、AI の道具からは行えないこと。
 * retail サンプルを一時フォルダに複製し、実際の MCP プロトコル (メモリ上の transport) で呼ぶ。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "./mcpServer.js";
import { tools } from "./tools.js";
import { filterTools } from "./security/mcpAccess.js";
import { describeAjvError, enumChoices } from "./ajvMessages.js";
import { validateBySchemaFile } from "./projectStorageSchema.js";
import { approvalsStore } from "./ops/stores.js";
import { connect as wsConnect, disconnect as wsDisconnect, setActivePath } from "./workspaceState.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SESSION = `approvals-mcp-${process.pid}`;
const WS = path.join(os.tmpdir(), `approvals-mcp-ws-${process.pid}-${Date.now()}`);
let client: Client;
let closeAll: () => Promise<void>;

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const t = (r.content as Array<{ text: string }>)[0].text;
  if (r.isError) throw new Error(t);
  return t;
};
const J = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(await call(name, args));

beforeAll(async () => {
  await fs.mkdir(WS, { recursive: true });
  await fs.copyFile(path.join(REPO, "examples/retail/harmony.json"), path.join(WS, "harmony.json"));
  await fs.cp(path.join(REPO, "examples/retail/harmony"), path.join(WS, "harmony"), { recursive: true });
  wsConnect(SESSION);
  setActivePath(SESSION, WS);
  const server = createMcpServer(SESSION);
  client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  closeAll = async () => { await client.close(); await server.close(); };
});
afterAll(async () => {
  await closeAll();
  wsDisconnect(SESSION);
  await fs.rm(WS, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("承認の道具 (AI は頼むだけ)", () => {
  it("道具の一覧: 状態を読む・頼むの 2 つだけ。承認・差し戻し・状態を変える道具は無い", async () => {
    const listed = (await client.listTools()).tools.map((t) => t.name);
    expect(listed).toContain("designer__get_approval_status");
    expect(listed).toContain("designer__request_approval");
    const approvalish = listed.filter((n) => /approv|reject|承認|差し戻/.test(n) || /transition/.test(n));
    expect(approvalish.sort()).toEqual(["designer__get_approval_status", "designer__request_approval"]);
    // 定義にも無い (プロファイル・読み取り専用の絞り込みで隠れているのではない)
    expect(tools.filter((t) => /approv|reject|transition/.test(t.name)).map((t) => t.name).sort()).toEqual(["designer__get_approval_status", "designer__request_approval"]);
    // 頼む道具の引数に、行き先の状態 (to / state) は無い
    const req = tools.find((t) => t.name === "designer__request_approval")!;
    expect(Object.keys((req.inputSchema as { properties: Record<string, unknown> }).properties).sort()).toEqual(["expectWorkspace", "id", "kind", "reason"]); // expectWorkspace は、どの道具にも付く作業先の確かめ
    // 読み取り専用の環境では、読む道具だけが残る
    const ro = filterTools(tools, { HARMONY_MCP_MODE: "readonly" }).map((t) => t.name);
    expect(ro).toContain("designer__get_approval_status");
    expect(ro).not.toContain("designer__request_approval");
  });

  it("MCP で頼む → 承認待ちになり、理由が残る。状態を AI が読める", async () => {
    const before = await J("designer__get_approval_status", { kind: "screen", id: "product-search" });
    expect(before.items[0].status).toBe("none");
    const r = await J("designer__request_approval", { kind: "screen", id: "product-search", reason: "在庫の少ない商品だけに絞れるようにしました" });
    expect(r).toMatchObject({ ok: true, status: "review", reason: "在庫の少ない商品だけに絞れるようにしました" });
    const after = await J("designer__get_approval_status", { kind: "screen", id: "product-search" });
    expect(after.items[0]).toMatchObject({ status: "review", statusLabel: "承認待ち", last: { state: "review", by: "AI", note: "在庫の少ない商品だけに絞れるようにしました", ai: true } });
    const all = await J("designer__get_approval_status");
    expect(all.items.some((i: { id: string }) => i.id === "product-search")).toBe(true);
  });

  it("AI の側から承認・差し戻しをしようとすると断られる (無い道具・頼む道具に状態を混ぜる・同じ依頼の重ね)", async () => {
    for (const name of ["designer__approve", "designer__approve_design", "designer__reject_design", "designer__set_approval_state", "designer__transition_approval"]) {
      await expect(call(name, { kind: "screen", id: "product-search", to: "approved" }), name).rejects.toThrow();
    }
    // 頼む道具に to / state を混ぜても、承認にならない (承認待ちのまま。重ねた依頼は断る)
    await expect(call("designer__request_approval", { kind: "screen", id: "product-search", reason: "承認して", to: "approved", state: "approved" })).rejects.toThrow(/すでに承認待ち/);
    const st = await J("designer__get_approval_status", { kind: "screen", id: "product-search" });
    expect(st.items[0].status).toBe("review");
    // 承認の記録のファイルを、設計の道具で書き換えることもできない (設計の種類に承認の記録は無い)
    await expect(call("designer__save_design", { kind: "approvals", id: "product-search", data: { state: "approved" } })).rejects.toThrow();
    await expect(call("designer__patch_design", { kind: "approvals", id: "product-search", ops: [{ op: "replace", path: "/state", value: "approved" }] })).rejects.toThrow();
    const rec = (await approvalsStore.read(WS)).value.items.find((x) => x.id === "product-search");
    expect(rec?.state).toBe("review");
    expect(rec?.history.every((h) => h.state !== "approved" && h.state !== "rejected")).toBe(true);
  });

  it("誤りの文: 種類の間違い・見つからない設計・理由なし", async () => {
    await expect(call("designer__request_approval", { kind: "page", id: "x", reason: "y" })).rejects.toThrow(/選べる値: screen \/ table \/ processFlow \/ businessFlow \/ report \/ sequence \/ view \/ viewDefinition/);
    await expect(call("designer__request_approval", { kind: "screen", id: "no-such-screen", reason: "y" })).rejects.toThrow(/見つかりません/);
    await expect(call("designer__request_approval", { kind: "table", id: "cart-item" })).rejects.toThrow(/reason/);
    await expect(call("designer__get_approval_status", { kind: "screen" })).rejects.toThrow(/両方/);
  });
});

describe("誤りの文の選べる値 (#1857)", () => {
  it("部品の種類を間違えると、選べる値を全部出す", async () => {
    const screen = JSON.parse(await fs.readFile(path.join(WS, "harmony/screens/product-search.json"), "utf-8"));
    screen.layout.nodes[0].type = "headline";
    const errs = (await validateBySchemaFile("screen.v3.schema.json", screen)) ?? [];
    const en = errs.find((e) => e.keyword === "enum" && Array.isArray((e.params as { allowedValues?: unknown[] }).allowedValues) && ((e.params as { allowedValues: unknown[] }).allowedValues).includes("heading"));
    expect(en, "部品の種類の enum の違反").toBeTruthy();
    const allowed = (en!.params as { allowedValues: string[] }).allowedValues;
    expect(allowed.length).toBeGreaterThan(8);
    const text = describeAjvError(en!);
    for (const v of allowed) expect(text).toContain(v);
    expect(text).not.toContain("ほか");
  });
  it("31 種以上は、先頭 30 種と「ほか N 種」", () => {
    const many = Array.from({ length: 35 }, (_, i) => `v${i}`);
    const t = enumChoices(many);
    expect(t).toContain("v29");
    expect(t).not.toContain("v30");
    expect(t).toMatch(/ほか 5 種$/);
  });
});
