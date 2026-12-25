/**
 * 規約を 1 件 1 ファイル (conventions/<区分>/<キー>.json) で保存する形 (#1830。docs/spec/conventions-storage.md) を、画面で使う。
 * - 規約カタログに、移す前と同じ規約が出る
 * - 1 件足して保存すると、その規約のファイルだけができる (catalog.json と、ほかの規約のファイルは変わらない)
 * - 画面を開いたあとで、外 (git の取り込み・手の直し) で 1 件のファイルを直すと、画面が読み直して出す (規約のフォルダの見張り)。そのあとの保存は、それを戻さない
 */
import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, repoPath, type OpenedWorkspace } from "./helpers/realWorkspace";

const KEY = `conventions-split-${Date.now()}`;
let ws: OpenedWorkspace;

test.beforeEach(async () => {
  test.skip(!(await isMcpRunning()), "backend 未起動");
  ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  // 新しい形へ移す (移す命令そのもの。backend は動いているが、画面はまだ開いていない)
  execFileSync("npx", ["tsx", repoPath("scripts/migrate-storage.mts"), ws.workspacePath, "--only", "conventions", "--apply", "--even-if-running"], { cwd: repoPath(), stdio: "ignore" });
});
test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });

const conv = (...p: string[]) => path.join(ws.workspacePath, "harmony", "conventions", ...p);
/** 規約のフォルダの全部のファイル (道 → 中身) */
async function snapshot(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  out["catalog.json"] = await fs.readFile(conv("catalog.json"), "utf-8");
  for (const d of await fs.readdir(conv(), { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    for (const f of await fs.readdir(conv(d.name))) out[`${d.name}/${f}`] = await fs.readFile(conv(d.name, f), "utf-8");
  }
  return out;
}

test("規約カタログで 1 件足して保存すると、その規約のファイルだけができる。開いたあとで外で直した規約も戻さない @regression", async ({ page }) => {
  const harmony = JSON.parse(await fs.readFile(path.join(ws.workspacePath, "harmony.json"), "utf-8")) as { storageFormat?: { split?: string[] } };
  expect(harmony.storageFormat?.split).toContain("conventions");
  const before = await snapshot();
  expect(Object.keys(before)).toContain("msg/stockShortage.json");

  await ws.gotoActive(page, "/conventions/catalog");
  await expect(page.locator(".conventions-catalog-view")).toBeVisible({ timeout: 15000 });
  // 移す前と同じ規約が出る (メッセージの区分)
  await expect(page.locator(".conventions-key-badge", { hasText: /^stockShortage$/ })).toBeVisible({ timeout: 15000 });

  // 画面を開いたあとで (編集を始める前)、外で 1 件のファイルを直す → 画面が読み直して出す
  const otherFile = conv("msg", "cartItemAdded.json");
  const other = JSON.parse(await fs.readFile(otherFile, "utf-8")) as { order: number; value: Record<string, unknown> };
  const otherText = `${JSON.stringify({ ...other, value: { ...other.value, template: "外で直した" } }, null, 2)}\n`;
  await fs.writeFile(otherFile, otherText);
  await expect.poll(() => page.evaluate(() => [...document.querySelectorAll<HTMLInputElement>(".conventions-table input")].some((i) => i.value === "外で直した")), { timeout: 15000 }).toBe(true);

  await page.getByTestId("edit-mode-start").click();
  await expect(page.getByTestId("edit-mode-save")).toBeVisible();

  // 1 件足して保存する
  await page.locator(".conventions-new-key-input").fill("splitAdded");
  await page.locator(".conventions-entries button:has-text('追加')").click();
  await page.locator('.conventions-table input[placeholder*="必須入力"]').last().fill("画面で足した");
  await page.getByTestId("edit-mode-save").click();
  await expect.poll(() => fs.access(conv("msg", "splitAdded.json")).then(() => true, () => false), { timeout: 15000 }).toBe(true);

  const after = await snapshot();
  const changed = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]).sort();
  expect(changed).toEqual(["msg/cartItemAdded.json", "msg/splitAdded.json"]); // 外で直したファイルと、足したファイルだけ
  expect(after["msg/cartItemAdded.json"]).toBe(otherText); // 外の直しは戻らない
  expect((JSON.parse(after["msg/splitAdded.json"]) as { value: { template: string } }).value.template).toBe("画面で足した");
  expect(after["catalog.json"]).toBe(before["catalog.json"]);
});
