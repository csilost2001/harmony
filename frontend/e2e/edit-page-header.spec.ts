/**
 * 編集画面の上の段 (アプリの帯・タブ・頁の見出しの 3 段) と、処理フローの見出しの切り替え (#1765) の E2E。
 * 画面が要らない所 (覚える表示・メニューのキー操作・アクションの一覧の操作) は単体の試験 (flowViews / FlowViewPicker / ActionPicker / PageMoreMenu)。
 * ここは、ブラウザでしか確かめられない所だけ:
 * - 段が戻ったら落ちる: 1366×768 で本文が始まる高さ (処理フローは 150px 以下)
 * - アクションが 0・1・多いとき、見出しから追加・名前の変更・並べ替え・削除が届く
 * - 「表示: ○○」で全部の表示に切り替わる。並べ方と深さは引き継がれ、一時の道具は覚えない。切り替えて戻っても、選んだ工程・畳み・机上演習の途中が残る。閲覧中でも全部使える
 * - 「… その他」にキーボードだけで届く / 狭い幅 (1024・768px) でも保存に届く
 */
import { test, expect, type Page } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";
import { openActionMenu, switchFlowView } from "./helpers/processFlowHeader";

const KEY = `edit-page-header-${Date.now()}`;
let ws: OpenedWorkspace;

/** 上の段 (アプリの帯・タブ・パンくずの行・区分のタブ・編集の帯・頁の見出し・処理フローの区画の見出し・テーブルのタブ) の下端 = 本文が始まる高さ */
async function bodyTop(page: Page): Promise<{ top: number; rows: string[] }> {
  return page.evaluate(() => {
    const sels = [".common-header", "nav.tabbar", "nav.page-breadcrumb:not(.page-breadcrumb--inline)", ".section-tabs",
      ".edit-mode-toolbar:not(.edit-mode-toolbar--inline)", "[data-testid=editor-header]", ".bfe-bar", ".process-flow-command-bar",
      ".process-flow-canvas-header", ".table-editor-tabs"];
    let top = 0; const rows: string[] = [];
    for (const s of sels) for (const el of document.querySelectorAll(s)) {
      const r = el.getBoundingClientRect();
      if (r.height === 0 || r.top > 400) continue;
      rows.push(`${s} ${Math.round(r.top)}-${Math.round(r.bottom)}`);
      top = Math.max(top, r.bottom);
    }
    return { top: Math.round(top), rows };
  });
}

/** 編集を終える (処理フローは、保存済みでも終える前に確かめる。前の弾で決めたとおり) */
async function endEditing(page: Page): Promise<void> {
  await page.locator('[data-testid="edit-mode-discard"]:visible').click();
  const confirm = page.getByTestId("discard-confirm");
  if (await confirm.isVisible({ timeout: 3000 }).catch(() => false)) await confirm.click();
  await expect(page.locator('[data-testid="edit-mode-start"]:visible')).toBeVisible({ timeout: 15000 });
}

test.describe("編集画面の頁の見出し", () => {
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.afterEach(async ({ page }) => { await ws?.resetRuntimeState(page); });

  test("1366×768: 上は「アプリの帯・タブ・頁の見出し」の 3 段で、その下から本文が始まる (段が戻ったら落ちる) @regression", async ({ page }) => {
    test.setTimeout(180000);
    await page.setViewportSize({ width: 1366, height: 768 });
    // [道, 本文の始まりの上限]。1 行に収まる画面は 112px (40 + 32 + 40)。テーブルは見出しの下に列・制約のタブ、処理フローは区画の見出しがある
    const cases: Array<[string, number]> = [
      ["/process-flow/edit/order-confirm", 150],
      ["/table/edit/cart", 160],
      ["/screen/design/cart", 150],
      ["/screen/items/cart", 112],
      ["/sequence/edit/order-number-sequence", 112],
      ["/view/edit/cart-summary-view", 112],
      ["/view-definition/edit/cart-item-viewer", 112],
      ["/page-layout/edit/main-layout", 112],
      ["/report/edit/delivery-note", 112],
      ["/business-flow/edit/order-to-shipment", 112],
      ["/screen/flow", 150],
    ];
    for (const [route, max] of cases) {
      await ws.gotoActive(page, route);
      // 画面デザインのタブは、開いていないあいだも隠れて残る (前から)。見えているものだけを数える
      const start = page.locator('[data-testid="edit-mode-start"]:visible');
      await expect(start, route).toBeVisible({ timeout: 20000 });
      // パンくずは頁の見出しの 1 本だけ (タブバーの下の行・見出しの中の「← 一覧」が無い)
      await expect(page.locator('[data-testid="page-breadcrumb"]:visible'), route).toHaveCount(1);
      await expect(page.locator('[data-testid="editor-header-back"]:visible'), route).toHaveCount(0);
      // 閲覧中 / 編集開始は、頁の見出しの中 (独立の帯でない)
      await expect(page.locator(".edit-mode-toolbar:not(.edit-mode-toolbar--inline):visible"), route).toHaveCount(0);
      const header = page.locator("[data-testid=editor-header]:visible, .bfe-bar:visible").filter({ has: start });
      await expect(header, route).toHaveCount(1);
      // 頁の見出しは、タブのすぐ下
      const tabBottom = await page.locator("nav.tabbar").evaluate((el) => el.getBoundingClientRect().bottom);
      const headerTop = await header.evaluate((el) => el.getBoundingClientRect().top);
      expect(Math.abs(headerTop - tabBottom), `${route}: 見出しがタブのすぐ下`).toBeLessThanOrEqual(1);
      const m = await bodyTop(page);
      expect(m.top, `${route}: ${m.rows.join(" / ")}`).toBeLessThanOrEqual(max);
    }
  });

  test("処理フローのアクション: 0・1・多いときに、見出しから選ぶ・追加・名前の変更・並べ替え・削除が届く", async ({ page }) => {
    test.setTimeout(120000);
    await ws.gotoActive(page, "/process-flow/edit/order-confirm");
    await page.locator('[data-testid="edit-mode-start"]:visible').click();
    await expect(page.locator('[data-testid="edit-mode-save"]:visible')).toBeVisible({ timeout: 15000 });
    // 1 つ: 見出しに契機と名前
    await expect(page.getByTestId("pf-action-menu")).toContainText("注文確定実行");
    await openActionMenu(page);
    const dlg = page.getByRole("dialog", { name: "アクション" });
    await expect(dlg.getByRole("listitem")).toHaveCount(1);
    // 追加して 2 つ (多いとき): 件数が出る
    await dlg.getByTestId("pf-action-add").click();
    await page.locator(".process-flow-modal input.form-control").first().fill("e2e-二つ目");
    await page.locator(".process-flow-modal button.btn-primary").click();
    await expect(page.locator(".process-flow-modal")).toHaveCount(0);
    await expect(page.getByTestId("pf-action-menu")).toContainText("e2e-二つ目");
    await expect(page.getByTestId("pf-action-menu")).toContainText("2");
    // 名前の変更・並べ替え
    await openActionMenu(page);
    const second = dlg.getByRole("listitem").nth(1);
    await second.getByTestId("pf-action-rename").click();
    await dlg.getByTestId("pf-action-rename-input").fill("e2e-名前を変えた");
    await dlg.getByTestId("pf-action-rename-input").press("Enter");
    await expect(dlg.getByRole("listitem").nth(1)).toContainText("e2e-名前を変えた");
    await dlg.getByRole("listitem").nth(1).getByTestId("pf-action-up").click();
    await expect(dlg.getByRole("listitem").nth(0)).toContainText("e2e-名前を変えた");
    // 名前を打って Enter を押さずに一覧の外を押しても、打った名前は失われない
    await dlg.getByRole("listitem").nth(0).getByTestId("pf-action-rename").click();
    await dlg.getByTestId("pf-action-rename-input").fill("e2e-外を押して決めた");
    await page.getByTestId("editor-header").locator(".page-breadcrumb").click({ position: { x: 2, y: 2 } });
    await expect(dlg).toHaveCount(0);
    await openActionMenu(page);
    await expect(dlg.getByRole("listitem").nth(0)).toContainText("e2e-外を押して決めた");
    // 選ぶ
    await dlg.locator(".process-flow-tab", { hasText: "注文確定実行" }).click();
    await expect(page.getByTestId("pf-action-menu")).toContainText("注文確定実行");
    // 全部消す → 0 のとき: 「アクションを追加」が直に出る
    await openActionMenu(page);
    for (let i = 0; i < 2; i++) await dlg.getByRole("listitem").first().getByRole("button", { name: /を削除$/ }).click();
    await expect(page.getByTestId("pf-action-menu")).toHaveCount(0);
    await expect(page.getByTestId("pf-action-add")).toBeVisible();
    // 取り消すと戻る (削除は Ctrl+Z で戻せる)
    await page.getByTestId("editor-header-undo").click();
    await expect(page.getByTestId("pf-action-menu")).toBeVisible();
  });

  test("表示: 閲覧中のまま全部の表示に切り替わり、並べ方と深さは引き継がれ、一時の道具は覚えない。戻っても途中が残る", async ({ page }) => {
    test.setTimeout(180000);
    await ws.gotoActive(page, "/process-flow/edit/order-confirm");
    await expect(page.locator('[data-testid="edit-mode-start"]:visible')).toBeVisible({ timeout: 20000 });
    // 閲覧中のまま (編集開始を押さない) 全部の表示が使える
    const shown: Array<[string, string]> = [
      ["outline", "pf-outline"], ["story", "process-flow-story"], ["diagram", "process-flow-diagram"], ["table", "process-flow-table"],
      ["flowchart", "fdd-svg"], ["sequence", "fdd-sequence-text"], ["decision", "fdd-decision"], ["walk", "fdd-walk"], ["eval", "fdd-eval"],
    ];
    for (const [key, testId] of shown) {
      await switchFlowView(page, key);
      await expect(page.getByTestId(testId).first(), key).toBeVisible({ timeout: 20000 });
      await expect(page.getByTestId("pf-view-menu")).toHaveAttribute("title", /いまは/);
    }
    // 机上演習の途中 (1 つ進める) → カードへ → 戻ると、途中が残る
    await switchFlowView(page, "walk");
    const before = await page.getByTestId("fdd-walk-text").textContent();
    await page.getByTestId("fdd-walk-next").click();
    const progressed = await page.getByTestId("fdd-walk-text").textContent();
    expect(progressed).not.toBe(before);
    await switchFlowView(page, "cards");
    await switchFlowView(page, "walk");
    await expect(page.getByTestId("fdd-walk-text")).toHaveText(progressed ?? "");
    // 編集中: 工程を選んで開く → ほかの表示へ切り替えて戻っても、選んだ工程と開いたカードが残る
    await page.locator('[data-testid="edit-mode-start"]:visible').click();
    await expect(page.locator('[data-testid="edit-mode-save"]:visible')).toBeVisible({ timeout: 15000 });
    await switchFlowView(page, "cards");
    const card = page.locator(".step-card:visible").first();
    // 押すと開き、Ctrl を押しながら押すと選ぶ (前から)
    await card.locator(".step-card-header").click();
    const body = card.locator(".step-card-body");
    await expect(body).toBeVisible();
    await card.locator(".step-card-header").click({ modifiers: ["Control"] });
    await expect(page.locator(".step-card.selected:visible")).toHaveCount(1);
    await switchFlowView(page, "story");
    await expect(page.getByTestId("process-flow-story")).toBeVisible();
    await switchFlowView(page, "cards");
    await expect(page.locator(".step-card.selected:visible")).toHaveCount(1);
    await expect(body).toBeVisible();
    // 深さを変える (右の詳細の頭。閲覧中は押せない)
    await page.getByRole("group", { name: "編集レベル" }).getByRole("button", { name: "詳細" }).click();
    await endEditing(page);
    // 並べ方は覚える: 表にして開き直すと表
    await switchFlowView(page, "table");
    await page.reload();
    await expect(page.getByTestId("process-flow-table")).toBeVisible({ timeout: 30000 });
    await expect(page.getByRole("group", { name: "編集レベル" }).getByRole("button", { name: "詳細" })).toHaveAttribute("aria-pressed", "true");
    // 一時の道具 (式を試す) で閉じても、次は前の並べ方 (表) で開く
    await switchFlowView(page, "eval");
    await expect(page.getByTestId("fdd-eval")).toBeVisible();
    await page.reload();
    await expect(page.getByTestId("process-flow-table")).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("pf-view-menu")).toContainText("表");
    // 後片付け: カードに戻す
    await switchFlowView(page, "cards");
  });

  test("「… その他」にキーボードだけで届き、狭い幅 (1024・768px) でも見出しから保存に届く", async ({ page }) => {
    test.setTimeout(120000);
    await ws.gotoActive(page, "/table/edit/cart");
    const more = page.getByTestId("page-more-open");
    await expect(more).toBeVisible({ timeout: 20000 });
    await more.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
    // 閲覧中は「ID を変更」は押せない (理由つき) ので、フォーカスは次の項目から
    await expect(page.getByTestId("rename-entity-open-btn-table")).toBeDisabled();
    await expect(page.getByTestId("list-context-menu-item-copy-markdown")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByTestId("copy-columns-tsv")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(more).toBeFocused();

    for (const width of [1024, 768]) {
      await page.setViewportSize({ width, height: 768 });
      await ws.gotoActive(page, "/process-flow/edit/order-confirm");
      await page.locator('[data-testid="edit-mode-start"]:visible').click();
      const save = page.locator('[data-testid="edit-mode-save"]:visible');
      await expect(save, `${width}px`).toBeInViewport({ timeout: 15000 });
      await endEditing(page);
    }
  });

  test("打ち始めても、見出しが折り返して本文が下がらない (押そうとした行がずれない) @regression", async ({ page }) => {
    test.setTimeout(120000);
    const header = page.locator("[data-testid=editor-header]:visible, .bfe-bar:visible").first();
    const cases: Array<[string, () => Promise<void>]> = [
      ["/screen/items/cart", async () => { await page.locator('input[aria-label="行1の項目名"]').fill("打った名前"); }],
      ["/view/edit/cart-summary-view", async () => { await page.locator("textarea:visible:enabled").first().fill("打った説明"); }],
      ["/business-flow/edit/order-to-shipment", async () => { await page.getByLabel("業務フロー名").fill("打った名前"); }],
    ];
    for (const width of [1280, 1366]) {
      await page.setViewportSize({ width, height: 768 });
      for (const [route, type] of cases) {
        await ws.gotoActive(page, route);
        await page.locator('[data-testid="edit-mode-start"]:visible').click();
        await expect(page.locator('[data-testid="edit-mode-save"]:visible')).toBeVisible({ timeout: 15000 });
        const before = (await header.boundingBox())!.height;
        await type();
        await expect(page.locator('[data-testid="edit-mode-save-status"]:visible')).toContainText("未反映");
        await page.waitForTimeout(600); // 「下書きは … に保存済み」まで進む
        expect((await header.boundingBox())!.height, `${width}px ${route}`).toBe(before);
        await endEditing(page);
      }
    }
  });
});
