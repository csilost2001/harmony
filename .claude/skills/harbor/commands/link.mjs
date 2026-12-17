// harbor.mjs のコマンド
//   node harbor.mjs link <issue|pr|branch|topic> <参照> [--url URL]        自分のカードに関連を足す
//   node harbor.mjs link pr <PR の番号> --card <HB-番号> --branch <ブランチ> [--url URL] [--as-proxy]   窓口・全体。回の無いカードに PR と枝を結ぶ (HB-749。card link-pr と同じ)
import { Stop, parse, refuse } from "./_base.mjs";
import { needToken, needConv, call } from "./_net.mjs";
import { cmdCardLinkPr } from "./card.mjs";

const LINK_KINDS = ["issue", "pr", "branch", "topic"];

export async function cmdLink(args) {
  const { pos, opt } = parse(args, ["url", "card", "branch"], ["as-proxy"]);
  const [kind, ref] = pos;
  // --card があれば、回の無いカードに窓口・全体が結ぶ形 (自分の回のカードではない)
  if (opt.card !== undefined) {
    if (kind !== "pr" || !ref) throw new Stop(2, "使い方: harbor.mjs link pr <PR の番号> --card <HB-番号> --branch <ブランチ> [--url URL]");
    return cmdCardLinkPr([String(opt.card), "--pr", ref, ...(opt.branch !== undefined ? ["--branch", String(opt.branch)] : []), ...(opt.url ? ["--url", String(opt.url)] : []), ...(opt["as-proxy"] ? ["--as-proxy"] : [])]);
  }
  if (!LINK_KINDS.includes(kind)) throw new Stop(2, `関連の種類は ${LINK_KINDS.join(" / ")} のどれかです`);
  if (!ref) throw new Stop(2, "参照 (課題の番号・PR の番号・ブランチ名・議題の名前) が要ります");
  const conv = needConv(), token = needToken();
  const body = { conversationId: conv, kind, ref };
  if (opt.url) body.url = opt.url;
  const r = await call("POST", "/api/agent/link", body, token);
  if (r.status !== 200) throw refuse(r.status, "関連を足せません", r.data);
  console.log(`harbor: 関連を足しました (${kind} ${ref})`);
}

export const usage = 'link <issue|pr|branch|topic> <参照> / link pr <PR の番号> --card <番号> --branch <ブランチ>';
