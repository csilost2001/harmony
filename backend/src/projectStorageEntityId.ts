/**
 * projectStorageEntityId.ts
 * 設計の実体の id の一意性・uuid の保持と派生・実体ファイルの読み (uuid の補完つき)。
 * #1611 で projectStorage.ts から分けた (外から見える export は projectStorage.ts が再 export する)。
 */
import fs from "fs/promises";
import path from "path";
import crypto from "node:crypto";
import { ENTITY_EXISTS_MARK, migrateLegacyMarkers } from "@harmony/shared";
import {
  actionsDir, fileExists, pageLayoutsDir, processFlowsDir, readJSON, resolveDataRoot, screensDir, sequencesDir, tablesDir, viewDefsDir, viewsDir,
} from "./storageCore.js";


/**
 * 設計の実体を読み、uuid が無ければ**ファイルの id から決めた uuid** を (メモリ上だけで) 付けて返す。ファイルは書き換えない。
 * 以前は、読んだときに uuid を採番してファイルへ書き戻していた (開いただけ・一覧を見ただけで原本が変わっていた)。
 * 決め方は種類 + id で固定 (v4 の形) なので、何度読んでも同じ値で、保存 (writeX は渡された uuid を保つ) のときに初めてファイルに残る。
 */
export async function readEntityAndEnsureUuid(
  kind: TopLevelEntityKind,
  filePath: string,
): Promise<unknown | null> {
  const data = await readJSON<Record<string, unknown> & { meta?: unknown }>(filePath);
  if (!data || typeof data !== "object") return data;
  // 古い形のマーカー (最上位の markers) は、読むとき authoring.markers へ移す (画面・MCP・一覧のどれから読んでも同じに見える。#1509)
  migrateLegacyMarkers(data);
  const holder: Record<string, unknown> | null = kind === "processFlow" ? (data.meta && typeof data.meta === "object" ? data.meta as Record<string, unknown> : null) : data;
  if (kind === "processFlow" && !holder) return data;
  if (holder && !holder.uuid) {
    const id = typeof holder.id === "string" && holder.id ? holder.id : path.basename(filePath, ".json");
    holder.uuid = deriveStableUuid(kind, id, await projectSaltFor(filePath));
  }
  return data;
}

/** 種類 + id (+ プロジェクト固有の値) から決める uuid (RFC 4122 v4 の形。同じ入力なら同じ値) */
export function deriveStableUuid(kind: string, id: string, salt = ""): string {
  const h = crypto.createHash("sha256").update(`harmony:${salt}:${kind}:${id}`).digest("hex");
  const variant = "89ab"[parseInt(h[16], 16) % 4];
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const projectSaltCache = new Map<string, string>();

/**
 * 派生 uuid に混ぜる、プロジェクト固有の値 (harmony.json の meta.uuid、無ければ meta.id)。
 * 別のプロジェクトで同じ id の設計が、同じ uuid にならないようにする。見つからなければ空。
 */
export async function projectSaltFor(filePath: string): Promise<string> {
  const start = path.dirname(filePath);
  let dir = start;
  for (let i = 0; i < 6; i++) {
    const cached = projectSaltCache.get(dir);
    if (cached !== undefined) return cached;
    const manifest = await readJSON<{ meta?: { uuid?: unknown; id?: unknown } }>(path.join(dir, "harmony.json"));
    if (manifest) {
      const salt = typeof manifest.meta?.uuid === "string" ? manifest.meta.uuid : typeof manifest.meta?.id === "string" ? manifest.meta.id : "";
      projectSaltCache.set(dir, salt);
      return salt;
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return ""; // 見つからないときは、キャッシュしない (あとから harmony.json が置かれたら、その値を使う)
}

// ── EntityId uniqueness / uuid preserve helpers (#1294 I-2, RFC #1284) ──────
// Screen / Table / ProcessFlow / Sequence / View / ViewDefinition / PageLayout の
// top-level entity に対して、id (kebab-case EntityId) の集合と uuid の不変性を扱う。

/** EntityKind 表現 (CRUD で uniqueness check が必要な top-level entity 列挙) */
export type TopLevelEntityKind =
  | "screen"
  | "table"
  | "processFlow"
  | "sequence"
  | "view"
  | "viewDefinition"
  | "pageLayout";

/** 各 entity kind の dir resolver (uniqueness check / id 列挙用) */
export function entityDirOf(kind: TopLevelEntityKind, dataRoot: string): string {
  switch (kind) {
    case "screen":         return screensDir(dataRoot);
    case "table":          return tablesDir(dataRoot);
    case "processFlow":    return processFlowsDir(dataRoot);
    case "sequence":       return sequencesDir(dataRoot);
    case "view":           return viewsDir(dataRoot);
    case "viewDefinition": return viewDefsDir(dataRoot);
    case "pageLayout":     return pageLayoutsDir(dataRoot);
  }
}

/**
 * 各 entity の current file path を返す (`<dataRoot>/<dir>/<id>.json`)。
 *
 * 注: processFlow は legacy `actions/<id>.json` も path 候補だが、本関数は **current**
 * path (`process-flows/<id>.json`) のみを返す。writeProcessFlow / processFlowFileCandidates
 * 側で legacy / current を解決済の targetFile を ensureUniqueOnCreate 等に渡すため、本
 * 関数を直接呼ぶ用途 (uniqueness check や new write) では current のみで足りる
 * (#1294 I-2 review Nit #2)。
 */
export function entityFilePathFor(kind: TopLevelEntityKind, dataRoot: string, id: string): string {
  return path.join(entityDirOf(kind, dataRoot), `${id}.json`);
}

/**
 * 指定 entity kind の dir を読み、`<id>.json` 系のファイルから id 一覧を抽出する。
 * Screen は `<id>.json` (entity) と `<id>.design.json` (GrapesJS HTML) の両方が存在しうるため、
 * `.design.json` は除外する。PageLayout も同様に `.design.json` を除外。
 *
 * 不存在の dir は空配列扱い (workspace 初期化前 / dir 未作成は normal な状態)。
 *
 * RFC #1284 / メタ #1292 — kebab-case EntityId に統一する I-2 で導入 (#1294)。
 */
export async function listExistingEntityIds(kind: TopLevelEntityKind, root: string): Promise<string[]> {
  const dataRoot = await resolveDataRoot(root);
  const dir = entityDirOf(kind, dataRoot);
  const ids: string[] = [];
  // Phase G (#1298 I-6 follow-up): canonical dir が ENOENT でも legacy fallback (ProcessFlow)
  // を必ず check する。旧実装は canonical readdir 失敗で early return していたため、legacy
  // 配置のみ存在する PF が listExistingEntityIds で空に見える bug があった (rename 経路で
  // "id が見つかりません" を誤発火する)。
  try {
    const files = await fs.readdir(dir);
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      // Screen / PageLayout は <id>.design.json を id として扱わない
      if (f.endsWith(".design.json")) continue;
      ids.push(f.slice(0, -".json".length));
    }
  } catch {
    // canonical dir 不在は OK (未作成 workspace)。ProcessFlow は下で legacy fallback を試す。
  }
  // ProcessFlow は legacy actions/<id>.json も候補に含む (#1141 互換)
  if (kind === "processFlow") {
    try {
      const legacyDir = actionsDir(dataRoot);
      const legacyFiles = await fs.readdir(legacyDir);
      for (const f of legacyFiles) {
        if (!f.endsWith(".json")) continue;
        if (f.endsWith(".design.json")) continue;
        const id = f.slice(0, -".json".length);
        if (!ids.includes(id)) ids.push(id);
      }
    } catch {
      // legacy dir は無くて OK
    }
  }
  return ids;
}

/**
 * 新規 create 時、同 entity kind 内で id 衝突がないことを保証する。
 * 衝突時は throw する (handler 側で 409 相当のエラーとしてクライアントに返す)。
 *
 * NOTE: update (既存ファイル上書き) では衝突 OK のため、本関数は create 経路のみで呼ぶ。
 */
export async function ensureUniqueEntityId(kind: TopLevelEntityKind, id: string, root: string): Promise<void> {
  const existingIds = await listExistingEntityIds(kind, root);
  if (existingIds.includes(id)) {
    throw new Error(`Duplicate ${kind} id: "${id}" already exists in this workspace (RFC #1284: entity type 内 unique)`);
  }
}

/**
 * write 経路で「新規 create (= target ファイル無)」のときだけ uniqueness を check する内部ヘルパー
 * (#1294 I-2 review Must-fix #1)。
 *
 * - targetFile が既に存在 → update 経路として扱い、check skip (同 id 上書きは正常)
 * - targetFile 不在 → new create として扱い、`listExistingEntityIds` と突合
 *
 * 各 entity の write 関数 (writeTable / writeScreen / writeProcessFlow / writeView /
 * writeSequence / writeViewDefinition / writePageLayout) の先頭で呼ぶことで、
 * MCP handler / WS RPC / browser fallback の全 create 経路を単一点で網羅する。
 */
export async function ensureUniqueOnCreate(
  kind: TopLevelEntityKind,
  id: string,
  targetFile: string,
  root: string,
): Promise<void> {
  if (await fileExists(targetFile)) return; // update 経路は check 不要
  await ensureUniqueEntityId(kind, id, root);
}

/** isRecord helper の前方使用に備えて軽量版を本セクション内で定義 (既存 isRecord は本ファイル後半) */
function _isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * 既存ファイルから uuid を読み取って取得する内部ヘルパー (#1294 I-2)。
 *
 * - ProcessFlow は uuid を `meta.uuid` に持つ (1 階層下)
 * - その他 entity は root.uuid に持つ
 * - 既存ファイル不在 / parse 失敗 / uuid 欠如時は null を返す
 */
async function readExistingUuid(filePath: string, kind: TopLevelEntityKind): Promise<string | null> {
  const existing = await readJSON<Record<string, unknown>>(filePath);
  if (!existing) return null;
  if (kind === "processFlow") {
    const meta = _isObj(existing.meta) ? existing.meta : null;
    const u = meta?.uuid;
    return typeof u === "string" && u.length > 0 ? u : null;
  }
  const u = existing.uuid;
  return typeof u === "string" && u.length > 0 ? u : null;
}

/**
 * write 前の uuid preserve / 採番ロジック (#1294 I-2, RFC #1284)。
 *
 * 動作:
 *   1. 既存ファイル (entityFilePath) に uuid があれば、新 data の uuid と整合 check:
 *      - 新 data に uuid 指定があり旧値と不一致 → immutability violation として throw
 *      - 新 data に uuid 指定無し → 旧値を継承
 *   2. 既存ファイルが無ければ:
 *      - 新 data に uuid 指定があれば preserve
 *      - 無ければ `crypto.randomUUID()` で採番
 *
 * @param kind        entity kind (processFlow なら meta.uuid、それ以外は root.uuid)
 * @param data        書き込み対象 data (mutate される)
 * @param entityFilePath  uuid を読みに行く対象の primary entity file path
 * @returns 確定した uuid (data にも反映済)
 */
export async function preserveOrAssignUuid(
  kind: TopLevelEntityKind,
  data: unknown,
  entityFilePath: string,
): Promise<string> {
  if (!_isObj(data)) {
    throw new Error(`preserveOrAssignUuid: data must be a JSON object (kind=${kind})`);
  }
  const existingUuid = await readExistingUuid(entityFilePath, kind);

  // 新 data 側の uuid を取り出す (processFlow は meta.uuid、その他は root.uuid)
  let suppliedUuid: string | null = null;
  if (kind === "processFlow") {
    const meta = _isObj(data.meta) ? data.meta : null;
    if (meta && typeof meta.uuid === "string" && meta.uuid.length > 0) suppliedUuid = meta.uuid;
  } else {
    if (typeof data.uuid === "string" && data.uuid.length > 0) suppliedUuid = data.uuid;
  }

  let finalUuid: string;
  if (existingUuid !== null) {
    // 既存ファイルあり: uuid immutability を強制
    if (suppliedUuid !== null && suppliedUuid !== existingUuid) {
      throw new Error(
        `uuid immutability violation (${kind}): existing=${existingUuid} vs supplied=${suppliedUuid}. ` +
          `uuid は不変です (RFC #1284 Q4: identity tracking 用、rename refactor でも維持)。`,
      );
    }
    finalUuid = existingUuid;
  } else {
    // 既存ファイル無し: supplied があれば preserve、無ければ新規採番。
    // ただし、ファイルはあるが uuid が無い (手で置いた・AI が作った) ときは、読んだときに返した派生値と同じ値にする
    // (乱数にすると、読んだ値を持つ下書きの保存が immutability violation で失敗する)
    const existingFile = await readJSON<Record<string, unknown>>(entityFilePath);
    if (suppliedUuid === null && existingFile && _isObj(existingFile)) {
      const holder = kind === "processFlow" ? (_isObj(existingFile.meta) ? existingFile.meta : null) : existingFile;
      const id = typeof holder?.id === "string" && holder.id ? holder.id : path.basename(entityFilePath, ".json");
      finalUuid = deriveStableUuid(kind, id, await projectSaltFor(entityFilePath));
    } else {
      finalUuid = suppliedUuid ?? crypto.randomUUID();
    }
  }

  // data に確定 uuid を書き戻し
  if (kind === "processFlow") {
    const meta = _isObj(data.meta) ? data.meta : {};
    meta.uuid = finalUuid;
    data.meta = meta;
  } else {
    data.uuid = finalUuid;
  }
  return finalUuid;
}

// ── 作るときだけの書き込み (#1763) ────────────────────────────────────────────

/** 作るときに、同じ ID の設計がすでにあった印 (応答の文の頭。画面は、これを見て次の仮の ID で作り直す)。決まりは shared の temporaryId */
export { ENTITY_EXISTS_MARK };

/** 作っている途中の ID (ワークスペース・種類・ID)。存在の確かめと書き込みの間に、別の要求が同じ ID で割り込まないように */
const creating = new Set<string>();

const KIND_WORD: Partial<Record<TopLevelEntityKind, string>> = { screen: "画面", table: "テーブル", processFlow: "処理フロー" };

/** その種類の、その ID の設計のファイルがあるか (処理フローは、旧い置き場所 actions/ も見る) */
export async function entityFileExists(kind: "screen" | "table" | "processFlow", id: string, root: string): Promise<boolean> {
  const dataRoot = await resolveDataRoot(root);
  const files = kind === "screen" ? [path.join(screensDir(dataRoot), `${id}.json`)]
    : kind === "table" ? [path.join(tablesDir(dataRoot), `${id}.json`)]
      : [path.join(processFlowsDir(dataRoot), `${id}.json`), path.join(actionsDir(dataRoot), `${id}.json`)];
  for (const f of files) if (await fileExists(f)) return true;
  return false;
}

/**
 * 新しく作るときだけ書く。同じ ID の設計がすでにある (ほかの人が先に作った) なら、書かずに断る (`[entity-exists]` で始まる失敗)。
 * 2 人が同じ仮の ID (`screen-001`) で同時に作っても、後の人が先の人の設計を上書きしない。
 * 確かめと書き込みの間は、同じ ID の別の作成の要求も断る (Node は 1 本の流れなので、印を付けるまでに割り込みは無い)。
 */
export async function createEntityExclusive(kind: "screen" | "table" | "processFlow", id: string, root: string, write: () => Promise<void>): Promise<void> {
  const key = `${path.resolve(root)}\u0000${kind}\u0000${id}`;
  const refuse = () => new Error(`${ENTITY_EXISTS_MARK} ID「${id}」の${KIND_WORD[kind] ?? "設計"}は、すでにあります (ほかの人が先に作った可能性があります)。別の ID で作ってください`);
  if (creating.has(key)) throw refuse();
  creating.add(key);
  try {
    if (await entityFileExists(kind, id, root)) throw refuse();
    await write();
  } finally {
    creating.delete(key);
  }
}
