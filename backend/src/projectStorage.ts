/**
 * projectStorage.ts
 * ファイルベースのプロジェクトデータ永続化ユーティリティ。
 *
 * #671 以降、active workspace path は `workspaceState` モジュールが保持する。
 * #700 R-2: LEGACY_CLIENT_ID / 後方互換 wrapper を完全削除。
 * 全 public 関数は `root: string` を必須引数として受け取る。
 * 呼び出し側は `resolveRoot(clientId)` で per-session root を解決してから渡す。
 * active 未選択時は WorkspaceUnsetError を throw する。
 *
 * #851 R-2: path resolve を root ベースから root + dataDir ベースに改修。
 * - harmony.json (workspace marker) は workspace folder root 直下 (dataDir 外)
 * - 全リソースデータは <root>/<dataDir>/ 配下に格納
 * - resolveDataRoot(root) が on-demand で harmony.json を読み dataDir を解決する
 * - ensureDataDir(root, dataDirVal) で呼び出し側が dataDir 値を渡す設計
 */
import { readConventionsMerged, writeConventions as writeConventionsStore } from "./conventionsStorage.js";
import { backupBeforeOverwrite, backupBeforeRemove } from "./fileBackup.js";
import { explainWriteError } from "./writeErrors.js";
import fs from "fs/promises";
import fsSync from "fs";
import path from "path";
import crypto from "node:crypto";
import { logWarn } from "./serverLog.js";
import {
  EXTENSION_DB_OPERATIONS_DEF, EXTENSION_FIELD_TYPES_DEF, EXTENSION_RESPONSE_TYPES_DEF, EXTENSION_STEPS_DEF, EXTENSION_TRIGGERS_DEF, type CollectionSplitDef,
} from "@harmony/shared";
import { DOC_CONFLICT_MARK, DOC_EXISTS_MARK, ER_LAYOUT_DEF, SCREEN_FLOW_POSITIONS_DEF, applyScreenEditorSave, attachEntityListsBase, isEntityListsSplit, snapshotEntityLists } from "@harmony/shared";
import { synthesizeEntityLists, takeEntityListsWriteReport } from "./registryFiles.js";
import { isCollectionSplitAt, readCollectionDoc, readCollectionRecords, withCollectionLock, withSplitTransitions, writeCollectionDoc } from "./collectionStorage.js";
import { assertEntityId } from "./security/idValidator.js";
import { workspaceContextManager } from "./workspaceState.js";
import { assertPathContained } from "./security/idValidator.js";
import { expectationFor, guardedFileRemove, unlinkIfExists, unlinkLocked } from "./writeExpectations.js";
export {
  DocConflictError,
  DocExistsError,
  assertBusinessFlowShape,
  assertReportShape,
  readBusinessFlow,
  listBusinessFlowsDetailed,
  listBusinessFlows,
  writeBusinessFlow,
  deleteBusinessFlow,
  readReport,
  listReportsDetailed,
  listReports,
  writeReport,
  deleteReport,
  renameBusinessFlowRefsInProject,
  renameReportRefsInProject,
  type DocWriteOpts,
} from "./docStore.js";
import {
  SCHEMAS_DIR, actionsDir, businessFlowsDir, catalogsDir, conventionsDir, conventionsFile, ensureDataDir, ensureDataDirFromRoot, erLayoutFile, extensionsDir,
  externalCatalogsFile, fileExists, genericDefinitionsDir, harmonyFile, layoutComponentsDir, layoutComponentsFile, pageLayoutsDir, processFlowsDir, readJSON, reportsDir,
  resolveDataRoot, resolveRoot, screenFlowPositionsFile, screenItemsDir, screensDir, sequencesDir, tablesDir, viewDefsDir, viewsDir, withFileLock, withProjectLock, writeJSON,
  assertEntityFileRemovable, setEntityListsScreenFactory,
} from "./storageCore.js";
export {
  actionsDir, conventionsFile, ensureDataDir, erLayoutFile, extensionsDir, externalCatalogsFile, harmonyFile, layoutComponentsDir, layoutComponentsFile,
  resolveDataRoot, resolveRoot, screenFlowPositionsFile,
} from "./storageCore.js";

import {
  deflateDesignComponents,
  deleteDesignComponentCompanions,
  inflateDesignComponents,
} from "./designPayloadStorage.js";
import { EXTENSION_FILE_NAMES, stripValidatorMarkers, validateExtensionFile, type ExtensionFileKind } from "./projectStorageSchema.js";
export { validateEntitySchema, validateDocSchema, validateGenericDefinitionSchema, DOC_SCHEMA_FILES, type DocSchemaKind, type EntityKind, type ExtensionFileKind } from "./projectStorageSchema.js";
import { stableSchemaRef } from "./designFileFormat.js";
import {
  ensureUniqueEntityId, ensureUniqueOnCreate, entityDirOf, entityFilePathFor, deriveStableUuid, listExistingEntityIds, preserveOrAssignUuid, projectSaltFor,
  readEntityAndEnsureUuid, type TopLevelEntityKind,
} from "./projectStorageEntityId.js";
export { createEntityExclusive, ENTITY_EXISTS_MARK, entityFileExists, deriveStableUuid, ensureUniqueEntityId, entityDirOf, listExistingEntityIds, projectSaltFor, type TopLevelEntityKind } from "./projectStorageEntityId.js";
export {
  deleteLayoutComponent, findLayoutComponentUsages, readLayoutComponents, upsertLayoutComponent,
  readLayoutComponentsStore, readLayoutComponentSources, layoutComponentTarget, layoutComponentFile, layoutComponentsStorageModeOf,
  migrateLayoutComponentsStorage, LayoutComponentsBothFormsError, BOTH_FORMS_REFUSAL,
  type LayoutComponentsMigrationReport, type LayoutComponentsStorageTarget,
} from "./projectStorageLayoutComponents.js";

// path 解決・データフォルダの配置・JSON の読み書きは storageCore.ts に分けた (下で import / 再 export する)

/** スキーマルートディレクトリ: backend/src/ から 2 段上がって schemas/ */

/**
 * 画面のファイルに書く $schema。以前は schemas/ への相対の道を計算していたので、作業フォルダ・配布の image (/app/schemas) など、
 * 置き場所で深さが変わり、中身でない差分が出ていた (#1803)。渡された中身が画面のスキーマを指していればそのまま、無ければスキーマの $id
 */
function screenSchemaRef(dataRoot: string, incoming?: unknown): string {
  return stableSchemaRef("screen.v3.schema.json", incoming, path.join(screensDir(dataRoot), "_.json"));
}

/**
 * 設計の実体を、**読むだけ**で一覧にする (uuid の補完や形式の移行などの書き込みをしない。ディレクトリも作らない)。
 * 検索・設計書の入力など、「開いただけ・打っただけ」で呼ばれる読み出し用。`.design.json` は含めない。
 * 処理フローは、古い配置 (`actions/`) も含む (同じ id は新しい配置が優先)。
 */
export async function listEntitiesReadOnly(kind: TopLevelEntityKind, root: string): Promise<unknown[]> {
  let dataRoot: string;
  try { dataRoot = await resolveDataRoot(root); } catch { return []; }
  const dirs = kind === "processFlow" ? [actionsDir(dataRoot), processFlowsDir(dataRoot)] : [entityDirOf(kind, dataRoot)];
  const byKey = new Map<string, unknown>();
  for (const dir of dirs) {
    let files: string[];
    try { files = await fs.readdir(dir); } catch { continue; }
    for (const f of files.sort()) {
      if (!f.endsWith(".json") || f.endsWith(".design.json")) continue;
      let data = await readJSON<unknown>(path.join(dir, f));
      if (!isRecord(data)) continue;
      // 旧形式の画面は、メモリ上で現在の形に変換して返す (ファイルは書き換えない)
      if (kind === "screen" && isLegacyGrapesScreen(data)) data = (await migrateScreenIfNeeded(f.replace(/\.json$/, ""), root, false)) ?? data;
      if (!isRecord(data)) continue;
      const id = kind === "processFlow" ? (isRecord(data.meta) ? data.meta.id : undefined) ?? data.id : data.id;
      byKey.set(typeof id === "string" ? id : f.replace(/\.json$/, ""), data);
    }
  }
  return [...byKey.values()];
}

/** 汎用定義 (種類ごと) を、読むだけで一覧にする (ディレクトリも作らない) */
export async function listGenericDefinitionsReadOnly(root: string, kind: string): Promise<unknown[]> {
  let dataRoot: string;
  try { dataRoot = await resolveDataRoot(root); } catch { return []; }
  let files: string[];
  try { files = await fs.readdir(genericDefinitionsDir(dataRoot, kind)); } catch { return []; }
  const out: unknown[] = [];
  for (const f of files.sort()) {
    if (!f.endsWith(".json")) continue;
    const data = await readJSON<unknown>(path.join(genericDefinitionsDir(dataRoot, kind), f));
    if (isRecord(data)) out.push(data);
  }
  return out;
}

/** 1 件を、読むだけで読む (書き込まない)。処理フローは古い配置も探す。無ければ null */
export async function readEntityReadOnly(kind: TopLevelEntityKind, id: string, root: string): Promise<unknown | null> {
  let dataRoot: string;
  try { dataRoot = await resolveDataRoot(root); } catch { return null; }
  const candidates = [entityFilePathFor(kind, dataRoot, id), ...(kind === "processFlow" ? [path.join(actionsDir(dataRoot), `${id}.json`)] : [])];
  for (const p of candidates) {
    const data = await readJSON<unknown>(p);
    if (!isRecord(data)) continue;
    // 旧形式の画面は、メモリ上で現在の形に変換して返す (ファイルは書き換えない)
    if (kind === "screen" && isLegacyGrapesScreen(data)) return (await migrateScreenIfNeeded(id, root, false)) ?? data;
    return data;
  }
  return null;
}

/**
 * 画面の id を、旧形式 (GrapesJS) と旧配置 (`<id>.design.json` / `screen-items/<id>.json` だけが残っていて、実体 `<id>.json` が無い)
 * も含めて返す。旧配置の画面は、読み出しでは実体に変換して扱う (書かない) ので、「ある画面」として数える。
 */
export async function listScreenIdsIncludingLegacy(root: string): Promise<string[]> {
  const ids = new Set(await listExistingEntityIds("screen", root).catch(() => [] as string[]));
  let dataRoot: string;
  try { dataRoot = await resolveDataRoot(root); } catch { return [...ids]; }
  for (const [dir, suffix] of [[screensDir(dataRoot), ".design.json"], [screenItemsDir(dataRoot), ".json"]] as const) {
    try { for (const f of await fs.readdir(dir)) if (f.endsWith(suffix) && !f.startsWith(".")) ids.add(f.slice(0, -suffix.length)); } catch { /* 無い */ }
  }
  return [...ids];
}

/** 設計の実体ファイル (`<種類の dir>/<id>.json`) の更新時刻 (ms)。無ければ null。「最近編集したもの」用 */
export async function entityFileMtime(kind: TopLevelEntityKind, id: string, root: string): Promise<number | null> {
  try {
    const dataRoot = await resolveDataRoot(root);
    const st = await fs.stat(entityFilePathFor(kind, dataRoot, id));
    return st.mtimeMs;
  } catch {
    return null;
  }
}

/**
 * harmony.json を読み込み（存在しない場合は null）。
 * 一覧を持たない形 (#1829) では、7 種類の一覧を各設計のファイルから作って entities に入れて返す (読む側は形を気にしない)。
 * どちらの形でも、読んだときの一覧の写し (ENTITY_LISTS_BASE) を付ける: 同じ値を一覧の保存 (writeProject) に渡すと、
 * 読んだときから変えた欄・並びだけを設計のファイルへ書く (registryFiles.ts)
 */
export async function readProject(root: string): Promise<unknown | null> {
  const file = await readJSON<unknown>(harmonyFile(root));
  if (!isRecord(file)) return file;
  // 画面の遷移を 1 本 1 ファイルにした形 (#1831) では、遷移のファイルから entities.screenTransitions を作って入れる
  const raw = await withSplitTransitions(file, root) as Record<string, unknown>;
  if (isEntityListsSplit(raw) && typeof raw.dataDir === "string" && raw.dataDir) {
    return (await synthesizeEntityLists(raw, root, path.join(root, raw.dataDir))).project;
  }
  return attachEntityListsBase(raw, snapshotEntityLists(raw));
}

/** harmony.json を、ファイルのそのままの中身で読む (一覧を作らない)。中身の文字列を書き換えて書く道 (改名など) が使う */
export async function readProjectRaw(root: string): Promise<unknown | null> {
  return readJSON<unknown>(harmonyFile(root));
}

/** harmony.json を書き込み */
export async function writeProject(project: unknown, root: string): Promise<{ warnings: string[] }> {
  const r = root;
  const projFile = harmonyFile(r);
  const next = project as Record<string, unknown>;
  if (next.schemaVersion === "v3") {
    const current = await readJSON<Record<string, unknown>>(projFile);
    if (current && current.schemaVersion !== "v3") {
      const ts = new Date().toISOString().replace(/[:.]/g, "-");
      await fs.copyFile(projFile, `${projFile}.bak.${ts}`);
    }
  }
  await writeJSON(projFile, project);
  // 一覧の保存を設計のファイルへの直しにしたときの知らせ (読んだときの一覧が分からず書かなかった違いなど。#1829)
  return { warnings: takeEntityListsWriteReport(r)?.warnings ?? [] };
}

// 一覧にだけある画面の行 (画面フローで足した画面) から、画面のファイルを作る。一覧を持たない形の一覧の保存が使う (#1829)。
// 中身は、前の形で画面の実体が無いときに一覧の行から作る既定の画面と同じ
export async function createScreenFromListRow(root: string, row: Record<string, unknown>): Promise<void> {
  const id = typeof row.id === "string" ? row.id : "";
  if (!id) return;
  assertEntityId(id, "screenId");
  const dataRoot = await ensureDataDirFromRoot(root);
  const file = path.join(screensDir(dataRoot), `${id}.json`);
  assertPathContained(file, dataRoot);
  if (await fileExists(file)) return;
  const entity = buildDefaultScreenEntity(id, row, [], dataRoot);
  // 用途 (ガジェット)・ページレイアウトも一覧の行の値を写す (前の形の既定の画面は写していなかった)
  // 用途の既定の値 (page) は書かない (ファイルに無いのと同じ意味。差分を増やさない)
  for (const k of ["purpose", "pageLayoutId"] as const) if (typeof row[k] === "string" && row[k] && !(k === "purpose" && row[k] === "page")) entity[k] = row[k];
  await preserveOrAssignUuid("screen", entity, file);
  await writeJSON(file, entity);
}
setEntityListsScreenFactory(createScreenFromListRow);

/** ファイルとフォルダ (自身と、直下の .json) のいちばん新しい更新時刻。どれも無ければ null */
async function newestMtime(files: string[], dirs: string[]): Promise<number | null> {
  const times: number[] = [];
  for (const p of [...files, ...dirs]) { const st = await fs.stat(p).catch(() => null); if (st) times.push(st.mtimeMs); }
  for (const d of dirs) for (const n of (await fs.readdir(d).catch((): string[] => [])).filter((x) => x.endsWith(".json"))) { const st = await fs.stat(path.join(d, n)).catch(() => null); if (st) times.push(st.mtimeMs); }
  return times.length ? Math.max(...times) : null;
}

/** 各種データファイルの更新時刻を取得（存在しないなら null） */
export async function getFileMtime(kind: string, root: string, id?: string): Promise<number | null> {
  const r = root;
  let filePath: string | null;
  if (kind === "project") {
    filePath = harmonyFile(r);
    // 画面の遷移を 1 本 1 ファイルにした形 (#1831): 遷移のフォルダの中のいちばん新しい更新時刻も見る (フォルダ自身も見る: 消したとき)
    const dataRoot = await resolveDataRoot(r).catch(() => null);
    if (dataRoot && await fileExists(path.join(dataRoot, "screen-transitions"))) {
      return newestMtime([filePath], [path.join(dataRoot, "screen-transitions")]);
    }
  } else if (kind === "erLayout") {
    const dataRoot = await resolveDataRoot(r).catch(() => null);
    if (!dataRoot) return null;
    // ER 図の配置を 1 つ 1 ファイルにした形 (#1831): er-layout/ の集まりのフォルダの中のいちばん新しい更新時刻も見る
    const dir = path.join(dataRoot, "er-layout");
    return newestMtime([erLayoutFile(dataRoot), dir], [path.join(dir, "positions"), path.join(dir, "logical-relations")]);
  } else {
    const dataRoot = await resolveDataRoot(r).catch(() => null);
    if (!dataRoot) return null;
    // 独自部品は 2 つの形 (#1801)。新しい形のフォルダがあれば、その中のいちばん新しい更新時刻 (フォルダ自身も見る: 消したとき)
    if (kind === "layoutComponents") {
      const dir = layoutComponentsDir(dataRoot);
      const times: number[] = [];
      for (const p of [layoutComponentsFile(dataRoot), dir]) { const st = await fs.stat(p).catch(() => null); if (st) times.push(st.mtimeMs); }
      const names = await fs.readdir(dir).catch((): string[] => []);
      for (const n of names.filter((x) => x.endsWith(".json"))) { const st = await fs.stat(path.join(dir, n)).catch(() => null); if (st) times.push(st.mtimeMs); }
      return times.length ? Math.max(...times) : null;
    }
    // 規約は 2 つの形 (#1830)。1 件 1 ファイルの区分のフォルダがあれば、その中のいちばん新しい更新時刻 (フォルダ自身も見る: 消したとき)
    if (kind === "conventions") {
      const dir = conventionsDir(dataRoot);
      const times: number[] = [];
      for (const p of [conventionsFile(dataRoot), dir]) { const st = await fs.stat(p).catch(() => null); if (st) times.push(st.mtimeMs); }
      for (const d of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (!d.isDirectory() || d.name.startsWith(".")) continue;
        const sub = path.join(dir, d.name);
        const st = await fs.stat(sub).catch(() => null); if (st) times.push(st.mtimeMs);
        for (const n of (await fs.readdir(sub).catch((): string[] => [])).filter((x) => x.endsWith(".json"))) { const fst = await fs.stat(path.join(sub, n)).catch(() => null); if (fst) times.push(fst.mtimeMs); }
      }
      return times.length ? Math.max(...times) : null;
    }
    filePath = resolveDataFile(kind, dataRoot, id);
  }
  if (!filePath) return null;
  try {
    const stat = await fs.stat(filePath);
    return stat.mtimeMs;
  } catch {
    return null;
  }
}

function resolveDataFile(kind: string, dataRoot: string, id?: string): string | null {
  let filePath: string | null = null;
  switch (kind) {
    case "erLayout": filePath = erLayoutFile(dataRoot); break;
    case "layoutComponents": filePath = layoutComponentsFile(dataRoot); break;
    case "conventions": filePath = conventionsFile(dataRoot); break;
    case "screen": filePath = id ? path.join(screensDir(dataRoot), `${id}.design.json`) : null; break;
    case "screenEntity": filePath = id ? path.join(screensDir(dataRoot), `${id}.json`) : null; break;
    case "table": filePath = id ? path.join(tablesDir(dataRoot), `${id}.json`) : null; break;
    case "processFlow": filePath = id ? path.join(actionsDir(dataRoot), `${id}.json`) : null; break;
    case "screenItems": filePath = id ? path.join(screenItemsDir(dataRoot), `${id}.json`) : null; break;
    case "sequence": filePath = id ? path.join(sequencesDir(dataRoot), `${id}.json`) : null; break;
    case "view": filePath = id ? path.join(viewsDir(dataRoot), `${id}.json`) : null; break;
    case "viewDefinition": filePath = id ? path.join(viewDefsDir(dataRoot), `${id}.json`) : null; break;
    case "pageLayout": filePath = id ? path.join(pageLayoutsDir(dataRoot), `${id}.json`) : null; break;
    case "businessFlow": filePath = id ? path.join(businessFlowsDir(dataRoot), `${id}.json`) : null; break;
    case "report": filePath = id ? path.join(reportsDir(dataRoot), `${id}.json`) : null; break;
    default: return null;
  }
  // S-002: path containment check (defense-in-depth)
  if (filePath !== null) {
    assertPathContained(filePath, dataRoot);
  }
  return filePath;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 旧形式 (GrapesJS) の画面か (`pages` / `frames` / `component` / `styles` を持つ)。旧形式は、保存するまでファイルのまま残る */
export function isLegacyGrapesScreen(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return Array.isArray(value.pages) || "frames" in value || "component" in value || "styles" in value;
}

/**
 * `$schema` 文字列が指定された schema ファイル (basename 一致) を参照しているかを判定する (#1142)。
 *
 * 相対パス (`../schemas/v3/screen.v3.schema.json`)、絶対パス、
 * URL 形式 ($id: `https://raw.githubusercontent.com/.../schemas/v3/screen.v3.schema.json`)、
 * 直接 filename (`screen.v3.schema.json`) のいずれも last segment 比較で許容する。
 * クエリ文字列・fragment が末尾に付くケースは除去してから比較する。
 *
 * 旧 `endsWith("schemas/v3/screen.v3.schema.json")` 文字列マッチは schema rename / 移動 /
 * `$id` 形式変更 (例: github raw URL 化) で silent break するため robust 化した。
 */
function matchesSchemaBasename(schemaStr: string, expectedBasename: string): boolean {
  if (!schemaStr) return false;
  // strip query/fragment
  const cleaned = schemaStr.split(/[?#]/)[0];
  // POSIX basename (URL / Linux 相対パス 両対応)、Windows 区切り も念のため対応
  const basename = cleaned.replace(/\\/g, "/").split("/").pop() ?? "";
  return basename === expectedBasename;
}

function isScreenEntity(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const schemaStr = typeof value.$schema === "string" ? value.$schema : "";
  return matchesSchemaBasename(schemaStr, "screen.v3.schema.json") || (
    typeof value.kind === "string" &&
    typeof value.path === "string" &&
    ("items" in value || "design" in value || "id" in value)
  );
}

function getScreenEntry(project: unknown, screenId: string): Record<string, unknown> | null {
  if (!isRecord(project)) return null;
  const entities = isRecord(project.entities) ? project.entities : null;
  const v3Screens = Array.isArray(entities?.screens) ? entities.screens : null;
  const legacyScreens = Array.isArray(project.screens) ? project.screens : null;
  const screens = v3Screens ?? legacyScreens ?? [];
  const found = screens.find((s) => isRecord(s) && s.id === screenId);
  return isRecord(found) ? found : null;
}

function extractItems(value: unknown): unknown[] {
  return isRecord(value) && Array.isArray(value.items) ? value.items : [];
}

function buildDefaultScreenEntity(
  screenId: string,
  entry: Record<string, unknown> | null,
  items: unknown[],
  dataRoot: string,
  /** 指定すると、uuid が無いとき乱数ではなく、種類 + id から決めた値 (deriveStableUuid) にする。旧形式の読み出し (書かない) で、何度読んでも同じ値にするため */
  uuidSalt?: string,
  /** 指定すると、更新日時の既定を、現在時刻ではなくこの時刻にする (旧形式の読み出しで、読むたびに値が変わらないように、旧ファイルの更新時刻を使う) */
  fixedTime?: string,
): Record<string, unknown> {
  const ts = fixedTime ?? new Date().toISOString();
  const updatedAt = typeof entry?.updatedAt === "string" ? entry.updatedAt : ts;
  // #1294 I-2 (review fix Should-fix #1, RFC #1284): entry に uuid があれば継承、
  // 無ければここで採番する。_migrateScreenCore の writeJSON 経路は preserveOrAssignUuid を
  // bypass するため、buildDefaultScreenEntity 側で uuid を必ず付与しておく必要がある。
  const uuid =
    typeof entry?.uuid === "string" && entry.uuid.length > 0
      ? entry.uuid
      : uuidSalt !== undefined ? deriveStableUuid("screen", screenId, uuidSalt) : crypto.randomUUID();
  return {
    $schema: screenSchemaRef(dataRoot),
    id: screenId,
    uuid,
    name: typeof entry?.name === "string" && entry.name ? entry.name : screenId,
    ...(typeof entry?.description === "string" && entry.description ? { description: entry.description } : {}),
    ...(typeof entry?.maturity === "string" ? { maturity: entry.maturity } : {}),
    createdAt: typeof entry?.createdAt === "string" ? entry.createdAt : updatedAt,
    updatedAt,
    kind: typeof entry?.kind === "string" && entry.kind ? entry.kind : "other",
    path: typeof entry?.path === "string" ? entry.path : "",
    ...(typeof entry?.groupId === "string" ? { groupId: entry.groupId } : {}),
    items,
  };
}

/** per-(dataRoot, screenId) の in-flight migration を 1 つに集約する Promise キャッシュ。
 * key を dataRoot::screenId にすることで、workspace 切替後も別 root の migration と独立に動く。 */
const _inflightMigrations = new Map<string, Promise<Record<string, unknown> | null>>();

/**
 * 画面の旧形式 (GrapesJS) / 旧配置 (screen-items/) を、現在の形 (画面の実体 `<id>.json`) にそろえる。
 *
 * persist が false (読み出し) のときは、メモリ上で変換した結果を返すだけで、ファイルを書き換えない
 * (画面を開いただけ・一覧を見ただけで原本が変わらない。AGENTS.md 必ず守ること 4)。
 * persist が true (保存・削除など、これから書き込む操作) のときだけ、旧形式を `<id>.design.json` へ退避して実体を書く。
 */
async function _migrateScreenCore(screenId: string, root: string, persist: boolean): Promise<Record<string, unknown> | null> {
  const dataRoot = persist ? await ensureDataDirFromRoot(root) : await resolveDataRoot(root);
  const entityPath = path.join(screensDir(dataRoot), `${screenId}.json`);
  const designPath = path.join(screensDir(dataRoot), `${screenId}.design.json`);
  const legacyItemsPath = path.join(screenItemsDir(dataRoot), `${screenId}.json`);
  const current = await readEntityAndEnsureUuid("screen", entityPath);
  // 読み出し (書かない) のときの日時は、旧ファイルの更新時刻にする (読むたびに「いま」へ変わらないように)。旧形式のときだけ調べる
  const legacyTimeOf = async (): Promise<string | undefined> => {
    if (persist) return undefined;
    for (const f of [entityPath, designPath, legacyItemsPath]) {
      try { return new Date((await fs.stat(f)).mtimeMs).toISOString(); } catch { /* 次 */ }
    }
    return undefined;
  };

  if (isScreenEntity(current) && !isLegacyGrapesScreen(current)) {
    return current as Record<string, unknown>;
  }

  if (isLegacyGrapesScreen(current)) {
    if (persist) {
      try {
        await guardedFileRemove(entityPath, () => fs.rename(entityPath, designPath)); // 書き込みと同じ鍵で動かす
        // この呼び出しの中で動かした (旧形式を退避した) ので、置き換えの道具の期待の版を「ファイルが無い」に合わせる (#1797。
        // 合わせないと、続けて書く実体が「ほかの書き込みで変わった」と断られ、退避だけが残る)
        const exp = expectationFor(entityPath);
        if (exp) exp.version = null;
      } catch {
        await writeJSON(designPath, current);
      }
    }
    const project = await readProject(root);
    const itemsFile = await readJSON<unknown>(legacyItemsPath);
    const entity = buildDefaultScreenEntity(screenId, getScreenEntry(project, screenId), extractItems(itemsFile), dataRoot, await projectSaltFor(entityPath), await legacyTimeOf());
    if (persist) {
      await writeJSON(entityPath, entity);
      try { await unlinkLocked(legacyItemsPath); } catch { /* ignore */ }
    }
    return entity;
  }

  const design = await readJSON<unknown>(designPath);
  const itemsFile = await readJSON<unknown>(legacyItemsPath);
  if (design || itemsFile) {
    const project = await readProject(root);
    const entity = buildDefaultScreenEntity(screenId, getScreenEntry(project, screenId), extractItems(itemsFile), dataRoot, await projectSaltFor(entityPath), await legacyTimeOf());
    if (persist) {
      await writeJSON(entityPath, entity);
      try { await unlinkLocked(legacyItemsPath); } catch { /* ignore */ }
    }
    return entity;
  }

  return null;
}

async function migrateScreenIfNeeded(screenId: string, root: string, persist = false): Promise<Record<string, unknown> | null> {
  const key = `${root}::${screenId}::${persist ? "w" : "r"}`;
  const existing = _inflightMigrations.get(key);
  if (existing) return existing;

  const promise = _migrateScreenCore(screenId, root, persist).finally(() => {
    _inflightMigrations.delete(key);
  });
  _inflightMigrations.set(key, promise);
  return promise;
}

/** 拡張の種類 → 1 件 1 ファイルの形の決まり (#1832。印が付いた種類は extension-entries/<種類>/<名前>.json から読み書きする) */
export const EXTENSION_SPLIT_DEFS: Record<ExtensionFileKind, CollectionSplitDef> = {
  steps: EXTENSION_STEPS_DEF, fieldTypes: EXTENSION_FIELD_TYPES_DEF, triggers: EXTENSION_TRIGGERS_DEF, dbOperations: EXTENSION_DB_OPERATIONS_DEF, responseTypes: EXTENSION_RESPONSE_TYPES_DEF,
};

/** 拡張の種類のファイル 1 つ (前の形はファイルのまま、1 件 1 ファイルの形はまとめた全体。無ければ null) */
export async function readExtensionFile(type: ExtensionFileKind, root: string): Promise<unknown | null> {
  const split = await readCollectionRecords(EXTENSION_SPLIT_DEFS[type], root);
  if (split.split) return split.doc;
  return readJSON<unknown>(path.join(extensionsDir(await resolveDataRoot(root)), EXTENSION_FILE_NAMES[type]));
}

/** data/extensions/*.json を生 JSON バンドルとして読み込み (#444)。1 件 1 ファイルの形の種類は、1 件ずつのファイルからまとめる (#1832) */
export async function readExtensionsBundle(root: string): Promise<Record<ExtensionFileKind, unknown | null>> {
  const r = root;
  await ensureDataDirFromRoot(r);
  const entries = await Promise.all(
    (Object.keys(EXTENSION_FILE_NAMES) as ExtensionFileKind[]).map(async (kind) => [kind, await readExtensionFile(kind, r)] as const),
  );
  return Object.fromEntries(entries) as Record<ExtensionFileKind, unknown | null>;
}

/** 拡張のファイルの中の 1 件ずつの名前 (工程・応答の型はキー、項目の型は kind、きっかけ・DB 操作は value) */
export function extensionEntryNames(type: ExtensionFileKind, doc: unknown): string[] {
  if (!isRecord(doc)) return [];
  const body = doc[type];
  if (type === "steps" || type === "responseTypes") return isRecord(body) ? Object.keys(body) : [];
  const field = type === "fieldTypes" ? "kind" : "value";
  return Array.isArray(body) ? body.filter(isRecord).map((x) => String(x[field])) : [];
}

/** data/extensions/{type}.json を単体書き込み (validation 付き、broadcast コールバック対応) (#455) */
export async function writeExtensionsFile(
  type: ExtensionFileKind,
  content: unknown,
  root: string,
  options?: { onAfterWrite?: () => void; skipValidation?: boolean },
): Promise<void> {
  const r = root;
  const dataRoot = await ensureDataDirFromRoot(r);
  if (!options?.skipValidation) {
    await validateExtensionFile(type, content);
  }
  const file = path.join(extensionsDir(dataRoot), EXTENSION_FILE_NAMES[type]);
  const def = EXTENSION_SPLIT_DEFS[type];
  // どちらの形でも、この種類の鍵の中で書く (保存の形を移す命令が終わるのを待ってから取る。移す最中に前の形のファイルへ書くと、
  // 移す命令が前の形のファイルの集まりを空にするときに、書いた 1 件が消える。#1832 の本物の backend の試しで見つけた)
  await withCollectionLock(def, r, async () => {
    // 1 件 1 ファイルの形 (#1832): 変わった 1 件のファイルだけを書き、無くなった 1 件のファイルを消す (消す前の中身は版に残る)。両方の形なら断る
    if (await isCollectionSplitAt(def, r)) {
      // 読めない・形の違う 1 件のファイルがあるときは書かない (承認・点検の設定と同じ。同じ名前の 1 件を足すと、壊れたファイルを黙って上書きするため)
      const cur = await readCollectionRecords(def, r, { clone: false });
      if (cur.split && cur.problems.length) throw new Error(`${def.label}の 1 件のファイルに読めないものがあるため、書き換えません。ファイルを直してください: ${cur.problems.join(" / ")}`);
      await writeCollectionDoc(def, content, r);
      return;
    }
    // 拡張の 1 件を外す書き込み (画面の拡張の保存・MCP の remove_extension など) は、ファイルの一部を消す。
    // 消す共通の関数 (unlinkLocked) を通らないので、ここで、消す前のいまの内容を版に残す。残せなかったら投げる (書かない。#1798)
    const prev = await readJSON<unknown>(file);
    const before = extensionEntryNames(type, prev);
    if (before.length) {
      const after = new Set(extensionEntryNames(type, content));
      if (before.some((n) => !after.has(n))) await backupBeforeRemove(file);
    }
    await writeJSON(file, content);
  });
  options?.onAfterWrite?.();
}

/** screens/{screenId}.json を読み込み */
export async function readScreen(screenId: string, root: string): Promise<unknown | null> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  const filePath = path.join(screensDir(dataRoot), `${screenId}.design.json`);
  assertPathContained(filePath, dataRoot); // defense-in-depth
  await migrateScreenIfNeeded(screenId, r);
  let data = await readJSON<unknown>(filePath);
  if (data === null) {
    // 旧形式の画面は、保存するまで `<id>.json` に旧形式のまま残っている (読み出しでは書き換えない)
    const entity = await readJSON<unknown>(path.join(screensDir(dataRoot), `${screenId}.json`));
    if (isLegacyGrapesScreen(entity)) data = entity;
  }
  if (data === null) return null;
  return inflateDesignComponents(data, screensDir(dataRoot));
}

/** screens/{screenId}.json を書き込み
 *
 * schema 違反があっても書き込める (throw しない。draft-state policy)。違反は原本に記録せず、
 * 過去の validator マーカー (authoring.markers の kind='validator') は取り除く。違反は読み込み時に
 * `collectSchemaIssues` が検査して「要確認」に出す。
 */
export async function writeScreen(screenId: string, data: unknown, root: string): Promise<void> {
  const r = root;
  const dataRoot = await ensureDataDirFromRoot(r);
  assertPathContained(path.join(screensDir(dataRoot), `${screenId}.design.json`), dataRoot); // defense-in-depth
  // #1294 I-2 review Must-fix #1: 新規 create (entity .json 不在) のとき uniqueness check
  await ensureUniqueOnCreate("screen", screenId, path.join(screensDir(dataRoot), `${screenId}.json`), r);
  let entity = await migrateScreenIfNeeded(screenId, r, true);
  if (!entity) {
    const project = await readProject(r);
    entity = buildDefaultScreenEntity(screenId, getScreenEntry(project, screenId), [], dataRoot);
  }
  entity = {
    ...entity,
    $schema: screenSchemaRef(dataRoot, entity.$schema),
    updatedAt: new Date().toISOString(),
    design: {
      ...(isRecord(entity.design) ? entity.design : {}),
      designFileRef: `${screenId}.design.json`,
    },
  };
  // #1294 I-2: uuid preserve / 採番 (entity 側の .json に uuid を持つ。.design.json は GrapesJS HTML のため uuid 不要)
  await preserveOrAssignUuid("screen", entity, path.join(screensDir(dataRoot), `${screenId}.json`));
  stripValidatorMarkers(entity);
  const sDir = screensDir(dataRoot);
  await writeJSON(path.join(sDir, `${screenId}.json`), entity);
  const designPayload = await deflateDesignComponents({ data, baseDir: sDir, baseName: screenId });
  await writeJSON(path.join(sDir, `${screenId}.design.json`), designPayload);
}

export async function readScreenEntity(screenId: string, root: string): Promise<unknown | null> {
  return migrateScreenIfNeeded(screenId, root);
}

/**
 * Phase J Must-fix D (#1298 round 5 Codex M-4): Screen の effective editorKind を解決する。
 *
 * frontend の `resolveEditorKind` (frontend/src/utils/resolveEditorKind.ts) と同じ
 * 優先順位を backend にも適用する:
 *   1. `screen.design.editorKind` (画面個別指定)
 *   2. `project.techStack.designer.editorKind` (project default)
 *   3. `"grapesjs"` (最終 default)
 *
 * 旧 writeScreenEntity / planFileRenames は (1) のみを判定していたため、
 * `screen.design.editorKind` を省略しつつ `project.techStack.designer.editorKind = "puck"`
 * を指定した正当な project-default Puck screen を rename / save すると、
 * 1. metadata は grapesjs として designFileRef を書き込む (Puck violation)
 * 2. payload file (`puck-data.json`) は rename plan から脱落
 * という data corruption を起こしていた。本 helper で 3 段 fallback を統一する。
 */
export async function resolveScreenEditorKind(
  screenDesign: unknown,
  root: string,
): Promise<"grapesjs" | "puck"> {
  // (1) screen.design.editorKind
  if (isRecord(screenDesign)) {
    const k = screenDesign.editorKind;
    if (k === "puck" || k === "grapesjs") return k;
  }
  // (2) project.techStack.designer.editorKind
  const project = await readProject(root);
  if (isRecord(project)) {
    const ts = project.techStack;
    if (isRecord(ts)) {
      const dg = ts.designer;
      if (isRecord(dg)) {
        const k = dg.editorKind;
        if (k === "puck" || k === "grapesjs") return k;
      }
    }
  }
  // (3) default
  return "grapesjs";
}

export async function writeScreenEntity(screenId: string, data: unknown, root: string): Promise<void> {
  const r = root;
  const dataRoot = await ensureDataDirFromRoot(r);
  assertPathContained(path.join(screensDir(dataRoot), `${screenId}.json`), dataRoot); // defense-in-depth
  // #1294 I-2 review Must-fix #1: 新規 create (entity .json 不在) のとき uniqueness check
  await ensureUniqueOnCreate("screen", screenId, path.join(screensDir(dataRoot), `${screenId}.json`), r);
  // 旧形式 (GrapesJS) の画面を上書きする前に、旧形式を `<id>.design.json` へ退避する (保存は明示的な書き込みなので、ここで移行してよい)
  await migrateScreenIfNeeded(screenId, r, true);
  const current = isRecord(data) ? data : {};
  const project = await readProject(r);
  const entry = getScreenEntry(project, screenId);
  // 旧エディタ (GrapesJS / Puck) の廃止後、画面は業務部品の木 (layout) を持ち、旧形式の design 参照は
  // 持たない。既に design 参照を持つ画面 (未移行の画面) では、editorKind と対応する参照の排他だけを保ち、
  // 参照の無い画面に design を足さない (保存のたびに旧形式の参照が生えるのを防ぐ)。
  const currentDesign = isRecord(current.design) ? current.design : null;
  let designOut: Record<string, unknown> | null = null;
  if (currentDesign) {
    const editorKind = await resolveScreenEditorKind(currentDesign, r);
    designOut = { ...currentDesign };
    if (editorKind === "puck") {
      delete designOut.designFileRef;
      designOut.puckDataRef = "puck-data.json";
    } else {
      delete designOut.puckDataRef;
      designOut.designFileRef = `${screenId}.design.json`;
    }
  }
  const toSave: Record<string, unknown> = {
    ...buildDefaultScreenEntity(screenId, entry, [], dataRoot),
    ...current,
    $schema: screenSchemaRef(dataRoot, current.$schema),
    id: typeof current.id === "string" ? current.id : screenId,
    kind: typeof current.kind === "string" ? current.kind : (typeof entry?.kind === "string" ? entry.kind : "other"),
    path: typeof current.path === "string" ? current.path : (typeof entry?.path === "string" ? entry.path : ""),
    updatedAt: new Date().toISOString(),
    ...(designOut ? { design: designOut } : {}),
  };
  // #1294 I-2: uuid preserve / 採番 (entity meta)
  await preserveOrAssignUuid("screen", toSave, path.join(screensDir(dataRoot), `${screenId}.json`));
  await writeJSON(path.join(screensDir(dataRoot), `${screenId}.json`), toSave);
}

/** screens/{screenId}.json を削除（存在しない場合は無視） */
export async function deleteScreen(screenId: string, root: string): Promise<void> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  assertPathContained(path.join(screensDir(dataRoot), `${screenId}.json`), dataRoot); // defense-in-depth
  const sDir = screensDir(dataRoot);
  const siDir = screenItemsDir(dataRoot);
  await assertEntityFileRemovable(path.join(sDir, `${screenId}.json`)); // 両方の形・移す命令の最中は消さない (#1829)
  await unlinkIfExists(path.join(sDir, `${screenId}.json`));
  await unlinkIfExists(path.join(sDir, `${screenId}.design.json`));
  await deleteDesignComponentCompanions(sDir, screenId);
  await unlinkIfExists(path.join(siDir, `${screenId}.json`));
}


// 業務フロー・帳票の保存は docStore.ts に分けた (下で再 export する)

/** er-layout.json を読み込み。ER 図の配置を 1 つ 1 ファイルにした形 (#1831) では、まとめた全体 (er-layout.json の形) を返す */
export async function readErLayout(root: string): Promise<unknown | null> {
  return readCollectionDoc(ER_LAYOUT_DEF, root);
}

/**
 * er-layout.json を書き込み。opts.base (書く側が読んだときの全体) があれば、読んだときから変えた所だけを書く (#1831)。
 * 1 つ 1 ファイルの形では、変わった 1 件のファイルだけを書く
 */
export async function writeErLayout(data: unknown, root: string, opts: { base?: unknown } = {}): Promise<void> {
  await writeCollectionDoc(ER_LAYOUT_DEF, data, root, opts);
}

/**
 * screen-flow-positions.json を読み込み (Phase 3-β、#561)
 * 旧 screen-layout.json からの自動 rename migration も実施する (#1029)。
 * 画面フローの配置を 1 つ 1 ファイルにした形 (#1831) では、まとめた全体 (screen-flow-positions.json の形) を返す
 */
export async function readScreenFlowPositions(root: string): Promise<unknown | null> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  // startup migration: screen-layout.json → screen-flow-positions.json (#1029)
  const oldPath = path.join(dataRoot, "screen-layout.json");
  const newPath = screenFlowPositionsFile(dataRoot);
  if (fsSync.existsSync(oldPath) && !fsSync.existsSync(newPath)) {
    fsSync.renameSync(oldPath, newPath);
    console.log(`[migration] screen-layout.json → screen-flow-positions.json (${dataRoot})`);
  }
  return readCollectionDoc(SCREEN_FLOW_POSITIONS_DEF, root);
}

/** screen-flow-positions.json を書き込み (Phase 3-β、#561)。opts.base は writeErLayout と同じ (#1831) */
export async function writeScreenFlowPositions(data: unknown, root: string, opts: { base?: unknown } = {}): Promise<void> {
  await writeCollectionDoc(SCREEN_FLOW_POSITIONS_DEF, data, root, opts);
}

/** tables/{tableId}.json を読み込み */
export async function readTable(tableId: string, root: string): Promise<unknown | null> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  const filePath = path.join(tablesDir(dataRoot), `${tableId}.json`);
  assertPathContained(filePath, dataRoot); // defense-in-depth
  return readEntityAndEnsureUuid("table", filePath);
}

/** tables/{tableId}.json を書き込み
 *
 * schema 違反があっても書き込める (throw しない。draft-state policy)。違反は原本に記録せず、
 * 過去の validator マーカー (authoring.markers の kind='validator') は取り除く。違反は読み込み時に
 * `collectSchemaIssues` が検査して「要確認」に出す。
 */
export async function writeTable(tableId: string, data: unknown, root: string): Promise<void> {
  const r = root;
  const dataRoot = await ensureDataDirFromRoot(r);
  const filePath = path.join(tablesDir(dataRoot), `${tableId}.json`);
  assertPathContained(filePath, dataRoot); // defense-in-depth
  // #1294 I-2 review Must-fix #1: 新規 create (target ファイル不在) のとき uniqueness check
  await ensureUniqueOnCreate("table", tableId, filePath, r);
  // #1294 I-2: uuid preserve / 採番 (root.uuid)
  if (isRecord(data)) {
    await preserveOrAssignUuid("table", data, filePath);
  }
  stripValidatorMarkers(data);
  await writeJSON(filePath, data);
}

/** tables/{tableId}.json を削除（存在しない場合は無視） */
export async function deleteTable(tableId: string, root: string): Promise<void> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  assertPathContained(path.join(tablesDir(dataRoot), `${tableId}.json`), dataRoot); // defense-in-depth
  await assertEntityFileRemovable(path.join(tablesDir(dataRoot), `${tableId}.json`));
  await unlinkIfExists(path.join(tablesDir(dataRoot), `${tableId}.json`));
}

/** tables/ ディレクトリ内の全テーブル定義を読み込み (#587) */
export async function listAllTables(root: string): Promise<unknown[]> {
  try {
    const r = root;
    const dataRoot = await ensureDataDirFromRoot(r);
    const tDir = tablesDir(dataRoot);
    const files = await fs.readdir(tDir);
    const results: unknown[] = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const data = await readEntityAndEnsureUuid("table", path.join(tDir, file));
      if (data) results.push(data);
    }
    return results;
  } catch {
    return [];
  }
}

function processFlowFileCandidates(dataRoot: string, processFlowId: string): string[] {
  return [
    path.join(actionsDir(dataRoot), `${processFlowId}.json`),
    path.join(processFlowsDir(dataRoot), `${processFlowId}.json`),
  ];
}

/** actions/{processFlowId}.json または process-flows/{processFlowId}.json を読み込み */
export async function readProcessFlow(processFlowId: string, root: string): Promise<unknown | null> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  for (const filePath of processFlowFileCandidates(dataRoot, processFlowId)) {
    assertPathContained(filePath, dataRoot); // defense-in-depth
    const data = await readEntityAndEnsureUuid("processFlow", filePath);
    if (data) return data;
  }
  return null;
}

/** 既存配置を優先して処理フローを書き込み
 *
 * #1141: 新規作成時 (両 path に未存在) は v3 規範の `process-flows/<id>.json` に書く。
 * 既存があれば既存配置を維持 (legacy `actions/<id>.json` も互換のため対応)。
 *
 * schema 違反があっても書き込める (throw しない。draft-state policy)。違反は原本に記録せず、
 * 過去の validator マーカー (authoring.markers の kind='validator') は取り除く。違反は読み込み時に
 * `collectSchemaIssues` が検査して「要確認」に出す。
 */
export async function writeProcessFlow(processFlowId: string, data: unknown, root: string): Promise<void> {
  const r = root;
  const dataRoot = await ensureDataDirFromRoot(r);
  const [legacyPath, currentPath] = processFlowFileCandidates(dataRoot, processFlowId);
  let targetPath: string;
  const currentExists = await fileExists(currentPath);
  const legacyExists = await fileExists(legacyPath);
  if (currentExists) {
    targetPath = currentPath;
  } else if (legacyExists) {
    targetPath = legacyPath;
  } else {
    // 新規: v3 規範 path (`process-flows/`) を使う (#1141)
    targetPath = currentPath;
  }
  assertPathContained(targetPath, dataRoot); // defense-in-depth
  // #1294 I-2 review Must-fix #1: 新規 create (両 candidate ファイル不在) のとき uniqueness check
  // listExistingEntityIds("processFlow") は actions/ と process-flows/ の両方を走査するため、
  // ここでは fileExists で local check するだけで十分。
  if (!currentExists && !legacyExists) {
    await ensureUniqueEntityId("processFlow", processFlowId, r);
  }
  // #1294 I-2: meta.uuid preserve / 採番 (ProcessFlow は uuid を meta 配下に持つ — 1 階層下)
  if (isRecord(data)) {
    await preserveOrAssignUuid("processFlow", data, targetPath);
  }
  stripValidatorMarkers(data);
  await writeJSON(targetPath, data);
}

/** actions/process-flows 両配置の処理フローを削除（存在しない場合は無視） */
export async function deleteProcessFlow(processFlowId: string, root: string): Promise<void> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  for (const filePath of processFlowFileCandidates(dataRoot, processFlowId)) {
    assertPathContained(filePath, dataRoot); // defense-in-depth
    await assertEntityFileRemovable(filePath);
    await unlinkIfExists(filePath);
  }
}

/**
 * 規約の全体を読む (#317)。前の形は conventions/catalog.json、1 件 1 ファイルの形 (#1830) は catalog.json と
 * conventions/<区分>/<キー>.json をまとめたもの (形は catalog.json と同じ)。無ければ null
 */
export async function readConventions(root: string): Promise<unknown | null> {
  return readConventionsMerged(root);
}

/** catalogs/external.json を読み込み (#939 project-level external catalogs) */
export async function readExternalCatalogs(root: string): Promise<unknown | null> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  return readJSON<unknown>(externalCatalogsFile(dataRoot));
}

/**
 * 規約の全体を書く (#317)。opts.base (書く側が読んだときの全体) があれば、そこから変えた所だけを書く (#1830)。
 * 1 件 1 ファイルの形では、変わった規約のファイルだけを書く。決まり: conventionsStorage.ts の writeConventions
 */
export async function writeConventions(data: unknown, root: string, opts: { base?: unknown } = {}): Promise<void> {
  await writeConventionsStore(data, root, opts);
}

/** screen-items/{screenId}.json を読み込み (#318) */
export async function readScreenItems(screenId: string, root: string): Promise<unknown | null> {
  const screen = await readScreenEntity(screenId, root);
  if (!isRecord(screen)) return null;
  return {
    screenId,
    updatedAt: typeof screen.updatedAt === "string" ? screen.updatedAt : new Date().toISOString(),
    items: Array.isArray(screen.items) ? screen.items : [],
  };
}

/**
 * screen-items/{screenId}.json を書き込み (#318)。
 * 画面のファイルに書けなければ例外を投げる。書けたあとの一覧の印 (harmony.json の hasDesign) だけが書けなかったときは、
 * 例外にせず warnings に理由を返す (設計の内容は保存できている。次の保存で直る #1775)
 */
export async function writeScreenItems(screenId: string, data: unknown, root: string): Promise<{ warnings: string[] }> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  assertPathContained(path.join(screenItemsDir(dataRoot), `${screenId}.json`), dataRoot); // defense-in-depth
  const current = (await migrateScreenIfNeeded(screenId, r, true)) as Record<string, unknown> | null;
  const project = await readProject(r);
  // 重ね方は shared の 1 か所 (画面の 2 つの編集・frontend の saveScreenItems と同じ #1768): items は payload のもの・
  // layout は payload にあるときだけ (layout を持たない payload では既存の layout を残す)・読み直しの間隔と流しは、
  // payload に欄があれば反映 (null は消す)。欄が無い payload (MCP の designer__set_screen_layout 等) では原本の値を残す。
  // ほかの欄 (今の画面が扱わない欄) は原本のまま残る
  const layout = data && typeof data === "object" && "layout" in data ? (data as { layout?: unknown }).layout : undefined;
  const base = current ?? buildDefaultScreenEntity(screenId, getScreenEntry(project, screenId), [], dataRoot);
  const next = applyScreenEditorSave(base, isRecord(data) ? data : { items: extractItems(data) }, new Date().toISOString());
  await writeScreenEntity(screenId, next, r);
  try { await unlinkLocked(path.join(screenItemsDir(dataRoot), `${screenId}.json`)); } catch { /* ignore */ }
  const warnings: string[] = [];
  if (layout && typeof layout === "object") {
    const w = await syncScreenHasDesign(screenId, layoutHasContent(layout), r);
    if (w) warnings.push(w);
  }
  return { warnings };
}

/** 業務部品の木に中身があるか。画面名の見出しだけの画面は「未デザイン」 */
export function layoutHasContent(layout: unknown): boolean {
  const nodes = isRecord(layout) && Array.isArray(layout.nodes) ? layout.nodes : [];
  return nodes.length > 1 || nodes.some((n) => isRecord(n) && n.type !== "heading");
}

/** harmony.json の画面エントリの hasDesign (一覧の「デザイン済」) を、レイアウトの中身に合わせる。書けなければ理由を返す */
async function syncScreenHasDesign(screenId: string, hasDesign: boolean, root: string): Promise<string | null> {
  try {
    await withProjectLock(root, async () => { // 読んで書く間に、他の更新が入って消えないように
      const project = await readProject(root); const entry = getScreenEntry(project, screenId);
      if (!entry || Boolean(entry.hasDesign) === hasDesign) return;
      entry.hasDesign = hasDesign; entry.updatedAt = new Date().toISOString();
      await writeProject(project, root);
    });
    return null;
  } catch (e) {
    console.error("[projectStorage] hasDesign の更新に失敗:", e);
    return e instanceof Error ? e.message : String(e);
  }
}

/** screen-items/{screenId}.json を削除 (#318) */
export async function deleteScreenItems(screenId: string, root: string): Promise<void> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  assertPathContained(path.join(screenItemsDir(dataRoot), `${screenId}.json`), dataRoot); // defense-in-depth
  const current = (await migrateScreenIfNeeded(screenId, r, true)) as Record<string, unknown> | null;
  if (current) {
    await writeScreenEntity(screenId, { ...current, items: [] }, r);
  }
  await unlinkIfExists(path.join(screenItemsDir(dataRoot), `${screenId}.json`));
}

/** sequences/{sequenceId}.json を読み込み (#374) */
export async function readSequence(sequenceId: string, root: string): Promise<unknown | null> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  const filePath = path.join(sequencesDir(dataRoot), `${sequenceId}.json`);
  assertPathContained(filePath, dataRoot); // defense-in-depth
  return readEntityAndEnsureUuid("sequence", filePath);
}

/** sequences/{sequenceId}.json を書き込み (#374) */
export async function writeSequence(sequenceId: string, data: unknown, root: string): Promise<void> {
  const r = root;
  const dataRoot = await ensureDataDirFromRoot(r);
  const filePath = path.join(sequencesDir(dataRoot), `${sequenceId}.json`);
  assertPathContained(filePath, dataRoot); // defense-in-depth
  // #1294 I-2 review Must-fix #1: 新規 create (target ファイル不在) のとき uniqueness check
  await ensureUniqueOnCreate("sequence", sequenceId, filePath, r);
  // #1294 I-2: uuid preserve / 採番 (root.uuid)
  if (isRecord(data)) {
    await preserveOrAssignUuid("sequence", data, filePath);
  }
  await writeJSON(filePath, data);
}

/** sequences/{sequenceId}.json を削除（存在しない場合は無視） (#374) */
export async function deleteSequence(sequenceId: string, root: string): Promise<void> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  assertPathContained(path.join(sequencesDir(dataRoot), `${sequenceId}.json`), dataRoot); // defense-in-depth
  await assertEntityFileRemovable(path.join(sequencesDir(dataRoot), `${sequenceId}.json`));
  await unlinkIfExists(path.join(sequencesDir(dataRoot), `${sequenceId}.json`));
}

/** sequences/ ディレクトリ内の全シーケンス定義を読み込み (#1298 Phase L) */
export async function listAllSequences(root: string): Promise<unknown[]> {
  try {
    const dataRoot = await ensureDataDirFromRoot(root);
    const dir = sequencesDir(dataRoot);
    const files = await fs.readdir(dir);
    const results: unknown[] = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const data = await readEntityAndEnsureUuid("sequence", path.join(dir, file));
      if (data) results.push(data);
    }
    return results;
  } catch {
    return [];
  }
}

/** views/ ディレクトリ内の全ビュー定義を読み込み (#587) */
export async function listAllViews(root: string): Promise<unknown[]> {
  try {
    const r = root;
    const dataRoot = await ensureDataDirFromRoot(r);
    const vDir = viewsDir(dataRoot);
    const files = await fs.readdir(vDir);
    const results: unknown[] = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const data = await readEntityAndEnsureUuid("view", path.join(vDir, file));
      if (data) results.push(data);
    }
    return results;
  } catch {
    return [];
  }
}

/** views/{viewId}.json を読み込み (v3 per-entity #549) */
export async function readView(viewId: string, root: string): Promise<unknown | null> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  const filePath = path.join(viewsDir(dataRoot), `${viewId}.json`);
  assertPathContained(filePath, dataRoot); // defense-in-depth
  return readEntityAndEnsureUuid("view", filePath);
}

/** views/{viewId}.json を書き込み (v3 per-entity #549) */
export async function writeView(viewId: string, data: unknown, root: string): Promise<void> {
  const r = root;
  const dataRoot = await ensureDataDirFromRoot(r);
  const filePath = path.join(viewsDir(dataRoot), `${viewId}.json`);
  assertPathContained(filePath, dataRoot); // defense-in-depth
  // #1294 I-2 review Must-fix #1: 新規 create (target ファイル不在) のとき uniqueness check
  await ensureUniqueOnCreate("view", viewId, filePath, r);
  // #1294 I-2: uuid preserve / 採番 (root.uuid)
  if (isRecord(data)) {
    await preserveOrAssignUuid("view", data, filePath);
  }
  await writeJSON(filePath, data);
}

/** views/{viewId}.json を削除（存在しない場合は無視） (v3 per-entity #549) */
export async function deleteView(viewId: string, root: string): Promise<void> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  assertPathContained(path.join(viewsDir(dataRoot), `${viewId}.json`), dataRoot); // defense-in-depth
  await assertEntityFileRemovable(path.join(viewsDir(dataRoot), `${viewId}.json`));
  await unlinkIfExists(path.join(viewsDir(dataRoot), `${viewId}.json`));
}

export async function listAllViewDefinitions(root: string): Promise<unknown[]> {
  try {
    const r = root;
    const dataRoot = await ensureDataDirFromRoot(r);
    const vdDir = viewDefsDir(dataRoot);
    const files = await fs.readdir(vdDir);
    const results: unknown[] = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const data = await readEntityAndEnsureUuid("viewDefinition", path.join(vdDir, file));
      if (data) results.push(data);
    }
    return results;
  } catch {
    return [];
  }
}

export async function readViewDefinition(viewDefinitionId: string, root: string): Promise<unknown | null> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  const filePath = path.join(viewDefsDir(dataRoot), `${viewDefinitionId}.json`);
  assertPathContained(filePath, dataRoot); // defense-in-depth
  return readEntityAndEnsureUuid("viewDefinition", filePath);
}

export async function writeViewDefinition(viewDefinitionId: string, data: unknown, root: string): Promise<void> {
  const r = root;
  const dataRoot = await ensureDataDirFromRoot(r);
  const filePath = path.join(viewDefsDir(dataRoot), `${viewDefinitionId}.json`);
  assertPathContained(filePath, dataRoot); // defense-in-depth
  // #1294 I-2 review Must-fix #1: 新規 create (target ファイル不在) のとき uniqueness check
  await ensureUniqueOnCreate("viewDefinition", viewDefinitionId, filePath, r);
  // #1294 I-2: uuid preserve / 採番 (root.uuid)
  if (isRecord(data)) {
    await preserveOrAssignUuid("viewDefinition", data, filePath);
  }
  await writeJSON(filePath, data);
}

export async function deleteViewDefinition(viewDefinitionId: string, root: string): Promise<void> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  assertPathContained(path.join(viewDefsDir(dataRoot), `${viewDefinitionId}.json`), dataRoot); // defense-in-depth
  await assertEntityFileRemovable(path.join(viewDefsDir(dataRoot), `${viewDefinitionId}.json`));
  await unlinkIfExists(path.join(viewDefsDir(dataRoot), `${viewDefinitionId}.json`));
}

// ── GenericDefinition CRUD ───────────────────────────────────────────────────

export async function listAllGenericDefinitions(root: string, kind: string): Promise<unknown[]> {
  try {
    const r = root;
    const dataRoot = await ensureDataDirFromRoot(r);
    const dir = genericDefinitionsDir(dataRoot, kind);
    const files = await fs.readdir(dir);
    const results: unknown[] = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      const data = await readJSON<unknown>(path.join(dir, file));
      if (data) results.push(data);
    }
    return results;
  } catch {
    return [];
  }
}

export async function readGenericDefinition(name: string, kind: string, root: string): Promise<unknown | null> {
  const dataRoot = await resolveDataRoot(root);
  const filePath = path.join(genericDefinitionsDir(dataRoot, kind), `${name}.json`);
  // S-002: path containment check (defense-in-depth)
  assertPathContained(filePath, dataRoot);
  return readJSON<unknown>(filePath);
}

export async function writeGenericDefinition(name: string, kind: string, data: unknown, root: string): Promise<void> {
  const dataRoot = await ensureDataDirFromRoot(root);
  const dir = genericDefinitionsDir(dataRoot, kind);
  const filePath = path.join(dir, `${name}.json`);
  // S-002: path containment check (defense-in-depth)
  assertPathContained(filePath, dataRoot);
  await fs.mkdir(dir, { recursive: true });
  await writeJSON(filePath, data);
}

export async function deleteGenericDefinition(name: string, kind: string, root: string): Promise<void> {
  const dataRoot = await resolveDataRoot(root);
  const filePath = path.join(genericDefinitionsDir(dataRoot, kind), `${name}.json`);
  // S-002: path containment check (defense-in-depth)
  assertPathContained(filePath, dataRoot);
  await unlinkIfExists(filePath);
}

// ── PageLayout CRUD ──────────────────────────────────────────────────────────

export async function listAllPageLayouts(root: string): Promise<unknown[]> {
  try {
    const r = root;
    const dataRoot = await ensureDataDirFromRoot(r);
    const plDir = pageLayoutsDir(dataRoot);
    const files = await fs.readdir(plDir);
    const results: unknown[] = [];
    for (const file of files) {
      if (!file.endsWith(".json")) continue;
      // #1332 Codex 再 review M1: companion file `<id>.design.json` (Puck / GrapesJS payload)
      // を entity として読むと readEntityAndEnsureUuid が uuid 欠落と判定し
      // writeJSON で design payload を破壊する。entity scan からは必ず除外する。
      if (file.endsWith(".design.json")) continue;
      const data = await readEntityAndEnsureUuid("pageLayout", path.join(plDir, file));
      if (data) results.push(data);
    }
    return results;
  } catch {
    return [];
  }
}

export async function readPageLayout(pageLayoutId: string, root: string): Promise<unknown | null> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  const filePath = path.join(pageLayoutsDir(dataRoot), `${pageLayoutId}.json`);
  assertPathContained(filePath, dataRoot); // defense-in-depth
  return readEntityAndEnsureUuid("pageLayout", filePath);
}

export async function writePageLayout(pageLayoutId: string, data: unknown, root: string): Promise<void> {
  const r = root;
  const dataRoot = await ensureDataDirFromRoot(r);
  const filePath = path.join(pageLayoutsDir(dataRoot), `${pageLayoutId}.json`);
  assertPathContained(filePath, dataRoot); // defense-in-depth
  // #1294 I-2 review Must-fix #1: 新規 create (target ファイル不在) のとき uniqueness check
  await ensureUniqueOnCreate("pageLayout", pageLayoutId, filePath, r);
  // #1294 I-2: uuid preserve / 採番 (root.uuid)
  if (isRecord(data)) {
    await preserveOrAssignUuid("pageLayout", data, filePath);
  }
  await writeJSON(filePath, data);
}

export async function deletePageLayoutFile(pageLayoutId: string, root: string): Promise<void> {
  const r = root;
  const dataRoot = await resolveDataRoot(r);
  assertPathContained(path.join(pageLayoutsDir(dataRoot), `${pageLayoutId}.json`), dataRoot); // defense-in-depth
  await assertEntityFileRemovable(path.join(pageLayoutsDir(dataRoot), `${pageLayoutId}.json`));
  await unlinkIfExists(path.join(pageLayoutsDir(dataRoot), `${pageLayoutId}.json`));
  // RFC #1021 pl-6 (Codex 2nd review Should-fix): A-2 で分離した design.json も同時に削除
  // (orphan design ファイル防止)
  await unlinkIfExists(path.join(pageLayoutsDir(dataRoot), `${pageLayoutId}.design.json`));
  await deleteDesignComponentCompanions(pageLayoutsDir(dataRoot), pageLayoutId);
}

/** actions/ と process-flows/ ディレクトリ内の全処理フローを読み込み
 *
 * #1332 Codex 再 review M2: 旧実装は `readJSON()` 直呼びで `readEntityAndEnsureUuid()`
 * を bypass していたため、meta.uuid 欠落の legacy ProcessFlow は一覧読み込みでは uuid が
 * persist されず、single read (`readProcessFlow`) と bulk read で契約が分裂していた。
 * 本実装で legacy `actions/` と current `process-flows/` の両方を `readEntityAndEnsureUuid`
 * 経由で読み、欠落時は uuid を採番して disk に persist する。
 */
export async function listProcessFlows(root: string): Promise<unknown[]> {
  try {
    const r = root;
    const dataRoot = await ensureDataDirFromRoot(r);
    const byId = new Map<string, unknown>();
    for (const dir of [processFlowsDir(dataRoot), actionsDir(dataRoot)]) {
      let files: string[];
      try {
        files = await fs.readdir(dir);
      } catch {
        continue;
      }
      for (const file of files) {
        if (!file.endsWith(".json")) continue;
        const data = await readEntityAndEnsureUuid("processFlow", path.join(dir, file));
        if (!data || typeof data !== "object") continue;
        const id = (data as { id?: unknown; meta?: { id?: unknown } }).id
          ?? (data as { meta?: { id?: unknown } }).meta?.id;
        byId.set(typeof id === "string" ? id : file.replace(/\.json$/, ""), data);
      }
    }
    return Array.from(byId.values());
  } catch {
    return [];
  }
}

/** 1 ファイルを安全に (一時ファイル → rename、上書き前の内容は世代で保持) 書く。ワークスペースの保守処理 (workspaceHealth) 用 */
export const writeJsonFile = writeJSON;
