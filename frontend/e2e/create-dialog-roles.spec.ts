/**
 * 画面・テーブル・処理フローの作成の窓 (#1762・#1763)
 *
 * #1762: 3 つの作成の窓が、読み上げで「窓」と分かる (role="dialog"・aria-modal・題との結びつき)。Esc は「キャンセル」と同じに閉じる。
 * #1763: 3 つの窓の題 (「新しい○○」)・決めるボタン (「作成して開く」)・欄の順 (名前 → 種別 → 説明 → ID) がそろう。
 *   キャンセル・Esc で閉じると、窓を開いたボタンへフォーカスが戻る (共通の閉じ込め useFocusTrap)。
 *   日本語の名前だけで作れる (仮の ID が入り、仮であることと直し方が、窓の中と作ったあとの画面の両方で見える)。
 *   作った直後は編集中で開く (「編集開始」を押さずに入力できる)。
 * ブラウザでしか確かめられない所 (フォーカス・画面の移り・編集中) だけをここに置き、仮の ID の決まりは単体の試験 (shared の temporaryId.test) が見る。
 */
import { test, expect, type Page } from "@playwright/test";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

const KEY = "create-dialog-roles";
let ws: OpenedWorkspace;

interface Case {
  label: string; route: string; open: string; title: string; focused: string;
  /** 欄のラベル (この順に並ぶ) */
  fields: string[];
  /** 日本語の名前を入れる欄 */
  name: string;
  idPrefix: string;
  /** 作ったあとの画面の経路 */
  lands: RegExp;
}

const cases: Case[] = [
  { label: "画面", route: "/screen/list", open: "画面を追加", title: "新しい画面", focused: "#screen-name", fields: ["名前", "種別", "説明", "ID"], name: "#screen-name", idPrefix: "screen", lands: /\/screen\/design\/screen-\d{3}$/ },
  { label: "テーブル", route: "/table/list", open: "テーブルを追加", title: "新しいテーブル", focused: "[data-testid=table-add-name]", fields: ["名前", "種別", "説明", "ID"], name: "[data-testid=table-add-name]", idPrefix: "table", lands: /\/table\/edit\/table-\d{3}$/ },
  { label: "処理フロー", route: "/process-flow/list", open: "処理フローを追加", title: "新しい処理フロー", focused: "input[placeholder='例: ログイン画面、月次集計バッチ']", fields: ["名前", "種別", "説明", "ID"], name: "input[placeholder='例: ログイン画面、月次集計バッチ']", idPrefix: "flow", lands: /\/process-flow\/edit\/flow-\d{3}$/ },
];

/** 窓の中の、欄のラベルの並び (見出しの文字の頭で見る) */
async function labelOrder(page: Page, title: string, fields: string[]): Promise<number[]> {
  const dialog = page.getByRole("dialog", { name: title });
  const texts = await dialog.locator("label, label > span").allInnerTexts();
  return fields.map((f) => texts.findIndex((t) => t.trim().startsWith(f)));
}

test.describe("作成の窓 (#1762・#1763)", { tag: ["@regression"] }, () => {
  test.beforeAll(async () => {
    if (!(await isMcpRunning())) return;
    ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  });
  test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });
  test.beforeEach(async () => { test.skip(!(await isMcpRunning()), "backend が起動していない"); });

  for (const c of cases) {
    test(`${c.label}の作成の窓: 題・決めるボタン・欄の順がそろい、閉じると開いたボタンへフォーカスが戻る`, async ({ page }: { page: Page }) => {
      await ws.gotoActive(page, c.route);
      const opener = page.getByRole("button", { name: c.open }).first();
      await opener.click();
      const dialog = page.getByRole("dialog", { name: c.title });
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      await expect(dialog).toHaveAttribute("aria-modal", "true");
      // 開いたときのフォーカスは、最初の入力欄 (名前)
      await expect(dialog.locator(c.focused)).toBeFocused();
      await expect(dialog.getByRole("button", { name: "作成して開く" })).toBeVisible();
      const order = await labelOrder(page, c.title, c.fields);
      expect(order.every((i) => i >= 0), `欄が見つからない: ${JSON.stringify(order)}`).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
      // 「キャンセル」で閉じる → 開いたボタンへフォーカスが戻る
      await dialog.getByRole("button", { name: "キャンセル" }).click();
      await expect(page.getByRole("dialog", { name: c.title })).toHaveCount(0);
      await expect(opener).toBeFocused();
      // Esc でも閉じる → 開いたボタンへ戻る
      await opener.click();
      await expect(dialog).toBeVisible();
      await expect(dialog.locator(c.focused)).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog", { name: c.title })).toHaveCount(0);
      await expect(opener).toBeFocused();
    });

    test(`${c.label}: 日本語の名前だけで作れ (仮の ID が入り、仮であることと直し方が見える)、作った直後は編集中で開く`, async ({ page }: { page: Page }) => {
      await ws.gotoActive(page, c.route);
      await page.getByRole("button", { name: c.open }).first().click();
      const dialog = page.getByRole("dialog", { name: c.title });
      await expect(dialog).toBeVisible({ timeout: 10_000 });
      await dialog.locator(c.name).fill("備品貸出の受付");
      // 窓の中: 仮の ID が入り、仮であることと直し方 (「ID 変更」) が見える
      const idInput = dialog.getByTestId("entity-id-input");
      await expect(idInput).toHaveValue(new RegExp(`^${c.idPrefix}-\\d{3}$`));
      const tempId = await idInput.inputValue();
      await expect(dialog.getByTestId("entity-id-temporary-note")).toContainText("ID 変更");
      await dialog.getByRole("button", { name: "作成して開く" }).click();
      // 作ったら、編集画面を開く
      await expect(page).toHaveURL(c.lands, { timeout: 15_000 });
      expect(page.url()).toContain(tempId);
      // 「編集開始」を押さずに、編集中 (保存のボタンがあり、編集開始のボタンが無い)
      await expect(page.getByTestId("edit-mode-save")).toBeVisible({ timeout: 15_000 });
      await expect(page.getByTestId("edit-mode-start")).toHaveCount(0);
      // 作ったあとの画面: 仮の ID であることと、直し方 (「ID を変更…」) が見える。押すと ID 変更の窓が開く
      const notice = page.getByTestId("temporary-id-notice");
      await expect(notice).toBeVisible();
      await expect(notice).toContainText(tempId);
      await expect(page.getByTestId("temporary-id-rename")).toBeEnabled();
      await page.getByTestId("temporary-id-rename").click();
      const renameDialog = page.getByTestId("rename-entity-dialog");
      await expect(renameDialog).toBeVisible();
      await renameDialog.getByRole("button", { name: "キャンセル" }).click();
      if (c.label === "テーブル") {
        // そのまま入力できる (カラムを足せる)
        await page.getByRole("button", { name: /カラム追加/ }).first().click();
        await expect(page.locator(".table-editor-tabs button").first()).toContainText("1");
      }
    });
  }
});
