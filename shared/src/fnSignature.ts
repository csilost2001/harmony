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

/** 大文字小文字を区別して引く名前 (TypeScript の名前) と、受け取る型引数の数 */
const EXACT: Record<string, { ts: string; args: number }> = {
  Date: { ts: "Date", args: 0 }, Record: { ts: "Record", args: 2 }, Promise: { ts: "Promise", args: 1 }, Array: { ts: "Array", args: 1 },
};
/** 目録の型の名前 (小文字で引く) → TypeScript の型 */
const NAMES: Record<string, { ts: string; args: number }> = {
  string: { ts: "string", args: 0 }, date: { ts: "string", args: 0 }, datetime: { ts: "string", args: 0 }, time: { ts: "string", args: 0 },
  integer: { ts: "number", args: 0 }, int: { ts: "number", args: 0 }, number: { ts: "number", args: 0 }, decimal: { ts: "number", args: 0 }, float: { ts: "number", args: 0 },
  boolean: { ts: "boolean", args: 0 }, bool: { ts: "boolean", args: 0 },
  void: { ts: "void", args: 0 }, null: { ts: "null", args: 0 }, undefined: { ts: "undefined", args: 0 }, any: { ts: "any", args: 0 }, unknown: { ts: "unknown", args: 0 },
  object: { ts: "Record<string, any>", args: 0 },
  promise: { ts: "Promise", args: 1 }, record: { ts: "Record", args: 2 }, array: { ts: "Array", args: 1 },
};
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const known = (name: string) => (has(EXACT, name) ? EXACT[name] : has(NAMES, name.toLowerCase()) ? NAMES[name.toLowerCase()] : undefined);

type Token = { kind: "name" | "quoted" | "num" | "punct"; text: string };

/** 型に使える文字だけを字句に分ける。ほかの文字 (かっこ・= ・改行・引用符の中のほかの文字など) があれば null */
function tokenize(type: string): Token[] | null {
  const out: Token[] = [];
  const re = /[ \t]+|([A-Za-z_]\w*)|('[A-Za-z0-9_]*'|"[A-Za-z0-9_]*")|(\d+)|([:,;?{}[\]<>|])/y;
  let i = 0;
  while (i < type.length) {
    re.lastIndex = i;
    const m = re.exec(type);
    if (!m) return null;
    i = re.lastIndex;
    if (m[1]) out.push({ kind: "name", text: m[1] });
    else if (m[2]) out.push({ kind: "quoted", text: m[2] });
    else if (m[3]) out.push({ kind: "num", text: m[3] });
    else if (m[4]) out.push({ kind: "punct", text: m[4] });
  }
  return out;
}

class Unreadable extends Error {}

/**
 * 型の文法 (使える形だけ): 型 = 後置 ( "|" 後置 )* / 後置 = 基本 ( "[" "]" )* /
 * 基本 = 名前 ( "<" 型 ( "," 型 )* ">" )? | "{" ( 項目 ( "," | ";" )? )* "}" | "[" 型 ( "," 型 )* "]" | 引用符の文字 | 数 /
 * 項目 = ( 名前 | 引用符の文字 ) "?"? ":" 型。
 * 読みながら TypeScript の型に直す。一番外の型が 1 つでない・形が崩れている・typeof / keyof を含むものは読まない
 */
function convert(tokens: Token[], note: (n: string) => void): string {
  let i = 0;
  const peek = (t?: string) => (i < tokens.length && (t === undefined || tokens[i].text === t) ? tokens[i] : undefined);
  const take = (t: string) => { if (!peek(t)) throw new Unreadable(); i++; };
  const type = (): string => {
    const parts = [postfix()];
    while (peek("|")) { i++; parts.push(postfix()); }
    return parts.join(" | ");
  };
  const postfix = (): string => {
    let t = primary();
    while (peek("[") && tokens[i + 1]?.text === "]") { i += 2; t = /^[\w.]+(<.*>)?(\[\])*$|^\{.*\}$/s.test(t) && !t.includes(" | ") ? `${t}[]` : `Array<${t}>`; }
    return t;
  };
  const args = (): string[] => {
    take("<");
    const out = [type()];
    while (peek(",")) { i++; out.push(type()); }
    take(">");
    return out;
  };
  const primary = (): string => {
    const tok = tokens[i];
    if (!tok) throw new Unreadable();
    if (tok.kind === "quoted" || tok.kind === "num") { i++; return tok.text; }
    if (tok.kind === "name") {
      i++;
      const k = known(tok.text);
      const a = peek("<") ? args() : null;
      if (!k) {
        if (a) note(`分からない総称型 ${tok.text}<…> は、<…> ごと any にしました`);
        return "any";
      }
      if ((a?.length ?? 0) !== k.args) {
        note(k.args ? `${tok.text} は型引数を ${k.args} つ取ります。any にしました` : `${tok.text} は型引数を取りません。any にしました`);
        return "any";
      }
      return a ? `${k.ts}<${a.join(", ")}>` : k.ts;
    }
    if (tok.text === "{") {
      i++;
      const members: string[] = [];
      while (!peek("}")) {
        const name = tokens[i];
        if (!name || (name.kind !== "name" && name.kind !== "quoted")) throw new Unreadable();
        i++;
        const opt = peek("?") ? (i++, "?") : "";
        take(":");
        members.push(`${name.text}${opt}: ${type()}`);
        if (peek(",") || peek(";")) i++;
        else if (!peek("}")) throw new Unreadable();
      }
      i++;
      return members.length ? `{ ${members.join(", ")} }` : "{}";
    }
    if (tok.text === "[") {
      i++;
      const items = [type()];
      while (peek(",")) { i++; items.push(type()); }
      take("]");
      return `[${items.join(", ")}]`;
    }
    throw new Unreadable();
  };
  const out = type();
  if (i !== tokens.length) throw new Unreadable(); // 一番外の型が 1 つでない (例: { a: string } { })
  return out;
}

/** 読めた型 (TypeScript の型と、丸めた知らせ)。読めなければ null */
function readType(type: string): { ts: string; notes: string[] } | null {
  const tokens = tokenize(type.trim());
  if (!tokens || !tokens.length) return null;
  const notes: string[] = [];
  // typeof・keyof は、値や別の型に頼る型で、生成物では意味が無い (型ごと any にする)
  if (tokens.some((t) => t.kind === "name" && (t.text === "typeof" || t.text === "keyof"))) return { ts: "any", notes: ["typeof・keyof を含む型は、any にしました"] };
  try { return { ts: convert(tokens, (n) => notes.push(n)), notes }; } catch (e) { if (e instanceof Unreadable) return null; throw e; }
}

/**
 * 型に使える文字・形だけでできているか: 英数字・_・空白 (改行を除く)・`: , ; ? { } [ ] < > |` と、引用符で囲んだ英数字だけの文字の型で、
 * 文法 (convert の注釈) どおりに読め、一番外の型が 1 つ (| でつなぐのはよい) であること
 */
export function isSafeTypeText(type: string): boolean {
  return readType(type) !== null;
}

/**
 * 目録の型 → TypeScript の型。決まった名前は直し、分からない名前 (`User` など) は any にする (読む側が項目を読める。新 S1)。
 * 分からない総称型 (`Map<string, User>`) は <…> ごと any、typeof・keyof を含む型は any にし、onNote で知らせる (note つき)。
 * 型に使える文字・形でなければ `Record<string, any>` にし、onNote で知らせる (note なし)
 */
export function tsTypeOf(type: string, onNote?: (type: string, note?: string) => void): string {
  const raw = type.trim();
  if (!raw) return "any";
  const r = readType(raw);
  if (!r) { onNote?.(raw); return "Record<string, any>"; }
  for (const n of r.notes) onNote?.(raw, n);
  return r.ts;
}

/** 比べるための形 (引数の名前は比べない。型・省略できるか・返りの型。signature に返りの型が無ければ目録の returnType) */
export function normalizeSignature(signature: string, returnType?: string): string {
  const p = parseSignature(signature);
  if (!p) return signature.replace(/\s+/g, "");
  const ret = (p.returnType || returnType || "any").replace(/\s+/g, "").toLowerCase();
  return `${p.params.map((x) => `${x.optional ? "?" : ""}${x.type.replace(/\s+/g, "").toLowerCase()}`).join(",")}:${ret}`;
}
