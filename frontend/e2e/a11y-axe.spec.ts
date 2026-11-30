/**
 * アクセシビリティの自動検査 (axe-core)。主要画面を開いて、WCAG 2.1 A / AA の規則に違反する部品が無いことを確かめる。
 *
 * 既存の a11y-names.spec.ts (操作部品の名前)・a11y-structure.spec.ts (ランドマーク・見出し) は、決めた点だけを見る手書きの検査。
 * axe は、ARIA の属性の正しさ・役割と子の関係・id の重複・入力欄のラベル・表の見出しなど、約 90 の規則をまとめて見る (改善提案 50 件 第 3 弾、#1611)。
 *
 * - 重大度が critical / serious の違反は、0 件でなければ失敗する (既知のものは、下の KNOWN に理由つきで書く。増やさない)
 * - 色のコントラスト (color-contrast) は見ない: 両テーマの配色は `npm run ui:audit` が、トークンの組で確かめている
 * - 設計対象アプリの見本 (画面デザインの紙面・帳票の用紙) の中は見ない: Harmony 自身の画面ではなく、設計の中身
 */
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { setupTestWorkspace, cleanupRealWorkspaces, isMcpRunning, type OpenedWorkspace } from "./helpers/realWorkspace";

const KEY = `a11y-axe-${Date.now()}`;
let ws: OpenedWorkspace;

test.beforeAll(async () => {
  test.skip(!(await isMcpRunning()), "backend 未起動");
  ws = await setupTestWorkspace({ key: KEY, fromExample: "retail" });
});
test.afterAll(async () => { await cleanupRealWorkspaces([KEY]); });

const ROUTES = [
  "/", "/document", "/analysis", "/operations", "/markers", "/screen/flow", "/screen/list", "/screen/items/cart", "/screen/design/cart",
  "/table/list", "/table/edit/order-item", "/table/er", "/process-flow/list", "/process-flow/edit/order-confirm",
  "/business-flow/list", "/report/list", "/conventions/catalog", "/extensions", "/generic-definition",
  "/sequence/list", "/view/list", "/view-definition/list", "/page-layout/list", "/gadget/list", "/project/tech-stack",
];

/** 設計対象アプリの見本 (Harmony 自身の画面ではない) */
// 画面デザインの紙面 (.sld-paper)・帳票の用紙 (.rpe-paper-wrap)・設計書の紙面 (.hd-doc)
const EXCLUDE = [".sld-paper", ".rpe-paper-wrap", ".hd-doc", ".react-flow__minimap", ".react-flow__attribution"];

/** 既知の違反 (規則の id → 理由)。ここに無い critical / serious の違反が出たら失敗する。直したら、ここから消す */
const KNOWN: Record<string, string> = {};

test("主要画面に、axe の critical / serious の違反が無い @smoke", async ({ page }) => {
  test.setTimeout(300000);
  const found: string[] = [];
  for (const route of ROUTES) {
    await ws.gotoActive(page, route);
    await page.waitForTimeout(700);
    let builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).disableRules(["color-contrast"]);
    for (const sel of EXCLUDE) builder = builder.exclude(sel);
    const res = await builder.analyze();
    for (const v of res.violations) {
      if (v.impact !== "critical" && v.impact !== "serious") continue;
      if (v.id in KNOWN) continue;
      const where = v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(" | ");
      found.push(`${route}: [${v.impact}] ${v.id} — ${v.help} (${v.nodes.length} か所: ${where})`);
    }
  }
  expect(found, "axe の違反です。部品を直すか、直せない理由があるなら KNOWN に規則の id と理由を書いてください").toEqual([]);
});
