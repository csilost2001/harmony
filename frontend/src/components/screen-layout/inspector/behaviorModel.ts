/**
 * 右の詳細の「動き」の小道具 (画面を描かない。#1768 仕様 2.3.5)。
 */
import type { ConventionsCatalog } from "../../../schemas/conventionsValidator";
import type { WorkspaceRefs } from "../../../utils/reference-completer/types";

/** 「動き」が使う、ワークスペースの参照 (処理フロー・アクションの入力と画面遷移・規約・汎用定義・画面) */
export interface ScreenRefs {
  workspace: WorkspaceRefs;
  conventions: ConventionsCatalog | null;
  genericDefinitionsByKind: Record<string, { name: string }[]>;
  screens: ReadonlyArray<{ id: string; name: string }>;
}

/**
 * 渡す値の式が、この画面のどの項目の値か (`@screen.<画面>.item.<項目>`・`@screen.<項目>`・`@this.item.<項目>`・`@item.<項目>`)。
 * 式が項目 1 つの値そのものでなければ undefined (「列を選ぶ」を出さない)
 */
export function paramItemId(value: string | undefined, screenId?: string): string | undefined {
  const v = (value ?? "").trim();
  let m = /^@screen\.([\w-]+)\.item\.([A-Za-z_$][\w$]*)$/.exec(v);
  if (m) return !screenId || m[1] === screenId ? m[2] : undefined;
  m = /^@screen\.([A-Za-z_$][\w$]*)$/.exec(v);
  if (m) return m[1];
  m = /^@(?:this\.)?item\.([A-Za-z_$][\w$]*)$/.exec(v);
  return m ? m[1] : undefined;
}
