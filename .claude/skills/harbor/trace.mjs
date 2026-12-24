// 成果物・設計の要素・試験の結果を集めて harbor に送る (docs/traceability.md 3.3・3.4・カード 454)。harbor.mjs が読み込む。
// harbor の server はリポジトリを読まないので、git が読めるここで集める。失敗の出力は送らない (名前・ファイル・合否・時間だけ)。
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const git = (dir, ...a) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024 });
const gitTry = (dir, ...a) => { try { return git(dir, ...a); } catch { return null; } };

// ---- 成果物と設計

const CHANGE = { A: "add", D: "delete" };
// 設計の置き場。プロジェクトの設定 trace.designDir が先 (カード 647)、無ければ環境の値、その次が harmony。
// ask は harbor の窓口の応答を返す。404 はまだ口の無い harbor。ほかの失敗は投げる (違う置き場で集めない)
export async function designDirOf(ask) {
  const r = ask ? await ask() : null;
  if (r && r.status !== 200 && r.status !== 404) throw new Error(`設定を読めません (窓口が ${r.status} を返しました)`);
  return (r?.data?.designDir || process.env.HARBOR_TRACE_DESIGN_DIR || "harmony").replace(/\/+$/, "");
}
const str = (v) => (typeof v === "string" && v ? v : null);

// 設計の定義の JSON から uuid・id・名前・種類を読む。定義でなければ null。uuid の無い定義は「name:名前」で同じものと見る
function designOf(file, json) {
  let o;
  try { o = JSON.parse(json); } catch { return null; }
  if (!o || typeof o !== "object") return null;
  const meta = o.meta && typeof o.meta === "object" ? o.meta : {};
  const schema = /([^/]+)\.v\d+\.schema\.json$/.exec(String(o.$schema ?? ""))?.[1];
  const uuid = str(meta.uuid) || str(o.uuid);
  const elementId = str(meta.id) || str(o.id);
  const name = str(meta.name) || str(o.name) || elementId;
  if (!name || (!uuid && !schema)) return null;
  return { kind: schema || str(o.kind) || path.basename(path.dirname(file)), uuid: uuid || `name:${name}`, elementId, name, path: file };
}

// 取り込みの commit 1 つ分。commits はブランチの commit、files は取り込みで変わったファイル
export function cardArtifacts(root, number, mergeSha, designDir = "harmony") {
  const commits = (gitTry(root, "rev-list", "--max-count=500", `${mergeSha}^1..${mergeSha}^2`) || "").split("\n").filter(Boolean);
  const parts = git(root, "diff", "--name-status", "--no-renames", "-z", `${mergeSha}^1`, mergeSha).split("\0");
  // 足し + 消しの行の数 (署名の重要の判定・docs/human-signoff.md 2 章)。バイナリは 0
  const counts = new Map(git(root, "diff", "--numstat", "--no-renames", "-z", `${mergeSha}^1`, mergeSha).split("\0").filter(Boolean).map((l) => {
    const [add, del, ...name] = l.split("\t");
    return [name.join("\t"), (Number(add) || 0) + (Number(del) || 0)];
  }));
  const files = [], designs = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const change = CHANGE[parts[i]] || "modify", file = parts[i + 1];
    files.push({ path: file, change, lines: counts.get(file) ?? 0 });
    if (!file.startsWith(`${designDir}/`) || !file.endsWith(".json")) continue;
    const json = gitTry(root, "show", `${change === "delete" ? `${mergeSha}^1` : mergeSha}:${file}`);
    const d = json === null ? null : designOf(file, json);
    if (d) designs.push({ ...d, change });
  }
  return { number, mergeSha, commits, files, designs };
}

// ---- JUnit XML

const ENTITY = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const unescape = (s) => s.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (all, e) => {
  if (e[0] !== "#") return ENTITY[e] ?? all;
  const code = e[1] === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});
const TAG = /<(\/?)([\w.:-]+)((?:\s+[\w.:-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/g;
const ATTR = /([\w.:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
const PATHISH = /\.[cm]?[jt]sx?$|\.(py|rb|go|rs|java|kt|cs|php)$/;

// 1 つの XML の中の試験。file は、base の中なら相対の道
export function parseJunit(xml, base, fallback) {
  const cases = [], suites = [];
  let open = null;
  const rel = (f) => {
    if (!path.isAbsolute(f)) return f;
    const r = path.relative(base, f);
    return r.startsWith("..") ? path.basename(f) : r;
  };
  const done = (c) => {
    const fileSuite = [...suites].reverse().find((s) => s.file || PATHISH.test(s.name || ""));
    const file = rel(c.attr.file || (PATHISH.test(c.attr.classname || "") ? c.attr.classname : null) || fileSuite?.file || fileSuite?.name || fallback);
    const names = suites.map((s) => s.name).filter((n) => n && rel(n) !== file);
    const name = [...names, c.attr.name || ""].join(" › ");
    cases.push({ file, name, status: c.status, ms: Math.min(999_999_999, Math.max(0, Math.round(Number(c.attr.time || 0) * 1000) || 0)) });
  };
  for (const m of xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, "").matchAll(TAG)) {
    const [, close, tag, rest, self] = m;
    if (close) {
      if (tag === "testsuite") suites.pop();
      else if (tag === "testcase" && open) { done(open); open = null; }
      continue;
    }
    const attr = Object.fromEntries([...rest.matchAll(ATTR)].map((a) => [a[1], unescape(a[2] ?? a[3])]));
    if (tag === "testsuite") { if (!self) suites.push(attr); }
    else if (tag === "testcase") {
      const c = { attr, status: "pass" };
      if (self) done(c);
      else open = c;
    } else if (open && (tag === "failure" || tag === "error")) open.status = "fail";
    else if (open && tag === "skipped" && open.status !== "fail") open.status = "skip";
  }
  return cases;
}

// フォルダ (その下も) の *.xml を読む。無ければ空
export function readJunit(dir, base) {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(".xml")).sort()
    .flatMap((f) => parseJunit(fs.readFileSync(path.join(dir, f), "utf8"), base, path.basename(f)));
}

// ---- 送る (server の本文の上限より小さく分ける)

export const CHUNK_BYTES = 60_000;
const size = (x) => Buffer.byteLength(JSON.stringify(x));
// 大きさが limit に収まる組に分ける (1 つで越えるものは、それだけの組)
function pack(items, limit) {
  const groups = [];
  let cur = [], n = 0;
  for (const item of items) {
    const s = size(item) + 1;
    if (cur.length && n + s > limit) { groups.push(cur); cur = []; n = 0; }
    cur.push(item); n += s;
  }
  if (cur.length) groups.push(cur);
  return groups;
}
// 大きいカードは、同じ番号の組に分ける (server は何度受けても増えない)
function splitCard(c, limit) {
  if (size(c) <= limit) return [c];
  const items = [...c.commits.map((v) => ["commits", v]), ...c.files.map((v) => ["files", v]), ...c.designs.map((v) => ["designs", v])];
  return pack(items, limit - 500).map((group) => {
    const out = { number: c.number, mergeSha: c.mergeSha, commits: [], files: [], designs: [] };
    for (const [k, v] of group) out[k].push(v);
    return out;
  });
}
export function payloads({ cards = [], tests = null }, limit = CHUNK_BYTES) {
  const out = pack(cards.flatMap((c) => splitCard(c, limit)), limit).map((group) => ({ cards: group.slice(0, 100) }));
  if (!tests?.cases.length) return out;
  // ファイルごとにまとめて送る (同じ名前の試験が 2 つの組に割れて、合格が失敗を上書きしないように)
  const byFile = new Map();
  for (const c of tests.cases) byFile.set(c.file, [...(byFile.get(c.file) || []), c]);
  const blocks = [...byFile.values()].flatMap((cases) => pack(cases, limit - 2000));
  for (const group of pack(blocks, limit - 1000)) out.push({ tests: { sha: tests.sha, branch: tests.branch, source: tests.source, cases: group.flat() } });
  return out;
}
// post(data) は harbor の窓口の応答 { status, data } を返す。200 でなければ投げる
export async function sendTrace(post, data) {
  const parts = payloads(data);
  for (const part of parts) {
    const r = await post(part);
    if (r.status !== 200) throw new Error(`窓口が ${r.status} を返しました`);
  }
  return parts.length;
}

// harbor merge が、送ったあとに呼ぶ。merged は送ったカード [{ number, ref }]。before..sha の取り込みの commit を読み、
// junitDir (送った commit を確かめた回の結果だけ) を付けて送る
export async function sendMerge({ post, ask, root, merged, before, sha, branch, junitDir, junitBase }) {
  const designDir = await designDirOf(ask);
  const log = git(root, "log", "--first-parent", "--format=%H%x1f%s", `${before}..${sha}`).split("\n").filter(Boolean).map((l) => l.split("\x1f"));
  const cards = merged.flatMap((c) => {
    const hit = log.find(([, subject]) => subject.startsWith(`統合: カード ${c.ref} `));
    return hit ? [cardArtifacts(root, c.number, hit[0], designDir)] : [];
  });
  await sendTrace(post, { cards, tests: { sha, branch, source: "merge", cases: readJunit(junitDir, junitBase) } });
}

// ---- trace backfill・trace tests

const SUBJECT = /^統合: カード (?:[A-Za-z][A-Za-z0-9]*-)?(\d+) /;

// 前の取り込みの commit から、古い順に送る。返す値: 送ったカードの数
export async function backfill({ post, ask, root, ref }) {
  const designDir = await designDirOf(ask);
  const merges = git(root, "log", "--merges", "--reverse", "--format=%H%x1f%s", ref, "--").split("\n").filter(Boolean)
    .flatMap((l) => { const [sha, subject] = l.split("\x1f"); const m = SUBJECT.exec(subject || ""); return m ? [[Number(m[1]), sha]] : []; });
  for (let i = 0; i < merges.length; i += 20) {
    await sendTrace(post, { cards: merges.slice(i, i + 20).map(([number, sha]) => cardArtifacts(root, number, sha, designDir)) });
  }
  return merges.length;
}

// 台帳にある道のうち、その版の commit に無く、前の歴史にはあったもの (消したか、移したファイル)。
// 歴史にも無い道 (クラスの名前など) は、消えたと言い切れないので入れない
export function goneFiles(root, sha, files) {
  if (!files.length) return [];
  const now = new Set(git(root, "ls-tree", "-r", "-t", "--name-only", "-z", sha).split("\0"));
  return files.filter((f) => !now.has(f) && Boolean(gitTry(root, "--literal-pathspecs", "log", "-1", "--format=%H", sha, "--", f)?.trim()));
}

// 流した試験の結果を台帳に送る。全部の結果 (full) が 1 本も落ちずに届いたあとだけ、消したファイルの試験を外す (HB-1094)。
// ファイルが残っているのに流れなかった試験は外さない。返す値: 外したファイルの数
export async function sendCases({ post, root, sha, branch, source, cases, clean = true }) {
  await sendTrace(post, { tests: { sha, branch, source, cases } });
  if (source !== "full" || !clean || !cases.length || cases.some((c) => c.status === "fail")) return 0;
  const tell = async (x) => {
    const r = await post({ tests: { sha, branch, source, cases: [], ...x } });
    if (r.status !== 200) throw new Error(`窓口が ${r.status} を返しました`);
    return JSON.parse(r.data?.result || "{}");
  };
  const gone = goneFiles(root, sha, (await tell({ all: true })).idleFiles || []); // 前の版の harbor は idleFiles を返さない
  for (const group of pack(gone, CHUNK_BYTES - 1000)) await tell({ goneFiles: group });
  return gone.length;
}

// 流した試験の結果を、JUnit のフォルダから送る。返す値: 試験の数
export async function sendTests({ post, dir, sha, branch, source, base }) {
  const cases = readJunit(dir, base);
  await sendCases({ post, root: base, sha, branch, source, cases });
  return cases.length;
}
