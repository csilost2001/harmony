// harbor.mjs permit の「プロジェクトを足す」(カード HB-1060)。全体が案を出し、人が許可の頁で 1 回許可すると、harbor が登録・場所・窓口のつなぎまで進める
//   permit window --name "<窓口の名前>" [--device <PC の名前>]   これから窓口になる会話: 用意の番号を受け取る
//   permit window --connect                                      その会話: 許可のあと、つないで鍵を受け取る
//   permit places [--runner <PC の番号>]                         全体: 案に書ける PC と場所
//   permit ask --kind project-add …                              全体: 案を出す
//   permit continue <番号>                                       全体: つなぐ窓を開け直して、続きを進める
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes } from "node:crypto";
import { Stop, parse, refuse } from "./_base.mjs";
import { cfgFile, callOnce, needConv, needToken, pickupKey, readToken, saveToken } from "./_net.mjs";

export const ADD_USAGE = '使い方: harbor.mjs permit window --name "<窓口の名前>" [--device <PC の名前>] / permit window --connect / permit places [--runner <PC の番号>] / permit ask --kind project-add --window <用意の番号> --runner <PC の番号> --place <場所の番号> [--place-label <場所の名前>] --set 名前=値 … [--set-file 名前=ファイル] --change … --benefit … --risk … --undo … / permit continue <番号>';
const LABELS = { runner: "--runner", window: "--window", place: "--place", placeLabel: "--place-label" };

/** 足りない・重なる所を、まとめて出す */
export function refuseAdd(r, what) {
  const fields = r.data?.fieldErrors;
  if (r.status === 400 && fields) return new Stop(4, `${what}:\n${Object.entries(fields).map(([k, v]) => `  ${LABELS[k] ?? k}: ${v}`).join("\n")}`);
  if (r.data?.message && [400, 403, 404, 409, 429, 502].includes(r.status)) return new Stop(4, `${what}: ${r.data.message}`);
  return refuse(r.status, what, r.data);
}

// 手元の使い捨ての秘密。つなぐときだけ示す。画面・記録に出さない (harbor にはハッシュだけを送る)
const secretFile = (conv) => path.join(path.dirname(cfgFile()), `.window-${createHash("sha256").update(conv).digest("hex").slice(0, 16)}.json`);
const sha256 = (v) => createHash("sha256").update(v).digest("hex");

// 待ち受け (inbox --wait) の部品。無い窓口は、押された許可に気づけないので、つなぐ前に断る (カード HB-1075)
async function needRelay() {
  try {
    const relay = await import("notify-relay");
    if (typeof relay.streamOpener === "function" && typeof relay.waitForNudge === "function") return;
  } catch { /* 無い・壊れている */ }
  const skill = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const project = skill.endsWith(path.join(".claude", "skills", "harbor")) ? path.resolve(skill, "../../..") : "<このプロジェクトのフォルダ>";
  throw new Stop(2, `知らせを待つ部品 (notify-relay) が無いので、窓口にできません。harbor のリポジトリで \`node cli/install.mjs ${project}\` を実行して入れ直してから、もう一度打ってください`);
}

export async function cmdWindow(rest) {
  const { pos, opt } = parse(rest, ["name", "device"], ["connect"]);
  if (pos.length || !!opt.connect === !!opt.name) throw new Stop(2, ADD_USAGE);
  await needRelay();
  const conv = needConv();
  const file = secretFile(conv);
  if (!opt.connect) {
    const secret = randomBytes(32).toString("base64url");
    const r = await callOnce("POST", "/api/agent/permits/project-add/window", { conversationId: conv, name: String(opt.name), deviceName: String(opt.device || os.hostname()), secretSha256: sha256(secret) }, readToken());
    if (r.status !== 201) throw refuseAdd(r, "窓口の用意ができません");
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, JSON.stringify({ secret }) + "\n", { mode: 0o600 });
    fs.chmodSync(file, 0o600);
    return console.log(`harbor: 窓口の用意 ${r.data.id} を作りました (24 時間まで。まだ何もつながっていません)。この番号を全体に伝えてください。許可されたら、同じフォルダで harbor.mjs permit window --connect を打ちます`);
  }
  let secret;
  try { secret = JSON.parse(fs.readFileSync(file, "utf8")).secret; } catch { throw new Stop(2, 'この会話の用意がありません。同じフォルダで permit window --name "<窓口の名前>" から始めてください'); }
  const r = await callOnce("POST", "/api/agent/permits/project-add/connect", { conversationId: conv, secretSha256: sha256(secret) }, readToken());
  if (r.status !== 200 || !r.data?.token) throw refuseAdd(r, "つなげません");
  saveToken(r.data.token);
  console.log(`harbor: プロジェクト「${r.data.project}」につながりました。トークンを ${cfgFile()} (0600) に保存しました`);
  const { key } = await pickupKey(r.data.token, conv);
  if (!key) throw new Stop(4, "窓口の鍵を受け取れません。10 分のうちに harbor.mjs key pickup を打ってください (過ぎたら、全体に permit continue を頼みます)");
  fs.rmSync(file, { force: true });
  console.log("harbor: 続けて harbor.mjs inbox --wait を動かしてください。試しの知らせが届くので、書いてある命令をそのまま打ちます (返すまで、プロジェクトは入になりません)");
}

export async function cmdPlaces(rest) {
  const { pos, opt } = parse(rest, ["runner"]);
  if (pos.length || (opt.runner !== undefined && !/^\d{1,9}$/.test(opt.runner))) throw new Stop(2, ADD_USAGE);
  const r = await callOnce("POST", "/api/agent/permits/project-add/places", { conversationId: needConv(), ...(opt.runner ? { runner: Number(opt.runner) } : {}) }, needToken());
  if (r.status !== 200) throw refuseAdd(r, "場所を読めません");
  if (opt.runner === undefined) return r.data.runners.forEach((x) => console.log(`PC ${x.id} ${x.name}`));
  for (const p of r.data.places) {
    console.log(`${p.id} ${p.registered ? "登録済み" : "候補"} ${p.label}\n  道: ${p.path}${p.container ? `\n  コンテナ: ${p.container}` : ""}${p.localFolder ? `\n  ホストのフォルダ: ${p.localFolder}` : ""}${p.problem ? `\n  使えない: ${p.problem}` : ""}`);
  }
  if (!r.data.places.length) console.log("harbor: この PC に、場所の候補はありません");
}

/** permit ask --kind project-add の送る中身 */
export function addBody(opt, changes) {
  for (const [k, what] of [["window", "窓口の用意の番号"], ["runner", "PC の番号"]]) if (!/^\d{1,9}$/.test(String(opt[k] ?? ""))) throw new Stop(2, `--${k} (${what}) が要ります\n${ADD_USAGE}`);
  if (!opt.place) throw new Stop(2, `--place (場所の番号) が要ります\n${ADD_USAGE}`);
  return { window: Number(opt.window), runner: Number(opt.runner), place: String(opt.place), ...(opt["place-label"] ? { placeLabel: String(opt["place-label"]) } : {}), plan: changes };
}

export async function cmdContinue(rest) {
  if (rest.length !== 1 || !/^#?\d{1,9}$/.test(rest[0])) throw new Stop(2, ADD_USAGE);
  const n = Number(rest[0].replace("#", ""));
  const r = await callOnce("POST", `/api/agent/permits/project-add/${n}/continue`, { conversationId: needConv() }, needToken());
  if (r.status !== 200) throw refuseAdd(r, "続きを進められません");
  console.log(`harbor: 許可の依頼 #${n}${r.data.note ? ` (止めた: ${r.data.note})` : ""}`);
  for (const d of r.data.done) console.log(`  済: ${d.label} — ${d.note}`);
  for (const l of r.data.left) console.log(`  残り: ${l}`);
}
