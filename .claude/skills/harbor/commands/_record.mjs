// 担当の詳しい記録 (課題 #240・docs/handwritten/c1163-record.md)
//   node harbor.mjs report record --file <ファイル>     記録を出す・出し直す。形は show --rule 終わる前
import fs from "node:fs";
import { Stop, parse, refuse } from "./_base.mjs";
import { needToken, needConv, call } from "./_net.mjs";

const PARTS = [["まとめ", "summary"], ["どう直したか", "how"], ["選んだ理由と、選ばなかった案", "why"], ["問題点と残り", "remains"], ["確かめた結果", "checked"], ["見てほしい所", "look"]];

/** 記録を読む形にする (show と cards --show)。無ければ空 */
export function recordLines(records, head) {
  if (!records?.length) return [];
  return [head, ...records.flatMap((r) => [`### ${r.ref}${r.issue ? ` (課題 #${r.issue})` : ""}`, ...PARTS.filter(([, k]) => r[k]).map(([name, k]) => `- ${name}: ${String(r[k]).replace(/\n/g, "\n  ")}`)]), ""];
}

export async function cmdReportRecord(args) {
  const { pos, opt } = parse(args, ["file"]);
  if (pos.length || !opt.file) throw new Stop(2, "使い方: harbor.mjs report record --file <ファイル> (形は show --rule 終わる前)");
  let text;
  try { text = fs.readFileSync(String(opt.file), "utf8"); } catch (e) { throw new Stop(2, `--file が読めません (${e.message})`); }
  // 鍵らしい文は伏せて送らず、server が行の番号を付けて断る (伏せ字の混じった記録を残さない)
  const r = await call("POST", "/api/agent/record", { conversationId: needConv(), text }, needToken());
  if (r.status !== 200) throw refuse(r.status, "記録を出せません", r.data);
  console.log(`harbor: 記録を受け取りました (${r.data?.saved} 件)。${r.data?.missing ? `まだ無い記録: ${r.data.missing}` : "全部そろいました"}`);
}
