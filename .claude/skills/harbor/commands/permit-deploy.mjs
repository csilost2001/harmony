// 窓口が、版と命令を決めて出す反映の申請 (カード HB-1089・docs/handwritten/c1089-window-deploy.md)。permit.mjs が呼ぶ
//   permit ask --kind deploy --project <略号> --env <環境> [--env …] --sha <40 桁> --command "<命令の全文>" --reason "<なぜ>"
// 出せるのは、環境の「手順」に人が残した「反映の命令:」の行がある環境の、そのプロジェクトの窓口だけ。命令は伏せ字にしない (許可した文と動かす文が違ってしまう)。鍵らしい値は server が断る
import { cutText, Stop, mask, parse } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";

export const DEPLOY_USAGE = '使い方: harbor.mjs permit ask --kind deploy --project <略号> --env <環境の名前> [--env <環境の名前> …] --sha <出す版 40 桁> --command "<これから打つ命令 1 つの全文>" --reason "<なぜ出すか>" [--expires <分>] [--reissue <番号>]';

/** 頼みがこの種類か */
export const isDeployAsk = (rest) => rest.some((a, i) => a === "--kind=deploy" || (a === "--kind" && rest[i + 1] === "deploy"));

export async function askDeploy(rest, { reissueOf, refusePermit, permitRow, askedNote }) {
  // --env は何度でも書ける。ほかは今までの読み方
  const envs = [], others = [];
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] !== "--env") { others.push(rest[i]); continue; }
    if (i + 1 >= rest.length) throw new Stop(2, "--env の値がありません");
    envs.push(rest[++i]);
  }
  const { pos, opt } = parse(others, ["kind", "project", "sha", "command", "reason", "expires", "reissue"], []);
  const reason = String(opt.reason ?? "").trim();
  if (pos.length || opt.kind !== "deploy" || !opt.project || !envs.length || !opt.sha || !opt.command || !reason) throw new Stop(2, DEPLOY_USAGE);
  if (!/^[0-9a-f]{40}$/.test(opt.sha)) throw new Stop(2, "--sha は、出す版の 40 桁です (短い番号・枝の名前は使えません)");
  if (opt.expires !== undefined && !/^\d{1,6}$/.test(String(opt.expires))) throw new Stop(2, "--expires は分の数です");
  const r = await callOnce("POST", "/api/agent/permits", {
    conversationId: needConv(), kind: "deploy", project: opt.project, envs, sha: opt.sha, command: opt.command, cwd: process.cwd(), reason: cutText(mask(reason), 500),
    ...(opt.expires !== undefined ? { expiresInMin: Number(opt.expires) } : {}), ...reissueOf(opt.reissue),
  }, needToken());
  if (r.status !== 201) throw refusePermit(r, "反映の申請を出せません");
  const id = r.data.id;
  console.log(`harbor: 許可の依頼 #${id} を出しました (本番への反映。まだ何も動かしていません。harbor は実行しません)。許可されると、この会話の受け箱に知らせが届きます`);
  for (const row of r.data.rows ?? []) console.log(permitRow(row));
  console.log("  使えるのはこの会話だけ・1 回だけ・許可から 2 時間まで。許可が届いたら、命令を流すフォルダに門番 (.claude/settings.json などの PreToolUse に harbor-gate.mjs か html-qa.mjs grant-hook) があるかで分ける");
  console.log("  ほかのプロジェクトの環境へ、登録した窓口として出したときは、いまのフォルダで流すときだけ使える。命令の頭に cd を足さない");
  console.log(`  門番のあるフォルダ: --use は打たない (先に打つと許可を使い切り、反映が止められる)。この命令だけを、何も足さずに 1 回流す: ${opt.command}`);
  console.log(`  門番の無いフォルダ: 実行する直前に harbor.mjs permit show ${id} --scope "${opt.command}" --use。通ったときだけ、その命令を 1 回流す`);
  for (const e of envs) console.log(`  終わったら、環境ごとに: harbor.mjs permit result ${id} --env "${e}" --done|--failed|--rolled-back --summary "…"`);
  askedNote(r.data);
}
