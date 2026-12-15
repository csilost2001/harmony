// 設定の案・許可の依頼の説明の 4 つ (カード HB-604)。欠ければ出さない。名前は permit ask --action (HB-608) と同じ
import { cutText, Stop, mask } from "./_base.mjs";

export const EXPLAIN_PARTS = [["change", "何が変わるか"], ["benefit", "よくなること"], ["risk", "危なさ"], ["undo", "戻し方"]];
export const EXPLAIN_NAMES = EXPLAIN_PARTS.map(([k]) => k);
export const EXPLAIN_USAGE = '--change "<何が変わるか>" --benefit "<よくなること>" --risk "<危なさ>" --undo "<戻し方>"';

/** parse の結果から 4 つを読む (伏せ字・300 文字まで) */
export function readExplain(opt) {
  const missing = EXPLAIN_PARTS.filter(([k]) => !String(opt[k] ?? "").trim());
  if (missing.length) throw new Stop(2, `${missing.map(([k, label]) => `--${k} (${label})`).join("・")} が要ります。人に見え、許可の頁に出ます。画面の言葉で書いてください`);
  return Object.fromEntries(EXPLAIN_NAMES.map((k) => [k, cutText(mask(String(opt[k]).trim()), 300)]));
}
