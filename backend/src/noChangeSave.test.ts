/**
 * 中身が変わっていない保存で、設計のファイルに差分を出さない (#1803)。
 *
 * retail を一時フォルダに複製し、種類ごとに「画面の保存 (WebSocket の窓・編集セッションの保存)」と「MCP の書き込み」で、
 * 開いて何も変えずに保存する。ファイルは 1 バイトも変わらず、ほかのファイルも書き換わらない。中身を変えたときは、
 * 更新日時が進み、書いた道によらず同じ文字列 (欄の並び・書き方) になる。
 *
 * 種類の一覧 (KINDS) は、編集セッションの種類 (DRAFT_RESOURCE_TYPES)・丸ごと置き換えの MCP の道具 (REPLACE_TOOLS)・
 * schemas/v3 の種類のスキーマから機械的に突き合わせる (新しい種類の付け忘れで落ちる)。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import fss from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { snapshotEntityLists, DRAFT_RESOURCE_TYPES, screenEditorDocumentFromScreen, type DraftResourceType } from "@harmony/shared";
import { createMcpServer } from "./mcpServer.js";
import { REPLACE_TOOLS, type ReplaceToolName } from "./mcpReplaceTools.js";
import { connect as wsConnect, disconnect as wsDisconnect, setActivePath } from "./workspaceState.js";
import { wsBridge } from "./wsBridge.js";
import { projectHandlers } from "./wsHandlers/project.js";
import { processFlowHandlers } from "./wsHandlers/processFlow.js";
import { tableHandlers } from "./wsHandlers/table.js";
import { miscHandlers } from "./wsHandlers/misc.js";
import { analysisHandlers } from "./wsHandlers/analysis.js";
import type { RpcContext, RpcHandlerMap } from "./wsHandlers/types.js";
import { formatDesignJson, schemaFileFor } from "./designFileFormat.js";
import { writeTable } from "./projectStorage.js";
import { repairRegistry } from "./workspaceHealth.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WS = path.join(os.tmpdir(), `no-change-save-${process.pid}-${Date.now()}`);
const DATA = path.join(WS, "harmony");
const HUMAN = `no-change-human-${process.pid}`;
const AI = `no-change-ai-${process.pid}`;

type R = { isError?: boolean; content: Array<{ type: string; text: string }> };
type Obj = Record<string, unknown>;
let client: Client;
let closeAll: () => Promise<void>;

// ── 呼び方 ──────────────────────────────────────────────────────────────

/** 画面が送る WebSocket の要求 (wsBridge が振り分けるのと同じ手続きを直に呼ぶ) */
async function ui(handlers: RpcHandlerMap, method: string, params: Obj = {}, root = WS): Promise<unknown> {
  let response: unknown;
  const ctx = {
    params, clientId: HUMAN, root: () => root, wsId: () => root,
    respond: (r: unknown) => { response = r; },
    respondError: (m: string) => { throw new Error(m); },
    bridge: { broadcast: () => {} } as unknown as RpcContext["bridge"],
  } as unknown as RpcContext;
  await handlers[method]!(ctx);
  return response;
}

/** 画面の編集セッションで保存する (開く → 画面が読んだ中身を送る → 保存)。保存のあとは閉じる */
async function uiSession(type: DraftResourceType, id: string, payload: unknown): Promise<void> {
  const es = wsBridge.editSessionCreate(HUMAN, type, id, "人") as { editSession: { id: string } };
  try {
    wsBridge.editSessionUpdate(HUMAN, es.editSession.id, payload);
    const saved = await wsBridge.editSessionSave(HUMAN, es.editSession.id) as { ok?: boolean; conflict?: unknown };
    expect(saved.ok, JSON.stringify(saved.conflict ?? null)).not.toBe(false);
  } finally {
    await wsBridge.editSessionDiscard(HUMAN, es.editSession.id).catch(() => undefined);
  }
}

async function mcp(name: string, args: Obj, c: Client = client): Promise<Obj> {
  const r = await c.callTool({ name, arguments: args }) as R;
  expect(r.isError, `${name}: ${r.content.map((x) => x.text).join("\n")}`).toBeFalsy();
  for (const c of r.content) { try { const j = JSON.parse(c.text); if (j && typeof j === "object") return j as Obj; } catch { /* 文 */ } }
  return {};
}

// ── 画面の保存らしく: 更新日時を進め、欄の並びを逆にしてから送る ──────────────────────

const NOW = () => new Date(Date.now() + 60_000).toISOString();
/** 欄の並びを、どの深さでも逆にした写し (道によって組み立ての順が違うことの代わり) */
function reversed<T>(v: T): T {
  if (Array.isArray(v)) return v.map(reversed) as T;
  if (!v || typeof v !== "object") return v;
  const out: Obj = {};
  for (const k of Object.keys(v as Obj).reverse()) out[k] = reversed((v as Obj)[k]);
  return out as T;
}
/** 画面の保存がするように、更新日時 (いちばん外・meta・一覧の項目) を今にする */
function touched<T>(v: T): T {
  const c = structuredClone(v) as Obj;
  if (typeof c.updatedAt === "string") c.updatedAt = NOW();
  if (c.meta && typeof c.meta === "object" && typeof (c.meta as Obj).updatedAt === "string") (c.meta as Obj).updatedAt = NOW();
  if (c.entities && typeof c.entities === "object") {
    for (const list of Object.values(c.entities as Obj)) if (Array.isArray(list)) for (const e of list) if (e && typeof e === "object" && typeof (e as Obj).updatedAt === "string") (e as Obj).updatedAt = NOW();
  }
  return reversed(c) as T;
}
const stripMeta = (o: Obj): Obj => { const { _version, _mcpSource, ...rest } = o; void _version; void _mcpSource; return rest; };

// ── ワークスペースのファイルの写真 ──────────────────────────────────────────────

/** 作業用のフォルダ (版の控え・編集セッション など。自分の .gitignore を持つ) は、設計のファイルでないので除く */
const WORK_DIRS = new Set([".harmony-backups", ".harmony-journal", ".harmony-progress", ".harmony-ops", ".edit-sessions", ".edit-sessions-history"]);
async function snapshot(root = WS): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const walk = async (dir: string): Promise<void> => {
    for (const e of await fs.readdir(dir, { withFileTypes: true })) {
      if (WORK_DIRS.has(e.name)) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) await walk(abs);
      else {
        const rel = path.relative(root, abs).split(path.sep).join("/");
        const buf = await fs.readFile(abs);
        out.set(rel, crypto.createHash("sha256").update(buf).digest("hex"));
        if (process.env.NO_CHANGE_DEBUG) out.set(`text:${rel}`, buf.toString("utf-8"));
      }
    }
  };
  await walk(root);
  return out;
}
function changed(a: Map<string, string>, b: Map<string, string>): string[] {
  const keys = new Set([...a.keys(), ...b.keys()]);
  const out = [...keys].filter((k) => a.get(k) !== b.get(k)).sort();
  if (process.env.NO_CHANGE_DEBUG) for (const k of out) { const x = (a.get(`text:${k}`) ?? "").split("\n"); const y = (b.get(`text:${k}`) ?? "").split("\n"); const ids = y.map((l, i) => (l !== x[i] ? i : -1)).filter((i) => i >= 0); for (const idx of ids.slice(1, 3)) console.log(k, y.slice(Math.max(0, idx - 10), idx + 2).join("\n")); }
  return out.filter((k) => !k.startsWith("text:"));
}
const read = async (rel: string) => fs.readFile(path.join(WS, rel), "utf-8");
const readJson = async (rel: string) => JSON.parse(await read(rel)) as Obj;
/** 更新日時 (いちばん外・meta) を伏せた文字列 (道ごとに時刻が違うので、比べるときに伏せる) */
const maskTimes = (text: string) => text.replace(/("updatedAt": )"[^"]*"/g, '$1"*"');

// ── 種類の一覧 ────────────────────────────────────────────────────────────

interface Kind {
  label: string;
  /** ワークスペースからの道 */
  file: string;
  /** この種類を編集する編集セッションの種類 */
  drafts: DraftResourceType[];
  /** 丸ごと置き換えの MCP の道具 (使う道具) */
  replaceTools: ReplaceToolName[];
  /** 開いて何も変えずに、画面から保存する (道が複数あれば、すべて) */
  uiSave: Array<() => Promise<void>>;
  /** 読んで何も変えずに、MCP で書く (MCP で書けない種類は空) */
  mcpSave: Array<() => Promise<void>>;
  /** 中身を変える (同じ変更を、画面と MCP の両方で。MCP が無ければ画面だけ) */
  change: { ui: (tag: string) => Promise<void>; mcp?: (tag: string) => Promise<void> };
  /** 開くだけ (画面の読み込みと MCP の読み取り) */
  open: () => Promise<void>;
  /** 中身を変えても更新日時を進めないファイル (画面フローの配置: 作った時刻のまま。#1827) */
  keepsUpdatedAt?: true;
}

/** 1 件のファイルの種類 (編集セッション + WebSocket の読み込み + MCP の get / 置き換え) */
function entityKind(o: {
  label: string; dir: string; id: string; draft: DraftResourceType; load: [RpcHandlerMap, string, Obj];
  mcpRead: [string, Obj]; mcpWrite: (body: Obj, version: string) => [string, Obj]; tool: ReplaceToolName;
  mark: (b: Obj, tag: string) => Obj; sessionId?: string;
}): Kind {
  const loadUi = async () => (await ui(...o.load)) as Obj;
  const mcpBody = async () => { const j = await mcp(...o.mcpRead); return { version: String(j._version ?? j.version), body: stripMeta(((j.flow ?? j.report) as Obj | undefined) ?? j) }; };
  return {
    label: o.label, file: `harmony/${o.dir}/${o.id}.json`, drafts: [o.draft], replaceTools: [o.tool],
    uiSave: [async () => uiSession(o.draft, o.sessionId ?? o.id, touched(await loadUi()))],
    mcpSave: [async () => { const { version, body } = await mcpBody(); await mcp(...o.mcpWrite(touched(body), version)); }],
    change: {
      ui: async (tag) => uiSession(o.draft, o.sessionId ?? o.id, touched(o.mark(await loadUi(), tag))),
      mcp: async (tag) => { const { version, body } = await mcpBody(); await mcp(...o.mcpWrite(o.mark(body, tag), version)); },
    },
    open: async () => { await loadUi(); await mcpBody(); },
  };
}
const desc = (b: Obj, tag: string): Obj => ({ ...b, description: tag });
const metaDesc = (b: Obj, tag: string): Obj => ({ ...b, meta: { ...(b.meta as Obj), description: tag } });

/** 同梱の retail の、そのフォルダの最初の設計の ID (一時フォルダへの複製と同じ中身) */
const SAMPLE = path.join(REPO, "examples", "retail", "harmony");
const firstId = (dir: string) => fss.readdirSync(path.join(SAMPLE, dir)).filter((f) => f.endsWith(".json")).sort()[0].replace(/\.json$/, "");
const GD_KIND = "domain-type";
const GD_NAME = firstId(`generic-definitions/${GD_KIND}`);

const KINDS: Kind[] = [
  // 画面: 画面の設計 (項目と配置) は編集セッション、名前などは画面の窓。MCP は配置の置き換えと、名前などの更新
  (() => {
    const id = "cart";
    const load = async () => (await ui(projectHandlers, "loadScreenEntity", { screenId: id })) as Obj;
    const node = (tag: string) => ({ id: "n-mark", type: "text", props: { text: tag } });
    // 印の部品は 1 つだけ (何度変えても、最後の印だけが残る)
    const withNode = (layout: unknown, tag: string) => ({ version: 1, nodes: [...(((layout as { nodes?: Array<{ id?: string }> } | null)?.nodes) ?? []).filter((n) => n.id !== "n-mark"), node(tag)] });
    return {
      label: "画面", file: `harmony/screens/${id}.json`, drafts: ["screen-item"], replaceTools: ["designer__set_screen_layout"],
      uiSave: [
        async () => uiSession("screen-item", id, touched(screenEditorDocumentFromScreen(await load()))),
        async () => { await ui(projectHandlers, "saveScreenEntity", { screenId: id, data: touched(await load()) }); },
      ],
      mcpSave: [
        async () => { const j = await mcp("designer__get_screen_layout", { screenId: id }); await mcp("designer__set_screen_layout", { screenId: id, layout: reversed(j.layout), items: reversed(j.items), baseVersion: j.version }); },
        async () => { const s = await load(); await mcp("designer__update_screen", { screenId: id, name: s.name, description: s.description }); },
      ],
      change: {
        ui: async (tag) => { const doc = screenEditorDocumentFromScreen(await load()) as unknown as Obj; await uiSession("screen-item", id, touched({ ...doc, layout: withNode(doc.layout, tag) })); },
        mcp: async (tag) => { const j = await mcp("designer__get_screen_layout", { screenId: id }); await mcp("designer__set_screen_layout", { screenId: id, layout: withNode(j.layout, tag), items: j.items, baseVersion: j.version }); },
      },
      open: async () => { await load(); await ui(projectHandlers, "loadAllScreenEntities"); await mcp("designer__get_screen_layout", { screenId: id }); },
    } satisfies Kind;
  })(),
  entityKind({ label: "処理フロー", dir: "process-flows", id: "cart-add", draft: "process-flow", load: [processFlowHandlers, "loadProcessFlow", { processFlowId: "cart-add" }],
    mcpRead: ["designer__get_process_flow", { processFlowId: "cart-add" }], mcpWrite: (b, v) => ["designer__update_process_flow", { processFlowId: "cart-add", definition: b, baseVersion: v }], tool: "designer__update_process_flow", mark: metaDesc }),
  entityKind({ label: "テーブル", dir: "tables", id: "cart", draft: "table", load: [tableHandlers, "loadTable", { tableId: "cart" }],
    mcpRead: ["designer__get_table", { tableId: "cart" }], mcpWrite: (b, v) => ["designer__update_table", { tableId: "cart", definition: b, baseVersion: v }], tool: "designer__update_table", mark: desc }),
  ...([["ビュー", "views", "view", "loadView", "viewId", "view"], ["ビュー定義", "view-definitions", "view-definition", "loadViewDefinition", "viewDefinitionId", "viewDefinition"], ["シーケンス", "sequences", "sequence", "loadSequence", "sequenceId", "sequence"]] as const)
    .map(([label, dir, draft, method, idKey, kind]) => {
      const id = firstId(dir);
      return entityKind({ label, dir, id, draft, load: [processFlowHandlers, method, { [idKey]: id }],
        mcpRead: ["designer__get_design", { kind, id }], mcpWrite: (b, v) => ["designer__save_design", { kind, id, design: b, baseVersion: v }], tool: "designer__save_design", mark: desc });
    }),
  entityKind({ label: "業務フロー", dir: "business-flows", id: "order-to-shipment", draft: "business-flow", load: [projectHandlers, "loadBusinessFlow", { flowId: "order-to-shipment" }],
    mcpRead: ["designer__get_business_flow", { flowId: "order-to-shipment" }], mcpWrite: (b, v) => ["designer__save_business_flow", { flowId: "order-to-shipment", flow: b, baseVersion: v }], tool: "designer__save_business_flow", mark: desc }),
  entityKind({ label: "帳票", dir: "reports", id: "delivery-note", draft: "report", load: [projectHandlers, "loadReport", { reportId: "delivery-note" }],
    mcpRead: ["designer__get_report", { reportId: "delivery-note" }], mcpWrite: (b, v) => ["designer__save_report", { reportId: "delivery-note", report: b, baseVersion: v }], tool: "designer__save_report", mark: desc }),
  (() => {
    const k = entityKind({ label: "ページレイアウト", dir: "page-layouts", id: "main-layout", draft: "page-layout", load: [processFlowHandlers, "loadPageLayout", { pageLayoutId: "main-layout" }],
      mcpRead: ["designer__get_page_layout", { pageLayoutId: "main-layout" }], mcpWrite: (b, v) => ["designer__update_page_layout", { pageLayoutId: "main-layout", definition: b, baseVersion: v }], tool: "designer__update_page_layout", mark: desc });
    k.replaceTools.push("designer__save_page_layout");
    k.mcpSave.push(async () => { const j = await mcp("designer__get_page_layout", { pageLayoutId: "main-layout" }); await mcp("designer__save_page_layout", { pageLayoutId: "main-layout", data: touched(stripMeta(j)), baseVersion: j._version }); });
    k.uiSave.push(async () => { await ui(processFlowHandlers, "savePageLayout", { pageLayoutId: "main-layout", data: touched(await ui(processFlowHandlers, "loadPageLayout", { pageLayoutId: "main-layout" })) }); });
    return k;
  })(),
  (() => {
    const load = async () => (await ui(processFlowHandlers, "loadGenericDefinition", { kind: GD_KIND, name: GD_NAME })) as Obj;
    const mcpBody = async () => { const j = await mcp("designer__get_design", { kind: "genericDefinition", definitionKind: GD_KIND, name: GD_NAME }); return { version: String(j._version), body: stripMeta(j) }; };
    return {
      label: "汎用定義", file: `harmony/generic-definitions/${GD_KIND}/${GD_NAME}.json`, drafts: ["generic-definition"], replaceTools: ["designer__save_design"],
      uiSave: [
        async () => uiSession("generic-definition", `${GD_KIND}__${GD_NAME}`, touched(await load())),
        async () => { await ui(processFlowHandlers, "saveGenericDefinition", { kind: GD_KIND, name: GD_NAME, data: touched(await load()) }); },
      ],
      mcpSave: [async () => { const { version, body } = await mcpBody(); await mcp("designer__save_design", { kind: "genericDefinition", definitionKind: GD_KIND, name: GD_NAME, design: touched(body), baseVersion: version }); }],
      change: {
        ui: async (tag) => uiSession("generic-definition", `${GD_KIND}__${GD_NAME}`, touched(desc(await load(), tag))),
        mcp: async (tag) => { const { version, body } = await mcpBody(); await mcp("designer__save_design", { kind: "genericDefinition", definitionKind: GD_KIND, name: GD_NAME, design: desc(body, tag), baseVersion: version }); },
      },
      open: async () => { await load(); await mcpBody(); },
    } satisfies Kind;
  })(),
  (() => {
    const load = async () => (await ui(miscHandlers, "loadConventions")) as Obj;
    const mark = (c: Obj, tag: string) => ({ ...c, msg: { ...(c.msg as Obj), noChangeTag: { template: tag } } });
    return {
      label: "規約", file: "harmony/conventions/catalog.json", drafts: ["convention"], replaceTools: ["designer__save_conventions"],
      uiSave: [async () => { await ui(miscHandlers, "saveConventions", { catalog: touched(await load()) }); }],
      mcpSave: [
        async () => { const j = await mcp("designer__get_conventions", { full: true }); await mcp("designer__save_conventions", { conventions: touched(stripMeta(j)), baseVersion: j._version }); },
        async () => { const c = await load(); const [key, entry] = Object.entries(c.msg as Obj)[0]; await mcp("designer__update_convention_entries", { entries: [{ category: "msg", key, value: entry }] }); },
      ],
      change: {
        ui: async (tag) => { await ui(miscHandlers, "saveConventions", { catalog: touched(mark(await load(), tag)) }); },
        mcp: async (tag) => { const j = await mcp("designer__get_conventions", { full: true }); await mcp("designer__save_conventions", { conventions: mark(stripMeta(j), tag), baseVersion: j._version }); },
      },
      open: async () => { await load(); await mcp("designer__get_conventions", { full: true }); },
    } satisfies Kind;
  })(),
  (() => {
    // 拡張 (画面の拡張の管理は、種類ごとのファイルを書く)。MCP は 1 件ずつの追加・削除だけで、変えない書き込みは無い
    const load = async () => (await ui(miscHandlers, "getExtensions")) as Obj;
    return {
      label: "拡張", file: "harmony/extensions/field-types.json", drafts: ["extension"], replaceTools: [],
      uiSave: [async () => { await ui(miscHandlers, "saveExtensionPackage", { type: "fieldTypes", content: touched((await load()).fieldTypes) }); }],
      mcpSave: [],
      change: { ui: async (tag) => { const c = (await load()).fieldTypes as Obj; await ui(miscHandlers, "saveExtensionPackage", { type: "fieldTypes", content: touched({ ...c, fieldTypes: [...(c.fieldTypes as unknown[]), { kind: `t${tag.replace(/[^a-z0-9]/gi, "").slice(-12)}`, label: tag }] }) }); } },
      open: async () => { await load(); await mcp("designer__get_project_context", {}); },
    } satisfies Kind;
  })(),
  (() => {
    const load = async () => (await ui(projectHandlers, "loadProject")) as Obj;
    return {
      label: "技術スタック", file: "harmony.json", drafts: [], replaceTools: ["designer__save_tech_stack"],
      uiSave: [async () => { await ui(projectHandlers, "saveProject", { project: touched(await load()) }); }],
      mcpSave: [async () => { const j = await mcp("designer__get_tech_stack", {}); await mcp("designer__save_tech_stack", { techStack: touched(stripMeta(j)), baseVersion: j._version }); }],
      change: {
        ui: async (tag) => { const p = await load(); await ui(projectHandlers, "saveProject", { project: touched({ ...p, techStack: { ...(p.techStack as Obj), notes: tag } }) }); },
        mcp: async (tag) => { const j = await mcp("designer__get_tech_stack", {}); await mcp("designer__save_tech_stack", { techStack: { ...stripMeta(j), notes: tag }, baseVersion: j._version }); },
      },
      open: async () => { await load(); await mcp("designer__get_tech_stack", {}); },
    } satisfies Kind;
  })(),
  (() => {
    const id = "master-search-panel";
    const load = async () => ((await ui(projectHandlers, "loadLayoutComponents")) as { components: Obj[] }).components.find((c) => c.id === id)!;
    const mcpBody = async () => { const j = await mcp("designer__list_layout_components", {}) as { components: Obj[]; versions: Record<string, string> }; const { usages, ...comp } = j.components.find((c) => c.id === id)!; void usages; return { version: j.versions[id], body: comp }; };
    return {
      label: "独自部品", file: "harmony/layout-components.json", drafts: [], replaceTools: ["designer__save_layout_component"],
      uiSave: [async () => { await ui(projectHandlers, "saveLayoutComponent", { component: touched(await load()) }); }],
      mcpSave: [async () => { const { version, body } = await mcpBody(); await mcp("designer__save_layout_component", { component: touched(body), baseVersion: version }); }],
      change: {
        ui: async (tag) => { await ui(projectHandlers, "saveLayoutComponent", { component: touched(desc(await load(), tag)) }); },
        mcp: async (tag) => { const { version, body } = await mcpBody(); await mcp("designer__save_layout_component", { component: desc(body, tag), baseVersion: version }); },
      },
      open: async () => { await load(); await mcpBody(); },
    } satisfies Kind;
  })(),
  (() => {
    // 画面フロー: 画面の位置 (screen-flow-positions.json) と、遷移 (harmony.json)。MCP の遷移の道具は足す・消すだけ
    const load = async () => (await ui(tableHandlers, "loadScreenFlowPositions")) as Obj;
    return {
      label: "画面フロー", file: "harmony/screen-flow-positions.json", drafts: ["flow"], replaceTools: [], keepsUpdatedAt: true,
      uiSave: [
        async () => { await ui(tableHandlers, "saveScreenFlowPositions", { data: touched(await load()) }); },
        async () => { await ui(projectHandlers, "saveProject", { project: touched(await ui(projectHandlers, "loadProject")) }); },
      ],
      mcpSave: [],
      change: { ui: async (tag) => { const p = await load(); const pos = p.positions as Record<string, Obj>; const first = Object.keys(pos)[0]; await ui(tableHandlers, "saveScreenFlowPositions", { data: touched({ ...p, positions: { ...pos, [first]: { ...pos[first], x: 1000 + tag.length } } }) }); } },
      open: async () => { await load(); await ui(projectHandlers, "loadProject"); await mcp("designer__list_screens", {}); },
    } satisfies Kind;
  })(),
  (() => {
    const load = async () => (await ui(tableHandlers, "loadErLayout")) as Obj;
    return {
      label: "ER 図の配置", file: "harmony/er-layout.json", drafts: ["er-layout"], replaceTools: ["designer__save_er_layout"],
      uiSave: [async () => { await ui(tableHandlers, "saveErLayout", { data: touched(await load()) }); }],
      // MCP の ER 図の配置の保存 (#1804)
      mcpSave: [async () => { const j = await mcp("designer__get_er_layout", {}); await mcp("designer__save_er_layout", { layout: touched(stripMeta(j)), baseVersion: j._version }); }],
      change: { ui: async (tag) => { const p = await load(); await ui(tableHandlers, "saveErLayout", { data: touched({ ...p, positions: { ...(p.positions as Obj), cart: { x: tag.length, y: 1 } } }) }); } },
      open: async () => { await load(); },
    } satisfies Kind;
  })(),
  (() => {
    const load = async () => (await ui(projectHandlers, "loadProject")) as Obj;
    return {
      label: "harmony.json", file: "harmony.json", drafts: [], replaceTools: [],
      uiSave: [async () => { await ui(projectHandlers, "saveProject", { project: touched(await load()) }); }],
      mcpSave: [async () => { await mcp("designer__repair_registry", { apply: true }); }],
      change: {
        ui: async (tag) => { const p = await load(); await ui(projectHandlers, "saveProject", { project: touched({ ...p, meta: { ...(p.meta as Obj), description: tag } }) }); },
      },
      open: async () => { await load(); await mcp("designer__get_project_context", {}); await mcp("designer__list_tables", {}); },
    } satisfies Kind;
  })(),
];

beforeAll(async () => {
  await fs.mkdir(WS, { recursive: true });
  await fs.copyFile(path.join(REPO, "examples/retail/harmony.json"), path.join(WS, "harmony.json"));
  await fs.cp(path.join(REPO, "examples/retail/harmony"), DATA, { recursive: true });
  // retail に無いファイル (拡張の種類ごとのファイル・ER 図の配置) は、手で書いた形 (字下げ 4・欄の並びがスキーマと違う) で置く
  await fs.writeFile(path.join(DATA, "extensions", "field-types.json"), JSON.stringify({ fieldTypes: [{ label: "郵便番号", kind: "postalCode" }], namespace: "retail" }, null, 4));
  await fs.writeFile(path.join(DATA, "er-layout.json"), JSON.stringify({ positions: { cart: { y: 10, x: 20 } } }, null, 4));
  wsConnect(HUMAN);
  setActivePath(HUMAN, WS);
  // retail の一覧の要約には、ファイルと食い違うもの (列の数) がある。直すのは明示の操作なので、先に直しておく (変えない保存の比べの元)
  await repairRegistry(WS, true);
  // 一覧の要約がファイルと食い違うワークスペースは、最初の harmony.json の書き込みで 1 回だけ直る (#1803 の決まり)。比べの元をそろえておく
  const { readProject, writeProject } = await import("./projectStorage.js");
  await writeProject(await readProject(WS), WS);
  wsConnect(AI);
  setActivePath(AI, WS);
  const server = createMcpServer(AI);
  client = new Client({ name: AI, version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  closeAll = async () => { await client.close(); await server.close(); wsDisconnect(AI); wsDisconnect(HUMAN); };
});
afterAll(async () => {
  await closeAll?.();
  await fs.rm(WS, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("種類の一覧を、機械的に突き合わせる (新しい種類の付け忘れで落ちる)", () => {
  it("編集セッションの種類は、どれも下の一覧のどれかが受け持つ (screen-item は画面)", () => {
    const covered = new Set(KINDS.flatMap((k) => k.drafts));
    expect(DRAFT_RESOURCE_TYPES.filter((t) => !covered.has(t)), "noChangeSave.test.ts の KINDS に、その種類の保存を足してください").toEqual([]);
  });
  it("丸ごと置き換えの MCP の道具は、どれも下の一覧のどれかが使う", () => {
    const used = new Set(KINDS.flatMap((k) => k.replaceTools));
    expect(Object.keys(REPLACE_TOOLS).filter((t) => !used.has(t as ReplaceToolName))).toEqual([]);
  });
  it("schemas/v3 の種類のスキーマ (1 つのファイルの形) は、どれも下の一覧のどれかのファイルの形", async () => {
    // ファイルの形でないスキーマ (部品として参照されるだけ・外の仕組みの形)
    const NOT_A_FILE = new Set(["common.v3.schema.json", "screen-item.v3.schema.json", "custom-block.v3.schema.json", "extensions.v3.schema.json", "generic-definition.v3.schema.json", "external-catalogs.v3.schema.json"]);
    const files = (await fs.readdir(path.join(REPO, "schemas", "v3"))).filter((f) => f.endsWith(".schema.json") && !NOT_A_FILE.has(f));
    const mapped = new Set<string>();
    for (const k of KINDS) {
      const abs = path.join(WS, k.file);
      const s = schemaFileFor(abs, JSON.parse(await fs.readFile(abs, "utf-8")));
      if (s) mapped.add(path.basename(s));
    }
    // 独自部品の 1 件 1 ファイルの形 (#1801) は、別のワークスペースで確かめる (下の describe。両方の形を 1 つのワークスペースに置くと保存を断るため)
    for (const rel of [SPLIT_FILE, CONV_FILE, TRANSITION_FILE, POSITION_FILE, ER_POSITION_FILE, EXT_FILE]) {
      const splitAbs = path.join(SPLIT_WS, rel);
      const sp = schemaFileFor(splitAbs, JSON.parse(await fs.readFile(splitAbs, "utf-8")));
      if (sp) mapped.add(path.basename(sp));
    }
    expect(files.filter((f) => !mapped.has(f)), "noChangeSave.test.ts の KINDS に、その種類を足してください").toEqual([]);
  });
});

/**
 * 一覧 (harmony.json) の要約を、設計のファイルにそろえる (一覧を書けば、ファイルから作る欄はファイルの値になる)。
 * 一覧を直さない道 (MCP の画面の配置など) で前の試しが設計を変えたあとでも、「食い違いの無い状態」から変えない保存を確かめる
 */
async function listInSync(): Promise<void> {
  const { readProject, writeProject } = await import("./projectStorage.js");
  await writeProject(await readProject(WS), WS);
}

describe.each(KINDS.map((k) => [k.label, k] as const))("%s", (_label, k) => {
  it("開くだけでは、どのファイルも書き換えない (画面の読み込み・MCP の読み取り)", async () => {
    const before = await snapshot();
    await k.open();
    expect(changed(before, await snapshot())).toEqual([]);
  });

  it("開いて何も変えずに画面から保存しても、どのファイルも 1 バイトも変わらない (更新日時を進め・欄の並びを変えて送っても)", async () => {
    await listInSync();
    for (const save of k.uiSave) {
      const before = await snapshot();
      await save();
      expect(changed(before, await snapshot())).toEqual([]);
    }
  });

  it.runIf(k.mcpSave.length > 0)("読んで何も変えずに MCP で書いても、どのファイルも 1 バイトも変わらない", async () => {
    await listInSync();
    for (const save of k.mcpSave) {
      const before = await snapshot();
      await save();
      expect(changed(before, await snapshot())).toEqual([]);
    }
  });

  it(k.keepsUpdatedAt ? "中身を変えたときは、そのファイルだけが変わり (harmony.json は一覧の要約だけ)、書き方と欄の並びがそろい、更新日時は作った時刻のまま" : "中身を変えたときは、そのファイルだけが変わり (harmony.json は一覧の要約だけ)、書き方と欄の並びがそろい、更新日時が進む", async () => {
    const before = await snapshot();
    const prev = await readJson(k.file);
    const prevHarmony = await readJson("harmony.json");
    await k.change.ui(`ui-${Date.now()}`);
    const after = await snapshot();
    const diff = changed(before, after);
    expect(diff).toContain(k.file);
    expect(diff.filter((f) => f !== k.file && f !== "harmony.json"), "関係の無いファイルが書き換わった").toEqual([]);
    if (k.file !== "harmony.json" && diff.includes("harmony.json")) {
      // 一覧の要約 (変えた設計の項目) と meta.updatedAt のほかは、変わらない
      const id = path.basename(k.file, ".json");
      const strip = (p: Obj) => { const c = structuredClone(p) as Obj; delete (c.meta as Obj).updatedAt; for (const [key, l] of Object.entries(c.entities as Obj)) if (Array.isArray(l)) (c.entities as Obj)[key] = l.filter((e) => (e as Obj).id !== id); return c; };
      expect(strip(await readJson("harmony.json"))).toEqual(strip(prevHarmony));
    }
    const text = await read(k.file);
    expect(text, "書き方と欄の並びが、書き込みの共通の形").toBe(formatDesignJson(path.join(WS, k.file), JSON.parse(text)));
    const next = JSON.parse(text) as Obj;
    const at = (o: Obj) => (typeof o.updatedAt === "string" ? o.updatedAt : (o.meta as Obj | undefined)?.updatedAt);
    if (typeof at(prev) === "string" && k.keepsUpdatedAt) expect(at(next), "更新日時は作った時刻のまま (箱を動かした 2 つの枝が、この 1 行でぶつからない)").toBe(at(prev));
    else if (typeof at(prev) === "string") expect(String(at(next)) > String(at(prev)), "更新日時が進む").toBe(true);
  });

  it.runIf(k.change.mcp !== undefined)("同じ変更を画面と MCP で書くと、ファイルは同じ文字列になる (時刻のほか)", async () => {
    const tag = `same-${k.label.length}-${Date.now()}`;
    await k.change.ui(tag);
    const viaUi = await read(k.file);
    // いったん別の中身にしてから、MCP で同じ変更を書く
    await k.change.ui(`other-${Date.now()}`);
    await k.change.mcp!(tag);
    const viaMcp = await read(k.file);
    expect(maskTimes(viaMcp)).toBe(maskTimes(viaUi));
  });
});

describe("古いファイル (並び・書き方が違う) は、開いただけ・変えずに保存しただけでは書き換えず、中身を直したときにだけそろう", () => {
  it("テーブル: 字下げ 4・欄の並びが逆のファイルを、変えずに保存しても 1 バイトも変わらず、直すとそろう", async () => {
    const rel = "harmony/tables/cart-item.json";
    const odd = JSON.stringify(reversed(await readJson(rel)), null, 4);
    await fs.writeFile(path.join(WS, rel), odd);
    const loaded = (await ui(tableHandlers, "loadTable", { tableId: "cart-item" })) as Obj;
    await uiSession("table", "cart-item", touched(loaded));
    expect(await read(rel)).toBe(odd);
    await uiSession("table", "cart-item", touched({ ...loaded, description: "直した" }));
    const text = await read(rel);
    expect(text).not.toBe(odd);
    expect(text).toBe(formatDesignJson(path.join(WS, rel), JSON.parse(text)));
    expect(text.startsWith('{\n  "$schema"')).toBe(true);
    expect(text.endsWith("}\n")).toBe(true);
  });
});

describe("ほかの道 (改名・復元・取り込みの書き込み) も、同じ書き方と欄の並びで書く", () => {
  it("改名: 改名した設計と、参照を書き換えたファイルは、共通の形", async () => {
    const before = await snapshot();
    await mcp("designer__rename_entity", { entityType: "table", oldId: "order-item", newId: "order-line", apply: true });
    expect(await fs.stat(path.join(DATA, "tables", "order-line.json"))).toBeTruthy();
    const after = await snapshot();
    for (const rel of changed(before, after).filter((f) => f.endsWith(".json") && after.has(f))) {
      const text = await read(rel);
      expect(text, rel).toBe(formatDesignJson(path.join(WS, rel), JSON.parse(text)));
    }
  });

  it("復元 (保存前の版から戻す) は、共通の形で書き、元と同じ中身なら書かない", async () => {
    const rel = "harmony/tables/customer-master.json";
    const t = (await ui(tableHandlers, "loadTable", { tableId: "customer-master" })) as Obj;
    await uiSession("table", "customer-master", touched({ ...t, description: "版を作る" }));
    const v = await mcp("designer__list_versions", { resourceType: "table", id: "customer-master" }) as { versions: Array<{ id: string }> };
    expect(v.versions.length).toBeGreaterThan(0);
    await mcp("designer__restore_version", { resourceType: "table", id: "customer-master", versionId: v.versions[0].id, overwrite: true });
    const text = await read(rel);
    expect(text).toBe(formatDesignJson(path.join(WS, rel), JSON.parse(text)));
  });

  it("保存の関数に、欄の並びが違う同じ中身を渡しても、同じ文字列になる", async () => {
    const rel = "harmony/tables/product-master.json";
    const data = await readJson(rel);
    await writeTable("product-master", { ...reversed(data), description: "並び 1" }, WS);
    const a = await read(rel);
    await writeTable("product-master", { ...data, description: "並び 2" }, WS);
    await writeTable("product-master", { ...data, description: "並び 1" }, WS);
    expect(maskTimes(await read(rel))).toBe(maskTimes(a));
  });
});

describe("中身が変わらず書かなかった保存のあとも、ほかの人の変更の検出・上書きの確認は今までどおり効く", () => {
  it("業務フロー: 変えない保存の返りの更新日時はファイルと同じで、それを渡す次の保存は通り、古い更新日時の保存は断る", async () => {
    const flow = (await ui(projectHandlers, "loadBusinessFlow", { flowId: "order-to-shipment" })) as Obj;
    const fileAt = (await readJson("harmony/business-flows/order-to-shipment.json")).updatedAt;
    const saved = (await ui(projectHandlers, "saveBusinessFlow", { flowId: "order-to-shipment", data: flow, expectedUpdatedAt: flow.updatedAt })) as Obj;
    expect(saved.updatedAt).toBe(fileAt);
    const saved2 = (await ui(projectHandlers, "saveBusinessFlow", { flowId: "order-to-shipment", data: { ...saved, description: "続けて直す" }, expectedUpdatedAt: saved.updatedAt })) as Obj;
    expect(saved2.updatedAt).not.toBe(fileAt);
    await expect(ui(projectHandlers, "saveBusinessFlow", { flowId: "order-to-shipment", data: { ...flow, description: "古い" }, expectedUpdatedAt: flow.updatedAt })).rejects.toThrow(/他で更新/);
  });

  it("編集セッション: 変えない保存のあと、外 (AI) が書いたら、人の次の保存は確認になる", async () => {
    const t = (await ui(tableHandlers, "loadTable", { tableId: "order" })) as Obj;
    const es = wsBridge.editSessionCreate(HUMAN, "table", "order", "人") as { editSession: { id: string } };
    try {
      wsBridge.editSessionUpdate(HUMAN, es.editSession.id, t);
      expect(((await wsBridge.editSessionSave(HUMAN, es.editSession.id)) as { ok?: boolean }).ok).not.toBe(false);
      const j = await mcp("designer__get_table", { tableId: "order" });
      await mcp("designer__update_table", { tableId: "order", definition: { ...stripMeta(j), description: "AI が直した" }, baseVersion: j._version });
      wsBridge.editSessionUpdate(HUMAN, es.editSession.id, { ...t, description: "人が直した" });
      const r = (await wsBridge.editSessionSave(HUMAN, es.editSession.id)) as { ok?: boolean; conflict?: { other?: { kind?: string } } };
      expect(r.ok).toBe(false);
      expect(r.conflict?.other?.kind).toBe("external");
      expect((await readJson("harmony/tables/order.json")).description).toBe("AI が直した");
    } finally {
      await wsBridge.editSessionDiscard(HUMAN, es.editSession.id).catch(() => undefined);
    }
  });
});

describe("一覧の要約が古いまま (外の道具がファイルを直した・git で取り込んだ) でも、一覧の画面と AI にはファイルの値を出し、読み出しでは harmony.json を書かない", () => {
  it("テーブルのファイルを外で直すと、画面の一覧と MCP の一覧はファイルの列の数・更新日時を出す。次の harmony.json の書き込みで 1 回だけ直り、そのあとの変えない保存では変わらない", async () => {
    const rel = "harmony/tables/store-master.json";
    const t = await readJson(rel);
    const at = "2027-01-02T03:04:05.000Z";
    // 外の道具の書き込み (Harmony を通らない)
    await fs.writeFile(path.join(WS, rel), JSON.stringify({ ...t, updatedAt: at, columns: [...(t.columns as unknown[]), { id: "ext-col", physicalName: "ext_col", name: "外", dataType: "VARCHAR", length: 10 }] }, null, 2));
    const before = await read("harmony.json");
    const entryOf = (p: Obj) => ((p.entities as Obj).tables as Obj[]).find((e) => e.id === "store-master")!;
    expect(entryOf(JSON.parse(before)).updatedAt).not.toBe(at);
    const loaded = (await ui(projectHandlers, "loadProject")) as Obj;
    expect(entryOf(loaded)).toMatchObject({ updatedAt: at, columnCount: (t.columns as unknown[]).length + 1 });
    const listed = await client.callTool({ name: "designer__list_tables", arguments: {} }) as R;
    expect(listed.content.map((c) => c.text).join("\n")).toContain(`カラム:${(t.columns as unknown[]).length + 1}`);
    expect(await read("harmony.json")).toBe(before); // 読み出しでは書かない
    await ui(projectHandlers, "saveProject", { project: JSON.parse(before) }); // 古い一覧のまま保存しても、ファイルの値になる
    expect(entryOf(await readJson("harmony.json"))).toMatchObject({ updatedAt: at, columnCount: (t.columns as unknown[]).length + 1 });
    const fixed = await read("harmony.json");
    await ui(projectHandlers, "saveProject", { project: touched(await ui(projectHandlers, "loadProject")) });
    expect(await read("harmony.json")).toBe(fixed);
  });
});

describe("いまのファイルを 1 回でそろえる命令 (予行が既定・意味の同じ JSON だけ・並びだけを変える)", () => {
  it("予行は書かずに数を返し、適用すると、そろえたファイルは元と同じ値・配列と名前が自由な表の並びも同じ。もう 1 回は 0 件", async () => {
    const { normalizeDesignFiles } = await import("./designFileNormalize.js");
    const { freeKeyOrders, sameJsonValue } = await import("./designFileFormat.js");
    // 並びの違う古いファイルを作る (字下げ 4・欄の並びが逆)
    for (const rel of ["harmony/tables/order.json", "harmony/process-flows/order-confirm.json", "harmony/conventions/catalog.json"]) {
      await fs.writeFile(path.join(WS, rel), JSON.stringify(reversed(await readJson(rel)), null, 4));
    }
    const beforeSnap = await snapshot();
    const texts = new Map<string, string>();
    for (const k of beforeSnap.keys()) if (k.endsWith(".json")) texts.set(k, await read(k));
    const dry = await normalizeDesignFiles(WS);
    expect(dry.applied).toBe(false);
    expect(dry.changed.length).toBeGreaterThanOrEqual(3);
    expect(changed(beforeSnap, await snapshot())).toEqual([]);
    const done = await normalizeDesignFiles(WS, { apply: true });
    expect(done.changed).toEqual(dry.changed);
    const after = await snapshot();
    expect(changed(beforeSnap, after)).toEqual([...dry.changed].sort());
    for (const rel of done.changed) {
      const was = JSON.parse(texts.get(rel)!);
      const now = JSON.parse(await read(rel));
      expect(sameJsonValue(now, was), rel).toBe(true); // 配列の並び・文字列・数を含めて同じ値
      const abs = path.join(WS, rel);
      expect(Object.fromEntries(freeKeyOrders(abs, now)), rel).toEqual(Object.fromEntries(freeKeyOrders(abs, was))); // 名前が自由な表・スキーマに無い欄の並びは同じ
    }
    // 画面が表として出す並び (名前が自由な表) は変わらない: 規約のメッセージ・処理フローのエラーの一覧
    const conv = (await ui(miscHandlers, "loadConventions")) as Obj;
    expect(Object.keys(conv.msg as Obj)).toEqual(Object.keys((JSON.parse(texts.get("harmony/conventions/catalog.json")!) as Obj).msg as Obj));
    const pf = (await ui(processFlowHandlers, "loadProcessFlow", { processFlowId: "order-confirm" })) as { context?: { catalogs?: { errors?: Obj } }; actions: Array<{ id: string }> };
    const pfWas = JSON.parse(texts.get("harmony/process-flows/order-confirm.json")!) as typeof pf;
    expect(Object.keys(pf.context?.catalogs?.errors ?? {})).toEqual(Object.keys(pfWas.context?.catalogs?.errors ?? {}));
    expect(pf.actions.map((a) => a.id)).toEqual(pfWas.actions.map((a) => a.id));
    expect((await normalizeDesignFiles(WS)).changed).toEqual([]);
  });

  it("重なった欄・書き直すと書き方が変わる数 (1.0) のあるファイルは、書かずに理由を返す", async () => {
    const { normalizeDesignFiles } = await import("./designFileNormalize.js");
    const dup = '{\n    "name": "a",\n    "id": "dup-x",\n    "name": "b"\n}';
    const num = '{\n    "version": 1.0,\n    "id": "num-x"\n}';
    await fs.writeFile(path.join(DATA, "views", "dup-x.json"), dup);
    await fs.writeFile(path.join(DATA, "views", "num-x.json"), num);
    const r = await normalizeDesignFiles(WS, { apply: true });
    expect(r.skipped.map((s) => s.file)).toEqual(expect.arrayContaining(["harmony/views/dup-x.json", "harmony/views/num-x.json"]));
    expect(r.skipped.find((s) => s.file.endsWith("dup-x.json"))!.reason).toMatch(/2 回/);
    expect(r.skipped.find((s) => s.file.endsWith("num-x.json"))!.reason).toMatch(/1\.0/);
    expect(await read("harmony/views/dup-x.json")).toBe(dup);
    expect(await read("harmony/views/num-x.json")).toBe(num);
    await fs.rm(path.join(DATA, "views", "dup-x.json"));
    await fs.rm(path.join(DATA, "views", "num-x.json"));
  });
});

describe("同梱のサンプルの全部: 読み書きで落ちるもの (重なった欄・書き方が変わる数) が無く、共通の書き方にしても同じ値", () => {
  const samples = fss.readdirSync(path.join(REPO, "examples"), { withFileTypes: true }).filter((d) => d.isDirectory() && fss.existsSync(path.join(REPO, "examples", d.name, "harmony.json"))).map((d) => d.name);
  it.each(samples)("%s", async (name) => {
    const { findLossyJson, freeKeyOrders, sameJsonValue } = await import("./designFileFormat.js");
    const root = path.join(REPO, "examples", name);
    const dataDir = String((JSON.parse(fss.readFileSync(path.join(root, "harmony.json"), "utf-8")) as Obj).dataDir);
    const files = [path.join(root, "harmony.json")];
    const walk = (d: string) => { for (const e of fss.readdirSync(d, { withFileTypes: true })) { if (e.name.startsWith(".")) continue; const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith(".json")) files.push(p); } };
    walk(path.join(root, dataDir));
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      const text = fss.readFileSync(f, "utf-8");
      expect(findLossyJson(text), f).toEqual([]);
      const parsed = JSON.parse(text);
      const out = JSON.parse(formatDesignJson(f, parsed, parsed));
      expect(sameJsonValue(out, parsed), f).toBe(true);
      expect(Object.fromEntries(freeKeyOrders(f, out)), f).toEqual(Object.fromEntries(freeKeyOrders(f, parsed)));
    }
  });
});

describe("一覧の要約はいつもファイルの値 (並行の保存で、一覧の要約の更新を落とさない)", () => {
  it("テーブル A を書いたあと、A の一覧の更新より前にほかの道が harmony.json を書いても、A の一覧の要約 (列の数・更新日時) はあとで正しく載る", async () => {
    const { syncRegistryEntry } = await import("./fileVersions.js");
    const { readProject, writeProject, readTable } = await import("./projectStorage.js");
    const a = (await readTable("cart-item", WS)) as Obj;
    const cols = [...(a.columns as unknown[]), { id: "interleave-col", physicalName: "interleave_col", name: "割り込み", dataType: "VARCHAR", length: 5 }];
    await writeTable("cart-item", { ...a, columns: cols, updatedAt: NOW() }, WS);
    const fileAt = (await readJson("harmony/tables/cart-item.json")).updatedAt;
    // ほかの道 (B の名前を変える) が、A の一覧の更新より前に harmony.json を書く
    const p = (await readProject(WS)) as { entities: { tables: Obj[] } };
    const b = p.entities.tables.find((e) => e.id === "customer-master")!;
    b.name = `顧客 ${Date.now()}`;
    await writeProject(p, WS);
    await syncRegistryEntry(WS, "table", "cart-item");
    const entry = ((await readJson("harmony.json")).entities as { tables: Obj[] }).tables.find((e) => e.id === "cart-item")!;
    expect(entry).toMatchObject({ columnCount: cols.length, updatedAt: fileAt });
    expect(((await readJson("harmony.json")).entities as { tables: Obj[] }).tables.find((e) => e.id === "customer-master")!.name).toBe(b.name);
  });
});

describe("保存前の版: 変えない保存では版が増えない。版から戻したファイルが共通の書き方になっても、版と同じ中身と分かる", () => {
  const versionsOf = async (rel: string) => (await fs.readdir(path.join(WS, ".harmony-backups", rel)).catch(() => [] as string[])).filter((f) => f.endsWith(".json")).length;
  it("変えない保存 (画面・MCP) で、版の数が変わらない", async () => {
    const rel = "harmony/tables/order.json";
    const before = await versionsOf(rel);
    await uiSession("table", "order", touched(await ui(tableHandlers, "loadTable", { tableId: "order" })));
    const j = await mcp("designer__get_table", { tableId: "order" });
    await mcp("designer__update_table", { tableId: "order", definition: touched(stripMeta(j)), baseVersion: j._version });
    expect(await versionsOf(rel)).toBe(before);
  });
  it("欄の並びが違う版から戻すと共通の書き方で書く。同じ版からもう一度戻しても、ファイルも版の数も変わらない", async () => {
    const rel = "harmony/tables/product-master.json";
    // 欄の並びが逆・字下げ 4 の古い書き方のファイルを、中身を直して版に残す
    await fs.writeFile(path.join(WS, rel), JSON.stringify(reversed({ ...(await readJson(rel)), description: "古い書き方の版" }), null, 4));
    const t = (await ui(tableHandlers, "loadTable", { tableId: "product-master" })) as Obj;
    await uiSession("table", "product-master", touched({ ...t, description: "新しい中身" }));
    const v = await mcp("designer__list_versions", { resourceType: "table", id: "product-master" }) as { versions: Array<{ id: string }> };
    await mcp("designer__restore_version", { resourceType: "table", id: "product-master", versionId: v.versions[0].id, overwrite: true });
    const text = await read(rel);
    expect((JSON.parse(text) as Obj).description).toBe("古い書き方の版");
    expect(text).toBe(formatDesignJson(path.join(WS, rel), JSON.parse(text)));
    const count = await versionsOf(rel);
    await mcp("designer__restore_version", { resourceType: "table", id: "product-master", versionId: v.versions[0].id, overwrite: true });
    expect(await read(rel)).toBe(text);
    expect(await versionsOf(rel)).toBe(count);
  });
});

describe("並びをそろえる命令は MCP の道具でも使える (配布の image だけの使い方。既定は予行)", () => {
  it("designer__format_design_files: 予行は書かずに数を返し、apply: true でそろえる", async () => {
    const rel = "harmony/sequences/customer-id-sequence.json";
    const odd = JSON.stringify(reversed(await readJson(rel)), null, 4);
    await fs.writeFile(path.join(WS, rel), odd);
    const dry = await mcp("designer__format_design_files", {}) as { applied: boolean; changed: string[] };
    expect(dry.applied).toBe(false);
    expect(dry.changed).toContain(rel);
    expect(await read(rel)).toBe(odd);
    const done = await mcp("designer__format_design_files", { apply: true }) as { applied: boolean; changed: string[] };
    expect(done.changed).toContain(rel);
    expect(await read(rel)).toBe(formatDesignJson(path.join(WS, rel), JSON.parse(odd)));
  });
});

describe("直していない所の欄の並びもそろえた保存は、書いた道に知らせる (#1847)", () => {
  const rel = "harmony/tables/product-master.json";
  it("並びが違うファイルの 1 か所を MCP で直すと、返りに「並びだけの変更 (N か所)」と、先にそろえる道具の案内が出る", async () => {
    const t = await readJson(rel);
    await fs.writeFile(path.join(WS, rel), `${JSON.stringify(reversed(t), null, 2)}\n`);
    const col = (t.columns as Obj[])[0];
    const r = await client.callTool({ name: "designer__patch_design", arguments: { kind: "table", id: "product-master", ops: [{ op: "replace", path: `/columns/[id=${col.id}]/name`, value: "並びの知らせ" }], apply: true, overwrite: true } }) as R;
    expect(r.isError, r.content.map((c) => c.text).join("\n")).toBeFalsy();
    const text = r.content.map((c) => c.text).join("\n");
    expect(text).toContain("並びだけの変更も含まれます: harmony/tables/product-master.json (");
    expect(text).toContain("designer__format_design_files");
    const m = /product-master\.json \((\d+) か所\)/.exec(text);
    expect(Number(m?.[1])).toBeGreaterThan(1);
  });
  it("並びがそろったファイルを直すときは知らせない。変えない保存は何も書かず、知らせも出ない", async () => {
    const t = await readJson(rel);
    const col = (t.columns as Obj[])[0];
    const again = await client.callTool({ name: "designer__patch_design", arguments: { kind: "table", id: "product-master", ops: [{ op: "replace", path: `/columns/[id=${col.id}]/name`, value: "並びの知らせ 2" }], apply: true, overwrite: true } }) as R;
    expect(again.content.map((c) => c.text).join("\n")).not.toContain("並びだけの変更");
    // 並びを逆にしたファイルに、同じ中身の保存: 書かない (1 バイトも変えない)
    const odd = `${JSON.stringify(reversed(await readJson(rel)), null, 2)}\n`;
    await fs.writeFile(path.join(WS, rel), odd);
    const { collectLayoutOnlyChanges } = await import("./layoutOnlyChanges.js");
    const { value: written, changes } = await collectLayoutOnlyChanges(async () => writeTable("product-master", JSON.parse(odd), WS));
    expect(written === false || written === undefined).toBe(true);
    expect(changes).toEqual([]);
    expect(await read(rel)).toBe(odd);
    // 中身を変える保存だけが、並びも数えて知らせる
    const changed = { ...JSON.parse(odd), comment: "変えた" };
    const r2 = await collectLayoutOnlyChanges(async () => writeTable("product-master", changed, WS));
    expect(r2.changes.map((c) => path.relative(WS, c.file).split(path.sep).join("/"))).toEqual([rel]);
  });
});

describe("覚えた要約はメモリだけ: サーバが落ちて消えても困らない", () => {
  const entryOf = async (id: string) => ((await readJson("harmony.json")).entities as { tables: Obj[] }).tables.find((e) => e.id === id)!;
  it("書いたあと一覧を直す前に落ちても、一覧の読み出しはファイルの値を出し、次にその設計を直したときに一覧も直る", async () => {
    const { clearFileSummariesForTest } = await import("./registrySummaries.js");
    const { readTable } = await import("./projectStorage.js");
    const t = (await readTable("store-master", WS)) as Obj;
    const cols = [...(t.columns as unknown[]), { id: "crash-col", physicalName: "crash_col", name: "落ちる前", dataType: "VARCHAR", length: 5 }];
    await writeTable("store-master", { ...t, columns: cols, updatedAt: NOW() }, WS);
    // ここでサーバが落ちる (一覧の更新の前)。起動し直すと、覚えた要約は消える
    clearFileSummariesForTest();
    const before = await read("harmony.json");
    expect((await entryOf("store-master")).columnCount).not.toBe(cols.length);
    // 一覧の読み出し (画面・AI) はファイルの値を出す。harmony.json は書かない
    const loaded = (await ui(projectHandlers, "loadProject")) as Obj;
    expect(((loaded.entities as { tables: Obj[] }).tables.find((e) => e.id === "store-master"))!.columnCount).toBe(cols.length);
    const listed = await client.callTool({ name: "designer__list_tables", arguments: {} }) as R;
    expect(listed.content.map((c) => c.text).join("\n")).toMatch(new RegExp(`store-master .*カラム:${cols.length}`));
    expect(await read("harmony.json")).toBe(before);
    // 次にその設計を直すと、一覧も直る
    await uiSession("table", "store-master", touched({ ...(await readTable("store-master", WS) as Obj), description: "落ちたあとに直した" }));
    const fileAt = (await readJson("harmony/tables/store-master.json")).updatedAt;
    expect(await entryOf("store-master")).toMatchObject({ columnCount: cols.length, updatedAt: fileAt });
  });

  it.runIf(process.getuid?.() !== 0)("一覧 (harmony.json) へ書けなかったときも、あとで書けるようになれば載る", async () => {
    const { syncRegistryEntry } = await import("./fileVersions.js");
    const { readTable } = await import("./projectStorage.js");
    const t = (await readTable("order", WS)) as Obj;
    const cols = [...(t.columns as unknown[]), { id: "fail-col", physicalName: "fail_col", name: "書けない", dataType: "VARCHAR", length: 5 }];
    await writeTable("order", { ...t, columns: cols, updatedAt: NOW() }, WS);
    const before = await read("harmony.json");
    // ワークスペースの根を読み取り専用にする (harmony.json の一時ファイルが作れない)
    await fs.chmod(WS, 0o555);
    try {
      await expect(syncRegistryEntry(WS, "table", "order")).rejects.toThrow();
    } finally {
      await fs.chmod(WS, 0o755);
    }
    expect(await read("harmony.json")).toBe(before);
    await syncRegistryEntry(WS, "table", "order");
    expect(await entryOf("order")).toMatchObject({ columnCount: cols.length, updatedAt: (await readJson("harmony/tables/order.json")).updatedAt });
  });
});

describe("$schema は、置き場所の深さ・Harmony を入れた場所 (作業フォルダ・配布の image の /app/schemas) で変わらない", () => {
  const mkWs = async (dir: string, harmonySchema?: string) => {
    await fs.mkdir(path.join(dir, "harmony"), { recursive: true });
    await fs.writeFile(path.join(dir, "harmony.json"), JSON.stringify({ ...(harmonySchema ? { $schema: harmonySchema } : {}), schemaVersion: "v3", dataDir: "harmony", meta: { id: "depth", uuid: "00000000-0000-4000-8000-0000000000d1", name: "深さ", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }, entities: {} }, null, 2));
    return dir;
  };
  const newDesignSchemas = async (harmonySchema?: string) => {
    const { writeScreenEntity, writeBusinessFlow, upsertLayoutComponent } = await import("./projectStorage.js");
    const shallow = await mkWs(path.join(WS, "..", `${path.basename(WS)}-shallow`), harmonySchema);
    const deep = await mkWs(path.join(WS, "..", `${path.basename(WS)}-deep`, "repo", ".claude", "worktrees", "card-1", "examples", "x"), harmonySchema);
    const out: Record<string, string[]> = {};
    for (const root of [shallow, deep]) {
      await writeScreenEntity("depth-screen", { id: "depth-screen", name: "深さ", kind: "form", path: "/d", items: [] }, root);
      await writeBusinessFlow("depth-flow", { name: "深さ", lanes: [], steps: [] }, root);
      await upsertLayoutComponent({ id: "depth-comp", label: "深さ", params: [], nodes: [] } as never, root);
      const schemaOf = async (rel: string) => String((JSON.parse(await fs.readFile(path.join(root, "harmony", rel), "utf-8")) as Obj).$schema);
      out[root] = [await schemaOf("screens/depth-screen.json"), await schemaOf("business-flows/depth-flow.json"), await schemaOf("layout-components/depth-comp.json")]; // 新しいワークスペースの独自部品は 1 件 1 ファイルの形 (#1801)
    }
    await fs.rm(shallow, { recursive: true, force: true });
    await fs.rm(path.join(WS, "..", `${path.basename(WS)}-deep`), { recursive: true, force: true });
    return [out[shallow], out[deep]];
  };

  it("ワークスペースが相対の道で書いていれば、新しく作った画面・業務フロー・独自部品も同じ書き方 (深さの分の ../ だけ足す)。浅い所と、リポジトリの中の作業フォルダのような深い所で同じ", async () => {
    const [shallow, deep] = await newDesignSchemas("../../schemas/v3/harmony.v3.schema.json");
    expect(shallow).toEqual(deep);
    expect(shallow).toEqual(["../../../../schemas/v3/screen.v3.schema.json", "../../../../schemas/v3/business-flow.v3.schema.json", "../../../../schemas/v3/layout-component.v3.schema.json"]);
  });

  it("ワークスペースに手がかりが無ければ、スキーマの $id (浅い所と深い所で同じ。Harmony を入れた場所の道 (/app/schemas など) を含まない)", async () => {
    const [shallow, deep] = await newDesignSchemas();
    expect(shallow).toEqual(deep);
    expect(shallow).toEqual([
      "https://raw.githubusercontent.com/csilost2001/harmony/main/schemas/v3/screen.v3.schema.json",
      "https://raw.githubusercontent.com/csilost2001/harmony/main/schemas/v3/business-flow.v3.schema.json",
      "https://raw.githubusercontent.com/csilost2001/harmony/main/schemas/v3/layout-component.v3.schema.json",
    ]);
  });

  it("画面を保存しても、消して版から戻しても、$schema は元の書き方のまま", async () => {
    const id = "order-complete";
    const before = String((await readJson(`harmony/screens/${id}.json`)).$schema);
    expect(before).toMatch(/screen\.v3\.schema\.json$/);
    // 保存 (画面の窓・編集セッション)
    await ui(projectHandlers, "saveScreenEntity", { screenId: id, data: { ...(await ui(projectHandlers, "loadScreenEntity", { screenId: id }) as Obj), description: "保存した" } });
    await uiSession("screen-item", id, touched({ ...(screenEditorDocumentFromScreen(await ui(projectHandlers, "loadScreenEntity", { screenId: id }) as Obj) as unknown as Obj), layout: { version: 1, nodes: [{ id: "n-schema", type: "text", props: { text: "保存" } }] } }));
    expect((await readJson(`harmony/screens/${id}.json`)).$schema).toBe(before);
    // 消して、版から戻す
    const done = await mcp("designer__remove_screen", { screenId: id, apply: true, force: true }) as { deleted?: boolean; restore?: { args: Obj } };
    expect(done.deleted).toBe(true);
    await mcp("designer__restore_version", done.restore!.args);
    expect((await readJson(`harmony/screens/${id}.json`)).$schema).toBe(before);
  });
});

describe("設計の多いワークスペース (300 件を越える) の一覧の読み出しは、ファイルの監視が動いていなくても、git の取り込み (ファイルの置き換え) をその場で拾う", () => {
  it("外でテーブルのファイルを置き換えると、すぐあとの一覧の読み出しが新しい列の数を出す", async () => {
    const { execFileSync } = await import("node:child_process");
    const { readProjectWithUnregistered } = await import("./registryMerge.js");
    const { settleFileSummariesForTest, STAT_EVERY_TIME_MAX } = await import("./registrySummaries.js");
    const big = path.join(WS, "..", `${path.basename(WS)}-big`);
    execFileSync(process.execPath, [path.join(REPO, "scripts/dev/make-large-workspace.mjs"), path.join(REPO, "examples/retail"), big, "12"], { stdio: "ignore" });
    try {
      const count = (p: unknown) => Object.values(((p as Obj).entities as Obj)).filter(Array.isArray).reduce((n, l) => n + (l as unknown[]).length, 0);
      expect(count(JSON.parse(await fs.readFile(path.join(big, "harmony.json"), "utf-8")))).toBeGreaterThan(STAT_EVERY_TIME_MAX);
      await readProjectWithUnregistered(big);
      await settleFileSummariesForTest();
      await readProjectWithUnregistered(big);
      const tablesDir = path.join(big, "harmony", "tables");
      const id = (await fs.readdir(tablesDir)).filter((f) => f.endsWith(".json")).sort()[3].replace(/\.json$/, "");
      const file = path.join(tablesDir, `${id}.json`);
      const t = JSON.parse(await fs.readFile(file, "utf-8")) as Obj;
      const cols = [...(t.columns as unknown[]), { id: "git-col", physicalName: "git_col", name: "取り込み", dataType: "VARCHAR", length: 3 }];
      // git の取り込みのように、ファイルを置き換える (別のファイルに書いて rename)
      await fs.writeFile(`${file}.new`, JSON.stringify({ ...t, columns: cols }, null, 2));
      await fs.rename(`${file}.new`, file);
      const p = (await readProjectWithUnregistered(big)).project as Obj;
      expect(((p.entities as { tables: Obj[] }).tables.find((e) => e.id === id))!.columnCount).toBe(cols.length);
    } finally {
      await settleFileSummariesForTest();
      await fs.rm(big, { recursive: true, force: true });
    }
  }, 60_000);
});

// ── 独自部品の 1 件 1 ファイルの形 (#1801) ─────────────────────────────────────────
// retail の複製を、移す命令で新しい形にしたワークスペース。画面の保存と MCP の書き込みで、変えない保存は 1 バイトも変えず、
// 変えたときは、その部品のファイルだけが共通の書き方で変わる

const SPLIT_WS = path.join(os.tmpdir(), `no-change-split-${process.pid}-${Date.now()}`);
const SPLIT_ID = "master-search-panel";
const SPLIT_FILE = `harmony/layout-components/${SPLIT_ID}.json`;
const SPLIT_AI = `no-change-split-ai-${process.pid}`;
/** 規約 1 件のファイル (#1830。SPLIT_WS で、規約も 1 件 1 ファイルの形にする) */
const CONV_FILE = "harmony/conventions/msg/stockShortage.json";
/** 画面の遷移・画面フローの配置・ER 図の配置の 1 件のファイル (#1831。SPLIT_WS で、この 3 つも 1 件 1 ファイルの形にする) */
const TRANSITION_FILE = "harmony/screen-transitions/tr-cart-to-confirm.json";
const POSITION_FILE = "harmony/screen-flow-positions/positions/cart.json";
const ER_POSITION_FILE = "harmony/er-layout/positions/cart.json";
/** 拡張 1 件のファイル (#1832。SPLIT_WS で、拡張・点検の設定・運用の記録も 1 件 1 ファイルの形にする) */
const EXT_FILE = "harmony/extension-entries/field-types/postalCode.json";
let splitClient: Client;
let closeSplit: (() => Promise<void>) | undefined;

beforeAll(async () => {
  await fs.mkdir(SPLIT_WS, { recursive: true });
  await fs.copyFile(path.join(REPO, "examples/retail/harmony.json"), path.join(SPLIT_WS, "harmony.json"));
  await fs.cp(path.join(REPO, "examples/retail/harmony"), path.join(SPLIT_WS, "harmony"), { recursive: true });
  const { migrateLayoutComponentsStorage } = await import("./projectStorage.js");
  // 足した部品が並びの真ん中に来るよう、2 件目を足してから移す
  await ui(projectHandlers, "saveLayoutComponent", { component: { id: "second-part", label: "2 件目", params: [], nodes: [] } }, SPLIT_WS);
  const r = await migrateLayoutComponentsStorage(SPLIT_WS, "split", { apply: true });
  expect(r.blockers).toEqual([]);
  // 規約も 1 件 1 ファイルの形にする (#1830。下の describe「規約 (1 件 1 ファイルの形)」)
  const { migrateStorage } = await import("./storageMigration.js");
  expect((await migrateStorage(SPLIT_WS, "split", { only: ["conventions"], apply: true })).blocked).toBe(false);
  // 画面の遷移・図の配置も 1 件 1 ファイルの形にする (#1831。ER 図の配置はサンプルに無いので置いてから)
  await fs.writeFile(path.join(SPLIT_WS, "harmony", "er-layout.json"), `${JSON.stringify({ $schema: "../../schemas/v3/er-layout.v3.schema.json", positions: { cart: { x: 10, y: 20 }, order: { x: 300, y: 20 } }, logicalRelations: [{ id: "rel-1", sourceTableId: "cart", targetTableId: "order", cardinality: "one-to-many" }], updatedAt: "2026-12-01T00:00:00.000Z" }, null, 2)}\n`);
  expect((await migrateStorage(SPLIT_WS, "split", { only: ["screen-transitions", "screen-flow-positions", "er-layout"], apply: true })).blocked).toBe(false);
  // 拡張・点検の設定・運用の記録も 1 件 1 ファイルの形にする (#1832。項目の型の拡張はサンプルに無いので置いてから)
  await fs.writeFile(path.join(SPLIT_WS, "harmony", "extensions", "field-types.json"), `${JSON.stringify({ namespace: "retail", fieldTypes: [{ kind: "postalCode", label: "郵便番号" }, { kind: "phoneNumber", label: "電話番号" }] }, null, 2)}\n`);
  expect((await migrateStorage(SPLIT_WS, "split", { only: ["extensions", "design-check", "ops-records"], apply: true })).blocked).toBe(false);
  // 一覧の要約がファイルと食い違う retail は、最初の harmony.json の書き込みで 1 回だけ直る (#1803 の決まり。上の WS と同じ)。比べの元をそろえておく
  await repairRegistry(SPLIT_WS, true);
  const { readProject: rp, writeProject: wp } = await import("./projectStorage.js");
  await wp(await rp(SPLIT_WS), SPLIT_WS);
  wsConnect(SPLIT_AI);
  setActivePath(SPLIT_AI, SPLIT_WS);
  const server = createMcpServer(SPLIT_AI);
  splitClient = new Client({ name: SPLIT_AI, version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), splitClient.connect(b)]);
  closeSplit = async () => { await splitClient.close(); await server.close(); wsDisconnect(SPLIT_AI); };
});
afterAll(async () => {
  await closeSplit?.();
  await fs.rm(SPLIT_WS, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("独自部品 (1 件 1 ファイルの形。#1801)", () => {
  const load = async () => ((await ui(projectHandlers, "loadLayoutComponents", {}, SPLIT_WS)) as { components: Obj[] }).components.find((c) => c.id === SPLIT_ID)!;
  const mcpBody = async () => {
    const j = await mcp("designer__list_layout_components", {}, splitClient) as { components: Obj[]; versions: Record<string, string>; storage: { mode: string } };
    expect(j.storage.mode).toBe("split");
    const { usages, ...comp } = j.components.find((c) => c.id === SPLIT_ID)!; void usages;
    return { version: j.versions[SPLIT_ID], body: comp };
  };
  const readSplit = (rel: string) => fs.readFile(path.join(SPLIT_WS, rel), "utf-8");

  it("移したあとのファイルが、もう共通の書き方", async () => {
    const text = await readSplit(SPLIT_FILE);
    expect(text).toBe(formatDesignJson(path.join(SPLIT_WS, SPLIT_FILE), JSON.parse(text)));
  });

  it("開くだけでは、どのファイルも書き換えない (画面の読み込み・MCP の読み取り)", async () => {
    const before = await snapshot(SPLIT_WS);
    await load(); await mcpBody(); await mcp("designer__get_design_part", { kind: "layoutComponent", id: SPLIT_ID, path: "", outline: true }, splitClient);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([]);
  });

  it("開いて何も変えずに画面から保存しても、MCP で書いても、どのファイルも 1 バイトも変わらない (欄の並びを変えて送っても)", async () => {
    let before = await snapshot(SPLIT_WS);
    await ui(projectHandlers, "saveLayoutComponent", { component: touched(await load()) }, SPLIT_WS);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([]);
    before = await snapshot(SPLIT_WS);
    const { version, body } = await mcpBody();
    await mcp("designer__save_layout_component", { component: touched(body), baseVersion: version }, splitClient);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([]);
  });

  it("中身を変えたときは、その部品のファイルだけが変わり、書き方と欄の並びがそろう。画面と MCP で同じ文字列", async () => {
    const before = await snapshot(SPLIT_WS);
    await ui(projectHandlers, "saveLayoutComponent", { component: touched({ ...(await load()), description: "画面で直した" }) }, SPLIT_WS);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([SPLIT_FILE]);
    const viaUi = await readSplit(SPLIT_FILE);
    expect(viaUi).toBe(formatDesignJson(path.join(SPLIT_WS, SPLIT_FILE), JSON.parse(viaUi)));
    await ui(projectHandlers, "saveLayoutComponent", { component: { ...(await load()), description: "いったん別" } }, SPLIT_WS);
    const { version, body } = await mcpBody();
    await mcp("designer__save_layout_component", { component: { ...body, description: "画面で直した" }, baseVersion: version }, splitClient);
    expect(await readSplit(SPLIT_FILE)).toBe(viaUi);
  });
});


describe("規約 (1 件 1 ファイルの形。#1830)", () => {
  const load = async () => (await ui(miscHandlers, "loadConventions", {}, SPLIT_WS)) as Obj;
  const readConv = (rel: string) => fs.readFile(path.join(SPLIT_WS, rel), "utf-8");

  it("開くだけでは、どのファイルも書き換えない (画面の読み込み・MCP の読み取り)", async () => {
    const before = await snapshot(SPLIT_WS);
    await load();
    await mcp("designer__get_conventions", { full: true }, splitClient);
    await mcp("designer__get_conventions", { category: "msg" }, splitClient);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([]);
  });

  it("開いて何も変えずに画面から保存しても (更新日時だけ今にしても・読んだ全体を添えても添えなくても)、MCP で書いても、どのファイルも 1 バイトも変わらない", async () => {
    let before = await snapshot(SPLIT_WS);
    const c = await load();
    await ui(miscHandlers, "saveConventions", { catalog: { ...touched(c), updatedAt: NOW() }, base: c }, SPLIT_WS);
    await ui(miscHandlers, "saveConventions", { catalog: { ...touched(c), updatedAt: NOW() } }, SPLIT_WS);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([]);
    before = await snapshot(SPLIT_WS);
    const { _version, ...body } = await mcp("designer__get_conventions", { full: true }, splitClient);
    await mcp("designer__save_conventions", { conventions: touched(body), baseVersion: _version }, splitClient);
    await mcp("designer__update_convention_entries", { apply: true, entries: [{ category: "msg", key: "stockShortage", value: (body.msg as Obj).stockShortage }] }, splitClient);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([]);
  });

  it("中身を変えたときは、その規約のファイルだけが変わり、書き方と欄の並びがそろう。画面と MCP で同じ文字列", async () => {
    const before = await snapshot(SPLIT_WS);
    const c = await load();
    const next = structuredClone(c);
    ((next.msg as Obj).stockShortage as Obj).description = "画面で直した";
    await ui(miscHandlers, "saveConventions", { catalog: { ...next, updatedAt: NOW() }, base: c }, SPLIT_WS);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([CONV_FILE]);
    const viaUi = await readConv(CONV_FILE);
    expect(viaUi).toBe(formatDesignJson(path.join(SPLIT_WS, CONV_FILE), JSON.parse(viaUi)));
    const value = ((next.msg as Obj).stockShortage as Obj);
    await mcp("designer__update_convention_entries", { apply: true, entries: [{ category: "msg", key: "stockShortage", value: { ...value, description: "いったん別" } }] }, splitClient);
    await mcp("designer__update_convention_entries", { apply: true, entries: [{ category: "msg", key: "stockShortage", value: { description: "画面で直した", params: value.params, template: value.template } }] }, splitClient);
    expect(await readConv(CONV_FILE)).toBe(viaUi);
  });
});

describe("画面の遷移・図の配置 (1 件 1 ファイルの形。#1831)", () => {
  const loadProject = async () => (await ui(projectHandlers, "loadProject", {}, SPLIT_WS)) as Obj;
  const loadPositions = async () => (await ui(tableHandlers, "loadScreenFlowPositions", {}, SPLIT_WS)) as Obj;
  const loadEr = async () => (await ui(tableHandlers, "loadErLayout", {}, SPLIT_WS)) as Obj;

  it("開くだけでは、どのファイルも書き換えない (画面の読み込み・MCP の読み取り)", async () => {
    const before = await snapshot(SPLIT_WS);
    await loadProject(); await loadPositions(); await loadEr();
    await mcp("designer__get_flow", {}, splitClient);
    await mcp("designer__get_er_layout", {}, splitClient);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([]);
  });

  it("開いて何も変えずに画面から保存しても (更新日時だけ今にしても・読んだ値を添えても添えなくても)、MCP で書いても、どのファイルも 1 バイトも変わらない", async () => {
    let before = await snapshot(SPLIT_WS);
    const p = await loadProject(), pos = await loadPositions(), er = await loadEr();
    await ui(projectHandlers, "saveProject", { project: touched(p), base: snapshotEntityLists(p) }, SPLIT_WS);
    await ui(projectHandlers, "saveProject", { project: touched(p) }, SPLIT_WS);
    await ui(tableHandlers, "saveScreenFlowPositions", { data: touched(pos), base: pos }, SPLIT_WS);
    await ui(tableHandlers, "saveScreenFlowPositions", { data: touched(pos) }, SPLIT_WS);
    await ui(tableHandlers, "saveErLayout", { data: touched(er), base: er }, SPLIT_WS);
    await ui(tableHandlers, "saveErLayout", { data: touched(er) }, SPLIT_WS);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([]);
    before = await snapshot(SPLIT_WS);
    const { _version, ...body } = await mcp("designer__get_er_layout", {}, splitClient);
    await mcp("designer__save_er_layout", { layout: touched(body), baseVersion: _version }, splitClient);
    await mcp("designer__update_edge", { edgeId: "tr-cart-to-confirm", label: "注文確認へ" }, splitClient);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([]);
  });

  it("中身を変えたときは、その 1 件のファイルだけが変わり、書き方と欄の並びがそろう。画面と MCP で同じ文字列", async () => {
    let before = await snapshot(SPLIT_WS);
    const p = await loadProject();
    const next = structuredClone(p);
    ((next.entities as Obj).screenTransitions as Obj[]).find((t) => t.id === "tr-cart-to-confirm")!.label = "画面で直した";
    await ui(projectHandlers, "saveProject", { project: touched(next), base: snapshotEntityLists(p) }, SPLIT_WS);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([TRANSITION_FILE]);
    const viaUi = await fs.readFile(path.join(SPLIT_WS, TRANSITION_FILE), "utf-8");
    expect(viaUi).toBe(formatDesignJson(path.join(SPLIT_WS, TRANSITION_FILE), JSON.parse(viaUi)));
    await mcp("designer__update_edge", { edgeId: "tr-cart-to-confirm", label: "いったん別" }, splitClient);
    await mcp("designer__update_edge", { edgeId: "tr-cart-to-confirm", label: "画面で直した" }, splitClient);
    expect(await fs.readFile(path.join(SPLIT_WS, TRANSITION_FILE), "utf-8")).toBe(viaUi);
    // 箱を 1 つ動かす: その位置のファイルだけ
    before = await snapshot(SPLIT_WS);
    const pos = await loadPositions();
    const pnext = structuredClone(pos); ((pnext.positions as Obj).cart as Obj).x = 4242;
    await ui(tableHandlers, "saveScreenFlowPositions", { data: touched(pnext), base: pos }, SPLIT_WS);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([POSITION_FILE]);
    before = await snapshot(SPLIT_WS);
    const er = await loadEr();
    const enext = structuredClone(er); ((enext.positions as Obj).cart as Obj).x = 4242;
    await ui(tableHandlers, "saveErLayout", { data: touched(enext), base: er }, SPLIT_WS);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([ER_POSITION_FILE]);
    const erUi = await fs.readFile(path.join(SPLIT_WS, ER_POSITION_FILE), "utf-8");
    expect(erUi).toBe(formatDesignJson(path.join(SPLIT_WS, ER_POSITION_FILE), JSON.parse(erUi)));
  });
});

describe("拡張・点検の設定・運用の記録 (1 件 1 ファイルの形。#1832)", () => {
  const loadExt = async () => ((await ui(miscHandlers, "getExtensions", {}, SPLIT_WS)) as Obj).fieldTypes as Obj;
  const loadCheck = async () => (await ui(analysisHandlers, "designCheck.load", {}, SPLIT_WS)) as { settings: { suppressions: Obj[]; rules: Obj[] } };

  it("開くだけでは、どのファイルも書き換えない (画面の読み込み・MCP の読み取り)", async () => {
    const before = await snapshot(SPLIT_WS);
    await loadExt(); await loadCheck();
    await mcp("designer__list_extensions", {}, splitClient);
    await mcp("designer__list_review_comments", { status: "all" }, splitClient);
    await mcp("designer__check_generation_drift", {}, splitClient);
    await mcp("designer__check_design", {}, splitClient);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([]);
  });

  it("開いて何も変えずに画面から保存しても (欄の並びを変えて送っても)、どのファイルも 1 バイトも変わらない", async () => {
    const before = await snapshot(SPLIT_WS);
    await ui(miscHandlers, "saveExtensionPackage", { type: "fieldTypes", content: touched(await loadExt()) }, SPLIT_WS);
    const c = await loadCheck();
    await ui(analysisHandlers, "designCheck.saveRules", { rules: c.settings.rules.map((r) => touched(r)) }, SPLIT_WS);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([]);
  });

  it("中身を変えたときは、その 1 件のファイルだけが変わり、書き方と欄の並びがそろう", async () => {
    const before = await snapshot(SPLIT_WS);
    const ext = await loadExt();
    await ui(miscHandlers, "saveExtensionPackage", { type: "fieldTypes", content: touched({ ...ext, fieldTypes: (ext.fieldTypes as Obj[]).map((x) => (x.kind === "postalCode" ? { ...x, label: "郵便番号 (直した)" } : x)) }) }, SPLIT_WS);
    expect(changed(before, await snapshot(SPLIT_WS))).toEqual([EXT_FILE]);
    const text = await fs.readFile(path.join(SPLIT_WS, EXT_FILE), "utf-8");
    expect(text).toBe(formatDesignJson(path.join(SPLIT_WS, EXT_FILE), JSON.parse(text)));
  });
});

// ── 時刻だけの差分を出さない・並行の作業でぶつかる 1 行を作らない (#1827) ──────────────────────
// 画面の保存の道 (frontend/src/store/flowStore.ts の saveProject → persistFlowProject) を、そのままの関数で通す。
// backend の型検査の範囲に frontend を入れないように、道を文字列で渡して読み込む
const FLOW_STORE = path.join(REPO, "frontend/src/store/flowStore.ts");
type FlowStoreMod = { composeFlowProject: (raw: unknown, pos: unknown) => Obj; decomposeFlowProject: (fp: unknown, pos: unknown, raw: unknown) => { project: unknown; layout: unknown } };

describe("時刻だけの差分を出さない・並行の作業でぶつかる 1 行を作らない (#1827)", () => {
  const harmonyAt = async () => ((await readJson("harmony.json")).meta as Obj).updatedAt;
  /** 画面フローを画面から保存する (読む → 組み立て直す → 一覧と配置を書く)。mutate で画面の上の変更をまねる */
  const flowUiSave = async (mutate?: (fp: Obj) => void) => {
    const { composeFlowProject, decomposeFlowProject } = await import(/* @vite-ignore */ FLOW_STORE) as FlowStoreMod;
    const raw = await ui(projectHandlers, "loadProject");
    const pos = await ui(tableHandlers, "loadScreenFlowPositions");
    const fp = composeFlowProject(raw, pos);
    mutate?.(fp);
    fp.updatedAt = NOW(); // saveProject が保存の前に今にする
    const { project, layout } = decomposeFlowProject(fp, pos, raw);
    await ui(projectHandlers, "saveProject", { project });
    await ui(tableHandlers, "saveScreenFlowPositions", { data: layout });
  };

  it("設計を直しても (画面・テーブル・遷移を足す・直す)、ワークスペースの更新日時 (harmony.json の meta.updatedAt) は進まない", async () => {
    await listInSync();
    const before = await harmonyAt();
    const prevText = await read("harmony.json");
    await mcp("designer__update_screen", { screenId: "cart", description: `直した ${Date.now()}` });
    await mcp("designer__add_table", { physicalName: "hm_members", name: "会員 (時刻の試し)" });
    await mcp("designer__add_edge", { source: "dashboard", target: "cart", label: "時刻の試し" });
    const after = await read("harmony.json");
    expect(after, "一覧は変わる").not.toBe(prevText);
    expect(await harmonyAt(), "ワークスペースの更新日時は進まない").toBe(before);
  });

  it("ワークスペースそのもの (名前・技術スタック) を直したときは、ワークスペースの更新日時が進む", async () => {
    const before = String(await harmonyAt());
    const p = await ui(projectHandlers, "loadProject") as Obj;
    await ui(projectHandlers, "saveProject", { project: { ...p, techStack: { ...(p.techStack as Obj), notes: `試し ${Date.now()}` }, meta: { ...(p.meta as Obj), updatedAt: NOW() } } });
    const mid = String(await harmonyAt());
    expect(mid > before, "技術スタック").toBe(true);
    const q = await ui(projectHandlers, "loadProject") as Obj;
    await ui(projectHandlers, "saveProject", { project: { ...q, meta: { ...(q.meta as Obj), name: `${(q.meta as Obj).name} (名前の試し)`, updatedAt: new Date(Date.now() + 120_000).toISOString() } } });
    expect(String(await harmonyAt()) > mid, "名前").toBe(true);
  });

  it("画面フローを画面から保存する: 同じ中身なら 2 回目は 1 文字も変わらない。箱を動かしても、配置の座標のほかは変わらない (2 つの更新日時は進まない)", async () => {
    await listInSync();
    await flowUiSave(); // 1 回目は、組み立て直しで足りない座標などが足されることがある (同梱のサンプルのガジェットの画面)
    let before = await snapshot();
    await flowUiSave();
    expect(changed(before, await snapshot()), "同じ中身でもう一度").toEqual([]);

    const pos0 = await readJson("harmony/screen-flow-positions.json");
    const harmony0 = await read("harmony.json");
    before = await snapshot();
    await flowUiSave((fp) => { const n = (fp.screens as Array<{ id: string; position: { x: number } }>).find((x) => x.id === "cart")!; n.position.x += 40; });
    expect(changed(before, await snapshot()), "配置のファイルだけ").toEqual(["harmony/screen-flow-positions.json"]);
    expect(await read("harmony.json")).toBe(harmony0);
    const pos1 = await readJson("harmony/screen-flow-positions.json");
    expect(pos1.updatedAt, "配置の更新日時は進まない").toBe(pos0.updatedAt);
    const { positions: p0, ...rest0 } = pos0; const { positions: p1, ...rest1 } = pos1;
    expect(rest1).toEqual(rest0);
    const moved = Object.keys(p1 as Obj).filter((id) => JSON.stringify((p1 as Obj)[id]) !== JSON.stringify((p0 as Obj)[id]));
    expect(moved).toEqual(["cart"]);
  });

  it("画面フローを画面から遷移を足して保存しても、ワークスペースの更新日時は進まない (遷移の id は遷移元と遷移先から)", async () => {
    const before = await harmonyAt();
    await flowUiSave((fp) => { (fp.edges as Obj[]).push({ id: "inventory-list--dashboard", source: "inventory-list", target: "dashboard", label: "画面で足した", trigger: "click" }); });
    expect(await harmonyAt()).toBe(before);
    const ids = (((await readJson("harmony.json")).entities as Obj).screenTransitions as Obj[]).map((t) => t.id);
    expect(ids).toContain("inventory-list--dashboard");
    expect(ids).toContain("dashboard--cart"); // 上の試しで MCP の add_edge が足したもの
  });

  it("生成の記録: 同じ中身で残し直しても 1 文字も変わらない。中身が変わった行は、その場で置き換える (末尾へ動かさない)", async () => {
    await fs.mkdir(path.join(WS, "generated"), { recursive: true });
    await fs.writeFile(path.join(WS, "generated", "CartAdd.java"), "// 1\n");
    await fs.writeFile(path.join(WS, "generated", "OrderConfirm.java"), "// 1\n");
    const rec = (file: string, flow: string, note?: string) => mcp("designer__record_generation", { outputs: [{ path: `generated/${file}`, sources: [{ kind: "processFlow", id: flow }], generator: "試し", ...(note ? { note } : {}) }] });
    await rec("CartAdd.java", "cart-add");
    await rec("OrderConfirm.java", "order-confirm");
    const gen = "harmony/generation.json";
    const first = await read(gen);
    await new Promise((r) => setTimeout(r, 5));
    await rec("CartAdd.java", "cart-add");
    expect(await read(gen), "同じ中身でもう一度").toBe(first);
    await rec("CartAdd.java", "cart-add", "注記を足した");
    const outs = (await readJson(gen)).outputs as Obj[];
    expect(outs.map((o) => o.path)).toEqual(["generated/CartAdd.java", "generated/OrderConfirm.java"]);
    expect(outs[0].note).toBe("注記を足した");
    expect(outs[1]).toEqual((JSON.parse(first).outputs as Obj[])[1]);
  });

  it("点検の抑制: 同じ印・同じ理由・同じ期限で抑制し直しても 1 文字も変わらない。理由を変えた行は、その場で置き換える", async () => {
    const { issueKey } = await import("@harmony/shared");
    const sup = async (message: string, reason: string) => {
      const input = { severity: "warning" as const, section: "試し", message };
      await ui(analysisHandlers, "designCheck.suppress", { ...input, key: issueKey(input), reason, expiresOn: "2027-12-31" });
    };
    await sup("時刻の試し 1", "理由 1");
    await sup("時刻の試し 2", "理由 2");
    const file = "harmony/design-check.json";
    const first = await read(file);
    await new Promise((r) => setTimeout(r, 5));
    await sup("時刻の試し 1", "理由 1");
    expect(await read(file), "同じ中身でもう一度").toBe(first);
    await sup("時刻の試し 1", "理由を直した");
    const rows = (await readJson(file)).suppressions as Obj[];
    const names = rows.map((r) => r.message).filter((m) => String(m).startsWith("時刻の試し"));
    expect(names).toEqual(["時刻の試し 1", "時刻の試し 2"]);
    expect(rows.find((r) => r.message === "時刻の試し 1")!.reason).toBe("理由を直した");
  });

  it("画面の遷移: 2 つの枝で別々の組を足すと、別の id になる。同じ組を足して取り込み、同じ id が 2 本になったときは、点検が知らせる", async () => {
    const transitions = async () => (((await readJson("harmony.json")).entities as Obj).screenTransitions as Obj[]);
    const addEdge = async (source: string, target: string, label: string) => {
      const before = new Set((await transitions()).map((t) => String(t.id)));
      await mcp("designer__add_edge", { source, target, label });
      const added = (await transitions()).filter((t) => !before.has(String(t.id)));
      expect(added.length).toBe(1);
      return String(added[0].id);
    };
    expect(await addEdge("cart", "dashboard", "枝 1"), "遷移元と遷移先から").toBe("cart--dashboard");
    expect(await addEdge("cart", "inventory-list", "別の組"), "別の組は別の id").toBe("cart--inventory-list");
    // 取り込みで、同じ id の遷移が 2 本になった形 (2 つの枝が同じ組を足して、git で取り込んだあと)
    const h = await readJson("harmony.json");
    const ts = (h.entities as Obj).screenTransitions as Obj[];
    ts.push({ ...ts.find((t) => t.id === "cart--dashboard")!, label: "枝 2" });
    await fs.writeFile(path.join(WS, "harmony.json"), JSON.stringify(h, null, 2));
    const r = await client.callTool({ name: "designer__check_design", arguments: {} }) as R;
    expect(r.content.map((c) => c.text).join("\n")).toContain("画面の遷移の ID「cart--dashboard」が 2 本にあります");
    // 片方を消して足し直すと、別の id になる
    ts.pop();
    await fs.writeFile(path.join(WS, "harmony.json"), JSON.stringify(h, null, 2));
    expect(await addEdge("cart", "dashboard", "枝 2"), "同じ組の 2 つ目").toBe("cart--dashboard--2");
  });
});
