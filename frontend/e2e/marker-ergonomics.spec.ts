/**
 * StepCard から直接 marker 起票 + Dashboard marker summary の E2E (#261)
 *
 * #926: realWorkspace + 実 backend 経由に移植。
 */
import { test, expect, type Page } from "@playwright/test";
import {
  setupTestWorkspace,
  cleanupRealWorkspaces,
  isMcpRunning,
  normalizeId,
  type OpenedWorkspace,
} from "./helpers/realWorkspace";
import { buildProject, buildProcessFlow } from "./__fixtures__/builders";
import type { HarmonyEntities, Timestamp } from "../src/types/v3";

const FIXED_TS = "2026-05-08T00:00:00.000Z" as unknown as Timestamp;
const groupId = "ag-erg";
const baseActions = [{
  id: "act-1", name: "ボタン", trigger: "click", maturity: "draft",
  responses: [{ id: "201-ok", status: 201 }],
  steps: [
    { id: "s1", type: "validation", description: "チェック", conditions: "", maturity: "draft" },
    { id: "s2", type: "dbAccess", description: "検索", tableName: "x", operation: "SELECT", maturity: "draft" },
  ],
}] as ReturnType<typeof buildProcessFlow>["actions"];
const baseMarkers = [
  { id: "m1", kind: "todo", body: "A", author: "human", createdAt: "2026-04-20T00:00:00Z" },
  { id: "m2", kind: "question", body: "B", author: "human", createdAt: "2026-04-20T00:00:00Z" },
];
const dummyGroupBody = buildProcessFlow({
  id: groupId,
  name: "erg test",
  flowType: "screen",
  mode: "upstream",
  actions: baseActions,
  authoring: { markers: baseMarkers },
});
const dummyGroupResolvedBody = buildProcessFlow({
  id: groupId,
  name: "erg test",
  flowType: "screen",
  mode: "upstream",
  actions: baseActions,
  authoring: {
    markers: baseMarkers.map((m) => ({ ...m, resolvedAt: "2026-04-20T01:00:00Z" })),
  },
});

const dummyProject = buildProject({
  name: "erg",
  entities: {
    processFlows: [{ id: groupId, no: 1, name: "erg test", flowType: "screen", actionCount: 1, maturity: "draft", updatedAt: FIXED_TS }],
  } as HarmonyEntities,
});

const WS_KEY = "issue-926-marker-ergonomics";
const WS_KEY_RESOLVED = "issue-926-marker-ergonomics-resolved";
let mcpAvailable = false;
let ws: OpenedWorkspace;
let wsResolved: OpenedWorkspace;

async function setupEditor(page: Page) {
  await ws.gotoActive(page, `/process-flow/edit/${normalizeId(groupId)}`);
  await expect(page.locator(".step-editor, .process-flow-content").first()).toBeVisible({ timeout: 10000 });
  // ResumeOrDiscardDialog 遅延表示への retry-loop (#683 edit-session-draft 残骸対応)
  await page.waitForTimeout(500);
  for (let _i = 0; _i < 3; _i++) {
    if (await page.locator(".edit-mode-modal-backdrop").isVisible().catch(() => false)) {
      await page.evaluate(() => (document.querySelector('[data-testid="resume-discard"]') as HTMLButtonElement | null)?.click());
      await page.locator(".edit-mode-modal-backdrop").waitFor({ state: "hidden", timeout: 5000 }).catch(() => undefined);
    } else {
      break;
    }
  }
  await page.getByTestId("edit-mode-start").click();
  await expect(page.getByTestId("edit-mode-save")).toBeVisible();
}
/** folded: マーカーが 0 件なら、パネルは 1 行にたたまれる (#1763)。たたまれた 1 行が出るのを待つ */
async function setupDashboard(page: Page, fixture: OpenedWorkspace, folded = false) {
  await page.addInitScript(() => {
    const tabs = [{ id: "dashboard", type: "dashboard", pinned: true }];
    localStorage.setItem("harmony-open-tabs", JSON.stringify(tabs));
    localStorage.setItem("harmony-active-tab", "dashboard");
  });
  await fixture.gotoActive(page, "/");
  await expect(folded ? page.getByTestId("panel-collapsed-markers-summary") : page.locator(".markers-summary-panel").first()).toBeVisible({ timeout: 10000 });
}

test.describe("marker-ergonomics (#261)", { tag: ["@regression"] }, () => {
  test.beforeAll(async () => {
    mcpAvailable = await isMcpRunning();
    if (!mcpAvailable) return;
    ws = await setupTestWorkspace({
      key: WS_KEY,
      project: dummyProject,
      processFlows: [dummyGroupBody],
    });
    wsResolved = await setupTestWorkspace({
      key: WS_KEY_RESOLVED,
      project: dummyProject,
      processFlows: [dummyGroupResolvedBody],
    });
  });

  test.afterAll(async () => {
    if (mcpAvailable) await cleanupRealWorkspaces([WS_KEY, WS_KEY_RESOLVED]);
  });

  test.beforeEach(async () => {
    test.skip(!mcpAvailable, "backend (port 5179) が起動していません");
  });

  test.describe("StepCard から marker 起票", () => {
    test("コンテキストメニューから AI に指摘 → marker 追加", async ({ page }) => {
      await setupEditor(page);
      await page.evaluate(() => {
        const card = document.querySelectorAll(".step-card")[0];
        const btns = Array.from(card.querySelectorAll(".step-card-menu-btn"));
        const dots = btns.find(b => b.querySelector(".bi-three-dots"));
        dots?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      });
      await page.waitForTimeout(200);
      await page.evaluate(() => {
        const items = Array.from(document.querySelectorAll(".step-context-menu-item"));
        const ask = items.find(i => i.textContent?.includes("AI に指摘"));
        ask?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      });
      // 「AI に指摘」は、複数行で書けるダイアログ (以前は window.prompt)
      await page.getByTestId("step-marker-body").fill("並行制御のため affectedRowsCheck 追加して");
      await page.getByTestId("step-marker-body").press("Enter");
      await page.waitForTimeout(300);
      await page.locator(".marker-panel .catalog-panel-toggle").click();
      await expect(page.locator(".marker-panel .marker-row")).toHaveCount(3);
      const stepRef = page.locator(".marker-panel .marker-step-ref").filter({ hasText: "工程「チェック」" });
      await expect(stepRef).toBeVisible();
    });
  });

  test.describe("Dashboard marker summary", () => {
    test("未解決 2 件 + kind 別内訳表示", async ({ page }) => {
      await setupDashboard(page, ws);
      const panel = page.locator(".markers-summary-panel");
      await expect(panel).toContainText("2");
      await expect(panel).toContainText("TODO");
      await expect(panel).toContainText("質問");
      await expect(panel).toContainText("erg test");
    });

    test("最新マーカーリストに body preview が表示される", async ({ page }) => {
      await setupDashboard(page, ws);
      const recent = page.locator(".markers-summary-panel .markers-recent-list");
      await expect(recent).toBeVisible();
      await expect(recent.locator(".markers-recent-item")).toHaveCount(2);
      await expect(recent).toContainText("A");
      await expect(recent).toContainText("B");
      await expect(recent).toContainText("erg test");
    });

    test("最新マーカーアイテムクリックで ProcessFlowEditor へ遷移", async ({ page }) => {
      await setupDashboard(page, ws);
      const firstRecent = page.locator(".markers-summary-panel .markers-recent-list .markers-recent-btn").first();
      await firstRecent.click();
      await expect(page).toHaveURL(/\/w\/[^/]+\/process-flow\/edit\//);
    });

    test("marker 0 件の AG は表示なし、未解決 0 件メッセージ表示", async ({ page }) => {
      await setupDashboard(page, wsResolved, true);
      const line = page.getByTestId("panel-collapsed-markers-summary");
      await expect(line).toContainText("未解決のマーカーは、ありません");
      // 押すと広がり、中の文も 0 件と出る
      await line.click();
      await expect(page.locator(".markers-summary-panel")).toBeVisible();
      await expect(page.locator(".markers-summary-panel")).toContainText("未解決のマーカーはありません");
    });
  });
});
