/**
 * registrySummaries.ts — 一覧 (harmony.json の entities.<種類>[]) の要約のうち、設計のファイルから作る欄 (#1803)。
 *
 * 決まりは 1 つ: harmony.json を書くとき、ファイルから作る欄 (更新日時・数・画面の結び付きなど) は、いつも設計のファイルのいまの値にする
 * (渡された値は使わない)。一覧の読み出し (画面・AI) も、同じ値を出す。
 *
 * 全部の設計のファイルを毎回読まないよう、ファイルごとに (更新時刻・大きさ・inode) と要約を覚え、変わったものだけを読み直す。
 * - Harmony が書いたファイル (markDesignFilesChanged。storageCore の writeJSON が呼ぶ)・ファイルの監視が知らせたファイルは、次に使うときに読み直す
 * - 設計が少ないワークスペース (STAT_EVERY_TIME_MAX 件まで) は、毎回全部の状態を確かめる (数 ms)
 * - 多いワークスペースの一覧の読み出しは、ファイルの監視が動いていれば、知らせのあったファイルだけを読み直し、全部の確かめは REVALIDATE_MS ごとに裏で行う。
 *   監視が動いていなければ、設計のフォルダの更新時刻を見て、外でフォルダが変わった (git の取り込みなど、ファイルの置き換え) か、前の全部の確かめから
 *   REVALIDATE_MS たっていれば、答える前に全部の状態を確かめる (その場で書き換えるエディタの変更は、最長で REVALIDATE_MS 遅れて拾う)
 * - harmony.json を書くときは、全部の状態は確かめない (知らせのあったファイルと、覚えていないファイルだけを読む)
 * - 覚えていないファイルが多いとき (起動の直後) は、裏で読み、読み終えるまでは、その項目は渡された値のまま
 *
 * このファイルは storageCore・projectStorage を import しない (書き込みの共通の所から呼ぶので、循環させない)。
 * 仕様: docs/spec/design-file-format.md「4. 一覧 (harmony.json) の要約」
 */
import fs from "node:fs/promises";
import path from "node:path";

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);

/** 一覧の種類 → 設計のファイルのフォルダ (前にあるものを優先) */
export const REGISTRY_DIRS: Record<string, string[]> = {
  screens: ["screens"],
  tables: ["tables"],
  processFlows: ["process-flows", "actions"],
  views: ["views"],
  viewDefinitions: ["view-definitions"],
  sequences: ["sequences"],
  pageLayouts: ["page-layouts"],
};

/**
 * 一覧の項目の、設計のファイルから作る欄 (人が一覧で打つものでない欄)。harmony.json を書くときは、いつもファイルの値にする。
 * 名前・並び番号・種別など、一覧で直せる欄は入れない
 */
export const DERIVED_SUMMARY_FIELDS: Record<string, string[]> = {
  screens: ["updatedAt", "hasDesign"],
  tables: ["updatedAt", "columnCount"],
  processFlows: ["updatedAt", "actionCount", "notesCount", "screenId"],
  views: ["updatedAt"],
  viewDefinitions: ["updatedAt", "columnCount"],
  sequences: ["updatedAt"],
  pageLayouts: ["updatedAt", "regionCount", "assignmentCount", "hasProcessFlow", "hasDesign"],
};

const take = (src: Rec, keys: string[]): Rec => Object.fromEntries(keys.map((k) => [k, src[k]]));
const lengthOf = (v: unknown): number => (Array.isArray(v) ? v.length : 0);
const keyCount = (v: unknown): number => (isRecord(v) ? Object.keys(v).length : 0);

/** 画面に部品を置いたか (見出しだけのときは置いていない)。projectStorage の layoutHasContent と同じ */
export function layoutHasContent(layout: unknown): boolean {
  const nodes = isRecord(layout) && Array.isArray(layout.nodes) ? layout.nodes : [];
  return nodes.length > 1 || nodes.some((n) => isRecord(n) && n.type !== "heading");
}

/** 処理フローの注記の数 (フロー全体 + 工程。入れ子の工程も数える)。画面の processFlowStore の countGroupNotes と同じ数え方 */
export function countProcessFlowNotes(d: Rec): number {
  let count = isRecord(d.authoring) ? lengthOf(d.authoring.notes) : 0;
  const visit = (steps: unknown): void => {
    if (!Array.isArray(steps)) return;
    for (const s of steps) {
      if (!isRecord(s)) continue;
      count += lengthOf(s.notes);
      visit(s.subSteps);
      if (s.kind === "branch") {
        if (Array.isArray(s.branches)) for (const b of s.branches) if (isRecord(b)) visit(b.steps);
        if (isRecord(s.elseBranch)) visit(s.elseBranch.steps);
      }
      if (s.kind === "loop") visit(s.steps);
      if (s.kind === "transactionScope") { visit(s.steps); visit(s.onCommit); visit(s.onRollback); }
    }
  };
  if (Array.isArray(d.actions)) for (const a of d.actions) if (isRecord(a)) visit(a.steps);
  return count;
}

/**
 * 設計のファイルの中身から作る、一覧の項目の要約 (名前なども含む全部)。画面・MCP の保存 (syncRegistryEntry など) と同じ項目。
 * 一覧に載らない種類は null
 */
export function summaryOfData(listKey: string, d: Rec): Rec | null {
  switch (listKey) {
    case "screens": return { ...take(d, ["name", "updatedAt"]), ...(isRecord(d.layout) ? { hasDesign: layoutHasContent(d.layout) } : {}) };
    case "tables": return { ...take(d, ["name", "physicalName", "category", "maturity", "updatedAt"]), columnCount: lengthOf(d.columns) };
    case "processFlows": {
      const m = isRecord(d.meta) ? d.meta : {};
      return { ...take(m, ["name", "flowType", "screenId", "maturity", "updatedAt"]), actionCount: lengthOf(d.actions), notesCount: countProcessFlowNotes(d) };
    }
    case "views": return take(d, ["name", "physicalName", "maturity", "updatedAt"]);
    case "viewDefinitions": return { ...take(d, ["name", "kind", "sourceTableId", "maturity", "updatedAt"]), columnCount: lengthOf(d.columns) };
    case "sequences": return take(d, ["name", "physicalName", "conventionRef", "maturity", "updatedAt"]);
    // hasDesign は region に gadget を 1 つでも割り当てたか (pageLayoutStore・handlers/pageLayout と同じ判定)
    case "pageLayouts": return { ...take(d, ["name", "maturity", "updatedAt"]), regionCount: lengthOf(d.regions), assignmentCount: keyCount(d.assignments), hasProcessFlow: !!d.processFlowId, hasDesign: keyCount(d.assignments) > 0 };
    default: return null;
  }
}

/** ファイルから作る欄だけ (ファイルに更新日時が無ければ、更新日時は入れない = 一覧の値のまま) */
function derivedOf(listKey: string, d: Rec): Rec | null {
  const s = summaryOfData(listKey, d);
  if (!s) return null;
  const want: Rec = {};
  for (const f of DERIVED_SUMMARY_FIELDS[listKey] ?? []) if (f in s) want[f] = s[f];
  if (want.updatedAt === undefined) delete want.updatedAt;
  return want;
}

// ── ファイルごとの要約の写し ──────────────────────────────────────────────────

interface Cached { key: string; want: Rec }
const cache = new Map<string, Cached>();
const dirty = new Set<string>();
const lastFullCheck = new Map<string, number>();
const backgroundRuns = new Map<string, Promise<void>>();
export const STAT_EVERY_TIME_MAX = 300;
export const SYNC_LOAD_MAX = 200;
export const REVALIDATE_MS = 5000;
const IO_CONCURRENCY = 32;

/** ファイルの監視が、このワークスペースで動いているか (wsBridge が登録する。無ければ動いていない) */
let watchProbe: (root: string) => boolean = () => false;
export function setWatchProbe(p: (root: string) => boolean): void { watchProbe = p; }

/** 変わった (かもしれない) 設計のファイル。次に使うときに読み直す (Harmony の書き込み・ファイルの監視の知らせ) */
export function markDesignFilesChanged(absPaths: string[]): void { for (const p of absPaths) dirty.add(path.resolve(p)); }

/**
 * 設計のフォルダの更新時刻 (ファイルを足す・消す・置き換えると変わる。git の取り込みは、ファイルを置き換えるので変わる)。
 * Harmony が書いたあとの値を覚え、監視が動いていないときに「外でフォルダが変わったか」を、全部のファイルを調べずに見分ける
 */
const knownDirMtime = new Map<string, number>();
async function dirMtime(dir: string): Promise<number | null> {
  try { return (await fs.stat(dir)).mtimeMs; } catch { return null; }
}
/** Harmony が設計のファイルを書いた (書き込みの共通の所が、置き換えのあとに呼ぶ)。フォルダの更新時刻は、自分の書き込みのものとして覚える */
export async function noteOwnWrite(file: string): Promise<void> {
  const abs = path.resolve(file);
  dirty.add(abs);
  const dir = path.dirname(abs);
  const prevKnown = knownDirMtime.get(dir);
  // 前に覚えていないフォルダは、全部の確かめのときに覚える (ここで覚えると、その前の外の変化を見逃す)
  if (prevKnown === undefined) return;
  const m = await dirMtime(dir);
  if (m !== null) knownDirMtime.set(dir, m);
}

async function pool<T>(items: T[], run: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(IO_CONCURRENCY, items.length) }, async () => { while (i < items.length) await run(items[i++]); }));
}

async function statKey(file: string): Promise<string | null> {
  try { const st = await fs.stat(file); return `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { return null; }
}

interface Target { listKey: string; id: string; file: string }

async function loadOne(t: Target): Promise<void> {
  dirty.delete(t.file); // 読んでいる間に書かれたら、また印が付く
  const key = await statKey(t.file);
  let data: unknown = null;
  if (key) { try { data = JSON.parse(await fs.readFile(t.file, "utf-8")); } catch { data = null; } }
  const want = isRecord(data) ? derivedOf(t.listKey, data) : null;
  if (key && want) cache.set(t.file, { key, want });
  else cache.delete(t.file);
}

async function revalidate(targets: Target[]): Promise<void> {
  await pool(targets, async (t) => {
    const hit = cache.get(t.file);
    if (hit && !dirty.has(t.file) && hit.key === (await statKey(t.file))) return;
    await loadOne(t);
  });
}

function inBackground(key: string, run: () => Promise<void>): void {
  if (backgroundRuns.has(key)) return;
  const p = run().catch(() => undefined).finally(() => backgroundRuns.delete(key));
  backgroundRuns.set(key, p);
}

/** 試験用: 裏の読み込み・確かめが終わるまで待つ */
export async function settleFileSummariesForTest(): Promise<void> { await Promise.all([...backgroundRuns.values()]); }
/** 試験用: サーバを起動し直したとき (覚えた要約が消える) の代わり */
export function clearFileSummariesForTest(): void { cache.clear(); dirty.clear(); lastFullCheck.clear(); knownDirMtime.clear(); }

/**
 * 一覧の項目ごとの、設計のファイルから作る欄 (一覧の種類 → id → 欄)。まだ読めていない項目は入らない。
 * purpose: "read" = 一覧の読み出し (監視が動いていなければ全部の状態を確かめる) / "write" = harmony.json の書き込み (全部の状態は確かめない)
 */
export async function fileSummaries(root: string, dataRoot: string, entities: Rec, purpose: "read" | "write"): Promise<Map<string, Map<string, Rec>>> {
  const targets: Target[] = [];
  for (const [listKey, dirs] of Object.entries(REGISTRY_DIRS)) {
    const list = Array.isArray(entities[listKey]) ? (entities[listKey] as unknown[]) : [];
    if (!list.length) continue;
    // フォルダの中身は 1 回の readdir で取る (項目ごとに有無を尋ねない)
    const present = new Map<string, string>();
    for (const dir of [...dirs].reverse()) {
      const abs = path.join(dataRoot, dir);
      for (const n of await fs.readdir(abs).catch(() => [] as string[])) if (n.endsWith(".json")) present.set(n.slice(0, -5), path.resolve(abs, n));
    }
    for (const e of list) {
      if (!isRecord(e) || typeof e.id !== "string") continue;
      const file = present.get(e.id);
      if (file) targets.push({ listKey, id: e.id, file });
    }
  }
  const now = Date.now();
  const bgKey = path.resolve(dataRoot);
  // 監視が動いていない一覧の読み出し: 設計のフォルダが外で変わった (ファイルの置き換え・足す・消す) か、前の全部の確かめから REVALIDATE_MS たったら、全部を確かめる
  let unwatchedRead = false;
  let dirs: Array<[string, number | null]> = [];
  if (purpose === "read" && targets.length > STAT_EVERY_TIME_MAX && !watchProbe(root)) {
    dirs = await Promise.all([...new Set(Object.values(REGISTRY_DIRS).flat())].map(async (d) => { const abs = path.resolve(dataRoot, d); return [abs, await dirMtime(abs)] as [string, number | null]; }));
    const dirsChanged = dirs.some(([abs, m]) => knownDirMtime.get(abs) !== m);
    unwatchedRead = dirsChanged || now - (lastFullCheck.get(bgKey) ?? 0) >= REVALIDATE_MS;
  }
  if (targets.length <= STAT_EVERY_TIME_MAX || unwatchedRead) {
    const missing = targets.filter((t) => !cache.has(t.file));
    if (missing.length > SYNC_LOAD_MAX && targets.length > STAT_EVERY_TIME_MAX) {
      // 起動の直後: 覚えている分だけ確かめ、残りは裏で読む
      await revalidate(targets.filter((t) => cache.has(t.file)));
      inBackground(bgKey, () => revalidate(targets));
    } else {
      await revalidate(targets);
    }
    lastFullCheck.set(bgKey, now);
    for (const [abs, m] of dirs) if (m !== null) knownDirMtime.set(abs, m);
  } else {
    await pool(targets.filter((t) => dirty.has(t.file)), loadOne);
    const missing = targets.filter((t) => !cache.has(t.file));
    if (missing.length <= SYNC_LOAD_MAX) await pool(missing, loadOne);
    if (missing.length > SYNC_LOAD_MAX || now - (lastFullCheck.get(bgKey) ?? 0) >= REVALIDATE_MS) {
      lastFullCheck.set(bgKey, now);
      inBackground(bgKey, () => revalidate(targets));
    }
  }
  const out = new Map<string, Map<string, Rec>>();
  for (const t of targets) {
    const hit = cache.get(t.file);
    if (!hit) continue;
    let byId = out.get(t.listKey);
    if (!byId) { byId = new Map(); out.set(t.listKey, byId); }
    byId.set(t.id, hit.want);
  }
  return out;
}

/**
 * entities の一覧の項目の、ファイルから作る欄を、ファイルの値にした写し (変わる所が無ければ、渡したものをそのまま返す)。
 * ファイルが無い・まだ読めていない項目は、渡された値のまま。ファイルに無い欄 (処理フローの screenId を外した など) は消す
 */
export function applyFileSummaries(entities: Rec, summaries: Map<string, Map<string, Rec>>): Rec {
  let out: Rec | null = null;
  for (const [listKey, byId] of summaries) {
    const list = Array.isArray(entities[listKey]) ? (entities[listKey] as unknown[]) : [];
    let next: unknown[] | null = null;
    list.forEach((e, i) => {
      if (!isRecord(e) || typeof e.id !== "string") return;
      const want = byId.get(e.id);
      if (!want) return;
      let copy: Rec | null = null;
      for (const f of DERIVED_SUMMARY_FIELDS[listKey] ?? []) {
        if (f === "updatedAt" && !("updatedAt" in want)) continue;
        const v = want[f];
        if (JSON.stringify(e[f]) === JSON.stringify(v)) continue;
        copy ??= { ...e };
        if (v === undefined) delete copy[f]; else copy[f] = v;
      }
      if (!copy) return;
      next ??= [...list];
      next[i] = copy;
    });
    if (next) { out ??= { ...entities }; out[listKey] = next; }
  }
  return out ?? entities;
}
