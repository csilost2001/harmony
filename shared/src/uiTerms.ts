/**
 * 画面の言葉の表 (設計データの値 → 画面に出す名前。#1785)。
 *
 * 一覧・絞り込み・設定・設計の分析・連携と運用・マーカー・汎用定義の一覧・設計書が、同じ名前を使うための表。
 * 原本の値 (`kind`・`flowType`・`maturity` など) は変えない。画面に出す名前だけを決める。
 * 知らない値 (拡張で足した種類など) は、名前の関数が原本の値をそのまま返す (消さず・隠さない)。
 *
 * ほかの表との分け方 (同じ名前を 2 か所に書かない):
 * - 成熟度: `MATURITY_LABELS` (analysis/progress.ts)。ここの `maturityLabel` はそれを引く
 * - 画面の設計の欄・イベント・結びの種類: screenEditorTerms.ts
 * - 画面の部品の種類: `LAYOUT_NODE_LABELS` (screenLayout.ts)
 *
 * 仕様 (言葉の対応表): docs/spec/ui-terms.md
 */
import { MATURITY_LABELS, type Maturity } from "./analysis/progress.js";

/** 表から名前を引く。無ければ原本の値をそのまま返す (空は空) */
function labelOf(table: Readonly<Record<string, string>>, value: string | undefined | null): string {
  if (!value) return "";
  return Object.prototype.hasOwnProperty.call(table, value) ? table[value] : value;
}

/** 成熟度の名前 (下書き / 暫定 / 確定)。未設定は空 */
export function maturityLabel(m: string | undefined | null): string {
  return labelOf(MATURITY_LABELS as Readonly<Record<Maturity, string>>, m);
}

/** 画面の種別 (`Screen.kind`。v3 BuiltinScreenKind の 12 種) */
export const SCREEN_KIND_LABELS: Record<string, string> = {
  login: "ログイン",
  dashboard: "ダッシュボード",
  list: "一覧",
  detail: "詳細",
  form: "入力フォーム",
  search: "検索",
  confirm: "確認",
  complete: "完了",
  error: "エラー",
  modal: "モーダル",
  wizard: "ウィザード",
  other: "その他",
};

export function screenKindLabel(kind: string | undefined | null): string {
  return labelOf(SCREEN_KIND_LABELS, kind);
}

/** 画面の認証 (`Screen.auth`。未指定は required 相当) */
export const SCREEN_AUTH_LABELS: Record<string, string> = {
  required: "ログインが要る",
  optional: "ログインは任意",
  none: "ログイン不要",
};

export function screenAuthLabel(auth: string | undefined | null): string {
  return labelOf(SCREEN_AUTH_LABELS, auth);
}

/** 処理フローの種別 (`ProcessFlow.meta.flowType`) */
export const PROCESS_FLOW_TYPE_LABELS: Record<string, string> = {
  screen: "画面",
  batch: "バッチ",
  scheduled: "定期実行",
  system: "システム",
  common: "共通",
  other: "その他",
};

export function processFlowTypeLabel(t: string | undefined | null): string {
  return labelOf(PROCESS_FLOW_TYPE_LABELS, t);
}

/** アクションの契機 (`Action.trigger`) */
export const ACTION_TRIGGER_LABELS: Record<string, string> = {
  click: "クリック",
  submit: "送信",
  select: "選択",
  change: "変更",
  load: "読込",
  unload: "終了",
  timer: "タイマー",
  manual: "手動",
  other: "その他",
};

export function actionTriggerLabel(t: string | undefined | null): string {
  return labelOf(ACTION_TRIGGER_LABELS, t);
}

/** ビュー定義の表示の種類 (`ViewDefinition.kind`)。ビュー定義の一覧と、カンバンの点検の指摘の文が使う (#1785) */
export const VIEW_DEFINITION_KIND_LABELS: Record<string, string> = {
  list: "一覧",
  detail: "詳細",
  kanban: "カンバン",
  calendar: "カレンダー",
};
