/**
 * 設計ファイルの「上書きされる前の版」 (fileBackup が残したもの) を、設計の種類と id で引く。
 * 画面からは、編集セッション (下書き) として復元する。AI (MCP) からは、編集中でなければ直接書き戻す。
 * 仕様: docs/spec/file-backup.md
 */
import fs from "node:fs/promises";
import path from "node:path";
import { hasPendingSummary, withProjectLock } from "./storageCore.js";
import {
  actionsDir, readEntityReadOnly, readProject, resolveDataRoot, writeProject, writeBusinessFlow, writePageLayout, writeProcessFlow, writeReport, writeSequence, writeTable, writeView, writeViewDefinition,
} from "./projectStorage.js";
import { listBackupVersions, readBackupVersion, versionIdToIso, type BackupVersion } from "./fileBackup.js";
import { assertSafeName } from "./security/idValidator.js";

/** 版を引ける設計の種類 (編集セッションの resourceType) と、そのファイルの置き場所 (データフォルダからの相対) */
const DIRS: Record<string, string> = {
  "table": "tables",
  "process-flow": "process-flows",
  "view": "views",
  "view-definition": "view-definitions",
  "sequence": "sequences",
  "business-flow": "business-flows",
  "report": "reports",
  "page-layout": "page-layouts",
};
export const VERSIONED_RESOURCE_TYPES = Object.keys(DIRS);

/** 設計の種類 + id から、ワークスペースからの相対パス (例: `harmony/tables/orders.json`) */
export async function versionedRelPath(root: string, resourceType: string, resourceId: string): Promise<string> {
  const dir = DIRS[resourceType];
  if (!dir) throw new Error(`この種類 (${resourceType}) は、保存前の版に対応していません (対応: ${VERSIONED_RESOURCE_TYPES.join(" / ")})`);
  assertSafeName(resourceId, "id");
  const dataRoot = await resolveDataRoot(root);
  let file = path.join(dataRoot, dir, `${resourceId}.json`);
  if (resourceType === "process-flow") {
    // 古い配置 (actions/) にしか無い処理フローは、そちらのファイル
    const exists = await fs.access(file).then(() => true, () => false);
    const legacy = path.join(actionsDir(dataRoot), `${resourceId}.json`);
    if (!exists && await fs.access(legacy).then(() => true, () => false)) file = legacy;
  }
  return path.relative(root, file).split(path.sep).join("/");
}

/**
 * 設計 1 件の原本ファイルの場所 (続編 第 9 弾 #179。AI や Git で扱うときに、パスを渡せるように)。
 * 版を引ける種類に加えて、画面 (`screens/<id>.json`) も引ける。ファイルが無ければ exists は false。
 */
const LOCATE_DIRS: Record<string, string> = { ...DIRS, screen: "screens", "screen-item": "screens" };
export async function locateEntityFile(root: string, resourceType: string, resourceId: string): Promise<{ relPath: string; absPath: string; exists: boolean }> {
  if (!(resourceType in DIRS)) {
    const dir = LOCATE_DIRS[resourceType];
    if (!dir) throw new Error(`この種類 (${resourceType}) は、ファイルの場所を引けません`);
    assertSafeName(resourceId, "id");
    const dataRoot = await resolveDataRoot(root);
    const file = path.join(dataRoot, dir, `${resourceId}.json`);
    return { relPath: path.relative(root, file).split(path.sep).join("/"), absPath: file, exists: await fs.access(file).then(() => true, () => false) };
  }
  const relPath = await versionedRelPath(root, resourceType, resourceId);
  const absPath = path.join(root, ...relPath.split("/"));
  return { relPath, absPath, exists: await fs.access(absPath).then(() => true, () => false) };
}

export async function listEntityVersions(root: string, resourceType: string, resourceId: string): Promise<BackupVersion[]> {
  return listBackupVersions(root, await versionedRelPath(root, resourceType, resourceId));
}

/** 版の中身 (JSON として読めること、設計の id が合っていることを確かめて返す) */
export async function readEntityVersion(root: string, resourceType: string, resourceId: string, versionId: string): Promise<unknown> {
  const rel = await versionedRelPath(root, resourceType, resourceId);
  const raw = await readBackupVersion(root, rel, versionId);
  if (raw === null) throw new Error(`版 ${versionId} が見つかりません (古い版は自動で消えます)`);
  let data: unknown;
  try { data = JSON.parse(raw); } catch { throw new Error(`版 ${versionId} は JSON として読めないため、戻せません`); }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(`版 ${versionId} の中身が設計の形ではありません`);
  const d = data as Record<string, unknown>;
  const id = resourceType === "process-flow" ? (d.meta as Record<string, unknown> | undefined)?.id : d.id;
  if (typeof id === "string" && id !== resourceId) throw new Error(`版 ${versionId} の id (${id}) が、戻し先 (${resourceId}) と違います`);
  return data;
}

/** 通常の保存と同じ書き込み (uuid の不変・保存時の整理・一意性の検査を通る)。呼ぶときに引く (読み込み時に storage の関数を束ねない) */
const writerFor = (resourceType: string): ((id: string, data: unknown, root: string) => Promise<unknown>) | undefined => ({
  "table": writeTable,
  "process-flow": writeProcessFlow,
  "view": writeView,
  "view-definition": writeViewDefinition,
  "sequence": writeSequence,
  "business-flow": (id: string, data: unknown, root: string) => writeBusinessFlow(id, data, root),
  "report": (id: string, data: unknown, root: string) => writeReport(id, data, root),
  "page-layout": (id: string, data: unknown, root: string) => writePageLayout(id, data, root),
} as Record<string, (id: string, data: unknown, root: string) => Promise<unknown>>)[resourceType];

/**
 * AI 用: 版を、通常の保存と同じ経路で書き戻す (現在の内容は、書き戻しの前に世代として残る)。
 * uuid は、いまの設計のものを保つ (版が、削除→作り直しの前の別の uuid でも、設計の同一性は変えない)。
 */
export async function restoreEntityVersionToFile(root: string, resourceType: string, resourceId: string, versionId: string): Promise<{ restoredFrom: string }> {
  const data = await readEntityVersion(root, resourceType, resourceId, versionId) as Record<string, unknown>;
  const write = writerFor(resourceType);
  if (!write) throw new Error(`この種類 (${resourceType}) は、保存前の版に対応していません`);
  const next = structuredClone(data);
  delete next.uuid;
  if (resourceType === "process-flow" && next.meta && typeof next.meta === "object") delete (next.meta as Record<string, unknown>).uuid;
  await write(resourceId, next, root);
  await syncRegistryEntry(root, resourceType, resourceId); // 一覧の名前・列数・更新日時を、書き戻した内容に合わせる (画面の保存・update_table と同じ)
  return { restoredFrom: versionIdToIso(versionId) };
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** 指定の項目を取り出す。原本に無い項目も undefined のまま残す (一覧の要約から消すため。syncRegistryEntry) */
const take = (src: Record<string, unknown>, keys: string[]): Record<string, unknown> =>
  Object.fromEntries(keys.map((k) => [k, src[k]]));
const lengthOf = (v: unknown): number => (Array.isArray(v) ? v.length : 0);
const keyCount = (v: unknown): number => (isRecord(v) ? Object.keys(v).length : 0);

/** 処理フローの注記の数 (フロー全体 + 工程。入れ子の工程も数える)。画面の processFlowStore の countGroupNotes と同じ数え方 */
function countProcessFlowNotes(d: Record<string, unknown>): number {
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
 * 一覧 (harmony.json の entities.<種類>) に載せる要約。画面・MCP の保存 (tableStore の syncTableMeta・processFlowStore の
 * syncProcessFlowMeta・pageLayoutStore の syncPageLayoutMeta など) と同じ項目。項目を変えるときは、そちらと合わせる
 */
const REGISTRY: Record<string, { key: string; kind: "table" | "processFlow" | "view" | "viewDefinition" | "sequence" | "pageLayout"; summary: (d: Record<string, unknown>) => Record<string, unknown> }> = {
  "table": { key: "tables", kind: "table", summary: (d) => ({ ...take(d, ["name", "physicalName", "category", "maturity", "updatedAt"]), columnCount: lengthOf(d.columns) }) },
  "process-flow": {
    key: "processFlows", kind: "processFlow",
    summary: (d) => {
      const m = isRecord(d.meta) ? d.meta : {};
      return { ...take(m, ["name", "flowType", "screenId", "maturity", "updatedAt"]), actionCount: lengthOf(d.actions), notesCount: countProcessFlowNotes(d) };
    },
  },
  "view": { key: "views", kind: "view", summary: (d) => take(d, ["name", "physicalName", "maturity", "updatedAt"]) },
  "view-definition": { key: "viewDefinitions", kind: "viewDefinition", summary: (d) => ({ ...take(d, ["name", "kind", "sourceTableId", "maturity", "updatedAt"]), columnCount: lengthOf(d.columns) }) },
  "sequence": { key: "sequences", kind: "sequence", summary: (d) => take(d, ["name", "physicalName", "conventionRef", "maturity", "updatedAt"]) },
  "page-layout": {
    key: "pageLayouts", kind: "pageLayout",
    // hasDesign は region に gadget を 1 つでも割り当てたか (pageLayoutStore・handlers/pageLayout と同じ判定)
    summary: (d) => ({
      ...take(d, ["name", "maturity", "updatedAt"]),
      regionCount: lengthOf(d.regions),
      assignmentCount: keyCount(d.assignments),
      hasProcessFlow: !!d.processFlowId,
      hasDesign: keyCount(d.assignments) > 0,
    }),
  },
};

/**
 * 設計のファイルの中身から作る、一覧の項目の要約 (一覧の種類の名前 → 要約)。一覧の読み出しで、ファイルの側の値を出すのに使う (#1803)。
 * 一覧に載らない種類・知らない種類は null
 */
export function registrySummaryOf(listKey: string, data: Record<string, unknown>): Record<string, unknown> | null {
  const r = Object.values(REGISTRY).find((x) => x.key === listKey);
  return r ? r.summary(data) : null;
}

/**
 * 保存した (書き戻した) 設計の要約を、一覧 (harmony.json) の項目へ反映する (一覧に載っている項目だけ。並び番号は保つ)。業務フロー・帳票は、一覧に載らない。
 * 対象: テーブル・処理フロー・ビュー・ビュー定義・シーケンス・ページレイアウト。画面の項目 (screen-item) は、一覧の要約に項目から作る値が無いので対象外。
 * 版の書き戻しと、編集セッションの保存 (画面の「保存」。editSessionService) から呼ぶ。要約が変わらないときは harmony.json を書かない (#1627)
 */
export async function syncRegistryEntry(root: string, resourceType: string, id: string): Promise<void> {
  const r = REGISTRY[resourceType];
  if (!r) return;
  // 中身が変わらず設計のファイルを書かなかった保存 (書いた設計で、一覧にまだ載せていないものが無い) では、一覧も触らない (前の一覧の要約がファイルと食い違っていても、
  // 変えない保存で harmony.json に差分を出さない。食い違いは、次に中身を直したときと designer__repair_registry で直る。#1803)
  const located = await locateEntityFile(root, resourceType, id).catch(() => null);
  if (located && !hasPendingSummary(located.absPath)) return;
  await withProjectLock(root, async () => { // 読んで書く間に、他の更新が入って消えないように (#1591)
    const project = await readProject(root);
    if (!isRecord(project) || !isRecord(project.entities) || !Array.isArray(project.entities[r.key])) return;
    const list = project.entities[r.key] as unknown[];
    const idx = list.findIndex((e) => isRecord(e) && e.id === id);
    if (idx < 0) return;
    const saved = await readEntityReadOnly(r.kind, id, root);
    if (!isRecord(saved)) return;
    const cur = list[idx] as Record<string, unknown>;
    const summary = r.summary(saved);
    if (Object.entries(summary).every(([k, v]) => JSON.stringify(cur[k]) === JSON.stringify(v))) return; // 変わらない: 書かない
    // 要約の項目は原本に合わせる: 原本から消えた項目 (例: 処理フローの screenId を外した) は、一覧からも消す。要約に無い項目 (no など) は残す
    const entry: Record<string, unknown> = { ...cur };
    for (const [k, v] of Object.entries(summary)) {
      if (v === undefined) delete entry[k];
      else entry[k] = v;
    }
    const next = [...list];
    next[idx] = entry;
    await writeProject({ ...project, entities: { ...project.entities, [r.key]: next } }, root);
  });
}
