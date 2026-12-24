/**
 * 最初の画面から、サンプルを開く・名前だけで新しく作る (#1782)
 *
 * - 何も無い状態から、サンプルを 1 回押すだけで開ける (複製を開く。同梱の原本は変わらない)
 * - 2 回目は「前のサンプルを続きから開く」が主になり、同じ複製を開く (増やさない)
 * - 名前を入れるだけで作れ、そのまま開く (日本語の名前)。同じ名前は断る
 * - 開く窓に「確認」と「開く」が並ばない
 * - ワークスペースの一覧からも、元の画面へ戻れる
 *
 * 前提: backend / frontend は playwright.config.ts の webServer が起動する (作る先は HARMONY_WORKSPACES_DIR = .tmp/e2e-workspaces/starter-base)。
 * 既存の backend を使っている (作る先が E2E 用でない) ときは、利用者のフォルダに作らないよう skip する。
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { isMcpRunning, repoPath, sendBrowserRequest } from "./helpers/realWorkspace";

const BASE = repoPath(".tmp", "e2e-workspaces", "starter-base");
const COPIES_FILE = repoPath(".tmp", "e2e-state", "sample-copies.json");
const STAMP = Date.now().toString(36);
const JA_NAME = `受注 管理 ${STAMP}`;

async function hashTree(dir: string): Promise<string> {
  const h = crypto.createHash("sha256");
  async function walk(d: string): Promise<void> {
    const entries = (await fs.readdir(d, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) await walk(p);
      else if (e.isFile()) { h.update(path.relative(dir, p)); h.update(await fs.readFile(p)); }
    }
  }
  await walk(dir);
  return h.digest("hex");
}

async function gotoSelect(page: Page): Promise<void> {
  await page.goto("/workspace/select");
  await expect(page.getByTestId("starter-sample")).toBeVisible({ timeout: 15_000 });
}

test.describe.configure({ mode: "serial" });

test.describe("最初の画面から、サンプルを開く・名前だけで新しく作る (#1782)", { tag: ["@regression"] }, () => {
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend が起動していない");
    const info = (await sendBrowserRequest("workspace.starters")) as { location: string };
    // location は画面に出す書き方 (ホームの中は「~」)。backend は同じ機械なので、「~」をホームに戻してから比べる
    // (リポジトリがホームの中にある環境で、表示の文字列のまま比べると必ず食い違い、全部が skip されて黙って通るため)
    const loc = info.location === "~" || info.location.startsWith("~/") || info.location.startsWith("~\\") ? path.join(os.homedir(), info.location.slice(1)) : info.location;
    test.skip(path.resolve(loc) !== BASE, `作る先が E2E 用でない (${info.location})。npm run kill のあとに流してください`);
    // 何も無い状態から始める (前の回の複製と、その記録を消す)
    await fs.rm(BASE, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    await fs.rm(COPIES_FILE, { force: true });
  });

  test.afterAll(async () => {
    // 最近使った一覧から外し、作ったフォルダを片付ける
    const list = (await sendBrowserRequest("workspace.list").catch(() => null)) as { workspaces?: Array<{ id: string; path: string }> } | null;
    for (const w of list?.workspaces ?? []) {
      if (w.path.startsWith(BASE + path.sep)) await sendBrowserRequest("workspace.remove", { id: w.id }).catch(() => undefined);
    }
    await fs.rm(BASE, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    await fs.rm(COPIES_FILE, { force: true });
  });

  let sampleWsId = "";

  test("何も無い状態から、サンプルを 1 回押すだけで開ける (同梱の原本は変わらない)", async ({ page }) => {
    const original = repoPath("examples", "retail");
    const before = await hashTree(original);
    await gotoSelect(page);
    // 押す前は、作る先のフォルダさえ作らない
    await expect(fs.access(BASE)).rejects.toThrow();
    const open = page.getByTestId("starter-sample-open");
    await expect(open).toContainText("リテール");
    // 作る前に、どこに作られるかを出す
    await expect(open).toContainText("starter-base");
    await open.click();
    await expect(page).toHaveURL(/\/w\/[^/]+\/?$/, { timeout: 30_000 });
    await expect(page.locator(".dashboard-view")).toBeVisible({ timeout: 15_000 });
    sampleWsId = /\/w\/([^/]+)/.exec(page.url())?.[1] ?? "";
    // 既定のフォルダの直下に複製ができ、原本は変わらない
    expect(await fs.readdir(BASE)).toEqual(["retail"]);
    await expect.poll(async () => fs.stat(path.join(BASE, "retail", "harmony.json")).then(() => true, () => false)).toBe(true);
    expect(await hashTree(original)).toBe(before);
  });

  test("2 回目は「前のサンプルを続きから開く」が主になり、同じ複製を開く (増やさない)", async ({ page }) => {
    await gotoSelect(page);
    const cont = page.getByTestId("starter-sample-continue");
    await expect(cont).toContainText("前のサンプルを続きから開く");
    await expect(cont).toContainText("retail");
    await expect(page.getByTestId("starter-sample-new")).toBeVisible();
    await cont.click();
    await expect(page).toHaveURL(new RegExp(`/w/${sampleWsId}/?$`), { timeout: 30_000 });
    expect(await fs.readdir(BASE)).toEqual(["retail"]);
  });

  test("名前を入れるだけで作れ、そのまま開く (日本語の名前。作る前に場所が出る)", async ({ page }) => {
    await gotoSelect(page);
    await page.getByTestId("starter-create").click();
    const dialog = page.getByTestId("create-workspace-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByTestId("create-workspace-location")).toContainText("starter-base");
    await dialog.getByTestId("create-workspace-name").fill(JA_NAME);
    const folder = JA_NAME.replace(/\s+/g, "-");
    await expect(dialog.getByTestId("create-workspace-location")).toContainText(folder);
    await dialog.getByTestId("create-workspace-submit").click();
    await expect(page).toHaveURL(/\/w\/[^/]+\/?$/, { timeout: 30_000 });
    await expect(page.locator(".dashboard-view")).toBeVisible({ timeout: 15_000 });
    const h = JSON.parse(await fs.readFile(path.join(BASE, folder, "harmony.json"), "utf-8")) as { meta: { name: string } };
    expect(h.meta.name).toBe(JA_NAME);
  });

  test("同じ名前・使えない文字は、作らずに理由を出す (すでにあるフォルダを上書きしない)", async ({ page }) => {
    const folder = JA_NAME.replace(/\s+/g, "-");
    const before = await hashTree(path.join(BASE, folder));
    await gotoSelect(page);
    await page.getByTestId("starter-create").click();
    const dialog = page.getByTestId("create-workspace-dialog");
    const input = dialog.getByTestId("create-workspace-name");
    await input.fill(JA_NAME);
    await expect(dialog.getByTestId("create-workspace-problem")).toContainText("同じ名前");
    await expect(dialog.getByTestId("create-workspace-submit")).toBeDisabled();
    await input.fill("a/b");
    await expect(dialog.getByTestId("create-workspace-problem")).toContainText("使えません");
    await input.fill("末尾.");
    await expect(dialog.getByTestId("create-workspace-problem")).toContainText("末尾");
    await input.press("Enter");
    await expect(dialog).toBeVisible();
    expect(await hashTree(path.join(BASE, folder))).toBe(before);
  });

  test("開く窓に「確認」と「開く」が並ばない", async ({ page }) => {
    await gotoSelect(page);
    await page.getByTestId("workspace-open-or-create").click();
    const modal = page.locator(".tbl-modal");
    await expect(modal.locator(".tbl-modal-title")).toHaveText("場所を選んで開く");
    await page.getByTestId("workspace-path-input").fill(path.join(BASE, "retail"));
    await expect(page.getByTestId("workspace-status")).toHaveAttribute("data-status", "ready", { timeout: 10_000 });
    const buttons = modal.locator(".tbl-modal-btns button");
    await expect(buttons).toHaveText(["キャンセル", "開く"]);
  });

  test("ワークスペースの一覧からも、元の画面へ戻れる (帯とタブが出る)", async ({ page }) => {
    await gotoSelect(page);
    await page.getByTestId("starter-sample-continue").click();
    await expect(page).toHaveURL(new RegExp(`/w/${sampleWsId}/?$`), { timeout: 30_000 });
    await expect(page.locator(".dashboard-view")).toBeVisible({ timeout: 15_000 });
    await page.goto("/workspace/list");
    await expect(page.locator(".common-header")).toBeVisible({ timeout: 15_000 });
    await page.getByTestId("workspace-list-back").click();
    await expect(page).toHaveURL(new RegExp(`/w/${sampleWsId}/?$`), { timeout: 15_000 });
  });
  // 「基本だけ / すべて」のどちらで始まるか (#1766)。作る先のフォルダが同じなので、ここ (順に流れる組) に置く
  async function createNamed(page: Page, name: string): Promise<void> {
    await page.goto("/workspace/select");
    await page.getByTestId("starter-create").click();
    const dialog = page.getByTestId("create-workspace-dialog");
    await dialog.getByTestId("create-workspace-name").fill(name);
    await expect(dialog.getByTestId("create-workspace-submit")).toBeEnabled({ timeout: 10_000 });
    await dialog.getByTestId("create-workspace-submit").click();
    await expect(page).toHaveURL(/\/w\/[^/]+\/?$/, { timeout: 30_000 });
  }

  test("初めて使うブラウザで新しく作ると「基本だけ」で始まり、読み直しても覚えている (#1766)", async ({ page }) => {
    await createNamed(page, `basic-first-${STAMP}`);
    expect(await page.evaluate(() => localStorage.getItem("harmony.featureLevel"))).toBe("basic");
    await page.getByTitle("メニュー").click();
    await expect(page.getByTestId("header-menu-show-all")).toBeVisible();
    await page.reload();
    await page.getByTitle("メニュー").click();
    await expect(page.getByTestId("header-menu-show-all")).toBeVisible();
    await page.keyboard.press("Escape");
    // 表示の設定にも「基本だけ」が選ばれて出ている
    await page.getByTestId("header-more-open").click(); await page.getByTestId("list-context-menu-item-display").click();
    await expect(page.getByTestId("disp-featureLevel-basic")).toBeChecked();
  });

  test("覚えた設定があるブラウザ・サンプルを開いて使ったブラウザで作っても「すべて」のまま (#1766)", async ({ page, browser }) => {
    await page.addInitScript(() => { if (!localStorage.getItem("harmony.display")) localStorage.setItem("harmony.display", JSON.stringify({ fontScale: "large", density: "standard", contrast: "standard" })); });
    await createNamed(page, `basic-used-${STAMP}`);
    expect(await page.evaluate(() => localStorage.getItem("harmony.featureLevel"))).toBeNull();
    await page.getByTitle("メニュー").click();
    await expect(page.getByTestId("header-menu-item-ai-settings")).toBeVisible();
    await expect(page.getByTestId("header-menu-show-all")).toHaveCount(0);

    // 初めてのブラウザでも、先にサンプルを開いて使ったあとに作ると「すべて」のまま
    const ctx = await browser.newContext();
    const p2 = await ctx.newPage();
    await gotoSelect(p2);
    await p2.getByTestId("starter-sample-continue").click();
    await expect(p2).toHaveURL(/\/w\/[^/]+\/?$/, { timeout: 30_000 });
    await expect(p2.locator(".dashboard-view")).toBeVisible({ timeout: 15_000 });
    await createNamed(p2, `basic-after-sample-${STAMP}`);
    expect(await p2.evaluate(() => localStorage.getItem("harmony.featureLevel"))).toBeNull();
    await ctx.close();
  });
});
