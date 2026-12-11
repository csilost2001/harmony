/**
 * カンバンの「読むだけにする値」の入力の文字と値の相互変換 (#1684)。画面 KanbanSection が使う。
 */

/** 読むだけにする値の入力の文字 → 値 (カンマ区切り。true / false は真偽、数は数、"…" で囲むと文字、それ以外は文字)。同じ値は 1 つにする */
export function parseReadOnlyValues(text: string): Array<string | number | boolean> {
  const out: Array<string | number | boolean> = [];
  for (const raw of text.split(",")) {
    const t = raw.trim();
    if (!t) continue;
    const v: string | number | boolean = /^".*"$/.test(t) && t.length >= 2 ? t.slice(1, -1) : t === "true" ? true : t === "false" ? false : /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : t;
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

/** 値 → 入力の文字 (文字が、真偽・数・空白・カンマに読み違えられるときは、"…" で囲む) */
export function formatReadOnlyValues(values: ReadonlyArray<string | number | boolean> | undefined): string {
  return (values ?? []).map((v) => (typeof v === "string" && (v !== v.trim() || /[,"]/.test(v) || v === "true" || v === "false" || /^-?\d+(\.\d+)?$/.test(v) || v === "") ? `"${v}"` : String(v))).join(", ");
}
