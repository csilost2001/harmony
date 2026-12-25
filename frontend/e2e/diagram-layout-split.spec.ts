/**
 * 画面の遷移・画面フローの配置・ER 図の配置を 1 件 1 ファイルで保存する形 (#1831。docs/spec/diagram-layout-storage.md) を、画面で使う。
 * - 画面フローに、移す前と同じ画面と遷移が出る (遷移・配置は 1 件ずつのファイルから読む)
 * - 画面一覧で画面を 1 つ消して保存すると、その画面の位置のファイルと、つながる遷移のファイルだけが消える (ほかの遷移・位置のファイルは変わらない)
 * - ER 図に、移す前と同じテーブルの箱が出る
 */
import { test, expect } from "@playwright/test";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, repoPath, type OpenedWorkspace } from "./helpers/realWorkspace";

const KEY = `diagram-layout-split-${Date.now()}`;
let ws: OpenedWorkspace;

test.beforeEach(async () => {
  test.skip(!(await isMcpRunning()), "backend 未起動");
  ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
  // ER 図の配置を置いてから (サンプルには無い)、新しい形へ移す (移す命令そのもの。backend は動いているが、画面はまだ開いていない)
  await fs.writeFile(path.join(ws.workspacePath, "harmony", "er-layout.json"), `${JSON.stringify({ positions: { cart: { x: 40, y: 40 }, order: { x: 340, y: 40 } }, logicalRelations: [], updatedAt: "2026-12-01T00:00:00.000Z" }, null, 2)}\n`);
  execFileSync("npx", ["tsx", repoPath("scripts/migrate-storage.mts"), ws.workspacePath, "--only", "screen-transitions,screen-flow-positions,er-layout", "--apply", "--even-if-running"], { cwd: repoPath(), stdio: "ignore" });
});
test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });

const data = (...p: string[]) => path.join(ws.workspacePath, "harmony", ...p);
/** 1 件ずつのフォルダの全部のファイル (道 → 中身) */
async function snapshot(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const d of ["screen-transitions", "screen-flow-positions/positions", "screen-flow-positions/transitions"]) {
    for (const f of await fs.readdir(data(...d.split("/"))).catch(() => [] as string[])) out[`${d}/${f}`] = await fs.readFile(data(...d.split("/"), f), "utf-8");
  }
  return out;
}

test("画面フローに移す前と同じ画面と遷移が出る。画面を 1 つ消して保存すると、その画面の位置とつながる遷移のファイルだけが消える @regression", async ({ page }) => {
  const harmony = JSON.parse(await fs.readFile(path.join(ws.workspacePath, "harmony.json"), "utf-8")) as { storageFormat?: { split?: string[] }; entities: { screens: Array<{ id: string }>; screenTransitions: unknown[] } };
  expect(harmony.storageFormat?.split).toEqual(["screen-transitions", "screen-flow-positions", "er-layout"]);
  expect(harmony.entities.screenTransitions).toEqual([]);
  const before = await snapshot();
  const transitions = Object.keys(before).filter((k) => k.startsWith("screen-transitions/"));
  expect(transitions.length).toBe(12);

  // 画面フロー: 画面と遷移が出る
  await ws.gotoActive(page, "/screen/flow");
  await expect(page.locator(".react-flow__node").first()).toBeVisible({ timeout: 20000 });
  await expect(page.locator(".react-flow__edge")).toHaveCount(12, { timeout: 15000 });

  // 画面一覧で、遷移のある画面 (注文完了) を消して保存する
  const last = "order-complete";
  const connected = await Promise.all(transitions.map(async (k) => ({ k, v: (JSON.parse(before[k]) as { value: { sourceScreenId: string; targetScreenId: string } }).value })));
  const gone = connected.filter((x) => x.v.sourceScreenId === last || x.v.targetScreenId === last).map((x) => x.k);
  await ws.gotoActive(page, "/screen/list");
  page.on("dialog", (d) => void d.accept());
  await expect(page.locator(".data-list-card").first()).toBeVisible({ timeout: 15000 });
  await page.locator(".data-list-card", { hasText: "注文完了" }).first().click();
  await page.keyboard.press("Delete");
  await expect(page.locator(".data-list-card.ghost")).toHaveCount(1);
  await page.getByTestId("list-save-btn").click();
  expect(gone.length).toBeGreaterThan(0);
  await expect.poll(async () => (await fs.readdir(data("screen-transitions"))).filter((f) => gone.includes(`screen-transitions/${f}`)).length, { timeout: 15000 }).toBe(0);
  await expect.poll(async () => (await fs.readdir(data("screen-flow-positions", "positions"))).includes(`${last}.json`), { timeout: 15000 }).toBe(false);

  const after = await snapshot();
  const changed = Object.keys({ ...before, ...after }).filter((k) => before[k] !== after[k]).sort();
  // 消えたのは、その画面の位置と、つながる遷移 (と、その線の付け所) のファイルだけ。ほかのファイルは 1 文字も変わらない
  const goneHandles = gone.map((k) => k.replace(/^screen-transitions\//, "screen-flow-positions/transitions/")).filter((k) => k in before);
  const position = `screen-flow-positions/positions/${last}.json`;
  const removed = [...(position in before ? [position] : []), ...gone, ...goneHandles];
  for (const k of removed) expect(after[k], k).toBeUndefined();
  // ほかの変化は、前の形と同じ画面フローの保存の決まりのものだけ: 位置の無かった画面に既定の位置を置く (ファイルが増える)・
  // 中身の無い線の付け所 ({}) を外す。中身のあるほかのファイルは 1 文字も変わらない
  const others = changed.filter((k) => !removed.includes(k));
  for (const k of others) {
    const placed = k.startsWith("screen-flow-positions/positions/") && before[k] === undefined && after[k] !== undefined;
    const emptyHandle = k.startsWith("screen-flow-positions/transitions/") && after[k] === undefined && JSON.stringify((JSON.parse(before[k]) as { value: unknown }).value) === "{}";
    expect(placed || emptyHandle, k).toBe(true);
  }
  // harmony.json の遷移の欄は、中身の無いまま
  expect((JSON.parse(await fs.readFile(path.join(ws.workspacePath, "harmony.json"), "utf-8")) as { entities: { screenTransitions: unknown[] } }).entities.screenTransitions).toEqual([]);
});

test("ER 図に、移す前と同じテーブルの箱が出る (位置は 1 つずつのファイルから読む)", async ({ page }) => {
  expect((await fs.readdir(data("er-layout", "positions"))).sort()).toEqual(["cart.json", "order.json"]);
  await ws.gotoActive(page, "/table/er");
  await expect(page.getByTestId("diagram-zoom-level")).toBeVisible({ timeout: 20000 });
  await expect(page.locator(".react-flow__node").first()).toBeVisible({ timeout: 20000 });
  // 開いただけでは、1 件ずつのファイルも er-layout.json も書き換えない
  const erJson = await fs.readFile(data("er-layout.json"), "utf-8");
  await page.waitForTimeout(1500);
  expect(await fs.readFile(data("er-layout.json"), "utf-8")).toBe(erJson);
  expect(JSON.parse(await fs.readFile(data("er-layout", "positions", "cart.json"), "utf-8")).value).toEqual({ x: 40, y: 40 });
});
