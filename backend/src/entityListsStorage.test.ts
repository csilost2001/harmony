/**
 * 設計の一覧を harmony.json に持たず、各設計のファイルから作る保存の形 (#1829。docs/spec/entity-lists-from-files.md)。
 * - 同梱のサンプル全部を写して移す: 設計のファイルの差分は order の 1 行だけ / MCP の読み取りと書き出しの中身が移す前と同じ / 戻すと同じ / 前の版は断る
 * - 一覧の保存は 3 方向 (読んだときの値・書く値・いまのファイル) で比べる: 古い画面・人と AI・人 2 人の組で、ほかの直しを戻さない
 * - 前の形でも、画面フローの改名が画面のファイルにも書かれ、画面の保存で一覧の名前が戻らない
 * - 読めない設計のファイルは一覧に「読めない」と出て、ほかは動く / 両方の形があるときは読めるが保存・削除を断り、点検で知らせる
 * - 2 つの枝で別々の設計を足す・直す・消す・並べ替えても、git の取り込みで harmony.json がぶつからない
 * - 移す途中で止まっても失わない / 移すあいだのほかの書き込みは断る
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { checkWorkspaceFormat, ENTITY_LISTS_BASE, snapshotEntityLists, attachEntityListsBase } from "@harmony/shared";
import { createMcpServer } from "./mcpServer.js";
import { connect as wsConnect, disconnect as wsDisconnect, setActivePath } from "./workspaceState.js";
import { deleteTable, readProject, readProjectRaw, writeProject, writeScreenItems, writeTable } from "./projectStorage.js";
import { readProjectWithUnregistered } from "./registryMerge.js";
import { syncRegistryEntry } from "./fileVersions.js";
import { migrateStorage } from "./storageMigration.js";
import { collectEntityListStorageIssues } from "./schemaIssues.js";
import { EntityListsBothFormsError, MIGRATING_MARK } from "./registryFiles.js";
import { clearFileSummariesForTest } from "./registrySummaries.js";
import { projectHandlers } from "./wsHandlers/project.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = path.join(os.tmpdir(), `entity-lists-${process.pid}-${Date.now()}`);
type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- 試験で JSON を自由に辿るため
let n = 0;

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });

/** 同梱のサンプルを写す (作業用のフォルダは写さない)。git で元を残す */
async function copySample(name: string): Promise<string> {
  const root = path.join(BASE, `${name}-${++n}`);
  await fs.cp(path.join(REPO, "examples", name), root, { recursive: true, filter: (p) => !p.split(path.sep).includes("generated") && !p.includes(".harmony-") });
  git(root, "init", "-q");
  await fs.writeFile(path.join(root, ".gitignore"), ".harmony-*/\n.edit-sessions*/\n");
  git(root, "add", "-A"); git(root, "commit", "-q", "-m", "base");
  return root;
}
const dataDirOf = async (root: string) => path.join(root, (JSON.parse(await fs.readFile(path.join(root, "harmony.json"), "utf-8")) as Rec).dataDir);
const readJson = async (abs: string): Promise<Rec> => JSON.parse(await fs.readFile(abs, "utf-8"));
const writeJsonRaw = (abs: string, v: unknown) => fs.writeFile(abs, `${JSON.stringify(v, null, 2)}\n`);

/** MCP (メモリ上の transport) で 1 つのワークスペースにつなぐ */
async function mcpOn(root: string): Promise<{ call: (name: string, args?: Rec) => Promise<string>; close: () => Promise<void> }> {
  const session = `el-${process.pid}-${++n}`;
  wsConnect(session);
  setActivePath(session, root);
  const server = createMcpServer(session);
  const client = new Client({ name: session, version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return {
    call: async (name, args = {}) => {
      const r = await client.callTool({ name: `designer__${name}`, arguments: args }) as { isError?: boolean; content: Array<{ text: string }> };
      if (r.isError) throw new Error(`${name}: ${r.content.map((c) => c.text).join("\n").slice(0, 600)}`);
      return r.content.map((c) => c.text).join("\n");
    },
    close: async () => { await client.close(); await server.close(); wsDisconnect(session); },
  };
}

/** 版の印 (ファイルの中身のハッシュ。order の 1 行で変わる) と時刻・場所を外して比べる */
function normalize(text: string, root: string): unknown {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return text.split(root).join("<WS>"); }
  const strip = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(strip);
    if (x && typeof x === "object") {
      const out: Rec = {};
      for (const [k, val] of Object.entries(x as Rec)) {
        // 版の印・時刻・ファイルの更新時刻 (最近変えた設計) は、ファイルを書けば変わる (中身ではない)
        if (["_version", "versions", "version", "baseVersion", "generatedAt", "exportedAt", "at", "recentChanges", "modifiedAt"].includes(k)) continue;
        out[k] = strip(val);
      }
      return out;
    }
    return typeof x === "string" ? x.split(root).join("<WS>") : x;
  };
  return strip(v);
}

/** 移す前後で比べる MCP の読み取りと書き出し */
async function observe(root: string): Promise<Record<string, unknown>> {
  const m = await mcpOn(root);
  try {
    const out: Record<string, unknown> = {};
    const reads: Array<[string, Rec]> = [
      ["list_screens", {}], ["list_tables", {}], ["list_process_flows", {}], ["list_page_layouts", {}],
      ["list_designs", { kind: "sequence" }], ["list_designs", { kind: "view" }], ["list_designs", { kind: "viewDefinition" }],
      ["get_project_context", {}], ["generate_ddl", { dialect: "postgresql" }], ["get_test_viewpoints", {}], ["check_design", {}],
    ];
    for (const [name, args] of reads) out[`${name}:${JSON.stringify(args)}`] = normalize(await m.call(name, args), root);
    const html = await m.call("export_design_document", { format: "html" });
    out.export_design_document = normalize(html, root);
    return out;
  } finally { await m.close(); }
}

/** 入力の検証のコードの書き出し (コマンド)。書いたファイルの名前と中身 */
async function exportValidation(root: string): Promise<Record<string, string>> {
  const out = path.join(BASE, `val-${++n}`);
  execFileSync("node", [path.join(REPO, "scripts/export-validation.mjs"), root, "--out", out], { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] });
  const files: Record<string, string> = {};
  const walk = async (d: string) => { for (const e of await fs.readdir(d, { withFileTypes: true })) { const a = path.join(d, e.name); if (e.isDirectory()) await walk(a); else files[path.relative(out, a)] = await fs.readFile(a, "utf-8"); } };
  await walk(out);
  return files;
}

afterAll(async () => { await fs.rm(BASE, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

// ── 同梱のサンプル全部 ─────────────────────────────────────────────────────────

const SAMPLES = ["retail", "realestate", "household-budget", "diary", "english-learning", "english-learning-tailwind"];

describe.each(SAMPLES)("同梱のサンプル %s を写して移す・戻す", (sample) => {
  let root = "";
  let before: Record<string, unknown> = {};
  let beforeValidation: Record<string, string> = {};
  beforeAll(async () => {
    root = await copySample(sample);
    clearFileSummariesForTest();
    before = await observe(root);
    beforeValidation = await exportValidation(root);
  }, 120_000);

  it("予行は何も書かない。移すと、設計のファイルの差分は order の 1 行だけ (ビュー定義の名前・処理フローの種別などはファイルの値のまま)", async () => {
    const dry = await migrateStorage(root, "split", { only: ["entity-lists"] });
    expect(dry.dryRun).toBe(true);
    expect(git(root, "status", "--porcelain")).toBe("");
    const r = await migrateStorage(root, "split", { only: ["entity-lists"], apply: true });
    expect(r.blocked).toBe(false);
    const diff = git(root, "diff", "-U0", "--", ".", ":!harmony.json");
    const changed = diff.split("\n").filter((l) => /^[-+](?![-+])/.test(l));
    expect(changed.length).toBeGreaterThan(0);
    for (const l of changed) expect(l).toMatch(/^\+\s+"order": \d+,?$/);
    // 一覧とファイルの違いは、画面のほかはファイルの値 (違いは全部返りに出る)
    const report = r.results[0] as Rec;
    for (const d of report.differences) if (d.listKey !== "screens") expect(d.used).toBe("file");
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "migrated");
  }, 120_000);

  it("harmony.json は一覧を持たず、形の印に entity-lists が付く。前の版 (entity-lists を知らない) は断る", async () => {
    const raw = await readJson(path.join(root, "harmony.json"));
    for (const k of ["screens", "tables", "processFlows", "views", "viewDefinitions", "sequences", "pageLayouts"]) expect(raw.entities?.[k]).toBeUndefined();
    expect(raw.storageFormat.split).toContain("entity-lists");
    expect(checkWorkspaceFormat(raw, { knownSplits: [] })?.code).toBe("storage-format-unknown-split");
    expect(checkWorkspaceFormat(raw)).toBeNull();
  });

  it("MCP の読み取り (一覧・文脈・点検) と書き出し (設計書・DDL・テスト観点・入力の検証) の中身が、移す前と同じ", async () => {
    clearFileSummariesForTest();
    const after = await observe(root);
    for (const k of Object.keys(before)) expect(after[k], k).toEqual(before[k]);
    expect(await exportValidation(root)).toEqual(beforeValidation);
    // 開いただけ・読んだだけ (MCP の読み取り・点検・書き出し) では、新しい形のファイルを 1 文字も変えない
    expect(git(root, "status", "--porcelain")).toBe("");
  }, 120_000);

  it("前の形に戻すと、設計のファイルは 1 文字も元と変わらず、読み取りも同じ。2 回目の行って戻すは harmony.json も 1 文字も変わらない", async () => {
    const r = await migrateStorage(root, "single", { only: ["entity-lists"], apply: true });
    expect(r.blocked).toBe(false);
    expect(git(root, "diff", "--stat", "HEAD~1", "--", ".", ":!harmony.json")).toBe("");
    const raw = await readJson(path.join(root, "harmony.json"));
    expect(raw.storageFormat).toBeUndefined();
    clearFileSummariesForTest();
    const after = await observe(root);
    for (const k of Object.keys(before)) expect(after[k], k).toEqual(before[k]);
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "round1");
    await migrateStorage(root, "split", { only: ["entity-lists"], apply: true });
    await migrateStorage(root, "single", { only: ["entity-lists"], apply: true });
    expect(git(root, "status", "--porcelain")).toBe("");
  }, 120_000);
});

// ── 一覧の保存の 3 方向の比べ ──────────────────────────────────────────────────

/** 画面がしたのと同じ: 読み出し (loadProject) を JSON にして持ち、読んだときの写しを添えて保存する (saveProject) */
async function uiLoad(root: string): Promise<{ project: Rec; base: unknown }> {
  const p = (await readProjectWithUnregistered(root)).project;
  const json = JSON.parse(JSON.stringify(p)) as Rec;
  return { project: json, base: snapshotEntityLists(json) };
}
async function uiSave(root: string, ui: { project: Rec; base: unknown }): Promise<Rec> {
  let reply: Rec = {};
  await projectHandlers.saveProject!({
    params: { project: structuredClone(ui.project), base: ui.base }, root: () => root, wsId: () => "w", clientId: "c",
    respond: (r: unknown) => { reply = r as Rec; }, respondError: (m: string) => { throw new Error(m); },
    bridge: { broadcast: () => undefined },
  } as never);
  return reply;
}
const screenFile = async (root: string, id: string) => readJson(path.join(await dataDirOf(root), "screens", `${id}.json`));
const listIds = (p: Rec, key = "screens") => (p.entities[key] as Rec[]).map((e) => e.id);
const moveToEnd = (p: Rec, id: string, key = "screens") => {
  const list = p.entities[key] as Rec[];
  const i = list.findIndex((e) => e.id === id);
  const [x] = list.splice(i, 1);
  list.push(x);
  list.forEach((e, k) => { e.no = k + 1; });
};

describe.each(["split", "single"] as const)("一覧の保存は、読んだときから変えた欄・並びだけを書く (%s の形)", (form) => {
  let root = "";
  beforeAll(async () => {
    root = await copySample("retail");
    if (form === "split") await migrateStorage(root, "split", { only: ["entity-lists"], apply: true });
    clearFileSummariesForTest();
  }, 60_000);

  it("更新日時を変えずに画面のファイルの名前を直す (git の取り込み・手の直し) → 前に開いていた画面の一覧・画面フローで別の画面を動かして保存 → 直した名前が残る", async () => {
    const ui = await uiLoad(root);
    const file = path.join(await dataDirOf(root), "screens", "cart.json");
    const doc = await readJson(file);
    await writeJsonRaw(file, { ...doc, name: "カート (外で直した)" }); // 更新日時はそのまま
    moveToEnd(ui.project, "dashboard");
    await uiSave(root, ui);
    expect((await screenFile(root, "cart")).name).toBe("カート (外で直した)");
    const now = (await readProject(root)) as Rec;
    if (form === "split") {
      expect(listIds(now).at(-1)).toBe("dashboard"); // 並べ替えは書いた
      expect((now.entities.screens as Rec[]).find((e) => e.id === "cart")!.name).toBe("カート (外で直した)");
    }
  });

  it("人と AI: AI が MCP で画面の名前を直したあと、古い画面フローの保存 (別の所の直し) は AI の直しを戻さない", async () => {
    const ui = await uiLoad(root);
    const m = await mcpOn(root);
    try { await m.call("update_screen", { screenId: "order-list", name: "注文一覧 (AI が直した)" }); } finally { await m.close(); }
    (ui.project.entities.screens as Rec[]).find((e) => e.id === "product-search")!.path = "/products/find";
    await uiSave(root, ui);
    expect((await screenFile(root, "order-list")).name).toBe("注文一覧 (AI が直した)");
    expect((await screenFile(root, "product-search")).path).toBe("/products/find"); // 人の直しも書いた
  });

  it("人 2 人: 1 人目が画面 A の名前を、2 人目 (前に開いた) が画面 B の名前を直して保存 → 両方残る", async () => {
    const h1 = await uiLoad(root), h2 = await uiLoad(root);
    (h1.project.entities.screens as Rec[]).find((e) => e.id === "store-master")!.name = "店舗マスタ (1 人目)";
    await uiSave(root, h1);
    (h2.project.entities.screens as Rec[]).find((e) => e.id === "customer-master")!.name = "顧客マスタ (2 人目)";
    await uiSave(root, h2);
    expect((await screenFile(root, "store-master")).name).toBe("店舗マスタ (1 人目)");
    expect((await screenFile(root, "customer-master")).name).toBe("顧客マスタ (2 人目)");
    const now = (await readProjectWithUnregistered(root)).project as Rec;
    const names = Object.fromEntries((now.entities.screens as Rec[]).map((e) => [e.id, e.name]));
    expect(names["store-master"]).toBe("店舗マスタ (1 人目)");
    expect(names["customer-master"]).toBe("顧客マスタ (2 人目)");
  });

  it("画面フロー・画面の一覧で名前・種別・URL を変える → その画面を画面デザイナで保存 → 一覧も画面のファイルも新しい値のまま (前の形の不具合の直し)", async () => {
    const ui = await uiLoad(root);
    const row = (ui.project.entities.screens as Rec[]).find((e) => e.id === "inventory-list")!;
    Object.assign(row, { name: "在庫の一覧 (改名)", kind: "search", path: "/stock" });
    await uiSave(root, ui);
    const f = await screenFile(root, "inventory-list");
    expect([f.name, f.kind, f.path]).toEqual(["在庫の一覧 (改名)", "search", "/stock"]);
    // 画面デザイナの保存 (項目と部品の木の保存 → 一覧の要約をファイルからそろえる)
    await writeScreenItems("inventory-list", { items: f.items ?? [], ...(f.layout ? { layout: f.layout } : {}) }, root);
    await syncRegistryEntry(root, "screen-item", "inventory-list");
    const now = (await readProjectWithUnregistered(root)).project as Rec;
    const entry = (now.entities.screens as Rec[]).find((e) => e.id === "inventory-list")!;
    expect([entry.name, entry.kind, entry.path]).toEqual(["在庫の一覧 (改名)", "search", "/stock"]);
  });

  it("読んだときの写しが無い保存は、ファイルの値を正として違いを書かず、知らせる", async () => {
    const p = (await readProjectWithUnregistered(root)).project as Rec;
    const json = JSON.parse(JSON.stringify(p)) as Rec;
    (json.entities.tables as Rec[]).find((e) => e.id === "cart")!.name = "古い名前";
    const reply = await uiSave(root, { project: json, base: undefined });
    expect((await readJson(path.join(await dataDirOf(root), "tables", "cart.json"))).name).toBe("カート");
    if (form === "split") expect(String(reply.warnings ?? "")).toContain("ファイルの値を正として");
  });
});

// ── 新しい形の書き方 ───────────────────────────────────────────────────────────

describe("新しい形: 設計の保存は、その設計のファイルだけを書く (order を振る・残す)", () => {
  let root = "";
  beforeAll(async () => { root = await copySample("retail"); await migrateStorage(root, "split", { only: ["entity-lists"], apply: true }); }, 60_000);

  it("新しい設計は、その種類のいまの最大の次の 10 の倍数。order の無い保存はいまの order を残す。harmony.json は書かない", async () => {
    const hj = await fs.readFile(path.join(root, "harmony.json"), "utf-8");
    const dd = await dataDirOf(root);
    const orders = await Promise.all((await fs.readdir(path.join(dd, "tables"))).map(async (f) => (await readJson(path.join(dd, "tables", f))).order as number));
    await writeTable("new-table", { id: "new-table", name: "新しい表", physicalName: "new_table", columns: [], createdAt: "2026-12-25T00:00:00.000Z", updatedAt: "2026-12-25T00:00:00.000Z" }, root);
    expect((await readJson(path.join(dd, "tables", "new-table.json"))).order).toBe(Math.max(...orders) + 10);
    const cart = await readJson(path.join(dd, "tables", "cart.json"));
    const { order: _o, ...noOrder } = cart; void _o;
    await writeTable("cart", { ...noOrder, comment: "直した" }, root);
    expect((await readJson(path.join(dd, "tables", "cart.json"))).order).toBe(cart.order);
    expect(await fs.readFile(path.join(root, "harmony.json"), "utf-8")).toBe(hj);
    const p = (await readProject(root)) as Rec;
    expect(listIds(p, "tables").at(-1)).toBe("new-table");
    expect((p.entities.tables as Rec[]).map((e) => e.no)).toEqual((p.entities.tables as Rec[]).map((_, i) => i + 1));
  });

  it("画面フローで足しただけの画面 (一覧の行だけ) は、画面のファイルができ、足した位置に並ぶ", async () => {
    const ui = await uiLoad(root);
    const list = ui.project.entities.screens as Rec[];
    list.splice(1, 0, { id: "added-screen", no: 0, name: "足した画面", kind: "form", purpose: "gadget", path: "", hasDesign: false, updatedAt: "2026-12-25T00:00:00.000Z" });
    list.forEach((e, i) => { e.no = i + 1; });
    await uiSave(root, ui);
    const f = await screenFile(root, "added-screen");
    expect([f.name, f.kind, f.purpose]).toEqual(["足した画面", "form", "gadget"]);
    expect(listIds((await readProject(root)) as Rec)[1]).toBe("added-screen");
  });
});

describe("読めない設計のファイルが 1 つあっても、一覧に「読めない」と出て、ほかは動く", () => {
  it("一覧に id で出て unreadable が付き、点検は error を出し、一覧の保存はそのファイルに書かない", async () => {
    const root = await copySample("retail");
    await migrateStorage(root, "split", { only: ["entity-lists"], apply: true });
    const file = path.join(await dataDirOf(root), "tables", "cart.json");
    await fs.writeFile(file, "{ 壊れた");
    const p = (await readProject(root)) as Rec;
    const row = (p.entities.tables as Rec[]).find((e) => e.id === "cart")!;
    expect(row).toMatchObject({ id: "cart", name: "cart", unreadable: true });
    expect(typeof row.updatedAt).toBe("string");
    expect((p.entities.tables as Rec[]).filter((e) => !e.unreadable).length).toBe((p.entities.tables as Rec[]).length - 1);
    const issues = await collectEntityListStorageIssues(root);
    expect(issues.some((i) => i.severity === "error" && i.message.includes("tables/cart.json"))).toBe(true);
    const ui = await uiLoad(root);
    moveToEnd(ui.project, "cart", "tables");
    await uiSave(root, ui);
    expect(await fs.readFile(file, "utf-8")).toBe("{ 壊れた");
    const m = await mcpOn(root);
    try { expect(await m.call("list_tables", {})).toContain("order"); } finally { await m.close(); }
  }, 60_000);
});

describe("両方の形があるとき (移す前に作った枝を取り込んだ)", () => {
  it("読めるが、一覧の保存と設計の保存・削除を断り、点検で知らせる。移す命令をもう一度流すと片付く", async () => {
    const root = await copySample("retail");
    const old = await readJson(path.join(root, "harmony.json"));
    await migrateStorage(root, "split", { only: ["entity-lists"], apply: true });
    const hj = await readJson(path.join(root, "harmony.json"));
    await writeJsonRaw(path.join(root, "harmony.json"), { ...hj, entities: { ...hj.entities, tables: [...old.entities.tables, { id: "old-branch-table", no: 99, name: "前の枝の表", updatedAt: "2026-12-25T00:00:00.000Z" }] } });
    clearFileSummariesForTest();
    const p = (await readProject(root)) as Rec;
    expect(listIds(p, "tables")).toContain("old-branch-table");
    expect((await collectEntityListStorageIssues(root)).some((i) => i.message.includes("両方にあります"))).toBe(true);
    await expect(writeProject(p, root)).rejects.toBeInstanceOf(EntityListsBothFormsError);
    await expect(writeTable("cart", await readJson(path.join(await dataDirOf(root), "tables", "cart.json")), root)).rejects.toBeInstanceOf(EntityListsBothFormsError);
    await expect(deleteTable("cart", root)).rejects.toBeInstanceOf(EntityListsBothFormsError);
    const dry = await migrateStorage(root, "split", { only: ["entity-lists"] });
    expect(dry.blocked).toBe(true); // ファイルの無い一覧の行 (画面のほか) は移せない
    const raw = await readProjectRaw(root) as Rec;
    raw.entities.tables = (raw.entities.tables as Rec[]).filter((e) => e.id !== "old-branch-table");
    await writeJsonRaw(path.join(root, "harmony.json"), raw);
    const r = await migrateStorage(root, "split", { only: ["entity-lists"], apply: true });
    expect(r.blocked).toBe(false);
    expect((await readJson(path.join(root, "harmony.json"))).entities?.tables).toBeUndefined();
    await writeTable("cart", await readJson(path.join(await dataDirOf(root), "tables", "cart.json")), root);
  }, 60_000);
});

// ── git の取り込み ─────────────────────────────────────────────────────────────

describe("2 つの枝で別々の設計を足す・直す・消す・並べ替えても、git の取り込みで harmony.json がぶつからない", () => {
  async function branches(form: "split" | "single"): Promise<{ conflicted: boolean; files: string }> {
    const root = await copySample("retail");
    if (form === "split") { await migrateStorage(root, "split", { only: ["entity-lists"], apply: true }); git(root, "add", "-A"); git(root, "commit", "-q", "-m", "migrated"); }
    const dd = await dataDirOf(root);
    const tbl = (id: string, name: string) => ({ id, name, physicalName: id.replace(/-/g, "_"), columns: [], createdAt: "2026-12-25T00:00:00.000Z", updatedAt: "2026-12-25T00:00:00.000Z" });
    const step = async (branch: string, run: () => Promise<void>) => {
      git(root, "checkout", "-q", "main"); git(root, "checkout", "-q", "-b", branch);
      clearFileSummariesForTest();
      await run();
      git(root, "add", "-A"); git(root, "commit", "-q", "-m", branch);
    };
    await step("a", async () => {
      await writeTable("table-a", tbl("table-a", "枝 a の表"), root); // 足す
      const t = await readJson(path.join(dd, "tables", "order.json")); await writeTable("order", { ...t, comment: "枝 a" }, root); // 直す
      const ui = await uiLoad(root); moveToEnd(ui.project, "dashboard"); await uiSave(root, ui); // 並べ替える
    });
    await step("b", async () => {
      await writeTable("table-b", tbl("table-b", "枝 b の表"), root); // 足す
      const t = await readJson(path.join(dd, "tables", "cart.json")); await writeTable("cart", { ...t, comment: "枝 b" }, root); // 直す
      await deleteTable("store-master", root); // 消す
      const ui = await uiLoad(root); moveToEnd(ui.project, "cart-item", "tables"); await uiSave(root, ui); // 並べ替える
    });
    try { git(root, "merge", "-q", "--no-edit", "a"); return { conflicted: false, files: "" }; }
    catch { return { conflicted: true, files: git(root, "diff", "--name-only", "--diff-filter=U") }; }
  }
  it("新しい形: ぶつからない", async () => {
    expect(await branches("split")).toEqual({ conflicted: false, files: "" });
  }, 60_000);
  it("前の形: harmony.json がぶつかる (比べのため)", async () => {
    const r = await branches("single");
    expect(r.conflicted).toBe(true);
    expect(r.files).toContain("harmony.json");
  }, 60_000);
});

// ── 移す途中で止まる・移すあいだのほかの書き込み ─────────────────────────────

describe("移す途中で止まっても失わない・移すあいだのほかの書き込みは断る", () => {
  it("order を半分だけ書いて止まった (印は前のまま) ワークスペースは前の形として読め、もう一度流すと移る", async () => {
    const root = await copySample("retail");
    const before = (await readProjectWithUnregistered(root)).project as Rec;
    const dd = await dataDirOf(root);
    const files = (await fs.readdir(path.join(dd, "tables"))).slice(0, 3);
    for (const [i, f] of files.entries()) { const d = await readJson(path.join(dd, "tables", f)); await writeJsonRaw(path.join(dd, "tables", f), { ...d, order: i * 10 }); }
    clearFileSummariesForTest();
    const mid = (await readProjectWithUnregistered(root)).project as Rec;
    expect(listIds(mid, "tables")).toEqual(listIds(before, "tables"));
    await migrateStorage(root, "split", { only: ["entity-lists"], apply: true });
    clearFileSummariesForTest();
    const after = (await readProject(root)) as Rec;
    for (const k of ["screens", "tables", "processFlows"]) expect(listIds(after, k)).toEqual(listIds(before, k));
  }, 60_000);

  it("移す最中のほかの書き込みは、移し終わるまで待って書かれる (断られない)。終わったあとは新しい形で、どの設計も失わない", async () => {
    const root = await copySample("retail");
    const dd = await dataDirOf(root);
    const results: string[] = [];
    let stop = false;
    const writer = (async () => {
      let k = 0;
      while (!stop) {
        try {
          const t = await readJson(path.join(dd, "tables", "cart.json"));
          await writeTable("cart", { ...t, comment: `書き込み ${k++}` }, root);
          results.push("ok");
        } catch (e) { results.push(String((e as Error).message).includes(MIGRATING_MARK) ? "refused" : `other: ${(e as Error).message}`); }
        await new Promise((r) => setTimeout(r, 1));
      }
    })();
    const r = await migrateStorage(root, "split", { only: ["entity-lists"], apply: true });
    stop = true;
    await writer;
    expect(r.blocked).toBe(false);
    expect(results.filter((x) => x !== "ok")).toEqual([]);
    expect(results.length).toBeGreaterThan(0);
    clearFileSummariesForTest();
    const raw = await readJson(path.join(root, "harmony.json"));
    expect(raw.storageFormat.split).toContain("entity-lists");
    const p = (await readProject(root)) as Rec;
    expect(listIds(p, "tables")).toContain("cart");
    expect((await readJson(path.join(dd, "tables", "cart.json"))).order).toEqual(expect.any(Number));
  }, 60_000);
});

describe("読んだときの写し (ENTITY_LISTS_BASE) は JSON に出ない", () => {
  it("readProject の返りに付き、展開で写り、JSON にすると消える", async () => {
    const root = await copySample("retail");
    const p = (await readProject(root)) as Rec;
    expect(Object.keys(p)).not.toContain(String(ENTITY_LISTS_BASE));
    expect(JSON.stringify(p)).not.toContain("harmony.entityListsBase");
    expect((p as Record<symbol, unknown>)[ENTITY_LISTS_BASE]).toBeTruthy();
    expect(({ ...p } as Record<symbol, unknown>)[ENTITY_LISTS_BASE]).toBeTruthy();
    expect(JSON.stringify(attachEntityListsBase({ a: 1 }, { screens: [] }))).toBe('{"a":1}');
  });
});

// ── 移すときの一覧とファイルの違いの決まり (画面の例外・両方の形・既定の値・番号) ──────────────

describe("移すときの、一覧とファイルで違う値の決まり", () => {
  const hjOf = (root: string) => path.join(root, "harmony.json");
  const screenRow = (hj: Rec, id: string) => (hj.entities.screens as Rec[]).find((e) => e.id === id)!;

  it("前の形から移す: 画面は名前・種別・URL・まとまり・ページレイアウト・用途を一覧の値、成熟度はファイルの値。違いは used つきで全部返り、使わなかった側の版の場所も返る", async () => {
    const root = await copySample("retail");
    const hj = await readJson(hjOf(root));
    const file = await screenFile(root, "cart");
    Object.assign(screenRow(hj, "cart"), { name: "カート (一覧で改名)", kind: "list", path: "/basket", maturity: "draft" });
    await writeJsonRaw(hjOf(root), hj);
    const dry = (await migrateStorage(root, "split", { only: ["entity-lists"] })).results[0] as Rec;
    const diffs = (dry.differences as Rec[]).filter((d) => d.listKey === "screens" && d.id === "cart");
    expect(Object.fromEntries(diffs.map((d) => [d.field, d.used]))).toEqual({ name: "list", kind: "list", path: "list", ...(file.maturity !== "draft" ? { maturity: "file" } : {}) });
    const r = (await migrateStorage(root, "split", { only: ["entity-lists"], apply: true })).results[0] as Rec;
    const after = await screenFile(root, "cart");
    expect([after.name, after.kind, after.path, after.maturity]).toEqual(["カート (一覧で改名)", "list", "/basket", file.maturity]);
    expect(r.differences).toEqual(dry.differences);
    const places = (r.backups as Rec[]).map((b) => String(b.file));
    expect(places).toContain("screens/cart.json"); // 一覧の値を残した欄の、ファイルの前の値の版
    expect(places).toContain("harmony.json"); // ファイルの値を残した欄の、一覧の前の値の版
  }, 60_000);

  it("両方の形から移し直す: 画面もファイルの値 (新しい形で直した名前が、取り込みで戻った前の枝の一覧の値に戻らない)。読むときもファイルの値を見せる", async () => {
    const root = await copySample("diary");
    const old = await readJson(hjOf(root));
    await migrateStorage(root, "split", { only: ["entity-lists"], apply: true });
    const id = (old.entities.screens as Rec[])[0].id as string;
    const ui = await uiLoad(root);
    (ui.project.entities.screens as Rec[]).find((e) => e.id === id)!.name = "新しい形で改名";
    await uiSave(root, ui);
    expect((await screenFile(root, id)).name).toBe("新しい形で改名");
    const hj = await readJson(hjOf(root));
    await writeJsonRaw(hjOf(root), { ...hj, entities: { ...hj.entities, screens: old.entities.screens } }); // 前の枝の一覧が戻った
    clearFileSummariesForTest();
    expect(((await readProject(root)) as Rec).entities.screens.find((e: Rec) => e.id === id).name).toBe("新しい形で改名");
    const r = (await migrateStorage(root, "split", { only: ["entity-lists"], apply: true })).results[0] as Rec;
    expect(r.from).toBe("both");
    expect((await screenFile(root, id)).name).toBe("新しい形で改名");
    for (const d of r.differences as Rec[]) expect(d.used).toBe("file");
  }, 60_000);

  it("画面の用途の既定の値 (page) は、ファイルに無ければ書き足さない (差分は order の 1 行だけ・戻すと 1 文字も違わない)", async () => {
    const root = await copySample("retail");
    const hj = await readJson(hjOf(root));
    const dd = await dataDirOf(root);
    const f = await screenFile(root, "inventory-list");
    delete f.purpose;
    await writeJsonRaw(path.join(dd, "screens", "inventory-list.json"), f);
    screenRow(hj, "inventory-list").purpose = "page";
    await writeJsonRaw(hjOf(root), hj);
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "page");
    const r = (await migrateStorage(root, "split", { only: ["entity-lists"], apply: true })).results[0] as Rec;
    expect((r.differences as Rec[]).some((d) => d.field === "purpose")).toBe(false);
    expect((await screenFile(root, "inventory-list")).purpose).toBeUndefined();
    await migrateStorage(root, "single", { only: ["entity-lists"], apply: true });
    expect(git(root, "diff", "--stat", "--", ".", ":!harmony.json")).toBe("");
  }, 60_000);

  it("一覧の番号に欠番があると、予行が「番号が変わる設計の数」を返す (並びは同じ)", async () => {
    const root = await copySample("retail");
    const hj = await readJson(hjOf(root));
    (hj.entities.tables as Rec[]).forEach((t, i) => { t.no = i < 2 ? i + 1 : i + 3; }); // 3・4 が欠番
    await writeJsonRaw(hjOf(root), hj);
    const dry = (await migrateStorage(root, "split", { only: ["entity-lists"] })).results[0] as Rec;
    expect(dry.renumbered).toEqual({ tables: (hj.entities.tables as Rec[]).length - 2 });
  }, 60_000);
});

describe("新しい形: 欄の少ない行を足す一覧の保存は、画面のファイルの既定の欄を消さない", () => {
  it("読んだ写しつきで { id, no, name, updatedAt } だけの行を足すと、画面のファイルに種別 (other)・URL (\"\") が残る", async () => {
    const root = await copySample("diary");
    await migrateStorage(root, "split", { only: ["entity-lists"], apply: true });
    const ui = await uiLoad(root);
    const list = ui.project.entities.screens as Rec[];
    list.push({ id: "min-row", no: list.length + 1, name: "最小の行", updatedAt: "2026-12-25T00:00:00.000Z" });
    await uiSave(root, ui);
    const f = await screenFile(root, "min-row");
    expect([f.name, f.kind, f.path]).toEqual(["最小の行", "other", ""]);
  }, 60_000);
});
