// 取り込む変更が無いカードを確かめる (カード HB-839・docs/handwritten/c839-nochange-merge.md)。
// コードを直さないカード (証跡を集めるなど) は取り込みの commit ができず、成果物が残らない。回収に失敗したカードと分けるために、
// 取り込みの報告の頭に印を付ける (server の納品の確定が読む)。確かめられないときは false (確定を止める側に倒す)
import { execFileSync } from "node:child_process";
import { refOf } from "./_base.mjs";
import { gitIn, gitTry } from "./_git.mjs";
import { branchHead } from "./_merge-work.mjs";

export const NO_CHANGE_MARK = "取り込む変更が無いことを確かめた: ";

// reflog の 1 行が、ブランチで commit を作った記録か (早送り・reset・作り直しは違う)
const madeCommit = (s) => /^(commit|cherry-pick|revert|am|rebase)\b/.test(s) || (/^(merge|pull)\b/.test(s) && !s.endsWith("Fast-forward"));

// 次の全部を満たすとき true。
// 1. ブランチの先頭が、取り込み前の統合のブランチ before に入っている (入れても何も増えない)
// 2. 先頭が before か基のブランチの first-parent の並びにある (ブランチに自分の commit が無い。前に --no-ff で入ったブランチは並びに無い)
// 3. ブランチの reflog が作成から残っていて、ブランチで commit を作った記録が無い (commit を積んで統合のブランチへ早送りで送った形は 2 を通る)
// 4. before に、このカードの取り込みの commit が無い (前の取り込みの回収に失敗したカードを、変更無しにしない)
export function noChange(root, c, before, base) {
  try {
    const head = branchHead(root, c.branch);
    if (!head || gitTry(root, "merge-base", "--is-ancestor", head, before) === null) return false;
    const moves = gitIn(root, "reflog", "show", "--format=%gs", `refs/heads/${c.branch}`, "--").split("\n"); // 新しい順
    if (!moves.at(-1).startsWith("branch: Created from") || moves.some(madeCommit)) return false;
    const subject = new RegExp(`^統合: カード (?:[A-Za-z][A-Za-z0-9]*-)?${Number(c.number)} `);
    if (gitIn(root, "log", "--merges", `--grep=統合: カード .*${Number(c.number)} `, "--format=%s", before).split("\n").some((s) => subject.test(s))) return false;
    const onChain = (ref) => execFileSync("git", ["-C", root, "rev-list", "--first-parent", ref], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 256 * 1024 * 1024 }).split("\n").includes(head);
    return [before, `refs/remotes/origin/${base}`, `refs/heads/${base}`].some((ref) => gitTry(root, "rev-parse", "--verify", "-q", `${ref}^{commit}`) !== null && onChain(ref));
  } catch {
    return false;
  }
}
// 取り込みの報告の文。印は頭に付ける (長くて切れても残る)
export const noChangeSummary = (root, c, before, base, summary) => (noChange(root, c, before, base) ? `${NO_CHANGE_MARK}${summary}` : summary);
