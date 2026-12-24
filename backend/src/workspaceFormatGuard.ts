/**
 * ワークスペースの保存の形の印 (`harmony.json` の `storageFormat`) の守り (#1828)。
 *
 * この版が知らない形のワークスペースは、開く前・読む前・書く前に断る (判定は @harmony/shared の checkWorkspaceFormat)。
 * - 開く: inspectWorkspacePath (画面・最近開いた一覧・URL・MCP・接続の URL・起動時の復元) と、作業先を決める所
 * - 読む: resolveDataRoot (ほぼすべての読み書きが最初に呼ぶ。storageCore.ts)
 * - 書く: writeJSON の直前の検査 (下の installWorkspaceFormatWriteGuard)。開いているあいだに外 (git の取り込みなど) で印が変わっても、次の保存を断る
 * この版は印をどこにも書かない。仕様: docs/spec/schema-migration.md「保存の形の印」
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { SUPPORTED_SCHEMA_VERSION, checkWorkspaceFormat, hasLegacyEntityLists, isEntityListsSplit, UnsupportedWorkspaceFormatError, type WorkspaceFormatProblem } from "@harmony/shared";

export { UnsupportedWorkspaceFormatError };

const PROJECT_ROOT = path.resolve(import.meta.dirname, "../..");
let _version: string | undefined;
/** この Harmony の版 (ルートの package.json の version。断る文に入れる) */
export function harmonyVersion(): string {
  if (_version === undefined) {
    try {
      const v = (JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "package.json"), "utf-8")) as { version?: unknown }).version;
      _version = typeof v === "string" ? v : "";
    } catch { _version = ""; }
  }
  return _version;
}

/**
 * この backend が知っているスキーマの版 (移行の枠組みの最新の版。schemaMigration.ts の LATEST_SCHEMA_VERSION と同じ v3 から始まる)。
 * 移行を、より新しい版を最新として流したとき (migrateWorkspace の latest) は、その版まで知っているとみなす
 * (その版へ移したワークスペースを、移した backend 自身が断らない)
 */
let knownSchemaVersion = SUPPORTED_SCHEMA_VERSION;
const svNum = (v: string): number => Number(/^v(\d+)$/.exec(v)?.[1] ?? NaN);
export function noteKnownSchemaVersion(v: string): void {
  if (svNum(v) > svNum(knownSchemaVersion)) { knownSchemaVersion = v; cache.clear(); }
}

/** harmony.json の中身から、読めない形かを決める (読めるなら null) */
export function workspaceFormatProblemOf(project: unknown, root?: string): WorkspaceFormatProblem | null {
  return checkWorkspaceFormat(project, { harmonyVersion: harmonyVersion() || undefined, supportedSchemaVersion: knownSchemaVersion, ...(root ? { where: root } : {}) });
}

/** 判定の決まりが変わった回数 (resolveDataRoot の写しが、古い判定を使い回さないため) */
export function formatRulesKey(): string { return knownSchemaVersion; }

/** 読めない形なら例外 */
export function assertWorkspaceFormatOf(project: unknown, root?: string): void {
  const problem = workspaceFormatProblemOf(project, root);
  if (problem) throw new UnsupportedWorkspaceFormatError(problem);
}

/** harmony.json の状態 (大きさ + 更新時刻) → 判定。状態が変わらないあいだ、読み直さない */
const cache = new Map<string, { sig: string; problem: WorkspaceFormatProblem | null }>();

/**
 * ワークスペース (root) の harmony.json をいま読み、読めない形かを決める。harmony.json が無い・JSON でないときは null
 * (今までの扱い: 無ければ初期化の案内、壊れていれば読めないエラー)
 */
export async function workspaceFormatProblemAt(root: string): Promise<WorkspaceFormatProblem | null> {
  const file = path.join(root, "harmony.json");
  let sig: string;
  try { const st = await fsp.stat(file); if (!st.isFile()) return null; sig = `${st.size}:${st.mtimeMs}`; } catch { return null; }
  const hit = cache.get(file);
  if (hit && hit.sig === sig) return hit.problem;
  let data: unknown;
  try { data = JSON.parse(await fsp.readFile(file, "utf-8")); } catch { return null; }
  const problem = workspaceFormatProblemOf(data, root);
  cache.set(file, { sig, problem });
  return problem;
}

/** ワークスペース (root) が読めない形なら例外 */
export async function assertWorkspaceFormatAt(root: string): Promise<void> {
  const problem = await workspaceFormatProblemAt(root);
  if (problem) throw new UnsupportedWorkspaceFormatError(problem);
}

/** 同期版 (起動時の固定モードの確かめ用) */
export function workspaceFormatProblemAtSync(root: string): WorkspaceFormatProblem | null {
  let data: unknown;
  try { data = JSON.parse(fs.readFileSync(path.join(root, "harmony.json"), "utf-8")); } catch { return null; }
  return workspaceFormatProblemOf(data, root);
}

/** ファイルの道から、それを含むワークスペース (harmony.json のあるフォルダ) を探す。いちばん近いもの。見つからなければ null */
export async function findWorkspaceRoot(filePath: string, maxDepth = 8): Promise<string | null> {
  let dir = path.dirname(path.resolve(filePath));
  for (let i = 0; i < maxDepth; i++) {
    try { if ((await fsp.stat(path.join(dir, "harmony.json"))).isFile()) return dir; } catch { /* 無い */ }
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
  return null;
}

/**
 * 書く直前の検査。書く先のファイルを含むワークスペースの harmony.json (いまディスクにあるもの) が読めない形なら、書かずに断る。
 * harmony.json そのものを書くときは、書く中身に読めない印があっても断る (この版は印を書かない)
 */
export async function workspaceFormatWriteGuard(filePath: string, data: unknown): Promise<void> {
  if (path.basename(filePath) === "harmony.json") {
    const problem = workspaceFormatProblemOf(data, path.dirname(filePath));
    if (problem) throw new UnsupportedWorkspaceFormatError(problem);
  }
  await assertWorkspaceFormatForFile(filePath);
}

/**
 * 書く先のファイルを含むワークスペースの、いまディスクにある harmony.json が読めない形なら例外。
 * writeJSON は、書き始める前と、置き換える (rename) 直前の 2 回呼ぶ: 外 (git の取り込みなど) で印が付くのと、こちらの harmony.json の
 * 書き込みが重なると、古い中身で印を消してしまう (本物の backend で、3 つの接続が書き続ける最中に印を付けて見つけた)。
 * 置き換える直前にも確かめて、すきまを置き換えの直前だけにする (ファイルの置き換えを外の書き込みと不可分にはできない。schema-migration.md)
 */
export async function assertWorkspaceFormatForFile(filePath: string): Promise<void> {
  const root = await findWorkspaceRoot(filePath);
  if (root) await assertWorkspaceFormatAt(root);
}

/** ワークスペースの保存の形 (#1829): 一覧を持たない形か (印の split に entity-lists)・harmony.json に前の形の一覧もあるか・データフォルダ */
export interface WorkspaceStorageState { entityListsSplit: boolean; legacyEntityLists: boolean; dataDir: string | null }
const storageCache = new Map<string, { sig: string; state: WorkspaceStorageState | null }>();

/** ワークスペース (root) の、いまディスクにある harmony.json から保存の形を読む。harmony.json が無い・読めなければ null。状態が変わらないあいだ読み直さない */
export async function workspaceStorageStateAt(root: string): Promise<WorkspaceStorageState | null> {
  const file = path.join(root, "harmony.json");
  let sig: string;
  try { const st = await fsp.stat(file); if (!st.isFile()) return null; sig = `${st.size}:${st.mtimeMs}:${st.ino}`; } catch { return null; }
  const hit = storageCache.get(file);
  if (hit && hit.sig === sig) return hit.state;
  let data: unknown;
  try { data = JSON.parse(await fsp.readFile(file, "utf-8")); } catch { storageCache.set(file, { sig, state: null }); return null; }
  const dataDir = data && typeof data === "object" && typeof (data as { dataDir?: unknown }).dataDir === "string" ? (data as { dataDir: string }).dataDir : null;
  const state: WorkspaceStorageState = { entityListsSplit: isEntityListsSplit(data), legacyEntityLists: hasLegacyEntityLists(data), dataDir: dataDir || null };
  storageCache.set(file, { sig, state });
  return state;
}
