// harbor.mjs のコマンド
//   node harbor.mjs overview   全体のオーケストレーターの会話だけ。使用量・同時実行数・プロジェクトごとの状態ごとの枚数・届かない窓口を読む (読むだけ。カード 405)
import { Stop, parse, refuse, stateName } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";

// 全体のオーケストレーターが、プロジェクトをまたいで読む (カード 405)。読むだけ。全体の会話かは server が設定 orchestrator.global で決める
const WINDOW_REASONS = { none: "宛名が無い", "no-conversation": "会話の ID が空", "no-key": "鍵が無い", unread: "30 分を越えて未読" };
export async function cmdOverview(args) {
  const { pos } = parse(args, []);
  if (pos.length) throw new Stop(2, "使い方: harbor.mjs overview");
  const conv = needConv(), token = needToken();
  const r = await callOnce("POST", "/api/agent/overview", { conversationId: conv }, token);
  if (r.status === 404 && r.data?.code === "404-not-orchestrator") throw new Stop(4, "見渡しを読めません: この会話は全体のオーケストレーターではありません (設定 orchestrator.global の会話の ID と、このフォルダの pair を確かめてください)");
  if (r.status !== 200) throw refuse(r.status, "見渡しを読めません", r.data);
  const { accounts, runners, concurrency, projects, unreachable, lends = [], globalUnread = 0 } = r.data;
  const at = (v) => (v ? new Date(v).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "読めていない");
  const pct = (v) => (v === null || v === undefined ? "?" : `${Number(v)}%`);
  const use = (x) => `5 時間 ${pct(x.fiveHourPct)}・7 日 ${pct(x.sevenDayPct)}${x.limitHit ? "・上限に当たった" : ""}`;
  const lines = ["## 使用量"];
  for (const a of accounts) lines.push(`- 契約 ${a.name}: ${use(a)} (${at(a.readAt)})`);
  for (const n of runners) lines.push(`- PC ${n.name}: ${use(n)} (${at(n.usageReadAt)})・作業 ${n.active}/${n.maxSessions}・レビューと取り込み ${n.checkActive ?? 0}/${n.reviewSessions ?? 1}・見え方 ${n.visibility}${n.enabled ? "" : "・切"}`);
  lines.push("", "## 同時実行数", `- 全体: ${concurrency.active}/${concurrency.global}`, "", "## プロジェクト");
  for (const p of projects) {
    const states = Object.entries(p.states).map(([k, n]) => `${stateName(k)} ${n}`).join("・") || "カードなし";
    lines.push(`- ${p.cardKey} ${p.name}${p.enabled ? "" : " (切)"}: 回 ${p.active}/${p.maxSessions}・${states}`);
  }
  lines.push("", "## 届かない窓口");
  for (const w of unreachable) lines.push(`- ${w.cardKey} ${w.name}: ${WINDOW_REASONS[w.reason] ?? w.reason}${w.window ? ` (${w.window})` : ""}${w.unread ? `・未読 ${w.unread} 件 (古いもの ${at(w.oldestAt)})` : ""}`);
  if (!unreachable.length) lines.push("- なし");
  if (lends.length) lines.push("", "## 枠の貸し借り", ...lends.map((l) => `- 上書き #${l.id}: ${l.from} → ${l.to} に ${l.count} (${at(l.expiresAt)} まで): ${l.reason}`));
  if (globalUnread) lines.push("", `## 全体の受け箱: 未読 ${globalUnread} 件 (harbor inbox --global)`);
  console.log(lines.join("\n"));
}

export const usage = 'overview';
