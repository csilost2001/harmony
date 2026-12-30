// merge --verify-only (手で入れた版の確かめ)・merge --verify-head (窓口が GitHub でマージする PR の先頭の確かめ)
import path from "node:path";
import { Stop, mask, refuse } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";
import { gitIn, gitTry } from "./_git.mjs";
import { seenHead } from "./_seen-head.mjs";
import { failureNote } from "./_merge-ngdetail.mjs";
import { takeMergeLock, setup, verify, prepareIntegration, dropDirs, dropWorktree, sweepLeftovers } from "./_merge-work.mjs";

// ---- 手で入れた版の確かめ (カード HB-497・docs/flow-dead-ends.md A6)。取り込みの係の代わりに窓口・全体が、統合のブランチの先頭を
// 取り込みと同じ確かめで流し、通ったら「確かめが通った」記録を残す (見張りはそれで上げ直す)。何も commit・送らない
async function begin() {
  const conv = needConv(), token = needToken();
  const post = async (data, what) => {
    const r = await callOnce("POST", "/api/agent/verify", { conversationId: conv, ...data }, token);
    if (r.status === 404 && r.data?.code === "404-not-coordinator") throw new Stop(4, `${what}: この会話はプロジェクトの窓口でも全体でもありません`);
    if (r.status !== 200) throw refuse(r.status, what, r.data);
    return r.data;
  };
  const m = await post({ op: "target" }, "確かめの相手を読めません");
  if (!String(m.verify || "").trim()) throw new Stop(4, "確かめのコマンドが無いので、確かめられません");
  let common;
  try { common = gitIn(process.cwd(), "rev-parse", "--path-format=absolute", "--git-common-dir"); }
  catch { throw new Stop(2, "git のリポジトリの中で実行してください"); }
  return { post, m, common, root: path.basename(common) === ".git" ? path.dirname(common) : common };
}

// 確かめの前の準備 (カード HB-1141)。確かめるのは commit だけを出した場所なので、部品 (node_modules など) はここで入れる。準備が空・返さない古い server なら何もしない。
// 落ちたら、準備で落ちたと分かる文を出して false (確かめは流さない)
async function prepared(m, what, tmp, sha, name) {
  const commands = Array.isArray(m.setup) ? m.setup : [];
  if (!commands.length) return true;
  const log = path.join(process.cwd(), ".tmp", "logs", `${name}-setup.log`);
  console.log(`harbor: 先に、準備のコマンドを ${commands.length} 個流します。出力は ${log}`);
  const ng = await setup(commands, tmp, sha, log);
  if (!ng) return true;
  if (ng.tail) console.log(ng.tail);
  console.log(`harbor: ${what} の準備が NG です (${ng.line})。確かめは流さず、記録も残していません`);
  process.exitCode = 5;
  return false;
}

// ---- 窓口が GitHub でマージする PR の先頭の確かめ (カード HB-1078・docs/handwritten/c1078-seen-commit.md)。版は打たせず、今のフォルダの git から読む。
// 流すのは、その commit だけを出した一時の作業場所。通ったときだけ、40 桁で記録する
export async function verifyHead(pos, only) {
  if (pos.length || only) throw new Stop(2, "使い方: harbor.mjs merge --verify-head (版は付けない。確かめる commit を出したフォルダで打つ)");
  const { post, m, common, root } = await begin();
  const sha = seenHead();
  if (!sha) throw new Stop(4, "commit していない変更が残っているので、確かめられません。commit するか片付けてから、もう一度打ってください");
  // 差分の起点が無い・空だと、関わる試験だけを流す確かめが 0 本のまま通る。分からなければ、流さずに断る
  if (!m.baseBranch) throw new Stop(4, "harbor が基のブランチを返さないので、確かめる範囲が分かりません (harbor の server が古い)。記録は残していません");
  const base = gitTry(root, "merge-base", sha, `refs/remotes/origin/${m.baseBranch}`);
  if (!base) throw new Stop(4, `基のブランチ origin/${m.baseBranch} との分かれ目が読めないので、確かめる範囲が分かりません。git fetch origin ${m.baseBranch}:refs/remotes/origin/${m.baseBranch} で取り寄せてから、もう一度打ってください。記録は残していません`);
  if (base === sha) throw new Stop(4, `${sha.slice(0, 7)} は、もう origin/${m.baseBranch} に入っています。確かめる差分がありません`);
  const release = await takeMergeLock(path.join(common, "harbor-merge.lock"), "commit の確かめ");
  process.on("exit", release);
  let tmp = null, traceDir = null;
  try {
    sweepLeftovers(root);
    tmp = path.join(path.dirname(root), `${path.basename(root)}-wt`, `harbor-verify-${process.pid}`);
    gitIn(root, "worktree", "add", "-q", "--detach", tmp, sha);
    const log = path.join(process.cwd(), ".tmp", "logs", "verify-head.log");
    console.log(`harbor: ${sha.slice(0, 7)} を確かめます (差分は ${base.slice(0, 7)} から)。出力は ${log}`);
    if (!(await prepared(m, sha.slice(0, 7), tmp, sha, "verify-head"))) return;
    const v = await verify(m.verify, tmp, { HARBOR_VERIFY_REF: sha, HARBOR_INTEGRATION: m.integration, HARBOR_VERIFY_BASE: base }, log);
    traceDir = v.traceDir;
    if (!v.ok) {
      console.log(v.tail.map(mask).join("\n"));
      console.log(`harbor: ${sha.slice(0, 7)} の確かめが NG です (${v.line})。記録は残していません`);
      process.exitCode = 5;
      return;
    }
    await post({ op: "head", sha }, "確かめの記録を残せません");
    console.log(`harbor: ${sha} の確かめが通ったことを残しました`);
  } finally {
    if (tmp) dropWorktree(root, tmp);
    if (traceDir) dropDirs([traceDir]);
    release();
  }
}

export async function verifyOnly(pos) {
  if (pos.length > 1) throw new Stop(2, "使い方: harbor.mjs merge --verify-only [版]");
  const { post, m, common, root } = await begin();
  const release = await takeMergeLock(path.join(common, "harbor-merge.lock"), "手で入れた版の確かめ");
  process.on("exit", release);
  let tmp = null, traceDir = null;
  try {
    sweepLeftovers(root);
    const p = prepareIntegration(root, { integration: m.integration, base: m.integration });
    if (p.blocked) throw new Stop(4, p.blocked);
    const sha = p.remote || p.before;
    if (p.remote && p.remote !== p.before) throw new Stop(4, `手元の ${m.integration} に、送っていないコミットがあります`);
    if (pos[0] && gitTry(root, "rev-parse", "--verify", "-q", `${pos[0]}^{commit}`) !== sha) throw new Stop(4, `確かめられるのは ${m.integration} の先頭 (${sha.slice(0, 7)}) だけです`);
    // 関わる試験の範囲は、確かめ済みのいちばん新しい版からの差分。分からなければ、先頭の 1 つ前から
    const seen = m.base ? gitTry(root, "rev-parse", "--verify", "-q", `${m.base}^{commit}`) : null;
    const base = seen && gitTry(root, "merge-base", "--is-ancestor", seen, sha) !== null ? seen : gitTry(root, "rev-parse", "--verify", "-q", `${sha}^1`) || sha;
    tmp = path.join(path.dirname(root), `${path.basename(root)}-wt`, `harbor-verify-${process.pid}`);
    gitIn(root, "worktree", "add", "-q", "--detach", tmp, sha);
    const log = path.join(process.cwd(), ".tmp", "logs", "verify-only.log");
    console.log(`harbor: ${m.integration} の先頭 (${sha.slice(0, 7)}) を確かめます (差分は ${base.slice(0, 7)} から)。出力は ${log}`);
    if (!(await prepared(m, `${m.integration} (${sha.slice(0, 7)})`, tmp, sha, "verify-only"))) return;
    const v = await verify(m.verify, tmp, { HARBOR_VERIFY_REF: sha, HARBOR_INTEGRATION: m.integration, HARBOR_VERIFY_BASE: base }, log);
    traceDir = v.traceDir;
    if (!v.ok) {
      console.log(v.tail.map(mask).join("\n"));
      console.log(`harbor: ${m.integration} (${sha.slice(0, 7)}) の確かめが NG です (${v.line})${failureNote(root, "verify-only", log)}`);
      process.exitCode = 5;
      return;
    }
    await post({ op: "record", sha }, "確かめの記録を残せません");
    console.log(`harbor: 確かめが通ったことを残しました (${m.integration} ${sha.slice(0, 7)})。上げ直しの見張りが、この版で上げ直します`);
  } finally {
    if (tmp) dropWorktree(root, tmp);
    if (traceDir) dropDirs([traceDir]);
    release();
  }
}
