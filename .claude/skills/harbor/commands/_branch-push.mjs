// カードの枝を GitHub に出す (カード HB-1031・docs/handwritten/c1031-branch-push.md)。
// report done・blocked が、報告の前に呼ぶ (報告のあとは回が閉じて、結果を残せない)。送れなくても報告は止めない。
// 送るのは早送りだけ (force はどこにも書かない)。使うのは、この PC の今の git と gh のログインだけ
import { spawnSync } from "node:child_process";
import { gitRun } from "./_git.mjs";
import { mask, ruleOf } from "./_mask.mjs";
import { callOnce } from "./_net.mjs";

/** origin の URL から GitHub の owner/repo を読む。github.com と言い切れなければ null (ssh の別名・ほかの置き場・手元の道) */
export function githubRepo(url) {
  const m = /^(?:https:\/\/(?:[^@/\s]*@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/i.exec(url);
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

/** 確かめと送りの全部を合わせた上限 (窓口の条件: 60 秒まで)。過ぎたら送らずに報告する。試験は環境で短くできる (延ばせない) */
const LIMIT_MS = 60_000;
const limitMs = () => Math.min(LIMIT_MS, Number(process.env.HARBOR_PUSH_LIMIT_MS) || LIMIT_MS);
/** 知らせに書く、当たった所の数の上限 */
const MAX_PLACES = 10;
class Late extends Error {}

/** 当たった行の番号 (並びの中・0 始まり) と規則の名前。伏せ字は行の数を変えないので、伏せた行がそのまま当たった行 */
function hitsIn(lines) {
  const text = lines.join("\n"), masked = mask(text);
  if (masked === text) return [];
  const count = (l) => l.split("[伏せた]").length;
  const out = masked.split("\n");
  const hits = out.length === lines.length ? lines.flatMap((l, i) => (l !== out[i] && count(out[i]) > count(l) ? [i] : [])) : [];
  return (hits.length ? hits : [0]).map((i) => ({ i, rule: ruleOf(lines[i]) }));
}

/** git log --cc -p の出力から、秘密らしい値のある所 { commit, file, line, rule } を返す (値は返さない)。commit を 1 つずつ、その文と、どの親にも無かった行を見る */
export function secretPlaces(log) {
  const parts = new Map(); // commit とファイル → { commit, file, lines, at }
  const add = (commit, file, line, at) => {
    const key = `${commit} ${file}`;
    const p = parts.get(key) ?? parts.set(key, { commit, file, lines: [], at: [] }).get(key);
    p.lines.push(line); p.at.push(at);
  };
  let sha = "", file = "", inMessage = false, parents = 0, at = 0;
  for (const line of log.split("\n")) {
    if (line.startsWith("\0C")) { sha = line.slice(2, 14); inMessage = true; parents = 0; at = 0; continue; }
    if (line.startsWith("\0D")) { inMessage = false; continue; }
    if (inMessage) { add(sha, "commit の文", line, ++at); continue; }
    const hunk = /^(@@+) .*\+(\d+)(?:,\d+)? \1/.exec(line);
    if (hunk) { parents = hunk[1].length - 1; at = Number(hunk[2]); continue; }
    if (line.startsWith("diff ")) { parents = 0; continue; }
    if (!parents) { if (line.startsWith("+++ ")) file = line.slice(4).replace(/^b\//, "").replace(/\t$/, ""); continue; }
    const marks = line.slice(0, parents);
    if (marks === "+".repeat(parents)) add(sha, file, line.slice(parents), at);
    if (!marks.includes("-") && !marks.startsWith("\\")) at++;
  }
  return [...parts.values()].flatMap((p) => hitsIn(p.lines).map(({ i, rule }) => ({ commit: p.commit, file: mask(p.file), line: p.at[i], rule })));
}

/** 枝を送る。{ commit } か { reason, places? } を返す (reason は server の branch-push-reasons.ts の名前) */
export function pushBranch(dir, plan) {
  const until = Date.now() + limitMs();
  const left = () => { const ms = until - Date.now(); if (ms <= 0) throw new Late(); return ms; };
  try { return checkAndPush(dir, plan, left); } catch (e) { if (e instanceof Late) return { reason: "timeout" }; throw e; }
}

function checkAndPush(dir, { branch, protect }, left) {
  let env = {};
  const git = (args, opt) => {
    const r = gitRun(dir, ["--no-replace-objects", ...args], { env, timeout: left(), ...opt });
    if (r.late) throw new Late();
    return r;
  };
  const line = (...args) => { const r = git(args); return r.ok ? r.out.trim() : null; };
  // ssh の合言葉や、知らない相手の確かめで、入力を待たない (利用者が ssh の命令を決めていれば、それを変えない)
  if (!process.env.GIT_SSH_COMMAND && !process.env.GIT_SSH && !line("config", "core.sshCommand")) env = { GIT_SSH_COMMAND: "ssh -oBatchMode=yes" };

  if (!branch || line("symbolic-ref", "--short", "HEAD") !== branch) return { reason: "other-branch" };
  if (["main", "master", ...protect].includes(branch)) return { reason: "protected" };
  const head = line("rev-parse", "--verify", "HEAD^{commit}");
  if (!head) return { reason: "uncheckable" };

  // 送り先 (pushurl・書き換えの設定のあとの URL) と読む先が、同じ 1 つの GitHub のリポジトリであること
  const urls = [line("remote", "get-url", "--all", "origin"), line("remote", "get-url", "--push", "--all", "origin")];
  const repo = urls[0] && urls[1] ? githubRepo(urls[1]) : null;
  if (!repo || githubRepo(urls[0]) !== repo) return { reason: "unknown-visibility" };
  const gh = spawnSync("gh", ["api", "--hostname", "github.com", `repos/${repo}`, "--jq", ".visibility"], { encoding: "utf8", timeout: left(), stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, GH_PROMPT_DISABLED: "1" } });
  if (gh.error?.code === "ETIMEDOUT") throw new Late();
  const visibility = gh.status === 0 && !gh.error ? gh.stdout.trim() : "";
  if (visibility !== "private") return { reason: visibility ? "public" : "unknown-visibility" };

  // origin にいまある枝。手元の控え (refs/remotes) は古いことがあるので使わない
  const remote = git(["ls-remote", "--symref", "origin"]);
  if (!remote.ok) return { reason: "unreachable" };
  const refs = new Map();
  for (const l of remote.out.split("\n")) {
    const main = /^ref: refs\/heads\/(\S+)\tHEAD$/.exec(l);
    if (main && main[1] === branch) return { reason: "protected" };
    const m = /^([0-9a-f]{40,64})\t(\S+)$/.exec(l);
    if (m) refs.set(m[2], m[1]);
  }
  const there = refs.get(`refs/heads/${branch}`);
  if (there === head) return { commit: head };
  if (there && !git(["merge-base", "--is-ancestor", there, head]).ok) return { reason: "not-fast-forward" };

  // origin に無い commit の全部 (あとで消した値も履歴に残って送られるので、最後の差分だけでなく 1 つずつ見る)
  const known = git(["cat-file", "--batch-check=%(objecttype) %(objectname)"], { input: [...new Set(refs.values())].join("\n") + "\n" });
  if (!known.ok) return { reason: "uncheckable" };
  const have = known.out.split("\n").flatMap((l) => /^(?:commit|tag) ([0-9a-f]+)$/.exec(l)?.[1] ?? []);
  const log = git(["-c", "log.showRoot=true", "-c", "core.quotePath=false", "log", "--stdin", "--format=%x00C%H%n%B%x00D", "--cc", "-p", "-U0", "--text", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--no-relative", "--submodule=short", "--no-show-signature", "--src-prefix=a/", "--dst-prefix=b/"],
    { input: [head, ...have.map((s) => `^${s}`)].join("\n") + "\n" });
  if (!log.ok) return { reason: "uncheckable" };
  const places = secretPlaces(log.out);
  if (places.length) return { reason: "secret", places };

  const pushed = git(["push", "--no-follow-tags", "--recurse-submodules=no", "origin", `${head}:refs/heads/${branch}`]);
  if (pushed.ok) return { commit: head };
  if (/non-fast-forward|fetch first/.test(pushed.err)) return { reason: "not-fast-forward" };
  return { reason: /\[(?:remote )?rejected\]|denied|error: 403/i.test(pushed.err) ? "rejected" : "unreachable" };
}

/** 設定が入なら送り、結果を harbor に残す。何が起きても投げない (報告を止めない) */
export async function pushCardBranch(conv, token, dir = process.cwd()) {
  try {
    // 古い server (口が無い) は 404。そのときは送らない
    const plan = await callOnce("POST", "/api/agent/branch-push", { conversationId: conv }, token);
    if (plan.status !== 200 || plan.data?.push !== true) return;
    const { places = [], ...result } = pushBranch(dir, { branch: plan.data.branch, protect: plan.data.protect ?? [] });
    const kept = await callOnce("POST", "/api/agent/branch-push/result", { conversationId: conv, ...result, ...(places.length ? { places: places.slice(0, MAX_PLACES), found: places.length } : {}) }, token);
    console.log(result.commit
      ? `harbor: カードの枝 ${plan.data.branch} を GitHub に出しました (先頭 ${result.commit.slice(0, 12)})`
      : `harbor: カードの枝は GitHub に出していません (${result.reason})。報告はそのまま送ります${places.length ? `。秘密らしい値のある所 (${places.length} か所): ${places.slice(0, MAX_PLACES).map((p) => `${p.commit} ${p.file} ${p.line} 行目 (${p.rule})`).join("・")}` : ""}`);
    if (kept.status !== 200) process.stderr.write("harbor: 枝を出した結果を harbor に残せませんでした\n");
  } catch (e) {
    process.stderr.write(`harbor: カードの枝を GitHub に出す所で止まりました。報告はそのまま送ります (${mask(e?.message ?? e)})\n`);
  }
}
