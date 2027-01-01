/**
 * 承認の控えと、変わった所を見てからの承認 (#1856)。AI が承認を頼む (#1857) ところから通す。
 *
 * 1. AI (MCP) が理由をつけて承認を頼む → ホームの「今日やること」に理由つきで出る → 押すと承認の確認が開く → 承認する (控えが残る)
 * 2. AI (MCP) が、承認済みの画面を 5 か所変える
 * 3. ホームに「承認後の変更」が出る → 1 回押すと、変わった所が 5 か所、番号つきで前と後に並び、図に囲みが出る → その場で承認する
 * 4. 承認の記録は「承認済み」で、変わっていない (承認の控えが、いまの版になる)
 */
import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

const BACKEND_PORT = Number(process.env.HARMONY_E2E_BACKEND_PORT) > 0 ? Number(process.env.HARMONY_E2E_BACKEND_PORT) : 5179;
const KEY = `approval-review-${Date.now()}`;
const SHOTS = process.env.HARMONY_SHOTS_DIR;
let ws: OpenedWorkspace;
let ai: Client;

const asUser = async (page: Page, name: string) => { await page.addInitScript((n) => { try { localStorage.setItem("harmony.userName", n); } catch { /* 保存できない環境 */ } }, name); };
const tool = async (name: string, args: Record<string, unknown>) => {
  const r = await ai.callTool({ name, arguments: args });
  const text = (r.content as Array<{ text: string }>)[0].text;
  expect(r.isError, text).toBeFalsy();
  try { return JSON.parse(text); } catch { return text; }
};
const shot = async (page: Page, name: string) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

test.describe("承認の控えと、変わった所を見てからの承認", () => {
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
    ai = new Client({ name: "e2e-ai", version: "0" });
    await ai.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${BACKEND_PORT}/mcp`)));
    await tool("designer__workspace_open", { path: ws.workspacePath });
  });
  test.afterAll(async () => {
    await ai?.close().catch(() => undefined);
    await cleanupRealWorkspaces([KEY]);
  });

  test("AI が頼む → 承認 → AI が 5 か所変える → 差が 5 か所 → その場で承認", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await asUser(page, "設計者");

    // 1. AI が理由をつけて承認を頼む
    await tool("designer__request_approval", { kind: "screen", id: "product-search", reason: "商品検索の画面を、確かめてください" });
    await ws.gotoActive(page, "/");
    const todayItem = page.getByTestId("today-approval").filter({ hasText: "商品検索" });
    await expect(todayItem).toBeVisible({ timeout: 30000 });
    await expect(page.getByTestId("today-panel")).toContainText("AI: 商品検索の画面を、確かめてください");
    await todayItem.click();
    await expect(page.getByTestId("apr-root")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("apr-request")).toContainText("商品検索の画面を、確かめてください");
    await page.getByTestId("apr-approve").click();
    await expect(page.getByTestId("apr-done-title")).toHaveText("承認しました");
    const snaps = await fs.readdir(path.join(ws.workspacePath, ".harmony-ops", "approval-snapshots"));
    expect(snaps.some((f) => f.startsWith("screen-product-search-"))).toBe(true);
    await page.getByTestId("apr-done-close").click();

    // 2. AI が、承認済みの画面を 5 か所変える
    const part = await tool("designer__get_design_part", { kind: "screen", id: "product-search" });
    const res = await tool("designer__patch_design", {
      kind: "screen", id: "product-search", baseVersion: part.version, apply: true,
      ops: [
        { op: "replace", path: "/items/[id=productCode]/maxLength", value: 10 },
        { op: "insert", path: "/layout/nodes/**[id=storeCode]", where: "after", value: { id: "lowStockOnly", type: "text", props: { text: "在庫が少ないものだけ" } } },
        { op: "replace", path: "/layout/nodes/**[id=searchInventoryButton]/props/label", value: "在庫を調べる" },
        { op: "remove", path: "/layout/nodes/**[id=text5]" },
        { op: "move", from: "/layout/nodes/**[id=cartButton]", path: "/layout/nodes/**[id=text2]" },
      ],
    });
    expect(res.ok ?? true).toBeTruthy();

    // 3. ホームに「承認後の変更」が出る。1 回押すと、変わった所が 5 か所並ぶ
    await ws.gotoActive(page, "/");
    const staleItem = page.getByTestId("today-approval").filter({ hasText: "承認のあとに変わりました" });
    await expect(staleItem).toBeVisible({ timeout: 30000 });
    await staleItem.click();
    await expect(page.getByTestId("apr-heading")).toHaveText("5 か所の変更を承認しますか", { timeout: 15000 });
    const items = page.getByTestId("apr-change");
    await expect(items).toHaveCount(5);
    await expect(page.getByTestId("apr-change-list")).toContainText("項目「商品コード」の最大の文字数を変えた");
    await expect(page.getByTestId("apr-change-list")).toContainText("在庫を調べる");
    await expect(page.getByTestId("apr-change-list")).toContainText("を消した");
    // 前と後: 前の値は消し線、後の値が並ぶ
    await expect(items.filter({ hasText: "商品コード" }).locator("del")).toHaveText("20");
    await expect(items.filter({ hasText: "商品コード" }).locator(".apr-after")).toHaveText("10");
    // 図の囲み (いまの版: 足した・変えた所。前の版: 消した所も)
    await expect(page.getByTestId("apr-figure-after").getByTestId("apr-cloud").first()).toBeVisible({ timeout: 15000 });
    await shot(page, "1856-diff-1440");
    await page.getByTestId("apr-side-before").click();
    await expect(page.getByTestId("apr-figure-before").locator('[data-testid="apr-cloud"]')).not.toHaveCount(0);
    await page.getByTestId("apr-side-after").click();

    await page.getByTestId("apr-approve").click();
    await expect(page.getByTestId("apr-done-title")).toHaveText("承認しました");

    // 4. 承認済みで、変わっていない
    const rec = JSON.parse(await fs.readFile(path.join(ws.workspacePath, "harmony", "approvals.json"), "utf-8").catch(async () => {
      // 1 件 1 ファイルの形のとき
      const dir = path.join(ws.workspacePath, "harmony", "approvals");
      const f = (await fs.readdir(dir)).find((x) => x.includes("product-search"))!;
      return JSON.stringify({ items: [JSON.parse(await fs.readFile(path.join(dir, f), "utf-8"))] });
    }));
    const item = (rec.items as Array<{ id: string; state: string }>).find((x) => x.id === "product-search");
    expect(item?.state).toBe("approved");
    const st = await tool("designer__get_approval_status", { kind: "screen", id: "product-search" });
    expect(st.items[0]).toMatchObject({ status: "approved", hasSnapshot: true });
    await page.getByTestId("apr-done-close").click();
    await ws.gotoActive(page, "/");
    await expect(page.getByTestId("today-approval")).toHaveCount(0, { timeout: 15000 });
  });
});

test.describe("スマホ (390px) で、変わった所を見て、印を付け、戻す・承認する (#1858)", () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: "dark", hasTouch: true });
  const KEY2 = `approval-phone-${Date.now()}`;
  let ws2: OpenedWorkspace;
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws2 = await setupTestWorkspace({ key: KEY2, fromExample: "retail" });
    ai = new Client({ name: "e2e-ai-phone", version: "0" });
    await ai.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${BACKEND_PORT}/mcp`)));
    await tool("designer__workspace_open", { path: ws2.workspacePath });
  });
  test.afterAll(async () => { await ai?.close().catch(() => undefined); await cleanupRealWorkspaces([KEY2]); });

  const noOverflow = async (page: Page) => {
    const r = await page.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      const small: string[] = [];
      for (const b of document.querySelectorAll<HTMLElement>(".apr-root button, .paq button")) {
        const x = b.getBoundingClientRect();
        if (x.width > 0 && x.height > 0 && (x.height < 44 || x.width < 44)) small.push(`${(b.textContent || b.getAttribute("aria-label") || "").trim()} ${Math.round(x.width)}x${Math.round(x.height)}`);
      }
      return { over: document.documentElement.scrollWidth - vw, small };
    });
    expect(r.over).toBeLessThanOrEqual(1);
    expect(r.small).toEqual([]);
  };

  test("入口 → 変わった所を全部見る → 印を付けて戻す → AI が直す → 承認", async ({ page }) => {
    test.setTimeout(150_000);
    await page.addInitScript(() => { try { localStorage.setItem("harmony.appTheme", "dark"); localStorage.setItem("harmony.userName", "設計者"); } catch { /* 保存できない環境 */ } });
    // 承認済みにしてから、AI が 3 か所変えて、承認を頼む
    await tool("designer__request_approval", { kind: "screen", id: "product-search", reason: "最初の承認をお願いします" });
    await ws2.gotoActive(page, "/");
    await page.getByTestId("phone-approval-card").filter({ hasText: "商品検索" }).click();
    await page.getByTestId("apr-to-approve").click();
    await page.getByTestId("apr-approve").click();
    await expect(page.getByTestId("apr-done-title")).toHaveText("承認しました");
    await page.getByTestId("apr-done-close").click();

    const part = await tool("designer__get_design_part", { kind: "screen", id: "product-search" });
    await tool("designer__patch_design", {
      kind: "screen", id: "product-search", baseVersion: part.version, apply: true,
      ops: [
        { op: "replace", path: "/items/[id=productCode]/maxLength", value: 10 },
        { op: "replace", path: "/layout/nodes/**[id=searchInventoryButton]/props/label", value: "在庫を調べる" },
        { op: "remove", path: "/layout/nodes/**[id=text5]" },
      ],
    });
    await tool("designer__request_approval", { kind: "screen", id: "product-search", reason: "商品コードの桁と、ボタンの言葉を直しました" });

    // 入口: 確認を待つ設計が先頭
    await ws2.gotoActive(page, "/");
    const card = page.getByTestId("phone-approval-card").filter({ hasText: "商品検索" });
    await expect(card).toContainText("3 か所", { timeout: 30000 });
    await expect(card).toContainText("商品コードの桁と、ボタンの言葉を直しました");
    await noOverflow(page);
    await shot(page, "phone-0-home");
    await card.click();

    // 変わった所: 図の囲みと下の説明の番号が同じ。全部を順に見る
    await expect(page.getByTestId("apr-current")).toContainText("項目「商品コード」の最大の文字数を変えた", { timeout: 15000 });
    await expect(page.locator('[data-testid="apr-cloud"].is-on')).toHaveAttribute("data-no", "1");
    await noOverflow(page);
    await shot(page, "phone-1-diff");
    await page.getByTestId("apr-next").click();
    await expect(page.locator('[data-testid="apr-cloud"].is-on')).toHaveAttribute("data-no", "2");
    await page.getByTestId("apr-next").click();
    await expect(page.getByTestId("apr-current")).toContainText("を消した");
    await expect(page.getByTestId("apr-next")).toHaveCount(0);

    // 印: 図の部品を押して付ける
    await page.getByTestId("apr-side-after").click();
    await page.getByTestId("apr-figure-after").locator('[data-node-id="productCode"]').click();
    await expect(page.getByTestId("apr-pin")).toContainText("商品コード");
    await page.getByTestId("apr-pin-text").fill("桁は 20 のままにしてください");
    await noOverflow(page);
    await shot(page, "phone-2-pin");
    await page.getByTestId("apr-pin-add").click();
    await expect(page.getByTestId("apr-marks-count")).toHaveText("印 1 件");

    // 承認の画面: 印があるので「印を付けて戻す」が主のボタン
    await page.getByTestId("apr-to-approve").click();
    await expect(page.getByTestId("apr-heading")).toHaveText("3 か所の変更を承認しますか");
    await expect(page.getByTestId("apr-marks")).toContainText("桁は 20 のままにしてください");
    await expect(page.getByTestId("apr-reject-marks")).toHaveClass(/btn-primary/);
    await expect(page.getByTestId("apr-approve")).not.toHaveClass(/btn-primary/);
    await noOverflow(page);
    await shot(page, "phone-3-approve");
    await page.getByTestId("apr-reject-marks").click();
    await expect(page.getByTestId("apr-done-title")).toHaveText("差し戻しました");
    const st = await tool("designer__get_approval_status", { kind: "screen", id: "product-search" });
    expect(st.items[0].status).toBe("rejected");
    await page.getByTestId("apr-done-close").click();

    // AI が直して頼み直す → スマホで承認
    const p2 = await tool("designer__get_design_part", { kind: "screen", id: "product-search" });
    await tool("designer__patch_design", { kind: "screen", id: "product-search", baseVersion: p2.version, apply: true, ops: [{ op: "replace", path: "/items/[id=productCode]/maxLength", value: 20 }] });
    await tool("designer__request_approval", { kind: "screen", id: "product-search", reason: "桁を 20 に戻しました" });
    await ws2.gotoActive(page, "/");
    await page.getByTestId("phone-approval-card").filter({ hasText: "桁を 20 に戻しました" }).click();
    await page.getByTestId("apr-to-approve").click();
    await page.getByTestId("apr-approve").click();
    await expect(page.getByTestId("apr-done-title")).toHaveText("承認しました");
    await expect(page.getByTestId("apr-done")).toContainText("承認");
    await shot(page, "phone-4-approved");
  });
});
