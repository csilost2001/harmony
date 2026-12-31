// harbor.mjs のコマンド
//   node harbor.mjs inbox --global [--all]   全体だけ。全体の受け箱を読む
//   node harbor.mjs inbox [--global] --wait   1 件届くまで待つ (SSE の合図・カード HB-606)。出して読んだ印を付ける。切れたらつなぎ直す
//   node harbor.mjs inbox reply [--global] --text "返事"   画面から話しかけられた (kind talk) への返事を、受け箱に書く。やりとりの図に出る (カード HB-750)
//   node harbor.mjs inbox [--all]   窓口 だけ。自分のプロジェクトの「窓口への指示」の未読を読み、読んだ印を付ける。--all は読んだ分も含めた直近 50 件 (カード 404)
import { Stop, parse, refuse } from "./_base.mjs";
import { needToken, needConv, callOnce, api, takeWaitingKey } from "./_net.mjs";
import { coordinatorKey } from "./_key.mjs";
import { NOT_COORDINATOR } from "./_scope.mjs";

// 窓口が受け箱を読む (カード 404)。未読を古い順に読み、読んだ印が付く。自分のプロジェクトの分だけ (server が会話の ID と鍵で決める)
const INBOX_KINDS = { notice: "知らせ", instruction: "指示", proxy: "全体の代理", stuck: "止まり", talk: "画面から話しかけ", reply: "返事" };

// 返事を書く (カード HB-750)。窓口は自分のプロジェクトの宛名・--global は全体の宛名で、受け箱に kind reply で積む
async function cmdInboxReply(args) {
  const { pos, opt } = parse(args, ["text"], ["global"]);
  if (pos.length || typeof opt.text !== "string" || !opt.text.trim()) throw new Stop(2, '使い方: harbor.mjs inbox reply [--global] --text "返事"');
  const conv = needConv(), token = needToken();
  await takeWaitingKey(token, conv);
  const r = await callOnce("POST", "/api/agent/inbox/reply", { conversationId: conv, body: opt.text, ...(opt.global ? { global: true } : {}) }, token);
  if (r.status === 404 && r.data?.code === "404-not-coordinator") throw Object.assign(new Stop(4, `返事を書けません: ${NOT_COORDINATOR}`), { fatal: true });
  if (r.status !== 201) throw refuse(r.status, "返事を書けません", r.data);
  console.log(`harbor: 返事 #${r.data.id} を受け箱に書きました (やりとりの図に出ます)`);
}

export async function cmdInbox(args) {
  if (args[0] === "reply") return cmdInboxReply(args.slice(1));
  const { pos, opt } = parse(args, [], ["all", "global", "wait"]);
  if (pos.length) throw new Stop(2, "使い方: harbor.mjs inbox [--all] [--global] [--wait]");
  if (opt.wait && opt.all) throw new Stop(2, "--wait と --all は一緒に使えません");
  const conv = needConv(), token = needToken();
  const drain = async () => {
    await takeWaitingKey(token, conv);
    const r = await callOnce("POST", "/api/agent/inbox", { conversationId: conv, ...(opt.all ? { all: true } : {}), ...(opt.global ? { global: true } : {}), ...(opt.wait ? { wait: true } : {}) }, token); // wait: することの無い知らせだけなら、起きない (課題 #233)
    if (r.status === 404 && r.data?.code === "404-not-coordinator") throw Object.assign(new Stop(4, `受け箱を読めません: ${NOT_COORDINATOR}`), { fatal: true });
    if (r.status !== 200) throw refuse(r.status, "受け箱を読めません", r.data);
    return r.data;
  };
  let messages, remaining;
  if (opt.wait) {
    // 先に読み、未読が無ければ流しで待つ (流しは、つなぎ始めに未読があれば合図を出す)
    let got = await drain();
    if (!got.messages.length) {
      // 待つ部品は共通の notify-relay (git の依存。cli/install.mjs が写す)。無ければ、入れ直しを案内して終わる
      let relay;
      try { relay = await import("notify-relay"); } catch { throw new Stop(2, "notify-relay が見つかりません。harbor のリポジトリで `node cli/install.mjs <このプロジェクトのフォルダ>` を実行して入れ直してください"); }
      const open = relay.streamOpener({
        url: () => `${api()}/api/agent/inbox/stream?conversationId=${encodeURIComponent(conv)}${opt.global ? "&global=1" : ""}`,
        headers: () => ({ authorization: `Bearer ${token}`, ...(process.env.HARBOR_RUN_KEY ? { "x-harbor-run-key": process.env.HARBOR_RUN_KEY } : {}), ...((k) => (k ? { "x-harbor-coordinator-key": k } : {}))(coordinatorKey(conv)) }),
      });
      let last = got;
      await relay.waitForNudge({ open, drain: async () => { last = await drain(); return last.messages; }, log: (m) => process.stderr.write(`harbor: ${m}\n`) });
      got = last;
    }
    ({ messages, remaining } = got);
  } else {
    ({ messages, remaining } = await drain());
  }
  if (!messages.length) return console.log(opt.all ? "harbor: 受け箱は空です" : "harbor: 未読はありません (読んだ分は inbox --all)");
  const at = (v) => new Date(v).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  for (const m of messages) {
    console.log(`--- ${opt.wait ? "harbor から: " : ""}#${m.id} ${INBOX_KINDS[m.kind] ?? m.kind}${m.cardRef ? ` ${m.cardRef}` : ""}・${m.sender}・${at(m.createdAt)}${opt.all && m.unread ? "・未読だった" : ""}${m.resolvedAt ? "・直った" : ""}`);
    console.log(m.body);
  }
  console.log(`harbor: ${messages.length} 件に読んだ印を付けました${remaining ? `。未読があと ${remaining} 件あります (もう一度 inbox)` : ""}`);
}

export const usage = 'inbox [--all] [--global] [--wait] | inbox reply [--global] --text "返事"';
