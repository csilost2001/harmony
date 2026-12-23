/**
 * 「前回の編集の続き」の「破棄して本体を読み込む」は、ほかの人の編集を捨てない (#1762)
 *
 * 2 つのブラウザ (利用者 A・B) で、同じテーブルを開く。
 *   1. A が編集を始めて、保存せずに文字を打つ
 *   2. B は、A の編集を見ているだけ (View) で参加している。B にも、自分の保存していない下書きが残っている
 *   3. B が読み込み直すと「前回の編集の続き」の窓が出る (B 自身の下書き) → 「破棄して本体を読み込む」
 *   4. B の下書きだけが捨てられ、A の編集セッションと A の打った変更は残る (A の画面も編集中のまま)
 *   5. B がもう一度読み込み直しても、見ているだけの A の編集では窓は出ない
 * 以前の直しでは、B の窓の「破棄」が、B が見ているだけで入っている A のセッションまで捨てていた。
 * (B の参加と B の下書きは、画面の操作では作りにくいので、B のブラウザからサーバへの要求で作る)
 */
import { test, expect, type Page } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "../helpers/realWorkspace";

const KEY = "resume-discard-keeps-others";
const ROUTE = "/table/edit/cart-item";
const TYPED = "Aが打った変更";
let ws: OpenedWorkspace;

type Bridge = { request: (m: string, p?: unknown) => Promise<unknown>; getSessionId: () => string };
type Session = { id: string; state: string; participants: Record<string, { role: string }> };

const listSessions = (page: Page) => page.evaluate(async () => {
  const b = (window as unknown as { __mcpBridge: Bridge }).__mcpBridge;
  const r = await b.request("editSession.list", { resourceType: "table", resourceId: "cart-item" }) as { sessions: Session[] };
  return { me: b.getSessionId(), sessions: r.sessions.map((s) => ({ id: s.id, state: s.state, roles: Object.fromEntries(Object.entries(s.participants).map(([k, v]) => [k, v.role])) })) };
});

async function dismissLeftovers(page: Page) {
  await page.waitForTimeout(800);
  for (let i = 0; i < 3 && await page.getByTestId("resume-discard").isVisible().catch(() => false); i++) {
    await page.getByTestId("resume-discard").click();
    // 帯の「捨てる」は確認のあとで捨てる (#1764)
    await page.getByTestId("discard-confirm").click({ timeout: 3000 }).catch(() => undefined);
    await page.locator(".edit-mode-modal-backdrop").waitFor({ state: "hidden", timeout: 5000 }).catch(() => undefined);
  }
}

test.describe("前回の続きの破棄と、ほかの人の編集 (#1762)", { tag: ["@regression"] }, () => {
  test.beforeAll(async () => {
    if (!(await isMcpRunning())) return;
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.beforeEach(async () => { test.skip(!(await isMcpRunning()), "backend が起動していない"); });

  test("B の窓の「破棄」は、B の下書きだけを捨て、A の打った変更は残る", async ({ browser }) => {
    test.setTimeout(120_000);
    const ctxA = await browser.newContext();
    const ctxB = await browser.newContext();
    const a = await ctxA.newPage();
    const b = await ctxB.newPage();
    try {
      // 1) A が編集を始めて、保存せずに打つ
      await ws.gotoActive(a, ROUTE);
      await dismissLeftovers(a);
      await a.getByTestId("edit-mode-start").click();
      await a.getByTestId("columns-grid-toggle").click();
      const nameA = a.getByTestId("column-grid-row").nth(1).locator("input").first();
      await nameA.fill(TYPED);
      await nameA.press("Tab");
      const aId = await a.evaluate(() => (window as unknown as { __mcpBridge: Bridge }).__mcpBridge.getSessionId());
      // A の打った変更が、A の編集セッションに届くまで待つ
      let aSession = "";
      await expect.poll(async () => {
        const { sessions } = await listSessions(a);
        const mine = sessions.find((s) => s.state === "Active" && s.roles[aId] === "Edit");
        if (!mine) return false;
        aSession = mine.id;
        const p = await a.evaluate(async (id) => (window as unknown as { __mcpBridge: Bridge }).__mcpBridge.request("editSession.fetchPayload", { editSessionId: id }), mine.id);
        return JSON.stringify(p).includes(TYPED);
      }, { timeout: 15_000 }).toBe(true);

      // 2) B: A の編集を見ているだけで参加し、自分の保存していない下書きも残す
      await ws.gotoActive(b, ROUTE);
      await dismissLeftovers(b);
      const bOwn = await b.evaluate(async ({ id }) => {
        const br = (window as unknown as { __mcpBridge: Bridge }).__mcpBridge;
        await br.request("editSession.attachAsView", { editSessionId: id, displayLabel: "B" });
        const { editSession } = await br.request("editSession.create", { resourceType: "table", resourceId: "cart-item", displayLabel: "B" }) as { editSession: { id: string } };
        const { payload } = await br.request("editSession.fetchPayload", { editSessionId: editSession.id }) as { payload: unknown };
        // 原本と違う中身にする (原本と同じ下書きは、続きとして出さずに片づける #1764)
        await br.request("editSession.update", { editSessionId: editSession.id, payload: { ...((payload as Record<string, unknown> | null) ?? {}), description: "B の下書き" } });
        return editSession.id;
      }, { id: aSession });

      // 3) B が読み込み直すと、B 自身の下書きで続きの帯が出る (#1764 で窓から帯へ) → 捨てる → 確認
      await b.reload();
      await expect(b.getByTestId("resume-discard")).toBeVisible({ timeout: 15_000 });
      await b.getByTestId("resume-discard").click();
      await b.getByTestId("discard-confirm").click();
      await expect(b.locator(".edit-mode-modal-backdrop")).toHaveCount(0);

      // 4) B の下書きだけが終わり、A のセッションと A の打った変更は残る
      await expect.poll(async () => (await listSessions(b)).sessions.find((s) => s.id === bOwn)?.state ?? "gone", { timeout: 10_000 }).not.toBe("Active");
      const after = await listSessions(b);
      expect(after.sessions.find((s) => s.id === aSession)?.state).toBe("Active");
      const payloadA = await a.evaluate(async (id) => (window as unknown as { __mcpBridge: Bridge }).__mcpBridge.request("editSession.fetchPayload", { editSessionId: id }), aSession);
      expect(JSON.stringify(payloadA)).toContain(TYPED);
      await expect(a.getByTestId("edit-mode-save")).toBeVisible();
      await expect(nameA).toHaveValue(TYPED);

      // 5) 見ているだけの A の編集だけが残っている B では、窓は出ない
      await b.reload();
      await b.waitForTimeout(3000);
      await expect(b.getByTestId("resume-discard")).toHaveCount(0);
      await expect(b.locator(".edit-mode-modal-backdrop")).toHaveCount(0);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});
