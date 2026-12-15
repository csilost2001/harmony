// harbor.mjs のコマンド
//   node harbor.mjs merge hold [--until 時刻] --reason … / merge release --reason … (取り込みを期限つきで止める・外す)
//   node harbor.mjs merge kick <番号> [--retry | --cancel] --reason …
import { Stop, parse } from "./_base.mjs";
import { runTool, cardFields, overrideAt, override } from "./_scope.mjs";

const KICK_USAGE = '使い方: harbor.mjs merge kick <番号|HB-番号> [--retry | --cancel] [--until <時刻>] --reason "<理由>"';

export async function cmdKick(args) {
  const { pos, opt } = parse(args, ["reason", "until"], ["retry", "cancel", "as-proxy"]);
  if (pos.length !== 1 || (opt.retry && opt.cancel) || (opt.cancel && opt.until !== undefined)) throw new Stop(2, KICK_USAGE);
  const d = await runTool(opt.cancel ? "kick-cancel" : "kick", opt, { ...cardFields(pos[0]), retry: Boolean(opt.retry) }, "merge kick できません");
  console.log(opt.cancel ? `harbor: 上書き #${d.id}: ${d.cardRef} の merge kick を取り消しました` : `harbor: 上書き #${d.id}: ${d.cardRef} を取り込みの順の頭にしました${opt.retry ? " (直さずにもう一度)" : ""}`);
}

// harbor がそのプロジェクトの取り込みを始めない時間帯を、期限つきで作る (カード HB-535)
const MERGE_HOLD_USAGE = '使い方: harbor.mjs merge hold [--until <時刻>] --reason "<理由>" / merge release --reason "<理由>" (全体は --project <略号> --as-proxy)';
export async function cmdMergeHold(sub, args) {
  const { pos, opt } = parse(args, ["until", "reason", "project"], ["as-proxy"]);
  if (pos.length || (sub === "release" && opt.until !== undefined)) throw new Stop(2, MERGE_HOLD_USAGE);
  const fields = opt.project ? { ref: opt.project } : {};
  if (sub === "release") {
    const d = await override("merge-release", opt, fields, "取り込みの止めを外せません");
    return console.log(`harbor: 上書き #${d.id} (merge hold) を外しました`);
  }
  const d = await override("merge-hold", opt, fields, "取り込みを止められません");
  console.log(`harbor: 上書き #${d.id}: 取り込みを ${overrideAt(d.expiresAt)} まで止めました (動いている取り込みは止めません。外すのは merge release)`);
}

export const mergeKickUsage = 'merge kick <番号> [--retry|--cancel] --reason …';
export const mergeHoldUsage = 'merge hold [--until 時刻] --reason … / merge release --reason …';
