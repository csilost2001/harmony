/**
 * ScreenItemsView 共通定数 (#1145 Phase-6)
 *
 * Phase-6 前は ScreenItemsView.tsx 内に inline 定義。
 * 表で見る・右の詳細と共有するため
 * `internal/` 配下に抽出。
 */
import type { FieldTypePrimitive } from "../../../types/v3";

/** 画面項目で許容する primitive 型一覧 */
export const PRIMITIVE_TYPES: FieldTypePrimitive[] = [
  "string", "number", "integer", "boolean", "date", "datetime", "json",
];

/** displayFormat プリセット候補 (datalist で補完表示) */
export const DISPLAY_FORMAT_PRESETS = [
  "YYYY/MM/DD",
  "YYYY-MM-DD",
  "YYYY年MM月DD日",
  "YYYY/MM/DD HH:mm:ss",
  "#,##0",
  "0.00",
  "#,##0.00",
  "¥#,##0",
  "$#,##0.00",
  "0%",
  "0.00%",
];

/** ID フィールドの validation 用 RE (JS identifier) */
export const JS_IDENTIFIER_RE = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;
