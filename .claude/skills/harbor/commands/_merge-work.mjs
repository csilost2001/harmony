// 取り込み (merge・merge --verify-only) で使う git の作業: 鍵・確かめ・送り・生成物の作り直し (docs/design.md 4.12)
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFileSync, spawn } from "node:child_process";
import { cutText, Stop, mask, refOf } from "./_base.mjs";
import { gitIn, gitTry } from "./_git.mjs";

// ---- 取り込み (docs/design.md 4.12)。手動版 (tools/orch/orch.mjs の merge) と同じ動き:
// 鍵 (同時に 1 本・持ち主の居ない鍵は外す) → リモートの統合のブランチが先なら手元を進める → 一時の worktree で --no-ff →
// 入れたあとの commit そのものを確かめる → 確かめる間に進んでいなければ、その commit を送る (force しない)。
// 手元の統合のブランチは、送れたあとにだけ進めるので、NG のときは取り込む前のまま残る
export const MERGE_TRIES = 3;
const pidAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

export async function takeMergeLock(file, what) {
  const until = Date.now() + Number(process.env.HARBOR_MERGE_WAIT_MS || 3 * 3600_000);
  let told = false;
  for (;;) {
    try {
      fs.writeFileSync(file, JSON.stringify({ pid: process.pid, what, at: new Date().toISOString() }) + "\n", { flag: "wx" });
      return () => { try { if (JSON.parse(fs.readFileSync(file, "utf8")).pid === process.pid) fs.rmSync(file, { force: true }); } catch {} };
    } catch (e) { if (e.code !== "EEXIST") throw e; }
    let h = null; try { h = JSON.parse(fs.readFileSync(file, "utf8")); } catch {}
    const stale = h ? !pidAlive(h.pid) : (() => { try { return Date.now() - fs.statSync(file).mtimeMs > 30_000; } catch { return false; } })();
    if (stale) { fs.rmSync(file, { force: true }); console.log(`harbor: 持ち主の居ない取り込みの鍵を外しました (${h ? `pid ${h.pid}・${h.what}` : "読めない鍵"})`); continue; }
    if (Date.now() >= until) throw new Stop(3, "ほかの取り込みが終わらないので、待つのをやめました");
    if (!told) { console.log(`harbor: ほかの取り込みが流れています (${h ? h.what : "鍵を書いている途中"})。空くまで待ちます`); told = true; }
    await new Promise((ok) => setTimeout(ok, Number(process.env.HARBOR_MERGE_POLL_MS || 5000)));
  }
}

// 確かめ: 取り込んだ commit の作業場所で、プロジェクトの確かめのコマンドを流す。出力はログのファイルに残す。
// ok は終了 0 で、「結果:」で始まる行があるなら、そのいちばん後ろが「結果: ok」のとき (review.sh は NG でも終了 0)。
// 後ろに関係の無い行 (後片付けの警告など) が付いても、結果の行で決める (HB-1099)
// watch: 段の知らせ係 (_merge-steps.mjs)。無ければ知らせない
export function verify(command, cwd, env, log, watch = null) {
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const out = fs.openSync(log, "w");
  const childEnv = { ...process.env, ...env };
  delete childEnv.HARBOR_TOKEN;
  // 試験の JUnit XML の置き場 (docs/traceability.md 3.4・カード 454)。確かめの 1 回ごとに別。要らなくなったら呼び出し側が消す
  const traceDir = fs.mkdtempSync(path.join(os.tmpdir(), "harbor-trace-"));
  childEnv.HARBOR_TRACE_DIR = traceDir;
  watch?.start(log);
  return new Promise((ok) => {
    const p = spawn("bash", ["-c", command], { cwd, env: childEnv, stdio: ["ignore", out, out] });
    const done = (code, error) => {
      try { fs.closeSync(out); } catch {}
      const lines = fs.readFileSync(log, "utf8").split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("harbor-step: "));
      const result = lines.findLast((l) => l.startsWith("結果:"));
      ok({ ok: code === 0 && (!result || result === "結果: ok"), line: cutText(mask(result || lines.at(-1) || error || `終了 ${code}`), 200), code, tail: lines.slice(-30), parts: lines.filter((l) => l.startsWith(PART_MARK)).map((l) => cutText(mask(l.slice(PART_MARK.length)), 200)), traceDir });
    };
    p.on("error", (e) => done(null, e.message));
    p.on("close", (code) => done(code));
  });
}

// 準備: 確かめの前に、プロジェクトの「準備のコマンド」を、出したばかりの作業場所で上から順に流す (カード HB-1141)。流し方はランナーの worktrees.prepare と同じ (1 行ずつ別の bash)。
// 1 つでも落ちたらそこで止める。通っても、作業場所の版 (sha) か、版が管理するファイルが変わっていたら落とす (見た commit と違うものを確かめないため)。
// 返す値: 通れば null、落ちたら { line: 落ちた所の 1 行, tail: 終わりの出力 }。どちらも伏せ字を通してある
export async function setup(commands, cwd, sha, log) {
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, "");
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  delete env.HARBOR_TOKEN;
  for (const [i, command] of commands.entries()) {
    const from = fs.statSync(log).size;
    const out = fs.openSync(log, "a");
    const why = await new Promise((ok) => {
      const p = spawn("bash", ["-c", command], { cwd, env, stdio: ["ignore", out, out] });
      p.on("error", (e) => ok(e.message));
      p.on("close", (code, signal) => ok(code === 0 ? null : `終了 ${code ?? signal}`));
    });
    fs.closeSync(out);
    if (why === null) continue;
    const lines = fs.readFileSync(log).subarray(from).toString("utf8").split("\n").map((l) => l.trim()).filter(Boolean);
    return { line: `${i + 1} 個目「${cutText(mask(command), 100)}」: ${cutText(mask(lines.at(-1) || why), 200)}`, tail: mask(lines.slice(-30).join("\n")) };
  }
  const changed = gitTry(cwd, "status", "--porcelain", "--untracked-files=no");
  if (gitTry(cwd, "rev-parse", "HEAD") !== sha) return { line: "準備のあとで、作業場所の版が変わりました", tail: "" };
  if (changed === null) return { line: "準備のあとで、作業場所の git を読めません", tail: "" };
  if (changed) {
    const files = changed.split("\n");
    return { line: `準備のあとで、版が管理するファイルが ${files.length} 件変わりました`, tail: mask(files.slice(0, 30).join("\n")) };
  }
  return null;
}

// 差分の道で増えた部品の確かめ (カード HB-538)。確かめのコマンドが「harbor-part: 」の行で知らせるので、報告の文 (経過) に足す
const PART_MARK = "harbor-part: ";
export const partsNote = (parts) => (parts?.length ? `。部品の確かめを足しました: ${[...new Set(parts)].slice(0, 5).join("・")}` : "");

// 手元の統合のブランチを、リモートに合わせて用意する。返す値: { blocked: 理由 } か、取り込みの足場
export function prepareIntegration(root, m) {
  const ref = `refs/heads/${m.integration}`;
  const hasOrigin = gitIn(root, "remote").split("\n").includes("origin");
  const remoteHead = () => {
    if (!hasOrigin) return null;
    return gitIn(root, "ls-remote", "origin", ref).split(/\s+/)[0] || null;
  };
  const localHead = () => gitTry(root, "rev-parse", "--verify", "-q", `${ref}^{commit}`);

  const remote = remoteHead();
  if (remote) gitIn(root, "fetch", "-q", "origin", ref);
  let local = localHead();
  if (!local) {
    local = remote || gitTry(root, "rev-parse", "--verify", "-q", `origin/${m.base}^{commit}`) || gitTry(root, "rev-parse", "--verify", "-q", `${m.base}^{commit}`);
    if (!local) return { blocked: `統合のブランチ ${m.integration} も、基のブランチ ${m.base} もありません` };
    gitIn(root, "update-ref", ref, local, "");
  } else if (remote && remote !== local) {
    if (gitTry(root, "merge-base", "--is-ancestor", local, remote) !== null) { gitIn(root, "update-ref", ref, remote, local); local = remote; }
    else if (gitTry(root, "merge-base", "--is-ancestor", remote, local) === null) return { blocked: `手元とリモートの ${m.integration} が分かれています。人が直してください` };
  }
  return { ref, hasOrigin, remoteHead, localHead, remote, before: local };
}
// 確かめた commit を送る (リモートが無ければ、手元を進めるだけ)。返す値: { retry } か { blocked } か {}
export function publish(root, m, p, sha) {
  const { ref, hasOrigin, remoteHead, localHead, remote, before } = p;
  if (remoteHead() !== remote || localHead() !== before) return { retry: `確かめる間に ${m.integration} が進みました` };
  if (hasOrigin) {
    try { gitIn(root, "push", "-q", "origin", `${sha}:${ref}`); }
    catch (e) {
      if (remoteHead() !== remote) return { retry: `送る間に ${m.integration} が進みました` };
      return { blocked: cutText(mask(`送れません: ${String(e.stderr || e.message).trim()}`), 500) };
    }
    // 送れたので、手元も進める (その間に手元がほかで進んでいたら触らない)
    gitTry(root, "update-ref", ref, sha, before);
  } else if (gitTry(root, "update-ref", ref, sha, before) === null) return { retry: `確かめる間に ${m.integration} が進みました` };
  return {};
}

// 作り直す生成物 (.gitattributes の merge=regen。カード 256・270・354)。手動版 (tools/orch/orch.mjs の gitMerge・review.sh) と同じ形:
// プロジェクトに tools/gen/regen.mjs があれば、merge.regen の driver を付けて「こちら」を残して取り込み、直後に作り直して、
// 変わった生成物を同じ取り込みの commit に足す (amend。親は 2 つのまま)。regen.mjs の無いプロジェクトは、ふつうの取り込み
export const REGEN_SCRIPT = "tools/gen/regen.mjs";
export const REGEN_CFG = ["-c", "merge.regen.name=regen", "-c", "merge.regen.driver=true"];
export const hasRegen = (dir) => fs.existsSync(path.join(dir, REGEN_SCRIPT));
// 取り込んだ直後 (HEAD が取り込みの commit) に作り直す。返す値: null (済んだ) か 落ちた理由
export function regenMerged(dir) {
  const node = (...a) => execFileSync(process.execPath, [REGEN_SCRIPT, ...a], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
  try {
    node();
    const files = node("--list").split("\n").filter(Boolean);
    // 道に [id] などがあるので、道は字のまま (glob にしない) 渡す
    if (files.length) gitIn(dir, "--literal-pathspecs", "add", "--", ...files);
    if (gitTry(dir, "diff", "--cached", "--quiet") === null) gitIn(dir, "commit", "-q", "--amend", "--no-edit");
    // 生成物でないファイルが変わったら残さない (作り直し忘れは確かめで分かる)。木を commit と同じにする
    gitIn(dir, "reset", "-q", "--hard", "HEAD");
    gitIn(dir, "clean", "-q", "-fd");
    return null;
  } catch (e) {
    return cutText(mask(String(e.stderr || e.message).trim().split("\n").slice(-5).join(" / ")), 300);
  }
}
// git から外した生成物 (前は git に載っていた。harbor の docs/handwritten/ など。カード 358) を、外す前に分かれたブランチが変えていると、
// 取り込みが「消した・変えた」でぶつかる。ぶつかったのがそれだけなら、プロジェクトの regen.mjs --resolve-gone が外す側に決めて取り込みを終える。
// --resolve-gone を知らない regen.mjs は呼ばない (知らない引数で作り直しを流してしまう)。済んだら true
function resolveGone(dir) {
  try { if (!fs.readFileSync(path.join(dir, REGEN_SCRIPT), "utf8").includes("--resolve-gone")) return false; } catch { return false; }
  try { execFileSync(process.execPath, [REGEN_SCRIPT, "--resolve-gone"], { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); } catch { return false; }
  return gitTry(dir, "rev-parse", "-q", "--verify", "MERGE_HEAD") === null;
}
// --no-ff で入れる (作り直す生成物は作り直す)。入れば null。ぶつかったら { files }、作り直しが落ちたら { regen }、ほかの失敗は { error } (入れかけは戻す)
export function mergeInto(tmp, c) {
  const regen = hasRegen(tmp);
  try { gitIn(tmp, ...(regen ? REGEN_CFG : []), "merge", "-q", "--no-ff", c.branch, "-m", `統合: カード ${refOf(c)} ${c.title}`); }
  catch (e) {
    if (regen && resolveGone(tmp)) return mergeIntoRegen(tmp);
    const files = (gitTry(tmp, "diff", "--name-only", "--diff-filter=U") || "").split("\n").filter(Boolean).join(" ");
    gitTry(tmp, "merge", "--abort");
    return files ? { files } : { error: cutText(mask(`取り込めません: ${String(e.stderr || e.message).trim()}`), 500) };
  }
  if (!regen) return null;
  return mergeIntoRegen(tmp);
}
function mergeIntoRegen(tmp) {
  const why = regenMerged(tmp);
  if (!why) return null;
  gitTry(tmp, "reset", "-q", "--hard", "HEAD^1");
  gitTry(tmp, "clean", "-q", "-fd");
  return { regen: why };
}
export const mergeFailText = (m, f) => (f.regen
  ? `${m.integration} に入れた形で、生成物の作り直し (${REGEN_SCRIPT}) が落ちます (${f.regen})。${m.integration} を取り込んで直し、もう一度 done を報告してください`
  : `${m.integration} とぶつかります (${f.files})。${m.integration} を取り込んで解き、もう一度 done を報告してください`);
export const sentWord = (p) => (p.hasOrigin ? "送りました" : "進めました (リモートは無い)");
// 入ったカードの報告の文。「<統合のブランチ> (<7 文字>)」は、上げ直し (処理フロー merge-redeploy) が確かめ済みの版を照らす合図。
// 伏せるのは行ごとなので、ブランチの名前だけを先に伏せる (名前に token などがあっても、版が消えない)
export const mergedSummary = (branch, integration, sha, sent) => `${mask(branch)} を ${integration} (${sha.slice(0, 7)}) に入れて、${sent}`;
// 途中で殺された取り込み (run stop・会話の停止など) は、下の finally を通らず一時の作業場所が残る (HB-673)。
// 鍵を取った直後に、持ち主のプロセスが居ないものを消す。名前の終わりは pid。係の会話の作業場所 (harbor-merge-c番号) は当たらない
const LEFTOVER = /^harbor-(?:merge|main|verify)-(?:\d+-)?(\d+)$/;
export function sweepLeftovers(root) {
  const parent = `${path.basename(root)}-wt`;
  for (const line of (gitTry(root, "worktree", "list", "--porcelain") || "").split("\n")) {
    if (!line.startsWith("worktree ")) continue;
    const dir = line.slice("worktree ".length);
    const m = LEFTOVER.exec(path.basename(dir));
    if (!m || path.basename(path.dirname(dir)) !== parent || pidAlive(Number(m[1]))) continue;
    // --force を 2 回: 作りかけで止まった作業場所 (locked) も消す
    if (gitTry(root, "worktree", "remove", "--force", "--force", dir) !== null) console.log(`harbor: 途中で止まった取り込みの作業場所を消しました (${path.basename(dir)})`);
  }
}
export const worktreeOf = (root, m) => path.join(path.dirname(root), `${path.basename(root)}-wt`, `harbor-merge-${m.number}-${process.pid}`);

// 調べのカードは、成果がコミットに無いことがある (カード 433)。ブランチが無いか、統合のブランチに無いコミットが無ければ、
// 取り込みを飛ばす (確かめも送りもせず、merged を報告してカードを先へ進める)。仕事・不具合のカードは飛ばさない
export const branchHead = (root, branch) => (branch ? gitTry(root, "rev-parse", "--verify", "-q", `refs/heads/${branch}^{commit}`) : null);
// 作業の担当の作業場所 (c.worktree。harbor が名前を返す) に、どのブランチにも載っていない commit があれば、止めるわけの文を返す (HB-944)。
// レビューや人がブランチから外したあとに担当が commit すると、ブランチの先頭だけを見る取り込みからは落ちるため
export function leftCommits(root, c) {
  if (!c.worktree || !c.branch) return null;
  const dir = (gitTry(root, "worktree", "list", "--porcelain") || "").split("\n").filter((l) => l.startsWith("worktree ")).map((l) => l.slice("worktree ".length)).find((d) => path.basename(d) === c.worktree);
  const head = dir && gitTry(dir, "rev-parse", "HEAD");
  const n = head ? Number(gitTry(root, "rev-list", "--count", head, "--not", "--branches", "--remotes")) : 0;
  if (!n) return null;
  const short = head.slice(0, 7), titles = (gitTry(root, "log", "-3", "--format=%h %s", head, "--not", "--branches", "--remotes") || "").split("\n").map((t) => cutText(t, 60));
  // 載せる命令は早送りだけ (git fetch . は、早送りできなければ断って訳を出し、作業場所もブランチも動かさない)。要らないときも、名前を付けて残す (消さない)
  const ahead = gitTry(root, "merge-base", "--is-ancestor", `refs/heads/${c.branch}`, head) === null ? `。ブランチ ${c.branch} も別に進んでいるので、早送りでは載らない (担当に合わせてもらう)` : "";
  return `作業場所 ${c.worktree} に、ブランチ ${c.branch} に載っていない commit が ${n} 個あるので、取り込まずに止めました: ${titles.join(" / ")}${n > titles.length ? " ほか" : ""}${ahead}。`
    + `作業場所で、入れるなら「git fetch . HEAD:${c.branch} && git switch ${c.branch}」、要らなければ「git branch harbor-left/c${c.number}-${short} ${short} && git switch ${c.branch}」(名前を付けて残す)。そのあとカードを開き直す`;
}
export function nothingToMerge(root, c, integ) {
  if (c.kind !== "research") return false;
  const head = branchHead(root, c.branch);
  return head === null || gitTry(root, "merge-base", "--is-ancestor", head, integ) !== null;
}
export const skippedSummary = (integration) => `調べのカードで ${integration} に無いコミットが無いので、取り込みを飛ばしました`;

export const dropDirs = (dirs) => { for (const d of dirs) try { fs.rmSync(d, { recursive: true, force: true }); } catch {} };
// 確かめの一時の作業場所を消す。準備で入れた部品などで git が消しきれなければ、フォルダごと消す (リンクの先は消さない)
export function dropWorktree(root, dir) {
  gitTry(root, "worktree", "remove", "--force", dir);
  if (!fs.existsSync(dir)) return;
  dropDirs([dir]);
  gitTry(root, "worktree", "remove", "--force", dir);
  if (fs.existsSync(dir)) console.log(`harbor: 確かめの一時の作業場所を消せませんでした (${dir})`);
}
