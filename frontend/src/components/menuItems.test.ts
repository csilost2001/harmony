/**
 * メニューを 22 項目から 14 項目に短くする (#1771)。
 * - メニューは 14 項目で、1366×768 に収まる高さ (CSS の寸法からの見積もり。実際の高さはブラウザの試験 menu-sections.spec.ts で測る)
 * - 元の 22 のページは、どれも今までどおりの URL・アプリのタブ・Ctrl+K の候補を持ち、メニューから (直に、またはまとめた画面のタブで) 届く
 */
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { DASHBOARD_ITEM, MENU_GROUPS, MENU_ITEMS, MENU_SECTIONS, PAGE_ITEMS, sectionForPath, sectionTabPage } from "./menuItems";

const SRC = (f: string) => fs.readFileSync(path.resolve(__dirname, f), "utf-8");

/** 変更前のメニューの 22 のページの URL (この URL は変えない) */
const ORIGINAL_ROUTES = [
  "/screen/flow", "/screen/list", "/page-layout/list", "/gadget/list",
  "/process-flow/list", "/business-flow/list", "/report/list",
  "/table/list", "/table/er", "/view/list", "/view-definition/list", "/sequence/list",
  "/conventions/catalog", "/generic-definition", "/extensions", "/project/tech-stack",
  "/document", "/analysis", "/markers", "/operations",
  "/workspace/list", "/ai-settings",
];

describe("ヘッダーメニュー (#1771)", () => {
  it("14 項目で、区分の順に並ぶ", () => {
    expect(MENU_ITEMS).toHaveLength(14);
    expect(MENU_ITEMS.map((m) => m.label)).toEqual([
      "画面フロー", "画面一覧", "画面の部品",
      "処理フロー一覧", "業務フロー", "帳票",
      "データ", "プロジェクトの決まり",
      "設計書", "設計の分析", "マーカー (AI への指示)", "連携と運用",
      "ワークスペース", "AI 設定",
    ]);
    // 区分は MENU_GROUPS の順に、続けて並ぶ (同じ区分が飛び飛びにならない)
    const groups = MENU_ITEMS.map((m) => m.group);
    const order = groups.filter((g, i) => g !== groups[i - 1]);
    expect(order).toEqual([...MENU_GROUPS]);
  });

  it("隣どうしに似た名前 (「一覧」「定義」を除くと同じ名前。前の「ビュー一覧」と「ビュー定義一覧」など) が並ばない", () => {
    const norm = (s: string) => s.replace(/一覧$/, "").replace(/定義$/, "");
    for (let i = 1; i < MENU_ITEMS.length; i++) expect(norm(MENU_ITEMS[i].label), MENU_ITEMS[i].label).not.toBe(norm(MENU_ITEMS[i - 1].label));
    expect(new Set(MENU_ITEMS.map((m) => m.label)).size).toBe(MENU_ITEMS.length);
    expect(MENU_ITEMS.some((m) => m.label.includes("ビュー"))).toBe(false);
  });

  it("開いたメニューの高さの見積もりが 1366×768 に収まる (headerMenu.css の寸法)", () => {
    const css = SRC("../styles/headerMenu.css");
    // 寸法が変わったら、この見積もりも見直す (変わったことに気付けるよう、使う値をここで確かめる)
    expect(css).toContain("padding: 7px 14px;"); // 項目: 上下 7px + 文字 13px の行 (約 18px)
    expect(css).toContain("padding: 4px 14px 6px;"); // 区分の見出し: 上 4px 下 6px + 文字 10px の行 (約 14px)
    const item = 7 + 18 + 7;
    const label = 4 + 14 + 6;
    const labelGap = 6 + 8 + 1; // 2 つめ以降の見出しの上の余白・区切り線
    const rows = MENU_ITEMS.length + 1; // + ダッシュボード
    const height = 6 * 2 + rows * item + (1 + 8) + MENU_GROUPS.length * label + (MENU_GROUPS.length - 1) * labelGap;
    const top = 40 + 6; // ヘッダーの高さ + メニューの上の隙間
    expect(top + height).toBeLessThanOrEqual(768);
  });
});

describe("元の 22 のページ (#1771 の 4)", () => {
  it("どのページも残り、URL は今までどおり", () => {
    expect(PAGE_ITEMS.map((p) => p.route)).toEqual(ORIGINAL_ROUTES);
  });

  it("どのページも、メニューの項目か、まとめた画面のタブのどちらか 1 か所から届く", () => {
    const inMenu = new Set(MENU_ITEMS.map((m) => m.id));
    const inSection = MENU_SECTIONS.flatMap((s) => s.tabs.map((t) => t.pageId));
    expect(new Set(inSection).size).toBe(inSection.length);
    for (const p of PAGE_ITEMS) {
      const n = (inMenu.has(p.id) ? 1 : 0) + inSection.filter((id) => id === p.id).length;
      expect(n, p.id).toBe(1);
    }
    // まとめた画面の項目は、最初のタブの URL を開き、中のどのページでも「いまの画面」の印が付く
    for (const s of MENU_SECTIONS) {
      const item = MENU_ITEMS.find((m) => m.id === `section-${s.id}`)!;
      expect(item.route).toBe(sectionTabPage(s.tabs[0]).route);
      for (const t of s.tabs) expect(item.activePaths).toEqual(expect.arrayContaining(sectionTabPage(t).activePaths ?? []));
    }
  });

  it("どの URL にも画面の経路と、アプリのタブ (1 つだけ開く一覧のタブ) がある", () => {
    const shell = SRC("./AppShell.tsx");
    for (const r of ORIGINAL_ROUTES) {
      if (r === "/workspace/list" || r === "/ai-settings") {
        expect(shell, r).toContain(`path="${r}"`);
        continue;
      }
      expect(shell, r).toContain(`path="${r.slice(1)}"`);
      expect(shell, r).toMatch(new RegExp(`path: \`\\$\\{wsPrefix\\}${r.replace(/[/-]/g, "\\$&")}\`,`));
    }
    expect(shell).toContain('{ path: "/workspace/list",'); // ワークスペースの一覧もアプリのタブで開く
  });

  it("Ctrl+K の「ページ」は、ダッシュボードと 22 のページのまま (メニューを短くしても減らない)", () => {
    const src = SRC("./quick-open/loadSources.ts");
    expect(src).toContain("pages: [DASHBOARD_ITEM, ...PAGE_ITEMS]");
    expect([DASHBOARD_ITEM, ...PAGE_ITEMS]).toHaveLength(23);
  });

  it("「ビュー」は「DB のビュー」と出て、ビュー定義との違いが説明に書いてある (#1771 の 3)", () => {
    const view = PAGE_ITEMS.find((p) => p.id === "view-list")!;
    const def = PAGE_ITEMS.find((p) => p.id === "view-definition-list")!;
    expect(view.label).toBe("DB のビュー一覧");
    expect(view.description).toContain("データベースに作る");
    expect(def.description).toContain("データベースには作らない");
    const data = MENU_SECTIONS.find((s) => s.id === "data")!;
    expect(data.tabs.map((t) => t.label)).toEqual(["テーブル", "ER 図", "DB のビュー", "ビュー定義", "シーケンス"]);
  });
});

describe("まとめた画面の項目は、中に何があるかが名前の横で分かる (#1771)", () => {
  it("説明に、中のタブの名前をすべて並べる (今までの「汎用定義」「シーケンス」などで探しても見つかる)", () => {
    for (const s of MENU_SECTIONS) {
      const item = MENU_ITEMS.find((m) => m.id === `section-${s.id}`)!;
      expect(item.description).toBe(s.tabs.map((t) => t.label).join("・"));
    }
    expect(MENU_ITEMS.find((m) => m.id === "section-data")!.description).toBe("テーブル・ER 図・DB のビュー・ビュー定義・シーケンス");
    expect(MENU_ITEMS.find((m) => m.id === "section-project-rules")!.description).toContain("汎用定義");
  });
});

describe("sectionForPath: 区分のタブを出すページ", () => {
  it("まとめた画面の一覧のページでだけ出て、そのタブを選ぶ", () => {
    expect(sectionForPath("/table/list")).toMatchObject({ section: { id: "data" }, tabIndex: 0 });
    expect(sectionForPath("/sequence/list")).toMatchObject({ section: { id: "data" }, tabIndex: 4 });
    expect(sectionForPath("/project/tech-stack")).toMatchObject({ section: { id: "project-rules" }, tabIndex: 3 });
    expect(sectionForPath("/gadget/list")).toMatchObject({ section: { id: "screen-parts" }, tabIndex: 1 });
    // 汎用定義の種類ごとの一覧も、汎用定義のタブ
    expect(sectionForPath("/generic-definition/message")).toMatchObject({ section: { id: "project-rules" }, tabIndex: 1 });
  });
  it("編集の画面・ほかの画面では出さない (編集の画面の中身は変えない)", () => {
    for (const p of ["/", "/screen/list", "/table/edit/orders", "/view/edit/v1", "/generic-definition/message/E001", "/page-layout/edit/main", "/document"]) {
      expect(sectionForPath(p), p).toBeNull();
    }
  });
});
