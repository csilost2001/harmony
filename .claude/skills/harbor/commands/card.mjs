// harbor.mjs のコマンド
//   node harbor.mjs card hold <番号> [--until <時刻> | --release] --reason "<理由>"   窓口だけ。既定の流れの上書き (期限つき・カード HB-501)
//   node harbor.mjs card move --force <番号> <状態> --reason "<理由>"        窓口だけ。表の外の 5 つの先 (対応待ち・レビュー待ち・止まった・起票・完了) へ (HB-502)
//   全体のオーケストレーター (全体の鍵・docs/orchestrator-override.md の 5 章): card move・edit・note・hold・queue・question answer・question reroute に --as-proxy を付けると、窓口の代理で動かす (窓口がいないときと、窓口宛ての問いが 15 分答えられていないカードだけ)。相手のプロジェクトは呼び名 (HB-12) で指す
//   node harbor.mjs card move <番号> <状態> --reason "<理由>"                窓口だけ。人の代わりにカードを動かす (止まった → 対応待ち・確認待ち → 完了など。カード 364)
//       状態は Ready・Done・Withdrawn・Draft などか、日本語の名前 (対応待ち・完了・取り下げ・起票…)。経過に「人の代わり」の印が残る
//
//   node harbor.mjs card new --title T --body B --acceptance A [--kind K] [--priority 1-3] [--touches a,b] [--depends HB-n,HB-m] [--requirements REQ-3,REQ-5] [--model M --effort E --reason "<理由>"] [--project <略号>]   窓口だけ。対応待ちのカードを起票する (カード 371)。--project は起票先。ほかのプロジェクトを指せるのは全体のオーケストレーターの会話だけ (起票だけ。カード 413)
//   node harbor.mjs card edit <番号> [--touches a,b | --add-touches a,b --remove-touches c] [--acceptance 文 | --append-acceptance 文] [--append-body 文] [--priority 1-3] [--depends HB-n,HB-m] [--undepend HB-n] [--model M] [--effort E] [--reason "<理由>"] [--signoff required]   窓口だけ。作業中でないカード (起票・対応待ち・判断待ち・止まった) を直す。--touches は一覧の全部の置き換え ("" は消す)。足す・外すは --add-touches・--remove-touches。消えた道は出力に出る。--acceptance (置き換え) は起票・対応待ちだけで、ほかは --append-acceptance (カード HB-639)。--depends は依存に足し、--undepend は外す。--model "" / --effort "" は役の既定に戻す。モデル・深さを指定するときは --reason が要る (カード 444)
//   node harbor.mjs card retry <番号|HB-番号> [--model M] [--split] [--reason "<理由>"]   窓口だけ。レビューの往復の上限で止まったカードを 1 回で戻す。直っていない must を補足に並べ、往復をあと 1 回だけ許して対応待ちへ。--split は must を続きのカードに起票する (HB-635)。自動では使わない
//   node harbor.mjs card note <番号|HB-番号> "<文>"                          窓口だけ。カードに補足を足す (2000 文字まで)。作業中のカードにも書け、担当のセッションに届く (カード 434)
import { cutText, Stop, mask, parse, refuse, list, cardArg, refOf, refField, noCard, STATES, stateName, MAX_REASON } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";
import { gitTry } from "./_git.mjs";
import { NOT_COORDINATOR, overrideAt, proxyField, refusedByScope, override } from "./_scope.mjs";

function stateKey(v) {
  if (Object.hasOwn(STATES, v)) return v;
  const hit = Object.entries(STATES).find(([, name]) => name === v);
  if (hit) return hit[0];
  throw new Stop(2, `知らない状態です: ${v} (${Object.entries(STATES).map(([k, n]) => `${k}=${n}`).join("・")})`);
}
const CARD_USAGE = "使い方: harbor.mjs card move <番号> <状態> --reason \"<理由>\" / card new --title … --body … --acceptance … [--kind …] [--priority 1-3] [--touches …] [--depends …] [--requirements …] [--model …] [--effort …] [--reason …] [--project <略号>] / card edit <番号> [--touches … | --add-touches … --remove-touches …] [--acceptance … | --append-acceptance …] [--append-body …] [--priority 1-3] [--depends …] [--undepend …] [--model …] [--effort …] [--reason …] [--signoff required] / card note <番号> \"<文>\"";

function priorityArg(v) {
  if (!/^[1-3]$/.test(v)) throw new Stop(2, "--priority は 1 (高)・2 (中)・3 (低) です");
  return Number(v);
}

// モデル・思考の深さの指定と、その理由 (カード 444)。理由は経過に残る。card edit の空 ("") は役の既定に戻す
const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
function modelArgs(opt, allowEmpty) {
  const f = {};
  for (const k of ["model", "effort"]) {
    if (opt[k] === undefined) continue;
    const v = opt[k].trim();
    if (!v && !allowEmpty) throw new Stop(2, `--${k} が空です`);
    f[k] = v;
  }
  if (f.effort && !EFFORTS.includes(f.effort)) throw new Stop(2, `--effort は ${EFFORTS.join("・")} のどれかです`);
  const reason = String(opt.reason ?? "").trim();
  if (!Object.keys(f).length) {
    if (opt.reason !== undefined) throw new Stop(2, "--reason は --model・--effort と一緒に使います");
    return f;
  }
  if (!reason) throw new Stop(2, "--model・--effort を指定するときは --reason (理由) が要ります。経過に残ります");
  f.reason = cutText(mask(reason), MAX_REASON);
  return f;
}

// 窓口が人の代わりに、対応待ちのカードを起票する (カード 371)
export async function cmdCardNew(args) {
  const { pos, opt } = parse(args, ["title", "body", "acceptance", "kind", "priority", "touches", "depends", "project", "model", "effort", "reason", "requirements"]);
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
  Object.assign(f, modelArgs(opt, false));
  const conv = needConv(), token = needToken();
  const r = await callOnce("POST", "/api/agent/cards", { conversationId: conv, ...f }, token);
  if (r.status === 201) return console.log(`harbor: カード ${refOf(r.data)} を対応待ちで起票しました (人の代わり・経過に残しました)`);
  if (r.status === 404 && r.data?.code === "404-not-coordinator") throw new Stop(4, `起票できません: ${NOT_COORDINATOR}${f.project ? "。ほかのプロジェクトに起票できるのは、設定 orchestrator.global に登録した全体の会話だけです" : ""}`);
  if (r.status === 400 && r.data?.code === "400-no-depends") throw new Stop(4, "起票できません: --depends に指したカードが起票先のプロジェクトにありません");
  if (r.status === 400 && r.data?.code === "400-no-project") throw new Stop(4, `起票できません: 略号 ${f.project} のプロジェクトがありません (harbor overview で確かめてください)`);
  throw refuse(r.status, "起票できません", r.data);
}

// 触る所を直したときに、消えた道と、外すと指したのに無かった道を出す。古い harbor は removedTouches を返さない
function printTouches(f, removed) {
  if (!Array.isArray(removed)) return;
  if (removed.length) console.log(`  触る所から消えた道: ${removed.join(", ")}`);
  const absent = (f.removeTouches ?? "").split("\n").filter((p) => p && !removed.includes(p));
  if (absent.length) console.log(`  外すと指したが、触る所に無かった道: ${absent.join(", ")}`);
}

// 窓口が人の代わりに、作業中でないカードの触る所・終わりの条件・本文 (追記)・優先度を直す (カード 371・HB-639)
export async function cmdCardEdit(args) {
  const { pos, opt } = parse(args, ["touches", "add-touches", "remove-touches", "acceptance", "append-acceptance", "append-body", "priority", "model", "effort", "reason", "signoff", "depends", "undepend"], ["as-proxy"]);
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
  if (!Object.keys(f).length) throw new Stop(2, "直す項目 (--touches・--add-touches・--remove-touches・--acceptance・--append-acceptance・--append-body・--priority・--model・--effort・--depends・--undepend・--signoff) が要ります");
  const conv = needConv(), token = needToken();
  const r = await callOnce("POST", `/api/agent/cards/${target.n}/edit`, { conversationId: conv, ...f, ...refField(target), ...proxyField(opt) }, token);
  if (r.status === 200) {
    console.log(`harbor: カード ${r.data?.cardRef ?? target.n} を直しました (人の代わり・経過に残しました)`);
    printTouches(f, r.data?.removedTouches);
    return;
  }
  refusedByScope(r, "カードを直せません");
  if (r.status === 400 && r.data?.code === "400-body-too-long") throw new Stop(4, "カードを直せません: 追記すると本文が 20000 文字を越えます");
  if (r.status === 400 && r.data?.code === "400-no-depends") throw new Stop(4, "カードを直せません: --depends・--undepend に指したカードがこのプロジェクトにありません");
  if (r.status === 400 && r.data?.code === "DEPENDS_CYCLE") throw new Stop(4, "カードを直せません: 依存が輪になります (自分自身か、このカードに依存しているカードは指せません)");
  if (r.status === 400 && r.data?.code === "400-acceptance-too-long") throw new Stop(4, "カードを直せません: 追記すると終わりの条件が 20000 文字を越えます");
  if (r.status === 400 && r.data?.code === "400-touches-too-long") throw new Stop(4, "カードを直せません: 足すと触る所が 2000 文字を越えます");
  if (r.status === 409 && r.data?.code === "409-started") throw new Stop(4, "カードを直せません: --acceptance (置き換え) は起票・対応待ちのカードだけです。--append-acceptance で足してください");
  if (r.status === 409) throw new Stop(4, `カードを直せません: ${r.data?.code === "409-mirror" ? "手動版の写しのカードです (読むだけ)" : r.data?.code === "409-busy" ? "作業中・レビュー中などのカードは直せません (直せるのは起票・対応待ち・判断待ち・止まった)" : "ほかの操作が先に動かしました。cards --show で読み直してください"}`);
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
    return console.log(`harbor: カード ${d.cardRef ?? target.n} を対応待ちに戻しました (往復はあと 1 回・直っていない must ${d.musts} 件を補足に足しました)${f.model ? `。モデルは ${f.model}` : ""}${d.followRef ? `。must は続きのカード ${d.followRef} に分けました` : ""}`);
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

export async function cmdCard(args) {
  const [sub, ...rest] = args;
  if (sub === "new") return cmdCardNew(rest);
  if (sub === "edit") return cmdCardEdit(rest);
  if (sub === "note") return cmdCardNote(rest);
  if (sub === "retry") return cmdCardRetry(rest);
  if (sub === "hold") return cmdCardHold(rest);
  if (sub !== "move") throw new Stop(2, CARD_USAGE);
  const { pos, opt } = parse(rest, ["reason"], ["force", "as-proxy"]);
  if (pos.length !== 2) throw new Stop(2, "使い方: harbor.mjs card move [--force] <番号> <状態> --reason \"<理由>\"");
  const target = cardArg(pos[0], "カードの番号");
  const n = target.n;
  const to = stateKey(pos[1]);
  const reason = String(opt.reason ?? "").trim();
  if (!reason) throw new Stop(2, "--reason (動かす理由) が要ります。経過に残ります");
  const conv = needConv(), token = needToken();
  if (opt.force) return forceMove(target, to, cutText(reason, MAX_REASON), conv, token, proxyField(opt));
  const r = await callOnce("POST", `/api/agent/cards/${n}/move`, { conversationId: conv, to, reason: cutText(reason, MAX_REASON), ...refField(target), ...proxyField(opt) }, token);
  if (r.status === 200) return console.log(`harbor: カード ${r.data?.cardRef ?? n} を ${stateName(r.data?.from)} → ${stateName(to)} に動かしました (人の代わり・経過に残しました)`);
  refusedByScope(r, "カードを動かせません");
  if (r.status === 403 && r.data?.code === "403-not-human") throw new Stop(4, `カードを動かせません: ${stateName(to)} への動きは、人の契機の動きではありません (割り当て・報告・レビューの動きは harbor が起こす)`);
  if (r.status === 409) throw new Stop(4, `カードを動かせません: ${moveRefusal(r.data, to)}`);
  throw noCard("カードを動かせません", target, r) ?? refuse(r.status, "カードを動かせません", r.data);
}

// card move の 409 のわけ。表に無い動き・条件を満たさないときは server の文と --force の案内を出す (HB-712)
const FORCE_TARGETS = ["Ready", "ReviewReady", "Stopped", "Draft", "Done"];
function moveRefusal(data, to) {
  if (data?.code === "409-mirror") return "手動版の写しのカードです (読むだけ)";
  if ((data?.code === "INVALID_STATE_TRANSITION" || data?.code === "TRANSITION_GUARD_FAILED") && data.message) {
    return `${data.message}${FORCE_TARGETS.includes(to) ? "。それでも動かすなら --force を使う (card move --force <番号> <状態> --reason \"<理由>\")" : ""}`;
  }
  return "今の状態からは動かせないか、ほかの操作が先に動かしました。cards --show で読み直してください";
}

/**
 * card move --force の差分の判定 (docs/orchestrator-override.md の 4.2.2・カード HB-502)。server は git を持たないので、呼ぶ側のリポジトリで数える。
 * origin があれば取ってきて、手元と origin の両方を数え、大きい方を送る (push していないブランチを 0 件と数えない)。数えられなければ ahead: null と訳
 */
export function forceDiff(dir, branch, integration) {
  const no = (why) => ({ branch, integration, head: null, ahead: null, source: null, why });
  if (!branch) return no("カードにブランチが無い");
  if (!integration) return no("統合のブランチが分からない");
  if (gitTry(dir, "rev-parse", "--git-dir") === null) return no("リポジトリの外で呼んだ");
  if (gitTry(dir, "remote", "get-url", "origin") !== null) {
    for (const b of [integration, branch]) gitTry(dir, "fetch", "--quiet", "origin", `+refs/heads/${b}:refs/remotes/origin/${b}`);
  }
  const refs = (b) => [["origin", `refs/remotes/origin/${b}`], ["local", `refs/heads/${b}`]].filter(([, r]) => gitTry(dir, "rev-parse", "--verify", "--quiet", `${r}^{commit}`) !== null);
  // 統合のブランチは、origin にあれば origin (取り込まれた先)。無ければ手元
  const base = refs(integration)[0];
  if (!base) return no(`統合のブランチ ${integration} が無い`);
  let best = null;
  for (const [source, ref] of refs(branch)) {
    const ahead = Number(gitTry(dir, "rev-list", "--count", `${base[1]}..${ref}`) ?? NaN);
    if (Number.isInteger(ahead) && (!best || ahead > best.ahead)) best = { branch, integration, head: gitTry(dir, "rev-parse", ref), ahead, source };
  }
  return best ?? no(`ブランチ ${branch} が無いか、git が失敗した`);
}

async function forceMove(target, to, reason, conv, token, proxy = {}) {
  const path = `/api/agent/cards/${target.n}/move`;
  const body = { conversationId: conv, to, reason, force: true, ...refField(target), ...proxy };
  const refused = (r) => {
    if (r.status === 404 && r.data?.code === "404-not-coordinator") throw new Stop(4, `カードを動かせません: ${NOT_COORDINATOR}`);
    refusedByScope(r, "カードを動かせません");
    if (r.status === 403 && r.data?.code === "403-global") throw new Stop(4, "カードを動かせません: 全体の会話は、代理でないかぎり --force できません (プロジェクトの窓口に頼む)");
    if (r.data?.message && [400, 403, 409, 429].includes(r.status)) throw new Stop(4, `カードを動かせません: ${r.data.message}`);
    throw noCard("カードを動かせません", target, r) ?? refuse(r.status, "カードを動かせません", r.data);
  };
  const probe = await callOnce("POST", path, { ...body, probe: true }, token);
  if (probe.status !== 200) refused(probe);
  const diff = forceDiff(process.cwd(), probe.data.branch, probe.data.integration);
  const r = await callOnce("POST", path, { ...body, diff }, token);
  if (r.status !== 200) refused(r);
  console.log(`harbor: 上書き #${r.data.overrideId}: カード ${r.data.cardRef} を ${stateName(r.data.from)} → ${stateName(to)} に動かしました (--force・動いていた回は閉じました)${r.data.note ? `。${r.data.note}` : ""}`);
}

export const usage = 'card move [--force] <番号|HB-番号> <状態> --reason … | card new --title … --body … --acceptance … | card edit <番号|HB-番号> [--touches … | --add-touches … --remove-touches …] [--acceptance … | --append-acceptance …] [--append-body …] [--priority 1-3] [--depends …] [--undepend …] [--signoff required] | card note <番号|HB-番号> "<文>" | card retry <番号|HB-番号> [--model …] [--split] | card hold <番号|HB-番号> [--until 時刻 | --release] --reason …';
