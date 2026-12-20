// harbor.mjs のコマンド
//   node harbor.mjs settings propose --project <略号> --set 名前=値 [--set …] [--set-file 名前=ファイル] --change … --benefit … --risk … --undo … [--reason "<理由>"]
//       窓口だけ。プロジェクトの設定の変更の案を出す (まだ効かない。admin が画面で差分を見て入れる。カード 401)
//   node harbor.mjs settings propose --global --set 名前=値 [--set …] --change … --benefit … --risk … --undo … [--reason "<理由>"]
//       全体の鍵だけ。全体の設定 (reuse.judge・merge.exec など) の案を、許可の頁に出す (HB-593)
import fs from "node:fs";
import { cutText, Stop, mask, parse, refuse, MAX_REASON } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";
import { EXPLAIN_NAMES, EXPLAIN_USAGE, readExplain } from "./_explain.mjs";

// 窓口がプロジェクトの設定の変更の案を出す (カード 401)。案のままでは効かない
const SETTINGS_USAGE = '使い方: harbor.mjs settings propose (--project <略号> | --global) --set 名前=値 [--set …] [--set-file 名前=ファイル] ' + EXPLAIN_USAGE + ' [--reason "<理由>"]\n  --global は全体の鍵だけ (reuse.judge・reuse.resumeFix・reuse.resumeReview・reuse.resumeMaxRuns・reuse.resident・reuse.residentCompactCtxTokens・reuse.residentThirdWaitMin・confirm.autoDone・merge.exec・runs.remoteControl・coordinator.rows)';
export const NOT_WINDOW_NOR_GLOBAL = "この会話は、窓口としても全体としても認められません (会話の ID・鍵・トークンのプロジェクトのどれかが合いません)。窓口の鍵は、プロジェクトの設定の画面で admin が「窓口の PC に置く」を、全体の鍵は、設定の画面で admin が「全体の鍵を作って渡す」を押すと、10 分のうちの次の操作で置き場に受け取ります。全体は、宛名 (設定 orchestrator.global) の会話の ID とプロジェクトも確かめてください";
// --set 名前=値・--set-file 名前=ファイル を読み、残りの引数と分ける
export function readSets(args) {
  const sets = [], files = [], others = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--set" || args[i] === "--set-file") {
      if (i + 1 >= args.length) throw new Stop(2, `${args[i]} の値がありません`);
      (args[i] === "--set" ? sets : files).push(args[++i]);
    } else others.push(args[i]);
  }
  const changes = {};
  const put = (pair, read) => {
    const at = pair.indexOf("=");
    if (at < 1) throw new Stop(2, `名前=値 の形にしてください: ${pair.slice(0, 40)}`);
    const name = pair.slice(0, at);
    if (Object.hasOwn(changes, name)) throw new Stop(2, `同じ項目が 2 回あります: ${name}`);
    changes[name] = read(pair.slice(at + 1));
  };
  for (const s of sets) put(s, (v) => v);
  for (const s of files) put(s, (file) => {
    try { return fs.readFileSync(file, "utf8").trimEnd(); } catch { throw new Stop(2, `ファイルを読めません: ${file}`); }
  });
  return { changes, count: sets.length + files.length, others };
}

export async function cmdSettings(args) {
  const [sub, ...rest] = args;
  if (sub !== "propose") throw new Stop(2, SETTINGS_USAGE);
  const { changes, count, others } = readSets(rest);
  const { pos, opt } = parse(others, ["project", "reason", ...EXPLAIN_NAMES], ["global"]);
  if (pos.length || !count || (!opt.project && !opt.global) || (opt.project && opt.global)) throw new Stop(2, SETTINGS_USAGE);
  const reason = String(opt.reason ?? "").trim();
  const explain = readExplain(opt);
  const conv = needConv(), token = needToken();
  // 値は伏せ字にしない (黙って書き換えた値を案にしない)。秘密らしい値は harbor が 400 で断る
  const r = await callOnce("POST", "/api/agent/settings-proposals", { conversationId: conv, ...(opt.global ? { scope: "global" } : { project: opt.project }), changes, ...explain, ...(reason ? { reason: cutText(mask(reason), MAX_REASON) } : {}) }, token);
  if (r.status === 201) {
    console.log(`harbor: 設定の案を、許可の依頼 #${r.data.id} として出しました (まだ効きません。admin が許可の頁 /permits/${r.data.id} で許可します)`);
    for (const row of r.data.rows ?? []) {
      const mark = `${row.needsReauth ? "[守りの値] " : ""}${row.label}`;
      // まとめ役の会話の行は、変わった項目ごとに出す (HB-821)
      if (row.diff) for (const d of row.diff) console.log(`  ${mark}: ${d.row} の${d.field}: ${d.from} → ${d.to}`);
      else console.log(`  ${mark}: ${JSON.stringify(row.from)} → ${JSON.stringify(row.to)}`);
    }
    return;
  }
  const no = (why) => new Stop(4, `案を出せません: ${why}`);
  const code = r.data?.code;
  if (r.status === 404 && code === "404-not-coordinator") throw no(NOT_WINDOW_NOR_GLOBAL);
  if (r.status === 403 && (code === "403-other-project" || code === "403-global-only")) throw no(r.data.message);
  if (code === "400-unknown") throw no(`${r.data.message}\n使える項目: ${(r.data.names ?? []).join(", ")}`);
  if (code === "INVALID_INPUT") throw no(`値が正しくない (${Object.entries(r.data.fieldErrors ?? {}).map(([k, v]) => `${k}: ${v}`).join("・")})`);
  if (r.data?.message && [400, 404, 409].includes(r.status)) throw no(r.data.message);
  throw refuse(r.status, "案を出せません", r.data);
}

export const usage = 'settings propose (--project <略号> | --global) --set 名前=値 … --change … --benefit … --risk … --undo …';
