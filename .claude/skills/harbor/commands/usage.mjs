// harbor.mjs のコマンド
//   node harbor.mjs usage --by day|card [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--project <略号>]   窓口と全体 (カード HB-568・docs/handwritten/c568-usage-stats.md)
import { Stop, parse, refuse } from "./_base.mjs";
import { needToken, needConv, callOnce } from "./_net.mjs";

const USAGE = "使い方: harbor.mjs usage --by day|card [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--project <略号>] [--json]";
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

export async function cmdUsage(args) {
  const { pos, opt } = parse(args, ["by", "from", "to", "project"], ["json"]);
  if (pos.length || (opt.by !== "day" && opt.by !== "card")) throw new Stop(2, USAGE);
  for (const k of ["from", "to"]) if (opt[k] !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(opt[k]))) throw new Stop(2, `--${k} は YYYY-MM-DD (日本時間) の形です`);
  const body = { conversationId: needConv(), ...(opt.from ? { from: opt.from } : {}), ...(opt.to ? { to: opt.to } : {}), ...(opt.project ? { project: String(opt.project) } : {}) };
  const r = await callOnce("POST", "/api/agent/usage-stats", body, needToken());
  if (r.status === 404 && r.data?.code === "404-not-coordinator") throw new Stop(4, "使用量の統計を読めません: この会話は、窓口でも全体でもありません");
  if (r.data?.message && [400, 404].includes(r.status)) throw new Stop(4, `使用量の統計を読めません: ${r.data.message}`);
  if (r.status !== 200) throw refuse(r.status, "使用量の統計を読めません", r.data);
  if (opt.json) return console.log(JSON.stringify(r.data));
  console.log(`harbor: ${r.data.from} 〜 ${r.data.to}${r.data.project ? " (絞り込みあり)" : ""} の 7 日の枠の増え: 合計 ${fmt(r.data.total)} 点 (枠の %)`);
  const lines = usageTable(r.data, opt.by);
  console.log(lines.length ? [`${opt.by === "day" ? "日" : "カード"}\t増え\t動いた時間`, ...lines].join("\n") : "(この範囲に記録がありません)");
  console.log(`harbor: ${r.data.note}`);
}

export const usage = "usage --by day|card [--from 日付] [--to 日付] [--project 略号]";
