// harbor.mjs のコマンド
//   node harbor.mjs explain <番号|HB-番号>   窓口・全体。カードがいまの所にいる訳 (状態・回・待つ理由・問い・上書き・止まり・効きそうな道具) を読む (全体はどのプロジェクトも呼び名で指せる。カード HB-505)
import { Stop, parse, refuse, cardArg } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";
import { NOT_COORDINATOR } from "./_scope.mjs";

// カードがいまの所にいる訳 (カード HB-505)。読むだけ
export async function cmdExplain(args) {
  const { pos } = parse(args, []);
  if (pos.length !== 1) throw new Stop(2, "使い方: harbor.mjs explain <番号|HB-番号>");
  const t = cardArg(pos[0], "カードの番号");
  const conv = needConv(), token = needToken();
  const r = await callOnce("POST", "/api/agent/explain", { conversationId: conv, number: t.n, ...(t.ref ? { ref: t.ref } : {}) }, token);
  if (r.status === 404 && r.data?.code === "404-not-coordinator") throw new Stop(4, `訳を読めません: ${NOT_COORDINATOR}`);
  if (r.status === 404 && r.data?.code === "404-no-card") throw new Stop(4, `訳を読めません: ${t.ref ?? `番号 ${t.n} のカード`} がありません`);
  if (r.status !== 200) throw refuse(r.status, "訳を読めません", r.data);
  console.log(r.data.lines.join("\n"));
}

export const usage = 'explain <番号|HB-番号>';
