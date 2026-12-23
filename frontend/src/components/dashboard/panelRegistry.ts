/**
 * ダッシュボードパネルレジストリ
 *
 * 新しいパネルを追加する際は、本ファイルの `dashboardPanels` 配列に項目を追加するだけで
 * ダッシュボードに表示されるようにする拡張性重視の設計。
 *
 * 各パネルは独立コンポーネントとして以下を自己完結:
 *  - データ取得
 *  - レンダリング
 *  - エラーハンドリング
 * 他パネルに影響しないこと。
 */
import type { ComponentType } from "react";
import { FunctionCountsPanel } from "./panels/FunctionCountsPanel";
import { UnsavedDraftsPanel } from "./panels/UnsavedDraftsPanel";
import { RecentEditsPanel } from "./panels/RecentEditsPanel";
import { ProcessFlowMaturityPanel } from "./panels/ProcessFlowMaturityPanel";
import { MarkersSummaryPanel } from "./panels/MarkersSummaryPanel";
import { DesignIssuesPanel } from "./panels/DesignIssuesPanel";
import { GettingStartedPanel } from "./panels/GettingStartedPanel";
import { DesignProgressPanel } from "./panels/DesignProgressPanel";
import { FavoritesPanel } from "./panels/FavoritesPanel";
import { TodayPanel } from "./panels/TodayPanel";

/** react-grid-layout の 1 パネルのレイアウト指定 */
export interface PanelLayout {
  /** 幅（カラム数、ダッシュボードは 12 カラム想定）*/
  w: number;
  /** 高さ（行数、1 行 = `rowHeight` px）*/
  h: number;
  /** 初期 X 位置（省略時は自動配置）*/
  x?: number;
  /** 初期 Y 位置（省略時は自動配置）*/
  y?: number;
  /** 最小幅 */
  minW?: number;
  /** 最小高さ */
  minH?: number;
  /** 最大幅 */
  maxW?: number;
  /** 最大高さ */
  maxH?: number;
}

export interface DashboardPanel {
  /** ユニーク ID（localStorage キーや react-grid-layout の item key に使う）*/
  id: string;
  /** パネルタイトル（ヘッダーに表示）*/
  title: string;
  /** Bootstrap Icons クラス名（例: "bi-bar-chart"）*/
  icon?: string;
  /** 初期レイアウト指定 */
  defaultLayout: PanelLayout;
  /** パネル本体コンポーネント（props は受け取らない。データ取得は自身で行う）*/
  component: ComponentType;
  /** 空のとき (パネルが useReportPanelEmpty で知らせる) に、たたんだ 1 行に出す文。無いパネルは、たたまない (#1763) */
  emptyLine?: string;
}

/**
 * 登録されたダッシュボードパネル一覧。
 * 配列の順序が既定の並びを決める (#1763): はじめかた → 要確認 (件数・今日やること) → 最近編集したもの → お気に入り → 集計。
 * 既定の並びは 2 列で、この順に左上から詰める。自分で並べ替えた人の並びは変えない (DashboardView)。
 */
export const dashboardPanels: DashboardPanel[] = [
  {
    id: "getting-started",
    title: "はじめかた",
    icon: "bi-signpost-split",
    defaultLayout: { w: 6, h: 5, minW: 4, minH: 4 },
    component: GettingStartedPanel,
    emptyLine: "主な設計 (画面・テーブル・処理フロー) は、そろっています",
  },
  {
    id: "design-issues",
    title: "設計の要確認",
    icon: "bi-clipboard2-check",
    defaultLayout: { w: 6, h: 4, minW: 4, minH: 3 },
    component: DesignIssuesPanel,
  },
  {
    id: "today",
    title: "今日やること",
    icon: "bi-check2-square",
    defaultLayout: { w: 6, h: 4, minW: 4, minH: 3 },
    component: TodayPanel,
    emptyLine: "いま、やることはありません",
  },
  {
    id: "recent-edits",
    title: "最近編集したもの",
    icon: "bi-clock-history",
    defaultLayout: { w: 6, h: 5, minW: 4, minH: 4 },
    component: RecentEditsPanel,
    emptyLine: "最近編集したものは、まだありません",
  },
  {
    id: "favorites",
    title: "お気に入り",
    icon: "bi-star",
    defaultLayout: { w: 6, h: 4, minW: 4, minH: 3 },
    component: FavoritesPanel,
    emptyLine: "お気に入りは、まだありません (帯の ★ で固定できます)",
  },
  {
    id: "function-counts",
    title: "機能別定義数",
    icon: "bi-bar-chart-line",
    defaultLayout: { w: 6, h: 3, minW: 4, minH: 3 },
    component: FunctionCountsPanel,
  },
  {
    id: "design-progress",
    title: "設計の完成度",
    icon: "bi-bar-chart-steps",
    defaultLayout: { w: 6, h: 4, minW: 4, minH: 3 },
    component: DesignProgressPanel,
  },
  {
    id: "process-flow-maturity",
    title: "処理フロー成熟度",
    icon: "bi-speedometer2",
    defaultLayout: { w: 6, h: 3, minW: 4, minH: 3 },
    component: ProcessFlowMaturityPanel,
  },
  {
    id: "markers-summary",
    title: "AI 依頼マーカー",
    icon: "bi-megaphone",
    defaultLayout: { w: 6, h: 4, minW: 4, minH: 3 },
    component: MarkersSummaryPanel,
    emptyLine: "未解決のマーカーは、ありません",
  },
  {
    id: "unsaved-drafts",
    title: "未保存ドラフト",
    icon: "bi-hourglass-split",
    defaultLayout: { w: 6, h: 4, minW: 4, minH: 3 },
    component: UnsavedDraftsPanel,
    emptyLine: "未保存の下書きは、ありません",
  },
];

/**
 * 以前 (#1763 の前) の既定の並び (登録の順) と大きさ。保存されたレイアウトが、この並びのままなら
 * 「自分で並べ替えていない」とみなし、新しい既定の並びにする (並べ替えた人の並びは変えない)。
 */
export const PREVIOUS_DEFAULT_ORDER: ReadonlyArray<{ id: string; w: number; h: number }> = [
  { id: "today", w: 6, h: 4 },
  { id: "getting-started", w: 6, h: 5 },
  { id: "favorites", w: 6, h: 4 },
  { id: "function-counts", w: 6, h: 3 },
  { id: "design-issues", w: 6, h: 4 },
  { id: "design-progress", w: 6, h: 4 },
  { id: "process-flow-maturity", w: 6, h: 3 },
  { id: "markers-summary", w: 6, h: 4 },
  { id: "unsaved-drafts", w: 6, h: 4 },
  { id: "recent-edits", w: 6, h: 5 },
];
