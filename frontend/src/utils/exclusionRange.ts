/** 排他制約 (#1846) の「期間の重なりを断る形」で使う、範囲を作る関数の選び方 */
/** 期間の範囲を作る関数 (開始・終了の列の型で決める。日付は daterange、時刻つきは tsrange、数は numrange) */
export function rangeFunctionFor(dataType: string | undefined): string {
  const t = String(dataType ?? "").toUpperCase();
  if (t === "DATE") return "daterange";
  if (t.startsWith("TIMESTAMP") || t === "DATETIME") return "tsrange";
  if (t === "INTEGER" || t === "SMALLINT") return "int4range";
  if (t === "BIGINT") return "int8range";
  return t === "DECIMAL" || t === "FLOAT" ? "numrange" : "daterange";
}
