/**
 * MCP: 接続ごとに作業先のワークスペースを決める (#1799)。
 *
 * いちばん使われる形 = 同じ設計のリポジトリを git の worktree で 2 つの作業フォルダに分けた形 (2 つの harmony.json の id が同じ) を作り、
 * 本物の HTTP の入口 (mcpHttp.ts。要求ごとに接続を作り直す stateless の形) で、2 つの接続が 2 つの作業先に同時に書き続ける。
 *  - 読み書き・画面への知らせ・ファイルの監視・編集セッション (下書き)・保存前の版が、それぞれの作業先に届き、取り違えが 0 件
 *  - ほかの接続の workspace_open で、URL で決めた接続の作業先は動かない。URL で決めた接続の open / close は、ほかの接続を動かさない
 *  - URL で決めない今の使い方はそのまま。書く道具は expectWorkspace を受け、違えば書かずに断る
 *  - 無い・開けない・id が 2 つある作業先は、別の作業先へ落とさずに断る
 * ブラウザは要らない (画面への知らせは wsBridge.broadcast を見張る)。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { makeTmpDir, rmTmp } from "./test-helpers/tmp.js";

const TMP = vi.hoisted(() => {
  // 最近開いた一覧は、試験の中だけのファイルにする (利用者の一覧を書き換えない)
  const dir = `${process.env.TMPDIR ?? "/tmp"}/harmony-test-pin-${process.pid}-${Date.now()}`;
  process.env.DESIGNER_RECENT_FILE = `${dir}/recent-workspaces.json`;
  return dir;
});

import { createMcpHttpHandler } from "./mcpHttp.js";
import { createMcpServer } from "./mcpServer.js";
import { wsBridge } from "./wsBridge.js";
import { upsertWorkspace, readRecent, removeWorkspace } from "./recentStore.js";
import { markLastActive } from "./workspaceInit.js";
import { connect as wsConnect, disconnect as wsDisconnect, getGlobalDefaultPath } from "./workspaceState.js";
import { resolveWorkspacePin, stripWorkspaceMarker, withWorkspaceInResult } from "./mcpWorkspace.js";
import { ExternalChangeWatcher, installSelfWriteTracking } from "./externalChanges.js";

const SHARED_ID = "project-shared-worktree";
/** worktree では uuid も同じになる */
const SHARED_UUID = "3f0c9a4e-1b2d-4c5e-8f60-7a8b9c0d1e2f";

/** 最小のワークスペース (harmony.json の id は、2 つの作業フォルダで同じ) */
function makeWorkspace(dir: string, name: string): string {
  fs.mkdirSync(dir, { recursive: true });
  for (const d of ["screens", "tables", "actions", "conventions", "sequences", "views", "view-definitions", "extensions"]) {
    fs.mkdirSync(path.join(dir, "harmony", d), { recursive: true });
  }
  const ts = new Date().toISOString();
  fs.writeFileSync(path.join(dir, "harmony.json"), JSON.stringify({
    $schema: "../schemas/v3/harmony.v3.schema.json",
    schemaVersion: "v3",
    dataDir: "harmony",
    meta: { id: SHARED_ID, uuid: SHARED_UUID, name, createdAt: ts, updatedAt: ts, mode: "upstream", maturity: "draft" },
    extensionsApplied: [],
    entities: { screens: [], screenGroups: [], screenTransitions: [], tables: [], sequences: [], views: [] },
  }, null, 2));
  return dir;
}

let root = "";
let wsA = "";
let wsB = "";
let idA = "";
let idB = "";
let notWorkspace = "";
let httpServer: http.Server;
let base = "";
const broadcasts: Array<{ wsId: string | null; event: string; data: unknown }> = [];

beforeAll(async () => {
  fs.mkdirSync(TMP, { recursive: true });
  root = makeTmpDir("pin");
  // 同じ設計を git の worktree で 2 つに分けた形 (道が違い、harmony.json の id が同じ)
  wsA = makeWorkspace(path.join(root, "app", "design"), "販売 (本体)");
  wsB = makeWorkspace(path.join(root, "app-worktree", "design"), "販売 (worktree)");
  notWorkspace = path.join(root, "empty");
  fs.mkdirSync(notWorkspace);
  idA = (await upsertWorkspace(wsA, "販売 (本体)")).id;
  idB = (await upsertWorkspace(wsB, "販売 (worktree)")).id;
  vi.spyOn(wsBridge, "broadcast").mockImplementation((opts) => { broadcasts.push({ wsId: opts.wsId, event: opts.event, data: opts.data }); });
  const handler = createMcpHttpHandler(false);
  const readonly = createMcpHttpHandler(true);
  httpServer = http.createServer((req, res) => {
    if (req.url?.startsWith("/mcp-readonly")) void readonly(req, res);
    else if (req.url?.startsWith("/mcp")) void handler(req, res);
    else { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => httpServer.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
});

afterAll(async () => {
  vi.restoreAllMocks();
  httpServer.closeAllConnections();
  await new Promise<void>((r) => httpServer.close(() => r()));
  rmTmp(root);
  rmTmp(TMP);
});

beforeEach(async () => {
  broadcasts.length = 0;
  await markLastActive(null);
});

/** 接続 (URL の query を付ける)。要求ごとに backend の中では接続が作り直される (stateless) */
async function connectHttp(query = "", entry = "/mcp"): Promise<Client> {
  const client = new Client({ name: "pin-test", version: "0" });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}${entry}${query}`)));
  return client;
}
const q = (v: string): string => `?workspace=${encodeURIComponent(v)}`;

type Res = { content?: Array<{ type: string; text?: string }>; isError?: boolean };
const texts = (r: unknown): string[] => ((r as Res).content ?? []).map((c) => c.text ?? "");
/** 書く道具の返りに出た作業先 (JSON なら _workspace、文なら最後の行)。content の数は 1 つのまま */
function workspaceOf(r: unknown): { path: string; name: string; id?: string; fromUrl?: boolean; line?: string } {
  const t = texts(r);
  expect(t).toHaveLength(1);
  try {
    const j = JSON.parse(t[0]) as { _workspace?: { path: string; name: string; id?: string; fromUrl?: boolean } };
    if (!j._workspace) throw new Error("JSON に _workspace がありません");
    return j._workspace;
  } catch (e) {
    if (e instanceof Error && e.message.includes("_workspace")) throw e;
    const line = t[0].split("\n").at(-1) ?? "";
    const m = /^作業先: 「(.*)」 \((.*?)(?:、id: (.*?))?\)( — 接続の URL で決めた作業先)?$/.exec(line);
    if (!m) throw new Error(`作業先の行がありません: ${line}`);
    return { name: m[1], path: m[2], ...(m[3] ? { id: m[3] } : {}), ...(m[4] ? { fromUrl: true } : {}), line };
  }
}
const tablesIn = (ws: string): string[] => fs.readdirSync(path.join(ws, "harmony", "tables")).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(fs.readFileSync(path.join(ws, "harmony", "tables", f), "utf-8")).physicalName as string).sort();
/** designer__list_tables の文 (「- <id>  <物理名>（…」の行) を読む */
async function listTables(c: Client): Promise<Array<{ id: string; physicalName: string }>> {
  const t = texts(await c.callTool({ name: "designer__list_tables", arguments: {} }))[0];
  return [...t.matchAll(/^- (\S+)\s+(\S+?)（/gm)].map((m) => ({ id: m[1], physicalName: m[2] }));
}
const call = (c: Client, name: string, args: Record<string, unknown> = {}) => c.callTool({ name, arguments: args });
/** 失敗 (McpError で投げたものも、isError の結果も) の文 */
async function failure(p: Promise<unknown>): Promise<string> {
  try {
    const r = await p;
    if ((r as Res).isError) return texts(r).join("\n");
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  throw new Error("失敗しませんでした");
}

describe("接続の URL で作業先を決める (?workspace=)", () => {
  it("ほかの AI が別のワークスペースを開いても、URL で決めた接続の書き込みはその作業先に入る (直す前は、あとから開いた方に入った)", async () => {
    const x = await connectHttp(q(wsA));
    const other = await connectHttp(); // URL で決めない、今の使い方の AI
    expect(texts(await call(other, "designer__workspace_open", { path: wsB }))[0]).toContain("開きました");
    expect(getGlobalDefaultPath()).toBe(path.resolve(wsB));
    const r = await call(x, "designer__add_table", { physicalName: "pin_first", name: "最初" });
    expect((r as Res).isError).toBeFalsy();
    expect(tablesIn(wsA)).toContain("pin_first");
    expect(tablesIn(wsB)).not.toContain("pin_first");
    // 返りに作業先 (名前と道) が出る
    expect(workspaceOf(r)).toMatchObject({ name: "販売 (本体)", path: path.resolve(wsA), id: idA, fromUrl: true });
    // 状態も URL の作業先を指す (最後に開いた B ではない)
    const status = JSON.parse(texts(await call(x, "designer__workspace_status"))[0]) as { active: { path: string }; connection: { workspaceFromUrl: string } };
    expect(status.active.path).toBe(path.resolve(wsA));
    expect(status.connection.workspaceFromUrl).toBe(wsA);
    await x.close(); await other.close();
  });

  it("2 つの接続が、同じ id で道が違う 2 つの作業先に同時に書き続けても、取り違えが 0 件 (読み書き・画面への知らせ・保存前の版・ファイルの監視)", async () => {
    installSelfWriteTracking();
    const external: Array<{ root: string; paths: string[] }> = [];
    const watcher = new ExternalChangeWatcher((r, _evs, paths) => external.push({ root: r, paths }));
    await watcher.ensure(path.resolve(wsA));
    await watcher.ensure(path.resolve(wsB));
    const x = await connectHttp(q(wsA));
    const y = await connectHttp(q(wsB));
    const switcher = await connectHttp(); // 途中で作業先を切り替え続ける、URL で決めない AI
    const N = 12;
    const mistakes: string[] = [];
    const results: Array<{ who: "A" | "B"; res: unknown }> = [];
    await Promise.all([
      (async () => { for (let i = 0; i < N; i++) results.push({ who: "A", res: await call(x, "designer__add_table", { physicalName: `a_${i}`, name: `A${i}` }) }); })(),
      (async () => { for (let i = 0; i < N; i++) results.push({ who: "B", res: await call(y, "designer__add_table", { physicalName: `b_${i}`, name: `B${i}` }) }); })(),
      (async () => { for (let i = 0; i < N; i++) await call(switcher, "designer__workspace_open", { path: i % 2 ? wsA : wsB }); })(),
    ]);
    const a = tablesIn(wsA).filter((n) => /^[ab]_/.test(n));
    const b = tablesIn(wsB).filter((n) => /^[ab]_/.test(n));
    for (const n of a) if (!n.startsWith("a_")) mistakes.push(`A に ${n}`);
    for (const n of b) if (!n.startsWith("b_")) mistakes.push(`B に ${n}`);
    expect(mistakes).toEqual([]);
    expect(a).toHaveLength(N);
    expect(b).toHaveLength(N);
    // 返りの作業先の行も、毎回それぞれの作業先
    for (const r of results) expect(workspaceOf(r.res).path).toBe(path.resolve(r.who === "A" ? wsA : wsB));

    // 読み・上書き (保存前の版): それぞれの作業先のテーブルだけが見え、上書きの前の版はそれぞれの作業先に残る
    const listA = await listTables(x);
    const listB = await listTables(y);
    expect(listA.map((t) => t.physicalName).filter((n) => /^[ab]_/.test(n)).every((n) => n.startsWith("a_"))).toBe(true);
    expect(listB.map((t) => t.physicalName).filter((n) => /^[ab]_/.test(n)).every((n) => n.startsWith("b_"))).toBe(true);
    const tA = listA.find((t) => t.physicalName === "a_0")!;
    const tB = listB.find((t) => t.physicalName === "b_0")!;
    const defA = JSON.parse(texts(await call(x, "designer__get_table", { tableId: tA.id }))[0]) as Record<string, unknown>;
    const defB = JSON.parse(texts(await call(y, "designer__get_table", { tableId: tB.id }))[0]) as Record<string, unknown>;
    await Promise.all([
      call(x, "designer__update_table", { tableId: tA.id, baseVersion: defA._version, definition: { ...defA, description: "A を直した" } }),
      call(y, "designer__update_table", { tableId: tB.id, baseVersion: defB._version, definition: { ...defB, description: "B を直した" } }),
    ]);
    const backups = (ws: string) => { const d = path.join(ws, ".harmony-backups", "harmony", "tables"); return fs.existsSync(d) ? fs.readdirSync(d) : []; };
    expect(backups(wsA)).toContain(tA.id + ".json");
    expect(backups(wsA)).not.toContain(tB.id + ".json");
    expect(backups(wsB)).toContain(tB.id + ".json");
    expect(backups(wsB)).not.toContain(tA.id + ".json");

    // 画面への知らせ: AI の書き込みの知らせ (opsChanged) は、書いた作業先の画面にだけ、書いた回数だけ届く (A: 追加 N + 上書き 1、B も同じ)
    const ops = broadcasts.filter((e) => e.event === "opsChanged");
    expect(ops.filter((e) => e.wsId === path.resolve(wsA))).toHaveLength(N + 1);
    expect(ops.filter((e) => e.wsId === path.resolve(wsB))).toHaveLength(N + 1);
    expect(ops.filter((e) => e.wsId !== path.resolve(wsA) && e.wsId !== path.resolve(wsB))).toEqual([]);
    // 切り替え続けた AI の知らせ (workspace.changed) は、開いた作業先の画面へ。URL で決めた接続は出さない
    const changed = broadcasts.filter((e) => e.event === "workspace.changed");
    expect(changed).toHaveLength(N);
    for (const e of changed) expect((e.data as { path: string }).path).toBe(e.wsId);

    // ファイルの監視: AI の書き込みは自分の書き込み (外の変更として知らせない)。外での書き換えは、その作業先の監視にだけ届く
    await new Promise((r) => setTimeout(r, 600));
    expect(external).toEqual([]);
    // 外での書き換え (別のプロセス。同じプロセスの書き込みは、自分の書き込みとして除かれる)
    const { execFileSync } = await import("node:child_process");
    const fileB = path.join(wsB, "harmony", "tables", `${tB.id}.json`);
    execFileSync("node", ["-e", `require("fs").writeFileSync(${JSON.stringify(fileB)}, ${JSON.stringify(JSON.stringify({ ...defB, description: "外で直した" }))})`]);
    await vi.waitFor(() => expect(external.length).toBeGreaterThan(0), { timeout: 10_000, interval: 100 });
    expect(external.every((e) => e.root === path.resolve(wsB))).toBe(true);
    watcher.closeAll();
    await x.close(); await y.close(); await switcher.close();
  }, 60_000);

  it("編集セッション (下書き) も、接続の作業先ごとに分かれる (同じ id の 2 つの作業先で、同じ設計の id を同時に編集しても混ざらない)", async () => {
    // 編集セッションは、同じ接続の続けての呼び出しで使う (stateless の HTTP では create のあとが別の接続になるため。報告書の B1)。
    // ここでは接続を保ったまま、URL で決めた作業先の接続 (pin) を 2 つ作る
    const sid = (n: string) => `pin-es-${n}-${process.pid}`;
    const pinA = await resolveWorkspacePin(`/mcp${q(wsA)}`);
    const pinB = await resolveWorkspacePin(`/mcp${q(wsB)}`);
    wsConnect(sid("a"), pinA!.path, pinA!.pin);
    wsConnect(sid("b"), pinB!.path, pinB!.pin);
    const open = async (s: string) => {
      const [ct, st] = InMemoryTransport.createLinkedPair();
      const c = new Client({ name: "es", version: "0" });
      await Promise.all([createMcpServer(s).connect(st), c.connect(ct)]);
      return c;
    };
    const ca = await open(sid("a"));
    const cb = await open(sid("b"));
    const listA = await listTables(ca);
    const listB = await listTables(cb);
    // 同じ設計の id を、2 つの作業先で同時に編集する (worktree では同じ id の設計が両方にある)
    fs.copyFileSync(path.join(wsA, "harmony", "tables", `${listA[0].id}.json`), path.join(wsB, "harmony", "tables", `${listA[0].id}.json`));
    const tid = listA[0].id;
    expect(listB.some((t) => t.id === tid)).toBe(false);
    const created = async (c: Client) => {
      const r = await call(c, "editSession__create", { resourceType: "table", resourceId: tid });
      return { editSessionId: (JSON.parse(texts(r)[0]) as { editSession: { id: string } }).editSession.id, ws: workspaceOf(r) };
    };
    const sa = await created(ca);
    const sb = await created(cb);
    // 書く道具の返り (JSON) に、作業先が _workspace で入る
    expect(sa.ws).toMatchObject({ path: path.resolve(wsA), fromUrl: true });
    expect(sb.ws).toMatchObject({ path: path.resolve(wsB), fromUrl: true });
    expect(sa.editSessionId).not.toBe(sb.editSessionId);
    const listedA = JSON.parse(texts(await call(ca, "editSession__list"))[0]) as { sessions: Array<{ id: string }> };
    const listedB = JSON.parse(texts(await call(cb, "editSession__list"))[0]) as { sessions: Array<{ id: string }> };
    const ids = (v: typeof listedA) => v.sessions.map((x) => x.id);
    expect(ids(listedA)).toContain(sa.editSessionId);
    expect(ids(listedA)).not.toContain(sb.editSessionId);
    expect(ids(listedB)).toContain(sb.editSessionId);
    expect(ids(listedB)).not.toContain(sa.editSessionId);
    const defA = JSON.parse(texts(await call(ca, "designer__get_table", { tableId: tid }))[0]) as Record<string, unknown>;
    const defB = JSON.parse(texts(await call(cb, "designer__get_table", { tableId: tid }))[0]) as Record<string, unknown>;
    await call(ca, "editSession__update", { editSessionId: sa.editSessionId, payload: { ...defA, description: "下書き A" } });
    await call(cb, "editSession__update", { editSessionId: sb.editSessionId, payload: { ...defB, description: "下書き B" } });
    // 下書きは、それぞれの作業先の .edit-sessions に残る
    await vi.waitFor(() => {
      expect(fs.readFileSync(path.join(wsA, ".edit-sessions", `${sa.editSessionId}.json`), "utf-8")).toContain("下書き A");
      expect(fs.readFileSync(path.join(wsB, ".edit-sessions", `${sb.editSessionId}.json`), "utf-8")).toContain("下書き B");
    });
    expect(fs.existsSync(path.join(wsA, ".edit-sessions", `${sb.editSessionId}.json`))).toBe(false);
    expect(fs.existsSync(path.join(wsB, ".edit-sessions", `${sa.editSessionId}.json`))).toBe(false);
    // 保存も、それぞれの作業先の原本へ
    expect((await call(ca, "editSession__save", { editSessionId: sa.editSessionId }) as Res).isError).toBeFalsy();
    expect((await call(cb, "editSession__save", { editSessionId: sb.editSessionId }) as Res).isError).toBeFalsy();
    const read = (ws: string) => JSON.parse(fs.readFileSync(path.join(ws, "harmony", "tables", `${tid}.json`), "utf-8")).description;
    expect(read(wsA)).toBe("下書き A");
    expect(read(wsB)).toBe("下書き B");
    // 編集の知らせも、それぞれの作業先へ
    for (const e of broadcasts.filter((v) => /^editSession/.test(v.event))) {
      const d = e.data as { editSessionId?: string; editSession?: { id?: string } };
      const esId = d.editSessionId ?? d.editSession?.id;
      if (esId === sa.editSessionId) expect(e.wsId).toBe(path.resolve(wsA));
      if (esId === sb.editSessionId) expect(e.wsId).toBe(path.resolve(wsB));
    }
    await ca.close(); await cb.close();
    wsDisconnect(sid("a")); wsDisconnect(sid("b"));
  });

  it("URL で決めた接続の workspace_open / workspace_close は、ほかの接続と最後に開いた作業先を変えない", async () => {
    const x = await connectHttp(q(wsA));
    const other = await connectHttp();
    await call(other, "designer__workspace_open", { path: wsB });
    const before = (await readRecent()).lastActiveId;
    const refused = await failure(call(x, "designer__workspace_open", { path: wsB }));
    expect(refused).toContain("[code: WORKSPACE_PINNED");
    expect(refused).toContain("?workspace=");
    expect(texts(await call(x, "designer__workspace_open", { path: wsA }))[0]).toContain("開き直しはしていません");
    expect(await failure(call(x, "designer__workspace_close"))).toContain("[code: WORKSPACE_PINNED");
    expect(await failure(call(x, "designer__workspace_open", { path: path.join(root, "new-ws"), init: true }))).toContain("[code: WORKSPACE_PINNED");
    expect(fs.existsSync(path.join(root, "new-ws"))).toBe(false);
    expect((await readRecent()).lastActiveId).toBe(before);
    expect(getGlobalDefaultPath()).toBe(path.resolve(wsB));
    // ほかの接続の作業先は B のまま
    const st = JSON.parse(texts(await call(other, "designer__workspace_status"))[0]) as { active: { path: string } };
    expect(st.active.path).toBe(path.resolve(wsB));
    expect(broadcasts.filter((e) => e.event === "workspace.changed" && e.wsId === path.resolve(wsA))).toEqual([]);
    await x.close(); await other.close();
  });

  it("最近開いた一覧の id でも決められる。harmony.json の id は、1 つしか見つからなくても断り、見つかった道を挙げて道で書くよう案内する", async () => {
    const byId = await connectHttp(q(idA));
    expect(workspaceOf(await call(byId, "designer__add_table", { physicalName: "by_recent_id", name: "id" })).path).toBe(path.resolve(wsA));
    expect(tablesIn(wsA)).toContain("by_recent_id");
    await call(await connectHttp(), "designer__workspace_open", { path: wsB });
    const shared = await connectHttp(q(SHARED_ID));
    const why = await failure(call(shared, "designer__add_table", { physicalName: "by_shared_id", name: "x" }));
    expect(why).toContain("[code: WORKSPACE_UNAVAILABLE");
    expect(why).toContain("harmony.json の id では作業先を決めません");
    expect(why).toContain(path.resolve(wsA));
    expect(why).toContain(path.resolve(wsB));
    expect(why).toContain("絶対の道で書いてください");
    expect(tablesIn(wsA)).not.toContain("by_shared_id");
    expect(tablesIn(wsB)).not.toContain("by_shared_id");
    await byId.close(); await shared.close();
  });

  it("いちばん多い形: 最近開いた一覧に本体 (A) だけがあり、worktree (B) は URL の道で使っているとき、harmony.json の id で書いた接続は A へ繋がらずに断られる", async () => {
    await removeWorkspace(idB);
    try {
      expect((await readRecent()).workspaces.map((w) => path.resolve(w.path))).toEqual([path.resolve(wsA)]);
      const b = await connectHttp(q(wsB)); // B は道で使う (一覧に足さない)
      expect(workspaceOf(await call(b, "designer__add_table", { physicalName: "b_by_path", name: "B" })).path).toBe(path.resolve(wsB));
      expect((await readRecent()).workspaces).toHaveLength(1);
      const byMeta = await connectHttp(q(SHARED_ID));
      const why = await failure(call(byMeta, "designer__add_table", { physicalName: "by_meta_only_a", name: "x" }));
      expect(why).toContain("[code: WORKSPACE_UNAVAILABLE");
      expect(why).toContain("絶対の道で書いてください");
      expect(why).toContain(path.resolve(wsA));
      expect(tablesIn(wsA)).not.toContain("by_meta_only_a");
      expect(tablesIn(wsB)).not.toContain("by_meta_only_a");
      expect((await resolveWorkspacePin(`/mcp${q(SHARED_ID)}`))!.path).toBeNull();
      // expectWorkspace も harmony.json の id を受けない (1 つしか見つからなくても)
      const a = await connectHttp(q(wsA));
      const exp = await failure(call(a, "designer__add_table", { physicalName: "exp_meta", name: "x", expectWorkspace: SHARED_ID }));
      expect(exp).toContain("[code: WORKSPACE_MISMATCH");
      expect(exp).toContain("harmony.json の id");
      expect(tablesIn(wsA)).not.toContain("exp_meta");
      await b.close(); await byMeta.close(); await a.close();
    } finally {
      idB = (await upsertWorkspace(wsB, "販売 (worktree)")).id;
    }
  });

  it("無い・ワークスペースでない・相対の道・知らない id の作業先は、別の作業先 (最後に開いたもの) へ落とさずに断る。資料も断る", async () => {
    await call(await connectHttp(), "designer__workspace_open", { path: wsB });
    for (const [value, words] of [
      [path.join(root, "no-such"), "フォルダが見つかりません"],
      [notWorkspace, "harmony.json が無い"],
      ["design/relative", "絶対の道"],
      ["no-such-id", "最近開いた一覧の id"],
    ] as const) {
      const c = await connectHttp(q(value));
      const why = await failure(call(c, "designer__add_table", { physicalName: "must_not_write", name: "x" }));
      expect(why, value).toContain("[code: WORKSPACE_UNAVAILABLE");
      expect(why, value).toContain(words);
      expect(why, value).toContain(".mcp.json");
      // 読む道具・点検も、落とさずに断る
      expect(await failure(call(c, "designer__list_tables")), value).toContain("WORKSPACE_UNAVAILABLE");
      await expect(c.readResource({ uri: "harmony://project/context" })).rejects.toThrow(/WORKSPACE_UNAVAILABLE/);
      // 状態には理由が出て、作業先は空 (B を指さない)
      const st = JSON.parse(texts(await call(c, "designer__workspace_status"))[0]) as { active: unknown; connection: { error: string } };
      expect(st.active).toBeNull();
      expect(st.connection.error).toContain(words);
      expect(await failure(call(c, "designer__workspace_open", { path: wsA }))).toContain("WORKSPACE_UNAVAILABLE");
      await c.close();
    }
    expect(tablesIn(wsA)).not.toContain("must_not_write");
    expect(tablesIn(wsB)).not.toContain("must_not_write");
    // workspace が 2 つ・空も断る
    expect((await resolveWorkspacePin(`/mcp?workspace=${encodeURIComponent(wsA)}&workspace=${encodeURIComponent(wsB)}`))!.pin.error).toContain("2 つ以上");
    expect((await resolveWorkspacePin("/mcp?workspace="))!.pin.error).toContain("空");
    expect(await resolveWorkspacePin("/mcp?profile=flow")).toBeUndefined();
  });

  it("読み取り専用の入口 (/mcp-readonly) でも URL で作業先を決められ、書き込みは今までどおり断る", async () => {
    await call(await connectHttp(), "designer__workspace_open", { path: wsB });
    const ro = await connectHttp(q(wsA), "/mcp-readonly");
    const list = await listTables(ro);
    expect(list.some((t) => t.physicalName.startsWith("a_"))).toBe(true);
    expect(list.some((t) => t.physicalName.startsWith("b_"))).toBe(false);
    expect(await failure(call(ro, "designer__add_table", { physicalName: "ro_write", name: "x" }))).toContain("NOT_ALLOWED");
    await ro.close();
  });
});

describe("URL で決めない今の使い方と expectWorkspace", () => {
  it("今までどおり最後に開いた作業先で動き、書く道具の返りに作業先が出る", async () => {
    const c = await connectHttp();
    await call(c, "designer__workspace_open", { path: wsB });
    const r = await call(c, "designer__add_table", { physicalName: "legacy_use", name: "今の使い方" });
    expect(tablesIn(wsB)).toContain("legacy_use");
    expect(workspaceOf(r)).toMatchObject({ name: "販売 (worktree)", path: path.resolve(wsB), id: idB });
    expect(workspaceOf(r).fromUrl).toBeUndefined();
    // 読む道具の返りは変えない
    expect(texts(await call(c, "designer__list_tables"))).toHaveLength(1);
    await c.close();
  });

  it("expectWorkspace が今の作業先と違えば、書かずに断る。合えば書く (道・最近開いた一覧の id。harmony.json の id は断る)。handler には渡さない", async () => {
    const c = await connectHttp();
    await call(c, "designer__workspace_open", { path: wsB });
    const why = await failure(call(c, "designer__add_table", { physicalName: "expect_wrong", name: "x", expectWorkspace: wsA }));
    expect(why).toContain("[code: WORKSPACE_MISMATCH");
    expect(why).toContain(path.resolve(wsB));
    expect(tablesIn(wsA)).not.toContain("expect_wrong");
    expect(tablesIn(wsB)).not.toContain("expect_wrong");
    expect(await failure(call(c, "designer__add_table", { physicalName: "expect_wrong", name: "x", expectWorkspace: idA }))).toContain("WORKSPACE_MISMATCH");
    // harmony.json の id: 一致とみなさず、道で書くよう案内する
    const amb = await failure(call(c, "designer__add_table", { physicalName: "expect_wrong", name: "x", expectWorkspace: SHARED_ID }));
    expect(amb).toContain("WORKSPACE_MISMATCH");
    expect(amb).toContain("harmony.json の id");
    expect(amb).toContain("絶対の道で書いてください");
    expect(await failure(call(c, "designer__add_table", { physicalName: "expect_wrong", name: "x", expectWorkspace: "relative/path" }))).toContain("絶対の道");
    expect(tablesIn(wsB)).not.toContain("expect_wrong");
    await call(c, "designer__add_table", { physicalName: "expect_ok_path", name: "x", expectWorkspace: wsB + path.sep });
    await call(c, "designer__add_table", { physicalName: "expect_ok_id", name: "x", expectWorkspace: idB });
    expect(tablesIn(wsB)).toEqual(expect.arrayContaining(["expect_ok_path", "expect_ok_id"]));
    // 設計に expectWorkspace が混ざらない
    for (const f of fs.readdirSync(path.join(wsB, "harmony", "tables"))) expect(fs.readFileSync(path.join(wsB, "harmony", "tables", f), "utf-8")).not.toContain("expectWorkspace");
    await c.close();
  });

  it("書く道具は一覧の定義に expectWorkspace を持ち、読み取りの道具とワークスペースの管理の道具は持たない", async () => {
    const c = await connectHttp();
    const { tools } = await c.listTools();
    const has = (n: string) => !!(tools.find((t) => t.name === n)?.inputSchema as { properties?: Record<string, unknown> }).properties?.expectWorkspace;
    for (const n of ["designer__add_table", "designer__update_table", "designer__save_design", "editSession__create", "editSession__save"]) expect(has(n), n).toBe(true);
    for (const n of ["designer__list_tables", "designer__get_table", "designer__check_design", "designer__workspace_open", "designer__workspace_status", "editSession__list"]) expect(has(n), n).toBe(false);
    await c.close();
  });
});

describe("返りの作業先の形 (content の数を変えない) と、_workspace の取り除き", () => {
  const ws = { name: "販売", path: "/x/design", id: "id-1" };
  it("JSON のオブジェクトは先頭に _workspace、文は最後の行、配列は文を変えず _meta だけ。失敗の結果は変えない", () => {
    const obj = withWorkspaceInResult({ content: [{ type: "text", text: JSON.stringify({ ok: true, _workspace: "古い" }) }] }, ws, true);
    expect(obj.content).toHaveLength(1);
    const parsed = JSON.parse(obj.content[0].text) as Record<string, unknown>;
    expect(Object.keys(parsed)[0]).toBe("_workspace");
    expect(parsed).toEqual({ _workspace: { name: "販売", path: "/x/design", id: "id-1", fromUrl: true }, ok: true });
    const text = withWorkspaceInResult({ content: [{ type: "text", text: "追加しました" }] }, ws, false);
    expect(text.content).toEqual([{ type: "text", text: "追加しました\n作業先: 「販売」 (/x/design、id: id-1)" }]);
    const arr = withWorkspaceInResult({ content: [{ type: "text", text: "[1,2]" }] }, ws, false);
    expect(arr.content[0].text).toBe("[1,2]");
    expect((arr as { _meta?: { workspace?: unknown } })._meta?.workspace).toEqual({ name: "販売", path: "/x/design", id: "id-1" });
    // 断りの返り: 文だけなら末尾 ([code: …]) を崩さない。JSON のオブジェクトの content (reason・currentVersion など) があれば、その中に入れる
    const failed = withWorkspaceInResult({ content: [{ type: "text", text: "エラー [code: CONFLICT, tool: x]" }], isError: true }, ws, false);
    expect(failed.content).toEqual([{ type: "text", text: "エラー [code: CONFLICT, tool: x]" }]);
    expect((failed as { _meta?: { workspace?: unknown } })._meta?.workspace).toMatchObject({ path: "/x/design" });
    const refused = withWorkspaceInResult({ content: [{ type: "text", text: "ほかの変更があります [code: CONFLICT, tool: x]" }, { type: "text", text: JSON.stringify({ refused: true, reason: "version", currentVersion: "v2" }) }], isError: true }, ws, false);
    expect(refused.content[0].text).toBe("ほかの変更があります [code: CONFLICT, tool: x]");
    expect(JSON.parse(refused.content[1].text)).toEqual({ _workspace: { name: "販売", path: "/x/design", id: "id-1" }, refused: true, reason: "version", currentVersion: "v2" });
    // 1 つ目 = 文・2 つ目 = JSON (version など) の返り: 2 つ目の JSON に入れ、1 つ目の文は変えない (どちらも読めるまま)
    const two = withWorkspaceInResult({ content: [{ type: "text", text: "テーブル t を更新しました。" }, { type: "text", text: JSON.stringify({ version: "v3", replaced: true }) }] }, ws, true);
    expect(two.content[0].text).toBe("テーブル t を更新しました。");
    expect(JSON.parse(two.content[1].text)).toEqual({ _workspace: { name: "販売", path: "/x/design", id: "id-1", fromUrl: true }, version: "v3", replaced: true });
    expect(two.content[1].text).not.toContain("\n"); // 1 行の JSON は 1 行のまま
    // 2 つの content をつなぐと JSON になる返りは、どちらも変えない (つないで読む使い方を壊さない)
    const split = withWorkspaceInResult({ content: [{ type: "text", text: "{\"a\":" }, { type: "text", text: "1}" }] }, ws, false);
    expect(split.content.map((c) => c.text).join("")).toBe("{\"a\":1}");
  });

  it("引数の最上位と、オブジェクトの引数の最上位の _workspace を取り除く (無ければ同じもの)", () => {
    const args = { tableId: "t", definition: { id: "t", _workspace: { path: "/x" }, columns: [{ _workspace: "列の中は設計のまま" }] }, _workspace: { path: "/x" } };
    expect(stripWorkspaceMarker(args)).toEqual({ tableId: "t", definition: { id: "t", columns: [{ _workspace: "列の中は設計のまま" }] } });
    const plain = { tableId: "t" };
    expect(stripWorkspaceMarker(plain)).toBe(plain);
  });

  it("返りの JSON (_workspace つき) をそのまま書く道具に渡し直しても、設計に _workspace が混ざらない", async () => {
    const c = await connectHttp(q(wsA));
    const t = (await listTables(c)).find((x) => x.physicalName === "a_1")!;
    const def = JSON.parse(texts(await call(c, "designer__get_table", { tableId: t.id }))[0]) as Record<string, unknown>;
    const r = await call(c, "designer__update_table", { tableId: t.id, baseVersion: def._version, definition: { ...def, _workspace: { name: "販売 (本体)", path: wsA }, description: "渡し直した" }, _workspace: { path: wsA } });
    expect((r as Res).isError).toBeFalsy();
    const saved = fs.readFileSync(path.join(wsA, "harmony", "tables", `${t.id}.json`), "utf-8");
    expect(saved).toContain("渡し直した");
    expect(saved).not.toContain("_workspace");
    await c.close();
  });
});
