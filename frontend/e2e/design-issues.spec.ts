/**
 * ダッシュボードの「設計の要確認」パネルの E2E。
 *
 * - 問題のないサンプル (retail) では「エラー・警告はありません」
 * - 帳票を壊す / 出どころのない項目を足すと、エラー・警告の件数が出る。指摘の文は並べず、「見る」で設計の分析の要確認を、
 *   エラーと警告の絞り込みで開く。ダッシュボード・設計の分析・設計書の 3 か所の件数が合う (#1785)
 */
import fs from "node:fs/promises";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

test.describe.configure({ mode: "serial" });

const KEY = `design-issues-${Date.now()}`;
let ws: OpenedWorkspace;
const reportFile = (id: string) => path.join(ws.workspacePath, "harmony", "reports", `${id}.json`);

test.describe("設計の要確認パネル", () => {
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.afterEach(async () => { await ws?.resetRuntimeState(); });

  test("問題がなければ「エラー・警告はありません」 / 壊れた帳票と出どころのない項目は件数に出て、「見る」で設計の分析の要確認を、同じ絞り込みで開く。3 か所の件数が合う @regression", async ({ page }) => {
    await ws.gotoActive(page, "/");
    const panel = page.getByTestId("design-issues-panel");
    await expect(panel).toContainText("エラー・警告はありません", { timeout: 15000 });

    await fs.writeFile(reportFile("broken"), "{ not json");
    const rp = JSON.parse(await fs.readFile(reportFile("delivery-note"), "utf-8"));
    rp.sections.find((s: { kind: string }) => s.kind === "detail").fields.push({ id: "noSrc", label: "出どころなし", kind: "field" });
    await fs.writeFile(reportFile("delivery-note"), JSON.stringify(rp));

    await page.reload();
    await expect(page.getByTestId("design-issues-error")).toContainText("エラー 1", { timeout: 15000 });
    await expect(page.getByTestId("design-issues-warning")).toContainText("警告 1");
    // 「今日やること」の要確認の件数も同じ (読めなかったファイルはエラー)
    await expect(page.getByTestId("today-breakdown")).toContainText("要確認 (エラー) 1 件");
    await expect(page.getByTestId("today-breakdown")).toContainText("要確認 (警告) 1 件");
    // 指摘の文はダッシュボードに並べない (一覧は設計の分析の 1 か所。#1785)
    await expect(panel).not.toContainText("broken.json");
    await expect(panel).not.toContainText("出どころ");

    // 「見る」で、設計の分析の要確認が、エラーと警告の絞り込みで開く
    await page.getByTestId("design-issues-open").click();
    await expect(page.getByTestId("design-analysis-view")).toBeVisible({ timeout: 15000 });
    await expect(page).toHaveURL(/\/analysis\?tab=issues&sev=problems/);
    await expect(page.getByTestId("an-issues-severity")).toHaveValue("problems");
    const table = page.getByTestId("an-issues-table");
    await expect(table).toContainText("broken.json");
    await expect(table).toContainText("出どころ");
    // 件数は、ダッシュボードと同じ (エラー 1・警告 1)
    await expect(page.getByTestId("an-issues-severity").locator("option[value=error]")).toHaveText("エラー (1)");
    await expect(page.getByTestId("an-issues-severity").locator("option[value=warning]")).toHaveText("警告 (1)");

    // 設計書の見出しも、同じ件数 (エラーと警告で 2 件) と「見る」だけ。「見る」で、同じ一覧を開く
    await ws.gotoActive(page, "/document");
    const badge = page.getByTestId("ddv-issues");
    await expect(badge).toContainText("要確認 2 件", { timeout: 15000 });
    await expect(badge).toContainText("見る");
    await badge.click();
    await expect(page).toHaveURL(/\/analysis\?tab=issues&sev=problems/);
    await expect(page.getByTestId("an-issues-severity")).toHaveValue("problems");
  });
});
