/** 画面項目の一括変更で、まとめて変えられる項目 */
import type { BulkField } from "../../utils/bulkEdit";
import type { ScreenItem } from "../../types/v3/screen-item";
import { PRIMITIVE_TYPES } from "./internal/screenItemsConstants";

const primitive = (i: ScreenItem): string | null => (typeof i.type === "string" ? i.type : null);
const posInt = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? null : "0 以上の整数を入れてください");
const onlyFor = (kinds: readonly string[], what: string) => (i: ScreenItem): string | null => {
  const t = primitive(i);
  return t && kinds.includes(t) ? null : `${what}は、型が ${kinds.join(" / ")} の項目だけです`;
};

/** 型の日本語の名前 (欄の名前は表で見る・右の詳細とそろえる。#1768 仕様 2.5) */
const TYPE_LABELS: Record<string, string> = { string: "文字", number: "数値", integer: "整数", boolean: "真偽", date: "日付", datetime: "日時", json: "JSON" };

export const ITEM_BULK_FIELDS: ReadonlyArray<BulkField<ScreenItem>> = [
  { key: "type", label: "型", kind: "select", options: PRIMITIVE_TYPES.map((t) => ({ value: t, label: TYPE_LABELS[t] ?? t })),
    applicable: (i) => (primitive(i) === null ? "配列・オブジェクトの型は、一括では変えません" : null) },
  { key: "direction", label: "入出力", kind: "select", options: [{ value: "in", label: "入力" }, { value: "out", label: "表示" }, { value: "both", label: "入力と表示" }] },
  { key: "required", label: "必須", kind: "tri" },
  { key: "readonly", label: "読み取り専用", kind: "tri" },
  { key: "disabled", label: "使えない", kind: "tri" },
  { key: "minLength", label: "最小桁", kind: "number", validate: posInt, applicable: onlyFor(["string"], "最小桁") },
  { key: "maxLength", label: "最大桁", kind: "number", validate: posInt, applicable: onlyFor(["string"], "最大桁") },
  { key: "min", label: "最小値", kind: "number", applicable: onlyFor(["number", "integer"], "最小値") },
  { key: "max", label: "最大値", kind: "number", applicable: onlyFor(["number", "integer"], "最大値") },
  { key: "pattern", label: "入力書式", kind: "text", applicable: onlyFor(["string"], "入力書式") },
  { key: "placeholder", label: "入力例", kind: "text" },
  { key: "description", label: "説明 (設計書用)", kind: "text" },
];
