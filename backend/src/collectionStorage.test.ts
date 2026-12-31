/**
 * 画面の遷移・画面フローの配置・ER 図の配置を 1 件 1 ファイルで保存する形 (#1831。docs/spec/diagram-layout-storage.md)。
 * - 同梱のサンプル全部を写して移す: 前の形のファイルの差分は集まりを外す行だけ / MCP の読み取りと書き出しの中身が移す前と同じ / 戻すと 1 文字も違わない / 前の版は断る
 * - 2 つの枝で別々の画面・テーブルの箱を動かす・別々の遷移を足す・直す・消すを行っても、git の取り込みでぶつからない (前の形はぶつかる)
 * - 書き込みは 3 方向 (読んだときの全体から変えた所だけ): 古い画面の保存で、AI・外の直しを戻さない
 * - 両方の形があるときは読めるが保存を断り、点検で知らせる / 移す途中で止まっても失わない / 移すあいだのほかの書き込みは待つ
 * - 版 (1 件・全体) を戻せる / 改名が 1 件のファイルにも届く / 外の書き換えを知らせる / 移す道具の返りは既定で短い
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { checkWorkspaceFormat, snapshotEntityLists, attachEntityListsBase } from "@harmony/shared";
import { createMcpServer } from "./mcpServer.js";
import { connect as wsConnect, disconnect as wsDisconnect, setActivePath } from "./workspaceState.js";
import { readErLayout, readProject, readScreenFlowPositions, writeErLayout, writeProject, writeScreenFlowPositions } from "./projectStorage.js";
import { migrateStorage, MIGRATION_FILES_SHOWN } from "./storageMigration.js";
import { collectDiagramStorageIssues } from "./schemaIssues.js";
import { CollectionBothFormsError, clearCollectionCache, readCollectionStore } from "./collectionStorage.js";
import { listEntityVersions, restoreEntityVersionToFile } from "./fileVersions.js";
import { classifyChangedPath } from "./externalChanges.js";
import { tableHandlers } from "./wsHandlers/table.js";
import { projectHandlers } from "./wsHandlers/project.js";
import { ER_LAYOUT_DEF, SCREEN_FLOW_POSITIONS_DEF, SCREEN_TRANSITIONS_DEF } from "@harmony/shared";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = path.join(os.tmpdir(), `diagram-split-${process.pid}-${Date.now()}`);
type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- 試験で JSON を自由に辿るため
let n = 0;
const KINDS = ["screen-transitions", "screen-flow-positions", "er-layout"];

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });

/** 同梱のサンプルを写す (作業用のフォルダは写さない)。ER 図の配置が無いサンプルには、テーブルの位置と関連を足す (試験の入力)。git で元を残す */
async function copySample(name: string, opts: { erLayout?: boolean } = {}): Promise<string> {
  const root = path.join(BASE, `${name}-${++n}`);
  await fs.cp(path.join(REPO, "examples", name), root, { recursive: true, filter: (p) => !p.split(path.sep).includes("generated") && !p.includes(".harmony-") });
  git(root, "init", "-q");
  await fs.writeFile(path.join(root, ".gitignore"), ".harmony-*/\n.edit-sessions*/\n");
  const dd = await dataDirOf(root);
  if (opts.erLayout !== false && !(await exists(path.join(dd, "er-layout.json")))) {
    const tables = (await fs.readdir(path.join(dd, "tables")).catch(() => [] as string[])).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
    if (tables.length >= 2) {
      const positions = Object.fromEntries(tables.map((t, i) => [t, { x: 40 + (i % 4) * 260, y: 40 + Math.floor(i / 4) * 200 }]));
      await fs.writeFile(path.join(dd, "er-layout.json"), `${JSON.stringify({
        $schema: "../../../schemas/v3/er-layout.v3.schema.json", positions,
        logicalRelations: [{ id: "rel-a", sourceTableId: tables[0], targetTableId: tables[1], cardinality: "one-to-many", label: "試験の関連" }],
        updatedAt: "2026-12-01T00:00:00.000Z",
      }, null, 2)}\n`);
    }
  }
  git(root, "add", "-A"); git(root, "commit", "-q", "-m", "base");
  clearCollectionCache();
  return root;
}
const exists = (p: string) => fs.access(p).then(() => true, () => false);
const dataDirOf = async (root: string) => path.join(root, (JSON.parse(await fs.readFile(path.join(root, "harmony.json"), "utf-8")) as Rec).dataDir);
const readJson = async (abs: string): Promise<Rec> => JSON.parse(await fs.readFile(abs, "utf-8"));
const writeJsonRaw = (abs: string, v: unknown) => fs.writeFile(abs, `${JSON.stringify(v, null, 2)}\n`);
const migrate = (root: string, to: "split" | "single", apply = true, only: string[] = KINDS) => migrateStorage(root, to, { only, apply, listFiles: true });

/** MCP (メモリ上の transport) で 1 つのワークスペースにつなぐ */
async function mcpOn(root: string): Promise<{ call: (name: string, args?: Rec) => Promise<string>; close: () => Promise<void> }> {
  const session = `dg-${process.pid}-${++n}`;
  wsConnect(session);
  setActivePath(session, root);
  const server = createMcpServer(session);
  const client = new Client({ name: session, version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return {
    call: async (name, args = {}) => {
      const r = await client.callTool({ name: `designer__${name}`, arguments: args }) as { isError?: boolean; content: Array<{ text: string }> };
      if (r.isError) throw new Error(`${name}: ${r.content.map((c) => c.text).join("\n").slice(0, 800)}`);
      return r.content.map((c) => c.text).join("\n");
    },
    close: async () => { await client.close(); await server.close(); wsDisconnect(session); },
  };
}

/** 版の印・時刻・場所を外して比べる */
function normalize(text: string, root: string): unknown {
  let v: unknown;
  try { v = JSON.parse(text); } catch { return text.split(root).join("<WS>"); }
  const strip = (x: unknown): unknown => {
    if (Array.isArray(x)) return x.map(strip);
    if (x && typeof x === "object") {
      const out: Rec = {};
      for (const [k, val] of Object.entries(x as Rec)) {
        if (["_version", "version", "versions", "baseVersion", "generatedAt", "exportedAt", "at", "recentChanges", "modifiedAt"].includes(k)) continue;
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
    const project = await readProject(root) as Rec;
    const screens = (project.entities?.screens ?? []) as Rec[];
    const tables = (project.entities?.tables ?? []) as Rec[];
    const reads: Array<[string, Rec]> = [
      ["get_flow", {}], ["list_screens", {}], ["get_er_layout", {}], ["get_er_diagram", {}], ["generate_er_mermaid", {}], ["get_design_part", { kind: "erLayout", path: "" }],
      ["get_project_context", {}], ["generate_ddl", { dialect: "postgresql" }], ["get_test_viewpoints", {}], ["check_design", {}], ["analyze_design", { kind: "impact", entityType: "screen", id: String(screens[0]?.id ?? "x") }],
    ];
    if (screens[0]) reads.push(["find_references", { entityType: "screen", id: String(screens[0].id) }], ["rename_entity", { entityType: "screen", oldId: String(screens[0].id), newId: "zz-renamed-probe" }]);
    if (tables[0]) reads.push(["find_references", { entityType: "table", id: String(tables[0].id) }], ["rename_entity", { entityType: "table", oldId: String(tables[0].id), newId: "zz-renamed-probe" }]);
    for (const [name, args] of reads) {
      let text: string;
      try { text = await m.call(name, args); } catch (e) { text = `ERROR ${(e as Error).message}`; }
      const v = normalize(text, root) as Rec;
      // 改名の予行の fileRenames: 新しい形では、名前が id の位置のファイル (screen-flow-positions/positions/・er-layout/positions/) の名前の変更が増える
      // (仕様書 5 章に書いた、移す前と後で違う唯一の所)。それを除いて比べる
      if (name === "rename_entity" && v && Array.isArray(v.fileRenames)) v.fileRenames = v.fileRenames.filter((f: Rec) => !/^(screen-flow-positions|er-layout)\/positions\//.test(String(f.from)));
      out[`${name}:${JSON.stringify(args)}`] = v;
    }
    out.export_design_document = normalize(await m.call("export_design_document", { format: "html" }), root);
    return out;
  } finally { await m.close(); }
}

/** コマンドの書き出し (入力の検証のコード・設計書の HTML・テスト観点)・点検の結果 */
async function exportByCommands(root: string): Promise<Record<string, string>> {
  const out = path.join(BASE, `cmd-${++n}`);
  execFileSync("node", [path.join(REPO, "scripts/export-validation.mjs"), root, "--out", path.join(out, "validation")], { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] });
  execFileSync("node", [path.join(REPO, "scripts/export-design-doc.mjs"), root, "--out", path.join(out, "doc.html")], { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] });
  const files: Record<string, string> = {};
  const walk = async (d: string) => { for (const e of await fs.readdir(d, { withFileTypes: true })) { const a = path.join(d, e.name); if (e.isDirectory()) await walk(a); else files[path.relative(out, a)] = (await fs.readFile(a, "utf-8")).replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z?/g, "<時刻>").replace(/版 <b>[0-9a-f]{7,40}<\/b>/g, "版 <b>(git のコミット)</b>"); } };
  await walk(out);
  const run = (args: string[]) => { try { return execFileSync("node", args, { cwd: REPO, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }); } catch (e) { return String((e as { stdout?: string }).stdout ?? ""); } };
  files["check-design"] = run([path.join(REPO, "scripts/check-design.mjs"), root, "--json"]).split(root).join("<WS>");
  files["export-tests"] = run([path.join(REPO, "scripts/export-test-viewpoints.mjs"), root, "--format", "json"]).split(root).join("<WS>");
  return files;
}

afterAll(async () => { await fs.rm(BASE, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

// ── 同梱のサンプル全部 ─────────────────────────────────────────────────────────

const SAMPLES = ["retail", "realestate", "household-budget", "diary", "english-learning", "english-learning-tailwind"];

describe.each(SAMPLES)("同梱のサンプル %s を写して移す・戻す", (sample) => {
  let root = "";
  let before: Record<string, unknown> = {};
  let beforeCmd: Record<string, string> = {};
  beforeAll(async () => {
    root = await copySample(sample);
    before = await observe(root);
    beforeCmd = await exportByCommands(root);
    expect(git(root, "status", "--porcelain")).toBe("");
  }, 240_000);

  it("予行は何も書かない。移すと、前の形のファイルの差分は集まりを外す行だけ、harmony.json は印 (と遷移を外す行) だけ、1 件ずつのファイルができる", async () => {
    const dry = await migrate(root, "split", false);
    expect(dry.dryRun).toBe(true);
    expect(git(root, "status", "--porcelain")).toBe("");
    const r = await migrate(root, "split");
    expect(r.blocked).toBe(false);
    for (const x of r.results as Rec[]) { expect(x.from).toBe("single"); expect(x.differences).toEqual([]); }
    // 前の形のファイル: 消える行と、集まりの欄を中身の無い {} / [] にした 1 行だけ。harmony.json は印の行が足されるほかは同じ
    for (const f of ["harmony/screen-flow-positions.json", "harmony/er-layout.json"]) {
      const d = git(root, "diff", "-U0", "--", f);
      for (const l of d.split("\n").filter((x) => /^\+(?!\+)/.test(x))) expect(l, f).toMatch(/^\+\s*"(positions|transitions|logicalRelations)": (\{\}|\[\]),?$/);
    }
    const hDiff = git(root, "diff", "-U0", "--", "harmony.json").split("\n").filter((l) => /^\+(?!\+)/.test(l));
    expect(hDiff.join("\n")).toContain("\"storageFormat\"");
    for (const l of hDiff.filter((x) => x.includes("screenTransitions"))) expect(l).toMatch(/^\+\s*"screenTransitions": \[\],?$/);
    // 1 件ずつのファイル: { $schema, order, value } だけ
    const added = git(root, "ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean);
    const counted = (r.results as Rec[]).reduce((s, x) => s + Object.values(x.counts as Record<string, number>).reduce((a, b) => a + b, 0), 0);
    expect(added.length).toBe(counted);
    for (const f of added) {
      expect(f).toMatch(/^harmony\/(screen-transitions\/[^/]+|screen-flow-positions\/(positions|transitions)\/[^/]+|er-layout\/(positions|logical-relations)\/[^/]+)\.json$/);
      expect(Object.keys(await readJson(path.join(root, f)))).toEqual(["$schema", "order", "value"]);
    }
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "migrated");
  }, 120_000);

  it("形の印に 3 つの種類が付く。前の版 (この種類を知らない) は断る", async () => {
    const raw = await readJson(path.join(root, "harmony.json"));
    expect(raw.storageFormat.split).toEqual(KINDS);
    expect(checkWorkspaceFormat(raw, { knownSplits: ["entity-lists", "conventions"] })?.code).toBe("storage-format-unknown-split");
    expect(checkWorkspaceFormat(raw)).toBeNull();
  });

  it("MCP の読み取り (画面フロー・ER 図・文脈・点検・参照元・改名の予行) と書き出し (設計書・DDL・テスト観点・入力の検証・点検のコマンド) の中身が、移す前と同じ。読むだけでは 1 文字も変えない", async () => {
    clearCollectionCache();
    const after = await observe(root);
    for (const k of Object.keys(before)) expect(after[k], k).toEqual(before[k]);
    const afterCmd = await exportByCommands(root);
    expect(Object.keys(afterCmd).sort()).toEqual(Object.keys(beforeCmd).sort());
    for (const k of Object.keys(beforeCmd)) expect(afterCmd[k], k).toBe(beforeCmd[k]);
    expect(git(root, "status", "--porcelain")).toBe("");
  }, 240_000);

  it("前の形に戻すと、harmony.json・screen-flow-positions.json・er-layout.json は 1 文字も元と変わらない。2 回目の行って戻すも同じ", async () => {
    const r = await migrate(root, "single");
    expect(r.blocked).toBe(false);
    expect(git(root, "diff", "--stat", "HEAD~1")).toBe("");
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "round1");
    expect(git(root, "diff", "--stat", "HEAD~2", "HEAD")).toBe("");
    await migrate(root, "split");
    await migrate(root, "single");
    expect(git(root, "status", "--porcelain", "--untracked-files=all")).toBe("");
  }, 120_000);
});

// ── git の取り込み ─────────────────────────────────────────────────────────────

/** 画面の保存と同じ (harmony.json は読んだときの一覧・遷移の写しを添える。配置は読んだときの全体を添える) */
async function saveProjectFromScreen(root: string, project: unknown, base: unknown): Promise<void> {
  await projectHandlers.saveProject!({
    params: { project: structuredClone(project), base: snapshotEntityLists(base) }, root: () => root, wsId: () => "w", clientId: "c",
    respond: () => undefined, respondError: (m: string) => { throw new Error(m); }, bridge: { broadcast: () => undefined },
  } as never);
}
async function savePositionsFromScreen(root: string, data: unknown, base: unknown): Promise<void> {
  await tableHandlers.saveScreenFlowPositions!({
    params: { data: structuredClone(data), base: structuredClone(base) }, root: () => root, wsId: () => "w", clientId: "c",
    respond: () => undefined, respondError: (m: string) => { throw new Error(m); }, bridge: { broadcast: () => undefined },
  } as never);
}
async function saveErFromScreen(root: string, data: unknown, base: unknown): Promise<void> {
  await tableHandlers.saveErLayout!({
    params: { data: structuredClone(data), base: structuredClone(base) }, root: () => root, wsId: () => "w", clientId: "c",
    respond: () => undefined, respondError: (m: string) => { throw new Error(m); }, bridge: { broadcast: () => undefined },
  } as never);
}

describe("2 つの枝で、別々の箱を動かす・別々の遷移を足す・直す・消すを行っても、git の取り込みでぶつからない", () => {
  async function branches(form: "split" | "single"): Promise<{ conflicted: boolean; files: string; root: string }> {
    const root = await copySample("retail");
    if (form === "split") { await migrate(root, "split"); git(root, "add", "-A"); git(root, "commit", "-q", "-m", "split"); }
    const onBranch = async (branch: string, run: () => Promise<void>) => {
      git(root, "checkout", "-q", "main"); git(root, "checkout", "-q", "-b", branch);
      clearCollectionCache();
      await run();
      git(root, "add", "-A"); git(root, "commit", "-q", "-m", branch);
    };
    // 枝 a: 画面の箱 dashboard とテーブルの箱を動かし、AI が遷移を 1 本足し、別の遷移のラベルを直す
    await onBranch("a", async () => {
      const pos = await readScreenFlowPositions(root) as Rec;
      const next = structuredClone(pos); next.positions.dashboard = { ...next.positions.dashboard, x: 999 };
      await savePositionsFromScreen(root, next, pos);
      const er = await readErLayout(root) as Rec;
      const t0 = Object.keys(er.positions)[0];
      const erNext = structuredClone(er); erNext.positions[t0] = { x: 1, y: 2 };
      await saveErFromScreen(root, erNext, er);
      const m = await mcpOn(root);
      try {
        await m.call("add_edge", { source: "dashboard", target: "order-list", label: "枝 a で足した" });
        await m.call("update_edge", { edgeId: "tr-search-to-cart", label: "枝 a で直した" });
      } finally { await m.close(); }
    });
    // 枝 b: 別の画面 cart とテーブルの箱を動かし、画面の保存で遷移を 1 本足し、別の遷移を消す
    await onBranch("b", async () => {
      const pos = await readScreenFlowPositions(root) as Rec;
      const next = structuredClone(pos); next.positions.cart = { ...next.positions.cart, y: 777 };
      await savePositionsFromScreen(root, next, pos);
      const er = await readErLayout(root) as Rec;
      const t1 = Object.keys(er.positions)[1];
      const erNext = structuredClone(er); erNext.positions[t1] = { x: 3, y: 4 };
      await saveErFromScreen(root, erNext, er);
      const project = await readProject(root) as Rec;
      const p = structuredClone(project);
      p.entities.screenTransitions = p.entities.screenTransitions.filter((t: Rec) => t.id !== "tr-cart-to-confirm");
      p.entities.screenTransitions.push({ id: "inventory-list--dashboard", sourceScreenId: "inventory-list", targetScreenId: "dashboard", label: "枝 b で足した", trigger: "click" });
      await saveProjectFromScreen(root, p, project);
    });
    git(root, "checkout", "-q", "main"); git(root, "merge", "-q", "--no-edit", "b");
    try { git(root, "merge", "-q", "--no-edit", "a"); return { conflicted: false, files: "", root }; }
    catch { return { conflicted: true, files: git(root, "diff", "--name-only", "--diff-filter=U"), root }; }
  }

  it("新しい形: ぶつからず、両方の枝の直しが残る", async () => {
    const r = await branches("split");
    expect(r.conflicted, r.files).toBe(false);
    clearCollectionCache();
    const pos = await readScreenFlowPositions(r.root) as Rec;
    expect(pos.positions.dashboard.x).toBe(999);
    expect(pos.positions.cart.y).toBe(777);
    const er = await readErLayout(r.root) as Rec;
    expect(Object.values(er.positions).slice(0, 2)).toEqual([{ x: 1, y: 2 }, { x: 3, y: 4 }]);
    const ts = ((await readProject(r.root)) as Rec).entities.screenTransitions as Rec[];
    expect(ts.find((t) => t.label === "枝 a で足した")).toBeTruthy();
    expect(ts.find((t) => t.id === "inventory-list--dashboard")?.label).toBe("枝 b で足した");
    expect(ts.find((t) => t.id === "tr-search-to-cart")?.label).toBe("枝 a で直した");
    expect(ts.find((t) => t.id === "tr-cart-to-confirm")).toBeUndefined();
    // 両方の枝が末尾に足した遷移は、同じ並びの番号になる。取り込んだあとは、重なりだけを警告で知らせる (#1848)
    expect((await collectDiagramStorageIssues(r.root)).map((i) => i.detail)).toEqual([expect.stringContaining("[order-overlap]")]);
  }, 120_000);

  it("前の形: 遷移を足す・消すで harmony.json がぶつかる (比べのため。離れた箱を動かすだけなら、前の形でも行が違うのでぶつからない)", async () => {
    const r = await branches("single");
    expect(r.conflicted).toBe(true);
    expect(r.files).toContain("harmony.json");
  }, 120_000);

  async function addBoxes(form: "split" | "single"): Promise<{ conflicted: boolean; files: string; root: string }> {
    const root = await copySample("retail");
    if (form === "split") { await migrate(root, "split"); git(root, "add", "-A"); git(root, "commit", "-q", "-m", "split"); }
    for (const b of ["a", "b"]) {
      git(root, "checkout", "-q", "main"); git(root, "checkout", "-q", "-b", b);
      clearCollectionCache();
      // 画面フローにグループの箱を 1 つ足す・ER 図にテーブルの箱を 1 つ足す (どちらも末尾に増える)
      const pos = await readScreenFlowPositions(root) as Rec;
      const next = structuredClone(pos); next.positions[`group-${b}`] = { x: 10, y: 10, width: 360, height: 280 };
      await savePositionsFromScreen(root, next, pos);
      const er = await readErLayout(root) as Rec;
      const erNext = structuredClone(er); erNext.positions[`table-${b}`] = { x: 5, y: 5 };
      await saveErFromScreen(root, erNext, er);
      git(root, "add", "-A"); git(root, "commit", "-q", "-m", b);
    }
    git(root, "checkout", "-q", "main"); git(root, "merge", "-q", "--no-edit", "b");
    try { git(root, "merge", "-q", "--no-edit", "a"); return { conflicted: false, files: "", root }; }
    catch { return { conflicted: true, files: git(root, "diff", "--name-only", "--diff-filter=U"), root }; }
  }

  it("箱を足す ‖ 足す: 新しい形はぶつからず両方残る。前の形は screen-flow-positions.json・er-layout.json の末尾がぶつかる", async () => {
    const s = await addBoxes("split");
    expect(s.conflicted, s.files).toBe(false);
    clearCollectionCache();
    const pos = await readScreenFlowPositions(s.root) as Rec;
    expect(pos.positions["group-a"]).toBeDefined();
    expect(pos.positions["group-b"]).toBeDefined();
    const er = await readErLayout(s.root) as Rec;
    expect(er.positions["table-a"]).toEqual({ x: 5, y: 5 });
    expect(er.positions["table-b"]).toEqual({ x: 5, y: 5 });
    const o = await addBoxes("single");
    expect(o.conflicted).toBe(true);
    expect(o.files).toContain("screen-flow-positions.json");
    expect(o.files).toContain("er-layout.json");
  }, 120_000);
});

// ── 3 方向の書き込み ───────────────────────────────────────────────────────────

describe.each(["split", "single"] as const)("保存は、読んだときの全体から変えた所だけを書く (%s の形)", (form) => {
  let root = "";
  beforeAll(async () => {
    root = await copySample("retail");
    if (form === "split") await migrate(root, "split");
    git(root, "add", "-A"); git(root, "commit", "-q", "--allow-empty", "-m", "ready");
  }, 60_000);

  it("画面フローの配置: 画面が開いたあとに AI が画面を足しても、画面の保存 (別の箱を動かす) は AI の足した位置を消さない", async () => {
    const base = await readScreenFlowPositions(root) as Rec;
    const m = await mcpOn(root);
    let added = "";
    try { added = /ID: ([^）)]+)/.exec(await m.call("add_screen", { name: "AI が足した画面" }))![1]; } finally { await m.close(); }
    const next = structuredClone(base); next.positions.dashboard = { ...next.positions.dashboard, x: 12 };
    await savePositionsFromScreen(root, next, base);
    const now = await readScreenFlowPositions(root) as Rec;
    expect(now.positions[added]).toBeDefined();
    expect(now.positions.dashboard.x).toBe(12);
  });

  it("画面の遷移: 画面が開いたあとに AI が遷移を足しても、画面の保存 (別の遷移の直し) は AI の遷移を消さない", async () => {
    const base = await readProject(root) as Rec;
    const m = await mcpOn(root);
    let edgeId = "";
    try { edgeId = /ID: ([^）)]+)/.exec(await m.call("add_edge", { source: "cart", target: "dashboard", label: "AI が足した" }))![1]; } finally { await m.close(); }
    const next = structuredClone(base);
    next.entities.screenTransitions.find((t: Rec) => t.id === "tr-cart-to-confirm").label = "画面で直した";
    await saveProjectFromScreen(root, next, base);
    const ts = ((await readProject(root)) as Rec).entities.screenTransitions as Rec[];
    expect(ts.find((t) => t.id === edgeId)?.label).toBe("AI が足した");
    expect(ts.find((t) => t.id === "tr-cart-to-confirm")?.label).toBe("画面で直した");
  });

  it("ER 図の配置: 外でテーブルの位置を直したあとでも、古い画面の保存 (関連を足す) は外の直しを戻さない", async () => {
    const base = await readErLayout(root) as Rec;
    const dd = await dataDirOf(root);
    const t0 = Object.keys(base.positions)[0];
    if (form === "split") {
      const f = path.join(dd, "er-layout", "positions", `${t0}.json`);
      const d = await readJson(f);
      await writeJsonRaw(f, { ...d, value: { x: 555, y: 555 } });
    } else {
      const f = path.join(dd, "er-layout.json");
      const d = await readJson(f);
      d.positions[t0] = { x: 555, y: 555 };
      await writeJsonRaw(f, d);
    }
    clearCollectionCache();
    const next = structuredClone(base);
    next.logicalRelations.push({ id: "rel-new", sourceTableId: t0, targetTableId: t0, cardinality: "one-to-one" });
    await saveErFromScreen(root, next, base);
    const now = await readErLayout(root) as Rec;
    expect(now.positions[t0]).toEqual({ x: 555, y: 555 });
    expect(now.logicalRelations.map((r: Rec) => r.id)).toContain("rel-new");
  });

  it("新しい形では、動かした箱のファイルだけが変わり、前の形のファイルは更新日時だけでは書かれない", async () => {
    if (form !== "split") return;
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "x");
    const base = await readScreenFlowPositions(root) as Rec;
    const next = structuredClone(base); next.positions.cart = { ...next.positions.cart, x: 4321 }; next.updatedAt = "2099-01-01T00:00:00.000Z";
    await savePositionsFromScreen(root, next, base);
    expect(git(root, "status", "--porcelain").trim()).toBe("M harmony/screen-flow-positions/positions/cart.json");
    const er = await readErLayout(root) as Rec;
    const t1 = Object.keys(er.positions)[1];
    const erNext = structuredClone(er); erNext.positions[t1] = { x: 8, y: 9 }; erNext.updatedAt = "2099-01-01T00:00:00.000Z";
    await saveErFromScreen(root, erNext, er);
    expect(git(root, "status", "--porcelain").split("\n").map((l) => l.trim()).filter(Boolean).sort()).toEqual(["M harmony/er-layout/positions/" + t1 + ".json", "M harmony/screen-flow-positions/positions/cart.json"].sort());
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "y");
    // 遷移を 1 本直すと、その遷移のファイルだけ (harmony.json は書かない)
    const project = await readProject(root) as Rec;
    const p = structuredClone(project);
    p.entities.screenTransitions.find((t: Rec) => t.id === "tr-dashboard-to-search").label = "1 本だけ直した";
    await saveProjectFromScreen(root, p, project);
    expect(git(root, "status", "--porcelain").trim()).toBe("M harmony/screen-transitions/tr-dashboard-to-search.json");
  });

  it("MCP の ER 図の置き換え (save_er_layout) は版を確かめ、渡した全体で置き換える。一部の直し (patch_design) も新しい形で当たる", async () => {
    const m = await mcpOn(root);
    try {
      const whole = JSON.parse(await m.call("get_er_layout", {})) as Rec;
      const v = whole._version;
      expect(typeof v).toBe("string");
      delete whole._version;
      const t0 = Object.keys(whole.positions)[0];
      whole.positions[t0] = { x: 70, y: 71 };
      await expect(m.call("save_er_layout", { layout: whole, baseVersion: "0000000000000000" })).rejects.toThrow(/ほかの変更があります|版/);
      await m.call("save_er_layout", { layout: whole, baseVersion: v });
      expect(((await readErLayout(root)) as Rec).positions[t0]).toEqual({ x: 70, y: 71 });
      const part = JSON.parse(await m.call("get_design_part", { kind: "erLayout", path: "" })) as Rec;
      const res = await m.call("patch_design", { kind: "erLayout", baseVersion: part.version, apply: true, ops: [{ op: "replace", path: `/positions/${t0}/x`, value: 72 }] });
      expect(res).not.toMatch(/refused/);
      expect(((await readErLayout(root)) as Rec).positions[t0]).toEqual({ x: 72, y: 71 });
    } finally { await m.close(); }
  });
});

// ── 上書きを選んだ保存・前の形の更新日時 ─────────────────────────────────────────

describe.each(["split", "single"] as const)("上書きを選んだ保存で消えた、ほかで足された遷移と位置は、保存前の版から 1 件ずつ戻せる (%s の形)", (form) => {
  it("人が編集中に AI が遷移を 1 本と画面を 1 つ足す → 人が上書きする (読んだときの値を添えない) → 足した遷移と位置を版から戻せる", async () => {
    const root = await copySample("retail", { erLayout: false });
    if (form === "split") await migrate(root, "split");
    // 人: 画面フローを開いた (読んだときの値)
    const project = await readProject(root) as Rec;
    const pos = await readScreenFlowPositions(root) as Rec;
    // AI: 遷移を 1 本・画面を 1 つ (位置も) 足す
    const m = await mcpOn(root);
    let edgeId = "", screenId = "";
    try {
      edgeId = /ID: ([^）)]+)/.exec(await m.call("add_edge", { source: "cart", target: "dashboard", label: "AI が足した" }))![1];
      screenId = /ID: ([^）)]+)/.exec(await m.call("add_screen", { name: "AI の画面" }))![1];
    } finally { await m.close(); }
    // 人: 上書きする (画面の全体で置き換える。読んだときの値を添えない)
    const next = structuredClone(project);
    next.entities.screenTransitions.find((t: Rec) => t.id === "tr-cart-to-confirm").label = "人が直した";
    await projectHandlers.saveProject!({ params: { project: next }, root: () => root, wsId: () => "w", clientId: "c", respond: () => undefined, respondError: (x: string) => { throw new Error(x); }, bridge: { broadcast: () => undefined } } as never);
    await tableHandlers.saveScreenFlowPositions!({ params: { data: structuredClone(pos) }, root: () => root, wsId: () => "w", clientId: "c", respond: () => undefined, respondError: (x: string) => { throw new Error(x); }, bridge: { broadcast: () => undefined } } as never);
    const after = await readProject(root) as Rec;
    expect(after.entities.screenTransitions.find((t: Rec) => t.id === edgeId)).toBeUndefined();
    expect(((await readScreenFlowPositions(root)) as Rec).positions[screenId]).toBeUndefined();
    // 版から 1 件ずつ戻す (ほかの遷移・位置は変えない)
    const ev = await listEntityVersions(root, "screen-flow", `screen-transitions/${edgeId}`);
    expect(ev.length).toBeGreaterThan(0);
    await restoreEntityVersionToFile(root, "screen-flow", `screen-transitions/${edgeId}`, ev[0].id);
    const restored = ((await readProject(root)) as Rec).entities.screenTransitions as Rec[];
    expect(restored.find((t) => t.id === edgeId)?.label).toBe("AI が足した");
    expect(restored.find((t) => t.id === "tr-cart-to-confirm")?.label).toBe("人が直した");
    const pv = await listEntityVersions(root, "screen-flow", `positions/${screenId}`);
    expect(pv.length).toBeGreaterThan(0);
    await restoreEntityVersionToFile(root, "screen-flow", `positions/${screenId}`, pv[0].id);
    const p2 = (await readScreenFlowPositions(root)) as Rec;
    expect(p2.positions[screenId]).toBeDefined();
    expect(p2.positions.cart).toEqual(pos.positions.cart);
  }, 60_000);
});

describe("前の形の ER 図・画面フローの配置は、今までどおり更新日時 (updatedAt) を書く (前の版の Harmony が開ける)", () => {
  it("前の形で ER 図を初めて保存すると、er-layout.json に updatedAt が書かれる。前の版のスキーマ (updatedAt が必須) にも合う", async () => {
    const root = await copySample("diary", { erLayout: false });
    const dd = await dataDirOf(root);
    expect(await exists(path.join(dd, "er-layout.json"))).toBe(false);
    await saveErFromScreen(root, { $schema: "../schemas/v3/er-layout.v3.schema.json", positions: { t1: { x: 1, y: 1 } }, logicalRelations: [], updatedAt: "2026-12-25T00:00:00.000Z" }, undefined);
    const er = await readJson(path.join(dd, "er-layout.json"));
    expect(er.updatedAt).toBe("2026-12-25T00:00:00.000Z");
    const old = JSON.parse(execFileSync("git", ["show", "a4d2a8ff^:schemas/v3/er-layout.v3.schema.json"], { cwd: REPO, encoding: "utf-8" })) as Rec;
    expect(old.required).toContain("updatedAt");
    for (const k of old.required as string[]) expect(er[k], k).toBeDefined();
    // 前の形の画面フローの配置: updatedAt は作ったときのまま残る (#1827 の決まり。消えない)
    const pos = await readScreenFlowPositions(root) as Rec | null;
    if (pos) {
      await writeScreenFlowPositions({ ...pos, positions: { ...pos.positions, x: { x: 1, y: 1 } } }, root, { base: pos });
      expect(typeof (await readJson(path.join(dd, "screen-flow-positions.json"))).updatedAt).toBe("string");
    }
  }, 60_000);
});

describe("新しい形の書き込みの守り (独立レビューの指摘)", () => {
  it("遷移を 1 本消して保存した直後の読み出しに、消した遷移が残らない (写しに読み直す印を付ける)", async () => {
    const root = await copySample("retail", { erLayout: false });
    await migrate(root, "split");
    const project = await readProject(root) as Rec;
    const next = structuredClone(project);
    next.entities.screenTransitions = next.entities.screenTransitions.filter((t: Rec) => t.id !== "tr-search-to-cart");
    attachEntityListsBase(next, snapshotEntityLists(project));
    await writeProject(next, root);
    expect((((await readProject(root)) as Rec).entities.screenTransitions as Rec[]).map((t) => t.id)).not.toContain("tr-search-to-cart");
    const pos = await readScreenFlowPositions(root) as Rec;
    const pnext = structuredClone(pos); delete pnext.positions.cart;
    await writeScreenFlowPositions(pnext, root, { base: pos });
    expect(((await readScreenFlowPositions(root)) as Rec).positions.cart).toBeUndefined();
  }, 60_000);

  it("harmony.json をファイルのまま読んで書き戻しても (遷移の欄は中身の無い [])、遷移のファイルは消えない", async () => {
    const root = await copySample("retail", { erLayout: false });
    await migrate(root, "split");
    const dd = await dataDirOf(root);
    const before = (await fs.readdir(path.join(dd, "screen-transitions"))).length;
    const raw = await readJson(path.join(root, "harmony.json"));
    raw.meta.description = `${raw.meta.description} (直した)`;
    await writeProject(raw, root);
    expect((await fs.readdir(path.join(dd, "screen-transitions"))).length).toBe(before);
    clearCollectionCache();
    expect((((await readProject(root)) as Rec).entities.screenTransitions as Rec[]).length).toBe(before);
  }, 60_000);

  it("移す命令が遷移の鍵を持っているあいだの harmony.json の保存は、待たずに断る (待ち合いにならない。何も書かない)", async () => {
    const root = await copySample("retail", { erLayout: false });
    await migrate(root, "split");
    const { withFileLock } = await import("./storageCore.js");
    const dd = await dataDirOf(root);
    const project = await readProject(root) as Rec;
    const next = structuredClone(project);
    next.entities.screenTransitions[0].label = "鍵のあいだに直した";
    attachEntityListsBase(next, snapshotEntityLists(project));
    let release = (): void => undefined;
    const held = withFileLock(path.join(dd, "screen-transitions", ".lock"), () => new Promise<void>((r) => { release = r; }));
    await new Promise((r) => setTimeout(r, 5));
    const started = Date.now();
    await expect(writeProject(next, root)).rejects.toThrow(/保存の形を移している最中です/);
    expect(Date.now() - started).toBeLessThan(5_000);
    release(); await held;
    expect(((await readProject(root)) as Rec).entities.screenTransitions[0].label).not.toBe("鍵のあいだに直した");
  }, 60_000);

  it("MCP の ER 図の全体の置き換え (save_er_layout) は、新しい形でも関連の並べ替えを書く (前の形と同じ)", async () => {
    const root = await copySample("retail");
    await migrate(root, "split");
    const m = await mcpOn(root);
    try {
      const whole = JSON.parse(await m.call("get_er_layout", {})) as Rec;
      const v = whole._version; delete whole._version;
      const t = Object.keys(whole.positions);
      whole.logicalRelations = [{ id: "rel-z", sourceTableId: t[0], targetTableId: t[1], cardinality: "one-to-one" }, ...whole.logicalRelations];
      await m.call("save_er_layout", { layout: whole, baseVersion: v });
      expect(((await readErLayout(root)) as Rec).logicalRelations.map((r: Rec) => r.id)).toEqual(["rel-z", "rel-a"]);
    } finally { await m.close(); }
  }, 60_000);
});

// ── 両方の形・移す途中 ─────────────────────────────────────────────────────────

describe("両方の形があるとき (移す前に作った枝を取り込んだ)", () => {
  it("読めて (同じ id はファイルの値)、保存を断り、点検で知らせる。移す命令をもう一度流すと片付く", async () => {
    const root = await copySample("retail");
    const dd = await dataDirOf(root);
    const oldPositions = await fs.readFile(path.join(dd, "screen-flow-positions.json"), "utf-8");
    const oldHarmony = await readJson(path.join(root, "harmony.json"));
    await migrate(root, "split");
    // 1 件ずつのファイルの 1 件を直す
    const f = path.join(dd, "screen-flow-positions", "positions", "dashboard.json");
    const d = await readJson(f);
    await writeJsonRaw(f, { ...d, value: { ...d.value, x: 31337 } });
    // 前の形の配置 (前の枝) が戻ってくる。前の枝で足した画面の位置もある
    const old = JSON.parse(oldPositions) as Rec;
    old.positions["from-old-branch"] = { x: 1, y: 1 };
    await writeJsonRaw(path.join(dd, "screen-flow-positions.json"), old);
    // 遷移も、前の枝の harmony.json の遷移が戻ってくる
    const h = await readJson(path.join(root, "harmony.json"));
    h.entities.screenTransitions = [...oldHarmony.entities.screenTransitions, { id: "old-branch-edge", sourceScreenId: "cart", targetScreenId: "dashboard", trigger: "click" }];
    await writeJsonRaw(path.join(root, "harmony.json"), h);
    clearCollectionCache();
    const pos = await readScreenFlowPositions(root) as Rec;
    expect(pos.positions.dashboard.x).toBe(31337);
    expect(pos.positions["from-old-branch"]).toEqual({ x: 1, y: 1 });
    expect(((await readProject(root)) as Rec).entities.screenTransitions.map((t: Rec) => t.id)).toContain("old-branch-edge");
    const issues = await collectDiagramStorageIssues(root);
    expect(issues.map((i) => i.detail ?? "").join("\n")).toMatch(/\[both-forms\] 画面フローの配置/);
    expect(issues.map((i) => i.detail ?? "").join("\n")).toMatch(/\[both-forms\] 画面の遷移/);
    await expect(writeScreenFlowPositions({ ...pos }, root)).rejects.toBeInstanceOf(CollectionBothFormsError);
    const project = await readProject(root) as Rec;
    await expect(writeProject({ ...project, meta: { ...project.meta, name: "x" } }, root)).rejects.toBeInstanceOf(CollectionBothFormsError);
    // 移し直す: 予行で違う値を見せ、実行で片付く
    const dry = await migrate(root, "split", false, ["screen-flow-positions"]);
    expect((dry.results[0] as Rec).from).toBe("both");
    expect((dry.results[0] as Rec).differences).toEqual([expect.objectContaining({ part: "screen-flow-positions/positions", id: "dashboard", used: "file" })]);
    const r = await migrate(root, "split");
    expect(r.blocked).toBe(false);
    clearCollectionCache();
    const after = await readScreenFlowPositions(root) as Rec;
    expect(after.positions.dashboard.x).toBe(31337);
    expect(after.positions["from-old-branch"]).toEqual({ x: 1, y: 1 });
    expect(((await readProject(root)) as Rec).entities.screenTransitions.map((t: Rec) => t.id)).toContain("old-branch-edge");
    expect(await collectDiagramStorageIssues(root)).toEqual([]);
    expect((await readCollectionStore(SCREEN_FLOW_POSITIONS_DEF, root)).mode).toBe("split");
    expect((await readJson(path.join(root, "harmony.json"))).entities.screenTransitions).toEqual([]);
  }, 60_000);
});

describe("移す途中で止まっても失わない・移すあいだのほかの書き込みは待つ", () => {
  const snapshot = async (root: string) => JSON.stringify([await readScreenFlowPositions(root), await readErLayout(root), ((await readProject(root)) as Rec).entities.screenTransitions]);

  it("新しい形へ: 1 件ずつのファイルだけ書いて止まった (印は前のまま) → 前の形として読め、片付け忘れを知らせ、もう一度流すと移る", async () => {
    const root = await copySample("retail");
    const before = await snapshot(root);
    const other = await copySample("retail");
    await migrate(other, "split");
    const dd = await dataDirOf(root), od = await dataDirOf(other);
    for (const d of ["screen-transitions", "screen-flow-positions", "er-layout"]) await fs.cp(path.join(od, d), path.join(dd, d), { recursive: true });
    clearCollectionCache();
    expect(await snapshot(root)).toBe(before);
    expect((await collectDiagramStorageIssues(root)).map((i) => i.detail)).toEqual([
      expect.stringContaining("[leftover-files]"), expect.stringContaining("[leftover-files]"), expect.stringContaining("[leftover-files]"),
    ]);
    const r = await migrate(root, "split");
    expect(r.blocked).toBe(false);
    clearCollectionCache();
    expect(await snapshot(root)).toBe(before);
    expect(await collectDiagramStorageIssues(root)).toEqual([]);
  }, 60_000);

  it("新しい形へ: 印を付けたところで止まった (前の形のファイルに集まりが残る) → 両方の形として読め、前の形へ戻すと 1 文字も元と変わらない", async () => {
    const root = await copySample("retail");
    const before = await snapshot(root);
    const dd = await dataDirOf(root);
    const text = await fs.readFile(path.join(dd, "screen-flow-positions.json"), "utf-8");
    await migrate(root, "split", true, ["screen-flow-positions"]);
    await fs.writeFile(path.join(dd, "screen-flow-positions.json"), text); // (4) の前で止まったのと同じ
    clearCollectionCache();
    expect((await readCollectionStore(SCREEN_FLOW_POSITIONS_DEF, root)).mode).toBe("both");
    expect(await snapshot(root)).toBe(before);
    const r = await migrate(root, "single", true, ["screen-flow-positions"]);
    expect(r.blocked).toBe(false);
    clearCollectionCache();
    expect((await readCollectionStore(SCREEN_FLOW_POSITIONS_DEF, root)).mode).toBe("single");
    expect(await snapshot(root)).toBe(before);
    expect(await fs.readFile(path.join(dd, "screen-flow-positions.json"), "utf-8")).toBe(text);
    expect(await exists(path.join(dd, "screen-flow-positions"))).toBe(false);
    expect(git(root, "status", "--porcelain", "--untracked-files=all")).toBe("");
  }, 60_000);

  it("前の形へ: 印を外したところで止まった (1 件ずつのファイルが残る) → 前の形として読め、片付け忘れを知らせ、もう一度流すと消える", async () => {
    const root = await copySample("retail");
    const before = await snapshot(root);
    const dd = await dataDirOf(root);
    await migrate(root, "split");
    const keep = path.join(BASE, `keep-${++n}`);
    await fs.cp(path.join(dd, "screen-transitions"), keep, { recursive: true });
    await migrate(root, "single");
    await fs.cp(keep, path.join(dd, "screen-transitions"), { recursive: true });
    clearCollectionCache();
    expect(await snapshot(root)).toBe(before);
    expect((await collectDiagramStorageIssues(root)).map((i) => i.detail)).toEqual([expect.stringContaining("[leftover-files]")]);
    const r = await migrate(root, "single");
    expect(r.blocked).toBe(false);
    expect(await exists(path.join(dd, "screen-transitions"))).toBe(false);
    expect(git(root, "status", "--porcelain", "--untracked-files=all")).toBe("");
  }, 60_000);

  it("移す最中のほかの書き込み (AI の遷移の追加・画面の配置の保存) は、移し終わるまで待って、移したあとの形で書かれる (断られない・失わない)", async () => {
    const root = await copySample("retail");
    const results: string[] = [];
    let stop = false;
    let k = 0;
    const writer = (async () => {
      while (!stop) {
        const i = k++;
        try {
          if (i % 2 === 0) {
            const m = await mcpOn(root);
            try { await m.call("add_edge", { source: "dashboard", target: "cart", label: `移す最中 ${i}` }); } finally { await m.close(); }
            results.push(`edge:${i}`);
          } else {
            const base = await readScreenFlowPositions(root) as Rec;
            const next = structuredClone(base); next.positions[`during-${i}`] = { x: i, y: i };
            await savePositionsFromScreen(root, next, base);
            results.push(`pos:${i}`);
          }
        } catch (e) { results.push(`failed: ${(e as Error).message}`); }
        await new Promise((r) => setTimeout(r, 1));
      }
    })();
    await new Promise((r) => setTimeout(r, 30));
    const r = await migrate(root, "split");
    await new Promise((r) => setTimeout(r, 30));
    stop = true;
    await writer;
    expect(r.blocked).toBe(false);
    expect(results.filter((x) => x.startsWith("failed"))).toEqual([]);
    expect(results.length).toBeGreaterThan(1);
    clearCollectionCache();
    const pos = await readScreenFlowPositions(root) as Rec;
    const labels = (((await readProject(root)) as Rec).entities.screenTransitions as Rec[]).map((t) => t.label);
    for (const x of results) {
      const [kind, i] = x.split(":");
      if (kind === "pos") expect(pos.positions[`during-${i}`], x).toEqual({ x: Number(i), y: Number(i) });
      else expect(labels, x).toContain(`移す最中 ${i}`);
    }
    for (const def of [SCREEN_TRANSITIONS_DEF, SCREEN_FLOW_POSITIONS_DEF, ER_LAYOUT_DEF]) expect((await readCollectionStore(def, root)).mode).toBe("split");
    expect(await collectDiagramStorageIssues(root)).toEqual([]);
  }, 60_000);
});

// ── 版・改名・外の書き換え ─────────────────────────────────────────────────────

describe("保存前の版・改名・外の書き換えの知らせ", () => {
  it("新しい形でも、位置 1 つ・遷移 1 本の版 (前の形の版も) を一覧に出して戻せる。全体の版は、集まりの外の欄だけの版なら位置を消さない", async () => {
    const root = await copySample("retail");
    const pos0 = await readScreenFlowPositions(root) as Rec;
    await writeScreenFlowPositions({ ...pos0, positions: { ...pos0.positions, cart: { ...pos0.positions.cart, x: 1 } } }, root, { base: pos0 });
    await migrate(root, "split");
    clearCollectionCache();
    const pos1 = await readScreenFlowPositions(root) as Rec;
    await writeScreenFlowPositions({ ...pos1, positions: { ...pos1.positions, cart: { ...pos1.positions.cart, x: 2 } } }, root, { base: pos1 });
    const versions = await listEntityVersions(root, "screen-flow", "positions/cart");
    expect(versions.length).toBeGreaterThanOrEqual(2);
    await restoreEntityVersionToFile(root, "screen-flow", "positions/cart", versions.at(-1)!.id);
    const now = await readScreenFlowPositions(root) as Rec;
    expect(now.positions.cart.x).not.toBe(2);
    expect(now.positions.dashboard).toEqual(pos0.positions.dashboard);
    // 遷移 1 本の版
    const m = await mcpOn(root);
    try { await m.call("update_edge", { edgeId: "tr-search-to-cart", label: "直した" }); } finally { await m.close(); }
    const tv = await listEntityVersions(root, "screen-flow", "screen-transitions/tr-search-to-cart");
    expect(tv.length).toBeGreaterThanOrEqual(1);
    await restoreEntityVersionToFile(root, "screen-flow", "screen-transitions/tr-search-to-cart", tv[0].id);
    expect((((await readProject(root)) as Rec).entities.screenTransitions as Rec[]).find((t) => t.id === "tr-search-to-cart")?.label).toBe("カートに追加");
    // 全体の版: いちばん新しい screen-flow-positions.json の版は、移す直前の (集まりのある) 版 → 全体の置き換えとして戻る。形は新しい形のまま
    const whole = await listEntityVersions(root, "screen-flow", "screen-flow");
    expect(whole.length).toBeGreaterThan(0);
    await restoreEntityVersionToFile(root, "screen-flow", "screen-flow", whole[0].id);
    expect((await readCollectionStore(SCREEN_FLOW_POSITIONS_DEF, root)).mode).toBe("split");
    expect(Object.keys(((await readScreenFlowPositions(root)) as Rec).positions).length).toBe(Object.keys(pos0.positions).length);
  }, 60_000);

  it("改名: 画面の ID を変えると、遷移のファイルと位置のファイル (名前) が新しい ID になる。テーブルの改名は ER 図の位置と関連に届く。戻すと元どおり", async () => {
    const root = await copySample("retail");
    await migrate(root, "split");
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "split");
    const dd = await dataDirOf(root);
    const m = await mcpOn(root);
    try {
      const op1 = (JSON.parse(await m.call("rename_entity", { entityType: "screen", oldId: "cart", newId: "shopping-cart", apply: true })) as Rec).operation.operationId as string;
      expect(await exists(path.join(dd, "screen-flow-positions", "positions", "shopping-cart.json"))).toBe(true);
      expect(await exists(path.join(dd, "screen-flow-positions", "positions", "cart.json"))).toBe(false);
      const ts = ((await readProject(root)) as Rec).entities.screenTransitions as Rec[];
      expect(ts.some((t) => t.sourceScreenId === "cart" || t.targetScreenId === "cart")).toBe(false);
      expect(ts.some((t) => t.targetScreenId === "shopping-cart")).toBe(true);
      const er = await readErLayout(root) as Rec;
      const t0 = er.logicalRelations[0].sourceTableId as string;
      const op2 = (JSON.parse(await m.call("rename_entity", { entityType: "table", oldId: t0, newId: `${t0}-renamed`, apply: true })) as Rec).operation.operationId as string;
      const er2 = await readErLayout(root) as Rec;
      expect(er2.positions[`${t0}-renamed`]).toEqual(er.positions[t0]);
      expect(er2.logicalRelations[0].sourceTableId).toBe(`${t0}-renamed`);
      await m.call("undo_rename", { operationId: op2 });
      await m.call("undo_rename", { operationId: op1 });
    } finally { await m.close(); }
    expect(git(root, "status", "--porcelain", "--untracked-files=all")).toBe("");
  }, 60_000);

  it("前の形のファイルと 1 件ずつのファイルの外の書き換えを知らせる", () => {
    expect(classifyChangedPath("screen-transitions/a--b.json")).toEqual({ event: "projectChanged", data: { reload: true } });
    expect(classifyChangedPath("screen-flow-positions/positions/cart.json")).toEqual({ event: "projectChanged", data: { reload: true } });
    expect(classifyChangedPath("screen-flow-positions/transitions/a--b.json")).toEqual({ event: "projectChanged", data: { reload: true } });
    expect(classifyChangedPath("screen-flow-positions.json")).toEqual({ event: "projectChanged", data: { reload: true } });
    expect(classifyChangedPath("er-layout/positions/orders.json")).toEqual({ event: "erLayoutChanged", data: {} });
    expect(classifyChangedPath("er-layout/logical-relations/r.json")).toEqual({ event: "erLayoutChanged", data: {} });
    expect(classifyChangedPath("er-layout.json")).toEqual({ event: "erLayoutChanged", data: {} });
    expect(classifyChangedPath("er-layout/other.json")).toBeNull();
    expect(classifyChangedPath("screen-transitions/.x.json.tmp")).toBeNull();
  });
});

describe("新しい形で前の形のファイルを作らないまま箱を置いたワークスペースを、前の形へ戻す", () => {
  it("戻して作った er-layout.json・screen-flow-positions.json は、$schema と updatedAt を持ち、前の版 (main) のスキーマの必須の欄を満たす", async () => {
    const root = await copySample("diary", { erLayout: false });
    const dd = await dataDirOf(root);
    await migrate(root, "split");
    expect(await exists(path.join(dd, "er-layout.json"))).toBe(false);
    expect(await exists(path.join(dd, "screen-flow-positions.json"))).toBe(false);
    // 新しい形で箱を置く (前の形のファイルは作らない)
    await writeErLayout({ positions: { t1: { x: 1, y: 1 } }, logicalRelations: [], updatedAt: "2026-12-25T00:00:00.000Z" }, root, { base: { positions: {}, logicalRelations: [] } });
    await writeScreenFlowPositions({ positions: { s1: { x: 2, y: 2 } }, updatedAt: "2026-12-25T00:00:00.000Z" }, root, { base: { positions: {} } });
    expect(await exists(path.join(dd, "er-layout.json"))).toBe(false);
    expect(await exists(path.join(dd, "screen-flow-positions.json"))).toBe(false);
    const r = await migrate(root, "single");
    expect(r.blocked).toBe(false);
    for (const [file, schema] of [["er-layout.json", "er-layout.v3.schema.json"], ["screen-flow-positions.json", "screen-flow-positions.v3.schema.json"]] as const) {
      const doc = await readJson(path.join(dd, file));
      const old = JSON.parse(execFileSync("git", ["show", `origin/main:schemas/v3/${schema}`], { cwd: REPO, encoding: "utf-8" })) as Rec;
      for (const k of old.required as string[]) expect(doc[k], `${file}.${k}`).toBeDefined();
      expect(typeof doc.$schema, file).toBe("string");
      expect(doc.$schema, file).toContain(schema);
      expect(Number.isNaN(Date.parse(doc.updatedAt)), file).toBe(false);
    }
    expect((await readJson(path.join(dd, "er-layout.json"))).positions).toEqual({ t1: { x: 1, y: 1 } });
    expect((await readJson(path.join(dd, "er-layout.json"))).logicalRelations).toEqual([]);
    expect((await readJson(path.join(dd, "screen-flow-positions.json"))).positions).toEqual({ s1: { x: 2, y: 2 } });
    // 前の形で読めて、点検にこの形の指摘が出ない
    clearCollectionCache();
    expect(((await readErLayout(root)) as Rec).positions.t1).toEqual({ x: 1, y: 1 });
    expect(await collectDiagramStorageIssues(root)).toEqual([]);
  }, 60_000);
});

describe("1 件も無いワークスペース・名前・移す道具の返り", () => {
  it("配置のファイルが無ければ、移しても戻しても作らない (印だけを付けて外す)。harmony.json は 1 文字も元と変わらない", async () => {
    const root = await copySample("diary", { erLayout: false });
    const dd = await dataDirOf(root);
    const harmonyBefore = await fs.readFile(path.join(root, "harmony.json"), "utf-8");
    const r1 = await migrate(root, "split");
    expect(r1.blocked).toBe(false);
    expect((await readJson(path.join(root, "harmony.json"))).storageFormat.split).toEqual(KINDS);
    for (const f of ["screen-flow-positions.json", "er-layout.json", "screen-transitions", "screen-flow-positions", "er-layout"]) expect(await exists(path.join(dd, f)), f).toBe(false);
    const r2 = await migrate(root, "single");
    expect(r2.blocked).toBe(false);
    expect(await fs.readFile(path.join(root, "harmony.json"), "utf-8")).toBe(harmonyBefore);
    expect(git(root, "status", "--porcelain", "--untracked-files=all")).toBe("");
  }, 60_000);

  it("新しい形で 1 つ目の箱を置いても、前の形のファイルを作らない (2 つの枝で作ると、作った日時の 1 行でぶつかる)", async () => {
    const root = await copySample("diary", { erLayout: false });
    await migrate(root, "split");
    const dd = await dataDirOf(root);
    await writeErLayout({ positions: { t1: { x: 1, y: 1 } }, logicalRelations: [], updatedAt: "2026-12-25T00:00:00.000Z" }, root, { base: { positions: {}, logicalRelations: [] } });
    expect(await exists(path.join(dd, "er-layout.json"))).toBe(false);
    expect(await exists(path.join(dd, "er-layout", "positions", "t1.json"))).toBe(true);
    clearCollectionCache();
    expect(await readErLayout(root)).toEqual({ positions: { t1: { x: 1, y: 1 } } });
  }, 60_000);

  it("id の無い遷移・同じ id が 2 つ・大文字と小文字だけが違う id があると移さない (何も書かない)", async () => {
    const root = await copySample("household-budget", { erLayout: false });
    const h = await readJson(path.join(root, "harmony.json"));
    h.entities.screenTransitions.push({ sourceScreenId: "a", targetScreenId: "b", trigger: "click" }, { ...h.entities.screenTransitions[0] });
    await writeJsonRaw(path.join(root, "harmony.json"), h);
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "bad");
    const r = await migrate(root, "split");
    expect(r.blocked).toBe(true);
    const text = (r.results as Rec[]).flatMap((x) => x.blockers).join("\n");
    expect(text).toMatch(/id の無いもの/);
    expect(text).toMatch(/2 つあります/);
    expect(git(root, "status", "--porcelain")).toBe("");
  }, 60_000);

  it("移す道具の返りは、既定ではファイルの名前を種類ごとに先頭の数件だけにし (数は fileCounts)、listFiles: true で全部返す", async () => {
    const root = await copySample("retail");
    const short = await migrateStorage(root, "split", { only: KINDS });
    const sfp = (short.results as Rec[]).find((x) => x.kind === "screen-flow-positions")!;
    expect(sfp.write.length).toBe(MIGRATION_FILES_SHOWN + 1);
    expect(sfp.write.at(-1)).toMatch(/ほか \d+ ファイル/);
    expect(sfp.fileCounts.write).toBeGreaterThan(MIGRATION_FILES_SHOWN);
    expect(short.filesTruncated).toBe(true);
    expect(sfp.counts).toEqual({ "screen-flow-positions/positions": 14, "screen-flow-positions/transitions": 10 });
    const full = await migrateStorage(root, "split", { only: KINDS, listFiles: true });
    const sfpFull = (full.results as Rec[]).find((x) => x.kind === "screen-flow-positions")!;
    expect(sfpFull.write.length).toBe(sfp.fileCounts.write);
    expect(full.filesTruncated).toBeUndefined();
    const m = await mcpOn(root);
    try {
      const text = await m.call("migrate_storage", { to: "split", only: KINDS });
      expect(text.length).toBeLessThan(JSON.stringify(full).length);
      expect(text).toContain("fileCounts");
    } finally { await m.close(); }
  }, 60_000);

  it("harmony.json の保存で、遷移の欄を持たない中身を渡しても、遷移は消えない (新しい形)", async () => {
    const root = await copySample("retail", { erLayout: false });
    await migrate(root, "split");
    const project = await readProject(root) as Rec;
    const count = project.entities.screenTransitions.length;
    const p = structuredClone(project); delete p.entities.screenTransitions;
    attachEntityListsBase(p, snapshotEntityLists(project));
    await writeProject(p, root);
    clearCollectionCache();
    expect((((await readProject(root)) as Rec).entities.screenTransitions as Rec[]).length).toBe(count);
  }, 60_000);
});
