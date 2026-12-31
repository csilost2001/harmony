// harbor.mjs のコマンド
//   node harbor.mjs report <done|blocked|resumed|progress|assumption> --summary "<1 行>" [--topic 議題]   (resumed だけ --summary を省ける。省くと「続ける」)
//   node harbor.mjs report done --design <ファイル> --summary "<1 行>"        設計の回だけ。読むだけで特定した直す所 (JSON) を返す (カード 269)
//   node harbor.mjs report done --as-is "<理由>" --summary "<1 行>"           commit していない変更・動いていない先頭で断られたが、そのままで正しいとき (理由は経過に残る・_done-check.mjs・カード HB-1063)
//   node harbor.mjs report <reuse_yes|reuse_no> --summary "<理由>"           使い回しの問いに答える
//   node harbor.mjs report ask --question "<聞くこと>" [--choice "<案>" --effect "<選ぶとどうなるか>"]… [--recommend <番号>]   人の判断を harbor に聞く (カードは判断待ちになり、答えは harbor から会話へ届く)
//     問いは、最初の 20 文字で用件が分かるように書く。番号・前置きから始めない (スマホの知らせの題になる・カード HB-1006)
//   node harbor.mjs report ask --to coordinator --question …   窓口に聞く (窓口が 15 分答えなければ、harbor が人に回す)
//   node harbor.mjs report ask --to global --question …   全体のオーケストレーターに聞く (答えが 15 分無ければ、harbor が人に回す)
//   node harbor.mjs report ask --approve --scope "<何を・どのブランチ・先頭のコミット>" --question "<なぜ要るか>" --change "<何が変わるか>" --benefit "<よくなること>" --risk "<危なさ>" --undo "<戻し方>"   承認を harbor に聞く (説明の 4 つは人が押す前に読む・選択肢は harbor が決める)
//     続けて 2 つ以上聞ける。どれも利用者の番に残り、答えは 1 つずつ届く。同じ範囲の承認・同じ文の問いがもう開いていれば、番号を付けて断られる (カード HB-1104)
//   node harbor.mjs report withdraw <問いの番号> --reason "<理由>"   自分のカードの開いている問い (判断・承認) を取り下げる (カード 671)
//   node harbor.mjs report photo <ファイル> --label <前|後|短い名前>・report photo --remove <名前>   出来上がりの写真を付ける・消す (_photo.mjs・カード HB-1043)
//   node harbor.mjs report left --issue <番号> --summary "<訳>"   課題をまとめたカードで、1 枚では無理な課題を次のカードへ回す (_bundle.mjs・カード HB-1146)
//   node harbor.mjs report record --file <ファイル>   課題ごとの詳しい記録を出す・出し直す。無いと done は断られる (_record.mjs・課題 #240)
//   (門番があるフォルダでは --command "<これから打つ命令の全文>" が要る。使い方は、出したときの文か答えの知らせに 1 通りだけ出る・_gate-place.mjs・カード HB-1097)
import { gitTry } from "./_git.mjs";
import { pushCardBranch } from "./_branch-push.mjs";
import { cmdReportPhoto } from "./_photo.mjs";
import { cmdReportLeft, sendSize } from "./_bundle.mjs";
import { cmdReportRecord } from "./_record.mjs";
import { checkDone, keepAsIs, rememberDone } from "./_done-check.mjs";
import { seenHead } from "./_seen-head.mjs";
import fs from "node:fs";
import { MAX_SUMMARY, MAX_SCOPE, MAX_REASON, cutText, Stop, mask, parse, refuse, number } from "./_base.mjs";
import { EXPLAIN_NAMES, readExplain } from "./_explain.mjs";
import { needToken, needConv, call } from "./_net.mjs";
import { decideByGate } from "./_gate-place.mjs";
import { waitWindowAnswer, markAssumption, clearAssumptionMark } from "./_assumption-wait.mjs";

const REPORT_KINDS = ["done", "blocked", "resumed", "progress", "assumption", "reuse_yes", "reuse_no"];

const MAX_QUESTION = 2000;
const MAX_CHOICES = 8;
const MAX_CHOICE = 200;

const MAX_COMMAND = 4000; // 門番が止めた命令の全文 (カード 156)

const EFFECT_USAGE = '--choice ごとに、続けて --effect "<選ぶとどうなるか>" (1 行) が要ります。例: --choice "朝 8 時だけ" --effect "知らせは 1 日 1 通になる"';

// 何度でも並べられる --choice と、すぐ前の --choice に付く --effect (選ぶとどうなるか・HB-1059) を先に抜き出す (parse は最後の 1 つだけを持つ)
function takeChoices(args) {
  const values = [], rest = [];
  for (let i = 0; i < args.length; i++) {
    const name = args[i];
    if (name !== "--choice" && name !== "--effect") { rest.push(name); continue; }
    if (i + 1 >= args.length) throw new Stop(2, `${name} の値がありません`);
    const text = args[++i], last = values.at(-1);
    if (name === "--choice") { values.push({ label: text }); continue; }
    if (!last || last.effect !== undefined) throw new Stop(2, EFFECT_USAGE);
    last.effect = text;
  }
  return { values, rest };
}

// 人の判断を harbor に聞く (docs/design-prompts.md 10.1)。答えは harbor が会話へ送る (続きの頼み answer)
export async function cmdAsk(args) {
  const { values, rest } = takeChoices(args);
  const { pos, opt } = parse(rest, ["question", "recommend", "kind", "scope", "command", "to", ...EXPLAIN_NAMES], ["approve"]);
  if (pos.length) throw new Stop(2, `知らない引数です: ${pos[0]}`);
  if (opt.kind && opt.kind !== "decision" && opt.kind !== "approve") throw new Stop(2, "--kind は decision か approve です");
  if (opt.to !== undefined && !["human", "coordinator", "global"].includes(opt.to)) throw new Stop(2, "--to は coordinator (窓口)・global (全体)・human (人・既定) です");
  if (opt.kind === "approve" || opt.approve) {
    if (opt.to === "coordinator" || opt.to === "global") throw new Stop(2, "承認は人だけが答えます (--to coordinator・global は付けない)");
    return cmdAskApprove(opt, values);
  }
  if (opt.scope !== undefined) throw new Stop(2, "--scope は承認 (--approve) のときだけです");
  if (EXPLAIN_NAMES.some((k) => opt[k] !== undefined)) throw new Stop(2, "--change・--benefit・--risk・--undo は承認 (--approve) のときだけです");
  if (opt.command !== undefined) throw new Stop(2, "--command は承認 (--approve) のときだけです");
  const question = mask(opt.question ?? "").trim();
  if (!question) throw new Stop(2, '--question "<聞くこと>" が要ります。最初の 20 文字で用件が分かるように書く (番号・前置きから始めない)');
  if (question.length > MAX_QUESTION) throw new Stop(2, `--question は ${MAX_QUESTION} 文字までです`);
  const choices = values.map((v) => ({ label: mask(v.label).trim(), effect: mask(v.effect ?? "").replace(/\s*\r?\n\s*/g, " ").trim() }));
  if (choices.length > MAX_CHOICES) throw new Stop(2, `--choice は ${MAX_CHOICES} 個までです`);
  if (choices.some((c) => !c.label || c.label.length > MAX_CHOICE)) throw new Stop(2, `--choice は 1〜${MAX_CHOICE} 文字です`);
  if (choices.some((c) => !c.effect)) throw new Stop(2, EFFECT_USAGE);
  if (choices.some((c) => c.effect.length > MAX_CHOICE)) throw new Stop(2, `--effect は ${MAX_CHOICE} 文字までです`);
  const body = { conversationId: needConv(), question, choices };
  if (opt.to !== undefined) body.to = opt.to;
  if (opt.recommend !== undefined) {
    const n = number(opt.recommend, "--recommend");
    if (n < 1 || n > choices.length) throw new Stop(2, "--recommend は --choice の番号 (1 始まり) です");
    body.recommend = n;
  }
  const r = await call("POST", "/api/agent/ask", body, needToken());
  if (r.status !== 200) throw refuse(r.status, "harbor に聞けません", r.data);
  const from = opt.to === "coordinator" ? "窓口 (15 分答えが無ければ人) の答え" : opt.to === "global" ? "全体 (15 分答えが無ければ人) の答え" : "人の答え";
  console.log(`harbor: 問い ${r.data?.questionId ?? ""} を出しました。カードは判断待ちになります。${from}は harbor からこの会話へ届くので、それまで何もせずに待ってください`);
}

// 承認を harbor に聞く (docs/design-prompts.md 10.2)。範囲は、答えを使うとき (approval use) にも文字どおり同じものを渡す
export async function cmdAskApprove(opt, choices) {
  if (choices.length || opt.recommend !== undefined) throw new Stop(2, "承認の選択肢は harbor が決めます (--choice・--recommend は付けない)");
  const scope = String(opt.scope ?? "").trim();
  if (!scope) throw new Stop(2, '--scope "<何を・どのブランチ・先頭のコミット>" が要ります');
  if (scope.length > MAX_SCOPE) throw new Stop(2, `--scope は ${MAX_SCOPE} 文字までです`);
  if (mask(scope) !== scope) throw new Stop(2, "--scope に秘密らしい文字があります。範囲には鍵やトークンを書かない");
  const question = mask(opt.question ?? "").trim();
  if (!question) throw new Stop(2, '--question "<なぜ要るか>" が要ります');
  if (question.length > MAX_QUESTION) throw new Stop(2, `--question は ${MAX_QUESTION} 文字までです`);
  // 説明の 4 つ (HB-947)。人は、これを読んで押す
  const body = { conversationId: needConv(), kind: "approve", scope, question, explain: readExplain(opt) };
  if (opt.command !== undefined) {
    const command = String(opt.command);
    if (!command.trim()) throw new Stop(2, '--command "<門番が止めた命令の全文>" が空です');
    if (command.length > MAX_COMMAND) throw new Stop(2, `--command は ${MAX_COMMAND} 文字までです`);
    if (mask(command) !== command) throw new Stop(2, "--command に秘密らしい文字があります。鍵やトークンを命令に書かない");
    body.command = command;
  }
  // 使い方は 1 通り (カード HB-1097): この場所の門番が止める命令は門番が使い、ほかは approval use。押しても使えない形は、ここで断る
  if (await decideByGate(body.command)) body.byGate = true;
  const r = await call("POST", "/api/agent/ask", body, needToken());
  if (r.status !== 200) throw refuse(r.status, "harbor に承認を聞けません", r.data);
  console.log(`harbor: 承認の問い ${r.data?.questionId ?? ""} を出しました (範囲: ${scope})。カードは判断待ちになります。人の答えは harbor からこの会話へ届くので、それまで何もせずに待ってください。${body.byGate ? "「進めてよい」が届いたら、--command と一字一句同じ命令を、そのまま 1 回打ってください (門番が確かめて 1 回だけ通す・2 時間まで。approval use は打たない)" : "「進めてよい」が届いたら、操作の直前に approval use --scope で同じ範囲を渡し、通ったら 1 回だけ行ってください"}`);
}

// 自分の出した問い (判断・承認) を理由つきで取り下げる (カード 671)。許可の画面では「取り下げ」になり、押せない
const WITHDRAW_USAGE = '使い方: harbor.mjs report withdraw <問いの番号> --reason "<理由>"';
export async function cmdReportWithdraw(args) {
  const { pos, opt } = parse(args, ["reason"]);
  if (pos.length !== 1) throw new Stop(2, WITHDRAW_USAGE);
  const questionId = number(pos[0], "問いの番号");
  const reason = String(opt.reason ?? "").trim();
  if (!reason) throw new Stop(2, "--reason (取り下げるわけ) が要ります。経過に残ります");
  const body = { conversationId: needConv(), questionId, reason: cutText(mask(reason), MAX_REASON) };
  const r = await call("POST", "/api/agent/ask/withdraw", body, needToken());
  if (r.status !== 200) throw refuse(r.status, "取り下げられません", r.data);
  console.log(`harbor: 問い ${questionId} を取り下げました (許可の画面では押せなくなります)。出し直すなら report ask を使ってください`);
}

// done を出すと harbor が取り下げる、まだ答えの無い問いの番号 (show の「問いと答え」から。文は server の fn/approval-state.ts・カード HB-1104)
const openAsks = (view) => (view?.role === "work" ? view.questions ?? [] : []).filter((q) => q.status === "答えを待っている").map((q) => q.id);

export async function cmdReport(args) {
  if (args[0] === "ask") return cmdAsk(args.slice(1));
  if (args[0] === "withdraw") return cmdReportWithdraw(args.slice(1));
  if (args[0] === "photo") return cmdReportPhoto(args.slice(1));
  if (args[0] === "left") return cmdReportLeft(args.slice(1));
  if (args[0] === "record") return cmdReportRecord(args.slice(1));
  const { pos, opt } = parse(args, ["summary", "topic", "design", "as-is"]);
  const kind = pos[0];
  if (!REPORT_KINDS.includes(kind)) throw new Stop(2, `報告の種類は ${REPORT_KINDS.join(" / ")} / ask のどれかです`);
  if (!opt.summary && kind !== "resumed") throw new Stop(2, '--summary "<1 行>" が要ります');
  // 設計の回の結果 (カード 269): --design <JSON のファイル> を読んで送る (done だけ)
  let design;
  if (opt.design !== undefined) {
    if (kind !== "done") throw new Stop(2, "--design は report done だけに付けます");
    try { design = JSON.parse(fs.readFileSync(String(opt.design), "utf8")); } catch (e) { throw new Stop(2, `--design のファイルが JSON として読めません (${e.message})`); }
  }
  const asIs = opt["as-is"]?.trim();
  if (asIs !== undefined && (kind !== "done" || design !== undefined)) throw new Stop(2, "--as-is は report done だけに付けます (--design とは一緒に使えません)");
  if (asIs === "") throw new Stop(2, '--as-is "<そのままで正しい理由>" が空です');
  const conv = needConv(), token = needToken();
  // commit していない変更・差し戻しのあと動いていない先頭は、送る前に断る (カード HB-1063)
  const checked = kind === "done" && design === undefined ? await checkDone(conv, token) : null;
  if (checked?.problem && !asIs) throw new Stop(4, checked.problem);
  // 窓口がまだ見ていない仮の決めがあれば、答えを待つ。条件が付いたら done は出さずに担当へ返す (カード HB-775)
  const waited = kind === "done" && design === undefined ? await waitWindowAnswer(conv, token) : null;
  if (waited?.stop) return;
  if (checked?.problem) await keepAsIs(conv, token, asIs, checked.short);
  // 設定が入のプロジェクトは、カードの枝を origin に出してから報告する (カード HB-1031)。出せなくても報告は送る
  if ((kind === "done" && design === undefined) || kind === "blocked") await pushCardBranch(conv, token);
  if (kind === "assumption") markAssumption(conv); // 同時に打たれた done が、待つべき決めを見落とさないための印 (HB-782)
  const body = { conversationId: conv, kind, summary: cutText(mask(opt.summary || "続ける"), MAX_SUMMARY) };
  if (opt.topic) body.topic = opt.topic;
  if (kind === "done" && design === undefined) body.record = true; // くわしい記録が無ければ断られる (課題 #240)
  if (design !== undefined) body.design = design;
  // PR が要るプロジェクトの done の確かめに使う (HB-811): 今のブランチと、どのリモートにも無い commit の数
  if (kind === "done" && design === undefined) {
    const branch = gitTry(process.cwd(), "rev-parse", "--abbrev-ref", "HEAD"), n = gitTry(process.cwd(), "rev-list", "--count", "HEAD", "--not", "--remotes");
    if (branch && /^\d+$/.test(n ?? "")) body.git = { branch, unpushed: Number(n) };
    // 出した commit (カード HB-1078)
    const head = seenHead();
    if (head) body.head = head;
  }
  if (kind === "done" && design === undefined) await sendSize(conv, token); // done のあとは回が閉じるので、先に送る
  const r = await call("POST", "/api/agent/report", body, token);
  if (kind === "assumption") clearAssumptionMark(conv);
  if (r.status !== 200) throw refuse(r.status, "報告できません", r.data);
  if (r.data?.stopped) { console.log(`harbor: ${r.data.stopped}。次の指示があるまで、何もせずに待ってください`); return; }
  if (checked) rememberDone(checked);
  const left = openAsks(waited?.view);
  if (left.length) console.log(`harbor: 答えを待っていた問い ${left.join("・")} は、done が先に来たので取り下げになります。答えは届きません (経過に残ります)`);
  console.log(`harbor: 報告を受け取りました (${kind})。次の指示があるまで、何もせずに待ってください`);
}

export const usage = 'report <done|blocked|resumed|progress|assumption|reuse_yes|reuse_no> --summary … (done が断られ、そのままで正しいときだけ --as-is "<理由>") | report ask --question … [--choice … --effect …]… [--recommend 番号] [--to coordinator|global|human] (問いは、最初の 20 文字で用件が分かるように書く。番号・前置きから始めない) | report ask --approve --scope … [--command …] --question … | report withdraw <問いの番号> --reason … | report photo <ファイル> --label <前|後|短い名前> (--remove <名前> で消す) | report record --file <ファイル> (課題ごとの詳しい記録。done の前に出す)';
