/**
 * 画面で処理フローを「見ているだけ」(編集を始めていない) のときの工程の書き込み (#1797 A6)。
 *
 * 以前は、画面が開いていれば、編集中かどうかに関わらずブラウザのメモリに当てて「保存で確定」と返していた。
 * 見ているだけの画面には保存の道が無く、読み直すと消えた。いまは、編集中の人がいるときだけ画面に当て、
 * そうでなければ原本のファイルに書いて、画面に知らせる (processFlowChanged。変更の無い画面は読み直す)。
 * ブラウザでの再現は frontend/e2e/process-flow-view-only-mcp.spec.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { handleProcessFlowTool } from "./processFlow.js";
import { wsBridge } from "../wsBridge.js";
import { connect, disconnect, setActivePath } from "../workspaceState.js";
import { writeProcessFlow } from "../projectStorage.js";

const HUMAN = `pf-view-only-human-${process.pid}`;
let ROOT = "";
const flow = () => ({ meta: { id: "pf-view", name: "見るだけ", flowType: "screen", createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z" }, actions: [{ id: "act-001", name: "A", trigger: "click", description: "", steps: [] }] });

beforeEach(async () => {
  ROOT = await fs.mkdtemp(path.join(os.tmpdir(), "pf-view-only-"));
  await fs.writeFile(path.join(ROOT, "harmony.json"), JSON.stringify({ schemaVersion: "v3", dataDir: "data", meta: { id: "w", name: "w" }, entities: {} }, null, 2));
  await writeProcessFlow("pf-view", flow(), ROOT);
  connect(HUMAN);
  setActivePath(HUMAN, ROOT);
});
afterEach(async () => {
  vi.restoreAllMocks();
  disconnect(HUMAN);
  await fs.rm(ROOT, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

const steps = async () => JSON.parse(await fs.readFile(path.join(ROOT, "data", "process-flows", "pf-view.json"), "utf-8")).actions[0].steps as Array<{ id: string; description: string }>;

describe("見ているだけの画面があるときの工程の書き込み", () => {
  it("編集中の人がいなければ、画面 (ブラウザのメモリ) に当てずに原本へ書き、画面に知らせる", async () => {
    // 画面が開いていて、ブラウザに当てると成功を返す状態 (以前は、ここで「保存で確定」と返して原本に書かなかった)
    const browser = vi.spyOn(wsBridge, "tryCommand").mockResolvedValue({ success: true });
    const told = vi.spyOn(wsBridge, "broadcast");
    const added = await handleProcessFlowTool("designer__add_step", { processFlowId: "pf-view", actionId: "act-001", kind: "other", description: "AI が足した工程" }, ROOT, "ai");
    expect(added!.content[0].text).not.toMatch(/保存で確定/);
    expect(browser).not.toHaveBeenCalledWith("applyProcessFlowMutation", expect.anything());
    expect((await steps()).map((s) => s.description)).toEqual(["AI が足した工程"]);
    expect(told).toHaveBeenCalledWith(expect.objectContaining({ event: "processFlowChanged", data: { processFlowId: "pf-view" } }));

    const id = (await steps())[0].id;
    await handleProcessFlowTool("designer__update_step", { processFlowId: "pf-view", stepId: id, patch: { description: "直した" } }, ROOT, "ai");
    expect((await steps())[0].description).toBe("直した");
    await handleProcessFlowTool("designer__remove_step", { processFlowId: "pf-view", stepId: id }, ROOT, "ai");
    expect(await steps()).toEqual([]);
    expect(browser).not.toHaveBeenCalledWith("applyProcessFlowMutation", expect.anything());
  });

  it("人が編集中なら、今までどおり画面の編集中の中身に当てる (保存で確定)", async () => {
    const browser = vi.spyOn(wsBridge, "tryCommand").mockResolvedValue({ success: true });
    const es = wsBridge.editSessionCreate(HUMAN, "process-flow", "pf-view", "人") as { editSession: { id: string } };
    try {
      const added = await handleProcessFlowTool("designer__add_step", { processFlowId: "pf-view", actionId: "act-001", kind: "other", description: "編集中に足す" }, ROOT, "ai");
      expect(added!.content[0].text).toMatch(/ブラウザで追加しました（保存で確定）/);
      expect(browser).toHaveBeenCalledWith("applyProcessFlowMutation", expect.objectContaining({ id: "pf-view", type: "designer__add_step" }));
      expect(await steps()).toEqual([]); // 原本は、人が保存するまで変わらない
    } finally {
      await wsBridge.editSessionDiscard(HUMAN, es.editSession.id).catch(() => undefined);
    }
  });
});
