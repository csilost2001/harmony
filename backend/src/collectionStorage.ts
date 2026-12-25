/**
 * collectionStorage.ts — 画面の遷移・画面フローの配置・ER 図の配置の 2 つの保存の形 (1 つのファイル / 1 件 1 ファイル) の読み書きと、移す命令 (#1831)。
 *
 * 3 つの種類 (shared の collectionFiles.ts の COLLECTION_SPLIT_DEFS) を、同じ仕組みで扱う:
 * - 画面の遷移 (`screen-transitions`): 前の形は harmony.json の entities.screenTransitions。readProject が読むときに入れ (withSplitTransitions)、
 *   harmony.json を書くとき (writeJSON の鍵の中) に 1 本ずつのファイルへ書いて harmony.json から外す (prepareTransitionsWrite)
 * - 画面フローの配置 (`screen-flow-positions`)・ER 図の配置 (`er-layout`): readCollectionDoc / writeCollectionDoc が、前の形のファイルと同じ形の全体を読み書きする
 *
 * 書くのは「読んだときの値 (base) から変えた 1 件」だけ (3 方向。前の形でも同じ)。base の無い道は、渡した全体で置き換える (今までどおり)。
 * 両方の形があるときは、読めるが書かない (CollectionBothFormsError)。移すあいだのほかの書き込みは、移し終わるまで待つ。
 * 仕様: docs/spec/diagram-layout-storage.md
 */
import fs from "node:fs/promises";
import path from "node:path";
import {
  COLLECTION_SPLIT_DEFS, SCREEN_TRANSITIONS_DEF, assignLayoutComponentOrders, caseCollisions, collectionItemKey, collectionTopDir, collectionEntryOfFile, collectionIdProblem, collectionRestOf,
  collectionRestToWrite, collectionStorageDocIssues, encodeCollectionId, entityListsBaseOf, hasLegacyCollection, isCollectionSplit, makeCollectionEntryFile,
  mergeCollectionDocChange, mergeCollectionPartChange, mergeCollectionSources, partItems, partValueAt, planCollectionFiles, stableJson, withPartValue,
  type CollectionEntrySource, type CollectionSplitDef, type CollectionSplitName, type MergedCollection,
} from "@harmony/shared";
import {
  collectionLockContext, ensureDataDirFromRoot, harmonyFile, isFileLockHeld, readJSON, resolveDataRoot, runStorageMigration, waitForStorageMigration, withFileLock,
  withProjectLock, writeJSON, writeJsonText,
} from "./storageCore.js";
import { formatDesignJson, orderForFile, stableSchemaRef } from "./designFileFormat.js";
import { jsonMemberValueText, removeJsonMemberText, setJsonMemberText } from "./jsonTextEdit.js";
import { readFileVersion, unlinkIfExists } from "./writeExpectations.js";
import { harmonyVersion } from "./workspaceFormatGuard.js";
import { BACKUP_DIR } from "./fileBackup.js";
import { REVALIDATE_MS, isWatchedWorkspace, noteOwnWrite, onDesignFileChanged } from "./registrySummaries.js";

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const same = (a: unknown, b: unknown): boolean => stableJson(a) === stableJson(b);
const sameOrdered = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** 移す命令の最中の断りの文 (registryFiles.ts の MIGRATING_MARK と同じ言葉。画面・AI が見分ける) */
const MIGRATING_TEXT = "保存の形を移している最中です";
export const COLLECTION_BOTH_FORMS_MARK = "が、前の形と 1 件 1 ファイルの形の両方にあります";
export class CollectionBothFormsError extends Error {
  readonly code = "COLLECTION_BOTH_FORMS";
  constructor(def: CollectionSplitDef) {
    super(`${def.label}${COLLECTION_BOTH_FORMS_MARK}。どちらに書いても食い違いが増えるため、${def.label}の保存を断りました (読むのは続けられます。何も書いていません)。`
      + `designer__migrate_storage を only: ["${def.split}"]、to: "split" (新しい形に片付ける) か to: "single" (前の形に戻す)、apply: true で流してから、もう一度保存してください`
      + ` (npm run migrate:storage -- <ワークスペース> --only ${def.split} でも同じ。予行で何が起きるかを先に見られます。決まり: docs/spec/diagram-layout-storage.md)`);
    this.name = "CollectionBothFormsError";
  }
}

/** 前の形のファイルの、いちばん外の欄の並び (スキーマの並び。1 件 1 ファイルの形で外した集まりを、読むときにこの場所へ戻す) */
const TOP_KEYS: Record<string, readonly string[]> = {
  "screen-flow-positions": ["$schema", "positions", "transitions", "updatedAt"],
  "er-layout": ["$schema", "positions", "logicalRelations", "updatedAt"],
};
/** 前の形のファイルのスキーマ (前の形のファイルを作るときの $schema) */
const SINGLE_SCHEMAS: Record<string, string> = {
  "screen-flow-positions": "screen-flow-positions.v3.schema.json",
  "er-layout": "er-layout.v3.schema.json",
};
/**
 * 運用の記録・点検の設定・拡張の前の形のファイル (#1832) を、1 件も無いところから作るときの中身 (前の版の Harmony が読む形)。
 * いちばん外の欄の並びもこの並び
 */
const EMPTY_SINGLE: Record<string, () => Rec> = {
  approvals: () => ({ version: 1, items: [] }),
  "review-comments": () => ({ version: 1, threads: [] }),
  generation: () => ({ version: 1, outputs: [] }),
  "design-check": () => ({ version: 1, suppressions: [], rules: [] }),
  "extension-steps": () => ({ namespace: "", steps: {} }),
  "extension-field-types": () => ({ namespace: "", fieldTypes: [] }),
  "extension-triggers": () => ({ namespace: "", triggers: [] }),
  "extension-db-operations": () => ({ namespace: "", dbOperations: [] }),
  "extension-response-types": () => ({ namespace: "", responseTypes: {} }),
};
const topKeysOf = (def: CollectionSplitDef): readonly string[] | undefined => TOP_KEYS[def.split] ?? (EMPTY_SINGLE[def.split] ? Object.keys(EMPTY_SINGLE[def.split]()) : undefined);
/** 1 件のファイルの $schema (種類にスキーマが無ければ書かない) */
const entrySchemaRef = (def: CollectionSplitDef, incoming: unknown, abs: string): string | undefined => (def.schema ? stableSchemaRef(def.schema, incoming, abs) : undefined);

/**
 * 新しい形で、前の形のファイルが無いときに、集まりの外の欄だけを書くために作るか。中身のある欄 (拡張の名前空間など) があるときだけ作る
 * (1 件も無い・既定の値だけのワークスペースでは、前の形のファイルを作らない。2 つの枝で作ると、作った日時などの 1 行でぶつかる)
 */
function restWorthCreating(def: CollectionSplitDef, rest: Rec): boolean {
  const empty = EMPTY_SINGLE[def.split]?.() ?? {};
  return Object.entries(rest).some(([k, v]) => {
    if (k === "$schema" || k === "updatedAt" || v === undefined) return false;
    if (def.parts.some((p) => p.path[0] === k)) return false;
    if (Object.prototype.hasOwnProperty.call(empty, k) && same(empty[k], v)) return false;
    return true;
  });
}
/** harmony.json の entities の欄の並び (遷移を戻す場所) */
const ENTITY_KEYS = ["screens", "tables", "processFlows", "views", "viewDefinitions", "sequences", "screenGroups", "screenTransitions", "pageLayouts"];

/** 集まりの欄の前にある欄 (戻すとき、この欄の後ろに足す。近いものから) */
function keysBefore(def: CollectionSplitDef, partIndex: number): string[] {
  const p = def.parts[partIndex];
  const list = def.atRoot ? ENTITY_KEYS : topKeysOf(def) ?? [];
  const at = list.indexOf(p.path[p.path.length - 1]);
  return at < 0 ? [] : list.slice(0, at).reverse();
}

/** いちばん外の欄を、決まった並びにした写し (知らない欄は後ろ) */
function topOrdered(def: CollectionSplitDef, doc: Rec): Rec {
  const keys = topKeysOf(def);
  if (!keys) return doc;
  const out: Rec = {};
  for (const k of keys) if (Object.prototype.hasOwnProperty.call(doc, k)) out[k] = doc[k];
  for (const [k, v] of Object.entries(doc)) if (!(k in out)) out[k] = v;
  return out;
}

// ── 印 ─────────────────────────────────────────────────────────────────────

const markCache = new Map<string, { sig: string; doc: unknown }>();
async function harmonyMark(root: string): Promise<unknown> {
  const file = harmonyFile(root);
  let sig: string;
  try { const st = await fs.stat(file); sig = `${st.size}:${st.mtimeMs}:${st.ino}`; } catch { return null; }
  const hit = markCache.get(file);
  if (hit && hit.sig === sig) return hit.doc;
  const raw = await readJSON<unknown>(file);
  const doc = isRecord(raw) ? { storageFormat: raw.storageFormat } : null;
  markCache.set(file, { sig, doc });
  return doc;
}
/** いまこの種類が新しい形 (1 件 1 ファイル) か */
export async function isCollectionSplitAt(def: CollectionSplitDef, root: string): Promise<boolean> {
  return isCollectionSplit(def, await harmonyMark(root));
}

// ── ファイルの道 ───────────────────────────────────────────────────────────

/** 前の形のファイル (harmony.json はワークスペースの根) */
export function collectionSingleFile(def: CollectionSplitDef, root: string, dataRoot: string): string {
  return def.atRoot ? harmonyFile(root) : path.join(dataRoot, def.file);
}
const partDir = (def: CollectionSplitDef, i: number, dataRoot: string): string => path.join(dataRoot, ...def.parts[i].dir.split("/"));
/** 1 件のファイルの道 (id はファイル名にできること。呼ぶ側が collectionIdProblem で確かめる) */
export function collectionEntryFile(def: CollectionSplitDef, partIndex: number, dataRoot: string, id: string): string {
  return path.join(partDir(def, partIndex, dataRoot), `${encodeCollectionId(id)}.json`);
}
/** 1 件 1 ファイルの形のいちばん上のフォルダ (screen-transitions・screen-flow-positions・er-layout・approvals・extension-entries/steps など) */
const topDirOf = (def: CollectionSplitDef, dataRoot: string): string => path.join(dataRoot, ...collectionTopDir(def).split("/"));

// ── 読む ───────────────────────────────────────────────────────────────────

const fileCache = new Map<string, { sig: string; doc?: unknown; error?: string; text?: string }>();
async function readCached(abs: string): Promise<{ doc?: unknown; error?: string; text?: string } | null> {
  let st;
  try { st = await fs.stat(abs); } catch { fileCache.delete(abs); return null; }
  if (!st.isFile()) return null;
  const sig = `${st.size}:${st.mtimeMs}:${st.ino}`;
  const hit = fileCache.get(abs);
  if (hit && hit.sig === sig) return hit;
  let text: string;
  try { text = await fs.readFile(abs, "utf-8"); } catch (e) { return { error: (e as Error).message }; }
  let out: { doc?: unknown; error?: string; text?: string };
  try { out = { doc: JSON.parse(text), text }; } catch (e) { out = { error: e instanceof Error ? e.message : String(e), text }; }
  fileCache.set(abs, { sig, ...out });
  if (fileCache.size > 30000) fileCache.clear();
  return out;
}

async function readPartSources(def: CollectionSplitDef, dataRoot: string, i: number): Promise<Array<[string, CollectionEntrySource]>> {
  const dir = partDir(def, i, dataRoot);
  let names: string[] = [];
  try { names = await fs.readdir(dir); } catch { return []; }
  const out: Array<[string, CollectionEntrySource]> = [];
  for (const name of names) {
    if (!name.endsWith(".json") || name.startsWith(".")) continue;
    const abs = path.join(dir, name);
    const r = await readCached(abs);
    if (r) out.push([abs, { part: i, name, ...(r.error !== undefined ? { error: r.error } : { doc: r.doc }) }]);
  }
  return out;
}

/** 1 件ずつのファイルの読んだものの写し (データフォルダ + 種類 → 写し)。フォルダの状態が同じで、知らせが無ければ使う */
interface SourcesCache { sig: string; checkedAt: number; sources: Map<string, CollectionEntrySource>; dirty: Set<string> }
const sourcesCache = new Map<string, SourcesCache>();
const cacheKey = (def: CollectionSplitDef, dataRoot: string): string => `${def.split}\u0000${dataRoot}`;
/** 中身が変わった回数 (点検の写しの鍵 dataSignature が、1 件ずつのファイルを全部調べずに使う) */
let generation = 0;
onDesignFileChanged((abs) => {
  for (const [k, c] of sourcesCache) {
    const [split, dataRoot] = k.split("\u0000");
    const def = COLLECTION_SPLIT_DEFS.find((d) => d.split === split)!;
    if (def.parts.some((_, i) => abs.startsWith(partDir(def, i, dataRoot) + path.sep))) { c.dirty.add(abs); generation++; }
  }
});

async function folderSignature(def: CollectionSplitDef, dataRoot: string): Promise<string> {
  const sigOf = async (p: string) => { try { const st = await fs.stat(p); return `${st.mtimeMs}:${st.ino}`; } catch { return "-"; } };
  const parts = [await sigOf(topDirOf(def, dataRoot))];
  for (let i = 0; i < def.parts.length; i++) parts.push(await sigOf(partDir(def, i, dataRoot)));
  return parts.join("|");
}

/** 1 件ずつのファイルを読む (写しを使う。変わったものだけ読み直す) */
async function readSources(def: CollectionSplitDef, root: string, dataRoot: string): Promise<CollectionEntrySource[]> {
  const key = cacheKey(def, dataRoot);
  const sig = await folderSignature(def, dataRoot);
  const hit = sourcesCache.get(key);
  const fresh = !!hit && (isWatchedWorkspace(root) || Date.now() - hit.checkedAt < REVALIDATE_MS);
  if (hit && fresh && hit.sig === sig) {
    if (hit.dirty.size) {
      for (const abs of hit.dirty) {
        const i = def.parts.findIndex((_, k) => path.dirname(abs) === partDir(def, k, dataRoot));
        const name = path.basename(abs);
        if (i < 0 || !name.endsWith(".json") || name.startsWith(".")) continue;
        const r = await readCached(abs);
        if (r) hit.sources.set(abs, { part: i, name, ...(r.error !== undefined ? { error: r.error } : { doc: r.doc }) });
        else hit.sources.delete(abs);
      }
      hit.dirty.clear();
    }
    return [...hit.sources.values()];
  }
  const sources = new Map<string, CollectionEntrySource>();
  for (let i = 0; i < def.parts.length; i++) for (const [abs, s] of await readPartSources(def, dataRoot, i)) sources.set(abs, s);
  sourcesCache.set(key, { sig, checkedAt: Date.now(), sources, dirty: new Set() });
  generation++;
  return [...sources.values()];
}

/** 自分の書き込みのあとのフォルダの状態を覚える (次は書いたファイルだけを読み直す) */
async function rememberOwnFolderState(def: CollectionSplitDef, dataRoot: string): Promise<void> {
  const c = sourcesCache.get(cacheKey(def, dataRoot));
  if (c) c.sig = await folderSignature(def, dataRoot);
}
const forgetSources = (def: CollectionSplitDef, dataRoot: string): void => { sourcesCache.delete(cacheKey(def, dataRoot)); mergedCache.delete(cacheKey(def, dataRoot)); generation++; };

export interface CollectionStore extends MergedCollection { dataRoot: string; split: boolean }

/**
 * この種類を、いまの保存の形で読んでまとめる (書き込まない。返りは直さないこと)。
 * opts.single: 前の形のファイルの中身をもう読んでいれば渡す (遷移の harmony.json。読み直さない)
 */
/** まとめた結果の写し (種類 + データフォルダ → 1 件ずつのファイルの代・前の形のファイルの読んだもの・印 が同じなら使う。返りは直さないこと) */
const mergedCache = new Map<string, { gen: number; singleRef: unknown; split: boolean; store: CollectionStore }>();

export async function readCollectionStore(def: CollectionSplitDef, root: string, opts: { single?: unknown } = {}): Promise<CollectionStore> {
  const dataRoot = await resolveDataRoot(root);
  const split = opts.single !== undefined ? isCollectionSplit(def, opts.single) : await isCollectionSplitAt(def, root);
  let single: { doc?: unknown; error?: string } | null;
  let singleRef: unknown = null;
  if (opts.single !== undefined) { single = { doc: opts.single }; singleRef = opts.single; }
  else {
    const r = await readCached(collectionSingleFile(def, root, dataRoot));
    singleRef = r;
    single = r ? (r.error !== undefined ? { error: r.error } : { doc: r.doc }) : null;
  }
  const files = await readSources(def, root, dataRoot);
  // 1 件ずつのファイル・前の形のファイル・印が前と同じなら、まとめ直さない (記録の多いワークスペースで、読むたびに数千件をまとめ直さない)
  const key = cacheKey(def, dataRoot);
  const hit = mergedCache.get(key);
  if (hit && hit.gen === generation && hit.singleRef === singleRef && hit.split === split) return hit.store;
  const store: CollectionStore = { ...mergeCollectionSources(def, { split, single, files }), dataRoot, split };
  mergedCache.set(key, { gen: generation, singleRef, split, store });
  return store;
}

/**
 * 画面フローの配置・ER 図の配置の全体 (前の形のファイルの形)。前の形はファイルのまま、新しい形はまとめたもの。無ければ null。
 * 前の形では、1 件ずつのフォルダは読まない (今までどおり)
 */
export async function readCollectionDoc(def: CollectionSplitDef, root: string): Promise<unknown | null> {
  if (!(await isCollectionSplitAt(def, root))) return readJSON<unknown>(collectionSingleFile(def, root, await resolveDataRoot(root)));
  const store = await readCollectionStore(def, root);
  const doc = assembleFromStore(def, store);
  return doc === null ? null : structuredClone(doc);
}

/**
 * 運用の記録・点検の設定・拡張 (#1832) を、新しい形で読む (前の形なら split: false で、呼ぶ側がいままでどおり前の形のファイルを読む)。
 * doc は前の形のファイルと同じ形の全体 (1 件も無く前の形のファイルも無ければ null)。problems は読めない 1 件のファイルなどの誤り
 * (あれば、呼ぶ側は書き込みを断る。前の形で JSON が壊れているときと同じ)。both: 両方の形 (読めるが書けない)
 */
export async function readCollectionRecords(def: CollectionSplitDef, root: string, opts: { clone?: boolean } = {}): Promise<{ split: false } | { split: true; doc: Rec | null; problems: string[]; both: boolean }> {
  if (!(await isCollectionSplitAt(def, root))) return { split: false };
  const store = await readCollectionStore(def, root);
  let doc = assembleFromStore(def, store);
  // 前の形のファイルが無い (1 件目から新しい形で足した) ときは、前の形のファイルの既定の欄 (version・拡張の namespace) を入れて、前の形と同じ形にする
  if (doc !== null && !store.single && EMPTY_SINGLE[def.split]) doc = topOrdered(def, { ...EMPTY_SINGLE[def.split](), ...doc });
  // clone: false は、返りを直さない呼び手 (検証して新しい値を作る parse に渡すだけ) のため。写しを作らない
  return { split: true, doc: doc === null ? null : opts.clone === false ? doc : structuredClone(doc), problems: store.issues.filter((i) => i.severity === "error").map((i) => i.message), both: store.mode === "both" };
}

function assembleFromStore(def: CollectionSplitDef, store: CollectionStore): Rec | null {
  if (!store.single && store.parts.every((p) => p.value === undefined)) return null;
  let out: Rec = store.single ? { ...store.single } : {};
  def.parts.forEach((p, i) => { if (store.parts[i].value !== undefined) out = withPartValue(out, p.path, store.parts[i].value); });
  return def.atRoot ? out : topOrdered(def, out);
}

const sha = async (text: string): Promise<string> => (await import("node:crypto")).createHash("sha256").update(text).digest("hex").slice(0, 16);

/** 画面フローの配置・ER 図の配置の全体の版 (MCP の読み取りの _version・置き換えの baseVersion・編集の画面の上書きの確かめ)。新しい形はまとめた全体の SHA-256 */
export async function readCollectionVersion(def: CollectionSplitDef, root: string): Promise<string | null> {
  const dataRoot = await resolveDataRoot(root);
  if (!(await isCollectionSplitAt(def, root))) return readFileVersion(collectionSingleFile(def, root, dataRoot));
  return (await readCollectionVersioned(def, root))?.version ?? null;
}

/** 新しい形で読んだ全体の版 → 中身 (一部を直す道具 patch_design が、読んだときの中身と比べる。最近の 20 個) */
const versionSnapshots = new Map<string, unknown>();
/** 新しい形の全体と版を読む (版の中身を覚える)。無ければ null */
export async function readCollectionVersioned(def: CollectionSplitDef, root: string): Promise<{ version: string; value: unknown } | null> {
  const doc = await readCollectionDoc(def, root);
  if (doc === null) return null;
  const version = await sha(JSON.stringify(doc));
  versionSnapshots.delete(`${def.split}\u0000${version}`);
  versionSnapshots.set(`${def.split}\u0000${version}`, structuredClone(doc));
  while (versionSnapshots.size > 20) versionSnapshots.delete(versionSnapshots.keys().next().value as string);
  return { version, value: doc };
}
/** 覚えている版の中身 (無ければ undefined) */
export function collectionVersionSnapshot(def: CollectionSplitDef, version: string): unknown {
  const v = versionSnapshots.get(`${def.split}\u0000${version}`);
  return v === undefined ? undefined : structuredClone(v);
}

/**
 * 遷移を 1 本 1 ファイルの形にしたワークスペースの harmony.json の中身 (ファイルのそのまま) に、遷移をファイルから入れた写しを返す。
 * 前の形・遷移のファイルが無いときは、そのまま返す
 */
export async function withSplitTransitions(raw: unknown, root: string): Promise<unknown> {
  if (!isRecord(raw) || !isCollectionSplit(SCREEN_TRANSITIONS_DEF, raw) || typeof raw.dataDir !== "string" || !raw.dataDir) return raw;
  const store = await readCollectionStore(SCREEN_TRANSITIONS_DEF, root, { single: raw });
  const v = store.parts[0].value;
  if (v === undefined) return raw;
  return withPartValue(raw, SCREEN_TRANSITIONS_DEF.parts[0].path, v);
}

/** 点検 (要確認) の指摘: 3 つの種類の保存の形 (両方の形・読めないファイル・片付け忘れなど) */
export async function collectionStorageIssues(root: string): Promise<ReturnType<typeof collectionStorageDocIssues>> {
  const out: ReturnType<typeof collectionStorageDocIssues> = [];
  for (const def of COLLECTION_SPLIT_DEFS) {
    const split = await isCollectionSplitAt(def, root);
    const dataRoot = await resolveDataRoot(root).catch(() => null);
    if (!dataRoot) continue;
    // 前の形: 1 件ずつのフォルダがあるときだけ見る (片付け忘れ)。前の形のファイルは読まない (読めないことは、いままでどおりほかの点検が知らせる)
    if (!split) {
      const files = await readSources(def, root, dataRoot);
      if (files.length) out.push(...collectionStorageDocIssues(mergeCollectionSources(def, { split: false, single: null, files }).issues));
      continue;
    }
    const store = await readCollectionStore(def, root);
    out.push(...collectionStorageDocIssues(store.issues));
  }
  return out;
}

/** 点検・設計書の入力の写しの鍵 (dataSignature) に入れる、1 件ずつのフォルダの署名 (全部を調べない)。新しい形でなければ null */
export async function collectionFolderToken(root: string, absDir: string): Promise<string | null> {
  const dataRoot = await resolveDataRoot(root);
  for (const def of COLLECTION_SPLIT_DEFS) {
    if (topDirOf(def, dataRoot) !== absDir) continue;
    if (!(await isCollectionSplitAt(def, root))) return null;
    await readSources(def, root, dataRoot);
    return `${def.split}#${generation}`;
  }
  return null;
}

// ── 鍵 ─────────────────────────────────────────────────────────────────────

const lockFileOf = (def: CollectionSplitDef, root: string, dataRoot: string): string =>
  def.atRoot ? path.join(topDirOf(def, dataRoot), ".lock") : collectionSingleFile(def, root, dataRoot);

/** この種類を読んで・直して・書く手続きを 1 本ずつにする鍵。鍵を取る前に、保存の形を移す命令を待つ。鍵の中でもう一度呼んでも取り直さない */
export async function withCollectionLock<T>(def: CollectionSplitDef, root: string, run: () => Promise<T>): Promise<T> {
  const dataRoot = await ensureDataDirFromRoot(root);
  const file = lockFileOf(def, root, dataRoot);
  if (collectionLockContext.getStore() === file) return run();
  await waitForStorageMigration(root);
  return withFileLock(file, () => collectionLockContext.run(file, run));
}

// ── 書く ───────────────────────────────────────────────────────────────────

/** 1 件の値の欄の並びを、前の形のファイルのスキーマの並びにそろえる */
function canonicalItem(def: CollectionSplitDef, partIndex: number, singleAbs: string, id: string, value: unknown): unknown {
  if (!isRecord(value)) return value;
  const p = def.parts[partIndex];
  const wrap = p.kind === "map" ? { [id]: value } : [value];
  const ordered = orderForFile(singleAbs, withPartValue({}, p.path, wrap));
  const got = partValueAt(ordered, p.path);
  return p.kind === "map" ? (isRecord(got) ? got[id] : value) : (Array.isArray(got) ? got[0] : value);
}

export interface CollectionWriteResult { written: string[]; removed: string[]; form: "single" | "split" }

/** 消して、読み出しの写しに印を付ける (消したファイルを、次の読み出しが古い写しのまま返さない) */
async function removeEntryFile(abs: string): Promise<boolean> {
  const removed = await unlinkIfExists(abs);
  await noteOwnWrite(abs);
  return !!removed;
}

/**
 * 新しい形で、集まり (def.parts の順。undefined は変えない) を 1 件ずつのファイルへ書く (鍵の中で呼ぶ)。
 * opts.reorder: 渡した並びで書く (全体の置き換え)。無ければ、いまの並びを残し、足した 1 件だけを差し込む
 */
async function writeParts(def: CollectionSplitDef, store: CollectionStore, root: string, want: readonly unknown[], opts: { reorder?: boolean } = {}): Promise<{ written: string[]; removed: string[] }> {
  const dataRoot = store.dataRoot;
  const plan = planCollectionFiles(def, store, want, { reorder: opts.reorder });
  if (plan.problems.length) throw new Error(`${def.label}を 1 件 1 ファイルの形で書けません (何も書いていません): ${plan.problems.slice(0, 5).join(" / ")}${plan.problems.length > 5 ? ` ほか ${plan.problems.length - 5} 件` : ""}`);
  const singleAbs = collectionSingleFile(def, root, dataRoot);
  const written: string[] = [], removed: string[] = [];
  const rel = (abs: string) => path.relative(dataRoot, abs).split(path.sep).join("/");
  for (const w of plan.writes) {
    const abs = collectionEntryFile(def, w.part, dataRoot, w.id);
    // 決まりと違う名前で置いたファイルは、決まりの名前で書き直して、前のファイルを消す。大文字と小文字だけの違いは、
    // Windows・Mac では同じファイルなので、先に消してから書く (書いたあとに消すと、いま書いた中身が消える)
    const had = store.parts[w.part].fileOf[w.id];
    const oldAbs = had ? path.join(dataRoot, ...had.split("/")) : null;
    const renamed = oldAbs !== null && oldAbs !== abs;
    const caseTwin = renamed && oldAbs!.toLowerCase() === abs.toLowerCase();
    const prev = await readJSON<unknown>(renamed ? oldAbs! : abs);
    if (caseTwin && await removeEntryFile(oldAbs!)) removed.push(had!);
    const doc = makeCollectionEntryFile(canonicalItem(def, w.part, singleAbs, w.id, w.value), w.order, entrySchemaRef(def, isRecord(prev) ? prev.$schema : undefined, abs));
    if (await writeJSON(abs, doc)) written.push(rel(abs));
    if (renamed && !caseTwin && await removeEntryFile(oldAbs!)) removed.push(had!);
  }
  for (const r of plan.removes) {
    const had = store.parts[r.part].fileOf[r.id];
    if (!had) continue;
    if (await removeEntryFile(path.join(dataRoot, ...had.split("/")))) removed.push(had);
  }
  await rememberOwnFolderState(def, dataRoot);
  return { written, removed };
}

/**
 * 画面フローの配置・ER 図の配置の全体を書く。opts.base は、書く側が読んだときの全体。base があれば、base から変えた所だけを書く
 * (ほかの所は、いまの値を残す)。base が無ければ、渡した全体で置き換える (今までどおり)。
 * - 前の形: 前の形のファイルを書く (中身が同じなら書かない)
 * - 新しい形: 変わった 1 件のファイルだけを書き、無くなった 1 件のファイルを消す。前の形のファイルは、集まりの外の欄が変わったときだけ (updatedAt は進めない・ファイルが無ければ作らない)
 * - 両方の形: 書かずに CollectionBothFormsError
 */
export async function writeCollectionDoc(def: CollectionSplitDef, data: unknown, root: string, opts: { base?: unknown } = {}): Promise<CollectionWriteResult> {
  if (def.atRoot) throw new Error("画面の遷移は harmony.json の保存で書きます");
  return withCollectionLock(def, root, async () => {
    const dataRoot = await ensureDataDirFromRoot(root);
    const singleAbs = collectionSingleFile(def, root, dataRoot);
    if (!(await isCollectionSplitAt(def, root))) {
      const current = opts.base !== undefined ? await readJSON<unknown>(singleAbs) : null;
      const want = opts.base !== undefined && isRecord(data) ? mergeCollectionDocChange(def, current, opts.base, data) : data;
      const wrote = await writeJSON(singleAbs, want);
      return { written: wrote ? [def.file] : [], removed: [], form: "single" };
    }
    if (!isRecord(data)) throw new Error(`${def.label}の全体は JSON のオブジェクトで渡してください`);
    const store = await readCollectionStore(def, root);
    if (store.mode === "both") throw new CollectionBothFormsError(def);
    const errors = store.issues.filter((i) => i.severity === "error" && i.code === "single-unreadable");
    if (errors.length) throw new Error(`${errors[0].message} (何も書いていません)`);
    const current = assembleFromStore(def, store);
    const want = opts.base !== undefined ? mergeCollectionDocChange(def, current, opts.base, data) : data;
    const r = await writeParts(def, store, root, def.parts.map((p) => partValueAt(want, p.path) ?? (p.kind === "map" ? {} : [])), { reorder: opts.base === undefined });
    // 前の形のファイル (集まりの外の欄)。ファイルが無ければ作らない (2 つの枝で作ると、作った日時の 1 行でぶつかる)。
    // ただし、集まりの外に中身のある欄 (拡張の名前空間など) を書くときは作る (作らないと、その欄が消える)
    if (store.single) {
      const rest = collectionRestToWrite(def, store.single, want);
      if (!same(rest, store.single) && await writeJSON(singleAbs, rest)) r.written.push(def.file);
    } else if (isRecord(want)) {
      const rest = collectionRestToWrite(def, null, want);
      if (restWorthCreating(def, rest)) {
        const doc = topOrdered(def, { ...(EMPTY_SINGLE[def.split]?.() ?? {}), ...rest });
        const created = def.parts.reduce<Rec>((acc, p) => withPartValue(acc, p.path, p.kind === "map" ? {} : []), doc);
        if (await writeJSON(singleAbs, created)) r.written.push(def.file);
      }
    }
    return { ...r, form: "split" };
  });
}

/**
 * harmony.json を書く直前 (writeJSON の鍵の中) に呼ぶ: 画面の遷移の直し。
 * - 前の形: 読んだときの遷移 (base) があれば、読んだときから変えた遷移だけを書く (いまの harmony.json の値を土台に)
 * - 新しい形: 遷移を 1 本ずつのファイルへ書き (同じ決め方)、harmony.json からは外す。両方の形なら断る
 * 渡された中身に遷移の欄が無ければ、遷移は変えない。返りは harmony.json に書く中身
 */
export async function prepareTransitionsWrite(filePath: string, next: unknown, prev: unknown, original: unknown, inMigration: boolean): Promise<unknown> {
  if (inMigration || !isRecord(next)) return next;
  const def = SCREEN_TRANSITIONS_DEF;
  const p = def.parts[0];
  const base = (entityListsBaseOf(original) ?? entityListsBaseOf(next) as Rec | null)?.screenTransitions as unknown;
  const incoming = partValueAt(next, p.path);
  const split = isCollectionSplit(def, prev ?? next);
  if (!split) {
    if (base === undefined || incoming === undefined || !isRecord(prev)) return next;
    const merged = mergeCollectionPartChange("array", partValueAt(prev, p.path), base, incoming);
    return same(merged, incoming) ? next : withPartValue(next, p.path, merged);
  }
  if (hasLegacyCollection(def, prev)) throw new CollectionBothFormsError(def);
  const root = path.dirname(filePath);
  // 読んだときの値が分からず、渡された遷移が、いまの harmony.json の中身の無い [] と同じ (harmony.json をファイルのまま読んで書き戻す道):
  // 遷移は変えない (全体の置き換えにすると、遷移のファイルを全部消す)
  const untouched = base === undefined && isRecord(prev) && same(incoming, partValueAt(prev, p.path));
  if (incoming !== undefined && !untouched) {
    const dataRoot = await ensureDataDirFromRoot(root);
    const file = lockFileOf(def, root, dataRoot);
    // 遷移の鍵は、移す命令だけがほかに取る。移す命令が持っていれば待たずに断る (この書き込みは harmony.json の書き込みの鍵を持っているので、
    // 待つと、harmony.json を書こうとする移す命令と待ち合いになる)。確かめてから鍵を取るまでに await を挟まない
    if (isFileLockHeld(file)) throw new Error(`${MIGRATING_TEXT} (${root})。保存を断りました (いまの内容は書いていません)。もう一度保存してください`);
    await withFileLock(file, () => collectionLockContext.run(file, async () => {
      const store = await readCollectionStore(def, root, { single: prev ?? next });
      const want = base !== undefined ? mergeCollectionPartChange("array", store.parts[0].value ?? [], base, incoming) : incoming;
      await writeParts(def, store, root, [want], { reorder: base === undefined });
    }));
  }
  // harmony.json には遷移を書かない (中身の無い [] がいまのファイルにあれば残す)
  const keepEmpty = Array.isArray(partValueAt(prev, p.path));
  return withPartValue(next, p.path, keepEmpty ? [] : undefined);
}

// ── 移す命令 ───────────────────────────────────────────────────────────────

export type CollectionStorageTarget = "split" | "single";

export interface CollectionDifference {
  /** 集まり (1 件のファイルのフォルダ) */
  part: string;
  id: string;
  /** 前の形のファイルの値 (無ければ undefined) */
  singleValue: unknown;
  /** 1 件のファイルの値 (無ければ undefined) */
  fileValue: unknown;
  used: "single" | "file";
}

export interface CollectionMigrationReport {
  kind: CollectionSplitName;
  dryRun: boolean;
  to: CollectionStorageTarget;
  from: "single" | "split" | "both";
  noop: boolean;
  /** 書く (書いた) ファイル (データフォルダからの道。harmony.json はワークスペースの根) */
  write: string[];
  /** 消す (消した) ファイル */
  remove: string[];
  differences: CollectionDifference[];
  backups: Array<{ file: string; place: string }>;
  /** 件数 (集まりのフォルダ → 件数) */
  counts: Record<string, number>;
  blockers: string[];
}

const backupPlace = (root: string, rel: string): string => `${path.join(root, BACKUP_DIR)} (${rel} の版。designer__list_versions で一覧・restore_version で戻せる)`;

/** 文字列の行の頭の字下げを、2 行目から n 文字ずらす (n < 0 は外す。外せない行があれば null) */
function shiftIndent(text: string, n: number): string | null {
  if (n === 0) return text;
  const lines = text.split("\n");
  for (let i = 1; i < lines.length; i++) {
    if (n > 0) lines[i] = " ".repeat(n) + lines[i];
    else {
      if (lines[i].trim() === "") { lines[i] = ""; continue; }
      if (!lines[i].startsWith(" ".repeat(-n))) return null;
      lines[i] = lines[i].slice(-n);
    }
  }
  return lines.join("\n");
}
function unitIndentOf(text: string): number {
  const m = /^\{\s*?\n([ ]+)"/.exec(text);
  return m ? m[1].length : 2;
}

/** 集まりの 1 件ずつの値の文字列 (ファイルの中のそのまま)。map は id → 文字列、array は id → 文字列 (id の無い 1 件は飛ばす) */
function partItemTexts(text: string, p: { path: readonly string[]; kind: "map" | "array"; keyOf?: (x: Rec) => string | undefined }): Map<string, string> | null {
  const raw = jsonMemberValueText(text, p.path.slice(0, -1), p.path[p.path.length - 1]);
  if (raw === null) return null;
  const out = new Map<string, string>();
  // 値の文字列の中を 1 段だけ読む (ふつうの JSON の読み方で、欄と要素の始まりと終わりを探す)
  const t = raw;
  let i = 1;
  const ws = () => { while (i < t.length && /\s/.test(t[i])) i++; };
  const skip = (): number => {
    const start = i;
    const c = t[i];
    if (c === '"') { i++; while (i < t.length) { if (t[i] === "\\") { i += 2; continue; } if (t[i] === '"') { i++; break; } i++; } return start; }
    if (c === "{" || c === "[") {
      let depth = 0;
      while (i < t.length) {
        const ch = t[i];
        if (ch === '"') { skip(); continue; }
        if (ch === "{" || ch === "[") depth++;
        else if (ch === "}" || ch === "]") { depth--; if (depth === 0) { i++; break; } }
        i++;
      }
      return start;
    }
    while (i < t.length && !/[,}\]\s]/.test(t[i])) i++;
    return start;
  };
  ws();
  while (i < t.length && t[i] !== "}" && t[i] !== "]") {
    if (p.kind === "map") {
      const ks = skip();
      let key: string;
      try { key = JSON.parse(t.slice(ks, i)) as string; } catch { return null; }
      ws(); if (t[i] !== ":") return null; i++; ws();
      const vs = skip();
      out.set(key, t.slice(vs, i));
    } else {
      const vs = skip();
      const vt = t.slice(vs, i);
      try { const v = JSON.parse(vt) as unknown; const k = collectionItemKey(p, v); if (k !== undefined) out.set(k, vt); } catch { return null; }
    }
    ws(); if (t[i] === ",") { i++; ws(); }
  }
  return out;
}

/** 1 件のファイルの文字列。値は前の形のファイルの中の文字のまま (字下げだけをずらす)。ずらせないときは、ふつうの書き方 */
function entryFileText(schemaRef: string | undefined, order: number, value: unknown, valueText: string | null, valueIndent: number): string {
  const shifted = valueText === null ? null : shiftIndent(valueText, 2 - valueIndent);
  const body = shifted ?? (shiftIndent(JSON.stringify(value, null, 2), 2) as string);
  return `{\n${schemaRef !== undefined ? `  "$schema": ${JSON.stringify(schemaRef)},\n` : ""}  "order": ${JSON.stringify(order)},\n  "value": ${body}\n}\n`;
}

/** 印の split を差し替えた storageFormat (writtenBy は、印を新しく付けるときだけ今の版にする) */
function nextStorageFormat(cur: Rec, mutate: (split: string[]) => string[]): unknown {
  const sf = isRecord(cur.storageFormat) ? cur.storageFormat : null;
  const names = mutate(sf && Array.isArray(sf.split) ? (sf.split as string[]).filter((x) => typeof x === "string") : []);
  const hadSplit = !!sf && Array.isArray(sf.split) && (sf.split as unknown[]).length > 0;
  const writtenBy = hadSplit ? sf!.writtenBy : (harmonyVersion() || undefined);
  if (!names.length) return undefined;
  return { ...(sf ?? {}), version: typeof sf?.version === "number" ? sf.version : 1, split: names, ...(writtenBy !== undefined ? { writtenBy } : {}) };
}

/**
 * harmony.json を、印 (と、遷移の集まり) だけを差し替えて書く (ほかの欄の文字は変えない)。
 * partText: 遷移の集まりを戻す文字列 (null = 外す。undefined = 触らない)
 */
async function writeHarmonyEdit(root: string, mutate: (split: string[]) => string[], transitions?: { remove: boolean } | { text: string; value: unknown }, verify?: (cur: Rec) => void): Promise<void> {
  const file = harmonyFile(root);
  const text = await fs.readFile(file, "utf-8");
  const cur = JSON.parse(text) as Rec;
  // 読んだ harmony.json が、移す命令の決めた中身と合うか (合わなければ、ほかの書き込みが入った。書かずに断る)
  verify?.(cur);
  let next: Rec = { ...cur };
  const sf = nextStorageFormat(cur, mutate);
  if (sf === undefined) delete next.storageFormat; else next.storageFormat = sf;
  const p = SCREEN_TRANSITIONS_DEF.parts[0];
  let t: string | null = text;
  if (transitions && "remove" in transitions && transitions.remove) {
    next = collectionRestOf(SCREEN_TRANSITIONS_DEF, next);
    // 遷移の欄は中身の無い [] にして残す (欄の場所が残るので、戻すと 1 文字も違わない)
    if (Array.isArray(partValueAt(cur, p.path)) && (partValueAt(cur, p.path) as unknown[]).length) t = setJsonMemberText(t, ["entities"], "screenTransitions", null, [], "[]");
  } else if (transitions && "text" in transitions) {
    next = withPartValue(next, p.path, transitions.value);
    t = isRecord(cur.entities)
      ? setJsonMemberText(t, ["entities"], "screenTransitions", null, keysBefore(SCREEN_TRANSITIONS_DEF, 0), transitions.text)
      : null;
  }
  if (t !== null) {
    if (next.storageFormat === undefined) t = removeJsonMemberText(t, [], "storageFormat");
    else {
      const canon = formatDesignJson(file, next, cur);
      t = setJsonMemberText(t, [], "storageFormat", null, ["schemaVersion", "$schema"], jsonMemberValueText(canon, [], "storageFormat") ?? undefined);
    }
  }
  let ok = false;
  if (t !== null) { try { const d = JSON.parse(t) as Rec; ok = sameOrdered(d.storageFormat, next.storageFormat) && same(d, next); } catch { ok = false; } }
  // 読んでから書くまでに、ほかの書き込みが入ったら書かない (読んだ文字列を差し替えて書くので)
  if (ok && t !== null) await writeJsonText(file, t, { expectedPrev: text });
  else await writeJSON(file, next);
  markCache.delete(file);
}

/** 集まりの値の文字列 (1 件ずつのファイルの値の文字のまま、字下げを深さに合わせる) */
function partText(kind: "map" | "array", items: ReadonlyArray<{ id: string; value: unknown; text?: string }>, unit: number, depth: number): string {
  if (!items.length) return kind === "map" ? "{}" : "[]";
  const pad = " ".repeat(unit * (depth + 1));
  const itemText = (x: { value: unknown; text?: string }): string => {
    const raw = x.text ? jsonMemberValueText(x.text, [], "value") : null;
    const shifted = raw !== null ? shiftIndent(raw, unit * (depth + 1) - 2) : null;
    return shifted ?? (shiftIndent(JSON.stringify(x.value, null, unit), unit * (depth + 1)) as string);
  };
  const body = items.map((x) => (kind === "map" ? `${pad}${JSON.stringify(x.id)}: ${itemText(x)}` : `${pad}${itemText(x)}`)).join(",\n");
  return kind === "map" ? `{\n${body}\n${" ".repeat(unit * depth)}}` : `[\n${body}\n${" ".repeat(unit * depth)}]`;
}

/** この種類の保存の形の移し替え (to: split = 1 件 1 ファイル / single = 前の形)。既定は予行 */
export async function migrateCollectionStorage(def: CollectionSplitDef, root: string, to: CollectionStorageTarget, opts: { apply?: boolean } = {}): Promise<CollectionMigrationReport> {
  if (to !== "split" && to !== "single") throw new Error(`to は "split" (1 件 1 ファイル) か "single" (前の形) です (got ${JSON.stringify(to)})`);
  const apply = opts.apply === true;
  const plan = async (): Promise<{ report: CollectionMigrationReport; run: () => Promise<void> }> => {
    const dataRoot = await resolveDataRoot(root);
    markCache.delete(harmonyFile(root));
    forgetSources(def, dataRoot);
    const split = await isCollectionSplitAt(def, root);
    const singleAbs = collectionSingleFile(def, root, dataRoot);
    const singleRel = def.file;
    const singleText = await fs.readFile(singleAbs, "utf-8").catch(() => null);
    let singleDoc: unknown = null;
    let singleError: string | undefined;
    if (singleText !== null) { try { singleDoc = JSON.parse(singleText); } catch (e) { singleError = (e as Error).message; } }
    const files = await readSources(def, root, dataRoot);
    const store = mergeCollectionSources(def, { split, single: singleText === null ? null : singleError !== undefined ? { error: singleError } : { doc: singleDoc }, files });
    const from = store.mode;
    const report: CollectionMigrationReport = { kind: def.split, dryRun: !apply, to, from, noop: false, write: [], remove: [], differences: [], backups: [], counts: {}, blockers: [] };
    const relOf = (abs: string) => path.relative(dataRoot, abs).split(path.sep).join("/");
    if (singleError !== undefined) report.blockers.push(`${singleRel} を読めません (${singleError})。直してから移してください`);
    for (const i of store.issues) if (i.severity === "error") report.blockers.push(`${i.message} (直すか消してから移してください)`);
    // 片付け忘れのファイル (前の形): 読んで、違いを知らせる (前の形の値を残す)
    const leftovers = from === "single" && store.hasFiles ? mergeCollectionSources(def, { split: true, single: null, files }) : null;
    if (leftovers) for (const i of leftovers.issues) if (i.severity === "error" && !report.blockers.some((b) => b.startsWith(i.message))) report.blockers.push(`${i.message} (直すか消してから移してください)`);

    // 移したあとの集まり (前の形: 前の形のファイル。片付け忘れは捨てる / 新しい形・両方: まとめたもの (同じ id はファイルの値))
    const whole = def.parts.map((p, i) => (from === "single" ? partValueAt(singleDoc, p.path) : store.parts[i].value));
    def.parts.forEach((p, i) => {
      const items = partItems(p, whole[i]);
      report.counts[p.dir] = items.length;
      // 名前の元の欄の無い 1 件: 両方の形では、まとめたもの (whole) からはもう外れているので、前の形のファイルそのものを数える (見落とすと、前の形の集まりを空にするときに消える)
      const rawItems = from === "single" ? whole[i] : partValueAt(singleDoc, p.path);
      if (p.kind === "array" && Array.isArray(rawItems)) {
        const noId = (rawItems as unknown[]).filter((x) => collectionItemKey(p, x) === undefined).length;
        const k = p.keyLabel ?? "id";
        if (noId) report.blockers.push(`${singleRel} の${p.label}に、${k} の無いものが ${noId} 件あります (${k} をファイル名にするので移せません。${k} を付けるか消してください)`);
      }
      const ids = items.map((x) => x.id);
      const seen = new Set<string>();
      for (const id of ids) { if (seen.has(id)) report.blockers.push(`${p.label}の id「${id}」が 2 つあります (同じファイル名になるので移せません)`); seen.add(id); }
      if (to === "split") {
        for (const id of ids) { const pr = collectionIdProblem(id); if (pr) report.blockers.push(`${p.label}「${id}」: ${pr}`); }
        for (const [a, b] of caseCollisions(ids.map(encodeCollectionId))) report.blockers.push(`${p.label}のファイル名「${a}」と「${b}」は、大文字と小文字だけが違います (Windows・Mac では同じファイルになるので移せません)`);
      }
      if (leftovers) {
        const curById = new Map(items.map((x) => [x.id, x.value]));
        for (const id of leftovers.parts[i].ids) {
          const fv = leftovers.parts[i].valueOf[id];
          if (!curById.has(id) || !same(curById.get(id), fv)) report.differences.push({ part: p.dir, id, singleValue: curById.get(id), fileValue: fv, used: "single" });
        }
      }
      if (from === "both") {
        const singleById = new Map(partItems(p, partValueAt(singleDoc, p.path)).map((x) => [x.id, x.value]));
        for (const id of store.parts[i].ids) {
          if (singleById.has(id) && !same(singleById.get(id), store.parts[i].valueOf[id])) report.differences.push({ part: p.dir, id, singleValue: singleById.get(id), fileValue: store.parts[i].valueOf[id], used: "file" });
        }
      }
    });
    report.blockers = [...new Set(report.blockers)];
    const unit = unitIndentOf(singleText ?? "");

    if (to === "split") {
      if (from === "split") { report.noop = true; return { report, run: async () => undefined }; }
      const writes: Array<{ abs: string; text: string; value: unknown; order: number }> = [];
      const removes: string[] = [];
      for (let i = 0; i < def.parts.length; i++) {
        const p = def.parts[i];
        const items = partItems(p, whole[i]);
        const cur: Record<string, number | undefined> = from === "both" ? store.parts[i].orderOf : {};
        const orders = assignLayoutComponentOrders(items.map((x) => x.id), cur);
        const singleTexts = singleText !== null ? partItemTexts(singleText, p) : null;
        const singleById = new Map(partItems(p, partValueAt(singleDoc, p.path)).map((x) => [x.id, x.value]));
        for (const x of items) {
          const abs = collectionEntryFile(def, i, dataRoot, x.id);
          const had = from === "both" && Object.prototype.hasOwnProperty.call(store.parts[i].valueOf, x.id);
          if (had && same(store.parts[i].valueOf[x.id], x.value) && store.parts[i].orderOf[x.id] === orders[x.id] && store.parts[i].fileOf[x.id] === relOf(abs)) continue;
          // 値の文字: 前の形のファイルにあればその文字 (ファイルにしか無ければファイルの文字)。字下げだけをずらす
          const fromSingle = singleTexts && singleById.has(x.id) && same(singleById.get(x.id), x.value) ? singleTexts.get(x.id) ?? null : null;
          const ref = entrySchemaRef(def, undefined, abs);
          let text: string;
          if (fromSingle !== null) text = entryFileText(ref, orders[x.id], x.value, fromSingle, unit * (p.path.length + 1));
          else {
            const fileRel = had ? store.parts[i].fileOf[x.id] : undefined;
            const ft = fileRel ? (await readCached(path.join(dataRoot, ...fileRel.split("/"))))?.text : undefined;
            text = entryFileText(ref, orders[x.id], x.value, ft ? jsonMemberValueText(ft, [], "value") : null, 2);
          }
          writes.push({ abs, text, value: x.value, order: orders[x.id] });
          report.write.push(relOf(abs));
        }
        // 全体に無いファイル・決まりと違う名前のファイルは消す
        const wantRels = new Set(items.map((x) => relOf(collectionEntryFile(def, i, dataRoot, x.id))));
        for (const f of files.filter((f) => f.part === i)) {
          const r = `${p.dir}/${f.name}`;
          if (!wantRels.has(r)) removes.push(r);
        }
      }
      report.remove.push(...removes);
      report.write.push("harmony.json");
      const legacy = hasLegacyCollection(def, singleDoc);
      if (legacy && !def.atRoot) report.write.push(singleRel);
      const run = async () => {
        // 大文字と小文字だけが違う名前の古いファイルは、先に消す (Windows・Mac では書くファイルと同じファイル。書いたあとに消すと、いま書いた中身が消える)
        const writeLower = new Set(writes.map((w) => w.abs.toLowerCase()));
        const isTwin = (r: string) => { const abs = path.join(dataRoot, ...r.split("/")); return writeLower.has(abs.toLowerCase()) && !writes.some((w) => w.abs === abs); };
        for (const r of removes.filter(isTwin)) await unlinkIfExists(path.join(dataRoot, ...r.split("/")));
        // (1) 1 件ずつのファイルを書く (前の形のファイルはまだそのまま。ここで止まっても前の形として読める)
        for (const w of writes) {
          await fs.mkdir(path.dirname(w.abs), { recursive: true });
          let ok = false;
          try { const d = JSON.parse(w.text) as Rec; ok = sameOrdered(d.value, w.value) && d.order === w.order; } catch { ok = false; }
          if (ok) await writeJsonText(w.abs, w.text);
          else await writeJSON(w.abs, makeCollectionEntryFile(w.value, w.order, entrySchemaRef(def, undefined, w.abs)));
        }
        for (const r of removes.filter((x) => !isTwin(x))) await unlinkIfExists(path.join(dataRoot, ...r.split("/")));
        // (2) 読み直して、まとめた集まりが前の集まりと同じ (値・並び) かを確かめる
        forgetSources(def, dataRoot);
        const after = mergeCollectionSources(def, { split: true, single: null, files: await readSources(def, root, dataRoot) });
        def.parts.forEach((p, i) => {
          const want = partItems(p, whole[i]);
          const got = partItems(p, after.parts[i].value);
          if (!sameOrdered(got.map((x) => x.id), want.map((x) => x.id)) || !same(got.map((x) => x.value), want.map((x) => x.value))) {
            throw new Error(`${def.label} (${p.label}) を 1 件ずつのファイルに書いたあと、読み直した中身が前の中身と違いました (ほかの書き込みが入ったかもしれません)。${singleRel} はまだ前の形のままです。もう一度流してください`);
          }
        });
        if (def.atRoot) {
          // (3) 印を付け、harmony.json から遷移を外す (1 回の書き込み)
          await writeHarmonyEdit(root, (names) => [...names.filter((x) => x !== def.split), def.split], { remove: true }, (cur) => {
            // 1 本ずつのファイルに書いた遷移と、いまの harmony.json の遷移が同じか (前の形の保存が、移す最中に遷移を足した・直した)
            if (from === "single" && !same(partValueAt(cur, def.parts[0].path) ?? [], whole[0] ?? [])) throw new Error(`${def.label}をファイルに書いたあと、harmony.json の遷移がほかの書き込みで変わりました。harmony.json はまだ前の形のままです。もう一度流してください`);
          });
        } else {
          // (3) 印を付ける (ここで止まると両方の形: 読めて、もう一度流すと片付く) (4) 前の形のファイルから中身のある集まりを外す
          await writeHarmonyEdit(root, (names) => [...names.filter((x) => x !== def.split), def.split]);
          if (singleText !== null && legacy) {
            const nowText = await fs.readFile(singleAbs, "utf-8");
            const nowDoc = JSON.parse(nowText) as Rec;
            const restNow = collectionRestOf(def, nowDoc);
            let t: string | null = nowText;
            // 集まりの欄は中身の無い {} / [] にして残す (欄の場所が残るので、戻すと 1 文字も違わない)
            for (const p of def.parts) if (t !== null && !same(partValueAt(nowDoc, p.path), partValueAt(restNow, p.path))) t = setJsonMemberText(t, p.path.slice(0, -1), p.path[p.path.length - 1], null, [], p.kind === "map" ? "{}" : "[]");
            let ok = false;
            if (t !== null) { try { ok = sameOrdered(JSON.parse(t), restNow); } catch { ok = false; } }
            if (ok && t !== null) await writeJsonText(singleAbs, t);
            else await writeJSON(singleAbs, restNow);
          }
        }
        if (report.differences.some((d) => d.used === "file")) report.backups.push({ file: singleRel, place: backupPlace(root, def.atRoot ? singleRel : `${path.basename(dataRoot)}/${singleRel}`) });
        if (report.differences.some((d) => d.used === "single")) report.backups.push({ file: `${def.parts[0].dir.split("/")[0]}/`, place: backupPlace(root, `${path.basename(dataRoot)}/${def.parts[0].dir.split("/")[0]}/…`) });
      };
      return { report, run };
    }

    // to === "single"
    if (from === "single" && !store.hasFiles) { report.noop = true; return { report, run: async () => undefined }; }
    const anyItems = whole.some((v, i) => partItems(def.parts[i], v).length > 0);
    if (from !== "single") {
      // 1 件も無く前の形のファイルも無いワークスペースでは、前の形のファイルを作らない (印を外すだけ)
      if (!def.atRoot && (singleText !== null || anyItems)) report.write.push(singleRel);
      report.write.push("harmony.json");
    }
    for (const f of files) report.remove.push(`${def.parts[f.part].dir}/${f.name}`);
    const run = async () => {
      if (from !== "single") {
        // (1) まとめた集まりを前の形のファイルに書く (集まりを足す所のほかの文字は変えない)。ここで止まると両方の形 (読める)
        const fresh = await readSources(def, root, dataRoot);
        const textOf = new Map<string, string>();
        for (const f of fresh) { const r = await readCached(path.join(partDir(def, f.part, dataRoot), f.name)); if (r?.text) textOf.set(`${f.part}\u0000${decodeName(f.name)}`, r.text); }
        const partTextOf = (i: number, u: number): string => partText(def.parts[i].kind, partItems(def.parts[i], whole[i]).map((x) => ({ ...x, text: textOf.get(`${i}\u0000${x.id}`) })), u, def.parts[i].path.length);
        if (def.atRoot) {
          const v = whole[0];
          if (v !== undefined) {
            const hText = await fs.readFile(singleAbs, "utf-8");
            await writeHarmonyEdit(root, (names) => names.filter((x) => x !== def.split), { text: partTextOf(0, unitIndentOf(hText)), value: v });
          } else await writeHarmonyEdit(root, (names) => names.filter((x) => x !== def.split));
        } else {
          const nowText = await fs.readFile(singleAbs, "utf-8").catch(() => null);
          if (nowText !== null || anyItems) {
            await fs.mkdir(path.dirname(singleAbs), { recursive: true });
            // 前の形のファイルが無い (新しい形で、前の形のファイルを作らないまま箱を置いた) ときは、前の版の Harmony のスキーマにも合う形で作る:
            // $schema と updatedAt (作った日時) を入れ、集まりは無くても中身の無い {} / [] を置く (前の形のスキーマの必須の欄)
            let wantDoc: Rec = nowText !== null ? JSON.parse(nowText) as Rec : EMPTY_SINGLE[def.split] ? EMPTY_SINGLE[def.split]() : {
              $schema: stableSchemaRef(SINGLE_SCHEMAS[def.split], undefined, singleAbs),
              ...Object.fromEntries(def.parts.map((p) => [p.path[p.path.length - 1], p.kind === "map" ? {} : []])),
              updatedAt: new Date().toISOString(),
            };
            def.parts.forEach((p, i) => { if (whole[i] !== undefined) wantDoc = withPartValue(wantDoc, p.path, whole[i]); });
            wantDoc = topOrdered(def, wantDoc);
            let t: string | null = nowText;
            if (t !== null) {
              const u = unitIndentOf(t);
              def.parts.forEach((p, i) => {
                if (t === null || whole[i] === undefined) return;
                t = setJsonMemberText(t, p.path.slice(0, -1), p.path[p.path.length - 1], null, keysBefore(def, i), partTextOf(i, u));
              });
            }
            let ok = false;
            if (t !== null) { try { ok = same(JSON.parse(t), wantDoc); } catch { ok = false; } }
            if (ok && t !== null) await writeJsonText(singleAbs, t);
            else await writeJSON(singleAbs, wantDoc);
          }
          // (2) 印を外す
          await writeHarmonyEdit(root, (names) => names.filter((x) => x !== def.split));
        }
        // 確かめ: 前の形のファイルを読み直して、集まりが同じか
        const back = await readJSON<unknown>(singleAbs);
        def.parts.forEach((p, i) => {
          if (whole[i] === undefined) return;
          if (!same(partValueAt(back, p.path), whole[i])) throw new Error(`${def.label} (${p.label}) を ${singleRel} に書いたあと、読み直した中身が違いました。1 件ずつのファイルは消していません。もう一度流してください`);
        });
      }
      // (3) 1 件ずつのファイルとフォルダを消す (消す直前の内容は版に残る)
      for (const f of files) await unlinkIfExists(path.join(partDir(def, f.part, dataRoot), f.name));
      for (let i = 0; i < def.parts.length; i++) await fs.rmdir(partDir(def, i, dataRoot)).catch(() => undefined);
      await fs.rmdir(topDirOf(def, dataRoot)).catch(() => undefined);
      // 拡張の 1 件のファイルの親 (extension-entries/) も、空になったら消す
      if (collectionTopDir(def).includes("/")) await fs.rmdir(path.join(dataRoot, collectionTopDir(def).split("/")[0])).catch(() => undefined);
      if (report.differences.some((d) => d.used === "file")) report.backups.push({ file: singleRel, place: backupPlace(root, def.atRoot ? singleRel : `${path.basename(dataRoot)}/${singleRel}`) });
    };
    return { report, run };
  };

  const first = await plan();
  if (first.report.noop || first.report.blockers.length || !apply) return first.report;
  // 実行: 一覧の鍵 → ほかの書き込みを待たせる印 → この種類の鍵 の順に取り、もう一度計画して (待つあいだの変化を入れる) 書く
  return withProjectLock(root, () => runStorageMigration(root, async () => {
    const dataRoot = await ensureDataDirFromRoot(root);
    const file = lockFileOf(def, root, dataRoot);
    return withFileLock(file, () => collectionLockContext.run(file, async () => {
      const p = await plan();
      if (p.report.noop || p.report.blockers.length) return { ...p.report, dryRun: false };
      try { await p.run(); } finally { markCache.delete(harmonyFile(root)); forgetSources(def, dataRoot); }
      return { ...p.report, dryRun: false };
    }));
  }));
}

const decodeName = (name: string): string => {
  try { return decodeURIComponent(name.slice(0, -5)).normalize("NFC"); } catch { return name.slice(0, -5); }
};

/** 試験用: 読み出しの写しを忘れる */
export function clearCollectionCache(): void { fileCache.clear(); markCache.clear(); sourcesCache.clear(); mergedCache.clear(); }

export { collectionEntryOfFile };
