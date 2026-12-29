// harbor.mjs のコマンド
//   node harbor.mjs run stop <番号> [--keep-state] --reason … / run reopen <番号> [--fresh [--lose-approvals]] [--until <時刻>] --reason …   会話を閉じる・開き直す (カード HB-503)
import { Stop, parse } from "./_base.mjs";
import { runTool, cardFields } from "./_scope.mjs";

const RUN_USAGE = '使い方: harbor.mjs run stop <番号|HB-番号> [--keep-state] --reason "<理由>" / run reopen <番号|HB-番号> [--fresh] [--lose-approvals] [--until <時刻>] --reason "<理由>"';

export async function cmdRun(args) {
  const [sub, ...rest] = args;
  const { pos, opt } = parse(rest, ["reason", "until"], ["keep-state", "fresh", "lose-approvals", "as-proxy"]);
  if ((sub !== "stop" && sub !== "reopen") || pos.length !== 1 || (sub === "stop" ? opt.fresh || opt["lose-approvals"] || opt.until !== undefined : opt["keep-state"])) throw new Stop(2, RUN_USAGE);
  if (sub === "stop") {
    const d = await runTool("stop", opt, { ...cardFields(pos[0]), keepState: Boolean(opt["keep-state"]) }, "run stop できません");
    console.log(`harbor: 上書き #${d.id}: ${d.cardRef} の会話を閉じました (${opt["keep-state"] ? "判断待ちのまま。答えが付けば同じ会話で開き直します" : "対応待ちへ戻しました"}。開き直すのは run reopen)`);
    if (d.note) console.log(`harbor: ${d.note}`);
    return;
  }
  // 使えなくなる承認があれば、harbor が番号を出して断り、まだ開き直さない (カード HB-1103)
  const d = await runTool("reopen", opt, { ...cardFields(pos[0]), fresh: Boolean(opt.fresh), loseApprovals: Boolean(opt["lose-approvals"]) }, "run reopen できません");
  console.log(`harbor: 上書き #${d.id}: ${d.cardRef} を${opt.fresh ? "新しい" : "同じ"}会話で開き直します (空きが無ければ順の頭で待ちます)`);
  if (d.note) console.log(`harbor: ${d.note}`);
}

export const usage = 'run stop <番号> [--keep-state] --reason … / run reopen <番号> [--fresh] [--lose-approvals] --reason …';
