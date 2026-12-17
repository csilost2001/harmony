// harbor.mjs のコマンド
//   node harbor.mjs permit ask|list|withdraw|show|result …                  人に押してもらう許可の依頼 (窓口と全体。HB-546)
//   permit use --scope …   門番 (フック) が、命令の全文と同じ範囲の許可を 1 回だけ使う (HB-731)
//   permit ask --action …  設定以外の操作の承認 (HB-608)。permit show <番号> --scope … [--use] で同意として使えるかを確かめ、permit result <番号> --done|--failed --summary … で結果を書き戻す
import { randomUUID } from "node:crypto";
import { cutText, Stop, mask, parse, refuse } from "./_base.mjs";
import { needToken, needConv, callOnce, takeWaitingKey } from "./_net.mjs";
import { readSets, NOT_WINDOW_NOR_GLOBAL } from "./settings.mjs";
import { EXPLAIN_NAMES, readExplain } from "./_explain.mjs";

// 人に押してもらう「許可の依頼」(カード HB-546・docs/handwritten/c546-permit.md)。出しただけでは効かない。人が許可すると harbor が実行し、結果が受け箱に届く
const PERMIT_USAGE = '使い方: harbor.mjs permit ask --project <略号> --set 名前=値 [--set …] [--set-file 名前=ファイル] --change "<何が変わるか>" --benefit "<よくなること>" --risk "<危なさ>" --undo "<戻し方>" [--reason "<理由>"] [--effect "<すぐ起きること>"] [--card <番号|HB-番号>] [--expires <分>] [--atomic] / permit ask --kind limit-open --until <HH:MM|ISO> --reason … / permit ask --kind boost --max <数> --until <HH:MM|ISO> --reason … / permit ask --kind window-key|global-key --reason … (鍵を失った窓口・全体も出せる) / permit ask (--global | --project <略号>) --action "<何をするか>" --scope "<範囲>" --change "<何が変わるか>" --benefit "<よくなること>" --risk "<危なさ>" --undo "<戻し方>" [--guarded] (設定以外の操作の承認) / permit show <番号> --scope "<これから実行する範囲>" [--use] / permit result <番号> --done|--failed --summary "<結果>" / permit use --scope "<命令の全文>" [--use-key <id>] / permit list / permit withdraw <番号>';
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
    await takeWaitingKey(needToken(), needConv());
    const r = await callOnce("POST", "/api/agent/permits/mine", { conversationId: needConv() }, needToken());
    if (r.status !== 200) throw refusePermit(r, "依頼を読めません");
    if (!r.data.permits.length) return console.log("harbor: 許可の依頼はありません");
    for (const p of r.data.permits) {
      console.log(`#${p.id} ${PERMIT_STATES[p.state] ?? p.state} ${p.projectName ?? ""}${p.failure ? ` (${p.failure})` : ""}${p.replacedBy ? ` (#${p.replacedBy} に出し直した)` : ""}`);
      for (const row of p.rows) console.log(permitRow(row));
    }
    return;
  }
  if (sub === "show") {
    const { pos, opt } = parse(rest, ["scope"], ["use"]);
    if (pos.length !== 1 || !/^#?\d+$/.test(pos[0])) throw new Stop(2, PERMIT_USAGE);
    if (opt.use && opt.scope === undefined) throw new Stop(2, "--use (使って閉じる) には、これから実行する範囲 --scope が要ります");
    const n = Number(pos[0].replace("#", ""));
    const r = await callOnce("POST", `/api/agent/permits/${n}/show`, { conversationId: needConv(), ...(opt.scope !== undefined ? { scope: String(opt.scope) } : {}), ...(opt.use ? { use: true } : {}) }, needToken());
    const c = r.data?.consent ?? r.data?.details?.consent;
    if (r.status === 409 && c) {
      console.log(`harbor: 許可 #${n} は、同意として使えません: ${(c.reasons ?? []).join("・")}`);
      throw new Stop(1, "同意として使えません (聞き直してください)");
    }
    if (r.status !== 200) throw refusePermit(r, "許可を読めません");
    const p = r.data.permit, a = p.action;
    console.log(`#${p.id} ${PERMIT_STATES[p.state] ?? p.state}: ${p.title}${a?.guarded ? " [守りのもの]" : ""}`);
    if (a) console.log(`  範囲: ${a.scope}\n  使った: ${a.used ? "はい (1 回限り)" : "いいえ"}${a.result ? `\n  結果: ${a.result.status === "done" ? "完了" : "失敗"}・${a.result.summary}` : ""}`);
    console.log(`  同意として使える: ${c.usable || opt.use ? "はい" : "いいえ"} (許可 ${c.allowed ? "済" : "なし"}・本人確認 ${c.guarded ? (c.verified ? "済" : "なし") : "不要"}・範囲 ${c.scopeMatch === null ? "未確認 (--scope で確かめる)" : c.scopeMatch ? "一致" : "不一致"}・${c.used ? "使用済み" : "未使用"})${c.reasons?.length ? `\n  理由: ${c.reasons.join("・")}` : ""}`);
    if (opt.use) console.log("harbor: 許可を使いました (1 回限り。実行したら permit result で結果を書き戻してください)");
    if (!c.usable && !opt.use) throw new Stop(1, "同意として使えません");
    return;
  }
  // 門番 (フック) 向け: これから打つ命令と範囲が同じ許可を 1 回だけ使う (HB-731)。使えれば終了コード 0、無ければ 1
  if (sub === "use") {
    const { pos, opt } = parse(rest, ["scope", "use-key"]);
    const scope = String(opt.scope ?? "").trim();
    if (pos.length || !scope) throw new Stop(2, "使い方: harbor.mjs permit use --scope \"<これから打つ命令の全文>\" [--use-key <フックの tool_use_id>]");
    const list = await callOnce("POST", "/api/agent/permits/mine", { conversationId: needConv() }, needToken());
    if (list.status !== 200) throw refusePermit(list, "依頼を読めません");
    const found = list.data.permits.filter((p) => p.action?.scope === scope && ["Allowed", "Partial"].includes(p.state));
    const gateKey = String(opt["use-key"] ?? randomUUID());
    const why = [];
    for (const p of found.slice(0, 5)) {
      const r = await callOnce("POST", `/api/agent/permits/${p.id}/show`, { conversationId: needConv(), scope, use: true, gateKey }, needToken());
      if (r.status === 200) return console.log(`harbor: 許可 #${p.id} を使いました (実行したら permit result ${p.id} --done|--failed --summary "…")`);
      if (r.status !== 409) throw refusePermit(r, "許可を使えません");
      why.push(`#${p.id}: ${(r.data?.consent ?? r.data?.details?.consent)?.reasons?.join("・") ?? r.data?.message ?? "使えません"}`);
    }
    throw new Stop(1, `使える許可がありません${why.length ? ` (${why.join(" / ")})` : " (範囲が命令の全文と同じ、許可された依頼が無い)"}`);
  }
  if (sub === "result") {
    const { pos, opt } = parse(rest, ["summary"], ["done", "failed"]);
    if (pos.length !== 1 || !/^#?\d+$/.test(pos[0]) || !!opt.done === !!opt.failed) throw new Stop(2, PERMIT_USAGE);
    const summary = String(opt.summary ?? "").trim();
    if (!summary) throw new Stop(2, "--summary (実行の結果) が要ります");
    const n = Number(pos[0].replace("#", ""));
    const r = await callOnce("POST", `/api/agent/permits/${n}/result`, { conversationId: needConv(), status: opt.done ? "done" : "failed", summary: cutText(mask(summary), 500) }, needToken());
    if (r.status !== 200) throw refusePermit(r, "結果を書き戻せません");
    return console.log(`harbor: 許可の依頼 #${n} の結果 (${opt.done ? "完了" : "失敗"}) を許可の頁に書きました`);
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
  // 鍵の依頼 (HB-549): 鍵が無い・断られた窓口と全体が出せる口。会話の ID とトークンだけで出し、鍵の依頼しか出せない
  if (others.includes("window-key") || others.includes("global-key")) {
    const { pos: kp, opt: ko } = parse(others, ["reason", "kind", "expires"], []);
    if (kp.length || count || (ko.kind !== "window-key" && ko.kind !== "global-key")) throw new Stop(2, PERMIT_USAGE);
    const why = String(ko.reason ?? "").trim();
    if (!why) throw new Stop(2, "--reason (そうしてほしい理由) が要ります。人に見え、経過に残ります");
    if (ko.expires !== undefined && !/^\d{1,6}$/.test(String(ko.expires))) throw new Stop(2, "--expires は分の数です");
    const kr = await callOnce("POST", "/api/agent/permits/key", { conversationId: needConv(), kind: ko.kind, reason: cutText(mask(why), 500), ...(ko.expires !== undefined ? { expiresInMin: Number(ko.expires) } : {}) }, needToken());
    if (kr.status !== 201) throw refusePermit(kr, "鍵の依頼を出せません");
    console.log(`harbor: 許可の依頼 #${kr.data.id} を出しました (${ko.kind === "window-key" ? "窓口の鍵" : "全体の鍵"})。admin が許可すると、受け取りの窓が 10 分開きます。許可の知らせが届いたら、10 分のうちに harbor.mjs key pickup で鍵を受け取ります`);
    return;
  }
  const { pos, opt } = parse(others, ["project", "reason", "effect", "card", "expires", "kind", "until", "max", "action", "scope", ...EXPLAIN_NAMES], ["atomic", "global", "guarded"]);
  // 設定以外の操作の承認 (HB-608)。harbor は実行しない。許可されたら、頼んだ会話が実行して permit result で書き戻す
  if (opt.action !== undefined) {
    if (pos.length || count || opt.kind || opt.until !== undefined || opt.max !== undefined || (!opt.project && !opt.global) || (opt.project && opt.global)) throw new Stop(2, PERMIT_USAGE);
    if (!String(opt.scope ?? "").trim()) throw new Stop(2, "--scope (範囲 (ブランチと先頭の commit・コンテナの名前など)) が要ります。人に見え、許可の頁に出ます");
    const explain = readExplain(opt);
    if (opt.expires !== undefined && !/^\d{1,6}$/.test(String(opt.expires))) throw new Stop(2, "--expires は分の数です");
    const part = (k, max) => cutText(mask(String(opt[k]).trim()), max);
    const ar = await callOnce("POST", "/api/agent/permits", {
      conversationId: needConv(), kind: "action", ...(opt.project ? { project: opt.project } : {}),
      action: part("action", 200), scope: part("scope", 400), ...explain,
      ...(opt.reason ? { reason: cutText(mask(String(opt.reason)), 500) } : {}), ...(opt.guarded ? { guarded: true } : {}),
      ...(opt.card ? { card: String(opt.card) } : {}), ...(opt.expires !== undefined ? { expiresInMin: Number(opt.expires) } : {}),
    }, needToken());
    if (ar.status !== 201) throw refusePermit(ar, "依頼を出せません");
    console.log(`harbor: 許可の依頼 #${ar.data.id} を出しました (操作の承認。harbor は実行しません)。許可の頁 (/permits/${ar.data.id}) か「あなたの番」で人が押すと、この会話の受け箱に知らせが届きます。届いたら permit show ${ar.data.id} --scope "<範囲>" --use で 1 回だけ使い、実行して permit result ${ar.data.id} --done|--failed --summary "…" で結果を書き戻します`);
    if ((ar.data.rows ?? []).some((x) => x.needsReauth)) console.log("harbor: 守りのもの (本番への反映・force push・ほかの人のブランチの削除・秘密や鍵・権限・公開の範囲の変更) は、人がパスキーで本人確認して許可します");
    return;
  }
  // 期限つきの 2 つ (HB-550) は全体に効くので、--project と --set は要らない
  const timed = opt.kind === "limit-open" || opt.kind === "boost";
  if (pos.length || (timed ? count || !opt.until || (opt.kind === "boost") !== (opt.max !== undefined) : !opt.project || !count || opt.until !== undefined || opt.max !== undefined)) throw new Stop(2, PERMIT_USAGE);
  if (opt.max !== undefined && !/^\d{1,2}$/.test(String(opt.max))) throw new Stop(2, "--max は数です");
  const reason = String(opt.reason ?? "").trim();
  // 設定の依頼は説明の 4 つが要る (HB-604。理由は省ける)。期限つきの 2 つは理由だけ
  const explain = timed ? {} : readExplain(opt);
  if (timed && !reason) throw new Stop(2, "--reason (そうしてほしい理由) が要ります。人に見え、経過に残ります");
  if (opt.expires !== undefined && !/^\d{1,6}$/.test(String(opt.expires))) throw new Stop(2, "--expires は分の数です");
  const body = {
    conversationId: needConv(), kind: opt.kind ?? "setting", ...(timed ? { until: String(opt.until), ...(opt.max !== undefined ? { max: Number(opt.max) } : {}) } : { project: opt.project, changes }), ...explain, ...(reason ? { reason: cutText(mask(reason), 500) } : {}),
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

export const usage = 'permit ask (--global | --project <略号>) --action … --scope … --change … --benefit … --risk … --undo … / permit show <番号> --scope … [--use] / permit use --scope <命令> / permit result <番号> --done|--failed --summary … / permit ask --project <略号> --set 名前=値 … --change … --benefit … --risk … --undo … / permit ask --kind limit-open|boost --until <時刻> [--max <数>] --reason … / permit list / permit withdraw <番号>';
