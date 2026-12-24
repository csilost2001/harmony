// harbor.mjs のコマンド
//   node harbor.mjs evidence collect --sha <commit> [--dry-run [--command "…"]]   指した commit で設定 evidence.command を流し、証跡 (JUnit・lcov・CycloneDX・OSV) と、試験の台帳の結果を送る (カード 463・HB-1094)
//   node harbor.mjs evidence rehearse --sha <commit の 40 桁> -- <稽古の命令>   反映の前の稽古を流し、結果を版つきで残す (許可の頁に出るだけ。まとめの試験の代わりにはならない。HB-1081)
import path from "node:path";
import { Stop, mask, parse } from "./_base.mjs";
import { needToken, call, tracePost } from "./_net.mjs";
import { gitTry } from "./_git.mjs";

// ---- 納品の証跡の回収 (カード 463・docs/delivery-bundle.md 1.1)
const EVIDENCE_USAGE = "使い方: harbor.mjs evidence collect --sha <commit> [--dry-run [--command \"…\"]] / harbor.mjs evidence rehearse --sha <commit の 40 桁> -- <稽古の命令 (40 桁を入れる)>";

/** 稽古: 命令に版の 40 桁が 1 つの語として入っていることを確かめてから流す。版と終わり方は、この道具が見た値だけを送る */
async function rehearse(args) {
  const cut = args.indexOf("--");
  const { pos, opt } = parse(cut < 0 ? args : args.slice(0, cut), ["sha"]);
  const argv = cut < 0 ? [] : args.slice(cut + 1);
  if (pos.length || !argv.length || !/^[0-9a-f]{40}$/.test(String(opt.sha ?? ""))) throw new Stop(2, EVIDENCE_USAGE);
  const root = gitTry(process.cwd(), "rev-parse", "--show-toplevel");
  if (!root) throw new Stop(2, "git のリポジトリの中で実行してください");
  if (gitTry(root, "rev-parse", "--verify", "-q", `${opt.sha}^{commit}`) !== opt.sha) throw new Stop(2, `commit がありません: ${opt.sha}`);
  if (!argv.includes(opt.sha)) throw new Stop(2, "稽古の命令に、同じ版の 40 桁が入っていません (どの版の稽古か分からないので、流しません)");
  const command = argv.map((w) => (/^[\w./:@,=+-]+$/.test(w) ? w : `'${w.replaceAll("'", "'\\''")}'`)).join(" ");
  if (command.length > 400 || mask(command) !== command) throw new Stop(2, "稽古の命令は 400 文字まで。鍵やトークンらしい文字は入れられません");
  const token = needToken();
  const evidence = await import("../evidence.mjs");
  const log = path.join(root, ".tmp", "logs", "rehearsal.log");
  console.log(`harbor: ${opt.sha.slice(0, 7)} の稽古を流します (出力は ${path.relative(root, log)})`);
  const { code, ms } = await evidence.rehearse({ root, argv, log });
  const conversationId = process.env.CLAUDE_CODE_SESSION_ID;
  try {
    await evidence.sendRehearsal({ post: (data) => call("POST", "/api/agent/evidence", { ...(conversationId ? { conversationId } : {}), data }, token), sha: opt.sha, command, code, ms });
  } catch (e) {
    throw new Stop(4, `稽古は${code === 0 ? "通りました" : `落ちました (終了 ${code})`}が、送れません: ${mask(String(e.message))}`);
  }
  console.log(`harbor: 稽古の結果を送りました (${code === 0 ? "通った" : `落ちた・終了 ${code}`})。まとめの試験の代わりにはなりません`);
  if (code !== 0) throw new Stop(1, "稽古が落ちました");
}

/** 同じ結果を試験の台帳にも送る。台帳に書けるのは窓口の会話か取り込みの回だけなので、ほかの会話では、送れなかったと言って終わる */
async function ledger(evidence, run, conversationId, token) {
  const skipped = "harbor: 試験の台帳には送れません (送れるのは、窓口の会話か取り込みの回だけ)。「本番への反映」を任せて通すには、窓口が流してください";
  if (!conversationId) return console.log(skipped);
  let refused = false;
  const post = async (data) => {
    const r = await tracePost(conversationId, token)(data);
    refused ||= r.status === 404;
    return r;
  };
  try {
    const n = await evidence.sendLedger({ post, ...run });
    console.log(n ? `harbor: 試験の台帳にも ${n} 件送りました` : "harbor: 試験の結果が無いか読めないので、試験の台帳には送りません");
  } catch (e) {
    if (refused) return console.log(skipped);
    throw new Stop(4, `証跡は送りましたが、試験の台帳には送りきれません (もう一度流してください): ${mask(String(e.message))}`);
  }
}

export async function cmdEvidence(args) {
  if (args[0] === "rehearse") return rehearse(args.slice(1));
  const { pos, opt } = parse(args, ["sha", "command"], ["dry-run"]);
  if (pos.length !== 1 || pos[0] !== "collect" || !opt.sha || (opt.command && !opt["dry-run"])) throw new Stop(2, EVIDENCE_USAGE);
  const root = gitTry(process.cwd(), "rev-parse", "--show-toplevel");
  if (!root) throw new Stop(2, "git のリポジトリの中で実行してください");
  const sha = gitTry(root, "rev-parse", "--verify", "-q", `${opt.sha}^{commit}`);
  if (!sha) throw new Stop(2, `commit がありません: ${opt.sha}`);
  // --dry-run で --command を渡せば、窓口につながずに、読み手の結果だけを確かめられる
  let command = opt.command, token = null;
  if (!command) {
    token = needToken();
    const r = await call("POST", "/api/agent/evidence/command", {}, token);
    if (r.status !== 200) throw new Stop(4, `証跡のコマンドを読めません (窓口が ${r.status})`);
    command = r.data?.command;
    if (!command) throw new Stop(2, "このプロジェクトに証跡のコマンド (evidence.command) がありません。admin が設定してください");
  }
  const evidence = await import("../evidence.mjs");
  const log = path.join(root, ".tmp", "logs", "evidence.log");
  console.log(`harbor: ${sha.slice(0, 7)} で証跡のコマンドを流します (出力は ${path.relative(root, log)})`);
  const { code, items } = await evidence.collect({ root, sha, command, log });
  console.log(evidence.describe(items));
  if (opt["dry-run"]) return console.log("harbor: --dry-run なので送りません");
  const conversationId = process.env.CLAUDE_CODE_SESSION_ID;
  try {
    await evidence.send({ post: (data) => call("POST", "/api/agent/evidence", { ...(conversationId ? { conversationId } : {}), data }, token), sha, command, code, items });
  } catch (e) {
    throw new Stop(4, `送れません: ${mask(String(e.message))}`);
  }
  console.log("harbor: 証跡を送りました");
  await ledger(evidence, { root, sha, code, items }, conversationId, token);
}

export const usage = 'evidence collect --sha <commit> / evidence rehearse --sha <40 桁> -- <稽古の命令>';
