/**
 * この版の知らない保存の形 (harmony.json の storageFormat) のワークスペースは、画面のどの道から開いても断り、
 * ファイルを 1 文字も変えない (#1828)。
 *  - 画面でフォルダを選んで開く (一覧の「追加」の窓): 開くボタンを出さず、新しい形だと出す
 *  - 最近開いた一覧から開く: 断りの文を出し、ダッシュボードへ入らない
 *  - URL (/w/<id>/) で直接開く: 選択画面へ戻し、断りの文を出す
 * 印の無い今のワークスペースは、今までどおり開ける。
 *
 * 前提: backend / frontend は playwright.config.ts の webServer が起動する。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { test, expect } from "@playwright/test";
import { copyExampleWorkspace, isMcpRunning, sendBrowserRequest, tempWorkspacePath } from "./helpers/realWorkspace";

const KEY = "ws-format-unsupported";
const MARKER = { version: 2, split: ["registry"], writtenBy: "9.9.0" };

function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = crypto.createHash("sha1").update(fs.readFileSync(p)).digest("hex");
    }
  };
  walk(dir);
  return out;
}

/** 外 (git の取り込みなど) で印を付ける */
async function setMarker(dir: string): Promise<void> {
  const file = path.join(dir, "harmony.json");
  const j = JSON.parse(await fsp.readFile(file, "utf-8")) as Record<string, unknown>;
  j.storageFormat = MARKER;
  await fsp.writeFile(file, JSON.stringify(j, null, 2) + "\n");
}

async function forgetRecent(dir: string): Promise<void> {
  const list = (await sendBrowserRequest("workspace.list").catch(() => null)) as { workspaces?: Array<{ id: string; path: string }> } | null;
  for (const w of list?.workspaces ?? []) if (w.path === dir) await sendBrowserRequest("workspace.remove", { id: w.id }).catch(() => undefined);
}

test.describe("知らない保存の形のワークスペースは、画面のどこから開いても断る (#1828)", { tag: ["@regression"] }, () => {
  let dir = "";
  let id = "";

  test.beforeEach(async () => {
    test.skip(!(await isMcpRunning()), "backend が起動していない");
    dir = (await copyExampleWorkspace("retail", KEY)).workspacePath;
    // 印が付く前に 1 回開いて、最近開いた一覧に載せる (前の形のときに使っていたワークスペース)
    const opened = (await sendBrowserRequest("workspace.open", { path: dir })) as { active: { id: string } };
    id = opened.active.id;
    await sendBrowserRequest("workspace.close").catch(() => undefined);
    await setMarker(dir);
  });

  test.afterEach(async () => {
    await forgetRecent(tempWorkspacePath(KEY));
    await fsp.rm(tempWorkspacePath(KEY), { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  });

  test("一覧の「追加」の窓でフォルダを選ぶと、開くボタンを出さず、新しい形で開けないと出す", async ({ page }) => {
    const before = snapshot(dir);
    await page.goto("/workspace/list");
    await page.locator("button", { hasText: "追加" }).first().click();
    const dialog = page.locator(".tbl-modal");
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("workspace-path-input").fill(dir);
    const status = dialog.getByTestId("workspace-status");
    await expect(status).toHaveAttribute("data-status", "invalid", { timeout: 15_000 });
    await expect(status).toContainText("新しい形で書かれていて、この版の Harmony では開けません");
    await expect(status).toContainText("新しい保存の形 (保存の形 2");
    await expect(status).toContainText("Harmony 9.9.0 で書かれた");
    await expect(dialog.getByRole("button", { name: "開く", exact: true })).toHaveCount(0);
    expect(snapshot(dir)).toEqual(before);
  });

  test("最近開いた一覧から開くと、断りの文を出し、ダッシュボードへ入らない", async ({ page }) => {
    const before = snapshot(dir);
    await page.goto("/workspace/list");
    const row = page.getByText(dir, { exact: false }).first();
    await expect(row).toBeVisible({ timeout: 15_000 });
    await row.dblclick();
    await expect(page.getByText("読み違えないよう断ります").first()).toBeVisible({ timeout: 15_000 });
    await expect(page).toHaveURL(/\/workspace\/list/);
    expect(snapshot(dir)).toEqual(before);
  });

  test("URL (/w/<id>/) で直接開くと、選択画面へ戻し、断りの文を出す", async ({ page }) => {
    const before = snapshot(dir);
    await page.goto(`/w/${id}/`);
    await expect(page).toHaveURL(/\/workspace\/select/, { timeout: 20_000 });
    await expect(page.getByText("読み違えないよう断ります").first()).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText("Harmony 9.9.0 で書かれた").first()).toBeVisible();
    expect(snapshot(dir)).toEqual(before);
  });
});

test.describe("印の無い今のワークスペースは、今までどおり開ける (#1828)", { tag: ["@regression"] }, () => {
  const key = `${KEY}-current`;
  test.afterEach(async () => {
    await forgetRecent(tempWorkspacePath(key));
    await fsp.rm(tempWorkspacePath(key), { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  });

  test("一覧の「追加」の窓でフォルダを選ぶと開け、ダッシュボードに入る", async ({ page }) => {
    test.skip(!(await isMcpRunning()), "backend が起動していない");
    const dir = (await copyExampleWorkspace("retail", key)).workspacePath;
    await page.goto("/workspace/list");
    await page.locator("button", { hasText: "追加" }).first().click();
    const dialog = page.locator(".tbl-modal");
    await dialog.getByTestId("workspace-path-input").fill(dir);
    const open = dialog.getByRole("button", { name: "開く", exact: true });
    await expect(open).toBeVisible({ timeout: 15_000 });
    await open.click();
    await expect(page).toHaveURL(/\/w\/[^/]+\/?$/, { timeout: 15_000 });
    expect((JSON.parse(await fsp.readFile(path.join(dir, "harmony.json"), "utf-8")) as Record<string, unknown>).storageFormat).toBeUndefined();
  });
});
