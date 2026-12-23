/**
 * 最初の画面の RPC (workspace.starters / createPreview / create / openSample) の守り (#1782)。
 * 画面から渡せるのは、サンプルの名前とワークスペースの名前だけ (フォルダの道は断る)・固定モード中は断る・
 * いま開いているワークスペースに利用者と権限の設定があれば「編集」以上が要る。
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { workspaceHandlers } from "./workspace.js";
import { initWorkspaceState, workspaceContextManager, _resetForTest as resetWorkspaceState } from "../workspaceState.js";
import { initializeWorkspace } from "../workspaceInit.js";
import type { RpcContext } from "./types.js";

let tmp: string;
let base: string;
const saved = { recent: process.env.DESIGNER_RECENT_FILE, ws: process.env.HARMONY_WORKSPACES_DIR, data: process.env.DESIGNER_DATA_DIR };

async function call(method: string, params: unknown, opts: { clientId?: string; actor?: string } = {}): Promise<{ result: unknown; error: string | null; broadcasts: unknown[] }> {
  let result: unknown;
  let error: string | null = null;
  const broadcasts: unknown[] = [];
  const ctx = {
    params,
    clientId: opts.clientId ?? "c1",
    root: () => tmp,
    wsId: () => null,
    actor: () => opts.actor ?? "",
    respond: (r: unknown) => { result = r; },
    respondError: (m: string) => { error = m; },
    bridge: { broadcast: (m: unknown) => { broadcasts.push(m); } } as unknown as RpcContext["bridge"],
  } satisfies RpcContext;
  await workspaceHandlers[method](ctx);
  return { result, error, broadcasts };
}

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "ws-starter-rpc-"));
  base = path.join(tmp, "workspaces");
  process.env.DESIGNER_RECENT_FILE = path.join(tmp, "state", "recent-workspaces.json");
  process.env.HARMONY_WORKSPACES_DIR = base;
  delete process.env.DESIGNER_DATA_DIR;
  resetWorkspaceState();
});

afterEach(async () => {
  resetWorkspaceState();
  for (const [k, v] of [["DESIGNER_RECENT_FILE", saved.recent], ["HARMONY_WORKSPACES_DIR", saved.ws], ["DESIGNER_DATA_DIR", saved.data]] as const) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await fs.rm(tmp, { recursive: true, force: true });
});

describe("workspace.starters", () => {
  it("同梱のサンプルと、作られる場所を返す。何も作らない", async () => {
    const { result, error } = await call("workspace.starters", {});
    expect(error).toBeNull();
    const r = result as { samples: Array<{ id: string; recommended: boolean }>; samplesUnavailable: string | null; location: string; lockdown: boolean };
    expect(r.samples[0]).toMatchObject({ id: "retail", recommended: true });
    expect(r.samplesUnavailable).toBeNull();
    expect(r.location).toBe(base);
    expect((result as { createUnavailable: string | null }).createUnavailable).toBeNull();
    await expect(fs.access(base)).rejects.toThrow();
  });

  it("作る場所が git のリポジトリの根なら、作れない理由を返し、作成・複製も断る (続きから開くは別)", async () => {
    await fs.mkdir(path.join(base, ".git"), { recursive: true });
    const r = (await call("workspace.starters", {})).result as { createUnavailable: string | null };
    expect(r.createUnavailable).toMatch(/git のリポジトリの根/);
    expect((await call("workspace.create", { name: "x" })).error).toMatch(/git のリポジトリの根/);
    expect((await call("workspace.openSample", { sampleId: "diary", mode: "new" })).error).toMatch(/git のリポジトリの根/);
    expect(await fs.readdir(base)).toEqual([".git"]);
  });
});

describe("フォルダの道は受け取らない", () => {
  it.each([
    ["workspace.create", { name: "x", path: "/etc" }],
    ["workspace.create", { name: "x", baseDir: "/tmp" }],
    ["workspace.openSample", { sampleId: "retail", mode: "new", path: "/tmp/x" }],
    ["workspace.openSample", { sampleId: "retail", mode: "new", examplesDir: "/etc" }],
    ["workspace.createPreview", { name: "x", path: "/etc" }],
  ])("%s に %j を渡すと断る", async (method, params) => {
    const { error, result } = await call(method, params);
    expect(error).toMatch(/受け取れない引数/);
    expect(result).toBeUndefined();
    await expect(fs.access(base)).rejects.toThrow();
  });

  it("名前に .. や区切りを入れても、既定のフォルダの外に作らない", async () => {
    for (const name of ["../outside", "..", "a/../../b", "/abs/path", "C:\\x"]) {
      const { error } = await call("workspace.create", { name });
      expect(error).not.toBeNull();
    }
    await expect(fs.access(path.join(tmp, "outside"))).rejects.toThrow();
    await expect(fs.access(base)).rejects.toThrow();
  });

  it("サンプルの名前に道を入れても断る", async () => {
    for (const sampleId of ["../retail", "/etc", "retail/..", "..", "RETAIL"]) {
      const { error } = await call("workspace.openSample", { sampleId, mode: "new" });
      expect(error).toMatch(/ありません/);
    }
    await expect(fs.access(base)).rejects.toThrow();
  });

  it("既定のフォルダの中のシンボリックリンクと同じ名前では作らない", async () => {
    const outside = path.join(tmp, "outside");
    await fs.mkdir(outside);
    await fs.mkdir(base);
    await fs.symlink(outside, path.join(base, "link"));
    const { error } = await call("workspace.create", { name: "link" });
    expect(error).toMatch(/同じ名前/);
    expect(await fs.readdir(outside)).toEqual([]);
  });
});

describe("作って開く", () => {
  it("名前で作ると、そのワークスペースを開き、最近使った一覧に載り、ほかの画面に知らせる", async () => {
    const { result, error, broadcasts } = await call("workspace.create", { name: "受注 管理" });
    expect(error).toBeNull();
    const active = (result as { active: { id: string; path: string; name: string } }).active;
    expect(active.name).toBe("受注 管理");
    expect(active.path).toBe(path.join(await fs.realpath(base), "受注-管理"));
    expect(workspaceContextManager.getActivePath("c1")).toBe(active.path);
    expect(broadcasts).toHaveLength(1);
    const list = await call("workspace.list", {});
    expect((list.result as { workspaces: Array<{ path: string }> }).workspaces.map((w) => w.path)).toContain(active.path);
  });

  it("同じ名前は 2 回目を断る", async () => {
    expect((await call("workspace.create", { name: "dup" })).error).toBeNull();
    expect((await call("workspace.create", { name: "DUP" }, { clientId: "c2" })).error).toMatch(/同じ名前/);
  });

  it("サンプルの複製を開き、2 回目は「続きから開く」で同じ複製を開く (新しく作らない)", async () => {
    const first = await call("workspace.openSample", { sampleId: "diary", mode: "new" });
    expect(first.error).toBeNull();
    const p1 = (first.result as { active: { path: string } }).active.path;
    expect(path.basename(p1)).toBe("diary");
    const starters = (await call("workspace.starters", {})).result as { samples: Array<{ id: string; previous?: { folder: string } }> };
    expect(starters.samples.find((s) => s.id === "diary")?.previous?.folder).toBe("diary");
    const again = await call("workspace.openSample", { sampleId: "diary", mode: "continue" }, { clientId: "c2" });
    expect(again.error).toBeNull();
    expect((again.result as { active: { path: string } }).active.path).toBe(p1);
    expect(await fs.readdir(base)).toEqual(["diary"]);
    const fresh = await call("workspace.openSample", { sampleId: "diary", mode: "new" }, { clientId: "c3" });
    expect(path.basename((fresh.result as { active: { path: string } }).active.path)).toBe("diary-2");
  });

  it("前の複製が無いのに「続きから」と言われたら断る", async () => {
    const { error } = await call("workspace.openSample", { sampleId: "diary", mode: "continue" });
    expect(error).toMatch(/見つかりません/);
  });

  it("mode が正しくなければ断る", async () => {
    expect((await call("workspace.openSample", { sampleId: "diary", mode: "overwrite" })).error).toMatch(/mode/);
  });
});

describe("固定モード (ロックダウン) 中は断る", () => {
  it("作成・複製を断り、一覧も出さない", async () => {
    const fixed = path.join(tmp, "fixed");
    await initializeWorkspace(fixed);
    process.env.DESIGNER_DATA_DIR = fixed;
    resetWorkspaceState();
    initWorkspaceState();
    expect((await call("workspace.create", { name: "x" })).error).toMatch(/固定モード/);
    expect((await call("workspace.openSample", { sampleId: "retail", mode: "new" })).error).toMatch(/固定モード/);
    const s = (await call("workspace.starters", {})).result as { lockdown: boolean; samples: unknown[]; samplesUnavailable: string };
    expect(s.lockdown).toBe(true);
    expect(s.samples).toEqual([]);
    await expect(fs.access(base)).rejects.toThrow();
  });
});

describe("権限の無い利用者は断る", () => {
  async function openTeamWorkspace(): Promise<void> {
    const team = path.join(tmp, "team");
    await initializeWorkspace(team);
    await fs.writeFile(path.join(team, "harmony", "access.json"), JSON.stringify({ users: [{ name: "管理者", role: "admin" }, { name: "見るだけ", role: "viewer" }] }), "utf-8");
    expect((await call("workspace.open", { path: team })).error).toBeNull();
  }

  it("いま開いているワークスペースで「閲覧」の人・名乗っていない人は、作成も複製もできない", async () => {
    await openTeamWorkspace();
    for (const actor of ["見るだけ", "", "知らない人"]) {
      expect((await call("workspace.create", { name: "x" }, { actor })).error).toMatch(/「編集」以上の役割が必要/);
      expect((await call("workspace.openSample", { sampleId: "diary", mode: "new" }, { actor })).error).toMatch(/「編集」以上の役割が必要/);
    }
    await expect(fs.access(base)).rejects.toThrow();
  });

  it("「管理」の人は作れる", async () => {
    await openTeamWorkspace();
    expect((await call("workspace.create", { name: "x" }, { actor: "管理者" })).error).toBeNull();
  });

  it("利用者と権限の設定が無ければ、今までどおり制限しない", async () => {
    expect((await call("workspace.create", { name: "x" }, { actor: "" })).error).toBeNull();
  });
});
