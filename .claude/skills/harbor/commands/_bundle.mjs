// 課題をまとめたカードの、課題ごとの答えと「次のカードへ回す」(カード HB-1146・docs/handwritten/c1146-card-bundle.md)
//   node harbor.mjs report left --issue <番号|HB-番号> --summary "<訳>"     作業の回: 1 枚では無理な課題を、次のカードへ回す
//   node harbor.mjs review <ok|ng> --issue <番号>=ok --issue "<番号>=left|<訳>"   レビューの回: 課題ごとに答える (review.mjs)
import { gitTry } from "./_git.mjs";
import { Stop, cutText, mask, parse, refuse } from "./_base.mjs";
import { needToken, needConv, call } from "./_net.mjs";

const MAX_NOTE = 500;

/** "221=ok"・"222=left|訳"・"HB-12=ok" */
export function parseIssue(v) {
  const m = /^\s*#?([A-Za-z0-9-]+)\s*=\s*(ok|left)\s*(?:\|([\s\S]*))?$/.exec(String(v));
  const note = cutText(mask(m?.[3] ?? "").trim(), MAX_NOTE);
  if (!m || (m[2] === "left" && !note)) throw new Stop(2, '--issue は "<番号>=ok" か "<番号>=left|<残った訳>" の形です');
  return { issue: m[1], verdict: m[2], note };
}

/** レビューの結果より先に、課題ごとの答えを出す。まとめたカードで答えが足りなければ、ここで断られる (レビューの結果は送らない)。
 *  口の無い古い server では、答えを付けていないときだけ、今までどおり進む */
export async function sendVerdicts(verdict, issues, conv, token) {
  const r = await call("POST", "/api/agent/bundle/verdicts", { conversationId: conv, verdict, issues }, token);
  if (r.status === 404 && !issues.length) return;
  if (r.status !== 200) throw refuse(r.status, "課題ごとの答えを出せません (レビューの結果は、まだ送っていません)", r.data);
}

export async function cmdReportLeft(args) {
  const { pos, opt } = parse(args, ["issue", "summary"]);
  if (pos.length || !opt.issue || !opt.summary) throw new Stop(2, '使い方: harbor.mjs report left --issue <番号> --summary "<1 枚では無理な訳>"');
  const r = await call("POST", "/api/agent/bundle/left", { conversationId: needConv(), issue: String(opt.issue), summary: cutText(mask(opt.summary), MAX_NOTE) }, needToken());
  if (r.status !== 200) throw refuse(r.status, "次のカードへ回せません", r.data);
  console.log(`harbor: ${r.data?.issue ? `課題 #${r.data.issue}` : r.data?.ref} を次のカードへ回しました (残り ${r.data?.left} 件)。この課題の変更は、枝に残さないでください。続きを進めてください`);
}

/** この枝の分かれ目 (いちばん近い統合のブランチとの)。分からなければ undefined */
function branchPoint(dir) {
  const bases = ["origin/harbor/main", "origin/HEAD", "origin/main"].map((b) => gitTry(dir, "merge-base", "HEAD", b)).filter(Boolean)
    .map((sha) => ({ sha, ahead: Number(gitTry(dir, "rev-list", "--count", `${sha}..HEAD`) ?? Infinity) })).sort((a, b) => a.ahead - b.ahead);
  return bases[0]?.sha;
}

/** この枝で変えたファイル。動いているほかのカードとの重なりを、マージの前に知らせるのに使う (課題 #239)。分からなければ null */
export function diffFiles(dir = process.cwd()) {
  const from = branchPoint(dir);
  const out = from && gitTry(dir, "-c", "core.quotePath=false", "diff", "--name-only", "--no-renames", from, "HEAD");
  return out === null || out === undefined ? null : out.split("\n").filter(Boolean).slice(0, 5000);
}

/** この枝で変えた行数 (足した行 + 消した行)。分からなければ null */
export function diffLines(dir = process.cwd()) {
  const from = branchPoint(dir);
  const out = from && gitTry(dir, "diff", "--shortstat", from, "HEAD");
  if (out === null || out === undefined) return null;
  return [...out.matchAll(/(\d+) (?:insertion|deletion)/g)].reduce((n, m) => n + Number(m[1]), 0);
}

/** まとめ方を比べる表のために、変えた行数を残す。残せなくても報告は済んでいる */
export async function sendSize(conv, token) {
  try {
    const lines = diffLines();
    if (lines !== null) await call("POST", "/api/agent/bundle/size", { conversationId: conv, lines, files: diffFiles() ?? undefined }, token);
  } catch { /* 表に「無い」と出るだけ */ }
}
