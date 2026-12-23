/**
 * 画面・テーブル・処理フローの作成の窓が、読み上げで「窓」と分かる (#1762)
 *
 * 3 つの作成の窓に role="dialog"・aria-modal・題との結びつき (aria-labelledby) が無く、読み上げでは
 * 窓と分からなかった。窓としての名前 (= 題) で見つけられること、開いたときの入力欄のフォーカスと、
 * 「キャンセル」で閉じる動きが変わっていないことを確かめる。
 * aria-modal の窓は、ほかの窓と同じく、フォーカスを中に閉じ込めて Esc で閉じる (dialogKeyboardAudit の決まり)。
 * Esc は「キャンセル」と同じに閉じる。
 */
import { test, expect, type Page } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

const KEY = "create-dialog-roles";
let ws: OpenedWorkspace;

test.describe("作成の窓の読み上げ (#1762)", { tag: ["@regression"] }, () => {
  test.beforeAll(async () => {
    if (!(await isMcpRunning())) return;
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.beforeEach(async () => { test.skip(!(await isMcpRunning()), "backend が起動していない"); });

  const cases: Array<{ label: string; route: string; open: string; title: string; focused: string }> = [
    { label: "画面", route: "/screen/list", open: "画面を追加", title: "画面の追加", focused: "#screen-name" },
    { label: "テーブル", route: "/table/list", open: "テーブルを追加", title: "テーブル追加", focused: "input[placeholder='例: customers']" },
    { label: "処理フロー", route: "/process-flow/list", open: "処理フローを追加", title: "処理フロー定義の新規作成", focused: "input[placeholder='例: ログイン画面、月次集計バッチ']" },
  ];

  for (const c of cases) {
    test(`${c.label}の作成の窓は、題を名前にした dialog として読まれる`, async ({ page }: { page: Page }) => {
      await ws.gotoActive(page, c.route);
      await page.getByRole("button", { name: c.open }).first().click();
      const dialog = page.getByRole("dialog", { name: c.title });
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      await expect(dialog).toHaveAttribute("aria-modal", "true");
      // 開いたときのフォーカスは、これまでどおり最初の入力欄 (窓の中)
      await expect(dialog.locator(c.focused)).toBeFocused();
      // 「キャンセル」で閉じる (これまでどおり)
      await dialog.getByRole("button", { name: "キャンセル" }).click();
      await expect(page.getByRole("dialog", { name: c.title })).toHaveCount(0);
      // Esc でも閉じる (新しく閉じるようになった。変換中・候補の一覧が開いているときは閉じないことは、単体テストで確かめる)
      await page.getByRole("button", { name: c.open }).first().click();
      await expect(dialog).toBeVisible();
      await expect(dialog.locator(c.focused)).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog", { name: c.title })).toHaveCount(0);
    });
  }
});
