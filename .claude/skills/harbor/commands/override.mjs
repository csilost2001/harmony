// harbor.mjs のコマンド
//   node harbor.mjs override list | undo <番号> --reason … | extend <番号> --until <時刻> --reason …
import { Stop, parse, number } from "./_base.mjs";
import { runTool, overrideAt, override } from "./_scope.mjs";

const OVERRIDE_USAGE = '使い方: harbor.mjs override list / override undo <番号> --reason "<理由>" / override extend <番号> --until <時刻> --reason "<理由>"';
const OVERRIDE_END = { expired: "期限切れ", undone: "取り消し", replaced: "置き換え", "target-finished": "対象が終わった", "human-acted": "人が動かした", "cause-gone": "理由が消えた", done: "済み" };

export async function cmdOverride(args) {
  const [sub, ...rest] = args;
  const { pos, opt } = parse(rest, ["until", "reason"], ["as-proxy"]);
  if (sub === "list" && !pos.length) {
    const { overrides } = await override("list", opt, {}, "上書きを読めません");
    if (!overrides.length) return console.log("harbor: 効いている上書きも、直近 24 時間に終わったものもありません");
    for (const o of overrides) {
      console.log(`#${o.id} ${o.tool} ${o.target ?? ""}・${o.active ? `効いている (${overrideAt(o.expiresAt)} まで)` : `終わった (${OVERRIDE_END[o.endedReason] ?? o.endedReason ?? "期限切れ"}${o.endedAt ? `・${overrideAt(o.endedAt)}` : ""})`}・${o.actor}: ${o.reason}`);
    }
    return;
  }
  if ((sub !== "undo" && sub !== "extend") || pos.length !== 1 || (sub === "extend") !== (opt.until !== undefined)) throw new Stop(2, OVERRIDE_USAGE);
  const id = number(pos[0], "上書きの番号");
  // run・窓口・取り込み・問いの道具の記録は、逆の動きが要るので run-tools の口が先に見る (ほかの記録は null で、overrides の口へ)
  const d = (sub === "undo" && await runTool("undo", opt, { id }, "取り消せません", true)) || await override(sub, opt, { id }, sub === "undo" ? "取り消せません" : "延ばせません");
  console.log(sub === "undo" ? `harbor: 上書き #${d.id} を取り消しました` : `harbor: 上書き #${d.id} の期限を ${overrideAt(d.expiresAt)} に延ばしました`);
}

export const usage = 'override list / undo <番号> --reason … / extend <番号> --until 時刻 --reason …';
