// harbor.mjs のコマンド
//   node harbor.mjs coordinator-rows            全体の会話だけ。画面 (設定の [まとめ役の会話]) の番人の一覧を JSON で出す (カード HB-751・番人の周回が使う)
//   node harbor.mjs coordinator-rows --seed [--list <ファイル>]
//       全体の会話だけ。今の番人の一覧 (PC の coordinators.json) の会話の ID と開き方を読み、keep を既定にした行を、
//       設定の案 coordinator.rows として許可の頁に出す (人が [適用する] を押すだけ。ID は打たせない・カード HB-761)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { Stop, refuse, parse, cutText, mask } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";

export const usage = "coordinator-rows [--seed [--list <番人の一覧>]]";

const defaultList = () => process.env.KEEPER_LIST || path.join(os.homedir(), ".local/share/harbor-global/coordinators.json");
const ROW_KEYS = ["global", "tsunagi", "html-qa", "harmony"];
// 番人の一覧の古い名前 (この PC の coordinators.json は html-qa の行を key htmlqa で持つ)。画面の行の名前に読み替える
const ALIASES = { htmlqa: "html-qa" };
const short = (id) => `${String(id).slice(0, 8)}…`;

/** 番人の一覧の行から、画面の 4 行に入れる行を作る (keep は既定で入れる。4 行に無い行は入れない。古い名前は読み替え、同じ行が両方あれば今の名前を先にする) */
export function seedRows(list) {
  if (!Array.isArray(list?.rows)) throw new Stop(4, "番人の一覧に rows がありません");
  const named = list.rows
    .filter((r) => r && typeof r.conversation === "string")
    .map((r) => ({ ...r, key: ALIASES[r.key] ?? r.key, alias: r.key in ALIASES }))
    .filter((r) => ROW_KEYS.includes(r.key));
  const rows = ROW_KEYS.map((k) => named.find((r) => r.key === k && !r.alias) ?? named.find((r) => r.key === k))
    .filter(Boolean)
    .map(({ alias, ...r }) => ({ ...r, keep: true }));
  if (!rows.length) throw new Stop(4, "番人の一覧に、画面の 4 行 (global・tsunagi・html-qa・harmony) に当たる行がありません");
  return rows;
}

/** source は、--list で渡した一覧のときだけ { name, same }。same は今の番人の一覧と比べた結果 (比べられなければ null) */
export function seedExplain(rows, source) {
  const names = rows.map((r) => `${r.key} (会話 ${short(r.conversation)})`).join("・");
  const compared = !source ? "" : source.same === true ? "今の番人の一覧と比べて同じ中身です" : source.same === false ? "今の番人の一覧とは中身が違います" : "今の番人の一覧は読めず、比べていません";
  const from = source ? `渡した一覧 (${source.name}。${compared}) ` : "今の番人の一覧";
  return {
    change: cutText(`画面の [まとめ役の会話] の行を、${from}の ${rows.length} 行 (${names}) で埋めます。持ち方は keep です。会話の ID は詳しくに全部出ます`, 300),
    benefit: "利用者が会話の ID を打たなくても、画面の行が埋まります。番人は次の周から、画面の一覧を取って、落ちた会話を同じ会話で開き直します",
    risk: !source || source.same === true
      ? "低い。行の中身は今の番人の一覧と同じで、新しい会話は開きません。画面の 4 行に無い行 (taxapp など) は、番人が今の一覧から残します"
      : "渡した一覧の中身が画面の行になり、番人は次の周からその行で開き直します。変わる行と項目を、この頁で確かめてください。画面の 4 行に無い行 (taxapp など) は、番人が今の一覧から残します",
    undo: "設定の詳細の [まとめ役の会話] で行を直して保存します。keep を外せば、番人はその行を見ません",
  };
}

export async function cmdCoordinatorRows(args) {
  const { pos, opt } = parse(args, ["list"], ["seed"]);
  if (pos.length || (opt.list && !opt.seed)) throw new Stop(2, `使い方: harbor.mjs ${usage}`);
  if (opt.seed) return seed(opt.list);
  const r = await callOnce("POST", "/api/agent/coordinator-rows", { conversationId: needConv() }, needToken());
  if (r.status === 404 && r.data?.code === "404-not-coordinator") throw new Stop(4, "番人の一覧を読めません: この会話は、全体の会話ではありません");
  if (r.status !== 200) throw refuse(r.status, "番人の一覧を読めません", r.data);
  console.log(JSON.stringify({ rows: r.data.rows }));
}

const readList = (file) => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { throw new Stop(4, `番人の一覧を読めません: ${file}`); }
};

/** 渡した一覧の行が、今の番人の一覧から作る行と同じか。今の一覧が読めなければ null */
function sameAsCurrent(rows) {
  try { return isDeepStrictEqual(rows, seedRows(readList(defaultList()))); } catch { return null; }
}

async function seed(given) {
  const rows = seedRows(readList(given || defaultList()));
  const explain = seedExplain(rows, given ? { name: path.basename(given), same: sameAsCurrent(rows) } : undefined);
  const r = await callOnce("POST", "/api/agent/settings-proposals", { conversationId: needConv(), scope: "global", changes: { "coordinator.rows": JSON.stringify(rows) }, ...Object.fromEntries(Object.entries(explain).map(([k, v]) => [k, mask(v)])) }, needToken());
  if (r.status === 201) {
    console.log(`harbor: まとめ役の会話の行 (${rows.length} 行) を、許可の依頼 #${r.data.id} として出しました (人が許可の頁 /permits/${r.data.id} で [適用する] を押すと、画面の行が埋まります)`);
    return;
  }
  if (r.data?.code === "400-no-change") { console.log(`harbor: 画面の行は、もう${given ? "渡した一覧" : "今の番人の一覧"}と同じです (案は出していません)`); return; }
  if (r.status === 404 && r.data?.code === "404-not-coordinator") throw new Stop(4, "案を出せません: この会話は、全体の会話ではありません");
  if (r.data?.message && [400, 403, 404, 409].includes(r.status)) throw new Stop(4, `案を出せません: ${r.data.message}`);
  throw refuse(r.status, "案を出せません", r.data);
}
