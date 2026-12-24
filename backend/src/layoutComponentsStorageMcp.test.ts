/**
 * 独自部品の 1 件 1 ファイルの形 (#1801) を、実際の MCP (メモリ上の transport) で使う。
 * retail (前の形) を一時フォルダに複製し、移す命令 (予行 → 実行) で新しい形にしてから、
 * 一覧 (storage.mode・版)・版つきの保存・一部だけ直す道具・消す (守りと版)・戻す、と、両方の形があるときの断りを確かめる。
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
import { isReadOnlyTool } from "./security/mcpAccess.js";
import { WRITE_TOOL_CLASSES } from "./mcpReplaceTools.js";
import { tools } from "./tools.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WS = path.join(os.tmpdir(), `lc-mcp-${process.pid}-${Date.now()}`);
const DATA = path.join(WS, "harmony");
const SESSION = `lc-mcp-${process.pid}`;
const ID = "master-search-panel";

type R = { isError?: boolean; content: Array<{ type: string; text: string }> };
let client: Client;
let close: () => Promise<void>;
const call = async (name: string, args: Record<string, unknown> = {}): Promise<R> => {
  try { return await client.callTool({ name, arguments: args }) as R; } catch (e) { return { isError: true, content: [{ type: "text", text: (e as Error).message }] }; }
};
const text = (r: R) => r.content.map((x) => x.text).join("\n");
async function ok(name: string, args: Record<string, unknown> = {}): Promise<Record<string, any>> { // eslint-disable-line @typescript-eslint/no-explicit-any -- 試験で返りの JSON を自由に辿るため
  const r = await call(name, args);
  expect(r.isError, text(r)).toBeFalsy();
  return JSON.parse(r.content[0].text);
}
const readJson = async (rel: string) => JSON.parse(await fs.readFile(path.join(DATA, rel), "utf-8"));
const has = (rel: string) => fs.access(path.join(DATA, rel)).then(() => true, () => false);

beforeAll(async () => {
  await fs.mkdir(WS, { recursive: true });
  await fs.copyFile(path.join(REPO, "examples/retail/harmony.json"), path.join(WS, "harmony.json"));
  await fs.cp(path.join(REPO, "examples/retail/harmony"), DATA, { recursive: true });
  wsConnect(SESSION);
  setActivePath(SESSION, WS);
  const server = createMcpServer(SESSION);
  client = new Client({ name: SESSION, version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  close = async () => { await client.close(); await server.close(); wsDisconnect(SESSION); };
});
afterAll(async () => {
  await close();
  await fs.rm(WS, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("道具の登録", () => {
  it("移す命令は書く道具で、明示して決める道具 (予行・apply) に入る", () => {
    expect(tools.some((t) => t.name === "designer__migrate_layout_components")).toBe(true);
    expect(isReadOnlyTool("designer__migrate_layout_components")).toBe(false);
    expect(WRITE_TOOL_CLASSES.designer__migrate_layout_components).toBe("explicit");
  });
});

describe("前の形 (同梱のサンプル) → 新しい形", () => {
  let versionBefore = "";
  it("前の形のまま: storage.mode は single", async () => {
    const list = await ok("designer__list_layout_components");
    expect(list.storage.mode).toBe("single");
    versionBefore = list.versions[ID];
  });

  it("予行は書かない。実行で新しい形になる。移す前に読んだ版は、書き方をそろえて変わったなら断られ、読み直した版で書ける", async () => {
    const dry = await ok("designer__migrate_layout_components", { to: "split" });
    expect(dry.dryRun).toBe(true);
    expect(dry.message).toContain("予行");
    expect(await has("layout-components")).toBe(false);
    const done = await ok("designer__migrate_layout_components", { to: "split", apply: true });
    expect(done.write).toEqual([`layout-components/${ID}.json`]);
    expect(await has("layout-components.json")).toBe(false);
    const list = await ok("designer__list_layout_components");
    expect(list.storage.mode).toBe("split");
    expect(list.storage.files[ID]).toBe(`layout-components/${ID}.json`);
    // 版は部品の中身の文字列から決まる。移すときに欄の並びを共通の書き方 (#1803) にそろえると変わることがある (同じなら同じ)
    if (list.versions[ID] !== versionBefore) {
      const stale = await call("designer__save_layout_component", { component: { id: ID, label: "x", params: [], nodes: [] }, baseVersion: versionBefore });
      expect(stale.isError).toBe(true);
      expect(text(stale)).toContain("読み直してください");
    }
  });

  it("点検 (check_design) の指摘が、移す前と同じ (保存の形の指摘は無い)", async () => {
    const r = await ok("designer__check_design", { includeInfo: true });
    expect((r.issues as Array<{ section: string }>).filter((i) => i.section === "独自部品の保存")).toEqual([]);
  });

  it("版つきの保存: 古い版は断り、読んだ版なら、その部品のファイルだけを書く", async () => {
    const list = await ok("designer__list_layout_components");
    const comp = list.components.find((c: { id: string }) => c.id === ID);
    delete comp.usages;
    const stale = await call("designer__save_layout_component", { component: { ...comp, label: "x" }, baseVersion: "0".repeat(64) });
    expect(stale.isError).toBe(true);
    expect(text(stale)).toContain("ほかの変更があります");
    expect(text(stale)).toContain("読み直してください");
    const saved = await ok("designer__save_layout_component", { component: { ...comp, label: "検索 (直した)" }, baseVersion: list.versions[ID] });
    expect(saved.saved).toBe(true);
    expect((await readJson(`layout-components/${ID}.json`)).component.label).toBe("検索 (直した)");
    expect(await has("layout-components.json")).toBe(false);
  });

  it("並べ替え (order の書き換え) の直後に、その前に読んだ版で中身を直しても、新しい order が残る (古い order で上書きしない)", async () => {
    await ok("designer__save_layout_component", { component: { id: "z-first", label: "先頭へ", params: [], nodes: [] }, create: true });
    const list = await ok("designer__list_layout_components");
    expect(list.components.map((c: { id: string }) => c.id)).toEqual([ID, "z-first"]);
    const comp = list.components.find((c: { id: string }) => c.id === "z-first");
    delete comp.usages;
    // ほかの人 (git の取り込み・手) が、z-first を先頭に並べ替えた
    const file = `layout-components/z-first.json`;
    const doc = await readJson(file);
    await fs.writeFile(path.join(DATA, file), JSON.stringify({ ...doc, order: -10 }, null, 2));
    // 並べ替えの前に読んだ版で、中身を直す (版に order は入らないので通る)
    const saved = await ok("designer__save_layout_component", { component: { ...comp, label: "先頭へ (直した)" }, baseVersion: list.versions["z-first"] });
    expect(saved.saved).toBe(true);
    const after = await readJson(file);
    expect(after.order).toBe(-10);
    expect(after.component.label).toBe("先頭へ (直した)");
    expect((await ok("designer__list_layout_components")).components.map((c: { id: string }) => c.id)).toEqual(["z-first", ID]);
    await ok("designer__delete_layout_component", { componentId: "z-first", apply: true });
  });

  it("一部だけ直す道具 (patch_design) も、新しい形の部品を直せる", async () => {
    const read = await ok("designer__get_design_part", { kind: "layoutComponent", id: ID, path: "", outline: true });
    const done = await ok("designer__patch_design", { kind: "layoutComponent", id: ID, ops: [{ op: "replace", path: "/category", value: "検索 (部分)" }], apply: true, baseVersion: read.version });
    expect(done.applied).toBe(true);
    expect((await readJson(`layout-components/${ID}.json`)).component.category).toBe("検索 (部分)");
  });

  it("新しく足した部品を消すと、そのファイルが消え、版から戻せる", async () => {
    await ok("designer__save_layout_component", { component: { id: "temp-part", label: "一時", params: [], nodes: [] }, create: true });
    expect(await has("layout-components/temp-part.json")).toBe(true);
    const del = await ok("designer__delete_layout_component", { componentId: "temp-part", apply: true });
    expect(del.deleted).toBe(true);
    expect(await has("layout-components/temp-part.json")).toBe(false);
    const listed = await ok("designer__list_versions", { resourceType: "layout-component", id: "temp-part" });
    await ok("designer__restore_version", { resourceType: "layout-component", id: "temp-part", versionId: listed.versions[0].id });
    expect((await readJson("layout-components/temp-part.json")).component.label).toBe("一時");
  });
});

describe("両方の形があるとき (取り込みで前の形が戻ってきた)", () => {
  it("一覧は読め、保存・削除は、断りの文だけで直し方が分かる形で断る。移す命令で片付く", async () => {
    await fs.writeFile(path.join(DATA, "layout-components.json"), JSON.stringify({ version: 1, components: [{ id: "old-only", label: "前の形だけ", params: [], nodes: [] }] }));
    const list = await ok("designer__list_layout_components");
    expect(list.storage.mode).toBe("both");
    expect(list.components.map((c: { id: string }) => c.id)).toContain("old-only");
    expect(list.storage.issues[0].section).toBe("独自部品の保存");

    const save = await call("designer__save_layout_component", { component: { id: "new-one", label: "n", params: [], nodes: [] }, create: true });
    expect(save.isError).toBe(true);
    expect(text(save)).toContain("designer__migrate_layout_components");
    const del = await call("designer__delete_layout_component", { componentId: "temp-part", apply: true });
    expect(del.isError).toBe(true);
    expect(text(del)).toContain("両方にある");

    const check = await ok("designer__check_design");
    expect(check.ok).toBe(false);
    expect((check.issues as Array<{ section: string }>).some((i) => i.section === "独自部品の保存")).toBe(true);

    await ok("designer__migrate_layout_components", { to: "split", apply: true });
    const after = await ok("designer__list_layout_components");
    expect(after.storage.mode).toBe("split");
    expect(after.components.map((c: { id: string }) => c.id)).toContain("old-only");
  });

  it("to の誤りは、選べる値を書いて断る", async () => {
    const r = await call("designer__migrate_layout_components", { to: "folder" });
    expect(r.isError).toBe(true);
    expect(text(r)).toContain("split");
  });
});
