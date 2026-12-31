/**
 * 運用の記録 (承認・レビューのコメント・生成の記録)・点検の設定 (抑制・独自ルール)・拡張を 1 件 1 ファイルで保存する形 (#1832。docs/spec/records-storage.md)。
 * - 同梱のサンプル全部を写して、記録を足してから移す: 読み取り (画面・MCP) と書き出しの中身が移す前と同じ / 戻すと 1 文字も違わない
 * - 1 件も無いワークスペースでは、印だけが付き、ファイルは増えない
 * - 2 つの枝で別々の承認・コメント・生成の記録・拡張・抑制・ルールを足す・直すを行っても、git の取り込みでぶつからない (前の形はぶつかる)
 * - 新しい形の書き込みは、変わった 1 件のファイルだけ / 両方の形なら読めるが書き込みを断る / 移す途中で止まっても失わない / 移すあいだの書き込みは待つ
 * - 生成の記録の名前: 長い道・日本語の道・大文字と小文字だけ違う道でも移せて、別のファイルになる
 * - 拡張: 名前空間のフォルダ (extensions/steps/ のように種類と同じ名前でも)・統合の形 (extensions/<名前空間>.v3.json) を読み違えず、移す命令が触らない
 * - 消した拡張 1 件を版から戻せる / 外の書き換えを知らせる
 */
import { afterAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { GENERATION_DEF, GENERATION_NAME_READABLE_MAX_BYTES, checkWorkspaceFormat, generationEntryName, issueKey } from "@harmony/shared";
import { createMcpServer } from "./mcpServer.js";
import { connect as wsConnect, disconnect as wsDisconnect, setActivePath } from "./workspaceState.js";
import { readExtensionsBundle, readProject, writeExtensionsFile } from "./projectStorage.js";
import { migrateStorage } from "./storageMigration.js";
import { collectDiagramStorageIssues } from "./schemaIssues.js";
import { CollectionBothFormsError, clearCollectionCache } from "./collectionStorage.js";
import { readCheckSettings, saveRules, suppressIssue } from "./designCheckSettings.js";
import { addComment, recordGeneration, transitionApproval } from "./ops/service.js";
import { approvalsStore, commentsStore, generationStore } from "./ops/stores.js";
import { classifyChangedPath } from "./externalChanges.js";
import { restoreEntityVersionToFile } from "./fileVersions.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = path.join(os.tmpdir(), `records-split-${process.pid}-${Date.now()}`);
type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- 試験で JSON を自由に辿るため
let n = 0;
const KINDS = [
  "approvals", "review-comments", "generation", "design-check",
  "extension-steps", "extension-field-types", "extension-triggers", "extension-db-operations", "extension-response-types",
];

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "core.quotepath=false", "-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });
const exists = (p: string) => fs.access(p).then(() => true, () => false);
const dataDirOf = async (root: string) => path.join(root, (JSON.parse(await fs.readFile(path.join(root, "harmony.json"), "utf-8")) as Rec).dataDir);
const readJson = async (abs: string): Promise<Rec> => JSON.parse(await fs.readFile(abs, "utf-8"));
const migrate = (root: string, to: "split" | "single", apply = true, only: string[] = KINDS) => migrateStorage(root, to, { only, apply, listFiles: true });

/** 同梱のサンプルを写す (作業用のフォルダは写さない)。git で元を残す */
async function copySample(name: string): Promise<string> {
  const root = path.join(BASE, `${name}-${++n}`);
  await fs.cp(path.join(REPO, "examples", name), root, { recursive: true, filter: (p) => !p.split(path.sep).includes("generated") && !p.includes(".harmony-") });
  git(root, "init", "-q");
  await fs.writeFile(path.join(root, ".gitignore"), ".harmony-*/\n.edit-sessions*/\n");
  git(root, "add", "-A"); git(root, "commit", "-q", "-m", "base");
  clearCollectionCache();
  return root;
}

/** 設計の id (種類ごとに最初の数件) */
async function idsOf(root: string): Promise<{ screens: string[]; tables: string[] }> {
  const p = await readProject(root) as Rec;
  return { screens: (p.entities?.screens ?? []).map((s: Rec) => String(s.id)), tables: (p.entities?.tables ?? []).map((t: Rec) => String(t.id)) };
}

/** 抑制の頼み (印は内容から作る) */
const suppression = (message: string, reason = "意図どおり") => {
  const severity = "warning" as const, section = "試験";
  return { key: issueKey({ severity, section, message }), reason, severity, section, message };
};

/** 運用の記録・点検の設定・拡張を、Harmony の保存そのもので足す (試験の入力) */
async function seed(root: string): Promise<void> {
  const { screens, tables } = await idsOf(root);
  const s0 = screens[0], s1 = screens[1] ?? screens[0];
  const t0 = tables[0] ?? null;
  await transitionApproval(root, "人", { kind: "screen", id: s0, to: "review" });
  if (s1 !== s0) await transitionApproval(root, "人", { kind: "screen", id: s1, to: "review", note: "見てください" });
  await addComment(root, "人", { target: { kind: "screen", id: s0 }, text: "この画面の項目名を見直す", notify: false });
  await addComment(root, "人", { target: { kind: "screen", id: s1, path: "items.name" }, text: "必須にする?", notify: false });
  await recordGeneration(root, { outputs: [
    { path: "src/app/one.ts", sources: [{ kind: "screen", id: s0 }], generator: "generate-code" },
    { path: "src/app/画面/二つ目の画面.tsx", sources: [{ kind: "screen", id: s1 }] },
    ...(t0 ? [{ path: "db/ddl.sql", base: "generated-code", sources: [{ kind: "table", id: t0 }] }] : []),
  ] });
  await suppressIssue(root, suppression("試験の指摘 1"));
  await suppressIssue(root, { ...suppression("試験の指摘 2"), expiresOn: "2099-12-31" });
  await saveRules(root, [
    { id: "desc-required", name: "説明は必須", target: "screen", path: "description", check: { type: "required" }, severity: "warning" },
    { id: "name-pattern", name: "名前の形", target: "table", path: "physicalName", check: { type: "pattern", pattern: "^[a-z_]+$" }, severity: "info" },
  ]);
  const bundle = await readExtensionsBundle(root);
  const nsOf = (t: string) => ((bundle as Rec)[t]?.namespace as string | undefined) ?? "shop";
  await writeExtensionsFile("steps", { namespace: nsOf("steps"), steps: { ...(((bundle as Rec).steps?.steps) ?? {}), StockCheck: { label: "在庫を確かめる", icon: "bi-box", description: "在庫", schema: { type: "object" } }, PointGrant: { label: "ポイント", icon: "bi-star", description: "付与", schema: { type: "object" } } } }, root);
  await writeExtensionsFile("fieldTypes", { namespace: nsOf("fieldTypes"), fieldTypes: [...(((bundle as Rec).fieldTypes?.fieldTypes) ?? []), { kind: "postalCode", label: "郵便番号" }, { kind: "phoneNumber", label: "電話番号" }] }, root);
  await writeExtensionsFile("triggers", { namespace: nsOf("triggers"), triggers: [...(((bundle as Rec).triggers?.triggers) ?? []), { value: "batchNightly", label: "夜間" }] }, root);
  await writeExtensionsFile("dbOperations", { namespace: nsOf("dbOperations"), dbOperations: [...(((bundle as Rec).dbOperations?.dbOperations) ?? []), { value: "UPSERT", label: "あれば更新" }] }, root);
  await writeExtensionsFile("responseTypes", { namespace: nsOf("responseTypes"), responseTypes: { ...(((bundle as Rec).responseTypes?.responseTypes) ?? {}), PagedList: { schema: { type: "object" } } } }, root);
}

/** MCP (メモリ上の transport) で 1 つのワークスペースにつなぐ */
async function mcpOn(root: string): Promise<{ call: (name: string, args?: Rec) => Promise<string>; close: () => Promise<void> }> {
  const session = `rs-${process.pid}-${++n}`;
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
        if (["_version", "version", "versions", "baseVersion", "generatedAt", "exportedAt", "recentChanges", "modifiedAt"].includes(k)) continue;
        out[k] = strip(val);
      }
      return out;
    }
    return typeof x === "string" ? x.split(root).join("<WS>") : x;
  };
  return strip(v);
}

/** 移す前後で比べる読み取り (保存の道具・MCP) と書き出し */
async function observe(root: string): Promise<Record<string, unknown>> {
  const m = await mcpOn(root);
  try {
    const out: Record<string, unknown> = {
      approvals: (await approvalsStore.read(root)),
      comments: (await commentsStore.read(root)),
      generation: (await generationStore.read(root)),
      checkSettings: await readCheckSettings(root),
      extensions: await readExtensionsBundle(root),
    };
    const reads: Array<[string, Rec]> = [
      ["list_review_comments", { status: "all" }], ["check_generation_drift", {}], ["get_regeneration_diff", {}], ["list_extensions", {}],
      ["get_project_context", {}], ["check_design", {}], ["get_test_viewpoints", {}], ["generate_ddl", { dialect: "postgresql" }],
    ];
    for (const [name, args] of reads) {
      let text: string;
      try { text = await m.call(name, args); } catch (e) { text = `ERROR ${(e as Error).message}`; }
      out[`${name}:${JSON.stringify(args)}`] = normalize(text, root);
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

/** データフォルダの中のファイルの一覧 (隠しフォルダを除く) */
async function listFiles(dir: string, base = dir): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.name.startsWith(".")) continue;
    const a = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...await listFiles(a, base)); else out.push(path.relative(base, a).split(path.sep).join("/"));
  }
  return out.sort();
}

afterAll(async () => { await fs.rm(BASE, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

// ── 同梱のサンプル全部 ─────────────────────────────────────────────────────────

const SAMPLES = ["retail", "realestate", "household-budget", "diary", "english-learning", "english-learning-tailwind"];

describe.each(SAMPLES)("同梱のサンプル %s に記録を足して、移す・戻す", (sample) => {
  let root = "";
  let before: Record<string, unknown> = {};
  let beforeCmd: Record<string, string> = {};

  it("移すと、前の形のファイルの差分は集まりを外す行だけ、harmony.json は印だけ、1 件ずつのファイルができる。読み取りと書き出しは移す前と同じ", async () => {
    root = await copySample(sample);
    await seed(root);
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "seeded");
    before = await observe(root);
    beforeCmd = await exportByCommands(root);
    expect(git(root, "status", "--porcelain")).toBe("");
    const dry = await migrate(root, "split", false);
    expect(dry.dryRun).toBe(true);
    expect(dry.blocked).toBe(false);
    expect(git(root, "status", "--porcelain")).toBe("");
    const r = await migrate(root, "split");
    expect(r.blocked).toBe(false);
    for (const x of r.results as Rec[]) { expect(x.from, x.kind).toBe("single"); expect(x.differences).toEqual([]); }
    const dd = path.relative(root, await dataDirOf(root)).split(path.sep).join("/");
    for (const f of ["approvals.json", "review-comments.json", "generation.json", "design-check.json", "extensions/steps.json", "extensions/field-types.json", "extensions/triggers.json", "extensions/db-operations.json", "extensions/response-types.json"]) {
      const d = git(root, "diff", "-U0", "--", `${dd}/${f}`);
      for (const l of d.split("\n").filter((x) => /^\+(?!\+)/.test(x))) expect(l, f).toMatch(/^\+\s*"(items|threads|outputs|suppressions|rules|steps|fieldTypes|triggers|dbOperations|responseTypes)": (\{\}|\[\]),?$/);
    }
    const hDiff = git(root, "diff", "-U0", "--", "harmony.json").split("\n").filter((l) => /^[+-](?![+-])/.test(l));
    for (const l of hDiff) expect(l).toMatch(/storageFormat|"version"|"split"|"writtenBy"|"(approvals|review-comments|generation|design-check|extension-[a-z-]+)",?|^\+\s*\],?$|^[+-]\s*\},?$/);
    const added = git(root, "ls-files", "--others", "--exclude-standard").split("\n").filter(Boolean);
    const counted = (r.results as Rec[]).reduce((s, x) => s + Object.values(x.counts as Record<string, number>).reduce((a, b) => a + b, 0), 0);
    expect(added.length).toBe(counted);
    for (const f of added) {
      expect(f).toMatch(new RegExp(`^${dd}/(approvals|review-comments|generation|design-check/(suppressions|rules)|extension-entries/(steps|field-types|triggers|db-operations|response-types))/[^/]+\\.json$`));
      const keys = Object.keys(await readJson(path.join(root, f)));
      expect(keys).toEqual(f.includes("/extension-entries/") ? ["$schema", "order", "value"] : ["order", "value"]);
    }
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "migrated");
    clearCollectionCache();
    const after = await observe(root);
    for (const k of Object.keys(before)) expect(after[k], k).toEqual(before[k]);
    const afterCmd = await exportByCommands(root);
    expect(Object.keys(afterCmd).sort()).toEqual(Object.keys(beforeCmd).sort());
    for (const k of Object.keys(beforeCmd)) expect(afterCmd[k], k).toBe(beforeCmd[k]);
    expect(git(root, "status", "--porcelain")).toBe("");
    const raw = await readJson(path.join(root, "harmony.json"));
    expect(raw.storageFormat.split).toEqual(KINDS);
    expect(checkWorkspaceFormat(raw, { knownSplits: ["entity-lists", "conventions"] })?.code).toBe("storage-format-unknown-split");
    expect(checkWorkspaceFormat(raw)).toBeNull();
  }, 300_000);

  it("前の形に戻すと、どのファイルも 1 文字も元と変わらない。2 回目の行って戻すも同じ", async () => {
    const r = await migrate(root, "single");
    expect(r.blocked).toBe(false);
    expect(git(root, "diff", "--stat", "HEAD~1")).toBe("");
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "round1");
    await migrate(root, "split");
    await migrate(root, "single");
    expect(git(root, "status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(git(root, "diff", "--stat", "HEAD~2", "HEAD")).toBe("");
  }, 120_000);
});

// ── 1 件も無いワークスペース ───────────────────────────────────────────────────

describe("記録・拡張・抑制が 1 件も無いワークスペース", () => {
  it("移すと印だけが付き、ファイルは増えない。前の形のファイルが無ければ作らない。戻すと元どおり", async () => {
    const root = await copySample("diary");
    const dd = await dataDirOf(root);
    // 点検の設定・拡張のファイルを、無い・中身の無い形にしておく (サンプルにあれば消す)
    await fs.rm(path.join(dd, "design-check.json"), { force: true });
    git(root, "add", "-A"); git(root, "commit", "-q", "--allow-empty", "-m", "empty");
    const filesBefore = await listFiles(dd);
    const r = await migrate(root, "split");
    expect(r.blocked).toBe(false);
    expect(await listFiles(dd)).toEqual(filesBefore);
    expect((await readJson(path.join(root, "harmony.json"))).storageFormat.split).toEqual(KINDS);
    // 1 件目を足すと、そのファイルだけができる (前の形のファイルは作らない)
    await suppressIssue(root, suppression("最初の抑制"));
    const added = (await listFiles(dd)).filter((f) => !filesBefore.includes(f));
    expect(added).toHaveLength(1);
    expect(added[0]).toMatch(/^design-check\/suppressions\/i-[0-9a-f]{16}\.json$/);
    expect(await exists(path.join(dd, "design-check.json"))).toBe(false);
    expect((await readCheckSettings(root)).settings.suppressions).toHaveLength(1);
    // 拡張: 名前空間を持つ最初の 1 件は、名前空間を残すために種類のファイルを作る
    await writeExtensionsFile("fieldTypes", { namespace: "diary", fieldTypes: [{ kind: "mood", label: "気分" }] }, root);
    expect((await readJson(path.join(dd, "extensions", "field-types.json")))).toEqual({ namespace: "diary", fieldTypes: [] });
    expect(((await readExtensionsBundle(root)).fieldTypes as Rec)).toEqual({ namespace: "diary", fieldTypes: [{ kind: "mood", label: "気分" }] });
    // 戻すと、足したものは前の形のファイルに入る
    const back = await migrate(root, "single");
    expect(back.blocked).toBe(false);
    expect((await readJson(path.join(dd, "design-check.json"))).suppressions).toHaveLength(1);
    expect(await exists(path.join(dd, "design-check"))).toBe(false);
    expect(await exists(path.join(dd, "extension-entries"))).toBe(false);
  }, 120_000);
});

// ── git の取り込み ─────────────────────────────────────────────────────────────

describe("2 つの枝で、別々の承認・コメント・生成の記録・拡張・抑制・ルールを足す・直しても、git の取り込みでぶつからない", () => {
  async function branches(form: "split" | "single"): Promise<{ conflicts: string[]; root: string }> {
    const root = await copySample("retail");
    await seed(root);
    if (form === "split") expect((await migrate(root, "split")).blocked).toBe(false);
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "base2");
    const { screens, tables } = await idsOf(root);
    // 枝 a
    git(root, "checkout", "-q", "-b", "a");
    clearCollectionCache();
    await transitionApproval(root, "人A", { kind: "screen", id: screens[2], to: "review" });
    await transitionApproval(root, "人A", { kind: "screen", id: screens[0], to: "approved" });
    await addComment(root, "人A", { target: { kind: "table", id: tables[0] }, text: "A の指摘", notify: false });
    await recordGeneration(root, { outputs: [{ path: "src/a-only.ts", sources: [{ kind: "screen", id: screens[2] }] }] });
    await suppressIssue(root, suppression("A の抑制"));
    await saveRules(root, [...(await readCheckSettings(root)).settings.rules, { id: "a-rule", name: "A のルール", target: "screen", path: "purpose", check: { type: "required" }, severity: "info" }]);
    const fa = (await readExtensionsBundle(root)).fieldTypes as Rec;
    await writeExtensionsFile("fieldTypes", { ...fa, fieldTypes: [...fa.fieldTypes, { kind: "aType", label: "A の型" }] }, root);
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "a");
    // 枝 b (同じ元から)
    git(root, "checkout", "-q", "main");
    git(root, "checkout", "-q", "-b", "b");
    clearCollectionCache();
    await transitionApproval(root, "人B", { kind: "screen", id: screens[3], to: "review" });
    await addComment(root, "人B", { target: { kind: "table", id: tables[1] }, text: "B の指摘", notify: false });
    await recordGeneration(root, { outputs: [{ path: "src/b-only.ts", sources: [{ kind: "table", id: tables[1] }] }] });
    await suppressIssue(root, suppression("B の抑制"));
    await saveRules(root, [...(await readCheckSettings(root)).settings.rules, { id: "b-rule", name: "B のルール", target: "table", path: "description", check: { type: "required" }, severity: "info" }]);
    const fb = (await readExtensionsBundle(root)).fieldTypes as Rec;
    await writeExtensionsFile("fieldTypes", { ...fb, fieldTypes: [...fb.fieldTypes, { kind: "bType", label: "B の型" }] }, root);
    const sb = (await readExtensionsBundle(root)).steps as Rec;
    await writeExtensionsFile("steps", { ...sb, steps: { ...sb.steps, StockCheck: { ...sb.steps.StockCheck, description: "B で直した" } } }, root);
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "b");
    let conflicts: string[] = [];
    try { git(root, "merge", "-q", "--no-edit", "a"); } catch {
      conflicts = git(root, "diff", "--name-only", "--diff-filter=U").split("\n").filter(Boolean);
      git(root, "merge", "--abort");
    }
    clearCollectionCache();
    return { conflicts, root };
  }

  it("新しい形: ぶつからず、両方の枝の直しが残る", async () => {
    const { conflicts, root } = await branches("split");
    expect(conflicts).toEqual([]);
    const { screens, tables } = await idsOf(root);
    const appr = (await approvalsStore.read(root)).value.items;
    expect(appr.find((a) => a.id === screens[2])?.state).toBe("review");
    expect(appr.find((a) => a.id === screens[3])?.state).toBe("review");
    expect(appr.find((a) => a.id === screens[0])?.state).toBe("approved");
    const texts = (await commentsStore.read(root)).value.threads.map((t) => t.messages[0].text);
    expect(texts).toEqual(expect.arrayContaining(["A の指摘", "B の指摘"]));
    expect((await commentsStore.read(root)).value.threads.find((t) => t.target.id === tables[0] && t.messages[0].text === "A の指摘")).toBeTruthy();
    const outs = (await generationStore.read(root)).value.outputs.map((o) => o.path);
    expect(outs).toEqual(expect.arrayContaining(["src/a-only.ts", "src/b-only.ts"]));
    const cs = (await readCheckSettings(root)).settings;
    expect(cs.suppressions.map((s) => s.message)).toEqual(expect.arrayContaining(["A の抑制", "B の抑制"]));
    expect(cs.rules.map((r) => r.id)).toEqual(expect.arrayContaining(["a-rule", "b-rule"]));
    const ext = await readExtensionsBundle(root) as Rec;
    expect(ext.fieldTypes.fieldTypes.map((x: Rec) => x.kind)).toEqual(expect.arrayContaining(["aType", "bType"]));
    expect(ext.steps.steps.StockCheck.description).toBe("B で直した");
    // 両方の枝が末尾に足した 1 件は、同じ並びの番号になる。取り込んだあとは、重なりだけを警告で知らせる (#1848)
    const details = (await collectDiagramStorageIssues(root)).map((i) => i.detail ?? "");
    expect(details.every((d) => d.startsWith("[order-overlap] "))).toBe(true);
    expect(details).toEqual(expect.arrayContaining([
      expect.stringMatching(/^\[order-overlap\] 承認で.*「screen\.cart」と「screen\.inventory-list」/),
      expect.stringMatching(/^\[order-overlap\] 点検の設定の独自ルールで.*「a-rule」と「b-rule」/),
      expect.stringMatching(/^\[order-overlap\] 拡張 \(項目の型\)で.*「aType」と「bType」/),
    ]));
    expect(details).toHaveLength(6);
  }, 180_000);

  it("前の形: 同じ配列の末尾に足すので、記録・点検の設定・拡張のファイルがぶつかる (比べのため)", async () => {
    const { conflicts } = await branches("single");
    for (const f of ["approvals.json", "review-comments.json", "generation.json", "design-check.json", "extensions/field-types.json"]) expect(conflicts.some((c) => c.endsWith(f)), f).toBe(true);
  }, 180_000);
});

// ── 書き込みの形 ───────────────────────────────────────────────────────────────

describe("新しい形の書き込み", () => {
  it("1 件を足す・直す・消すと、その 1 件のファイルだけが変わる。前の形のファイルは書かない", async () => {
    const root = await copySample("retail");
    await seed(root);
    await migrate(root, "split");
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "m");
    const status = () => git(root, "status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean).map((l) => l.slice(3));
    const { screens, tables } = await idsOf(root);
    await transitionApproval(root, "人", { kind: "screen", id: screens[0], to: "approved" });
    expect(status()).toEqual([`harmony/approvals/screen.${screens[0]}.json`]);
    git(root, "commit", "-qam", "1");
    await suppressIssue(root, suppression("足した抑制"));
    expect(status()).toHaveLength(1);
    expect(status()[0]).toMatch(/^harmony\/design-check\/suppressions\/i-[0-9a-f]{16}\.json$/);
    git(root, "add", "-A"); git(root, "commit", "-qm", "2");
    await recordGeneration(root, { outputs: [{ path: "src/x.ts", sources: [{ kind: "table", id: tables[0] }] }] });
    expect(status()).toEqual([`harmony/generation/${generationEntryName({ path: "src/x.ts" })}.json`]);
    git(root, "add", "-A"); git(root, "commit", "-qm", "3");
    const ft = (await readExtensionsBundle(root)).fieldTypes as Rec;
    await writeExtensionsFile("fieldTypes", { ...ft, fieldTypes: ft.fieldTypes.filter((x: Rec) => x.kind !== "postalCode") }, root);
    expect(status()).toEqual(["harmony/extension-entries/field-types/postalCode.json"]);
    // 同じ中身でもう一度保存しても、どのファイルも変わらない
    git(root, "add", "-A"); git(root, "commit", "-qm", "4");
    await writeExtensionsFile("fieldTypes", (await readExtensionsBundle(root)).fieldTypes, root);
    await saveRules(root, (await readCheckSettings(root)).settings.rules);
    expect(status()).toEqual([]);
    // 消した拡張 1 件を、版から戻せる (1 件のファイルの版)
    const m = await mcpOn(root);
    try {
      await m.call("add_field_type_extension", { kind: "tempType", label: "仮" }).catch(() => undefined);
      const before = ((await readExtensionsBundle(root)).fieldTypes as Rec).fieldTypes.length;
      const removed = JSON.parse(await m.call("remove_extension", { type: "fieldTypes", value: "phoneNumber", apply: true, force: true })) as Rec;
      expect(removed.deleted).toBe(true);
      expect(((await readExtensionsBundle(root)).fieldTypes as Rec).fieldTypes.length).toBe(before - 1);
      expect(await exists(path.join(root, "harmony/extension-entries/field-types/phoneNumber.json"))).toBe(false);
      await m.call("restore_version", removed.restore.args);
      expect(((await readExtensionsBundle(root)).fieldTypes as Rec).fieldTypes.map((x: Rec) => x.kind)).toContain("phoneNumber");
      expect(await exists(path.join(root, "harmony/extension-entries/field-types/phoneNumber.json"))).toBe(true);
    } finally { await m.close(); }
  }, 120_000);

  it("設計を改名すると、承認のファイルは新しい名前 (<種類>.<新しい id>) になり、コメント・生成の記録は中の id だけが変わる", async () => {
    const root = await copySample("retail");
    await seed(root);
    await migrate(root, "split");
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "m");
    const { screens } = await idsOf(root);
    const from = screens[0], to = `${from}-renamed`;
    const { renameOpsRecords } = await import("./ops/service.js");
    await renameOpsRecords(root, "screen", from, to);
    const dd = await dataDirOf(root);
    expect(await exists(path.join(dd, "approvals", `screen.${from}.json`))).toBe(false);
    expect((await readJson(path.join(dd, "approvals", `screen.${to}.json`))).value.id).toBe(to);
    const changedFiles = git(root, "status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean).map((l) => l.slice(3));
    expect(changedFiles.every((f) => /^harmony\/(approvals|review-comments|generation)\//.test(f)), changedFiles.join(",")).toBe(true);
    expect((await approvalsStore.read(root)).value.items.some((a) => a.id === to)).toBe(true);
    expect((await commentsStore.read(root)).value.threads.some((t) => t.target.id === to)).toBe(true);
    expect((await generationStore.read(root)).value.outputs.some((o) => o.sources.some((x) => x.id === to))).toBe(true);
  }, 120_000);

  it("拡張の 1 件だけを版から戻すと、ほかの 1 件は変わらない (restoreEntityVersionToFile の entry)", async () => {
    const root = await copySample("retail");
    await seed(root);
    await migrate(root, "split");
    const ft = (await readExtensionsBundle(root)).fieldTypes as Rec;
    await writeExtensionsFile("fieldTypes", { ...ft, fieldTypes: ft.fieldTypes.map((x: Rec) => (x.kind === "postalCode" ? { ...x, label: "直した" } : x)) }, root);
    const { listEntityVersions } = await import("./fileVersions.js");
    const versions = await listEntityVersions(root, "extension", "fieldTypes/postalCode");
    expect(versions.length).toBeGreaterThan(0);
    await restoreEntityVersionToFile(root, "extension", "fieldTypes", versions[0].id, { entry: "postalCode", overwrite: true });
    const after = ((await readExtensionsBundle(root)).fieldTypes as Rec).fieldTypes as Rec[];
    expect(after.find((x) => x.kind === "postalCode")?.label).toBe("郵便番号");
    expect(after.find((x) => x.kind === "phoneNumber")?.label).toBe("電話番号");
  }, 120_000);
});

// ── 両方の形・移す途中・移すあいだの書き込み ─────────────────────────────────────

describe("両方の形があるとき・移す途中で止まったとき", () => {
  it("両方の形 (移す前の枝を取り込んだ): 読めるが書き込みを断り、点検で知らせる。移す命令をもう一度流すと片付く", async () => {
    const root = await copySample("retail");
    await seed(root);
    const dd = await dataDirOf(root);
    const oldCheck = await fs.readFile(path.join(dd, "design-check.json"), "utf-8");
    const oldApprovals = await fs.readFile(path.join(dd, "approvals.json"), "utf-8");
    await migrate(root, "split");
    // 移す前の枝の、前の形のファイルが戻ってきた (中身のある集まり)
    await fs.writeFile(path.join(dd, "design-check.json"), oldCheck);
    await fs.writeFile(path.join(dd, "approvals.json"), oldApprovals);
    clearCollectionCache();
    const suppressed = (await readCheckSettings(root)).settings.suppressions.length;
    expect(suppressed).toBeGreaterThanOrEqual(2);
    expect((await approvalsStore.read(root)).value.items.length).toBeGreaterThan(0);
    await expect(suppressIssue(root, suppression("両方の形での抑制"))).rejects.toBeInstanceOf(CollectionBothFormsError);
    const { screens } = await idsOf(root);
    await expect(transitionApproval(root, "人", { kind: "screen", id: screens[0], to: "approved" })).rejects.toBeInstanceOf(CollectionBothFormsError);
    const issues = await collectDiagramStorageIssues(root);
    expect(issues.some((i) => i.section === "点検の設定の保存" && /両方/.test(i.message))).toBe(true);
    expect(issues.some((i) => i.section === "運用の記録の保存" && /両方/.test(i.message))).toBe(true);
    const r = await migrate(root, "split");
    expect(r.blocked).toBe(false);
    clearCollectionCache();
    expect(await collectDiagramStorageIssues(root)).toEqual([]);
    await suppressIssue(root, suppression("片付けたあとの抑制"));
    expect((await readCheckSettings(root)).settings.suppressions.length).toBe(suppressed + 1);
  }, 120_000);

  it("1 件ずつのファイルを書いたところで止まった (印がまだ無い): 前の形のまま読め、もう一度流すと移る。読めない 1 件のファイルがあると書き込みを断る", async () => {
    const root = await copySample("retail");
    await seed(root);
    const dd = await dataDirOf(root);
    const beforeGen = (await generationStore.read(root)).value;
    const genText = await fs.readFile(path.join(dd, "generation.json"), "utf-8");
    const harmonyText = await fs.readFile(path.join(root, "harmony.json"), "utf-8");
    await migrate(root, "split", true, ["generation"]);
    const files = await listFiles(path.join(dd, "generation"));
    // 移す途中の、1 件ずつのファイルを書いたあと・印と前の形のファイルを書く前で止まった形
    await fs.writeFile(path.join(dd, "generation.json"), genText);
    await fs.writeFile(path.join(root, "harmony.json"), harmonyText);
    clearCollectionCache();
    expect(await listFiles(path.join(dd, "generation"))).toEqual(files);
    expect((await generationStore.read(root)).value).toEqual(beforeGen);
    expect((await collectDiagramStorageIssues(root)).some((i) => i.section === "運用の記録の保存" && /前の形/.test(i.message))).toBe(true);
    const again = await migrate(root, "split", true, ["generation"]);
    expect(again.blocked).toBe(false);
    clearCollectionCache();
    expect((await generationStore.read(root)).value).toEqual(beforeGen);
    // 読めない 1 件のファイル: 読みは続き、書き込みは断る (前の形の壊れた JSON と同じ)
    await fs.writeFile(path.join(dd, "generation", files[0]), "{ 壊れた");
    clearCollectionCache();
    expect((await generationStore.read(root)).value.outputs.length).toBe(beforeGen.outputs.length - 1);
    const { tables } = await idsOf(root);
    await expect(recordGeneration(root, { outputs: [{ path: "src/new.ts", sources: [{ kind: "table", id: tables[0] }] }] })).rejects.toThrow(/読めない/);
    expect((await collectDiagramStorageIssues(root)).some((i) => i.severity === "error" && i.section === "運用の記録の保存")).toBe(true);
  }, 120_000);

  it("拡張も、読めない・食い違う 1 件のファイルがあると書き込みを断る (同じ名前を足して壊れたファイルを黙って上書きしない。独立レビューの指摘)", async () => {
    const root = await copySample("retail");
    await seed(root);
    await migrate(root, "split");
    const dd = await dataDirOf(root);
    const broken = path.join(dd, "extension-entries", "field-types", "postalCode.json");
    await fs.writeFile(broken, "<<<<<<< ours\n{}\n=======\n{}\n>>>>>>> theirs\n");
    clearCollectionCache();
    const ft = (await readExtensionsBundle(root)).fieldTypes as Rec;
    expect(ft.fieldTypes.map((x: Rec) => x.kind)).not.toContain("postalCode");
    await expect(writeExtensionsFile("fieldTypes", { ...ft, fieldTypes: [...ft.fieldTypes, { kind: "postalCode", label: "足し直し" }] }, root)).rejects.toThrow(/読めない/);
    expect(await fs.readFile(broken, "utf-8")).toContain("<<<<<<<");
    expect((await collectDiagramStorageIssues(root)).some((i) => i.severity === "error" && i.section === "拡張の保存")).toBe(true);
  }, 120_000);

  it("両方の形から移すとき、前の形のファイルに名前の元の欄の無い 1 件があれば移さない (前の形の集まりを空にするときに消さない。独立レビューの指摘)", async () => {
    const root = await copySample("retail");
    await seed(root);
    const dd = await dataDirOf(root);
    await migrate(root, "split", true, ["design-check"]);
    const doc = await readJson(path.join(dd, "design-check.json"));
    await fs.writeFile(path.join(dd, "design-check.json"), `${JSON.stringify({ ...doc, suppressions: [{ reason: "key の無い抑制", at: "2026-12-01T00:00:00.000Z", severity: "info", section: "x", message: "x" }] }, null, 2)}\n`);
    clearCollectionCache();
    const r = await migrate(root, "split", true, ["design-check"]);
    expect(r.blocked).toBe(true);
    expect(r.results[0].blockers.join("\n")).toMatch(/印 \(key\) の無いもの/);
    expect((await readJson(path.join(dd, "design-check.json"))).suppressions).toHaveLength(1);
  }, 120_000);

  it("移すあいだのほかの書き込みは、移し終わるまで待ち、移したあとの形に入る (失わない)", async () => {
    const root = await copySample("retail");
    await seed(root);
    const moving = migrate(root, "split");
    const writing = suppressIssue(root, suppression("移す最中の抑制"));
    // 拡張の前の形の書き込みも、移す命令を待つ (待たずに前の形のファイルへ書くと、移す命令が集まりを空にするときに消えていた。本物の backend の試しで見つけた)
    const ft = (await readExtensionsBundle(root)).fieldTypes as Rec;
    const extWriting = writeExtensionsFile("fieldTypes", { ...ft, fieldTypes: [...ft.fieldTypes, { kind: "duringMove", label: "移す最中の型" }] }, root);
    const [r] = await Promise.all([moving, writing, extWriting]);
    expect(r.blocked).toBe(false);
    clearCollectionCache();
    const s = (await readCheckSettings(root)).settings.suppressions.map((x) => x.message);
    expect(s).toEqual(expect.arrayContaining(["試験の指摘 1", "試験の指摘 2", "移す最中の抑制"]));
    expect(((await readExtensionsBundle(root)).fieldTypes as Rec).fieldTypes.map((x: Rec) => x.kind)).toEqual(expect.arrayContaining(["postalCode", "phoneNumber", "duringMove"]));
    expect(await collectDiagramStorageIssues(root)).toEqual([]);
  }, 120_000);
});

describe("拡張の前の形の書き込みは、移す命令の最中は待つ", () => {
  it("移す命令が動いているあいだに足した項目の型は、移し終わるまで書かれず、終わったあとに入る (待たずに書くと、移す命令が集まりを空にするときに消える)", async () => {
    const root = await copySample("retail");
    await seed(root);
    const dd = await dataDirOf(root);
    const file = path.join(dd, "extensions", "field-types.json");
    const before = await fs.readFile(file, "utf-8");
    const { runStorageMigration } = await import("./storageCore.js");
    let release!: () => void; const gate = new Promise<void>((r) => { release = r; });
    let entered!: () => void; const inside = new Promise<void>((r) => { entered = r; });
    const moving = runStorageMigration(root, async () => { entered(); await gate; });
    await inside;
    const ft = (await readExtensionsBundle(root)).fieldTypes as Rec;
    let done = false;
    const writing = writeExtensionsFile("fieldTypes", { ...ft, fieldTypes: [...ft.fieldTypes, { kind: "duringMove", label: "移す最中の型" }] }, root).then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 300));
    expect(done).toBe(false);
    expect(await fs.readFile(file, "utf-8")).toBe(before);
    release();
    await moving; await writing;
    expect(((await readExtensionsBundle(root)).fieldTypes as Rec).fieldTypes.map((x: Rec) => x.kind)).toContain("duringMove");
  }, 60_000);
});

// ── 生成の記録の名前 ───────────────────────────────────────────────────────────

describe("生成の記録のファイル名", () => {
  it("長い道・日本語の道・大文字と小文字だけ違う道・名前の後ろが同じ道でも移せて、別のファイルになり、戻すと元どおり", async () => {
    const root = await copySample("retail");
    const dd = await dataDirOf(root);
    const longJa = `src/${"とても長い日本語のフォルダの名前".repeat(6)}/${"画面".repeat(30)}.tsx`;
    const longAscii = `src/${"a".repeat(120)}/${"b".repeat(150)}.ts`;
    const outputs = [
      { path: longJa, sources: [], at: "2026-12-01T00:00:00.000Z" },
      { path: longAscii, sources: [], at: "2026-12-01T00:00:00.000Z" },
      { path: "src/App.ts", sources: [], at: "2026-12-01T00:00:00.000Z" },
      { path: "src/app.ts", sources: [], at: "2026-12-01T00:00:00.000Z" },
      { path: "x/src/app.ts", sources: [], at: "2026-12-01T00:00:00.000Z" },
      { path: "src/app.ts", base: "generated-code", sources: [], at: "2026-12-01T00:00:00.000Z" },
    ];
    expect(longJa.length).toBeLessThanOrEqual(300);
    await fs.writeFile(path.join(dd, "generation.json"), `${JSON.stringify({ version: 1, outputs }, null, 2)}\n`);
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "gen");
    const names = outputs.map((o) => generationEntryName(o as Rec)!);
    expect(new Set(names.map((x) => x.toLowerCase())).size).toBe(outputs.length);
    for (const nm of names) expect(new TextEncoder().encode(nm).length).toBeLessThanOrEqual(GENERATION_NAME_READABLE_MAX_BYTES * 3 + 20);
    const r = await migrate(root, "split", true, ["generation"]);
    expect(r.blocked, JSON.stringify(r.results.map((x) => x.blockers))).toBe(false);
    const files = await listFiles(path.join(dd, "generation"));
    expect(files).toHaveLength(outputs.length);
    for (const f of files) expect(new TextEncoder().encode(f).length).toBeLessThan(200);
    // 中に元の道を持つ
    for (const f of files) expect(outputs.map((o) => o.path)).toContain((await readJson(path.join(dd, "generation", f))).value.path);
    clearCollectionCache();
    expect((await generationStore.read(root)).value.outputs.map((o) => `${o.base ?? ""}:${o.path}`)).toEqual(outputs.map((o) => `${o.base ?? ""}:${o.path}`));
    expect(GENERATION_DEF.parts[0].keyOf).toBe(generationEntryName);
    expect((await migrate(root, "single", true, ["generation"])).blocked).toBe(false);
    expect(git(root, "status", "--porcelain", "--untracked-files=all")).toBe("");
  }, 120_000);
});

// ── 拡張の置き場所 ─────────────────────────────────────────────────────────────

describe("拡張の 1 件のファイルは、人が置く拡張のファイルとぶつからない", () => {
  it("名前空間のフォルダ (種類と同じ名前の extensions/steps/ でも)・統合の形 (extensions/<名前空間>.v3.json) を、移す命令は消さず書き換えず、読み違えない", async () => {
    const root = await copySample("retail");
    await seed(root);
    const dd = await dataDirOf(root);
    // 名前空間「steps」のフォルダ (AGENTS.md の extensions/<namespace>/*.json の形) と、統合の形のファイル
    await fs.mkdir(path.join(dd, "extensions", "steps"), { recursive: true });
    await fs.writeFile(path.join(dd, "extensions", "steps", "catalog.json"), `${JSON.stringify({ namespace: "steps", fieldTypes: [{ kind: "nsOnly", label: "名前空間の型" }] }, null, 2)}\n`);
    git(root, "add", "-A"); git(root, "commit", "-q", "-m", "ns");
    const keep = ["extensions/steps/catalog.json", ...(await listFiles(path.join(dd, "extensions"))).filter((f) => f.endsWith(".v3.json")).map((f) => `extensions/${f}`)];
    expect(keep.some((f) => f.endsWith(".v3.json"))).toBe(true);
    const texts = Object.fromEntries(await Promise.all(keep.map(async (f) => [f, await fs.readFile(path.join(dd, f), "utf-8")] as const)));
    const bundleBefore = await readExtensionsBundle(root);
    await migrate(root, "split");
    clearCollectionCache();
    for (const f of keep) expect(await fs.readFile(path.join(dd, f), "utf-8"), f).toBe(texts[f]);
    expect(await readExtensionsBundle(root)).toEqual(bundleBefore);
    expect((await readExtensionsBundle(root) as Rec).fieldTypes.fieldTypes.map((x: Rec) => x.kind)).not.toContain("nsOnly");
    expect(await collectDiagramStorageIssues(root)).toEqual([]);
    await migrate(root, "single");
    for (const f of keep) expect(await fs.readFile(path.join(dd, f), "utf-8"), f).toBe(texts[f]);
    expect(git(root, "status", "--porcelain", "--untracked-files=all")).toBe("");
  }, 120_000);
});

// ── 外の書き換え ───────────────────────────────────────────────────────────────

describe("外の書き換えの知らせ", () => {
  it("1 件のファイルの変更を、種類ごとの知らせにする", () => {
    expect(classifyChangedPath("approvals/screen.cart.json")?.event).toBe("opsChanged");
    expect(classifyChangedPath("review-comments/t-1.json")?.event).toBe("opsChanged");
    expect(classifyChangedPath("generation/src_a.ts--0123456789abcdef.json")?.event).toBe("opsChanged");
    expect(classifyChangedPath("design-check/suppressions/i-0123456789abcdef.json")?.event).toBe("designCheckChanged");
    expect(classifyChangedPath("design-check/rules/r1.json")?.event).toBe("designCheckChanged");
    expect(classifyChangedPath("extension-entries/field-types/postalCode.json")).toEqual({ event: "extensionsChanged", data: { type: "fieldTypes" } });
    expect(classifyChangedPath("extensions/steps.json")).toEqual({ event: "extensionsChanged", data: { type: "steps" } });
    expect(classifyChangedPath("extensions/retail.v3.json")).toBeNull();
    expect(classifyChangedPath("extension-entries/unknown/x.json")).toBeNull();
  });
});

describe("全部の種類をまとめて移すとき、手引きに「動かない」と書いたファイル (docs/user-guide/storage-migration.md 0 章)", () => {
  /** データフォルダの中のファイル (隠しファイルを除く) → 中身 */
  const filesOf = async (root: string): Promise<Record<string, string>> => {
    const dd = await dataDirOf(root);
    const out: Record<string, string> = {};
    for (const f of (await fs.readdir(dd, { recursive: true, withFileTypes: true })).filter((e) => e.isFile() && !e.name.startsWith("."))) {
      const abs = path.join(f.parentPath, f.name);
      out[path.relative(dd, abs).split(path.sep).join("/")] = await fs.readFile(abs, "utf-8");
    }
    return out;
  };
  const noOrder = (text: string) => text.replace(/\n[ \t]*"order": [\d.]+,?(?=\n)/g, "");

  it.each(SAMPLES)("%s: 置き場所も中身も変わらない (設計のファイルは order の 1 行だけ増える)。戻すと、無かったファイルは残らない", async (sample) => {
    const root = await copySample(sample);
    const dd = await dataDirOf(root);
    await fs.mkdir(path.join(dd, "catalogs"), { recursive: true });
    await fs.writeFile(path.join(dd, "catalogs/external.json"), '{\n  "services": [{ "id": "mail" }]\n}\n');
    await fs.mkdir(path.join(dd, "extensions/acme"), { recursive: true });
    await fs.writeFile(path.join(dd, "extensions/acme/steps.json"), '{ "namespace": "acme" }');
    const before = await filesOf(root);
    const hj = JSON.parse(await fs.readFile(path.join(root, "harmony.json"), "utf-8"));

    expect((await migrateStorage(root, "split", { apply: true })).blocked).toBe(false);
    const after = await filesOf(root);
    const stays = Object.keys(before).filter((f) => /^(business-flows|reports|generic-definitions|catalogs)\/|^extensions\/(acme\/|[^/]+\.v3\.json$)/.test(f));
    expect(stays).toEqual(expect.arrayContaining(["catalogs/external.json", "extensions/acme/steps.json"]));
    for (const f of stays) expect(after[f], f).toBe(before[f]);
    const designs = Object.keys(before).filter((f) => /^(screens|tables|process-flows|views|view-definitions|sequences|page-layouts)\/[^/]+\.json$/.test(f));
    for (const f of designs) expect(noOrder(after[f] ?? "無い"), f).toBe(before[f]);
    const hj2 = JSON.parse(await fs.readFile(path.join(root, "harmony.json"), "utf-8"));
    expect([hj2.meta, hj2.techStack, hj2.entities?.screenGroups ?? []]).toEqual([hj.meta, hj.techStack, hj.entities?.screenGroups ?? []]);

    await migrateStorage(root, "single", { apply: true });
    expect(Object.keys(await filesOf(root)).sort()).toEqual(Object.keys(before).sort());
  }, 120_000);
});
