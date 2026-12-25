/**
 * 上書き確認で「上書きする」を選ぶと消える、ほかの人・AI が足したもの (画面の遷移・画面フローの位置・ER 図の位置と関連) を数えて、
 * 確認の窓に出す文にする (#1831)。消えたものは保存前の版に残り、1 件ずつ戻せる (docs/spec/diagram-layout-storage.md 3 章)
 */
export interface OverwriteLossItem {
  /** 呼び名 (例: 遷移) */
  label: string;
  /** いま原本にある id */
  current: readonly string[];
  /** 画面に持っている (上書きで書く) id */
  local: readonly string[];
}

const SHOW = 5;

/** 消えるもの (原本にあって、画面に無いもの)。種類ごとの id */
export function overwriteLosses(items: readonly OverwriteLossItem[]): Array<{ label: string; ids: string[] }> {
  return items
    .map((it) => { const local = new Set(it.local); return { label: it.label, ids: it.current.filter((id) => !local.has(id)) }; })
    .filter((x) => x.ids.length > 0);
}

/** 確認の窓に出す文 (消えるものが無ければ null) */
export function overwriteLossNotice(items: readonly OverwriteLossItem[]): string | null {
  const losses = overwriteLosses(items);
  if (!losses.length) return null;
  const parts = losses.map((x) => `${x.label} ${x.ids.length} 件 (${x.ids.slice(0, SHOW).join("、")}${x.ids.length > SHOW ? ` ほか ${x.ids.length - SHOW} 件` : ""})`);
  return `上書きすると、ほかで足された ${parts.join("・")} が消えます。消えたものは保存前の版に残り、1 件ずつ戻せます (版の一覧・restore_version)。`;
}
