// git の履歴から、設計のファイルの取り込みのぶつかりを数える (案ごと)
//
// 2 つの数え方:
//   --mode merges : 履歴の中の取り込みのコミット (親が 2 つ) を、git merge-tree で作り直す。実際に起きた取り込み
//   --mode pairs  : 取り込みが squash で 1 本の履歴になっているリポジトリ向け。並行に開いていた 2 つの変更
//                   (--prs で PR の開いた・取り込んだ時刻を渡す。無ければ、設計を触った隣り合う --window 件) を、
//                   同じ元から 2 人が別々に作ったとみなして取り込み直す (あとの変更を前の変更の元へ写し、
//                   写せなかったもの = 前の変更に頼っているものは数えない)
// どちらも、設計のファイル (harmony.json と、そのデータのフォルダ) だけを取り出し、案ごとに分け直してから取り込む。
// 元のリポジトリには何も書かない (読むだけ。取り込みは使い捨ての git で行う)。
//
//   node docs/reports/design-file-layout-2026-12/history.mjs --repo <道> [--rev origin/main] [--mode merges|pairs]
//        [--prs <gh pr list --json number,createdAt,mergedAt,mergeCommit の出力>] [--window 3] [--json <出力>]

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { LAYOUTS, applyLayout } from "./layouts.mjs";
import { MergeRepo } from "./gitmerge.mjs";

const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
const REPO = arg("--repo");
if (!REPO) { console.error("--repo <道> が要ります"); process.exit(2); }
const REV = arg("--rev", "HEAD");
const MODE = arg("--mode", "merges");
const WINDOW = Number(arg("--window", "3"));
const g = (args, input) => execFileSync("git", ["-C", REPO, ...args], { encoding: "utf-8", maxBuffer: 1 << 28, input, stdio: ["pipe", "pipe", "pipe"] });

/** 木の中の設計のファイルを読む (harmony.json と、その dataDir の中の .json)。Map<道, 文字列> */
const treeCache = new Map();
function designFiles(rev) {
  if (treeCache.has(rev)) return treeCache.get(rev);
  const rows = g(["ls-tree", "-r", "-z", rev]).split("\0").filter(Boolean).map((r) => { const [m, p] = r.split("\t"); return { sha: m.split(" ")[2], p }; });
  const manifests = rows.filter((r) => r.p === "harmony.json" || r.p.endsWith("/harmony.json"));
  const want = new Map();
  for (const m of manifests) {
    let dataDir = "";
    try { dataDir = JSON.parse(g(["cat-file", "blob", m.sha])).dataDir ?? ""; } catch { /* 読めない */ }
    const root = m.p.slice(0, -"harmony.json".length);
    want.set(m.p, m.sha);
    const prefix = `${root}${dataDir ? `${String(dataDir).replace(/\/$/, "")}/` : ""}`;
    if (!dataDir) continue; // データのフォルダが根と同じものは、根の .json を拾いすぎるので harmony.json だけ
    for (const r of rows) if (r.p.startsWith(prefix) && r.p.endsWith(".json") && !r.p.split("/").some((s) => s.startsWith(".harmony-") || s.startsWith(".edit-sessions"))) want.set(r.p, r.sha);
  }
  const out = new Map();
  if (want.size) {
    const shas = [...new Set(want.values())];
    const blobs = new Map();
    const buf = execFileSync("git", ["-C", REPO, "cat-file", "--batch"], { input: `${shas.join("\n")}\n`, maxBuffer: 1 << 30 });
    let off = 0;
    for (const s of shas) {
      const nl = buf.indexOf(10, off);
      const size = Number(buf.subarray(off, nl).toString().split(" ")[2]);
      blobs.set(s, buf.subarray(nl + 1, nl + 1 + size).toString("utf-8"));
      off = nl + 1 + size + 1;
      void s;
    }
    for (const [p, s] of want) out.set(p, blobs.get(s));
  }
  treeCache.set(rev, out);
  return out;
}

/** 2 つの写しで違うファイル */
const differs = (a, b) => [...new Set([...a.keys(), ...b.keys()])].filter((k) => a.get(k) !== b.get(k));

/** 取り込みの組: [{ label, base, ours, theirs }] (どれも rev か、写した木の sha) */
function mergePairs() {
  const out = [];
  for (const line of g(["rev-list", "--merges", "--parents", REV]).split("\n").filter(Boolean)) {
    const [m, p1, p2] = line.split(" ");
    let base;
    try { base = g(["merge-base", p1, p2]).trim(); } catch { continue; }
    out.push({ label: m.slice(0, 9), base, ours: p1, theirs: p2 });
  }
  return out;
}

function prPairs() {
  // 先に、いまの木の設計の場所 (harmony.json とデータのフォルダ) を触ったコミットに絞る (前の場所にあった時期は拾わない)
  const specs = new Set(["**/harmony.json", "harmony.json"].map((s) => `:(glob)${s}`));
  for (const p of designFiles(REV).keys()) if (!p.endsWith("harmony.json")) specs.add(p.split("/").slice(0, -1).join("/") || ".");
  const commits = g(["rev-list", "--first-parent", "--reverse", REV, "--", ...specs]).split("\n").filter(Boolean);
  const touches = commits.filter((c) => { try { const p = g(["rev-parse", `${c}^`]).trim(); return differs(designFiles(p), designFiles(c)).length > 0; } catch { return false; } });
  const prsFile = arg("--prs");
  const prBySha = new Map();
  if (prsFile) for (const pr of JSON.parse(fs.readFileSync(prsFile, "utf-8"))) if (pr.mergeCommit?.oid) prBySha.set(pr.mergeCommit.oid, pr);
  const pairs = [];
  for (let i = 0; i < touches.length; i++) {
    for (let j = i + 1; j < touches.length; j++) {
      const a = prBySha.get(touches[i]); const b = prBySha.get(touches[j]);
      const overlap = a && b ? Date.parse(b.createdAt) < Date.parse(a.mergedAt) : j - i <= WINDOW;
      if (!a || !b) { if (j - i > WINDOW) break; } else if (Date.parse(b.createdAt) > Date.parse(a.mergedAt) && j - i > WINDOW) break;
      if (overlap) pairs.push({ i: touches[i], j: touches[j], prA: a?.number, prB: b?.number });
    }
  }
  return { pairs, touches: touches.length };
}

const repo = new MergeRepo();
const layouts = Object.keys(LAYOUTS);
const results = [];
let skipped = 0;

function count(label, base, ours, theirs) {
  const row = { label, changedOurs: differs(base, ours).length, changedTheirs: differs(base, theirs).length, layouts: {} };
  if (!row.changedOurs || !row.changedTheirs) return null; // 片方しか設計を触っていない取り込みは、ぶつかりようがない
  for (const l of layouts) {
    const [lb, lo, lt] = [base, ours, theirs].map((f) => applyLayout(l, f));
    const cb = repo.commit(lb);
    const r = repo.merge(cb, repo.commit(lo, [cb]), repo.commit(lt, [cb]));
    const from = new Map([...lb, ...lo, ...lt].map(([p, v]) => [p, v.from]));
    row.layouts[l] = [...new Set(r.conflicts.map((p) => from.get(p) ?? p))].sort();
  }
  return row;
}

let header;
if (MODE === "merges") {
  const pairs = mergePairs();
  header = `取り込みのコミット ${pairs.length} 件`;
  for (const p of pairs) { const r = count(p.label, designFiles(p.base), designFiles(p.ours), designFiles(p.theirs)); if (r) results.push(r); }
} else {
  const { pairs, touches } = prPairs();
  header = `設計を触ったコミット ${touches} 件・並行の組 ${pairs.length} 組`;
  for (const p of pairs) {
    const base = g(["rev-parse", `${p.i}^`]).trim();
    // あとの変更 (j) を、前の変更 (i) の元へ写す (cherry-pick と同じ: 元 = j の親)
    let theirsTree;
    try { theirsTree = g(["merge-tree", "--write-tree", "--no-messages", `--merge-base=${p.j}^`, base, p.j]).split("\n")[0].trim(); } catch { skipped++; continue; }
    const r = count(`${p.i.slice(0, 9)}${p.prA ? ` (#${p.prA})` : ""} ‖ ${p.j.slice(0, 9)}${p.prB ? ` (#${p.prB})` : ""}`, designFiles(base), designFiles(p.i), designFiles(theirsTree));
    if (r) results.push(r);
  }
}
repo.dispose();

console.log(`# ${MODE === "merges" ? "取り込みの作り直し" : "並行の変更の組の取り込み直し"}: ${header} / 両方が設計を触った ${results.length} 件${skipped ? ` / 写せず数えない ${skipped} 件` : ""}\n`);
console.log("| 案 | ぶつかった取り込み | ぶつかったファイル (のべ) | ファイルごと (多い順) |");
console.log("|---|---|---|---|");
for (const l of layouts) {
  const per = new Map();
  for (const r of results) for (const f of r.layouts[l]) per.set(f, (per.get(f) ?? 0) + 1);
  const top = [...per].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([f, n]) => `${f.replace(/^.*?([^/]+\/[^/]+)$/, "$1")} ${n}`).join("、");
  console.log(`| ${l} | ${results.filter((r) => r.layouts[l].length).length} | ${results.reduce((n, r) => n + r.layouts[l].length, 0)} | ${top || "—"} |`);
}
const out = arg("--json");
if (out) fs.writeFileSync(out, JSON.stringify({ mode: MODE, header, skipped, results }, null, 2));
