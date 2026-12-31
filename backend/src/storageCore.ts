/**
 * storageCore.ts — projectStorage.ts の土台 (ワークスペースの harmony.json から dataDir を解決する・データフォルダの配置・
 * JSON の読み書き (一時ファイル → rename・上書き前の版・原因別のエラー)・同じファイルへの更新の直列化)。
 * 種類ごとの読み書き (projectStorage.ts / docStore.ts) が、ここを使う。projectStorage.ts が、公開するものを再 export する。
 */
import { backupBeforeOverwrite } from "./fileBackup.js";
import { explainWriteError } from "./writeErrors.js";
import { guardedFileWriteWith, omitReadMeta } from "./writeExpectations.js";
import { countLayoutOnlyPlaces, layoutNoticeWanted, noteLayoutOnlyChange } from "./layoutOnlyChanges.js";
import { adoptTimestamps, formatDesignJson, keepFileCreatedUpdatedAt, keepSchemaRef, keepWorkspaceUpdatedAt, sameIgnoringTimestamps } from "./designFileFormat.js";
import { applyFileSummaries, fileSummaries, noteOwnWrite } from "./registrySummaries.js";
import fs from "fs/promises";
import path from "path";
import crypto from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { workspaceContextManager } from "./workspaceState.js";
import { assertWorkspaceFormatForFile, formatRulesKey, workspaceFormatProblemOf, workspaceFormatWriteGuard, UnsupportedWorkspaceFormatError } from "./workspaceFormatGuard.js";

/** スキーマ (schemas/) のフォルダ */
export const SCHEMAS_DIR = path.resolve(import.meta.dirname, "../../schemas");

// ── path 解決ヘルパー (#671 + #700 R-2) ─────────────────────────────────────
// workspace 切替に追従するため、絶対パス constant を廃止し getter 関数化。
//
// レース対策 (#676 review 7 周目): 各 getter は optional root を受け、未指定なら
// requireActivePath(clientId) からフォールバック取得する。複数 path を生成する公開関数は
// 関数開始時に root を 1 度だけスナップショットし、すべての helper にそれを渡す
// ことで、操作中に workspace 切替が起きても書き込み先が分散しないようにする。
//
// #700 R-2: LEGACY 削除。clientId 必須。root は内部 helper 専用 (snapshot 規約)。
// #851 R-2: dataDir 解決を追加。harmony.json を on-demand 読み取り。

/**
 * clientId から per-session active root を解決するヘルパー (#700 R-2)。
 * clientId が渡された場合は WorkspaceContextManager 経由で解決。
 * root が渡された場合は snapshot path を直接使用 (内部 helper 向け)。
 */
export function resolveRoot(clientId: string): string {
  return workspaceContextManager.requireActivePath(clientId);
}

// ── Workspace marker file (harmony.json) ────────────────────────────────────

/**
 * harmony.json ファイルのパスを返す (#851 R-2 D-7)。
 * workspace folder root 直下に固定 (dataDir 配下ではない — chicken-and-egg 回避)。
 */
export const harmonyFile = (root: string): string => path.join(root, "harmony.json");

/** harmony.json の状態 (大きさ + 更新時刻) → dataDir の値と保存の形の判定。状態が変わらないあいだ、読み直さない (下の resolveDataRoot) */
const dataDirCache = new Map<string, { sig: string; rules: string; dataDir: string; formatProblem: ReturnType<typeof workspaceFormatProblemOf> }>();

/**
 * harmony.json を読み取り、dataDir フィールドを解決して <root>/<dataDir> を返す。
 * harmony.json が存在しない/dataDir が不正な場合は Error を throw する (#851 R-2)。
 *
 * ほぼすべての読み書きが、最初にこれを呼ぶ。以前は毎回 harmony.json 全体を読んで JSON.parse していたので、一覧 (登録簿) が大きい
 * プロジェクト (約 2,900 件で約 1 MB) では、設計 1 件を読むたびに 1 MB を解析し、全件を読む処理が件数の 2 乗で遅くなっていた
 * (設計書の入力 8.5 秒)。ファイルの状態 (大きさ + 更新時刻) が変わらないあいだは、前の結果を使い回す (書き換えは一時ファイル → rename で、
 * 更新時刻が変わる)。
 *
 * この版が知らない保存の形の印 (`storageFormat`) を持つワークスペースは、読み違えないよう、ここで断る
 * (UnsupportedWorkspaceFormatError。#1828。開いているあいだに外で印が変わったときも、次の読み書きで断る)。
 */
export async function resolveDataRoot(root: string): Promise<string> {
  const filePath = harmonyFile(root);
  let sig: string | null = null;
  try { const st = await fs.stat(filePath); sig = `${st.size}:${st.mtimeMs}`; } catch { /* 下で、読めないエラーにする */ }
  const hit = sig !== null ? dataDirCache.get(filePath) : undefined;
  if (hit && hit.sig === sig && hit.rules === formatRulesKey()) {
    if (hit.formatProblem) throw new UnsupportedWorkspaceFormatError(hit.formatProblem);
    return path.join(root, hit.dataDir);
  }
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf-8");
  } catch {
    throw new Error(`harmony.json が見つかりません: ${filePath}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`harmony.json の JSON パースに失敗しました: ${filePath}`);
  }
  // dataDir より先に見る (新しい形では、ほかの欄の形も違うことがある)
  const formatProblem = workspaceFormatProblemOf(parsed, root);
  if (formatProblem) {
    if (sig !== null) dataDirCache.set(filePath, { sig, rules: formatRulesKey(), dataDir: "", formatProblem });
    throw new UnsupportedWorkspaceFormatError(formatProblem);
  }
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    typeof (parsed as Record<string, unknown>).dataDir !== "string" ||
    ((parsed as Record<string, unknown>).dataDir as string).length === 0
  ) {
    throw new Error(`harmony.json の dataDir フィールドが不正または空です: ${filePath}`);
  }
  const dataDirValue = (parsed as Record<string, unknown>).dataDir as string;
  if (sig !== null) dataDirCache.set(filePath, { sig, rules: formatRulesKey(), dataDir: dataDirValue, formatProblem: null });
  return path.join(root, dataDirValue);
}

// ── Data subdirectory helpers (dataRoot ベース) ──────────────────────────────
// 引数は dataRoot = path.join(root, dataDir) を期待する。

export const screensDir       = (dataRoot: string) => path.join(dataRoot, "screens");
export const tablesDir        = (dataRoot: string) => path.join(dataRoot, "tables");
export const actionsDir       = (dataRoot: string) => path.join(dataRoot, "actions");
export const processFlowsDir  = (dataRoot: string) => path.join(dataRoot, "process-flows");
export const catalogsDir      = (dataRoot: string) => path.join(dataRoot, "catalogs");
export const conventionsDir   = (dataRoot: string) => path.join(dataRoot, "conventions");
export const screenItemsDir   = (dataRoot: string) => path.join(dataRoot, "screen-items");
export const sequencesDir     = (dataRoot: string) => path.join(dataRoot, "sequences");
export const viewsDir         = (dataRoot: string) => path.join(dataRoot, "views");
export const viewDefsDir      = (dataRoot: string) => path.join(dataRoot, "view-definitions");
export const pageLayoutsDir   = (dataRoot: string) => path.join(dataRoot, "page-layouts");
export const businessFlowsDir = (dataRoot: string) => path.join(dataRoot, "business-flows");
export const reportsDir       = (dataRoot: string) => path.join(dataRoot, "reports");
export const genericDefinitionsDir = (dataRoot: string, kind: string) => path.join(dataRoot, "generic-definitions", kind);
export const extensionsDir      = (dataRoot: string) => path.join(dataRoot, "extensions");
export const layoutComponentsFile = (dataRoot: string) => path.join(dataRoot, "layout-components.json");
export const layoutComponentsDir = (dataRoot: string) => path.join(dataRoot, "layout-components");
export const erLayoutFile       = (dataRoot: string) => path.join(dataRoot, "er-layout.json");
export const screenFlowPositionsFile = (dataRoot: string) => path.join(dataRoot, "screen-flow-positions.json");
export const externalCatalogsFile = (dataRoot: string) => path.join(catalogsDir(dataRoot), "external.json");
export const conventionsFile    = (dataRoot: string) => path.join(conventionsDir(dataRoot), "catalog.json");

/**
 * active workspace 配下のデータディレクトリ群を作成（既存なら無視）。
 *
 * #851 R-2: 引数を (root, dataDirVal) の 2 つに変更。
 * - root: workspace folder root
 * - dataDirVal: harmony.json の dataDir 値 (呼び出し側が責任を持って渡す)
 *
 * これにより harmony.json の読み出しに依存せず循環依存を回避する。
 * 呼び出し側 (R-3 で workspace.open / initializeWorkspace から呼ぶ予定) が
 * 責任を持って dataDir を渡す。
 */
export async function ensureDataDir(root: string, dataDirVal: string): Promise<void> {
  const dataRoot = path.join(root, dataDirVal);
  await fs.mkdir(dataRoot, { recursive: true });
  await fs.mkdir(screensDir(dataRoot), { recursive: true });
  await fs.mkdir(tablesDir(dataRoot), { recursive: true });
  await fs.mkdir(actionsDir(dataRoot), { recursive: true });
  await fs.mkdir(conventionsDir(dataRoot), { recursive: true });
  // screen-items/ は Phase 4-β migration 後に廃止済み — 再作成しない
  await fs.mkdir(sequencesDir(dataRoot), { recursive: true });
  await fs.mkdir(viewsDir(dataRoot), { recursive: true });
  await fs.mkdir(viewDefsDir(dataRoot), { recursive: true });
  await fs.mkdir(pageLayoutsDir(dataRoot), { recursive: true });
  await fs.mkdir(extensionsDir(dataRoot), { recursive: true });
}

/**
 * ensureDataDir の旧シグネチャ互換ヘルパー (内部のみ使用)。
 * harmony.json から dataDir を解決してから ensureDataDir を呼ぶ。
 */
export async function ensureDataDirFromRoot(root: string): Promise<string> {
  const dataRoot = await resolveDataRoot(root);
  const dataDirVal = path.relative(root, dataRoot);
  await ensureDataDir(root, dataDirVal);
  return dataRoot;
}

export async function readJSON<T>(filePath: string): Promise<T | null> {
  try {
    const raw = await fs.readFile(filePath, "utf-8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function fileExists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

// ── 一覧を持たない形 (#1829。registryFiles.ts) ────────────────────────────────
/** 保存の形を移す命令の中か (移す命令は自分で設計のファイルと harmony.json を書く。そのあいだ、ほかの書き込みは断る) */
const storageMigrationContext = new AsyncLocalStorage<string>();
/** 一覧にだけある画面の行から、画面のファイルを作る関数 (projectStorage が登録する。前の形の既定の画面と同じ中身) */
type ScreenFactory = (root: string, row: Record<string, unknown>) => Promise<void>;
let screenFactory: ScreenFactory | null = null;
export function setEntityListsScreenFactory(f: ScreenFactory): void { screenFactory = f; }
/** 7 種類の設計のフォルダの名前 (書き込みのたびに一覧の守りを呼ぶかを、道だけで先に見分ける) */
const ENTITY_DIR_NAMES = new Set(["screens", "tables", "process-flows", "actions", "views", "view-definitions", "sequences", "page-layouts"]);
const registryFiles = () => import("./registryFiles.js");

/**
 * 保存の形を移す命令を動かす (#1829)。そのあいだ、同じワークスペースへのほかの書き込み (画面・ほかの接続) は断り、
 * 一覧の保存を設計のファイルへの直しにする変換もしない (移す命令が自分で書く)
 */
export async function runStorageMigration<T>(root: string, run: () => Promise<T>): Promise<T> {
  const rf = await registryFiles();
  const token = rf.beginMigration(root);
  try {
    return await storageMigrationContext.run(path.resolve(root), run);
  } finally {
    rf.endMigration(root, token);
  }
}
const inStorageMigration = (): boolean => storageMigrationContext.getStore() !== undefined;

/**
 * 規約の読み書きの鍵の中か (#1830。conventionsStorage.ts の withConventionsLock)。鍵の中の書き込みは、移す命令を待たない
 * (移す命令は規約の鍵を取ってから書くので、鍵の中で待つと待ち合いになる。鍵を取る前に待っている)
 */
export const conventionsLockContext = new AsyncLocalStorage<string>();

/**
 * 画面の遷移・図の配置 (#1831。collectionStorage.ts の withCollectionLock) の鍵の中か。鍵の中の書き込みは、移す命令を待たない
 * (規約と同じ理由。鍵を取る前に待っている)
 */
export const collectionLockContext = new AsyncLocalStorage<string>();

/** 画面の遷移・図の配置のファイル (前の形の screen-flow-positions.json・er-layout.json と、1 件 1 ファイルの形のフォルダの中) か */
export const isCollectionPath = (filePath: string): boolean => {
  const base = path.basename(filePath);
  if (base === "screen-flow-positions.json" || base === "er-layout.json") return true;
  const dir = path.basename(path.dirname(filePath));
  const parent = path.basename(path.dirname(path.dirname(filePath)));
  if (dir === "screen-transitions") return true;
  if (parent === "screen-flow-positions" && (dir === "positions" || dir === "transitions")) return true;
  return parent === "er-layout" && (dir === "positions" || dir === "logical-relations");
};

/** 保存の形を移している最中なら、終わるまで待つ (鍵を取る前に呼ぶ。60 秒を越えたら断る)。移す命令の中では待たない */
export async function waitForStorageMigration(root: string): Promise<void> {
  await (await registryFiles()).waitForMigrationBeforeWrite(harmonyFile(root), inStorageMigration());
}
/** 移す命令の中か (移す命令は自分で書くので、守りを通さない) */
export function isInStorageMigration(): boolean { return inStorageMigration(); }

/** 規約のフォルダのファイル (catalog.json と conventions/<区分>/<キー>.json) か */
const isConventionsPath = (filePath: string): boolean => {
  const dir = path.basename(path.dirname(filePath));
  return dir === "conventions" || path.basename(path.dirname(path.dirname(filePath))) === "conventions";
};

/** 7 種類の設計のファイルを消す前の守り (両方の形があるとき・移す命令の最中は断る) */
export async function assertEntityFileRemovable(filePath: string): Promise<void> {
  if (!ENTITY_DIR_NAMES.has(path.basename(path.dirname(filePath)))) return;
  await (await registryFiles()).assertEntityFileWritable(filePath, inStorageMigration());
}

/** 書き込みの直前の検査 (承認の方針など)。throw すると、書かない */
type PreWriteGuard = (filePath: string, data: unknown) => Promise<void>;
const preWriteGuards: PreWriteGuard[] = [];
export function addPreWriteGuard(g: PreWriteGuard): void { preWriteGuards.push(g); }

/**
 * JSON のファイルを書く。書き方と欄の並びは designFileFormat.ts でそろえる (#1803)。
 * 前の中身と、設計の更新日時 (いちばん外と meta の updatedAt) のほかが同じなら、書かない (ファイルを 1 バイトも変えない)。
 * harmony.json の meta.updatedAt は、設計の一覧 (entities) だけが変わったときは前の値のまま (keepWorkspaceUpdatedAt。#1827)。
 * そのとき、渡された data の更新日時を、ファイルの値に合わせる (呼び出し側が返す・覚える値を、ファイルと食い違わせない)。
 * 書いたら true、変わらず書かなかったら false
 */
export async function writeJSON(filePath: string, data: unknown): Promise<boolean> {
  const original = data;
  // 読む道具が足した、設計の中身でない欄 (_version・_mcpSource) は、原本に書かない (いちばん外だけ。#1797)
  data = omitReadMeta(data);
  // この版が知らない保存の形のワークスペースには書かない (開いているあいだに外で印が変わったときも。#1828)
  await workspaceFormatWriteGuard(filePath, data);
  for (const g of preWriteGuards) await g(filePath, data);
  // 保存の形を移している最中なら、ファイルの鍵を取る前に、移し終わるまで待つ (鍵を持ったまま待つと、移す命令がこの鍵を待って止まる。#1829)
  if (path.basename(filePath) === "harmony.json" || ENTITY_DIR_NAMES.has(path.basename(path.dirname(filePath)))
    || (isConventionsPath(filePath) && conventionsLockContext.getStore() === undefined)
    || (isCollectionPath(filePath) && collectionLockContext.getStore() === undefined)) {
    await (await registryFiles()).waitForMigrationBeforeWrite(filePath, inStorageMigration());
  }
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  let written = false;
  // 同じファイルへの書き込みは 1 本ずつ。MCP の置き換えの道具が見た版を渡していれば、書く直前に確かめる (#1797。writeExpectations.ts)
  // 前の中身との比べも、この鍵の中で行う (比べてから書くまでの間に、ほかの書き込みが入らない)
  await guardedFileWriteWith(filePath, async () => {
    const prevText = await fs.readFile(filePath, "utf-8").catch(() => null);
    let prev: unknown = undefined;
    if (prevText !== null) { try { prev = JSON.parse(prevText); } catch { prev = undefined; } }
    let next = prev !== undefined ? keepSchemaRef(data, prev) : data;
    if (path.basename(filePath) === "harmony.json") {
      // 一覧を持たない形 (#1829): 一覧の直しを設計のファイルへ書き、新しい形では一覧を書かない。印は移す命令のほか変えない
      const rf = await registryFiles();
      const factory = screenFactory;
      next = await rf.prepareHarmonyWrite(filePath, next, prev, original, inStorageMigration(), writeJSON,
        factory ? (row) => factory(path.dirname(filePath), row) : null);
      // 画面の遷移 (#1831): 読んだときから変えた遷移だけを書く。1 本 1 ファイルの形では遷移のファイルへ書き、harmony.json からは外す
      next = await (await import("./collectionStorage.js")).prepareTransitionsWrite(filePath, next, prev, original, inStorageMigration());
      next = await withFileSummaries(filePath, next);
      // ワークスペースの更新日時は、一覧の外 (名前・設定・技術スタックなど) を直したときだけ進める (#1827)。呼び出し側の値もファイルに合わせる
      const kept = keepWorkspaceUpdatedAt(next, prev);
      if (kept.kept) {
        next = kept.value;
        const at = (next as { meta: { updatedAt: string } }).meta.updatedAt;
        for (const o of [original, data]) if (isObj(o) && isObj(o.meta)) o.meta.updatedAt = at;
      }
    }
    else if (ENTITY_DIR_NAMES.has(path.basename(path.dirname(filePath)))) {
      // 一覧を持たない形の 7 種類の設計: order を残す・振る。両方の形・移す命令の最中は断る (#1829)
      next = await (await registryFiles()).prepareEntityFileWrite(filePath, next, prev, inStorageMigration());
    }
    if (path.basename(filePath) === "screen-flow-positions.json" && prev !== undefined) {
      next = keepFileCreatedUpdatedAt(next, prev);
      const at = isObj(next) ? next.updatedAt : undefined;
      if (typeof at === "string") for (const o of [original, data]) if (isObj(o)) o.updatedAt = at;
    }
    if (prev !== undefined && prevText !== null && sameIgnoringTimestamps(next, prev)) {
      adoptTimestamps(original, prev);
      if (data !== original) adoptTimestamps(data, prev);
      return prevText;
    }
    const json = formatDesignJson(filePath, next, prev);
    // 直していない所の欄の並び・書き方もそろえたなら、書いた道に知らせる (#1847。数えるのは、知らせを集めている呼び出しのときだけ)
    if (prev !== undefined && prevText !== null && layoutNoticeWanted()) {
      const places = countLayoutOnlyPlaces(filePath, prev, prevText);
      if (places > 0) noteLayoutOnlyChange({ file: path.resolve(filePath), places });
    }
    // 同じディレクトリの一時ファイルに書いてから rename で置き換える。直接 writeFile すると
    // 切り詰め〜書き込みの間に並行して読んだ側が空 / 途中の JSON を読み、「存在しない」扱いになる。
    const tmp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${process.pid}.${crypto.randomUUID()}.tmp`);
    try {
      await fs.writeFile(tmp, json, "utf-8");
      // 書いているあいだに、外で保存の形の印が付いた (git の取り込みなど) なら、置き換えない (印を古い中身で消さない。#1828)
      await assertWorkspaceFormatForFile(filePath);
      // 上書きの直前の内容を世代で残す (失敗しても保存は止めない)
      await backupBeforeOverwrite(filePath, json);
      await assertWorkspaceFormatForFile(filePath);
      await fs.rename(tmp, filePath);
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw explainWriteError(e, filePath);
    }
    written = true;
    await noteOwnWrite(filePath); // 一覧の要約の写しを、次に使うときに読み直す (フォルダの更新時刻は自分の書き込みとして覚える)
    return json;
  });
  return written;
}

/**
 * JSON のファイルを、渡した文字列のとおりに書く (書き方をそろえ直さない)。保存の形を移す命令が、order の 1 行だけを足す・外すのに使う (#1829)。
 * 書く前の守り (保存の形の印・書き込みの直前の検査)・同じファイルの鍵・一時ファイル → rename・上書き前の版は writeJSON と同じ。
 * 中身が JSON として読めない文字列は書かない。前と同じ文字列なら書かない (false)
 */
export async function writeJsonText(filePath: string, text: string, opts: { expectedPrev?: string | null } = {}): Promise<boolean> {
  const data: unknown = JSON.parse(text);
  await workspaceFormatWriteGuard(filePath, data);
  for (const g of preWriteGuards) await g(filePath, data);
  let written = false;
  await guardedFileWriteWith(filePath, async () => {
    const prevText = await fs.readFile(filePath, "utf-8").catch(() => null);
    // 読んでから書くまでに、ほかの書き込みが入ったら書かない (移す命令が、読んだ文字列を差し替えて書くとき。#1831)
    if (opts.expectedPrev !== undefined && prevText !== opts.expectedPrev) {
      throw new Error(`${path.basename(filePath)} を読んだあとに、ほかの書き込みが入りました。書いていません。もう一度流してください`);
    }
    if (prevText === text) return prevText;
    const tmp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${process.pid}.${crypto.randomUUID()}.tmp`);
    try {
      await fs.writeFile(tmp, text, "utf-8");
      await assertWorkspaceFormatForFile(filePath);
      await backupBeforeOverwrite(filePath, text);
      await assertWorkspaceFormatForFile(filePath);
      await fs.rename(tmp, filePath);
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw explainWriteError(e, filePath);
    }
    written = true;
    await noteOwnWrite(filePath);
    return text;
  });
  return written;
}

/**
 * harmony.json の一覧の項目の、設計のファイルから作る欄 (更新日時・数・画面の結び付きなど) を、いつも設計のファイルのいまの値にする (#1803)。
 * 渡された値は使わない (画面の一覧の保存・道具の一覧の更新・一覧の修理のどれでも同じ)。設計のファイルが無い・まだ読めていない項目は、渡された値のまま。
 * 全部のファイルは読み直さない (registrySummaries.ts がファイルごとに覚えている)
 */
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
async function withFileSummaries(filePath: string, next: unknown): Promise<unknown> {
  if (!isObj(next) || !isObj(next.entities) || typeof next.dataDir !== "string" || !next.dataDir) return next;
  const root = path.dirname(filePath);
  const summaries = await fileSummaries(root, path.join(root, next.dataDir), next.entities, "write").catch(() => null);
  if (!summaries) return next;
  const entities = applyFileSummaries(next.entities, summaries);
  return entities === next.entities ? next : { ...next, entities };
}

/**
 * harmony.json を「読んで・差し替えて・書く」操作を、ワークスペースごとに 1 本ずつ行う鍵 (#1591)。
 * MCP の呼び出しは並列に来るので、鍵なしだと、読んだ時点の索引へ書き戻して先の更新を黙って消す。
 * 注意: 中で同じ鍵を取らない (再入するとデッドロック)。readProject / writeProject / assertHarmonyStillValid は鍵を取らない。
 * 鍵の中で外部呼び出し・ユーザー待ち (ブラウザへの sendCommand など) をしない。
 */
export function withProjectLock<T>(root: string, run: () => Promise<T>): Promise<T> {
  return withFileLock(harmonyFile(root), run);
}

/** 同じファイルへの更新が並行しても、読んで・差し替えて・書く を 1 本ずつ行う (独自部品・業務フロー・帳票で共用) */
const fileLocks = new Map<string, Promise<unknown>>();
/** その道の鍵を、いま誰かが持っている (か待っている) か。待たずに断るかを決めるのに使う (#1831) */
export function isFileLockHeld(file: string): boolean { return fileLocks.has(file); }
export function withFileLock<T>(file: string, run: () => Promise<T>): Promise<T> {
  const prev = fileLocks.get(file) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(run);
  fileLocks.set(file, next);
  return next.finally(() => { if (fileLocks.get(file) === next) fileLocks.delete(file); });
}
