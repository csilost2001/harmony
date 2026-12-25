/**
 * 予行の返りの頭に、「何も書いていません」と、書くときの渡し方を 1 行で出す。
 *
 * 予行が既定の道具 (引数に apply のあるもの) の返りは、書いたときとよく似ている。読み飛ばすと、予行のまま直したつもりになる
 * (一覧の修理を予行で呼び、一覧から設計が落ちたままになっていた例があった)。道具ごとに書かず、返りを組み立てる共通の所で付ける。
 */
export const DRY_RUN_KEY = "_dryRun";
export const DRY_RUN_NOTICE = "予行です。何も書いていません。書くときは、同じ引数に apply: true を足して、もう一度呼んでください (返りに applyWith があれば、それをそのまま渡す)";

type ResultLike = { content?: Array<{ type?: string; text?: unknown }>; isError?: boolean };

/** 予行の返りなら、知らせを足した返り。JSON のオブジェクトなら先頭の欄 `_dryRun`、文なら先頭の行。断り・誤りの返りは変えない */
export function withDryRunNotice<T>(res: T, dryRun: boolean): T {
  const r = res as ResultLike;
  if (!dryRun || !r || typeof r !== "object" || r.isError || !Array.isArray(r.content)) return res;
  const i = r.content.findIndex((c) => c?.type === "text" && typeof c.text === "string");
  if (i < 0) return res;
  const text = r.content[i].text as string;
  if (/^何も[^\n]{0,12}(ません|ていません)。/.test(text)) return res; // もう「何も消していません。…」のように、書いていないことと理由を先頭で言っている
  let value: unknown;
  try { value = JSON.parse(text); } catch { value = undefined; }
  let next: string;
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const obj = { [DRY_RUN_KEY]: DRY_RUN_NOTICE, ...(value as Record<string, unknown>) };
    next = text.includes("\n") ? JSON.stringify(obj, null, 2) : JSON.stringify(obj);
  } else if (value !== undefined) return res; // 配列など。形を変えない
  else next = `${DRY_RUN_NOTICE}\n${text}`;
  const content = [...r.content];
  content[i] = { ...content[i], text: next };
  return { ...r, content } as T;
}
