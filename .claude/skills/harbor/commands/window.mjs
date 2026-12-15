// harbor.mjs のコマンド
//   node harbor.mjs window reopen <略号> [--fresh] --reason … / window close <略号> --reason …   全体だけ
import { Stop, parse } from "./_base.mjs";
import { runTool } from "./_scope.mjs";

const WINDOW_USAGE = '使い方: harbor.mjs window reopen <略号> [--fresh] --reason "<理由>" / window close <略号> --reason "<理由>"';

export async function cmdWindow(args) {
  const [sub, ...rest] = args;
  const { pos, opt } = parse(rest, ["reason"], ["fresh"]);
  if ((sub !== "reopen" && sub !== "close") || pos.length !== 1 || (sub === "close" && opt.fresh)) throw new Stop(2, WINDOW_USAGE);
  const d = await runTool(`window-${sub}`, opt, { ref: pos[0], fresh: Boolean(opt.fresh) }, sub === "reopen" ? "窓口を開き直せません" : "窓口を閉じられません");
  console.log(sub === "reopen" ? `harbor: 上書き #${d.id}: ${pos[0]} の窓口を開き直しました (${d.state})` : `harbor: 上書き #${d.id}: ${pos[0]} の窓口を閉じました (開き直すのは window reopen)`);
}

export const usage = 'window reopen|close <略号> --reason …';
