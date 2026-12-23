/**
 * 「表示の設定」の「基本だけ / すべて」(#1766)。ブラウザでしか確かめられない所だけをまとめる
 * (どちらで始まるかの細かい場合分け・ブロックの選び方・メニューの項目の選び方は単体テスト:
 *  store/featureLevelStore.test.ts・components/HeaderMenu.basic.test.tsx・process-flow/internal/stepKindVisibility.test.tsx・common/AdvancedFold.test.tsx)。
 *
 * 1. 初めて使うブラウザで、名前で新しいワークスペースを作ると「基本だけ」で始まる。覚えた設定があるブラウザは「すべて」のまま
 * 2. 「基本だけ」で上級のブロックを使ったサンプルを開く: メニューは 8 項目 + 設計のある区分 + 一番下の「すべて表示」(1 回で全部)。
 *    隠れた画面にも Ctrl+K・URL から届き、開いているあいだはメニューにも出る。処理フローは基本の 8 種 + 使っている種類 + 「すべてのブロック」
 * 3. 画面デザイナの「詳しい設定」: 閉じる・開く・表示の設定を切り替えても、打ちかけの値が消えない
 *
 * 前提: backend / frontend は playwright.config.ts の webServer が起動する (名前で作る先は HARMONY_WORKSPACES_DIR = .tmp/e2e-workspaces/starter-base)。
 */
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { cleanupRealWorkspaces, isMcpRunning, repoPath, sendBrowserRequest, setupTestWorkspace, type OpenedWorkspace } from "./helpers/realWorkspace";
import { discardAllEditSessions } from "./helpers/editSessions";

const BASE = repoPath(".tmp", "e2e-workspaces", "starter-base");
const STAMP = Date.now().toString(36);
const KEY = `feature-level-${STAMP}`;

async function menuIds(page: Page): Promise<string[]> {
  return page.locator("[data-testid^='header-menu-item-']").evaluateAll((els) => els.map((e) => e.getAttribute("data-testid")!.replace("header-menu-item-", "")));
}

test.describe("はじめは基本だけを見せる (#1766)", { tag: ["@regression"] }, () => {
  test.describe.configure({ mode: "serial" });

  test.describe("どちらで始まるか", () => {
    const made: string[] = [];
    test.beforeAll(async () => {
      test.skip(!(await isMcpRunning()), "backend が起動していない");
      const info = (await sendBrowserRequest("workspace.starters")) as { location: string };
      const loc = info.location === "~" || info.location.startsWith("~/") ? path.join(os.homedir(), info.location.slice(1)) : info.location;
      test.skip(path.resolve(loc) !== BASE, `作る先が E2E 用でない (${info.location})。npm run kill のあとに流してください`);
    });
    test.afterAll(async () => {
      const list = (await sendBrowserRequest("workspace.list").catch(() => null)) as { workspaces?: Array<{ id: string; path: string }> } | null;
      for (const w of list?.workspaces ?? []) {
        if (made.some((f) => w.path === path.join(BASE, f))) await sendBrowserRequest("workspace.remove", { id: w.id }).catch(() => undefined);
      }
      for (const f of made) await fs.rm(path.join(BASE, f), { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
    });

    async function createNamed(page: Page, name: string): Promise<void> {
      await page.goto("/workspace/select");
      await page.getByTestId("starter-create").click();
      const dialog = page.getByTestId("create-workspace-dialog");
      await dialog.getByTestId("create-workspace-name").fill(name);
      await expect(dialog.getByTestId("create-workspace-submit")).toBeEnabled({ timeout: 10_000 });
      made.push(name);
      await dialog.getByTestId("create-workspace-submit").click();
      await expect(page).toHaveURL(/\/w\/[^/]+\/?$/, { timeout: 30_000 });
    }

    test("初めて使うブラウザで新しく作ると「基本だけ」。読み直しても覚えている", async ({ page }) => {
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

    test("覚えた設定があるブラウザで作っても「すべて」のまま (すでに使っている人の見え方は変わらない)", async ({ page }) => {
      await page.addInitScript(() => { if (!localStorage.getItem("harmony.display")) localStorage.setItem("harmony.display", JSON.stringify({ fontScale: "large", density: "standard", contrast: "standard" })); });
      await createNamed(page, `basic-used-${STAMP}`);
      expect(await page.evaluate(() => localStorage.getItem("harmony.featureLevel"))).toBeNull();
      await page.getByTitle("メニュー").click();
      await expect(page.getByTestId("header-menu-item-ai-settings")).toBeVisible();
      await expect(page.getByTestId("header-menu-show-all")).toHaveCount(0);
    });
  });

  test.describe("基本だけで、上級の機能を使ったサンプルを開く", () => {
    let ws: OpenedWorkspace;
    test.beforeAll(async () => {
      test.skip(!(await isMcpRunning()), "backend が起動していない");
      ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
    });
    test.afterEach(async () => { if (ws) await discardAllEditSessions(ws.workspacePath); });
    test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() => { localStorage.setItem("harmony.featureLevel", "basic"); });
    });

    test("メニュー: 8 項目 + 設計のある区分 + 一番下の「すべて表示」。隠れた画面にも Ctrl+K で届き、開いているあいだはメニューに出る", async ({ page }) => {
      await ws.gotoActive(page, "/");
      await page.getByTitle("メニュー").click();
      // サンプルには帳票・業務フロー・ページレイアウトがあるので、その項目は出る。AI 設定・連携と運用は出ない
      await expect.poll(() => menuIds(page)).toContain("report-list");
      const shown = await menuIds(page);
      for (const id of ["screen-flow", "screen-list", "process-flow", "section-data", "section-project-rules", "design-document", "design-analysis", "workspace-list", "business-flow-list", "section-screen-parts"]) expect(shown).toContain(id);
      expect(shown).not.toContain("ai-settings");
      expect(shown).not.toContain("operations");
      const more = page.getByTestId("header-menu-show-all");
      await expect(more).toHaveText(/すべて表示/);
      await expect(page.locator(".header-menu-dropdown [role='menuitem']").last()).toHaveAttribute("data-testid", "header-menu-show-all");
      await more.click();
      expect(await menuIds(page)).toHaveLength(14);
      // 「すべて表示」は、表示の設定を書き換えない
      expect(await page.evaluate(() => localStorage.getItem("harmony.featureLevel"))).toBe("basic");
      await page.keyboard.press("Escape");

      // 読み直すと、また基本だけ。Ctrl+K で隠れた画面 (連携と運用) へ
      await page.reload();
      await expect(page.getByTitle("メニュー")).toBeVisible({ timeout: 15_000 });
      await page.keyboard.press("Control+k");
      await page.getByTestId("quick-open-input").fill("連携と運用");
      await page.getByTestId("quick-open-item").filter({ hasText: "連携と運用" }).first().click();
      await expect(page).toHaveURL(/\/operations$/, { timeout: 15_000 });
      await page.getByTitle("メニュー").click();
      await expect(page.getByTestId("header-menu-item-operations")).toHaveClass(/active/);
      await expect(page.getByTestId("header-menu-show-all")).toBeVisible();
    });

    test("処理フロー: 基本の 8 種と、この処理フローで使っている種類 (トランザクション・イベント発行など) と「すべてのブロック」。探せば隠れた種類も出る", async ({ page }) => {
      await ws.gotoActive(page, "/process-flow/edit/order-confirm");
      const palette = page.locator(".step-toolbar");
      await expect(palette.getByRole("button", { name: /トランザクション/ })).toBeVisible({ timeout: 15_000 });
      await expect(palette.getByRole("button", { name: /イベント発行/ })).toBeVisible();
      await expect(palette.getByRole("button", { name: /^CDC/ })).toHaveCount(0);
      // 探す欄に打つと、隠れた種類も出る。打ちかけの文字は「すべてのブロック」を押しても消えない
      const search = page.getByRole("textbox", { name: "ブロックを検索" });
      await search.fill("AI");
      await expect(palette.getByRole("button", { name: /AI エージェント/ })).toBeVisible();
      await search.fill("");
      await page.getByTestId("palette-show-all-blocks").click();
      await expect(palette.getByRole("button", { name: /^CDC/ })).toBeVisible();
      await expect(page.getByTestId("palette-show-all-blocks")).toHaveCount(0);
    });

    test("画面デザイナ: 読み直しの間隔は「詳しい設定」に畳まれる。閉じる・開く・表示の設定を切り替えても、打った値は消えない", async ({ page }) => {
      await ws.gotoActive(page, "/screen/design/cart");
      const fold = page.getByTestId("layout-screen-advanced");
      await expect(fold).toBeVisible({ timeout: 15_000 });
      await expect(page.locator("#sld-refresh-interval")).toBeHidden();
      await page.getByTestId("edit-mode-start").click();
      await fold.locator("summary").click();
      const field = page.locator("#sld-refresh-interval");
      await expect(field).toBeVisible();
      await field.fill("30");
      // 打ちかけのまま畳みを閉じる (見出しを押す) → 開き直しても値が残り、件数が出る
      await fold.locator("summary").click();
      await expect(field).toBeHidden();
      await expect(page.getByTestId("layout-screen-advanced-count")).toHaveText("値あり 1 件");
      await fold.locator("summary").click();
      await expect(field).toHaveValue("30");
      // 表示の設定を「すべて」にしても、欄は作り直されず、値が残る
      await field.fill("45");
      await page.getByTestId("header-more-open").click(); await page.getByTestId("list-context-menu-item-display").click(); // 帯の「その他」から
      await page.getByTestId("disp-featureLevel-all").locator("xpath=..").click();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("layout-screen-advanced")).toHaveCount(0);
      await expect(page.locator("#sld-refresh-interval")).toHaveValue("45");
    });
  });
});
