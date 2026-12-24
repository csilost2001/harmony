/**
 * 設計の一覧を harmony.json に持たず、各設計のファイルから作る保存の形 (#1829。docs/spec/entity-lists-from-files.md) を、画面で使う。
 * - 画面の一覧で画面を消して保存しても、harmony.json に一覧が戻らず、印も残る (消した画面のファイルだけが消える)
 * - 画面の一覧を開いたあとで、更新日時を変えずに別の画面のファイルの名前を直しても、一覧の保存はそれを戻さない (3 方向の比べ)
 * - 読めない設計のファイルは、一覧に「読めないファイル」と出て、ほかの設計は見える
 */
import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, repoPath, type OpenedWorkspace } from "./helpers/realWorkspace";

const KEY = `entity-lists-split-${Date.now()}`;
let ws: OpenedWorkspace;
type Raw = { storageFormat?: { split?: string[] }; entities?: Record<string, unknown> };

test.beforeEach(async () => {
  test.skip(!(await isMcpRunning()), "backend 未起動");
  ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  // 新しい形へ移す (移す命令そのもの。backend は動いているが、画面はまだ開いていない)
  execFileSync("npx", ["tsx", repoPath("scripts/migrate-storage.mts"), ws.workspacePath, "--only", "entity-lists", "--apply", "--even-if-running"], { cwd: repoPath(), stdio: "ignore" });
});
test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });

const harmony = async (): Promise<Raw> => JSON.parse(await fs.readFile(path.join(ws.workspacePath, "harmony.json"), "utf-8")) as Raw;
const screenFile = (id: string) => path.join(ws.workspacePath, "harmony", "screens", `${id}.json`);

test("画面の一覧で画面を消して保存しても、harmony.json に一覧が戻らない。開いたあとで外で直した名前も戻さない @regression", async ({ page }) => {
  const before = await harmony();
  expect(before.storageFormat?.split).toContain("entity-lists");
  expect(before.entities?.screens).toBeUndefined();

  await ws.gotoActive(page, "/screen/list");
  page.on("dialog", (d) => void d.accept());
  await expect(page.locator(".data-list-card").first()).toBeVisible({ timeout: 15000 });
  const screenFiles = async () => (await fs.readdir(path.join(ws.workspacePath, "harmony", "screens"))).filter((f) => f.endsWith(".json") && !f.endsWith(".design.json")).length;
  const filesBefore = await screenFiles(); // 画面の一覧はガジェットを出さないので、カードの数でなくファイルの数で比べる

  // 画面を開いたあとで、外 (git の取り込み・手の直し) で画面のファイルの名前を直す (更新日時はそのまま)
  const cart = JSON.parse(await fs.readFile(screenFile("cart"), "utf-8")) as { name: string };
  await fs.writeFile(screenFile("cart"), `${JSON.stringify({ ...cart, name: "カート (外で直した)" }, null, 2)}\n`);

  // 最後の画面を消して保存する
  const lastId = await page.locator(".data-list-card").last().getAttribute("data-row-id");
  await page.locator(".data-list-card").last().click();
  await page.keyboard.press("Delete");
  await expect(page.locator(".data-list-card.ghost")).toHaveCount(1);
  await page.getByTestId("list-save-btn").click();

  await expect.poll(screenFiles, { timeout: 15000 }).toBe(filesBefore - 1);
  const after = await harmony();
  expect(after.storageFormat?.split).toContain("entity-lists");
  for (const k of ["screens", "tables", "processFlows", "views", "viewDefinitions", "sequences", "pageLayouts"]) expect(after.entities?.[k], k).toBeUndefined();
  expect((JSON.parse(await fs.readFile(screenFile("cart"), "utf-8")) as { name: string }).name).toBe("カート (外で直した)");
  if (lastId) await expect(fs.access(screenFile(lastId))).rejects.toThrow();

  // 開き直すと、外で直した名前が一覧に出る
  await page.reload();
  await expect(page.locator(".data-list-card", { hasText: "カート (外で直した)" })).toBeVisible({ timeout: 15000 });
});

test("読めない設計のファイルは、一覧に「読めないファイル」と出て、ほかの設計は見える", async ({ page }) => {
  await fs.writeFile(path.join(ws.workspacePath, "harmony", "tables", "cart.json"), "{ 壊れた");
  await ws.gotoActive(page, "/table/list");
  await expect(page.getByText("読めないファイル")).toBeVisible({ timeout: 15000 });
  await expect(page.getByText("注文", { exact: true }).first()).toBeVisible();
});
