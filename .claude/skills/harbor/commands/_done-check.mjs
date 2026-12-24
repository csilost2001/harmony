// report done の前の確かめ (カード HB-1063・docs/handwritten/c1063-done-check.md)。
// commit し忘れた変更と、差し戻しのあと動いていない先頭を、レビューへ出す前に断る。
// 見分けられないとき (git が読めない・show が読めない・前の done の控えが無い) は、断らずに通す
import fs from "node:fs";
import path from "node:path";
import { SHORT_SUMMARY, cutText, mask, refuse } from "./_base.mjs";
import { gitRun, gitTry } from "./_git.mjs";
import { call } from "./_net.mjs";

/** 書きかけに数えないもの: git に載せない置き場と、開くだけで変わる生成物 (後ろの 2 つは server の branch-ready.ts と同じ) */
const IGNORE = ["**/.tmp*/**", "**/.harbor-attach/**", ".claude/harbor-gate/**", ".claude/settings.local.json", ".claude/worktrees/**", "**/next-env.d.ts", "server/runtime-context-report.md"];
/** 変更を出さないカードの種類 (調べる・質問) */
const NO_CHANGE_KINDS = ["research", "question"];
const WORK_ROLES = ["work", "implement", "fix"];
const MAX_FILES = 20;

/** commit していない変更の並び [{ file, isNew }]。読めなければ null */
export function uncommitted(dir) {
  const r = gitRun(dir, ["--no-optional-locks", "status", "--porcelain=v1", "-z", "-uall", "--no-renames", "--", ":(top)", ...IGNORE.map((p) => `:(top,exclude,glob)${p}`)]);
  if (!r.ok) return null;
  return r.out.split("\0").filter(Boolean).map((l) => ({ file: l.slice(3), isNew: l.startsWith("??") }));
}

/** この枝だけにある commit があるか。無ければ、もともと commit を出していないカード (報告だけ) */
function hasOwnCommits(dir, branch) {
  const n = gitTry(dir, "rev-list", "--count", "HEAD", "--not", `--exclude=${branch}`, "--branches", `--exclude=*/${branch}`, "--remotes");
  return n !== null && n !== "0";
}

// 前に受け取られた done の控え { branch, head, round }。作業場所ごとの git の置き場に書く (作業の中身には出ない)
const memoFile = (dir) => path.join(gitTry(dir, "rev-parse", "--absolute-git-dir"), "harbor-done.json");
const readMemo = (dir) => { try { return JSON.parse(fs.readFileSync(memoFile(dir), "utf8")); } catch { return null; } };

/** 作業の回でない・見分けられないなら null。problem があれば断る (short は経過に残す短い形) */
export async function checkDone(conv, token, dir = process.cwd()) {
  const head = gitTry(dir, "rev-parse", "--verify", "HEAD^{commit}");
  if (!head) return null;
  const r = await call("POST", "/api/agent/show", { conversationId: conv }, token);
  const { card, role, findings } = (r.status === 200 && r.data) || {};
  if (!card || !WORK_ROLES.includes(role) || NO_CHANGE_KINDS.includes(card.kind)) return null;
  const branch = gitTry(dir, "rev-parse", "--abbrev-ref", "HEAD");
  const round = Math.max(0, ...(findings ?? []).map((f) => Number(f.round) || 0));
  const now = { dir, branch, head, round };

  const files = uncommitted(dir) ?? [];
  const memo = readMemo(dir);
  // 前の done のあとに新しい指摘が来たのに、先頭が同じ。窓口の条件だけで戻った回は、指摘の往復 (round) が増えないので当たらない
  const still = memo?.branch === branch && memo.head === head && round > memo.round && hasOwnCommits(dir, branch);
  if (!files.length && !still) return now;

  const lines = [], short = [];
  if (files.length) {
    const names = files.slice(0, MAX_FILES).map((f) => `- ${mask(f.file)}${f.isNew ? " (まだ git に入っていない)" : ""}`);
    if (files.length > MAX_FILES) names.push(`- ほか ${files.length - MAX_FILES} 件`);
    lines.push(`commit していない変更が ${files.length} 件あります。出すものは commit し、要らないものは片付けてください:`, ...names);
    short.push(`commit していない変更 ${files.length} 件: ${files.map((f) => f.file).join("・")}`);
  }
  if (still) {
    lines.push(`差し戻しのあと、先頭の commit (${head.slice(0, 12)}) が動いていません。指摘を直して commit してください (指摘は show で読めます)`);
    short.push(`先頭 ${head.slice(0, 12)} は差し戻しの前のまま`);
  }
  return { ...now, short: short.join("。"), problem: ["done はまだ送っていません。", ...lines, 'そのあと、もう一度 report done を送ってください。このままで正しいときだけ、report done に --as-is "<理由>" を付けると通ります (理由は経過に残ります)'].join("\n") };
}

/** 断る形のまま通すときの理由を、経過に残す。残せなければ done も送らない */
export async function keepAsIs(conv, token, reason, short) {
  const summary = cutText(mask(`そのまま done を出す: ${cutText(reason, 180)} (${short})`), SHORT_SUMMARY);
  const r = await call("POST", "/api/agent/report", { conversationId: conv, kind: "progress", summary }, token);
  if (r.status !== 200) throw refuse(r.status, "--as-is の理由を経過に残せません", r.data);
}

/** 受け取られた done の先頭と指摘の往復を控える。書けなくても報告は済んでいる */
export function rememberDone({ dir, branch, head, round }) {
  try { fs.writeFileSync(memoFile(dir), JSON.stringify({ branch, head, round })); } catch { /* 次の done で比べないだけ */ }
}
