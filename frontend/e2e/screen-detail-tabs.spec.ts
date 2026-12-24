/**
 * 画面の設計の右の詳細「見た目 / データ / 動き / チェック」(#1768 仕様 docs/spec/screen-unified-editor.md 2.2・2.3・5.2・2.7.3・6.2) の E2E。
 *
 * - E2E-2: 見本 (docs/reports/ui-simplification-2026-12/mock/a1-try.html) の試す手順と同じ道: ボタンを選ぶ → 「動き」の押したときで処理フローと
 *   アクションを選ぶ → 「渡す値」で入力の項目の「列を選ぶ」→ 「データ」で列を選ぶ (型・桁・必須が入る) → 「表で見る」で名前を変えて「元に戻す」
 * - E2E-3: 2 つのイベント (値が変わったとき + 離れたとき) を持つ項目が「動き」に全部並ぶ。同梱のサンプルの storeFilter が
 *   「値が変わったとき → 店舗在庫照会」で見える。名前を付けていない種類 (click-create) が消えずに見え、保存しても残る
 * - E2E-8: 画面を先に作り (新しい入力の項目)、あとからテーブルの列に結ぶ (まだ入っていない桁・必須が列から入る)
 * - 条件 10: 要確認の「直す」の飛び先 (`#item=<ID>/<欄>`) が、右の詳細のその欄まで届く。画面に置いていない項目は表で見るで開く
 * - 打ちかけの値 (右の詳細の欄の種類ごと) が、切り替え・Ctrl+S・別のタブ・戻る・部品の選び替え・詳細を閉じる、で消えない
 */
import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

test.describe.configure({ mode: "serial" });

const KEY = `screen-detail-tabs-${Date.now()}`;
let ws: OpenedWorkspace;

type Item = { id: string; label?: string; description?: string; type?: unknown; required?: boolean; maxLength?: number; binding?: { kind: string; path?: string; ref?: Record<string, string> } & Record<string, unknown>; events?: Array<{ id: string; handlerFlowId?: string; handlerActionId?: string; argumentMapping?: Record<string, string> }>; options?: unknown };
type Node = { id: string; type: string; itemRef?: string; children?: Node[]; props?: Record<string, unknown> };
const screenFile = (id: string) => path.join(ws.workspacePath, "harmony", "screens", `${id}.json`);
const readScreen = async (id: string) => JSON.parse(await fs.readFile(screenFile(id), "utf-8")) as { items: Item[]; layout: { nodes: Node[] } };
const findNode = (ns: Node[], id: string): Node | undefined => { for (const n of ns) { if (n.id === id) return n; const c = n.children && findNode(n.children, id); if (c) return c; } return undefined; };

/** 開いている画面の URL の末尾 (#…) を替える (要確認の「直す」が置く飛び先と同じ) */
async function setHash(p: Page, hash: string) {
  await p.evaluate((h) => { window.history.pushState({}, "", `${location.pathname}${location.search}${h}`); window.dispatchEvent(new PopStateEvent("popstate")); }, hash);
}
async function openDesign(p: Page, screenId: string, hash = "") {
  await ws.gotoActive(p, `/screen/design/${screenId}`);
  if (hash) await setHash(p, hash);
  await expect(p.getByTestId("screen-layout-designer")).toBeVisible({ timeout: 15000 });
  await expect(p.getByTestId("layout-canvas")).toBeVisible({ timeout: 15000 });
}
async function startEditing(p: Page) {
  await p.getByTestId("edit-mode-start").click();
  await expect(p.getByTestId("edit-mode-save")).toBeVisible({ timeout: 10000 });
}
async function selectNode(p: Page, id: string) {
  await p.getByTestId(`layout-node-${id}`).click({ position: { x: 5, y: 5 } });
  await expect(p.getByTestId("layout-inspector")).toHaveAttribute("data-node-id", id);
}
const tab = (p: Page, t: "look" | "data" | "behavior" | "check") => p.getByTestId(`detail-tab-${t}`);
async function openTab(p: Page, t: "look" | "data" | "behavior" | "check") {
  await tab(p, t).click();
  await expect(tab(p, t)).toHaveAttribute("aria-selected", "true");
}
async function saveOk(p: Page) {
  await p.getByTestId("edit-mode-save").click();
  await expect(p.getByTestId("edit-mode-save-status").first()).toContainText("原本と同じ", { timeout: 10000 });
}
async function endEditing(p: Page) {
  await p.getByTestId("edit-mode-discard").click();
  const confirm = p.getByTestId("discard-confirm");
  await Promise.race([confirm.waitFor({ state: "visible", timeout: 8000 }), p.getByTestId("edit-mode-start").waitFor({ state: "visible", timeout: 8000 })]).catch(() => undefined);
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  await expect(p.getByTestId("edit-mode-start")).toBeVisible({ timeout: 10000 });
}

test.describe("右の詳細の 4 つのタブ (#1768)", { tag: ["@regression"] }, () => {
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
    // 名前を付けていない種類のイベント (click-create) を、在庫一覧の「商品コード」に足しておく (サンプルの diary の saveButton と同じ形)
    const s = await readScreen("inventory-list");
    const it = s.items.find((i) => i.id === "productCodeFilter")!;
    it.events = [{ id: "click-create", handlerFlowId: "inventory-by-store-lookup" }];
    await fs.writeFile(screenFile("inventory-list"), JSON.stringify(s, null, 2));
    // 結びに、書式の手がかり・出所のメモ・この画面の知らない欄 (ref の中にも) を持つ項目 (カートの「店舗」)
    const c = await readScreen("cart");
    c.items.find((i) => i.id === "addStoreCode")!.binding = { kind: "tableColumn", ref: { tableId: "cart-item", columnId: "col-store-id", xRef: "残す" }, formatHint: "店舗コード 6 桁", sourceNote: "店舗マスタから", xNote: "知らない欄" };
    await fs.writeFile(screenFile("cart"), JSON.stringify(c, null, 2));
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.afterEach(async () => { await ws?.resetRuntimeState(); });

  test("E2E-2: 見本の手順と同じ道 (ボタンの押したとき → 渡す値の「列を選ぶ」→ データで列 → 表で見るで名前を変えて元に戻す)", async ({ page }) => {
    test.setTimeout(180_000);
    await openDesign(page, "cart");
    await startEditing(page);
    // 1. ボタン「注文内容を確認」を選ぶ (処理を呼ばない、押したら移る画面だけのボタン)
    await selectNode(page, "checkOrderButton");
    await expect(page.getByTestId("detail-tabs").locator('[role="tab"]')).toHaveText(["見た目", "データ", "動き", "チェック"]);
    // 2. 「動き」の押したときで、処理フローとアクションを選ぶ
    await openTab(page, "behavior");
    await expect(page.getByTestId("detail-press")).toContainText("押したら移る画面");
    await page.getByTestId("detail-call-flow").click();
    await page.getByTestId("detail-new-event-flow").selectOption("cart-add");
    await expect(page.getByTestId("detail-event-0")).toBeVisible();
    await expect(page.getByTestId("detail-press")).toContainText("終わったら");
    await page.getByTestId("detail-event-action-0").selectOption("act-001");
    // 3. 「渡す値」: 処理の入力 (商品コード・店舗・数量) が並ぶ。数量に画面の「数量」を渡すと、列に結んでいないので「列を選ぶ」が出る
    const args = page.getByTestId("detail-event-args-0");
    await expect(args.getByTestId("detail-arg-quantity")).toBeVisible();
    const qty = args.getByTestId("detail-arg-quantity").locator("input").first();
    await qty.fill("@screen.cart.item.addQuantity");
    await qty.blur();
    await args.getByTestId("detail-arg-goto-column-addQuantity").click();
    // 4. 「データ」で列を選ぶ: その項目 (数量) を選び、値の出所と保存先に移る。列を選ぶと、まだ入っていない値が列から入る
    await expect(page.getByTestId("layout-inspector")).toHaveAttribute("data-node-id", "addQuantity");
    await expect(tab(page, "data")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[data-detail-field="binding"].issue-jump-mark')).toBeVisible();
    await page.getByTestId("detail-binding-kind").selectOption("tableColumn");
    await page.getByTestId("detail-binding-table").selectOption("cart-item");
    await page.getByTestId("detail-binding-column").selectOption("col-quantity");
    // 5. 「表で見る」で名前を変え、「元に戻す」
    await page.getByTestId("screen-view-items").click();
    await expect(page.locator(".screen-items-table")).toBeVisible({ timeout: 10000 });
    const row = page.locator('tr[data-deeplink="item:addQuantity"]');
    const labelInput = row.locator('input[aria-label$="の項目名"]');
    await labelInput.fill("数量 (個)");
    await labelInput.blur();
    await page.getByTestId("editor-header-undo").click();
    await expect(labelInput).toHaveValue("数量");
    // デザインに戻っても、押したときの処理と結びは残る (同じ 1 つの編集)
    await page.getByTestId("screen-view-design").click();
    await selectNode(page, "checkOrderButton");
    await openTab(page, "behavior");
    await expect(page.getByTestId("detail-event-head-0")).toContainText("カートへ商品追加");
    await saveOk(page);
    const s = await readScreen("cart");
    const btn = s.items.find((i) => i.id === "checkOrderButton")!;
    expect(btn.events).toEqual([{ id: "click", handlerFlowId: "cart-add", handlerActionId: "act-001", argumentMapping: { quantity: "@screen.cart.item.addQuantity" } }]);
    expect(findNode(s.layout.nodes, "checkOrderButton")?.itemRef).toBe("checkOrderButton");
    expect(s.items.find((i) => i.id === "addQuantity")).toMatchObject({ label: "数量", binding: { kind: "tableColumn", ref: { tableId: "cart-item", columnId: "col-quantity" } } });
    await endEditing(page);
  });

  test("E2E-3: 1 つの項目のイベントが「動き」に全部並ぶ (値が変わったとき + 離れたとき)。storeFilter は店舗在庫照会、名前の無い種類も消えない", async ({ page }) => {
    test.setTimeout(120_000);
    await openDesign(page, "inventory-list");
    await selectNode(page, "storeFilter");
    await openTab(page, "behavior");
    await expect(page.getByTestId("detail-event-head-0")).toContainText("値が変わったとき");
    await expect(page.getByTestId("detail-event-head-0")).toContainText("店舗在庫照会");
    // 入力の項目の「動き」は押せる。イベントを足す: 離れたとき → 処理フローを選ぶまで原本に書かない
    await startEditing(page);
    await page.getByTestId("detail-add-event-kind").selectOption("blur");
    await expect(page.getByTestId("detail-event-new")).toContainText("離れたとき");
    await page.getByTestId("detail-new-event-flow").selectOption("inventory-by-store-lookup");
    await expect(page.getByTestId("detail-events").locator("[data-event-index]")).toHaveCount(2);
    await expect(page.getByTestId("detail-event-head-1")).toContainText("離れたとき");
    // ボタン以外のイベントの「終わったら」は、処理フローの画面遷移の工程 (読むだけ)
    await expect(page.getByTestId("detail-event-1").getByTestId("detail-event-after")).toContainText("この画面のまま");
    // 名前を付けていない種類 (click-create) は、原本の値と札で出る
    await selectNode(page, "productCodeFilter");
    await expect(tab(page, "behavior")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("detail-event-head-0")).toContainText("click-create");
    await expect(page.getByTestId("detail-event-head-0")).toContainText("名前を付けていない種類");
    await saveOk(page);
    const s = await readScreen("inventory-list");
    expect(s.items.find((i) => i.id === "storeFilter")!.events!.map((e) => e.id)).toEqual(["change", "blur"]);
    expect(s.items.find((i) => i.id === "productCodeFilter")!.events).toEqual([{ id: "click-create", handlerFlowId: "inventory-by-store-lookup" }]);
    await endEditing(page);
  });

  test("E2E-8: 画面を先に作り、あとから入力の項目をテーブルの列に結ぶ (まだ入っていない最大桁・必須が列から入る)", async ({ page }) => {
    test.setTimeout(120_000);
    await openDesign(page, "order-complete");
    await startEditing(page);
    await page.getByTestId("layout-part-field").click();
    const inspector = page.getByTestId("layout-inspector");
    await expect(inspector).toBeVisible();
    const nodeId = await inspector.getAttribute("data-node-id");
    await openTab(page, "look");
    await page.locator("#sld-item-label").fill("商品コード");
    await page.locator("#sld-item-label").blur();
    await openTab(page, "data");
    // 入力の項目にも「値の出所と保存先」が出る
    await expect(page.getByTestId("detail-binding")).toContainText("入力の項目でも、あとから列を選べます");
    await page.getByTestId("detail-binding-kind").selectOption("tableColumn");
    await page.getByTestId("detail-binding-table").selectOption("order-item");
    await page.getByTestId("detail-binding-column").selectOption("col-product-code-snapshot");
    await expect(page.getByTestId("toast").filter({ hasText: "列から入りました: 最大桁 20・必須 あり" }).first()).toBeVisible({ timeout: 5000 });
    await expect(page.getByTestId("detail-max-length")).toHaveValue("20");
    await expect(page.getByTestId("detail-required")).toBeChecked();
    await saveOk(page);
    const s = await readScreen("order-complete");
    const itemId = findNode(s.layout.nodes, nodeId!)!.itemRef!;
    expect(s.items.find((i) => i.id === itemId)).toMatchObject({ label: "商品コード", type: "string", maxLength: 20, required: true, binding: { kind: "tableColumn", ref: { tableId: "order-item", columnId: "col-product-code-snapshot" } } });
    await endEditing(page);
  });

  test("値の出所と保存先: 同じ種類のままテーブル → 列を選び直しても、書式の手がかり・出所のメモ・知らない欄は保存した JSON に残る", async ({ page }) => {
    test.setTimeout(120_000);
    await openDesign(page, "cart");
    await startEditing(page);
    await selectNode(page, "addStoreCode");
    await openTab(page, "data");
    await page.getByTestId("detail-binding-table").selectOption("order-item");
    await page.getByTestId("detail-binding-column").selectOption("col-product-code-snapshot");
    await saveOk(page);
    const b = (await readScreen("cart")).items.find((i) => i.id === "addStoreCode")!.binding!;
    expect(b).toEqual({ kind: "tableColumn", ref: { tableId: "order-item", columnId: "col-product-code-snapshot", xRef: "残す" }, formatHint: "店舗コード 6 桁", sourceNote: "店舗マスタから", xNote: "知らない欄" });
    // 部品を消すと、その部品だけが使っていた項目も消えたことを、元に戻すつきで知らせる (X-11)
    await selectNode(page, "addStoreCode");
    await page.getByTestId("layout-delete-node").click();
    await expect(page.getByTestId("layout-node-addStoreCode")).toHaveCount(0);
    const toast = page.getByTestId("toast").filter({ hasText: "その部品だけが使っていた画面項目 1 件も消しました (結びあり 1 件)" });
    await expect(toast.first()).toBeVisible({ timeout: 5000 });
    await toast.first().getByTestId("toast-undo").click();
    await expect(page.getByTestId("layout-node-addStoreCode")).toBeVisible();
    await endEditing(page);
  });

  test("条件 10: 「直す」の飛び先 (#item=<ID>/<欄>) が、右の詳細のその欄まで届く。画面に置いていない項目は表で見るで開く", async ({ page }) => {
    test.setTimeout(120_000);
    await openDesign(page, "inventory-list", "#item=storeFilter/events%5B0%5D.handlerFlowId");
    await expect(page.getByTestId("layout-inspector")).toHaveAttribute("data-node-id", "storeFilter", { timeout: 10000 });
    await expect(tab(page, "behavior")).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[data-event-index="0"] [data-detail-field="handlerFlowId"].issue-jump-mark')).toBeVisible({ timeout: 10000 });
    // データの欄 (選択肢)
    await setHash(page, "#item=storeFilter/options");
    await expect(tab(page, "data")).toHaveAttribute("aria-selected", "true", { timeout: 10000 });
    await expect(page.locator('[data-detail-field="options"].issue-jump-mark')).toBeVisible({ timeout: 10000 });
    // 画面に置いていない項目 (出荷指示の追跡番号を外したもの) は、表で見るでその行を開く
    const s = await readScreen("shipment-dispatch");
    const strip = (ns: Node[]): Node[] => ns.filter((n) => n.itemRef !== "trackingNumber").map((n) => (n.children ? { ...n, children: strip(n.children) } : n));
    s.layout.nodes = strip(s.layout.nodes);
    await fs.writeFile(screenFile("shipment-dispatch"), JSON.stringify(s, null, 2));
    await ws.gotoActive(page, "/screen/design/shipment-dispatch");
    await expect(page.locator('[data-testid="layout-canvas"]:visible')).toHaveCount(1, { timeout: 15000 });
    await setHash(page, "#item=trackingNumber/maxLength");
    await expect(page).toHaveURL(/\/screen\/items\/shipment-dispatch/, { timeout: 10000 });
    await expect(page.locator('tr[data-deeplink="item:trackingNumber"]')).toBeVisible({ timeout: 10000 });
  });

  test("表で見る (#1768 の 4 段目): 行を選ぶと右の詳細。置いていない項目は札と「デザインに置く」で置け、デザインでその部品を選ぶ。行を開く欄は無い", async ({ page }) => {
    test.setTimeout(120_000);
    // 画面に置いていない項目を作る (出荷指示の追跡番号を外す。前の試験と同じ形)
    const s = await readScreen("shipment-dispatch");
    const strip = (ns: Node[]): Node[] => ns.filter((n) => n.itemRef !== "trackingNumber").map((n) => (n.children ? { ...n, children: strip(n.children) } : n));
    s.layout.nodes = strip(s.layout.nodes);
    await fs.writeFile(screenFile("shipment-dispatch"), JSON.stringify(s, null, 2));
    await ws.gotoActive(page, "/screen/items/shipment-dispatch");
    const row = page.locator('tr[data-deeplink="item:trackingNumber"]');
    await expect(row).toBeVisible({ timeout: 15000 });
    await expect(row.getByText("画面に置いていない")).toBeVisible();
    await expect(page.locator(".screen-items-detail-row, .screen-items-error-row, .screen-items-event-row")).toHaveCount(0);
    await startEditing(page);
    // 選んでいない行の「説明」を押してすぐ打つと、1 文字も欠けずに右の詳細の「説明 (設計書用)」に入る (列はたたまれ、欄は右の詳細へ移る)
    const firstDesc = page.locator(".screen-items-table tbody tr").first().locator('input[aria-label$="の説明 (設計書用)"]');
    const before = await firstDesc.inputValue();
    await firstDesc.click();
    await page.keyboard.type("確認用");
    await expect(page.locator("#sld-item-desc")).toBeFocused();
    await expect(page.locator("#sld-item-desc")).toHaveValue(`${before}確認用`);
    await row.locator("td.screen-items-no").click();
    await expect(page.getByTestId("detail-unplaced-note")).toBeVisible();
    // 右の詳細で打った値は、表の同じ項目の行に出る (同じ 1 つの編集)
    // (右の詳細が開いている間、表の「説明」の列はたたむ。項目名で見る)
    const label = page.locator("#sld-item-label");
    await label.fill("追跡番号 (配送会社)");
    await label.blur();
    await expect(row.locator('input[aria-label$="の項目名"]')).toHaveValue("追跡番号 (配送会社)");
    await expect(page.locator(".screen-items-table thead th", { hasText: "説明 (設計書用)" })).toHaveCount(0);
    await page.getByTestId("detail-place-in-design").click();
    await expect(page).toHaveURL(/\/screen\/design\/shipment-dispatch/, { timeout: 10000 });
    await expect(page.locator('[data-testid="layout-inspector"]:visible')).toHaveAttribute("data-node-id", /^trackingNumber/, { timeout: 10000 });
    await saveOk(page);
    const after = await readScreen("shipment-dispatch");
    const placed: string[] = [];
    const walk = (ns: Node[]) => ns.forEach((n) => { if (n.itemRef) placed.push(n.itemRef); if (n.children) walk(n.children); });
    walk(after.layout.nodes);
    expect(placed).toContain("trackingNumber");
    expect(after.items.find((i) => i.id === "trackingNumber")?.label).toBe("追跡番号 (配送会社)");
    await endEditing(page);
  });

  test("デザインの見出しは、編集中も 1280px・1366px で 2 行まで (紙面の見え方の確かめは「表示」にまとめた)", async ({ page }) => {
    test.setTimeout(120_000);
    for (const width of [1280, 1366]) {
      await page.setViewportSize({ width, height: 768 });
      await ws.gotoActive(page, "/screen/design/cart");
      await expect(page.locator('[data-testid="layout-canvas"]:visible')).toHaveCount(1, { timeout: 15000 });
      const header = page.locator("[data-testid=editor-header]:visible").first();
      await page.locator('[data-testid="edit-mode-start"]:visible').click();
      await expect(page.locator('[data-testid="edit-mode-save"]:visible')).toBeVisible({ timeout: 15000 });
      // 1 行は 40px。2 行で 69px ほど (以前は 3 行・99px)
      expect((await header.boundingBox())!.height, `${width}px`).toBeLessThanOrEqual(76);
      // 「表示」を開くと、設計情報・寸法・サンプル値・画面の状態がある (前と同じ操作ができる)
      await page.getByTestId("layout-view-menu-toggle").click();
      for (const id of ["layout-toggle-notes", "layout-toggle-measures", "layout-sample-mode", "layout-preview-state"]) await expect(page.getByTestId(id)).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("layout-sample-mode")).toBeHidden();
      await endEditing(page);
    }
  });

  test("打ちかけの値は、右の詳細の欄の種類ごとに、切り替え・Ctrl+S・別のタブ・戻る・部品の選び替え・詳細を閉じる、で消えない", async ({ page }) => {
    test.setTimeout(720_000);
    // 戻る / 進むがアプリの中で済むように、テーブル一覧から Ctrl+K で開く (読み込み直しにしない)
    await ws.gotoActive(page, "/table/list");
    await expect(page.locator(".tabbar-tab-label", { hasText: "テーブル一覧" })).toBeVisible({ timeout: 15000 });
    await page.keyboard.press("Control+k");
    await page.getByTestId("quick-open-input").fill("商品検索");
    await page.getByTestId("quick-open-item").filter({ hasNotText: /表で見る/ }).filter({ hasText: "商品検索" }).first().click();
    await expect(page.locator('[data-testid="layout-canvas"]:visible')).toHaveCount(1, { timeout: 15000 });
    await startEditing(page);
    const NODE = "productCode";
    const back = async () => {
      if (!(await page.getByTestId("screen-layout-designer").isVisible())) { await page.getByTestId("screen-view-design").click(); await expect(page.getByTestId("screen-layout-designer")).toBeVisible({ timeout: 10000 }); }
      const insp = page.locator('[data-testid="layout-inspector"]:visible');
      if (!(await insp.count()) || (await insp.getAttribute("data-node-id")) !== NODE) await selectNode(page, NODE);
    };
    /** saved: 保存した JSON の、その欄の値 (欄の表示と同じ形の文字にする) */
    type Kind = { name: string; tab: "look" | "data" | "behavior"; field: () => ReturnType<Page["locator"]>; type: (n: number) => Promise<string>; saved: (it: Item & Record<string, unknown>) => string };
    const optionsText = (it: Item) => ((it.options ?? []) as Array<{ value: string; label: string }>).map((o) => (o.value === o.label ? o.value : `${o.value}:${o.label}`)).join("\n");
    const typeEnd = async (f: ReturnType<Page["locator"]>, text: string) => { await f.click(); await f.press("End"); await f.pressSequentially(text); await expect(f).toBeFocused(); return f.inputValue(); };
    const kinds: Kind[] = [
      { name: "文字 (項目名)", tab: "look", field: () => page.locator("#sld-item-label"), type: (n) => typeEnd(page.locator("#sld-item-label"), String(n)), saved: (it) => String(it.label ?? "") },
      { name: "長い文字 (説明)", tab: "look", field: () => page.locator("#sld-item-desc"), type: (n) => typeEnd(page.locator("#sld-item-desc"), ` ${n}`), saved: (it) => String(it.description ?? "") },
      { name: "数 (最大桁)", tab: "data", field: () => page.locator("#sld-item-maxl"), type: async (n) => { const f = page.locator("#sld-item-maxl"); await f.click(); await f.fill(String(30 + n)); await expect(f).toBeFocused(); return String(30 + n); }, saved: (it) => String(it.maxLength ?? "") },
      { name: "1 行 1 件 (選択肢)", tab: "data", field: () => page.getByTestId("detail-options"), type: async (n) => { const f = page.getByTestId("detail-options"); return typeEnd(f, `${(await f.inputValue()) ? "\n" : ""}X${n}:選択${n}`); }, saved: (it) => optionsText(it) },
      { name: "結びの道 (計算式)", tab: "data", field: () => page.getByTestId("detail-binding-path"), type: (n) => typeEnd(page.getByTestId("detail-binding-path"), String(n)), saved: (it) => String(it.binding?.path ?? "") },
    ];
    const actions: Array<{ name: string; run: () => Promise<void> }> = [
      { name: "切り替え", run: async () => { await page.getByTestId("screen-view-items").click(); await expect(page.locator(".screen-items-table")).toBeVisible({ timeout: 10000 }); await page.waitForTimeout(400); } },
      { name: "Ctrl+S", run: async () => { await page.keyboard.press("Control+s"); await expect(page.getByTestId("edit-mode-save-status").first()).toContainText("原本と同じ", { timeout: 10000 }); } },
      { name: "別のタブ", run: async () => { await page.locator(".tabbar-tab-label", { hasText: "テーブル一覧" }).first().click(); await page.waitForTimeout(500); await page.locator(".tabbar-tab-label", { hasText: "商品検索" }).first().click(); } },
      { name: "戻る", run: async () => { await page.goBack(); await expect(page).toHaveURL(/\/table\/list/, { timeout: 10000 }); await page.waitForTimeout(500); await page.goForward(); await expect(page).toHaveURL(/\/screen\/design\/product-search/, { timeout: 10000 }); } },
      { name: "部品の選び替え", run: async () => { await selectNode(page, "storeCode"); } },
      { name: "詳細を閉じる", run: async () => { await page.getByTestId("layout-inspector").locator('button[title="選択を解除 (Esc)"]').click(); await expect(page.getByTestId("layout-inspector")).toHaveCount(0); } },
    ];
    // 計算式の結びにしておく (道の欄を出すため)。商品コードの今の結びは無い
    await selectNode(page, NODE);
    await openTab(page, "data");
    await page.getByTestId("detail-binding-kind").selectOption("expression");
    let n = 0;
    const last = new Map<string, string>();
    const savedItem = async () => (await readScreen("product-search")).items.find((i) => i.id === NODE)! as Item & Record<string, unknown>;
    for (const k of kinds) {
      for (const a of actions) {
        n++;
        await back();
        await openTab(page, k.tab);
        const want = await k.type(n);
        await a.run();
        await back();
        await openTab(page, k.tab);
        await expect(k.field(), `${k.name} × ${a.name}`).toHaveValue(want, { timeout: 10000 });
        await expect(page.getByTestId("edit-mode-save"), `${k.name} × ${a.name}: 編集中のまま`).toBeVisible();
        last.set(k.name, want);
        // Ctrl+S の回は、その回の保存の中身に、打った値が入っている (欄の表示が残るだけでなく、保存する前に確定している)
        if (a.name === "Ctrl+S") expect(k.saved(await savedItem()), `${k.name} × Ctrl+S: 保存した JSON`).toBe(want);
      }
    }
    await saveOk(page);
    const s = await readScreen("product-search");
    const it = s.items.find((i) => i.id === NODE)!;
    expect(it.binding?.kind).toBe("expression");
    // 最後に保存した JSON に、5 つの欄すべての最後に打った値が入っている
    for (const k of kinds) expect(k.saved(it as Item & Record<string, unknown>), `${k.name}: 最後に保存した JSON`).toBe(last.get(k.name));
    await endEditing(page);
  });
});
