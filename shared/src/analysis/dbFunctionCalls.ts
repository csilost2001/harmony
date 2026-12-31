/**
 * DB の関数 (汎用定義 db-function、#1687) の呼び出しを、設計の中から集める。
 * 呼ぶ側は 4 つ: 処理フローの dbAccess の SQL (`sql`。textOf で読む)・ほかの (または自分自身の) db-function の本体・
 * テーブルのトリガー (本体と WHEN 句)・CHECK 制約の式・列の既定値 (`defaultValue` と `defaults[]`)・ビュー定義の query (Raw SQL の sql と、構造化の式)。
 * 点検 (genericChecks.ts) とつながり (graph.ts) と未使用の検出 (unused.ts) が、同じ集め方を使う。
 * DB ビュー (`view`)・シーケンスの SQL は、設計書の入力 (DesignDocInput) に無いので読めない。
 */
import type { DesignDocInput } from "../designDocument.js";
import { findSqlFunctionCalls, isTriggerReturns, matchDbFunctionDefs, type SqlFunctionCall } from "../dbFunction.js";
import { textOf, textOrEmpty } from "../multilineText.js";
import { forEachStep } from "./common.js";

type GenericDef = NonNullable<DesignDocInput["genericDefinitions"]>[number];

/** 呼び出しの場所 */
export type DbFunctionCaller =
  | { kind: "flow"; flowId: string; flowName: string; stepId: string }
  | { kind: "function"; name: string }
  | { kind: "table"; tableId: string; tableName: string; place: string; /** テーブルのトリガー (本体・WHEN 句) か。EXECUTE FUNCTION 名前(引数) の引数は TG_ARGV の文字列で、トリガーの関数の宣言した引数とは関係ない */ trigger: boolean }
  | { kind: "viewDefinition"; id: string; name: string };

export interface DbFunctionCallSite { caller: DbFunctionCaller; call: SqlFunctionCall }

/** トリガーの関数 (返りが trigger) を、テーブルのトリガーの外から呼んでいるか。引数の数は照らさず、別の指摘にする */
export const calledOutsideTrigger = (caller: DbFunctionCaller): boolean => !(caller.kind === "table" && caller.trigger);

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 汎用定義 db-function だけ */
export function dbFunctionDefinitions(input: DesignDocInput): GenericDef[] {
  return (input.genericDefinitions ?? []).filter((g) => g.kind === "db-function");
}

/** 関数の呼び出しを、名前で db-function の定義に引く。引用符なしは小文字にそろえて、引用符つきはそのままの名前で合わせる。見つからなければ空 */
export function matchDbFunctions(defs: readonly GenericDef[], call: SqlFunctionCall): GenericDef[] {
  return matchDbFunctionDefs(defs, call);
}

/** 文字列の値を、入れ子の中までたどる (ビュー定義の query の式) */
function forEachString(v: unknown, visit: (s: string) => void, depth = 0): void {
  if (typeof v === "string") visit(v);
  else if (depth < 8 && Array.isArray(v)) for (const x of v) forEachString(x, visit, depth + 1);
  else if (depth < 8 && isRecord(v)) for (const x of Object.values(v)) forEachString(x, visit, depth + 1);
}

/** 返りが trigger の関数か (テーブルの CREATE TRIGGER から呼ぶので、SQL の呼び出しからは使われない) */
export function isTriggerFunction(g: GenericDef): boolean {
  return isTriggerReturns(g.returns);
}

/** すべての呼び出し。定義の有無は問わない (呼び出しの名前は引く側が定義と照らす) */
export function collectDbFunctionCalls(input: DesignDocInput): DbFunctionCallSite[] {
  const out: DbFunctionCallSite[] = [];
  const add = (caller: DbFunctionCaller, sql: string): void => { for (const call of findSqlFunctionCalls(sql)) out.push({ caller, call }); };
  for (const f of input.flows) {
    for (const a of f.actions ?? []) {
      forEachStep(a.steps, (st) => {
        if (st.kind !== "dbAccess") return;
        const sql = textOf((st as { sql?: unknown }).sql);
        if (sql) add({ kind: "flow", flowId: f.meta.id, flowName: f.meta.name ?? f.meta.id, stepId: st.id }, sql);
      });
    }
  }
  for (const g of dbFunctionDefinitions(input)) add({ kind: "function", name: g.name }, textOrEmpty(g.body));
  for (const t of input.tables) {
    const tname = t.name ?? t.physicalName ?? t.id;
    const at = (place: string, sql: unknown, trigger = false): void => { if (typeof sql === "string" && sql) add({ kind: "table", tableId: t.id, tableName: tname, place, trigger }, sql); };
    const x = t as unknown as Record<string, unknown>;
    for (const tr of Array.isArray(x.triggers) ? x.triggers.filter(isRecord) : []) {
      const label = typeof tr.physicalName === "string" ? tr.physicalName : typeof tr.id === "string" ? tr.id : "";
      at(`トリガー「${label}」の本体`, tr.body, true);
      at(`トリガー「${label}」の WHEN 句`, tr.whenCondition, true);
    }
    for (const c of t.constraints ?? []) {
      at("CHECK 制約の式", c.expression);
      // 排他制約 (#1846) の要素の式と条件つきの範囲
      for (const e of c.elements ?? []) at("排他制約の式", e.expression);
      at("排他制約の条件", c.where);
    }
    for (const c of t.columns ?? []) at(`列「${c.physicalName}」の既定値`, c.defaultValue);
    for (const d of Array.isArray(x.defaults) ? x.defaults.filter(isRecord) : []) at("既定値の定義", d.value);
  }
  for (const v of input.viewDefinitions ?? []) {
    const name = typeof v.name === "string" ? v.name : v.id;
    forEachString(v.query, (s) => add({ kind: "viewDefinition", id: v.id, name }, s));
  }
  return out;
}
