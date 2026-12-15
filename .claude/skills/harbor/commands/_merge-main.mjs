// 取り込みのあと、基のブランチ (main) へ入れるところと、その前の門
import path from "node:path";
import { mask } from "./_base.mjs";
import { call } from "./_net.mjs";
import { gitIn, gitTry } from "./_git.mjs";
import { MERGE_TRIES, verify, partsNote, REGEN_SCRIPT, REGEN_CFG, hasRegen, regenMerged, dropDirs } from "./_merge-work.mjs";

// ---- 基のブランチ (main) へ入れる (カード 236・docs/design.md 4.12「main へ入れる」)。プロジェクトの「main へ自動で入れる」が切か、自律が切のカードでは呼ばない。
// 取り込んで確かめた統合のブランチの commit を、そのまま (早送り) か、main が先に進んでいれば合わせた形を確かめてから送る。force しない。
// 返す値: { head } (入った。main の先頭) か { failed: 理由 }。失敗しても、統合のブランチへの取り込みは終わっているので、報告は merged のまま
async function mainOnce(root, m, integ) {
  const ref = `refs/heads/${m.base}`;
  const hasOrigin = gitIn(root, "remote").split("\n").includes("origin");
  const remoteHead = () => (hasOrigin ? gitIn(root, "ls-remote", "origin", ref).split(/\s+/)[0] || null : null);
  const localHead = () => gitTry(root, "rev-parse", "--verify", "-q", `${ref}^{commit}`);
  const before = hasOrigin ? remoteHead() : localHead();
  if (!before) return { failed: `基のブランチ ${m.base} がありません` };
  if (hasOrigin) gitIn(root, "fetch", "-q", "origin", ref);
  const contains = (a, b) => gitTry(root, "merge-base", "--is-ancestor", a, b) !== null;
  if (contains(integ, before)) return { head: before };
  let target = integ, tmp = null, parts = [];
  try {
    if (!contains(before, integ)) {
      tmp = path.join(path.dirname(root), `${path.basename(root)}-wt`, `harbor-main-${m.number}-${process.pid}`);
      gitIn(root, "worktree", "add", "-q", "--detach", tmp, before);
      const regen = hasRegen(tmp);
      try { gitIn(tmp, ...(regen ? REGEN_CFG : []), "merge", "-q", "--no-ff", integ, "-m", `main へ入れる: ${m.integration} (${integ.slice(0, 7)}) を ${m.base} に合わせる`); }
      catch { gitTry(tmp, "merge", "--abort"); return { failed: `${m.base} と ${m.integration} がぶつかります。${m.base} の変更を ${m.integration} に取り込んでください` }; }
      const why = regen ? regenMerged(tmp) : null;
      if (why) return { failed: `${m.base} と合わせた形で、生成物の作り直し (${REGEN_SCRIPT}) が落ちます (${why})` };
      target = gitIn(tmp, "rev-parse", "HEAD");
      const log = path.join(process.cwd(), ".tmp", "logs", "merge-main.log");
      console.log(`harbor: ${m.base} が先に進んでいるので、合わせた形 (${target.slice(0, 7)}) を確かめます。出力は ${log}`);
      const v = await verify(m.verify, tmp, { HARBOR_VERIFY_REF: target, HARBOR_INTEGRATION: m.integration }, log);
      dropDirs([v.traceDir]); // main の結果は trace tests で送る (docs/traceability.md 3.4)
      parts = v.parts;
      if (!v.ok) { console.log(v.tail.map(mask).join("\n")); return { failed: `${m.base} と合わせた形 (${target.slice(0, 7)}) の確かめが NG です (${v.line})${partsNote(parts)}` }; }
    }
    if ((hasOrigin ? remoteHead() : localHead()) !== before) return { retry: `確かめる間に ${m.base} が進みました` };
    if (hasOrigin) {
      // 手元の main は触らない (人がいる作業場所で開いていることが多い)
      try { gitIn(root, "push", "-q", "origin", `${target}:${ref}`); }
      catch (e) {
        if (remoteHead() !== before) return { retry: `送る間に ${m.base} が進みました` };
        return { failed: `送れません: ${String(e.stderr || e.message).trim()}` };
      }
    } else {
      // リモートが無い: 開いている作業場所があれば、その中で早送りする (ref だけ動かすと、作業場所がずれる)
      const open = gitIn(root, "worktree", "list", "--porcelain").split("\n\n").find((b) => b.split("\n").includes(`branch ${ref}`));
      try {
        if (open) gitIn(open.split("\n")[0].slice("worktree ".length), "merge", "-q", "--ff-only", target);
        else gitIn(root, "update-ref", ref, target, before);
      } catch (e) { return { failed: `手元の ${m.base} を進められません: ${String(e.stderr || e.message).trim()}` }; }
    }
    return { head: target, note: partsNote(parts) };
  } finally {
    if (tmp) gitTry(root, "worktree", "remove", "--force", tmp);
  }
}

// ---- 署名の main の門 (カード 472・docs/human-signoff.md 4 章)。main へ入れる前に、基のブランチから先の取り込みの commit とファイルを送って聞く。
// 返す値: "" (入れてよい) か、入れない理由の文。聞けないときも入れない
const GATE_BYTES = 60_000; // server の本文の上限 (100KB) より小さく分ける
function gateCommits(root, m, integ) {
  const hasOrigin = gitIn(root, "remote").split("\n").includes("origin");
  if (hasOrigin) gitIn(root, "fetch", "-q", "origin", `refs/heads/${m.base}`);
  const base = gitIn(root, "rev-parse", "--verify", hasOrigin ? "FETCH_HEAD^{commit}" : `refs/heads/${m.base}^{commit}`);
  return gitIn(root, "log", "--first-parent", "--format=%H%x09%ct%x09%s", `${base}..${integ}`).split("\n").filter(Boolean).map((line) => {
    const [sha, at, ...subject] = line.split("\t");
    const card = /^統合: カード (?:[A-Za-z]+-|c)?(\d+) /.exec(subject.join("\t"));
    const files = gitIn(root, "-c", "core.quotePath=false", "diff", "--no-renames", "--numstat", "-z", `${sha}^1`, sha).split("\0").filter(Boolean).map((l) => {
      const [add, del, ...file] = l.split("\t");
      return { path: file.join("\t"), lines: add === "-" ? null : Number(add) + Number(del) };
    });
    const c = { sha, at: Number(at), card: card ? Number(card[1]) : null, files };
    // 1 つで上限を越える commit は、ファイルを送らない (harbor は行の数が分からないものとして扱う)
    return Buffer.byteLength(JSON.stringify(c)) > GATE_BYTES ? { ...c, files: null } : c;
  });
}
export async function signoffMainWhy(root, m, integ, conv, token) {
  try {
    const chunks = [[]];
    let size = 0;
    for (const c of gateCommits(root, m, integ)) {
      const bytes = Buffer.byteLength(JSON.stringify(c));
      if (size + bytes > GATE_BYTES && chunks[chunks.length - 1].length) { chunks.push([]); size = 0; }
      chunks[chunks.length - 1].push(c);
      size += bytes;
    }
    const pending = [];
    for (const commits of chunks) {
      if (!commits.length) continue;
      const r = await call("POST", "/api/agent/signoff-gate", { conversationId: conv, data: { commits } }, token);
      if (r.status !== 200 || typeof r.data?.allowed !== "boolean") return `署名の門を確かめられないので main へ入れていません (${r.status})`;
      pending.push(...(r.data.pending || []));
    }
    if (!pending.length) return "";
    return `署名待ちで main へ入れていません (${pending.slice(0, 5).map((p) => `${p.ref} ${p.reason}`).join("・")}${pending.length > 5 ? ` ほか ${pending.length - 5} 件` : ""})`;
  } catch (e) {
    return `署名の門を確かめられないので main へ入れていません (${mask(String(e.message))})`;
  }
}

// ---- 反映のブランチの守り (カード 481・docs/customer-environments.md 4.1)。入れる先が本番の反映のブランチなら入れない。
// 返す値: "" (入れてよい) か、入れない理由の文。聞けないときも入れない。
// absentOk: 口の無い古い server (反映の環境を持てないので、守るものが無い) は通す。統合のブランチだけに使う (main は通さない)
export async function deployWhy(branch, conv, token, { absentOk = false } = {}) {
  try {
    const r = await call("POST", "/api/agent/deploy-gate", { conversationId: conv, data: { branches: [branch] } }, token);
    if (absentOk && r.status === 404 && /^Cannot POST /.test(String(r.data?.message || ""))) return "";
    const held = r.status === 200 ? parsedList(r.data?.held) : null;
    if (!held) return `反映のブランチの門を確かめられないので ${branch} へ入れていません (${r.status})`;
    return held.includes(branch) ? `${branch} は本番の反映のブランチなので入れていません (承認のあと人が入れます)` : "";
  } catch (e) {
    return `反映のブランチの門を確かめられないので ${branch} へ入れていません (${mask(String(e.message))})`;
  }
}
function parsedList(v) {
  try {
    const list = typeof v === "string" ? JSON.parse(v) : v;
    return Array.isArray(list) ? list : null;
  } catch {
    return null;
  }
}

// 取り込みの報告に足す、基のブランチの話。「基のブランチ … へ入れました (先頭 …)」は harbor が印を付ける合図 (apply-reports)
export async function intoMain(root, m, integ, gate, deploy) {
  if (!m.base || m.base === m.integration) return "";
  // 保守の枝 (maint/…) は基のブランチへ入れない (開発の枝へは持ち帰りのカードで入れる・docs/maintenance-desk.md 4 章)
  if (m.integration.startsWith("maint/")) return "。保守の枝なので、基のブランチへは入れません";
  if (!m.toMain) return `。${m.base} へは自動で入れていません (人が入れてください)`;
  const held = (await deploy(m.base)) || (await gate(root, m, integ));
  if (held) return `。${held}`;
  let why = "";
  for (let i = 0; i < MERGE_TRIES; i++) {
    let out;
    try { out = await mainOnce(root, m, integ); } catch (e) { out = { failed: String(e.stderr || e.message).trim() }; }
    if (out.head) return `。基のブランチ ${m.base} へ入れました (先頭 ${out.head.slice(0, 7)})${out.note || ""}`;
    if (out.failed) { why = out.failed; break; }
    why = out.retry;
    console.log(`harbor: ${out.retry}。取り直します`);
  }
  return `。${m.base} へは入れられませんでした: ${mask(why)}`;
}
