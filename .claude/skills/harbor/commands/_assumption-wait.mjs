// report done の前に、窓口がまだ見ていない仮の決めがあれば、答えを待つ (カード HB-775)。
// 担当は assumption を出した数秒後に done しがちで、窓口は 1 分ほどで条件を付ける。done のあとに条件が届くと、
// 作業に戻して回を 1 つ使い直す。ここで待てば、条件はその場で担当に返り、done は出さずに続けて直せる。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { call } from "./_net.mjs";

const CONDITION_HEAD = "[条件] ";
const POLL_MS = () => Math.max(50, Number(process.env.HARBOR_ASSUMPTION_POLL_MS) || 5000);
// 窓口の verdict と [条件] の補足は、server で別の文として書かれる (取引の外)。verdict が付いたのを見たあと、少し置いてもう一度読む
const GRACE_MS = () => Math.max(0, Number(process.env.HARBOR_ASSUMPTION_GRACE_MS ?? 2000));
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
const seenByWindow = (a) => a.verdict != null || a.humanReason != null;
const conditionsOf = (notes) => (notes ?? []).map((n) => ({ id: n.id, text: String(n.text ?? "") })).filter((n) => n.text.startsWith(CONDITION_HEAD));
// 番号の無い応答 (前の版の server) は、文で見分ける
const keyOf = (n) => (n.id != null ? `#${n.id}` : n.text);

const stamp = () => new Date().toLocaleTimeString("ja-JP", { hour12: false, timeZone: "Asia/Tokyo" });

// 読めなかったときは 1 回だけ読み直す。理由 (HTTP の番号) は呼び出し側が表示する (HB-782: 黙って待たずに done へ進んでいた)
async function show(conv, token, info, extra = {}) {
  let r;
  for (let i = 0; i < 2; i++) {
    r = await call("POST", "/api/agent/show", { conversationId: conv, ...extra }, token);
    if (r.status === 200) return r.data;
    if (i === 0) await sleep(Math.min(1000, POLL_MS()));
  }
  if (info) info.status = r.status;
  return null;
}

// HB-782: 担当が assumption と done を同時に打つと、done の show が assumption の保存より先に読み、待ちが入らない。
// assumption は送る前に印 (会話ごとのファイル) を残し、done は印が新しければ、決めが show に現れるまで少し待つ
const MARK_FRESH_MS = 30000;
const markFile = (conv) => path.join(process.env.HARBOR_MARK_DIR || os.tmpdir(), `harbor-assumption-${String(conv).replace(/[^\w-]/g, "_")}`);
export function markAssumption(conv) { try { fs.writeFileSync(markFile(conv), String(Date.now())); } catch { /* 印が書けなくても報告は止めない */ } }
// 送り終えたら印を消す (保存済みの決めは show に必ず現れるので、done が待つ必要は無い)
export function clearAssumptionMark(conv) { try { fs.unlinkSync(markFile(conv)); } catch { /* 無ければよい */ } }
const markedRecently = (conv) => { try { return Date.now() - Number(fs.readFileSync(markFile(conv), "utf8")) < MARK_FRESH_MS; } catch { return false; } };
const SETTLE_MS = () => Math.max(0, Number(process.env.HARBOR_ASSUMPTION_SETTLE_MS ?? 1500));

// 条件を、待ちの答えとして harbor から受け取る (HB-1018)。応答に付いた控えを、担当に見せたあとで返すと、harbor がその条件に「読んだ」印を付ける。
// 途中で切れた・前の版の server のときは印が付かず、そのあとの done は今までどおり作業へ戻る。条件を見せることは止めない
async function takeAnswer(conv, token, conditions) {
  const ids = conditions.map((n) => n.id).filter((id) => id != null);
  if (!ids.length) return null;
  try { return (await show(conv, token, {}, { answerNoteIds: ids.join(",") }))?.answer ?? null; } catch { return null; }
}
async function confirmAnswer(conv, token, receipt) {
  if (!receipt) return;
  try { await show(conv, token, {}, { answerReceived: receipt }); } catch { /* 印が付かないだけ */ }
}

/** 待ち終わったあと。{ stop: true, conditions } なら done を送らない。view は、いちばん新しく読めた show (読めなければ null) */
export async function waitWindowAnswer(conv, token, { log = console.log } = {}) {
  const info = {};
  // 同時に打たれた assumption が、まだ保存されていないかもしれない。少し置いてから読む
  await sleep(SETTLE_MS());
  let first = await show(conv, token, info);
  if (first && first.role === "work" && markedRecently(conv)) {
    // 印があるのに見ていない決めが見えないときは、決めが現れるまで最大 10 秒読み直す
    for (let i = 0; i < 10 && !(first.assumptions ?? []).some((a) => !seenByWindow(a)); i++) { await sleep(Math.min(1000, POLL_MS())); first = (await show(conv, token, {})) ?? first; }
  }
  // 待ち始め・待たない理由・待ち終わりは、標準出力に出し、カードの経過 (report progress) にも残す (HB-782)。決めが 1 つも無い回は経過に残さない
  const hasAny = (first?.assumptions ?? []).length > 0;
  const record = async (text) => { log(text); if (!hasAny) return; try { await call("POST", "/api/agent/report", { conversationId: conv, kind: "progress", summary: text.replace(/^harbor: /, "").slice(0, 500) }, token); } catch { /* 経過に残せなくても done は止めない */ } };
  const skip = async (why) => { await record(`harbor: [${stamp()}] 仮の決めの答え待ちはしません (${why})。done を送ります`); return { stop: false, view: first }; };
  if (!first) return await skip(`show を読めませんでした (HTTP ${info.status})`);
  if (first.role !== "work") return await skip(`作業の回ではありません (role=${first.role})`);
  const waitSeconds = Number(first.assumptionWaitSeconds ?? 0);
  const unseen = (first.assumptions ?? []).filter((a) => !seenByWindow(a));
  // 窓口がいない (全体の代理が見る)・設定が 0・見ていない決めが無いときは待たない
  if (!unseen.length) return await skip("窓口がまだ見ていない仮の決めはありません");
  if (waitSeconds <= 0) return await skip("待つ秒数の設定が 0 です");
  if (!first.coordinatorPresent) return await skip(`窓口がいない扱いです (仮の決め ${unseen.map((a) => `#${a.id}`).join("・")} は全体の代理が見ます)`);
  const known = new Set(conditionsOf(first.notes).map(keyOf));
  const freshOf = (view) => conditionsOf(view.notes).filter((n) => !known.has(keyOf(n)));
  const ids = new Set(unseen.map((a) => String(a.id)));
  await record(`harbor: [${stamp()}] 窓口がまだ見ていない仮の決め (${unseen.map((a) => `#${a.id}`).join("・")}) があります。窓口の答えを最大 ${waitSeconds} 秒待ってから done を送ります (条件が付けば、done は出さずに続けて直します)`);
  const until = Date.now() + waitSeconds * 1000;
  let last = first;
  let answered = false;
  while (Date.now() < until) {
    await sleep(Math.min(POLL_MS(), Math.max(50, until - Date.now())));
    last = (await show(conv, token, {})) ?? last;
    const pending = (last.assumptions ?? []).filter((a) => ids.has(String(a.id)) && !seenByWindow(a));
    if (freshOf(last).length) break;
    if (!pending.length) { answered = true; break; }
  }
  if (answered && !freshOf(last).length) {
    await sleep(GRACE_MS());
    last = (await show(conv, token, {})) ?? last;
  }
  const fresh = freshOf(last);
  if (fresh.length) {
    const answer = await takeAnswer(conv, token, fresh);
    const conditions = fresh.map((n) => n.text);
    await record([`harbor: [${stamp()}] 窓口が仮の決めに条件を付けました。done はまだ出していません。条件を満たすよう直して、もう一度 report done を送ってください:`, ...conditions.map((t) => `- ${t.slice(CONDITION_HEAD.length)}`)].join("\n"));
    await confirmAnswer(conv, token, answer?.receipt);
    return { stop: true, conditions };
  }
  const still = (last.assumptions ?? []).filter((a) => ids.has(String(a.id)) && !seenByWindow(a)).length;
  await record(still ? `harbor: [${stamp()}] 窓口の答えが来なかったので、done を送ります (窓口はあとで見ます)` : `harbor: [${stamp()}] 窓口の答えは条件なしでした。done を送ります`);
  return { stop: false, view: last };
}
