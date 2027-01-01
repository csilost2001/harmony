/**
 * 承認の確認の図の上の「変わった所」の囲みが、対象の部品を囲んでいること (#1856)。
 *
 * 1440px・1024px・390px で、囲み (雲) の四角が、対象の部品の四角を囲み、はみ出しが囲みの余白の分だけであることを、
 * 座標で比べる。窓の幅を変えたあと・図を下に送ったあとも合うこと。
 */
import { test, expect, type Page } from "@playwright/test";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

const BACKEND_PORT = Number(process.env.HARMONY_E2E_BACKEND_PORT) > 0 ? Number(process.env.HARMONY_E2E_BACKEND_PORT) : 5179;
const KEY = `approval-clouds-${Date.now()}`;
const SHOTS = process.env.HARMONY_SHOTS_DIR;
/** 囲みの余白 (6px) と、雲のふくらみ (弧の高さ) と、線の太さの分 */
const SLACK = 20;
let ws: OpenedWorkspace;
let ai: Client;

const tool = async (name: string, args: Record<string, unknown>) => {
  const r = await ai.callTool({ name, arguments: args });
  const text = (r.content as Array<{ text: string }>)[0].text;
  expect(r.isError, text).toBeFalsy();
  try { return JSON.parse(text); } catch { return text; }
};

interface Rect { l: number; t: number; r: number; b: number }
interface Pair { no: string; cloud: Rect; target: Rect }

/** いま見えている図の、囲みごとの雲の四角と、対象の部品 (の和) の四角 (画面の座標) */
const measure = (page: Page) => page.evaluate(() => {
  const out: Array<{ no: string; cloud: { l: number; t: number; r: number; b: number }; target: { l: number; t: number; r: number; b: number } }> = [];
  for (const fig of document.querySelectorAll<HTMLElement>('[data-testid^="apr-figure-"]')) {
    if (fig.offsetParent === null) continue;
    for (const g of fig.querySelectorAll<SVGGElement>('[data-testid="apr-cloud"]')) {
      const c = g.querySelector("path")!.getBoundingClientRect();
      let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
      for (const id of (g.getAttribute("data-ids") ?? "").split(" ").filter(Boolean)) {
        const el = fig.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
        if (!el) continue;
        const x = el.getBoundingClientRect();
        if (x.width === 0 && x.height === 0) continue;
        l = Math.min(l, x.left); t = Math.min(t, x.top); r = Math.max(r, x.right); b = Math.max(b, x.bottom);
      }
      out.push({ no: g.getAttribute("data-no") ?? "", cloud: { l: c.left, t: c.top, r: c.right, b: c.bottom }, target: { l, t, r, b } });
    }
  }
  return out;
});

/** 雲が対象を囲み、どの辺も余白の分しか離れていないか。合っていれば "ok"、ずれていれば、ずれた囲みの座標 */
const check = async (page: Page) => {
  const pairs: Pair[] = await measure(page);
  if (pairs.length === 0) return "囲みが無い";
  const bad = pairs.filter((p) => {
    const d = [p.target.l - p.cloud.l, p.target.t - p.cloud.t, p.cloud.r - p.target.r, p.cloud.b - p.target.b];
    return d.some((v) => v < 0 || v > SLACK);
  });
  return bad.length ? JSON.stringify(bad.map((p) => ({ no: p.no, cloud: p.cloud, target: p.target }))) : "ok";
};
/** ページの中で、ずれた囲みの数を数える関数 (囲みがまだ無ければ -1)。コマごとに測るために、ページに入れておく */
const installBadCounter = (page: Page, slack: number) => page.addInitScript((sl) => {
  (window as unknown as { __aprBad: () => number }).__aprBad = () => {
    let n = 0, seen = 0;
    for (const fig of document.querySelectorAll<HTMLElement>('[data-testid^="apr-figure-"]')) {
      if (fig.offsetParent === null) continue;
      for (const g of fig.querySelectorAll<SVGGElement>('[data-testid="apr-cloud"]')) {
        const c = g.querySelector("path")!.getBoundingClientRect();
        let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
        for (const id of (g.getAttribute("data-ids") ?? "").split(" ").filter(Boolean)) {
          const el = fig.querySelector(`[data-node-id="${CSS.escape(id)}"]`);
          if (!el) continue;
          const x = el.getBoundingClientRect();
          if (x.width === 0 && x.height === 0) continue;
          l = Math.min(l, x.left); t = Math.min(t, x.top); r = Math.max(r, x.right); b = Math.max(b, x.bottom);
        }
        seen++;
        if ([l - c.left, t - c.top, c.right - r, c.bottom - b].some((v) => v < 0 || v > sl)) n++;
      }
    }
    return seen ? n : -1;
  };
}, slack);
/** 囲みが出てから frames コマの間、コマごとに測り、ずれていたコマの数を返す (変化の途中で囲みが遅れないか) */
const badFrames = (page: Page, frames: number) => page.evaluate((n) => new Promise<number>((resolve) => {
  let bad = 0, seen = 0;
  const f = () => {
    const v = (window as unknown as { __aprBad: () => number }).__aprBad();
    if (v >= 0) { seen++; if (v > 0) bad++; }
    if (seen < n) requestAnimationFrame(f); else resolve(bad);
  };
  requestAnimationFrame(f);
}), frames);
/** 窓の幅を変える。変える間の 30 コマのうち、囲みがずれるのは、幅が変わった直後の測り直しの 2 コマまで */
const resizeAligned = async (page: Page, width: number, height: number) => {
  const during = badFrames(page, 30);
  await page.setViewportSize({ width, height });
  expect(await during, `${width}px に変える間: 囲みがずれていたコマの数`).toBeLessThanOrEqual(2);
  await expectAligned(page, `${width}px`);
};
/** 窓の幅を変えたあとなど: 測り直しの 1〜2 コマを待って合う */
const expectAligned = async (page: Page, where: string) => {
  await expect.poll(() => check(page), { message: `${where}: 囲みが対象の部品からずれている`, timeout: 1000, intervals: [50, 100, 200] }).toBe("ok");
};

test.describe("承認の確認の図の囲みが、対象の部品に合う", () => {
  test.beforeAll(async () => {
    test.skip(!(await isMcpRunning()), "backend 未起動");
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
    ai = new Client({ name: "e2e-ai-clouds", version: "0" });
    await ai.connect(new StreamableHTTPClientTransport(new URL(`http://localhost:${BACKEND_PORT}/mcp`)));
    await tool("designer__workspace_open", { path: ws.workspacePath });
  });
  test.afterAll(async () => {
    await ai?.close().catch(() => undefined);
    await cleanupRealWorkspaces([KEY]);
  });

  test("1440px・1024px・390px と、図を下に送ったあと", async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => { try { localStorage.setItem("harmony.userName", "設計者"); } catch { /* 保存できない環境 */ } });
    await installBadCounter(page, SLACK);

    // 承認してから、AI が 5 か所変える
    await tool("designer__request_approval", { kind: "screen", id: "product-search", reason: "確かめてください" });
    await ws.gotoActive(page, "/");
    await page.getByTestId("today-approval").filter({ hasText: "商品検索" }).click({ timeout: 30000 });
    await expect(page.getByTestId("apr-root")).toBeVisible({ timeout: 15000 });
    await page.getByTestId("apr-approve").click();
    await expect(page.getByTestId("apr-done-title")).toHaveText("承認しました");
    const part = await tool("designer__get_design_part", { kind: "screen", id: "product-search" });
    await tool("designer__patch_design", {
      kind: "screen", id: "product-search", baseVersion: part.version, apply: true,
      ops: [
        { op: "replace", path: "/items/[id=productCode]/maxLength", value: 10 },
        { op: "insert", path: "/layout/nodes/**[id=storeCode]", where: "after", value: { id: "lowStockOnly", type: "text", props: { text: "在庫が少ないものだけ" } } },
        { op: "replace", path: "/layout/nodes/**[id=searchInventoryButton]/props/label", value: "在庫を調べる" },
        { op: "remove", path: "/layout/nodes/**[id=text5]" },
        { op: "move", from: "/layout/nodes/**[id=cartButton]", path: "/layout/nodes/**[id=text2]" },
      ],
    });

    // 開いたばかりの 1440px (いまの版)
    await page.getByTestId("apr-done-close").click();
    await ws.gotoActive(page, "/");
    const stale = page.getByTestId("today-approval").filter({ hasText: "承認のあとに変わりました" });
    await expect(stale).toBeVisible({ timeout: 30000 });
    // 開いた直後から合っていること (紙面の幅が決まる間も、囲みが遅れない)。囲みが出てから 30 コマ、コマごとに測る
    const opening = badFrames(page, 30);
    await stale.click();
    expect(await opening, "1440px・開いた直後: 囲みがずれていたコマの数").toBeLessThanOrEqual(1);
    await expect(page.getByTestId("apr-heading")).toHaveText("5 か所の変更を承認しますか", { timeout: 15000 });
    await expectAligned(page, "1440px");
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "pc-approval-diff-1440.png") });

    // 前の版でも
    await page.getByTestId("apr-side-before").click();
    await expectAligned(page, "1440px・前の版");
    await page.getByTestId("apr-side-after").click();

    // 図を下に送ったあと
    await page.getByTestId("apr-figure-after").evaluate((el) => { el.scrollTop = 400; });
    await expectAligned(page, "1440px・図を下に送ったあと");

    // 窓の幅を変えたあと
    await resizeAligned(page, 1024, 800);
    await page.getByTestId("apr-figure-after").evaluate((el) => { el.scrollTop = 0; });
    await expectAligned(page, "1024px・図を上に戻したあと");

    await resizeAligned(page, 390, 844);
    await page.mouse.wheel(0, 500);
    await expectAligned(page, "390px・下に送ったあと");

    await resizeAligned(page, 1440, 900);
  });
});
