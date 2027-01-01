#!/usr/bin/env node
/**
 * theme-audit — 起動中の dev server で全主要画面を開き、ライト / ダーク各テーマで
 *   (1) 文字と背景のコントラスト不足 (WCAG 比 < 3.0)
 *   (2) テーマに合わない大きな面 (ライトで暗い面 / ダークで明るい面)
 * を機械検出する。dev server が起動していなければ自動で起動し、終了時に止める。指摘があれば終了コード 1。
 * 上部ヘッダー (.common-header) と設計キャンバス (iframe) は対象外。
 *
 * 使い方:
 *   node scripts/dev/theme-audit.mjs [--ws <workspace>] [--theme light|dark|both] [--only a,b] [--json out.json]
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { ensureDevServers, resolveWorkspace, DEV_BASE_URL } from "./lib/dev-servers.mjs";

const require = createRequire(path.resolve("frontend/package.json"));
const { chromium } = require("@playwright/test");

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, cur, i, arr) => {
  if (cur.startsWith("--")) acc.push([cur.slice(2), arr[i + 1]?.startsWith("--") || arr[i + 1] === undefined ? "1" : arr[i + 1]]);
  return acc;
}, []));
const BASE = args.base ?? DEV_BASE_URL; // この作業フォルダの画面 (本体の作業ツリーは 5173。#1703)
const wsPath = resolveWorkspace(args.ws ?? "workspaces/dogfood-redesign-20261008");
const themes = (args.theme ?? "both") === "both" ? ["light", "dark"] : [args.theme];
const only = args.only ? new Set(args.only.split(",")) : null;

const harmonyJson = JSON.parse(fs.readFileSync(path.join(wsPath, "harmony.json"), "utf-8"));
const dataDir = path.join(wsPath, harmonyJson.dataDir ?? "harmony");
const firstId = (sub) => {
  const dir = path.join(dataDir, sub);
  if (!fs.existsSync(dir)) return null;
  const f = fs.readdirSync(dir).filter((n) => n.endsWith(".json") && !n.includes(".design.") && !n.includes("puck-data")).sort()[0];
  return f ? f.replace(/\.json$/, "") : null;
};
// 見た目の決めごと (汎用定義 design-tokens。#1859) と、部品の意味の欄 (emptyText など) を持つ画面 (あるワークスペースだけ)
const firstGenericId = (kind) => firstId(path.join("generic-definitions", kind));
const firstSemanticScreenId = () => {
  const dir = path.join(dataDir, "screens");
  if (!fs.existsSync(dir)) return null;
  for (const n of fs.readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    try { if (/"(emptyText|loading|longText|importance)"/.test(fs.readFileSync(path.join(dir, n), "utf8"))) return n.replace(/\.json$/, ""); } catch { /* 読めないものは飛ばす */ }
  }
  return null;
};
/** kind = kanban で kanban の設定があるビュー定義 (カンバンの欄を見る。#1636)。無ければ null */
const firstKanbanId = () => {
  const dir = path.join(dataDir, "view-definitions");
  if (!fs.existsSync(dir)) return null;
  for (const n of fs.readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
    try { const v = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")); if (v.kind === "kanban" && v.kanban) return n.replace(/\.json$/, ""); } catch { /* 読めないものは飛ばす */ }
  }
  return null;
};
/**
 * アクションが 1 つも無い処理フロー (作った直後の「アクションがありません」の案内を見る。#1762)。
 * 検査用の複製 (.tmp/ の中) には、無ければ置く。利用者のワークスペースには書かず、あるものだけを使う
 */
const emptyFlowId = (() => {
  const dir = path.join(dataDir, "process-flows");
  if (fs.existsSync(dir)) {
    for (const n of fs.readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
      try { const f = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")); if (Array.isArray(f.actions) && f.actions.length === 0) return n.replace(/\.json$/, ""); } catch { /* 読めないものは飛ばす */ }
    }
  }
  const tmpRoot = path.resolve(".tmp") + path.sep;
  if (!path.resolve(wsPath).startsWith(tmpRoot)) return null;
  const id = "theme-audit-empty";
  const now = "2026-12-23T00:00:00.000Z";
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${id}.json`), JSON.stringify({
    meta: { id, uuid: "5f1d7c2e-3b4a-4c6d-9e8f-0a1b2c3d4e5f", name: "空の処理フロー (配色の検査)", flowType: "common", maturity: "draft", createdAt: now, updatedAt: now },
    actions: [],
  }, null, 2));
  return id;
})();
/** 操作に失敗して、開くはずの部品を検査できなかった項目 */
const opFailures = [];
/** ヘッダーの「その他」を開いて、名前で始まる項目を押す (表示の設定・レビューなどは「その他」の中にある #1763) */
const openHeaderMore = async (page, name) => {
  await page.getByTestId("header-more-open").click();
  await page.getByRole("menuitem", { name }).click();
};
const routes = [
  ["dashboard", "/"], ["screen-flow", "/screen/flow"], ["screen-list", "/screen/list"],
  ["screen-design", "/screen/design/cart"], ["screen-items", "/screen/items/cart"],
  ["table-list", "/table/list"], ["table-edit", "/table/edit/cart"], ["er", "/table/er"],
  ["process-flow-list", "/process-flow/list"], ["process-flow-edit", "/process-flow/edit/order-confirm"],
  ...(emptyFlowId ? [["process-flow-empty", `/process-flow/edit/${emptyFlowId}`]] : []),
  // 頁の見出しのドロップダウン (#1765): 処理フローのアクション・表示、編集画面の「… その他」。表示の切り替えで本文に出す流れ図・机上演習
  ["op-pf-action-menu", "/process-flow/edit/order-confirm", null, async (page) => { await page.getByTestId("pf-action-menu").click(); await page.getByRole("dialog", { name: "アクション" }).waitFor(); }],
  ["op-pf-view-menu", "/process-flow/edit/order-confirm", null, async (page) => { await page.getByTestId("pf-view-menu").click(); await page.getByRole("menuitemradio").first().waitFor(); }],
  ["process-flow-flowchart", "/process-flow/edit/order-confirm", null, async (page) => { await page.getByTestId("pf-view-menu").click(); await page.getByTestId("pf-view-flowchart").click(); await page.getByTestId("fdd-svg").waitFor(); }],
  ["process-flow-walk", "/process-flow/edit/order-confirm", null, async (page) => { await page.getByTestId("pf-view-menu").click(); await page.getByTestId("pf-view-walk").click(); await page.getByTestId("fdd-walk").waitFor(); }],
  ["op-page-more", "/table/edit/cart", null, async (page) => { await page.getByTestId("page-more-open").click(); await page.getByRole("menuitem").first().waitFor(); }],
  ["sequence-list", "/sequence/list"], ["sequence-edit", `/sequence/edit/${firstId("sequences")}`],
  ["view-list", "/view/list"], ["view-edit", `/view/edit/${firstId("views")}`],
  ["view-definition-list", "/view-definition/list"], ["view-definition-edit", `/view-definition/edit/${firstId("view-definitions")}`],
  ...(firstKanbanId() ? [["view-definition-kanban", `/view-definition/edit/${firstKanbanId()}`, null, async (page) => { await page.getByTestId("vd-kanban-section").scrollIntoViewIfNeeded(); }]] : []),
  ["page-layout-list", "/page-layout/list"], ["page-layout-edit", `/page-layout/edit/${firstId("page-layouts")}`],
  ...(firstGenericId("design-tokens") ? [["generic-definition-design-tokens", `/generic-definition/design-tokens/${firstGenericId("design-tokens")}`]] : []),
  // 右の詳細の「状態と大事さ」(一覧表か表示の項目を選ぶ) と、紙面の「表示」メニューの配色 (#1859)
  ...(firstSemanticScreenId() ? [
    ["screen-design-semantics", `/screen/design/${firstSemanticScreenId()}`, null, async (page) => { await page.locator(".sld-node:has(.pv-table-wrap), .sld-node:has(.pv-display)").locator("visible=true").first().click(); await page.getByTestId("layout-semantic-props").waitFor(); await page.getByTestId("layout-semantic-props").scrollIntoViewIfNeeded(); }],
    ["screen-design-view-menu", `/screen/design/${firstSemanticScreenId()}`, null, async (page) => { await page.getByTestId("layout-view-menu-toggle").click(); await page.getByTestId("layout-color-scheme").waitFor(); }],
  ] : []),
  ["gadget-list", "/gadget/list"], ["generic-definition", "/generic-definition"],
  ["generic-definition-list", "/generic-definition/message"], ["conventions", "/conventions/catalog"],
  ["extensions", "/extensions"], ["tech-stack", "/project/tech-stack"], ["document", "/document"], ["analysis", "/analysis"], ["operations", "/operations"],
  // 設計の分析の各タブ (開くタブは localStorage で決まる。第 3 要素 = 先に入れる localStorage の [キー, 値])
  ...["impact", "maps", "cleanup", "ops", "progress", "rules", "export"].map((t) => [`analysis-${t}`, "/analysis", ["harmony.analysis.tab", t]]),
  // 連携と運用の各タブ
  ...["audit", "git", "notify", "generation", "import", "access", "version"].map((t) => [`operations-${t}`, "/operations", ["harmony.operations.tab", t]]),
  // 操作で開く部品 (ダイアログ・ポップオーバー・ツアー)。第 4 要素 = 画面を開いたあとに行う操作 (終わったら Esc で閉じる)
  ["op-command-palette", "/", null, async (page) => { await page.keyboard.press("Control+k"); await page.getByTestId("quick-open-input").fill(">"); }],
  ["op-display-settings", "/", null, async (page) => { await openHeaderMore(page, "表示の設定"); }],
  ["op-header-more", "/", null, async (page) => { await page.getByTestId("header-more-open").click(); await page.getByRole("menuitem").first().waitFor(); }],
  ["op-notifications", "/", null, async (page) => { await page.getByTestId("notif-open").click(); }],
  ["op-favorites", "/", null, async (page) => { await page.getByTestId("favorites-open").click(); }],
  ["op-review-panel", "/table/edit/cart", null, async (page) => { await openHeaderMore(page, "この設計のレビュー"); }],
  ["op-doc-template", "/document", null, async (page) => { await page.getByTestId("ddv-template").click(); await page.getByTestId("dt-tab-revisions").click(); await page.getByTestId("dt-rev-add").click(); }],
  ["op-replace", "/", null, async (page) => { await page.keyboard.press("Control+Shift+H"); await page.getByTestId("replace-query").fill("カート"); await page.getByTestId("replace-search").click(); await page.waitForTimeout(1500); }],
  ["op-tour", "/table/edit/cart", null, async (page) => { await page.keyboard.press("Control+k"); await page.getByTestId("quick-open-input").fill(">ツアー"); await page.keyboard.press("Enter"); }],
  ["op-column-grid", "/table/edit/cart", null, async (page) => { await page.getByTestId("columns-grid-toggle").click(); }],
  ["op-snippet", "/table/edit/cart", null, async (page) => { await page.getByTestId("snippet-open").click(); }],
  ["op-help-hint", "/screen/items/cart", null, async (page) => { await page.getByTestId("help-screenItem.id").click(); }],
  ["op-split", "/", null, async (page) => { await page.evaluate(() => { const id = location.pathname.split("/")[2]; sessionStorage.setItem(`harmony.split:${id}`, JSON.stringify({ path: "/table/list", label: "テーブル一覧", tabId: null })); }); await page.reload(); await page.waitForTimeout(2500); }],
  // 承認の確認 (#1856): URL の ?approval= で開く。図の部品を押すと、印を付ける欄が出る
  ["approval-review", "/?approval=screen:product-search"],
  ["approval-review-pin", "/?approval=screen:product-search", null, async (page) => { await page.getByTestId("apr-figure-after").locator("[data-node-id]").first().click(); await page.getByTestId("apr-pin").waitFor({ timeout: 5000 }); }],
  ["report-list", "/report/list"], ["report-edit", `/report/edit/${firstId("reports") ?? "delivery-note"}`],
  ["business-flow-list", "/business-flow/list"], ["business-flow-edit", `/business-flow/edit/${firstId("business-flows") ?? "order-to-shipment"}`],
].filter(([n]) => !only || only.has(n));

const auditFn = (theme) => {
  const parse = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return [p[0], p[1], p[2], p[3] ?? 1];
  };
  const rl = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
  const L = ([r, g, b]) => 0.2126 * rl(r) + 0.7152 * rl(g) + 0.0722 * rl(b);
  const blend = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const effectiveBg = (el) => {
    const stack = [];
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const c = parse(getComputedStyle(e).backgroundColor);
      if (c && c[3] > 0) { stack.push(c); if (c[3] >= 0.99) break; }
    }
    let bg = theme === "dark" ? [16, 19, 27, 1] : [243, 245, 248, 1];
    for (let i = stack.length - 1; i >= 0; i--) bg = blend(stack[i], bg);
    return bg;
  };
  const selector = (el) => {
    const parts = [];
    for (let e = el, d = 0; e && e.nodeType === 1 && d < 3; e = e.parentElement, d++) {
      const cls = [...e.classList].slice(0, 2).join(".");
      parts.unshift(e.tagName.toLowerCase() + (cls ? "." + cls : ""));
    }
    return parts.join(" > ");
  };
  const skip = (el) => el.closest(".common-header, .react-flow__minimap, iframe, .gjs-frame, [data-theme-audit-skip]") && !el.closest(".notif-pop, .disp-pop, .fav-pop, .rv-pop");
  const contrast = [];
  const seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const text = n.textContent.trim();
    if (!text) continue;
    const el = n.parentElement;
    if (!el || skip(el)) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === "hidden" || cs.display === "none" || Number(cs.opacity) < 0.5) continue;
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0 || r.bottom < 0 || r.top > innerHeight) continue;
    if (el.closest("[disabled], .disabled, :disabled")) continue;
    const fg = parse(cs.color); if (!fg) continue;
    const bg = effectiveBg(el);
    const fgc = blend(fg, bg);
    const a = L(fgc), b = L(bg);
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    if (ratio < 3) {
      const key = selector(el);
      if (seen.has(key)) continue;
      seen.add(key);
      contrast.push({ sel: key, text: text.slice(0, 24), ratio: Math.round(ratio * 100) / 100, color: cs.color, bg: `rgb(${bg.slice(0, 3).map(Math.round).join(",")})` });
    }
  }
  const surfaces = [];
  for (const el of document.querySelectorAll("body *")) {
    if (skip(el)) continue;
    const r = el.getBoundingClientRect();
    if (r.width * r.height < 40000 || r.bottom < 0 || r.top > innerHeight) continue;
    const c = parse(getComputedStyle(el).backgroundColor);
    if (!c || c[3] < 0.9) continue;
    const l = L(c);
    if ((theme === "light" && l < 0.08) || (theme === "dark" && l > 0.5)) {
      surfaces.push({ sel: selector(el), bg: getComputedStyle(el).backgroundColor, area: Math.round(r.width * r.height) });
    }
  }
  return { contrast: contrast.slice(0, 25), surfaces: surfaces.slice(0, 10) };
};

const servers = await ensureDevServers();
const browser = await chromium.launch();
const report = {};
for (const theme of themes) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: theme });
  const page = await context.newPage();
  await page.addInitScript((t) => { try { localStorage.setItem("harmony.appTheme", t); } catch { /* ignore */ } }, theme);
  await page.goto(`${BASE}/workspace/select`);
  await page.getByTestId("workspace-open-or-create").click();
  await page.locator(".tbl-modal input[type='text']").first().fill(wsPath);
  await page.waitForFunction(() => { const b = document.querySelector(".tbl-modal .tbl-btn-primary"); return b && !b.hasAttribute("disabled"); }, null, { timeout: 15000 });
  await page.locator(".tbl-modal .tbl-btn-primary").click();
  await page.waitForURL(/\/w\/[^/]+\//, { timeout: 15000 });
  const wsPrefix = (await page.evaluate(() => location.pathname)).match(/^\/w\/[^/]+/)[0];
  for (const [name, route, ls, act] of routes) {
    if (ls) await page.evaluate(([k, v]) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } }, ls);
    await page.evaluate((p) => { window.history.pushState({}, "", p); window.dispatchEvent(new PopStateEvent("popstate")); }, `${wsPrefix}${route}`);
    await page.waitForTimeout(1200);
    await page.evaluate(() => (document.querySelector('[data-testid="resume-discard"]'))?.click());
    if (act) { try { await act(page); await page.waitForTimeout(400); } catch (e) { opFailures.push(`${theme} ${name}`); console.log(`  (${name}: 操作に失敗: ${String(e.message).split("\n")[0]})`); } }
    const r = await page.evaluate(auditFn, theme);
    if (act) { await page.keyboard.press("Escape").catch(() => undefined); await page.evaluate(() => sessionStorage.clear()); }
    report[`${theme}:${name}`] = r;
    const issues = r.contrast.length + r.surfaces.length;
    console.log(`${theme.padEnd(5)} ${name.padEnd(24)} 低コントラスト ${String(r.contrast.length).padStart(2)} / 不一致面 ${r.surfaces.length}${issues ? "" : "  ✓"}`);
  }
  await context.close();
}
await browser.close();
servers.stop();
if (args.json) fs.writeFileSync(args.json, JSON.stringify(report, null, 2));
// 指摘があれば失敗として終わる (コミット前・報告前の確認で終了コードを使えるように)
const total = Object.values(report).reduce((n, r) => n + r.contrast.length + r.surfaces.length, 0);
console.log(total ? `\n指摘 ${total} 件` : "\n指摘 0 件");
// 操作できなかった項目は、開くはずの部品を見ていない。指摘 0 件でも、検査が漏れているので失敗にする
if (opFailures.length) console.log(`操作に失敗して検査できなかった項目 ${opFailures.length} 件: ${opFailures.join("、")}\n画面のボタンの変更に、この道具の routes の操作を合わせてください`);
process.exit(total || opFailures.length ? 1 : 0);
