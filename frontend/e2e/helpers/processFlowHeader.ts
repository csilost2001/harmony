/**
 * 処理フローの編集画面の見出しの操作 (#1765)。アクションの帯 (タブ) と表示のタブは、見出しのドロップダウンにまとめた。
 * - アクションの追加・選ぶ: 見出しの「アクション」(pf-action-menu) を開いてから。アクションが 0 のときは「アクションを追加」が直に出る
 * - 表示 (カード・流れ・アウトライン・図・表・流れ図・シーケンス図・判定表・机上演習・式を試す): 「表示: ○○」(pf-view-menu) を開いてから
 */
import { expect, type Page } from "@playwright/test";

/** アクションの一覧を開く (開いていれば、そのまま)。アクションが 0 のときは何もしない */
export async function openActionMenu(page: Page): Promise<void> {
  const btn = page.getByTestId("pf-action-menu");
  if (!(await btn.isVisible().catch(() => false))) return;
  if ((await btn.getAttribute("aria-expanded")) !== "true") await btn.click();
  await expect(page.getByRole("dialog", { name: "アクション" })).toBeVisible();
}

/** 「アクションを追加」を押す (アクションがあるときは、一覧を開いてから) */
export async function clickAddAction(page: Page): Promise<void> {
  await openActionMenu(page);
  await page.locator(".process-flow-tab-add").first().click();
}

/** 名前でアクションを選ぶ */
export async function selectAction(page: Page, name: string): Promise<void> {
  await openActionMenu(page);
  await page.locator(".process-flow-tab", { hasText: name }).first().click();
}

/** 描画 (赤線マーカー) を始める。「… その他」の中にある */
export async function startDrawing(page: Page): Promise<void> {
  await page.getByTestId("page-more-open").click();
  await page.getByRole("menuitem").filter({ hasText: "描画 (赤線マーカー" }).click();
}

/** 表示を切り替える (key は pf-view-<key> の key) */
export async function switchFlowView(page: Page, key: string): Promise<void> {
  await page.getByTestId("pf-view-menu").click();
  await page.getByTestId(`pf-view-${key}`).click();
}
