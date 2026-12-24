/**
 * 画面一覧・画面フローの保存が、harmony.json のほかの内容 (ページレイアウトの一覧・ビュー定義・技術スタックなど) を落とさないこと。
 * 前は、画面フローが知っている欄だけで harmony.json を組み立て直していて、ページレイアウトの一覧が消えていた。
 */
import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

const KEY = `screen-flow-keeps-registry-${Date.now()}`;
let ws: OpenedWorkspace;

test.beforeEach(async () => {
  test.skip(!(await isMcpRunning()), "backend 未起動");
  ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
});
test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });

test("画面一覧で画面を消して保存しても、ページレイアウトの一覧などが残る @regression", async ({ page }) => {
  const file = path.join(ws.workspacePath, "harmony.json");
  type Raw = { entities: Record<string, Array<{ id: string }>>; techStack?: unknown; extensionsApplied?: unknown };
  const read = async () => JSON.parse(await fs.readFile(file, "utf-8")) as Raw;
  const before = await read();
  expect(before.entities.pageLayouts.length).toBeGreaterThan(0);

  await ws.gotoActive(page, "/screen/list");
  page.on("dialog", (d) => void d.accept());
  await expect(page.locator(".data-list-card").first()).toBeVisible({ timeout: 15000 });
  await page.locator(".data-list-card").last().click();
  await page.keyboard.press("Delete");
  await expect(page.locator(".data-list-card.ghost")).toHaveCount(1);
  await page.getByTestId("list-save-btn").click();
  await expect.poll(async () => (await read()).entities.screens.length, { timeout: 15000 }).toBe(before.entities.screens.length - 1);

  const after = await read();
  for (const k of ["pageLayouts", "viewDefinitions", "tables", "processFlows", "views", "sequences"]) {
    // 前からあったものが、並びもそのまま残る (一覧に載っていなかったファイルは、読み出しで拾われて後ろに足されることがある)
    const ids = before.entities[k]?.map((x) => x.id) ?? [];
    expect(after.entities[k]?.map((x) => x.id).slice(0, ids.length), k).toEqual(ids);
  }
  expect(after.techStack).toEqual(before.techStack);
  expect(after.extensionsApplied).toEqual(before.extensionsApplied);
});
