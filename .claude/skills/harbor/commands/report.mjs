// harbor.mjs のコマンド
//   node harbor.mjs report <done|blocked|resumed|progress|assumption> --summary "<1 行>" [--topic 議題]   (resumed だけ --summary を省ける。省くと「続ける」)
//   node harbor.mjs report done --design <ファイル> --summary "<1 行>"        設計の回だけ。読むだけで特定した直す所 (JSON) を返す (カード 269)
//   node harbor.mjs report <reuse_yes|reuse_no> --summary "<理由>"           使い回しの問いに答える
//   node harbor.mjs report ask --question "<聞くこと>" [--choice "<案>"]… [--recommend <番号>]   人の判断を harbor に聞く (カードは判断待ちになり、答えは harbor から会話へ届く)
//   node harbor.mjs report ask --to coordinator --question …   窓口に聞く (窓口が 15 分答えなければ、harbor が人に回す)
//   node harbor.mjs report ask --to global --question …   全体のオーケストレーターに聞く (答えが 15 分無ければ、harbor が人に回す)
//   node harbor.mjs report ask --approve --scope "<何を・どのブランチ・先頭のコミット>" --question "<なぜ要るか>"   承認を harbor に聞く (選択肢は harbor が決める)
//   node harbor.mjs report withdraw <問いの番号> --reason "<理由>"   自分のカードの開いている問い (判断・承認) を取り下げる (カード 671)
//   (門番が止めた命令なら --command "<命令の全文>" を付ける。承認されると harbor がその命令を 1 回だけ通す許しを書く)
import { gitTry } from "./_git.mjs";
import fs from "node:fs";
import { MAX_SUMMARY, MAX_SCOPE, MAX_REASON, cutText, Stop, mask, parse, refuse, number } from "./_base.mjs";
import { needToken, needConv, call } from "./_net.mjs";
import { waitWindowAnswer, markAssumption, clearAssumptionMark } from "./_assumption-wait.mjs";

const REPORT_KINDS = ["done", "blocked", "resumed", "progress", "assumption", "reuse_yes", "reuse_no"];

const MAX_QUESTION = 2000;
const MAX_CHOICES = 8;
const MAX_CHOICE = 200;

const MAX_COMMAND = 4000; // 門番が止めた命令の全文 (カード 156)

// 同じ引数を何度でも並べられるもの (--choice・--finding) を先に抜き出す (parse は最後の 1 つだけを持つ)
function takeMany(args, name) {
  const values = [], rest = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] !== `--${name}`) { rest.push(args[i]); continue; }
    if (i + 1 >= args.length) throw new Stop(2, `--${name} の値がありません`);
    values.push(args[++i]);
  }
  return { values, rest };
}

// 人の判断を harbor に聞く (docs/design-prompts.md 10.1)。答えは harbor が会話へ送る (続きの頼み answer)
export async function cmdAsk(args) {
  const { values, rest } = takeMany(args, "choice");
  const { pos, opt } = parse(rest, ["question", "recommend", "kind", "scope", "command", "to"], ["approve"]);
  if (pos.length) throw new Stop(2, `知らない引数です: ${pos[0]}`);
  if (opt.kind && opt.kind !== "decision" && opt.kind !== "approve") throw new Stop(2, "--kind は decision か approve です");
  if (opt.to !== undefined && !["human", "coordinator", "global"].includes(opt.to)) throw new Stop(2, "--to は coordinator (窓口)・global (全体)・human (人・既定) です");
  if (opt.kind === "approve" || opt.approve) {
    if (opt.to === "coordinator" || opt.to === "global") throw new Stop(2, "承認は人だけが答えます (--to coordinator・global は付けない)");
    return cmdAskApprove(opt, values);
  }
  if (opt.scope !== undefined) throw new Stop(2, "--scope は承認 (--approve) のときだけです");
  if (opt.command !== undefined) throw new Stop(2, "--command は承認 (--approve) のときだけです");
  const question = mask(opt.question ?? "").trim();
  if (!question) throw new Stop(2, '--question "<聞くこと>" が要ります');
  if (question.length > MAX_QUESTION) throw new Stop(2, `--question は ${MAX_QUESTION} 文字までです`);
  const choices = values.map((v) => mask(v).trim());
  if (choices.length > MAX_CHOICES) throw new Stop(2, `--choice は ${MAX_CHOICES} 個までです`);
  if (choices.some((c) => !c || c.length > MAX_CHOICE)) throw new Stop(2, `--choice は 1〜${MAX_CHOICE} 文字です`);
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
  // 門番が止めた命令の全文 (カード 156)。承認されると、harbor が門番に、この命令をこの場所で 1 回だけ (2 時間まで) 通す許しを書く
  const body = { conversationId: needConv(), kind: "approve", scope, question };
  if (opt.command !== undefined) {
    const command = String(opt.command);
    if (!command.trim()) throw new Stop(2, '--command "<門番が止めた命令の全文>" が空です');
    if (command.length > MAX_COMMAND) throw new Stop(2, `--command は ${MAX_COMMAND} 文字までです`);
    if (mask(command) !== command) throw new Stop(2, "--command に秘密らしい文字があります。鍵やトークンを命令に書かない");
    body.command = command;
  }
  const r = await call("POST", "/api/agent/ask", body, needToken());
  if (r.status !== 200) throw refuse(r.status, "harbor に承認を聞けません", r.data);
  console.log(`harbor: 承認の問い ${r.data?.questionId ?? ""} を出しました (範囲: ${scope})。カードは判断待ちになります。人の答えは harbor からこの会話へ届くので、それまで何もせずに待ってください。「進めてよい」が届いたら、操作の直前に approval use --scope で同じ範囲を渡してください${body.command ? "。門番が止めた命令は、そのあと同じ場所で文字どおり同じ命令を 1 回だけ (2 時間まで) 通せます" : ""}`);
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

export async function cmdReport(args) {
  if (args[0] === "ask") return cmdAsk(args.slice(1));
  if (args[0] === "withdraw") return cmdReportWithdraw(args.slice(1));
  const { pos, opt } = parse(args, ["summary", "topic", "design"]);
  const kind = pos[0];
  if (!REPORT_KINDS.includes(kind)) throw new Stop(2, `報告の種類は ${REPORT_KINDS.join(" / ")} / ask のどれかです`);
  if (!opt.summary && kind !== "resumed") throw new Stop(2, '--summary "<1 行>" が要ります');
  // 設計の回の結果 (カード 269): --design <JSON のファイル> を読んで送る (done だけ)
  let design;
  if (opt.design !== undefined) {
    if (kind !== "done") throw new Stop(2, "--design は report done だけに付けます");
    try { design = JSON.parse(fs.readFileSync(String(opt.design), "utf8")); } catch (e) { throw new Stop(2, `--design のファイルが JSON として読めません (${e.message})`); }
  }
  const conv = needConv(), token = needToken();
  // 窓口がまだ見ていない仮の決めがあれば、答えを待つ。条件が付いたら done は出さずに担当へ返す (カード HB-775)
  if (kind === "done" && design === undefined && (await waitWindowAnswer(conv, token)).stop) return;
  if (kind === "assumption") markAssumption(conv); // 同時に打たれた done が、待つべき決めを見落とさないための印 (HB-782)
  const body = { conversationId: conv, kind, summary: cutText(mask(opt.summary || "続ける"), MAX_SUMMARY) };
  if (opt.topic) body.topic = opt.topic;
  if (design !== undefined) body.design = design;
  // PR が要るプロジェクトの done の確かめに使う (HB-811): 今のブランチと、どのリモートにも無い commit の数
  if (kind === "done" && design === undefined) {
    const branch = gitTry(process.cwd(), "rev-parse", "--abbrev-ref", "HEAD"), n = gitTry(process.cwd(), "rev-list", "--count", "HEAD", "--not", "--remotes");
    if (branch && /^\d+$/.test(n ?? "")) body.git = { branch, unpushed: Number(n) };
  }
  const r = await call("POST", "/api/agent/report", body, token);
  if (kind === "assumption") clearAssumptionMark(conv);
  if (r.status !== 200) throw refuse(r.status, "報告できません", r.data);
  if (r.data?.stopped) { console.log(`harbor: ${r.data.stopped}。次の指示があるまで、何もせずに待ってください`); return; }
  console.log(`harbor: 報告を受け取りました (${kind})。次の指示があるまで、何もせずに待ってください`);
}

export const usage = 'report <done|blocked|resumed|progress|assumption|reuse_yes|reuse_no> --summary … | report ask --question … [--choice …]… [--recommend 番号] [--to coordinator|global|human] | report ask --approve --scope … [--command …] --question … | report withdraw <問いの番号> --reason …';
