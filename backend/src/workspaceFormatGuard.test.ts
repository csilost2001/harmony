/**
 * この版が知らない保存の形 (harmony.json の storageFormat) のワークスペースを、どこから開いても読む前に断り、
 * ファイルを 1 文字も変えない (#1828)。開いているあいだに外で印が変わったときは、次の保存を断り、画面と AI に知らせる。
 * 印の無い今のワークスペースは、何も変わらない。
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { makeTmpDir, rmTmp } from "./test-helpers/tmp.js";

const TMP = vi.hoisted(() => {
  // 最近開いた一覧は、試験の中だけのファイルにする (利用者の一覧を書き換えない)
  const dir = `${process.env.TMPDIR ?? "/tmp"}/harmony-test-format-${process.pid}-${Date.now()}`;
  process.env.DESIGNER_RECENT_FILE = `${dir}/recent-workspaces.json`;
  return dir;
});

import { workspaceHandlers } from "./wsHandlers/workspace.js";
import type { RpcContext } from "./wsHandlers/types.js";
import { createMcpServer } from "./mcpServer.js";
import { wsBridge } from "./wsBridge.js";
import { upsertWorkspace } from "./recentStore.js";
import { autoActivateOnStartup, inspectWorkspacePath, markLastActive } from "./workspaceInit.js";
import { connect as wsConnect, disconnect as wsDisconnect, getGlobalDefaultPath, initWorkspaceState, workspaceContextManager, _resetForTest as resetWorkspaceState } from "./workspaceState.js";
import { resolveWorkspacePin } from "./mcpWorkspace.js";
import { resolveDataRoot, readProject } from "./projectStorage.js";
import { writeJSON } from "./storageCore.js";
import { migrateWorkspace } from "./schemaMigration.js";
import { normalizeDesignFiles } from "./designFileNormalize.js";
import { migrateLayoutComponentsStorage } from "./projectStorageLayoutComponents.js";
import { recoverJournals } from "./operationJournal.js";
import { ExternalChangeWatcher } from "./externalChanges.js";
import { UnsupportedWorkspaceFormatError } from "./workspaceFormatGuard.js";
import type { WorkspaceFormatProblem } from "@harmony/shared";

const REPO = path.resolve(import.meta.dirname, "../..");
const NEWER = { version: 2, split: ["registry"], writtenBy: "9.9.0" };

/** 最小のワークスペース。storageFormat を渡すと、その印を付ける */
function makeWorkspace(dir: string, name: string, storageFormat?: unknown): string {
  fs.mkdirSync(dir, { recursive: true });
  for (const d of ["screens", "tables", "actions", "conventions", "sequences", "views", "view-definitions", "extensions"]) fs.mkdirSync(path.join(dir, "harmony", d), { recursive: true });
  const ts = "2026-12-25T00:00:00.000Z";
  fs.writeFileSync(path.join(dir, "harmony", "tables", "orders.json"), JSON.stringify({ id: "orders", name: "注文", physicalName: "orders", columns: [], createdAt: ts, updatedAt: ts }, null, 2));
  fs.writeFileSync(path.join(dir, "harmony.json"), JSON.stringify({
    $schema: "../schemas/v3/harmony.v3.schema.json",
    schemaVersion: "v3",
    ...(storageFormat !== undefined ? { storageFormat } : {}),
    dataDir: "harmony",
    meta: { id: `p-${crypto.randomUUID().slice(0, 8)}`, uuid: crypto.randomUUID(), name, createdAt: ts, updatedAt: ts, mode: "upstream", maturity: "draft" },
    extensionsApplied: [],
    entities: { screens: [], screenGroups: [], screenTransitions: [], tables: [{ id: "orders", no: 1, name: "注文", physicalName: "orders", updatedAt: ts }], sequences: [], views: [] },
  }, null, 2));
  return dir;
}

/** フォルダの中の全部のファイル (隠しフォルダも) の道と中身のハッシュ */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex");
    }
  };
  walk(dir);
  return out;
}

/** 外 (git の取り込みなど) で harmony.json の印を書き換える */
function setMarkerExternally(dir: string, storageFormat: unknown): void {
  const file = path.join(dir, "harmony.json");
  const j = JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, unknown>;
  j.storageFormat = storageFormat;
  fs.writeFileSync(file, JSON.stringify(j, null, 2));
  // 状態 (大きさ + 更新時刻) が変わったことを、同じミリ秒の中でも確実にする
  const t = new Date(Date.now() + 5_000);
  fs.utimesSync(file, t, t);
}

function rpc(params: unknown, clientId = "format-tab"): { ctx: RpcContext; error: () => string | null; response: () => unknown } {
  let response: unknown;
  let error: string | null = null;
  const ctx = {
    params, clientId, root: () => "", wsId: () => null,
    respond: (r: unknown) => { response = r; }, respondError: (m: string) => { error = m; },
    bridge: { broadcast: () => {}, deleteEditSessionStoreForWorkspace: () => {} } as unknown as RpcContext["bridge"],
  } as unknown as RpcContext;
  return { ctx, error: () => error, response: () => response };
}

async function mcpClient(sessionId: string): Promise<Client> {
  const [ct, st] = InMemoryTransport.createLinkedPair();
  const c = new Client({ name: "format-test", version: "0" });
  await Promise.all([createMcpServer(sessionId).connect(st), c.connect(ct)]);
  return c;
}
type Res = { content?: Array<{ type: string; text?: string }>; isError?: boolean };
const text = (r: unknown): string => ((r as Res).content ?? []).map((c) => c.text ?? "").join("\n");
async function callTool(c: Client, name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; text: string }> {
  try {
    const r = await c.callTool({ name, arguments: args });
    return { ok: !(r as Res).isError, text: text(r) };
  } catch (e) {
    return { ok: false, text: e instanceof Error ? e.message : String(e) };
  }
}

let root = "";
let newWs = "";
let curWs = "";
let newId = "";
const broadcasts: Array<{ wsId: string | null; event: string; data: unknown }> = [];

beforeAll(async () => {
  fs.mkdirSync(TMP, { recursive: true });
  root = makeTmpDir("format");
  newWs = makeWorkspace(path.join(root, "new-form"), "新しい形", NEWER);
  curWs = makeWorkspace(path.join(root, "current"), "いまの形");
  newId = (await upsertWorkspace(newWs, "新しい形")).id;
  await upsertWorkspace(curWs, "いまの形");
  vi.spyOn(wsBridge, "broadcast").mockImplementation((opts) => { broadcasts.push({ wsId: opts.wsId, event: opts.event, data: opts.data }); });
});

afterAll(() => {
  vi.restoreAllMocks();
  rmTmp(root);
  rmTmp(TMP);
});

beforeEach(async () => {
  broadcasts.length = 0;
  await markLastActive(null);
});

describe("知らない印のワークスペースは、どこから開いても読む前に断り、1 文字も変えない", () => {
  it("画面で開く (道)・最近開いた一覧から開く (id)・URL で直接開く (restore) は、どれも断り、作業先にしない", async () => {
    const before = snapshot(newWs);
    resetWorkspaceState();
    initWorkspaceState();
    workspaceContextManager.connect("format-tab");
    for (const params of [{ path: newWs }, { id: newId }, { id: newId, restore: true }]) {
      const r = rpc(params);
      await workspaceHandlers["workspace.open"](r.ctx);
      expect(r.error()).toContain("新しい保存の形 (保存の形 2");
      expect(r.error()).toContain("Harmony 9.9.0 で書かれた");
      expect(r.error()).toContain("1 文字も書いていません");
      expect(r.response()).toBeUndefined();
      expect(workspaceContextManager.getActivePath("format-tab")).toBeNull();
    }
    expect(getGlobalDefaultPath()).toBeNull();
    // 画面のフォルダの確かめ (開く前の inspect) も、同じ文を返す
    const ins = rpc({ path: newWs });
    await workspaceHandlers["workspace.inspect"](ins.ctx);
    expect((ins.response() as { status: string; reason: string; unsupportedFormat?: unknown }).status).toBe("invalid");
    expect((ins.response() as { reason: string }).reason).toContain("新しい保存の形");
    expect((ins.response() as { unsupportedFormat?: { code: string } }).unsupportedFormat?.code).toBe("storage-format-newer");
    expect(snapshot(newWs)).toEqual(before);
  });

  it("知らない分け方の名前 (split) だけでも断り、その名前を文に出す", async () => {
    const dir = makeWorkspace(path.join(root, "split-only"), "分けた", { version: 1, split: ["conventions"] });
    const before = snapshot(dir);
    const r = await inspectWorkspacePath(dir);
    expect(r.status).toBe("invalid");
    expect(r.status === "invalid" && r.reason).toContain("「conventions」");
    expect(snapshot(dir)).toEqual(before);
  });

  it("MCP で開く (designer__workspace_open・inspect) は断り、接続の作業先にしない", async () => {
    const before = snapshot(newWs);
    const sid = `format-mcp-${process.pid}`;
    wsConnect(sid, null);
    const c = await mcpClient(sid);
    const open = await callTool(c, "designer__workspace_open", { path: newWs });
    expect(open.ok).toBe(false);
    expect(open.text).toContain("新しい保存の形");
    const byId = await callTool(c, "designer__workspace_open", { id: newId });
    expect(byId.ok).toBe(false);
    expect(byId.text).toContain("新しい保存の形");
    expect(workspaceContextManager.getActivePath(sid)).toBeNull();
    const ins = await callTool(c, "designer__workspace_inspect", { path: newWs });
    expect(ins.text).toContain("storage-format-newer");
    await c.close();
    wsDisconnect(sid);
    expect(snapshot(newWs)).toEqual(before);
  });

  it("MCP の接続の URL (?workspace=) で決めると、作業先を開けず、その接続の呼び出しは断る (別の作業先へ落とさない)", async () => {
    const before = snapshot(newWs);
    const pin = await resolveWorkspacePin(`/mcp?workspace=${encodeURIComponent(newWs)}`);
    expect(pin!.path).toBeNull();
    expect(pin!.pin.error).toContain("新しい保存の形");
    const sid = `format-pin-${process.pid}`;
    wsConnect(sid, pin!.path, pin!.pin);
    const c = await mcpClient(sid);
    const list = await callTool(c, "designer__list_tables");
    expect(list.ok).toBe(false);
    expect(list.text).toContain("WORKSPACE_UNAVAILABLE");
    expect(list.text).toContain("新しい保存の形");
    await c.close();
    wsDisconnect(sid);
    expect(snapshot(newWs)).toEqual(before);
  });

  it("起動時に、最後に開いたワークスペースが新しい形なら、復元しない", async () => {
    resetWorkspaceState();
    initWorkspaceState();
    await markLastActive(await upsertWorkspace(newWs, "新しい形"));
    resetWorkspaceState();
    initWorkspaceState();
    expect((await autoActivateOnStartup()).status).toBe("none");
    expect(getGlobalDefaultPath()).toBeNull();
  });

  it("固定モード (DESIGNER_DATA_DIR) で新しい形を指すと、文を出して起動しない", () => {
    const exit = vi.spyOn(process, "exit").mockImplementation(((code?: number) => { throw new Error(`exit:${code}`); }) as never);
    const err = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const prev = process.env.DESIGNER_DATA_DIR;
    process.env.DESIGNER_DATA_DIR = newWs;
    try {
      resetWorkspaceState();
      expect(() => initWorkspaceState()).toThrow("exit:1");
      expect(err.mock.calls.map((c) => c.map(String).join(" ")).join("\n")).toContain("新しい保存の形");
    } finally {
      if (prev === undefined) delete process.env.DESIGNER_DATA_DIR; else process.env.DESIGNER_DATA_DIR = prev;
      exit.mockRestore();
      err.mockRestore();
      resetWorkspaceState();
    }
  });

  it("移行・形をそろえる・独自部品を移す (コマンドと MCP の道具の中身) は、予行も適用も断る", async () => {
    const before = snapshot(newWs);
    await expect(migrateWorkspace(newWs)).rejects.toThrow(UnsupportedWorkspaceFormatError);
    await expect(migrateWorkspace(newWs, { apply: true })).rejects.toThrow("新しい保存の形");
    await expect(normalizeDesignFiles(newWs, { apply: true })).rejects.toThrow("新しい保存の形");
    await expect(migrateLayoutComponentsStorage(newWs, "split", { apply: true })).rejects.toThrow("新しい保存の形");
    await expect(resolveDataRoot(newWs)).rejects.toThrow(UnsupportedWorkspaceFormatError);
    expect((await recoverJournals(newWs)).journals).toBe(0);
    expect(snapshot(newWs)).toEqual(before);
  });

  it.each([
    ["check-design.mjs", []],
    ["export-design-doc.mjs", ["--out"]],
    ["export-test-viewpoints.mjs", ["--format", "json"]],
    ["export-seed-data.mjs", []],
  ])("コマンド (%s) は、文を出して終了コード 2 で止まり、何も書かない", (script, extra) => {
    const before = snapshot(newWs);
    const out = path.join(root, `out-${script}.html`);
    const args = extra[0] === "--out" ? ["--out", out] : extra;
    const r = spawnSync(process.execPath, [path.join(REPO, "scripts", script), newWs, ...args], { encoding: "utf-8", cwd: REPO });
    expect(r.status).toBe(2);
    expect(r.stderr).toContain("新しい保存の形");
    expect(fs.existsSync(out)).toBe(false);
    expect(snapshot(newWs)).toEqual(before);
  });
});

describe("開いているあいだに、外で印が変わったとき", () => {
  it("次の保存を断り (ファイル・保存前の版は 1 文字も変わらない)、AI の次の呼び出しも断る", async () => {
    const dir = makeWorkspace(path.join(root, "switched"), "途中で変わる");
    const sid = `format-switch-${process.pid}`;
    wsConnect(sid, dir);
    const c = await mcpClient(sid);
    expect((await callTool(c, "designer__list_tables")).ok).toBe(true);
    const file = path.join(dir, "harmony", "tables", "orders.json");
    // 印が無いあいだは、今までどおり書ける
    const doc = JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, unknown>;
    await writeJSON(file, { ...doc, name: "注文 (直した)" });
    expect(JSON.parse(fs.readFileSync(file, "utf-8")).name).toBe("注文 (直した)");

    setMarkerExternally(dir, NEWER);
    const before = snapshot(dir);
    await expect(writeJSON(file, { ...doc, name: "注文 (もう一度)" })).rejects.toThrow(UnsupportedWorkspaceFormatError);
    // harmony.json を古い中身で上書きする保存も断る
    await expect(writeJSON(path.join(dir, "harmony.json"), { ...(await readProject(dir) as object), storageFormat: undefined })).rejects.toThrow("新しい保存の形");
    await expect(resolveDataRoot(dir)).rejects.toThrow("新しい保存の形");
    const after = await callTool(c, "designer__list_tables");
    expect(after.ok).toBe(false);
    expect(after.text).toContain("WORKSPACE_FORMAT_UNSUPPORTED");
    expect(after.text).toContain("新しい保存の形");
    const write = await callTool(c, "designer__add_table", { physicalName: "ai_added", name: "AI が足す" });
    expect(write.ok).toBe(false);
    expect(write.text).toContain("WORKSPACE_FORMAT_UNSUPPORTED");
    // 設計の資料 (harmony://project/…) も読まない
    await expect(c.readResource({ uri: "harmony://project/context" })).rejects.toThrow("WORKSPACE_FORMAT_UNSUPPORTED");
    expect(snapshot(dir)).toEqual(before);

    // 印を戻せば (git で戻すなど)、また読み書きできる
    setMarkerExternally(dir, undefined);
    expect((await callTool(c, "designer__list_tables")).ok).toBe(true);
    await c.close();
    wsDisconnect(sid);
  });

  it("ファイルの監視が harmony.json の印の変化を見つけ、画面へ 1 回知らせる", async () => {
    const dir = makeWorkspace(path.join(root, "watched"), "見張る");
    const seen: WorkspaceFormatProblem[] = [];
    const w = new ExternalChangeWatcher(() => undefined, (_root, p) => { seen.push(p); });
    await w.ensure(dir);
    expect(w.isWatching(dir)).toBe(true);
    setMarkerExternally(dir, { version: 1, split: ["registry"] });
    await vi.waitFor(() => expect(seen).toHaveLength(1), { timeout: 5000, interval: 50 });
    expect(seen[0].code).toBe("storage-format-unknown-split");
    expect(seen[0].message).toContain("「registry」");
    // 同じ印のままの書き換えでは、何度も知らせない
    setMarkerExternally(dir, { version: 1, split: ["registry"], writtenBy: "9.9.1" });
    await new Promise((r) => setTimeout(r, 800));
    expect(seen).toHaveLength(1);
    w.closeAll();
  });

  it("wsBridge は、監視の知らせを workspaceFormatUnsupported として、そのワークスペースの画面へ送る", async () => {
    const watcher = (wsBridge as unknown as { externalWatcher: { onFormatProblem?: (root: string, p: WorkspaceFormatProblem) => void } }).externalWatcher;
    const problem = { code: "storage-format-newer", storageFormat: 2, supportedStorageFormat: 1, message: "新しい保存の形" } as WorkspaceFormatProblem;
    watcher.onFormatProblem?.("/w/x", problem);
    expect(broadcasts).toContainEqual({ wsId: "/w/x", event: "workspaceFormatUnsupported", data: { message: "新しい保存の形", code: "storage-format-newer" } });
  });
});

describe("印の無い今のワークスペースは、何も変わらない", () => {
  it("開ける・読める・書ける。独自部品の 1 件 1 ファイルの形 (印なし) もそのまま読む", async () => {
    fs.mkdirSync(path.join(curWs, "harmony", "layout-components"), { recursive: true });
    expect((await inspectWorkspacePath(curWs)).status).toBe("ready");
    resetWorkspaceState();
    initWorkspaceState();
    workspaceContextManager.connect("format-tab");
    const r = rpc({ path: curWs });
    await workspaceHandlers["workspace.open"](r.ctx);
    expect(r.error()).toBeNull();
    expect(await resolveDataRoot(curWs)).toBe(path.join(curWs, "harmony"));
    expect((await migrateWorkspace(curWs)).migrations).toEqual([]);
    const file = path.join(curWs, "harmony", "tables", "orders.json");
    const doc = JSON.parse(fs.readFileSync(file, "utf-8")) as Record<string, unknown>;
    expect(await writeJSON(file, { ...doc, name: "注文 2" })).toBe(true);
    // この版は印を書かない
    expect((JSON.parse(fs.readFileSync(path.join(curWs, "harmony.json"), "utf-8")) as Record<string, unknown>).storageFormat).toBeUndefined();
    const cd = spawnSync(process.execPath, [path.join(REPO, "scripts", "check-design.mjs"), curWs], { encoding: "utf-8", cwd: REPO });
    expect(cd.stderr).not.toContain("保存の形");
    expect([0, 1]).toContain(cd.status);
  });

  it("印が version 1 (分けた種類なし) なら、印が無いのと同じに読む", async () => {
    const dir = makeWorkspace(path.join(root, "v1"), "印 1", { version: 1, split: [], writtenBy: "1.0.0" });
    const insV1 = await inspectWorkspacePath(dir);
    expect(insV1.status, JSON.stringify(insV1)).toBe("ready");
    expect(await resolveDataRoot(dir)).toBe(path.join(dir, "harmony"));
  });
});
