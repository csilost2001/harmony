/**
 * 汎用定義の編集: 他の画面と同じ「閲覧中 → 編集開始 → 編集中」。開いただけでは触れず、保存・破棄ができる。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

test.describe.configure({ mode: "serial" });

const KEY = `gd-edit-${Date.now()}`;
const PATH = "/generic-definition/data-contract/OrderForm";
let ws: OpenedWorkspace;

test.describe("汎用定義の編集", () => {
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.afterEach(async () => { await ws?.resetRuntimeState(); });

  test("開いただけでは触れず、編集開始 → 変更 → 保存で、再び開いても残る @regression", async ({ page }) => {
    await ws.gotoActive(page, PATH);
    const purpose = page.locator("textarea").first();
    await expect(purpose).toBeVisible({ timeout: 10000 });
    await expect(purpose).toBeDisabled();
    await expect(page.getByTestId("edit-mode-save")).toHaveCount(0);

    await page.getByTestId("edit-mode-start").click();
    await expect(page.getByTestId("edit-mode-save")).toBeDisabled(); // 変更がないあいだは押せない
    await expect(purpose).toBeEnabled();
    const before = await purpose.inputValue();
    await purpose.fill(`${before} (追記)`);
    await expect(page.getByTestId("edit-mode-save")).toBeEnabled();
    await expect(page.getByTestId("edit-mode-changes")).toBeVisible();
    await page.getByTestId("edit-mode-save").click();
    await expect(page.getByText("保存しました")).toBeVisible({ timeout: 10000 });

    await ws.gotoActive(page, PATH);
    await expect(page.locator("textarea").first()).toHaveValue(`${before} (追記)`, { timeout: 10000 });
  });

  test("破棄すると、最後に保存した内容へ戻って閲覧に戻る @regression", async ({ page }) => {
    await ws.gotoActive(page, PATH);
    const purpose = page.locator("textarea").first();
    await expect(purpose).toBeVisible({ timeout: 10000 });
    const saved = await purpose.inputValue();
    await page.getByTestId("edit-mode-start").click();
    await purpose.fill("捨てる変更");
    await page.getByTestId("edit-mode-discard").click();
    await page.getByTestId("discard-confirm").click();
    await expect(page.getByTestId("edit-mode-start")).toBeVisible({ timeout: 10000 });
    await expect(purpose).toHaveValue(saved);
    await expect(purpose).toBeDisabled();
  });

  test("元に戻す・やり直しができ、何を戻したかを知らせる。入力中の連続した変更は 1 回分 (UI 改善提案 第 5 弾 #85・#86) @regression", async ({ page }) => {
    await ws.gotoActive(page, PATH);
    const purpose = page.locator("textarea").first();
    await expect(purpose).toBeVisible({ timeout: 10000 });
    await page.getByTestId("edit-mode-start").click();
    const original = await purpose.inputValue();
    await expect(page.getByTestId("gd-undo")).toBeDisabled();
    // 1 回の入力 (連続した文字) = 1 回分。末尾へカーソルを置いて打つ
    await purpose.click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type(" 追記A", { delay: 30 });
    await page.waitForTimeout(900); // 入力が止まると、履歴に積まれる
    await page.keyboard.type(" 追記B", { delay: 30 });
    await expect(page.getByTestId("gd-undo")).toBeEnabled();

    await page.getByTestId("gd-undo").click();
    await expect(purpose).toHaveValue(`${original} 追記A`);
    await expect(page.getByText(/元に戻しました: .*目的/)).toBeVisible();
    await page.getByTestId("gd-undo").click();
    await expect(purpose).toHaveValue(original);
    await expect(page.getByTestId("gd-undo")).toBeDisabled();
    await page.getByTestId("gd-redo").click();
    await expect(purpose).toHaveValue(`${original} 追記A`);
    await expect(page.getByText(/やり直しました: /)).toBeVisible();

    // Ctrl+Z (入力欄の外で)
    await page.locator(".gd-editor-title").click();
    await page.keyboard.press("Control+z");
    await expect(purpose).toHaveValue(original);
  });

  test("状態遷移: 「作るときに使える」の印を付けて保存すると原本に載り、外すと消える (#1644) @regression", async ({ page }) => {
    const file = path.join(ws.workspacePath, "harmony", "generic-definitions", "state-machine", "OrderStatus.json");
    const read = async () => JSON.parse(await fs.readFile(file, "utf-8")) as { states: Array<{ name: string; creatable?: boolean }> };
    await ws.gotoActive(page, "/generic-definition/state-machine/OrderStatus");
    const box = page.getByLabel("状態 2 は作るときに使える状態");
    await expect(box).toBeVisible({ timeout: 10000 });
    await expect(box).toBeDisabled(); // 閲覧中
    await expect(page.getByLabel("状態 1 は作るときに使える状態")).toBeChecked(); // 最初の状態はいつも作れる
    await page.getByTestId("edit-mode-start").click();
    await expect(page.getByLabel("状態 1 は作るときに使える状態")).toBeDisabled();
    await box.check();
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => (await read()).states.find((x) => x.name === "confirmed")?.creatable, { timeout: 10000 }).toBe(true);
    await box.uncheck();
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => "creatable" in ((await read()).states.find((x) => x.name === "confirmed") ?? {}), { timeout: 10000 }).toBe(false);
  });

  test("状態遷移: 遷移の「条件の式」を入れて保存すると原本に載り、空にすると消える (#1646) @regression", async ({ page }) => {
    const file = path.join(ws.workspacePath, "harmony", "generic-definitions", "state-machine", "OrderStatus.json");
    const read = async () => JSON.parse(await fs.readFile(file, "utf-8")) as { transitions: Array<{ from: string; to: string; guardExpression?: string }> };
    const target = async () => (await read()).transitions.find((t) => t.from === "shipped" && t.to === "delivered");
    await ws.gotoActive(page, "/generic-definition/state-machine/OrderStatus");
    const box = page.getByLabel("遷移 4 の条件の式");
    await expect(box).toBeVisible({ timeout: 10000 });
    await expect(box).toBeDisabled(); // 閲覧中
    await expect(page.getByLabel("遷移 1 の条件の式")).toHaveValue("@row.total_amount > 0");
    await expect(page.getByLabel("遷移 2 の条件の式")).toHaveValue("@row.shipping_address != null && @row.shipping_address.trim() != ''");
    await page.getByTestId("edit-mode-start").click();
    await box.fill("@row.shipping_address != null");
    await box.blur();
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => (await target())?.guardExpression, { timeout: 10000 }).toBe("@row.shipping_address != null");
    await box.fill("");
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => "guardExpression" in ((await target()) ?? {}), { timeout: 10000 }).toBe(false);
  });

  test("ジョブ: 「同時に動かさない組」を入れて保存すると原本に載り、空にすると消える (#1645) @regression", async ({ page }) => {
    const file = path.join(ws.workspacePath, "harmony", "generic-definitions", "job-definition", "DashboardKpiNightly.json");
    const read = async () => JSON.parse(await fs.readFile(file, "utf-8")) as { exclusionGroup?: string };
    await ws.gotoActive(page, "/generic-definition/job-definition/DashboardKpiNightly");
    const box = page.getByTestId("gd-exclusion-group");
    await expect(box).toBeVisible({ timeout: 10000 });
    await expect(box).toBeDisabled(); // 閲覧中
    await page.getByTestId("edit-mode-start").click();
    await box.fill("kpi");
    await box.blur();
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => (await read()).exclusionGroup, { timeout: 10000 }).toBe("kpi");
    await box.fill("");
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => "exclusionGroup" in (await read()), { timeout: 10000 }).toBe(false);
  });

  test("DB の関数: 画面で新しく作り、引数・返り・印・言語・本体 (複数行) を入れて保存すると原本に載る (#1687) @regression", async ({ page }) => {
    const file = path.join(ws.workspacePath, "harmony", "generic-definitions", "db-function", "get_stock.json");
    const read = async () => JSON.parse(await fs.readFile(file, "utf-8")) as { params?: Array<{ name: string; type: string }>; returns?: string; volatility?: string; language?: string; body?: string | string[] };
    await ws.gotoActive(page, "/generic-definition/db-function");
    await page.getByRole("button", { name: "新規作成" }).first().click();
    await page.getByTestId("gd-add-name").fill("get_stock");
    await page.getByTestId("gd-add-purpose").fill("引当できる在庫数を返す");
    await page.getByTestId("gd-add-responsibilities").fill("引当できる在庫数を数える");
    await page.getByLabel("バックエンド").check();
    await page.getByTestId("gd-add-submit").click();
    await expect(page).toHaveURL(/generic-definition\/db-function\/get_stock/, { timeout: 10000 });

    await page.getByTestId("edit-mode-start").click();
    await page.getByTestId("gd-add-param").click();
    await page.getByTestId("gd-add-param").click();
    await page.getByLabel("引数 1 の名前").fill("p_item_id");
    await page.getByLabel("引数 1 の型").fill("integer");
    await page.getByLabel("引数 2 の名前").fill("p_at");
    await page.getByLabel("引数 2 の型").fill("timestamptz");
    await page.getByLabel("返りの型").fill("integer");
    await page.getByLabel("関数の印 (volatility)").selectOption("stable");
    await page.getByLabel("関数の言語").selectOption("plpgsql");
    await page.getByTestId("gd-dbfn-body").fill("BEGIN\n  RETURN 1;\nEND");
    await page.getByTestId("gd-dbfn-body").blur();
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => (await read().catch(() => ({}))).returns, { timeout: 10000 }).toBe("integer");
    const saved = await read();
    expect(saved.params).toEqual([{ name: "p_item_id", type: "integer" }, { name: "p_at", type: "timestamptz" }]);
    expect(saved.volatility).toBe("stable");
    expect(saved.language).toBe("plpgsql");
    expect(saved.body).toBe("BEGIN\n  RETURN 1;\nEND"); // 文字列で書き始めたので、文字列のまま保存される

    // 開き直しても、本体が複数行で戻る
    await ws.gotoActive(page, "/generic-definition/db-function/get_stock");
    await expect(page.getByTestId("gd-dbfn-body")).toHaveValue("BEGIN\n  RETURN 1;\nEND", { timeout: 10000 });
  });
});

