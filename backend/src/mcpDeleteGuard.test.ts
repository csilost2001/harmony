/**
 * 設計を消す道具・戻す道具 (#1798)。retail を一時フォルダに複製し、実際の MCP (メモリ上の transport) で呼ぶ。
 *
 * - 道具の一覧から機械的に回す: 名前に delete / remove が付く道具は、設計を消す道具 (DELETE_TOOLS) か、設計の一部を直す道具 (PART_REMOVAL_TOOLS) のどちらかに必ず入る。
 *   消す道具の種類 (resourceType) は、下の CASES に 1 つ以上の試し (予行・消す・版・戻す) が要る。版を引ける種類 (VERSIONED_RESOURCE_TYPES) も同じ
 *   (新しい道具・種類を足して付け忘れると、ここで落ちる)
 * - 種類ごとに: 予行が既定 (消さない) / 参照元があれば force が無い限り断る / 作ってすぐ消した設計も、消す直前の内容のまま戻せる
 * - 画面: 消して戻すと、項目・部品の木・一覧の登録と並び・遷移・フロー図の位置が元に戻る
 * - 戻す先がいまもあるときは overwrite が要る / 編集中の人がいれば消さない・戻さない / 版を残せなかったら消さない (MCP の道も、画面の道も)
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
import { DELETE_TOOLS, PART_REMOVAL_TOOLS } from "./mcpDeleteTools.js";
import { VERSIONED_RESOURCE_TYPES, listEntityVersions } from "./fileVersions.js";
import { connect as wsConnect, disconnect as wsDisconnect, setActivePath } from "./workspaceState.js";
import { wsBridge } from "./wsBridge.js";
import { deleteLayoutComponent, deleteTable, readExtensionsBundle, readProject, writeExtensionsFile, writeTable, writeProject } from "./projectStorage.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WS = path.join(os.tmpdir(), `delete-guard-ws-${process.pid}-${Date.now()}`);
const DATA = path.join(WS, "harmony");
const AI = `delete-guard-ai-${process.pid}`;
const HUMAN = `delete-guard-human-${process.pid}`;

type R = { isError?: boolean; content: Array<{ type: string; text: string }> };
type J = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- 試験で、道具の返りの JSON を形を決めずに読むため
let client: Client;
let closeAll: () => Promise<void>;

const raw = async (name: string, args: Record<string, unknown>): Promise<R> => {
  try { return await client.callTool({ name, arguments: args }) as R; } catch (e) { return { isError: true, content: [{ type: "text", text: (e as Error).message }] }; }
};
const textOf = (r: R): string => r.content.map((x) => x.text).join("\n");
async function ok(name: string, args: Record<string, unknown>): Promise<J> {
  const r = await raw(name, args);
  expect(r.isError, `${name}: ${textOf(r)}`).toBeFalsy();
  for (const c of r.content) { try { return JSON.parse(c.text) as J; } catch { /* 文の欄 */ } }
  return { text: r.content[0].text };
}
async function refused(name: string, args: Record<string, unknown>): Promise<string> {
  const r = await raw(name, args);
  expect(r.isError, `${name} は断るはず: ${textOf(r)}`).toBe(true);
  return textOf(r);
}
const readJson = async (rel: string): Promise<J> => JSON.parse(await fs.readFile(path.join(DATA, rel), "utf-8")) as J;
/** 書き戻しも保存なので、更新日時 (updatedAt) だけは進む。中身の比べから外す */
const withoutUpdatedAt = (v: unknown): unknown => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as J).filter(([k]) => k !== "updatedAt")) : v);
const fileExists = (rel: string): Promise<boolean> => fs.access(path.join(DATA, rel)).then(() => true, () => false);
const registry = async (key: string): Promise<J[]> => (((await readProject(WS)) as J).entities?.[key] ?? []) as J[];

/** 種類ごとの試し: 作る (版の無い、作ったばかりの状態)・消す道具の引数・戻す引数・原本のファイル */
interface Case {
  resourceType: string;
  tool: keyof typeof DELETE_TOOLS;
  /** 作って、消す道具の引数・戻す id・原本のファイル (データフォルダからの相対)・ファイルの一部なら、その部分の取り出し */
  create: () => Promise<{ args: Record<string, unknown>; id: string; file: string; pick?: (d: J) => unknown }>;
  /** その設計を参照する設計を作る (参照元の確かめ)。参照されうる種類には必須 */
  addReferrer?: (args: Record<string, unknown>, id: string) => Promise<void>;
  /** 参照されない種類だけ: addReferrer を省く理由 (どちらも無いと、下の付け忘れの試験で落ちる) */
  noReferrer?: string;
}

/** 工程 1 つを持つ処理フローを作る (参照元の試し。工程の欄で設計を指す) */
async function processFlowWithStep(step: J): Promise<string> {
  const before = new Set((await registry("processFlows")).map((e) => e.id));
  await ok("designer__add_process_flow", { name: "参照する処理", flowType: "common" });
  const pf = (await registry("processFlows")).map((e) => e.id as string).find((x) => !before.has(x))!;
  const doc = await readJson(`process-flows/${pf}.json`);
  doc.actions = [{ id: "act-1", name: "a", trigger: "other", steps: [{ id: "step-01", description: "参照する工程", ...step }] }];
  await fs.writeFile(path.join(DATA, "process-flows", `${pf}.json`), JSON.stringify(doc, null, 2));
  return pf;
}

const uniq = (p: string): string => `${p}-${Math.random().toString(36).slice(2, 8)}`;

const CASES: Case[] = [
  {
    resourceType: "table", tool: "designer__remove_table",
    create: async () => {
      const id = uniq("dg-table");
      await ok("designer__update_table", { tableId: id, create: true, definition: { id, physicalName: id.replace(/-/g, "_"), name: "消す試しの表", columns: [{ id: "c1", no: 1, physicalName: "c1", name: "列1", dataType: "INTEGER", primaryKey: true }] } });
      return { args: { tableId: id }, id, file: `tables/${id}.json` };
    },
    addReferrer: async (_a, id) => {
      const child = uniq("dg-child");
      await ok("designer__update_table", { tableId: child, create: true, definition: { id: child, physicalName: child.replace(/-/g, "_"), name: "子", columns: [{ id: "p", no: 1, physicalName: "p", name: "親", dataType: "INTEGER" }], constraints: [{ id: "fk1", kind: "foreignKey", columnIds: ["p"], referencedTableId: id, referencedColumnIds: ["c1"] }] } });
    },
  },
  {
    resourceType: "process-flow", tool: "designer__delete_process_flow",
    create: async () => {
      const before = new Set((await registry("processFlows")).map((e) => e.id));
      await ok("designer__add_process_flow", { name: "消す試しの処理", flowType: "common" });
      const id = (await registry("processFlows")).map((e) => e.id as string).find((x) => !before.has(x))!;
      return { args: { processFlowId: id }, id, file: `process-flows/${id}.json` };
    },
    addReferrer: async (_a, id) => {
      await ok("designer__save_business_flow", { flowId: uniq("dg-bf"), create: true, flow: { name: "参照する業務", lanes: [{ id: "l1", name: "人" }], steps: [{ id: "s1", lane: "l1", kind: "task", name: "処理を呼ぶ", processFlowRef: id }] } });
    },
  },
  {
    resourceType: "report", tool: "designer__delete_report",
    create: async () => {
      const id = uniq("dg-report");
      await ok("designer__save_report", { reportId: id, create: true, report: { name: "消す試しの帳票", description: "作ってすぐ消す", sections: [] } });
      return { args: { reportId: id }, id, file: `reports/${id}.json` };
    },
    noReferrer: "帳票を指す欄が設計の形 (schemas/v3) に無い。つながり図 (shared の graph.ts) でも、帳票は指す側だけで、指される辺が無い",
  },
  {
    resourceType: "business-flow", tool: "designer__delete_business_flow",
    create: async () => {
      const id = uniq("dg-bflow");
      await ok("designer__save_business_flow", { flowId: id, create: true, flow: { name: "消す試しの業務", lanes: [{ id: "l1", name: "人" }], steps: [{ id: "s1", lane: "l1", kind: "start", name: "開始" }] } });
      return { args: { flowId: id }, id, file: `business-flows/${id}.json` };
    },
    noReferrer: "業務フローを指す欄が設計の形 (schemas/v3) に無い。つながり図 (shared の graph.ts) でも、業務フローは指す側だけで、指される辺が無い",
  },
  {
    resourceType: "page-layout", tool: "designer__remove_page_layout",
    create: async () => {
      const before = new Set((await registry("pageLayouts")).map((e) => e.id));
      await ok("designer__add_page_layout", { name: "消す試しのレイアウト" });
      const id = (await registry("pageLayouts")).map((e) => e.id as string).find((x) => !before.has(x))!;
      return { args: { pageLayoutId: id }, id, file: `page-layouts/${id}.json` };
    },
    addReferrer: async (_a, id) => {
      const before = new Set((await registry("screens")).map((e) => e.id));
      await ok("designer__add_screen", { name: "レイアウトを使う画面" });
      const sid = (await registry("screens")).map((e) => e.id as string).find((x) => !before.has(x))!;
      const doc = await readJson(`screens/${sid}.json`);
      doc.pageLayoutId = id;
      await fs.writeFile(path.join(DATA, "screens", `${sid}.json`), JSON.stringify(doc, null, 2));
    },
  },
  {
    resourceType: "sequence", tool: "designer__delete_design",
    create: async () => {
      const id = uniq("dg-seq");
      await ok("designer__save_design", { kind: "sequence", id, create: true, design: { name: "消す試しの連番", physicalName: id.replace(/-/g, "_") } });
      return { args: { kind: "sequence", id }, id, file: `sequences/${id}.json` };
    },
    addReferrer: async (_a, id) => { await processFlowWithStep({ kind: "dbAccess", tableId: "product-master", operation: "insert", sequenceId: id }); },
  },
  {
    resourceType: "view", tool: "designer__delete_design",
    create: async () => {
      const id = uniq("dg-view");
      await ok("designer__save_design", { kind: "view", id, create: true, design: { name: "消す試しのビュー", physicalName: id.replace(/-/g, "_") } });
      return { args: { kind: "view", id }, id, file: `views/${id}.json` };
    },
    addReferrer: async (_a, id) => { await processFlowWithStep({ kind: "dbAccess", operation: "select", viewId: id }); },
  },
  {
    resourceType: "view-definition", tool: "designer__delete_design",
    create: async () => {
      const id = uniq("dg-vdef");
      await ok("designer__save_design", { kind: "viewDefinition", id, create: true, design: { name: "消す試しの一覧定義", kind: "list", columns: [] } });
      return { args: { kind: "viewDefinition", id }, id, file: `view-definitions/${id}.json` };
    },
    addReferrer: async (_a, id) => { await processFlowWithStep({ kind: "other", viewDefinitionId: id }); },
  },
  {
    resourceType: "generic-definition", tool: "designer__delete_design",
    create: async () => {
      const name = uniq("dg-validator"); // ハイフンを含む名前 (保存の検査が許す形。参照の拾い方もそろえた)
      await ok("designer__save_design", { kind: "genericDefinition", definitionKind: "component-definition", name, design: { description: "消す試しの部品定義" } });
      return { args: { kind: "genericDefinition", definitionKind: "component-definition", name }, id: `component-definition/${name}`, file: `generic-definitions/component-definition/${name}.json` };
    },
    addReferrer: async (a) => { await processFlowWithStep({ kind: "other", componentRef: `generic-definitions/component-definition/${a.name}` }); },
  },
  {
    resourceType: "extension", tool: "designer__remove_extension",
    create: async () => {
      const key = `DgStep${Math.random().toString(36).slice(2, 8).replace(/[^a-z0-9]/g, "")}`;
      await ok("designer__add_step_extension", { namespace: "dgtest", key, label: "消す試しの工程", schema: { type: "object" } });
      return { args: { type: "steps", namespace: "dgtest", key }, id: "steps", file: "extensions/steps.json", pick: (d) => d.steps?.[key] };
    },
    addReferrer: async (a) => {
      // 拡張の工程を使う処理フロー (工程の種類に名前空間つきのキー)
      const before = new Set((await registry("processFlows")).map((e) => e.id));
      await ok("designer__add_process_flow", { name: "拡張を使う処理", flowType: "common" });
      const pf = (await registry("processFlows")).map((e) => e.id as string).find((x) => !before.has(x))!;
      const doc = await readJson(`process-flows/${pf}.json`);
      doc.actions = [{ id: "act-1", name: "a", trigger: "other", steps: [{ id: "step-01", kind: `dgtest:${a.key}`, description: "拡張の工程" }] }];
      await fs.writeFile(path.join(DATA, "process-flows", `${pf}.json`), JSON.stringify(doc, null, 2));
    },
  },
  {
    resourceType: "extension", tool: "designer__delete_response_type_extension",
    create: async () => {
      const key = uniq("DgResp").replace(/-/g, "");
      await ok("designer__add_response_type_extension", { key, schema: { type: "object" } });
      return { args: { key }, id: "responseTypes", file: "extensions/response-types.json", pick: (d) => d.responseTypes?.[key] };
    },
    addReferrer: async (a) => { await processFlowWithStep({ kind: "other", response: { bodySchema: { typeRef: a.key } } }); },
  },
  {
    resourceType: "layout-component", tool: "designer__delete_layout_component",
    create: async () => {
      const id = uniq("dg-part");
      await ok("designer__save_layout_component", { create: true, component: { id, label: "消す試しの部品", params: [], nodes: [{ id: "n1", type: "heading", props: { text: "見出し", level: 2 } }] } });
      return { args: { componentId: id }, id, file: "layout-components.json", pick: (d) => (d.components as J[]).find((c) => c.id === id) };
    },
    addReferrer: async (_a, id) => {
      const before = new Set((await registry("screens")).map((e) => e.id));
      await ok("designer__add_screen", { name: "部品を使う画面" });
      const sid = (await registry("screens")).map((e) => e.id as string).find((x) => !before.has(x))!;
      const doc = await readJson(`screens/${sid}.json`);
      doc.layout = { version: 1, nodes: [{ id: "c1", type: "component", componentRef: id }] };
      await fs.writeFile(path.join(DATA, "screens", `${sid}.json`), JSON.stringify(doc, null, 2));
    },
  },
  {
    resourceType: "screen", tool: "designer__remove_screen",
    create: async () => {
      const before = new Set((await registry("screens")).map((e) => e.id));
      await ok("designer__add_screen", { name: "消す試しの画面" });
      const id = (await registry("screens")).map((e) => e.id as string).find((x) => !before.has(x))!;
      return { args: { screenId: id }, id, file: `screens/${id}.json` };
    },
    addReferrer: async (_a, id) => {
      const before = new Set((await registry("screens")).map((e) => e.id));
      await ok("designer__add_screen", { name: "遷移元の画面" });
      const from = (await registry("screens")).map((e) => e.id as string).find((x) => !before.has(x))!;
      await ok("designer__add_edge", { source: from, target: id, label: "開く" });
    },
  },
];

beforeAll(async () => {
  await fs.mkdir(WS, { recursive: true });
  await fs.copyFile(path.join(REPO, "examples", "retail", "harmony.json"), path.join(WS, "harmony.json"));
  await fs.cp(path.join(REPO, "examples", "retail", "harmony"), DATA, { recursive: true });
  wsConnect(AI);
  setActivePath(AI, WS);
  wsConnect(HUMAN);
  setActivePath(HUMAN, WS);
  const server = createMcpServer(AI);
  client = new Client({ name: AI, version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  closeAll = async () => { await client.close(); await server.close(); };
}, 60_000);
afterAll(async () => {
  await closeAll();
  wsDisconnect(AI);
  wsDisconnect(HUMAN);
  await fs.rm(WS, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("道具の一覧と、試しの付け忘れ", () => {
  it("名前に delete / remove が付く道具は、設計を消す道具か、設計の一部を直す道具のどちらかに入っている", () => {
    const named = tools.map((t) => t.name).filter((n) => /^designer__(delete|remove)_/.test(n));
    const unclassified = named.filter((n) => !(n in DELETE_TOOLS) && !(n in PART_REMOVAL_TOOLS));
    expect(unclassified, "新しい消す道具は mcpDeleteTools.ts の DELETE_TOOLS (設計を消す) か PART_REMOVAL_TOOLS (一部を直す) に入れる").toEqual([]);
    for (const n of Object.keys(DELETE_TOOLS)) expect(tools.some((t) => t.name === n), `一覧に無い道具: ${n}`).toBe(true);
  });

  it("消す道具には apply・force の引数があり、説明に予行と戻し方が書いてある", () => {
    for (const n of Object.keys(DELETE_TOOLS)) {
      const t = tools.find((x) => x.name === n)!;
      const props = (t.inputSchema as { properties: Record<string, unknown> }).properties;
      expect(props.apply, n).toBeTruthy();
      expect(props.force, n).toBeTruthy();
      expect(t.description, n).toMatch(/予行/);
      expect(t.description, n).toMatch(/designer__restore_version/);
    }
  });

  it("消す道具が消す種類と、版を引ける種類のすべてに、下の試しがある", () => {
    const tested = new Set(CASES.map((c) => c.resourceType));
    for (const [tool, def] of Object.entries(DELETE_TOOLS)) {
      expect(CASES.some((c) => c.tool === tool), `試しの無い消す道具: ${tool}`).toBe(true);
      for (const rt of def.resourceTypes) expect(tested.has(rt), `試しの無い種類: ${rt} (${tool})`).toBe(true);
    }
    // 消す道具の無い種類 (規約・技術スタック・画面フローの位置・ER 図の配置) は、下の「消す道具の無い種類」で試す
    for (const rt of VERSIONED_RESOURCE_TYPES) expect(tested.has(rt) || ["convention", "tech-stack", "screen-flow", "er-layout"].includes(rt), `版の試しの無い種類: ${rt}`).toBe(true);
  });

  it("参照されうる種類の試しには、参照元を作る試し (addReferrer) がある。省くときは理由 (noReferrer) を書く", () => {
    for (const c of CASES) {
      const label = `${c.resourceType} (${c.tool})`;
      expect(!!c.addReferrer || !!c.noReferrer, `参照元の試しも、省く理由も無い: ${label}`).toBe(true);
      expect(!(c.addReferrer && c.noReferrer), `参照元の試しと省く理由の両方がある: ${label}`).toBe(true);
    }
    // 参照されない種類は、業務フロー・帳票だけ (ほかを省くと落ちる)
    expect(CASES.filter((c) => c.noReferrer).map((c) => c.resourceType).sort()).toEqual(["business-flow", "report"]);
  });
});

describe.each(CASES.map((c) => [`${c.resourceType} (${c.tool.replace("designer__", "")})`, c] as const))("%s", (_label, c) => {
  it("予行が既定 (消さない)。apply: true で消す。作ってすぐ消した設計も、消す直前の内容のまま戻せる", async () => {
    const { args, id, file, pick } = await c.create();
    const before = await readJson(file);
    const beforePart = pick ? pick(before) : before;
    expect(beforePart, "作れていない").toBeTruthy();
    const preview = await ok(c.tool, args);
    expect(preview.dryRun).toBe(true);
    expect(preview.canDelete).toBe(true);
    expect(preview.references).toEqual([]);
    expect(preview.target).toMatchObject({ resourceType: c.resourceType, id });
    // 予行では消えていない
    const still = await readJson(file);
    expect(pick ? pick(still) : still).toEqual(beforePart);
    const done = await ok(c.tool, { ...args, apply: true });
    expect(done.deleted).toBe(true);
    expect(done.restore?.tool).toBe("designer__restore_version");
    expect(done.restore.args).toMatchObject({ resourceType: c.resourceType, id });
    // 消えた
    if (pick) expect(pick(await readJson(file))).toBeUndefined();
    else expect(await fileExists(file)).toBe(false);
    // 版の一覧に、消す直前の版がある
    const listed = await ok("designer__list_versions", { resourceType: c.resourceType, id });
    expect(listed.versions[0]).toMatchObject({ id: done.restore.args.versionId, deleted: true });
    // 戻す
    const restored = await ok("designer__restore_version", done.restore.args);
    expect(restored.restored).toBe(true);
    const back = await readJson(file);
    expect(withoutUpdatedAt(pick ? pick(back) : back)).toEqual(withoutUpdatedAt(beforePart));
  });

  if (c.addReferrer) {
    it("参照元があれば、予行に参照元 (種類・名前・場所) が出て、force: true が無い限り消さない", async () => {
      const { args, id, file, pick } = await c.create();
      await c.addReferrer!(args, id);
      const preview = await ok(c.tool, args);
      expect(preview.dryRun).toBe(true);
      expect(preview.canDelete).toBe(false);
      expect(preview.references.length).toBeGreaterThan(0);
      for (const r of preview.references) {
        expect(typeof r.kind).toBe("string");
        expect(typeof r.kindLabel).toBe("string");
        expect(typeof r.id).toBe("string");
        expect(Array.isArray(r.where)).toBe(true);
      }
      const msg = await refused(c.tool, { ...args, apply: true });
      expect(msg).toMatch(/参照されているため、消していません/);
      expect(msg).toMatch(/force: true/);
      const kept = await readJson(file);
      expect(pick ? pick(kept) : kept).toBeTruthy();
      const forced = await ok(c.tool, { ...args, apply: true, force: true });
      expect(forced.deleted).toBe(true);
      // 画面の遷移は画面と一緒に消える (参照切れにならない)。ほかは、消えずに残る参照が参照切れになる
      if (c.resourceType === "screen") expect(forced.deletedTogether.transitions.length).toBeGreaterThan(0);
      else expect(forced.referencesBroken.length).toBeGreaterThan(0);
    });
  }
});

describe("画面: 消して戻すと、項目・部品の木・一覧の登録と並び・遷移・フロー図の位置が元に戻る", () => {
  it("作ってすぐ消した画面 (1 度も上書きしていない) も、消す直前のまま戻る", async () => {
    const ids: string[] = [];
    for (const name of ["並びの前", "消す画面", "並びの後"]) {
      const before = new Set((await registry("screens")).map((e) => e.id));
      await ok("designer__add_screen", { name });
      ids.push((await registry("screens")).map((e) => e.id as string).find((x) => !before.has(x))!);
    }
    const [prev, target, next] = ids;
    // 項目と部品の木 (画面の項目の保存の道で書く)
    await ok("designer__set_screen_layout", {
      screenId: target, overwrite: true,
      layout: { version: 1, nodes: [{ id: "title", type: "heading", props: { text: "消す画面", level: 1 } }, { id: "f1", type: "field", itemId: "keyword" }] },
      items: [{ id: "keyword", label: "キーワード", type: "string", direction: "input" }],
    });
    await ok("designer__add_edge", { source: prev, target, label: "進む" });
    await ok("designer__add_edge", { source: target, target: next, label: "次へ" });
    const entity = await readJson(`screens/${target}.json`);
    const regBefore = await registry("screens");
    const entryBefore = regBefore.find((e) => e.id === target);
    const orderBefore = regBefore.map((e) => e.id);
    const projBefore = (await readProject(WS)) as J;
    const edgesBefore = (projBefore.entities.screenTransitions as J[]).filter((e) => e.sourceScreenId === target || e.targetScreenId === target);
    expect(edgesBefore).toHaveLength(2);
    const posBefore = (await readJson("screen-flow-positions.json")).positions[target];
    expect(posBefore).toBeTruthy();

    const done = await ok("designer__remove_screen", { screenId: target, apply: true, force: true }); // 遷移元の画面から参照される
    expect(done.deleted).toBe(true);
    expect(await fileExists(`screens/${target}.json`)).toBe(false);
    expect((await registry("screens")).some((e) => e.id === target)).toBe(false);

    const restored = await ok("designer__restore_version", done.restore.args);
    expect(restored).toMatchObject({ restored: true, replaced: false, registry: "restored" });
    expect(restored.transitionsRestored.sort()).toEqual(edgesBefore.map((e) => e.id).sort());
    expect(restored.positionRestored).toBe(true);
    // 項目・部品の木・uuid
    const back = await readJson(`screens/${target}.json`);
    expect(withoutUpdatedAt(back)).toEqual(withoutUpdatedAt(entity));
    // 一覧の登録と並び
    const regAfter = await registry("screens");
    expect(regAfter.map((e) => e.id)).toEqual(orderBefore);
    // 一覧の要約のうちファイルから作る欄 (更新日時) は、いつも設計のファイルの値 (#1803)。戻した画面のファイルの更新日時になる
    expect(withoutUpdatedAt(regAfter.find((e) => e.id === target)!)).toEqual(withoutUpdatedAt(entryBefore));
    expect(regAfter.find((e) => e.id === target)!.updatedAt).toBe(back.updatedAt);
    // 遷移とフロー図の位置
    const projAfter = (await readProject(WS)) as J;
    expect((projAfter.entities.screenTransitions as J[]).filter((e) => e.sourceScreenId === target || e.targetScreenId === target)).toEqual(expect.arrayContaining(edgesBefore));
    expect((await readJson("screen-flow-positions.json")).positions[target]).toEqual(posBefore);
  });

  it("つながる先の画面がもう無い遷移は戻さず、理由を返す", async () => {
    const ids: string[] = [];
    for (const name of ["残る画面", "先に消す画面"]) {
      const before = new Set((await registry("screens")).map((e) => e.id));
      await ok("designer__add_screen", { name });
      ids.push((await registry("screens")).map((e) => e.id as string).find((x) => !before.has(x))!);
    }
    const [a, b] = ids;
    await ok("designer__add_edge", { source: a, target: b, label: "行く" });
    const delA = await ok("designer__remove_screen", { screenId: a, apply: true, force: true }); // 遷移で b を指す
    await ok("designer__remove_screen", { screenId: b, apply: true, force: true });
    const restored = await ok("designer__restore_version", delA.restore.args);
    expect(restored.transitionsRestored).toEqual([]);
    expect(restored.transitionsSkipped[0].reason).toMatch(/いまはありません/);
  });
});

describe("戻す先がいまもあるとき・編集中のとき・版を残せないとき", () => {
  it("戻す先がいまもあれば、overwrite: true が無い限り書かない (いまの内容は残る)。overwrite で置き換え、いまの内容も版に残る", async () => {
    const id = uniq("dg-overwrite");
    const table = (name: string) => ({ id, physicalName: id.replace(/-/g, "_"), name, columns: [] });
    await ok("designer__update_table", { tableId: id, create: true, definition: table("最初") });
    await ok("designer__update_table", { tableId: id, overwrite: true, definition: table("あと") });
    const listed = await ok("designer__list_versions", { resourceType: "table", id });
    expect(listed.exists).toBe(true);
    const v = listed.versions[0].id;
    const msg = await refused("designer__restore_version", { resourceType: "table", id, versionId: v });
    expect(msg).toMatch(/overwrite: true/);
    expect((await readJson(`tables/${id}.json`)).name).toBe("あと");
    const res = await ok("designer__restore_version", { resourceType: "table", id, versionId: v, overwrite: true });
    expect(res.replaced).toBe(true);
    expect((await readJson(`tables/${id}.json`)).name).toBe("最初");
    const after = await listEntityVersions(WS, "table", id);
    expect(after.length).toBeGreaterThanOrEqual(2); // 「あと」も版に残る
  });

  it("ほかの人が編集中の設計は、消さない (予行に editing が出る)", async () => {
    const id = uniq("dg-editing");
    await ok("designer__update_table", { tableId: id, create: true, definition: { id, physicalName: id.replace(/-/g, "_"), name: "編集中", columns: [] } });
    const es = wsBridge.editSessionCreate(HUMAN, "table", id, "人") as { editSession: { id: string } };
    try {
      const preview = await ok("designer__remove_table", { tableId: id });
      expect(preview.editing).toBe(1);
      expect(preview.canDelete).toBe(false);
      const msg = await refused("designer__remove_table", { tableId: id, apply: true, force: true });
      expect(msg).toMatch(/編集中/);
      expect(await fileExists(`tables/${id}.json`)).toBe(true);
    } finally {
      await wsBridge.editSessionDiscard(HUMAN, es.editSession.id).catch(() => undefined);
    }
  });

  it("版を残せなかったら消さない (MCP の道・画面の道)", async () => {
    const id = uniq("dg-nobackup");
    await ok("designer__update_table", { tableId: id, create: true, definition: { id, physicalName: id.replace(/-/g, "_"), name: "残せない", columns: [] } });
    const backups = path.join(WS, ".harmony-backups");
    const moved = `${backups}.moved`;
    await fs.rename(backups, moved).catch(() => undefined);
    await fs.writeFile(backups, "フォルダでなくファイル"); // 版の置き場が作れない
    try {
      const msg = await refused("designer__remove_table", { tableId: id, apply: true });
      expect(msg).toMatch(/保存前の版に残せなかったため、消していません/);
      expect(await fileExists(`tables/${id}.json`)).toBe(true);
      expect((await registry("tables")).some((e) => e.id === id)).toBe(true);
      // 画面の道 (RPC deleteTable が呼ぶ消す関数) も同じ
      await expect(deleteTable(id, WS)).rejects.toThrow(/消していません/);
      expect(await fileExists(`tables/${id}.json`)).toBe(true);
    } finally {
      await fs.rm(backups, { force: true });
      await fs.rename(moved, backups).catch(() => undefined);
    }
  });
});

describe("ファイルの一部を書き直して消す道 (独自部品・拡張) も、版を残せなかったら消さない", () => {
  /** 版の置き場 (.harmony-backups) を作れなくして run を呼ぶ */
  async function withoutBackups(run: () => Promise<void>): Promise<void> {
    const backups = path.join(WS, ".harmony-backups");
    const moved = `${backups}.moved`;
    await fs.rename(backups, moved).catch(() => undefined);
    await fs.writeFile(backups, "フォルダでなくファイル");
    try { await run(); } finally {
      await fs.rm(backups, { force: true });
      await fs.rename(moved, backups).catch(() => undefined);
    }
  }

  it("独自部品: MCP の delete_layout_component も、画面の道 (RPC deleteLayoutComponent が呼ぶ関数) も、消さずに失敗する", async () => {
    const id = uniq("dg-part-nb");
    await ok("designer__save_layout_component", { create: true, component: { id, label: "残せない部品", params: [], nodes: [] } });
    await withoutBackups(async () => {
      const msg = await refused("designer__delete_layout_component", { componentId: id, apply: true });
      expect(msg).toMatch(/保存前の版に残せなかったため、消していません/);
      await expect(deleteLayoutComponent(id, WS, true)).rejects.toThrow(/消していません/);
    });
    expect((await readJson("layout-components.json")).components.some((c: J) => c.id === id)).toBe(true);
    // 版を残せるときは、画面の道で消しても、消す直前の版 (deleted) から、その部品だけを戻せる
    expect((await deleteLayoutComponent(id, WS, true)).deleted).toBe(true);
    const listed = await ok("designer__list_versions", { resourceType: "layout-component", id });
    expect(listed.exists).toBe(false);
    expect(listed.versions[0].deleted).toBe(true);
    await ok("designer__restore_version", { resourceType: "layout-component", id, versionId: listed.versions[0].id });
    expect((await readJson("layout-components.json")).components.find((c: J) => c.id === id)?.label).toBe("残せない部品");
  });

  it("拡張: MCP の remove_extension も、画面の道 (RPC saveExtensionPackage が呼ぶ書き込みで 1 件を外す) も、消さずに失敗する。足すだけの書き込みは通る", async () => {
    const key = `DgNoBackup${Math.random().toString(36).slice(2, 8).replace(/[^a-z0-9]/g, "")}`;
    await ok("designer__add_step_extension", { namespace: "dgtest", key, label: "残せない工程", schema: { type: "object" } });
    const current = (await readExtensionsBundle(WS)).steps as J;
    const without = { ...current, steps: Object.fromEntries(Object.entries(current.steps as J).filter(([k]) => k !== key)) };
    await withoutBackups(async () => {
      const msg = await refused("designer__remove_extension", { type: "steps", namespace: "dgtest", key, apply: true });
      expect(msg).toMatch(/保存前の版に残せなかったため、消していません/);
      await expect(writeExtensionsFile("steps", without, WS)).rejects.toThrow(/消していません/);
      // 1 件も外さない書き込み (足す・直す) は、消すのではないので止めない
      await writeExtensionsFile("steps", { ...current, steps: { ...(current.steps as J), [`${key}Two`]: { label: "足す", icon: "", description: "", schema: { type: "object" } } } }, WS);
    });
    expect((await readJson("extensions/steps.json")).steps[key]).toBeTruthy();
    // 版を残せるときは、画面の道で外しても、消す直前の版から、その 1 件だけを戻せる
    const fresh = (await readExtensionsBundle(WS)).steps as J;
    await writeExtensionsFile("steps", { ...fresh, steps: Object.fromEntries(Object.entries(fresh.steps as J).filter(([k]) => k !== key)) }, WS);
    const listed = await ok("designer__list_versions", { resourceType: "extension", id: "steps" });
    expect(listed.versions[0].deleted).toBe(true);
    await ok("designer__restore_version", { resourceType: "extension", id: "steps", versionId: listed.versions[0].id, entry: key });
    const back = await readJson("extensions/steps.json");
    expect(back.steps[key].label).toBe("残せない工程");
    expect(back.steps[`${key}Two`]).toBeTruthy(); // 消したあとに足したものは残る
  });
});

describe("画面の道・改名の道で消しても、消す直前の版と一覧の控えが残る", () => {
  it("画面の道 (消す関数を直接): 一覧の登録が残っているうちに消せば、戻すと一覧の並びも戻る", async () => {
    const id = uniq("dg-ui");
    await writeTable(id, { id, physicalName: id.replace(/-/g, "_"), name: "画面で消す", columns: [] }, WS);
    const proj = (await readProject(WS)) as J;
    const tables = proj.entities.tables as J[];
    tables.splice(1, 0, { id, no: 9999, name: "画面で消す", physicalName: id.replace(/-/g, "_"), columnCount: 0 });
    await writeProject(proj, WS);
    const order = (await registry("tables")).map((e) => e.id);
    // 画面は、ファイルを消してから一覧を書き直す (tableStore.commitTables)
    await deleteTable(id, WS);
    const kept = await listEntityVersions(WS, "table", id);
    expect(kept[0]).toMatchObject({ deleted: true });
    const p2 = (await readProject(WS)) as J;
    p2.entities.tables = (p2.entities.tables as J[]).filter((e) => e.id !== id);
    await writeProject(p2, WS);
    const restored = await ok("designer__restore_version", { resourceType: "table", id, versionId: kept[0].id });
    expect(restored.registry).toBe("restored");
    expect((await registry("tables")).map((e) => e.id)).toEqual(order);
  });

  it("改名で古いファイルを消すときも、古い id の版に、消す直前の内容が残る", async () => {
    const oldId = uniq("dg-rename-old");
    const newId = uniq("dg-rename-new");
    await ok("designer__update_table", { tableId: oldId, create: true, definition: { id: oldId, physicalName: oldId.replace(/-/g, "_"), name: "改名する", columns: [] } });
    const content = await readJson(`tables/${oldId}.json`);
    await ok("designer__rename_entity", { entityType: "table", oldId, newId, apply: true });
    expect(await fileExists(`tables/${oldId}.json`)).toBe(false);
    const versions = await listEntityVersions(WS, "table", oldId);
    expect(versions.length).toBeGreaterThan(0);
    const raw0 = JSON.parse(await fs.readFile(path.join(WS, ".harmony-backups", "harmony", "tables", `${oldId}.json`, `${versions[0].id}.json`), "utf-8"));
    expect(raw0).toEqual(content);
  });
});

describe("消す道具の無い種類 (規約・技術スタック・画面フローの位置・ER 図の配置) も、版を引いて戻せる", () => {
  it("規約 (convention)", async () => {
    const cur = await ok("designer__get_conventions", { full: true });
    const { _version: _v, ...conv } = cur;
    await ok("designer__save_conventions", { overwrite: true, conventions: { ...conv, msg: { ...(conv.msg ?? {}), dgProbe: { template: "試し" } } } });
    const listed = await ok("designer__list_versions", { resourceType: "convention" });
    expect(listed.versions.length).toBeGreaterThan(0);
    await refused("designer__restore_version", { resourceType: "convention", versionId: listed.versions[0].id });
    await ok("designer__restore_version", { resourceType: "convention", versionId: listed.versions[0].id, overwrite: true });
    const back = await ok("designer__get_conventions", { full: true });
    expect(back.msg?.dgProbe).toBeUndefined();
  });

  it("技術スタック (tech-stack) は harmony.json の techStack だけを戻す (一覧などは今のまま)", async () => {
    const proj = (await readProject(WS)) as J;
    const ts0 = proj.techStack;
    await ok("designer__save_tech_stack", { overwrite: true, techStack: { ...(ts0 ?? {}), dgProbe: "1" } });
    const listed = await ok("designer__list_versions", { resourceType: "tech-stack" });
    expect(listed.versions.length).toBeGreaterThan(0);
    const screensNow = (await registry("screens")).map((e) => e.id);
    await ok("designer__restore_version", { resourceType: "tech-stack", versionId: listed.versions[0].id, overwrite: true });
    const after = (await readProject(WS)) as J;
    expect(after.techStack).toEqual(ts0);
    expect((after.entities.screens as J[]).map((e) => e.id)).toEqual(screensNow);
  });

  it("画面フローの位置 (screen-flow)", async () => {
    const before = await readJson("screen-flow-positions.json");
    const changed = structuredClone(before);
    const first = Object.keys(changed.positions)[0];
    changed.positions[first] = { ...changed.positions[first], x: 12345 };
    await fs.writeFile(path.join(DATA, "screen-flow-positions.json"), JSON.stringify(before, null, 2)); // 版を残す書き込みの前の内容を固定
    const { writeScreenFlowPositions } = await import("./projectStorage.js");
    await writeScreenFlowPositions(changed, WS);
    const listed = await ok("designer__list_versions", { resourceType: "screen-flow" });
    await ok("designer__restore_version", { resourceType: "screen-flow", versionId: listed.versions[0].id, overwrite: true });
    expect((await readJson("screen-flow-positions.json")).positions[first].x).toBe(before.positions[first].x);
  });

  it("ER 図の配置 (er-layout。#1804 で版を引ける種類に足した)", async () => {
    await ok("designer__save_er_layout", { overwrite: true, layout: { positions: { cart: { x: 1, y: 2 } } } });
    const cur = await ok("designer__get_er_layout", {});
    await ok("designer__save_er_layout", { baseVersion: cur._version, layout: { positions: { cart: { x: 999, y: 2 } } } });
    const listed = await ok("designer__list_versions", { resourceType: "er-layout" });
    expect(listed.versions.length).toBeGreaterThan(0);
    await refused("designer__restore_version", { resourceType: "er-layout", versionId: listed.versions[0].id });
    await ok("designer__restore_version", { resourceType: "er-layout", versionId: listed.versions[0].id, overwrite: true });
    expect((await readJson("er-layout.json")).positions.cart.x).toBe(1);
  });
});

describe("無いものを消したとき (ID の打ち間違いを、消せたと取り違えない)", () => {
  it("返りの最初の文は「何も消していません。その ID の設計がありません」。似た ID を挙げる", async () => {
    const id = uniq("dg-typo-table");
    await ok("designer__update_table", { tableId: id, create: true, definition: { id, physicalName: id.replace(/-/g, "_"), name: "打ち間違いの先", columns: [] } });
    const typo = `${id.slice(0, -1)}${id.endsWith("x") ? "y" : "x"}`; // 最後の 1 文字を違える
    for (const apply of [false, true]) {
      const r = await raw("designer__remove_table", { tableId: typo, ...(apply ? { apply: true } : {}) });
      expect(r.isError).toBeFalsy();
      expect(r.content[0].text).toMatch(/^何も消していません。その ID の設計がありません/); // 最初の欄は文だけ
      const j = JSON.parse(r.content[1].text) as J;
      expect(j).toMatchObject({ deleted: false, exists: false });
      expect(j.similarIds).toContain(id);
      expect(j.message).toContain(id);
    }
    expect(await fileExists(`tables/${id}.json`)).toBe(true);
    // 似た ID が無いときは、一覧の道具を案内する
    const none = await ok("designer__remove_table", { tableId: "zzzz-nothing-like-this-qqqq" });
    expect(none.message).toMatch(/^何も消していません。その ID の設計がありません/);
    expect(none.similarIds).toEqual([]);
    // 汎用定義は、種類の取り違えも挙げる
    const name = uniq("DgKindMix");
    await ok("designer__save_design", { kind: "genericDefinition", definitionKind: "component-definition", name, design: { description: "x" } });
    const mixed = await ok("designer__delete_design", { kind: "genericDefinition", definitionKind: "exception-type", name, apply: true });
    expect(mixed.deleted).toBe(false);
    expect(mixed.similarIds).toContain(`component-definition/${name}`);
  });
});

describe("拡張は、消した 1 件だけを戻す (消したあとの、ほかの変更を消さない)", () => {
  it("消したあとに足したほかの拡張は、戻したあとも残る。同じ名前の 1 件が別の中身なら、違う所を挙げて断り、overwrite でその 1 件だけ置き換える", async () => {
    const k = (p: string) => `${p}${Math.random().toString(36).slice(2, 8).replace(/[^a-z0-9]/g, "")}`;
    const gone = k("DgGone");
    const later = k("DgLater");
    await ok("designer__add_step_extension", { namespace: "dgtest", key: gone, label: "消す工程", schema: { type: "object" } });
    const done = await ok("designer__remove_extension", { type: "steps", namespace: "dgtest", key: gone, apply: true });
    expect(done.restore.args).toMatchObject({ resourceType: "extension", id: "steps", entry: gone });
    expect(done.restore.args.overwrite).toBeUndefined();
    await ok("designer__add_step_extension", { namespace: "dgtest", key: later, label: "消したあとに足した工程", schema: { type: "object" } });
    const back = await ok("designer__restore_version", done.restore.args);
    expect(back).toMatchObject({ restored: true, entry: gone, replaced: false });
    const file = await readJson("extensions/steps.json");
    expect(file.steps[gone].label).toBe("消す工程");
    expect(file.steps[later].label).toBe("消したあとに足した工程"); // ほかの人の変更は残る
    // 同じ名前の 1 件を、別の中身で作り直したあとに戻すと、違う所を挙げて断る
    await ok("designer__remove_extension", { type: "steps", namespace: "dgtest", key: gone, apply: true });
    await ok("designer__add_step_extension", { namespace: "dgtest", key: gone, label: "作り直した工程", schema: { type: "object" } });
    const msg = await refused("designer__restore_version", done.restore.args);
    expect(msg).toMatch(/違う所: .*label/);
    expect(msg).toMatch(/overwrite: true/);
    expect((await readJson("extensions/steps.json")).steps[gone].label).toBe("作り直した工程");
    await ok("designer__restore_version", { ...done.restore.args, overwrite: true });
    const after = await readJson("extensions/steps.json");
    expect(after.steps[gone].label).toBe("消す工程");
    expect(after.steps[later].label).toBe("消したあとに足した工程");
  });
});

describe("force で消すとき: 一緒に消えるものと、消えずに残る参照を分けて出す", () => {
  it("画面: 予行で、一緒に消えるもの (遷移・位置・項目・部品の木) と、残るもの (処理フロー) を分ける。force で消すと、残った参照 (参照切れ) を返し、戻すと一緒に消えたものも戻る", async () => {
    const ids: string[] = [];
    for (const name of ["force の画面", "遷移の先"]) {
      const before = new Set((await registry("screens")).map((e) => e.id));
      await ok("designer__add_screen", { name });
      ids.push((await registry("screens")).map((e) => e.id as string).find((x) => !before.has(x))!);
    }
    const [target, other] = ids;
    await ok("designer__set_screen_layout", {
      screenId: target, overwrite: true,
      layout: { version: 1, nodes: [{ id: "title", type: "heading", props: { text: "x", level: 1 } }] },
      items: [{ id: "q", label: "検索語", type: "string", direction: "input" }],
    });
    await ok("designer__add_edge", { source: target, target: other, label: "次" });
    const before = new Set((await registry("processFlows")).map((e) => e.id));
    await ok("designer__add_process_flow", { name: "この画面の処理", flowType: "screen", screenId: target });
    const pf = (await registry("processFlows")).map((e) => e.id as string).find((x) => !before.has(x))!;

    const preview = await ok("designer__remove_screen", { screenId: target });
    expect(preview.deletedTogether.transitions.map((t: J) => t.targetScreenId)).toEqual([other]);
    expect(preview.deletedTogether).toMatchObject({ position: true, items: 1, layoutNodes: 1 });
    expect(preview.remainingReferences.map((r: J) => `${r.kind}:${r.id}`)).toEqual([`processFlow:${pf}`]);
    expect(preview.references.some((r: J) => r.kind === "screenFlow")).toBe(true);
    expect(preview.remainingReferences.some((r: J) => r.kind === "screenFlow")).toBe(false);

    const done = await ok("designer__remove_screen", { screenId: target, apply: true, force: true });
    expect(done.referencesBroken.map((r: J) => `${r.kind}:${r.id}`)).toEqual([`processFlow:${pf}`]);
    expect(done.referencesBroken[0].where).toContain("/meta/screenId");
    expect(done.deletedTogether.transitions).toHaveLength(1);
    expect(await fileExists(`process-flows/${pf}.json`)).toBe(true); // 処理フローは残る

    const back = await ok("designer__restore_version", done.restore.args);
    expect(back.transitionsRestored).toHaveLength(1);
    expect(back.positionRestored).toBe(true);
    const sc = await readJson(`screens/${target}.json`);
    expect(sc.items.map((x: J) => x.id)).toEqual(["q"]);
    expect(sc.layout.nodes.map((x: J) => x.id)).toEqual(["title"]);
  });

  it("画面でない設計を force で消すと、参照切れになった参照元 (場所つき) を返す", async () => {
    const id = uniq("dg-force-table");
    await ok("designer__update_table", { tableId: id, create: true, definition: { id, physicalName: id.replace(/-/g, "_"), name: "親", columns: [{ id: "c1", no: 1, physicalName: "c1", name: "c1", dataType: "INTEGER", primaryKey: true }] } });
    const child = uniq("dg-force-child");
    await ok("designer__update_table", { tableId: child, create: true, definition: { id: child, physicalName: child.replace(/-/g, "_"), name: "子", columns: [{ id: "p", no: 1, physicalName: "p", name: "p", dataType: "INTEGER" }], constraints: [{ id: "fk1", kind: "foreignKey", columnIds: ["p"], referencedTableId: id, referencedColumnIds: ["c1"] }] } });
    const preview = await ok("designer__remove_table", { tableId: id });
    expect(preview.remainingReferences).toEqual(preview.references);
    expect(preview.deletedTogether).toBeUndefined();
    const done = await ok("designer__remove_table", { tableId: id, apply: true, force: true });
    const broken = done.referencesBroken.find((r: J) => r.id === child);
    expect(broken.where.some((w: string) => w.includes("referencedTableId"))).toBe(true);
  });
});

describe("参照元を確かめきれない汎用定義の種類", () => {
  it("予行に referencesNote と、名前をそのまま文字で探した結果 (ファイルと場所、5 件まで) が付く", async () => {
    const name = uniq("dg-msg");
    await ok("designer__save_design", { kind: "genericDefinition", definitionKind: "message", name, design: { description: "名前で使う文" } });
    for (let i = 0; i < 6; i++) await processFlowWithStep({ kind: "other", description: `失敗のときは ${name} を出す (${i})` });
    const preview = await ok("designer__delete_design", { kind: "genericDefinition", definitionKind: "message", name });
    expect(preview.referencesNote).toMatch(/確かめきれません/);
    expect(preview.nameMatches.total).toBe(6);
    expect(preview.nameMatches.hits).toHaveLength(5);
    for (const h of preview.nameMatches.hits) {
      expect(h.file).toMatch(/^process-flows\//);
      expect(h.where).toMatch(/\/description$/);
    }
    expect(preview.nameMatches.hits.some((h: J) => h.file.includes("generic-definitions"))).toBe(false); // 定義そのものは数えない
    // 参照がたどれる種類には付かない
    const traced = uniq("dg-traced");
    await ok("designer__save_design", { kind: "genericDefinition", definitionKind: "component-definition", name: traced, design: { description: "x" } });
    const p2 = await ok("designer__delete_design", { kind: "genericDefinition", definitionKind: "component-definition", name: traced });
    expect(p2.referencesNote).toBeUndefined();
    expect(p2.nameMatches).toBeUndefined();
  });
});

describe("中身が同じファイルを 2 度消す (消す → 戻す → 遷移や並びだけ変える → もう一度消す)", () => {
  it("2 度目に消したときの遷移と並びが戻る (前の控えを使い回さない)", async () => {
    const ids: string[] = [];
    for (const name of ["2 度消す画面", "先 1", "先 2"]) {
      const before = new Set((await registry("screens")).map((e) => e.id));
      await ok("designer__add_screen", { name });
      ids.push((await registry("screens")).map((e) => e.id as string).find((x) => !before.has(x))!);
    }
    const [target, a, b] = ids;
    await ok("designer__add_edge", { source: target, target: a, label: "1 本目" });
    const content = await fs.readFile(path.join(DATA, "screens", `${target}.json`), "utf-8");
    const first = await ok("designer__remove_screen", { screenId: target, apply: true, force: true });
    await ok("designer__restore_version", first.restore.args);
    // 戻したファイルを、消す前と同じ中身にする (戻すと更新日時が変わるので、同じ中身の道を作る)
    await fs.writeFile(path.join(DATA, "screens", `${target}.json`), content);
    // 遷移と並びだけを変える
    await ok("designer__add_edge", { source: target, target: b, label: "2 本目" });
    const proj = (await readProject(WS)) as J;
    const list = proj.entities.screens as J[];
    const at = list.findIndex((e) => e.id === target);
    const [entry] = list.splice(at, 1);
    list.unshift(entry);
    list.forEach((e, i) => { e.no = i + 1; });
    await writeProject(proj, WS);
    const orderBefore = (await registry("screens")).map((e) => e.id);
    const edgesBefore = ((await readProject(WS)) as J).entities.screenTransitions.filter((t: J) => t.sourceScreenId === target).map((t: J) => t.targetScreenId).sort();
    expect(edgesBefore).toEqual([a, b].sort());

    const second = await ok("designer__remove_screen", { screenId: target, apply: true, force: true });
    expect(second.restore.args.versionId).toBe(first.restore.args.versionId); // 中身が同じなので、同じ版を使う
    const back = await ok("designer__restore_version", second.restore.args);
    expect(back.transitionsRestored).toHaveLength(2);
    expect(((await readProject(WS)) as J).entities.screenTransitions.filter((t: J) => t.sourceScreenId === target).map((t: J) => t.targetScreenId).sort()).toEqual([a, b].sort());
    expect((await registry("screens")).map((e) => e.id)).toEqual(orderBefore); // 2 度目のときの並び (先頭)
  });
});
