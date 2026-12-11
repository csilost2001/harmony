/**
 * DB の関数 (汎用定義 db-function、#1687) の呼び出しを、設計の中から集める。
 * 呼ぶ側は 2 つ: 処理フローの dbAccess の SQL (`sql`。textOf で読む) と、ほかの db-function の本体。
 * 点検 (genericChecks.ts) とつながり (graph.ts。未使用の検出が使う) が、同じ集め方を使う。
 */
import type { DesignDocInput } from "../designDocument.js";
import { findSqlFunctionCalls, type SqlFunctionCall } from "../dbFunction.js";
import { textOf, textOrEmpty } from "../multilineText.js";
import { forEachStep } from "./common.js";

type GenericDef = NonNullable<DesignDocInput["genericDefinitions"]>[number];

/** 呼び出しの場所 */
export type DbFunctionCaller =
  | { kind: "flow"; flowId: string; flowName: string; stepId: string }
  | { kind: "function"; name: string };

export interface DbFunctionCallSite { caller: DbFunctionCaller; call: SqlFunctionCall }

/** 汎用定義 db-function だけ */
export function dbFunctionDefinitions(input: DesignDocInput): GenericDef[] {
  return (input.genericDefinitions ?? []).filter((g) => g.kind === "db-function");
}

/** 関数の呼び出しを、名前で db-function の定義に引く。引用符なしは小文字にそろえて、引用符つきはそのままの名前で合わせる。見つからなければ空 */
export function matchDbFunctions(defs: readonly GenericDef[], call: SqlFunctionCall): GenericDef[] {
  return defs.filter((d) => (call.quoted ? d.name === call.name : d.name.toLowerCase() === call.name));
}

/** すべての呼び出し (処理フローの dbAccess の SQL と、db-function の本体)。定義の有無は問わない (呼び出しの名前は引く側が定義と照らす) */
export function collectDbFunctionCalls(input: DesignDocInput): DbFunctionCallSite[] {
  const out: DbFunctionCallSite[] = [];
  for (const f of input.flows) {
    for (const a of f.actions ?? []) {
      forEachStep(a.steps, (st) => {
        if (st.kind !== "dbAccess") return;
        const sql = textOf((st as { sql?: unknown }).sql);
        if (!sql) return;
        for (const call of findSqlFunctionCalls(sql)) out.push({ caller: { kind: "flow", flowId: f.meta.id, flowName: f.meta.name ?? f.meta.id, stepId: st.id }, call });
      });
    }
  }
  for (const g of dbFunctionDefinitions(input)) {
    for (const call of findSqlFunctionCalls(textOrEmpty(g.body))) out.push({ caller: { kind: "function", name: g.name }, call });
  }
  return out;
}
