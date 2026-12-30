// harbor.mjs のコマンド
//   node harbor.mjs review <ok|ng> [--finding "<must|should>|<場所>|<文>"]… [--summary "<1 行>"]   レビューの結果と指摘を出す
//     課題をまとめたカードでは、--issue <番号>=ok か --issue "<番号>=left|<訳>" を課題の数だけ並べる (_bundle.mjs・カード HB-1146)
import { MAX_SUMMARY, cutText, Stop, mask, parse, refuse } from "./_base.mjs";
import { needToken, needConv, call } from "./_net.mjs";
import { seenHead } from "./_seen-head.mjs";
import { parseIssue, sendVerdicts } from "./_bundle.mjs";

// "重さ|場所|文"。場所は空でもよい。文の中の | はそのまま
function parseFinding(v) {
  const [severity, location, ...rest] = String(v).split("|");
  const text = mask(rest.join("|")).trim();
  if (!["must", "should"].includes(severity) || !text) throw new Stop(2, '--finding は "<must|should>|<ファイル:行>|<文>" の形です');
  return { severity, location: location.trim() || null, text };
}

export async function cmdReview(args) {
  // --finding・--issue は何度でも並べられる (parse は最後の 1 つだけを持つので、先に抜き出す)
  const findings = [], issues = [], rest = [];
  for (let i = 0; i < args.length; i++) {
    const name = args[i];
    if (name !== "--finding" && name !== "--issue") { rest.push(name); continue; }
    if (i + 1 >= args.length) throw new Stop(2, `${name} の値がありません`);
    if (name === "--issue") issues.push(parseIssue(args[++i])); else findings.push(parseFinding(args[++i]));
  }
  const { pos, opt } = parse(rest, ["summary"]);
  const verdict = pos[0];
  if (!["ok", "ng"].includes(verdict)) throw new Stop(2, "レビューの結果は ok / ng のどちらかです");
  if (verdict === "ng" && !findings.length) throw new Stop(2, "review ng には --finding が要ります");
  if (verdict === "ok" && findings.length) throw new Stop(2, "指摘があるときは review ng です");
  const conv = needConv(), token = needToken();
  const body = { conversationId: conv, kind: `review_${verdict}`, summary: cutText(mask(opt.summary || (verdict === "ok" ? "よい" : `指摘 ${findings.length} 件`)), MAX_SUMMARY) };
  if (findings.length) body.findings = findings;
  // 見た commit。「よい」がどの版のものかを残す (カード HB-1078)
  const head = seenHead();
  if (head) body.head = head;
  await sendVerdicts(verdict, issues, conv, token);
  const r = await call("POST", "/api/agent/report", body, token);
  if (r.status !== 200) throw refuse(r.status, "レビューを出せません", r.data);
  if (verdict === "ok" && !head) console.log("harbor: commit していない変更があるか、git を読めないので、見た commit は残していません");
  console.log(`harbor: レビューを受け取りました (${verdict})。次の指示があるまで、何もせずに待ってください`);
}

export const usage = 'review <ok|ng> [--finding …] [--issue …]';
