/**
 * カンバンの「読むだけにする値」の入力の文字と値の相互変換 (#1684)。画面 KanbanSection が使う。
 */

/** カンマで切る。ただし "…" の中 (\" の escape を含む) のカンマでは切らない。引用符は、項目の先頭にあるときだけ開く */
function splitValues(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (inQuote) {
      cur += c;
      if (c === "\\" && i + 1 < text.length) cur += text[++i] as string;
      else if (c === '"') inQuote = false;
    } else if (c === ",") {
      out.push(cur);
      cur = "";
    } else {
      if (c === '"' && cur.trim() === "") inQuote = true;
      cur += c;
    }
  }
  out.push(cur);
  return out;
}

/** 読むだけにする値の入力の文字 → 値 (カンマ区切り。true / false は真偽、数は数、"…" で囲むと文字 (中のカンマ・\" も使える)、それ以外は文字)。同じ値は 1 つにする */
export function parseReadOnlyValues(text: string): Array<string | number | boolean> {
  const out: Array<string | number | boolean> = [];
  for (const raw of splitValues(text)) {
    const t = raw.trim();
    if (!t) continue;
    let v: string | number | boolean;
    if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
      try { v = JSON.parse(t) as string; } catch { v = t.slice(1, -1); }
    } else v = t === "true" ? true : t === "false" ? false : /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : t;
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

/** 値 → 入力の文字 (文字が、真偽・数・空白・カンマ・引用符に読み違えられるときは、"…" (JSON の文字) で囲む) */
export function formatReadOnlyValues(values: ReadonlyArray<string | number | boolean> | undefined): string {
  return (values ?? []).map((v) => (typeof v === "string" && (v !== v.trim() || /[,"]/.test(v) || v === "true" || v === "false" || /^-?\d+(\.\d+)?$/.test(v) || v === "") ? JSON.stringify(v) : String(v))).join(", ");
}

/** 2 つの値の並びが同じか (入力の文字を読んだ値と、設計の値を比べるのに使う) */
export function sameReadOnlyValues(a: ReadonlyArray<string | number | boolean>, b: ReadonlyArray<string | number | boolean>): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
