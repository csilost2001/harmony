/**
 * 人が ER 図を編集している間に、AI が MCP で ER 図の配置を書く (#1804)。
 * 画面は知らせの帯を出し、人が保存すると上書き確認が出る。キャンセルなら AI の配置は原本に残り、上書きなら人の配置で書ける。
 * どちらを選んでも、片方が黙って消えない。ブラウザの要らない確かめは backend/src/mcpToolGaps.test.ts「人が ER 図を編集中に…」
 */
import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";
import { startNewDraft } from "./helpers/editSessionDropdown";

const BACKEND_PORT = Number(process.env.HARMONY_E2E_BACKEND_PORT) > 0 ? Number(process.env.HARMONY_E2E_BACKEND_PORT) : 5179;
const KEY = `er-layout-external-write-${Date.now()}`;

let mcpAvailable = false;
let ws: OpenedWorkspace;
let ai: Client | null = null;

test.describe("ER 図の編集中の AI の配置の書き込み (#1804)", () => {
  test.beforeAll(async () => { mcpAvailable = await isMcpRunning(); });
  test.afterAll(async () => {
    await ai?.close().catch(() => undefined);
    if (mcpAvailable) await cleanupRealWorkspaces([KEY]);
  });

  test("編集中に AI が配置を書くと帯が出る。保存は上書き確認になり、キャンセルなら AI の配置が残る。上書きなら人の配置で書ける", async ({ page }) => {
    test.skip(!mcpAvailable, "backend が起動していません");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
    const file = path.join(ws.workspacePath, "harmony", "er-layout.json");
    await fs.writeFile(file, JSON.stringify({ positions: { cart: { x: 10, y: 10 } }, logicalRelations: [], updatedAt: "2026-12-01T00:00:00.000Z" }, null, 2));

    // 人: ER 図を開いて、編集を始める
    await ws.gotoActive(page, "/table/er");
    await expect(page.getByTestId("diagram-zoom-level")).toBeVisible({ timeout: 20000 });
    await startNewDraft(page);
    await expect(page.getByRole("button", { name: /保存/ }).first()).toBeVisible({ timeout: 10000 });

    // AI: 同じワークスペースを開き、配置を書く
    ai = new Client({ name: "e2e-ai", version: "0" });
    await ai.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${BACKEND_PORT}/mcp`)));
    expect((await ai.callTool({ name: "designer__workspace_open", arguments: { path: ws.workspacePath } })).isError).toBeFalsy();
    const cur = JSON.parse((await ai.callTool({ name: "designer__get_er_layout", arguments: {} }) as { content: Array<{ text: string }> }).content[0].text) as { _version: string };
    const res = await ai.callTool({ name: "designer__patch_design", arguments: { kind: "erLayout", baseVersion: cur._version, apply: true, ops: [{ op: "insert", path: "/positions/order", value: { x: 777, y: 0 } }] } });
    expect(res.isError, JSON.stringify(res.content)).toBeFalsy();

    // 画面: 知らせの帯が出る (人の編集はそのまま)
    await expect(page.locator(".server-change-banner")).toBeVisible({ timeout: 10000 });
    await page.locator(".server-change-banner").getByRole("button", { name: "無視" }).click();

    // 人が保存: 上書き確認が出る。キャンセルなら AI の配置は原本に残る
    await page.keyboard.press("Control+s");
    await expect(page.getByTestId("save-conflict-external")).toBeVisible({ timeout: 10000 }); // 編集セッションの外 (AI など) の書き込み
    await page.getByTestId("save-conflict-cancel").click();
    expect(JSON.parse(await fs.readFile(file, "utf-8")).positions.order).toEqual({ x: 777, y: 0 });

    // もう一度保存して上書きを選ぶ: 人の配置 (画面に持っている配置) で書ける
    await page.keyboard.press("Control+s");
    await expect(page.getByTestId("save-conflict-external")).toBeVisible({ timeout: 10000 });
    await page.getByTestId("overwrite-confirm-btn").click();
    await expect.poll(async () => JSON.parse(await fs.readFile(file, "utf-8")).positions.order, { timeout: 10000 }).toBeUndefined();
  });
});
