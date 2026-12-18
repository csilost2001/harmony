// どのコマンドも使う小さな道具 (引数の読み方・伏せ字・カードの呼び名・状態の名前・断りの文)

export const MAX_SUMMARY = 2000;

export const MAX_SCOPE = 400;

// max までに切る。絵文字などを半分に割らない (割れた文字は harbor の DB が受け付けない)
export const cutText = (text, max) => text.slice(0, max).replace(/[\ud800-\udbff]$/, "");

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
