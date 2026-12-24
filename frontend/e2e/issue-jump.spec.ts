/**
 * 要確認の行の「直す」(#1767): 対象の画面が開き、直す項目・列・工程が選ばれ、欄に印が付く。開いただけでは編集が始まらず、設計は変わらない。
 *
 * ブラウザでしか確かめられない所 (本物の編集画面での選択・続きの行や詳細の展開・欄の印) だけをここで見る。
 * 飛び先の決め方 (指摘の種類ごとの表) は shared の issueJump.test.ts、欄の探し方と選び方は frontend の utils/issueJump.test.ts。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

test.describe.configure({ mode: "serial" });

const KEY = `issue-jump-${Date.now()}`;
let ws: OpenedWorkspace;
const file = (...p: string[]) => path.join(ws.workspacePath, "harmony", ...p);

async function edit(p: string, fn: (doc: any) => void): Promise<void> {
  const doc = JSON.parse(await fs.readFile(p, "utf-8"));
  fn(doc);
  await fs.writeFile(p, JSON.stringify(doc, null, 2));
}

/** 設計の分析の要確認で、文を含む行の「直す」を押す */
async function fix(page: Page, text: string): Promise<void> {
  await ws.gotoActive(page, "/analysis");
  await page.getByTestId("an-tab-issues").click();
  await page.getByTestId("an-issues-severity").selectOption("problems");
  const row = page.getByTestId("an-issues-table").getByRole("row").filter({ hasText: text });
  await expect(row).toHaveCount(1, { timeout: 15000 });
  await row.getByTestId("an-issue-fix").click();
}

test.describe("要確認の「直す」", { tag: ["@regression"] }, () => {
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
    // 同梱のサンプルの複製に、種類の違う指摘を 1 つずつ作る (原本は変えない)
    await edit(file("screens", "cart.json"), (s) => {
      const item = (id: string) => s.items.find((i: { id: string }) => i.id === id);
      item("addQuantity").events = [{ id: "change", handlerFlowId: "no-such-flow" }];
      // 結びつき先の列が無い: 表示の項目 (詳細の「Binding 設定」まで届く) と、入力の項目 (項目を選ぶまで)
      item("cartItemCount").binding = { kind: "tableColumn", ref: { tableId: "cart", columnId: "noSuchCountCol" } };
      item("addProductCode").binding = { kind: "tableColumn", ref: { tableId: "cart", columnId: "noSuchCodeCol" } };
    });
    await edit(file("tables", "product-master.json"), (t) => { delete t.columns.find((c: { id: string }) => c.id === "col-unit-price").scale; });
    await edit(file("process-flows", "cart-add.json"), (f) => { f.actions[0].steps.find((s: { id: string }) => s.id === "step-09").sql = "SELECT COUNT(*) AS \"itemCount\" FROM cart_items WHERE cart_id IN (@ids.map(x => x))"; });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.afterEach(async ({ page }) => { await ws?.resetRuntimeState(page); });

  test("画面項目・テーブルの列・処理フローの工程: 開いて選び、欄に印が付く。編集は始まらず、ファイルは変わらない", async ({ page }) => {
    const before = await Promise.all([file("screens", "cart.json"), file("tables", "product-master.json"), file("process-flows", "cart-add.json")].map((p) => fs.readFile(p, "utf-8")));

    // 画面項目: 画面のデザインで項目を置いた部品が選ばれ、右の詳細の「動き」でイベントの行が開いて「呼ぶ処理フロー」に印
    // (#1768 の PR 3 で、飛び先を項目定義の行から右の詳細の欄に替えた。screen-unified-editor.md 2.7.3)
    await fix(page, "のイベントが呼ぶ処理フロー「no-such-flow」がありません");
    await expect(page).toHaveURL(/\/screen\/design\/cart#item=addQuantity\/events\[0\]\.handlerFlowId$/);
    const inspector = page.locator('[data-testid="layout-inspector"]:visible');
    await expect(inspector).toHaveAttribute("data-node-id", "addQuantity", { timeout: 15000 });
    await expect(page.locator('[data-testid="detail-tab-behavior"]:visible')).toHaveAttribute("aria-selected", "true");
    const itemMark = page.locator("[data-issue-jump]");
    await expect(itemMark).toHaveCount(1, { timeout: 10000 });
    await expect(itemMark).toContainText("呼ぶ処理フロー");
    await expect(inspector.locator('[data-event-index="0"] [data-issue-jump]')).toHaveCount(1);
    await expect(page.locator('[data-testid="edit-mode-start"]:visible')).toBeVisible();

    // 値の出所と保存先: 入出力に関わらず、右の詳細の「データ」の値の出所と保存先に印 (入力の項目にも欄がある。仕様 5.2)
    for (const [text, id] of [["項目「カート点数」の結びつき先", "cartItemCount"], ["項目「商品コード」の結びつき先", "addProductCode"]] as const) {
      await fix(page, text);
      await expect(inspector, id).toHaveAttribute("data-node-id", id, { timeout: 15000 });
      await expect(page.locator('[data-testid="detail-tab-data"]:visible'), id).toHaveAttribute("aria-selected", "true");
      const bindMark = page.locator('[data-detail-field="binding"][data-issue-jump]');
      await expect(bindMark, id).toHaveCount(1, { timeout: 10000 });
      await expect(bindMark, id).toContainText("値の出所と保存先");
    }

    // テーブルの列: 列が選ばれ、列の詳細が開いて「スケール」に印
    await fix(page, "カラム「unit_price」の DECIMAL に小数の桁数がありません");
    await expect(page).toHaveURL(/\/table\/edit\/product-master#column=col-unit-price\/scale$/);
    await expect(page.locator('.columns-data-list [data-row-id="col-unit-price"]')).toHaveAttribute("aria-selected", "true", { timeout: 15000 });
    await expect(page.getByTestId("column-detail")).toContainText("unit_price");
    const colMark = page.locator("[data-issue-jump]");
    await expect(colMark).toHaveCount(1, { timeout: 10000 });
    await expect(colMark).toContainText("スケール");
    await expect(page.locator('[data-testid="edit-mode-start"]:visible')).toBeVisible();

    // 処理フローの工程: 今の表示のまま工程が選ばれ (閉じたカードは開く)、工程の SQL の欄に印。開いたことは、どこにも覚えない
    const remembered = () => page.evaluate(() => Object.fromEntries(Object.entries(localStorage).filter(([k]) => /expand|collapse|fold|level|step|flowView|outline/i.test(k))));
    // 基準は、処理フローを普通に開いたあと (開くと、編集の詳しさの既定を覚える。飛び先とは関係ない)
    await ws.gotoActive(page, "/process-flow/edit/cart-add");
    await expect(page.locator('[data-deeplink="step:step-09"]')).toBeVisible({ timeout: 15000 });
    const rememberedBefore = await remembered();
    await fix(page, "SQL の中に JavaScript の式");
    await expect(page).toHaveURL(/\/process-flow\/edit\/cart-add#step=step-09\/sql&in=act-001$/);
    const stepMark = page.locator('[data-deeplink="step:step-09"] [data-field-path="sql"][data-issue-jump]');
    await expect(stepMark).toHaveCount(1, { timeout: 15000 });
    await expect(page.locator('.step-card.selected[data-step-id="step-09"]')).toBeVisible();
    expect(await remembered()).toEqual(rememberedBefore);
    await expect(page.locator('[data-testid="edit-mode-start"]:visible')).toBeVisible();

    // ほかの所を押すと、印が外れる
    await page.locator("body").click({ position: { x: 5, y: 5 } });
    await expect(page.locator("[data-issue-jump]")).toHaveCount(0);

    // どこへ飛んでも、設計のファイルは変わらない
    const after = await Promise.all([file("screens", "cart.json"), file("tables", "product-master.json"), file("process-flows", "cart-add.json")].map((p) => fs.readFile(p, "utf-8")));
    expect(after).toEqual(before);
  });
});
