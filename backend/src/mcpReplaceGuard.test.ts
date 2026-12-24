/**
 * 設計を丸ごと置き換える MCP の道具の版の確かめ (#1797)。retail を一時フォルダに複製し、実際の MCP (メモリ上の transport) で呼ぶ。
 *
 * - 道具の一覧から機械的に回す: 書く道具は、丸ごと置き換え (REPLACE_TOOLS) か、ほかの分け方 (WRITE_TOOL_CLASSES) のどちらかに必ず入る。
 *   丸ごと置き換えの道具は、下の FIXTURES に 1 つ以上の試しが要る (新しい道具を足して付け忘れると、ここで落ちる)
 * - 試しの組: AI 2 つ (同じ版を読んだ 2 つの AI が書く・同時に書く) / 人と AI (人が画面の編集セッションで保存したあとに、AI が古い版で書く・人が編集中に AI が書く)
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "./mcpServer.js";
import { tools } from "./tools.js";
import { isReadOnlyTool } from "./security/mcpAccess.js";
import { REPLACE_TOOLS, WRITE_TOOL_CLASSES, type ReplaceToolName } from "./mcpReplaceTools.js";
import { connect as wsConnect, disconnect as wsDisconnect, setActivePath } from "./workspaceState.js";
import { wsBridge } from "./wsBridge.js";
import type { DraftResourceType } from "./editSessionStore.js";
import { readConventions, readProject, upsertLayoutComponent, writeConventions, writeProject } from "./projectStorage.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WS = path.join(os.tmpdir(), `replace-guard-ws-${process.pid}-${Date.now()}`);
const DATA = path.join(WS, "harmony");
const AI_A = `replace-guard-a-${process.pid}`;
const AI_B = `replace-guard-b-${process.pid}`;
const HUMAN = `replace-guard-human-${process.pid}`;

type R = { isError?: boolean; content: Array<{ type: string; text: string }> };
let clientA: Client;
let clientB: Client;
let closeAll: () => Promise<void>;

async function connectClient(session: string): Promise<{ client: Client; close: () => Promise<void> }> {
  wsConnect(session);
  setActivePath(session, WS);
  const server = createMcpServer(session);
  const client = new Client({ name: session, version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, close: async () => { await client.close(); await server.close(); wsDisconnect(session); } };
}

/** 道具を呼ぶ。引数の誤り (MCP のエラー) も、断りと同じく isError の返りにそろえる */
const raw = async (c: Client, name: string, args: Record<string, unknown>): Promise<R> => {
  try { return await c.callTool({ name, arguments: args }) as R; } catch (e) { return { isError: true, content: [{ type: "text", text: (e as Error).message }] }; }
};
/** 成功の返り。JSON の欄 (version など) を持つ返りの欄を探す */
function fieldsOf(r: R): Record<string, unknown> {
  expect(r.isError, r.content.map((x) => x.text).join("\n")).toBeFalsy();
  for (const c of [...r.content].reverse()) {
    try { const j = JSON.parse(c.text); if (j && typeof j === "object" && "version" in j) return j; } catch { /* 文 */ }
  }
  throw new Error(`返りに version がありません: ${r.content.map((x) => x.text).join("\n")}`);
}
/** 断りの返り (2 つ目の欄が機械の読む欄) */
function refusalOf(r: R): { text: string; info: Record<string, unknown> } {
  expect(r.isError, r.content.map((x) => x.text).join("\n")).toBe(true);
  return { text: r.content[0].text, info: JSON.parse(r.content[1].text) };
}

interface Fixture {
  tool: ReplaceToolName;
  /** 試しの名前 (同じ道具の種類違いを分ける) */
  label: string;
  /** 原本のファイル (データフォルダから) */
  file: () => Promise<string>;
  /** 読む道具で、版と、書き戻す中身を得る */
  read: (c: Client) => Promise<{ version: string; body: Record<string, unknown> }>;
  /** 中身に印 (tag) を付ける */
  mark: (body: Record<string, unknown>, tag: string) => Record<string, unknown>;
  /** 書く道具の引数 */
  args: (body: Record<string, unknown>, extra: Record<string, unknown>) => Record<string, unknown>;
  /** 作成日時と uuid を持つ所 (無い種類は省略) */
  identity?: "root" | "meta";
  /** 人が画面で保存する道 (編集セッション。無い種類は、画面が使う保存の関数) */
  human: { session: DraftResourceType; id: string; payload: (body: Record<string, unknown>, tag: string) => unknown } | { write: (tag: string) => Promise<void> };
  /** create: true で新しく作る引数 (作れない道具は省略) */
  createArgs?: (n: number) => Record<string, unknown>;
}

const parse = (r: R) => JSON.parse(r.content[0].text) as Record<string, unknown>;
const firstFile = async (dir: string) => (await fs.readdir(path.join(DATA, dir))).filter((f) => f.endsWith(".json") && !f.includes(".design.")).sort()[0].replace(/\.json$/, "");
const withoutMeta = (o: Record<string, unknown>) => { const { _version, _mcpSource, ...rest } = o; void _version; void _mcpSource; return rest; };

/** 原本を 1 件ずつ返す道具 (_version つき) の試し */
function entityFixture(tool: ReplaceToolName, label: string, dir: string, readTool: string, idArg: string, bodyArg: string, session: DraftResourceType | null, opts: { meta?: boolean; extraRead?: Record<string, unknown>; extraWrite?: Record<string, unknown>; createBody?: (id: string) => Record<string, unknown> } = {}): Fixture {
  let id = "";
  const ensure = async () => { if (!id) id = await firstFile(dir); return id; };
  return {
    tool, label,
    file: async () => path.join(DATA, dir, `${await ensure()}.json`),
    read: async (c) => {
      const j = parse(await raw(c, readTool, { [idArg]: await ensure(), ...(opts.extraRead ?? {}) }));
      return { version: j._version as string, body: j };
    },
    mark: (b, tag) => (opts.meta ? { ...b, meta: { ...(b.meta as Record<string, unknown>), description: tag } } : { ...b, description: tag }),
    args: (b, extra) => ({ [idArg]: id, [bodyArg]: b, ...(opts.extraWrite ?? {}), ...extra }),
    identity: opts.meta ? "meta" : "root",
    human: session ? { session, id: "", payload: (b, tag) => withoutMeta(opts.meta ? { ...b, meta: { ...(b.meta as Record<string, unknown>), description: tag } } : { ...b, description: tag }) } : { write: async () => { throw new Error("no human path"); } },
    ...(opts.createBody ? { createArgs: (n: number) => ({ [idArg]: `replace-guard-new-${n}`, [bodyArg]: opts.createBody!(`replace-guard-new-${n}`), ...(opts.extraWrite ?? {}), create: true }) } : {}),
  };
}

const FIXTURES: Fixture[] = [
  entityFixture("designer__update_table", "テーブル", "tables", "designer__get_table", "tableId", "definition", "table"),
  entityFixture("designer__update_process_flow", "処理フロー", "process-flows", "designer__get_process_flow", "processFlowId", "definition", "process-flow", { meta: true }),
  entityFixture("designer__save_design", "シーケンス", "sequences", "designer__get_design", "id", "design", "sequence", { extraRead: { kind: "sequence" }, extraWrite: { kind: "sequence" }, createBody: (id) => ({ name: id }) }),
  entityFixture("designer__save_design", "ビュー", "views", "designer__get_design", "id", "design", "view", { extraRead: { kind: "view" }, extraWrite: { kind: "view" } }),
  entityFixture("designer__save_design", "ビュー定義", "view-definitions", "designer__get_design", "id", "design", "view-definition", { extraRead: { kind: "viewDefinition" }, extraWrite: { kind: "viewDefinition" } }),
  entityFixture("designer__update_page_layout", "ページレイアウト (更新)", "page-layouts", "designer__get_page_layout", "pageLayoutId", "definition", "page-layout"),
  entityFixture("designer__save_page_layout", "ページレイアウト (保存)", "page-layouts", "designer__get_page_layout", "pageLayoutId", "data", "page-layout", { createBody: (id) => ({ id, name: id, regions: [], assignments: {} }) }),
  (() => {
    // 汎用定義: definitionKind + name
    let dk = ""; let name = "";
    const ensure = async () => {
      if (!dk) {
        const kinds = (await fs.readdir(path.join(DATA, "generic-definitions"))).sort();
        for (const k of kinds) { const fs2 = (await fs.readdir(path.join(DATA, "generic-definitions", k))).filter((f) => f.endsWith(".json")).sort(); if (fs2.length) { dk = k; name = fs2[0].replace(/\.json$/, ""); break; } }
      }
    };
    return {
      tool: "designer__save_design", label: "汎用定義",
      file: async () => { await ensure(); return path.join(DATA, "generic-definitions", dk, `${name}.json`); },
      read: async (c: Client) => { await ensure(); const j = parse(await raw(c, "designer__get_design", { kind: "genericDefinition", definitionKind: dk, name })); return { version: j._version as string, body: j }; },
      mark: (b: Record<string, unknown>, tag: string) => ({ ...b, description: tag }),
      args: (b: Record<string, unknown>, extra: Record<string, unknown>) => ({ kind: "genericDefinition", definitionKind: dk, name, design: b, ...extra }),
      identity: "root",
      human: { session: "generic-definition", id: "", payload: (b: Record<string, unknown>, tag: string) => withoutMeta({ ...b, description: tag }) },
    } as Fixture;
  })(),
  {
    tool: "designer__set_screen_layout", label: "画面のレイアウト",
    file: async () => path.join(DATA, "screens", "cart.json"),
    read: async (c) => { const j = parse(await raw(c, "designer__get_screen_layout", { screenId: "cart" })); return { version: j.version as string, body: { layout: j.layout, items: j.items } }; },
    mark: (b, tag) => ({ ...b, layout: { version: 1, nodes: [...(((b.layout as { nodes?: unknown[] } | null)?.nodes) ?? []), { id: `t-${tag.replace(/[^a-z0-9]/gi, "")}`, type: "text", props: { text: tag } }] } }),
    args: (b, extra) => ({ screenId: "cart", layout: b.layout, items: b.items, ...extra }),
    identity: "root",
    human: { session: "screen-item", id: "cart", payload: (b, tag) => ({ screenId: "cart", items: b.items, layout: { version: 1, nodes: [...(((b.layout as { nodes?: unknown[] } | null)?.nodes) ?? []), { id: "human-node", type: "text", props: { text: tag } }] } }) },
  },
  {
    tool: "designer__save_layout_component", label: "独自部品",
    file: async () => path.join(DATA, "layout-components.json"),
    read: async (c) => {
      const j = parse(await raw(c, "designer__list_layout_components", {})) as { components: Array<Record<string, unknown>>; versions: Record<string, string> };
      const { usages, ...comp } = j.components.find((x) => x.id === "master-search-panel")!; void usages;
      return { version: j.versions["master-search-panel"], body: comp };
    },
    mark: (b, tag) => ({ ...b, description: tag }),
    args: (b, extra) => ({ component: b, ...extra }),
    human: { write: async (tag) => {
      const doc = JSON.parse(await fs.readFile(path.join(DATA, "layout-components.json"), "utf-8")) as { components: Array<Record<string, unknown>> };
      await upsertLayoutComponent({ ...(doc.components.find((x) => x.id === "master-search-panel") as { id: string }), description: tag }, WS);
    } },
    createArgs: (n) => ({ component: { id: `replace-guard-comp-${n}`, label: "新しい部品", params: [], nodes: [] }, create: true }),
  },
  {
    tool: "designer__save_conventions", label: "規約",
    file: async () => path.join(DATA, "conventions", (await fs.readdir(path.join(DATA, "conventions"))).filter((f) => f.endsWith(".json"))[0]),
    read: async (c) => { const j = parse(await raw(c, "designer__get_conventions", { full: true })); return { version: j._version as string, body: j }; },
    mark: (b, tag) => ({ ...b, msg: { ...(b.msg as Record<string, unknown>), replaceGuardTag: { template: tag } } }),
    args: (b, extra) => ({ conventions: b, ...extra }),
    // 規約は、画面の側が原本を書く (編集セッションの保存は記録だけ)。画面の保存と同じ書き込みで試す
    human: { write: async (tag) => { const c = (await readConventions(WS)) as Record<string, unknown>; await writeConventions({ ...c, msg: { ...(c.msg as Record<string, unknown>), replaceGuardTag: { template: tag } } }, WS); } },
  },
  {
    tool: "designer__save_tech_stack", label: "技術スタック",
    file: async () => path.join(WS, "harmony.json"),
    read: async (c) => { const j = parse(await raw(c, "designer__get_tech_stack", {})); return { version: j._version as string, body: j }; },
    mark: (b, tag) => ({ ...b, replaceGuardTag: tag }),
    args: (b, extra) => ({ techStack: b, ...extra }),
    // 画面の技術スタックの保存は、harmony.json を書く
    human: { write: async (tag) => { const p = (await readProject(WS)) as Record<string, unknown>; await writeProject({ ...p, techStack: { ...(p.techStack as Record<string, unknown>), replaceGuardTag: tag } }, WS); } },
  },
  (() => {
    // ER 図の配置 (#1804): retail に無いので、最初に読むときに置く
    const file = () => path.join(DATA, "er-layout.json");
    const ensure = async () => { if (!(await fs.access(file()).then(() => true, () => false))) await fs.writeFile(file(), JSON.stringify({ positions: { cart: { x: 10, y: 20 } }, updatedAt: "2026-12-01T00:00:00.000Z" }, null, 2)); };
    return {
      tool: "designer__save_er_layout", label: "ER 図の配置",
      file: async () => { await ensure(); return file(); },
      read: async (c: Client) => { await ensure(); const j = parse(await raw(c, "designer__get_er_layout", {})); return { version: j._version as string, body: j }; },
      mark: (b: Record<string, unknown>, tag: string) => ({ ...b, logicalRelations: [{ id: `lr-${tag.replace(/[^a-z0-9]/gi, "").toLowerCase().slice(-20) || "x"}`, sourceTableId: "cart", targetTableId: "cart", cardinality: "one-to-many", label: tag }] }),
      args: (b: Record<string, unknown>, extra: Record<string, unknown>) => ({ layout: b, ...extra }),
      // 画面の ER 図の保存と同じ書き込み
      human: { write: async (tag: string) => { const { readErLayout, writeErLayout } = await import("./projectStorage.js"); const d = (await readErLayout(WS)) as Record<string, unknown>; await writeErLayout({ ...d, logicalRelations: [{ id: "lr-human", sourceTableId: "cart", targetTableId: "cart", cardinality: "one-to-one", label: tag }] }, WS); } },
    } as Fixture;
  })(),
  {
    tool: "designer__save_business_flow", label: "業務フロー",
    file: async () => path.join(DATA, "business-flows", "order-to-shipment.json"),
    read: async (c) => { const j = parse(await raw(c, "designer__get_business_flow", { flowId: "order-to-shipment" })); return { version: j.version as string, body: j.flow as Record<string, unknown> }; },
    mark: (b, tag) => ({ ...b, description: tag }),
    args: (b, extra) => ({ flowId: "order-to-shipment", flow: b, ...extra }),
    identity: "root",
    human: { session: "business-flow", id: "order-to-shipment", payload: (b, tag) => ({ ...b, description: tag }) },
    createArgs: (n) => ({ flowId: `replace-guard-bf-${n}`, flow: { name: "新しい業務フロー", lanes: [], steps: [] }, create: true }),
  },
  {
    tool: "designer__save_report", label: "帳票",
    file: async () => path.join(DATA, "reports", "delivery-note.json"),
    read: async (c) => { const j = parse(await raw(c, "designer__get_report", { reportId: "delivery-note" })); return { version: j.version as string, body: j.report as Record<string, unknown> }; },
    mark: (b, tag) => ({ ...b, description: tag }),
    args: (b, extra) => ({ reportId: "delivery-note", report: b, ...extra }),
    identity: "root",
    human: { session: "report", id: "delivery-note", payload: (b, tag) => ({ ...b, description: tag }) },
    createArgs: (n) => ({ reportId: `replace-guard-rp-${n}`, report: { name: "新しい帳票", sections: [] }, create: true }),
  },
];

beforeAll(async () => {
  await fs.mkdir(WS, { recursive: true });
  await fs.copyFile(path.join(REPO, "examples/retail/harmony.json"), path.join(WS, "harmony.json"));
  await fs.cp(path.join(REPO, "examples/retail/harmony"), DATA, { recursive: true });
  const a = await connectClient(AI_A);
  const b = await connectClient(AI_B);
  clientA = a.client; clientB = b.client;
  wsConnect(HUMAN);
  setActivePath(HUMAN, WS);
  closeAll = async () => { await a.close(); await b.close(); wsDisconnect(HUMAN); };
});
afterAll(async () => {
  await closeAll();
  await fs.rm(WS, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("道具の一覧から機械的に分ける (新しい書く道具の分け忘れで落ちる)", () => {
  const writeTools = tools.map((t) => t.name).filter((n) => !isReadOnlyTool(n));

  it("書く道具は、丸ごと置き換えか、ほかの分け方のどちらか 1 つに必ず入る", () => {
    const unclassified = writeTools.filter((n) => !(n in REPLACE_TOOLS) && !(n in WRITE_TOOL_CLASSES));
    expect(unclassified, "mcpReplaceTools.ts の REPLACE_TOOLS (丸ごと置き換え) か WRITE_TOOL_CLASSES (理由つき) に足してください").toEqual([]);
    expect(writeTools.filter((n) => n in REPLACE_TOOLS && n in WRITE_TOOL_CLASSES)).toEqual([]);
    // 一覧に無い道具を分け方に残さない (消した道具の書き残し)
    expect([...Object.keys(REPLACE_TOOLS), ...Object.keys(WRITE_TOOL_CLASSES)].filter((n) => !writeTools.includes(n))).toEqual([]);
  });

  it("丸ごと置き換えの道具は、baseVersion・overwrite (作れる道具は create) を受け、読み直す道具は読み取りの道具", () => {
    for (const [name, def] of Object.entries(REPLACE_TOOLS)) {
      const t = tools.find((x) => x.name === name) as { description: string; inputSchema: { properties: Record<string, unknown>; required?: string[] } };
      expect(Object.keys(t.inputSchema.properties), name).toEqual(expect.arrayContaining(["baseVersion", "overwrite", ...(def.create ? ["create"] : [])]));
      expect(t.inputSchema.required ?? [], name).not.toContain("baseVersion"); // 新しく作るときは要らない
      expect(t.description, name).toContain("baseVersion");
      expect(isReadOnlyTool(def.readTool), `${name} の読み直す道具 ${def.readTool}`).toBe(true);
    }
  });

  it("丸ごと置き換えの道具は、どれも下の試しを持つ", () => {
    expect(Object.keys(REPLACE_TOOLS).filter((n) => !FIXTURES.some((f) => f.tool === n))).toEqual([]);
  });
});

describe.each(FIXTURES.map((f) => [`${f.tool} (${f.label})`, f] as const))("%s", (_name, fx) => {
  const contains = async (tag: string) => (await fs.readFile(await fx.file(), "utf-8")).includes(tag);
  let n = 0;
  const tag = (who: string) => `replace-guard-${who}-${fx.label.length}-${++n}-${Date.now()}`;

  it("読む道具の返りに版が出る。版が無い呼び出しは、書かずに、いまの版と読み直す道具と「中身を読み直してから」を返す", async () => {
    const { version, body } = await fx.read(clientA);
    expect(version).toMatch(/^[0-9a-f]{16}$/);
    const t = tag("nover");
    const { text, info } = refusalOf(await raw(clientA, fx.tool, fx.args(fx.mark(body, t), {})));
    expect(text).toContain("ほかの変更があります。読み直してください");
    expect(text).toContain("中身を読み直してから");
    expect(text).toContain(REPLACE_TOOLS[fx.tool].readTool);
    expect(text).toContain(version);
    // 道具ごとの版の欄の名前を文で案内する (独自部品は versions["<部品の id>"])
    const field = fx.tool === "designer__save_layout_component" ? 'versions["master-search-panel"]' : REPLACE_TOOLS[fx.tool].versionField;
    expect(text).toContain(`その返りの ${field} を baseVersion に`);
    expect(text).toMatch(/\[code: CONFLICT, tool: /);
    expect(info).toMatchObject({ refused: true, reason: "version-required", currentVersion: version, readWith: REPLACE_TOOLS[fx.tool].readTool, versionField: field, written: false });
    // 規約: 引数なしの読み直しは大きいとき件数のまとめ (版なし) になるので、読み直しの引数に full: true を出す
    if (fx.tool === "designer__save_conventions") { expect(info.readArgs).toEqual({ full: true }); expect(text).toContain('"full":true'); }
    expect(await contains(t)).toBe(false);
  });

  it("AI 2 つ: 同じ版を読み、先の AI が書いたあとに、あとの AI が古い版で書くと断る (先の変更は消えない)。上書きと決めたときだけ overwrite: true で書ける", async () => {
    const a = await fx.read(clientA);
    const b = await fx.read(clientB);
    expect(b.version).toBe(a.version);
    const ta = tag("a");
    const done = fieldsOf(await raw(clientA, fx.tool, fx.args(fx.mark(a.body, ta), { baseVersion: a.version })));
    expect(done).toMatchObject({ replaced: true, created: false });
    expect(done.version).not.toBe(a.version);
    expect(done.version).toBe((await fx.read(clientA)).version); // 返った版で、続けて書ける
    const tb = tag("b");
    const { text, info } = refusalOf(await raw(clientB, fx.tool, fx.args(fx.mark(b.body, tb), { baseVersion: b.version })));
    expect(text).toContain("ほかの変更があります。読み直してください");
    expect(info).toMatchObject({ reason: "version-mismatch", currentVersion: done.version, baseVersion: b.version });
    expect(await contains(ta)).toBe(true);
    expect(await contains(tb)).toBe(false);
    const tb2 = tag("b2");
    fieldsOf(await raw(clientB, fx.tool, fx.args(fx.mark(b.body, tb2), { overwrite: true })));
    expect(await contains(tb2)).toBe(true);
  });

  it("返りの作業先 (#1799) は、版の欄 (2 つ目の JSON) を壊さずに 1 回だけ出る。断りの欄も読める。印を渡し直しても原本に残らない", async () => {
    const { version, body } = await fx.read(clientA);
    const t = tag("ws");
    const args = fx.args(fx.mark(body, t), { baseVersion: version });
    // 返りの JSON をそのまま渡し直した形 (いちばん外に _workspace がある)
    const withMark = Object.fromEntries(Object.entries(args).map(([k, v]) => [k, v && typeof v === "object" && !Array.isArray(v) ? { _workspace: { name: "x" }, ...v } : v]));
    const done = await raw(clientA, fx.tool, withMark);
    const okTexts = done.content.map((c) => c.text);
    expect(done.isError, okTexts.join("\n")).toBeFalsy();
    expect(fieldsOf(done)._workspace).toMatchObject({ path: WS });
    expect(okTexts.join("\n").match(/_workspace|作業先: /g)).toHaveLength(1);
    const { info } = refusalOf(await raw(clientB, fx.tool, args));
    expect(info).toMatchObject({ reason: "version-mismatch", _workspace: { path: WS } });
    const file = await fs.readFile(await fx.file(), "utf-8");
    expect(file).toContain(t);
    expect(file).not.toContain("_workspace");
  });

  it("AI 2 つ: 同じ版で同時に書くと、1 つだけが書け、もう 1 つは断る", async () => {
    const a = await fx.read(clientA);
    const t1 = tag("p1"); const t2 = tag("p2");
    const [r1, r2] = await Promise.all([
      raw(clientA, fx.tool, fx.args(fx.mark(a.body, t1), { baseVersion: a.version })),
      raw(clientB, fx.tool, fx.args(fx.mark(a.body, t2), { baseVersion: a.version })),
    ]);
    expect([r1, r2].filter((r) => !r.isError)).toHaveLength(1);
    expect([await contains(t1), await contains(t2)].filter(Boolean)).toHaveLength(1);
  });

  it("新しく作るつもり (create: true) は、同じ id があれば断る。作ったときは replaced: false", async () => {
    const a = await fx.read(clientA);
    const t = tag("create");
    if (!REPLACE_TOOLS[fx.tool].create) {
      const r = await raw(clientA, fx.tool, fx.args(fx.mark(a.body, t), { create: true }));
      expect(r.isError).toBe(true);
      expect(r.content[0].text).toMatch(/create は使えません/);
    } else {
      const { text, info } = refusalOf(await raw(clientA, fx.tool, fx.args(fx.mark(a.body, t), { create: true })));
      expect(text).toContain("既にあります");
      expect(info).toMatchObject({ reason: "exists", currentVersion: a.version });
    }
    expect(await contains(t)).toBe(false);
    if (fx.createArgs) {
      const made = fieldsOf(await raw(clientA, fx.tool, fx.createArgs(n)));
      expect(made).toMatchObject({ replaced: false, created: true });
      expect(made.version).toMatch(/^[0-9a-f]{16}$/);
      const again = await raw(clientA, fx.tool, fx.createArgs(n));
      expect(refusalOf(again).info.reason).toBe("exists");
    }
  });

  it.runIf(fx.identity !== undefined)("作成日時と uuid は、渡さなくても消えない", async () => {
    const before = JSON.parse(await fs.readFile(await fx.file(), "utf-8")) as Record<string, Record<string, unknown>>;
    const holder = (o: Record<string, unknown>) => (fx.identity === "meta" ? o.meta as Record<string, unknown> : o);
    const { version, body } = await fx.read(clientA);
    const stripped = fx.mark(structuredClone(body), tag("ident"));
    delete holder(stripped).createdAt; delete holder(stripped).uuid;
    fieldsOf(await raw(clientA, fx.tool, fx.args(stripped, { baseVersion: version })));
    const after = JSON.parse(await fs.readFile(await fx.file(), "utf-8")) as Record<string, unknown>;
    const h = (o: Record<string, unknown>) => (fx.tool === "designer__set_screen_layout" ? o : holder(o));
    for (const k of ["createdAt", "uuid"]) if (typeof h(before)[k] === "string") expect(h(after)[k], k).toBe(h(before)[k]);
  });

  it("人と AI: AI が読んだあとに人が画面で保存すると、AI の古い版の書き込みは断る (人の保存は消えない)", async () => {
    const ai = await fx.read(clientA);
    const th = tag("human");
    if ("session" in fx.human) {
      const resourceId = fx.human.id || (await fx.file()).replace(/^.*[/\\]/, "").replace(/\.json$/, "");
      const gdId = fx.human.session === "generic-definition" ? `${path.basename(path.dirname(await fx.file()))}__${resourceId}` : resourceId;
      const es = wsBridge.editSessionCreate(HUMAN, fx.human.session, gdId, "人") as { editSession: { id: string } };
      wsBridge.editSessionUpdate(HUMAN, es.editSession.id, fx.human.payload(ai.body, th));
      const saved = await wsBridge.editSessionSave(HUMAN, es.editSession.id) as { ok?: boolean };
      expect(saved.ok).not.toBe(false);
      await wsBridge.editSessionDiscard(HUMAN, es.editSession.id).catch(() => undefined);
    } else {
      await fx.human.write(th);
    }
    expect(await contains(th)).toBe(true);
    const t = tag("ai-late");
    const { info } = refusalOf(await raw(clientA, fx.tool, fx.args(fx.mark(ai.body, t), { baseVersion: ai.version })));
    expect(info.reason).toBe("version-mismatch");
    expect(await contains(th)).toBe(true);
    expect(await contains(t)).toBe(false);
  });

  it.runIf("session" in fx.human)("人と AI: 人が編集中のときに AI が書くと、返りに「編集中の人がいます (保存のときに確認が出ます)」が出る", async () => {
    const h = fx.human as { session: DraftResourceType; id: string };
    const resourceId = h.id || (await fx.file()).replace(/^.*[/\\]/, "").replace(/\.json$/, "");
    const gdId = h.session === "generic-definition" ? `${path.basename(path.dirname(await fx.file()))}__${resourceId}` : resourceId;
    const es = wsBridge.editSessionCreate(HUMAN, h.session, gdId, "人") as { editSession: { id: string } };
    try {
      const { version, body } = await fx.read(clientA);
      const done = fieldsOf(await raw(clientA, fx.tool, fx.args(fx.mark(body, tag("while-editing")), { baseVersion: version })));
      expect(done.editing).toBe("編集中の人がいます (保存のときに確認が出ます)");
    } finally {
      await wsBridge.editSessionDiscard(HUMAN, es.editSession.id).catch(() => undefined);
    }
    // 編集中の人がいないときは出ない
    const { version, body } = await fx.read(clientA);
    expect(fieldsOf(await raw(clientA, fx.tool, fx.args(fx.mark(body, tag("no-editor")), { baseVersion: version }))).editing).toBeUndefined();
  });

  it("読む道具が足した _version・_mcpSource をそのまま渡しても、原本には書かない (いちばん外だけ。中の同じ名前の欄はそのまま)", async () => {
    const { version, body } = await fx.read(clientA);
    const t = tag("meta");
    const withMarks = { ...fx.mark(body, t), _version: version, _mcpSource: "file" };
    fieldsOf(await raw(clientA, fx.tool, fx.args(withMarks, { baseVersion: version })));
    const disk = JSON.parse(await fs.readFile(await fx.file(), "utf-8")) as Record<string, unknown>;
    const top = fx.tool === "designer__save_tech_stack" ? disk.techStack as Record<string, unknown>
      : fx.tool === "designer__save_layout_component" ? (disk.components as Array<Record<string, unknown>>).find((c) => c.id === "master-search-panel")! : disk;
    expect(top).not.toHaveProperty("_version");
    expect(top).not.toHaveProperty("_mcpSource");
    expect(await contains(t)).toBe(true);
  });

  it("この書き込みで増えたスキーマ違反・id の重なりの欄が返る (増えていなければ空)", async () => {
    const { version, body } = await fx.read(clientA);
    const done = fieldsOf(await raw(clientA, fx.tool, fx.args(fx.mark(body, tag("issues")), { baseVersion: version })));
    expect(Array.isArray(done.addedSchemaErrors)).toBe(true);
    expect(Array.isArray(done.addedDuplicateIds)).toBe(true);
  });
});

describe("この書き込みで増えた問題を返す (set_screen_layout・save_design も。#1797 C1)", () => {
  it("set_screen_layout: 画面項目の id の重なりと、増えたスキーマ違反を返す。もとからある違反は返さない", async () => {
    const j = parse(await raw(clientA, "designer__get_screen_layout", { screenId: "cart" })) as { version: string; layout: unknown; items: Array<Record<string, unknown>> };
    const items = [...j.items, { ...j.items[0] }, { id: "bad-item", type: 123 }];
    const done = fieldsOf(await raw(clientA, "designer__set_screen_layout", { screenId: "cart", layout: j.layout, items, baseVersion: j.version }));
    expect((done.addedDuplicateIds as Array<{ id: string }>).map((d) => d.id)).toContain(j.items[0].id);
    expect((done.addedSchemaErrors as unknown[]).length).toBeGreaterThan(0);
    expect(String(done.attention)).toMatch(/増えたスキーマ違反|増えた id の重なり/);
    // 直して書くと、増えた問題は無くなる
    const back = parse(await raw(clientA, "designer__get_screen_layout", { screenId: "cart" })) as { version: string };
    const fixed = fieldsOf(await raw(clientA, "designer__set_screen_layout", { screenId: "cart", layout: j.layout, items: j.items, baseVersion: back.version }));
    expect(fixed.addedDuplicateIds).toEqual([]);
    expect(fixed.addedSchemaErrors).toEqual([]);
  });

  it("save_design: 増えたスキーマ違反を返す (保存は妨げない)", async () => {
    const id = await firstFile("views");
    const j = parse(await raw(clientA, "designer__get_design", { kind: "view", id }));
    const done = fieldsOf(await raw(clientA, "designer__save_design", { kind: "view", id, design: { ...withoutMeta(j), notInSchema: true }, baseVersion: j._version }));
    expect((done.addedSchemaErrors as Array<{ message: string }>).length).toBeGreaterThan(0);
    const disk = JSON.parse(await fs.readFile(path.join(DATA, "views", `${id}.json`), "utf-8"));
    expect(disk.notInSchema).toBe(true);
  });
});

describe("引数の id と中身の id が違えば断る", () => {
  it.each([
    ["designer__update_table", async () => ({ tableId: await firstFile("tables"), definition: { id: "other-id", name: "x" }, overwrite: true })],
    ["designer__save_design", async () => ({ kind: "sequence", id: await firstFile("sequences"), design: { id: "other-id" }, overwrite: true })],
    ["designer__save_business_flow", async () => ({ flowId: "order-to-shipment", flow: { id: "other-id", name: "x", lanes: [], steps: [] }, overwrite: true })],
    ["designer__save_report", async () => ({ reportId: "delivery-note", report: { id: "other-id", name: "x", sections: [] }, overwrite: true })],
    ["designer__update_page_layout", async () => ({ pageLayoutId: await firstFile("page-layouts"), definition: { id: "other-id", name: "x" }, overwrite: true })],
    ["designer__save_page_layout", async () => ({ pageLayoutId: await firstFile("page-layouts"), data: { id: "other-id", name: "x" }, overwrite: true })],
    ["designer__update_process_flow", async () => ({ processFlowId: await firstFile("process-flows"), definition: { meta: { id: "other-id" } }, overwrite: true })],
  ] as const)("%s", async (tool, args) => {
    const r = await raw(clientA, tool, await args());
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toMatch(/other-id/);
  });
});

describe("内容を失う道 (調べで見つかった A1・A4・G4。直す前はここで落ちた)", () => {
  it("A1: 読んだあとに変わった設計へ、古い版で書くと、書かない (先の変更が黙って消えない)", async () => {
    const id = await firstFile("tables");
    const file = path.join(DATA, "tables", `${id}.json`);
    const before = await fs.readFile(file, "utf-8");
    const r = await raw(clientB, "designer__update_table", { tableId: id, definition: { ...JSON.parse(before), description: "古い版をもとにした変更" }, baseVersion: "0000000000000000" });
    expect(r.isError).toBe(true);
    expect(await fs.readFile(file, "utf-8")).toBe(before);
  });

  it("A4: update_table に作成日時を渡さなくても、元の作成日時が消えない", async () => {
    const id = await firstFile("tables");
    const file = path.join(DATA, "tables", `${id}.json`);
    const before = JSON.parse(await fs.readFile(file, "utf-8"));
    expect(typeof before.createdAt).toBe("string");
    const { createdAt, ...def } = before; void createdAt;
    await raw(clientA, "designer__update_table", { tableId: id, definition: { ...def, description: "作成日時なし" }, overwrite: true });
    expect(JSON.parse(await fs.readFile(file, "utf-8")).createdAt).toBe(before.createdAt);
  });

  it("G4: 作るつもり (create: true) の save_business_flow は、同じ id の業務フローを空の中身で置き換えない", async () => {
    const file = path.join(DATA, "business-flows", "order-to-shipment.json");
    const before = JSON.parse(await fs.readFile(file, "utf-8"));
    const r = await raw(clientA, "designer__save_business_flow", { flowId: "order-to-shipment", flow: { name: "空", lanes: [], steps: [] }, create: true });
    expect(r.isError).toBe(true);
    expect(JSON.parse(await fs.readFile(file, "utf-8")).steps).toEqual(before.steps);
  });

  it("G4: 作るつもり (create: true) の save_design は、同じ id のビューを置き換えない", async () => {
    const id = await firstFile("views");
    const file = path.join(DATA, "views", `${id}.json`);
    const before = await fs.readFile(file, "utf-8");
    const r = await raw(clientA, "designer__save_design", { kind: "view", id, design: { name: "空のビュー" }, create: true });
    expect(r.isError).toBe(true);
    expect(await fs.readFile(file, "utf-8")).toBe(before);
  });
});

describe("書き込みの中で原本を動かす道 (旧形式の画面の移し替え・壊れたファイルの退避) でも、断らずに書ける", () => {
  it("旧形式 (GrapesJS) の画面に set_screen_layout で書くと、移し替えてから書く (何も書かないのに退避だけ残る、にならない)", async () => {
    const file = path.join(DATA, "screens", "legacy-guard.json");
    await fs.writeFile(file, JSON.stringify({ pages: [{ frames: [] }], styles: [] }, null, 2));
    const j = parse(await raw(clientA, "designer__get_screen_layout", { screenId: "legacy-guard" })) as { version: string };
    const done = fieldsOf(await raw(clientA, "designer__set_screen_layout", { screenId: "legacy-guard", layout: { version: 1, nodes: [{ id: "t", type: "text", props: { text: "移し替えたあと" } }] }, baseVersion: j.version }));
    expect(done.replaced).toBe(true);
    expect(await fs.readFile(file, "utf-8")).toContain("移し替えたあと");
    expect(await fs.stat(path.join(DATA, "screens", "legacy-guard.design.json")).then(() => true)).toBe(true); // 旧形式は退避
  });

  it("壊れた (JSON として読めない) 業務フローに save_business_flow で書くと、退避してから書く", async () => {
    const file = path.join(DATA, "business-flows", "broken-guard.json");
    await fs.writeFile(file, "{ 壊れている");
    const r = refusalOf(await raw(clientA, "designer__save_business_flow", { flowId: "broken-guard", flow: { name: "直す", lanes: [], steps: [] } }));
    const done = fieldsOf(await raw(clientA, "designer__save_business_flow", { flowId: "broken-guard", flow: { name: "直す", lanes: [], steps: [] }, baseVersion: r.info.currentVersion }));
    expect(done.replaced).toBe(true);
    expect(JSON.parse(await fs.readFile(file, "utf-8")).name).toBe("直す");
    expect((await fs.readdir(path.join(DATA, "business-flows"))).some((f) => f.startsWith("broken-guard.json.broken-"))).toBe(true);
  });
});

describe("読む道具は、版を中身より先に読む", () => {
  it("読んでいる間に変わっても、返った版と中身の組で書くと断られる (新しい版 + 古い中身の組を返さない)", async () => {
    const id = await firstFile("tables");
    const file = path.join(DATA, "tables", `${id}.json`);
    // 中身を読む直前に、ほかの書き込みを入れる (版はすでに読まれている)
    const orig = fs.readFile;
    let injected = false;
    const spy = vi.spyOn(fs, "readFile").mockImplementation((async (p: Parameters<typeof orig>[0], ...rest: unknown[]) => {
      const out = await (orig as (...a: unknown[]) => Promise<unknown>)(p, ...rest);
      if (!injected && String(p) === file) {
        injected = true;
        const cur = JSON.parse(String(out));
        await (fs.writeFile as (...a: unknown[]) => Promise<void>)(file, JSON.stringify({ ...cur, description: "読む間の変更" }, null, 2));
      }
      return out;
    }) as typeof fs.readFile);
    let j: Record<string, unknown>;
    try { j = parse(await raw(clientA, "designer__get_table", { tableId: id })); } finally { spy.mockRestore(); }
    expect(injected).toBe(true);
    const r = await raw(clientA, "designer__update_table", { tableId: id, definition: withoutMeta({ ...j, name: "古い中身から" }), baseVersion: j._version });
    if (!r.isError) {
      // 版を先に読んだので、返った中身は版より新しいか同じ。書けたなら「読む間の変更」が中身に入っていて、消えていない
      expect(JSON.parse(await fs.readFile(file, "utf-8")).description).toBe("読む間の変更");
    } else {
      expect(refusalOf(r).info.reason).toBe("version-mismatch");
    }
  });
});
