/**
 * 流し (SSE) で画面を描き直す (#1635 の 2 段目) の E2E。
 *
 * - 処理フロー: アクションの「HTTP 契約」の応答で「流し (SSE) を中継する」を入れ、上流・行ごとの関数・出来事を書いて保存すると、
 *   応答に stream と contentType text/event-stream が載る
 * - 画面デザイナ: 「画面の設定」の「サーバの流し (SSE) で描き直す」で、流しの応答を持つ処理フローとアクションを選び、
 *   出来事ごとの置き換えを書いて保存すると、画面の原本に stream が載る。外すと消える
 */
import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

test.describe.configure({ mode: "serial" });

const KEY = `screen-stream-${Date.now()}`;
let ws: OpenedWorkspace;
const file = (dir: string, id: string) => path.join(ws.workspacePath, "harmony", dir, `${id}.json`);
const readJson = async <T>(dir: string, id: string): Promise<T> => JSON.parse(await fs.readFile(file(dir, id), "utf-8")) as T;
type Flow = { actions: Array<{ responses?: Array<{ id: string; contentType?: string; stream?: { relay: { systemRef: string; path: string }; lineFilter?: { module: string; export?: string }; events?: string[] } }> }> };
type Screen = { stream?: { processFlowId: string; actionId: string; on: Array<{ event: string; set?: Array<{ target: string; from: string }>; reload?: boolean }> } };

async function dismissResume(page: Page) {
  await page.waitForTimeout(500);
  for (let i = 0; i < 3; i++) {
    if (await page.locator(".edit-mode-modal-backdrop").isVisible().catch(() => false)) {
      await page.evaluate(() => (document.querySelector('[data-testid="resume-discard"]') as HTMLButtonElement | null)?.click());
      await page.locator(".edit-mode-modal-backdrop").waitFor({ state: "hidden", timeout: 5000 }).catch(() => undefined);
    } else break;
  }
}
async function startEditing(page: Page) {
  await page.getByTestId("edit-mode-start").click();
  await expect(page.getByTestId("edit-mode-save")).toBeVisible({ timeout: 10000 });
}
/** 編集を終える。confirms: 処理フローは、保存済みでも確認の窓が出る。画面デザイナは、保存済みなら確認なしに閲覧へ戻る (#1764) */
async function endEditing(page: Page, { confirms }: { confirms: boolean }) {
  await page.getByTestId("edit-mode-discard").click();
  if (confirms) await page.getByTestId("discard-confirm").click();
  else await expect(page.getByTestId("discard-confirm")).toHaveCount(0);
  await expect(page.getByTestId("edit-mode-start")).toBeVisible({ timeout: 10000 });
}

test.describe("流し (SSE) で画面を描き直す (#1635 の 2 段目)", () => {
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.afterEach(async () => { await ws?.resetRuntimeState(); });

  test("処理フローの応答で「流し (SSE) を中継する」を書いて保存できる @regression", async ({ page }) => {
    const before = await readJson<Flow>("process-flows", "cart-add");
    const idx = before.actions[0].responses?.length ?? 0;
    await ws.gotoActive(page, "/process-flow/edit/cart-add");
    await expect(page.locator(".step-editor, .process-flow-content").first()).toBeVisible({ timeout: 15000 });
    await dismissResume(page);
    await startEditing(page);
    const panel = page.locator(".action-http-contract-panel");
    if (!(await panel.getByRole("button", { name: /追加/ }).isVisible())) await page.getByRole("button", { name: /HTTP 契約/ }).click();
    await panel.getByRole("button", { name: /追加/ }).click();
    await page.getByTestId(`response-stream-toggle-${idx}`).check();
    await page.getByTestId(`response-stream-system-${idx}`).fill("runner");
    await page.getByTestId(`response-stream-path-${idx}`).fill("/rpc/sessions.read");
    await page.getByTestId(`response-stream-filter-module-${idx}`).fill("server/src/stream/redact.ts");
    await page.getByTestId(`response-stream-filter-export-${idx}`).fill("redactSecrets");
    await page.getByTestId(`response-stream-events-${idx}`).fill("screen, run, bye");
    await page.getByTestId(`response-stream-events-${idx}`).blur();
    // 上流の問い合わせ (#1673)
    await page.getByTestId(`response-stream-query-${idx}-add`).click();
    await page.getByTestId(`response-stream-query-${idx}-key-0`).fill("lines");
    await page.getByTestId(`response-stream-query-${idx}-value-0`).fill("300");
    await page.getByTestId(`response-stream-query-${idx}-value-0`).blur();
    // 定期的に読む出来事の源 (#1673)
    await page.getByTestId(`response-stream-source-add-${idx}`).click();
    await page.getByTestId(`response-stream-source-event-0-${idx}`).pressSequentially("run"); // 1 文字ずつ打つ (打っている間に欄が作り直されないこと)
    await page.getByTestId(`response-stream-source-table-0-${idx}`).pressSequentially("orders");
    await page.getByTestId(`response-stream-source-watch-0-${idx}`).fill("status");
    await page.getByTestId(`response-stream-source-watch-0-${idx}`).blur();
    await expect(page.getByTestId(`response-stream-problems-${idx}`)).toHaveCount(0);
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => (await readJson<Flow>("process-flows", "cart-add")).actions[0].responses?.[idx], { timeout: 10000 }).toMatchObject({
      contentType: "text/event-stream",
      stream: { relay: { systemRef: "runner", path: "/rpc/sessions.read", query: { lines: "300" } }, lineFilter: { module: "server/src/stream/redact.ts", export: "redactSecrets" }, events: ["screen", "run", "bye"],
        sources: [{ event: "run", tableId: "orders", watchColumns: ["status"], intervalSeconds: 1 }] },
    });
    await endEditing(page, { confirms: true });
  });

  test("画面デザイナの「画面の設定」で流しを書いて保存でき、外すと消える @regression", async ({ page }) => {
    await ws.gotoActive(page, "/screen/design/product-search");
    await expect(page.getByTestId("screen-layout-designer")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("screen-stream-toggle")).toBeDisabled(); // 閲覧中は入れられない
    await startEditing(page);
    await page.getByTestId("screen-stream-toggle").check();
    const editor = page.getByTestId("screen-stream-editor");
    await expect(editor).toBeVisible();
    // 流しの応答を持つ処理フローだけが選べる (前の試験で cart-add に足した)
    await expect(page.getByTestId("screen-stream-flow").locator("option[value='cart-add']")).toHaveCount(1);
    await page.getByTestId("screen-stream-flow").selectOption("cart-add");
    await page.getByTestId("screen-stream-action").selectOption("act-001");
    await expect(editor).toContainText("このアクションが流す出来事: screen、run、bye");
    await page.getByTestId("screen-stream-event-0").fill("run");
    await page.getByTestId("screen-stream-event-0").blur();
    await page.getByTestId("screen-stream-add-set-0").click();
    const target = page.getByTestId("screen-stream-target-0-0");
    const firstItem = await target.locator("option").nth(1).getAttribute("value");
    await target.selectOption(firstItem!);
    await page.getByTestId("screen-stream-from-0-0").fill("$.payload.status");
    await page.getByTestId("screen-stream-from-0-0").blur();
    await page.getByTestId("screen-stream-add-on").click();
    await page.getByTestId("screen-stream-event-1").fill("bye");
    await page.getByTestId("screen-stream-event-1").blur();
    await page.getByTestId("screen-stream-reload-1").check();
    // つなぐ道の問い合わせと、つながりの様子を渡す先 (#1673)
    await page.getByTestId("screen-stream-query-add").click();
    await page.getByTestId("screen-stream-query-key-0").fill("ansi");
    await page.getByTestId("screen-stream-query-value-0").fill("1");
    await page.getByTestId("screen-stream-query-value-0").blur();
    await page.getByTestId("screen-stream-live-target").selectOption(firstItem!);
    // 読み直しの間隔が無いので、知らせが出る (保存は妨げない)
    await expect(page.getByTestId("screen-stream-problems")).toContainText("refreshIntervalSeconds");
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => (await readJson<Screen>("screens", "product-search")).stream, { timeout: 10000 }).toEqual({
      processFlowId: "cart-add", actionId: "act-001", query: { ansi: "1" }, liveTarget: firstItem,
      on: [{ event: "run", set: [{ target: firstItem, from: "$.payload.status" }] }, { event: "bye", reload: true }],
    });

    // 外して保存すると消える
    await page.getByTestId("screen-stream-toggle").uncheck();
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => "stream" in (await readJson<Screen>("screens", "product-search")), { timeout: 10000 }).toBe(false);
    await endEditing(page, { confirms: false });
  });
});
