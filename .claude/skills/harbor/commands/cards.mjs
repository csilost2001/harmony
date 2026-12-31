// harbor.mjs のコマンド
//   node harbor.mjs cards [--state 状態|all] [--q 文字] [--touches 道] [--limit 50]   同じプロジェクトのカードの一覧を読む (読むだけ。作業の回の会話か、鍵を持つ窓口の会話)
//   node harbor.mjs cards --show <番号|HB-番号> | --recent [--hours 24] | --requests      1 枚・作業中のカードの最近の動き・待ちの頼み
import { Stop, parse, refuse, number, cardArg, refOf, sameRef, PRIORITIES, stateName, jst } from "./_base.mjs";
import { needToken, needConv, call } from "./_net.mjs";
import { recordLines } from "./_record.mjs";

const verdictName = (v) => (v === "ok" ? " (よい)" : v === "fix" ? " (直す)" : "");
// ほかのプロジェクトのカードは、見えるときだけ呼び名と題が来る。見えないときは題の欄の文だけ (カード HB-718)
const dependsText = (depends) => depends.map((d) => (d.ref ? `${d.ref} (${stateName(d.state)})${d.title ? `「${d.title}」` : ""}` : d.title)).join(", ");

function cardLines(c) {
  const lines = [`${refOf(c)} [${stateName(c.state)}] ${c.title} (${c.issueNumber ? `課題 #${c.issueNumber}・` : ""}${c.kind}・優先度 ${PRIORITIES[c.priority] || c.priority}・最後に動いた ${jst(c.lastAt)})`];
  if (c.touches?.length) lines.push(`  影響範囲の見込み: ${c.touches.join(", ")}`);
  if (c.depends?.length) lines.push(`  依存: ${dependsText(c.depends)}`);
  if (c.stopReason) lines.push(`  止まった理由: ${c.stopReason}`);
  if (c.issueHeld) lines.push(`  課題待ち: 課題の番号を付けると対応待ちに動かせます (card edit ${c.number} --issue <番号>)`);
  return lines;
}

// 窓口の会話にだけ返る、結び付く要件と署名の状態 (カード HB-887)。読めたことだけを出し、そろわなければ「持ち主に聞く」と出す
const REQUIREMENT_STATES = { proposed: "提案", agreed: "合意", dropped: "対象外" };
const SIGNOFF_SETTINGS = { on: "入", off: "切", unset: "未設定" };
const SIGNOFF_STATES = { signed: "署名済み", not_required: "署名は要らない", pending: "署名待ち", rejected: "差し戻し", stale: "古い (署名のあとに成果物が届いて、効かなくなった)", unknown: "分からない (署名の対象がまだ無いか、判定し直す前)" };

function contractLines({ readAt, requirements, signoff }) {
  const out = [`## 結び付く要件 (${jst(readAt)} に読んだ)`];
  for (const r of requirements.items) out.push(`- ${r.ref} [${REQUIREMENT_STATES[r.state] || r.state}] 今の版 ${r.revision}・結んだ時の版 ${r.linkedRevision}${r.advanced ? " → 版が進んだ" : ""}`);
  if (!requirements.items.length) out.push("- 結び付く要件は無い");
  out.push(`→ ${requirements.agreed ? "全部、結んだ時と同じ版で合意済み" : "合意済みと言えない"}: ${requirements.next}`, "");
  out.push(`## 署名 (${jst(readAt)} に読んだ)`, `- 署名の設定: ${SIGNOFF_SETTINGS[signoff.setting] || signoff.setting}`, `- カードの署名の印: ${signoff.marked ? "あり" : "なし"}`);
  for (const s of signoff.commits) out.push(`- commit ${s.commit}: ${SIGNOFF_STATES[s.status] || s.status}${s.recordId ? ` (いちばん新しい記録 ${s.recordId}・${jst(s.recordedAt)})` : ""}`);
  if (signoff.setting === "on" && !signoff.commits.length) out.push("- 取り込んだ commit の記録は無い");
  const why = signoff.signed ? "上の commit は全部、署名済み (git log の commit が全部並んでいるかを確かめる。完了にしてよいかは人が決める)" : signoff.setting === "on" ? "署名が済んだと言えない" : "この設定だけでは、署名が要らないとは言えない";
  out.push(`→ ${why}: ${signoff.next}`);
  return [...out, ""];
}

function showText(c) {
  const out = [`# カード ${refOf(c)}: ${c.title}`, "", `- 状態: ${stateName(c.state)}`, ...(c.issueNumber ? [`- 課題: #${c.issueNumber}`] : []), `- 種類: ${c.kind}`, `- 優先度: ${PRIORITIES[c.priority] || c.priority}`, `- 最後に動いた: ${jst(c.lastAt)}`];
  if (c.touches.length) out.push(`- 影響範囲の見込み: ${c.touches.join(", ")}`);
  if (c.depends.length) out.push(`- 依存: ${dependsText(c.depends)}`);
  if (c.waits.length) out.push(`- 待っている頼み: ${c.waits.join(", ")}`);
  if (c.stopReason) out.push(`- 止まった理由: ${c.stopReason}`);
  out.push("", "## 本文", c.body, "", "## 終わりの条件", c.acceptance, "");
  out.push(...recordLines(c.records, "## 記録 (担当が書いたもの。判断の前に、まずここを読む)"));
  if (c.contract) out.push(...contractLines(c.contract));
  const section = (title, items, line) => { if (items.length) out.push(`## ${title}`, ...items.map(line), ""); };
  section("利用者からの補足", c.notes || [], (n) => `- ${jst(n.at)} ${n.text.replace(/\n/g, "\n  ")}`);
  section("仮の決め", c.assumptions, (a) => `- ${a.text}${verdictName(a.verdict)}${a.note ? ` / 補足: ${a.note}` : ""}`);
  section("直っていない指摘", c.findings, (f) => `- [${f.severity}] ${f.location || ""} ${f.text}`);
  section("報告 (新しい順)", c.reports, (r) => `- ${jst(r.at)} ${r.role} ${r.kind}: ${r.summary}${r.detail ? `\n  ${r.detail.replace(/\n/g, "\n  ")}` : ""}`);
  section("経過 (新しい順)", c.events, (e) => `- ${jst(e.at)} ${e.actor} ${e.kind}${e.to ? ` ${stateName(e.from)} → ${stateName(e.to)}` : ""}${e.message ? `: ${e.message}` : ""}`);
  if (c.truncated) out.push("(長いので、古いものと文の後ろを省きました)");
  return out.join("\n");
}

function recentText({ cards }) {
  if (!cards.length) return "harbor: 作業中のカードはありません";
  return cards.map((c) => [
    `## ${refOf(c)} [${stateName(c.state)}] ${c.title}`,
    ...(c.stopReason ? [`- 止まった理由: ${c.stopReason}`] : []),
    ...c.reports.map((r) => `- 報告 ${jst(r.at)} ${r.kind}: ${r.summary}`),
    ...c.assumptions.map((a) => `- 仮の決め: ${a.text}${verdictName(a.verdict)}`),
    ...c.waits.map((w) => `- 待っている頼み: ${w}`),
  ].join("\n")).join("\n\n");
}

function requestsText({ requests }) {
  if (!requests.length) return "harbor: 待ちの頼みはありません";
  return requests.map((q) => `${q.ref} (相手 ${q.to}・${stateName(q.state)}) 待っているカード: ${q.cards.map((c) => `${refOf(c)} [${stateName(c.state)}] ${c.title}`).join(", ")}`).join("\n");
}

export async function cmdCards(args) {
  const { pos, opt } = parse(args, ["state", "q", "touches", "limit", "show", "hours"], ["recent", "requests"]);
  if (pos.length) throw new Stop(2, `知らない引数です: ${pos[0]}`);
  const mode = ["show", "recent", "requests"].filter((k) => opt[k] !== undefined);
  const allowed = { show: ["show"], recent: ["recent", "hours"], requests: ["requests"], list: ["state", "q", "touches", "limit"] }[mode[0] || "list"];
  const extra = Object.keys(opt).filter((k) => !allowed.includes(k));
  if (extra.length) throw new Stop(2, `--${extra[0]} は、ここでは使えません`);
  const query = new URLSearchParams();
  let route = "/api/agent/cards";
  const shown = opt.show === undefined ? null : cardArg(opt.show, "--show");
  if (shown) route += `/${shown.n}`;
  if (opt.recent) {
    route += "/recent";
    if (opt.hours !== undefined) query.set("hours", number(opt.hours, "--hours"));
  }
  if (opt.requests) route = "/api/agent/requests";
  if (opt.limit !== undefined) query.set("limit", number(opt.limit, "--limit"));
  for (const k of ["state", "q", "touches"]) if (opt[k] !== undefined) query.set(k, opt[k]);
  const conv = needConv(), token = needToken();
  query.set("conversationId", conv);
  const r = await call("GET", `${route}?${query}`, undefined, token);
  if (r.status === 404 && r.data?.code === "404-no-run") throw new Stop(4, `ボードを読めません: 動いている作業の回が見つかりません。窓口 の会話なら、プロジェクトの設定の画面の宛名 (会話の ID) と、窓口の鍵を確かめてください (鍵が無いか古いときは、admin が「窓口の PC に置く」を押すと、次の実行で受け取ります)`);
  if (r.status !== 200) throw refuse(r.status, "ボードを読めません", r.data);
  if (shown) {
    // 200 でも中身がカードでないとき (窓口の先が違うなど) は、黙って終わらず理由を出す
    if (!r.data?.title) throw new Stop(4, `ボードを読めません: ${shown.ref ?? `番号 ${shown.n}`} のカードの中身が返りませんでした (窓口の先が harbor かを確かめてください)`);
    sameRef(shown, r.data);
    return console.log(showText(r.data));
  }
  if (opt.recent) return console.log(recentText(r.data));
  if (opt.requests) return console.log(requestsText(r.data));
  const { cards, total } = r.data;
  // 設定「カードに課題を必ず付ける」が入のプロジェクトで、課題を待って起票にあるカード (HB-993)
  const waiting = r.data.issueWaiting ? [`課題を待って起票にあるカード: ${r.data.issueWaiting} 枚 (card edit <番号> --issue <課題の番号> で付けると、対応待ちに動かせます)`] : [];
  if (!cards.length) return console.log(["harbor: 当たるカードはありません", ...waiting].join("\n"));
  console.log([...cards.flatMap(cardLines), ...(total > cards.length ? [`(ほかに ${total - cards.length} 枚。--limit・--q・--state で絞るか増やしてください)`] : []), ...waiting].join("\n"));
}

export const usage = 'cards [--state …] [--q …] [--touches …] / cards --show <番号|HB-番号> / cards --recent / cards --requests';
