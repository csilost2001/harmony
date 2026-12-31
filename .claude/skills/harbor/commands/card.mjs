// harbor.mjs のコマンド
//   node harbor.mjs card hold <番号> [--until <時刻> | --release] --reason "<理由>"   窓口だけ。既定の流れの上書き (期限つき・カード HB-501)
//   node harbor.mjs card move --force <番号> <状態> --reason "<理由>"        窓口だけ。表の外の 5 つの先 (対応待ち・レビュー待ち・止まった・起票・完了) へ (HB-502)
//   全体のオーケストレーター (全体の鍵・docs/orchestrator-override.md の 5 章): card move・edit・note・hold・queue・question answer・question reroute に --as-proxy を付けると、窓口の代理で動かす (窓口がいないときと、窓口宛ての問いが 15 分答えられていないカードだけ)。相手のプロジェクトは呼び名 (HB-12) で指す
//   node harbor.mjs card move <番号> <状態> --reason "<理由>" [--without-merge]   窓口だけ。--without-merge は取り込みの記録が無いカードを取り込まずに完了にする (HB-836)。人の代わりにカードを動かす (止まった → 対応待ち・確認待ち → 完了など。カード 364)
//       状態は Ready・Done・Withdrawn・Draft などか、日本語の名前 (対応待ち・完了・取り下げ・起票…)。経過に「人の代わり」の印が残る
//
//   node harbor.mjs card new --title T --body B --acceptance A [--kind K] [--priority 1-3] [--touches a,b] [--depends HB-n,HB-m] [--requirements REQ-3,REQ-5] [--model M --effort E --review-model M --reason "<理由>"] [--project <略号>] [--issue <課題の番号>]   窓口だけ。対応待ちのカードを起票する (カード 371)。--issue は GitHub の課題の番号 (設定「カードに課題を必ず付ける」が入のプロジェクトでは必須。無い・閉じた・PR の番号・同じ課題の 2 枚目は断る。HB-993)。--project は起票先。ほかのプロジェクトを指せるのは全体のオーケストレーターの会話だけ (起票だけ。カード 413)
//   node harbor.mjs card edit <番号> [--touches a,b | --add-touches a,b --remove-touches c] [--acceptance 文 | --append-acceptance 文] [--append-body 文] [--priority 1-3] [--depends HB-n,HB-m] [--undepend HB-n] [--model M] [--effort E] [--review-model M] [--reason "<理由>"] [--signoff required] [--issue <課題の番号|0>]   窓口だけ。--issue は課題の番号を付ける (0 で外す。起票・対応待ちのカードだけ・HB-993)。作業中でないカード (起票・対応待ち・判断待ち・止まった) を直す。--touches は一覧の全部の置き換え ("" は消す)。足す・外すは --add-touches・--remove-touches。消えた道は出力に出る。--acceptance (置き換え) は起票・対応待ちだけで、ほかは --append-acceptance (カード HB-639)。--depends は依存に足し、--undepend は外す。ほかのプロジェクトのカードは 略号-番号 (例 TG-49) で指せて、相手が完了になるまで回を起こさない (カード HB-718)。--model "" / --effort "" は役の既定に戻す。モデル・深さを指定するときは --reason が要る (カード 444)。--review-model はこのカードのレビューのモデル ("" は役の既定に戻す)。これだけの直しは、作業中・レビュー待ちでも、レビューの回が開く前なら効く (HB-932)
//   node harbor.mjs card retry <番号|HB-番号> [--model M] [--split] [--reason "<理由>"]   窓口だけ。レビューの往復の上限で止まったカードを 1 回で戻す。直っていない must を補足に並べ、往復をあと 1 回だけ許して対応待ちへ。--split は must を続きのカードに起票する (HB-635)。自動では使わない
//   node harbor.mjs card link-pr <番号|HB-番号> --pr <PR の番号> --branch <ブランチ> [--url URL] [--as-proxy]   窓口・全体。回の無いカード (まとめ役が手で進めた) に PR と枝を結ぶ (HB-749)。結んだあと card move --force <番号> Done が、PR のマージの確かめで通る
//   node harbor.mjs card note <番号|HB-番号> "<文>"                          窓口だけ。カードに補足を足す (2000 文字まで)。作業中のカードにも書け、担当のセッションに届く (カード 434)
//   node harbor.mjs card goal <番号|HB-番号> [on|off|default [--from N --to N] [--turns N] [--minutes N] --reason "<理由>"]   窓口だけ。カードごとの goal の選びを変える (default は選びを空に戻す)。値を書かなければ、いまの選び・設定の既定・使った分を読む (HB-998)
//   card new・card move … Ready の --first "利用者: <言葉>"   設定「貯めてから始める」が入のとき、利用者が先に始めると言ったカードだけ、貯めずに始める (経過に残る・HB-1149)
import { execFileSync } from "node:child_process";
import { cutText, firstArg, pileText, Stop, mask, parse, refuse, list, cardArg, refOf, refField, noCard, STATES, stateName, MAX_REASON } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";
import { gitTry } from "./_git.mjs";
import { NOT_COORDINATOR, overrideAt, proxyField, refusedByScope, override } from "./_scope.mjs";

function stateKey(v) {
  if (Object.hasOwn(STATES, v)) return v;
  const hit = Object.entries(STATES).find(([, name]) => name === v);
  if (hit) return hit[0];
  throw new Stop(2, `知らない状態です: ${v} (${Object.entries(STATES).map(([k, n]) => `${k}=${n}`).join("・")})`);
}
const CARD_USAGE = "使い方: harbor.mjs card move <番号> <状態> --reason \"<理由>\" / card new --title … --body … --acceptance … [--kind …] [--priority 1-3] [--touches …] [--depends …] [--requirements …] [--model …] [--effort …] [--review-model …] [--reason …] [--project <略号>] [--issue <課題の番号>] / card edit <番号> [--touches … | --add-touches … --remove-touches …] [--acceptance … | --append-acceptance …] [--append-body …] [--priority 1-3] [--depends …] [--undepend …] [--model …] [--effort …] [--review-model …] [--reason …] [--signoff required] [--issue <課題の番号|0>] / card note <番号> \"<文>\" / card goal <番号> [on|off|default … --reason …]";

// 課題の番号 (HB-993)。#12 も通す。card edit の 0 は外す
function issueArg(v, allowZero) {
  const m = /^#?([0-9]{1,9})$/.exec(String(v ?? "").trim());
  if (!m || (!allowZero && Number(m[1]) === 0)) throw new Stop(2, `--issue は GitHub の課題の番号です (例 47${allowZero ? "。0 で外す" : ""})`);
  return Number(m[1]);
}
// 課題の番号の断り (HB-993)。番号が無い・無い課題・閉じた・PR・同じ課題のカードがある・対応待ちに入れられない
function issueRefusal(r, what) {
  if ((r.status === 400 && r.data?.code === "400-issue") || (r.status === 422 && r.data?.code === "422-issue")) throw new Stop(4, `${what}: ${r.data.message}`);
}

function priorityArg(v) {
  if (!/^[1-3]$/.test(v)) throw new Stop(2, "--priority は 1 (高)・2 (中)・3 (低) です");
  return Number(v);
}

// モデル・思考の深さの指定と、その理由 (カード 444)。理由は経過に残る。card edit の空 ("") は役の既定に戻す
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
function modelArgs(opt, allowEmpty) {
  const f = {};
  for (const [k, field] of [["model", "model"], ["effort", "effort"], ["review-model", "reviewModel"]]) {
    if (opt[k] === undefined) continue;
    const v = opt[k].trim();
    if (!v && !allowEmpty) throw new Stop(2, `--${k} が空です`);
    f[field] = v;
  }
  if (f.effort && !EFFORTS.includes(f.effort)) throw new Stop(2, `--effort は ${EFFORTS.join("・")} のどれかです`);
  const reason = String(opt.reason ?? "").trim();
  if (!Object.keys(f).length) {
    if (opt.reason !== undefined) throw new Stop(2, "--reason は --model・--effort・--review-model と一緒に使います");
    return f;
  }
  if (!reason) throw new Stop(2, "--model・--effort・--review-model を指定するときは --reason (理由) が要ります。経過に残ります");
  f.reason = cutText(mask(reason), MAX_REASON);
  return f;
}

// 窓口が人の代わりに、対応待ちのカードを起票する (カード 371)
export async function cmdCardNew(args) {
  const { pos, opt } = parse(args, ["title", "body", "acceptance", "kind", "priority", "touches", "depends", "project", "model", "effort", "review-model", "reason", "requirements", "issue", "first"]);
  if (pos.length) throw new Stop(2, CARD_USAGE);
  const missing = ["title", "body", "acceptance"].filter((k) => !String(opt[k] ?? "").trim());
  if (missing.length) throw new Stop(2, `${missing.map((k) => `--${k}`).join("・")} が要ります`);
  const f = { title: opt.title, body: mask(opt.body), acceptance: mask(opt.acceptance) };
  if (opt.kind !== undefined) f.kind = opt.kind;
  if (opt.project !== undefined) {
    if (!/^[A-Za-z]{2,4}$/.test(opt.project)) throw new Stop(2, "--project はプロジェクトの略号です (例 HB)");
    f.project = opt.project;
  }
  if (opt.priority !== undefined) f.priority = priorityArg(opt.priority);
  if (opt.touches !== undefined) f.touches = list(opt.touches).join("\n");
  if (opt.depends !== undefined) f.depends = list(opt.depends).map((d) => cardArg(d, "--depends")).map((c) => c.ref ?? String(c.n));
  if (opt.requirements !== undefined) f.requirements = list(opt.requirements).join(",");
  if (opt.issue !== undefined) f.issue = issueArg(opt.issue, false);
  if (opt.first !== undefined) f.first = firstArg(opt.first);
  Object.assign(f, modelArgs(opt, false));
  const conv = needConv(), token = needToken();
  const r = await callOnce("POST", "/api/agent/cards", { conversationId: conv, ...f }, token);
  if (r.status === 201) {
    const name = `カード ${refOf(r.data)}${f.issue ? ` (課題 #${f.issue})` : ""}`;
    return console.log(`harbor: ${pileText(r.data, name) ?? `カード ${refOf(r.data)} を対応待ちで起票しました${f.issue ? ` (課題 #${f.issue})` : ""}`} (人の代わり・経過に残しました)`);
  }
  issueRefusal(r, "起票できません");
  if (r.status === 404 && r.data?.code === "404-not-coordinator") throw new Stop(4, `起票できません: ${NOT_COORDINATOR}${f.project ? "。ほかのプロジェクトに起票できるのは、設定 orchestrator.global に登録した全体の会話だけです" : ""}`);
  if (r.status === 400 && r.data?.code === "400-no-depends") throw new Stop(4, "起票できません: --depends に指したカードが見つかりません (ほかのプロジェクトのカードは 略号-番号 で指す。見えないプロジェクトのカードは指せません)");
  if (r.data?.code === "400-model") throw new Stop(4, `起票できません: ${r.data.message}`);
  if (r.status === 400 && r.data?.code === "400-no-project") throw new Stop(4, `起票できません: 略号 ${f.project} のプロジェクトがありません (harbor overview で確かめてください)`);
  throw refuse(r.status, "起票できません", r.data);
}

// 影響範囲の見込みを直したときに、消えた道と、外すと指したのに無かった道を出す。古い harbor は removedTouches を返さない
function printTouches(f, removed) {
  if (!Array.isArray(removed)) return;
  if (removed.length) console.log(`  影響範囲の見込みから消えた道: ${removed.join(", ")}`);
  const absent = (f.removeTouches ?? "").split("\n").filter((p) => p && !removed.includes(p));
  if (absent.length) console.log(`  外すと指したが、影響範囲の見込みに無かった道: ${absent.join(", ")}`);
}

// 窓口が人の代わりに、作業中でないカードの影響範囲の見込み・終わりの条件・本文 (追記)・優先度を直す (カード 371・HB-639)
export async function cmdCardEdit(args) {
  const { pos, opt } = parse(args, ["touches", "add-touches", "remove-touches", "acceptance", "append-acceptance", "append-body", "priority", "model", "effort", "review-model", "reason", "signoff", "depends", "undepend", "issue"], ["as-proxy"]);
  if (pos.length !== 1) throw new Stop(2, CARD_USAGE);
  const target = cardArg(pos[0], "カードの番号");
  const f = {};
  if (opt.touches !== undefined) f.touches = list(opt.touches).join("\n");
  for (const [k, field] of [["add-touches", "addTouches"], ["remove-touches", "removeTouches"]]) {
    if (opt[k] === undefined) continue;
    if (opt.touches !== undefined) throw new Stop(2, `--touches (全部の置き換え) と --${k} は一緒に使えません`);
    f[field] = list(opt[k]).join("\n");
    if (!f[field]) throw new Stop(2, `--${k} が空です`);
  }
  if (opt.acceptance !== undefined && opt["append-acceptance"] !== undefined) throw new Stop(2, "--acceptance (置き換え) と --append-acceptance は一緒に使えません");
  for (const [k, field] of [["append-body", "appendBody"], ["acceptance", "acceptance"], ["append-acceptance", "appendAcceptance"]]) {
    if (opt[k] === undefined) continue;
    if (!opt[k].trim()) throw new Stop(2, `--${k} が空です`);
    f[field] = mask(opt[k]);
  }
  if (opt.priority !== undefined) f.priority = priorityArg(opt.priority);
  Object.assign(f, modelArgs(opt, true));
  if (opt.signoff !== undefined) {
    if (opt.signoff !== "required") throw new Stop(2, "--signoff は required (署名の印を付ける) だけです。外すのは画面で署名者がします");
    f.signoffRequired = true;
  }
  for (const k of ["depends", "undepend"]) {
    if (opt[k] === undefined) continue;
    f[k] = list(opt[k]).map((d) => cardArg(d, `--${k}`)).map((c) => c.ref ?? String(c.n));
    if (!f[k].length) throw new Stop(2, `--${k} が空です`);
  }
  if (opt.issue !== undefined) f.issue = issueArg(opt.issue, true);
  if (!Object.keys(f).length) throw new Stop(2, "直す項目 (--touches・--add-touches・--remove-touches・--acceptance・--append-acceptance・--append-body・--priority・--model・--effort・--review-model・--depends・--undepend・--signoff・--issue) が要ります");
  const conv = needConv(), token = needToken();
  const r = await callOnce("POST", `/api/agent/cards/${target.n}/edit`, { conversationId: conv, ...f, ...refField(target), ...proxyField(opt) }, token);
  if (r.status === 200) {
    console.log(`harbor: カード ${r.data?.cardRef ?? target.n} を直しました (人の代わり・経過に残しました)`);
    printTouches(f, r.data?.removedTouches);
    return;
  }
  refusedByScope(r, "カードを直せません");
  issueRefusal(r, "カードを直せません");
  if (r.data?.code === "400-model") throw new Stop(4, `カードを直せません: ${r.data.message}`);
  if (r.status === 400 && r.data?.code === "400-body-too-long") throw new Stop(4, "カードを直せません: 追記すると本文が 20000 文字を越えます");
  if (r.status === 400 && r.data?.code === "400-no-depends") throw new Stop(4, "カードを直せません: --depends・--undepend に指したカードが見つかりません (ほかのプロジェクトのカードは 略号-番号 で指す。見えないプロジェクトのカードは指せません)");
  if (r.status === 400 && r.data?.code === "DEPENDS_CYCLE") throw new Stop(4, "カードを直せません: 依存が輪になります (自分自身か、このカードに依存しているカードは指せません)");
  if (r.status === 400 && r.data?.code === "400-acceptance-too-long") throw new Stop(4, "カードを直せません: 追記すると終わりの条件が 20000 文字を越えます");
  if (r.status === 400 && r.data?.code === "400-touches-too-long") throw new Stop(4, "カードを直せません: 足すと影響範囲の見込みが 2000 文字を越えます");
  if (r.status === 409 && r.data?.code === "409-started") throw new Stop(4, "カードを直せません: --acceptance (置き換え) は起票・対応待ちのカードだけです。--append-acceptance で足してください");
  if (r.status === 409) throw new Stop(4, `カードを直せません: ${r.data?.code === "409-mirror" ? "手動版の写しのカードです (読むだけ)" : r.data?.code === "409-busy" ? "作業中・レビュー中などのカードは直せません (直せるのは起票・対応待ち・判断待ち・止まった。--review-model だけなら、レビューの回が開く前まで直せます)" : "ほかの操作が先に動かしました。cards --show で読み直してください"}`);
  throw noCard("カードを直せません", target, r) ?? refuse(r.status, "カードを直せません", r.data);
}

// 窓口が人の代わりに、カードに補足を足す (カード 434)。作業中なら担当のセッションに届く
const MAX_NOTE = 2000;
export async function cmdCardNote(args) {
  const { pos, opt } = parse(args, [], ["as-proxy"]);
  if (pos.length !== 2) throw new Stop(2, '使い方: harbor.mjs card note <番号|HB-番号> "<文>"');
  const target = cardArg(pos[0], "カードの番号");
  const text = pos[1];
  if (!text.trim()) throw new Stop(2, "補足の文が空です");
  if (text.length > MAX_NOTE) throw new Stop(2, `補足は ${MAX_NOTE} 文字までです (今 ${text.length} 文字)`);
  const conv = needConv(), token = needToken();
  // 伏せ字にして送らない (黙って書き換えた指示を届けない)。秘密らしい文字は harbor が 400 で断る
  const r = await callOnce("POST", `/api/agent/cards/${target.n}/note`, { conversationId: conv, text, ...refField(target), ...proxyField(opt) }, token);
  if (r.status === 200) return console.log(`harbor: カード ${r.data?.cardRef ?? target.n} に補足を足しました (人の代わり)。${r.data?.delivered ? "作業中の担当に届きました" : "担当にはまだ届いていません (作業中なら harbor が送り直し、次に開くセッションの頼みにも入ります)"}`);
  refusedByScope(r, "補足を足せません");
  if (r.status === 409) throw new Stop(4, "補足を足せません: 手動版の写しのカードです (読むだけ)");
  throw noCard("補足を足せません", target, r) ?? refuse(r.status, "補足を足せません", r.data);
}

// 窓口が、レビューの往復の上限で止まったカードを戻す (カード HB-635)
const RETRY_USAGE = '使い方: harbor.mjs card retry <番号|HB-番号> [--model <モデル>] [--split] [--reason "<理由>"]';

export async function cmdCardRetry(args) {
  const { pos, opt } = parse(args, ["model", "reason"], ["split", "as-proxy"]);
  if (pos.length !== 1) throw new Stop(2, RETRY_USAGE);
  const target = cardArg(pos[0], "カードの番号");
  const f = {};
  if (opt.model !== undefined) {
    if (!opt.model.trim()) throw new Stop(2, "--model が空です");
    f.model = opt.model.trim();
  }
  if (opt.reason !== undefined) f.reason = cutText(mask(opt.reason.trim()), MAX_REASON);
  if (opt.split) f.split = true;
  const conv = needConv(), token = needToken();
  const r = await callOnce("POST", `/api/agent/cards/${target.n}/retry`, { conversationId: conv, ...f, ...refField(target), ...proxyField(opt) }, token);
  if (r.status === 200) {
    const d = r.data ?? {};
    return console.log(`harbor: カード ${d.cardRef ?? target.n} を対応待ちに戻しました (往復はあと 1 回・直っていない must ${d.musts} 件を補足に足しました)${f.model ? `。モデルは ${f.model}` : ""}${d.followRef ? `。must は続きのカード ${d.followRef} に分けました` : ""}${d.issueNote ? `\nharbor: ${d.issueNote}` : ""}`);
  }
  refusedByScope(r, "カードを戻せません");
  if (r.status === 409) throw new Stop(4, `カードを戻せません: ${r.data?.code === "409-mirror" ? "手動版の写しのカードです (読むだけ)" : r.data?.code === "409-refused" ? r.data.message : "ほかの操作が先に動かしました。cards --show で読み直してください"}`);
  throw noCard("カードを戻せません", target, r) ?? refuse(r.status, "カードを戻せません", r.data);
}

const HOLD_USAGE = '使い方: harbor.mjs card hold <番号|HB-番号> [--until <時刻>] --reason "<理由>" / card hold <番号|HB-番号> --release --reason "<理由>"';

export async function cmdCardHold(args) {
  const { pos, opt } = parse(args, ["until", "reason"], ["release", "as-proxy"]);
  if (pos.length !== 1 || (opt.release && opt.until !== undefined)) throw new Stop(2, HOLD_USAGE);
  const t = cardArg(pos[0], "カードの番号");
  const fields = { number: t.n, cardRefs: [t.ref ?? null], ...(t.ref ? { ref: t.ref } : {}) };
  if (opt.release) {
    const d = await override("release", opt, fields, "card hold を外せません");
    return console.log(`harbor: ${t.ref ?? `番号 ${t.n} のカード`} の上書き #${d.id} (card hold) を外しました`);
  }
  const d = await override("hold", opt, fields, "card hold できません");
  console.log(`harbor: 上書き #${d.id}: ${d.cards} を ${overrideAt(d.expiresAt)} まで止めました (動いている会話は止めません。外すのは card hold --release)`);
}

// 回の無いカード (まとめ役が手で進めた) に、PR と枝を結ぶ (HB-749)。窓口は自分のプロジェクトのカード、全体は呼び名 (HM-314) で指したプロジェクトのカード
export async function cmdCardLinkPr(args) {
  const { pos, opt } = parse(args, ["pr", "branch", "url"], ["as-proxy"]);
  if (pos.length !== 1) throw new Stop(2, "使い方: harbor.mjs card link-pr <番号|HB-番号> --pr <PR の番号> --branch <ブランチ> [--url URL]");
  const target = cardArg(pos[0], "カードの番号");
  const pr = String(opt.pr ?? "").replace(/^#/, "");
  if (!/^[0-9]{1,10}$/.test(pr) || Number(pr) < 1) throw new Stop(2, "--pr は PR の番号です (例 1719)");
  const branch = String(opt.branch ?? "").trim();
  if (!branch) throw new Stop(2, "--branch (PR のブランチの名前) が要ります");
  const conv = needConv(), token = needToken();
  const body = { conversationId: conv, pr: Number(pr), branch, ...refField(target), ...proxyField(opt) };
  if (opt.url) body.url = String(opt.url);
  const r = await callOnce("POST", `/api/agent/cards/${target.n}/pr`, body, token);
  if (r.status === 200) {
    const state = r.data?.prState ? `PR の状態は ${r.data.prState}` : "PR の状態はまだ読めていません (harbor が見直しで読みます)";
    return console.log(`harbor: カード ${r.data?.cardRef ?? target.n} に PR #${r.data?.pr ?? pr} とブランチ ${r.data?.branch ?? branch} を${r.data?.linked === false ? "結んであります" : "結びました"} (${state})。マージ済みなら card move --force ${r.data?.cardRef ?? target.n} Done --reason "…" で完了にできます`);
  }
  if (r.status === 404 && r.data?.code === "404-not-coordinator") throw new Stop(4, r.data?.reason ? `PR を結べません: ${r.data.message}。${NOT_COORDINATOR}` : `PR を結べません: ${NOT_COORDINATOR}`);
  refusedByScope(r, "PR を結べません");
  if (r.data?.message && [400, 409].includes(r.status)) throw new Stop(4, `PR を結べません: ${r.data.message}`);
  if (r.status === 404 && r.data?.code === "404-no-card" && r.data?.reason) throw new Stop(4, `PR を結べません: ${r.data.message}`);
  throw noCard("PR を結べません", target, r) ?? refuse(r.status, "PR を結べません", r.data);
}

// 窓口が、カードごとの goal の選びを読む・変える (課題 #58・HB-998)。送るのは真偽と整数と訳だけ。幅は server の 1 つの関数が見る
const GOAL_USAGE = '使い方: harbor.mjs card goal <番号|HB-番号> [on|off|default [--from N --to N] [--turns N] [--minutes N] --reason "<理由>"]';
const GOAL_NUMBERS = [["from", "firstNo"], ["to", "lastNo"], ["turns", "maxTurns"], ["minutes", "maxMinutes"]];
const goalWord = (v) => (v === null ? "設定のとおり" : v ? "使う" : "使わない");

function printGoal(d) {
  const g = d.goal;
  const range = g.firstNo === null ? "全部 (既定)" : `${g.firstNo} から ${g.lastNo}`;
  const limit = (v, base, unit) => (v === null ? `${base} ${unit} (設定の既定)` : `${v} ${unit}`);
  console.log(`  選び: ${goalWord(g.enabled)}・終わりの条件の番号 ${range}・上限 ${limit(g.maxTurns, d.defaults.maxTurns, "区切り")}・${limit(g.maxMinutes, d.defaults.maxMinutes, "分")}`);
  console.log(`  設定の既定: ${goalWord(d.defaults.enabled)}・${d.defaults.maxTurns} 区切り・${d.defaults.maxMinutes} 分`);
  console.log(`  使った分: ${d.used.turns} 区切り・${d.used.minutes} 分`);
}

export async function cmdCardGoal(args) {
  const { pos, opt } = parse(args, ["from", "to", "turns", "minutes", "reason"]);
  if (pos.length < 1 || pos.length > 2) throw new Stop(2, GOAL_USAGE);
  const target = cardArg(pos[0], "カードの番号");
  const body = {};
  if (pos.length === 1) {
    if (Object.keys(opt).length) throw new Stop(2, `on・off・default のどれかが要ります。${GOAL_USAGE}`);
  } else {
    if (!["on", "off", "default"].includes(pos[1])) throw new Stop(2, GOAL_USAGE);
    const enabled = pos[1] === "default" ? null : pos[1] === "on";
    const numbers = GOAL_NUMBERS.filter(([k]) => opt[k] !== undefined);
    if (enabled === null && numbers.length) throw new Stop(2, "default は選びを空に戻すので、--from・--to・--turns・--minutes と一緒に使えません");
    body.goal = { enabled };
    for (const [k, field] of numbers) {
      if (!/^[0-9]{1,6}$/.test(opt[k])) throw new Stop(2, `--${k} は整数です`);
      body.goal[field] = Number(opt[k]);
    }
    const reason = String(opt.reason ?? "").trim();
    if (!reason) throw new Stop(2, "--reason (付ける・外す・戻す理由) が要ります。経過に残ります");
    body.reason = cutText(reason, MAX_REASON);
  }
  const conv = needConv(), token = needToken();
  const what = body.goal ? "goal の選びを変えられません" : "goal の選びを読めません";
  const r = await callOnce("POST", `/api/agent/cards/${target.n}/goal`, { conversationId: conv, ...body, ...refField(target) }, token);
  if (r.status === 200) {
    console.log(`harbor: カード ${r.data.cardRef} の goal${body.goal ? " の選びを変えました (経過に残しました)" : ""}`);
    printGoal(r.data);
    if (r.data.cleared?.length) console.log(`  前の選びから消えた値: ${r.data.cleared.join("・")}`);
    if (r.data.effect) console.log(`  いつから: ${r.data.effect.text}`);
    return;
  }
  refusedByScope(r, what);
  if (r.data?.message && !r.data.fieldErrors && [400, 403, 409].includes(r.status)) throw new Stop(4, `${what}: ${r.data.message}`);
  throw noCard(what, target, r) ?? refuse(r.status, what, r.data);
}

export async function cmdCard(args) {
  const [sub, ...rest] = args;
  if (sub === "new") return cmdCardNew(rest);
  if (sub === "edit") return cmdCardEdit(rest);
  if (sub === "note") return cmdCardNote(rest);
  if (sub === "retry") return cmdCardRetry(rest);
  if (sub === "hold") return cmdCardHold(rest);
  if (sub === "link-pr") return cmdCardLinkPr(rest);
  if (sub === "goal") return cmdCardGoal(rest);
  if (sub !== "move") throw new Stop(2, CARD_USAGE);
  const { pos, opt } = parse(rest, ["reason", "first"], ["force", "as-proxy", "without-merge"]);
  if (pos.length !== 2) throw new Stop(2, "使い方: harbor.mjs card move [--force] <番号> <状態> --reason \"<理由>\"");
  const target = cardArg(pos[0], "カードの番号");
  const n = target.n;
  const to = stateKey(pos[1]);
  const reason = String(opt.reason ?? "").trim();
  if (!reason) throw new Stop(2, "--reason (動かす理由) が要ります。経過に残ります");
  if (opt.first !== undefined && !["Ready", "ReviewReady"].includes(to)) throw new Stop(2, "--first (利用者の言葉) は、対応待ち (Ready) かレビュー待ち (ReviewReady) に動かすときだけです");
  const first = opt.first === undefined ? {} : { first: firstArg(opt.first) };
  const conv = needConv(), token = needToken();
  if (opt.force) return forceMove(target, to, cutText(reason, MAX_REASON), conv, token, { ...proxyField(opt), ...first });
  const r = await callOnce("POST", `/api/agent/cards/${n}/move`, { conversationId: conv, to, reason: cutText(reason, MAX_REASON), ...refField(target), ...proxyField(opt), ...first, ...(opt["without-merge"] ? { withoutMerge: true } : {}) }, token);
  if (r.status === 200 && r.data?.piled) return console.log(`harbor: ${pileText(r.data, `カード ${r.data.cardRef ?? n}`)} (人の代わり・経過に残しました)`);
  if (r.status === 200) return console.log(`harbor: カード ${r.data?.cardRef ?? n} を ${stateName(r.data?.from)} → ${stateName(to)} に動かしました (人の代わり・経過に残しました)`);
  refusedByScope(r, "カードを動かせません");
  issueRefusal(r, "カードを動かせません");
  if (r.status === 403 && r.data?.code === "403-not-human") throw new Stop(4, `カードを動かせません: ${stateName(to)} への動きは、人の契機の動きではありません (割り当て・報告・レビューの動きは harbor が起こす)`);
  if (r.status === 409) throw new Stop(4, `カードを動かせません: ${moveRefusal(r.data, to)}`);
  throw noCard("カードを動かせません", target, r) ?? refuse(r.status, "カードを動かせません", r.data);
}

// card move の 409 のわけ。表に無い動き・条件を満たさないときは server の文と --force の案内を出す (HB-712)
const FORCE_TARGETS = ["Ready", "ReviewReady", "Stopped", "Draft", "Done"];
function moveRefusal(data, to) {
  if (data?.code === "409-piled" && data.message) return data.message;
  if (data?.code === "409-mirror") return "手動版の写しのカードです (読むだけ)";
  if (data?.notMerged && data.message) return data.message;
  if ((data?.code === "INVALID_STATE_TRANSITION" || data?.code === "TRANSITION_GUARD_FAILED") && data.message) {
    return `${data.message}${FORCE_TARGETS.includes(to) ? "。それでも動かすなら --force を使う (card move --force <番号> <状態> --reason \"<理由>\")" : ""}`;
  }
  return "今の状態からは動かせないか、ほかの操作が先に動かしました。cards --show で読み直してください";
}

/**
 * 比べる先の統合のブランチ (HB-742)。origin があれば取ってきて、integration が origin にあればそれ。
 * origin に無いときは、手元の同じ名前の枝を使わない (古い手元の枝と比べて、取り込み済みを「入っていない」と数えない。QA-388・QA-392)。
 * 代わりに、プロジェクトの base_branch (無ければ PR の baseRefName) の origin を比べる先にする。どちらも無ければ null と訳
 * origin が無い (手元だけの) リポジトリは、前と同じに手元の枝を使う。{ name, ref, fallback } か { why }
 */
export function forceBase(dir, integration, baseBranch = null, prBase = null) {
  const has = (r) => gitTry(dir, "rev-parse", "--verify", "--quiet", `${r}^{commit}`) !== null;
  const origin = gitTry(dir, "remote", "get-url", "origin") !== null;
  if (origin) {
    for (const b of [integration, baseBranch, prBase]) if (b) gitTry(dir, "fetch", "--quiet", "origin", `+refs/heads/${b}:refs/remotes/origin/${b}`);
    if (has(`refs/remotes/origin/${integration}`)) return { name: integration, ref: `refs/remotes/origin/${integration}`, fallback: false };
    for (const b of [baseBranch, prBase]) if (b && has(`refs/remotes/origin/${b}`)) return { name: b, ref: `refs/remotes/origin/${b}`, fallback: true };
    return { why: `統合のブランチ ${integration} が origin に無く、比べる先 (base_branch${prBase ? "・PR の base" : ""}) の origin も無い` };
  }
  if (has(`refs/heads/${integration}`)) return { name: integration, ref: `refs/heads/${integration}`, fallback: false };
  return { why: `統合のブランチ ${integration} が無い` };
}

/**
 * card move --force の差分の判定 (docs/orchestrator-override.md の 4.2.2・カード HB-502)。server は git を持たないので、呼ぶ側のリポジトリで数える。
 * origin があれば取ってきて、手元と origin の両方を数え、大きい方を送る (push していないブランチを 0 件と数えない)。数えられなければ ahead: null と訳
 * 比べる先は forceBase (統合のブランチが origin に無ければ base_branch の origin。送る base はその名前・HB-742)
 */
export function forceDiff(dir, branch, integration, baseBranch = null, prBase = null) {
  const no = (why) => ({ branch, integration, head: null, ahead: null, source: null, why });
  if (!branch) return no("カードにブランチが無い");
  if (!integration) return no("統合のブランチが分からない");
  if (gitTry(dir, "rev-parse", "--git-dir") === null) return no("リポジトリの外で呼んだ");
  const base = forceBase(dir, integration, baseBranch, prBase);
  if (base.why) return no(base.why);
  if (gitTry(dir, "remote", "get-url", "origin") !== null) gitTry(dir, "fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`);
  const refs = (b) => [["origin", `refs/remotes/origin/${b}`], ["local", `refs/heads/${b}`]].filter(([, r]) => gitTry(dir, "rev-parse", "--verify", "--quiet", `${r}^{commit}`) !== null);
  let best = null;
  for (const [source, ref] of refs(branch)) {
    const ahead = Number(gitTry(dir, "rev-list", "--count", `${base.ref}..${ref}`) ?? NaN);
    if (Number.isInteger(ahead) && (!best || ahead > best.ahead)) best = { branch, integration, head: gitTry(dir, "rev-parse", ref), ahead, source, base: base.name };
  }
  return best ?? no(`ブランチ ${branch} が無いか、git が失敗した`);
}

/** カードに結んだ PR を gh で読む (state・mergeCommit・baseRefName)。読めなければ null */
export function prInfo(dir, number) {
  if (!Number.isInteger(number)) return null;
  try {
    return JSON.parse(execFileSync("gh", ["pr", "view", String(number), "--json", "state,mergeCommit,baseRefName"], { cwd: dir, encoding: "utf8", timeout: 30000, stdio: ["ignore", "pipe", "ignore"] }));
  } catch { return null; }
}

/**
 * カードに結んだ PR がマージ済みかを、gh と git で確かめる (HB-720)。マージ済みで、merge commit が比べる先 (forceBase) に入っていれば { number, merged, inBase, mergeCommit, base }。
 * 確かめられなければ null (承認の道へ)。外で手でマージされたカードを完了にする根拠。server は自分の PR の記録 (pr-watch) と合わせて通すので、これは申告に過ぎない
 * 統合のブランチが origin に無いときは、PR の baseRefName (base_branch と一致) の origin に入っていれば通す (HB-742)。info は読み済みの PR
 */
export function forcePr(dir, number, integration, baseBranch = null, info = undefined) {
  if (!Number.isInteger(number) || !integration) return null;
  info = info === undefined ? prInfo(dir, number) : info;
  const mergeCommit = info?.mergeCommit?.oid;
  if (info?.state !== "MERGED" || !mergeCommit) return null;
  const prBase = info.baseRefName || null;
  const base = forceBase(dir, integration, baseBranch, prBase);
  if (base.why) return { number, merged: true, inBase: false, mergeCommit, base: null };
  // 統合のブランチが無い回は、PR が入った先 (baseRefName) の origin を見る。base_branch と違う先なら、一致しないので通さない
  if (base.fallback && baseBranch && prBase && baseBranch !== prBase) return { number, merged: true, inBase: false, mergeCommit, base: base.name };
  const inBase = gitTry(dir, "merge-base", "--is-ancestor", mergeCommit, base.ref) !== null;
  return { number, merged: true, inBase, mergeCommit, base: base.name };
}

/**
 * 枝の変更が、比べる先の歴史のどこかに入っているか (HB-745)。木の一致 (forceNoDiff の 1 つ目) は、そのあと先が同じファイルを進めると通らないので、歴史で見る。
 *   (1) git cherry: 枝のコミットと同じ変更 (patch-id) が、先にある。枝のコミットが全部そうなら通す
 *   (2) (1) で当たらない (別の PR で同じ中身を入れた・写しの入れ直し): merge-base から枝が変えた各ファイルについて、枝の中身 (blob。削除なら「無い」)
 *       が、merge-base より後の先の歴史のどこかに一度現れていれば、一度は入ったとみなす。1 つでも現れないファイルがあれば通さない (枝にだけある変更)
 * 当たった先の commit (最も新しいもの) を返す。当たらない・確かめられないときは null
 */
function matchedInBase(dir, baseRef, head) {
  const mb = gitTry(dir, "merge-base", baseRef, head);
  if (!mb) return null;
  const own = String(gitTry(dir, "rev-list", "--no-merges", `${mb}..${head}`) ?? "").split("\n").filter(Boolean);
  if (!own.length) return null;
  const log = (...a) => String(gitTry(dir, ...a) ?? "").split("\n").filter(Boolean);
  // (1) patch-id が同じ変更
  const cherry = log("cherry", baseRef, head, mb);
  if (cherry.length && cherry.every((l) => l.startsWith("-"))) {
    const upstream = new Map();
    const pid = (rev) => {
      const out = gitTry(dir, "show", "--no-ext-diff", "--format=", "-p", "--no-renames", rev);
      if (out === null) return null;
      try {
        const r = execFileSync("git", ["-C", dir, "patch-id", "--stable"], { input: out + "\n", encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
        return r.split(" ")[0] || null;
      } catch { return null; }
    };
    for (const c of log("rev-list", "--no-merges", `${mb}..${baseRef}`)) { const id = pid(c); if (id && !upstream.has(id)) upstream.set(id, c); }
    const hit = own.map((c) => upstream.get(pid(c)));
    if (hit.every(Boolean)) return hit[0];
  }
  // (2) 枝の blob が、merge-base より後の先の歴史に一度現れている
  const changed = String(gitTry(dir, "diff", "--no-renames", "--name-only", "-z", mb, head) ?? "").split("\0").filter(Boolean);
  if (!changed.length) return null;
  const found = [];
  for (const file of changed) {
    const want = gitTry(dir, "rev-parse", "--verify", "--quiet", `${head}:${file}`);
    const seen = log("log", "--format=%H", `${mb}..${baseRef}`, "--", file).find((c) => {
      const got = gitTry(dir, "rev-parse", "--verify", "--quiet", `${c}:${file}`);
      return want === null ? got === null : got !== null && got === want;
    });
    if (!seen) return null;
    found.push(seen);
  }
  const order = log("rev-list", `${mb}..${baseRef}`);
  return found.sort((x, y) => order.indexOf(x) - order.indexOf(y))[0];
}

/**
 * カードの枝の中身が、もう統合のブランチに入っているか (HB-720・QA-392・HB-745)。
 * (a) git merge-tree で枝を比べる先 (forceBase) に入れた結果の木が、その先の木と同じなら入っている。
 * (b) (a) の後に先が同じファイルをさらに進めると木は合わないので、枝の変更が先の歴史に入っているかを見る (matchedInBase)。
 * 入っていれば { number, same: true, base (a: 先の先頭 commit・b: 当たった先の commit), baseName, via: "tree" | "history" }。違う・確かめられないときは null
 */
export function forceNoDiff(dir, branch, number, integration, baseBranch = null, prBase = null) {
  if (!branch || !Number.isInteger(number) || !integration) return null;
  const b = forceBase(dir, integration, baseBranch, prBase);
  if (b.why) return null;
  if (gitTry(dir, "remote", "get-url", "origin") !== null) gitTry(dir, "fetch", "--quiet", "origin", `+refs/heads/${branch}:refs/remotes/origin/${branch}`);
  const head = [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`].find((r) => gitTry(dir, "rev-parse", "--verify", "--quiet", `${r}^{commit}`) !== null);
  if (!head) return null;
  const merged = gitTry(dir, "merge-tree", "--write-tree", b.ref, head);
  const tree = merged === null ? null : String(merged).split("\n")[0].trim();
  const baseTree = gitTry(dir, "rev-parse", `${b.ref}^{tree}`);
  const baseCommit = gitTry(dir, "rev-parse", b.ref);
  if (!baseCommit) return null;
  if (tree && baseTree && tree === String(baseTree).trim()) return { number, same: true, base: String(baseCommit).trim(), baseName: b.name, via: "tree" };
  const matched = matchedInBase(dir, b.ref, head);
  return matched ? { number, same: true, base: String(matched).trim(), baseName: b.name, via: "history" } : null;
}

async function forceMove(target, to, reason, conv, token, proxy = {}) {
  const path = `/api/agent/cards/${target.n}/move`;
  const body = { conversationId: conv, to, reason, force: true, ...refField(target), ...proxy };
  const refused = (r) => {
    if (r.status === 404 && r.data?.code === "404-not-coordinator") throw new Stop(4, `カードを動かせません: ${NOT_COORDINATOR}`);
    refusedByScope(r, "カードを動かせません");
    issueRefusal(r, "カードを動かせません");
    if (r.status === 403 && r.data?.code === "403-global") throw new Stop(4, "カードを動かせません: 全体の会話は、代理でないかぎり --force できません (プロジェクトの窓口に頼む)");
    if (r.data?.message && [400, 403, 409, 429].includes(r.status)) throw new Stop(4, `カードを動かせません: ${r.data.message}`);
    throw noCard("カードを動かせません", target, r) ?? refuse(r.status, "カードを動かせません", r.data);
  };
  const probe = await callOnce("POST", path, { ...body, probe: true }, token);
  if (probe.status !== 200) refused(probe);
  const info = to === "Done" && probe.data.prNumber != null ? prInfo(process.cwd(), Number(probe.data.prNumber)) : null;
  const baseBranch = probe.data.baseBranch ?? null;
  const prBase = info?.baseRefName ?? null;
  const diff = forceDiff(process.cwd(), probe.data.branch, probe.data.integration, baseBranch, prBase);
  if (to === "Done" && probe.data.prNumber != null) {
    diff.pr = forcePr(process.cwd(), Number(probe.data.prNumber), probe.data.integration, baseBranch, info);
    if (!diff.pr) diff.noDiff = forceNoDiff(process.cwd(), probe.data.branch, Number(probe.data.prNumber), probe.data.integration, baseBranch, prBase);
  }
  const r = await callOnce("POST", path, { ...body, diff }, token);
  if (r.status !== 200) refused(r);
  if (r.data?.piled) return console.log(`harbor: ${pileText(r.data, `カード ${r.data.cardRef}`)} (人の代わり・経過に残しました)`);
  console.log(`harbor: 上書き #${r.data.overrideId}: カード ${r.data.cardRef} を ${stateName(r.data.from)} → ${stateName(to)} に動かしました (--force・動いていた回は閉じました)${r.data.note ? `。${r.data.note}` : ""}`);
}

export const usage = 'card move [--force] <番号|HB-番号> <状態> --reason … [--first "利用者: …"] | card new --title … --body … --acceptance … [--issue <課題の番号>] [--first "利用者: …"] | card edit <番号|HB-番号> [--touches … | --add-touches … --remove-touches …] [--acceptance … | --append-acceptance …] [--append-body …] [--priority 1-3] [--depends …] [--undepend …] [--signoff required] [--issue <課題の番号|0>] | card note <番号|HB-番号> "<文>" | card retry <番号|HB-番号> [--model …] [--split] | card hold <番号|HB-番号> [--until 時刻 | --release] --reason … | card goal <番号|HB-番号> [on|off|default [--from N --to N] [--turns N] [--minutes N] --reason …]';
