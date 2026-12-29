// harbor.mjs のコマンド
//   node harbor.mjs show                                                   自分のカードを読む
import { parse, refuse, refOf, jst } from "./_base.mjs";
import { needToken, needConv, call } from "./_net.mjs";

// 問い 1 件。使える承認には、期限・使い方・命令の全文を続ける (カード HB-1103)
function questionLine(q) {
  const lines = [`- 問い ${q.id} (${q.kind === "approve" ? "承認" : "判断"})「${q.question}」: ${q.status}`];
  if (q.kind === "approve" && q.scope) lines.push(`範囲: ${q.scope}`);
  if (q.usable) lines.push(`期限: ${q.until ? jst(q.until) : "なし"}`, ...(q.command ? [`命令: ${q.command}`] : []), q.way);
  return lines.join("\n").replace(/\n/g, "\n  ");
}

export async function cmdShow(args) {
  parse(args, []);
  const conv = needConv(), token = needToken();
  const r = await call("POST", "/api/agent/show", { conversationId: conv }, token);
  if (r.status !== 200) throw refuse(r.status, "カードを読めません", r.data);
  const { card, findings = [], links = [], assumptions = [], notes = [], questions = [], role } = r.data;
  const lines = [`# カード ${refOf(card)}: ${card.title}`, "", `- ブランチ: ${card.branch}`, `- 種類: ${card.kind}`, `- 役: ${role}`, "", "## 本文", card.body, "", "## 終わりの条件", card.acceptance, ""];
  if (notes.length) lines.push("## 利用者からの補足 (カードに書き足された指示)", ...notes.map((n) => `- ${jst(n.at)} ${n.text.replace(/\n/g, "\n  ")}`), "");
  if (role === "work" && questions.length) lines.push("## 問いと答え", ...questions.map(questionLine), "");
  if (findings.length) lines.push("## まだ直っていない指摘", ...findings.map((f) => `- [${f.severity}] ${f.location || ""} ${f.text}`), "");
  if (links.length) lines.push("## 関連", ...links.map((l) => `- ${l.kind}: ${l.ref}${l.url ? ` (${l.url})` : ""}`), "");
  if (role === "review" && assumptions.length) lines.push("## 仮の決め (無理があれば指摘する)", ...assumptions.map((a) => `- ${a.text}`), "");
  console.log(lines.join("\n"));
}

export const usage = 'show';
