/**
 * 画面の設計を 1 つの画面・1 つの編集にまとめた (#1768 仕様 docs/spec/screen-unified-editor.md 4.2・4.7・6.2) の E2E。
 *
 * - E2E-6: デザインと表で見るの行き来で、続き・上書きの窓が出ず、片方の変更がもう片方にすぐ出る。元に戻す・やり直しが通して効く。
 *   1 つの画面にタブは 1 つ。打ちかけの欄 (Enter を押さず・欄から出ない) は、切り替え・Ctrl+S・別のタブへ移る・戻るボタンで消えない
 * - E2E-7a: 保存の直後 (応答の前) に打った変更は残る
 * - E2E-7b: 通信が切れて戻る・読み込み直す: 切れている間に打った変更も、ブラウザの下書きの続きも失わない
 * - E2E-7c: 同じ人の 2 つのタブ: 後から保存する側に上書き確認 (表示の行き来の緩めは、タブをまたいでは使わない)
 * - E2E-7d: 見ているだけの人: 表示の切り替えはでき、編集はできない。編集中の人の変更は残る
 * - E2E-7e: 別の人の保存: 後から保存する側に上書き確認。キャンセルで変更が残る
 * - 条件 11: AI (MCP) などの、編集セッションを通らない書き込みは、開いている画面 (デザイン・表で見るのどちらにも) に出る。
 *   保存していない変更があれば帯が出て、帯を閉じて保存しても上書き確認になる (AI の変更を黙って上書きしない。X-09)
 * - E2E-7f: 直す前の版で作った 2 つの下書き (デザイン・項目定義): どちらも失わず、選ぶ窓で 1 つを選んで続けられる。
 *   続けても前の版の下書きは保存が済むまで残る
 */
import { test, expect, type Page, type Browser } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";
import { attachAsViewer } from "./helpers/editSessionDropdown";

test.describe.configure({ mode: "serial" });

const KEY = `screen-unified-${Date.now()}`;
const SCREEN = "product-search";
let ws: OpenedWorkspace;

const START = (p: Page) => p.getByTestId("edit-mode-start");
const SAVE = (p: Page) => p.getByTestId("edit-mode-save");
const label = (p: Page, row: number) => p.locator(`input[aria-label="行${row}の項目名"]`);
const idField = (p: Page, row: number) => p.locator(`input[aria-label="行${row}の項目 ID"]`);
const screenFile = () => path.join(ws.workspacePath, "harmony", "screens", `${SCREEN}.json`);
const readScreen = async () => JSON.parse(await fs.readFile(screenFile(), "utf-8")) as { items: Array<{ id: string; label: string }>; layout: { nodes: unknown[] }; refreshIntervalSeconds?: number };

async function openItems(p: Page) {
  await ws.gotoActive(p, `/screen/items/${SCREEN}`);
  await expect(p.locator(".screen-items-table")).toBeVisible({ timeout: 15000 });
}
async function openDesign(p: Page) {
  await ws.gotoActive(p, `/screen/design/${SCREEN}`);
  await expect(p.getByTestId("screen-layout-designer")).toBeVisible({ timeout: 15000 });
}
async function startEditing(p: Page) {
  await START(p).click();
  await expect(SAVE(p)).toBeVisible({ timeout: 10000 });
}
async function toDesign(p: Page) {
  await p.getByTestId("screen-view-design").click();
  await expect(p.getByTestId("screen-layout-designer")).toBeVisible({ timeout: 10000 });
  await expect(p).toHaveURL(new RegExp(`/screen/design/${SCREEN}`));
}
async function toItems(p: Page) {
  await p.getByTestId("screen-view-items").click();
  await expect(p.locator(".screen-items-table")).toBeVisible({ timeout: 10000 });
  await expect(p).toHaveURL(new RegExp(`/screen/items/${SCREEN}`));
}
/** 表で見るを開く (デザインなら切り替える。別のタブならこの画面のタブへ) */
async function goToItems(p: Page) {
  if (!(await p.locator(".tabbar-tab.active .tabbar-tab-label", { hasText: "商品検索" }).count())) await p.locator(".tabbar-tab-label", { hasText: "商品検索" }).first().click();
  if (!(await p.locator(".screen-items-table").isVisible())) await toItems(p);
}
/** 続き・上書きの窓や帯が出ていない */
async function expectNoPrompt(p: Page, where: string) {
  await p.waitForTimeout(1200);
  await expect(p.getByTestId("resume-banner"), `${where}: 続きの帯`).toHaveCount(0);
  await expect(p.getByTestId("legacy-banner"), `${where}: 前の版の続きの帯`).toHaveCount(0);
  await expect(p.getByTestId("overwrite-confirm-btn"), `${where}: 上書き確認`).toHaveCount(0);
  await expect(p.locator(".edit-mode-modal-backdrop"), `${where}: 窓`).toHaveCount(0);
}
async function saveOk(p: Page) {
  await SAVE(p).click();
  await expect(p.getByTestId("edit-mode-save-status").first()).toContainText("原本と同じ", { timeout: 10000 });
  await expect(p.getByTestId("overwrite-confirm-btn")).toHaveCount(0);
}
/** 1 つの画面のタブの数 */
const screenTabs = (p: Page, name: string) => p.locator(".tabbar-tab-label", { hasText: name });

async function twoPeople(browser: Browser) {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const a = await ctxA.newPage();
  const b = await ctxB.newPage();
  return { a, b, close: async () => { await ctxA.close(); await ctxB.close(); } };
}

test.describe("画面の設計を 1 つの編集にまとめる (#1768)", { tag: ["@regression"] }, () => {
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.afterEach(async () => { await ws?.resetRuntimeState(); });

  test("E2E-6: デザインと表で見るの行き来で窓が出ず、片方の変更がもう片方にすぐ出る。元に戻す・やり直しが通して効き、1 回の保存で両方が書ける", async ({ page }) => {
    test.setTimeout(120_000);
    await openDesign(page);
    await startEditing(page);
    // デザインで部品 (区切り線) を足す
    await page.getByTestId("layout-part-divider").click();
    await expect(page.locator('[data-node-id] .lc-divider, .sld-center hr').first()).toBeVisible({ timeout: 5000 }).catch(() => undefined);
    // 表で見るへ: 編集中のまま。窓は出ない。タブは 1 つのまま
    await toItems(page);
    await expect(SAVE(page)).toBeVisible();
    await expectNoPrompt(page, "表で見るへ移ったとき");
    await expect(screenTabs(page, "商品検索")).toHaveCount(1);
    // 表で見るで項目名を変える → デザインにすぐ出る
    await label(page, 1).fill("商品コード (E2E-6)");
    await label(page, 1).blur();
    await toDesign(page);
    await expectNoPrompt(page, "デザインへ戻ったとき");
    await expect(page.locator(".sld-center").getByText("商品コード (E2E-6)").first()).toBeVisible({ timeout: 5000 });
    // 元に戻す (表の変更 → デザインの変更の順に戻る)・やり直し
    await page.getByTestId("editor-header-undo").click();
    await expect(page.locator(".sld-center").getByText("商品コード (E2E-6)")).toHaveCount(0);
    await toItems(page);
    await expect(label(page, 1)).toHaveValue("商品コード");
    await page.getByTestId("editor-header-redo").click();
    await expect(label(page, 1)).toHaveValue("商品コード (E2E-6)");
    // 1 回の保存で、配置 (区切り線) と項目の両方が書ける。上書き確認は出ない
    await saveOk(page);
    const saved = await readScreen();
    expect(saved.items[0].label).toBe("商品コード (E2E-6)");
    expect(JSON.stringify(saved.layout)).toContain("divider");
    await expectNoPrompt(page, "保存したあと");
  });

  test("E2E-6: 打ちかけの欄 (Enter を押さず、欄から出ない) は、切り替え・Ctrl+S・別のタブへ移る・戻るボタンで消えない", async ({ page }) => {
    test.setTimeout(150_000);
    /** 欄の終わりに打つ (Enter を押さず、欄からも出ない) */
    const typeAtEnd = async (field: ReturnType<typeof label>, text: string) => {
      await field.click();
      await field.press("End");
      await field.pressSequentially(text);
      await expect(field).toBeFocused();
    };
    // 戻るボタンを試すため、アプリの中の履歴を作る: テーブル一覧から Ctrl+K で画面を「表で見る」で開く
    await ws.gotoActive(page, "/table/list");
    await expect(page.locator(".tabbar-tab-label", { hasText: "テーブル一覧" })).toBeVisible({ timeout: 15000 });
    await page.keyboard.press("Control+k");
    await page.getByTestId("quick-open-input").fill("商品検索");
    await page.getByTestId("quick-open-item").filter({ hasText: /表で見る/ }).first().click();
    await expect(page.locator(".screen-items-table")).toBeVisible({ timeout: 15000 });
    await startEditing(page);
    const before = await readScreen();
    // 1) 項目名を打って、欄から出ずに「デザイン」へ → 戻ると残っている
    await typeAtEnd(label(page, 2), "X");
    await page.getByTestId("screen-view-design").click();
    await expect(page.getByTestId("screen-layout-designer")).toBeVisible({ timeout: 10000 });
    await toItems(page);
    await expect(label(page, 2)).toHaveValue(`${before.items[1].label}X`);
    // 2) 項目 ID を打って、欄から出ずに Ctrl+S → 改名が確定した中身で保存される
    await typeAtEnd(idField(page, 3), "2");
    await page.keyboard.press("Control+s");
    await expect(page.getByTestId("edit-mode-save-status").first()).toContainText("原本と同じ", { timeout: 10000 });
    expect((await readScreen()).items.map((i) => i.id)).toContain(`${before.items[2].id}2`);
    // 3) 項目名を打って、欄から出ずに別のアプリのタブ (テーブル一覧) へ移り、戻る
    await typeAtEnd(label(page, 1), "Y");
    await page.locator(".tabbar-tab-label", { hasText: "テーブル一覧" }).first().click();
    await expect(page.locator(".screen-items-table")).toHaveCount(0);
    await page.locator(".tabbar-tab-label", { hasText: "商品検索" }).first().click();
    await expect(label(page, 1)).toHaveValue(`${before.items[0].label}Y`, { timeout: 10000 });
    await expect(SAVE(page)).toBeVisible();
    // 4) 項目名を打って、欄から出ずにブラウザの「戻る」(テーブル一覧へ) → 「進む」で戻る
    await typeAtEnd(label(page, 4), "Z");
    await page.goBack();
    await expect(page).toHaveURL(/\/table\/list/, { timeout: 10000 });
    await page.goForward();
    await expect(page).toHaveURL(new RegExp(`/screen/items/${SCREEN}`), { timeout: 10000 });
    await expect(label(page, 4)).toHaveValue(`${before.items[3].label}Z`, { timeout: 10000 });
    await expect(SAVE(page)).toBeVisible();
    // 5) 右の詳細 (デザイン) の欄: 読み直しの間隔を打って、欄から出ずに「表で見る」へ → 戻ると残る
    await toDesign(page);
    await page.keyboard.press("Escape");
    const interval = page.getByTestId("screen-refresh-interval");
    await interval.click();
    await interval.fill("45");
    await page.getByTestId("screen-view-items").click();
    await expect(page.locator(".screen-items-table")).toBeVisible({ timeout: 10000 });
    await toDesign(page);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("screen-refresh-interval")).toHaveValue("45");
    await saveOk(page);
    const saved = await readScreen();
    expect(saved.refreshIntervalSeconds).toBe(45);
    expect(saved.items.map((i) => i.label)).toEqual(expect.arrayContaining([`${before.items[0].label}Y`, `${before.items[1].label}X`, `${before.items[3].label}Z`]));
  });

  test("E2E-6: 行を動かして 1 秒ほど待っても、項目 ID は隣の ID に替わらない。行き来しても、選んだ項目は同じ項目のまま", async ({ page }) => {
    test.setTimeout(90_000);
    await openItems(page);
    await startEditing(page);
    const ids = async () => page.locator('input[aria-label$="の項目 ID"]').evaluateAll((els) => els.map((e) => (e as HTMLInputElement).value));
    const before = await ids();
    // 1 行目 (商品コード) を Alt+↓ で 1 つ下へ
    await label(page, 1).click();
    await page.keyboard.press("Alt+ArrowDown");
    await page.waitForTimeout(1000);
    const moved = [before[1], before[0], ...before.slice(2)];
    expect(await ids()).toEqual(moved);
    // デザインへ行って戻っても、ID は替わらない (欄は行の番号でなく項目で見る)
    await toDesign(page);
    await page.waitForTimeout(1000);
    await toItems(page);
    await page.waitForTimeout(1000);
    expect(await ids()).toEqual(moved);
    // 元に戻すで順だけが戻り、ID は替わらない
    await page.getByTestId("editor-header-undo").click();
    await page.waitForTimeout(1000);
    expect(await ids()).toEqual(before);
    expect((await readScreen()).items.map((i) => i.id)).toEqual(before);
    await page.getByTestId("edit-mode-discard").click();
    if (await page.getByTestId("discard-confirm").isVisible({ timeout: 1500 }).catch(() => false)) await page.getByTestId("discard-confirm").click();
    await expect(START(page)).toBeVisible({ timeout: 10000 });
  });

  // ── 打ちかけの欄の種類 × 4 つの操作 (切り替え・Ctrl+S・別のアプリのタブ・戻るボタン) ─────────────────────
  // 欄の種類: 項目 ID・項目名・数値 (最大長)・選択 (方向)・右の詳細 (デザインの、読み直しの間隔)。どれも Enter を押さず、欄から出ずに操作する
  test("E2E-6: 打ちかけの欄は、欄の種類 (ID・名前・数値・選択・右の詳細) ごとに、切り替え・Ctrl+S・別のアプリのタブ・戻るボタンのどれでも消えない", async ({ page }) => {
    test.setTimeout(300_000);
    await ws.gotoActive(page, "/table/list");
    await expect(page.locator(".tabbar-tab-label", { hasText: "テーブル一覧" })).toBeVisible({ timeout: 15000 });
    await page.keyboard.press("Control+k");
    await page.getByTestId("quick-open-input").fill("商品検索");
    await page.getByTestId("quick-open-item").filter({ hasText: /表で見る/ }).first().click();
    await expect(page.locator(".screen-items-table")).toBeVisible({ timeout: 15000 });
    await startEditing(page);

    type Kind = { name: string; view: "items" | "design"; field: () => ReturnType<Page["locator"]>; type: (n: number) => Promise<string> };
    const atEnd = async (f: ReturnType<Page["locator"]>, text: string) => { await f.click(); await f.press("End"); await f.pressSequentially(text); await expect(f).toBeFocused(); return (await f.inputValue()); };
    const kinds: Kind[] = [
      // 参照の無い項目 (照会日時)。ID は数字を足していく
      { name: "項目 ID", view: "items", field: () => idField(page, 3), type: (n) => atEnd(idField(page, 3), String(n)) },
      { name: "項目名", view: "items", field: () => label(page, 1), type: (n) => atEnd(label(page, 1), String(n)) },
      { name: "数値 (最大長)", view: "items", field: () => page.locator('input[aria-label="行2の最大桁"]'), type: async (n) => { const f = page.locator('input[aria-label="行2の最大桁"]'); await f.click(); await f.fill(String(10 + n)); await expect(f).toBeFocused(); return String(10 + n); } },
      { name: "選択 (方向)", view: "items", field: () => page.locator('select[aria-label="行4の入出力"]'), type: async () => { const f = page.locator('select[aria-label="行4の入出力"]'); await f.focus(); await f.press("ArrowDown"); await expect(f).toBeFocused(); return f.inputValue(); } },
      { name: "右の詳細 (読み直しの間隔)", view: "design", field: () => page.getByTestId("screen-refresh-interval"), type: async (n) => { const f = page.getByTestId("screen-refresh-interval"); await f.click(); await f.fill(String(20 + n)); await expect(f).toBeFocused(); return String(20 + n); } },
    ];
    const goView = async (v: "items" | "design") => {
      if (v === "items") { if (!(await page.locator(".screen-items-table").isVisible())) await toItems(page); }
      else { if (!(await page.getByTestId("screen-layout-designer").isVisible())) await toDesign(page); await page.keyboard.press("Escape"); }
    };
    const actions: Array<{ name: string; run: (k: Kind) => Promise<void> }> = [
      { name: "切り替え", run: async (k) => { await page.getByTestId(k.view === "items" ? "screen-view-design" : "screen-view-items").click(); await page.waitForTimeout(600); await goView(k.view); } },
      { name: "Ctrl+S", run: async () => { await page.keyboard.press("Control+s"); await expect(page.getByTestId("edit-mode-save-status").first()).toContainText("原本と同じ", { timeout: 10000 }); } },
      { name: "別のアプリのタブ", run: async (k) => { await page.locator(".tabbar-tab-label", { hasText: "テーブル一覧" }).first().click(); await page.waitForTimeout(600); await page.locator(".tabbar-tab-label", { hasText: "商品検索" }).first().click(); await goView(k.view); } },
      { name: "戻るボタン", run: async (k) => { await page.goBack(); await expect(page).toHaveURL(/\/table\/list/, { timeout: 10000 }); await page.waitForTimeout(600); await page.goForward(); await expect(page).toHaveURL(new RegExp(`/screen/${k.view}/${SCREEN}`), { timeout: 10000 }); await goView(k.view); } },
    ];
    let n = 0;
    for (const k of kinds) {
      for (const a of actions) {
        n++;
        await goView(k.view);
        const want = await k.type(n);
        await a.run(k);
        await expect(k.field(), `${k.name} × ${a.name}`).toHaveValue(want, { timeout: 10000 });
        await expect(SAVE(page), `${k.name} × ${a.name}: 編集中のまま`).toBeVisible();
        if (a.name === "Ctrl+S") {
          const saved = await readScreen() as unknown as { items: Array<Record<string, unknown>>; refreshIntervalSeconds?: number };
          const json = JSON.stringify(saved);
          expect(json, `${k.name} × Ctrl+S: 保存した中身に入っている`).toContain(k.name === "数値 (最大長)" || k.name.startsWith("右の詳細") ? `${want}` : `"${want}"`);
        }
      }
    }
    // 最後に保存し、項目 ID の改名で部品の参照も付け替わっていること (部品が無い項目を指さない)
    await saveOk(page);
    const saved = await readScreen() as unknown as { items: Array<{ id: string }>; layout: unknown };
    const ids = new Set(saved.items.map((i) => i.id));
    const refs = [...JSON.stringify(saved.layout).matchAll(/"itemRef":"([^"]+)"/g)].map((m) => m[1]);
    for (const r of refs) expect(ids.has(r), `部品の itemRef ${r} が項目にある`).toBe(true);
  });

  // ── 項目 ID の参照の確かめの答えが遅いとき (#1768 の X-10): 答えの前に表で見るが外れる道 4 つ × 参照あり / なし ─────
  for (const refs of [2, 0]) {
    test(`項目 ID を打って欄から出ずに、参照の確かめの答え (遅い・参照 ${refs} 件) の前に、切り替え・別のアプリのタブ・戻る / 進む・Ctrl+K で同じ画面のデザインを開いても、参照を置き去りにしない`, async ({ page }) => {
      test.setTimeout(240_000);
      // 参照の確かめの答えを 900ms 遅らせ、参照の数を決める (サーバへは送らない)
      await page.routeWebSocket(/.*/, (route) => {
        const server = route.connectToServer();
        route.onMessage((m) => {
          try {
            const msg = JSON.parse(String(m)) as { type?: string; id?: string; method?: string };
            if (msg.type === "request" && msg.method === "checkScreenItemRefs") {
              setTimeout(() => route.send(JSON.stringify({ type: "response", id: msg.id, result: refs
                ? { affectedProcessFlows: [{ id: "inventory-by-store-lookup", name: "店舗在庫照会", refCount: refs }], totalRefs: refs }
                : { affectedProcessFlows: [], totalRefs: 0 } })), 900);
              return;
            }
          } catch { /* JSON でない */ }
          server.send(m);
        });
        server.onMessage((m) => route.send(m));
      });
      await ws.gotoActive(page, "/table/list");
      await expect(page.locator(".tabbar-tab-label", { hasText: "テーブル一覧" })).toBeVisible({ timeout: 15000 });
      await page.keyboard.press("Control+k");
      await page.getByTestId("quick-open-input").fill("商品検索");
      await page.getByTestId("quick-open-item").filter({ hasText: /表で見る/ }).first().click();
      await expect(page.locator(".screen-items-table")).toBeVisible({ timeout: 15000 });
      await startEditing(page);
      const paths: Array<{ name: string; leave: () => Promise<void>; back: () => Promise<void> }> = [
        { name: "切り替え", leave: async () => { await page.getByTestId("screen-view-design").click(); }, back: async () => undefined },
        { name: "別のアプリのタブ", leave: async () => { await page.locator(".tabbar-tab-label", { hasText: "テーブル一覧" }).first().click(); }, back: async () => { await page.waitForTimeout(1500); await page.locator(".tabbar-tab-label", { hasText: "商品検索" }).first().click(); } },
        { name: "戻る / 進む", leave: async () => { await page.goBack(); }, back: async () => { await page.waitForTimeout(1500); await page.goForward(); } },
        { name: "Ctrl+K で同じ画面のデザイン", leave: async () => { await page.keyboard.press("Control+k"); await page.getByTestId("quick-open-input").fill("商品検索"); await page.getByTestId("quick-open-item").filter({ hasNotText: /表で見る/ }).filter({ hasText: "商品検索" }).first().click(); }, back: async () => undefined },
      ];
      let n = 0;
      for (const p of paths) {
        n++;
        await goToItems(page);
        const before = await idField(page, 2).inputValue();
        const typed = `${before}${n}`;
        await idField(page, 2).click();
        await idField(page, 2).press("End");
        await idField(page, 2).pressSequentially(String(n));
        await p.leave();
        await p.back();
        if (refs) {
          // 表で見るに留まり (戻ったときに) 改名の確認が出る。やめると ID は元に戻る
          await expect(page.getByTestId("pending-rename-cancel"), `${p.name}: 改名の確認`).toBeVisible({ timeout: 10000 });
          await expect(page.locator(".screen-items-table")).toBeVisible();
          await page.getByTestId("pending-rename-cancel").click();
          await expect(idField(page, 2)).toHaveValue(before);
        } else {
          // 付け替えが済んでから外れる: 保存すると、項目も部品の参照も新しい ID
          await goToItems(page);
          await expect(idField(page, 2), `${p.name}: 打った ID`).toHaveValue(typed, { timeout: 10000 });
          await saveOk(page);
          const saved = await readScreen() as unknown as { items: Array<{ id: string }>; layout: unknown };
          expect(saved.items.map((i) => i.id), p.name).toContain(typed);
          const layoutJson = JSON.stringify(saved.layout);
          expect(layoutJson, `${p.name}: 部品の参照も新しい ID`).toContain(`"itemRef":"${typed}"`);
          expect(layoutJson, `${p.name}: 古い ID を指す部品が残らない`).not.toContain(`"itemRef":"${before}"`);
        }
      }
    });
  }

  test("E2E-7a: 保存の応答の前に打った変更は、保存済みと扱わず残る", async ({ page }) => {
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
    await openItems(page);
    await startEditing(page);
    await label(page, 1).fill("保存した名前");
    await label(page, 1).blur();
    await SAVE(page).click();
    await label(page, 2).fill("応答の前に打った名前");
    await label(page, 2).blur();
    await expect(page.getByText("保存しました").first()).toBeVisible({ timeout: 10000 });
    await expect(label(page, 2)).toHaveValue("応答の前に打った名前");
    await expect(page.getByTestId("edit-mode-discard")).toContainText("破棄");
    // デザインに移っても、同じ変更が残っている
    await toDesign(page);
    await expect(page.getByTestId("edit-mode-discard")).toContainText("破棄");
    await toItems(page);
    await saveOk(page);
  });

  test("E2E-7b: 通信が切れて戻っても、切れている間に打った変更を保存できる。読み込み直しても、ブラウザの下書きで続けられる", async ({ page }) => {
    test.setTimeout(120_000);
    const routes: Array<{ close: () => Promise<void> }> = [];
    await page.routeWebSocket(/.*/, (route) => {
      const server = route.connectToServer();
      route.onMessage((m) => server.send(m));
      server.onMessage((m) => route.send(m));
      routes.push(route);
    });
    await openItems(page);
    await startEditing(page);
    await label(page, 1).fill("切れる前の名前");
    await label(page, 1).blur();
    await page.waitForTimeout(800);
    // 通信を切る (接続を閉じる。画面はつなぎ直す)
    await routes.at(-1)!.close();
    await label(page, 2).fill("切れている間の名前");
    await label(page, 2).blur();
    await expect.poll(() => routes.length, { timeout: 15000 }).toBeGreaterThan(1);
    // つなぎ直して、ワークスペースを開き直し、下書きを送り直すまで待つ
    await page.waitForFunction(() => (window as unknown as { __mcpBridge?: { getStatus?: () => string } }).__mcpBridge?.getStatus?.() === "connected", undefined, { timeout: 20000 });
    await page.waitForTimeout(2500);
    // つなぎ直したとき、ワークスペースを開き直して画面を開き直すことがある (今のアプリの動き)。そのときは「前回の編集の続き」の帯で続ける
    if (await page.getByTestId("resume-banner").isVisible().catch(() => false)) {
      await page.getByTestId("resume-continue").click();
      await expect(SAVE(page)).toBeVisible({ timeout: 10000 });
    }
    await expect(label(page, 1)).toHaveValue("切れる前の名前");
    await expect(label(page, 2)).toHaveValue("切れている間の名前");
    await saveOk(page);
    const saved = await readScreen();
    expect(saved.items[0].label).toBe("切れる前の名前");
    expect(saved.items[1].label).toBe("切れている間の名前");
    // 保存していない変更を残して読み込み直す (サーバを起動し直したのと同じく、ブラウザの下書きで続ける)
    await label(page, 3).fill("読み込み直す前の名前");
    await label(page, 3).blur();
    await page.waitForTimeout(800);
    await page.reload();
    await expect(page.getByTestId("resume-banner")).toBeVisible({ timeout: 15000 });
    await page.getByTestId("resume-continue").click();
    await expect(SAVE(page)).toBeVisible({ timeout: 10000 });
    await expect(label(page, 3)).toHaveValue("読み込み直す前の名前", { timeout: 10000 });
    await toDesign(page);
    await toItems(page);
    await expect(label(page, 3)).toHaveValue("読み込み直す前の名前");
    await saveOk(page);
  });

  test("E2E-7c: 同じ人の 2 つのタブ (片方はデザイン・片方は表で見る): 後から保存する側に上書き確認。キャンセルで変更が残る", async ({ page }) => {
    test.setTimeout(120_000);
    const tabB = await page.context().newPage();
    try {
      await openItems(page);
      await openDesign(tabB);
      await startEditing(page);
      await startEditing(tabB);
      await label(page, 1).fill("タブ A の名前");
      await label(page, 1).blur();
      await tabB.getByTestId("layout-part-divider").click();
      await page.waitForTimeout(600);
      await saveOk(page);
      // B は表示を行き来しても、タブをまたいだ緩めは使わない: 保存は上書き確認
      await toItems(tabB);
      await toDesign(tabB);
      await SAVE(tabB).click();
      await expect(tabB.getByTestId("overwrite-confirm-btn")).toBeVisible({ timeout: 10000 });
      await tabB.getByTestId("save-conflict-cancel").click();
      await expect(tabB.getByTestId("edit-mode-discard")).toContainText("破棄");
      expect((await readScreen()).items[0].label).toBe("タブ A の名前");
    } finally {
      await tabB.close();
    }
  });

  test("E2E-7d: 見ているだけの人は表示を切り替えられ、編集はできない。編集中の人の変更は残る", async ({ browser }) => {
    test.setTimeout(120_000);
    const { a, b, close } = await twoPeople(browser);
    try {
      await openItems(a);
      await startEditing(a);
      await label(a, 1).fill("編集中の人の名前");
      await label(a, 1).blur();
      await a.waitForTimeout(800);
      await openDesign(b);
      await attachAsViewer(b);
      await b.keyboard.press("Escape");
      // 見ている人: 切り替えはできる (編集ではない)。表で見るでは書けない
      await toItems(b);
      await expect(label(b, 1)).toHaveValue("編集中の人の名前", { timeout: 10000 });
      await expect(label(b, 1)).toBeDisabled();
      await expect(b.getByTestId("edit-mode-save")).toHaveCount(0);
      await toDesign(b);
      await b.reload();
      await expect(b.getByTestId("resume-banner")).toHaveCount(0);
      // 編集中の人の変更は残り、保存できる
      await expect(label(a, 1)).toHaveValue("編集中の人の名前");
      await saveOk(a);
    } finally {
      await close();
    }
  });

  test("E2E-7e: 別の人の保存のあと、後から保存する側に上書き確認。キャンセルで変更が残る", async ({ browser }) => {
    test.setTimeout(120_000);
    const { a, b, close } = await twoPeople(browser);
    try {
      await openItems(a);
      await openDesign(b);
      await startEditing(a);
      await startEditing(b);
      await label(a, 1).fill("A の名前");
      await label(a, 1).blur();
      await toItems(b);
      await label(b, 2).fill("B の名前");
      await label(b, 2).blur();
      await a.waitForTimeout(600);
      await saveOk(a);
      await SAVE(b).click();
      await expect(b.getByTestId("overwrite-confirm-btn")).toBeVisible({ timeout: 10000 });
      await b.getByTestId("save-conflict-cancel").click();
      await expect(label(b, 2)).toHaveValue("B の名前");
      expect((await readScreen()).items[1].label).not.toBe("B の名前");
    } finally {
      await close();
    }
  });

  test("条件 11: 編集セッションを通らない書き込み (AI の MCP と同じ道) は、開いている画面のどちらの表示にも出る。保存していない変更があれば、保存は上書き確認", async ({ page }) => {
    test.setTimeout(120_000);
    const writeOutside = async (label0: string) => {
      // backend 自身の書き込みの直後 (1.5 秒) の変化は、自分の書き込みとみなされる (externalChanges.ts の SELF_WINDOW_MS)。間をあける
      await page.waitForTimeout(2000);
      const cur = JSON.parse(await fs.readFile(screenFile(), "utf-8")) as { items: Array<{ label: string }> } & Record<string, unknown>;
      cur.items[0].label = label0;
      await fs.writeFile(screenFile(), JSON.stringify(cur, null, 2), "utf-8");
    };
    await openItems(page);
    // 閲覧中 (変更なし): 外の書き込みを読み直して出す。デザインにも出る
    await writeOutside("AI が直した名前");
    await expect(label(page, 1)).toHaveValue("AI が直した名前", { timeout: 15000 });
    await toDesign(page);
    await expect(page.locator(".sld-center").getByText("AI が直した名前").first()).toBeVisible({ timeout: 10000 });
    // 編集中で保存していない変更がある: 帯が出る。閉じて保存しても、上書き確認になる
    await toItems(page);
    await startEditing(page);
    await label(page, 2).fill("人の変更");
    await label(page, 2).blur();
    await page.waitForTimeout(600);
    await writeOutside("AI がもう一度直した名前");
    await expect(page.locator(".server-change-banner")).toBeVisible({ timeout: 15000 });
    await page.locator(".server-change-banner .scb-btn-dismiss").click();
    await SAVE(page).click();
    await expect(page.getByTestId("overwrite-confirm-btn")).toBeVisible({ timeout: 10000 });
    await page.getByTestId("save-conflict-cancel").click();
    await expect(label(page, 2)).toHaveValue("人の変更");
    expect((await readScreen()).items[0].label).toBe("AI がもう一度直した名前");
  });

  test("E2E-7f: 直す前の版で作った 2 つの下書き (デザイン・項目定義) は、どちらも失わず、選ぶ窓で選んで続けられる。続けても前の版の下書きは保存が済むまで残る", async ({ page }) => {
    test.setTimeout(120_000);
    await openItems(page);
    // 前の版の 2 つの画面が書いた下書きの形 (文書全体: items・layout。開いたときの原本の更新日時つき)
    const full = JSON.parse(await fs.readFile(screenFile(), "utf-8")) as { updatedAt: string; items: Array<{ label: string }>; layout: unknown };
    const docOf = () => ({ screenId: SCREEN, updatedAt: full.updatedAt, items: structuredClone(full.items), layout: structuredClone(full.layout) });
    const layoutDraft = docOf();
    layoutDraft.items[0].label = "前の版のデザインで直した名前";
    const itemsDraft = docOf();
    itemsDraft.items[1].label = "前の版の項目定義で直した名前";
    // 前の版の 2 つの下書きの名前で、ブラウザに残っている (前の版のアプリが書いた形。持ち主の印は無い)
    await page.evaluate(([id, l, i]) => {
      localStorage.setItem(`draft-screen-layout-${id}`, l);
      localStorage.setItem(`draft-screen-items-${id}`, i);
    }, [SCREEN, JSON.stringify(layoutDraft), JSON.stringify(itemsDraft)]);
    await page.reload();
    // 2 つとも候補に出る (自動では選ばない)
    await expect(page.getByTestId("legacy-chooser")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("legacy-chooser-row")).toHaveCount(2);
    await expect(START(page)).toBeVisible();
    // 項目定義の続きを選んで続ける
    await page.getByTestId("legacy-chooser-row").filter({ hasText: "項目定義の続き" }).locator('input[type="radio"]').check();
    await page.getByTestId("legacy-chooser-continue").click();
    await expect(SAVE(page)).toBeVisible({ timeout: 10000 });
    await expect(label(page, 2)).toHaveValue("前の版の項目定義で直した名前", { timeout: 10000 });
    // 選ばなかった方は残る (帯)。前の版の下書きは、どちらもまだ消えていない
    await expect(page.getByTestId("legacy-banner")).toBeVisible();
    const keys = async () => page.evaluate((id) => [localStorage.getItem(`draft-screen-layout-${id}`) != null, localStorage.getItem(`draft-screen-items-${id}`) != null], SCREEN);
    expect(await keys()).toEqual([true, true]);
    // 保存が済むと、引き継いだ方 (項目定義) の前の版の下書きだけを片づける。選ばなかった方 (デザイン) は残る
    await saveOk(page);
    await expect.poll(keys, { timeout: 5000 }).toEqual([true, false]);
    expect((await readScreen()).items[1].label).toBe("前の版の項目定義で直した名前");
    // 編集を終えて閲覧に戻ると、残った方は続きの帯 (1 件) で出る
    await page.getByTestId("edit-mode-discard").click();
    await expect(START(page)).toBeVisible({ timeout: 10000 });
    await page.reload();
    await expect(page.getByTestId("legacy-banner")).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("legacy-banner-text")).toContainText("『デザイン』");
    // 捨てる (確認のあと) と、その下書きが消える
    await page.getByTestId("legacy-discard").click();
    await page.getByTestId("discard-confirm").click();
    await expect.poll(keys, { timeout: 5000 }).toEqual([false, false]);
  });
});
