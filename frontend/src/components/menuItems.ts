/**
 * ヘッダーメニュー (HeaderMenu)・クイックオープン (Ctrl+K)・まとめた画面のタブ (shell/SectionTabs) が共有するページの一覧。
 *
 * メニューは 14 項目 (#1771)。似た一覧 (データ・プロジェクトの決まり・画面の部品) は、メニューでは 1 項目にまとめ、
 * 開いた画面の上の「区分のタブ」で切り替える。どのページも URL・アプリのタブ・Ctrl+K の候補は今までどおり 1 つずつある。
 */

export type MenuItem = {
  id: string;
  label: string;
  icon: string;
  route: string;
  /** active 判定に一致する pathname（完全一致） */
  activePaths?: string[];
  /** active 判定に一致する pathname の接頭辞（例: "/table/edit/" で編集ページも active にする） */
  activePrefixes?: string[];
  disabled?: boolean;
  /** ヘッダーメニューでの区分 (同じ区分は続けて並べる) */
  group?: MenuGroup;
  /** 1 行の説明 (メニューのツールチップ・区分のタブの横に出す) */
  description?: string;
};

/** ヘッダーメニューの区分 (この順に並べる) */
export const MENU_GROUPS = ["画面", "処理", "データと決まり", "出力", "設定"] as const;
export type MenuGroup = typeof MENU_GROUPS[number];

/**
 * すべてのページ (22 件)。Ctrl+K の「ページ」はこれを出す。
 * まとめた画面の中のページ (テーブル一覧・ER 図など) も、ここでは 1 つずつのページとして持つ。
 */
export const PAGE_ITEMS: MenuItem[] = [
  {
    id: "screen-flow", label: "画面フロー", icon: "bi-diagram-3", route: "/screen/flow",
    activePaths: ["/screen/flow"],
    group: "画面",
  },
  {
    id: "screen-list", label: "画面一覧", icon: "bi-list-ul", route: "/screen/list",
    activePaths: ["/screen/list"], activePrefixes: ["/screen/design/"],
    group: "画面",
  },
  {
    id: "page-layout-list", label: "ページレイアウト一覧", icon: "bi-layout-wtf", route: "/page-layout/list",
    activePaths: ["/page-layout/list"], activePrefixes: ["/page-layout/edit/", "/page-layout/design/"],
    group: "画面",
    description: "画面の外枠 (ヘッダー・メニューなど、どの画面にも共通の枠)",
  },
  {
    id: "gadget-list", label: "ガジェット一覧", icon: "bi-puzzle-fill", route: "/gadget/list",
    activePaths: ["/gadget/list"], activePrefixes: [],
    group: "画面",
    description: "いくつもの画面に入れて使い回す、小さな画面の部品",
  },
  {
    id: "process-flow", label: "処理フロー一覧", icon: "bi-lightning", route: "/process-flow/list",
    activePaths: ["/process-flow/list"], activePrefixes: ["/process-flow/edit/"],
    group: "処理",
  },
  {
    id: "business-flow-list", label: "業務フロー", icon: "bi-diagram-2", route: "/business-flow/list",
    activePaths: ["/business-flow/list"], activePrefixes: ["/business-flow/edit/"],
    group: "処理",
  },
  {
    id: "report-list", label: "帳票", icon: "bi-file-earmark-text", route: "/report/list",
    activePaths: ["/report/list"], activePrefixes: ["/report/edit/"],
    group: "処理",
  },
  {
    id: "table-list", label: "テーブル一覧", icon: "bi-table", route: "/table/list",
    activePaths: ["/table/list"], activePrefixes: ["/table/edit/"],
    group: "データと決まり",
    description: "データベースのテーブルと列の定義",
  },
  {
    id: "er", label: "ER図", icon: "bi-share", route: "/table/er",
    activePaths: ["/table/er"],
    group: "データと決まり",
    description: "テーブルどうしのつながりの図",
  },
  {
    id: "view-list", label: "DB のビュー一覧", icon: "bi-eye", route: "/view/list",
    activePaths: ["/view/list"], activePrefixes: ["/view/edit/"],
    group: "データと決まり",
    description: "データベースに作るビュー (CREATE VIEW)。いくつかのテーブルを結んだ、読むための表",
  },
  {
    id: "view-definition-list", label: "ビュー定義一覧", icon: "bi-layout-text-window", route: "/view-definition/list",
    activePaths: ["/view-definition/list"], activePrefixes: ["/view-definition/edit/"],
    group: "データと決まり",
    description: "一覧の画面の表示 (出す列・並び・絞り込み)。データベースには作らない",
  },
  {
    id: "sequence-list", label: "シーケンス一覧", icon: "bi-arrow-repeat", route: "/sequence/list",
    activePaths: ["/sequence/list"], activePrefixes: ["/sequence/edit/"],
    group: "データと決まり",
    description: "番号を順に振るための、データベースの採番",
  },
  {
    id: "conventions-catalog", label: "規約カタログ", icon: "bi-file-text", route: "/conventions/catalog",
    activePaths: ["/conventions/catalog"],
    group: "データと決まり",
    description: "名前の付け方・書式など、プロジェクトの規約",
  },
  {
    id: "generic-definition-catalog", label: "汎用定義", icon: "bi-collection", route: "/generic-definition",
    activePaths: ["/generic-definition"], activePrefixes: ["/generic-definition/"],
    group: "データと決まり",
    description: "メッセージ・ドメイン型・状態遷移・初期データなどの定義",
  },
  {
    id: "extensions", label: "拡張管理", icon: "bi-puzzle", route: "/extensions",
    activePaths: ["/extensions"],
    group: "データと決まり",
    description: "このプロジェクトで足した、工程の種類・欄の型・トリガー・DB 操作などの拡張",
  },
  {
    id: "tech-stack", label: "技術スタック", icon: "bi-stack", route: "/project/tech-stack",
    activePaths: ["/project/tech-stack"],
    group: "データと決まり",
    description: "プログラムを作るときの言語・フレームワーク・データベース",
  },
  {
    id: "design-document", label: "設計書", icon: "bi-journal-text", route: "/document",
    activePaths: ["/document"],
    group: "出力",
  },
  {
    id: "design-analysis", label: "設計の分析", icon: "bi-search-heart", route: "/analysis",
    activePaths: ["/analysis"],
    group: "出力",
  },
  {
    id: "markers", label: "マーカー (AI への指示)", icon: "bi-megaphone", route: "/markers",
    activePaths: ["/markers"],
    group: "出力",
  },
  {
    id: "operations", label: "連携と運用", icon: "bi-diagram-2", route: "/operations",
    activePaths: ["/operations"],
    group: "出力",
  },
  {
    id: "workspace-list", label: "ワークスペース", icon: "bi-folder2-open", route: "/workspace/list",
    activePaths: ["/workspace/list", "/workspace/select"],
    group: "設定",
  },
  {
    id: "ai-settings", label: "AI 設定", icon: "bi-robot", route: "/ai-settings",
    activePaths: ["/ai-settings"],
    group: "設定",
  },
];

/** まとめた画面の中の 1 つのタブ */
export type MenuSectionTab = {
  /** PAGE_ITEMS の id */
  pageId: string;
  /** タブの名前 (短く。「一覧」は付けない) */
  label: string;
};

/** メニューの 1 項目にまとめた画面 (中はタブで切り替える) */
export type MenuSection = {
  id: string;
  label: string;
  icon: string;
  group: MenuGroup;
  tabs: MenuSectionTab[];
};

export const MENU_SECTIONS: MenuSection[] = [
  {
    id: "screen-parts", label: "画面の部品", icon: "bi-puzzle-fill", group: "画面",
    tabs: [
      { pageId: "page-layout-list", label: "ページレイアウト" },
      { pageId: "gadget-list", label: "ガジェット" },
    ],
  },
  {
    id: "data", label: "データ", icon: "bi-database", group: "データと決まり",
    tabs: [
      { pageId: "table-list", label: "テーブル" },
      { pageId: "er", label: "ER 図" },
      { pageId: "view-list", label: "DB のビュー" },
      { pageId: "view-definition-list", label: "ビュー定義" },
      { pageId: "sequence-list", label: "シーケンス" },
    ],
  },
  {
    id: "project-rules", label: "プロジェクトの決まり", icon: "bi-journal-bookmark", group: "データと決まり",
    tabs: [
      { pageId: "conventions-catalog", label: "規約" },
      { pageId: "generic-definition-catalog", label: "汎用定義" },
      { pageId: "extensions", label: "拡張" },
      { pageId: "tech-stack", label: "技術スタック" },
    ],
  },
];

const pageById = (id: string): MenuItem => {
  const p = PAGE_ITEMS.find((x) => x.id === id);
  if (!p) throw new Error(`menuItems: ページ ${id} がありません`);
  return p;
};

/** まとめた画面のメニューの項目: 押すと最初のタブを開き、中のどのページを開いていても active */
function sectionMenuItem(s: MenuSection): MenuItem {
  const pages = s.tabs.map((t) => pageById(t.pageId));
  return {
    id: `section-${s.id}`,
    label: s.label,
    icon: s.icon,
    route: pages[0].route,
    activePaths: pages.flatMap((p) => p.activePaths ?? []),
    activePrefixes: pages.flatMap((p) => p.activePrefixes ?? []),
    group: s.group,
    // 中に何があるか (メニューで名前の横に出す。今までの一覧の名前で探しても見つかるように)
    description: s.tabs.map((t) => t.label).join("・"),
  };
}

const sectionOfPage = new Map(MENU_SECTIONS.flatMap((s) => s.tabs.map((t) => [t.pageId, s] as const)));

/**
 * ヘッダーメニューの項目 (14 件)。PAGE_ITEMS の並びのまま、まとめた画面の中のページは、
 * その画面の最初のページの位置に 1 項目だけ出す。
 */
export const MENU_ITEMS: MenuItem[] = PAGE_ITEMS.flatMap((p) => {
  const s = sectionOfPage.get(p.id);
  if (!s) return [p];
  return s.tabs[0].pageId === p.id ? [sectionMenuItem(s)] : [];
});

/** /w/<wsId> を除いたパス */
export const pathWithoutWorkspace = (pathname: string) => pathname.replace(/^\/w\/[^/]+/, "") || "/";

/** いまのパス (/w/<wsId> を除いたもの) の、まとめた画面とタブ。まとめた画面の一覧のページでなければ null */
export function sectionForPath(path: string): { section: MenuSection; tabIndex: number } | null {
  for (const section of MENU_SECTIONS) {
    const tabIndex = section.tabs.findIndex((t) => {
      const page = pageById(t.pageId);
      if (page.activePaths?.includes(path)) return true;
      // 汎用定義は、種類ごとの一覧 (/generic-definition/<種類>) も同じタブ。1 件の編集 (/generic-definition/<種類>/<名前>) は出さない
      return t.pageId === "generic-definition-catalog" && /^\/generic-definition\/[^/]+$/.test(path);
    });
    if (tabIndex >= 0) return { section, tabIndex };
  }
  return null;
}

/** まとめた画面のタブのページ (route・説明を引く) */
export function sectionTabPage(tab: MenuSectionTab): MenuItem {
  return pageById(tab.pageId);
}

export const DASHBOARD_ITEM: MenuItem = {
  id: "dashboard",
  label: "ダッシュボード",
  icon: "bi-speedometer2",
  route: "/",
  activePaths: ["/"],
};

// ── 「基本だけ」のときのメニュー (#1766) ───────────────────────────────

/**
 * 「基本だけ」のときにいつも出す項目 (8 件)。残り (画面の部品・業務フロー・帳票・マーカー・連携と運用・AI 設定) は、
 * メニューの一番下の「すべて表示」を 1 回押すと出る。機能は消さない (Ctrl+K・URL・リンクからはいつも届く)。
 */
export const BASIC_MENU_ITEM_IDS: readonly string[] = [
  "screen-flow", "screen-list", "process-flow", "section-data", "section-project-rules", "design-document", "design-analysis", "workspace-list",
];

/** 「基本だけ」で隠す項目のうち、設計が 1 件でもあれば出す項目 (AI や取り込みで増えた設計を見落とさない) */
export const DESIGN_BACKED_MENU_ITEM_IDS: readonly string[] = ["section-screen-parts", "business-flow-list", "report-list", "markers"];

/**
 * 「基本だけ」のときのメニューの項目。いつもの 8 件に、開いている画面の項目・設計がある項目を足す (並びは MENU_ITEMS のまま)。
 * hidden は、出していない項目の数 (「すべて表示」の横に出す)。
 */
export function basicMenuItems(opts: { isActive: (item: MenuItem) => boolean; withDesigns: ReadonlySet<string> }): { shown: MenuItem[]; hidden: number } {
  const shown = MENU_ITEMS.filter((m) => BASIC_MENU_ITEM_IDS.includes(m.id) || opts.withDesigns.has(m.id) || opts.isActive(m));
  return { shown, hidden: MENU_ITEMS.length - shown.length };
}
