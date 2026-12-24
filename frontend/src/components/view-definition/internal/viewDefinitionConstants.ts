/**
 * ViewDefinitionEditor 共通定数 (Phase-4 抽出)
 *
 * - FIELD_TYPE_OPTIONS: type select の選択肢 (FieldTypePrimitive)
 * - FILTER_OPERATORS: filter 演算子の選択肢
 * - KIND_LABELS: builtin viewer 種別の表示ラベル
 * - JOIN_KIND_OPTIONS: Level 2 structured query の JOIN 種別
 * - LEVEL_LABELS: Level 1/2/3 の表示ラベル
 */
import type {
  FilterOperator,
  BuiltinViewDefinitionKind,
  ViewQueryJoin,
} from "../../../types/v3/view-definition";
import type { FieldTypePrimitive } from "../../../types/v3";
import type { ViewLevel } from "../viewDefinitionLevels";
import { VIEW_DEFINITION_KIND_LABELS } from "@harmony/shared";

export const FIELD_TYPE_OPTIONS: FieldTypePrimitive[] = [
  "string", "integer", "number", "boolean", "date", "datetime", "json",
];

export const FILTER_OPERATORS: FilterOperator[] = [
  "eq", "neq", "gt", "gte", "lt", "lte",
  "contains", "startsWith", "in", "between",
];

/** 表示の種類の名前は、一覧と同じ表 (docs/spec/ui-terms.md 1.3) */
export const KIND_LABELS: Record<BuiltinViewDefinitionKind, string> = {
  list: VIEW_DEFINITION_KIND_LABELS.list,
  detail: VIEW_DEFINITION_KIND_LABELS.detail,
  kanban: VIEW_DEFINITION_KIND_LABELS.kanban,
  calendar: VIEW_DEFINITION_KIND_LABELS.calendar,
};

/** 型の画面の名前 (画面デザイナと同じ) */
export const FIELD_TYPE_LABELS: Record<string, string> = {
  string: "文字", integer: "整数", number: "数値", boolean: "真偽", date: "日付", datetime: "日時", json: "JSON",
};

/** 絞り込みの演算子の画面の名前 */
export const FILTER_OPERATOR_LABELS: Record<string, string> = {
  eq: "等しい (=)", neq: "等しくない (≠)", gt: "より大きい (>)", gte: "以上 (≥)", lt: "より小さい (<)", lte: "以下 (≤)",
  contains: "含む", startsWith: "で始まる", in: "のどれか", between: "の範囲",
};

export const JOIN_KIND_OPTIONS: ViewQueryJoin["kind"][] = ["INNER", "LEFT", "RIGHT", "FULL"];

export const LEVEL_LABELS: Record<ViewLevel, string> = {
  1: "段階 1 — 1 つのテーブル",
  2: "段階 2 — テーブルを結ぶ (結合と条件)",
  3: "段階 3 — SQL を直接書く (CTE・window など)",
};

export function isBuiltinKind(k: string): k is BuiltinViewDefinitionKind {
  return ["list", "detail", "kanban", "calendar"].includes(k);
}
