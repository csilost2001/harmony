/**
 * DB の関数 (汎用定義 db-function、#1687): SQL の中の関数呼び出しの読み取りと、CREATE OR REPLACE FUNCTION の書き出し。
 * 対象は PostgreSQL だけ (ほかの DB は、必要になったら足す)。純粋関数。
 * 仕様: docs/spec/generic-definition-layer.md §4.2.2
 */
import { textOrEmpty } from "./multilineText.js";

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * PostgreSQL の予約語 (引用符なしでは、関数の名前にも引数の名前にも使えない語)。`pg_get_keywords()` の「予約」(R) と「列名のみ」(C) に、IN / OUT / INOUT / VARIADIC (引数の向き) を足したもの。
 * 引用符で囲んで通す直し方はしない (呼び出す SQL がすべて引用符つきになるため)。スキーマの pattern の先読みと同じ並び (dbFunction.test.ts が突き合わせる)
 */
export const DB_FUNCTION_RESERVED_WORDS: readonly string[] = ["all", "analyse", "analyze", "and", "any", "array", "as", "asc", "asymmetric", "between", "bigint", "bit", "boolean", "both", "case", "cast", "char", "character", "check", "coalesce", "collate", "column", "constraint", "create", "current_catalog", "current_date", "current_role", "current_time", "current_timestamp", "current_user", "dec", "decimal", "default", "deferrable", "desc", "distinct", "do", "else", "end", "except", "exists", "extract", "false", "fetch", "float", "for", "foreign", "from", "grant", "greatest", "group", "grouping", "having", "in", "initially", "inout", "int", "integer", "intersect", "interval", "into", "json", "json_array", "json_arrayagg", "json_exists", "json_object", "json_objectagg", "json_query", "json_scalar", "json_serialize", "json_table", "json_value", "lateral", "leading", "least", "limit", "localtime", "localtimestamp", "merge_action", "national", "nchar", "none", "normalize", "not", "null", "nullif", "numeric", "offset", "on", "only", "or", "order", "out", "overlay", "placing", "position", "precision", "primary", "real", "references", "returning", "row", "select", "session_user", "setof", "smallint", "some", "substring", "symmetric", "system_user", "table", "then", "time", "timestamp", "to", "trailing", "treat", "trim", "true", "union", "unique", "user", "using", "values", "varchar", "variadic", "when", "where", "window", "with", "xmlattributes", "xmlconcat", "xmlelement", "xmlexists", "xmlforest", "xmlnamespaces", "xmlparse", "xmlpi", "xmlroot", "xmlserialize", "xmltable"];
const RESERVED = new Set<string>(DB_FUNCTION_RESERVED_WORDS);
export const isDbFunctionReservedWord = (w: string): boolean => RESERVED.has(w.toLowerCase());

/** 関数の名前 (DB の識別子。小文字の英数字と _、英字から。PostgreSQL の識別子は 63 バイトまで)。予約語は別に断る */
export const DB_FUNCTION_NAME_PATTERN = /^[a-z][a-z0-9_]{0,62}$/;
/** 引数の名前 (小文字の英数字と _。引用符なしの名前は PostgreSQL が小文字にそろえるので、大文字は意味を持たない)。予約語は別に断る */
export const DB_FUNCTION_PARAM_NAME_PATTERN = /^[a-z_][a-z0-9_]{0,62}$/;

/**
 * 後ろに ( が続いても、関数の呼び出しではない語 (IN (…)・VALUES (…)・EXISTS (…)・AS MATERIALIZED (…) など)。呼び出しの読み取りが、これらを関数と見なさない。
 * 予約語でない語 (update・insert・join・like・conflict など) は、読み取りが見落とさないよう、関数の名前にも使えない (DB_FUNCTION_NAME_EXTRA_WORDS)
 */
export const DB_FUNCTION_NON_CALL_WORDS: readonly string[] = ["all", "and", "any", "as", "between", "by", "case", "conflict", "delete", "distinct", "else", "end", "except", "exists", "from", "group", "having", "if", "ilike", "in", "insert", "intersect", "is", "join", "lateral", "like", "limit", "materialized", "not", "offset", "on", "only", "or", "order", "over", "return", "returning", "returns", "row", "select", "set", "similar", "some", "table", "then", "union", "update", "using", "values", "when", "where", "with"];
const NOT_FUNCTION = new Set<string>(DB_FUNCTION_NON_CALL_WORDS);
/** 関数の名前にだけ使えない語: 予約語ではないが、呼び出しの読み取りが関数と見なさない語 */
export const DB_FUNCTION_NAME_EXTRA_WORDS: readonly string[] = DB_FUNCTION_NON_CALL_WORDS.filter((w) => !RESERVED.has(w));
/** 関数の名前に使えない語 (予約語 + 上の語)。スキーマの pattern の先読みと同じ並び */
export const DB_FUNCTION_NAME_FORBIDDEN_WORDS: readonly string[] = [...new Set([...DB_FUNCTION_RESERVED_WORDS, ...DB_FUNCTION_NAME_EXTRA_WORDS])].sort();
const NAME_FORBIDDEN = new Set<string>(DB_FUNCTION_NAME_FORBIDDEN_WORDS);
export const isDbFunctionNameForbidden = (w: string): boolean => NAME_FORBIDDEN.has(w.toLowerCase());

// SQL の型の文法 (決まった形だけ。属性 (STRICT / SECURITY DEFINER / SET …)・DEFAULT・別の引数 (トップレベルのカンマ)・語の重ねがけは入らない。スキーマの pattern も同じもの。dbFunction.test.ts が突き合わせる):
//   通常      識別子 (.識別子)  [(数[,数])]            例: integer / numeric(10,2) / public.my_type
//   参照      識別子 .識別子 (.識別子)? %TYPE           例: users.id%TYPE / public.users.id%TYPE (表.列 か スキーマ.表.列。%ROWTYPE は plpgsql の宣言の中だけで、関数の宣言には書けない。表の行の型は表の名前をそのまま書く。PostgreSQL 19 (PGlite) で確かめた)
//   時刻      (time | timestamp) [(数)] (with | without) time zone
//   可変長    (character | char | bit | national character | national char) varying [(数)]
//   倍精度    double precision
//   区間      interval [year | month | day | hour | minute | second [to month | day | hour | minute | second]] [(数)]
//   どの型も、続けて [] [数] を重ねられる
// 表せないもの: 引用符つきの型名 ("My Type")・引用符つきの列名・大文字の列名 (TABLE(Id int))。引用符なしの名前は小文字にそろえられるので、小文字で書く
const ci = (w: string): string => [...w].map((c) => `[${c}${c.toUpperCase()}]`).join("");
const ID = "[A-Za-z_][A-Za-z0-9_]*";
const NUM = "\\(\\s*\\d+(?:\\s*,\\s*\\d+)?\\s*\\)";
const alt = (ws: string[]): string => `(?:${ws.map(ci).join("|")})`;
const SP = "\\s+";
const NOT_BARE = `(?!${alt(["precision", "varying", "with", "without", "zone", "double"])}(?![A-Za-z0-9_]))`;
const FIELD = alt(["year", "month", "day", "hour", "minute", "second"]);
const TO_FIELD = alt(["month", "day", "hour", "minute", "second"]);
const TYPE_FORMS = [
  `${alt(["time", "timestamp"])}(?:\\s*${NUM})?${SP}${alt(["with", "without"])}${SP}${ci("time")}${SP}${ci("zone")}`,
  `(?:${ci("national")}${SP})?${alt(["character", "char"])}${SP}${ci("varying")}(?:\\s*${NUM})?|${ci("bit")}${SP}${ci("varying")}(?:\\s*${NUM})?`,
  `${ci("double")}${SP}${ci("precision")}`,
  `${ci("interval")}(?:${SP}${FIELD}(?:${SP}${ci("to")}${SP}${TO_FIELD})?)?(?:\\s*${NUM})?`,
  `${ID}(?:\\.${ID}){1,2}%${ci("type")}`,
  `${NOT_BARE}${ID}(?:\\.${ID})?(?:\\s*${NUM})?`,
];
/** 型の文法 (先頭・末尾の ^ $ なし) */
export const DB_FUNCTION_TYPE_SOURCE = `(?:${TYPE_FORMS.join("|")})(?:\\s*\\[\\d*\\])*`;
const COLUMN = `[a-z_][a-z0-9_]*\\s+${DB_FUNCTION_TYPE_SOURCE}`;
/** 引数の型の pattern (スキーマと同じ) */
export const DB_FUNCTION_PARAM_TYPE_PATTERN = `^${DB_FUNCTION_TYPE_SOURCE}$`;
/** 返りの型の pattern (スキーマと同じ): 型・setof 型・TABLE(名前 型, …) */
export const DB_FUNCTION_RETURNS_PATTERN = `^(?:${ci("setof")}\\s+${DB_FUNCTION_TYPE_SOURCE}|${DB_FUNCTION_TYPE_SOURCE}|${ci("table")}\\s*\\(\\s*${COLUMN}(?:\\s*,\\s*${COLUMN})*\\s*\\))$`;
const PARAM_TYPE_RE = new RegExp(DB_FUNCTION_PARAM_TYPE_PATTERN);
const RETURNS_RE = new RegExp(DB_FUNCTION_RETURNS_PATTERN);
/** 関数の名前の pattern (スキーマと同じ。予約語と、呼び出しの読み取りが関数と見なさない語の先読みつき) */
export const DB_FUNCTION_NAME_SCHEMA_PATTERN = `^(?!(?:${DB_FUNCTION_NAME_FORBIDDEN_WORDS.join("|")})$)[a-z][a-z0-9_]{0,62}$`;
/** 引数の名前の pattern (スキーマと同じ) */
export const DB_FUNCTION_PARAM_NAME_SCHEMA_PATTERN = `^(?!(?:${DB_FUNCTION_RESERVED_WORDS.join("|")})$)[a-z_][a-z0-9_]{0,62}$`;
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

const CTE_BODY = new Set(["select", "values", "with", "insert", "update", "delete", "merge", "table"]);
/** `) AS [NOT] [MATERIALIZED] ( SELECT …` の形か (WITH 名前 (列名, …) AS (…) の列名の並び。関数の呼び出しのあとの `AS (列 型, …)` は、( の次が SELECT などではないので当たらない) */
function isCteColumnList(toks: readonly Tok[], close: number): boolean {
  let k = close + 1;
  const word = (j: number): string | undefined => { const t = toks[j]; return t && t.t === "id" && !t.quoted ? t.v : undefined; };
  if (word(k) !== "as") return false;
  k++;
  if (word(k) === "not") k++;
  if (word(k) === "materialized") k++;
  const open = toks[k];
  if (!open || open.t !== "p" || open.v !== "(") return false;
  const first = word(k + 1);
  return first !== undefined && CTE_BODY.has(first);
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
    if (before && before.t === "id" && !before.quoted && (before.v === "into" || before.v === "as")) continue; // INSERT INTO 表名 (…)・AS 別名 (列名, …)
    // 引数を数える
    let depth = 0, commas = 0, any = false, closed = false, close = -1;
    for (let k = i + 1; k < toks.length; k++) {
      const t = toks[k];
      if (t.t === "p" && (t.v === "(" || t.v === "[")) { depth++; if (depth > 1) any = true; continue; }
      if (t.t === "p" && (t.v === ")" || t.v === "]")) { depth--; if (depth === 0) { closed = true; close = k; break; } any = true; continue; }
      if (t.t === "p" && t.v === "," && depth === 1) { commas++; any = true; continue; }
      any = true;
    }
    if (!closed) continue;
    if (isCteColumnList(toks, close)) continue; // WITH 名前 (列名, …) AS ( SELECT …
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

/** 返りが trigger / event_trigger か (トリガーの関数。テーブルのトリガー (EXECUTE FUNCTION 名前(引数)) からだけ使える。その引数は TG_ARGV に入る文字列で、宣言した引数とは関係ない) */
export function isTriggerReturns(returns: unknown): boolean {
  return typeof returns === "string" && /^(event_)?trigger$/i.test(returns.trim());
}

/** 呼び出しの名前を、db-function の定義に引く (引用符なしは小文字にそろえて、引用符つきはそのままの名前で合わせる) */
export function matchDbFunctionDefs<T extends { name: string }>(defs: readonly T[], call: SqlFunctionCall): T[] {
  return defs.filter((d) => (call.quoted ? d.name === call.name : d.name.toLowerCase() === call.name));
}

/** TABLE(名前 型, …) の列の並び (かっこの中をトップレベルのカンマで分ける)。TABLE でなければ null */
function tableColumns(returns: string): Array<{ name: string; type: string }> | null {
  const m = /^table\s*\(([\s\S]*)\)$/i.exec(returns.trim());
  if (!m) return null;
  const parts: string[] = [];
  let depth = 0, cur = "";
  for (const c of m[1]) {
    if (c === "(") depth++; else if (c === ")") depth--;
    if (c === "," && depth === 0) { parts.push(cur); cur = ""; } else cur += c;
  }
  parts.push(cur);
  return parts.map((x) => { const t = x.trim(); const at = t.search(/\s/); return { name: at < 0 ? t : t.slice(0, at), type: at < 0 ? "" : t.slice(at).trim() }; });
}

/** 書き出せない理由 (空なら書き出せる)。SQL を壊す・関数の属性を足せる文字は、ここで止める (スキーマの pattern と同じ文法) */
export function dbFunctionProblems(def: DbFunctionLike): string[] {
  const out: string[] = [];
  const nameOk = (n: string, re: RegExp): boolean => re.test(n) && !isDbFunctionReservedWord(n);
  if (!DB_FUNCTION_NAME_PATTERN.test(def.name) || isDbFunctionNameForbidden(def.name)) {
    out.push(isDbFunctionReservedWord(def.name) ? `関数の名前「${def.name}」は PostgreSQL の予約語です (別の名前にしてください)` : isDbFunctionNameForbidden(def.name) ? `関数の名前「${def.name}」は、SQL の中の呼び出しとして読めない語 (update・insert・join・like など) なので使えません (別の名前にしてください)` : `関数の名前「${def.name}」は、小文字の英数字と _ で、英字から始めてください (63 文字まで)`);
  }
  const params = dbFunctionParams(def);
  params.forEach((p, i) => {
    if (!nameOk(p.name, DB_FUNCTION_PARAM_NAME_PATTERN)) {
      out.push(isDbFunctionReservedWord(p.name) ? `引数 ${i + 1} の名前「${p.name}」は PostgreSQL の予約語です (IN・OUT・INOUT・VARIADIC・select・user など。別の名前にしてください)` : `引数 ${i + 1} の名前「${p.name}」は、小文字の英数字と _ で、英字か _ から始めてください`);
    }
    if (!PARAM_TYPE_RE.test(p.type)) out.push(`引数 ${i + 1} の型「${p.type}」が、SQL の型の書き方ではありません (型の名前・(桁)・[]・timestamp with time zone などだけ。DEFAULT・別の引数・; ' " - は書けません)`);
  });
  const seen = new Set<string>();
  for (const p of params) { const k = p.name.toLowerCase(); if (k && seen.has(k)) out.push(`引数の名前「${p.name}」が重複しています`); seen.add(k); }
  if (typeof def.returns !== "string" || !RETURNS_RE.test(def.returns)) {
    out.push(`返りの型「${typeof def.returns === "string" ? def.returns : ""}」が、空か、SQL の型の書き方ではありません (型・setof 型・TABLE(名前 型, …) だけ。STRICT・SECURITY DEFINER・SET などの属性は書けません)`);
  } else {
    for (const c of tableColumns(def.returns) ?? []) if (isDbFunctionReservedWord(c.name)) out.push(`返りの型 TABLE の列の名前「${c.name}」は PostgreSQL の予約語です`);
  }
  if (def.volatility !== undefined && !(DB_FUNCTION_VOLATILITIES as readonly string[]).includes(String(def.volatility))) out.push(`印「${String(def.volatility)}」は、immutable・stable・volatile のどれかにしてください`);
  if (def.language !== undefined && !(DB_FUNCTION_LANGUAGES as readonly string[]).includes(String(def.language))) out.push(`言語「${String(def.language)}」は、sql・plpgsql のどちらかにしてください`);
  if (!textOrEmpty(def.body).trim()) out.push("本体 (body) が空です");
  return out;
}

/** 関数の本体から呼んでいる、ほかの (または自分自身の) 関数 (定義に引けたものだけ。名前が重なって引けないものは除く) */
function bodyCalls<T extends DbFunctionLike>(defs: readonly T[], def: T): Array<{ callee: T; argCount: number }> {
  const out: Array<{ callee: T; argCount: number }> = [];
  for (const call of findSqlFunctionCalls(textOrEmpty(def.body))) {
    const hits = matchDbFunctionDefs(defs, call);
    if (hits.length === 1) out.push({ callee: hits[0], argCount: call.argCount });
  }
  return out;
}

/** 書き出し全体の検査: 1 つずつの定義の問題 (名前つき)・同じ名前の関数・関数どうしの呼び出しの引数の数 (自分自身の再帰も)。空なら書き出せる */
export function dbFunctionSetProblems(defs: readonly DbFunctionLike[]): string[] {
  const out: string[] = [];
  for (const d of defs) for (const p of dbFunctionProblems(d)) out.push(`DB の関数「${d.name}」: ${p}`);
  const byName = new Map<string, string[]>();
  for (const d of defs) { const k = d.name.toLowerCase(); byName.set(k, [...(byName.get(k) ?? []), d.name]); }
  const dup = new Set<string>();
  for (const [k, names] of byName) if (names.length > 1) { dup.add(k); out.push(`DB の関数「${names[0]}」: 同じ名前の関数が ${names.length} つあります (${names.join("・")})`); }
  for (const d of defs) {
    if (dup.has(d.name.toLowerCase())) continue;
    for (const { callee, argCount } of bodyCalls(defs, d)) {
      if (isTriggerReturns(callee.returns)) { out.push(`DB の関数「${d.name}」: 本体が、トリガーの関数「${callee.name}」を呼んでいます (トリガーの関数は、テーブルのトリガーからだけ使えます。SQL からは呼べません)`); continue; }
      const want = dbFunctionParams(callee).length;
      if (want !== argCount) out.push(`DB の関数「${d.name}」: 本体が、DB の関数「${callee.name}」を引数 ${argCount} つで呼んでいますが、定義は引数 ${want} つです`);
    }
  }
  return [...new Set(out)];
}

/** 本体とぶつからない $ の区切り ($$ → $fn$ → $fn1$ …)。閉じる区切りの前には改行を入れるので、本体の末尾の $ とはつながらない */
function delimiterFor(body: string): string {
  for (let i = 0; ; i++) {
    const d = i === 0 ? "$$" : `$fn${i === 1 ? "" : i - 1}$`;
    if (!body.includes(d)) return d;
  }
}

function build(def: DbFunctionLike): string {
  const body = textOrEmpty(def.body);
  const d = delimiterFor(body);
  const params = dbFunctionParams(def).map((p) => `${p.name} ${p.type}`).join(", ");
  const volatility = String(def.volatility ?? "volatile").toUpperCase();
  const language = String(def.language ?? "sql");
  return `CREATE OR REPLACE FUNCTION ${def.name}(${params}) RETURNS ${String(def.returns)} LANGUAGE ${language} ${volatility} AS ${d}\n${body}\n${d};\n`;
}

/** 1 つの関数の CREATE OR REPLACE FUNCTION 文。書き出せない定義は、理由つきで例外にする */
export function dbFunctionToSql(def: DbFunctionLike): string {
  const problems = dbFunctionProblems(def);
  if (problems.length) throw new Error(`DB の関数「${def.name}」を書き出せません: ${problems.join(" / ")}`);
  return build(def);
}

/** 呼ばれる側を先に並べる (呼ぶ側の名前が先でも、作るときに関数が無くて落ちない)。独立なものは名前の順。循環は、名前の順で打ち切る */
function orderByDependency<T extends DbFunctionLike>(defs: readonly T[]): T[] {
  const sorted = [...defs].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const deps = new Map<T, Set<T>>(sorted.map((d) => [d, new Set(bodyCalls(sorted, d).map((c) => c.callee).filter((c) => c !== d))] as const));
  const done = new Set<T>();
  const out: T[] = [];
  while (out.length < sorted.length) {
    const rest = sorted.filter((d) => !done.has(d));
    const next = rest.find((d) => [...(deps.get(d) ?? [])].every((c) => done.has(c))) ?? rest[0];
    done.add(next); out.push(next);
  }
  return out;
}

/**
 * 複数の関数の SQL。呼ばれる側を先に、独立なものは名前の順に、空行で区切る。先頭で `check_function_bodies` を切る (pg_dump と同じ。本体は、作るときに検査されず、呼ぶときに決まる)。
 * 書き出せない定義 (名前・型・引数の数の食い違い・同じ名前) があれば、理由つきで例外にする。関数が無ければ空の文字列
 */
export function dbFunctionsToSql(defs: readonly DbFunctionLike[]): string {
  if (!defs.length) return "";
  const problems = dbFunctionSetProblems(defs);
  if (problems.length) throw new Error(problems.join("\n"));
  return `SET check_function_bodies = false;\n\n${orderByDependency(defs).map(build).join("\n")}`;
}
