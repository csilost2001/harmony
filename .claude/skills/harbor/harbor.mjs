#!/usr/bin/env node
// harbor のエージェント用 CLI (Node 22 以上の標準だけ)。docs/design.md 4.5
//
// このファイルは入口 (引数の振り分け) だけ。コマンドごとの使い方と中身は commands/<コマンド>.mjs、
// 共通の通信と鍵の扱いは commands/_*.mjs (_net = 通信・トークン、_key = 窓口の鍵、_discover = 窓口の候補、_base = 引数と表示)。
// コマンドの引数や使い方を変えるときは、そのファイルだけを直す。ここを直すのは、コマンドを足す・消すときだけ
//
// 窓口の候補 (カード 415): pair が届かない・401 のときは、この PC の harbor の口を探して出す (自分で切り替えはしない)。install.mjs は同じ探し方で、入れたプロジェクトの .client.json に api を書く。
//   HARBOR_CANDIDATES (コンマ区切り。空でも可) があれば、探さずにその一覧だけを確かめる (試験と、harbor が別の置き方の PC 向け)
//
// 環境: HARBOR_API (無ければ pair か install で .client.json に書いた窓口・それも無ければ http://127.0.0.1:18310)・CLAUDE_CODE_SESSION_ID (会話の ID)・HARBOR_RUN_KEY (harbor が開いたセッションに渡す、回ごとの鍵)・HARBOR_COORDINATOR_KEY_FILE か HARBOR_COORDINATOR_KEY (窓口の専用の鍵。card move・new・edit・note・question answer・settings propose・inbox・assumption と、作業の回の無い窓口の会話の cards に要る。無ければ置き場 ~/.config/harbor/coordinator-p<プロジェクト>-<会話の ID>.key を読む・XDG_CONFIG_HOME があればその下)
// トークン: .tmp/harbor/.client.json (0600)。HARBOR_TOKEN があればそれを優先
// 終了コード: 0 成功 / 2 引数・前提の誤り (会話の ID 無し・トークン無し) / 3 時間切れ / 4 窓口が断った (401/403/404/429 など) / 5 取り込めなかった (報告は済み) / 6 窓口に届かない
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { Stop } from "./commands/_base.mjs";
import * as pairCmd from "./commands/pair.mjs";
import * as showCmd from "./commands/show.mjs";
import * as reportCmd from "./commands/report.mjs";
import * as approvalCmd from "./commands/approval.mjs";
import * as reviewCmd from "./commands/review.mjs";
import * as proposeCmd from "./commands/propose.mjs";
import * as cardsCmd from "./commands/cards.mjs";
import * as linkCmd from "./commands/link.mjs";
import * as cardCmd from "./commands/card.mjs";
import * as queueCmd from "./commands/queue.mjs";
import * as overrideCmd from "./commands/override.mjs";
import * as questionCmd from "./commands/question.mjs";
import * as settingsCmd from "./commands/settings.mjs";
import * as permitCmd from "./commands/permit.mjs";
import * as explainCmd from "./commands/explain.mjs";
import * as inboxCmd from "./commands/inbox.mjs";
import * as keyCmd from "./commands/key.mjs";
import * as assumptionCmd from "./commands/assumption.mjs";
import * as slotCmd from "./commands/slot.mjs";
import * as runCmd from "./commands/run.mjs";
import * as windowCmd from "./commands/window.mjs";
import * as usageCmd from "./commands/usage.mjs";
import * as rowsCmd from "./commands/rows.mjs";
import * as flakeCmd from "./commands/flake.mjs";
import * as overviewCmd from "./commands/overview.mjs";
import * as whereCmd from "./commands/where.mjs";
import * as mergeControlCmd from "./commands/merge-control.mjs";
import * as mergeCmd from "./commands/merge.mjs";
import * as traceCmd from "./commands/trace.mjs";
import * as requirementCmd from "./commands/requirement.mjs";
import * as changeCmd from "./commands/change.mjs";
import * as deliveryDraftCmd from "./commands/delivery-draft.mjs";
import * as supportDraftCmd from "./commands/support-draft.mjs";
import * as evidenceCmd from "./commands/evidence.mjs";
import * as humanCheckCmd from "./commands/human-check.mjs";

// install.mjs と試験が読み込んで使う関数
export { CLI_VERSION } from "./commands/_version.mjs";
export { mask } from "./commands/_base.mjs";
export { discoverApis, probeApi } from "./commands/_discover.mjs";
export { coordinatorKeyDir, coordinatorKeyFile } from "./commands/_key.mjs";
export { untilArg } from "./commands/_scope.mjs";
export { forceDiff, forceNoDiff, forcePr, forceBase } from "./commands/card.mjs";

const COMMANDS = {
  evidence: evidenceCmd.cmdEvidence,
  trace: traceCmd.cmdTrace,
  requirement: requirementCmd.cmdRequirement,
  change: changeCmd.cmdChange,
  waiver: deliveryDraftCmd.cmdWaiver,
  "phase-draft": deliveryDraftCmd.cmdPhaseDraft,
  "support-draft": supportDraftCmd.cmdSupportDraft,
  pair: pairCmd.cmdPair,
  show: showCmd.cmdShow,
  report: reportCmd.cmdReport,
  approval: approvalCmd.cmdApproval,
  review: reviewCmd.cmdReview,
  propose: proposeCmd.cmdPropose,
  cards: cardsCmd.cmdCards,
  card: cardCmd.cmdCard,
  question: questionCmd.cmdQuestion,
  settings: settingsCmd.cmdSettings,
  permit: permitCmd.cmdPermit,
  explain: explainCmd.cmdExplain,
  inbox: inboxCmd.cmdInbox,
  "human-check": humanCheckCmd.cmdHumanCheck,
  key: keyCmd.cmdKey,
  assumption: assumptionCmd.cmdAssumption,
  overview: overviewCmd.cmdOverview,
  where: whereCmd.cmdWhere,
  queue: queueCmd.cmdQueue,
  override: overrideCmd.cmdOverride,
  slot: slotCmd.cmdSlot,
  run: runCmd.cmdRun,
  window: windowCmd.cmdWindow,
  usage: usageCmd.cmdUsage,
  "coordinator-rows": rowsCmd.cmdCoordinatorRows,
  "flake-result": flakeCmd.cmdFlakeResult,
  link: linkCmd.cmdLink,
  // merge kick・hold・release は別のファイル
  merge: (args) => {
    if (args[0] === "kick") return mergeControlCmd.cmdKick(args.slice(1));
    if (args[0] === "hold" || args[0] === "release") return mergeControlCmd.cmdMergeHold(args[0], args.slice(1));
    return mergeCmd.cmdMerge(args);
  },
};
const USAGE = `使い方: harbor.mjs ${[
  pairCmd.usage,
  showCmd.usage,
  reportCmd.usage,
  approvalCmd.usage,
  reviewCmd.usage,
  proposeCmd.usage,
  cardsCmd.usage,
  linkCmd.usage,
  cardCmd.usage,
  queueCmd.usage,
  overrideCmd.usage,
  questionCmd.questionAnswerUsage,
  settingsCmd.usage,
  permitCmd.usage,
  inboxCmd.usage,
  humanCheckCmd.usage,
  keyCmd.usage,
  explainCmd.usage,
  assumptionCmd.usage,
  slotCmd.usage,
  questionCmd.questionRerouteUsage,
  runCmd.usage,
  windowCmd.usage,
  rowsCmd.usage,
  flakeCmd.usage,
  usageCmd.usage,
  mergeControlCmd.mergeKickUsage,
  mergeControlCmd.mergeHoldUsage,
  questionCmd.questionWithdrawUsage,
  overviewCmd.usage,
  whereCmd.usage,
  mergeCmd.usage,
  traceCmd.usage,
  requirementCmd.usage,
  changeCmd.usage,
  deliveryDraftCmd.usage,
  supportDraftCmd.usage,
  evidenceCmd.usage,
].join(" | ")}`;

// 直に起こしたときだけ動く (install.mjs と試験は、読み込んで関数を使う)
const isMain = () => { try { return fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } };
if (isMain()) {
  try {
    const [cmd, ...rest] = process.argv.slice(2);
    if (!COMMANDS[cmd]) throw new Stop(2, USAGE);
    await COMMANDS[cmd](rest);
  } catch (e) {
    if (e instanceof Stop) { console.error(`harbor: ${e.message}`); process.exit(e.code); }
    console.error(`harbor: 想定外の誤り: ${e.message}`);
    process.exit(1);
  }
}
