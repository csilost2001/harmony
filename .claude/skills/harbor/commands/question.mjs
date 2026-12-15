// harbor.mjs のコマンド
//   node harbor.mjs question reroute <番号|HB-番号> <問いの番号> --to human|coordinator|global --reason "<理由>"
//   node harbor.mjs question answer <番号|HB-番号> --choice <番号> --reason "<理由>" [--question <問いの番号>]   まとめ役だけ。作業のセッションの選びの問いに人の代わりに答える (承認の問いは人だけ。カード 395)
//   node harbor.mjs question withdraw <番号|HB-番号> <問いの番号> --reason …
import { cutText, Stop, mask, parse, refuse, number, cardArg, refField, MAX_REASON } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";
import { runTool, cardFields, proxyField, refusedByScope, override } from "./_scope.mjs";

// まとめ役が人の代わりに、作業のセッションが harbor に聞いた選びの問いに答える (カード 395)。承認の問いは人だけ
const ANSWER_USAGE = '使い方: harbor.mjs question answer <番号|HB-番号> --choice <番号> --reason "<理由>" [--question <問いの番号>]';
// 断られたとき (番号が合わない・問いが 2 件以上) に、問いと選択肢を出す
function questionText(d) {
  const choices = typeof d.choices === "string" ? JSON.parse(d.choices) : d.choices ?? [];
  return [`問い ${d.questionId}: ${d.question}`, ...choices.map((c) => `  ${c.no}. ${c.label}${c.recommended ? " (勧める案)" : ""}`)].join("\n");
}
export async function cmdQuestion(args) {
  const [sub, ...rest] = args;
  if (sub === "reroute") return cmdReroute(rest);
  if (sub === "withdraw") return cmdWithdraw(rest);
  const { pos, opt } = parse(rest, ["choice", "reason", "question"], ["as-proxy"]);
  if (sub !== "answer" || pos.length !== 1) throw new Stop(2, ANSWER_USAGE);
  const target = cardArg(pos[0], "カードの番号");
  const reason = String(opt.reason ?? "").trim();
  if (!reason) throw new Stop(2, "--reason (そう答える理由) が要ります。作業のセッションに届き、経過に残ります");
  const f = { reason: cutText(mask(reason), MAX_REASON) };
  if (opt.choice !== undefined) f.choice = number(opt.choice, "--choice");
  if (opt.question !== undefined) f.questionId = number(opt.question, "--question");
  const conv = needConv(), token = needToken();
  const r = await callOnce("POST", `/api/agent/cards/${target.n}/answer`, { conversationId: conv, ...f, ...refField(target), ...proxyField(opt) }, token);
  if (r.status === 200) return console.log(`harbor: カード ${r.data?.cardRef ?? target.n} の問い ${r.data?.questionId ?? ""} に答えました (人の代わり・経過に残しました)。答えは harbor が作業のセッションに届け、カードは作業中に戻ります`);
  const no = (why) => new Stop(4, `答えられません: ${why}`);
  const code = r.data?.code;
  refusedByScope(r, "答えられません");
  if (r.status === 404 && code === "404-no-card") throw no(`${target.ref ?? `番号 ${target.n} のカード`} が、このプロジェクトにありません`);
  if (r.status === 404 && code === "404-no-question") throw no("このカードに、開いている問いがありません (番号を指したなら、その問いがこのカードで開いていません)");
  if (r.status === 403 && code === "403-kind") throw no("承認の問いなどは、人だけが答えられます (答えられるのは選びの問いだけ)");
  if (code === "400-choice") throw no(`--choice に下の番号を指してください (選択肢の無い問いには付けない)\n${questionText(r.data)}`);
  if (code === "409-ambiguous") throw no(`選びの問いが 2 件以上あります。--question で問いの番号を指してください\n${questionText(r.data)}`);
  if (r.status === 409) throw no("ほかの操作が先に答えたか、カードが判断待ち (対応中) でなくなりました。cards --show で読み直してください");
  throw refuse(r.status, "答えられません", r.data);
}

const WITHDRAW_USAGE = '使い方: harbor.mjs question withdraw <番号|HB-番号> <問いの番号> --reason "<理由>"';

export async function cmdWithdraw(args) {
  const { pos, opt } = parse(args, ["reason"], ["as-proxy"]);
  if (pos.length !== 2) throw new Stop(2, WITHDRAW_USAGE);
  const d = await runTool("withdraw", opt, { ...cardFields(pos[0]), questionId: number(pos[1], "問いの番号") }, "取り下げられません");
  console.log(`harbor: 上書き #${d.id}: ${d.cardRef} の問い ${pos[1]} を取り下げました (会話に「続ける」を届けます)`);
}

// 問いの宛先の付け替え (窓口・全体)
export async function cmdReroute(args) {
  const { pos, opt } = parse(args, ["to", "reason", "until"], ["as-proxy"]);
  if (pos.length !== 2 || !["human", "coordinator", "global"].includes(opt.to)) throw new Stop(2, '使い方: harbor.mjs question reroute <番号|HB-番号> <問いの番号> --to human|coordinator|global --reason "<理由>"');
  const t = cardArg(pos[0], "カードの番号");
  const d = await override("reroute", opt, { number: t.n, questionId: number(pos[1], "問いの番号"), to: opt.to, ...(t.ref ? { ref: t.ref } : {}) }, "付け替えられません");
  console.log(`harbor: 上書き #${d.id}: 問い ${pos[1]} の宛先を ${{ human: "人", coordinator: "窓口", global: "全体" }[opt.to]} に付け替えました`);
}

export const questionAnswerUsage = 'question answer <番号|HB-番号> --choice <番号> --reason … [--question <問いの番号>]';
export const questionRerouteUsage = 'question reroute <番号> <問い> --to human|coordinator|global --reason …';
export const questionWithdrawUsage = 'question withdraw <番号> <問い> --reason …';
