/**
 * 関数の目録 (`context.catalogs.functions`) の signature を読む・比べる・TypeScript の型にする (#1648)。
 * 式の名前空間の生成 (runtimeContextGen.ts) と点検 (designLint.ts) が共通に使う。
 *
 * signature は設計 (取り込み・AI の編集を含む) から来るので、生成物に写すのは「型に使える文字」だけにする。
 * 外れた型は `Record<string, any>` に落とす (コードとして読める文字を、生成物に入れない)。
 */

export interface ParsedSignature {
  params: Array<{ name: string; type: string; optional: boolean }>;
  /** 返りの型。signature に無ければ空 (目録の returnType を使う) */
  returnType: string;
}

/** `name(a: string, b?: integer): boolean` を読む。読めなければ null */
export function parseSignature(signature: string): ParsedSignature | null {
  const m = /^\s*[A-Za-z_$][\w$]*\s*\(([^()]*)\)\s*(?::\s*(.+?))?\s*$/.exec(signature);
  if (!m) return null;
  const body = m[1].trim();
  const params: ParsedSignature["params"] = [];
  if (body) {
    for (const part of splitTopLevel(body)) {
      const p = /^\s*([A-Za-z_$][\w$]*)\s*(\?)?\s*(?::\s*(.+?))?\s*$/.exec(part);
      if (!p) return null;
      params.push({ name: p[1], type: (p[3] ?? "any").trim(), optional: !!p[2] });
    }
  }
  return { params, returnType: (m[2] ?? "").trim() };
}

/** 括弧・山括弧の外のカンマで分ける (`Record<string, number>` を割らない) */
function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if ("<[{(".includes(ch)) depth++;
    else if (">]})".includes(ch)) depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}

/** 引用符で囲んだ文字の型 (英数字と _ だけ) */
const QUOTED = /('[A-Za-z0-9_]*'|"[A-Za-z0-9_]*")/;

/**
 * 型に使える文字だけでできているか: 英数字・_・空白 (改行を除く)・`: , ; ? { } [ ] < > |` と、引用符で囲んだ英数字だけの文字の型。
 * かっこ・`=`・改行・ほかの文字を含むもの、かっこの釣り合わないもの、中括弧の外の `;` は読まない
 */
export function isSafeTypeText(type: string): boolean {
  const parts = type.split(QUOTED);
  const code = parts.filter((_, i) => i % 2 === 0).join("");
  if (!/^[A-Za-z0-9_ \t:,;?{}[\]<>|]*$/.test(code)) return false;
  const stack: string[] = [];
  const pair: Record<string, string> = { "}": "{", "]": "[", ">": "<" };
  for (const ch of code) {
    if (ch === "{" || ch === "[" || ch === "<") stack.push(ch);
    else if (ch in pair) { if (stack.pop() !== pair[ch]) return false; }
    else if (ch === ";" && !stack.includes("{")) return false;
  }
  return stack.length === 0;
}

/** 大文字小文字を区別して引く名前 (TypeScript の名前) */
const EXACT: Record<string, string> = { Date: "Date", Record: "Record", Promise: "Promise", Array: "Array" };
/** 目録の型の名前 (小文字で引く) → TypeScript の型 */
const NAMES: Record<string, string> = {
  string: "string", date: "string", datetime: "string", time: "string",
  integer: "number", int: "number", number: "number", decimal: "number", float: "number",
  boolean: "boolean", bool: "boolean",
  void: "void", null: "null", undefined: "undefined", any: "any", unknown: "unknown",
  object: "Record<string, any>",
  promise: "Promise", record: "Record", array: "Array",
};

/**
 * 目録の型 → TypeScript の型。決まった名前は直し、分からない名前 (`User` など) は any にする (読む側が項目を読める)。
 * 型に使える文字でできていなければ `Record<string, any>` にし、onUnsafe で知らせる
 */
export function tsTypeOf(type: string, onUnsafe?: (type: string) => void): string {
  const raw = type.trim();
  if (!raw) return "any";
  if (!isSafeTypeText(raw)) { onUnsafe?.(raw); return "Record<string, any>"; }
  return raw
    .split(QUOTED)
    .map((part, i) => (i % 2 === 1 ? part : part.replace(/([A-Za-z_]\w*)(\s*\??\s*:)?/g, (_, name: string, prop?: string) => {
      if (prop) return name + prop; // 中括弧の中の項目の名前
      return EXACT[name] ?? NAMES[name.toLowerCase()] ?? "any";
    })))
    .join("");
}

/** 比べるための形 (引数の名前は比べない。型・省略できるか・返りの型。signature に返りの型が無ければ目録の returnType) */
export function normalizeSignature(signature: string, returnType?: string): string {
  const p = parseSignature(signature);
  if (!p) return signature.replace(/\s+/g, "");
  const ret = (p.returnType || returnType || "any").replace(/\s+/g, "").toLowerCase();
  return `${p.params.map((x) => `${x.optional ? "?" : ""}${x.type.replace(/\s+/g, "").toLowerCase()}`).join(",")}:${ret}`;
}
