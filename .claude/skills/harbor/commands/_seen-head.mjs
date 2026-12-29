// 報告に付ける「見た commit」(カード HB-1078・docs/handwritten/c1078-seen-commit.md)。作業フォルダの git から読むだけで、人や AI には打たせない
import { gitTry } from "./_git.mjs";
import { uncommitted } from "./_done-check.mjs";

/** 先頭の commit (40 桁)。commit していない変更が残っている・git が読めないときは null (見た中身が commit と違うかもしれない) */
export function seenHead(dir = process.cwd()) {
  const files = uncommitted(dir);
  if (!files || files.length) return null;
  const sha = gitTry(dir, "rev-parse", "--verify", "HEAD^{commit}");
  return /^[0-9a-f]{40}$/.test(sha ?? "") ? sha : null;
}
