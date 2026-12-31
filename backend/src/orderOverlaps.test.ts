/**
 * 並びの番号 (order) の重なり (#1848): 点検が知らせる・重なりだけを直す操作 (予行が既定)・足す保存は他の件を書かない。
 * 規約 (1 件 1 ファイルの規約) と、設計の一覧 (一覧を持たない形のテーブル) で確かめる。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { assignLayoutComponentOrders, findOrderOverlaps, planOrderOverlapFix } from "@harmony/shared";
import { createMcpServer } from "./mcpServer.js";
import { connect as wsConnect, disconnect as wsDisconnect, setActivePath } from "./workspaceState.js";
import { readConventions, writeConventions } from "./projectStorage.js";
import { migrateStorage } from "./storageMigration.js";
import { collectConventionsStorageIssues, collectEntityListStorageIssues } from "./schemaIssues.js";
import { clearConventionsCache } from "./conventionsStorage.js";
import { clearFileSummariesForTest } from "./registrySummaries.js";
import { fixOrderOverlaps } from "./orderOverlapsRepair.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const BASE = path.join(os.tmpdir(), `order-overlaps-${process.pid}-${Date.now()}`);
type Rec = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- 試験で JSON を自由に辿るため
let n = 0;
const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "-c", "init.defaultBranch=main", ...args], { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });
const readJson = async (abs: string): Promise<Rec> => JSON.parse(await fs.readFile(abs, "utf-8"));
const writeJsonRaw = (abs: string, v: unknown) => fs.writeFile(abs, `${JSON.stringify(v, null, 2)}\n`);
const changed = (root: string) => git(root, "status", "--porcelain", "--untracked-files=all").split("\n").filter(Boolean).map((l) => l.slice(3)).sort();
const commit = (root: string, m: string) => { git(root, "add", "-A"); git(root, "commit", "-q", "-m", m); };

async function prepare(): Promise<{ root: string; dataRoot: string }> {
  const root = path.join(BASE, `retail-${++n}`);
  await fs.cp(path.join(REPO, "examples", "retail"), root, { recursive: true, filter: (p) => !p.split(path.sep).includes("generated") && !p.includes(".harmony-") });
  git(root, "init", "-q");
  await fs.writeFile(path.join(root, ".gitignore"), ".harmony-*/\n.edit-sessions*/\n");
  clearConventionsCache(); clearFileSummariesForTest();
  await migrateStorage(root, "split", { only: ["conventions", "entity-lists"], apply: true });
  commit(root, "base");
  const dataRoot = path.join(root, (await readJson(path.join(root, "harmony.json"))).dataDir);
  return { root, dataRoot };
}

async function mcpOn(root: string) {
  const session = `oo-${process.pid}-${++n}`;
  wsConnect(session);
  setActivePath(session, root);
  const server = createMcpServer(session);
  const client = new Client({ name: session, version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return {
    call: async (name: string, args: Rec = {}): Promise<Rec> => {
      const r = await client.callTool({ name: `designer__${name}`, arguments: args }) as { isError?: boolean; content: Array<{ text: string }> };
      if (r.isError) throw new Error(`${name}: ${r.content.map((c) => c.text).join("\n").slice(0, 800)}`);
      try { return JSON.parse(r.content[0].text); } catch { return { text: r.content.map((c) => c.text).join("\n") }; }
    },
    close: async () => { await client.close(); await server.close(); wsDisconnect(session); },
  };
}

afterAll(async () => { await fs.rm(BASE, { recursive: true, force: true }); });

describe("並びの番号の決め方 (純関数)", () => {
  it("重なりを見つける (どのキーとどのキーか)。重なりが無ければ空", () => {
    expect(findOrderOverlaps([{ id: "b", order: 10, file: "x/b.json" }, { id: "a", order: 10, file: "x/a.json" }, { id: "c", order: 20, file: "x/c.json" }]))
      .toEqual([{ order: 10, ids: ["a", "b"], files: ["x/a.json", "x/b.json"] }]);
    expect(findOrderOverlaps([{ id: "a", order: 0, file: "a" }, { id: "b", order: 10, file: "b" }, { id: "c", order: undefined, file: "c" }])).toEqual([]);
  });
  it("重なりだけを直す: 先に読む 1 件はそのまま、ほかを前後の間へ。読む順は変わらない", () => {
    const items = [{ id: "a", order: 0, file: "a" }, { id: "b", order: 10, file: "b" }, { id: "c", order: 10, file: "c" }, { id: "d", order: 20, file: "d" }];
    expect(planOrderOverlapFix(items)).toEqual([{ id: "c", file: "c", from: 10, to: 15 }]);
    expect(planOrderOverlapFix(items.filter((x) => x.id !== "c"))).toEqual([]);
  });
  it("ふつうの保存の振り方は、重なりを残す (末尾に足しても、重なった件の order を変えない)", () => {
    const cur = { a: 0, b: 10, c: 10 };
    expect(assignLayoutComponentOrders(["a", "b", "c", "new"], cur)).toEqual({ a: 0, b: 10, c: 10, new: 20 });
    // strict (直す操作) は、重なりを残さない
    const strict = assignLayoutComponentOrders(["a", "b", "c", "new"], cur, { strict: true });
    expect(new Set(Object.values(strict)).size).toBe(4);
  });
});

describe("規約 (1 件 1 ファイル) の重なり", () => {
  let root = "", dataRoot = "";
  let k1 = "", k2 = "", rel2 = "";
  beforeAll(async () => {
    ({ root, dataRoot } = await prepare());
    // 枝を合わせた形: msg の区分の 2 件が同じ order になる
    const dir = path.join(dataRoot, "conventions", "msg");
    const names = (await fs.readdir(dir)).filter((f) => f.endsWith(".json")).sort();
    const docs = await Promise.all(names.map(async (f) => ({ f, d: await readJson(path.join(dir, f)) })));
    docs.sort((x, y) => x.d.order - y.d.order);
    k1 = docs[0].f.slice(0, -5); k2 = docs[1].f.slice(0, -5); rel2 = `conventions/msg/${docs[1].f}`;
    await writeJsonRaw(path.join(dir, docs[1].f), { ...docs[1].d, order: docs[0].d.order });
    commit(root, "merge");
    clearConventionsCache();
  }, 120_000);

  it("点検が、重なっている 2 件を警告で知らせる", async () => {
    const issues = await collectConventionsStorageIssues(root);
    const hit = issues.filter((i) => i.detail?.startsWith("[order-overlap]"));
    expect(hit).toHaveLength(1);
    expect(hit[0].severity).toBe("warning");
    expect(hit[0].message).toContain(`「${k1}」`);
    expect(hit[0].message).toContain(`「${k2}」`);
  });

  it("新しく 1 件足す保存は、足した件のファイルだけを書き、重なりを黙って直さない", async () => {
    const cur = await readConventions(root) as Rec;
    const next = structuredClone(cur);
    next.msg.zzNewMessage = { template: "足した" };
    await writeConventions(next, root, { base: cur });
    expect(changed(root)).toEqual([path.relative(root, path.join(dataRoot, "conventions", "msg", "zzNewMessage.json"))]);
    commit(root, "add");
    clearConventionsCache();
  });

  it("重なりだけを直す操作: 予行は書かない。apply で、重なった件の order だけを書き、読む順は変わらない", async () => {
    const keysBefore = Object.keys((await readConventions(root) as Rec).msg);
    const dry = await fixOrderOverlaps(root);
    expect(dry.applied).toBe(false);
    expect(dry.fixes.map((f) => f.scope)).toEqual(["規約の区分「msg」"]);
    expect(changed(root)).toEqual([]);
    const done = await fixOrderOverlaps(root, { apply: true });
    expect(done.fixes).toEqual(dry.fixes);
    const files = changed(root);
    expect(files).toHaveLength(1);
    const diff = git(root, "diff", "-U0").split("\n").filter((l) => /^[-+](?![-+])/.test(l));
    expect(diff).toHaveLength(2);
    expect(diff.every((l) => /"order": \d+,?$/.test(l))).toBe(true);
    expect([rel2, `conventions/msg/${k1}.json`].map((r) => path.relative(root, path.join(dataRoot, r)))).toContain(files[0]);
    clearConventionsCache();
    expect(Object.keys((await readConventions(root) as Rec).msg)).toEqual(keysBefore);
    expect((await collectConventionsStorageIssues(root)).filter((i) => i.detail?.startsWith("[order-overlap]"))).toEqual([]);
    expect((await fixOrderOverlaps(root)).fixes).toEqual([]);
  });
});

describe("設計の一覧 (一覧を持たない形のテーブル) の重なり", () => {
  let root = "", dataRoot = "";
  beforeAll(async () => {
    ({ root, dataRoot } = await prepare());
    const dir = path.join(dataRoot, "tables");
    const docs = await Promise.all((await fs.readdir(dir)).filter((f) => f.endsWith(".json")).map(async (f) => ({ f, d: await readJson(path.join(dir, f)) })));
    docs.sort((x, y) => x.d.order - y.d.order);
    await writeJsonRaw(path.join(dir, docs[2].f), { ...docs[2].d, order: docs[1].d.order });
    commit(root, "merge");
    clearFileSummariesForTest();
  }, 120_000);

  it("点検 (designer__check_design と同じ集め方) が重なりを知らせ、テーブルを足す保存は足した件だけを書く", async () => {
    const issues = await collectEntityListStorageIssues(root);
    expect(issues.filter((i) => i.detail?.startsWith("[order-overlap]"))).toHaveLength(1);
    const m = await mcpOn(root);
    try {
      await m.call("add_table", { id: "zz-new-table", physicalName: "zz_new_table", name: "足したテーブル" });
      expect(changed(root)).toEqual([path.relative(root, path.join(dataRoot, "tables", "zz-new-table.json"))]);
      commit(root, "add");
      // MCP の道具: 予行が既定、apply で重なった 1 件だけ
      const dry = await m.call("fix_order_overlaps");
      expect(dry.applied).toBe(false);
      expect(dry.fixes).toHaveLength(1);
      expect(dry.fixes[0].scope).toBe("設計の一覧 (テーブル)");
      expect(changed(root)).toEqual([]);
      const done = await m.call("fix_order_overlaps", { apply: true });
      expect(done.applied).toBe(true);
      expect(changed(root)).toEqual([path.relative(root, path.join(dataRoot, done.fixes[0].file))]);
      const diff = git(root, "diff", "-U0").split("\n").filter((l) => /^[-+](?![-+])/.test(l));
      expect(diff).toHaveLength(2);
      clearFileSummariesForTest();
      expect((await collectEntityListStorageIssues(root)).filter((i) => i.detail?.startsWith("[order-overlap]"))).toEqual([]);
    } finally { await m.close(); }
  }, 60_000);
});
