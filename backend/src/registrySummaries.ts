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
import { ENTITY_LIST_DEFS, entryOfDoc, orderOfDoc, summaryOfData, type EntityFileEntry, type EntityListDef } from "@harmony/shared";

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

// 要約の作り方は shared の 1 か所 (scripts/lib/load-workspace.mjs と同じ。#1829)
export { layoutHasContent, countProcessFlowNotes, summaryOfData } from "@harmony/shared";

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
/** ファイルの監視が、このワークスペースで動いているか (規約の読み出しの写しも使う。#1830) */
export function isWatchedWorkspace(root: string): boolean { return watchProbe(root); }

/** 設計のファイルが変わった (かもしれない) ときに知らせる先 (規約の読み出しの写しが、自分の写しを捨てる。#1830) */
const changeListeners: Array<(absPath: string) => void> = [];
export function onDesignFileChanged(f: (absPath: string) => void): void { changeListeners.push(f); }
const tellChanged = (abs: string): void => { for (const f of changeListeners) f(abs); };

/** 変わった (かもしれない) 設計のファイル。次に使うときに読み直す (Harmony の書き込み・ファイルの監視の知らせ) */
export function markDesignFilesChanged(absPaths: string[]): void { for (const p of absPaths) { dirty.add(path.resolve(p)); entryDirty.add(path.resolve(p)); tellChanged(path.resolve(p)); } }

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
  entryDirty.add(abs);
  tellChanged(abs);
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
export function clearFileSummariesForTest(): void { cache.clear(); dirty.clear(); lastFullCheck.clear(); knownDirMtime.clear(); entryCache.clear(); entryDirty.clear(); entrySnapshots.clear(); }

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

// ── 一覧を持たない形 (#1829): 設計のファイルから一覧の項目を作る ─────────────────────────

interface EntryCached { key: string; fe: Omit<EntityFileEntry, "file"> & { mtime?: string } }
const entryCache = new Map<string, EntryCached>();
const entryDirty = new Set<string>();
/** データフォルダ → 前に全部を確かめたときの結果 (監視が動いていて、フォルダも変わらず、書き込みの知らせも無いあいだは使い回す) */
const entrySnapshots = new Map<string, { at: number; dirs: string; result: Record<string, EntityFileEntry[]> }>();

/** 設計の id としてファイル名から取れる名前か (隠しファイル・.design.json・ほかの拡張子は設計ではない) */
function entityIdOfFileName(name: string): string | null {
  if (!name.endsWith(".json") || name.startsWith(".") || name.endsWith(".design.json")) return null;
  return name.slice(0, -5);
}

async function loadEntry(def: EntityListDef, id: string, abs: string): Promise<EntryCached["fe"] | null> {
  entryDirty.delete(abs);
  const key = await statKey(abs);
  if (!key) { entryCache.delete(abs); return null; }
  let fe: EntryCached["fe"];
  try {
    const st = await fs.stat(abs);
    const data: unknown = JSON.parse(await fs.readFile(abs, "utf-8"));
    if (!isRecord(data)) fe = { id, error: "オブジェクトではありません", mtime: new Date(st.mtimeMs).toISOString() };
    else fe = { id, entry: entryOfDoc(def, id, data), order: orderOfDoc(def, data) };
  } catch (e) {
    let mtime: string | undefined;
    try { mtime = new Date((await fs.stat(abs)).mtimeMs).toISOString(); } catch { /* 消えた */ }
    fe = { id, error: e instanceof SyntaxError ? "JSON として読めません" : (e instanceof Error ? e.message : String(e)), mtime };
  }
  entryCache.set(abs, { key, fe });
  return fe;
}

/**
 * 7 種類それぞれの、設計のファイルから作った一覧の項目 (並べる前)。読めないファイルも error 付きで入る。
 * ファイルごとに (更新時刻・大きさ・inode) で覚え、変わったものだけを読み直す。
 * ファイルの監視が動いていて、設計のフォルダの更新時刻が変わらず、書き込み・監視の知らせも無ければ、REVALIDATE_MS のあいだ前の結果を使う
 */
export async function entityFileEntries(root: string, dataRoot: string): Promise<Record<string, EntityFileEntry[]>> {
  const bgKey = path.resolve(dataRoot);
  const dirAbs = [...new Set(ENTITY_LIST_DEFS.flatMap((d) => d.dirs))].map((d) => path.resolve(dataRoot, d));
  const dirsSig = (await Promise.all(dirAbs.map(async (d) => `${d}:${await dirMtime(d)}`))).join("|");
  const snap = entrySnapshots.get(bgKey);
  const now = Date.now();
  const anyDirty = [...entryDirty].some((p) => p.startsWith(bgKey + path.sep));
  // 前の結果を使う: フォルダが変わらず (足す・消す・置き換えが無い)、Harmony の書き込み・監視の知らせも無く、前の全部の確かめから REVALIDATE_MS 以内で、
  // 監視が動いているか、設計が多い (STAT_EVERY_TIME_MAX 件を越える) とき。その場で書き換えるエディタの変更は、最長 REVALIDATE_MS 遅れて拾う (一覧の要約の写しと同じ決まり)
  const big = snap ? Object.values(snap.result).reduce((n, v) => n + v.length, 0) > STAT_EVERY_TIME_MAX : false;
  if (snap && snap.dirs === dirsSig && !anyDirty && (watchProbe(root) || big) && now - snap.at < REVALIDATE_MS) return snap.result;
  const result: Record<string, EntityFileEntry[]> = {};
  for (const def of ENTITY_LIST_DEFS) {
    // 前にあるフォルダを優先 (処理フローは process-flows/ が actions/ より先)
    const seen = new Map<string, { abs: string; rel: string }>();
    for (const dir of def.dirs) {
      const abs = path.resolve(dataRoot, dir);
      for (const n of (await fs.readdir(abs).catch(() => [] as string[])).sort()) {
        const id = entityIdOfFileName(n);
        if (id === null || seen.has(id)) continue;
        seen.set(id, { abs: path.join(abs, n), rel: `${dir}/${n}` });
      }
    }
    const items = [...seen.entries()];
    const out: EntityFileEntry[] = new Array(items.length);
    let i = 0;
    await Promise.all(Array.from({ length: Math.min(IO_CONCURRENCY, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        const [id, f] = items[k];
        const hit = entryCache.get(f.abs);
        let fe = hit && !entryDirty.has(f.abs) && hit.key === (await statKey(f.abs)) ? hit.fe : await loadEntry(def, id, f.abs);
        if (!fe) fe = { id, error: "読めません" };
        const { mtime, ...rest } = fe;
        out[k] = { ...rest, file: f.rel, ...(rest.error && mtime ? { entry: undefined } : {}) };
        if (rest.error && mtime) (out[k] as EntityFileEntry & { mtime?: string }).mtime = mtime;
      }
    }));
    result[def.listKey] = out.filter(Boolean);
  }
  entrySnapshots.set(bgKey, { at: now, dirs: dirsSig, result });
  return result;
}
