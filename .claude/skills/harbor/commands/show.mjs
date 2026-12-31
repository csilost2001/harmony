// harbor.mjs のコマンド
//   node harbor.mjs show                                                   自分のカードと、守る決まりを読む
//   node harbor.mjs show --rule <名前>                                      その場面で読む決まりだけを読む (課題 #237)
import { Stop, parse, refuse, refOf, jst } from "./_base.mjs";
import { needToken, needConv, call } from "./_net.mjs";
import { recordLines } from "./_record.mjs";

// 問い 1 件。使える承認には、期限・使い方・命令の全文を続ける (カード HB-1103)
function questionLine(q) {
  const lines = [`- 問い ${q.id} (${q.kind === "approve" ? "承認" : "判断"})「${q.question}」: ${q.status}`];
  if (q.kind === "approve" && q.scope) lines.push(`範囲: ${q.scope}`);
  if (q.usable) lines.push(`期限: ${q.until ? jst(q.until) : "なし"}`, ...(q.command ? [`命令: ${q.command}`] : []), q.way);
  return lines.join("\n").replace(/\n/g, "\n  ");
}

export async function cmdShow(args) {
  const { pos, opt } = parse(args, ["rule"]);
  if (pos.length) throw new Stop(2, `知らない引数です: ${pos[0]}`);
  const conv = needConv(), token = needToken();
  const r = await call("POST", "/api/agent/show", { conversationId: conv, rules: true }, token);
  if (r.status !== 200) throw refuse(r.status, "カードを読めません", r.data);
  const { card, findings = [], links = [], assumptions = [], notes = [], questions = [], role } = r.data;
  const rules = r.data.rules ?? [], records = r.data.records ?? [], overlaps = r.data.overlaps ?? [];
  if (opt.rule !== undefined) {
    const hit = rules.find((x) => x.name === opt.rule);
    if (!hit) throw new Stop(2, rules.length ? `--rule は ${rules.map((x) => x.name).join(" / ")} のどれかです` : "この回に、場面ごとの決まりはありません");
    console.log(`# 決まり: ${hit.name} (${hit.when}に守る)\n${hit.text}`);
    return;
  }
  const lines = [`# カード ${refOf(card)}: ${card.title}`, "", `- ブランチ: ${card.branch}`, `- 種類: ${card.kind}`, `- 役: ${role}`, "", "## 本文", card.body, "", "## 終わりの条件", card.acceptance, ""];
  // レビューは、まず記録を読む (課題 #240)
  if (role === "review") lines.push(...recordLines(records, "## 記録 (担当が書いたもの。うのみにせず、差分と照らす)"));
  if (overlaps.length) lines.push("## 動いているほかのカードと、変えたファイルが重なる (マージの前に、先に入った方へ合わせる)", ...overlaps.map((o) => `- ${o.ref}: ${o.path}`), "");
  if (notes.length) lines.push("## 利用者からの補足 (カードに書き足された指示)", ...notes.map((n) => `- ${jst(n.at)} ${n.text.replace(/\n/g, "\n  ")}`), "");
  if (role === "work" && questions.length) lines.push("## 問いと答え", ...questions.map(questionLine), "");
  if (findings.length) lines.push("## まだ直っていない指摘", ...findings.map((f) => `- [${f.severity}] ${f.location || ""} ${f.text}`), "");
  if (links.length) lines.push("## 関連", ...links.map((l) => `- ${l.kind}: ${l.ref}${l.url ? ` (${l.url})` : ""}`), "");
  if (role === "review" && assumptions.length) lines.push("## 仮の決め (無理があれば指摘する)", ...assumptions.map((a) => `- ${a.text}`), "");
  if (role !== "review") lines.push(...recordLines(records, "## 出してある記録 (直したら、出し直す)"));
  for (const x of rules.filter((r) => r.now)) lines.push(`## 決まり: ${x.name} (いま読んで守る)`, x.text, "");
  const later = rules.filter((r) => !r.now);
  if (later.length) lines.push("## 場面ごとに読む決まり (その場面になったら、必ず読んでから進める)", ...later.map((x) => `- ${x.when}: \`node .claude/skills/harbor/harbor.mjs show --rule ${x.name}\``), "");
  console.log(lines.join("\n"));
}

export const usage = 'show [--rule <名前>]';
