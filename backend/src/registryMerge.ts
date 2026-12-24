/**
 * 一覧 (harmony.json の entities.<種類>) に載っていないファイルを、一覧に足した project を返す (書き込まない)。
 *
 * 原本はファイルで、一覧は並び順・画面フローの内容・一覧表示用の要約を持つ。ファイルを手で置いた・AI が作った
 * などで一覧に載っていない設計が、設計書・検査・一覧画面から黙って落ちないように、読み出すときに足す。
 * 足した分は、利用者が次に保存したとき (project の保存) に一覧へ書かれる。読み込みでは原本を書き換えない。
 */
import { listExistingEntityIds, readEntityReadOnly, readProject, readScreenEntity, resolveDataRoot } from "./projectStorage.js";
import { applyFileSummaries, fileSummaries, summaryOfData } from "./registrySummaries.js";
import { isEntityListsSplit } from "@harmony/shared";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

export interface UnregisteredEntity { kind: "screen" | "table" | "processFlow" | "view" | "viewDefinition" | "sequence" | "pageLayout"; id: string }

/** 一覧の項目が、設計のファイルの要約だけで作れる種類 */
const SUMMARY_KINDS = [["view", "views"], ["viewDefinition", "viewDefinitions"], ["sequence", "sequences"], ["pageLayout", "pageLayouts"]] as const;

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

  // ビュー・ビュー定義・シーケンス・ページレイアウト (足したものがある種類だけ、一覧を差し替える)
  const others: Record<string, Entry[]> = {};
  for (const [kind, key] of SUMMARY_KINDS) {
    const list = [...entryList(entities, key)];
    const ids = new Set(list.map((e) => e.id));
    for (const id of (await listExistingEntityIds(kind, root).catch(() => [] as string[])).sort()) {
      if (ids.has(id)) continue;
      const d = await readEntityReadOnly(kind, id, root).catch(() => null);
      if (!isRecord(d) || typeof d.id !== "string") continue;
      const summary = Object.fromEntries(Object.entries(summaryOfData(key, d) ?? {}).filter(([, v]) => v !== undefined));
      list.push({ id: d.id, no: nextNo(list), ...summary, name: str(d.name) ?? d.id });
      unregistered.push({ kind, id: d.id });
      others[key] = list;
    }
  }

  if (unregistered.length === 0) return { project, unregistered };
  return { project: { ...project, entities: { ...entities, screens, tables, processFlows: flows, ...others } }, unregistered };
}

/** readProject + 一覧に載っていない設計を足し、一覧の要約のうちファイルから作る欄をファイルの値にしたもの (書き込まない) */
export async function readProjectWithUnregistered(root: string): Promise<{ project: unknown; unregistered: UnregisteredEntity[] }> {
  const project = await readProject(root);
  // 一覧を持たない形 (#1829): 一覧そのものが設計のファイルから作られ、要約もファイルの値 (足すもの・重ねるものが無い)
  if (isEntityListsSplit(project)) return { project, unregistered: [] };
  const merged = await mergeUnregisteredEntities(project, root);
  return { ...merged, project: await overlayFileSummaries(merged.project, root) };
}

/**
 * 一覧の項目の、設計のファイルから作る欄 (更新日時・数など) を、ファイルの値にした写し (書き込まない。#1803)。
 * 外の道具がファイルを直した・git で取り込んだ、などで harmony.json の要約が古いままでも、一覧の画面と AI には古い値を出さない。
 * ファイルの監視が動いていないときは、答える前に全部のファイルの状態を確かめる (registrySummaries.ts)。harmony.json は、このためだけには書き換えない
 */
export async function overlayFileSummaries(project: unknown, root: string): Promise<unknown> {
  if (!isRecord(project) || !isRecord(project.entities)) return project;
  // 一覧を持たない形 (#1829): 一覧の要約は、もう設計のファイルの値
  if (isEntityListsSplit(project)) return project;
  const dataRoot = await resolveDataRoot(root).catch(() => null);
  if (!dataRoot) return project;
  const summaries = await fileSummaries(root, dataRoot, project.entities, "read").catch(() => null);
  if (!summaries) return project;
  const entities = applyFileSummaries(project.entities, summaries);
  return entities === project.entities ? project : { ...project, entities };
}
