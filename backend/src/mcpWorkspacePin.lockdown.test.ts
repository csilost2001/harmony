/**
 * 固定モード (DESIGNER_DATA_DIR) の backend での、接続の URL の作業先 (#1799)。
 * サーバの守りを弱めない: 固定の作業先と違う作業先は、URL に書いても選べない (別の作業先へも落とさない)。
 * 固定の作業先と同じ道・固定の id「lockdown」は通る。harmony.json の id は断る (道で書く)。
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

const dirs = vi.hoisted(() => {
  const base = `${process.env.TMPDIR ?? "/tmp"}/harmony-test-pin-lock-${process.pid}-${Date.now()}`;
  process.env.DESIGNER_DATA_DIR = `${base}/locked`;
  process.env.DESIGNER_RECENT_FILE = `${base}/recent-workspaces.json`;
  return { base, locked: `${base}/locked`, other: `${base}/other` };
});

import { initWorkspaceState, isLockdown, connect as wsConnect, disconnect as wsDisconnect } from "./workspaceState.js";
import { resolveWorkspacePin } from "./mcpWorkspace.js";
import { createMcpServer } from "./mcpServer.js";

function makeWorkspace(dir: string): void {
  fs.mkdirSync(path.join(dir, "harmony", "tables"), { recursive: true });
  const ts = new Date().toISOString();
  fs.writeFileSync(path.join(dir, "harmony.json"), JSON.stringify({
    $schema: "../schemas/v3/harmony.v3.schema.json", schemaVersion: "v3", dataDir: "harmony",
    meta: { id: "project-locked", uuid: "0b6f7d0e-4a39-4a8e-9d8e-2b1c3d4e5f60", name: "固定", createdAt: ts, updatedAt: ts, mode: "upstream", maturity: "draft" },
    extensionsApplied: [], entities: { screens: [], screenGroups: [], screenTransitions: [], tables: [], sequences: [], views: [] },
  }));
}

beforeAll(() => {
  makeWorkspace(dirs.locked);
  makeWorkspace(dirs.other);
  initWorkspaceState();
});
afterAll(() => {
  delete process.env.DESIGNER_DATA_DIR;
  fs.rmSync(dirs.base, { recursive: true, force: true });
});

describe("固定モードでの ?workspace=", () => {
  it("固定の作業先と同じ道・固定の id (lockdown) は通る。harmony.json の id・違う作業先は断る (固定の作業先へも落とさない)", async () => {
    expect(isLockdown()).toBe(true);
    for (const v of [dirs.locked, `${dirs.locked}/`, "lockdown"]) {
      const r = await resolveWorkspacePin(`/mcp?workspace=${encodeURIComponent(v)}`);
      expect(r?.pin.error, v).toBeUndefined();
      expect(r?.path, v).toBe(path.resolve(dirs.locked));
    }
    const other = await resolveWorkspacePin(`/mcp?workspace=${encodeURIComponent(dirs.other)}`);
    expect(other?.pin.error).toContain("DESIGNER_DATA_DIR");
    expect(other?.path).toBeNull();
    expect((await resolveWorkspacePin("/mcp?workspace=some-id"))?.pin.error).toContain("固定の作業先");
    const meta = await resolveWorkspacePin("/mcp?workspace=project-locked");
    expect(meta?.path).toBeNull();
    expect(meta?.pin.error).toContain("harmony.json の id");
    expect(meta?.pin.error).toContain(path.resolve(dirs.locked));
  });

  it("断った接続は、固定の作業先にも書かない", async () => {
    const r = await resolveWorkspacePin(`/mcp?workspace=${encodeURIComponent(dirs.other)}`);
    const sid = `pin-lock-${process.pid}`;
    wsConnect(sid, r!.path, r!.pin);
    const [ct, st] = InMemoryTransport.createLinkedPair();
    const c = new Client({ name: "lock", version: "0" });
    await Promise.all([createMcpServer(sid).connect(st), c.connect(ct)]);
    await expect(c.callTool({ name: "designer__add_table", arguments: { physicalName: "must_not", name: "x" } })).rejects.toThrow(/WORKSPACE_UNAVAILABLE/);
    expect(fs.readdirSync(path.join(dirs.locked, "harmony", "tables"))).toEqual([]);
    expect(fs.readdirSync(path.join(dirs.other, "harmony", "tables"))).toEqual([]);
    await c.close();
    wsDisconnect(sid);
  });
});
