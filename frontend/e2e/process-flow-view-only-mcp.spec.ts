/**
 * 画面で処理フローを「見ているだけ」(編集を始めていない) のときに、AI が MCP で工程を書く (#1797 A6)。
 *
 * 以前は、画面が開いていれば、ブラウザのメモリに当てて「保存で確定」と返していた。見ているだけの画面には保存の道が無く、
 * 読み直すと AI の工程が消えた。いまは、編集中の人がいなければ原本のファイルに書き、画面には知らせる (画面は読み直して出す)。
 * ブラウザの要らない確かめは backend/src/handlers/processFlowViewOnly.test.ts
 */
import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, normalizeId, type OpenedWorkspace } from "./helpers/realWorkspace";
import { buildProject, buildProcessFlow } from "./__fixtures__/builders";
import type { HarmonyEntities, Timestamp } from "../src/types/v3";

const BACKEND_PORT = Number(process.env.HARMONY_E2E_BACKEND_PORT) > 0 ? Number(process.env.HARMONY_E2E_BACKEND_PORT) : 5179;
const FIXED_TS = "2026-05-08T00:00:00.000Z" as unknown as Timestamp;
const PF_ID = "pf-view-only-mcp";
const WS_KEY = "issue-1797-view-only-mcp";
const STEP_TEXT = "AI が見ているだけの画面に足した工程";

const flowBody = buildProcessFlow({
  id: PF_ID, name: "見ているだけの処理フロー", flowType: "screen", mode: "upstream",
  actions: [{ id: "act-001", name: "ボタン", trigger: "click", maturity: "draft", responses: [], steps: [] }] as ReturnType<typeof buildProcessFlow>["actions"],
});
const project = buildProject({
  name: "view-only-mcp",
  entities: { processFlows: [{ id: PF_ID, no: 1, name: "見ているだけの処理フロー", flowType: "screen", actionCount: 1, maturity: "draft", updatedAt: FIXED_TS }] } as HarmonyEntities,
});

let mcpAvailable = false;
let ws: OpenedWorkspace;
let ai: Client | null = null;

test.describe("見ているだけの処理フローへの AI の工程の書き込み (#1797)", () => {
  test.beforeAll(async () => { mcpAvailable = await isMcpRunning(); });
  test.afterAll(async () => {
    await ai?.close().catch(() => undefined);
    if (mcpAvailable) await cleanupRealWorkspaces([WS_KEY]);
  });

  test("編集を始めていない画面があっても、AI の工程は原本に書かれ、画面に出て、読み直しても消えない", async ({ page }) => {
    test.skip(!mcpAvailable, "backend が起動していません");
    ws = await setupTestWorkspace({ key: WS_KEY, project, processFlows: [flowBody] });
    // 人: 処理フローを開いて、見ているだけ (編集を始めない)
    await ws.gotoActive(page, `/process-flow/edit/${normalizeId(PF_ID)}`);
    await expect(page.getByTestId("edit-mode-start")).toBeVisible({ timeout: 15000 });

    // AI: MCP で同じワークスペースを開き、工程を足す
    ai = new Client({ name: "e2e-ai", version: "0" });
    await ai.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${BACKEND_PORT}/mcp`)));
    const opened = await ai.callTool({ name: "designer__workspace_open", arguments: { path: ws.workspacePath } });
    expect(opened.isError, JSON.stringify(opened.content)).toBeFalsy();
    const res = await ai.callTool({ name: "designer__add_step", arguments: { processFlowId: PF_ID, actionId: "act-001", kind: "other", description: STEP_TEXT } });
    const text = (res.content as Array<{ text: string }>)[0].text;
    expect(res.isError, text).toBeFalsy();
    expect(text).not.toContain("保存で確定"); // 見ているだけの画面のメモリには当てない

    // 原本に書かれている
    const file = path.join(ws.workspacePath, "harmony", "process-flows", `${PF_ID}.json`);
    await expect.poll(async () => (await fs.readFile(file, "utf-8")).includes(STEP_TEXT), { timeout: 10000 }).toBe(true);
    // 画面は知らせを受けて読み直し、工程を出す
    await expect(page.getByText(STEP_TEXT).first()).toBeVisible({ timeout: 10000 });
    // 読み直しても消えない
    await page.reload();
    await expect(page.getByText(STEP_TEXT).first()).toBeVisible({ timeout: 15000 });
  });
});
