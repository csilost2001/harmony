/**
 * ダッシュボードのパネルが「空 (見せるものが無い)」かを、ダッシュボードへ知らせる (#1763)。
 * 既定の並びのダッシュボードは、空のパネルを 1 行にたたむ (押すと広がる)。自分で並べ替えた人のダッシュボードは、たたまない。
 */
import { createContext, useContext, useEffect } from "react";

export const PanelEmptyContext = createContext<((empty: boolean) => void) | null>(null);

/** パネルの中で呼ぶ。empty が null のあいだ (読み込み中・失敗) は、空として扱わない */
export function useReportPanelEmpty(empty: boolean | null): void {
  const report = useContext(PanelEmptyContext);
  useEffect(() => { report?.(empty === true); }, [report, empty]);
}
