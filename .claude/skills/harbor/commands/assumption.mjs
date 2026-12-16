// harbor.mjs のコマンド
//   node harbor.mjs assumption ok|human <番号|HB-番号> <仮の決めの番号> [--reason …] [--require …]   窓口だけ (全体は --as-proxy)。仮の決めに「よい」か「人の判断が要る (理由)」を付ける (カード HB-525)
//   node harbor.mjs assumption answered <番号|HB-番号> <仮の決めの番号> --answer "<人の答え>" --source "html-qa <議題の名前>" [--encrypted] [--fix]   窓口か全体 (全体は --as-proxy なしでよい)。画面の外で人が答えた印を付けて S1 から外す (カード HB-536)
import { cutText, Stop, parse, refuse, number, cardArg, refField, MAX_REASON } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";
import { proxyField, refusedByScope } from "./_scope.mjs";

// 仮の決めは窓口が先に見る (カード HB-525)。よいなら人に出ない。人の判断が要るものは理由つきで S1 に出る
const ASSUMPTION_USAGE = '使い方: harbor.mjs assumption ok <番号|HB-番号> <仮の決めの番号> [--require "<担当に守らせる条件>"] / assumption human <番号|HB-番号> <仮の決めの番号> --reason "<理由>" / assumption answered <番号|HB-番号> <仮の決めの番号> --answer "<人の答え>" --source "<出どころ>" [--encrypted] [--fix]';
export async function cmdAssumption(args) {
  const [sub, ...rest] = args;
  const { pos, opt } = parse(rest, ["reason", "require", "answer", "source"], ["as-proxy", "encrypted", "fix"]);
  if (!["ok", "human", "answered"].includes(sub) || pos.length !== 2) throw new Stop(2, ASSUMPTION_USAGE);
  const target = cardArg(pos[0], "カードの番号");
  const id = number(String(pos[1]).replace(/^#/, ""), "仮の決めの番号");
  const reason = String(opt.reason ?? "").trim();
  if (sub === "human" && !reason) throw new Stop(2, "--reason (人の判断が要る理由) が要ります。S1 に出ます");
  const required = String(opt.require ?? "").trim();
  if (sub !== "ok" && required) throw new Stop(2, "--require (条件) は assumption ok にだけ付けられます");
  const answer = String(opt.answer ?? "").trim(), source = String(opt.source ?? "").trim();
  if (sub === "answered" && (!answer || !source)) throw new Stop(2, "--answer (人の答え) と --source (出どころ。例 html-qa <議題の名前>) が要ります。出どころの無い答えは記録できません");
  const conv = needConv(), token = needToken();
  if (sub === "answered") {
    const sent = { conversationId: conv, number: target.n, answer: cutText(answer, MAX_REASON), source: cutText(source, MAX_REASON), ...(opt.encrypted ? { encrypted: true } : {}), ...(opt.fix ? { fix: true } : {}), ...refField(target), ...proxyField(opt) };
    const res = await callOnce("POST", `/api/agent/assumptions/${id}/answered`, sent, token);
    refusedByScope(res, "付けられません");
    if (res.status === 200) return console.log(`harbor: ${res.data.cardRef} の仮の決め #${id} に人の答えの印を付けました (S1 から外れます)`);
    if (res.data?.message && [400, 404, 409].includes(res.status)) throw new Stop(4, `付けられません: ${res.data.message}`);
    throw refuse(res.status, "付けられません", res.data);
  }
  // 伏せ字にして送らない。秘密らしい文字は harbor が 400 で断る
  const body = { conversationId: conv, number: target.n, verdict: sub, ...(reason ? { reason: cutText(reason, MAX_REASON) } : {}), ...(required ? { require: cutText(required, MAX_REASON) } : {}), ...refField(target), ...proxyField(opt) };
  const r = await callOnce("POST", `/api/agent/assumptions/${id}/verdict`, body, token);
  refusedByScope(r, "付けられません");
  if (r.status === 200) {
    console.log(`harbor: ${r.data.cardRef} の仮の決め #${id} を${sub === "ok" ? "「よい」にしました (人には出ません)" : "「人の判断が要る」にしました (理由つきで S1 に出ます)"}`);
    if (r.data.condition) console.log(`harbor: ${conditionReach(r.data)}。レビューの頼みにも入ります`);
    return;
  }
  if (r.data?.message && [400, 404, 409].includes(r.status)) throw new Stop(4, `付けられません: ${r.data.message}`);
  throw refuse(r.status, "付けられません", r.data);
}

function conditionReach({ done, delivered }) {
  if (done) return "担当はもう done しています (レビューが始まる前なら harbor が作業に戻します。始まっていれば、条件が入ったかを差分で確かめてください)";
  return delivered ? "条件は作業中の担当に届けました" : "条件はまだ担当に届いていません (見直しが試し直し、次に開くセッションの頼みにも入ります)";
}

export const usage = 'assumption ok|human <番号|HB-番号> <仮の決めの番号> [--reason …] [--require …]';
