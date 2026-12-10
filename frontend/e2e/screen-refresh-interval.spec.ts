/**
 * 画面の読み直しの間隔 (refreshIntervalSeconds。#1635 の 1 段目) の E2E。
 *
 * - 画面デザイナで何も選んでいないときの「画面の設定」で間隔を入れ、保存すると画面の原本に載る
 * - 1 未満・整数でない値は、入力中に知らせ、欄を離れると反映せず元の値に戻す
 * - 空欄にして保存すると欄が消える (読み直さない)
 */
import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

test.describe.configure({ mode: "serial" });

const KEY = `screen-refresh-${Date.now()}`;
let ws: OpenedWorkspace;
const screenFile = (id: string) => path.join(ws.workspacePath, "harmony", "screens", `${id}.json`);
const readScreen = async (id: string): Promise<{ refreshIntervalSeconds?: number }> => JSON.parse(await fs.readFile(screenFile(id), "utf-8"));

async function openDesigner(page: Page, screenId: string) {
  await ws.gotoActive(page, `/screen/design/${screenId}`);
  await expect(page.getByTestId("screen-layout-designer")).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId("layout-canvas")).toBeVisible();
}

test.describe("画面の読み直しの間隔 (#1635)", () => {
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.afterEach(async () => { await ws?.resetRuntimeState(); });

  test("「画面の設定」で間隔を入れて保存でき、誤った値は知らせて反映せず、空欄で欄が消える @regression", async ({ page }) => {
    await openDesigner(page, "product-search");
    const before = await readScreen("product-search");
    expect(before.refreshIntervalSeconds).toBeUndefined();
    const input = page.getByTestId("screen-refresh-interval");
    await expect(input).toBeDisabled(); // 閲覧中は入れられない

    await page.getByTestId("edit-mode-start").click();
    await expect(page.getByTestId("edit-mode-save")).toBeVisible({ timeout: 10000 });
    await expect(input).toBeEnabled();

    // 誤った値は入力中に知らせ、欄を離れると反映せず元の値 (空欄) に戻す
    await input.fill("0");
    await expect(page.getByRole("alert").filter({ hasText: "1 以上の整数" })).toBeVisible();
    await input.blur();
    await expect(input).toHaveValue("");

    await input.fill("45");
    await input.press("Enter");
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => (await readScreen("product-search")).refreshIntervalSeconds, { timeout: 10000 }).toBe(45);

    // 空欄にして保存すると欄が消える
    await input.fill("");
    await input.blur();
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => "refreshIntervalSeconds" in (await readScreen("product-search")), { timeout: 10000 }).toBe(false);

    await page.getByTestId("edit-mode-discard").click();
    await page.getByTestId("discard-confirm").click();
    await expect(page.getByTestId("edit-mode-start")).toBeVisible({ timeout: 10000 });
  });
});
