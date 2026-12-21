// merge --verify-only (手で入れた版の確かめ)
import path from "node:path";
import { Stop, mask, refuse } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";
import { gitIn, gitTry } from "./_git.mjs";
import { failureNote } from "./_merge-ngdetail.mjs";
import { takeMergeLock, verify, prepareIntegration, dropDirs, sweepLeftovers } from "./_merge-work.mjs";

// ---- 手で入れた版の確かめ (カード HB-497・docs/flow-dead-ends.md A6)。取り込みの係の代わりに窓口・全体が、統合のブランチの先頭を
// 取り込みと同じ確かめで流し、通ったら「確かめが通った」記録を残す (見張りはそれで上げ直す)。何も commit・送らない
export async function verifyOnly(pos) {
  if (pos.length > 1) throw new Stop(2, "使い方: harbor.mjs merge --verify-only [版]");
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
  const root = path.basename(common) === ".git" ? path.dirname(common) : common;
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
    if (tmp) gitTry(root, "worktree", "remove", "--force", tmp);
    if (traceDir) dropDirs([traceDir]);
    release();
  }
}
