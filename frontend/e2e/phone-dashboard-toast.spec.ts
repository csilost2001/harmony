/**
 * スマホの幅 (390px) で、ダッシュボードと画面の設計が読める (#1862)。
 *
 * - ダッシュボード: パネルの操作 (ドラッグ / リサイズ・キーボード) の説明を出さない。
 *   たたんだ「はじめかた」の文と「押すと広げる」が、パネルの中に収まり、右でも下でも切れない
 * - 画面の設計: 部品を押してマーカーの欄を開いた状態にする
 * - どちらの画面も、知らせを出して、出始めから透けず (不透明さが 1 のまま)、本文の欄の下に隠れず
 *   (知らせのどの点も、ほかの要素に覆われていない)、画面の幅に収まる。文が入る知らせは下の本文の操作をふさがず、
 *   入りきらない長い知らせだけが押せて中でスクロールできる。横にはみ出さない
 * 768px 以上で説明が今までどおり出ることは、最後に幅を広げて確かめる。
 */
import path from "node:path";
import { test, expect, type Locator, type Page } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

test.describe.configure({ mode: "serial" });

const KEY = `phone-dashboard-toast-${Date.now()}`;
const SCREEN_ID = "product-search";
const NODE_ID = "cartButton";
/** 保存のときに出る、長い知らせ (utils/layoutOnlyNotice.ts と同じ長さの文) */
const LONG_NOTICE = "並びだけの変更も含まれます: harmony/screens/product-search.json (7 か所)。直していない所の欄の並びも、いまの書き方にそろいました (git の差分に並びの変更も入ります)。分けてコミットするには、直す前に、コマンド npm run format:design -- <ワークスペース> --apply か、AI に頼んで designer__format_design_files (apply: true) で並びだけをそろえてコミットしておきます (画面にはそろえる操作がありません)";
/** 知らせの上限の高さ (40vh) を越える文。入りきらず、知らせの中でスクロールする */
const OVERFLOW_NOTICE = `とても長い知らせ: ${LONG_NOTICE} ${LONG_NOTICE} ${LONG_NOTICE}`;
let ws: OpenedWorkspace;

const overflowX = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

/** inner の箱が outer の箱の中に収まっているか (切れていないか) */
async function expectInside(inner: Locator, outer: Locator) {
  const a = await inner.boundingBox();
  const b = await outer.boundingBox();
  expect(a && b).toBeTruthy();
  if (!a || !b) return;
  expect(a.x + a.width).toBeLessThanOrEqual(b.x + b.width + 1);
  expect(a.y + a.height).toBeLessThanOrEqual(b.y + b.height + 1);
}

/**
 * 知らせを出して、読めることを確かめる: 出始めから透けない・ほかの要素に覆われない・不透明・画面の中に収まる。
 * 文が入る知らせは押せない (下の本文をふさがない)。入りきらない知らせだけ押せて、中でスクロールできる
 */
async function expectToastReadable(page: Page, text: string, fit: "fits" | "scrolls"): Promise<Locator> {
  const probe = text.slice(0, 12);
  // 出してから 0.3 秒、描画のたびに知らせの不透明さを測る (透けると本文の文字と重なって読めない)
  const minOpacity = await page.evaluate(async ([t, key]) => {
    const m = await import("/src/utils/toast.ts");
    m.showToast(t, "info");
    let min = 1;
    let seen = false;
    const t0 = performance.now();
    while (performance.now() - t0 < 300) {
      await new Promise((ok) => requestAnimationFrame(ok));
      const el = [...document.querySelectorAll<HTMLElement>('[data-testid="toast"]')].find((x) => x.textContent?.includes(key));
      if (!el) continue;
      seen = true;
      min = Math.min(min, Number(getComputedStyle(el).opacity));
    }
    return seen ? min : -1;
  }, [text, probe] as const);
  expect(minOpacity).toBe(1);
  const toast = page.getByTestId("toast").filter({ hasText: probe });
  await expect(toast).toBeVisible();

  const r = await toast.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    const pointer = cs.pointerEvents;
    const scrollable = el.scrollHeight > el.clientHeight + 1;
    // 知らせの中の点を細かく調べ、ほかの要素が上に重なっていないか (隠れていないか)。
    // elementFromPoint は押せない要素を返さないので、調べる間だけ押せる形にする
    el.style.pointerEvents = "auto";
    const covered: string[] = [];
    for (let y = box.top + 4; y < box.bottom - 2; y += 10) {
      for (let x = box.left + 4; x < box.right - 2; x += 20) {
        const hit = document.elementFromPoint(x, y);
        if (hit && !el.contains(hit)) covered.push(`${hit.tagName.toLowerCase()}.${[...hit.classList].join(".")}`);
      }
    }
    el.style.pointerEvents = "";
    return { left: box.left, right: box.right, bottom: box.bottom, vw: document.documentElement.clientWidth, vh: window.innerHeight, bg: cs.backgroundColor, overflowY: cs.overflowY, pointer, scrollable, covered: [...new Set(covered)] };
  });
  expect(r.covered).toEqual([]);
  expect(r.bg).toMatch(/^rgb\(/); // 不透明 (rgba の透け無し)
  expect(r.left).toBeGreaterThanOrEqual(0);
  expect(r.right).toBeLessThanOrEqual(r.vw);
  expect(r.bottom).toBeLessThanOrEqual(r.vh);
  // 入りきらない長い文は、知らせの中でスクロールして読める (そのときだけ押せる)。入る文は押せない (下の本文を押せる)
  expect(r.scrollable).toBe(fit === "scrolls");
  if (r.scrollable) expect(r.overflowY).toBe("auto");
  expect(r.pointer).toBe(r.scrollable ? "auto" : "none");
  return toast;
}

test.describe("スマホの幅 (390px) のダッシュボードと画面の設計 (#1862)", () => {
  test.use({ viewport: { width: 390, height: 844 }, colorScheme: "dark", hasTouch: true });

  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });

  test("ダッシュボード: 操作の説明を出さず、はじめかたの文が切れない。横にはみ出さない。768px 以上では説明が出る", async ({ page }) => {
    await ws.gotoActive(page, "/");
    const started = page.getByTestId("dashboard-panel-getting-started");
    // retail は主な設計がそろっているので、はじめかたは 1 行にたたむ
    const line = page.getByTestId("panel-collapsed-getting-started");
    await expect(line).toBeVisible({ timeout: 15000 });
    await expect(page.getByTestId("dashboard-hint")).toBeHidden();
    // 文と「押すと広げる」が、パネルの中 (右・下) に収まる (パネルの高さは、折り返した分だけ広がる)
    await expect.poll(async () => {
      const a = await line.locator(".panel-collapsed-hint").boundingBox();
      const b = await started.boundingBox();
      return !!a && !!b && a.y + a.height <= b.y + b.height + 1;
    }, { timeout: 5000 }).toBe(true);
    await expectInside(line.locator(".panel-collapsed-hint"), started);
    expect(await line.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    // 知らせ: 短い文は下の本文をふさがない・長い文は中でスクロール。どちらも本文に隠れず読める
    await expectToastReadable(page, "AI に渡す文をコピーしました (未解決 2 件)。Claude Code などに貼り付けてください", "fits");
    await expectToastReadable(page, LONG_NOTICE, "fits");
    expect(await overflowX(page)).toBeLessThanOrEqual(1);
    if (process.env.HARMONY_SHOTS_DIR) await page.screenshot({ path: path.join(process.env.HARMONY_SHOTS_DIR, "phone-dashboard-390.png") });

    // 768px 以上 (タブレット・PC) では、今までどおり説明が出て、たたんだ行は 1 行のまま
    await page.setViewportSize({ width: 1024, height: 844 });
    await expect(page.getByTestId("dashboard-hint")).toBeVisible();
    await expect(page.getByTestId("dashboard-hint")).toContainText("Alt+矢印");
    await expect.poll(async () => (await started.boundingBox())?.height ?? 0).toBeLessThanOrEqual(80);
  });

  test("画面の設計: マーカーの欄を開いて長い知らせを出しても、本文に隠れず読める。横にはみ出さない", async ({ page }) => {
    await ws.gotoActive(page, `/screen/design/${SCREEN_ID}`);
    const designer = page.getByTestId("screen-layout-designer").filter({ visible: true });
    await expect(designer.getByTestId("layout-phone")).toBeVisible({ timeout: 15000 });
    // 部品を押すと、その部品を場所にしたマーカーの欄が開く (困りごとの報告の状態)
    await designer.locator(`[data-node-id="${NODE_ID}"]`).first().click();
    await expect(designer.getByTestId("marker-panel").getByTestId("marker-add-input")).toBeVisible();

    await expectToastReadable(page, LONG_NOTICE, "fits");
    // 上限の高さを越える文: 入りきらないので、知らせの中でスクロールでき、そのときだけ押せる
    const over = await expectToastReadable(page, OVERFLOW_NOTICE, "scrolls");
    const scrolled = await over.evaluate((el) => { el.scrollTop = el.scrollHeight; return el.scrollTop; });
    expect(scrolled).toBeGreaterThan(0);
    expect(await overflowX(page)).toBeLessThanOrEqual(1);
    if (process.env.HARMONY_SHOTS_DIR) await page.screenshot({ path: path.join(process.env.HARMONY_SHOTS_DIR, "phone-screen-design-toast-390.png") });
  });
});
