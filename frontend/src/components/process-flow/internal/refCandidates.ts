/** アウトラインの参照先の選択メニュー (OutlineRefMenu) の候補と、その絞り込み。部品のファイルと分けて置く (部品と関数を同じファイルから出すと、開発中の即時反映が効かない) */
import { normalizeQuery } from "../../../utils/quickOpen";

export interface RefCandidate { id: string; label: string }

export function filterRefCandidates(list: readonly RefCandidate[], query: string): RefCandidate[] {
  const tokens = normalizeQuery(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [...list];
  return list.filter((c) => {
    const hay = normalizeQuery(`${c.id} ${c.label}`);
    return tokens.every((t) => hay.includes(t));
  });
}
