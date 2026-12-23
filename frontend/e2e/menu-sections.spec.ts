/**
 * メニューを 22 項目から 14 項目に短くする (#1771) のブラウザの確かめ (1 本にまとめる)。
 * 画面の要らない所 (項目の数・URL と経路の対応・区分の判定・キーボード) は menuItems.test.ts / HeaderMenu.test.tsx / SectionTabs.test.tsx。
 *
 * - 1366×768 で、開いたメニューが画面の下で切れない
 * - 元の 22 の URL は、どれも今までどおりの画面 (アプリのタブ) を開き、メニューの当たる項目が選ばれて見える
 * - まとめた画面の区分のタブはキーボードで切り替えられ、戻る / 進む・Ctrl+K も今までどおり。1 件の編集の画面には出ない
 */
import { test, expect, type Page } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

test.describe.configure({ mode: "serial" });

const KEY = `menu-sections-${Date.now()}`;
let ws: OpenedWorkspace;

/** URL → アプリのタブの名前・メニューで選ばれて見える項目・区分のタブ (まとめた画面のときだけ) */
const PAGES: { route: string; tab: string | null; menu: string; section?: string }[] = [
  { route: "/screen/flow", tab: "画面フロー", menu: "画面フロー" },
  { route: "/screen/list", tab: "画面一覧", menu: "画面一覧" },
  { route: "/page-layout/list", tab: "ページレイアウト一覧", menu: "画面の部品", section: "ページレイアウト" },
  { route: "/gadget/list", tab: "ガジェット一覧", menu: "画面の部品", section: "ガジェット" },
  { route: "/process-flow/list", tab: "処理フロー一覧", menu: "処理フロー一覧" },
  { route: "/business-flow/list", tab: "業務フロー", menu: "業務フロー" },
  { route: "/report/list", tab: "帳票", menu: "帳票" },
  { route: "/table/list", tab: "テーブル一覧", menu: "データ", section: "テーブル" },
  { route: "/table/er", tab: "ER図", menu: "データ", section: "ER 図" },
  { route: "/view/list", tab: "DB のビュー一覧", menu: "データ", section: "DB のビュー" },
  { route: "/view-definition/list", tab: "ビュー定義一覧", menu: "データ", section: "ビュー定義" },
  { route: "/sequence/list", tab: "シーケンス一覧", menu: "データ", section: "シーケンス" },
  { route: "/conventions/catalog", tab: "規約カタログ", menu: "プロジェクトの決まり", section: "規約" },
  { route: "/generic-definition", tab: "汎用定義カタログ", menu: "プロジェクトの決まり", section: "汎用定義" },
  { route: "/extensions", tab: "拡張管理", menu: "プロジェクトの決まり", section: "拡張" },
  { route: "/project/tech-stack", tab: "技術スタック", menu: "プロジェクトの決まり", section: "技術スタック" },
  { route: "/document", tab: "設計書", menu: "設計書" },
  { route: "/analysis", tab: "設計の分析", menu: "設計の分析" },
  { route: "/markers", tab: "マーカー", menu: "マーカー (AI への指示)" },
  { route: "/operations", tab: "連携と運用", menu: "連携と運用" },
];

/** SPA の中で移る (page.goto は作業場所の状態を失う) */
async function spaGo(page: Page, path: string) {
  await page.evaluate((p) => { window.history.pushState({}, "", p); window.dispatchEvent(new PopStateEvent("popstate")); }, path);
}

test.describe("メニューを 14 項目に (#1771)", () => {
  test.use({ viewport: { width: 1366, height: 768 } });
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });

  test("1366×768 で開いたメニューが切れず、22 の URL がどれも今までの画面を開き、メニューの当たる項目が選ばれて見える @regression", async ({ page }) => {
    test.setTimeout(120_000); // 20 の画面を順に開く
    await ws.gotoActive(page, "/screen/list");
    const prefix = (await page.evaluate(() => location.pathname)).match(/^\/w\/[^/]+/)![0];

    await page.locator(".header-menu-btn").click();
    await expect(page.locator(".header-menu-item")).toHaveCount(15); // 14 項目 + ダッシュボード
    const box = await page.locator(".header-menu-dropdown").boundingBox();
    expect(box).not.toBeNull();
    expect(box!.y + box!.height).toBeLessThanOrEqual(768);
    // まとめた画面の項目は、中に何があるかを名前の横に出す
    await expect(page.getByTestId("header-menu-item-section-data")).toContainText("テーブル・ER 図・DB のビュー・ビュー定義・シーケンス");
    await page.keyboard.press("Escape");

    for (const p of PAGES) {
      await spaGo(page, `${prefix}${p.route}`);
      await expect(page, p.route).toHaveURL(new RegExp(`${p.route.replace(/[/-]/g, "\\$&")}$`));
      await expect(page.locator(".tabbar-tab.active"), p.route).toContainText(p.tab!);
      if (p.section) {
        await expect(page.getByTestId("section-tabs").getByRole("tab", { selected: true }), p.route).toHaveText(p.section);
      } else {
        await expect(page.getByTestId("section-tabs"), p.route).toHaveCount(0);
      }
      await page.locator(".header-menu-btn").click();
      await expect(page.locator(".header-menu-item.active"), p.route).toHaveCount(1);
      await expect(page.locator(".header-menu-item.active > span").first(), p.route).toHaveText(p.menu);
      await page.keyboard.press("Escape");
    }

    // ワークスペースの外の 2 つ (AI 設定・ワークスペースの一覧) もメニューから今までどおり開く
    // (ワークスペースの一覧の画面には、もとからヘッダーが無いので、メニューの印は HeaderMenu.test.tsx で確かめる)
    await page.locator(".header-menu-btn").click();
    await page.locator(".header-menu-item").filter({ hasText: "AI 設定" }).click();
    await expect(page).toHaveURL(/\/\/[^/]+\/ai-settings$/); // ワークスペースの外 (/w/<id>/ai-settings へ移し替えない)
    await expect(page.locator(".codex-settings")).toBeVisible();
    await page.locator(".header-menu-btn").click();
    await expect(page.locator(".header-menu-item.active > span").first()).toHaveText("AI 設定");
    await page.locator(".header-menu-item").filter({ hasText: "ワークスペース" }).click();
    await expect(page).toHaveURL(/\/workspace\/list$/);
    await expect(page.getByRole("heading", { name: /ワークスペース一覧/ })).toBeVisible();
  });

  test("AI 設定: 開いたあと、戻る・メニュー・アプリのタブで元のワークスペースへそのまま戻れる。/w/<id>/ai-settings から開いても止まらない @regression", async ({ page }) => {
    test.setTimeout(90_000);
    await ws.gotoActive(page, "/screen/list");
    const prefix = (await page.evaluate(() => location.pathname)).match(/^\/w\/[^/]+/)![0];
    await spaGo(page, `${prefix}/table/list`);
    await expect(page.locator(".tabbar-tab.active")).toContainText("テーブル一覧");
    const tabsBefore = await page.locator(".tabbar-tab").allTextContents();

    await page.locator(".header-menu-btn").click();
    await page.locator(".header-menu-item").filter({ hasText: "AI 設定" }).click();
    await expect(page).toHaveURL(/\/\/[^/]+\/ai-settings$/);
    await expect(page.locator(".codex-settings")).toBeVisible();

    // 戻る: 元のワークスペースの画面・アプリのタブがそのまま
    await page.goBack();
    await expect(page).toHaveURL(new RegExp(`${prefix}/table/list$`));
    await expect(page.locator(".tabbar-tab.active")).toContainText("テーブル一覧");
    expect(await page.locator(".tabbar-tab").allTextContents()).toEqual(tabsBefore);
    await expect(page.getByTestId("section-tabs").getByRole("tab", { selected: true })).toHaveText("テーブル");
    // 進む: AI 設定へ
    await page.goForward();
    await expect(page.locator(".codex-settings")).toBeVisible();

    // AI 設定の画面のメニューから、元のワークスペースのページへ (別のワークスペースへは移らない)
    await page.locator(".header-menu-btn").click();
    await page.locator(".header-menu-item").filter({ hasText: "画面一覧" }).click();
    await expect(page).toHaveURL(new RegExp(`${prefix}/screen/list$`));
    await expect(page.locator(".tabbar-tab.active")).toContainText("画面一覧");
    await expect(page.locator(".tabbar-tab").filter({ hasText: "テーブル一覧" })).toHaveCount(1);

    // AI 設定の画面にもアプリのタブの帯が出て (どのタブも選ばれていない)、ほかのタブを押すと元のワークスペースのその画面へ戻る
    await page.locator(".header-menu-btn").click();
    await page.locator(".header-menu-item").filter({ hasText: "AI 設定" }).click();
    await expect(page.locator(".codex-settings")).toBeVisible();
    await expect(page.locator(".tabbar-tab").filter({ hasText: "テーブル一覧" })).toHaveCount(1);
    await expect(page.locator(".tabbar-tab.active")).toHaveCount(0);
    await page.locator(".tabbar-tab").filter({ hasText: "テーブル一覧" }).click();
    await expect(page).toHaveURL(new RegExp(`${prefix}/table/list$`));
    await expect(page.locator(".tabbar-tab.active")).toContainText("テーブル一覧");
    await expect(page.getByTestId("section-tabs").getByRole("tab", { selected: true })).toHaveText("テーブル");

    // 覚えていた /w/<id>/ai-settings から開いても、AI 設定が出る (SPA の中・読み込み直し の両方)
    await spaGo(page, `${prefix}/ai-settings`);
    await expect(page).toHaveURL(/\/\/[^/]+\/ai-settings$/);
    await expect(page.locator(".codex-settings")).toBeVisible();
    await page.goto(`${prefix}/ai-settings`);
    await expect(page).toHaveURL(/\/\/[^/]+\/ai-settings$/, { timeout: 15000 });
    await expect(page.locator(".codex-settings")).toBeVisible({ timeout: 15000 });
    // 読み込み直したあとも、アプリのタブから元のワークスペースへ戻れる
    await page.locator(".tabbar-tab").filter({ hasText: "画面一覧" }).click();
    await expect(page).toHaveURL(new RegExp(`${prefix}/screen/list$`), { timeout: 15000 });
    await expect(page.locator(".screen-list-page")).toBeVisible({ timeout: 15000 });
  });

  test("区分のタブ: キーボードで切り替え、戻る / 進む・Ctrl+K は今までどおり。1 件の編集の画面には出ない @regression", async ({ page }) => {
    test.setTimeout(90_000);
    await ws.gotoActive(page, "/screen/list");
    // メニューの「データ」は、データの最初のタブ (テーブル一覧) を開く
    await page.locator(".header-menu-btn").click();
    await page.locator(".header-menu-item").filter({ hasText: "データ" }).click();
    await expect(page).toHaveURL(/\/table\/list$/);
    const tabs = page.getByTestId("section-tabs");
    await expect(tabs.getByRole("tab", { selected: true })).toHaveText("テーブル");
    // アプリのタブの帯とは別の 1 行 (アプリのタブの帯の中ではない)
    await expect(page.locator(".tabbar [data-testid='section-tabs']")).toHaveCount(0);

    await tabs.getByRole("tab", { selected: true }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(/\/table\/er$/);
    await expect(tabs.getByRole("tab", { name: "ER 図" })).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(/\/view\/list$/);
    await expect(page.getByTestId("section-tabs-hint")).toContainText("データベースに作るビュー");
    await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(/\/view-definition\/list$/);
    await expect(page.getByTestId("section-tabs-hint")).toContainText("データベースには作らない");
    await page.keyboard.press("End");
    await expect(page).toHaveURL(/\/sequence\/list$/);
    await expect(tabs.getByRole("tab", { name: "シーケンス" })).toBeFocused();
    await page.keyboard.press("Home");
    await expect(page).toHaveURL(/\/table\/list$/);

    // 戻る / 進む: タブで移った順にさかのぼれる
    await page.goBack();
    await expect(page).toHaveURL(/\/sequence\/list$/);
    await expect(tabs.getByRole("tab", { selected: true })).toHaveText("シーケンス");
    await page.goForward();
    await expect(page).toHaveURL(/\/table\/list$/);
    await expect(tabs.getByRole("tab", { selected: true })).toHaveText("テーブル");

    // Ctrl+K: メニューから消えたページも、今までどおりの名前で探して開ける
    await page.keyboard.press("Control+k");
    await page.getByTestId("quick-open-input").fill("汎用定義");
    await expect(page.locator('[data-testid="quick-open-item"][data-key="page:generic-definition-catalog"]')).toBeVisible();
    await page.getByTestId("quick-open-input").fill("シーケンス一覧");
    await expect(page.locator('[data-testid="quick-open-item"][data-key="page:sequence-list"]')).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/sequence\/list$/);
    await expect(tabs.getByRole("tab", { selected: true })).toHaveText("シーケンス");

    // 1 件の編集の画面には、区分のタブを出さない
    const prefix = (await page.evaluate(() => location.pathname)).match(/^\/w\/[^/]+/)![0];
    await spaGo(page, `${prefix}/table/edit/order`);
    await expect(page).toHaveURL(/\/table\/edit\/order$/);
    await expect(page.locator(".tabbar-tab.active")).toBeVisible();
    await expect(page.getByTestId("section-tabs")).toHaveCount(0);
    await page.locator(".header-menu-btn").click();
    await expect(page.locator(".header-menu-item.active > span").first()).toHaveText("データ");
    await page.keyboard.press("Escape");
  });
});
