/**
 * 編集の出入りを軽くする・保存していない変更を失わない (#1764) の E2E。ブラウザでしか確かめられない所だけ。
 * (判断そのものは、ブラウザなしの試験: frontend `ScreenItemsView.entryExit.test.tsx`・`editSessionHints.leftover.test.ts`・
 *  `useResourceEditor.saveSnapshot.test.ts`・`endEditing.test.ts`、backend `editSessionOwnRound.test.ts`)
 *
 * 1. 1 人・1 つのタブ (テーブル・画面デザイン):
 *    保存 → 「編集を終える」で確認なし (知らせが出る) → 開き直す → 保存で上書き確認なし。タブを閉じて開き直しても同じ。
 *    保存していない変更の破棄は確認が出る。保存していない変更を残して開き直すと、窓でなく帯で出る
 * 2. 保存の応答を遅らせ、その間に打った変更が残り、「編集を終える」で確認が出る (画面デザイン)
 * 3. 同じブラウザの 2 つのタブ (画面・テーブル・処理フロー・汎用定義): 後から保存する側に上書き確認。キャンセルで変更が残る
 * 4. 別のブラウザの 2 人 (同じ 4 種): 相手が保存して編集を終えたあとでも、後から保存する側に上書き確認。
 *    見ているだけの人が開き直しても、編集中の人の変更は残る
 * 5. 画面デザインと項目定義: 片方の「編集を終える」で、もう片方の保存していない変更が消えない
 * 6. 処理フロー: 編集中のまま、タブを閉じずにほかのタブへ移って戻っても、右の欄で打った変更が黙って消えない
 */
import { test, expect, type Page, type Browser } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";
import { saveAndWait } from "./helpers/saveAndWait";
import { attachAsViewer } from "./helpers/editSessionDropdown";

test.describe.configure({ mode: "serial" });

const KEY = `edit-entry-exit-${Date.now()}`;
let ws: OpenedWorkspace;

interface Kind {
  label: string;
  route: string;
  /** 保存していない変更を 1 つ作る (n で中身を変える) */
  change: (page: Page, n: number) => Promise<void>;
  /** 変更が画面に残っているか */
  hasChange: (page: Page, n: number) => Promise<void>;
}

const KINDS: Record<"table" | "screen" | "processFlow" | "generic", Kind> = {
  table: {
    label: "テーブル",
    route: "/table/edit/cart-item",
    change: async (page) => { await page.getByRole("button", { name: /カラム追加/ }).click(); },
    hasChange: async (page) => { await expect(page.getByTestId("edit-mode-discard")).toContainText("破棄"); },
  },
  screen: {
    label: "画面",
    route: "/screen/design/product-search",
    change: async (page, n) => {
      const input = page.getByTestId("screen-refresh-interval");
      await input.fill(String(30 + n));
      await input.press("Enter");
    },
    hasChange: async (page, n) => { await expect(page.getByTestId("screen-refresh-interval")).toHaveValue(String(30 + n)); },
  },
  processFlow: {
    label: "処理フロー",
    route: "/process-flow/edit/cart-add",
    change: async (page, n) => {
      await page.locator(".process-flow-tab-add").click();
      await page.locator(".process-flow-modal input.form-control").first().fill(`e2e-action-${n}`);
      await page.locator(".process-flow-modal button.btn-primary").click();
      await expect(page.locator(".process-flow-modal")).toHaveCount(0);
    },
    hasChange: async (page, n) => { await expect(page.locator(".process-flow-tab", { hasText: `e2e-action-${n}` })).toHaveCount(1); },
  },
  generic: {
    label: "汎用定義",
    route: "/generic-definition/data-contract/OrderForm",
    change: async (page, n) => { await page.locator("textarea").first().fill(`e2e の変更 ${n}`); },
    hasChange: async (page, n) => { await expect(page.locator("textarea").first()).toHaveValue(`e2e の変更 ${n}`); },
  },
};

async function open(page: Page, kind: Kind) {
  await ws.gotoActive(page, kind.route);
  await expect(page.getByTestId("edit-mode-start")).toBeVisible({ timeout: 15000 });
}

async function startEditing(page: Page) {
  await page.getByTestId("edit-mode-start").click();
  await expect(page.getByTestId("edit-mode-save")).toBeVisible({ timeout: 10000 });
}

/** 保存を押して、上書き確認が出ないで保存が終わる */
async function saveWithoutConflict(page: Page, kind: Kind) {
  if (kind === KINDS.generic) {
    await page.getByTestId("edit-mode-save").click();
    await expect(page.getByText("保存しました").first()).toBeVisible({ timeout: 10000 });
  } else {
    await saveAndWait(page);
  }
  await expect(page.getByTestId("overwrite-confirm-btn")).toHaveCount(0);
}

/** 「編集を終える」: 確認なしに閲覧へ戻り、知らせが出る */
async function endWithoutConfirm(page: Page) {
  await expect(page.getByTestId("edit-mode-discard")).toContainText("編集を終える");
  await page.getByTestId("edit-mode-discard").click();
  await expect(page.getByTestId("edit-mode-start")).toBeVisible({ timeout: 10000 });
  await expect(page.getByTestId("discard-confirm")).toHaveCount(0);
  await expect(page.getByText("閲覧に戻りました").first()).toBeVisible({ timeout: 5000 });
}

/** 開いたあとに、続きの帯・窓が出ない */
async function expectNoLeftoverPrompt(page: Page) {
  await page.waitForTimeout(1500); // 続きの判断 (一覧の問い合わせ) が終わるのを待つ
  await expect(page.getByTestId("resume-banner")).toHaveCount(0);
  await expect(page.locator(".edit-mode-modal-backdrop")).toHaveCount(0);
}

async function closeActiveTab(page: Page) {
  await page.locator(".tabbar-tab.active .tabbar-tab-close").click({ force: true });
  await page.waitForTimeout(300);
}

test.describe("編集の出入り (#1764)", { tag: ["@regression"] }, () => {
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.afterEach(async () => { await ws?.resetRuntimeState(); });

  for (const kind of [KINDS.table, KINDS.screen]) {
    test(`${kind.label}: 保存 → 編集を終える (確認なし) → 開き直して保存 (上書き確認なし)。閉じて開き直しても同じ。破棄は確認、残した変更は帯 (1・2・3・4)`, async ({ page }) => {
      test.setTimeout(120_000);
      // 1) 保存 → 「編集を終える」は確認なし
      await open(page, kind);
      await startEditing(page);
      await kind.change(page, 1);
      await saveWithoutConflict(page, kind);
      await endWithoutConfirm(page);

      // 3) 終えたあと開き直して、編集 → 保存: 上書き確認 (相手は自分の前の回) が出ない
      await open(page, kind);
      await expectNoLeftoverPrompt(page);
      await startEditing(page);
      await kind.change(page, 2);
      await saveWithoutConflict(page, kind);

      // 3) 編集を終えずにタブを閉じて開き直す: 続きは出ず、保存しても上書き確認が出ない
      await closeActiveTab(page);
      await open(page, kind);
      await expectNoLeftoverPrompt(page);
      await startEditing(page);
      await kind.change(page, 3);
      await saveWithoutConflict(page, kind);

      // 4) 保存していない変更の破棄は、今までどおり確認が出る (キャンセルで残る)
      await kind.change(page, 4);
      await page.getByTestId("edit-mode-discard").click();
      await expect(page.getByTestId("discard-confirm")).toBeVisible({ timeout: 5000 });
      await page.getByTestId("discard-cancel").click();
      await kind.hasChange(page, 4);

      // 2) 保存していない変更を残して開き直す: 窓でなく帯で出る。「続ける」で変更が戻る
      await page.waitForTimeout(800); // 下書きがサーバへ届くのを待つ
      await ws.gotoActive(page, "/");
      await open(page, kind);
      await expect(page.getByTestId("resume-banner")).toBeVisible({ timeout: 10000 });
      await expect(page.getByTestId("resume-banner-count")).toContainText("保存していない変更が");
      await expect(page.locator(".edit-mode-modal-backdrop")).toHaveCount(0);
      await page.getByTestId("resume-continue").click();
      await expect(page.getByTestId("edit-mode-save")).toBeVisible({ timeout: 10000 });
      await kind.hasChange(page, 4);
      // 片づけ: 破棄 (確認つき)
      await page.getByTestId("edit-mode-discard").click();
      await page.getByTestId("discard-confirm").click();
      await expect(page.getByTestId("edit-mode-start")).toBeVisible({ timeout: 10000 });
    });
  }

  test("保存の応答を遅らせ、その間に打った変更は残り、「編集を終える」で確認が出る (5)", async ({ page }) => {
    test.setTimeout(90_000);
    const saveIds = new Set<string>();
    await page.routeWebSocket(/.*/, (route) => {
      const server = route.connectToServer();
      route.onMessage((m) => {
        try {
          const msg = JSON.parse(String(m)) as { type?: string; id?: string; method?: string };
          if (msg.type === "request" && msg.method === "editSession.save" && msg.id) saveIds.add(msg.id);
        } catch { /* JSON でない */ }
        server.send(m);
      });
      server.onMessage((m) => {
        let delay = 0;
        try {
          const msg = JSON.parse(String(m)) as { type?: string; id?: string };
          if (msg.type === "response" && msg.id && saveIds.has(msg.id)) delay = 2500;
        } catch { /* JSON でない */ }
        if (delay) setTimeout(() => route.send(m), delay); else route.send(m);
      });
    });
    // テーブルなどは、保存の最中は編集画面を「読み込み中」にする (打てない)。打てる画面デザインで確かめる
    const kind = KINDS.screen;
    await open(page, kind);
    await startEditing(page);
    await kind.change(page, 41);
    await page.getByTestId("edit-mode-save").click();
    // 保存の応答を待っている間に、もう 1 つ変える
    await kind.change(page, 42);
    await expect(page.getByText("保存しました").first()).toBeVisible({ timeout: 10000 });
    // 保存済みと扱わない: 打った値が残り、「破棄」のまま、状態の文は「原本に未反映」
    await kind.hasChange(page, 42);
    await expect(page.getByTestId("edit-mode-discard")).toContainText("破棄");
    await expect(page.getByTestId("edit-mode-save-status")).toContainText("原本に未反映");
    await page.getByTestId("edit-mode-discard").click();
    await expect(page.getByTestId("discard-confirm")).toBeVisible({ timeout: 5000 });
    await page.getByTestId("discard-cancel").click();
    await kind.hasChange(page, 42);
    // 残した変更を保存して片づける
    await saveWithoutConflict(page, kind);
    await endWithoutConfirm(page);
  });

  for (const key of ["screen", "table", "processFlow", "generic"] as const) {
    test(`同じブラウザの 2 つのタブ (${KINDS[key].label}): 後から保存する側に上書き確認。キャンセルで変更が残る (7)`, async ({ page }) => {
      test.setTimeout(120_000);
      const kind = KINDS[key];
      const tabA = page;
      const tabB = await page.context().newPage();
      try {
        await open(tabA, kind);
        await open(tabB, kind);
        await startEditing(tabA);
        await startEditing(tabB);
        await kind.change(tabA, 11);
        await kind.change(tabB, 12);
        await tabA.waitForTimeout(600);
        await saveWithoutConflict(tabA, kind);
        await tabB.getByTestId("edit-mode-save").click();
        await expect(tabB.getByTestId("overwrite-confirm-btn")).toBeVisible({ timeout: 10000 });
        await tabB.getByTestId("save-conflict-cancel").click();
        await kind.hasChange(tabB, 12);
        await expect(tabB.getByTestId("edit-mode-save")).toBeVisible();
      } finally {
        await tabB.close();
      }
    });
  }

  for (const key of ["screen", "table", "processFlow", "generic"] as const) {
    test(`別のブラウザの 2 人 (${KINDS[key].label}): 相手が保存して編集を終えたあとでも、後から保存する側に上書き確認 (8・コメント 12/24)`, async ({ browser }) => {
      test.setTimeout(120_000);
      const kind = KINDS[key];
      const { a, b, close } = await twoPeople(browser);
      try {
        await open(a, kind);
        await open(b, kind);
        await startEditing(a);
        await startEditing(b);
        await kind.change(a, 21);
        await kind.change(b, 22);
        await a.waitForTimeout(600);
        await saveWithoutConflict(a, kind);
        // A は編集を終える (保存済みなので確認なし)。処理フロー・汎用定義は、今の確認を残す
        await a.getByTestId("edit-mode-discard").click();
        if (key === "processFlow" || key === "generic") {
          await expect(a.getByTestId("discard-confirm")).toBeVisible({ timeout: 5000 });
          await a.getByTestId("discard-confirm").click();
        }
        await expect(a.getByTestId("edit-mode-start")).toBeVisible({ timeout: 10000 });
        // B の保存: A が開いたあと (B が開いたあと) に保存しているので、上書き確認。キャンセルで変更が残る
        await b.getByTestId("edit-mode-save").click();
        await expect(b.getByTestId("overwrite-confirm-btn")).toBeVisible({ timeout: 10000 });
        await b.getByTestId("save-conflict-cancel").click();
        await kind.hasChange(b, 22);
      } finally {
        await close();
      }
    });
  }

  test("見ているだけの人が開き直しても、編集中の人の変更は残る (コメント: 見ているだけの人の操作)", async ({ browser }) => {
    test.setTimeout(120_000);
    const kind = KINDS.table;
    const { a, b, close } = await twoPeople(browser);
    try {
      await open(a, kind);
      await startEditing(a);
      await kind.change(a, 61);
      await a.waitForTimeout(800);
      await open(b, kind);
      // B: A の編集セッションに、見ているだけで入る (編集セッションの一覧から)
      await attachAsViewer(b);
      // B が開き直す・閲覧に戻る (別の画面へ行って戻る): 続きも出ず、A の編集を閉じない
      await b.reload();
      await expectNoLeftoverPrompt(b);
      await ws.gotoActive(b, "/");
      await open(b, kind);
      await expectNoLeftoverPrompt(b);
      // A の変更は残り、保存できる
      await kind.hasChange(a, 61);
      await saveWithoutConflict(a, kind);
    } finally {
      await close();
    }
  });

  test("処理フロー: 編集中のまま、タブを閉じずにほかのタブへ移って戻っても、右の欄で打った変更は黙って消えない (続きは窓で聞く。#1764 の条件)", async ({ page }) => {
    test.setTimeout(90_000);
    await open(page, KINDS.processFlow);
    await startEditing(page);
    // 右の欄 (入出力) の変更は、保存の直前までサーバの下書きへ送られない
    const inputs = page.getByPlaceholder(/ユーザID、パスワード/).first();
    await expect(inputs).toBeVisible({ timeout: 10000 });
    await inputs.fill("右の欄で打った項目");
    await page.waitForTimeout(300);
    const flowPath = await page.evaluate(() => location.pathname);
    const root = flowPath.replace(/\/process-flow\/edit\/.*$/, "");
    // アプリの中で、ほかのタブ (ダッシュボード) へ移り、戻る (タブは閉じない・読み込み直さない)
    await page.evaluate((p) => { window.history.pushState({}, "", p); window.dispatchEvent(new PopStateEvent("popstate")); }, `${root}/`);
    await page.waitForTimeout(800);
    await page.evaluate((p) => { window.history.pushState({}, "", p); window.dispatchEvent(new PopStateEvent("popstate")); }, flowPath);
    await expect(page.locator(".process-flow-page")).toBeVisible({ timeout: 15000 });
    // 編集画面が開き直された (閲覧中) なら、続きを黙って片づけず、窓で聞く
    if (await page.getByTestId("edit-mode-start").isVisible({ timeout: 3000 }).catch(() => false)) {
      await expect(page.getByTestId("resume-continue")).toBeVisible({ timeout: 10000 });
      await page.getByTestId("resume-continue").click();
      await expect(page.getByTestId("edit-mode-save")).toBeVisible({ timeout: 10000 });
    }
    await expect(page.getByPlaceholder(/ユーザID、パスワード/).first()).toHaveValue(/右の欄で打った項目/);
    // 片づけ
    await page.getByTestId("edit-mode-discard").click();
    await page.getByTestId("discard-confirm").click();
  });

  test("画面デザインと項目定義: 片方の「編集を終える」で、もう片方の保存していない変更が消えない (コメント: デザインと項目定義)", async ({ page }) => {
    test.setTimeout(120_000);
    // 項目定義で、保存していない変更を作る
    await ws.gotoActive(page, "/screen/items/product-search");
    await expect(page.getByTestId("edit-mode-start")).toBeVisible({ timeout: 15000 });
    await startEditing(page);
    const label = page.locator('input[aria-label="行1のラベル"]');
    await label.fill("項目定義の保存していない変更");
    await label.blur();
    await page.waitForTimeout(800);
    // 同じ画面のデザインで、編集を始めて、保存せずに終える (変更なし: 確認なし)
    await open(page, KINDS.screen);
    await expectNoLeftoverPrompt(page);
    await startEditing(page);
    await endWithoutConfirm(page);
    // 項目定義に戻ると、保存していない変更が続きとして残っている
    await ws.gotoActive(page, "/screen/items/product-search");
    await expect(page.getByTestId("resume-banner")).toBeVisible({ timeout: 10000 });
    await page.getByTestId("resume-continue").click();
    await expect(page.getByTestId("edit-mode-save")).toBeVisible({ timeout: 10000 });
    await expect(page.locator('input[aria-label="行1のラベル"]')).toHaveValue("項目定義の保存していない変更");
    await page.getByTestId("edit-mode-discard").click();
    await page.getByTestId("discard-confirm").click();
  });
});

/** 別のブラウザの 2 人 (localStorage も sessionStorage も別) */
async function twoPeople(browser: Browser): Promise<{ a: Page; b: Page; close: () => Promise<void> }> {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  return { a, b, close: async () => { await ctxA.close(); await ctxB.close(); } };
}
