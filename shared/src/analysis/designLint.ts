/**
 * 設計の書き間違いの検査 (要確認)。参照の切れ (integrity.ts) ではなく、そのまま実装・DDL にすると動かない・意図と違う結果になる書き方を見つける。
 *
 * テーブル
 * - 桁数 (length) か小数の桁数 (scale) のない DECIMAL / NUMERIC (DDL では `DECIMAL(10, 2)` になり、率のような小数 3 桁以上の値が丸まる。#1598)
 * - 外部キーの列と、参照先の列の型・長さの食い違い
 * - 同じ索引が 2 つある / 主キー・一意制約・一意の索引と同じ列の索引 / ほかの索引の先頭と同じ並びの索引 (部分索引・索引の方式・並び順が違うものは、別の索引として扱う)
 * - 同じテーブルの中の、カラムの物理名の重複
 * 名前
 * - 画面・処理フロー・テーブルの表示名の重複 (同じ種類の中で)、テーブルの物理名の重複
 * - 同じ画面の中の、画面項目の ID の重複
 * - 仮の ID (作成の窓が入れた `screen-001` の形) が残っている画面・テーブル・処理フロー・業務フロー・帳票・ビュー定義、仮の物理名 (`table_001`) のテーブル (info。#1763)
 * 処理フロー
 * - 式の欄に、式の言語にない関数を書いている (SQL の `COALESCE(...)` など。#1598)
 * - 式の欄に、式の仕様 §5「許容されない構文」の書き方 (スプレッド・===・代入・++/--・function・var/let/const・new/this・許されないグローバル・正規表現・テンプレート文字列・async/await) がある (HM-335・#1619)
 * - DB アクセスの SQL の中に、JavaScript の式 (`.map(` などの一覧の関数) を書いている (#1598)
 * - アクションの入力のうち、どの工程からも読まれていないもの (info)
 * - 設定の目録 (設定のテーブルの seed-data) のキーから作れない `@setting.<名前>` (#1648)
 * - 入力の検証が文章だけ (rules がない)・rules に値がない・custom の式がない。custom の式が rules で書ける形 (info) (#1647)
 * - Claude (provider が anthropic) を呼ぶ AI の工程に、送られない temperature / topP / topK を書いている (docs/spec/process-flow-ai-step-kind.md「推論パラメータ」)
 *
 * 純粋関数で、書き込まない。仕様: docs/spec/design-check.md
 */
import { attachIssueKind } from "./issueKinds.js";
import { EXCLUSION_METHODS, EXCLUSION_OPERATORS, exclusionSupported } from "../ddl.js";
import { normalizeSignature } from "../fnSignature.js";
import { MULTILINE_TEXT_KEYS, textOf } from "../multilineText.js";
import { analyzeGuardExpression } from "../stateMachineGen.js";
import type { DesignDocInput, DocIssue, DocTable } from "../designDocument.js";
import type { FlowStep } from "../flowStructure.js";
import { stepChildLists } from "../flowWords.js";
import { isTemporaryId, isTemporaryPhysicalName, temporaryIdMessage } from "./temporaryId.js";
import { FlowPlace, both, issueText, machineOnly, itemPart, stripFieldPaths, withText, type IssuePart } from "./issueText.js";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 式の欄 (docs/spec/process-flow-expression-language.md §6)。`validation.conditions` は人向けの自由記述なので見ない */
const EXPRESSION_KEYS = new Set(["expression", "condition", "runIf", "bodyExpression", "ngBodyExpression", "countExpression", "conditionExpression", "collectionSource", "deadlineExpression", "payload", "userExpression", "escalateAfter", "idempotencyKey", "initialValue"]);
/** 値がどれも式である欄 (キーは引数の名前) */
const EXPRESSION_MAP_KEYS = new Set(["argumentMapping"]);
/** Claude に送られない推論パラメータ (いまのモデルは受けず、部品 @harmony/ai-client が送らない) */
const CLAUDE_UNSENT_PARAMS = ["temperature", "topP", "topK"] as const;

/** AI の工程が使う modelEndpoint (処理フローの目録がプロジェクト共通の目録より優先) */
function modelEndpointOf(flow: { context?: unknown }, projectCatalogs: DesignDocInput["projectCatalogs"], modelRef: string): Record<string, unknown> | undefined {
  const own = (isRecord(flow.context) && isRecord(flow.context.catalogs) && isRecord(flow.context.catalogs.modelEndpoints)) ? flow.context.catalogs.modelEndpoints : undefined;
  const shared = isRecord(projectCatalogs?.modelEndpoints) ? projectCatalogs.modelEndpoints : undefined;
  for (const m of [own, shared]) if (m && Object.prototype.hasOwnProperty.call(m, modelRef) && isRecord(m[modelRef])) return m[modelRef] as Record<string, unknown>;
  return undefined;
}

/** 式の言語ではない式を持つ欄 (外部の呼び出しの成功判定は、regex / jsonpath / xpath の式) */
const NOT_EXPRESSION_PARENTS = new Set(["successCriteria"]);
/** 式の言語にある、前に何も付かない関数 (§4)。`Math.floor(` や `@fn.x(`・`.map(` は前に `.` があるので、もともと対象外 */
const EXPRESSION_FUNCTIONS = new Set(["duration"]);
/** よく書き間違える SQL の関数 (案内の文を変える) */
const SQL_FUNCTIONS = new Set(["COALESCE", "NULLIF", "IFNULL", "NVL", "ISNULL", "CONCAT", "SUBSTRING", "SUBSTR", "UPPER", "LOWER", "TRIM", "LENGTH", "CAST", "COUNT", "SUM", "AVG", "MIN", "MAX", "NOW", "CURRENT_DATE", "CURRENT_TIMESTAMP", "DATE_TRUNC", "EXTRACT", "TO_CHAR", "TO_DATE", "GREATEST", "LEAST", "ROUND", "FLOOR", "CEIL", "ABS", "EXISTS", "IN"]);
/** 値が無いときの既定値を選ぶ SQL の関数。式では三項演算子で書ける */
const DEFAULT_VALUE_FUNCTIONS = new Set(["COALESCE", "IFNULL", "NVL", "ISNULL"]);
/** 式の語であって、関数ではないもの (`if (` のように、あとに括弧が続きうる語) */
const NOT_FUNCTIONS = new Set(["typeof", "in", "of", "and", "or", "not", "return"]);

/** 文字列の値 ('…' "…") を空にする。中の括弧・矢印を、式の一部として数えない */
const stripStrings = (s: string): string => s.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g, "''");

/** 式の中の、式の言語にない関数の名前 (前に `.` `@` の付かない `名前(`) */
export function unknownExpressionFunctions(expr: string): string[] {
  const out = new Set<string>();
  const text = stripStrings(expr);
  for (const m of text.matchAll(/(?<![.@\w$])([A-Za-z_][\w]*)\s*\(/g)) {
    const name = m[1];
    // `new Date()` のような生成は、関数の呼び出しの書き間違い (SQL の関数・宣言していない業務の関数) とは別の話なので、ここでは見ない
    if (/\bnew\s+$/.test(text.slice(0, m.index))) continue;
    if (EXPRESSION_FUNCTIONS.has(name) || NOT_FUNCTIONS.has(name.toLowerCase())) continue;
    out.add(name);
  }
  return [...out];
}

/** 式の言語で使えるグローバルは Math と duration だけ (§4)。ここは、書けないグローバルの名前 (よく書くもの) */
const FORBIDDEN_GLOBALS = ["Date", "JSON", "Object", "Array", "Promise", "String", "Number", "Boolean", "Symbol", "Map", "Set", "WeakMap", "WeakSet", "RegExp", "Error", "BigInt", "Intl", "Reflect", "Proxy", "parseInt", "parseFloat", "isNaN", "isFinite", "encodeURIComponent", "decodeURIComponent", "console", "window", "document", "globalThis", "process", "require", "setTimeout", "setInterval", "fetch"];

/** 式の仕様 §5 の、書けない書き方の種類と、直し方 (案内の文に使う) */
export const FORBIDDEN_SYNTAX_FIXES = {
  "===": "=== / !== は書けません。== / != を使ってください (型強制なしの比べ方です)",
  "!==": "=== / !== は書けません。== / != を使ってください (型強制なしの比べ方です)",
  "代入": "代入 (=・+=・-= など) は書けません。値を変えるのは、工程の outputBinding で受けて行います",
  "++/--": "++ / -- は書けません。+ 1 / - 1 の式にして、outputBinding で受けてください",
  "function": "function は書けません。アロー関数 (x => …) を使ってください",
  "var/let/const": "var / let / const は書けません (局所変数は作りません)。値は式の中で直接使うか、計算の工程 (compute) の outputBinding で名前を付けてください",
  "new/this": "new / this は書けません。式の言語にオブジェクトの生成はありません",
  "グローバル": "Math と duration 以外のグローバル (Date・JSON・Object・Array・Promise など) は書けません。日時は @now・duration(…)、変換は DB アクセスの SQL か @fn.<名前> (関数のカタログ) で行ってください",
  "正規表現": "正規表現リテラル /…/ は書けません。正規表現は、入力の検証の rules の pattern (文字列) で渡してください",
  "テンプレート文字列": "テンプレート文字列 (バッククォート) は書けません。文字の結合は + で、 'a' + @b + 'c' と書いてください",
  "スプレッド": "スプレッド (...) は書けません。項目を名前で並べたオブジェクト { a: @r.a, b: @r.b } に書き直してください (SQL の AS の別名で項目の名前をそろえ、そのまま使う方法もあります)",
  "async/await": "async / await は書けません。非同期の呼び出しは、工程 (外部システムの呼び出しなど) で表します",
} as const;
export type ForbiddenSyntax = keyof typeof FORBIDDEN_SYNTAX_FIXES;

/**
 * 式の仕様 (docs/spec/process-flow-expression-language.md) §5「許容されない構文」に当たる書き方の種類 (見つけた順・重複なし)。
 * 文字の値 ('…' "…") の中は見ない。式でない欄 (SQL・人向けの文) には使わない。純粋関数
 */
export function forbiddenExpressionSyntax(expr: string): ForbiddenSyntax[] {
  const out = new Set<ForbiddenSyntax>();
  // 規約のメッセージの引数 `@conv.msg.<key>(name=式)` の `name=` は、代入ではない (§3 の表。その参照の中だけで書ける)。引数の中の式は、そのまま見る
  const text = stripStrings(expr).replace(/(@conv\.msg\.[A-Za-z_][\w.]*)\(((?:[^()]|\([^()]*\))*)\)/g, (_m, head: string, args: string) => `${head}(${args.replace(/(^|,)\s*[A-Za-z_]\w*\s*=(?!=)/g, "$1 ")})`);
  const add = (k: ForbiddenSyntax, re: RegExp): void => { if (re.test(text)) out.add(k); };
  add("===", /===/);
  add("!==", /!==/);
  // 代入: = の前後が比べる・矢印の記号 (== != <= >= =>) でないもの、と、複合の代入 (+= -= *= /= %=)
  add("代入", /(?<![=!<>+\-*\/%&|^?])=(?![=>])|[+\-*\/%]=(?!=)|&&=|\|\|=|\?\?=/);
  add("++/--", /\+\+|--/);
  add("function", /(?<![.@\w$])function\b/);
  add("var/let/const", /(?<![.@\w$])(?:var|let|const)\b(?!\s*:)/);
  add("new/this", /(?<![.@\w$])(?:new|this)\b(?!\s*:)/);
  add("グローバル", new RegExp(`(?<![.@\\w$])(?:${FORBIDDEN_GLOBALS.join("|")})\\b(?!\\s*:)`));
  // 正規表現リテラル: 割り算の / (前が名前・数・閉じ括弧) とは違い、前が (・,・=・:・?・!・&・|・{・[ か式の頭
  add("正規表現", /(?:^|[(,=:?!&|{\[])\s*\/(?![\/*])(?:[^\/\n\\]|\\.)+\/[gimsuy]*/);
  add("テンプレート文字列", /`/);
  add("スプレッド", /\.\.\./);
  add("async/await", /(?<![.@\w$])(?:async|await)\b(?!\s*:)/);
  return [...out];
}

/**
 * SQL の中の、JavaScript の式らしい書き方 (一覧の関数の呼び出し)。見つけた最初のものを返す。
 * 矢印 (`=>`) だけでは見ない: PostgreSQL / Oracle の名前つき引数 (`make_interval(days => 1)`) は、正しい SQL。矢印の関数は、一覧の関数の引数にしか書けないので、`.map(` などで見つかる
 */
export function jsInSql(sql: string): string | null {
  // 文字列の値・引用符つきの名前・コメントを、左から順に 1 回で除く (`'--'` のような値を、コメントの始まりと取り違えない。`'a.map(b)'` のような値は、SQL として正しい)
  const text = sql.replace(/'(?:[^']|'')*'|"(?:[^"]|"")*"|--[^\n]*|\/\*[\s\S]*?\*\//g, " ");
  const m = /\.(?:map|filter|find|some|every|reduce|includes|join|flatMap|forEach)\s*\(/.exec(text);
  return m ? m[0] : null;
}

function* stepsOf(steps: readonly FlowStep[] | undefined): Generator<FlowStep> {
  for (const s of steps ?? []) {
    if (!isRecord(s)) continue;
    yield s as FlowStep;
    for (const g of stepChildLists(s)) yield* stepsOf(g.steps);
  }
}

const charLike = (dt: string): boolean => /^(VARCHAR|CHAR|NVARCHAR|NCHAR)$/i.test(dt);
const decimalLike = (dt: string): boolean => /^(DECIMAL|NUMERIC)$/i.test(dt);
/** 連番の主キー (SERIAL = INTEGER、BIGSERIAL = BIGINT) を参照する列の型と比べるための、もとの型 */
const baseType = (dt: string | undefined): string => String(dt ?? "").toUpperCase();

/** 大文字・小文字まで同じ名前が 2 つ以上あるか (false なら、大文字・小文字だけが違う) */
const sameCase = (names: ReadonlyArray<string | undefined>): boolean => new Set(names).size < names.length;

function duplicates<T>(items: readonly T[], keyOf: (x: T) => string | undefined): Array<[string, T[]]> {
  const by = new Map<string, T[]>();
  for (const x of items) { const k = keyOf(x)?.trim(); if (k) by.set(k, [...(by.get(k) ?? []), x]); }
  return [...by].filter(([, v]) => v.length > 1);
}

function tableIssues(t: DocTable, tableById: Map<string, DocTable>, out: DocIssue[], database?: string): void {
  const sec = `テーブル ${t.name ?? t.id}`;
  const ref = { kind: "table" as const, id: t.id };
  // 位置: 列の指摘は列の ID と欄 (要確認の「直す」で列を選ぶ。#1767)
  const push = (severity: DocIssue["severity"], message: string, location?: DocIssue["location"]): void => { out.push({ severity, section: sec, message, ref, ...(location ? { location } : {}) }); };
  const colLoc = (c: { id?: string }, field: string): DocIssue["location"] => (c.id ? { field, ids: { columnId: c.id } } : { field });
  const cols = t.columns ?? [];
  const colOf = (tbl: DocTable, id: string) => (tbl.columns ?? []).find((c) => c.id === id || c.physicalName === id);
  const label = (tbl: DocTable, id: string): string => colOf(tbl, id)?.physicalName ?? id;

  for (const c of cols) {
    if (!decimalLike(String(c.dataType ?? ""))) continue;
    const dt = String(c.dataType).toUpperCase();
    // null も「書いていない」として扱う (DDL は ?? で既定にする)
    if (c.length == null) push("warning", `カラム「${c.physicalName}」の ${dt} に桁数がありません。DDL では DECIMAL(10, 2) になり、小数 3 桁以上の値 (率など) は丸まります。length (全体の桁数) と scale (小数の桁数) を書いてください`, colLoc(c, "length"));
    else if (c.scale == null) push("warning", `カラム「${c.physicalName}」の ${dt} に小数の桁数 (scale) がありません。DDL では DECIMAL(${c.length}, 2) になり、小数 3 桁以上の値 (率など) は丸まります。scale を書いてください (整数なら 0)`, colLoc(c, "scale"));
  }
  for (const [name, same] of duplicates(cols, (c) => c.physicalName?.toLowerCase())) push("warning", `カラムの物理名「${name}」が ${same.length} 回使われています (${sameCase(same.map((c) => c.physicalName)) ? "CREATE TABLE が失敗します" : "大文字・小文字だけが違います。DB によっては同じ名前として扱われ、CREATE TABLE が失敗します"})`, colLoc(same[same.length - 1], "physicalName"));

  // 排他制約 (#1846): 列が無い・演算子が正しくない・要素が無い・この DB では表せない
  for (const [ci, c] of (t.constraints ?? []).entries()) {
    if (c.kind !== "exclusion") continue;
    const name = c.physicalName ?? c.id ?? `${ci + 1} 件目`;
    const loc = (field: string): DocIssue["location"] => ({ field, path: `/constraints/${ci}/${field}`, ...(c.id ? { ids: { constraintId: c.id } } : {}) });
    const els = Array.isArray(c.elements) ? c.elements : [];
    if (!els.length) push("error", `排他制約「${name}」に、比べる要素 (列か式と演算子) がありません`, loc("elements"));
    els.forEach((e, ei) => {
      const where = `排他制約「${name}」の ${ei + 1} つ目の要素`;
      const expr = typeof e.expression === "string" ? e.expression : e.expression === undefined ? undefined : String(e.expression);
      if (e.columnId && expr) push("error", `${where}に、列と式の両方が書いてあります。どちらか 1 つにしてください`, loc(`elements/${ei}`));
      else if (!e.columnId && !expr?.trim()) push("error", `${where}に、列も式もありません`, loc(`elements/${ei}`));
      else if (e.columnId && !colOf(t, e.columnId)) push("error", `${where}の列「${e.columnId}」が、このテーブルにありません`, loc(`elements/${ei}/columnId`));
      if (!e.operator || !EXCLUSION_OPERATORS.includes(e.operator)) push("error", `${where}の演算子「${e.operator ?? ""}」は使えません (使えるのは ${EXCLUSION_OPERATORS.join(" ")})`, loc(`elements/${ei}/operator`));
    });
    if (c.method !== undefined && !EXCLUSION_METHODS.includes(c.method)) push("error", `排他制約「${name}」の索引の種類「${c.method}」は使えません (gist か spgist)`, loc("method"));
    if (database && !exclusionSupported(database)) push("warning", `排他制約「${name}」は、この DB (${database}) では表せません。DDL には出さないので、アプリの処理で守るか、PostgreSQL にしてください`, loc("kind"));
  }

  // 外部キーの型
  for (const c of t.constraints ?? []) {
    if (c.kind !== "foreignKey" || !c.referencedTableId) continue;
    const rt = tableById.get(c.referencedTableId);
    if (!rt) continue; // 参照先がないことは、integrity.ts が指摘する
    const own = c.columnIds ?? [];
    const refs = c.referencedColumnIds ?? [];
    if (own.length !== refs.length) { if (own.length && refs.length) push("warning", `外部キー (→ ${rt.name ?? rt.id}) の列の数が、参照先と合っていません (${own.length} 列 → ${refs.length} 列)`); continue; }
    own.forEach((cid, i) => {
      const a = colOf(t, cid); const b = colOf(rt, refs[i]);
      if (!a || !b || !a.dataType || !b.dataType) return;
      const ta = baseType(a.dataType); const tb = baseType(b.dataType);
      if (ta !== tb) push("warning", `外部キーの列「${a.physicalName}」(${ta}) と、参照先「${rt.physicalName ?? rt.id}.${b.physicalName}」(${tb}) の型が違います`);
      else if ((charLike(ta) || decimalLike(ta)) && a.length !== undefined && b.length !== undefined && (a.length !== b.length || (decimalLike(ta) && (a.scale ?? 2) !== (b.scale ?? 2)))) {
        const size = (x: typeof a): string => `${ta}(${x.length}${decimalLike(ta) ? `, ${x.scale ?? 2}` : ""})`;
        push("warning", `外部キーの列「${a.physicalName}」${size(a)} と、参照先「${rt.physicalName ?? rt.id}.${b.physicalName}」${size(b)} の長さが違います`);
      }
    });
  }

  // 索引の重複・冗長。列の並びだけでなく、並び順 (desc)・方式 (method)・部分索引 (where) まで同じものだけを「同じ」とする
  type RawIndex = { physicalName?: string; unique?: boolean; method?: string; where?: string; columns?: Array<{ columnId: string; order?: string }> };
  const idx = ((t.indexes ?? []) as RawIndex[]).map((x, i) => {
    const names = (x.columns ?? []).map((c) => label(t, c.columnId));
    const desc = (x.columns ?? []).map((c) => c.order === "desc");
    const method = (x.method ?? "btree").toLowerCase();
    const where = (x.where ?? "").trim();
    return {
      name: x.physicalName ?? `索引 ${i + 1}`, names, unique: !!x.unique, method, where,
      key: names.join(", "),
      // 並び順つきの列 (1 列だけの索引は、昇順でも降順でも同じに使える)
      ordered: names.length === 1 ? names : names.map((n, k) => `${n}${desc[k] ? " desc" : ""}`),
      // 主キー・一意制約が作る索引と同じ形 (全部の行・B-tree・昇順) か
      plain: where === "" && method === "btree" && (names.length === 1 || !desc.some(Boolean)),
    };
  }).filter((x) => x.names.length);
  const pkCols = (() => {
    const pk = (t.constraints ?? []).find((c) => c.kind === "primaryKey");
    return pk?.columnIds?.length ? pk.columnIds.map((id) => label(t, id)) : cols.filter((c) => c.primaryKey).map((c) => c.physicalName);
  })();
  const uniques = (t.constraints ?? []).filter((c) => c.kind === "unique" && c.columnIds?.length).map((c) => (c.columnIds ?? []).map((id) => label(t, id)));
  /** 制約が作る索引 (主キー・一意制約) */
  const implied: Array<{ what: string; names: string[] }> = [...(pkCols.length ? [{ what: "主キー", names: pkCols }] : []), ...uniques.map((names) => ({ what: "一意制約", names }))];
  const sameShape = (a: typeof idx[number], b: typeof idx[number]): boolean => a.ordered.join(", ") === b.ordered.join(", ") && a.method === b.method && a.where === b.where;
  const redundant = new Set<number>();
  idx.forEach((a, i) => {
    // まったく同じ索引 (一意かどうかも同じ)
    const twin = idx.findIndex((b, j) => j < i && sameShape(a, b) && a.unique === b.unique);
    if (twin >= 0) { push("warning", `索引「${a.name}」は、索引「${idx[twin].name}」と同じです (${a.ordered.join(", ")})。どちらかを消してください`); redundant.add(i); return; }
    if (a.unique) return; // 一意の索引は、制約の役目があるので、ここから先 (代用できる) は見ない
    // 同じ形の一意の索引があれば、一意でない方は要らない
    const uq = idx.find((b, j) => j !== i && b.unique && sameShape(a, b));
    if (uq) { push("info", `索引「${a.name}」は、一意の索引「${uq.name}」と同じ列の並びです (${a.key})。一意の索引で代用できるので、要りません`); redundant.add(i); return; }
    if (!a.plain) return; // 部分索引・B-tree 以外・降順を含む複数列の索引は、ほかの索引で代用できるとは限らない
    const same = implied.find((c) => c.names.join(", ") === a.key);
    if (same) { push("info", `索引「${a.name}」は、${same.what}と同じ列の並びです (${a.key})。${same.what}には索引が付くので、要りません`); redundant.add(i); }
  });
  // ほかの索引 (または主キー・一意制約) の先頭の並びと同じ、一意でない索引は、長い方で代用できる。代用先は、要らないと指摘していないものから選ぶ
  idx.forEach((a, i) => {
    if (redundant.has(i) || a.unique || !a.plain) return;
    const isPrefix = (longer: readonly string[]): boolean => longer.length > a.names.length && a.names.every((c, k) => longer[k] === c);
    const byConstraint = implied.find((c) => isPrefix(c.names));
    if (byConstraint) { push("info", `索引「${a.name}」(${a.key}) は、${byConstraint.what} (${byConstraint.names.join(", ")}) の先頭の並びと同じです。${byConstraint.what}の索引で代用できます`); return; }
    const longer = idx.find((b, j) => j !== i && !redundant.has(j) && b.plain && isPrefix(b.names));
    if (longer) push("info", `索引「${a.name}」(${a.key}) は、索引「${longer.name}」(${longer.key}) の先頭の並びと同じです。長い方で代用できます`);
  });
}

/**
 * 設定のキーから、式の `@setting.<名前>` の名前を作る (#1648。決まりは 1 つ)。
 * キーを `.` で区切り、最初の部分はそのまま、2 つ目からは先頭の 1 字だけを大文字にしてつなぐ (残りの字はそのまま)。
 * 例: `retry.max` → `retryMax` / `agent.propose.perCard` → `agentProposePerCard` / `usage.stop.fiveHourPct` → `usageStopFiveHourPct`
 */
export function settingExpressionName(key: string): string {
  return key.split(".").filter(Boolean).map((p, i) => (i === 0 ? p : p.charAt(0).toUpperCase() + p.slice(1))).join("");
}

/** 設定のテーブル (物理名か id が `setting` / `settings`) の目録 (seed-data の `key` 欄) から、式の名前 → キーの表を作る。目録がなければ null (突き合わせない) */
function settingCatalog(input: DesignDocInput): Map<string, string> | null {
  const tables = new Map(input.tables.map((t) => [t.id, t] as const));
  let found = false;
  const names = new Map<string, string>();
  for (const g of input.genericDefinitions ?? []) {
    if (g.kind !== "seed-data" || typeof g.tableId !== "string" || !Array.isArray(g.rows)) continue;
    const t = tables.get(g.tableId);
    if (!/^settings?$/i.test(t?.physicalName ?? g.tableId) && !/^settings?$/i.test(g.tableId)) continue;
    found = true;
    const keyCols = new Set(["key"]);
    for (const c of t?.columns ?? []) if (c.physicalName === "key" && c.id) keyCols.add(c.id);
    for (const r of g.rows as unknown[]) {
      if (!isRecord(r)) continue;
      const col = [...keyCols].find((c) => typeof r[c] === "string");
      if (col) names.set(settingExpressionName(r[col] as string), r[col] as string);
    }
  }
  return found ? names : null;
}

/** JSON の中の、文字列の値をすべて集める */
function* stringsOf(node: unknown): Generator<string> {
  if (typeof node === "string") yield node;
  else if (Array.isArray(node)) for (const n of node) yield* stringsOf(n);
  else if (isRecord(node)) for (const v of Object.values(node)) yield* stringsOf(v);
}

/** custom の condition (真なら違反) が、1 つの欄の長さ・範囲だけの比較なら、代わりに書ける rules の種類を返す (#1647) */
export function ruleForCustomCondition(condition: string): { field: string; type: "maxLength" | "minLength" | "range" } | null {
  // 「値があって、かつ」の前置きは、rules では要らない (省略は inputs の required が扱う)
  const guard = /^@inputs\.(\w+)\s*!==?\s*null\s*&&\s*/.exec(condition.trim());
  const body = condition.trim().slice(guard?.[0].length ?? 0);
  const m = /^@inputs\.(\w+)(\.length)?\s*(<=|>=|<|>)\s*-?\d+(?:\.\d+)?$/.exec(body);
  if (!m) return null;
  const [, field, length, op] = m;
  // 前置きがほかの欄なら、その条件は rules にすると失われる
  if (guard && guard[1] !== field) return null;
  if (!length) return { field, type: "range" };
  return { field, type: op.startsWith(">") ? "maxLength" : "minLength" };
}

/** 検証の工程が、DTO と画面の確かめに生成できる形で書かれているか (#1647) */
/** 返す文は工程の位置 (`アクション a の工程 s: `) を付けない残りの部分。付けるのは呼び出し側 (人向けと機械向けで書き分けるため) */
function validationIssues(x: Record<string, unknown>): Array<{ severity: DocIssue["severity"]; message: string }> {
  const rules = (Array.isArray(x.rules) ? x.rules : []).filter(isRecord);
  if (!rules.length) {
    return [{ severity: "warning", message: `入力の検証が文章だけです (rules がありません)。DTO と画面の確かめを生成できません。rules の required / regex / minLength / maxLength / range / enum で書き、それで表せないものは custom の condition に式 (真なら違反) を書いてください` }];
  }
  const out: Array<{ severity: DocIssue["severity"]; message: string }> = [];
  const has = (...keys: string[]) => (r: Record<string, unknown>): boolean => keys.some((k) => r[k] !== undefined && r[k] !== "");
  const needs: Record<string, [(r: Record<string, unknown>) => boolean, string]> = {
    regex: [has("pattern", "patternRef"), "pattern か patternRef"],
    minLength: [has("length", "lengthRef"), "length か lengthRef"],
    maxLength: [has("length", "lengthRef"), "length か lengthRef"],
    range: [has("min", "max", "minRef", "maxRef"), "min / max (か minRef / maxRef)"],
    enum: [(r) => Array.isArray(r.values) && r.values.length > 0, "values"],
    custom: [has("condition"), "condition (式。真なら違反)"],
  };
  for (const r of rules) {
    const need = needs[String(r.type)];
    if (need && !need[0](r)) out.push({ severity: "warning", message: `欄「${String(r.field)}」の ${String(r.type)} の rules に ${need[1]} がありません。確かめを生成できません` });
    else if (r.type === "custom") {
      const alt = ruleForCustomCondition(String(r.condition));
      if (alt) out.push({ severity: "info", message: `欄「${String(r.field)}」の custom の式は、rules の ${alt.type} (欄「${alt.field}」) で書けます。rules で書くと、DTO と画面の確かめに生成されます` });
    }
  }
  return out;
}

function checkDesignLintRaw(input: DesignDocInput): DocIssue[] {
  const out: DocIssue[] = [];
  const tableById = new Map(input.tables.map((t) => [t.id, t] as const));

  for (const t of input.tables) tableIssues(t, tableById, out, input.database);

  // ── 名前の重複 (同じ種類の中で) ──
  const nameDup = <T>(items: readonly T[], label: string, nameOf: (x: T) => string | undefined, idOf: (x: T) => string, kind: "screen" | "table" | "processFlow"): void => {
    for (const [name, same] of duplicates(items, nameOf)) {
      out.push({ severity: "warning", section: `${label} ${name}`, message: `${label}の名前「${name}」が ${same.length} 件にあります (${same.map(idOf).join("、")})。一覧・設計書で見分けられないので、名前を変えてください`, ref: { kind, id: idOf(same[0]) } });
    }
  };
  nameDup(input.screens, "画面", (s) => s.name, (s) => s.id, "screen");
  nameDup(input.flows, "処理フロー", (f) => f.meta.name, (f) => f.meta.id, "processFlow");
  nameDup(input.tables, "テーブル", (t) => t.name, (t) => t.id, "table");
  for (const [name, same] of duplicates(input.tables, (t) => t.physicalName?.toLowerCase())) {
    out.push({ severity: "warning", section: `テーブル ${same[0].name ?? same[0].id}`, message: `テーブルの物理名「${name}」が ${same.length} 件にあります (${same.map((t) => t.id).join("、")})。${sameCase(same.map((t) => t.physicalName)) ? "CREATE TABLE が失敗します" : "大文字・小文字だけが違います。DB によっては同じ名前として扱われ、CREATE TABLE が失敗します"}`, ref: { kind: "table", id: same[0].id } });
  }

  // ── 画面の遷移の ID の重なり (#1827)。2 つの枝が同じ組の遷移を足して取り込むと、同じ ID が 2 本になる (画面フローで線の付け所・選択が、どちらの線か決められない) ──
  for (const [id, same] of duplicates(input.transitions ?? [], (t) => t.id)) {
    const screenName = (sid: string) => input.screens.find((s) => s.id === sid)?.name ?? sid;
    const pairs = same.map((t) => `${screenName(t.sourceScreenId)} → ${screenName(t.targetScreenId)}`).join("、");
    out.push({ severity: "warning", section: "画面フロー", message: `画面の遷移の ID「${id}」が ${same.length} 本にあります (${pairs})。git の取り込みで同じ遷移が 2 本になったときに起きます。同じ遷移なら 1 本を消し、別の遷移なら片方を消して足し直してください (足し直すと別の ID になります)`, ref: { kind: "screen", id: same[0].sourceScreenId } });
  }

  // ── 仮の ID (作成の窓が入れたもの) が残っている (info)。ファイル名・URL・参照に使われるので、意味のある ID へ変えるよう案内する (#1763) ──
  for (const s of input.screens) if (isTemporaryId(s.id)) out.push({ severity: "info", section: `画面 ${s.name ?? s.id}`, message: temporaryIdMessage(s.id), ref: { kind: "screen", id: s.id } });
  for (const t of input.tables) {
    const tempId = isTemporaryId(t.id), tempPhysical = isTemporaryPhysicalName(t.physicalName);
    if (!tempId && !tempPhysical) continue;
    const what = [tempId ? `仮の ID「${t.id}」` : "", tempPhysical ? `仮の物理名「${t.physicalName}」` : ""].filter(Boolean).join("と");
    const fix = [tempPhysical ? "物理名 (DB のテーブル名になります) はテーブル編集の物理名の欄で" : "", tempId ? "ID は「ID 変更」で" : ""].filter(Boolean).join("、");
    out.push({ severity: "info", section: `テーブル ${t.name ?? t.id}`, message: `${what}が残っています。${fix}、意味のある英語の名前に変えてください`, ref: { kind: "table", id: t.id } });
  }
  for (const f of input.flows) if (isTemporaryId(f.meta.id)) out.push({ severity: "info", section: `処理フロー ${f.meta.name ?? f.meta.id}`, message: temporaryIdMessage(f.meta.id), ref: { kind: "processFlow", id: f.meta.id } });
  for (const b of input.businessFlows ?? []) if (isTemporaryId(b.id)) out.push({ severity: "info", section: `業務フロー ${b.name ?? b.id}`, message: temporaryIdMessage(b.id), ref: { kind: "businessFlow", id: b.id } });
  for (const r of input.reports ?? []) if (isTemporaryId(r.id)) out.push({ severity: "info", section: `帳票 ${r.name ?? r.id}`, message: temporaryIdMessage(r.id), ref: { kind: "report", id: r.id } });
  for (const v of input.viewDefinitions ?? []) if (isTemporaryId(v.id)) out.push({ severity: "info", section: `ビュー定義 ${v.name ?? v.id}`, message: temporaryIdMessage(v.id) });

  // ── 画面項目の ID の重複 ──
  for (const s of input.screens) {
    for (const [id, same] of duplicates(s.items ?? [], (it) => it.id)) {
      const names = same.map((it) => itemPart(it, (s.items ?? []).indexOf(it)).human).join("・");
      out.push(withText({ severity: "warning" as const, section: `画面 ${s.name ?? s.id}`, ref: { kind: "screen" as const, id: s.id } }, issueText`${both(`画面項目の ID「${id}」が ${same.length} 回使われています (ID は画面の中で一意にしてください。処理フロー・レイアウトからの参照が、どの項目か決められません)`, `同じ ID の項目が ${same.length} つあります (${names})。項目の ID は画面の中で 1 つずつ違うものにしてください (処理フロー・レイアウトから、どの項目か決められません)`, { ids: { itemId: id }, field: "id" })}`));
    }
  }

  // ── 処理フロー ──
  for (const f of input.flows) {
    const sec = `処理フロー ${f.meta.name ?? f.meta.id}`;
    const ref = { kind: "processFlow" as const, id: f.meta.id };
    const place = new FlowPlace(f.actions ?? []);
    // 工程の指摘: 機械向けは `アクション a の工程 s: …`、人向けは `処理「名前」の工程 3「説明」: …` (残りの文の欄の道の括弧は外す)
    const stepIssue = (severity: DocIssue["severity"], at: IssuePart, rest: string, field?: string): void => {
      out.push(withText({ severity, section: sec, ref }, issueText`${at}: ${both(rest, stripFieldPaths(rest))}`, field ? { field } : undefined));
    };
    for (const a of f.actions ?? []) {
      for (const s of stepsOf(a.steps as FlowStep[] | undefined)) {
        const x = s as Record<string, unknown>;
        const at = place.step(a, x);
        if (x.kind === "validation") for (const i of validationIssues(x)) stepIssue(i.severity, at, i.message, "rules");
        if ((x.kind === "aiCall" || x.kind === "aiAgent") && typeof x.modelRef === "string") {
          const ep = modelEndpointOf(f, input.projectCatalogs, x.modelRef);
          if (ep?.provider === "anthropic") {
            const own = isRecord(x.parameters) ? x.parameters : {};
            const defs = isRecord(ep.defaults) ? ep.defaults : {};
            const inStep = CLAUDE_UNSENT_PARAMS.filter((k) => own[k] !== undefined);
            const inCatalog = CLAUDE_UNSENT_PARAMS.filter((k) => own[k] === undefined && defs[k] !== undefined);
            if (inStep.length + inCatalog.length > 0) {
              const where = [...inStep.map((k) => `parameters.${k}`), ...inCatalog.map((k) => `modelEndpoints.${x.modelRef}.defaults.${k}`)].join("・");
              const fix = inStep.length > 0
                ? `工程の欄を消してください${inCatalog.length > 0 ? ` (目録の modelEndpoints.${x.modelRef}.defaults からも消す)` : ""} (parameters)`
                : `目録 (modelEndpoints.${x.modelRef}.defaults) から消してください`;
              const machine = `Claude に送られない推論パラメータ (${where}) があります。いまの Claude は temperature / topP / topK を受けないので、作るコードは送りません。考える量は effort (low〜max)、答えの長さは maxTokens で決め、${fix}`;
              // 人向けの文には欄の道を出さない (#1785)
              const whereHuman = [...inStep.map((k) => `工程の「呼び出しの設定」の ${k}`), ...inCatalog.map((k) => `モデルの目録「${x.modelRef}」の既定の ${k}`)].join("・");
              const fixHuman = inStep.length > 0
                ? `工程の「呼び出しの設定」から消してください${inCatalog.length > 0 ? ` (モデルの目録「${x.modelRef}」の既定からも消す)` : ""}`
                : `モデルの目録「${x.modelRef}」の既定から消してください`;
              const human = `Claude に送られない推論パラメータ (${whereHuman}) があります。いまの Claude は temperature / topP / topK を受けないので、作るコードは送りません。考える量は effort (low〜max)、答えの長さは maxTokens で決め、${fixHuman}`;
              out.push(withText({ severity: "warning", section: sec, ref }, issueText`${at}: ${both(machine, human)}`, inStep.length > 0 ? { field: "parameters" } : undefined));
            }
          }
        }
        const sqlText = textOf(x.sql);
        if (sqlText !== undefined) {
          const hit = jsInSql(sqlText);
          if (hit) stepIssue("warning", at, `SQL の中に JavaScript の式 (${hit.trim()}) があります。SQL には埋め込めません。計算の工程 (compute) で値を作り、その変数を SQL に渡してください (sql)`, "sql");
        }
        // 入れ子の工程 (道の中・検証の ok / ng・失敗時の副作用 など) は、stepsOf が別に歩く。ここでは工程自身の欄だけを歩く
        const children = new Set<unknown>(stepChildLists(s).flatMap((g) => g.steps as unknown[]));
        const visit = (node: unknown, key: string, path: string, isExpr: boolean): void => {
          if (typeof node === "string") {
            if (!isExpr) return;
            for (const fn of unknownExpressionFunctions(node)) {
              const sqlFn = SQL_FUNCTIONS.has(fn.toUpperCase());
              stepIssue("warning", at, `式に、式の言語にない関数「${fn}(」があります (${path})。${sqlFn ? `SQL の関数は、DB アクセスの SQL の中だけで使えます。${DEFAULT_VALUE_FUNCTIONS.has(fn.toUpperCase()) ? "式では、値が無いときの既定値は (@a != null ? @a : 既定値) と、括弧で囲んで書きます" : "SQL の側で計算してください"}` : "使えるのは Math.floor などの Math の一部・duration・一覧の関数 (.map など)・@fn.<名前> (関数のカタログ) です"}`, path);
            }
            // 式の仕様 §5 の、書けない書き方 (同じ欄で同じ種類は 1 件。=== と !== は同じ案内なので、まとめる)
            const seen = new Set<string>();
            for (const kind of forbiddenExpressionSyntax(node)) {
              const fix = FORBIDDEN_SYNTAX_FIXES[kind];
              if (seen.has(fix)) continue;
              seen.add(fix);
              stepIssue("warning", at, `式に、式の言語で書けない書き方「${kind === "!==" ? "===" : kind}」があります (${path})。${fix}。仕様: docs/spec/process-flow-expression-language.md §5`, path);
            }
            return;
          }
          if (children.has(node)) return;
          if (Array.isArray(node)) { node.forEach((n, i) => visit(n, key, `${path}[${i}]`, isExpr)); return; }
          if (!isRecord(node)) return;
          for (const [k, v] of Object.entries(node)) {
            if (k === "sql" || NOT_EXPRESSION_PARENTS.has(k)) continue;
            const p = path ? `${path}.${k}` : k;
            // 引数の対応 (argumentMapping) は、値がどれも式。それ以外は、欄の名前で決める (文字列のときだけ)
            if (EXPRESSION_MAP_KEYS.has(k) && isRecord(v)) { for (const [name, expr] of Object.entries(v)) visit(expr, name, `${p}.${name}`, typeof expr === "string"); continue; }
            // 行の配列で書かれた式 (compute.expression など) は、つないだ 1 つの文字列として見る (#1686)
            const lines = Array.isArray(v) && MULTILINE_TEXT_KEYS.has(k) ? textOf(v) : undefined;
            if (lines !== undefined) { visit(lines, k, p, EXPRESSION_KEYS.has(k)); continue; }
            visit(v, k, p, typeof v === "string" && EXPRESSION_KEYS.has(k));
          }
        };
        visit(x, "", "", false);
      }

      // どの工程からも読まれていない入力 (入力ごとに 1 件。抑制を入力ごとにできる)
      const inputs = (a.inputs ?? []).filter((i) => isRecord(i) && typeof i.name === "string" && i.name);
      if (inputs.length && (a.steps ?? []).length) {
        const text = JSON.stringify({ steps: a.steps, responses: a.responses, outputs: a.outputs }) ?? "";
        // 入力をまるごと渡す書き方 (`@inputs` だけ) があるときは、どの入力を読んでいるか分からないので見ない
        if (!/@inputs?(?![.\w[])/.test(text)) {
          for (const i of inputs) {
            const n = i.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            // 読み方: @名前 / @inputs.名前 / @inputs['名前'] / 検証の rules[].field (`@` なしで入力の名前を書く。`inputs.名前`・`名前.子`・`名前[0]` も)
            const read = new RegExp(`@(?:inputs?\\.)?${n}(?![\\w])|@inputs?\\[\\\\?['"]${n}\\\\?['"]\\]|"field":"(?:inputs?\\.)?${n}(?:[.\\[][^"]*)?"`).test(text);
            if (!read) out.push(withText({ severity: "info" as const, section: sec, ref }, issueText`${place.action(a)}${machineOnly(" ")}の入力「${i.name}」は、どの工程からも読まれていません。要らなければ消し、使うなら工程で @inputs.${i.name} として読んでください`, { field: "inputs" }));
          }
        }
      }
    }
  }

  // ── 設定の参照 (@setting.<名前>) ──
  const catalog = settingCatalog(input);
  if (catalog) {
    const keys = [...catalog.values()];
    const squash = (x: string): string => x.toLowerCase().replace(/[^a-z0-9]/g, "");
    for (const f of input.flows) {
      const used = new Set<string>();
      for (const str of stringsOf(f)) for (const m of str.matchAll(/@setting\??\.([A-Za-z_]\w*)/g)) used.add(m[1]);
      for (const name of used) {
        if (catalog.has(name)) continue;
        const near = keys.find((k) => squash(k).endsWith(squash(name)) || squash(name).endsWith(squash(k)));
        out.push({ severity: "warning", section: `処理フロー ${f.meta.name ?? f.meta.id}`, message: `式の「@setting.${name}」は、設定の目録 (seed-data のキー) から作れません。名前は、キーの . のあとの先頭を大文字にしてつなぎます (agent.propose.perCard → @setting.agentProposePerCard)。${near ? `近いキー: 「${near}」→ @setting.${settingExpressionName(near)}` : "キーを目録に足すか、式の名前を直してください"}`, ref: { kind: "processFlow", id: f.meta.id } });
      }
    }
    // 状態遷移の条件の式 (#1646) も、同じ目録に照らす
    for (const g of input.genericDefinitions ?? []) {
      if (g.kind !== "state-machine" || !Array.isArray(g.transitions)) continue;
      const used = new Set<string>();
      // 式を読んで数える (文字のリテラルの中の「@setting.x」は数えない。#1677)
      for (const t of g.transitions as unknown[]) {
        if (!isRecord(t) || typeof t.guardExpression !== "string") continue;
        const a = analyzeGuardExpression(t.guardExpression);
        if (a.ok) for (const n of a.settings) used.add(n);
      }
      for (const name of used) {
        if (catalog.has(name)) continue;
        const near = keys.find((k) => squash(k).endsWith(squash(name)) || squash(name).endsWith(squash(k)));
        out.push({ severity: "warning", section: `状態遷移 ${g.name}`, message: `条件の式の「@setting.${name}」は、設定の目録 (seed-data のキー) から作れません。${near ? `近いキー: 「${near}」→ @setting.${settingExpressionName(near)}` : "キーを目録に足すか、式の名前を直してください"}` });
      }
    }
  }

  // ── 関数の目録 (@fn.*) の食い違い (#1648) ──
  functionCatalogIssues(input, out);
  return out;
}

/**
 * 同じ名前の関数の signature が目録ごとに違わないか。実装は 1 つ (生成の fn.ts) なので、
 * プロジェクト共通の目録と処理フローの目録で違えばエラー (どちらかを黙って使わない)、処理フローどうしで違えば警告
 */
function functionCatalogIssues(input: DesignDocInput, out: DocIssue[]): void {
  type Entry = { signature: string; norm: string };
  const read = (catalog: unknown): Map<string, Entry> => {
    const m = new Map<string, Entry>();
    if (!isRecord(catalog)) return m;
    for (const [name, e] of Object.entries(catalog)) {
      if (!isRecord(e) || typeof e.signature !== "string") continue;
      m.set(name, { signature: e.signature, norm: normalizeSignature(e.signature, typeof e.returnType === "string" ? e.returnType : undefined) });
    }
    return m;
  };
  const common = read(input.projectCatalogs?.functions);
  const firstInFlows = new Map<string, Entry & { flow: string }>();
  const warned = new Set<string>();
  // 生成 (runtimeContextGen) と同じく、処理フローを id の順に見る (先の処理フローの signature を生成が使う)
  const flows = [...input.flows].sort((a, b) => String(a.meta?.id ?? "").localeCompare(String(b.meta?.id ?? "")));
  for (const f of flows) {
    const flowName = f.meta.name ?? f.meta.id;
    const own = read((f as unknown as { context?: { catalogs?: { functions?: unknown } } }).context?.catalogs?.functions);
    for (const [name, e] of own) {
      const c = common.get(name);
      if (c && c.norm !== e.norm) {
        { const machine = `関数の目録の「${name}」の signature (${e.signature}) が、プロジェクト共通の目録 (${c.signature}) と違います。同じ名前の関数の実装は 1 つなので、どちらかにそろえてください (違う関数なら名前を変える)`; out.push({ severity: "error", section: `処理フロー ${flowName}`, message: machine.replace("プロジェクト共通の目録", "ワークスペース共通の目録"), detail: machine, ref: { kind: "processFlow", id: f.meta.id } }); }
        continue;
      }
      if (c) continue;
      const first = firstInFlows.get(name);
      if (!first) { firstInFlows.set(name, { ...e, flow: flowName }); continue; }
      if (first.norm !== e.norm && !warned.has(name)) {
        warned.add(name);
        out.push({ severity: "warning", section: `処理フロー ${flowName}`, message: `関数の目録の「${name}」の signature (${e.signature}) が、処理フロー「${first.flow}」(${first.signature}) と違います。同じ名前の関数の実装は 1 つなので、そろえてください。生成 (export:runtime-context) は、id の順で先の処理フロー「${first.flow}」の signature (${first.signature}) を使います (いまは警告。既存の設計がそろったら、エラーに上げる予定: 式の仕様 §4.6)`, ref: { kind: "processFlow", id: f.meta.id } });
      }
    }
  }
}

/** 指摘に検査の種類を付けて返す (#1805。種類の決まらない指摘は、試験の中で止まる) */
export function checkDesignLint(input: DesignDocInput): DocIssue[] {
  return checkDesignLintRaw(input).map((x) => attachIssueKind(x));
}
