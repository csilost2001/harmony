/**
 * カンバン (#1636): ビュー定義の「カンバン」の欄で、列を状態遷移に結び付け、状態をまとめた列を作って保存する。
 * 状態遷移の遷移に「人が動かす」の印を付けると、引いて動かせる動きに出る。
 * 題材は見本 retail の写し (注文一覧を kind = kanban にし、注文の状態遷移 OrderStatus に結び付ける)。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

test.describe.configure({ mode: "serial" });

const KEY = `vd-kanban-${Date.now()}`;
let ws: OpenedWorkspace;
type Json = Record<string, unknown>;

test.describe("ビュー定義のカンバン", () => {
  const viewFile = () => path.join(ws.workspacePath, "harmony", "view-definitions", "order-list-viewer.json");
  const smFile = () => path.join(ws.workspacePath, "harmony", "generic-definitions", "state-machine", "OrderStatus.json");
  const readJson = async (f: string) => JSON.parse(await fs.readFile(f, "utf-8")) as Json;

  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
    // 注文一覧をカンバンにする (列は状態)
    const v = await readJson(viewFile());
    await fs.writeFile(viewFile(), JSON.stringify({ ...v, kind: "kanban", groupBy: "status", filterDefaults: undefined }, null, 2));
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.afterEach(async () => { await ws?.resetRuntimeState(); });

  test("状態遷移: 遷移に「人が動かす」の印を付けて保存すると原本に載り、外すと消える @regression", async ({ page }) => {
    const target = async () => ((await readJson(smFile())).transitions as Json[]).find((t) => t.from === "pending" && t.to === "cancelled");
    await ws.gotoActive(page, "/generic-definition/state-machine/OrderStatus");
    const box = page.getByLabel("遷移 5 は人が動かす");
    await expect(box).toBeVisible({ timeout: 10000 });
    await expect(box).toBeDisabled(); // 閲覧中
    await page.getByTestId("edit-mode-start").click();
    await box.check();
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => (await target())?.manual, { timeout: 10000 }).toBe(true);
    await box.uncheck();
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => "manual" in ((await target()) ?? {}), { timeout: 10000 }).toBe(false);
    // 次の試験のために付け直す
    await box.check();
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => (await target())?.manual, { timeout: 10000 }).toBe(true);
  });

  test("ビュー定義: 状態遷移を選び、状態をまとめた列を作って保存する。動きと指摘が出る @regression", async ({ page }) => {
    await ws.gotoActive(page, "/view-definition/edit/order-list-viewer");
    const section = page.getByTestId("vd-kanban-section");
    await expect(section).toBeVisible({ timeout: 10000 });
    await page.getByTestId("edit-mode-start").click();
    await section.getByLabel("列の元にする状態遷移").selectOption("OrderStatus");
    await section.getByRole("button", { name: "状態ごとの列から始める" }).click();
    const lanes = section.getByRole("table", { name: "カンバンの列" });
    await expect(lanes.locator("tbody tr")).toHaveCount(5);

    // 確認済みを 1 列目にもまとめると、2 つの列に重なる指摘
    await section.getByLabel("列 1 に 確認済み").check();
    const plan = section.getByTestId("vd-kanban-plan");
    await expect(plan).toContainText("状態「confirmed」が 2 つの列");
    await section.getByRole("button", { name: "列 2 を消す" }).click();
    await expect(lanes.locator("tbody tr")).toHaveCount(4);
    await expect(plan).not.toContainText("2 つの列");
    await section.getByLabel("列 1 の見出し").fill("受付");

    // 人が動かす遷移 (注文済み → キャンセル) が動きに出る。呼び先が無いので指摘
    await expect(plan).toContainText("注文済み → 列「キャンセル」");
    await expect(plan).toContainText("moveAction もありません");
    await section.getByLabel("鍵の列").selectOption("orderNumber");

    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => (await readJson(viewFile())).kanban, { timeout: 10000 }).toEqual({
      stateMachine: "OrderStatus",
      keyColumn: "orderNumber",
      lanes: [
        { id: "pending", label: "受付", states: ["pending", "confirmed"] },
        { id: "shipped", label: "出荷済み", states: ["shipped"] },
        { id: "delivered", label: "配達済み", states: ["delivered"] },
        { id: "cancelled", label: "キャンセル", states: ["cancelled"] },
      ],
    });
  });
});
