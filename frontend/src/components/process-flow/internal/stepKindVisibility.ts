/**
 * 「基本だけ」のときの処理フローのブロック (#1766)。ブロックを選ぶ所 (左のブロック・挿入のメニュー・中の工程の追加・アウトライン) は、
 * ここで出す種類を決める。「すべて」のとき・試験で囲みが無いときは全部を出す。
 *
 * 基本の 8 種 (入力チェック・DBアクセス・分岐・ループ・計算/代入・共通処理・画面遷移・レスポンス返却) に、
 * 開いている処理フローがすでに使っている種類を足す (隠れた機能に困らない)。「すべてのブロック」を押すと、
 * この画面を開いているあいだ全部を出す (表示の設定は書き換えない)。種類で探したときは、隠した種類も探す。
 */
import { createContext, useContext } from "react";
import type { StepKind } from "../../../types/v3";

/** 「基本だけ」のときにいつも出す 8 種 (並びは各メニューの元の並びのまま) */
export const BASIC_STEP_KINDS: readonly StepKind[] = [
  "validation", "dbAccess", "branch", "loop", "compute", "commonProcess", "screenTransition", "return",
];

/** 設計 (処理フローの JSON) の中で使っている工程の種類を、入れ子の中まで集める */
export function collectUsedStepKinds(root: unknown): Set<string> {
  const out = new Set<string>();
  const seen = new Set<unknown>();
  const walk = (v: unknown) => {
    if (!v || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    if (Array.isArray(v)) { v.forEach(walk); return; }
    const o = v as Record<string, unknown>;
    if (typeof o.kind === "string" && typeof o.id === "string") out.add(o.kind);
    for (const x of Object.values(o)) walk(x);
  };
  walk(root);
  return out;
}

/** 出す種類 (all の並びのまま)。basicOnly でなければ全部 */
export function visibleStepKinds<T extends string>(all: readonly T[], opts: { basicOnly: boolean; showAll: boolean; used: ReadonlySet<string> }): T[] {
  if (!opts.basicOnly || opts.showAll) return [...all];
  return all.filter((k) => (BASIC_STEP_KINDS as readonly string[]).includes(k) || opts.used.has(k));
}

export interface StepKindVisibility {
  basicOnly: boolean;
  showAll: boolean;
  used: ReadonlySet<string>;
  onShowAll: () => void;
}

/** 囲みが無いときは「すべて」 */
export const StepKindVisibilityContext = createContext<StepKindVisibility>({ basicOnly: false, showAll: true, used: new Set(), onShowAll: () => {} });

/** ブロックを選ぶ所で使う: 出す種類・隠している数・「すべてのブロック」を押したとき */
export function useVisibleStepKinds<T extends string>(all: readonly T[]): { kinds: T[]; hidden: number; onShowAll: () => void } {
  const v = useContext(StepKindVisibilityContext);
  const kinds = visibleStepKinds(all, v);
  return { kinds, hidden: all.length - kinds.length, onShowAll: v.onShowAll };
}
