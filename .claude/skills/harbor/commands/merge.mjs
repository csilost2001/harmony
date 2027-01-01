// harbor.mjs のコマンド
//   node harbor.mjs merge --verify-only [版]                               窓口・全体。手で入れた統合のブランチの先頭を取り込みと同じ確かめで流して記録する (上げ直しの見張りが上げる)
//   node harbor.mjs merge --verify-head                                    窓口・全体。今のフォルダの先頭の commit を、プロジェクトの確かめのコマンドで流して記録する (窓口が GitHub でマージする PR の先頭で打つ・カード HB-1078)
//   node harbor.mjs merge                                                  取り込みの担当だけ。レビューを通ったブランチを統合のブランチに入れ、確かめて送り (設定が入なら基のブランチへも)、harbor に報告する
import path from "node:path";
import { MAX_SUMMARY, summaryMax, summaryRefusedAt, cutText, Stop, mask, parse, refuse, refOf } from "./_base.mjs";
import { needToken, needConv, call, tracePost, traceAsk } from "./_net.mjs";
import { gitIn, gitTry } from "./_git.mjs";
import { MERGE_TRIES, takeMergeLock, verify, partsNote, prepareIntegration, publish, mergeInto, mergeFailText, sentWord, mergedSummary, worktreeOf, branchHead, leftCommits, nothingToMerge, skippedSummary, dropDirs, sweepLeftovers } from "./_merge-work.mjs";
import { signoffMainWhy, deployWhy, intoMain } from "./_merge-main.mjs";
import { noChangeSummary } from "./_merge-nochange.mjs";
import { failureNote } from "./_merge-ngdetail.mjs";
import { stepReporter } from "./_merge-steps.mjs";
import { readAgain, againEnv, saveAgain, dropAgain, againNote } from "./_merge-again.mjs";
import { verifyHead, verifyOnly } from "./_merge-verify.mjs";

// 1 回分。返す値: { kind: "merged" | "merge_failed" | "blocked", summary } か { retry: 理由 }


async function mergeOnce(root, m, trace, watch) {
  const p = prepareIntegration(root, m);
  if (p.blocked) return { kind: "blocked", summary: p.blocked };
  const left = leftCommits(root, m);
  if (left) return { kind: "blocked", summary: cutText(mask(left), MAX_SUMMARY) };
  if (nothingToMerge(root, m, p.before)) return { kind: "merged", skipped: true, summary: skippedSummary(m.integration) };
  const tmp = worktreeOf(root, m);
  gitIn(root, "worktree", "add", "-q", "--detach", tmp, p.before);
  const dirs = [];
  try {
    const f = mergeInto(tmp, m);
    if (f?.error) return { kind: "blocked", summary: f.error };
    if (f) return { kind: "merge_failed", summary: cutText(mergeFailText(m, f), MAX_SUMMARY) };
    const sha = gitIn(tmp, "rev-parse", "HEAD");
    const log = path.join(process.cwd(), ".tmp", "logs", "merge.log");
    console.log(`harbor: ${m.integration} に ${m.branch} を入れた形 (${sha.slice(0, 7)}) を確かめます。出力は ${log}`);
    const again = readAgain(root, m);
    const v = await verify(m.verify, tmp, { HARBOR_VERIFY_REF: sha, HARBOR_INTEGRATION: m.integration, ...againEnv(again) }, log, watch);
    const ng = await watch.end(v.ok), note = againNote(again, log);
    if (!v.ok) await watch.fail(m.number, ng);
    dirs.push(v.traceDir);
    if (!v.ok) {
      console.log(v.tail.map(mask).join("\n"));
      saveAgain(root, m, sha, log);
      return { kind: "merge_failed", summary: `${m.integration} (${sha.slice(0, 7)}) の確かめが NG です (${v.line})${note}${failureNote(root, `c${m.number}`, log)}${partsNote(v.parts)}` };
    }
    console.log(`harbor: 確かめが通りました (${v.line})`);
    const out = publish(root, m, p, sha);
    if (out.retry) return out;
    if (out.blocked) return { kind: "blocked", summary: out.blocked };
    dropAgain(root, m);
    // 送れた commit の成果物と試験の結果を送る (merged を報告すると回が閉じるので、その前に)
    await trace({ root, merged: [m], before: p.before, sha, junitDir: v.traceDir, junitBase: tmp });
    return { kind: "merged", sha, summary: noChangeSummary(root, m, p.before, m.base, mergedSummary(m.branch, m.integration, sha, sentWord(p))), note: note + partsNote(v.parts) };
  } finally {
    gitTry(root, "worktree", "remove", "--force", tmp);
    dropDirs(dirs);
  }
}

// まとめた取り込みの 1 回分。手動版 (tools/orch/orch.mjs の merge-batch) と同じ動き:
// 1. 順に入れ、ぶつかるカードは外す  2. 残りを 1 回確かめる  3. NG なら半分に分けて流し直し (通った組は積み上げる)、落ちたカードを特定する
// 通った形は、確かめ始めの先頭からだけ送る。返す値: { results: Map<番号, { kind, summary }>, wait?: 全体の失敗の理由 } か { retry: 理由 }
// 全体の失敗 (送れない・分かれた・進み続けた) は、カードを止めず取り込み待ちのままにする (wait。次の回は harbor が 10 分あける)
async function mergeBatchOnce(root, m, cards, trace, watch) {
  const p = prepareIntegration(root, m);
  if (p.blocked) return { results: new Map(), wait: p.blocked };
  const results = new Map();
  const failed = (c, summary, kind = "merge_failed") => results.set(c.number, { kind, summary: cutText(mask(summary), MAX_SUMMARY) });
  const tmp = worktreeOf(root, m);
  gitIn(root, "worktree", "add", "-q", "--detach", tmp, p.before);
  const dirs = [];
  try {
    const reset = () => { gitIn(tmp, "reset", "-q", "--hard", p.before); gitIn(tmp, "clean", "-q", "-fd"); };
    const clean = [];
    for (const c of cards) {
      const left = leftCommits(root, c);
      if (left) { failed(c, left, "blocked"); console.log(`harbor: ${refOf(c)} は入れません (${left})`); continue; }
      if (nothingToMerge(root, c, p.before)) { results.set(c.number, { kind: "merged", skipped: true, summary: skippedSummary(m.integration) }); continue; }
      if (branchHead(root, c.branch) === null) { failed(c, `カードのブランチ ${c.branch || "(空)"} がありません`); continue; }
      const f = mergeInto(tmp, c);
      if (!f) { clean.push(c); continue; }
      if (f.error) failed(c, f.error, "blocked");
      else failed(c, mergeFailText(m, f));
      console.log(`harbor: ${refOf(c)} は入らないので外します (${f.files || f.regen || f.error})`);
    }
    let accepted = [], okSha = p.before, okDir = null, okParts = [], okAgain = "", tries = 0;
    const tryList = async (list) => {
      reset();
      for (const c of list) { const f = mergeInto(tmp, c); if (f) return { ok: false, line: `衝突 (${refOf(c)}: ${f.files || f.regen || f.error})` }; }
      const sha = gitIn(tmp, "rev-parse", "HEAD");
      const log = path.join(process.cwd(), ".tmp", "logs", `merge-${++tries}.log`);
      console.log(`harbor: ${list.map(refOf).join("・")} を入れた形 (${sha.slice(0, 7)}) を確かめます。出力は ${log}`);
      // 2 回目の形にするのは、1 枚だけのとき (まとめると、ほかのカードは全部の試験をまだ流していない)
      const again = list.length === 1 ? readAgain(root, list[0]) : null;
      const v = await verify(m.verify, tmp, { HARBOR_VERIFY_REF: sha, HARBOR_INTEGRATION: m.integration, ...againEnv(again) }, log, watch);
      const ng = await watch.end(v.ok);
      dirs.push(v.traceDir);
      if (!v.ok) console.log(v.tail.map(mask).join("\n"));
      return { ok: v.ok, line: v.line, sha, traceDir: v.traceDir, parts: v.parts, log, ng, again: againNote(again, log) };
    };
    // known: 同じ組み合わせ (accepted + set) が NG と分かっている (前半が全部通ったときの後半)。流し直さずに分ける
    const run = async (set, known = null) => {
      if (!set.length) return;
      const v = known || await tryList([...accepted, ...set]);
      if (v.ok) { accepted = [...accepted, ...set]; okSha = v.sha; okDir = v.traceDir; okParts = v.parts; okAgain = v.again; return; }
      if (set.length === 1) {
        await watch.fail(set[0].number, v.ng || []);
        // 記録は、落ちたカードが 1 枚に決まったここで、そのカードの名前で残す (流し直さない回 (known) も、その確かめの出力から取る)
        const note = v.log ? (v.again || "") + failureNote(root, `c${set[0].number}`, v.log) : "";
        if (v.log) saveAgain(root, set[0], v.sha, v.log);
        failed(set[0], `まとめた取り込みの確かめで、このカードを足すと NG です (${v.line})。${m.integration} の上で直して、もう一度 done を報告してください${note}${partsNote(v.parts)}`);
        console.log(`harbor: ${refOf(set[0])} が落ちました (${v.line})`);
        return;
      }
      const mid = Math.ceil(set.length / 2);
      if (!known) console.log(`harbor: NG (${v.line})。半分に分けて流し直します`);
      const before = accepted.length;
      await run(set.slice(0, mid));
      await run(set.slice(mid), accepted.length - before === mid ? v : null);
    };
    await run(clean);
    if (!accepted.length) return { results };
    const out = publish(root, m, p, okSha);
    if (out.retry) return out;
    if (out.blocked) return { results, wait: out.blocked };
    // 送った形を確かめた回の結果だけを送る (分け直しの途中の結果は捨てる)
    await trace({ root, merged: accepted, before: p.before, sha: okSha, junitDir: okDir, junitBase: tmp });
    for (const c of accepted) {
      dropAgain(root, c);
      results.set(c.number, { kind: "merged", summary: cutText(noChangeSummary(root, c, p.before, m.base, `${mergedSummary(c.branch, m.integration, okSha, sentWord(p))} (${accepted.length} 枚まとめて)`), MAX_SUMMARY) });
    }
    return { results, sha: okSha, note: okAgain + partsNote(okParts) };
  } finally {
    gitTry(root, "worktree", "remove", "--force", tmp);
    dropDirs(dirs);
  }
}

export async function cmdMerge(args) {
  const { pos, opt } = parse(args, [], ["verify-only", "verify-head"]);
  if (opt["verify-head"]) return verifyHead(pos, opt["verify-only"]);
  if (opt["verify-only"]) return verifyOnly(pos);
  if (pos.length) throw new Stop(2, `知らない引数です: ${pos[0]}`);
  const conv = needConv(), token = needToken();
  const shown = await call("POST", "/api/agent/show", { conversationId: conv }, token);
  if (shown.status !== 200) throw refuse(shown.status, "カードを読めません", shown.data);
  const m = shown.data.merge;
  if (shown.data.role !== "merge" || !m) throw new Stop(4, "取り込みの担当の回ではありません");
  // card: まとめた取り込みの相手のカードの番号 (この回のカードの分は省く。省いた報告で回が閉じる)
  const send = async (kind, summary, card) => {
    const text = cutText(mask(summary), summaryMax(kind));
    const post = (t) => call("POST", "/api/agent/report", { conversationId: conv, kind, summary: t, ...(card === undefined ? {} : { card }) }, token);
    let r = await post(text);
    // 長さで断られたら (上限の短い古い server)、確かめは流し直さず、断りの文の長さに切って 1 回だけ送り直す
    const limit = summaryRefusedAt(r.status, r.data);
    if (limit && limit < text.length) {
      console.log(`harbor: 報告の文が長くて断られたので、${limit} 文字に切って送り直します`);
      r = await post(cutText(text, limit));
    }
    if (r.status !== 200) throw refuse(r.status, `${kind} を報告できません (もう一度 merge を実行すれば報告し直せます)`, r.data);
    console.log(`harbor: ${card === undefined ? "" : `c${card} `}${kind}: ${summary}`);
    if (kind !== "merged") process.exitCode = 5;
  };
  const cards = shown.data.batch?.length > 1 ? shown.data.batch : null;
  const gate = (root, m, integ) => signoffMainWhy(root, m, integ, conv, token);
  const deploy = (branch) => deployWhy(branch, conv, token);
  // この回のカードの分を最後に送る (回が閉じると、ほかの分を送れない)
  // 全体の失敗 (wait) は、回を閉じる merge_wait で送る (この回のカードの分の結果があれば、その前に番号を付けて送る)
  const sendAll = async ({ results, wait, sha, note = "" }) => {
    // 入ったカードがあれば、基のブランチへも 1 度だけ入れ、その話を入ったカードの報告に足す (カード 236 と 234 を合わせた形・カード 268)
    if (sha && !wait && [...results.values()].some((x) => x.kind === "merged" && !x.skipped)) {
      const tail = await intoMain(root, m, sha, gate, deploy);
      for (const [n, x] of results) if (x.kind === "merged" && !x.skipped) results.set(n, { ...x, summary: x.summary + tail });
    }
    // 差分の道で増えた部品の確かめの話は、最後に足す (長くて切れても、版と main の合図は残る)
    if (note) for (const [n, x] of results) if (x.kind === "merged" && !x.skipped) results.set(n, { ...x, summary: x.summary + note });
    for (const c of cards) if (c.number !== m.number && results.has(c.number)) await send(results.get(c.number).kind, results.get(c.number).summary, c.number);
    const own = results.get(m.number);
    if (!wait) return send(own.kind, own.summary);
    if (own) await send(own.kind, own.summary, m.number);
    await send("merge_wait", wait);
  };
  // 成果物・試験の結果の回収 (カード 454)。落ちても取り込みは止めない
  const trace = async ({ merged, ...info }) => {
    let timer;
    try {
      const { sendMerge } = await import("../trace.mjs");
      const late = new Promise((_, ng) => { timer = setTimeout(() => ng(new Error("時間切れ")), Number(process.env.HARBOR_TRACE_TIMEOUT_MS || 60_000)); });
      await Promise.race([sendMerge({ ...info, post: tracePost(conv, token), ask: traceAsk(token), branch: m.integration, merged: merged.map((c) => ({ number: c.number, ref: refOf(c) })) }), late]);
    } catch (e) {
      console.log(`harbor: 成果物と試験の結果を送れませんでした (${mask(String(e.message))})。取り込みはそのまま進めます (trace backfill で取り直せます)`);
    } finally {
      clearTimeout(timer);
    }
  };
  if (!String(m.verify || "").trim()) return send(cards ? "merge_wait" : "blocked", "確かめのコマンドが無いので、取り込みません");
  let common;
  try { common = gitIn(process.cwd(), "rev-parse", "--path-format=absolute", "--git-common-dir"); }
  catch { throw new Stop(2, "git のリポジトリの中で実行してください"); }
  const root = path.basename(common) === ".git" ? path.dirname(common) : common;
  // 統合のブランチ (かたまりのブランチを含む) が本番の反映のブランチなら、取り込み自体をしない
  const noInteg = await deployWhy(m.integration, conv, token, { absentOk: true });
  if (noInteg) return await send(cards ? "merge_wait" : "blocked", noInteg);
  const release = await takeMergeLock(path.join(common, "harbor-merge.lock"), `カード ${refOf(m)} の取り込み`);
  process.on("exit", release);
  try {
    sweepLeftovers(root);
    if (!cards && m.kind !== "research" && branchHead(root, m.branch) === null) return await send("merge_failed", `カードのブランチ ${m.branch || "(空)"} がありません`);
    if (cards) console.log(`harbor: ${cards.map(refOf).join("・")} をまとめて取り込みます`);
    let last = "";
    const watch = stepReporter(conv, token);
    for (let i = 0; i < MERGE_TRIES; i++) {
      const out = cards ? await mergeBatchOnce(root, m, cards, trace, watch) : await mergeOnce(root, m, trace, watch);
      if (!out.retry) return cards ? await sendAll(out) : await send(out.kind, out.kind === "merged" && !out.skipped ? out.summary + await intoMain(root, m, out.sha, gate, deploy) + (out.note || "") : out.summary);
      last = out.retry;
      console.log(`harbor: ${out.retry}。送らずに、取り直します`);
    }
    return cards ? await send("merge_wait", `進み続けました: ${last} (${MERGE_TRIES} 回)。送っていません`) : await send("blocked", `${last} (${MERGE_TRIES} 回)。送っていません`);
  } finally {
    release();
  }
}

export const usage = 'merge [--verify-only [版] | --verify-head]';
