/**
 * 一覧 (harmony.json の entities.<種類>) に載っていないファイルを、一覧に足した project を返す (書き込まない)。
 *
 * 原本はファイルで、一覧は並び順・画面フローの内容・一覧表示用の要約を持つ。ファイルを手で置いた・AI が作った
 * などで一覧に載っていない設計が、設計書・検査・一覧画面から黙って落ちないように、読み出すときに足す。
 * 足した分は、利用者が次に保存したとき (project の保存) に一覧へ書かれる。読み込みでは原本を書き換えない。
 */
import { layoutHasContent, listExistingEntityIds, readEntityReadOnly, readProject, readScreenEntity, resolveDataRoot } from "./projectStorage.js";
import { DERIVED_SUMMARY_FIELDS, REGISTRY_DIRS, onFileWritten, readJSON } from "./storageCore.js";
import { registrySummaryOf } from "./fileVersions.js";
import fs from "node:fs/promises";
import path from "node:path";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

export interface UnregisteredEntity { kind: "screen" | "table" | "processFlow"; id: string }

type Entry = Record<string, unknown>;

/** 次の並び番号 (登録済みの最大 + 1。欠番・飛び番があっても衝突しない) */
const nextNo = (list: Entry[]): number => list.reduce((m, e) => Math.max(m, typeof e.no === "number" ? e.no : 0), list.length) + 1;

function entryList(entities: Record<string, unknown>, key: string): Entry[] {
  const v = entities[key];
  return Array.isArray(v) ? (v as Entry[]) : [];
}

export async function mergeUnregisteredEntities(project: unknown, root: string): Promise<{ project: unknown; unregistered: UnregisteredEntity[] }> {
  if (!isRecord(project)) return { project, unregistered: [] };
  const entities: Record<string, unknown> = isRecord(project.entities) ? { ...project.entities } : {};
  const unregistered: UnregisteredEntity[] = [];

  // 画面
  const screens = [...entryList(entities, "screens")];
  const screenIds = new Set(screens.map((e) => e.id));
  for (const id of (await listExistingEntityIds("screen", root).catch(() => [] as string[])).sort()) {
    if (screenIds.has(id)) continue;
    const e = (await readEntityReadOnly("screen", id, root)) ?? await readScreenEntity(id, root).catch(() => null);
    if (!isRecord(e)) continue;
    screens.push({
      id, no: nextNo(screens), name: str(e.name) ?? id,
      ...(str(e.kind) ? { kind: e.kind } : {}), ...(str(e.purpose) ? { purpose: e.purpose } : {}), ...(str(e.path) ? { path: e.path } : {}),
      ...(str(e.groupId) ? { groupId: e.groupId } : {}), ...(str(e.maturity) ? { maturity: e.maturity } : {}), ...(str(e.updatedAt) ? { updatedAt: e.updatedAt } : {}),
    });
    unregistered.push({ kind: "screen", id });
  }

  // テーブル (ファイルの一覧は ls だけで取り、載っていないものだけを読む。読み込みのたびに全件を読まない)
  const tables = [...entryList(entities, "tables")];
  const tableIds = new Set(tables.map((e) => e.id));
  for (const id of (await listExistingEntityIds("table", root).catch(() => [] as string[])).sort()) {
    if (tableIds.has(id)) continue;
    const t = await readEntityReadOnly("table", id, root);
    if (!isRecord(t) || typeof t.id !== "string") continue;
    tables.push({
      id: t.id, no: nextNo(tables), name: str(t.name) ?? t.id, ...(str(t.physicalName) ? { physicalName: t.physicalName } : {}),
      ...(str(t.category) ? { category: t.category } : {}), columnCount: Array.isArray(t.columns) ? t.columns.length : 0,
      ...(str(t.maturity) ? { maturity: t.maturity } : {}), ...(str(t.updatedAt) ? { updatedAt: t.updatedAt } : {}),
    });
    unregistered.push({ kind: "table", id: t.id });
  }

  // 処理フロー
  const flows = [...entryList(entities, "processFlows")];
  const flowIds = new Set(flows.map((e) => e.id));
  for (const id of (await listExistingEntityIds("processFlow", root).catch(() => [] as string[])).sort()) {
    if (flowIds.has(id)) continue;
    const f = await readEntityReadOnly("processFlow", id, root);
    const meta = isRecord(f) && isRecord(f.meta) ? f.meta : null;
    if (!meta || typeof meta.id !== "string") continue;
    flows.push({
      id: meta.id, no: nextNo(flows), name: str(meta.name) ?? meta.id, ...(str(meta.flowType) ? { flowType: meta.flowType } : {}),
      actionCount: Array.isArray((f as Record<string, unknown>).actions) ? ((f as Record<string, unknown>).actions as unknown[]).length : 0,
      ...(str(meta.maturity) ? { maturity: meta.maturity } : {}), ...(str(meta.updatedAt) ? { updatedAt: meta.updatedAt } : {}),
    });
    unregistered.push({ kind: "processFlow", id: meta.id });
  }

  if (unregistered.length === 0) return { project, unregistered };
  return { project: { ...project, entities: { ...entities, screens, tables, processFlows: flows } }, unregistered };
}

/** readProject + 一覧に載っていない設計を足し、一覧の要約のうちファイルから作る欄をファイルの値にしたもの (書き込まない) */
export async function readProjectWithUnregistered(root: string): Promise<{ project: unknown; unregistered: UnregisteredEntity[] }> {
  const merged = await mergeUnregisteredEntities(await readProject(root), root);
  return { ...merged, project: await overlayFileSummaries(merged.project, root) };
}

type FileSummaries = Map<string, Map<string, Record<string, unknown>>>;

// ── 設計のファイルの要約の写し (ファイルごと) ────────────────────────────────────
// 一覧を読み出すたびに全部の設計のファイルを読み直すと、大きなワークスペース (約 3,000 件) で 1 秒を越える。
// ファイルごとに (更新時刻・大きさ・inode) と要約を覚え、変わったものだけを読み直す (#1803)。
// - Harmony が書いたファイル (onFileWritten)・ファイルの監視が知らせたファイル (markDesignFilesChanged) は、次の読み出しで読み直す
// - 設計が少ないワークスペース (STAT_EVERY_READ_MAX 件まで) は、読み出しのたびに全部の状態を確かめる (数 ms)
// - 多いワークスペースは、全部の状態の確かめを REVALIDATE_MS ごとに裏で行う (外の道具の書き込みは、監視か、この確かめで拾う)
// - 写しがまだ無いファイルが多いとき (起動の直後) は、裏で読み、読み終えるまでは一覧 (harmony.json) の値を出す

interface CachedSummary { key: string; want: Record<string, unknown> }
const summaryCache = new Map<string, CachedSummary>();
const dirtyFiles = new Set<string>();
const lastFullCheck = new Map<string, number>();
const backgroundRuns = new Map<string, Promise<void>>();
export const STAT_EVERY_READ_MAX = 300;
export const SYNC_LOAD_MAX = 200;
export const REVALIDATE_MS = 5000;
const IO_CONCURRENCY = 32;
onFileWritten((f) => dirtyFiles.add(f));

/** ファイルの監視などが知らせた、変わった (かもしれない) 設計のファイル。次の一覧の読み出しで読み直す */
export function markDesignFilesChanged(absPaths: string[]): void { for (const p of absPaths) dirtyFiles.add(path.resolve(p)); }

async function pool<T>(items: T[], run: (x: T) => Promise<void>): Promise<void> {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(IO_CONCURRENCY, items.length) }, async () => { while (i < items.length) await run(items[i++]); }));
}

async function statKey(file: string): Promise<string | null> {
  try { const st = await fs.stat(file); return `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { return null; }
}

function summaryFromData(key: string, data: Record<string, unknown>): Record<string, unknown> | null {
  const summary = key === "screens"
    ? { updatedAt: str(data.updatedAt), ...(isRecord(data.layout) ? { hasDesign: layoutHasContent(data.layout) } : {}) }
    : registrySummaryOf(key, data);
  if (!summary) return null;
  const want: Record<string, unknown> = {};
  for (const f of DERIVED_SUMMARY_FIELDS[key] ?? []) if (f in summary) want[f] = summary[f];
  // 更新日時が無いファイルは、一覧の値のまま (ファイルに無いものを消さない)
  if (want.updatedAt === undefined) delete want.updatedAt;
  return want;
}

/** 1 件を読み直して写しに入れる (読めなければ写しから外す) */
async function loadOne(listKey: string, file: string): Promise<void> {
  dirtyFiles.delete(file); // 読んでいる間に書かれたら、また印が付く
  const key = await statKey(file);
  const data = key ? await readJSON<unknown>(file) : null;
  const want = isRecord(data) ? summaryFromData(listKey, data) : null;
  if (key && want) summaryCache.set(file, { key, want });
  else summaryCache.delete(file);
}

/** 全部の状態を確かめ、変わったものを読み直す */
async function revalidate(targets: Array<{ listKey: string; file: string }>): Promise<void> {
  await pool(targets, async (t) => {
    const hit = summaryCache.get(t.file);
    if (hit && hit.key === (await statKey(t.file))) return;
    await loadOne(t.listKey, t.file);
  });
}

function inBackground(dataRoot: string, run: () => Promise<void>): void {
  if (backgroundRuns.has(dataRoot)) return;
  const p = run().catch(() => undefined).finally(() => backgroundRuns.delete(dataRoot));
  backgroundRuns.set(dataRoot, p);
}

/** 試験用: サーバを起動し直したとき (覚えた要約が消える) の代わり */
export function _clearFileSummaryCacheForTest(): void { summaryCache.clear(); dirtyFiles.clear(); lastFullCheck.clear(); }

/** 試験用: 裏の読み込み・確かめが終わるまで待つ */
export async function settleFileSummariesForTest(): Promise<void> { await Promise.all([...backgroundRuns.values()]); }

/** 一覧の種類ごと・id ごとの、設計のファイルから作る要約 */
async function fileSummaries(project: unknown, root: string): Promise<FileSummaries> {
  const entities = isRecord(project) && isRecord(project.entities) ? project.entities : {};
  const dataRoot = await resolveDataRoot(root);
  const targets: Array<{ listKey: string; id: string; file: string }> = [];
  for (const [key, dirs] of Object.entries(REGISTRY_DIRS)) {
    const list = entryList(entities, key);
    if (!list.length) continue;
    // フォルダの中身は 1 回の readdir で取る (項目ごとに有無を尋ねない)
    const present = new Map<string, string>();
    for (const dir of [...dirs].reverse()) {
      const abs = path.join(dataRoot, dir);
      for (const n of await fs.readdir(abs).catch(() => [] as string[])) if (n.endsWith(".json")) present.set(n.slice(0, -5), path.resolve(abs, n));
    }
    for (const e of list) {
      if (typeof e.id !== "string") continue;
      const file = present.get(e.id);
      if (file) targets.push({ listKey: key, id: e.id, file });
    }
  }
  const now = Date.now();
  if (targets.length <= STAT_EVERY_READ_MAX) {
    await revalidate(targets);
  } else {
    const missing = targets.filter((t) => !summaryCache.has(t.file));
    const dirty = targets.filter((t) => dirtyFiles.has(t.file) && summaryCache.has(t.file));
    await pool(dirty, (t) => loadOne(t.listKey, t.file));
    if (missing.length <= SYNC_LOAD_MAX) await pool(missing, (t) => loadOne(t.listKey, t.file));
    if (missing.length > SYNC_LOAD_MAX || now - (lastFullCheck.get(dataRoot) ?? 0) >= REVALIDATE_MS) {
      lastFullCheck.set(dataRoot, now);
      inBackground(dataRoot, () => revalidate(targets));
    }
  }
  const out: FileSummaries = new Map();
  for (const t of targets) {
    const hit = summaryCache.get(t.file);
    if (!hit) continue;
    let byId = out.get(t.listKey);
    if (!byId) { byId = new Map(); out.set(t.listKey, byId); }
    byId.set(t.id, hit.want);
  }
  return out;
}

/**
 * 一覧の項目の、設計のファイルから作る欄 (更新日時・数など) を、ファイルの値にした写し (書き込まない。#1803)。
 * 外の道具がファイルを直した・git で取り込んだ、などで harmony.json の要約が古いままでも、一覧の画面と AI には古い値を出さない。
 * harmony.json は、このためだけには書き換えない (画面がこの写しを保存に送っても、ファイルを書いていない項目の要約は前の値のまま。storageCore の alignRegistrySummaries)
 */
export async function overlayFileSummaries(project: unknown, root: string): Promise<unknown> {
  if (!isRecord(project) || !isRecord(project.entities)) return project;
  const all = await fileSummaries(project, root).catch(() => null);
  if (!all) return project;
  let entities: Record<string, unknown> | null = null;
  for (const [key, byId] of all) {
    const list = entryList(project.entities, key);
    let next: Entry[] | null = null;
    list.forEach((e, i) => {
      const want = typeof e.id === "string" ? byId.get(e.id) : undefined;
      if (!want) return;
      const copy: Entry = { ...e };
      let diff = false;
      for (const f of DERIVED_SUMMARY_FIELDS[key] ?? []) {
        if (f === "updatedAt" && want.updatedAt === undefined) continue;
        const v = want[f];
        if (JSON.stringify(copy[f]) === JSON.stringify(v)) continue;
        diff = true;
        if (v === undefined) delete copy[f]; else copy[f] = v;
      }
      if (!diff) return;
      next ??= [...list];
      next[i] = copy;
    });
    if (next) { entities ??= { ...project.entities }; entities[key] = next; }
  }
  return entities ? { ...project, entities } : project;
}
