// harbor.mjs のコマンド
//   node harbor.mjs inbox --global [--all]   全体だけ。全体の受け箱を読む
//   node harbor.mjs inbox [--all]   まとめ役 (窓口) だけ。自分のプロジェクトの「窓口への指示」の未読を読み、読んだ印を付ける。--all は読んだ分も含めた直近 50 件 (カード 404)
import { Stop, parse, refuse } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";
import { NOT_COORDINATOR } from "./_scope.mjs";

// 窓口が受け箱を読む (カード 404)。未読を古い順に読み、読んだ印が付く。自分のプロジェクトの分だけ (server が会話の ID と鍵で決める)
const INBOX_KINDS = { notice: "知らせ", instruction: "指示", proxy: "全体の代理", stuck: "止まり" };
export async function cmdInbox(args) {
  const { pos, opt } = parse(args, [], ["all", "global"]);
  if (pos.length) throw new Stop(2, "使い方: harbor.mjs inbox [--all] [--global]");
  const conv = needConv(), token = needToken();
  const r = await callOnce("POST", "/api/agent/inbox", { conversationId: conv, ...(opt.all ? { all: true } : {}), ...(opt.global ? { global: true } : {}) }, token);
  if (r.status === 404 && r.data?.code === "404-not-coordinator") throw new Stop(4, `受け箱を読めません: ${NOT_COORDINATOR}`);
  if (r.status !== 200) throw refuse(r.status, "受け箱を読めません", r.data);
  const { messages, remaining } = r.data;
  if (!messages.length) return console.log(opt.all ? "harbor: 受け箱は空です" : "harbor: 未読はありません (読んだ分は inbox --all)");
  const at = (v) => new Date(v).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  for (const m of messages) {
    console.log(`--- #${m.id} ${INBOX_KINDS[m.kind] ?? m.kind}${m.cardRef ? ` ${m.cardRef}` : ""}・${m.sender}・${at(m.createdAt)}${opt.all && m.unread ? "・未読だった" : ""}${m.resolvedAt ? "・直った" : ""}`);
    console.log(m.body);
  }
  console.log(`harbor: ${messages.length} 件に読んだ印を付けました${remaining ? `。未読があと ${remaining} 件あります (もう一度 inbox)` : ""}`);
}

export const usage = 'inbox [--all] [--global]';
