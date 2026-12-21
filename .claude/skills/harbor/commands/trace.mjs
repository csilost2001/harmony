// harbor.mjs のコマンド
//   node harbor.mjs trace nochange <番号|HB-番号> [--branch ブランチ]   前に取り込んだ変更の無いカードを、git で確かめ直して印を残す (窓口の会話。HB-854)
//   node harbor.mjs trace backfill [--ref ブランチ] / trace tests <フォルダ> --sha <commit> [--source full]   前の取り込みの成果物・流した試験の JUnit を harbor に送る (取り込みの回か窓口の会話。カード 454)
import fs from "node:fs";
import { Stop, mask, parse } from "./_base.mjs";
import { needToken, needConv, tracePost, traceAsk } from "./_net.mjs";
import { gitTry } from "./_git.mjs";
import { recheckNoChange } from "./_nochange-recheck.mjs";

const TRACE_USAGE = "使い方: harbor.mjs trace nochange <番号|HB-番号> [--branch ブランチ] | trace backfill [--ref ブランチ] | trace tests <JUnit のフォルダ> --sha <commit> [--source full|main|merge] [--branch ブランチ]";

export async function cmdTrace(args) {
  const { pos, opt } = parse(args, ["ref", "sha", "source", "branch"]);
  const [sub, dir] = pos;
  if (sub === "nochange") return recheckNoChange(pos.slice(1), opt);
  if (!((sub === "backfill" && pos.length === 1) || (sub === "tests" && pos.length === 2 && opt.sha))) throw new Stop(2, TRACE_USAGE);
  const source = opt.source || "full";
  if (!["merge", "main", "full"].includes(source)) throw new Stop(2, TRACE_USAGE);
  const post = tracePost(needConv(), needToken());
  const root = gitTry(process.cwd(), "rev-parse", "--show-toplevel");
  if (!root) throw new Stop(2, "git のリポジトリの中で実行してください");
  const trace = await import("../trace.mjs");
  try {
    if (sub === "backfill") {
      const n = await trace.backfill({ post, ask: traceAsk(needToken()), root, ref: opt.ref || "HEAD" });
      console.log(`harbor: ${n} 件の取り込みの成果物を送りました`);
      return;
    }
    if (!fs.existsSync(dir)) throw new Stop(2, `フォルダがありません: ${dir}`);
    const sha = gitTry(root, "rev-parse", "--verify", "-q", `${opt.sha}^{commit}`);
    if (!sha) throw new Stop(2, `commit がありません: ${opt.sha}`);
    const branch = opt.branch || gitTry(root, "rev-parse", "--abbrev-ref", "HEAD");
    const n = await trace.sendTests({ post, dir, sha, branch, source, base: root });
    console.log(`harbor: 試験の結果を ${n} 件送りました (${branch}・${sha.slice(0, 7)}・${source})`);
  } catch (e) {
    if (e instanceof Stop) throw e;
    throw new Stop(4, `送れません: ${mask(String(e.message))}`);
  }
}

export const usage = 'trace nochange <番号> / trace backfill / trace tests <フォルダ> --sha <commit>';
