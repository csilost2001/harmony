/**
 * 設計の書き間違いの検査 (要確認)。参照の切れ (integrity.ts) ではなく、そのまま実装・DDL にすると動かない・意図と違う結果になる書き方を見つける。
 *
 * テーブル
 * - 桁数のない DECIMAL / NUMERIC (DDL では `DECIMAL(10, 2)` になり、率のような小数 3 桁以上の値が丸まる。#1598)
 * - 外部キーの列と、参照先の列の型・長さの食い違い
 * - 同じ列の並びの索引が 2 つある / 主キー・一意制約と同じ列の索引 / ほかの索引の先頭と同じ並びの索引
 * - 同じテーブルの中の、カラムの物理名の重複
 * 名前
 * - 画面・処理フロー・テーブルの表示名の重複 (同じ種類の中で)、テーブルの物理名の重複
 * - 同じ画面の中の、画面項目の ID の重複
 * 処理フロー
 * - 式の欄に、式の言語にない関数を書いている (SQL の `COALESCE(...)` など。#1598)
 * - DB アクセスの SQL の中に、JavaScript の式 (`=>`・`.map(` など) を書いている (#1598)
 * - アクションの入力のうち、どの工程からも読まれていないもの (info)
 *
 * 純粋関数で、書き込まない。仕様: docs/spec/design-check.md
 */
import type { DesignDocInput, DocIssue, DocTable } from "../designDocument.js";
import type { FlowStep } from "../flowStructure.js";
import { stepChildLists } from "../flowWords.js";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 式の欄 (docs/spec/process-flow-expression-language.md §6)。`validation.conditions` は人向けの自由記述なので見ない */
const EXPRESSION_KEYS = new Set(["expression", "condition", "runIf", "bodyExpression", "ngBodyExpression", "countExpression", "conditionExpression", "collectionSource", "deadlineExpression", "payload"]);
/** 式の言語にある、前に何も付かない関数 (§4)。`Math.floor(` や `@fn.x(`・`.map(` は前に `.` があるので、もともと対象外 */
const EXPRESSION_FUNCTIONS = new Set(["duration"]);
/** よく書き間違える SQL の関数 (案内の文を変える) */
const SQL_FUNCTIONS = new Set(["COALESCE", "NULLIF", "IFNULL", "NVL", "ISNULL", "CONCAT", "SUBSTRING", "SUBSTR", "UPPER", "LOWER", "TRIM", "LENGTH", "CAST", "COUNT", "SUM", "AVG", "MIN", "MAX", "NOW", "CURRENT_DATE", "CURRENT_TIMESTAMP", "DATE_TRUNC", "EXTRACT", "TO_CHAR", "TO_DATE", "GREATEST", "LEAST", "ROUND", "FLOOR", "CEIL", "ABS", "EXISTS", "IN"]);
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

/** SQL の中の、JavaScript の式らしい書き方 (矢印の関数・一覧の関数の呼び出し)。見つけた最初のものを返す */
export function jsInSql(sql: string): string | null {
  // コメントと文字列の値を除く (`'a => b'` のような値は、SQL として正しい)
  const text = stripStrings(sql.replace(/--[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, ""));
  const m = /=>|\.(?:map|filter|find|some|every|reduce|includes|join|flatMap|forEach)\s*\(/.exec(text);
  return m ? m[0] : null;
}

function* stepsOf(steps: readonly FlowStep[] | undefined): Generator<FlowStep> {
  for (const s of steps ?? []) {
    if (!isRecord(s)) continue;
    yield s as FlowStep;
    for (const g of stepChildLists(s)) yield* stepsOf(g.steps);
  }
}

/** 入れ子の工程は別に歩くので、工程自身の欄だけを歩く */
const CHILD_KEYS = new Set(["subSteps", "steps", "onCommit", "onRollback", "onApproved", "onRejected", "onTimeout"]);

const charLike = (dt: string): boolean => /^(VARCHAR|CHAR|NVARCHAR|NCHAR)$/i.test(dt);
const decimalLike = (dt: string): boolean => /^(DECIMAL|NUMERIC)$/i.test(dt);
/** 連番の主キー (SERIAL = INTEGER、BIGSERIAL = BIGINT) を参照する列の型と比べるための、もとの型 */
const baseType = (dt: string | undefined): string => String(dt ?? "").toUpperCase();

function duplicates<T>(items: readonly T[], keyOf: (x: T) => string | undefined): Array<[string, T[]]> {
  const by = new Map<string, T[]>();
  for (const x of items) { const k = keyOf(x)?.trim(); if (k) by.set(k, [...(by.get(k) ?? []), x]); }
  return [...by].filter(([, v]) => v.length > 1);
}

function tableIssues(t: DocTable, tableById: Map<string, DocTable>, out: DocIssue[]): void {
  const sec = `テーブル ${t.name ?? t.id}`;
  const ref = { kind: "table" as const, id: t.id };
  const push = (severity: DocIssue["severity"], message: string): void => { out.push({ severity, section: sec, message, ref }); };
  const cols = t.columns ?? [];
  const colOf = (tbl: DocTable, id: string) => (tbl.columns ?? []).find((c) => c.id === id || c.physicalName === id);
  const label = (tbl: DocTable, id: string): string => colOf(tbl, id)?.physicalName ?? id;

  for (const c of cols) {
    if (decimalLike(String(c.dataType ?? "")) && c.length === undefined) {
      push("warning", `カラム「${c.physicalName}」の ${String(c.dataType).toUpperCase()} に桁数がありません。DDL では DECIMAL(10, 2) になり、小数 3 桁以上の値 (率など) は丸まります。length (全体の桁数) と scale (小数の桁数) を書いてください`);
    }
  }
  for (const [name, same] of duplicates(cols, (c) => c.physicalName?.toLowerCase())) push("warning", `カラムの物理名「${name}」が ${same.length} 回使われています (CREATE TABLE が失敗します)`);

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
      else if ((charLike(ta) || decimalLike(ta)) && a.length !== undefined && b.length !== undefined && (a.length !== b.length || (decimalLike(ta) && (a.scale ?? 0) !== (b.scale ?? 0)))) {
        const size = (x: typeof a): string => `${ta}(${x.length}${decimalLike(ta) ? `, ${x.scale ?? 0}` : ""})`;
        push("warning", `外部キーの列「${a.physicalName}」${size(a)} と、参照先「${rt.physicalName ?? rt.id}.${b.physicalName}」${size(b)} の長さが違います`);
      }
    });
  }

  // 索引の重複・冗長
  const seq = (ids: readonly string[]): string => ids.map((id) => label(t, id)).join(", ");
  const idx = (t.indexes ?? []).map((x, i) => ({ name: x.physicalName ?? `索引 ${i + 1}`, cols: (x.columns ?? []).map((c) => label(t, c.columnId)), unique: !!x.unique })).filter((x) => x.cols.length);
  const pkCols = (() => {
    const pk = (t.constraints ?? []).find((c) => c.kind === "primaryKey");
    return pk?.columnIds?.length ? pk.columnIds.map((id) => label(t, id)) : cols.filter((c) => c.primaryKey).map((c) => c.physicalName);
  })();
  const uniques = (t.constraints ?? []).filter((c) => c.kind === "unique" && c.columnIds?.length).map((c) => seq(c.columnIds ?? []));
  const reported = new Set<number>();
  idx.forEach((a, i) => {
    const key = a.cols.join(", ");
    for (let j = 0; j < i; j += 1) {
      if (idx[j].cols.join(", ") === key && !reported.has(i)) { push("warning", `索引「${a.name}」は、索引「${idx[j].name}」と同じ列の並びです (${key})。どちらかを消してください`); reported.add(i); }
    }
    if (reported.has(i)) return;
    if (pkCols.length && pkCols.join(", ") === key) { push("info", `索引「${a.name}」は、主キーと同じ列の並びです (${key})。主キーには索引が付くので、要りません`); return; }
    if (uniques.includes(key)) { push("info", `索引「${a.name}」は、一意制約と同じ列の並びです (${key})。一意制約には索引が付くので、要りません`); return; }
    // 一意でない索引が、ほかの索引の先頭の並びと同じなら、長い方で代用できる (一意の索引は、制約の役目があるので残す)
    if (!a.unique) {
      const longer = idx.find((b, j) => j !== i && b.cols.length > a.cols.length && a.cols.every((c, k) => b.cols[k] === c));
      if (longer) push("info", `索引「${a.name}」(${key}) は、索引「${longer.name}」(${longer.cols.join(", ")}) の先頭の並びと同じです。長い方で代用できます`);
    }
  });
}

export function checkDesignLint(input: DesignDocInput): DocIssue[] {
  const out: DocIssue[] = [];
  const tableById = new Map(input.tables.map((t) => [t.id, t] as const));

  for (const t of input.tables) tableIssues(t, tableById, out);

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
    out.push({ severity: "warning", section: `テーブル ${same[0].name ?? same[0].id}`, message: `テーブルの物理名「${name}」が ${same.length} 件にあります (${same.map((t) => t.id).join("、")})。CREATE TABLE が失敗します`, ref: { kind: "table", id: same[0].id } });
  }

  // ── 画面項目の ID の重複 ──
  for (const s of input.screens) {
    for (const [id, same] of duplicates(s.items ?? [], (it) => it.id)) {
      out.push({ severity: "warning", section: `画面 ${s.name ?? s.id}`, message: `画面項目の ID「${id}」が ${same.length} 回使われています (ID は画面の中で一意にしてください。処理フロー・レイアウトからの参照が、どの項目か決められません)`, ref: { kind: "screen", id: s.id } });
    }
  }

  // ── 処理フロー ──
  for (const f of input.flows) {
    const sec = `処理フロー ${f.meta.name ?? f.meta.id}`;
    const ref = { kind: "processFlow" as const, id: f.meta.id };
    for (const a of f.actions ?? []) {
      for (const s of stepsOf(a.steps as FlowStep[] | undefined)) {
        const x = s as Record<string, unknown>;
        const at = `アクション ${a.id ?? "?"} の工程 ${String(x.id ?? "?")}`;
        if (typeof x.sql === "string") {
          const hit = jsInSql(x.sql);
          if (hit) out.push({ severity: "warning", section: sec, message: `${at}: SQL の中に JavaScript の式 (${hit.trim()}) があります。SQL には埋め込めません。計算の工程 (compute) で値を作り、その変数を SQL に渡してください (sql)`, ref });
        }
        const visit = (node: unknown, key: string, path: string): void => {
          if (typeof node === "string") {
            if (!EXPRESSION_KEYS.has(key)) return;
            for (const fn of unknownExpressionFunctions(node)) {
              const sqlFn = SQL_FUNCTIONS.has(fn.toUpperCase());
              out.push({ severity: "warning", section: sec, message: `${at}: 式に、式の言語にない関数「${fn}(」があります (${path})。${sqlFn ? "SQL の関数は、DB アクセスの SQL の中だけで使えます。式では ?? や比較で書くか、SQL の側で計算してください" : "使えるのは Math.floor などの Math の一部・duration・一覧の関数 (.map など)・@fn.<名前> (関数のカタログ) です"}`, ref });
            }
            return;
          }
          if (Array.isArray(node)) { node.forEach((n, i) => visit(n, key, `${path}[${i}]`)); return; }
          if (!isRecord(node)) return;
          for (const [k, v] of Object.entries(node)) {
            if (CHILD_KEYS.has(k)) continue;
            // 分岐の道の中の工程は入れ子として歩く。道の条件 (condition) だけここで見る
            if (k === "branches" && Array.isArray(v)) { v.forEach((b, i) => { if (isRecord(b)) visit(b.condition, "condition", `${path ? `${path}.` : ""}branches[${i}].condition`); }); continue; }
            if (k === "elseBranch" || k === "sql") continue;
            visit(v, k, path ? `${path}.${k}` : k);
          }
        };
        visit(x, "", "");
      }

      // どの工程からも読まれていない入力
      const inputs = (a.inputs ?? []).filter((i) => isRecord(i) && typeof i.name === "string" && i.name);
      if (inputs.length && (a.steps ?? []).length) {
        const text = JSON.stringify({ steps: a.steps, responses: a.responses, outputs: a.outputs }) ?? "";
        // 入力をまるごと渡す書き方 (`@inputs` だけ) があるときは、どの入力を読んでいるか分からないので見ない
        if (!/@inputs(?![.\w[])/.test(text)) {
          const unused = inputs.filter((i) => !new RegExp(`@(?:inputs\\.|input\\.)?${i.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w])`).test(text)).map((i) => i.name);
          if (unused.length) out.push({ severity: "info", section: sec, message: `アクション ${a.id ?? "?"} の入力のうち、どの工程からも読まれていないものがあります: ${unused.slice(0, 8).join("、")}${unused.length > 8 ? ` ほか ${unused.length - 8} 件` : ""}。要らなければ消し、使うなら工程で @inputs.<名前> として読んでください`, ref });
        }
      }
    }
  }
  return out;
}
