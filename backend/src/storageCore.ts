/**
 * storageCore.ts — projectStorage.ts の土台 (ワークスペースの harmony.json から dataDir を解決する・データフォルダの配置・
 * JSON の読み書き (一時ファイル → rename・上書き前の版・原因別のエラー)・同じファイルへの更新の直列化)。
 * 種類ごとの読み書き (projectStorage.ts / docStore.ts) が、ここを使う。projectStorage.ts が、公開するものを再 export する。
 */
import { backupBeforeOverwrite } from "./fileBackup.js";
import { explainWriteError } from "./writeErrors.js";
import { guardedFileWriteWith, omitReadMeta } from "./writeExpectations.js";
import { adoptTimestamps, formatDesignJson, keepSchemaRef, sameIgnoringTimestamps, sameJsonValue } from "./designFileFormat.js";
import fs from "fs/promises";
import path from "path";
import crypto from "node:crypto";
import { workspaceContextManager } from "./workspaceState.js";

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

/** harmony.json の状態 (大きさ + 更新時刻) → dataDir の値。状態が変わらないあいだ、読み直さない (下の resolveDataRoot) */
const dataDirCache = new Map<string, { sig: string; dataDir: string }>();

/**
 * harmony.json を読み取り、dataDir フィールドを解決して <root>/<dataDir> を返す。
 * harmony.json が存在しない/dataDir が不正な場合は Error を throw する (#851 R-2)。
 *
 * ほぼすべての読み書きが、最初にこれを呼ぶ。以前は毎回 harmony.json 全体を読んで JSON.parse していたので、一覧 (登録簿) が大きい
 * プロジェクト (約 2,900 件で約 1 MB) では、設計 1 件を読むたびに 1 MB を解析し、全件を読む処理が件数の 2 乗で遅くなっていた
 * (設計書の入力 8.5 秒)。ファイルの状態 (大きさ + 更新時刻) が変わらないあいだは、前の結果を使い回す (書き換えは一時ファイル → rename で、
 * 更新時刻が変わる)。
 */
export async function resolveDataRoot(root: string): Promise<string> {
  const filePath = harmonyFile(root);
  let sig: string | null = null;
  try { const st = await fs.stat(filePath); sig = `${st.size}:${st.mtimeMs}`; } catch { /* 下で、読めないエラーにする */ }
  const hit = sig !== null ? dataDirCache.get(filePath) : undefined;
  if (hit && hit.sig === sig) return path.join(root, hit.dataDir);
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
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    typeof (parsed as Record<string, unknown>).dataDir !== "string" ||
    ((parsed as Record<string, unknown>).dataDir as string).length === 0
  ) {
    throw new Error(`harmony.json の dataDir フィールドが不正または空です: ${filePath}`);
  }
  const dataDirValue = (parsed as Record<string, unknown>).dataDir as string;
  if (sig !== null) dataDirCache.set(filePath, { sig, dataDir: dataDirValue });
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

/** 書き込みの直前の検査 (承認の方針など)。throw すると、書かない */
type PreWriteGuard = (filePath: string, data: unknown) => Promise<void>;
const preWriteGuards: PreWriteGuard[] = [];
export function addPreWriteGuard(g: PreWriteGuard): void { preWriteGuards.push(g); }

export interface WriteJsonOptions {
  /**
   * harmony.json の一覧の要約を、渡したとおりに書く (一覧をファイルに合わせて直す操作 designer__repair_registry 用)。
   * 既定では、設計のファイルを書いていない項目の、ファイルから作る要約 (更新日時・数など) は前の値のまま (alignRegistrySummaries)
   */
  summariesFromFiles?: boolean;
  /**
   * harmony.json の一覧の、ファイルから作る要約 (更新日時・数など) を、渡された値にかかわらず前の値のままにする (画面が一覧を丸ごと保存するとき)。
   * 画面が送る要約は、読み出しの値 (ファイルの値で補った写し) の戻りで、画面が直したものではない。直すのは設計の保存のあとの要約の更新
   */
  keepDerivedSummaries?: boolean;
}

/**
 * JSON のファイルを書く。書き方と欄の並びは designFileFormat.ts でそろえる (#1803)。
 * 前の中身と、設計の更新日時 (いちばん外と meta の updatedAt) のほかが同じなら、書かない (ファイルを 1 バイトも変えない)。
 * そのとき、渡された data の更新日時を、ファイルの値に合わせる (呼び出し側が返す・覚える値を、ファイルと食い違わせない)。
 * 書いたら true、変わらず書かなかったら false
 */
export async function writeJSON(filePath: string, data: unknown, opts: WriteJsonOptions = {}): Promise<boolean> {
  const original = data;
  // 読む道具が足した、設計の中身でない欄 (_version・_mcpSource) は、原本に書かない (いちばん外だけ。#1797)
  data = omitReadMeta(data);
  for (const g of preWriteGuards) await g(filePath, data);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  let written = false;
  // 同じファイルへの書き込みは 1 本ずつ。MCP の置き換えの道具が見た版を渡していれば、書く直前に確かめる (#1797。writeExpectations.ts)
  // 前の中身との比べも、この鍵の中で行う (比べてから書くまでの間に、ほかの書き込みが入らない)
  await guardedFileWriteWith(filePath, async () => {
    const prevText = await fs.readFile(filePath, "utf-8").catch(() => null);
    let prev: unknown = undefined;
    if (prevText !== null) { try { prev = JSON.parse(prevText); } catch { prev = undefined; } }
    let next = prev !== undefined ? keepSchemaRef(data, prev) : data;
    let reflected: string[] = [];
    if (prev !== undefined && path.basename(filePath) === "harmony.json" && !opts.summariesFromFiles) ({ next, reflected } = await alignRegistrySummaries(filePath, next, prev, opts.keepDerivedSummaries === true));
    if (prev !== undefined && prevText !== null && sameIgnoringTimestamps(next, prev)) {
      adoptTimestamps(original, prev);
      if (data !== original) adoptTimestamps(data, prev);
      for (const f of reflected) pendingSummary.delete(f);
      return prevText;
    }
    const json = formatDesignJson(filePath, next, prev);
    // 同じディレクトリの一時ファイルに書いてから rename で置き換える。直接 writeFile すると
    // 切り詰め〜書き込みの間に並行して読んだ側が空 / 途中の JSON を読み、「存在しない」扱いになる。
    const tmp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${process.pid}.${crypto.randomUUID()}.tmp`);
    try {
      await fs.writeFile(tmp, json, "utf-8");
      // 上書きの直前の内容を世代で残す (失敗しても保存は止めない)
      await backupBeforeOverwrite(filePath, json);
      await fs.rename(tmp, filePath);
    } catch (e) {
      await fs.rm(tmp, { force: true }).catch(() => undefined);
      throw explainWriteError(e, filePath);
    }
    written = true;
    noteFileWritten(filePath);
    for (const f of reflected) pendingSummary.delete(f);
    return json;
  });
  return written;
}

/**
 * 書いたが、一覧 (harmony.json) の要約にまだ載せていない設計のファイル (#1803)。
 * 中身が変わらず書かなかった保存と、中身が変わって書いた保存を、あとの一覧の要約の更新が見分けるのに使う。
 * 設計のファイルを書いたら入れ、harmony.json の書き込みがその項目の要約を変えたら (= 一覧に載せたら) 外す。
 * 書いた順番では決めない (間にほかの道が harmony.json を書いても、載せていない設計は残る)。サーバの中だけ (起動し直すと空。そのときの古い要約は、一覧の読み出しがファイルの値で補う)
 */
const pendingSummary = new Set<string>();
const writeListeners: Array<(file: string) => void> = [];
/** 設計のファイルを実際に書いたときに呼ばれる (一覧の要約の写しを読み直す印など) */
export function onFileWritten(cb: (file: string) => void): void { writeListeners.push(cb); }
export function noteFileWritten(file: string): void {
  const abs = path.resolve(file);
  pendingSummary.add(abs);
  for (const cb of writeListeners) { try { cb(abs); } catch { /* 印だけ。保存は止めない */ } }
}
/** 試験用: サーバを起動し直したとき (印はメモリだけなので消える) の代わり */
export function _clearPendingSummariesForTest(): void { pendingSummary.clear(); }
/** このファイルを書いたあと、一覧の要約にまだ載せていないか */
export function hasPendingSummary(file: string): boolean { return pendingSummary.has(path.resolve(file)); }

/** harmony.json の一覧の種類 → 設計のファイルのフォルダ (一覧の更新日時を、設計のファイルの更新日時に合わせるのに使う) */
export const REGISTRY_DIRS: Record<string, string[]> = {
  screens: ["screens"],
  tables: ["tables"],
  processFlows: ["process-flows", "actions"],
  views: ["views"],
  viewDefinitions: ["view-definitions"],
  sequences: ["sequences"],
  pageLayouts: ["page-layouts"],
};
const SAFE_ID = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * 一覧の項目の、設計のファイルから作る要約 (人が一覧で打つものでない欄)。設計のファイルを書いていないのに、これだけが変わることはない
 * (fileVersions.ts の REGISTRY・各道具の一覧の更新と同じ欄。名前・並び番号・種別など、一覧で直せる欄は入れない)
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

/**
 * harmony.json の一覧の要約 (entities.<種類>[]) を、設計のファイルを実際に書いたかで決める (#1803)。前の harmony.json から変わった (新しく足した) 項目だけを見る:
 * - 設計のファイルを、前に harmony.json を書いたあとに書いた (中身が変わった) → 更新日時は、設計のファイルの更新日時に合わせる (ほかは渡されたとおり)
 * - 書いていない (中身が変わらず書かなかった保存・一覧だけの操作) → ファイルから作る要約 (更新日時・数など) は前の値のまま
 *   (変えない保存で、一覧の更新日時だけが進む・前から食い違っていた要約が直る、という差分を出さない。直すのは designer__repair_registry と、次に中身を直したとき)
 * 新しく足した項目は、渡された要約のまま (消した設計を戻すときは、消す直前の一覧の項目)
 */
async function alignRegistrySummaries(filePath: string, next: unknown, prev: unknown, keepAll: boolean): Promise<{ next: unknown; reflected: string[] }> {
  const reflected: string[] = [];
  if (!isObj(next) || !isObj(next.entities)) return { next, reflected };
  const dataDir = typeof next.dataDir === "string" ? next.dataDir : (isObj(prev) && typeof prev.dataDir === "string" ? prev.dataDir : null);
  if (!dataDir) return { next, reflected };
  const dataRoot = path.join(path.dirname(filePath), dataDir);
  const prevEntities = isObj(prev) && isObj(prev.entities) ? prev.entities : {};
  let out: Record<string, unknown> | null = null;
  for (const [key, dirs] of Object.entries(REGISTRY_DIRS)) {
    const list = next.entities[key];
    if (!Array.isArray(list)) continue;
    const prevList = Array.isArray(prevEntities[key]) ? (prevEntities[key] as unknown[]) : [];
    const prevById = new Map<string, Record<string, unknown>>();
    for (const e of prevList) if (isObj(e) && typeof e.id === "string") prevById.set(e.id, e);
    let nextList: unknown[] | null = null;
    for (let i = 0; i < list.length; i++) {
      const e = list[i];
      if (!isObj(e) || typeof e.id !== "string" || !SAFE_ID.test(e.id) || e.id.includes("..")) continue;
      const p = prevById.get(e.id);
      const fields = DERIVED_SUMMARY_FIELDS[key] ?? ["updatedAt"];
      if (p && fields.every((f) => sameJsonValue(p[f], e[f]))) continue;
      const copy: Record<string, unknown> = { ...e };
      const restore = () => { for (const f of fields) { if (p![f] === undefined) delete copy[f]; else copy[f] = p![f]; } };
      if (p && keepAll) {
        restore();
      } else {
        const file = await entityFile(dataRoot, dirs, e.id);
        const at = file ? await entityFileUpdatedAt(file) : null;
        // 載せてよいのは、書いたが一覧にまだ載せていない設計で、渡された要約がそのファイルから来たもの (更新日時がファイルと同じ・数などが変わった) だけ
        const fromFile = at === null || e.updatedAt === at || fields.some((f) => f !== "updatedAt" && !sameJsonValue(p?.[f], e[f]));
        if (p && !(file && hasPendingSummary(file) && fromFile)) {
          restore();
        } else if (file) {
          // 新しく足す項目 (前の一覧に無い。消した設計を戻すときの、消す直前の一覧の項目など) は、渡された要約のまま
          if (p && at !== null) copy.updatedAt = at;
          reflected.push(path.resolve(file));
        }
      }
      if (sameJsonValue(copy, e)) continue;
      nextList ??= [...list];
      nextList[i] = copy;
    }
    if (nextList) {
      out ??= { ...next, entities: { ...next.entities } };
      (out.entities as Record<string, unknown>)[key] = nextList;
    }
  }
  return { next: out ?? next, reflected };
}

/** 一覧の項目に当たる設計のファイル (無ければ null) */
export async function entityFile(dataRoot: string, dirs: string[], id: string): Promise<string | null> {
  for (const dir of dirs) {
    const f = path.join(dataRoot, dir, `${id}.json`);
    if (await fileExists(f)) return f;
  }
  return null;
}

async function entityFileUpdatedAt(file: string): Promise<string | null> {
  const v = await readJSON<unknown>(file);
  if (!isObj(v)) return null;
  if (typeof v.updatedAt === "string") return v.updatedAt;
  if (isObj(v.meta) && typeof v.meta.updatedAt === "string") return v.meta.updatedAt;
  return null;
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
export function withFileLock<T>(file: string, run: () => Promise<T>): Promise<T> {
  const prev = fileLocks.get(file) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(run);
  fileLocks.set(file, next);
  return next.finally(() => { if (fileLocks.get(file) === next) fileLocks.delete(file); });
}
