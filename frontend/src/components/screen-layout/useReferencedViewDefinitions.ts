/**
 * 画面項目が列を任せているビュー定義 (presentation.viewDefinitionId) を読み込む (#1854)。
 * 紙面の一覧表に、ビュー定義の列と見本の行を描くため。読むのは、画面が指しているビュー定義だけ (ふつう 1〜2 件)。
 */
import { useEffect, useMemo, useState } from "react";
import type { ListViewDefinitionLike } from "@harmony/shared";
import { loadViewDefinition } from "../../store/viewDefinitionStore";

interface ItemLike { presentation?: { viewDefinitionId?: string; columns?: readonly unknown[] } }

/** 列を持たず、ビュー定義を指している画面項目の、ビュー定義の ID (重複なし・並べ替え済み) */
export function referencedViewDefinitionIds(items: readonly ItemLike[]): string[] {
  const ids = new Set<string>();
  for (const it of items) {
    const p = it.presentation;
    if (p?.viewDefinitionId && !(p.columns && p.columns.length > 0)) ids.add(p.viewDefinitionId);
  }
  return [...ids].sort();
}

/** 指している ID のビュー定義を読み込む。見つからない ID は持たない。loading は、まだ読み終えていない ID があるとき */
export async function loadViewDefinitionsByIds(ids: readonly string[]): Promise<ListViewDefinitionLike[]> {
  const got = await Promise.all(ids.map(async (id) => {
    try {
      const vd = (await loadViewDefinition(id)) as unknown as ListViewDefinitionLike | null;
      return vd && typeof vd.id === "string" ? vd : null;
    } catch {
      // backend に繋がっていない (単体の試験など)・読めない: 見つからない扱い (紙面は理由の文つきの枠になる)
      return null;
    }
  }));
  return got.filter((v): v is ListViewDefinitionLike => v !== null);
}

export function useReferencedViewDefinitions(items: readonly ItemLike[]): { viewDefinitions: ListViewDefinitionLike[]; loading: boolean } {
  const key = referencedViewDefinitionIds(items).join("\n");
  const [state, setState] = useState<{ key: string; list: ListViewDefinitionLike[] }>({ key: "", list: [] });
  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    void loadViewDefinitionsByIds(key.split("\n")).then((list) => { if (!cancelled) setState({ key, list }); });
    return () => { cancelled = true; };
  }, [key]);
  return useMemo(() => ({
    viewDefinitions: key ? state.list : [],
    loading: key !== "" && state.key !== key,
  }), [key, state]);
}
