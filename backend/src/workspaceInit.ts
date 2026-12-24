/**
 * workspaceInit.ts (#672, #852 R-3)
 *
 * - inspectWorkspacePath: 任意 path の状態 (ready / needsInit / notFound / invalid) を判定
 *   - harmony.json 存在 + AJV 検証 pass → ready
 *   - フォルダ不存在 → notFound
 *   - harmony.json 無し → needsInit
 *   - harmony.json 存在 + JSON parse 失敗 or schema 違反 → invalid
 * - initializeWorkspace: 空 (or 不存在) フォルダに harmony.json + dataDir 配下サブディレクトリ群を生成
 *   - opts.dataDir でデータディレクトリ名を指定可 (デフォルト: "harmony")
 * - autoActivateOnStartup: backend 起動時の自動 active 設定
 *   1. lockdown 中なら何もしない (env で active 固定済み)
 *   2. recent.lastActiveId が指す workspace があれば setActivePath
 *   3. 何もなければ active 未設定のまま (UI 側で /workspace/select に誘導)
 *
 * #754: legacy data/ auto-activate を削除。data/ は data/extensions/ 専用。
 * ユーザープロジェクトは workspaces/ または任意フォルダ。
 * #852 R-3: harmony.json + dataDir 構成に対応。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { LEGACY_PROJECT_KEYS } from "./workspaceHealth.js";
import { workspaceFormatProblemOf } from "./workspaceFormatGuard.js";
import type { WorkspaceFormatProblem } from "@harmony/shared";
import { buildHarmonyAjv } from "@harmony/shared";
import {
  isLockdown,
  setGlobalDefaultPath,
  getGlobalDefaultPath,
} from "./workspaceState.js";
import { formatDesignJson } from "./designFileFormat.js";
import {
  readRecent,
  findById,
  findByPath,
  setLastActive,
  removeWorkspace,
  type WorkspaceEntry,
  type WorkspaceCandidate,
} from "./recentStore.js";
// projectStorage の関数群は active workspace 必須なので本モジュールでは使わず、
// ローカル fs API で harmony.json/サブディレクトリを直接生成する。

export type WorkspaceInspectResult =
  | { status: "ready"; path: string; name: string | null }
  | { status: "needsInit"; path: string; empty?: boolean }
  | { status: "notFound"; path: string }
  /**
   * repairable: 原因が、最上位の旧形式の項目 (tables / updatedAt など) だけで、designer__repair_registry で取り除いて直せる
   * unsupportedFormat: この版が知らない保存の形の印 (storageFormat) かスキーマの版のワークスペース。開かない (#1828。reason がそのまま見せる文)
   */
  | { status: "invalid"; path: string; reason: string; repairable?: true; unsupportedFormat?: WorkspaceFormatProblem };

const HARMONY_SCHEMA_REF = "../schemas/v3/harmony.v3.schema.json";
const SCHEMAS_DIR = path.resolve(import.meta.dirname, "../../schemas");

let _validateHarmonyCache: ((data: unknown) => boolean) & { errors?: unknown } | null = null;

export async function getHarmonyValidator(): Promise<((data: unknown) => boolean) & { errors?: unknown }> {
  if (_validateHarmonyCache) return _validateHarmonyCache;
  // 共通設定 (strict: false / allErrors / discriminator: true / addFormats) は buildHarmonyAjv で集約 (#1188)
  // schemas/v3/*.schema.json は JSON Schema draft 2020-12 を使用 (Ajv2020 が必要)
  const ajv = buildHarmonyAjv();
  // load schemas: harmony.v3 + common.v3 (referenced via $ref)
  const harmonySchema = JSON.parse(
    await fs.readFile(path.join(SCHEMAS_DIR, "v3", "harmony.v3.schema.json"), "utf-8"),
  );
  const commonSchema = JSON.parse(
    await fs.readFile(path.join(SCHEMAS_DIR, "v3", "common.v3.schema.json"), "utf-8"),
  );
  ajv.addSchema(commonSchema);
  const validate = ajv.compile(harmonySchema);
  _validateHarmonyCache = validate as ((data: unknown) => boolean) & { errors?: unknown };
  return _validateHarmonyCache;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/**
 * harmony.json を読み込む内部ヘルパー (#852 R-3)。
 * JSON parse 成功時は { data: <parsed> } を返す。
 * ファイルが存在しない場合は null を返す。
 * JSON parse 失敗時は { error: <message> } を返す。
 */
async function readHarmonyAt(
  folderPath: string,
): Promise<{ data: unknown } | { error: string } | null> {
  const filePath = path.join(folderPath, "harmony.json");
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf-8");
  } catch {
    return null; // 存在しない
  }
  try {
    return { data: JSON.parse(raw) };
  } catch (e) {
    return { error: `JSON parse 失敗: ${e instanceof Error ? e.message : String(e)}` };
  }
}

function extractName(project: unknown, fallback: string): string {
  if (typeof project === "object" && project !== null) {
    const meta = (project as Record<string, unknown>).meta;
    if (meta && typeof meta === "object") {
      const name = (meta as Record<string, unknown>).name;
      if (typeof name === "string" && name.trim().length > 0) return name;
    }
  }
  return fallback;
}

export async function inspectWorkspacePath(folderPath: string): Promise<WorkspaceInspectResult> {
  const abs = path.resolve(folderPath);
  if (!(await pathExists(abs))) {
    return { status: "notFound", path: abs };
  }
  const stat = await fs.stat(abs);
  if (!stat.isDirectory()) {
    return { status: "notFound", path: abs };
  }
  const harmonyResult = await readHarmonyAt(abs);
  if (harmonyResult === null) {
    // harmony.json が存在しない → needsInit。フォルダが空かどうかも返す (画面が、空でないフォルダに「フォルダは空です」と出さないように)
    const entries = await fs.readdir(abs).catch(() => [] as string[]);
    return { status: "needsInit", path: abs, empty: entries.length === 0 };
  }
  if ("error" in harmonyResult) {
    // JSON parse 失敗
    return { status: "invalid", path: abs, reason: harmonyResult.error };
  }
  // この版が知らない保存の形は、スキーマの検証より先に断る (新しい形では、ほかの欄の形も違うことがある。#1828)
  const formatProblem = workspaceFormatProblemOf(harmonyResult.data, abs);
  if (formatProblem) return { status: "invalid", path: abs, reason: formatProblem.message, unsupportedFormat: formatProblem };
  // AJV 検証
  const validate = await getHarmonyValidator();
  if (!validate(harmonyResult.data)) {
    const errors = Array.isArray(validate.errors) ? validate.errors as Array<{ keyword?: string; instancePath?: string; params?: { additionalProperty?: string } }> : [];
    // 旧形式の tool が最上位に足した項目 (tables / updatedAt など) だけが原因なら、直せることを添える (#1568)
    const repairable = errors.length > 0 && errors.every((e) =>
      e.keyword === "additionalProperties" && (e.instancePath ?? "") === "" && (LEGACY_PROJECT_KEYS as readonly string[]).includes(e.params?.additionalProperty ?? ""));
    const reason = `harmony.v3.schema.json 検証エラー: ${JSON.stringify(validate.errors)}`
      + (repairable ? " / 旧形式の項目が最上位にあるのが原因です。designer__repair_registry (予行を見てから apply: true) で取り除けます" : "");
    return repairable ? { status: "invalid", path: abs, reason, repairable: true } : { status: "invalid", path: abs, reason };
  }
  return { status: "ready", path: abs, name: extractName(harmonyResult.data, path.basename(abs)) };
}

const DISCOVER_SKIP_DIRS = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".vite",
  ".turbo",
  ".cache",
]);

async function hasHarmonyManifest(folderPath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(path.join(folderPath, "harmony.json"));
    return stat.isFile();
  } catch {
    return false;
  }
}

async function listChildDirectories(folderPath: string): Promise<string[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(folderPath, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory() && !DISCOVER_SKIP_DIRS.has(entry.name))
    .map((entry) => path.join(folderPath, entry.name));
}

export async function discoverWorkspaceCandidates(
  rootPath: string,
  opts?: { maxDepth?: number; limit?: number },
): Promise<{ rootPath: string; candidates: WorkspaceCandidate[] }> {
  const root = path.resolve(rootPath);
  const maxDepth = Math.max(0, Math.min(opts?.maxDepth ?? 2, 4));
  const limit = Math.max(1, Math.min(opts?.limit ?? 100, 500));
  const candidates: WorkspaceCandidate[] = [];
  const queue: Array<{ path: string; depth: number }> = [{ path: root, depth: 0 }];
  const seen = new Set<string>();

  while (queue.length > 0 && candidates.length < limit) {
    const current = queue.shift()!;
    const resolved = path.resolve(current.path);
    if (seen.has(resolved)) continue;
    seen.add(resolved);

    if (await hasHarmonyManifest(resolved)) {
      const inspect = await inspectWorkspacePath(resolved);
      if (inspect.status === "ready" || inspect.status === "invalid") {
        const recent = await findByPath(resolved);
        candidates.push({
          path: inspect.path,
          name: inspect.status === "ready" ? inspect.name : null,
          status: inspect.status,
          reason: inspect.status === "invalid" ? inspect.reason : undefined,
          alreadyRecent: recent !== null,
        });
      }
      continue;
    }

    if (current.depth >= maxDepth) continue;
    const children = await listChildDirectories(resolved);
    for (const child of children) {
      queue.push({ path: child, depth: current.depth + 1 });
    }
  }

  return { rootPath: root, candidates };
}

function isoTimestampZ(): string {
  // EntityMeta.createdAt/updatedAt requires Z 終端 (no offset)
  return new Date().toISOString();
}

export type InitializeResult = {
  path: string;
  name: string;
  projectId: string;
  dataDir: string;
};

export type InitializeOptions = {
  /** データディレクトリ名 (デフォルト: "harmony") */
  dataDir?: string;
  /** 新しく作るときの表示名 (meta.name)。省略するとフォルダ名 (#1782: 名前で作るとき、入れた名前をそのまま使う) */
  name?: string;
};

/**
 * 指定 path に harmony.json + <dataDir>/サブディレクトリ群を生成する (#852 R-3)。
 * フォルダ自体が存在しなければ mkdir -p で作る。
 * 既に harmony.json が存在する場合は何もせずそのまま返す (idempotent)。
 *
 * @param folderPath - workspace folder root の絶対パス (または相対パス)
 * @param opts.dataDir - データディレクトリ名 (デフォルト: "harmony")
 */
export async function initializeWorkspace(
  folderPath: string,
  opts?: InitializeOptions,
): Promise<InitializeResult> {
  const abs = path.resolve(folderPath);
  const dataDirVal = opts?.dataDir ?? "harmony";

  await fs.mkdir(abs, { recursive: true });

  // harmony.json が既に存在すれば idempotent で返す
  // ただし AJV 検証に通らない harmony.json は schema 違反 dataDir
  // (../outside / 絶対パス等) で workspace 外にディレクトリ作成する事故を起こすため reject (Codex post-merge review P2-2)
  const harmonyResult = await readHarmonyAt(abs);
  if (harmonyResult !== null && "data" in harmonyResult) {
    const existing = harmonyResult.data;
    const validate = await getHarmonyValidator();
    if (!validate(existing)) {
      throw new Error(
        `既存 harmony.json が schema 違反のため init を中止しました: ${path.join(abs, "harmony.json")}: ${JSON.stringify(validate.errors)}`,
      );
    }
    const existingDataDir = (existing as Record<string, unknown>).dataDir as string;
    // dataDir 配下のサブディレクトリも念のため確認・作成 (idempotent)
    await ensureSubdirs(abs, existingDataDir);
    return {
      path: abs,
      name: extractName(existing, path.basename(abs)),
      projectId:
        typeof (existing as Record<string, unknown>).meta === "object"
          ? String(
              ((existing as Record<string, unknown>).meta as Record<string, unknown>).id ?? "",
            )
          : "",
      dataDir: existingDataDir,
    };
  }

  // 新規作成
  const ts = isoTimestampZ();
  // #1294 I-2 / RFC #1284: project.meta は id (kebab-case EntityId) + uuid (UUID v4) の 3 fields 構造に変更
  // I-5 で UI 創成ダイアログから人間入力 + AI 提案に置き換える (本暫定形式は I-5 まで)
  const projectUuid = randomUUID();
  const projectEntityId = `project-${projectUuid.slice(0, 8)}`;
  const name = opts?.name?.trim() || path.basename(abs) || "新規ワークスペース";
  const project = {
    $schema: HARMONY_SCHEMA_REF,
    schemaVersion: "v3" as const,
    dataDir: dataDirVal,
    meta: {
      id: projectEntityId,
      uuid: projectUuid,
      name,
      createdAt: ts,
      updatedAt: ts,
      mode: "upstream" as const,
      maturity: "draft" as const,
    },
    extensionsApplied: [],
    entities: {
      screens: [],
      screenGroups: [],
      screenTransitions: [],
      tables: [],
      sequences: [],
      views: [],
    },
  };

  // schema 検証してから書き込み (テスト pass を理由に schema を勝手に変更しない、
  // 失敗した場合は ISSUE 起票して停止する原則に従う)
  const validate = await getHarmonyValidator();
  if (!validate(project)) {
    throw new Error(
      `初期 harmony.json が schemas/v3/harmony.v3.schema.json に違反: ${JSON.stringify(validate.errors)}`,
    );
  }
  const harmonyFilePath = path.join(abs, "harmony.json");
  // 書き方と欄の並びは、ほかの書き込みとそろえる (#1803)
  await fs.writeFile(harmonyFilePath, formatDesignJson(harmonyFilePath, project), "utf-8");

  // dataDir 配下にサブディレクトリ群を作成
  await ensureSubdirs(abs, dataDirVal);

  // #1294 I-2: InitializeResult.projectId は backward-compat のため kebab-case EntityId を返す
  // (旧 projectId = randomUUID() → 新 EntityId = `project-<short>`、呼び出し側は文字列として扱うだけ)
  return { path: abs, name, projectId: projectEntityId, dataDir: dataDirVal };
}

/**
 * workspace folder root 配下の dataDir ディレクトリとサブディレクトリ群を作成する内部ヘルパー。
 * projectStorage.ensureDataDir の代替 (workspaceInit は active workspace に依存しないため独立実装)。
 */
async function ensureSubdirs(root: string, dataDirVal: string): Promise<void> {
  const dataRoot = path.join(root, dataDirVal);
  const subdirs = [
    "screens",
    "tables",
    "actions",
    "process-flows",
    "conventions",
    "sequences",
    "views",
    "view-definitions",
    "extensions",
  ];
  await fs.mkdir(dataRoot, { recursive: true });
  await Promise.all(subdirs.map((d) => fs.mkdir(path.join(dataRoot, d), { recursive: true })));
}

export type AutoActivateResult =
  | { status: "lockdown"; path: string }
  | { status: "restored"; entry: WorkspaceEntry }
  | { status: "none" };

/**
 * 起動時の自動 active 設定。lockdown 中はスキップ。
 * recent.lastActiveId が指す workspace があれば復元、なければ active 未設定で UI 側に委ねる。
 *
 * 戻り値は呼び出し側 (index.ts) が console log 出力する用途。
 * broadcast はしない (この時点で WS クライアントは未接続)。
 *
 * lastActiveId 復元時は inspectWorkspacePath で ready 確認する (harmony.json が
 * 削除・移動済みの stale エントリで起動しないようにする)。
 *
 * #754: data/ legacy auto-activate は削除済。data/ は data/extensions/ 専用。
 */
export async function autoActivateOnStartup(): Promise<AutoActivateResult> {
  if (isLockdown()) {
    return { status: "lockdown", path: process.env.DESIGNER_DATA_DIR ?? "" };
  }
  const recent = await readRecent();
  if (recent.lastActiveId) {
    const entry = await findById(recent.lastActiveId);
    if (entry) {
      const inspect = await inspectWorkspacePath(entry.path);
      if (inspect.status === "ready") {
        setGlobalDefaultPath(entry.path);
        return { status: "restored", entry };
      }
      // フォルダが消えた / harmony.json が無い: stale エントリなのでスキップ。
      // recent からの除去はしない (UI 側でユーザーが「リストから外す」できる前提)。
    }
  }
  return { status: "none" };
}

/**
 * 「最後に開いたワークスペース」を更新する (recent の lastActiveId と、新しい接続の既定 _globalDefaultPath を常に一致させる)。
 *
 * MCP の HTTP は stateless で、要求ごとに新しい clientId で接続する。接続ごとの activePath は次の要求に残らないため、
 * 画面か MCP でワークスペースを開いたら既定も同じ場所へ寄せ、続く要求がそのワークスペースで動くようにする。
 * 閉じたとき (entry = null) は既定も外す。すでに開いている接続の activePath は変えない (新しい接続の初期値だけが変わる)。
 * lockdown 中は接続が lockdown のパスを使うので、何もしない。
 */
export async function markLastActive(entry: Pick<WorkspaceEntry, "id" | "path"> | null): Promise<void> {
  if (isLockdown()) return;
  await setLastActive(entry ? entry.id : null);
  setGlobalDefaultPath(entry ? entry.path : null);
}

/**
 * 閉じたワークスペース (closingPath) が、最後に開いたワークスペース (= 新しい接続の既定) と同じときだけ、既定を外す。
 * 別の接続 (別のタブ・別の AI) が別のワークスペースを開いているときに、その既定まで消さないため。
 * 閉じるものが無い (closingPath = null) ときは何もしない。
 */
export async function clearLastActiveIfSame(closingPath: string | null): Promise<void> {
  if (isLockdown() || !closingPath) return;
  if (getGlobalDefaultPath() !== path.resolve(closingPath)) return;
  await markLastActive(null);
}

/**
 * recent からワークスペースを外す。外したものが最後に開いたワークスペースだったときは、新しい接続の既定も外す。
 */
export async function removeRecentWorkspace(id: string): Promise<boolean> {
  const wasLastActive = !isLockdown() && (await readRecent()).lastActiveId === id;
  const removed = await removeWorkspace(id);
  if (removed && wasLastActive) setGlobalDefaultPath(null);
  return removed;
}

/** test-only */
export const _internals = {
  HARMONY_SCHEMA_REF,
};
