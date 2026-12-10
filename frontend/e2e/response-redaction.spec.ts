/**
 * 外部システムの応答の伏せ字 (#1653) の E2E。
 *
 * 処理フローの「外部システム」の工程で「応答の秘密らしい行を伏せる」を入れ、自分の型・見る欄を書いて保存すると、
 * 工程に responseRedaction が載る。読めない型はその場で知らせる。外して保存すると消える。
 * アクションの応答の流しで「上流の行の秘密らしい行を伏せる」を入れて保存すると、stream.relay.redaction が載る (harbor のコンソールの流しの形)。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

test.describe.configure({ mode: "serial" });

const KEY = `response-redaction-${Date.now()}`;
let ws: OpenedWorkspace;
type Step = { id: string; kind: string; responseRedaction?: unknown };
type Flow = { actions: Array<{ id: string; steps: Step[] }> };
const readStep = async (): Promise<Step | undefined> => {
  const f = JSON.parse(await fs.readFile(path.join(ws.workspacePath, "harmony", "process-flows", "shipment-dispatch.json"), "utf-8")) as Flow;
  return f.actions[0].steps.find((s) => s.id === "step-05");
};

async function dismissResume(page: Page) {
  await page.waitForTimeout(500);
  for (let i = 0; i < 3; i++) {
    if (await page.locator(".edit-mode-modal-backdrop").isVisible().catch(() => false)) {
      await page.evaluate(() => (document.querySelector('[data-testid="resume-discard"]') as HTMLButtonElement | null)?.click());
      await page.locator(".edit-mode-modal-backdrop").waitFor({ state: "hidden", timeout: 5000 }).catch(() => undefined);
    } else break;
  }
}
async function openStep(page: Page) {
  await ws.gotoActive(page, "/process-flow/edit/shipment-dispatch");
  await expect(page.locator(".step-editor, .process-flow-content").first()).toBeVisible({ timeout: 15000 });
  await dismissResume(page);
  await page.getByTestId("edit-mode-start").click();
  await expect(page.getByTestId("edit-mode-save")).toBeVisible({ timeout: 10000 });
  const card = page.locator('[data-step-id="step-05"]');
  await card.locator(".step-card-header").first().click();
  await expect(card.getByTestId("response-redaction-on")).toBeVisible();
  return card;
}
async function endEditing(page: Page) {
  await page.getByTestId("edit-mode-discard").click();
  await page.getByTestId("discard-confirm").click();
  await expect(page.getByTestId("edit-mode-start")).toBeVisible({ timeout: 10000 });
}

test.describe("外部システムの応答の伏せ字 (#1653)", () => {
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.afterEach(async () => { await ws?.resetRuntimeState(); });

  test("「応答の秘密らしい行を伏せる」を書いて保存でき、外すと消える @regression", async ({ page }) => {
    expect((await readStep())?.responseRedaction).toBeUndefined();
    const card = await openStep(page);
    await card.getByTestId("response-redaction-on").check();
    await expect(card.getByTestId("response-redaction-preset")).toBeChecked();
    const patterns = card.getByTestId("response-redaction-patterns");
    // 読めない型は、その場で知らせる
    await patterns.fill("(a");
    await expect(card.getByTestId("response-redaction-problems")).toContainText("正規表現として読めません");
    // 1 行に 1 つ。1 文字ずつ打っても改行が消えない
    await patterns.fill("");
    await patterns.pressSequentially("ata_");
    await patterns.press("Enter");
    await patterns.pressSequentially("atd_");
    await expect(patterns).toHaveValue("ata_\natd_");
    await card.getByTestId("response-redaction-fields").fill("trackingNumber");
    await card.getByTestId("response-redaction-fields").blur();
    await expect(card.getByTestId("response-redaction-problems")).toHaveCount(0);
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => (await readStep())?.responseRedaction, { timeout: 10000 }).toEqual({ preset: "secretLike", patterns: ["ata_", "atd_"], fields: ["trackingNumber"] });
    await endEditing(page);

    const again = await openStep(page);
    await expect(again.getByTestId("response-redaction-patterns")).toHaveValue("ata_\natd_");
    await again.getByTestId("response-redaction-on").uncheck();
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => (await readStep()) && "responseRedaction" in (await readStep())!, { timeout: 10000 }).toBe(false);
  });

  test("応答の流しの上流の行の伏せ字 (relay.redaction) を書いて保存できる @regression", async ({ page }) => {
    const f = path.join(ws.workspacePath, "harmony", "process-flows", "cart-add.json");
    type R = { responses?: Array<{ stream?: { relay?: { redaction?: unknown } } }> };
    const before = JSON.parse(await fs.readFile(f, "utf-8")) as { actions: R[] };
    const idx = before.actions[0].responses?.length ?? 0;
    await ws.gotoActive(page, "/process-flow/edit/cart-add");
    await expect(page.locator(".step-editor, .process-flow-content").first()).toBeVisible({ timeout: 15000 });
    await dismissResume(page);
    await page.getByTestId("edit-mode-start").click();
    await expect(page.getByTestId("edit-mode-save")).toBeVisible({ timeout: 10000 });
    const panel = page.locator(".action-http-contract-panel");
    if (!(await panel.getByRole("button", { name: /追加/ }).isVisible())) await page.getByRole("button", { name: /HTTP 契約/ }).click();
    await panel.getByRole("button", { name: /追加/ }).click();
    await page.getByTestId(`response-stream-toggle-${idx}`).check();
    await page.getByTestId(`response-stream-system-${idx}`).fill("runner");
    await page.getByTestId(`response-stream-path-${idx}`).fill("/rpc/sessions.read");
    const p = `response-stream-redaction-${idx}`;
    await page.getByTestId(`${p}-on`).check();
    await page.getByTestId(`${p}-patterns`).fill("ata_\natd_");
    await page.getByTestId(`${p}-fields`).fill("screen");
    await page.getByTestId(`${p}-fields`).blur();
    await page.getByTestId(`${p}-terminal`).check();
    await expect(page.getByTestId(`${p}-problems`)).toHaveCount(0);
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => (JSON.parse(await fs.readFile(f, "utf-8")) as { actions: R[] }).actions[0].responses?.[idx]?.stream?.relay?.redaction, { timeout: 10000 })
      .toEqual({ preset: "secretLike", patterns: ["ata_", "atd_"], fields: ["screen"], terminal: true });
    await endEditing(page);
  });
});
