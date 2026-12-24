// harbor.mjs のコマンド
//   node harbor.mjs settings propose --project <略号> --set 名前=値 [--set …] [--set-file 名前=ファイル] --change … --benefit … --risk … --undo … [--reason "<理由>"]
//       窓口だけ。プロジェクトの設定の変更の案を出す (まだ効かない。admin が画面で差分を見て入れる。カード 401)
//   node harbor.mjs settings propose --global --set 名前=値 [--set …] --change … --benefit … --risk … --undo … [--reason "<理由>"]
//       全体の鍵だけ。全体の設定 (reuse.judge・merge.exec など) の案を、許可の頁に出す (HB-593)
//   node harbor.mjs settings propose --each 略号:名前=値 --each 略号:名前=値 … [--each-file 略号:名前=ファイル] --change … --benefit … --risk … --undo …
//       全体の鍵だけ。複数のプロジェクトの「同じ項目」を、プロジェクトごとに違う値で 1 つの案にまとめる (許可は 1 回・全部入るか全部入らない。HB-884)
import fs from "node:fs";
import { cutText, Stop, mask, parse, refuse, MAX_REASON } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";
import { EXPLAIN_NAMES, EXPLAIN_USAGE, readExplain } from "./_explain.mjs";

// 窓口がプロジェクトの設定の変更の案を出す (カード 401)。案のままでは効かない
const SETTINGS_USAGE = '使い方: harbor.mjs settings propose (--project <略号> | --global) --set 名前=値 [--set …] [--set-file 名前=ファイル] ' + EXPLAIN_USAGE + ' [--reason "<理由>"]\n  --each は全体の鍵だけ。同じ項目 1 つを 2 つ以上のプロジェクトに (--each HB:about=… --each HM:about=…)。違う項目の混ぜ・同じプロジェクトの重なりは断る\n  --global は全体の鍵だけ (reuse.judge・reuse.resumeFix・reuse.resumeReview・reuse.resumeMaxRuns・reuse.resident・reuse.residentCompactCtxTokens・reuse.residentThirdWaitMin・confirm.autoDone・merge.exec・runs.remoteControl・coordinator.rows・cost.prices・model.<役>・PC の同時の数 pc.<PC の番号>.maxSessions=<1〜32>)\n  役ごとの既定のモデルと思考の深さは model.<役>=モデル/深さ (例 model.review=opus/high。役は design・implement・research・review・merge・chat・lead、--global だけ orchestrator も)。深さを省くと今のまま、none は指定なし。--project では default で全体の既定に戻す';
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

// --each 略号:名前=値・--each-file 略号:名前=ファイル を読む (HB-884)。残りの引数と分ける
export function readEachArgs(args) {
  const picked = [], others = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--each" || args[i] === "--each-file") {
      if (i + 1 >= args.length) throw new Stop(2, `${args[i]} の値がありません`);
      picked.push([args[i] === "--each-file", args[++i]]);
    } else others.push(args[i]);
  }
  const each = [];
  for (const [isFile, pair] of picked) {
    const colon = pair.indexOf(":");
    const eq = pair.indexOf("=");
    if (colon < 1 || eq < colon + 2) throw new Stop(2, `略号:名前=値 の形にしてください: ${pair.slice(0, 40)}`);
    const project = pair.slice(0, colon), name = pair.slice(colon + 1, eq), raw = pair.slice(eq + 1);
    let value = raw;
    if (isFile) { try { value = fs.readFileSync(raw, "utf8").trimEnd(); } catch { throw new Stop(2, `ファイルを読めません: ${raw}`); } }
    if (each.some((e) => e.project === project)) throw new Stop(2, `同じプロジェクトが 2 回あります: ${project}`);
    if (each.length && each[0].name !== name) throw new Stop(2, `まとめられるのは同じ項目 1 つだけです (${each[0].name} と ${name} が混ざっています)`);
    each.push({ project, name, value });
  }
  return { each, others };
}

export async function cmdSettings(args) {
  const [sub, ...rest] = args;
  if (sub !== "propose") throw new Stop(2, SETTINGS_USAGE);
  const { each, others: afterEach } = readEachArgs(rest);
  const { changes, count, others } = readSets(afterEach);
  const { pos, opt } = parse(others, ["project", "reason", ...EXPLAIN_NAMES], ["global"]);
  if (each.length) {
    // まとめ (HB-884): ほかの指定とは一緒に使えない。2 つ以上
    if (pos.length || count || opt.project || opt.global || each.length < 2) throw new Stop(2, SETTINGS_USAGE);
  } else if (pos.length || !count || (!opt.project && !opt.global) || (opt.project && opt.global)) throw new Stop(2, SETTINGS_USAGE);
  const reason = String(opt.reason ?? "").trim();
  const explain = readExplain(opt);
  const conv = needConv(), token = needToken();
  // 値は伏せ字にしない (黙って書き換えた値を案にしない)。秘密らしい値は harbor が 400 で断る
  const r = await callOnce("POST", "/api/agent/settings-proposals", { conversationId: conv, ...(each.length ? { each: each.map((e) => ({ project: e.project, changes: { [e.name]: e.value } })) } : { ...(opt.global ? { scope: "global" } : { project: opt.project }), changes }), ...explain, ...(reason ? { reason: cutText(mask(reason), MAX_REASON) } : {}) }, token);
  if (r.status === 201) {
    console.log(`harbor: 設定の案を、許可の依頼 #${r.data.id} として出しました (まだ効きません。admin が許可の頁 /permits/${r.data.id} で許可します)`);
    for (const row of r.data.rows ?? []) {
      const mark = `${row.needsReauth ? "[守りの値] " : ""}${row.projectName ? `${row.projectName} の` : ""}${row.label}`;
      // まとめ役の会話の行は、変わった項目ごとに出す (HB-821)
      if (row.diff) for (const d of row.diff) console.log(`  ${mark}: ${d.row} の${d.field}: ${d.from === "" ? "" : `${d.from} → `}${d.to}`);
      else console.log(`  ${mark}: ${JSON.stringify(row.from)} → ${JSON.stringify(row.to)}`);
    }
    return;
  }
  const no = (why) => new Stop(4, `案を出せません: ${why}`);
  const code = r.data?.code;
  if (r.status === 404 && code === "404-not-coordinator") throw no(NOT_WINDOW_NOR_GLOBAL);
  if (r.status === 403 && (code === "403-other-project" || code === "403-global-only")) throw no(r.data.message);
  if (r.status === 400 && (code === "400-each-mixed" || code === "400-each-duplicate")) throw no(r.data.message);
  if (code === "400-unknown") throw no(`${r.data.message}\n使える項目: ${(r.data.names ?? []).join(", ")}`);
  if (code === "INVALID_INPUT") throw no(`値が正しくない (${Object.entries(r.data.fieldErrors ?? {}).map(([k, v]) => `${k}: ${v}`).join("・")})`);
  if (r.data?.message && [400, 404, 409].includes(r.status)) throw no(r.data.message);
  throw refuse(r.status, "案を出せません", r.data);
}

export const usage = 'settings propose (--project <略号> | --global) --set 名前=値 … | --each 略号:名前=値 (2 つ以上) … --change … --benefit … --risk … --undo …';
