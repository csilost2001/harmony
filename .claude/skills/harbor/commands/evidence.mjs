// harbor.mjs のコマンド
//   node harbor.mjs evidence collect --sha <commit> [--dry-run [--command "…"]]   指した commit で設定 evidence.command を流し、証跡 (JUnit・lcov・CycloneDX・OSV) を送る (カード 463)
import path from "node:path";
import { Stop, mask, parse } from "./_base.mjs";
import { needToken, call } from "./_net.mjs";
import { gitTry } from "./_git.mjs";

// ---- 納品の証跡の回収 (カード 463・docs/delivery-bundle.md 1.1)
const EVIDENCE_USAGE = "使い方: harbor.mjs evidence collect --sha <commit> [--dry-run [--command \"…\"]]";

export async function cmdEvidence(args) {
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
}

export const usage = 'evidence collect --sha <commit>';
