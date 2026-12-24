/**
 * 一覧とリンク (#1650) の backend の結線: designer__set_screen_layout / get_screen_layout の issues・
 * 生成の指示書の「一覧とリンク」の節・designer__rename_screen_item での @item.<旧> の付け替え。
 * 題材は retail の受注一覧 (order-list) → 配送指示 (shipment-dispatch: /orders/:id/dispatch)。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "./mcpServer.js";
import { connect as wsConnect, disconnect as wsDisconnect, setActivePath } from "./workspaceState.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SESSION = `screen-nav-${process.pid}`;
const WS = path.join(os.tmpdir(), `screen-nav-ws-${process.pid}-${Date.now()}`);
let client: Client; let closeAll: () => Promise<void>;
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const t = (r.content as Array<{ text: string }>)[0].text;
  if (r.isError) throw new Error(t);
  return t;
};
const J = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(await call(name, args));
const screenFile = (id: string) => path.join(WS, "harmony", "screens", `${id}.json`);
interface Item { id: string; presentation?: Record<string, unknown> & { rowLink?: { params?: Record<string, string> } }; binding?: unknown }
interface Node { id: string; type?: string; props?: Record<string, unknown> & { params?: Record<string, string> } }
interface ScreenJson { items: Item[]; layout: { version: 1; nodes: Node[] } }
const readScreen = async (id: string): Promise<ScreenJson> => JSON.parse(await fs.readFile(screenFile(id), "utf8"));

beforeAll(async () => {
  await fs.mkdir(WS, { recursive: true });
  await fs.copyFile(path.join(REPO, "examples/retail/harmony.json"), path.join(WS, "harmony.json"));
  await fs.cp(path.join(REPO, "examples/retail/harmony"), path.join(WS, "harmony"), { recursive: true });
  wsConnect(SESSION); setActivePath(SESSION, WS);
  const server = createMcpServer(SESSION);
  client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  closeAll = async () => { await client.close(); await server.close(); };
});
afterAll(async () => { await closeAll(); wsDisconnect(SESSION); await fs.rm(WS, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

describe("一覧とリンク (#1650) の MCP", () => {
  it("set_screen_layout: 行のリンクの渡せない引数と、行き先の無い引数を issues に返す。get_screen_layout も同じ", async () => {
    const s = await readScreen("order-list");
    const items = s.items.map((i: Item) => i.id === "orderListRows" ? { ...i, presentation: { ...i.presentation, selection: "single", rowLink: { screenRef: "shipment-dispatch" } } } : i);
    const layout = { ...s.layout, nodes: [...s.layout.nodes, { id: "toDispatch", type: "link", props: { label: "出荷", params: { id: "1" } } }] };
    const baseVersion = (await J("designer__get_screen_layout", { screenId: "order-list" })).version; // #1797: 置き換えは読んだ版を渡す
    const r = await J("designer__set_screen_layout", { screenId: "order-list", layout, items, baseVersion });
    const nav = r.issues.filter((i: { code?: string }) => i.code === "screen-nav");
    expect(nav.map((i: { message: string }) => i.message).join("\n")).toContain("一覧「orderListRows」の行のリンクの行き先「配送指示」(/orders/:id/dispatch) の「id」に渡す値がありません");
    expect(nav.find((i: { itemId?: string }) => i.itemId === "orderListRows")?.detail).toBe("link-param-missing"); // 元の印を残す
    expect(nav.find((i: { nodeId?: string }) => i.nodeId === "toDispatch")?.message).toContain("行き先の画面 (screenRef) がありません");
    const g = await J("designer__get_screen_layout", { screenId: "order-list" });
    expect(g.issues.filter((i: { code?: string }) => i.code === "screen-nav")).toHaveLength(2);
    // 保存した原本に載っている
    const saved = await readScreen("order-list");
    expect(saved.items.find((i: Item) => i.id === "orderListRows")?.presentation?.rowLink).toEqual({ screenRef: "shipment-dispatch" });
  });

  it("生成の指示書: 「一覧とリンク」の節に、絞り込み・行の選択・行のリンク・幅の出し分けと、要確認の指摘を出す", async () => {
    const s = await readScreen("order-list");
    s.items = s.items.map((i: Item) => i.id === "orderListRows" ? { ...i, presentation: { ...i.presentation, selection: "single", rowLink: { screenRef: "shipment-dispatch", params: { id: "@row.col1" }, column: "col1" } } }
      : i.id === "orderNumberFilter" ? { ...i, binding: { kind: "queryParam", path: "orderNumber" } } : i);
    s.layout.nodes = [...s.layout.nodes.filter((n) => n.id !== "toDispatch"), { id: "toDispatch", type: "link", props: { label: "出荷", screenRef: "shipment-dispatch", hideOn: ["narrow"] } }];
    await fs.writeFile(screenFile("order-list"), JSON.stringify(s, null, 2));
    const t = await call("designer__get_generation_brief", { screenId: "order-list" });
    expect(t).toContain("## 一覧とリンク");
    expect(t).toContain("- 絞り込みの入力 `orderNumberFilter` → 問い合わせ `?orderNumber=`");
    expect(t).toContain("- 一覧 `orderListRows` は 1 行を選べる");
    expect(t).toContain('- 一覧 `orderListRows` の行のリンク → 画面 `shipment-dispatch` (/orders/:id/dispatch) 引数 {"id":"@row.col1"} / リンクにする列 `col1`');
    expect(t).toContain("- 部品 `toDispatch` は narrow の幅では出さない");
    expect(t).toContain("(要確認) 部品「toDispatch」の行き先「配送指示」(/orders/:id/dispatch) の「id」に渡す値がありません");
    // 経路から暗に渡すリンクも読める (配送指示 /orders/:id/dispatch から同じ画面へ: id はこの画面の経路から)
    const d = await readScreen("shipment-dispatch");
    d.layout = { version: 1, nodes: [...(d.layout?.nodes ?? []), { id: "reload", type: "link", props: { label: "読み直す", screenRef: "shipment-dispatch" } }] };
    await fs.writeFile(screenFile("shipment-dispatch"), JSON.stringify(d, null, 2));
    const t2 = await call("designer__get_generation_brief", { screenId: "shipment-dispatch" });
    expect(t2).toContain("- 部品 `reload` のリンク → 画面 `shipment-dispatch` (/orders/:id/dispatch) この画面の経路から渡す id ← @route.id");
  });

  it("rename_screen_item: リンクの引数・行のリンクの @item.<旧> も付け替える", async () => {
    const s = await readScreen("order-list");
    s.items = s.items.map((i: Item) => i.id === "orderListRows" ? { ...i, presentation: { ...i.presentation, rowLink: { screenRef: "shipment-dispatch", params: { id: "@row.col1", status: "@item.statusFilter" } } } } : i);
    s.layout.nodes = [...s.layout.nodes.filter((n) => n.id !== "toDispatch"), { id: "toDispatch", type: "link", props: { label: "出荷", screenRef: "shipment-dispatch", params: { id: "@item.statusFilter.value" } } }];
    await fs.writeFile(screenFile("order-list"), JSON.stringify(s, null, 2));
    await call("designer__rename_screen_item", { screenId: "order-list", oldId: "statusFilter", newId: "orderStatus" });
    const after = await readScreen("order-list");
    expect(after.items.find((i: Item) => i.id === "orderListRows")?.presentation?.rowLink?.params).toEqual({ id: "@row.col1", status: "@item.orderStatus" });
    expect(after.layout.nodes.find((n) => n.id === "toDispatch")?.props?.params).toEqual({ id: "@item.orderStatus.value" });
  });
});
