/**
 * 閲覧中でも、画面の設計にマーカーを足せる (#1853)。
 *
 * - 「編集開始」を押さずに、マーカーの欄 (種類・場所・文・追加・解決) を実際に押して使える
 *   (editMode.css の閲覧中の止め方 pointer-events: none が効いていないこと。値を直に入れる fill は使わない)
 * - 場所に、項目に結んでいない部品 (retail の商品検索の「カートへ進む」ボタン `cartButton`) を選べ、
 *   anchor.fieldPath = `$.layout.nodes[cartButton]` で入る。紙面のその部品に印が出る
 * - 「デザイン」と「表で見る」の両方で、足す → 解決する
 * - この操作で、編集の会話 (ロック) と作業コピー (<ワークスペース>/.edit-sessions/) が増えない
 */
import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, withBrowserSession, type OpenedWorkspace } from "./helpers/realWorkspace";

test.describe.configure({ mode: "serial" });

const KEY = `screen-marker-readonly-${Date.now()}`;
const SCREEN_ID = "product-search";
const NODE_ID = "cartButton"; // 項目に結んでいないボタン「カートへ進む」
const NODE_PATH = `$.layout.nodes[${NODE_ID}]`;
let ws: OpenedWorkspace;

const screenFile = () => path.join(ws.workspacePath, "harmony", "screens", `${SCREEN_ID}.json`);
const markersOnDisk = async () => {
  const d = JSON.parse(await fs.readFile(screenFile(), "utf-8")) as { authoring?: { markers?: Array<Record<string, unknown>> } };
  return d.authoring?.markers ?? [];
};

/** この画面の編集の会話 (Active のもの。ロックを持つ) の数 */
async function activeSessions(): Promise<number> {
  return withBrowserSession(async (call) => {
    await call("workspace.open", { path: ws.workspacePath });
    const r = await call("editSession.list", {}) as { sessions?: Array<{ resourceId?: string; state?: string }> } | null;
    return (r?.sessions ?? []).filter((s) => s.resourceId === SCREEN_ID && (!s.state || s.state === "Active")).length;
  });
}

/** 作業コピーのファイル (<ワークスペース>/.edit-sessions/ の、.gitignore 以外) */
async function workingCopies(): Promise<string[]> {
  const dir = path.join(ws.workspacePath, ".edit-sessions");
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  return names.filter((n) => n !== ".gitignore").sort();
}

/** マーカーの欄で、部品を場所に選び、文を打って追加し、そのマーカーを解決する (どれも実際に押して・打って操作する) */
async function addAndResolveOnNode(page: Page, panel: Locator, body: string, note: string) {
  // 種類: 押して開き、選ぶ (押せないと click がここで止まる)
  const kind = panel.getByLabel("マーカーの種類");
  await kind.click();
  await kind.selectOption("question");
  // 場所: 候補に、項目に結んでいない部品が出る
  const where = panel.getByTestId("marker-anchor-select");
  await expect(where.locator(`option[value="${NODE_PATH}"]`)).toHaveText(`部品: ボタン「カートへ進む」 (${NODE_ID})`);
  await where.click();
  await where.selectOption(NODE_PATH);
  await page.keyboard.press("Escape");
  // 文: 押して、打つ
  await panel.getByTestId("marker-add-input").click();
  await page.keyboard.type(body);
  await expect(panel.getByTestId("marker-add-input")).toHaveValue(body);
  await panel.getByTestId("marker-add-btn").click();

  const row = panel.locator(".marker-row").filter({ hasText: body });
  await expect(row).toHaveCount(1);
  await expect(row.locator(".marker-anchor-ref")).toHaveText("部品「カートへ進む」");
  // 保存を押さなくても、その場でファイルに入る
  await expect.poll(async () => (await markersOnDisk()).find((m) => m.body === body), { timeout: 15000 })
    .toMatchObject({ kind: "question", author: "human", anchor: { fieldPath: NODE_PATH } });

  // 解決: 押して、メモを打って、「解決」を押す
  await row.locator(".marker-resolve-btn").click();
  await row.locator(".marker-resolve-form textarea").click();
  await page.keyboard.type(note);
  await row.locator(".marker-resolve-form-actions .btn-success").click();
  await expect(row).toHaveCount(0); // 解決済みは既定の表示から消える
  await expect.poll(async () => (await markersOnDisk()).find((m) => m.body === body), { timeout: 15000 })
    .toMatchObject({ resolution: note, resolvedAt: expect.any(String) });
}

test.describe("閲覧中の画面の設計のマーカー (#1853)", { tag: ["@regression"] }, () => {
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.afterEach(async ({ page }) => { await ws?.resetRuntimeState(page); });

  test("編集を始めずに、デザインと表で見るの両方で、項目に結んでいない部品を指して足し、解決できる。ロック・作業コピーは増えない", async ({ page }) => {
    await ws.gotoActive(page, `/screen/design/${SCREEN_ID}`);
    const designer = page.getByTestId("screen-layout-designer").filter({ visible: true });
    await expect(designer).toBeVisible({ timeout: 15000 });
    // 閲覧中のまま (編集開始は押さない)
    await expect(designer).toHaveClass(/readonly-mode/);
    await expect(page.getByTestId("edit-mode-start").filter({ visible: true })).toBeVisible();
    const designBefore = JSON.parse(await fs.readFile(screenFile(), "utf-8")) as { items?: unknown; layout?: unknown };
    const sessionsBefore = await activeSessions();
    const copiesBefore = await workingCopies();
    expect(sessionsBefore).toBe(0);

    // ── デザイン ──
    const designPanel = designer.getByTestId("marker-panel");
    await designPanel.locator(".catalog-panel-toggle").click();
    await addAndResolveOnNode(page, designPanel, "このボタンの行き先を確認して", "カートの画面で確認済み");

    // 紙面の部品の印: 未解決があると出る (解決した後は消える) ので、もう 1 つ足して確かめる
    await designPanel.getByTestId("marker-add-input").click();
    await page.keyboard.type("在庫が 0 のときの出し方は?");
    // 場所は、直前に選んだ部品のまま
    await expect(designPanel.getByTestId("marker-anchor-select")).toHaveValue(NODE_PATH);
    await page.keyboard.press("Enter");
    await expect(designer.getByTestId(`layout-node-marks-${NODE_ID}`).locator('[data-mark="marker"]')).toHaveText("1");

    // ── 表で見る ──
    await page.getByTestId("screen-view-items").filter({ visible: true }).click();
    const itemsView = page.locator(".screen-items-view").filter({ visible: true });
    await expect(itemsView).toBeVisible({ timeout: 15000 });
    await expect(itemsView).toHaveClass(/readonly-mode/);
    const itemsPanel = itemsView.getByTestId("marker-panel");
    if (!(await itemsPanel.getByTestId("marker-add-input").isVisible().catch(() => false))) {
      await itemsPanel.locator(".catalog-panel-toggle").click();
    }
    await addAndResolveOnNode(page, itemsPanel, "表で見るからの質問", "表で見るで解決");

    // 編集の会話 (ロック)・作業コピーは増えていない。ずっと閲覧中のまま
    expect(await activeSessions()).toBe(sessionsBefore);
    expect(await workingCopies()).toEqual(copiesBefore);
    await expect(itemsView).toHaveClass(/readonly-mode/);
    // 設計の本体 (部品・項目) は変わっていない (マーカーだけが入った)
    const saved = JSON.parse(await fs.readFile(screenFile(), "utf-8")) as { items?: unknown; layout?: unknown; authoring?: { markers?: unknown[] } };
    expect(saved.items).toEqual(designBefore.items);
    expect(saved.layout).toEqual(designBefore.layout);
    expect(saved.authoring?.markers).toHaveLength(3);
  });
});

test.describe("スマホの幅の画面の設計: 図を幅いっぱいに出し、部品を押して印を付ける (#1858)", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const KEY2 = `screen-marker-phone-${Date.now()}`;
  let ws2: OpenedWorkspace;
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws2 = await setupTestWorkspace({ key: KEY2, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY2]); });

  test("編集の道具は出ず、部品を押すと、その部品を場所にした印の欄が開く。横にはみ出さない", async ({ page }) => {
    await ws2.gotoActive(page, `/screen/design/${SCREEN_ID}`);
    const designer = page.getByTestId("screen-layout-designer").filter({ visible: true });
    await expect(designer.getByTestId("layout-phone")).toBeVisible({ timeout: 15000 });
    await expect(designer.locator(".sld-body")).toHaveCount(0); // 部品の一覧・詳細 (PC の 3 列) は出さない
    await expect(page.getByTestId("layout-viewport-pc")).toHaveCount(0);
    await designer.locator(`[data-node-id="${NODE_ID}"]`).first().click();
    const panel = designer.getByTestId("marker-panel");
    await expect(panel.getByTestId("marker-anchor-select")).toHaveValue(`$.layout.nodes[${NODE_ID}]`);
    await panel.getByTestId("marker-add-input").click();
    await page.keyboard.type("スマホから: 行き先を確認して");
    await panel.getByTestId("marker-add-btn").click();
    await expect.poll(async () => {
      const d = JSON.parse(await fs.readFile(path.join(ws2.workspacePath, "harmony", "screens", `${SCREEN_ID}.json`), "utf-8"));
      return (d.authoring?.markers ?? []).find((m: { body: string }) => m.body === "スマホから: 行き先を確認して")?.anchor?.fieldPath;
    }, { timeout: 15000 }).toBe(`$.layout.nodes[${NODE_ID}]`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    if (process.env.HARMONY_SHOTS_DIR) await page.screenshot({ path: path.join(process.env.HARMONY_SHOTS_DIR, "phone-screen-design.png") });
  });
});
