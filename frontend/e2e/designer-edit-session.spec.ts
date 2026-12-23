/**
 * 画面デザイナー (業務部品デザイナ) edit-session E2E テスト (#689)
 *
 * #926: realWorkspace + 実 backend 経由に移植。
 *
 * 注: 旧 spec は data/screens/<id>.design.json に直接ファイル書き込みしていたが、
 * realWorkspace 経由では workspace 配下に書く。screen entity は backend から
 * harmony.json + harmony/screens/<id>.json として load される。
 *
 * シナリオ 4 (localStorage 救済) は #924 で localStorage fallback が削除されたため
 * 検証経路が変わる (backend `/legacy-rescue` 経由)。本 PR では skip。
 */

import { test, expect } from "@playwright/test";
import {
  setupTestWorkspace,
  cleanupRealWorkspaces,
  isMcpRunning,
  normalizeId,
  seedTabsForWorkspace,
  type OpenedWorkspace,
} from "./helpers/realWorkspace";
import { buildProject } from "./__fixtures__/builders";
import type { HarmonyEntities, Timestamp } from "../src/types/v3";
import { saveAndWait } from "./helpers/saveAndWait";

const SCREEN_ID = `scr-e2e-edit-session-${Date.now()}`;
const SCREEN_NORM = normalizeId(SCREEN_ID);
const FIXED_TS = "2026-05-08T00:00:00.000Z" as unknown as Timestamp;

const dummyProject = buildProject({
  name: "edit-session-test",
  entities: {
    screens: [{ id: SCREEN_ID, no: 1, name: "テスト画面", kind: "form", path: "/test", hasDesign: true, updatedAt: FIXED_TS }],
  } as HarmonyEntities,
});

const screenDesign = {
  assets: [], styles: [],
  pages: [{ frames: [{ component: { type: "wrapper" } }] }],
};

const WS_KEY = "issue-926-designer-edit-session";
let mcpAvailable = false;
let ws: OpenedWorkspace;

test.describe("画面デザイナー edit-session — シナリオ 1: 編集開始 → 保存", { tag: ["@regression"] }, () => {
  test.beforeAll(async () => {
    mcpAvailable = await isMcpRunning();
  });

  test.afterAll(async () => {
    if (mcpAvailable) await cleanupRealWorkspaces([WS_KEY]);
  });

  test.beforeEach(async () => {
    test.skip(!mcpAvailable, "backend (port 5179) が起動していません");
    ws = await setupTestWorkspace({
      key: WS_KEY,
      project: dummyProject,
      screenDesigns: [{ id: SCREEN_ID, data: screenDesign }],
    });
  });

  // #1423: canvas 中央の readonly オーバーレイは廃止。編集開始はツールバーの
  // edit-mode-start ボタンから行う。readonly でも canvas は暗転せずデザインを完全に閲覧できる。
  test("ツールバーから編集開始 → 保存 → save 後も editing 継続 → discard で readonly に戻る", async ({ page }) => {
    await ws.gotoActive(page, `/screen/design/${SCREEN_NORM}`);

    // 過去 test 残骸の draft が ResumeOrDiscardDialog として出る場合があるので dismiss
    await page.waitForTimeout(500);
    for (let _i = 0; _i < 3; _i++) {
      if (await page.locator(".edit-mode-modal-backdrop").isVisible().catch(() => false)) {
        await page.evaluate(() => (document.querySelector('[data-testid="resume-discard"]') as HTMLButtonElement | null)?.click());
        await page.locator(".edit-mode-modal-backdrop").waitFor({ state: "hidden", timeout: 5000 }).catch(() => undefined);
      } else { break; }
    }

    // 廃止された canvas オーバーレイは描画されない
    await expect(page.getByTestId("canvas-readonly-overlay")).toHaveCount(0);

    const editStartBtn = page.getByTestId("edit-mode-start");
    await expect(editStartBtn).toBeVisible({ timeout: 10000 });
    await editStartBtn.click();

    await expect(page.getByTestId("edit-mode-save")).toBeVisible({ timeout: 5000 });
    // 変更がないあいだは保存できないので、業務部品形式にしてから (原本の変更になる) 保存する
    await page.getByRole("button", { name: /空の画面から作る/ }).click();
    await expect(page.getByTestId("edit-mode-save")).toBeEnabled({ timeout: 5000 });
    await saveAndWait(page); // 保存の完了を待ってから、破棄へ進む (#1627)

    // spec §159: save 後も Active 状態が継続、複数回 save 可能 (Q2 合意)。
    // edit-mode-save / edit-mode-discard は表示され続け、edit-mode-start には戻らない。
    await expect(page.getByTestId("edit-mode-save")).toBeVisible({ timeout: 8000 });
    await expect(page.getByTestId("edit-mode-discard")).toBeVisible();

    // 明示的に「編集を終える」で editing 終了 → readonly 復帰。保存済み (変更なし) の「編集を終える」は確認なしに閲覧へ戻る (#1764)
    await page.getByTestId("edit-mode-discard").click();
    await expect(page.getByTestId("edit-mode-start")).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId("discard-confirm")).toHaveCount(0);
  });
});

test.describe("画面デザイナー edit-session — シナリオ 2: 編集中 → 破棄", { tag: ["@regression"] }, () => {
  test.beforeAll(async () => {
    mcpAvailable = await isMcpRunning();
  });

  test.beforeEach(async () => {
    test.skip(!mcpAvailable, "backend (port 5179) が起動していません");
    ws = await setupTestWorkspace({
      key: WS_KEY,
      project: dummyProject,
      screenDesigns: [{ id: SCREEN_ID, data: screenDesign }],
    });
  });

  test("編集開始 → 破棄確認 → readonly に戻る", async ({ page }) => {
    await ws.gotoActive(page, `/screen/design/${SCREEN_NORM}`);
    await page.waitForTimeout(500);
    for (let _i = 0; _i < 3; _i++) {
      if (await page.locator(".edit-mode-modal-backdrop").isVisible().catch(() => false)) {
        await page.evaluate(() => (document.querySelector('[data-testid="resume-discard"]') as HTMLButtonElement | null)?.click());
        await page.locator(".edit-mode-modal-backdrop").waitFor({ state: "hidden", timeout: 5000 }).catch(() => undefined);
      } else { break; }
    }
    const editStartBtn = page.getByTestId("edit-mode-start");
    await expect(editStartBtn).toBeVisible({ timeout: 10000 });
    await editStartBtn.click();
    await expect(page.getByTestId("edit-mode-discard")).toBeVisible({ timeout: 5000 });
    // 破棄の確認は、保存していない変更があるときに出る (#1764)。変更を 1 つ作ってから破棄する
    await page.getByRole("button", { name: /空の画面から作る/ }).click();
    await expect(page.getByTestId("edit-mode-save")).toBeEnabled({ timeout: 5000 });
    await page.getByTestId("edit-mode-discard").click();
    await expect(page.getByTestId("discard-confirm")).toBeVisible({ timeout: 3000 });
    await page.getByTestId("discard-confirm").click();
    await expect(page.getByTestId("edit-mode-start")).toBeVisible({ timeout: 8000 });
  });
});

test.describe("画面デザイナー edit-session — シナリオ 3: 再オープン → ResumeOrDiscardDialog", { tag: ["@regression"] }, () => {
  test.beforeAll(async () => {
    mcpAvailable = await isMcpRunning();
  });

  test.beforeEach(async () => {
    test.skip(!mcpAvailable, "backend (port 5179) が起動していません");
    ws = await setupTestWorkspace({
      key: WS_KEY,
      project: dummyProject,
      screenDesigns: [{ id: SCREEN_ID, data: screenDesign }],
    });
  });

  // #980-A → #991: 永続 clientId (sessionStorage) を導入したことで、hard navigation 経由でも
  // 同一 tab 内であれば clientId が維持される。結果として旧期待値「draft 残って再オープン →
  // ResumeOrDiscardDialog 表示」が新モデルでも成立する (= 同一 alice として participants に
  // 残り、filter `participants[mySessionId]` で hit する)。
  test("draft が残っている状態で再オープン → ResumeOrDiscardDialog 表示", async ({ page }) => {
    await ws.gotoActive(page, `/screen/design/${SCREEN_NORM}`);
    // 前テスト残骸の draft が ResumeOrDiscardDialog として出る場合があるので dismiss
    await page.waitForTimeout(500);
    for (let _i = 0; _i < 3; _i++) {
      if (await page.locator(".edit-mode-modal-backdrop").isVisible().catch(() => false)) {
        await page.evaluate(() => (document.querySelector('[data-testid="resume-discard"]') as HTMLButtonElement | null)?.click());
        await page.locator(".edit-mode-modal-backdrop").waitFor({ state: "hidden", timeout: 5000 }).catch(() => undefined);
      } else { break; }
    }
    const editStartBtn = page.getByTestId("edit-mode-start");
    await expect(editStartBtn).toBeVisible({ timeout: 5000 });
    await editStartBtn.click();
    await expect(page.getByTestId("edit-mode-save")).toBeVisible({ timeout: 5000 });
    // 保存していない変更を 1 つ作る。「前回の編集の続き」の確認は、保存していない変更が残っているときだけ出る
    // (ISSUE #1528: 保存したまま・変更の無いまま残っているセッションは、続きではないので出さない)
    // (この画面は、まだ業務部品形式ではないので、「空の画面から作る」が、保存していない変更になる)
    await page.getByText("空の画面から作る").click();
    await page.waitForTimeout(1200); // 変更がサーバの下書きへ届くのを待つ (デバウンス)

    // 同一 tab で navigation (sessionStorage 経由 clientId 維持、#991)
    await ws.gotoActive(page, "/screen/list");
    await ws.gotoActive(page, `/screen/design/${SCREEN_NORM}`);

    // 同一 clientId なので participants に残っている → Resume dialog 表示
    const continueBtn = page.getByTestId("resume-continue");
    await expect(continueBtn).toBeVisible({ timeout: 10000 });
    await continueBtn.click();
    await expect(page.getByTestId("edit-mode-save")).toBeVisible({ timeout: 8000 });
    await page.getByTestId("edit-mode-discard").click();
    await page.getByTestId("discard-confirm").click();
  });
});

// シナリオ 4 (旧 localStorage 救済) は #924 で localStorage fallback 自体が削除されたため
// 検証対象が存在しない。spec block ごと削除 (新経路 backend `/legacy-rescue` 検証は別 ISSUE)。

// #980-A: ResumeOrDiscardDialog filter (participants[mySessionId] のみ) が
// 画面デザイナー (resourceType: "screen-item") でも正しく動作することを multi-tab で検証する。
test.describe("画面デザイナー edit-session — multi-tab ResumeOrDiscardDialog filter (#980-A)", { tag: ["@regression"] }, () => {
  test.beforeAll(async () => {
    mcpAvailable = await isMcpRunning();
  });

  test.beforeEach(async () => {
    test.skip(!mcpAvailable, "backend (port 5179) が起動していません");
    ws = await setupTestWorkspace({
      key: WS_KEY,
      project: dummyProject,
      screenDesigns: [{ id: SCREEN_ID, data: screenDesign }],
    });
  });

  test("業務部品デザイナ: alice 編集中、bob open → ResumeOrDiscardDialog が出ない", async ({ browser }) => {
    test.setTimeout(120000);
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const pageA = await ctxA.newPage();
    const pageB = await ctxB.newPage();
    const dummyTabS = { id: `screen:${SCREEN_NORM}`, type: "screen", resourceId: SCREEN_NORM, label: "テスト画面", isDirty: false, isPinned: false };

    try {
      // alice: 画面デザイナー 編集開始
      await seedTabsForWorkspace(pageA, ws.wsId, [dummyTabS], dummyTabS.id);
      await ws.gotoActive(pageA, `/screen/design/${SCREEN_NORM}`);
      // 残骸 dialog dismiss
      await pageA.waitForTimeout(500);
      for (let _i = 0; _i < 3; _i++) {
        if (await pageA.locator(".edit-mode-modal-backdrop").isVisible().catch(() => false)) {
          await pageA.evaluate(() => (document.querySelector('[data-testid="resume-discard"]') as HTMLButtonElement | null)?.click());
          await pageA.locator(".edit-mode-modal-backdrop").waitFor({ state: "hidden", timeout: 5000 }).catch(() => undefined);
        } else { break; }
      }
      const editStartBtn = pageA.getByTestId("edit-mode-start");
      await expect(editStartBtn).toBeVisible({ timeout: 10000 });
      await editStartBtn.click();
      await expect(pageA.getByTestId("edit-mode-save")).toBeVisible({ timeout: 5000 });

      // bob: 同 resource を開く → 5s 待っても ResumeOrDiscardDialog が出ないことを確認
      await seedTabsForWorkspace(pageB, ws.wsId, [dummyTabS], dummyTabS.id);
      await ws.gotoActive(pageB, `/screen/design/${SCREEN_NORM}`);
      await pageB.waitForTimeout(5000);
      await expect(pageB.locator('.edit-mode-modal-backdrop')).not.toBeVisible();
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});
