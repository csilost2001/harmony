/**
 * 一覧とリンク (#1650) の E2E: 画面デザイナで書けて、画面の原本に保存されること。
 *
 * - 一覧の部品: 「行を選べる」・「行のリンク」(行き先・引数)。行き先の道の :id が空のうちは、その場で知らせる
 * - 入力の項目: 「一覧の絞り込み (問い合わせの名前)」→ binding.kind = queryParam
 * - 部品: 「この幅では出さない」→ props.hideOn
 * - リンク / ボタン: 行き先を選ぶと引数の欄が出て、渡せない引数を知らせ、入れると props.params に載る
 */
import fs from "node:fs/promises";
import path from "node:path";
import { test, expect, type Page } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

test.describe.configure({ mode: "serial" });

const KEY = `screen-list-nav-${Date.now()}`;
let ws: OpenedWorkspace;
const screenFile = (id: string) => path.join(ws.workspacePath, "harmony", "screens", `${id}.json`);
const readScreen = async (id: string): Promise<any> => JSON.parse(await fs.readFile(screenFile(id), "utf-8"));
const findNode = (nodes: any[], id: string): any => {
  for (const n of nodes ?? []) {
    if (n.id === id) return n;
    const c = findNode(n.children, id);
    if (c) return c;
  }
  return undefined;
};

async function openDesignerEditing(page: Page, screenId: string) {
  await ws.gotoActive(page, `/screen/design/${screenId}`);
  await expect(page.getByTestId("screen-layout-designer")).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId("layout-canvas")).toBeVisible();
  await page.getByTestId("edit-mode-start").click();
  await expect(page.getByTestId("edit-mode-save")).toBeVisible({ timeout: 10000 });
}

async function selectNode(page: Page, id: string) {
  await page.getByTestId(`layout-node-${id}`).click({ position: { x: 5, y: 5 } });
  // 右の詳細は、選んだ部品のもの (部品の ID は「見た目」の「その他」に移したので、詳細の印で見る。#1768)
  await expect(page.getByTestId("layout-inspector")).toHaveAttribute("data-node-id", id);
}

/** 右の詳細のタブを開く (#1768: 見た目 / データ / 動き / チェック) */
async function openTab(page: Page, tab: "look" | "data" | "behavior" | "check") {
  await page.getByTestId(`detail-tab-${tab}`).click();
}

async function discard(page: Page) {
  await page.getByTestId("edit-mode-discard").click();
  // 保存していない変更があるときだけ確認が出る (保存済み (変更なし) の「編集を終える」は確認なしに閲覧へ戻る (#1764))
  const confirm = page.getByTestId("discard-confirm");
  await Promise.race([confirm.waitFor({ state: "visible", timeout: 10000 }), page.getByTestId("edit-mode-start").waitFor({ state: "visible", timeout: 10000 })]).catch(() => undefined);
  if (await confirm.isVisible().catch(() => false)) await confirm.click();
  await expect(page.getByTestId("edit-mode-start")).toBeVisible({ timeout: 10000 });
}

test.describe("一覧とリンク (#1650)", () => {
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.afterEach(async () => { await ws?.resetRuntimeState(); });

  test("一覧の行の選択・行のリンク・絞り込みの入力・幅ごとの出し分けを書いて保存できる @regression", async ({ page }) => {
    await openDesignerEditing(page, "order-list");

    // 一覧: 行を選べる + 行のリンク (受注の出荷 /orders/:id/dispatch)
    await selectNode(page, "orderListRows");
    await openTab(page, "behavior");
    await page.getByTestId("layout-row-selection").check();
    await page.getByTestId("layout-row-link").selectOption("shipment-dispatch");
    const idParam = page.getByTestId("layout-row-link-param-id");
    await expect(idParam).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "「id」に渡す値がありません" })).toBeVisible();
    // 一覧 (画面項目) の指摘も、一覧の部品の欄に出る
    await expect(page.locator(".sld-inline-issue").filter({ hasText: "行のリンクの行き先" })).toBeVisible();
    await idParam.fill("@row.col1");
    await idParam.blur();
    await expect(page.getByRole("alert").filter({ hasText: "「id」に渡す値がありません" })).toHaveCount(0);
    await expect(page.locator(".sld-inline-issue").filter({ hasText: "行のリンクの行き先" })).toHaveCount(0);
    await page.getByTestId("layout-row-link-column").selectOption("col1");

    // 入力の項目: 一覧の絞り込み (問い合わせの名前)
    await selectNode(page, "orderNumberFilter");
    await openTab(page, "data");
    const query = page.locator("#sld-item-query");
    await query.fill("orderNumber");
    await query.blur();

    // 見出し: 狭い幅では出さない
    await selectNode(page, "heading");
    await openTab(page, "look");
    await page.getByTestId("layout-hide-on-narrow").check();
    // 紙面にも印が出る (隠れる幅・行を選べる・行のリンク)
    await expect(page.getByTestId("layout-node-marks-heading").locator('[data-mark="hide"]')).toHaveAttribute("title", /狭い/);
    await expect(page.locator('[data-mark="sel"]')).toHaveCount(1);
    await expect(page.locator('[data-mark="rowlink"]')).toHaveAttribute("title", "行のリンク → shipment-dispatch");

    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => (await readScreen("order-list")).items.find((i: { id: string }) => i.id === "orderListRows")?.presentation?.rowLink, { timeout: 10000 })
      .toEqual({ screenRef: "shipment-dispatch", params: { id: "@row.col1" }, column: "col1" });
    const saved = await readScreen("order-list");
    const list = saved.items.find((i: { id: string }) => i.id === "orderListRows");
    expect(list.presentation.selection).toBe("single");
    expect(saved.items.find((i: { id: string }) => i.id === "orderNumberFilter").binding).toEqual({ kind: "queryParam", path: "orderNumber" });
    expect(findNode(saved.layout.nodes, "heading").props.hideOn).toEqual(["narrow"]);

    await discard(page);
  });

  test("リンクの行き先を選ぶと引数の欄が出て、渡せない引数を知らせ、入れると保存される @regression", async ({ page }) => {
    await openDesignerEditing(page, "dashboard");
    await selectNode(page, "orderListButton");
    await openTab(page, "behavior");
    await page.locator("#sld-screen").selectOption("shipment-dispatch");
    const idParam = page.getByTestId("layout-link-param-id");
    await expect(idParam).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "「id」に渡す値がありません" })).toBeVisible();
    // 画面の要確認にも出る (点検: link-param-missing)
    await expect(page.locator(".sld-inline-issue").filter({ hasText: "「id」に渡す値がありません" })).toBeVisible();

    await idParam.fill("@item.nope");
    await idParam.blur();
    await expect(page.locator(".sld-inline-issue").filter({ hasText: "画面項目「nope」がありません" })).toBeVisible();
    await idParam.fill("1001");
    await idParam.blur();
    await expect(page.locator(".sld-inline-issue")).toHaveCount(0);

    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => findNode((await readScreen("dashboard")).layout.nodes, "orderListButton")?.props, { timeout: 10000 })
      .toMatchObject({ screenRef: "shipment-dispatch", params: { id: "1001" } });

    // 行き先を外すと、引数も消える (画面から消せない引数を残さない)
    await page.locator("#sld-screen").selectOption("");
    await page.getByTestId("edit-mode-save").click();
    await expect.poll(async () => findNode((await readScreen("dashboard")).layout.nodes, "orderListButton")?.props?.params, { timeout: 10000 }).toBeUndefined();
    expect(findNode((await readScreen("dashboard")).layout.nodes, "orderListButton").props.screenRef).toBeUndefined();
    await discard(page);
  });

  test("別の結びつきの入力の項目は、案内のボタンで一覧の絞り込みにできる @regression", async ({ page }) => {
    // 入力の項目 (direction=in) は値の結びつきの欄が出ないので、案内の中のボタンで付け替える
    const orig = await readScreen("order-list");
    const s = structuredClone(orig);
    s.items.find((i: { id: string }) => i.id === "customerNameFilter").binding = { kind: "form", path: "customer.name" };
    await fs.writeFile(screenFile("order-list"), JSON.stringify(s, null, 2));
    try {
      await openDesignerEditing(page, "order-list");
      await selectNode(page, "customerNameFilter");
      await openTab(page, "data");
      await expect(page.getByTestId("sld-item-query-hint")).toBeVisible();
      await page.getByTestId("sld-item-query-apply").click();
      await expect(page.locator("#sld-item-query")).toHaveValue("customerNameFilter");
      await expect(page.getByTestId("sld-item-query-hint")).toHaveCount(0);
      await page.getByTestId("edit-mode-save").click();
      await expect.poll(async () => (await readScreen("order-list")).items.find((i: { id: string }) => i.id === "customerNameFilter")?.binding, { timeout: 10000 })
        .toEqual({ kind: "queryParam", path: "customerNameFilter" });
      await discard(page).catch(() => undefined);
    } finally {
      await fs.writeFile(screenFile("order-list"), JSON.stringify(orig, null, 2));
    }
  });
});
