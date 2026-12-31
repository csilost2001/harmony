/**
 * 規約を 1 件 1 ファイル (conventions/<区分>/<キー>.json) で保存する形 (#1830。docs/spec/conventions-storage.md)。
 * - 同梱のサンプル全部を写して移す: catalog.json の差分は区分を外す行だけ / MCP の読み取りと書き出しの中身が移す前と同じ / 戻すと 1 文字も違わない / 前の版は断る
 * - 2 つの枝で別々の規約を足す・直しても、git の取り込みでぶつからない (前の形はぶつかる)
 * - 書き込みは 3 方向 (読んだときの全体から変えた所だけ): 古い画面・人と AI で、ほかの直しを戻さない
 * - 両方の形があるときは読めるが保存を断り、点検で知らせる / 移す途中で止まっても失わない / 移すあいだのほかの書き込みは待つ
 * - 版 (1 件・全体) を戻せる / 外の書き換えを知らせる
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { CONVENTION_CATEGORIES, checkWorkspaceFormat } from "@harmony/shared";
import { createMcpServer } from "./mcpServer.js";
import { connect as wsConnect, disconnect as wsDisconnect, setActivePath } from "./workspaceState.js";
import { readConventions, writeConventions } from "./projectStorage.js";
import { migrateStorage } from "./storageMigration.js";
import { collectConventionsStorageIssues } from "./schemaIssues.js";
import { ConventionsBothFormsError, clearConventionsCache, readConventionsStore } from "./conventionsStorage.js";
import { listEntityVersions, restoreEntityVersionToFile } from "./fileVersions.js";
import { classifyChangedPath } from "./externalChanges.js";
import { miscHandlers } from "./wsHandlers/misc.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = path.join(os.tmpdir(), `conventions-split-${process.pid}-${Date.now()}`);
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
  clearConventionsCache();
  return root;
}
const dataDirOf = async (root: string) => path.join(root, (JSON.parse(await fs.readFile(path.join(root, "harmony.json"), "utf-8")) as Rec).dataDir);
const readJson = async (abs: string): Promise<Rec> => JSON.parse(await fs.readFile(abs, "utf-8"));
const writeJsonRaw = (abs: string, v: unknown) => fs.writeFile(abs, `${JSON.stringify(v, null, 2)}\n`);
const migrate = (root: string, to: "split" | "single", apply = true) => migrateStorage(root, to, { only: ["conventions"], apply });

/** MCP (メモリ上の transport) で 1 つのワークスペースにつなぐ */
async function mcpOn(root: string): Promise<{ call: (name: string, args?: Rec) => Promise<string>; close: () => Promise<void> }> {
  const session = `cv-${process.pid}-${++n}`;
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
        if (["_version", "versions", "baseVersion", "generatedAt", "exportedAt", "at", "recentChanges", "modifiedAt"].includes(k)) continue;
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
      ["get_conventions", { full: true }], ["get_conventions", { category: "msg" }], ["get_conventions", { keysOnly: true }], ["get_conventions", { query: "の" }],
      ["get_project_context", {}], ["generate_ddl", { dialect: "postgresql" }], ["get_test_viewpoints", {}], ["check_design", {}],
      ["list_screens", {}], ["list_process_flows", {}],
    ];
    for (const [name, args] of reads) out[`${name}:${JSON.stringify(args)}`] = normalize(await m.call(name, args), root);
    out.export_design_document = normalize(await m.call("export_design_document", { format: "html" }), root);
    return out;
  } finally { await m.close(); }
}

/** コマンドの書き出し (入力の検証のコード・設計書の HTML)・点検の結果 */
async function exportByCommands(root: string): Promise<Record<string, string>> {
  const out = path.join(BASE, `cmd-${++n}`);
  execFileSync("node", [path.join(REPO, "scripts/export-validation.mjs"), root, "--out", path.join(out, "validation")], { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] });
  execFileSync("node", [path.join(REPO, "scripts/export-design-doc.mjs"), root, "--out", path.join(out, "doc.html")], { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] });
  const files: Record<string, string> = {};
  const walk = async (d: string) => { for (const e of await fs.readdir(d, { withFileTypes: true })) { const a = path.join(d, e.name); if (e.isDirectory()) await walk(a); else files[path.relative(out, a)] = (await fs.readFile(a, "utf-8")).replace(/\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?Z?/g, "<時刻>").replace(/版 <b>[0-9a-f]{7,40}<\/b>/g, "版 <b>(git のコミット)</b>"); } };
  await walk(out);
  let check = "";
  try { check = execFileSync("node", [path.join(REPO, "scripts/check-design.mjs"), root, "--json"], { cwd: REPO, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] }); }
  catch (e) { check = String((e as { stdout?: string }).stdout ?? ""); }
  files["check-design"] = check.split(root).join("<WS>");
  return files;
}

afterAll(async () => { await fs.rm(BASE, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

// ── 同梱のサンプル全部 ─────────────────────────────────────────────────────────

const SAMPLES = ["retail", "realestate", "household-budget", "diary", "english-learning", "english-learning-tailwind"];

describe.each(SAMPLES)("同梱のサンプル %s を写して移す・戻す", (sample) => {
  let root = "";
  let before: Record<string, unknown> = {};
  let beforeCmd: Record<string, string> = {};
  let entries = 0;
  beforeAll(async () => {
    root = await copySample(sample);
    before = await observe(root);
    beforeCmd = await exportByCommands(root);
    entries = (await readConventionsStore(root)).catalog ? Object.values((await readConventionsStore(root)).catalog!).filter((v) => v && typeof v === "object" && !Array.isArray(v)).length : 0;
  }, 180_000);

  it("予行は何も書かない。移すと、catalog.json の差分は区分を外す行だけ、harmony.json は印だけ、規約 1 件ずつのファイルができる", async () => {
    const dry = await migrate(root, "split", false);
    expect(dry.dryRun).toBe(true);
    expect(git(root, "status", "--porcelain")).toBe("");
    const r = await migrate(root, "split");
    expect(r.blocked).toBe(false);
    const report = r.results[0] as Rec;
    expect(report.from).toBe("single");
    expect(report.differences).toEqual([]);
    // catalog.json: 消える行だけ (足す行が無い)
    const catDiff = git(root, "diff", "-U0", "--", "harmony/conventions/catalog.json");
    expect(catDiff.split("\n").filter((l) => /^\+(?!\+)/.test(l))).toEqual([]);
    // harmony.json: 印の行だけが足される
    const hDiff = git(root, "diff", "-U0", "--", "harmony.json").split("\n").filter((l) => /^[-+](?![-+])/.test(l));
    expect(hDiff.every((l) => l.startsWith("+"))).toBe(true);
    expect(hDiff.join("\n")).toContain("\"storageFormat\"");
    // 規約 1 件ずつのファイル: { $schema, order, value } だけ (既定の値は書き足さない)
    const added = git(root, "ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean);
    expect(added.length).toBe(report.counts.entries);
    expect(added.length).toBeGreaterThan(0);
    for (const f of added) {
      expect(f).toMatch(/^harmony\/conventions\/[^/]+\/[^/]+\.json$/);
      expect(Object.keys(await readJson(path.join(root, f)))).toEqual(["$schema", "order", "value"]);
    }
    expect(entries).toBeGreaterThan(0);
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "migrated");
  }, 120_000);

  it("形の印に conventions が付く。前の版 (conventions を知らない) は断る", async () => {
    const raw = await readJson(path.join(root, "harmony.json"));
    expect(raw.storageFormat.split).toEqual(["conventions"]);
    expect(checkWorkspaceFormat(raw, { knownSplits: ["entity-lists"] })?.code).toBe("storage-format-unknown-split");
    expect(checkWorkspaceFormat(raw)).toBeNull();
  });

  it("MCP の読み取り (規約・文脈・点検) と書き出し (設計書・DDL・テスト観点・入力の検証・点検のコマンド) の中身が、移す前と同じ。読むだけでは 1 文字も変えない", async () => {
    clearConventionsCache();
    const after = await observe(root);
    for (const k of Object.keys(before)) expect(after[k], k).toEqual(before[k]);
    const afterCmd = await exportByCommands(root);
    expect(Object.keys(afterCmd).sort()).toEqual(Object.keys(beforeCmd).sort());
    for (const k of Object.keys(beforeCmd)) expect(afterCmd[k], k).toBe(beforeCmd[k]);
    expect(git(root, "status", "--porcelain")).toBe("");
  }, 180_000);

  it("前の形に戻すと、catalog.json と harmony.json は 1 文字も元と変わらない。2 回目の行って戻すも同じ", async () => {
    const r = await migrate(root, "single");
    expect(r.blocked).toBe(false);
    expect(git(root, "diff", "--stat", "HEAD~1")).toBe("");
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "round1");
    expect(git(root, "diff", "--stat", "HEAD~2", "HEAD")).toBe("");
    await migrate(root, "split");
    await migrate(root, "single");
    expect(git(root, "status", "--porcelain")).toBe("");
  }, 120_000);
});

// ── git の取り込み ─────────────────────────────────────────────────────────────

describe("2 つの枝で別々の規約を足す・直しても、git の取り込みでぶつからない", () => {
  async function branches(form: "split" | "single"): Promise<{ conflicted: boolean; files: string; root: string }> {
    const root = await copySample("retail");
    if (form === "split") { await migrate(root, "split"); git(root, "add", "-A"); git(root, "commit", "-q", "-m", "split"); }
    const onBranch = async (branch: string, run: (m: Awaited<ReturnType<typeof mcpOn>>) => Promise<void>) => {
      git(root, "checkout", "-q", "main"); git(root, "checkout", "-q", "-b", branch);
      clearConventionsCache();
      const m = await mcpOn(root);
      try { await run(m); } finally { await m.close(); }
      git(root, "add", "-A"); git(root, "commit", "-q", "-m", branch);
    };
    // 枝 a: AI がメッセージを 1 件足し、正規表現を 1 件直す
    await onBranch("a", async (m) => {
      await m.call("update_convention_entries", { apply: true, entries: [{ category: "msg", key: "branchA", value: { template: "枝 a のメッセージ" } }, { category: "regex", key: "productCode", value: { pattern: "^P-[0-9]{4,8}$" } }] });
    });
    // 枝 b: 画面が (読んだ全体を添えて) メッセージを 1 件足し、別のメッセージを直し、権限を 1 件消す
    await onBranch("b", async () => {
      const base = await readConventions(root) as Rec;
      const next = structuredClone(base);
      next.msg.branchB = { template: "枝 b のメッセージ" };
      next.msg.stockShortage = { ...next.msg.stockShortage, template: "在庫が足りません (枝 b)" };
      delete next.permission["store:edit"];
      next.updatedAt = new Date().toISOString();
      await saveFromScreen(root, next, base);
    });
    git(root, "checkout", "-q", "main"); git(root, "merge", "-q", "--no-edit", "b");
    try { git(root, "merge", "-q", "--no-edit", "a"); return { conflicted: false, files: "", root }; }
    catch { return { conflicted: true, files: git(root, "diff", "--name-only", "--diff-filter=U"), root }; }
  }

  it("新しい形: ぶつからず、両方の枝の規約が残る", async () => {
    const r = await branches("split");
    expect(r.conflicted).toBe(false);
    clearConventionsCache();
    const c = await readConventions(r.root) as Rec;
    expect(c.msg.branchA.template).toBe("枝 a のメッセージ");
    expect(c.msg.branchB.template).toBe("枝 b のメッセージ");
    expect(c.msg.stockShortage.template).toBe("在庫が足りません (枝 b)");
    expect(c.regex.productCode.pattern).toBe("^P-[0-9]{4,8}$");
    expect(c.permission["store:edit"]).toBeUndefined();
    // 両方の枝が末尾に足した規約は、同じ並びの番号になる。取り込んだあとは、重なりだけを警告で知らせる (#1848)
    expect((await collectConventionsStorageIssues(r.root)).map((i) => i.detail)).toEqual([expect.stringMatching(/^\[order-overlap\].*「branchA」と「branchB」/)]);
  }, 120_000);

  it("前の形: catalog.json がぶつかる (比べのため)", async () => {
    const r = await branches("single");
    expect(r.conflicted).toBe(true);
    expect(r.files).toContain("conventions/catalog.json");
  }, 120_000);
});

/** 画面の保存と同じ (読んだときの全体を base に添える) */
async function saveFromScreen(root: string, catalog: unknown, base: unknown): Promise<void> {
  await miscHandlers.saveConventions!({
    params: { catalog: structuredClone(catalog), base: structuredClone(base) }, root: () => root, wsId: () => "w", clientId: "c",
    respond: () => undefined, respondError: (m: string) => { throw new Error(m); }, bridge: { broadcast: () => undefined },
  } as never);
}

// ── 3 方向の書き込み ───────────────────────────────────────────────────────────

describe.each(["split", "single"] as const)("規約の保存は、読んだときの全体から変えた所だけを書く (%s の形)", (form) => {
  let root = "";
  beforeAll(async () => {
    root = await copySample("retail");
    if (form === "split") await migrate(root, "split");
    git(root, "add", "-A"); git(root, "commit", "-q", "--allow-empty", "-m", "ready");
  }, 60_000);

  it("人と AI: 画面が開いたあとに AI が 1 件直しても、画面の保存 (別の規約の直し) は AI の直しを戻さない", async () => {
    const base = await readConventions(root) as Rec;
    const m = await mcpOn(root);
    try { await m.call("update_convention_entries", { apply: true, entries: [{ category: "msg", key: "cartItemAdded", value: { template: "AI が直した" } }] }); } finally { await m.close(); }
    const next = structuredClone(base);
    next.limit.cartMaxItems = { ...next.limit.cartMaxItems, value: 77 };
    next.updatedAt = new Date().toISOString();
    await saveFromScreen(root, next, base);
    const now = await readConventions(root) as Rec;
    expect(now.msg.cartItemAdded.template).toBe("AI が直した");
    expect(now.limit.cartMaxItems.value).toBe(77);
  });

  it("外で 1 件のファイル (か catalog.json) を直したあとでも、古い画面の保存は外の直しを戻さない", async () => {
    const base = await readConventions(root) as Rec;
    const dd = await dataDirOf(root);
    if (form === "split") {
      const f = path.join(dd, "conventions", "tax", "standard.json");
      const d = await readJson(f);
      await writeJsonRaw(f, { ...d, value: { ...d.value, description: "外で直した" } });
    } else {
      const f = path.join(dd, "conventions", "catalog.json");
      const d = await readJson(f);
      d.tax.standard.description = "外で直した";
      await writeJsonRaw(f, d);
    }
    clearConventionsCache();
    const next = structuredClone(base);
    next.msg.newOne = { template: "画面で足した" };
    await saveFromScreen(root, next, base);
    const now = await readConventions(root) as Rec;
    expect(now.tax.standard.description).toBe("外で直した");
    expect(now.msg.newOne.template).toBe("画面で足した");
  });

  it("新しい形では、変えた規約のファイルだけが変わり、catalog.json は更新日時だけでは書かれない", async () => {
    if (form !== "split") return;
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "x");
    const base = await readConventions(root) as Rec;
    const next = structuredClone(base);
    next.msg.stockShortage = { ...next.msg.stockShortage, template: "直した" };
    next.updatedAt = "2099-01-01T00:00:00.000Z";
    await saveFromScreen(root, next, base);
    expect(git(root, "status", "--porcelain").trim()).toBe("M harmony/conventions/msg/stockShortage.json");
  });

  it("MCP の全体の置き換え (save_conventions) は版を確かめ、渡した全体で置き換える。1 件ずつの直しは、その規約だけ", async () => {
    const m = await mcpOn(root);
    try {
      const whole = JSON.parse(await m.call("get_conventions", { full: true })) as Rec;
      const v = whole._version;
      expect(typeof v).toBe("string");
      delete whole._version;
      whole.msg.replaced = { template: "置き換えで足した" };
      await expect(m.call("save_conventions", { conventions: whole, baseVersion: "0000000000000000" })).rejects.toThrow(/ほかの変更があります/);
      await m.call("save_conventions", { conventions: whole, baseVersion: v });
      expect((await readConventions(root) as Rec).msg.replaced.template).toBe("置き換えで足した");
      const dry = JSON.parse(await m.call("update_convention_entries", { entries: [{ op: "remove", category: "msg", key: "replaced" }] })) as Rec;
      expect(dry.dryRun).toBe(true);
      await m.call("update_convention_entries", { apply: true, entries: [{ op: "remove", category: "msg", key: "replaced" }] });
      expect((await readConventions(root) as Rec).msg.replaced).toBeUndefined();
      if (form === "split") expect(await fs.access(path.join(await dataDirOf(root), "conventions", "msg", "replaced.json")).then(() => true, () => false)).toBe(false);
    } finally { await m.close(); }
  });
});

describe.each(["split", "single"] as const)("規約がまだ無いワークスペースで、画面から 1 件目を保存する (%s の形)", (form) => {
  it("画面の空のカタログ (version つき) を元にした保存で、version などの必須の欄も書かれる", async () => {
    const root = await copySample("diary");
    const dd = await dataDirOf(root);
    await fs.rm(path.join(dd, "conventions"), { recursive: true, force: true });
    if (form === "split") await migrate(root, "split");
    clearConventionsCache();
    expect(await readConventions(root)).toBeNull();
    const base = { $schema: "../../schemas/v3/conventions.v3.schema.json", version: "1.0.0", description: "", updatedAt: "2026-12-25T00:00:00.000Z", msg: {}, regex: {} };
    const next = { ...structuredClone(base), msg: { first: { template: "1 件目" } } };
    await saveFromScreen(root, next, base);
    clearConventionsCache();
    const now = await readConventions(root) as Rec;
    expect(now.version).toBe("1.0.0");
    expect(now.msg.first.template).toBe("1 件目");
    if (form === "split") {
      expect((await readJson(path.join(dd, "conventions", "catalog.json"))).version).toBe("1.0.0");
      expect(await fs.access(path.join(dd, "conventions", "msg", "first.json")).then(() => true, () => false)).toBe(true);
    }
  }, 60_000);
});

// ── 両方の形・移す途中 ─────────────────────────────────────────────────────────

describe("両方の形があるとき (移す前に作った枝を取り込んだ)", () => {
  it("読めて (同じ規約はファイルの値)、保存を断り、点検で知らせる。移す命令をもう一度流すと片付く", async () => {
    const root = await copySample("retail");
    const dd = await dataDirOf(root);
    const oldCatalog = await fs.readFile(path.join(dd, "conventions", "catalog.json"), "utf-8");
    await migrate(root, "split");
    // 1 件ずつのファイルの 1 件を直す
    const f = path.join(dd, "conventions", "msg", "stockShortage.json");
    const d = await readJson(f);
    await writeJsonRaw(f, { ...d, value: { ...d.value, template: "新しい形で直した" } });
    // 前の形の catalog.json (前の枝) が戻ってくる。前の枝で足したメッセージもある
    const old = JSON.parse(oldCatalog) as Rec;
    old.msg.fromOldBranch = { template: "前の枝で足した" };
    await writeJsonRaw(path.join(dd, "conventions", "catalog.json"), old);
    clearConventionsCache();
    const c = await readConventions(root) as Rec;
    expect(c.msg.stockShortage.template).toBe("新しい形で直した");
    expect(c.msg.fromOldBranch.template).toBe("前の枝で足した");
    const issues = await collectConventionsStorageIssues(root);
    expect(issues.map((i) => (i.detail ?? "").slice(0, 20)).join("\n")).toMatch(/both-forms/);
    await expect(writeConventions({ ...c, version: "9.9.9" }, root)).rejects.toBeInstanceOf(ConventionsBothFormsError);
    // 移し直す: 予行で違う値を見せ、実行で片付く
    const dry = await migrate(root, "split", false);
    expect((dry.results[0] as Rec).from).toBe("both");
    expect((dry.results[0] as Rec).differences).toEqual([expect.objectContaining({ category: "msg", key: "stockShortage", used: "file" })]);
    const r = await migrate(root, "split");
    expect(r.blocked).toBe(false);
    clearConventionsCache();
    const after = await readConventions(root) as Rec;
    expect(after.msg.stockShortage.template).toBe("新しい形で直した");
    expect(after.msg.fromOldBranch.template).toBe("前の枝で足した");
    expect(await collectConventionsStorageIssues(root)).toEqual([]);
    expect((await readConventionsStore(root)).mode).toBe("split");
  }, 60_000);
});

describe("移す途中で止まっても失わない・移すあいだのほかの書き込みは待つ", () => {
  it("新しい形へ: 1 件ずつのファイルだけ書いて止まった (印は前のまま) → 前の形として読め、片付け忘れを知らせ、もう一度流すと移る", async () => {
    const root = await copySample("retail");
    const before = JSON.stringify(await readConventions(root));
    // 同じものを別の写しで移して、1 件ずつのファイルだけをこちらへ写す (印・catalog.json は前のまま)
    const other = await copySample("retail");
    await migrate(other, "split");
    const dd = await dataDirOf(root), od = await dataDirOf(other);
    for (const e of await fs.readdir(path.join(od, "conventions"), { withFileTypes: true })) if (e.isDirectory()) await fs.cp(path.join(od, "conventions", e.name), path.join(dd, "conventions", e.name), { recursive: true });
    clearConventionsCache();
    expect(JSON.stringify(await readConventions(root))).toBe(before);
    expect((await collectConventionsStorageIssues(root)).map((i) => i.detail)).toEqual([expect.stringContaining("[leftover-files]")]);
    const r = await migrate(root, "split");
    expect(r.blocked).toBe(false);
    clearConventionsCache();
    expect(JSON.stringify(await readConventions(root))).toBe(before);
    expect(await collectConventionsStorageIssues(root)).toEqual([]);
  }, 60_000);

  it("新しい形へ: 印を付けたところで止まった (catalog.json に区分が残る) → 両方の形として読め、もう一度流すと片付く。前の形へ: 区分を戻したところで止まった → 同じ", async () => {
    const root = await copySample("retail");
    const before = JSON.stringify(await readConventions(root));
    const dd = await dataDirOf(root);
    const catalogText = await fs.readFile(path.join(dd, "conventions", "catalog.json"), "utf-8");
    await migrate(root, "split");
    await fs.writeFile(path.join(dd, "conventions", "catalog.json"), catalogText); // (4) の前で止まったのと同じ
    clearConventionsCache();
    expect((await readConventionsStore(root)).mode).toBe("both");
    expect(JSON.stringify(await readConventions(root))).toBe(before);
    // 前の形へ戻す (両方の形から)
    const r = await migrate(root, "single");
    expect(r.blocked).toBe(false);
    clearConventionsCache();
    expect((await readConventionsStore(root)).mode).toBe("single");
    expect(JSON.stringify(await readConventions(root))).toBe(before);
    expect(await fs.readFile(path.join(dd, "conventions", "catalog.json"), "utf-8")).toBe(catalogText);
    expect((await fs.readdir(path.join(dd, "conventions"))).sort()).toEqual(["catalog.json"]);
  }, 60_000);

  it("前の形へ: 印を外したところで止まった (1 件ずつのファイルが残る) → 前の形として読め、片付け忘れを知らせ、もう一度流すと消える", async () => {
    const root = await copySample("retail");
    const before = JSON.stringify(await readConventions(root));
    const dd = await dataDirOf(root);
    const catalogText = await fs.readFile(path.join(dd, "conventions", "catalog.json"), "utf-8");
    await migrate(root, "split");
    const raw = await readJson(path.join(root, "harmony.json"));
    const keep = path.join(BASE, `keep-${++n}`);
    await fs.cp(path.join(dd, "conventions"), keep, { recursive: true });
    await migrate(root, "single");
    await fs.cp(keep, path.join(dd, "conventions"), { recursive: true, filter: (p) => path.basename(p) !== "catalog.json" });
    expect(raw.storageFormat).toBeDefined();
    clearConventionsCache();
    expect(JSON.stringify(await readConventions(root))).toBe(before);
    expect((await collectConventionsStorageIssues(root)).map((i) => i.detail)).toEqual([expect.stringContaining("[leftover-files]")]);
    const r = await migrate(root, "single");
    expect(r.blocked).toBe(false);
    expect((r.results[0] as Rec).noop).toBe(false);
    expect((await fs.readdir(path.join(dd, "conventions"))).sort()).toEqual(["catalog.json"]);
    expect(await fs.readFile(path.join(dd, "conventions", "catalog.json"), "utf-8")).toBe(catalogText);
  }, 60_000);

  it("移す最中のほかの書き込み (AI の 1 件ずつの直し・画面の保存) は、移し終わるまで待って、移したあとの形で書かれる (断られない・失わない)", async () => {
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
            try { await m.call("update_convention_entries", { apply: true, entries: [{ category: "msg", key: `during${i}`, value: { template: `移す最中 ${i}` } }] }); } finally { await m.close(); }
          } else {
            const base = await readConventions(root) as Rec;
            const next = structuredClone(base); next.msg[`during${i}`] = { template: `移す最中 ${i}` };
            await saveFromScreen(root, next, base);
          }
          results.push(`during${i}`);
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
    clearConventionsCache();
    const store = await readConventionsStore(root);
    expect(store.mode).toBe("split");
    for (const key of results) expect((store.catalog as Rec).msg[key], key).toBeDefined();
    expect(await collectConventionsStorageIssues(root)).toEqual([]);
  }, 60_000);
});

// ── 版・外の書き換え ───────────────────────────────────────────────────────────

describe("保存前の版と、外の書き換えの知らせ", () => {
  it("新しい形でも、規約 1 件の版 (前の形の版も) を一覧に出して戻せる。全体の版を戻しても、新しい形の catalog.json の版なら規約は消えない", async () => {
    const root = await copySample("retail");
    const m = await mcpOn(root);
    try {
      await m.call("update_convention_entries", { apply: true, entries: [{ category: "msg", key: "stockShortage", value: { template: "前の形で直した" } }] });
      await migrate(root, "split");
      clearConventionsCache();
      await m.call("update_convention_entries", { apply: true, entries: [{ category: "msg", key: "stockShortage", value: { template: "新しい形で直した" } }] });
      const versions = await listEntityVersions(root, "convention", "msg/stockShortage");
      expect(versions.length).toBeGreaterThanOrEqual(2);
      // いちばん古い版 (前の形の catalog.json の中の 1 件) へ戻す
      await restoreEntityVersionToFile(root, "convention", "msg/stockShortage", versions.at(-1)!.id);
      const now = await readConventions(root) as Rec;
      expect(now.msg.stockShortage.template).not.toBe("新しい形で直した");
      expect(now.msg.cartItemAdded).toBeDefined();
      // 全体の版 (catalog.json): 新しい形の catalog.json の版は区分の外の欄だけ → 規約はいまのまま
      await m.call("update_convention_entries", { apply: true, entries: [{ category: "msg", key: "x", value: { template: "x" } }] });
      const whole = await listEntityVersions(root, "convention", "convention");
      expect(whole.length).toBeGreaterThan(0);
      // いちばん新しい catalog.json の版は、移す直前の (区分のある) 版: 全体の置き換えとして戻り、そのあとに足した規約は外れる。形は新しい形のまま
      await restoreEntityVersionToFile(root, "convention", "convention", whole[0].id);
      const restored = await readConventions(root) as Rec;
      expect(restored.msg.x).toBeUndefined();
      expect(restored.msg.stockShortage.template).toBe("前の形で直した");
      expect((await readConventionsStore(root)).mode).toBe("split");
      // 区分の外の欄だけの版 (新しい形の catalog.json の版) を戻しても、規約は消えない
      await m.call("update_convention_entries", { apply: true, entries: [{ category: "msg", key: "y", value: { template: "y" } }] });
      const cur = await readConventions(root) as Rec;
      await writeConventions({ ...cur, description: "説明を直した" }, root, { base: cur });
      const restVersions = await listEntityVersions(root, "convention", "convention");
      await restoreEntityVersionToFile(root, "convention", "convention", restVersions[0].id);
      const back = await readConventions(root) as Rec;
      expect(back.description).toBe(cur.description);
      expect(back.msg.y).toBeDefined();
    } finally { await m.close(); }
  }, 60_000);

  it("catalog.json と 1 件ずつのファイルの外の書き換えを、規約の変更として知らせる", () => {
    // 規約は 1 つの設計なので、どのファイルの変化も「全体を読み直す」知らせ (reload: true。開いている規約カタログが読み直す)
    expect(classifyChangedPath("conventions/catalog.json")).toEqual({ event: "conventionsChanged", data: { reload: true } });
    expect(classifyChangedPath("conventions/msg/stockShortage.json")).toEqual({ event: "conventionsChanged", data: { reload: true } });
    expect(classifyChangedPath("conventions/other.json")).toBeNull();
    expect(classifyChangedPath("conventions/msg/.x.json.tmp")).toBeNull();
  });
});

describe("規約が 1 件も無いワークスペースを移す・戻す", () => {
  it("catalog.json が無ければ、移しても戻しても作らない (印だけを付けて外す)。harmony.json は 1 文字も元と変わらない", async () => {
    const root = await copySample("diary");
    const dd = await dataDirOf(root);
    await fs.rm(path.join(dd, "conventions"), { recursive: true, force: true });
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "no conventions");
    const harmonyBefore = await fs.readFile(path.join(root, "harmony.json"), "utf-8");
    const r1 = await migrate(root, "split");
    expect(r1.blocked).toBe(false);
    expect((r1.results[0] as Rec).write).toEqual(["harmony.json"]);
    expect((await readJson(path.join(root, "harmony.json"))).storageFormat.split).toEqual(["conventions"]);
    expect(await fs.access(path.join(dd, "conventions", "catalog.json")).then(() => true, () => false)).toBe(false);
    const dry = await migrate(root, "single", false);
    expect((dry.results[0] as Rec).write).toEqual(["harmony.json"]);
    const r2 = await migrate(root, "single");
    expect(r2.blocked).toBe(false);
    expect(await fs.access(path.join(dd, "conventions", "catalog.json")).then(() => true, () => false)).toBe(false);
    expect(await fs.readFile(path.join(root, "harmony.json"), "utf-8")).toBe(harmonyBefore);
    clearConventionsCache();
    expect(await readConventions(root)).toBeNull();
    expect(git(root, "status", "--porcelain", "--untracked-files=all")).toBe("");
  }, 60_000);
});

describe("名前とファイル", () => {
  it("組み込みの区分 (shared の CONVENTION_CATEGORIES) は、規約のスキーマの区分と同じ (並びも)", async () => {
    const schema = await readJson(path.join(REPO, "schemas/v3/conventions.v3.schema.json"));
    const notCategories = ["$schema", "version", "description", "updatedAt", "i18n", "extensionCategories"];
    expect([...CONVENTION_CATEGORIES]).toEqual(Object.keys(schema.properties).filter((k) => !notCategories.includes(k)));
  });

  it("ファイル名にできない文字を含むキー (permission の product:view) は %XX のファイル名になり、@conv の参照と読み出しは変わらない", async () => {
    const root = await copySample("retail");
    await migrate(root, "split");
    const dd = await dataDirOf(root);
    expect(await fs.access(path.join(dd, "conventions", "permission", "product%3Aview.json")).then(() => true, () => false)).toBe(true);
    clearConventionsCache();
    expect((await readConventions(root) as Rec).permission["product:view"]).toBeDefined();
  }, 60_000);

  it("手で決まりと違う名前で置いたファイル (msg/a b.json) も読め、その規約を直すと決まりの名前 (a%20b.json) に書き直して、前のファイルを消す", async () => {
    const root = await copySample("realestate");
    await migrate(root, "split");
    const dd = await dataDirOf(root);
    await fs.mkdir(path.join(dd, "conventions", "msg"), { recursive: true });
    await writeJsonRaw(path.join(dd, "conventions", "msg", "a b.json"), { order: 1000, value: { template: "手で置いた" } });
    clearConventionsCache();
    const base = await readConventions(root) as Rec;
    expect(base.msg["a b"].template).toBe("手で置いた");
    const next = structuredClone(base); next.msg["a b"] = { template: "直した" };
    await writeConventions(next, root, { base });
    const names = await fs.readdir(path.join(dd, "conventions", "msg"));
    expect(names).toContain("a%20b.json");
    expect(names).not.toContain("a b.json");
    clearConventionsCache();
    expect((await readConventions(root) as Rec).msg["a b"].template).toBe("直した");
    expect(await collectConventionsStorageIssues(root)).toEqual([]);
  }, 60_000);

  it("大文字と小文字だけが違うキーがあると移さない (何も書かない)", async () => {
    const root = await copySample("diary");
    const dd = await dataDirOf(root);
    const f = path.join(dd, "conventions", "catalog.json");
    const d = await readJson(f);
    d.msg.Dup = { template: "a" }; d.msg.dup = { template: "b" };
    await writeJsonRaw(f, d);
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "dup");
    const r = await migrate(root, "split");
    expect(r.blocked).toBe(true);
    expect((r.results[0] as Rec).blockers.join("\n")).toMatch(/大文字と小文字/);
    expect(git(root, "status", "--porcelain")).toBe("");
  }, 60_000);
});

describe("手引き (docs/user-guide/storage-migration.md) の、直に読むアプリの直し方", () => {
  it("予行と実行の返りに、直に読むアプリ・道具を先に直す知らせが出る。前の形へ戻すとき・もう新しい形のときは出ない", async () => {
    const root = await copySample("retail");
    const dry = await migrate(root, "split", false);
    expect(dry.notices.join()).toContain("conventions/catalog.json");
    expect(dry.notices.join()).toContain("storage-migration.md");
    expect((await migrate(root, "split")).notices).toEqual(dry.notices);
    expect((await migrate(root, "split", false)).notices).toEqual([]);
    expect((await migrate(root, "single", false)).notices).toEqual([]);
  }, 60_000);

  it("見本のコードは、同梱のサンプル全部で、移す前と後に同じ規約 (並びも) を返す", async () => {
    const guide = await fs.readFile(path.join(REPO, "docs/user-guide/storage-migration.md"), "utf-8");
    const code = /```js\n([\s\S]*?)```/.exec(guide)![1];
    const file = path.join(BASE, "read-conventions.mjs");
    await fs.writeFile(file, code);
    const { readConventions: read } = await import(file) as { readConventions: (dataDir: string) => Rec };
    // 区分だけを、並びも含めて比べる (説明・版などの欄と、区分どうしの並びは対象の外)
    const entriesOf = (all: Rec) => Object.fromEntries(CONVENTION_CATEGORIES.filter((c) => Object.keys(all[c] ?? {}).length).map((c) => [c, Object.entries(all[c])]));
    for (const name of (await fs.readdir(path.join(REPO, "examples"), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name)) {
      const root = await copySample(name);
      const dd = await dataDirOf(root);
      const before = entriesOf(read(dd));
      await migrate(root, "split");
      expect(entriesOf(read(dd)), name).toEqual(before);
    }
  }, 120_000);
});
