// harbor.mjs のコマンド
//   node harbor.mjs usage --by day|card [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--project <略号>]   窓口と全体 (カード HB-568・docs/handwritten/c568-usage-stats.md)
//   node harbor.mjs usage --resident [--since "YYYY-MM-DD HH:MM"] [--project <略号>]          常駐の会話の試験の報告 (カード HB-638)
//   node harbor.mjs usage --goal [--since "YYYY-MM-DD HH:MM"] [--project <略号>]              goal のある作業の回とない回の比べ (カード HB-994)
import { Stop, parse, refuse } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";

const USAGE = "使い方: harbor.mjs usage --by day|card [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--project <略号>] [--json]\n        harbor.mjs usage --resident [--since \"YYYY-MM-DD HH:MM\"] [--project <略号>] [--json]\n        harbor.mjs usage --goal [--since \"YYYY-MM-DD HH:MM\"] [--project <略号>] [--json]";
const KIND = { none: "(カードに付かない分: 窓口・全体・見る会話・回の無い間)", hidden: "(見えない分)" };
const fmt = (n) => Number(n).toFixed(1);
const dur = (m) => (m >= 60 ? `${Math.floor(m / 60)}時間${m % 60}分` : `${m}分`);
const name = (r) => (r.kind === "card" ? `${r.cardRef ?? `#${r.cardId}`} ${r.title ?? ""}`.trim() : KIND[r.kind]);

/** 取った行を --by の単位にまとめて、表の行 (文字) にする */
export function usageTable(data, by) {
  const m = new Map();
  for (const r of data.rows) {
    const key = by === "day" ? r.day : `${r.kind}:${r.cardId ?? ""}`;
    const cur = m.get(key) ?? { label: by === "day" ? r.day : name(r), points: 0, minutes: 0, parts: new Map() };
    cur.points += r.points;
    cur.minutes += r.minutes;
    const sub = by === "day" ? name(r) : r.day;
    cur.parts.set(sub, (cur.parts.get(sub) ?? 0) + r.points);
    m.set(key, cur);
  }
  const rows = [...m.entries()].sort(([a, x], [b, y]) => (by === "day" ? (a < b ? -1 : 1) : y.points - x.points)).map(([, v]) => v);
  return rows.map((v) => `${v.label}\t${fmt(v.points)} 点\t${dur(v.minutes)}`);
}

const count = (n) => Number(n).toLocaleString("en-US");
const tokenCols = (t) => [t.input, t.output, t.cacheRead, t.cacheWrite].map(count).join("\t");
const jst = (iso) => new Date(Date.parse(iso) + 9 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
const ROLE = { work: "作業", review: "レビュー" };

/** 常駐の会話の試験の報告 (5 つの表) の行 */
export function residentLines(d) {
  const t = d.tokens;
  const uncollected = t.total.uncollected ? [`(トークンの数が未回収の回が ${t.total.uncollected} 本。合計に入っていません)`] : [];
  // 1 枚 = 同じ会話で同じカードの回が続く 1 かたまり (差し戻しは別の 1 枚・HB-743)。会話の記録から数えた値と合う。未回収の回は 1 枚あたりの割り算から外す
  // HB-743 より前の server は枚数を返さない (その場合は 1 枚あたりを出さない)
  const period = (role, label, p) => `${role}\t${label}\t${p.runs}\t${p.conversations}\t${p.cards}\t${p.runsPerCard}\t${count(p.tokens.cacheWrite)}\t${count(p.runs - p.tokens.uncollected ? Math.round(p.tokens.cacheWrite / (p.runs - p.tokens.uncollected)) : 0)}\t${p.sheets === undefined ? "-" : p.sheets}\t${p.sheets === undefined ? "-" : count(p.cwPerSheet)}\t${p.tokens.uncollected}`;
  const compare = [["work", "作業", "1.96"], ["review", "レビュー", "1.96"], ["merge", "取り込み", "1.33"]].flatMap(([key, label, base]) => [
    period(label, "前", d.compare.before[key]),
    period(label, "後", d.compare.after[key]),
    `${label}\t基準\t-\t-\t-\t${base}\t-\t-\t-\t-\t-`,
  ]);
  return [
    "## 1. 常駐の会話",
    "会話\t役\tモデル\tカード\t回\t待ち\t1 時間越え",
    ...(d.residents.length ? d.residents.map((r) => `${r.sessionId.slice(0, 8)}\t${ROLE[r.role] ?? r.role}\t${r.model ?? "(指定なし)"}\t${r.cards}\t${r.runs}\t${r.waits}\t${r.overHour}`) : ["(この期間に常駐の会話の回がありません)"]),
    "",
    "## 2. 待ち (1 時間を越えた待ちは、キャッシュの書き直しの目安)",
    `待ち ${d.waits.waits} 回・1 時間を越えた待ち ${d.waits.overHour} 回・いちばん長い待ち ${dur(Math.round(d.waits.maxWaitMs / 60_000))}`,
    "",
    "## 3. トークンの合計",
    "分け\tinput\toutput\tcache_read\tcache_write",
    `常駐の会話\t${tokenCols(t.resident)}`,
    `新しく開いた回\t${tokenCols(t.opened)}`,
    `合計\t${tokenCols(t.total)}`,
    ...uncollected,
    "",
    "## 4. 常駐を使わず新しく開いた回 (わけは経過の記録。記録の無い回は中身から推定)",
    `回 ${d.opened.runs}・会話 ${d.opened.conversations}`,
    ...d.opened.reasons.map((r) => `${r.reason}\t${r.runs}`),
    // 会話を開かない命令の回は、上の表と 3 の合計に入れない (前の版の server は exec を返さない)
    ...(d.exec ? [`AI なしの取り込み ${d.exec.runs} 回`] : []),
    "",
    "## 5. スイッチ前との比べ (前 = 開始の直前の同じ長さ・役ごと)",
    "役\t期間\t回\t会話\tカード\t1 カードあたりの回\tcache_write\t1 回あたり\t枚\t1 枚あたり cache_write\t未回収の回",
    ...compare,
    "枚 = 同じ会話で同じカードの回が続く 1 かたまり (差し戻しで戻った分は別の 1 枚)。「1 枚あたり cache_write」は会話の記録から数えた値 (docs/research/resident-growth.md) と合う数え方。未回収の回は、枚数にも cache_write にも入れない",
    "基準は docs/research/run-reuse.md §10 (2026-12-15 の 24 時間)。取り込みの基準は AI なしの回も含み、前・後は会話を開いた回だけ (AI なしの取り込みは入らない)",
  ];
}

async function cmdResident(opt) {
  const body = { conversationId: needConv(), resident: true, ...(opt.since ? { since: String(opt.since) } : {}), ...(opt.project ? { project: String(opt.project) } : {}) };
  const data = await read(body, "常駐の会話の報告を読めません");
  // HB-638 より前の server は resident を知らず、since の無いふつうの使用量の統計を返す
  if (!data?.since || !data?.until) throw new Stop(4, "常駐の会話の報告を読めません: この PC の harbor がまだ古い (上げ直しを待つ)");
  if (opt.json) return console.log(JSON.stringify(data));
  console.log(`harbor: 常駐の会話の試験 ${jst(data.since)} 〜 ${jst(data.until)} (日本時間)`);
  console.log(residentLines(data).join("\n"));
}

/** goal のある作業の回とない回の比べ (課題 #48) の行 */
export function goalLines(d) {
  const row = (label, s) => [label, s.runs, s.cards, s.runsPerCard, `${s.sentBack} (${s.sentBackPct}%)`, tokenCols(s.tokens), s.uncollected].join("\t");
  const results = Object.entries(d.goal.results).map(([k, n]) => `${k} ${n}`).join("・");
  return [
    "分け\t回\tカード\t1 カードあたりの回\t差し戻し\tinput\toutput\tcache_read\tcache_write\t未回収の回",
    row("goal あり", d.goal),
    row("goal なし", d.none),
    `1 回あたりの費用の比 (goal なしを 1 とする): ${d.costRatio ?? "まだ出せない (片方の回が無い)"}`,
    `goal の区切り: ${d.goal.turns}${results ? `・終わり方: ${results}` : ""}`,
    `比べの限り: ${d.limit}`,
  ];
}

async function cmdGoal(opt) {
  const body = { conversationId: needConv(), goal: true, ...(opt.since ? { since: String(opt.since) } : {}), ...(opt.project ? { project: String(opt.project) } : {}) };
  const data = await read(body, "goal の比べを読めません");
  // HB-994 より前の server は goal を知らず、ふつうの使用量の統計を返す
  if (!data?.goal || !data?.none) throw new Stop(4, "goal の比べを読めません: この PC の harbor がまだ古い (上げ直しを待つ)");
  if (opt.json) return console.log(JSON.stringify(data));
  console.log(`harbor: goal のある作業の回とない回 ${jst(data.since)} 〜 ${jst(data.until)} (日本時間)`);
  console.log(goalLines(data).join("\n"));
}

async function read(body, what) {
  const r = await callOnce("POST", "/api/agent/usage-stats", body, needToken());
  if (r.status === 404 && r.data?.code === "404-not-coordinator") throw new Stop(4, `${what}: この会話は、窓口でも全体でもありません`);
  if (r.data?.message && [400, 404].includes(r.status)) throw new Stop(4, `${what}: ${r.data.message}`);
  if (r.status !== 200) throw refuse(r.status, what, r.data);
  return r.data;
}

export async function cmdUsage(args) {
  const { pos, opt } = parse(args, ["by", "from", "to", "since", "project"], ["json", "resident", "goal"]);
  if (opt.resident || opt.goal) {
    if (pos.length || opt.by || opt.from || opt.to || (opt.resident && opt.goal)) throw new Stop(2, USAGE);
    return opt.goal ? cmdGoal(opt) : cmdResident(opt);
  }
  if (opt.since !== undefined) throw new Stop(2, USAGE);
  if (pos.length || (opt.by !== "day" && opt.by !== "card")) throw new Stop(2, USAGE);
  for (const k of ["from", "to"]) if (opt[k] !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(opt[k]))) throw new Stop(2, `--${k} は YYYY-MM-DD (日本時間) の形です`);
  const body = { conversationId: needConv(), ...(opt.from ? { from: opt.from } : {}), ...(opt.to ? { to: opt.to } : {}), ...(opt.project ? { project: String(opt.project) } : {}) };
  const data = await read(body, "使用量の統計を読めません");
  if (opt.json) return console.log(JSON.stringify(data));
  console.log(`harbor: ${data.from} 〜 ${data.to}${data.project ? " (絞り込みあり)" : ""} の 7 日の枠の増え: 合計 ${fmt(data.total)} 点 (枠の %)`);
  const lines = usageTable(data, opt.by);
  console.log(lines.length ? [`${opt.by === "day" ? "日" : "カード"}\t増え\t動いた時間`, ...lines].join("\n") : "(この範囲に記録がありません)");
  console.log(`harbor: ${data.note}`);
}

export const usage = "usage --by day|card [--from 日付] [--to 日付] [--project 略号] | usage --resident [--since 時刻] [--project 略号] | usage --goal [--since 時刻] [--project 略号]";
