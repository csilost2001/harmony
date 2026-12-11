/**
 * DB の関数 (汎用定義 db-function、#1687): SQL の中の関数呼び出しの読み取りと、CREATE OR REPLACE FUNCTION の書き出し。
 * 対象は PostgreSQL だけ (ほかの DB は、必要になったら足す)。純粋関数。
 * 仕様: docs/spec/generic-definition-layer.md §4.2.2
 */
import { textOrEmpty } from "./multilineText.js";

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);

/** 関数の名前 (DB の識別子。PostgreSQL の識別子は 63 バイトまで) */
export const DB_FUNCTION_NAME_PATTERN = /^[a-z][a-z0-9_]{0,62}$/;
/** 引数の名前 */
export const DB_FUNCTION_PARAM_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
/** SQL の型 (integer・numeric(10,2)・text[]・setof record・TABLE(id integer, …)・timestamp with time zone・public.my_type)。SQL を壊す文字 (; $ ' " - / など) は通さない */
export const DB_FUNCTION_TYPE_PATTERN = /^[A-Za-z_][A-Za-z0-9_ ,.()[\]]{0,199}$/;
export const DB_FUNCTION_VOLATILITIES = ["immutable", "stable", "volatile"] as const;
export const DB_FUNCTION_LANGUAGES = ["sql", "plpgsql"] as const;

// ── SQL の中の呼び出し ───────────────────────────────────────────────

/** SQL の中の `名前(…)` の 1 つ */
export interface SqlFunctionCall {
  /** 関数の名前。引用符なしは小文字にそろえる (PostgreSQL と同じ)。引用符つきは、そのまま */
  name: string;
  /** 名前が引用符つき ("名前") で書かれていたか (引用符つきは、大文字小文字を区別する) */
  quoted: boolean;
  /** スキーマ修飾 (`public.名前(…)` の public)。無ければ undefined */
  qualifier?: string;
  /** 引数の数 (トップレベルのカンマで数える。かっこ・[]・文字列の中のカンマは数えない。空は 0) */
  argCount: number;
}

/** 後ろに ( が続いても、関数の呼び出しではない語 (IN (…)・VALUES (…)・EXISTS (…) など) */
const NOT_FUNCTION = new Set([
  "in", "values", "as", "on", "using", "exists", "any", "all", "some", "and", "or", "not", "when", "then", "else", "end", "case", "between", "like", "ilike",
  "select", "from", "where", "join", "set", "returning", "over", "by", "union", "intersect", "except", "with", "limit", "offset", "having", "group", "order",
  "distinct", "row", "lateral", "conflict", "update", "delete", "insert", "table", "only", "is", "similar", "if", "return", "returns",
]);

type Tok = { t: "id"; v: string; quoted: boolean } | { t: "p"; v: string } | { t: "x" };

/** SQL を、識別子と記号 (. , ( ) [ ]) の列にする。文字列・コメントは 1 つの「その他」に畳む (中の呼び出しを見ない) */
function tokenize(sql: string): Tok[] {
  const out: Tok[] = [];
  const n = sql.length;
  let i = 0;
  while (i < n) {
    const c = sql[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "-" && sql[i + 1] === "-") { while (i < n && sql[i] !== "\n") i++; continue; }
    if (c === "/" && sql[i + 1] === "*") {
      // PostgreSQL のコメントは入れ子にできる
      let depth = 1; i += 2;
      while (i < n && depth > 0) {
        if (sql[i] === "/" && sql[i + 1] === "*") { depth++; i += 2; } else if (sql[i] === "*" && sql[i + 1] === "/") { depth--; i += 2; } else i++;
      }
      continue;
    }
    if (c === "'") {
      // E'..' は \ で逃がせる。ふつうの文字列は '' で逃がす
      const escaped = i > 0 && /[eE]/.test(sql[i - 1]) && !/[A-Za-z0-9_]/.test(sql[i - 2] ?? "");
      i++;
      while (i < n) {
        if (escaped && sql[i] === "\\") { i += 2; continue; }
        if (sql[i] === "'") { if (sql[i + 1] === "'") { i += 2; continue; } break; }
        i++;
      }
      i++; out.push({ t: "x" }); continue;
    }
    if (c === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const end = sql.indexOf(m[0], i + m[0].length);
        i = end < 0 ? n : end + m[0].length;
        out.push({ t: "x" }); continue;
      }
    }
    if (c === '"') {
      let v = ""; i++;
      while (i < n) {
        if (sql[i] === '"') { if (sql[i + 1] === '"') { v += '"'; i += 2; continue; } break; }
        v += sql[i]; i++;
      }
      i++; out.push({ t: "id", v, quoted: true }); continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(sql[j])) j++;
      out.push({ t: "id", v: sql.slice(i, j).toLowerCase(), quoted: false });
      i = j; continue;
    }
    if (/[0-9]/.test(c)) { let j = i + 1; while (j < n && /[0-9A-Za-z_.]/.test(sql[j])) j++; out.push({ t: "x" }); i = j; continue; }
    if (".,()[]".includes(c)) { out.push({ t: "p", v: c }); i++; continue; }
    out.push({ t: "x" }); i++;
  }
  return out;
}

/** SQL の中の関数呼び出し `名前(…)` を、出てきた順に集める。入れ子の呼び出しも見つける。閉じていないものは読まない */
export function findSqlFunctionCalls(sql: string): SqlFunctionCall[] {
  const toks = tokenize(sql);
  const out: SqlFunctionCall[] = [];
  const isP = (k: number, v: string): boolean => { const t = toks[k]; return !!t && t.t === "p" && t.v === v; };
  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    if (tok.t !== "id" || !isP(i + 1, "(")) continue;
    if (!tok.quoted && NOT_FUNCTION.has(tok.v)) continue;
    // スキーマ修飾 (a.b.名前) をさかのぼる
    let start = i;
    while (start >= 2 && isP(start - 1, ".") && toks[start - 2].t === "id") start -= 2;
    // INSERT INTO 表名 (カラム, …) の表名は、呼び出しではない
    const before = toks[start - 1];
    if (before && before.t === "id" && !before.quoted && before.v === "into") continue;
    // 引数を数える
    let depth = 0, commas = 0, any = false, closed = false;
    for (let k = i + 1; k < toks.length; k++) {
      const t = toks[k];
      if (t.t === "p" && (t.v === "(" || t.v === "[")) { depth++; if (depth > 1) any = true; continue; }
      if (t.t === "p" && (t.v === ")" || t.v === "]")) { depth--; if (depth === 0) { closed = true; break; } any = true; continue; }
      if (t.t === "p" && t.v === "," && depth === 1) { commas++; any = true; continue; }
      any = true;
    }
    if (!closed) continue;
    const qual = start < i ? toks.slice(start, i - 1).filter((t): t is Extract<Tok, { t: "id" }> => t.t === "id").map((t) => t.v).join(".") : "";
    out.push({ name: tok.v, quoted: tok.quoted, ...(qual ? { qualifier: qual } : {}), argCount: any || commas > 0 ? commas + 1 : 0 });
  }
  return out;
}

// ── 書き出し ────────────────────────────────────────────────────────

/** 書き出しに必要な欄だけを読む (汎用定義 db-function) */
export type DbFunctionLike = { name: string; [k: string]: unknown };

/** 引数の一覧 (形が違うものは除く) */
export function dbFunctionParams(def: DbFunctionLike): Array<{ name: string; type: string }> {
  return (Array.isArray(def.params) ? def.params : []).filter(isRecord).map((p) => ({ name: typeof p.name === "string" ? p.name : "", type: typeof p.type === "string" ? p.type : "" }));
}

function balanced(s: string): boolean {
  let d = 0;
  for (const c of s) { if (c === "(") d++; else if (c === ")" && --d < 0) return false; }
  return d === 0;
}
const typeOk = (t: string): boolean => DB_FUNCTION_TYPE_PATTERN.test(t) && balanced(t);

/** 書き出せない理由 (空なら書き出せる)。SQL を壊す文字が入る欄は、ここで止める */
export function dbFunctionProblems(def: DbFunctionLike): string[] {
  const out: string[] = [];
  if (!DB_FUNCTION_NAME_PATTERN.test(def.name)) out.push(`関数の名前「${def.name}」は、小文字の英数字と _ で、英字から始めてください (63 文字まで)`);
  dbFunctionParams(def).forEach((p, i) => {
    if (!DB_FUNCTION_PARAM_NAME_PATTERN.test(p.name)) out.push(`引数 ${i + 1} の名前「${p.name}」は、英数字と _ で、英字か _ から始めてください`);
    if (!typeOk(p.type)) out.push(`引数 ${i + 1} の型「${p.type}」が、SQL の型の書き方ではありません (; ' " - などは使えません)`);
  });
  if (typeof def.returns !== "string" || !typeOk(def.returns)) out.push(`返りの型「${typeof def.returns === "string" ? def.returns : ""}」が、空か、SQL の型の書き方ではありません`);
  if (def.volatility !== undefined && !(DB_FUNCTION_VOLATILITIES as readonly string[]).includes(String(def.volatility))) out.push(`印「${String(def.volatility)}」は、immutable・stable・volatile のどれかにしてください`);
  if (def.language !== undefined && !(DB_FUNCTION_LANGUAGES as readonly string[]).includes(String(def.language))) out.push(`言語「${String(def.language)}」は、sql・plpgsql のどちらかにしてください`);
  if (!textOrEmpty(def.body).trim()) out.push("本体 (body) が空です");
  return out;
}

/** 本体とぶつからない $ の区切り ($$ → $fn$ → $fn1$ …)。閉じる区切りの前には改行を入れるので、本体の末尾の $ とはつながらない */
function delimiterFor(body: string): string {
  for (let i = 0; ; i++) {
    const d = i === 0 ? "$$" : `$fn${i === 1 ? "" : i - 1}$`;
    if (!body.includes(d)) return d;
  }
}

/** 1 つの関数の CREATE OR REPLACE FUNCTION 文。書き出せない定義は、理由つきで例外にする */
export function dbFunctionToSql(def: DbFunctionLike): string {
  const problems = dbFunctionProblems(def);
  if (problems.length) throw new Error(`DB の関数「${def.name}」を書き出せません: ${problems.join(" / ")}`);
  const body = textOrEmpty(def.body);
  const d = delimiterFor(body);
  const params = dbFunctionParams(def).map((p) => `${p.name} ${p.type}`).join(", ");
  const volatility = String(def.volatility ?? "volatile").toUpperCase();
  const language = String(def.language ?? "sql");
  return `CREATE OR REPLACE FUNCTION ${def.name}(${params}) RETURNS ${String(def.returns)} LANGUAGE ${language} ${volatility} AS ${d}\n${body}\n${d};\n`;
}

/** 複数の関数の SQL。名前の順に、空行で区切る */
export function dbFunctionsToSql(defs: readonly DbFunctionLike[]): string {
  return [...defs].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)).map(dbFunctionToSql).join("\n");
}
