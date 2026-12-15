// harbor.mjs のコマンド
//   node harbor.mjs permit ask|list|withdraw …                              人に押してもらう許可の依頼 (窓口と全体。HB-546)
import { cutText, Stop, mask, parse, refuse } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";
import { readSets, NOT_WINDOW_NOR_GLOBAL } from "./settings.mjs";

// 人に押してもらう「許可の依頼」(カード HB-546・docs/handwritten/c546-permit.md)。出しただけでは効かない。人が許可すると harbor が実行し、結果が受け箱に届く
const PERMIT_USAGE = '使い方: harbor.mjs permit ask --project <略号> --set 名前=値 [--set …] [--set-file 名前=ファイル] --reason "<理由>" [--effect "<すぐ起きること>"] [--card <番号|HB-番号>] [--expires <分>] [--atomic] / permit ask --kind limit-open --until <HH:MM|ISO> --reason … / permit ask --kind boost --max <数> --until <HH:MM|ISO> --reason … / permit list / permit withdraw <番号>';
const PERMIT_STATES = { Pending: "待ち", Applying: "実行中", Allowed: "許可済み", Partial: "一部を許可", Denied: "やめた", Expired: "期限切れ", Withdrawn: "取り下げ", Failed: "実行に失敗", Undone: "元に戻した" };
const permitRow = (row) => `  ${row.no}. ${row.needsReauth ? "[本人確認] " : ""}${row.label}: ${JSON.stringify(row.from)} → ${JSON.stringify(row.to)}`;
function refusePermit(r, what) {
  const code = r.data?.code;
  if (r.status === 404 && code === "404-not-coordinator") return new Stop(4, `${what}: ${NOT_WINDOW_NOR_GLOBAL}`);
  if (code === "400-unknown") return new Stop(4, `${what}: ${r.data.message}\n使える項目: ${(r.data.names ?? []).join(", ")}`);
  if (r.data?.message && [400, 403, 404, 409, 429].includes(r.status)) return new Stop(4, `${what}: ${r.data.message}`);
  return refuse(r.status, what, r.data);
}
export async function cmdPermit(args) {
  const [sub, ...rest] = args;
  if (sub === "list") {
    if (rest.length) throw new Stop(2, PERMIT_USAGE);
    const r = await callOnce("POST", "/api/agent/permits/mine", { conversationId: needConv() }, needToken());
    if (r.status !== 200) throw refusePermit(r, "依頼を読めません");
    if (!r.data.permits.length) return console.log("harbor: 許可の依頼はありません");
    for (const p of r.data.permits) {
      console.log(`#${p.id} ${PERMIT_STATES[p.state] ?? p.state} ${p.projectName ?? ""}${p.failure ? ` (${p.failure})` : ""}${p.replacedBy ? ` (#${p.replacedBy} に出し直した)` : ""}`);
      for (const row of p.rows) console.log(permitRow(row));
    }
    return;
  }
  if (sub === "withdraw") {
    if (rest.length !== 1 || !/^#?\d+$/.test(rest[0])) throw new Stop(2, PERMIT_USAGE);
    const n = Number(rest[0].replace("#", ""));
    const r = await callOnce("POST", `/api/agent/permits/${n}/withdraw`, { conversationId: needConv() }, needToken());
    if (r.status !== 200) throw refusePermit(r, "取り下げられません");
    return console.log(`harbor: 許可の依頼 #${n} を取り下げました`);
  }
  if (sub !== "ask") throw new Stop(2, PERMIT_USAGE);
  const { changes, count, others } = readSets(rest);
  const { pos, opt } = parse(others, ["project", "reason", "effect", "card", "expires", "kind", "until", "max"], ["atomic"]);
  // 期限つきの 2 つ (HB-550) は全体に効くので、--project と --set は要らない
  const timed = opt.kind === "limit-open" || opt.kind === "boost";
  if (pos.length || (timed ? count || !opt.until || (opt.kind === "boost") !== (opt.max !== undefined) : !opt.project || !count || opt.until !== undefined || opt.max !== undefined)) throw new Stop(2, PERMIT_USAGE);
  if (opt.max !== undefined && !/^\d{1,2}$/.test(String(opt.max))) throw new Stop(2, "--max は数です");
  const reason = String(opt.reason ?? "").trim();
  if (!reason) throw new Stop(2, "--reason (そうしてほしい理由) が要ります。人に見え、経過に残ります");
  if (opt.expires !== undefined && !/^\d{1,6}$/.test(String(opt.expires))) throw new Stop(2, "--expires は分の数です");
  const body = {
    conversationId: needConv(), kind: opt.kind ?? "setting", ...(timed ? { until: String(opt.until), ...(opt.max !== undefined ? { max: Number(opt.max) } : {}) } : { project: opt.project, changes }), reason: cutText(mask(reason), 500),
    ...(opt.effect ? { effect: cutText(mask(String(opt.effect)), 200) } : {}),
    ...(opt.card ? { card: String(opt.card) } : {}),
    ...(opt.expires !== undefined ? { expiresInMin: Number(opt.expires) } : {}),
    ...(opt.atomic ? { atomic: true } : {}),
  };
  const r = await callOnce("POST", "/api/agent/permits", body, needToken());
  if (r.status !== 201) throw refusePermit(r, "依頼を出せません");
  console.log(`harbor: 許可の依頼 #${r.data.id} を出しました (まだ効きません。admin が許可すると harbor が実行し、結果が受け箱に届きます)`);
  for (const row of r.data.rows ?? []) console.log(permitRow(row));
  if ((r.data.rows ?? []).some((x) => x.needsReauth)) console.log("harbor: [本人確認] の項目は、今はこの口では許可できません (外して許可されます)。急ぐなら harbor settings propose で出してください");
}

export const usage = 'permit ask --project <略号> --set 名前=値 … --reason … / permit ask --kind limit-open|boost --until <時刻> [--max <数>] --reason … / permit list / permit withdraw <番号>';
