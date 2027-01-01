// 反映の環境をまとめて登録する案 (カード HB-1080・docs/handwritten/c1080-deploy-env-plan.md)。permit.mjs が呼ぶ
//   permit ask --kind deploy-env --envs-file <JSON のファイル> --change … --benefit … --risk … --undo …   全体だけ
// 自律モードで見送りになる登録 (「戻し方」が空など) があれば、server の知らせ (note) を askedNote が出す。案は止めない (HB-1128)
// 値は伏せ字にしない (見せる値と入る値が違ってしまう)。鍵・トークンらしい値は server が断る
import fs from "node:fs";
import { cutText, Stop, mask, parse } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";
import { EXPLAIN_USAGE } from "./_explain.mjs";
import { FORM, readShort, SHORT_NAMES } from "./_explain-short.mjs";

export const ENVS_USAGE = `使い方: harbor.mjs permit ask --kind deploy-env --envs-file <JSON のファイル> ${EXPLAIN_USAGE} [--reason "<理由>"] [--expires <分>] [--reissue <番号>]
ファイルの中身: [{"project":"<略号>","name":"本番","tier":"production|staging|other","method":"manual|ci","url":"https://…","triggerBranch":"main" か "noPushTrigger":true,"evidence":"<何を見て確かめたか・いつ>","runbook":"<手順>","undoPlan":"<戻し方。戻すためにすること>","liveSha":"<いま動いている版 40 桁>"}, …] (反映を実行する窓口が別のプロジェクトなら window (略号)・windowRepo・windowSha。ほかに ciEnvironment・ciWorkflow・providerLabel・protectionNote)`;

/** 頼みがこの種類か (値の無い --kind は、ほかの読み方に任せる) */
export const isEnvsAsk = (rest) => rest.some((a, i) => a === "--kind=deploy-env" || (a === "--kind" && rest[i + 1] === "deploy-env"));

function readEnvs(file) {
  let list;
  try {
    list = JSON.parse(fs.readFileSync(String(file), "utf8"));
  } catch (e) {
    throw new Stop(2, `--envs-file を読めません (${e instanceof SyntaxError ? "JSON の形でない" : e.code ?? "失敗"}): ${file}`);
  }
  if (!Array.isArray(list) || !list.length) throw new Stop(2, `--envs-file の中身は、環境を並べた JSON の配列です\n${ENVS_USAGE}`);
  return list;
}

export async function askEnvs(rest, { reissueOf, refusePermit, permitRow, askedNote }) {
  const { pos, opt } = parse(rest, ["kind", "envs-file", "reason", "expires", "reissue", ...SHORT_NAMES], []);
  if (pos.length || opt.kind !== "deploy-env" || !opt["envs-file"]) throw new Stop(2, ENVS_USAGE);
  if (opt.expires !== undefined && !/^\d{1,6}$/.test(String(opt.expires))) throw new Stop(2, "--expires は分の数です");
  const reason = String(opt.reason ?? "").trim();
  const r = await callOnce("POST", "/api/agent/permits", {
    conversationId: needConv(), kind: "deploy-env", envs: readEnvs(opt["envs-file"]), ...FORM, ...readShort(opt), ...(reason ? { reason: cutText(mask(reason), 500) } : {}),
    ...(opt.expires !== undefined ? { expiresInMin: Number(opt.expires) } : {}), ...reissueOf(opt.reissue),
  }, needToken());
  if (r.status !== 201) throw refusePermit(r, "案を出せません");
  console.log(`harbor: 許可の依頼 #${r.data.id} を出しました (反映の環境の登録。まだ何も書いていません)。admin が /permits/${r.data.id} で本人確認して許可すると、全部がまとめて入ります (1 つでも書けなければ、1 つも入りません)。結果は受け箱に届きます`);
  for (const row of r.data.rows ?? []) console.log(permitRow(row));
  askedNote(r.data);
}
