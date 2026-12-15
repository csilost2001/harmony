// harbor.mjs のコマンド
//   node harbor.mjs settings propose --project <略号> --set 名前=値 [--set …] [--set-file 名前=ファイル] --reason "<理由>"
//       まとめ役だけ。プロジェクトの設定の変更の案を出す (まだ効かない。admin が画面で差分を見て入れる。カード 401)
import fs from "node:fs";
import { cutText, Stop, mask, parse, refuse, MAX_REASON } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";

// まとめ役がプロジェクトの設定の変更の案を出す (カード 401)。案のままでは効かない
const SETTINGS_USAGE = '使い方: harbor.mjs settings propose --project <略号> --set 名前=値 [--set …] [--set-file 名前=ファイル] --reason "<理由>"';
export const NOT_WINDOW_NOR_GLOBAL = "この会話は、窓口としても全体としても認められません (会話の ID・鍵・トークンのプロジェクトのどれかが合いません)。窓口の鍵は、プロジェクトの設定の画面で admin が「まとめ役の PC に置く」を、全体の鍵は、設定の画面で admin が「全体の鍵を作って渡す」を押すと、10 分のうちの次の操作で置き場に受け取ります。全体は、宛名 (設定 orchestrator.global) の会話の ID とプロジェクトも確かめてください";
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
  const { pos, opt } = parse(others, ["project", "reason"]);
  if (pos.length || !opt.project || !count) throw new Stop(2, SETTINGS_USAGE);
  const reason = String(opt.reason ?? "").trim();
  if (!reason) throw new Stop(2, "--reason (そう直す理由) が要ります。admin に見え、経過に残ります");
  const conv = needConv(), token = needToken();
  // 値は伏せ字にしない (黙って書き換えた値を案にしない)。秘密らしい値は harbor が 400 で断る
  const r = await callOnce("POST", "/api/agent/settings-proposals", { conversationId: conv, project: opt.project, changes, reason: cutText(mask(reason), MAX_REASON) }, token);
  if (r.status === 201) {
    console.log(`harbor: 設定の案 #${r.data.id} を出しました (まだ効きません。admin が画面の「要対応」かプロジェクトの設定で入れます)`);
    for (const row of r.data.rows ?? []) console.log(`  ${row.guard ? "[守りの値] " : ""}${row.label}: ${JSON.stringify(row.from)} → ${JSON.stringify(row.to)}`);
    return;
  }
  const no = (why) => new Stop(4, `案を出せません: ${why}`);
  const code = r.data?.code;
  if (r.status === 404 && code === "404-not-coordinator") throw no(NOT_WINDOW_NOR_GLOBAL);
  if (r.status === 403 && code === "403-other-project") throw no(r.data.message);
  if (code === "400-unknown") throw no(`${r.data.message}\n使える項目: ${(r.data.names ?? []).join(", ")}`);
  if (code === "INVALID_INPUT") throw no(`値が正しくない (${Object.entries(r.data.fieldErrors ?? {}).map(([k, v]) => `${k}: ${v}`).join("・")})`);
  if (r.data?.message && [400, 404, 409].includes(r.status)) throw no(r.data.message);
  throw refuse(r.status, "案を出せません", r.data);
}

export const usage = 'settings propose --project <略号> --set 名前=値 … --reason …';
