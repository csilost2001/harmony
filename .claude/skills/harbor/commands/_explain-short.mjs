// 許可の依頼 (permit ask) の説明の 4 つを、短く書かせる (カード HB-1088・docs/handwritten/c1088-permit-short.md)。
// 初めの 1 文は 40 字まで。続きは --<欄>-more に分ける。harbor へは「1 文 + 改行 + 続き」の 1 つの文で送る (印 form: 2。server の permit/ask-form.ts も同じ決まりで確かめる)
import { mask, Stop } from "./_base.mjs";
import { EXPLAIN_NAMES, EXPLAIN_PARTS } from "./_explain.mjs";

export const LEAD_MAX = 40;
/** 1 文と続きを合わせた長さ */
const PART_MAX = 300;
export const MORE_NAMES = EXPLAIN_NAMES.map((k) => `${k}-more`);
/** parse に渡す名前 (4 つと、その続き) */
export const SHORT_NAMES = [...EXPLAIN_NAMES, ...MORE_NAMES];
export const FORM = { form: 2 };

const line = (v) => mask(String(v ?? "").trim()).replace(/\s*\n\s*/g, " ");
const size = (s) => [...s].length;

/** parse の結果から 4 つを読む。足りない・長いときは、どの欄をどう直すかを言って断る (黙って切らない) */
export function readShort(opt) {
  const missing = EXPLAIN_PARTS.filter(([k]) => !String(opt[k] ?? "").trim());
  if (missing.length) throw new Stop(2, `${missing.map(([k, label]) => `--${k} (${label})`).join("・")} が要ります。人に見え、許可の頁に出ます。画面の言葉で、1 文 ${LEAD_MAX} 字までで書いてください`);
  const long = EXPLAIN_PARTS.map(([k, label]) => [k, label, size(line(opt[k]))]).filter(([, , n]) => n > LEAD_MAX);
  if (long.length) {
    throw new Stop(2, `短くしてください: ${long.map(([k, label, n]) => `${label} (--${k}) が ${n} 字`).join("・")}。1 つの欄は 1 文・${LEAD_MAX} 字までです。続きは ${long.map(([k]) => `--${k}-more`).join("・")} に分けて書いてください (続きは畳んで出ます。危なさと「確かめていない」ことは、畳まずに出ます)`);
  }
  const out = Object.fromEntries(EXPLAIN_NAMES.map((k) => {
    const more = mask(String(opt[`${k}-more`] ?? "").trim());
    return [k, more ? `${line(opt[k])}\n${more}` : line(opt[k])];
  }));
  const over = EXPLAIN_PARTS.filter(([k]) => size(out[k]) > PART_MAX);
  if (over.length) throw new Stop(2, `短くしてください: ${over.map(([k, label]) => `${label} の続き (--${k}-more) が長く、合わせて ${size(out[k])} 字`).join("・")}。1 文と続きを合わせて ${PART_MAX} 字までです`);
  return out;
}

const PLACES = ["pc", "harbor"];
export const WHERE_USAGE = "--project <略号> (プロジェクトのこと)・--where pc (この PC のこと)・--where harbor (harbor のこと)";
/** 操作の許可が「どこの」ことか。1 つだけ選ばせ、許可の頁の 1 行目に出す。送る形を返す */
export function readWhere(opt) {
  const where = opt.where === undefined ? null : String(opt.where).trim();
  if (where !== null && !PLACES.includes(where)) throw new Stop(2, `--where は ${PLACES.join(" か ")} です。どこのことかを、1 つ選んでください: ${WHERE_USAGE}`);
  if (opt.project ? where !== null || opt.global : where === null) throw new Stop(2, `どこのことかを、1 つ選んでください: ${WHERE_USAGE}。許可の頁の 1 行目に出ます${opt.global && !opt.project ? " (--global だけでは、どこのことか分かりません)" : ""}`);
  return opt.project ? { project: opt.project } : { global: true, where };
}
