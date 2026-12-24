/**
 * 一覧 (harmony.json の entities.<種類>) に載っていないファイルを、一覧に足した project を返す (書き込まない)。
 *
 * 原本はファイルで、一覧は並び順・画面フローの内容・一覧表示用の要約を持つ。ファイルを手で置いた・AI が作った
 * などで一覧に載っていない設計が、設計書・検査・一覧画面から黙って落ちないように、読み出すときに足す。
 * 足した分は、利用者が次に保存したとき (project の保存) に一覧へ書かれる。読み込みでは原本を書き換えない。
 */
import { layoutHasContent, listExistingEntityIds, readEntityReadOnly, readProject, readScreenEntity, resolveDataRoot } from "./projectStorage.js";
import { DERIVED_SUMMARY_FIELDS, REGISTRY_DIRS, entityFile, readJSON } from "./storageCore.js";
import { registrySummaryOf } from "./fileVersions.js";
import { memoizeBySignature } from "./dataSignature.js";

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

/** 一覧の種類ごと・id ごとの、設計のファイルから作る要約 (ファイルが変わるまで使い回す) */
const fileSummaries: (root: string) => Promise<FileSummaries> = memoizeBySignature(async (root) => {
  const out: FileSummaries = new Map();
  const project = await readProject(root);
  const entities = isRecord(project) && isRecord(project.entities) ? project.entities : {};
  const dataRoot = await resolveDataRoot(root);
  for (const [key, dirs] of Object.entries(REGISTRY_DIRS)) {
    const fields = DERIVED_SUMMARY_FIELDS[key] ?? [];
    const byId = new Map<string, Record<string, unknown>>();
    for (const e of entryList(entities, key)) {
      if (typeof e.id !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(e.id) || e.id.includes("..")) continue;
      const file = await entityFile(dataRoot, dirs, e.id);
      const data = file ? await readJSON<unknown>(file) : null;
      if (!isRecord(data)) continue;
      let summary: Record<string, unknown> | null;
      if (key === "screens") {
        summary = { updatedAt: str(data.updatedAt), ...(isRecord(data.layout) ? { hasDesign: layoutHasContent(data.layout) } : {}) };
      } else {
        summary = registrySummaryOf(key, data);
      }
      if (!summary) continue;
      const want: Record<string, unknown> = {};
      for (const f of fields) if (f in summary) want[f] = summary[f];
      // 更新日時が無いファイルは、一覧の値のまま (ファイルに無いものを消さない)
      if (want.updatedAt === undefined) delete want.updatedAt;
      byId.set(e.id, want);
    }
    out.set(key, byId);
  }
  return out;
});

/**
 * 一覧の項目の、設計のファイルから作る欄 (更新日時・数など) を、ファイルの値にした写し (書き込まない。#1803)。
 * 外の道具がファイルを直した・git で取り込んだ、などで harmony.json の要約が古いままでも、一覧の画面と AI には古い値を出さない。
 * harmony.json は、このためだけには書き換えない (画面がこの写しを保存に送っても、ファイルを書いていない項目の要約は前の値のまま。storageCore の alignRegistrySummaries)
 */
export async function overlayFileSummaries(project: unknown, root: string): Promise<unknown> {
  if (!isRecord(project) || !isRecord(project.entities)) return project;
  const all = await fileSummaries(root).catch(() => null);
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
