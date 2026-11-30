/** 工程の挿入メニュー (StepInsertMenu) の、種類の絞り込み。部品のファイルと分けて置く (部品と関数を同じファイルから出すと、開発中の即時反映が効かない) */
import type { StepKind } from "../../../types/v3";
import { STEP_TYPE_LABELS } from "../../../utils/processFlowMetadata";
import { normalizeQuery } from "../../../utils/quickOpen";

/** 種類を絞り込む (日本語名・種類名・説明に、空白区切りの語がすべて含まれる)。空なら全部 */
export function filterStepKinds(kinds: readonly StepKind[], query: string): StepKind[] {
  const tokens = normalizeQuery(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [...kinds];
  return kinds.filter((k) => {
    const hay = normalizeQuery(`${STEP_TYPE_LABELS[k] ?? ""} ${k}`);
    return tokens.every((t) => hay.includes(t));
  });
}
