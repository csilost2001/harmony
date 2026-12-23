/**
 * ワークスペースの一覧の「追加」から作成して開くと、そのワークスペースのダッシュボードに入る (#1762)
 *
 * 以前は、一覧の「追加」の窓で「作成して開く」を押しても、アクティブになるだけで一覧に残っていた
 * (最初の選択画面 /workspace/select から開く道は、もとからダッシュボードへ入っていた)。
 *
 * 前提: backend / frontend は playwright.config.ts の webServer が起動する。
 */
import fs from "node:fs/promises";
import { test, expect } from "@playwright/test";
import { isMcpRunning, sendBrowserRequest, tempWorkspacePath } from "./helpers/realWorkspace";

const KEY = "ws-list-create-open";

test.describe("ワークスペースの一覧から作成して開く (#1762)", { tag: ["@regression"] }, () => {
  test.beforeEach(async () => {
    test.skip(!(await isMcpRunning()), "backend が起動していない");
    const dir = tempWorkspacePath(KEY);
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    await fs.mkdir(dir, { recursive: true });
  });

  test.afterEach(async () => {
    const dir = tempWorkspacePath(KEY);
    // 最近使った一覧から外す (フォルダの後始末の前に。外せなくても試験の結果には関わらない)
    const list = (await sendBrowserRequest("workspace.list").catch(() => null)) as { workspaces?: Array<{ id: string; path: string }> } | null;
    for (const w of list?.workspaces ?? []) {
      if (w.path === dir) await sendBrowserRequest("workspace.remove", { id: w.id }).catch(() => undefined);
    }
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  });

  test("空のフォルダを「作成して開く」と、ダッシュボードに入る", async ({ page }) => {
    const dir = tempWorkspacePath(KEY);
    await page.goto("/workspace/list");
    await page.locator("button", { hasText: "追加" }).first().click();
    const dialog = page.locator(".tbl-modal");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("workspace-path-input").fill(dir);

    const create = dialog.getByRole("button", { name: "作成して開く" });
    await expect(create).toBeVisible({ timeout: 15_000 });
    await create.click();

    // /w/<wsId>/ (ダッシュボード) に入り、一覧には残らない
    await expect(page).toHaveURL(/\/w\/[^/]+\/?$/, { timeout: 15_000 });
    await expect(dialog).toHaveCount(0);
    // 作ったフォルダに設計のファイルができている
    await expect.poll(async () => fs.stat(`${dir}/harmony.json`).then(() => true, () => false)).toBe(true);
  });
});
