// どのコマンドも使う小さな道具 (引数の読み方・伏せ字・カードの呼び名・状態の名前・断りの文)

export const MAX_SUMMARY = 2000;

// 報告の文の、種類ごとの上限。server の server/src/common/fn/report-summary.ts と同じにする (試験 server/test/c980-report-summary.unit.mjs が確かめる)
export const SHORT_SUMMARY = 300;
export const LONG_SUMMARY_KINDS = ["merge_failed", "merged", "blocked"];
export const summaryMax = (kind) => (LONG_SUMMARY_KINDS.includes(kind) ? MAX_SUMMARY : SHORT_SUMMARY);

// 「報告の文は N 文字まで」で断られたときの N (古い server は、どの種類も 300)。長さで断られたのでなければ null
export function summaryRefusedAt(status, data) {
  const m = status === 400 && /([0-9]+) 文字まで/.exec(String(data?.fieldErrors?.summary ?? ""));
  return m ? Number(m[1]) : null;
}

export const MAX_SCOPE = 400;

const graphemes = new Intl.Segmenter("ja", { granularity: "grapheme" });
const CLUSTER_MAX = 64;
// max までに切る。絵文字・合わせ字の途中では切らず、かかった 1 文字を丸ごと落とす (server の server/src/common/text.ts と同じ)
export function cutText(text, max) {
  if (text.length <= max) return text.replace(/[\ud800-\udbff]$/, "");
  const at = graphemes.segment(text.slice(0, max + CLUSTER_MAX)).containing(max)?.index ?? max;
  return text.slice(0, max - at < CLUSTER_MAX ? at : max).replace(/[\ud800-\udbff]$/, "");
}

export class Stop extends Error { constructor(code, message) { super(message); this.code = code; } }

// 秘密らしい所を伏せる (docs/design.md 5.5)
export { mask } from "./_mask.mjs";

export function parse(args, valueOpts, flagOpts = []) {
  const pos = [], opt = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      if (flagOpts.includes(k)) { opt[k] = true; continue; }
      if (!valueOpts.includes(k)) throw new Stop(2, `知らない引数です: ${a}`);
      if (i + 1 >= args.length) throw new Stop(2, `${a} の値がありません`);
      opt[k] = args[++i];
    } else pos.push(a);
  }
  return { pos, opt };
}

export function refuse(status, what, data) {
  // 起票の係の相談で、作業の口 (show・report・review・link) を呼んだ
  if (status === 403 && data?.code === "403-chat") return new Stop(4, `${what}: 起票の係の相談では使えません (使えるのは propose と cards だけです)`);
  if (status === 403 && data?.code === "403-chat-role") return new Stop(4, `${what}: この相談を始めた人が、今は writer 以上ではありません (役が変わったばかりなら、harbor の画面を開き直してください)`);
  if (status === 404 && data?.code === "404-no-card") return new Stop(4, `${what}: その番号のカードがこのプロジェクトにありません`);
  // 契約の終わった顧客のプロジェクトにカードを作ろうとした (カード HB-675)
  if (status === 422 && data?.code === "422-contract-ended") return new Stop(4, `${what}: ${data.message}`);
  // push か PR が無いまま done を出した (HB-811)。足りないものを出して担当に返す
  if (status === 409 && data?.code === "409-pr-missing") return new Stop(4, `${what}: ${data.message}`);
  // 詳しい記録が無いまま done を出した (課題 #240)。足りない課題と、書き方・出し方を担当に返す
  if (status === 409 && data?.code === "409-no-record") return new Stop(4, `${what}: ${data.message}`);
  // 1 つの会話で 2 つの回が動いていて、どのカードのことか決められない (HB-1109)。どのカードの回があるかを出す
  if (status === 409 && data?.code === "409-many-runs") return new Stop(4, `${what}: ${data.message}`);
  // 400 は、どの項目が直す所かを出す (値は窓口が返さない)
  const fields = status === 400 && data?.fieldErrors ? Object.entries(data.fieldErrors).map(([k, v]) => `  ${k}: ${v}`) : [];
  if (fields.length) return new Stop(4, [`${what}: 入力が正しくありません`, ...fields].join("\n"));
  const why = {
    401: "トークンが違うか、取り消されています。`pair` でつなぎ直してください",
    403: "この操作は許されていません",
    404: "動いている作業の回が見つかりません (開いた直後の記録を 30 秒待ちましたが、結び付くカードが無いままです。会話の ID・トークン・プロジェクト・回の鍵 (HARBOR_RUN_KEY) のどれかが合いません)",
    429: "上限を越えました。時間をおくか、まとめてください",
  }[status] || `窓口が ${status} を返しました`;
  return new Stop(4, `${what}: ${why}`);
}

export const list = (v) => v.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
export function number(v, name) {
  const m = /^#?([0-9]{1,9})$/.exec(v);
  if (!m) throw new Stop(2, `${name} は番号です`);
  return Number(m[1]);
}
// カードの指し方は「HB-12」(略号-番号) か番号だけ (カード 365)
export function cardArg(v, name) {
  const m = /^(?:#|([A-Za-z]{2,4})-)?([0-9]{1,9})$/.exec(v);
  if (!m) throw new Stop(2, `${name} はカードの番号です (例 HB-12・12)`);
  return { n: Number(m[2]), ref: m[1] ? `${m[1].toUpperCase()}-${Number(m[2])}` : null };
}
// カードの呼び名。古い harbor は cardRef を返さない
export const refOf = (c) => c.cardRef ?? String(c.number);
// 略号を書いたのに、このプロジェクトのカードの略号と違う (ほかのプロジェクトのカードを指している) ときは、番号だけで当てない
export function sameRef(given, card) {
  if (given.ref && card.cardRef && given.ref !== card.cardRef) throw new Stop(4, `${given.ref} は、このプロジェクトのカードではありません (番号 ${given.n} のカードは ${card.cardRef})`);
}

// 窓口の口に添える略号。合うかは server が照らす (ボードを読む口は作業の回か起票の係の会話だけで、窓口の会話は 404 になる・カード 440)
export const refField = (target) => (target.ref ? { cardRef: target.ref } : {});
// 略号付きで「カードが無い」と断られたときは、指した呼び名を出す (ほかのプロジェクトの略号もここ)
export const noCard = (what, target, r) => (target.ref && r.status === 404 && r.data?.code === "404-no-card" ? new Stop(4, `${what}: ${target.ref} が、このプロジェクトにありません`) : null);

export const STATES = { Draft: "起票", Ready: "対応待ち", Designing: "設計中", Designed: "設計済み", Working: "対応中", Waiting: "判断待ち", ReviewReady: "レビュー待ち", Reviewing: "レビュー中", Confirming: "確認待ち", Done: "完了", Stopped: "止まった", Withdrawn: "取り下げ" };
export const PRIORITIES = { 1: "高", 2: "中", 3: "低" };
export const stateName = (s) => STATES[s] || (s === "open" ? "未マージ" : s === "merged" ? "マージ済み" : s);
// 日時は日本時間で出す
export const jst = (v) => {
  const t = Date.parse(v);
  return Number.isNaN(t) ? "" : new Date(t + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
};

export const MAX_REASON = 500;

// 設定「貯めてから始める」が入のプロジェクトで、貯めずに先に始めると利用者が言ったときの、利用者の言葉 (HB-1149)
export function firstArg(v) {
  const t = String(v ?? "").trim();
  if (!/^利用者[:：]\s*\S/.test(t)) throw new Stop(2, "--first は、先に始めると利用者が言ったときだけ付けます。利用者の言葉を「利用者: …」の形で書きます (経過に残ります)");
  return t;
}

// 起票に貯めたとき・貯めた分が始まったときの文。貯めていなければ null
export function pileText(data, name) {
  if (!data?.piled) return null;
  return data.pile?.started > 0
    ? `${name} を足し、${data.pile.note}`
    : `${name} を起票に貯めました (設定「貯めてから始める」が入)。${data.pile?.note ?? "人が「次に始める」で選ぶまで始まりません"}`;
}
