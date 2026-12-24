/**
 * 画面フローから保存しても、ページレイアウトの一覧が消えない (HM-373)
 *
 * 画面フロー・画面の一覧の保存は harmony.json を組み立て直して丸ごと書く。以前は
 * entities.pageLayouts といちばん外の authoring が落ち、ページレイアウトの一覧の画面から
 * 設計が消えて見えた (ファイルは残る)。組み立ての細かい場合分けは単体試験
 * (src/store/flowStore.preserveFields.test.ts)。ここは画面でしか確かめられない所だけ。
 *
 * 前提: backend / frontend は playwright.config.ts の webServer が起動する。
 */
import { test, expect, type Page } from "@playwright/test";
import * as fs from "fs/promises";
import * as path from "path";
import { cleanupRealWorkspaces, isMcpRunning, setupTestWorkspace, type OpenedWorkspace } from "./helpers/realWorkspace";
import { discardAllEditSessions } from "./helpers/editSessions";
import { saveAndWait } from "./helpers/saveAndWait";

const KEY = `hm373-keeps-page-layouts-${Date.now().toString(36)}`;
const AUTHORING = {
  markers: [
    {
      id: "6f1c1d1e-2b9a-4d6e-9b0f-3c1a2d4e5f60",
      kind: "todo",
      body: "ワークスペース全体への覚え書き (HM-373)",
      author: "human",
      createdAt: "2026-12-25T00:00:00.000Z",
    },
  ],
};

async function readHarmony(ws: OpenedWorkspace): Promise<{ authoring?: unknown; entities?: { pageLayouts?: Array<{ id: string; name: string }> } }> {
  return JSON.parse(await fs.readFile(path.join(ws.workspacePath, "harmony.json"), "utf-8"));
}

async function startEditing(page: Page): Promise<void> {
  // 前の回の編集の続きを聞かれたら、捨てて始める
  if (await page.getByTestId("resume-discard").isVisible({ timeout: 1500 }).catch(() => false)) {
    await page.getByTestId("resume-discard").click();
  }
  await page.getByTestId("edit-mode-start").click();
  await expect(page.getByTestId("edit-mode-save")).toBeVisible();
}

test.describe("画面フローの保存でページレイアウトの一覧が残る (HM-373)", { tag: ["@regression"] }, () => {
  let ws: OpenedWorkspace;

  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend が起動していない");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
    // いちばん外の authoring も持ち越されることを見るため、保存の前に足しておく
    const file = path.join(ws.workspacePath, "harmony.json");
    const raw = JSON.parse(await fs.readFile(file, "utf-8"));
    await fs.writeFile(file, JSON.stringify({ ...raw, authoring: AUTHORING }, null, 2) + "\n", "utf-8");
  });
  test.afterEach(async () => { if (ws) await discardAllEditSessions(ws.workspacePath); });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });

  test("画面フローで画面を足して保存しても、ページレイアウトの一覧に設計が出たまま", async ({ page }) => {
    const before = await readHarmony(ws);
    const layouts = before.entities?.pageLayouts ?? [];
    expect(layouts.length).toBeGreaterThan(0);
    const layoutName = layouts[0].name;

    // 保存の前: ページレイアウトの一覧に出ている
    await ws.gotoActive(page, "/page-layout/list");
    await expect(page.getByText(layoutName, { exact: true }).first()).toBeVisible({ timeout: 15_000 });

    // 画面フローで画面を 1 つ足して保存する
    await ws.gotoActive(page, "/screen/flow");
    await expect(page.locator(".flow-root")).toBeVisible({ timeout: 15_000 });
    await startEditing(page);
    await page.locator("button.flow-btn-primary").filter({ hasText: /画面を追加/ }).first().click();
    await page.locator("#screen-name").fill("HM-373 で足した画面");
    await page.getByTestId("entity-id-input").fill(`hm373-added-${Date.now().toString(36)}`);
    await page.locator('.flow-modal button[type="submit"]').click();
    await expect(page.locator(".react-flow__node-screenNode").filter({ hasText: "HM-373 で足した画面" })).toBeVisible({ timeout: 10_000 });
    await saveAndWait(page);

    // ファイル: 画面は増え、ページレイアウトの一覧と authoring はそのまま
    await expect.poll(async () => (await readHarmony(ws)).entities?.pageLayouts, { timeout: 10_000 }).toEqual(layouts);
    const after = await readHarmony(ws);
    expect(after.authoring).toEqual(AUTHORING);

    // 保存の後: ページレイアウトの一覧に出たまま
    await ws.gotoActive(page, "/page-layout/list");
    await expect(page.getByText(layoutName, { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  });
});
