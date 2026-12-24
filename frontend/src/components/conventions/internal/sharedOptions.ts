/**
 * Conventions catalog editor — 共通 option 配列 (#1145 Phase-5)
 *
 * Category panel 横断で使う select の選択肢。Phase-5 前は ConventionsCatalogView.tsx 内に
 * inline 定義されていた。
 */
import type { ExternalOutcomeEntry } from "../../../types/v3";

export const ROUNDING_OPTIONS = ["", "floor", "ceil", "round"] as const;

export const SCOPE_OPTIONS = ["", "all", "own", "department"] as const;

export const OUTCOME_OPTIONS: ExternalOutcomeEntry["outcome"][] = [
  "success",
  "failure",
  "timeout",
];

export const ACTION_OPTIONS: ExternalOutcomeEntry["action"][] = [
  "continue",
  "abort",
  "compensate",
];

export const RETRY_OPTIONS = ["", "none", "fixed", "exponential"] as const;

/**
 * 選択肢の画面の名前 (#1766)。原本の値 (上の配列) は変えず、画面に出す名前だけを決める。知らない値は原本の値のまま出す
 * (`optionLabel(OUTCOME_LABELS, o)`)。
 */
export const ROUNDING_LABELS: Record<string, string> = { floor: "切り捨て", ceil: "切り上げ", round: "四捨五入" };
export const SCOPE_LABELS: Record<string, string> = { all: "すべて", own: "自分のものだけ", department: "自分の部署のもの" };
export const OUTCOME_LABELS: Record<string, string> = { success: "成功", failure: "失敗", timeout: "タイムアウト" };
export const ACTION_LABELS: Record<string, string> = { continue: "続ける", abort: "中止する", compensate: "取り消しの処理をする" };
export const RETRY_LABELS: Record<string, string> = { none: "しない", fixed: "同じ間隔で", exponential: "間隔を延ばしながら" };

/** 選択肢の名前。空は「(未指定)」、名前の無い値は原本の値のまま */
export function optionLabel(labels: Record<string, string>, v: string): string {
  return v === "" ? "(未指定)" : labels[v] ?? v;
}
