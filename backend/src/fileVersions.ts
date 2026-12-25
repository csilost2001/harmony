/**
 * 設計ファイルの「上書きされる前の版」・「消す直前の版」 (fileBackup が残したもの) を、設計の種類と id で引く。
 * 画面からは、編集セッション (下書き) として復元する。AI (MCP) からは、編集中でなければ直接書き戻す。
 *
 * 種類 (resourceType) は 2 つの形がある (#1798):
 * - ファイル 1 つが設計 1 件 (テーブル・画面・汎用定義・規約・画面フローの位置・拡張など)。版はそのファイルの版
 * - ファイルの一部が設計 1 件 (技術スタック = harmony.json の techStack・独自部品 = layout-components.json の 1 件)。
 *   版は、そのファイルの版から、その部分を取り出したもの (中身が同じ版は 1 つにまとめる)
 * 消した設計を戻すときは、消す直前の控え (removalContext.ts) から、一覧の登録と並び・画面の遷移と位置も戻す。
 * 仕様: docs/spec/file-backup.md
 */
import fs from "node:fs/promises";
import path from "node:path";
import { genericDefinitionsDir, withProjectLock } from "./storageCore.js";
import { summaryOfData } from "./registrySummaries.js";
import { sameJsonValue } from "./designFileFormat.js";
import {
  actionsDir, conventionsFile, extensionsDir, harmonyFile, layoutComponentFile, layoutComponentsFile, layoutComponentsStorageModeOf, readEntityReadOnly, readProject, resolveDataRoot, screenFlowPositionsFile, erLayoutFile, writeErLayout, readScreenFlowPositions,
  readConventions, upsertLayoutComponent, writeBusinessFlow, writeConventions, writeExtensionsFile, writeGenericDefinition, writePageLayout, writeProcessFlow, writeProject,
  writeReport, writeScreenEntity, writeScreenFlowPositions, writeSequence, writeTable, writeView, writeViewDefinition, type ExtensionFileKind,
  EXTENSION_SPLIT_DEFS, readExtensionFile,
} from "./projectStorage.js";
import { EXTENSION_FILE_NAMES } from "./projectStorageSchema.js";
import { listBackupVersions, readBackupVersion, readRemovedContext, versionIdToIso, type BackupVersion } from "./fileBackup.js";
import { registrySnapshotOf, type RegistrySnapshot, type ScreenFlowSnapshot } from "./removalContext.js";
import { assertKind, assertSafeName } from "./security/idValidator.js";
import { catalogHasEntries, componentOfFile, isBuiltInConventionCategory, ER_LAYOUT_DEF, SCREEN_FLOW_POSITIONS_DEF, SCREEN_TRANSITIONS_DEF, collectionEntryOfFile, hasLegacyCollection, partItems, partValueAt, withPartValue, type CollectionSplitDef } from "@harmony/shared";
import { conventionEntryFile, conventionEntryOfFile, conventionEntryValue, isConventionsSplitAt, withConventionsLock } from "./conventionsStorage.js";
import { collectionEntryFile, collectionSingleFile, isCollectionSplitAt, readCollectionDoc } from "./collectionStorage.js";

type Rec = Record<string, unknown>;

/** 版を引ける設計の種類 (ファイル 1 つが 1 件のもの) と、そのファイルの置き場所 (データフォルダからの相対) */
const DIRS: Record<string, string> = {
  "table": "tables",
  "process-flow": "process-flows",
  "view": "views",
  "view-definition": "view-definitions",
  "sequence": "sequences",
  "business-flow": "business-flows",
  "report": "reports",
  "page-layout": "page-layouts",
  "screen": "screens",
};

/** 1 つしかない設計 (id は要らない。渡されても見ない) */
const SINGLETONS = ["convention", "tech-stack", "screen-flow", "er-layout"] as const;

/**
 * 版を引ける設計の種類のすべて (designer__list_versions / restore_version の resourceType)。
 * 足すときは、versionTarget・writeVersion・mcpDeleteTools.ts の種類の対応・fileVersions の試験 (deleteRestore.test.ts) をそろえる
 */
export const VERSIONED_RESOURCE_TYPES = [...Object.keys(DIRS), "generic-definition", "convention", "tech-stack", "layout-component", "screen-flow", "er-layout", "extension"];

/** 種類ごとの、人と AI が読む名前 */
export const RESOURCE_TYPE_LABELS: Record<string, string> = {
  "table": "テーブル", "process-flow": "処理フロー", "view": "DB ビュー", "view-definition": "ビュー定義", "sequence": "シーケンス",
  "business-flow": "業務フロー", "report": "帳票", "page-layout": "ページレイアウト", "screen": "画面", "generic-definition": "汎用定義",
  "convention": "規約", "tech-stack": "技術スタック", "layout-component": "独自部品", "screen-flow": "画面フロー (位置・遷移)", "er-layout": "ER 図の配置", "extension": "拡張",
};

/** 版の対象: どのファイルの版か・ファイルの一部ならその取り出し方 */
interface VersionTarget {
  /** ワークスペースからの相対パス (版の置き場の鍵) */
  relPath: string;
  /** ファイルの一部が 1 件のとき、その部分を取り出す (無ければ undefined) */
  pick?: (doc: unknown) => unknown;
  /**
   * 同じ設計の、前の置き場所の版 (独自部品の保存の形を移したとき。#1801)。一覧に一緒に出し、戻すときは版の ID で引く。
   * いまの中身は relPath だけを見る
   */
  also?: Array<{ relPath: string; pick?: (doc: unknown) => unknown }>;
}

const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const toRel = (root: string, abs: string): string => path.relative(root, abs).split(path.sep).join("/");

/**
 * 画面フロー・ER 図の 1 件の版の id (#1831)。screen-flow: `positions/<画面・グループの id>`・`transitions/<遷移の id>` (線の付け所)・
 * `screen-transitions/<遷移の id>` (遷移そのもの)。er-layout: `positions/<テーブルの id>`・`logical-relations/<関連の id>`。全体 (id が無い・種類の名前) は null
 */
export function collectionItemIdOf(resourceType: string, id: string): { def: CollectionSplitDef; part: number; id: string } | null {
  const at = id.indexOf("/");
  if (at <= 0) return null;
  const head = id.slice(0, at), rest = id.slice(at + 1);
  if (!rest) return null;
  if (resourceType === "screen-flow") {
    if (head === "positions") return { def: SCREEN_FLOW_POSITIONS_DEF, part: 0, id: rest };
    if (head === "transitions") return { def: SCREEN_FLOW_POSITIONS_DEF, part: 1, id: rest };
    if (head === "screen-transitions") return { def: SCREEN_TRANSITIONS_DEF, part: 0, id: rest };
  }
  if (resourceType === "er-layout") {
    if (head === "positions") return { def: ER_LAYOUT_DEF, part: 0, id: rest };
    if (head === "logical-relations") return { def: ER_LAYOUT_DEF, part: 1, id: rest };
  }
  return null;
}
const pickItem = (def: CollectionSplitDef, part: number, id: string) => (doc: unknown): unknown => partItems(def.parts[part], partValueAt(doc, def.parts[part].path)).find((x) => x.id === id)?.value;

/** 規約 1 件の id (`<区分>/<キー>`。最初の `/` で分ける)。全体 (id が無い・convention・singleton など `/` の無いもの) は null */
export function conventionEntryIdOf(id: string): { category: string; key: string } | null {
  const at = typeof id === "string" ? id.indexOf("/") : -1;
  if (at <= 0 || at === id.length - 1) return null;
  return { category: id.slice(0, at), key: id.slice(at + 1) };
}

/** 全体の中の 1 件を置き換える (区分が無ければ作る。拡張の区分は extensionCategories の中) */
function setConventionEntry(doc: Rec, category: string, key: string, value: unknown): void {
  let box: Rec;
  if (isBuiltInConventionCategory(category)) { if (!isRec(doc[category])) doc[category] = {}; box = doc[category] as Rec; }
  else {
    if (!isRec(doc.extensionCategories)) doc.extensionCategories = {};
    const ext = doc.extensionCategories as Rec;
    if (!isRec(ext[category])) ext[category] = {};
    box = ext[category] as Rec;
  }
  box[key] = structuredClone(value);
}

/** 汎用定義の id (`<種類>/<名前>`。編集セッションの `<種類>__<名前>` も受ける) を分ける */
export function splitGenericDefinitionId(id: string): { kind: string; name: string } {
  const at = id.includes("/") ? id.indexOf("/") : id.indexOf("__");
  if (at <= 0) throw new Error(`汎用定義の id は「種類/名前」で指定してください (例: message/stock-shortage): ${id}`);
  const kind = id.slice(0, at);
  const name = id.slice(at + (id.includes("/") ? 1 : 2));
  assertKind(kind, "汎用定義の種類");
  assertSafeName(name, "汎用定義の名前");
  return { kind, name };
}

function extensionTypeOf(id: string): ExtensionFileKind {
  if (!(id in EXTENSION_FILE_NAMES)) throw new Error(`拡張の id は、拡張の種別 (${Object.keys(EXTENSION_FILE_NAMES).join(" / ")}) で指定してください: ${id}`);
  return id as ExtensionFileKind;
}
/** 拡張 1 件の版の id (`<種別>/<名前>`。#1832)。全体 (種別だけ) は null */
export function extensionItemIdOf(id: string): { type: ExtensionFileKind; name: string } | null {
  const at = typeof id === "string" ? id.indexOf("/") : -1;
  if (at <= 0 || at === id.length - 1) return null;
  return { type: extensionTypeOf(id.slice(0, at)), name: id.slice(at + 1) };
}
/** 拡張 1 件の版の置き場所: 1 件 1 ファイルの形ではそのファイル、前の形では種別のファイルの中の 1 件。もう一方の形の版も一覧に出る */
async function extensionItemTarget(root: string, dataRoot: string, type: ExtensionFileKind, name: string): Promise<VersionTarget> {
  const def = EXTENSION_SPLIT_DEFS[type];
  const inSingle = { relPath: toRel(root, path.join(extensionsDir(dataRoot), EXTENSION_FILE_NAMES[type])), pick: (d: unknown) => extensionEntryOf(type, d, name) };
  const inFile = { relPath: toRel(root, collectionEntryFile(def, 0, dataRoot, name)), pick: (d: unknown) => collectionEntryOfFile(d)?.value };
  return (await isCollectionSplitAt(def, root)) ? { ...inFile, also: [inSingle] } : { ...inSingle, also: [inFile] };
}

async function versionTarget(root: string, resourceType: string, resourceId: string): Promise<VersionTarget> {
  if (!VERSIONED_RESOURCE_TYPES.includes(resourceType)) {
    throw new Error(`この種類 (${resourceType}) は、保存前の版に対応していません (対応: ${VERSIONED_RESOURCE_TYPES.join(" / ")})`);
  }
  const dataRoot = await resolveDataRoot(root);
  const dir = DIRS[resourceType];
  if (dir) {
    assertSafeName(resourceId, "id");
    let file = path.join(dataRoot, dir, `${resourceId}.json`);
    if (resourceType === "process-flow") {
      // 古い配置 (actions/) にしか無い処理フローは、そちらのファイル
      const exists = await fs.access(file).then(() => true, () => false);
      const legacy = path.join(actionsDir(dataRoot), `${resourceId}.json`);
      if (!exists && await fs.access(legacy).then(() => true, () => false)) file = legacy;
    }
    return { relPath: toRel(root, file) };
  }
  switch (resourceType) {
    case "generic-definition": {
      const { kind, name } = splitGenericDefinitionId(resourceId);
      return { relPath: toRel(root, path.join(genericDefinitionsDir(dataRoot, kind), `${name}.json`)) };
    }
    case "convention": {
      // 規約 1 件 (id が「区分/キー」。#1830): 1 件 1 ファイルの形ではそのファイル、前の形では catalog.json の中の 1 件。もう一方の形の版も一覧に出る
      const entry = conventionEntryIdOf(resourceId);
      if (!entry) return { relPath: toRel(root, conventionsFile(dataRoot)) };
      const inCatalog = { relPath: toRel(root, conventionsFile(dataRoot)), pick: (d: unknown) => conventionEntryValue(d, entry.category, entry.key) };
      const inFile = { relPath: toRel(root, conventionEntryFile(dataRoot, entry.category, entry.key)), pick: (d: unknown) => conventionEntryOfFile(d)?.value };
      return (await isConventionsSplitAt(root)) ? { ...inFile, also: [inCatalog] } : { ...inCatalog, also: [inFile] };
    }
    case "screen-flow":
    case "er-layout": {
      // 1 件の版 (#1831): 1 件 1 ファイルの形ではそのファイル、前の形では前の形のファイルの中の 1 件。もう一方の形の版も一覧に出る
      const item = collectionItemIdOf(resourceType, resourceId);
      if (!item) return { relPath: toRel(root, resourceType === "screen-flow" ? screenFlowPositionsFile(dataRoot) : erLayoutFile(dataRoot)) };
      const inSingle = { relPath: toRel(root, collectionSingleFile(item.def, root, dataRoot)), pick: pickItem(item.def, item.part, item.id) };
      const inFile = { relPath: toRel(root, collectionEntryFile(item.def, item.part, dataRoot, item.id)), pick: (d: unknown) => collectionEntryOfFile(d)?.value };
      return (await isCollectionSplitAt(item.def, root)) ? { ...inFile, also: [inSingle] } : { ...inSingle, also: [inFile] };
    }
    case "extension": {
      const item = extensionItemIdOf(resourceId);
      if (item) return extensionItemTarget(root, dataRoot, item.type, item.name);
      return { relPath: toRel(root, path.join(extensionsDir(dataRoot), EXTENSION_FILE_NAMES[extensionTypeOf(resourceId)])) };
    }
    case "tech-stack": return { relPath: toRel(root, harmonyFile(root)), pick: (d) => (isRec(d) ? d.techStack : undefined) };
    case "layout-component": {
      assertSafeName(resourceId, "id");
      // 保存の形は 2 つ (#1801)。いまの形の置き場所が主。もう一方の形の版も、履歴に出して戻せる
      const inSingle = (d: unknown) => (isRec(d) && Array.isArray(d.components) ? d.components.find((c) => isRec(c) && c.id === resourceId) : undefined);
      const single = { relPath: toRel(root, layoutComponentsFile(dataRoot)), pick: inSingle };
      const split = { relPath: toRel(root, layoutComponentFile(dataRoot, resourceId)), pick: (d: unknown) => componentOfFile(d) };
      const mode = await layoutComponentsStorageModeOf(dataRoot);
      return mode === "single" ? { ...single, also: [split] } : { ...split, also: [single] };
    }
    default: throw new Error(`この種類 (${resourceType}) は、保存前の版に対応していません`);
  }
}

/** 設計の種類 + id から、版の置き場の鍵になるファイルの、ワークスペースからの相対パス (例: `harmony/tables/orders.json`) */
export async function versionedRelPath(root: string, resourceType: string, resourceId: string): Promise<string> {
  return (await versionTarget(root, resourceType, resourceId)).relPath;
}

/**
 * 設計 1 件の原本ファイルの場所 (続編 第 9 弾 #179。AI や Git で扱うときに、パスを渡せるように)。
 * 版を引ける種類に加えて、画面の項目 (`screens/<id>.json`) も引ける。ファイルが無ければ exists は false。
 */
const LOCATE_DIRS: Record<string, string> = { ...DIRS, "screen-item": "screens" };
export async function locateEntityFile(root: string, resourceType: string, resourceId: string): Promise<{ relPath: string; absPath: string; exists: boolean }> {
  let relPath: string;
  if (LOCATE_DIRS[resourceType] && !(resourceType in DIRS)) {
    assertSafeName(resourceId, "id");
    const dataRoot = await resolveDataRoot(root);
    relPath = toRel(root, path.join(dataRoot, LOCATE_DIRS[resourceType], `${resourceId}.json`));
  } else if (resourceType in DIRS || resourceType === "generic-definition") {
    relPath = await versionedRelPath(root, resourceType, resourceId);
  } else {
    throw new Error(`この種類 (${resourceType}) は、ファイルの場所を引けません`);
  }
  const absPath = path.join(root, ...relPath.split("/"));
  return { relPath, absPath, exists: await fs.access(absPath).then(() => true, () => false) };
}

async function readVersionJson(root: string, rel: string, versionId: string): Promise<unknown> {
  const raw = await readBackupVersion(root, rel, versionId);
  if (raw === null) throw new Error(`版 ${versionId} が見つかりません (古い版は自動で消えます)`);
  try { return JSON.parse(raw); } catch { throw new Error(`版 ${versionId} は JSON として読めないため、戻せません`); }
}

export async function listEntityVersions(root: string, resourceType: string, resourceId: string): Promise<BackupVersion[]> {
  const target = await versionTarget(root, resourceType, resourceId);
  if (!target.also?.length) return listPlaceVersions(root, target);
  // 前の置き場所の版も、時刻の新しい順に一緒に並べる (#1801。同じ ID の版は、いまの置き場所の方)
  const lists = [await listPlaceVersions(root, target), ...await Promise.all(target.also.map((p) => listPlaceVersions(root, p)))];
  const seen = new Set<string>();
  return lists.flat().filter((v) => (seen.has(v.id) ? false : (seen.add(v.id), true))).sort((a, b) => (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

async function listPlaceVersions(root: string, target: { relPath: string; pick?: (doc: unknown) => unknown }): Promise<BackupVersion[]> {
  const all = await listBackupVersions(root, target.relPath);
  if (!target.pick) return all;
  // ファイルの一部の設計: その部分がある版だけ。中身が同じ版が続くときは、いちばん古いもの (その中身になった直後の上書きの版) だけ残す
  const out: BackupVersion[] = [];
  let prevPart: unknown = undefined;
  for (const v of [...all].reverse()) {
    const doc = await readVersionJson(root, target.relPath, v.id).catch(() => null);
    const part = target.pick(doc);
    if (part === undefined || part === null) { prevPart = undefined; continue; }
    // 欄の並びだけが違う版 (版から戻して共通の書き方にそろったもの) も、同じ中身とみる (#1803)
    if (prevPart !== undefined && sameJsonValue(part, prevPart)) continue;
    prevPart = part;
    out.push({ ...v, size: JSON.stringify(part).length });
  }
  return out.reverse();
}

/** 版の ID が、どの置き場所の版か (いまの置き場所を先に見る。どこにも無ければ、いまの置き場所) */
async function placeOfVersion(root: string, target: VersionTarget, versionId: string): Promise<{ relPath: string; pick?: (doc: unknown) => unknown }> {
  if (!target.also?.length) return target;
  for (const p of [target, ...target.also]) if (await readBackupVersion(root, p.relPath, versionId) !== null) return p;
  return target;
}

/** 版の中身 (JSON として読めること、設計の id が合っていることを確かめて返す)。ファイルの一部の設計は、その部分 */
export async function readEntityVersion(root: string, resourceType: string, resourceId: string, versionId: string): Promise<unknown> {
  const target = await placeOfVersion(root, await versionTarget(root, resourceType, resourceId), versionId);
  const whole = await readVersionJson(root, target.relPath, versionId);
  const data = target.pick ? target.pick(whole) : whole;
  if (data === undefined || data === null) throw new Error(`版 ${versionId} には、${RESOURCE_TYPE_LABELS[resourceType] ?? resourceType} ${resourceId} がありません`);
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error(`版 ${versionId} の中身が設計の形ではありません`);
  const d = data as Rec;
  if (resourceType in DIRS || resourceType === "layout-component") {
    const id = resourceType === "process-flow" ? (d.meta as Rec | undefined)?.id : d.id;
    if (typeof id === "string" && id !== resourceId) throw new Error(`版 ${versionId} の id (${id}) が、戻し先 (${resourceId}) と違います`);
  }
  return data;
}

/** いまの内容 (ファイルの一部の設計は、その部分)。無ければ undefined */
export async function readCurrentVersioned(root: string, resourceType: string, resourceId: string): Promise<unknown> {
  // 画面フロー・ER 図の配置の全体は、1 件 1 ファイルの形ではまとめたもの (#1831)
  if ((resourceType === "screen-flow" || resourceType === "er-layout") && !collectionItemIdOf(resourceType, resourceId)) {
    const def = resourceType === "screen-flow" ? SCREEN_FLOW_POSITIONS_DEF : ER_LAYOUT_DEF;
    if (await isCollectionSplitAt(def, root)) return (await readCollectionDoc(def, root)) ?? undefined;
  }
  // 拡張の種別のファイルの全体は、1 件 1 ファイルの形ではまとめたもの (#1832)
  if (resourceType === "extension" && !extensionItemIdOf(resourceId)) {
    const type = extensionTypeOf(resourceId);
    if (await isCollectionSplitAt(EXTENSION_SPLIT_DEFS[type], root)) return (await readExtensionFile(type, root)) ?? undefined;
  }
  const target = await versionTarget(root, resourceType, resourceId);
  let doc: unknown;
  try { doc = JSON.parse(await fs.readFile(path.join(root, ...target.relPath.split("/")), "utf-8")); } catch { return undefined; }
  const part = target.pick ? target.pick(doc) : doc;
  return part === null ? undefined : part;
}

/** 通常の保存と同じ書き込み (uuid の不変・保存時の整理・一意性の検査を通る)。呼ぶときに引く (読み込み時に storage の関数を束ねない) */
async function writeVersion(root: string, resourceType: string, resourceId: string, data: unknown): Promise<void> {
  switch (resourceType) {
    case "table": return writeTable(resourceId, data, root);
    case "process-flow": return writeProcessFlow(resourceId, data, root);
    case "view": return writeView(resourceId, data, root);
    case "view-definition": return writeViewDefinition(resourceId, data, root);
    case "sequence": return writeSequence(resourceId, data, root);
    case "business-flow": await writeBusinessFlow(resourceId, data, root); return;
    case "report": await writeReport(resourceId, data, root); return;
    case "page-layout": return writePageLayout(resourceId, data, root);
    case "screen": return writeScreenEntity(resourceId, data, root);
    case "generic-definition": { const { kind, name } = splitGenericDefinitionId(resourceId); return writeGenericDefinition(name, kind, data, root); }
    case "convention": {
      const entry = conventionEntryIdOf(resourceId);
      await withConventionsLock(root, async () => {
        const current = await readConventions(root);
        if (entry) {
          // 1 件だけを戻す: いまの全体のその 1 件だけを置き換える (ほかの規約は変えない)
          const next = isRec(current) ? structuredClone(current) : { version: "1.0.0" };
          setConventionEntry(next, entry.category, entry.key, data);
          await writeConventions(next, root, isRec(current) ? { base: current } : {});
          return;
        }
        // 全体を戻す。1 件 1 ファイルの形で、版が区分の外の欄だけ (catalog.json の新しい形の版) なら、規約はいまのまま区分の外の欄だけを戻す
        if (await isConventionsSplitAt(root)) {
          const next = !catalogHasEntries(data) && isRec(current) ? { ...structuredClone(data as Rec), ...Object.fromEntries(Object.entries(current).filter(([k]) => isBuiltInConventionCategory(k) || k === "extensionCategories")) } : data;
          await writeConventions(next, root, isRec(current) ? { base: current } : {});
          return;
        }
        await writeConventions(data, root);
      });
      return;
    }
    case "screen-flow":
    case "er-layout": {
      const item = collectionItemIdOf(resourceType, resourceId);
      const write = resourceType === "screen-flow" ? writeScreenFlowPositions : writeErLayout;
      if (item && item.def === SCREEN_TRANSITIONS_DEF) {
        // 遷移 1 本だけを戻す: いまの遷移のその 1 本だけを置き換える (無ければ最後に足す)
        await withProjectLock(root, async () => {
          const project = await readProject(root);
          if (!isRec(project)) throw new Error("harmony.json を読めません");
          const p = SCREEN_TRANSITIONS_DEF.parts[0];
          const list = (partValueAt(project, p.path) as unknown[] | undefined) ?? [];
          const at = list.findIndex((t) => isRec(t) && t.id === item.id);
          const nextList = at >= 0 ? list.map((t, i) => (i === at ? data : t)) : [...list, data];
          await writeProject(withPartValue({ ...project }, p.path, nextList), root);
        });
        return;
      }
      const def = resourceType === "screen-flow" ? SCREEN_FLOW_POSITIONS_DEF : ER_LAYOUT_DEF;
      const current = await readCollectionDoc(def, root);
      if (item) {
        // 1 件だけを戻す: いまの全体のその 1 件だけを置き換える (ほかの位置・関連は変えない)
        const part = def.parts[item.part];
        const items = partItems(part, partValueAt(current, part.path));
        const at = items.findIndex((x) => x.id === item.id);
        const nextItems = at >= 0 ? items.map((x, i) => (i === at ? { id: x.id, value: data } : x)) : [...items, { id: item.id, value: data }];
        const nextPart = part.kind === "map" ? Object.fromEntries(nextItems.map((x) => [x.id, x.value])) : nextItems.map((x) => x.value);
        const base = isRec(current) ? current : { positions: {} };
        return write(withPartValue({ ...base }, part.path, nextPart), root, isRec(current) ? { base: current } : {});
      }
      // 全体を戻す。1 件 1 ファイルの形で、版が集まりの外の欄だけ (新しい形の前の形のファイルの版) なら、位置・関連はいまのまま外の欄だけを戻す
      if (await isCollectionSplitAt(def, root) && isRec(data) && !hasLegacyCollection(def, data) && isRec(current)) {
        let next: Rec = { ...structuredClone(data as Rec) };
        for (const part of def.parts) next = withPartValue(next, part.path, partValueAt(current, part.path));
        return write(next, root, { base: current });
      }
      return write(data, root);
    }
    case "extension": {
      const item = extensionItemIdOf(resourceId);
      if (item) {
        // 1 件だけを戻す: いまの全体のその 1 件だけを置き換える (無ければ足す)
        const current = await readExtensionFile(item.type, root);
        return writeExtensionsFile(item.type, withExtensionEntry(item.type, isRec(current) ? structuredClone(current) : { namespace: "" }, item.name, data), root);
      }
      const type = extensionTypeOf(resourceId);
      const def = EXTENSION_SPLIT_DEFS[type];
      // 全体を戻す。1 件 1 ファイルの形で、版が集まりの外の欄だけ (新しい形の種別のファイルの版) なら、1 件ずつはいまのまま外の欄 (名前空間) だけを戻す
      if (await isCollectionSplitAt(def, root) && isRec(data) && !hasLegacyCollection(def, data)) {
        const current = await readExtensionFile(type, root);
        if (isRec(current)) return writeExtensionsFile(type, withPartValue({ ...structuredClone(data as Rec) }, def.parts[0].path, partValueAt(current, def.parts[0].path)), root);
      }
      return writeExtensionsFile(type, data, root);
    }
    case "layout-component": await upsertLayoutComponent(data as { id: string }, root); return;
    case "tech-stack":
      await withProjectLock(root, async () => {
        const project = await readProject(root);
        if (!isRec(project)) throw new Error("harmony.json を読めません");
        await writeProject({ ...project, techStack: data }, root);
      });
      return;
    default: throw new Error(`この種類 (${resourceType}) は、保存前の版に対応していません`);
  }
}

/** 書き戻しの結果 */
export interface RestoreResult {
  restoredFrom: string;
  /** 戻す前に、戻し先がもうあったか (あったときは、いまの内容も版に残っている) */
  replaced: boolean;
  /** 一覧 (harmony.json) の登録を戻したか */
  registry?: "restored" | "already" | "not-found";
  /** 戻した画面の遷移の id */
  transitionsRestored?: string[];
  /** 戻さなかった画面の遷移と理由 */
  transitionsSkipped?: Array<{ id: string; reason: string }>;
  /** フロー図の位置を戻したか */
  positionRestored?: boolean;
  /** 拡張の 1 件だけを戻したとき、その名前 */
  entry?: string;
  /** 戻す 1 件が、いまも同じ中身だった (書いていない) */
  unchanged?: boolean;
}

/** 書き戻す先がもうあるのに、上書きの許しが無い (#1798)。版といまの内容の違う所 (いちばん外の欄) を添える */
export class RestoreTargetExistsError extends Error {
  constructor(label: string, readonly changed: string[] = []) {
    super(`${label} は、いまもあります。書き戻すと、いまの内容を置き換えます (いまの内容も版に残ります)。${changed.length ? `版といまの内容の違う所: ${changed.slice(0, 20).join(", ")}${changed.length > 20 ? " ほか" : ""}。` : ""}designer__get_* などでいまの内容と版 (designer__list_versions) を確かめてから、置き換えてよいときだけ overwrite: true を付けて、もう一度呼んでください`);
    this.name = "RestoreTargetExistsError";
  }
}

/** いちばん外の欄で、2 つの値の違う所 (更新日時・uuid は数えない) */
function changedKeys(a: unknown, b: unknown): string[] {
  if (!isRec(a) || !isRec(b)) return JSON.stringify(a) === JSON.stringify(b) ? [] : ["(全体)"];
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].filter((k) => k !== "updatedAt" && k !== "uuid" && JSON.stringify(a[k]) !== JSON.stringify(b[k])).sort();
}

/** 拡張の 1 件 (工程・応答の型はキー、項目の型は kind、きっかけ・DB 操作は value) */
function extensionEntryOf(type: ExtensionFileKind, doc: unknown, entry: string): unknown {
  if (!isRec(doc)) return undefined;
  const body = doc[type];
  if (type === "steps" || type === "responseTypes") return isRec(body) && Object.hasOwn(body, entry) ? body[entry] : undefined;
  const field = type === "fieldTypes" ? "kind" : "value";
  return Array.isArray(body) ? body.find((x) => isRec(x) && x[field] === entry) : undefined;
}

/**
 * 拡張の、消した 1 件だけを、いまのファイルへ戻す (#1798。ファイル全体を戻すと、消したあとのほかの人の変更が消えるため)。
 * いまのファイルにその 1 件が無ければ足す。同じ中身なら何もしない。違う中身があれば、違う所を挙げて断る (overwrite で、その 1 件だけ置き換える)
 */
async function restoreExtensionEntry(root: string, typeId: string, versionId: string, entry: string, overwrite: boolean): Promise<RestoreResult> {
  const type = extensionTypeOf(typeId);
  // 版は、種別のファイルの版か、1 件のファイルの版 (1 件 1 ファイルの形で消した 1 件。#1832) のどちらか
  const target = await placeOfVersion(root, await versionTarget(root, "extension", `${type}/${entry}`), versionId);
  const whole = await readVersionJson(root, target.relPath, versionId);
  const fromVersion = target.pick ? target.pick(whole) : extensionEntryOf(type, whole, entry);
  if (fromVersion === undefined) throw new Error(`版 ${versionId} には、拡張 ${type} の ${entry} がありません`);
  const current = await readCurrentVersioned(root, "extension", typeId);
  const base: Rec = isRec(current) ? structuredClone(current) : { ...(isRec(whole) && typeof whole.namespace === "string" ? { namespace: whole.namespace } : {}) };
  const now = extensionEntryOf(type, base, entry);
  const result: RestoreResult = { restoredFrom: versionIdToIso(versionId), replaced: now !== undefined, entry };
  if (now !== undefined && sameJsonValue(now, fromVersion)) return { ...result, replaced: false, unchanged: true }; // 欄の並びは問わない (#1803)
  if (now !== undefined && !overwrite) throw new RestoreTargetExistsError(`拡張 ${type} の ${entry}`, changedKeys(fromVersion, now));
  await writeExtensionsFile(type, withExtensionEntry(type, base, entry, fromVersion), root);
  return result;
}

/** 拡張の全体の 1 件を置き換えた写し (無ければ足す) */
function withExtensionEntry(type: ExtensionFileKind, doc: Rec, entry: string, value: unknown): Rec {
  const base = { ...doc };
  if (type === "steps" || type === "responseTypes") {
    base[type] = { ...(isRec(base[type]) ? base[type] as Rec : {}), [entry]: structuredClone(value) };
  } else {
    const field = type === "fieldTypes" ? "kind" : "value";
    const list = Array.isArray(base[type]) ? [...(base[type] as unknown[])] : [];
    const at = list.findIndex((x) => isRec(x) && x[field] === entry);
    if (at >= 0) list[at] = structuredClone(value); else list.push(structuredClone(value));
    base[type] = list;
  }
  return base;
}

/**
 * AI 用: 版を、通常の保存と同じ経路で書き戻す (現在の内容は、書き戻しの前に世代として残る)。
 * - 戻し先がいまもあるとき: uuid は、いまの設計のものを保つ (版が、削除→作り直しの前の別の uuid でも、設計の同一性は変えない)。
 *   requireOverwrite が true で overwrite が無ければ、書かずに RestoreTargetExistsError (MCP の designer__restore_version)
 * - 消した設計を戻すとき (戻し先が無い): 版の uuid を保つ。消す直前の控えがあれば、一覧の登録と並び・画面の遷移と位置も戻す
 */
export async function restoreEntityVersionToFile(
  root: string, resourceType: string, resourceId: string, versionId: string,
  opts: { requireOverwrite?: boolean; overwrite?: boolean; entry?: string } = {},
): Promise<RestoreResult> {
  if (opts.entry !== undefined) {
    if (resourceType !== "extension") throw new Error("entry (1 件だけ戻す) は、拡張 (extension) のときだけ使えます");
    return restoreExtensionEntry(root, resourceId, versionId, opts.entry, opts.overwrite === true);
  }
  const data = await readEntityVersion(root, resourceType, resourceId, versionId) as Rec;
  const current = await readCurrentVersioned(root, resourceType, resourceId);
  const exists = current !== undefined;
  if (exists && opts.requireOverwrite && !opts.overwrite) {
    throw new RestoreTargetExistsError(`${RESOURCE_TYPE_LABELS[resourceType] ?? resourceType}${SINGLETONS.includes(resourceType as never) ? "" : ` ${resourceId}`}`, changedKeys(data, current));
  }
  const next = structuredClone(data);
  if (exists) {
    delete next.uuid;
    if (resourceType === "process-flow" && isRec(next.meta)) delete next.meta.uuid;
  }
  await writeVersion(root, resourceType, resourceId, next);
  const result: RestoreResult = { restoredFrom: versionIdToIso(versionId), replaced: exists };
  if (!exists && REGISTRY_KEY_OF_TYPE[resourceType]) Object.assign(result, await restoreRegistry(root, resourceType, resourceId, versionId));
  await syncRegistryEntry(root, resourceType, resourceId); // 一覧の名前・列数・更新日時を、書き戻した内容に合わせる (画面の保存・update_table と同じ)
  return result;
}

/** 一覧 (harmony.json の entities.<欄>) に載る種類 */
const REGISTRY_KEY_OF_TYPE: Record<string, string> = {
  "screen": "screens", "table": "tables", "process-flow": "processFlows", "view": "views", "view-definition": "viewDefinitions", "sequence": "sequences", "page-layout": "pageLayouts",
};

/** 消す直前の控え。無ければ (古い版・画面の外で消したなど)、harmony.json の版から探す */
async function removalSnapshot(root: string, resourceType: string, resourceId: string, versionId: string): Promise<{ registry?: RegistrySnapshot; screenFlow?: ScreenFlowSnapshot }> {
  const rel = await versionedRelPath(root, resourceType, resourceId);
  const ctx = await readRemovedContext(root, rel, versionId);
  const out: { registry?: RegistrySnapshot; screenFlow?: ScreenFlowSnapshot } = {};
  if (isRec(ctx?.registry)) out.registry = ctx.registry as unknown as RegistrySnapshot;
  if (isRec(ctx?.screenFlow)) out.screenFlow = ctx.screenFlow as unknown as ScreenFlowSnapshot;
  if (out.registry) return out;
  const key = REGISTRY_KEY_OF_TYPE[resourceType];
  const hRel = toRel(root, harmonyFile(root));
  for (const v of await listBackupVersions(root, hRel)) {
    const doc = await readVersionJson(root, hRel, v.id).catch(() => null);
    const snap = registrySnapshotOf(doc, key, resourceId);
    if (!snap) continue;
    out.registry = snap;
    if (resourceType === "screen" && !out.screenFlow) {
      const ents = isRec(doc) && isRec(doc.entities) ? doc.entities : {};
      const transitions = (Array.isArray(ents.screenTransitions) ? ents.screenTransitions : []).filter((e): e is Rec => isRec(e) && (e.sourceScreenId === resourceId || e.targetScreenId === resourceId));
      if (transitions.length) out.screenFlow = { transitions };
    }
    break;
  }
  return out;
}

/** 消した設計を戻したあと: 一覧の登録を元の並びへ戻す。画面は遷移とフロー図の位置も (つながる先の画面がいまも無ければ、その遷移は戻さない) */
async function restoreRegistry(root: string, resourceType: string, resourceId: string, versionId: string): Promise<Partial<RestoreResult>> {
  const key = REGISTRY_KEY_OF_TYPE[resourceType];
  const snap = await removalSnapshot(root, resourceType, resourceId, versionId);
  const out: Partial<RestoreResult> = {};
  await withProjectLock(root, async () => {
    const project = await readProject(root);
    if (!isRec(project)) return;
    const entities: Rec = isRec(project.entities) ? { ...project.entities } : {};
    const list = Array.isArray(entities[key]) ? [...(entities[key] as unknown[])] : [];
    let changed = false;
    if (list.some((e) => isRec(e) && e.id === resourceId)) out.registry = "already";
    else if (!snap.registry) out.registry = "not-found";
    else {
      const entry = structuredClone(snap.registry.entry);
      const after = snap.registry.afterId === null ? -1 : list.findIndex((e) => isRec(e) && e.id === snap.registry!.afterId);
      const at = after >= 0 ? after + 1 : Math.min(Math.max(snap.registry.index, 0), list.length);
      list.splice(at, 0, entry);
      if (key === "screens") list.forEach((e, i) => { if (isRec(e)) e.no = i + 1; }); // 画面の並び番号は 1..N (消すときに振り直している)
      else if (typeof entry.no === "number" && list.some((e) => e !== entry && isRec(e) && e.no === entry.no)) {
        entry.no = list.reduce<number>((m, e) => Math.max(m, isRec(e) && typeof e.no === "number" ? e.no : 0), 0) + 1;
      }
      entities[key] = list;
      out.registry = "restored";
      changed = true;
    }
    if (resourceType === "screen" && snap.screenFlow?.transitions?.length) {
      const screenIds = new Set((Array.isArray(entities.screens) ? entities.screens : []).filter(isRec).map((s) => String(s.id)));
      const transitions = Array.isArray(entities.screenTransitions) ? [...(entities.screenTransitions as unknown[])] : [];
      const used = new Set(transitions.filter(isRec).map((t) => String(t.id)));
      const restored: string[] = [];
      const skipped: Array<{ id: string; reason: string }> = [];
      for (const t of snap.screenFlow.transitions) {
        const id = String(t.id);
        const other = t.sourceScreenId === resourceId ? t.targetScreenId : t.sourceScreenId;
        if (used.has(id)) skipped.push({ id, reason: "同じ id の遷移が、いまもあります" });
        else if (typeof other === "string" && other !== resourceId && !screenIds.has(other)) skipped.push({ id, reason: `つながる先の画面 ${other} が、いまはありません` });
        else { transitions.push(structuredClone(t)); used.add(id); restored.push(id); }
      }
      if (restored.length) { entities.screenTransitions = transitions; changed = true; }
      out.transitionsRestored = restored;
      if (skipped.length) out.transitionsSkipped = skipped;
    }
    if (changed) {
      const meta = isRec(project.meta) ? { ...project.meta, updatedAt: new Date().toISOString() } : project.meta;
      await writeProject({ ...project, ...(meta ? { meta } : {}), entities }, root);
    }
  });
  if (resourceType === "screen" && snap.screenFlow && (snap.screenFlow.position !== undefined || snap.screenFlow.transitionPositions)) {
    const dataRoot = await resolveDataRoot(root);
    let pos: Rec = {};
    void dataRoot;
    // いまの配置 (1 件 1 ファイルの形ではまとめたもの。#1831)。無ければ作る
    const read = await readScreenFlowPositions(root).catch(() => null);
    if (isRec(read)) pos = read;
    const readBase = isRec(read) ? structuredClone(read) : undefined;
    const positions: Rec = isRec(pos.positions) ? { ...pos.positions } : {};
    const trans: Rec = isRec(pos.transitions) ? { ...pos.transitions } : {};
    let changed = false;
    if (snap.screenFlow.position !== undefined && !(resourceId in positions)) { positions[resourceId] = snap.screenFlow.position; changed = true; out.positionRestored = true; }
    for (const [id, p] of Object.entries(snap.screenFlow.transitionPositions ?? {})) {
      if ((out.transitionsRestored ?? []).includes(id) && !(id in trans)) { trans[id] = p; changed = true; }
    }
    if (changed) await writeScreenFlowPositions({ ...pos, positions, transitions: trans, updatedAt: new Date().toISOString() }, root, readBase ? { base: readBase } : {});
  }
  return out;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** 指定の項目を取り出す。原本に無い項目も undefined のまま残す (一覧の要約から消すため。syncRegistryEntry) */
/**
 * 一覧 (harmony.json の entities.<種類>) に載せる要約。画面・MCP の保存 (tableStore の syncTableMeta・processFlowStore の
 * syncProcessFlowMeta・pageLayoutStore の syncPageLayoutMeta など) と同じ項目。項目を変えるときは、そちらと合わせる
 */
const REGISTRY: Record<string, { key: string; kind: "screen" | "table" | "processFlow" | "view" | "viewDefinition" | "sequence" | "pageLayout" }> = {
  // 画面の設計 (項目と部品の木) の保存のあとも、一覧の要約 (名前・更新日時・デザインあり) をそろえる (#1803)
  "screen-item": { key: "screens", kind: "screen" },
  "table": { key: "tables", kind: "table" },
  "process-flow": { key: "processFlows", kind: "processFlow" },
  "view": { key: "views", kind: "view" },
  "view-definition": { key: "viewDefinitions", kind: "viewDefinition" },
  "sequence": { key: "sequences", kind: "sequence" },
  "page-layout": { key: "pageLayouts", kind: "pageLayout" },
};

/**
 * 保存した (書き戻した) 設計の要約を、一覧 (harmony.json) の項目へ反映する (一覧に載っている項目だけ。並び番号は保つ)。業務フロー・帳票は、一覧に載らない。
 * 対象: テーブル・処理フロー・ビュー・ビュー定義・シーケンス・ページレイアウト。画面の項目 (screen-item) は、一覧の要約に項目から作る値が無いので対象外。
 * 版の書き戻しと、編集セッションの保存 (画面の「保存」。editSessionService) から呼ぶ。要約が変わらないときは harmony.json を書かない (#1627)
 */
export async function syncRegistryEntry(root: string, resourceType: string, id: string): Promise<void> {
  const r = REGISTRY[resourceType];
  if (!r) return;
  await withProjectLock(root, async () => { // 読んで書く間に、他の更新が入って消えないように (#1591)
    const project = await readProject(root);
    if (!isRecord(project) || !isRecord(project.entities) || !Array.isArray(project.entities[r.key])) return;
    const list = project.entities[r.key] as unknown[];
    const idx = list.findIndex((e) => isRecord(e) && e.id === id);
    if (idx < 0) return;
    const saved = await readEntityReadOnly(r.kind, id, root);
    if (!isRecord(saved)) return;
    const cur = list[idx] as Record<string, unknown>;
    const summary = summaryOfData(r.key, saved) ?? {};
    if (Object.entries(summary).every(([k, v]) => JSON.stringify(cur[k]) === JSON.stringify(v))) return; // 変わらない: 書かない
    // ファイルから作る欄 (更新日時・数など) は、書き込みの共通の所 (writeJSON) が、いつもファイルの値にする (#1803)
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
