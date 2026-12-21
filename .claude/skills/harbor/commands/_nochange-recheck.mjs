// 前に取り込んだ変更の無いカードを、git で確かめ直して印を残す (カード HB-854・docs/handwritten/c854-nochange-recheck.md)。
// HB-839 より前か古い CLI の写しで取り込んだ変更の無いカードには、取り込みの報告に印が無く、取り込みの commit も無いので、納品の確定が止まる。
// 取り込みの確かめ (_merge-nochange.mjs の checkNoChange) と同じ条件を、今の統合のブランチに対して流し、通ったときだけ送る。
// 確かめられないときは何も送らず、理由を出して止まる (人の一押しや自己申告で通す道は無い)。送ると、harbor がカードの経過に「だれが・いつ・どの先頭」を残す
import { Stop, cardArg, mask, refuse } from "./_base.mjs";
import { needToken, needConv, tracePost, callOnce } from "./_net.mjs";
import { gitIn, gitTry } from "./_git.mjs";
import { checkNoChange } from "./_merge-nochange.mjs";

// カードのブランチ: --branch か、手元の harbor/<略号>-<番号>-… (複数なら止める)
function branchOf(root, card, given) {
  if (given) return given;
  const heads = gitIn(root, "for-each-ref", "--format=%(refname:short)", "refs/heads/harbor/").split("\n").filter(Boolean);
  const re = new RegExp(`^harbor/(?:[A-Za-z]+-)?${card.n}-`);
  const hit = heads.filter((h) => re.test(h));
  if (hit.length === 1) return hit[0];
  throw new Stop(4, hit.length ? `カード ${card.n} のブランチが複数あります (${hit.join("・")})。--branch で指してください` : `カード ${card.n} のブランチが手元にありません。--branch で指してください (確かめられないので、止めたままです)`);
}

export async function recheckNoChange(pos, opt) {
  if (pos.length !== 1) throw new Stop(2, "使い方: harbor.mjs trace nochange <番号|HB-番号> [--branch ブランチ]");
  const card = cardArg(pos[0], "カード");
  const conv = needConv(), token = needToken();
  const root = gitTry(process.cwd(), "rev-parse", "--show-toplevel");
  if (!root) throw new Stop(2, "git のリポジトリの中で実行してください");
  // 統合のブランチは、窓口の確かめの口 (verify) から読む
  const t = await callOnce("POST", "/api/agent/verify", { conversationId: conv, op: "target" }, token);
  if (t.status !== 200) throw refuse(t.status, "統合のブランチを読めません", t.data);
  const integration = t.data.integration;
  if (!integration) throw new Stop(4, "統合のブランチが分かりません");
  const branch = branchOf(root, card, opt.branch);
  if (gitTry(root, "remote", "get-url", "origin") !== null) gitTry(root, "fetch", "--quiet", "origin", `+refs/heads/${integration}:refs/remotes/origin/${integration}`);
  const into = [`refs/remotes/origin/${integration}`, `refs/heads/${integration}`].map((r) => gitTry(root, "rev-parse", "--verify", "-q", `${r}^{commit}`)).find(Boolean);
  if (!into) throw new Stop(4, `統合のブランチ ${integration} が手元にありません。確かめられないので、止めたままです`);
  const r = checkNoChange(root, { number: card.n, branch }, into, integration);
  if (!r.ok) throw new Stop(4, `変更が無いと確かめられません (止めたままです): ${mask(r.why)}`);
  const res = await tracePost(conv, token)({ nochange: [{ number: card.n, head: r.head, into, branch, created: r.created }] });
  if (res.status !== 200) throw refuse(res.status, "印を送れません", res.data);
  // server の答え (文字の JSON か配列): [{ number, ok, why, already }]
  let rows = res.data?.nochange;
  try { if (typeof rows === "string") rows = JSON.parse(rows); } catch { rows = null; }
  const mine = Array.isArray(rows) ? rows.find((x) => Number(x.number) === card.n) : null;
  if (!mine) throw new Stop(4, "印を付けられませんでした (harbor が受けませんでした。ブランチの名前か先頭が正しくありません)");
  if (!mine.ok) throw new Stop(4, `印を付けられませんでした (止めたままです): ${mask(String(mine.why ?? "理由が返りませんでした"))}`);
  console.log(mine.already
    ? `harbor: カード ${card.ref ?? card.n} は、この先頭 (${r.head.slice(0, 7)}) で確かめ済みです。印は増やしていません`
    : `harbor: カード ${card.ref ?? card.n} は、git で変更が無いことを確かめ直しました (${branch} の先頭 ${r.head.slice(0, 7)} は ${integration} ${into.slice(0, 7)} に入っています)。カードの経過に残しました`);
}
