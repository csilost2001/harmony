/**
 * rename の参照走査 (ref scan。preview と実際の更新に共通。読み取りの事前検査とキャッシュを含む)。
 * renameEntity.ts から #1611 で分けた (動きは変えていない。公開の export は renameEntity.ts から出し直す)。
 */
import { resolveDataRoot, listExistingEntityIds, readProjectRaw, readScreenEntity, readTable, readProcessFlow, readSequence, readView, readViewDefinition, readPageLayout, readScreenFlowPositions, readErLayout, erLayoutFile } from "./projectStorage.js";
import type { RefLocation, RenameEntityType } from "./renameTypes.js";
import { readFileContentOrNull } from "./renameCommon.js";
import { loadComponentParamKinds, rewriteComponentScreenArgs, rewriteErLayoutPositionsKeys, rewriteGenericDefinitionPathRefs, rewriteHarmonyEntitiesId, rewriteLayoutComponentsScreenRefs, rewriteScreenFlowPositionsKeys } from "./renameRewriters.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { SCALAR_REF_FIELDS, COMPOSITE_REF_FIELDS, ARRAY_REF_FIELDS, MAP_VALUE_REF_FIELDS } from "./renameEntityConsts.js";
import { _undoStore } from "./renameEntityUndo.js";
import { walkAndReplace, fileExists, toRel } from "./renameEntityHelpers.js";
import { formatDesignJson } from "./designFileFormat.js";
import { collectionEntryFile, isCollectionSplitAt, withSplitTransitions } from "./collectionStorage.js";
import { ER_LAYOUT_DEF, SCREEN_FLOW_POSITIONS_DEF, SCREEN_TRANSITIONS_DEF, isCollectionSplit } from "@harmony/shared";

const parseOrUndefined = (text: string): unknown => { try { return JSON.parse(text); } catch { return undefined; } };

// ── ref scan (preview 計算 + 実際の update に共通利用) ─────────────────────────

export interface RefScanResult {
  /** 各参照 location */
  locations: RefLocation[];
  /** ref 更新を伴う各 file の更新後 content (JSON.stringify, indent=2) */
  perFileUpdate: Map<string, { original: string; updated: string; updatedData: unknown }>;
  /**
   * Phase H N-2 (Opus round 2): scan 中に発生した非 fatal な異常 (stale data 等) のメッセージ。
   * preview / 実行を block しないが、設計者へ通知すべき情報。
   */
  warnings: string[];
  /**
   * Phase I round 3+4 Must-fix D: positions oldId+newId 同時存在 (blocker)。
   * scanAllRefs 側で specialized handler (rewriteScreenFlowPositionsKeys /
   * rewriteErLayoutPositionsKeys) から onCollision callback 経由で集積。
   */
  positionsCollisions: string[];
}

interface RefSourceFile {
  /** 探索対象 entity 種別ラベル (snapshot の entityKind に入る) */
  entityKind: string;
  /** 参照元 entity の id (snapshot の entityId に入る) */
  entityId: string;
  /** dataRoot 配下絶対 path */
  absPath: string;
  /** 当該 file の生 JSON object (parsed) */
  data: unknown;
  /**
   * 1 件 1 ファイルの形 (#1831) のファイルで見つけた場所を、前の形のファイルの場所として出す (予行の返り・参照元を、移す前と後で同じにする)。
   * jsonPointer の頭の `/value` を prefix に置き換える
   */
  legacy?: { filePath: string; entityKind: string; entityId: string; prefix: string };
}

async function assertReferenceJsonReadable(absPath: string): Promise<void> {
  let raw: string;
  try {
    raw = await fs.readFile(absPath, "utf-8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
    throw new Error(`参照走査対象 JSON を読めません: ${absPath}: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    _referencePreflightValidationCount++;
    JSON.parse(raw);
  } catch (e) {
    throw new Error(`参照走査対象 JSON が不正です: ${absPath}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const REFERENCE_PREFLIGHT_CACHE_TTL_MS = 10_000;
const _referencePreflightCache = new Map<string, {
  expiresAt: number;
  fingerprint: string;
}>();
let _referencePreflightValidationCount = 0;

/** test-only: strict preflight の実 parse 回数を取得する。 */
export function _getReferencePreflightValidationCountForTest(): number {
  return _referencePreflightValidationCount;
}

/**
 * test-only: cache に保持されている root 数 (Phase M SF-2 verification 用)。
 */
export function _getReferencePreflightCacheSizeForTest(): number {
  return _referencePreflightCache.size;
}

/**
 * Phase M Codex SF-2 (#1298 round 8): 期限切れ entry を eviction する。
 * preflight 入口で時系列 sweep する + test から強制呼出も可能。
 */
function sweepExpiredReferencePreflightCache(nowMs: number = Date.now()): void {
  for (const [key, entry] of _referencePreflightCache.entries()) {
    if (entry.expiresAt <= nowMs) {
      _referencePreflightCache.delete(key);
    }
  }
}

/** test-only: TTL sweep を強制呼出 (SF-2 verification 用)。 */
export function _sweepReferencePreflightCacheForTest(nowMs: number): void {
  sweepExpiredReferencePreflightCache(nowMs);
}

async function collectJsonDirectoryPaths(
  dir: string,
  include: (fileName: string) => boolean = (fileName) => fileName.endsWith(".json"),
): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir);
    return entries.filter(include).map((entry) => path.join(dir, entry));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new Error(`参照走査対象 directory を読めません: ${dir}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function sourceFingerprint(paths: readonly string[]): Promise<string> {
  const parts = await Promise.all(paths.map(async (absPath) => {
    try {
      const stat = await fs.stat(absPath);
      return `${absPath}:${stat.size}:${stat.mtimeMs}`;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return `${absPath}:missing`;
      throw new Error(`参照走査対象 JSON を読めません: ${absPath}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }));
  return parts.join("\n");
}

/**
 * rename は参照更新漏れが orphan を作るため、scan source の parse/read error を
 * 「参照なし」と扱わない。通常 reader の draft tolerant 挙動とは分離した preflight。
 *
 * Phase M Codex M-2 (#1298 round 8): `enforceFresh=true` (execute path 限定) では
 * cache を信用せず必ず実 parse する。preview path は `enforceFresh=false` で従来の
 * cache hit 最適化を使う。これにより correctness boundary (rename commit 直前) は
 * cache fingerprint collision の影響を受けない (size+mtime fingerprint で稀に同値を
 * 取る external editor / sync / restore に対する safety net)。
 */
async function assertReferenceSourcesReadable(
  root: string, dataRoot: string,
  options: { enforceFresh?: boolean; includeLayoutComponents?: boolean } = {},
): Promise<void> {
  // Phase M Codex SF-2: 入口で TTL sweep して memory retention を抑制
  sweepExpiredReferencePreflightCache();
  const paths = (await Promise.all([
    collectJsonDirectoryPaths(path.join(dataRoot, "process-flows")),
    collectJsonDirectoryPaths(path.join(dataRoot, "actions")),
    collectJsonDirectoryPaths(path.join(dataRoot, "screens"), (f) => f.endsWith(".json") && !f.endsWith(".design.json")),
    collectJsonDirectoryPaths(path.join(dataRoot, "views")),
    collectJsonDirectoryPaths(path.join(dataRoot, "view-definitions")),
    collectJsonDirectoryPaths(path.join(dataRoot, "page-layouts"), (f) => f.endsWith(".json") && !f.endsWith(".design.json")),
    collectJsonDirectoryPaths(path.join(dataRoot, "tables")),
    collectJsonDirectoryPaths(path.join(dataRoot, "sequences")),
  ])).flat();
  paths.push(
    path.join(root, "harmony.json"),
    path.join(dataRoot, "screen-flow-positions.json"),
    path.join(dataRoot, "er-layout.json"),
  );
  // 画面の遷移・図の配置の 1 件 1 ファイルの形 (#1831)
  for (const d of ["screen-transitions", "screen-flow-positions/positions", "screen-flow-positions/transitions", "er-layout/positions", "er-layout/logical-relations"]) {
    paths.push(...await collectJsonDirectoryPaths(path.join(dataRoot, ...d.split("/"))));
  }
  // 独自部品の定義は、画面の改名でだけ書き換える。壊れていても、他の種類の改名は止めない
  if (options.includeLayoutComponents) {
    paths.push(path.join(dataRoot, "layout-components.json"));
    paths.push(...await collectJsonDirectoryPaths(path.join(dataRoot, "layout-components"))); // 1 件 1 ファイルの形 (#1801)
  }
  const genericDir = path.join(dataRoot, "generic-definitions");
  let kinds: import("node:fs").Dirent[];
  try {
    kinds = await fs.readdir(genericDir, { withFileTypes: true });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") kinds = [];
    else {
      throw new Error(`参照走査対象 directory を読めません: ${genericDir}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  paths.push(...(await Promise.all(
    kinds.filter((entry) => entry.isDirectory()).map((entry) =>
      collectJsonDirectoryPaths(path.join(genericDir, entry.name))),
  )).flat());
  paths.sort();

  const fingerprint = await sourceFingerprint(paths);
  const cached = _referencePreflightCache.get(root);
  // Phase M Codex M-2: execute path (enforceFresh=true) は cache を bypass。
  // preview path (enforceFresh=false) のみ cache hit で skip 可。
  if (!options.enforceFresh && cached && cached.expiresAt > Date.now() && cached.fingerprint === fingerprint) {
    return;
  }
  await Promise.all(paths.map((absPath) => assertReferenceJsonReadable(absPath)));
  _referencePreflightCache.set(root, {
    expiresAt: Date.now() + REFERENCE_PREFLIGHT_CACHE_TTL_MS,
    fingerprint,
  });
}

/**
 * 参照側 entity を全種類リストし、各 file 内の ref を scan + 置換 plan を作る。
 *
 * 注: harmony.json / screen-flow-positions.json も参照側として走査する (screen rename 等)。
 */
export async function scanAllRefs(
  entityType: RenameEntityType, oldId: string, newId: string, root: string,
  options: { enforceFresh?: boolean } = {},
): Promise<RefScanResult> {
  const dataRoot = await resolveDataRoot(root);
  await assertReferenceSourcesReadable(root, dataRoot, { enforceFresh: options.enforceFresh, includeLayoutComponents: entityType === "screen" });
  const scalarFields = new Set(SCALAR_REF_FIELDS[entityType]);
  const compositeFields = COMPOSITE_REF_FIELDS[entityType];
  const arrayFields = new Set(ARRAY_REF_FIELDS[entityType]);
  const mapValueFields = new Set(MAP_VALUE_REF_FIELDS[entityType]);

  // 探索対象 file 群を収集
  const sources: RefSourceFile[] = [];

  // 1. ProcessFlow 全件 (ほぼ全 entity rename で対象)
  //
  // Phase I round 3+4 Nit N-3 (Opus round 4): listProcessFlows は data.id / meta.id ベースだが、
  // 他 source (Screen / View 等) は filename ベース。両者を symmetric に揃えるため、
  // listExistingEntityIds (filename ベース) で id 列挙し、各 id で readProcessFlow し直す。
  // drift state でも `entityId` は filename baseline で報告される。
  const pfIds = await listExistingEntityIds("processFlow", root);
  for (const pfId of pfIds) {
    if (!pfId) continue;
    const pf = await readProcessFlow(pfId, root);
    if (!pf) continue;
    // current / legacy どちらかから読まれた data。実 file path を再特定するため、両 candidate を試す
    const currentAbs = path.join(dataRoot, "process-flows", `${pfId}.json`);
    const legacyAbs  = path.join(dataRoot, "actions", `${pfId}.json`);
    let absPath: string;
    if (await fileExists(currentAbs)) absPath = currentAbs;
    else if (await fileExists(legacyAbs)) absPath = legacyAbs;
    else continue;
    sources.push({ entityKind: "processFlow", entityId: pfId, absPath, data: pf });
  }

  // 2. Screen entity (items 内 ref を参照: tableId / screenId / viewDefinitionId etc.)
  const screenIds = await listExistingEntityIds("screen", root);
  for (const sid of screenIds) {
    const screen = await readScreenEntity(sid, root);
    if (!screen) continue;
    sources.push({
      entityKind: "screen", entityId: sid,
      absPath: path.join(dataRoot, "screens", `${sid}.json`),
      data: screen,
    });
  }

  // 3. View
  //
  // Phase N M-R9-1 (#1298 round 9): Phase M Codex M-1 (Sequence) の対称修正を View にも適用。
  // 旧実装 `listAllViews()` + `typeof v.id === "string"` filter は data.id baseline のため
  // draft fixture (id 欠落) や drift fixture (filename ≠ data.id) を silent skip し、
  // 関連 Table rename で orphan ref を残す silent integrity break が発生していた。
  // ProcessFlow / Screen / Sequence と同じ filename baseline (`listExistingEntityIds("view")`)
  // で id 列挙し、`readView(filenameId)` で source 化する。
  const viewIds = await listExistingEntityIds("view", root);
  for (const vid of viewIds) {
    if (!vid) continue;
    const view = await readView(vid, root);
    if (!view) continue;
    sources.push({
      entityKind: "view", entityId: vid,
      absPath: path.join(dataRoot, "views", `${vid}.json`),
      data: view,
    });
  }

  // 4. ViewDefinition (Phase N M-R9-1: filename baseline 化、View と同根)
  const vdIds = await listExistingEntityIds("viewDefinition", root);
  for (const vdid of vdIds) {
    if (!vdid) continue;
    const vd = await readViewDefinition(vdid, root);
    if (!vd) continue;
    sources.push({
      entityKind: "viewDefinition", entityId: vdid,
      absPath: path.join(dataRoot, "view-definitions", `${vdid}.json`),
      data: vd,
    });
  }

  // 5. PageLayout (Phase N M-R9-1: filename baseline 化、View と同根)
  //    主 entity のみ、design.json は GrapesJS HTML 用なので skip
  const plIds = await listExistingEntityIds("pageLayout", root);
  for (const pid of plIds) {
    if (!pid) continue;
    const pl = await readPageLayout(pid, root);
    if (!pl) continue;
    sources.push({
      entityKind: "pageLayout", entityId: pid,
      absPath: path.join(dataRoot, "page-layouts", `${pid}.json`),
      data: pl,
    });
  }

  // 6. Table (column.references / 他 table 参照は scope 外だが、念のため全 table を走査)
  //    Phase N M-R9-1: filename baseline 化、View と同根
  const tableIds = await listExistingEntityIds("table", root);
  for (const tid of tableIds) {
    if (!tid) continue;
    const t = await readTable(tid, root);
    if (!t) continue;
    sources.push({
      entityKind: "table", entityId: tid,
      absPath: path.join(dataRoot, "tables", `${tid}.json`),
      data: t,
    });
  }

  // 7. Sequence (usedBy[].tableId は TableColumnRef 経由の nested EntityId)
  //
  // Phase M Codex M-1 (#1298 round 8): draft-state-policy.md §29-33 で schema 違反
  // (id field 欠落 / drift) でも保存可とされているため、ProcessFlow と同じく filename
  // baseline (`listExistingEntityIds("sequence")`) で id 列挙し、`readSequence(filenameId)`
  // を source 化する。`data.id` を信用すると draft fixture が source から除外され、
  // Table rename が orphan ref を残す silent integrity break が発生する。
  const seqIds = await listExistingEntityIds("sequence", root);
  for (const sequenceId of seqIds) {
    if (!sequenceId) continue;
    const sequence = await readSequence(sequenceId, root);
    if (!sequence) continue;
    sources.push({
      entityKind: "sequence", entityId: sequenceId,
      absPath: path.join(dataRoot, "sequences", `${sequenceId}.json`),
      data: sequence,
    });
  }

  // 8. harmony.json (screen rename で screenTransitions / entities.screens[].id 参照)。
  // 中身の文字列を書き換えて書くので、ファイルのそのままの中身を読む (一覧を持たない形で、作った一覧を harmony.json に書き戻さない。#1829)
  const projectData = await readProjectRaw(root);
  if (projectData) {
    sources.push({
      entityKind: "project", entityId: "harmony.json",
      absPath: path.join(root, "harmony.json"),
      data: projectData,
    });
  }

  // 8b. 画面の遷移を 1 本 1 ファイルにした形 (#1831): 遷移のファイル (遷移元・遷移先の画面 ID)
  const transitionsSplit = isCollectionSplit(SCREEN_TRANSITIONS_DEF, projectData);
  if (transitionsSplit) {
    const assembled = await withSplitTransitions(projectData, root) as { entities?: { screenTransitions?: Array<{ id?: unknown }> } };
    const indexOf = new Map((assembled.entities?.screenTransitions ?? []).map((t, i) => [t?.id, i]));
    // 前の形の並び (遷移の並び) の順に見る (見つけた場所の並びを、移す前と同じにする)
    const files = await collectJsonDirectoryPaths(path.join(dataRoot, "screen-transitions"));
    const at = new Map<string, number>();
    for (const abs of files) { const raw = await readFileContentOrNull(abs); try { at.set(abs, indexOf.get((JSON.parse(raw ?? "null") as { value?: { id?: unknown } } | null)?.value?.id) ?? Number.MAX_SAFE_INTEGER); } catch { at.set(abs, Number.MAX_SAFE_INTEGER); } }
    files.sort((a, b) => (at.get(a)! - at.get(b)!) || (a < b ? -1 : a > b ? 1 : 0));
    for (const abs of files) {
      const raw = await readFileContentOrNull(abs);
      if (raw === null) continue;
      const data = JSON.parse(raw) as { value?: { id?: unknown } };
      const i = indexOf.get(data?.value?.id);
      sources.push({
        entityKind: "screenTransitions", entityId: `screen-transitions/${path.basename(abs)}`, absPath: abs, data,
        ...(i !== undefined ? { legacy: { filePath: toRel(path.join(root, "harmony.json"), dataRoot), entityKind: "project", entityId: "harmony.json", prefix: `/entities/screenTransitions/${i}` } } : {}),
      });
    }
  }

  // 9. screen-flow-positions.json (screen rename で node id 参照)
  // 1 つ 1 ファイルの形 (#1831) では、位置のファイルの名前が画面 ID (主ファイルに随伴して名前を変える: renameEntityPlan.ts)。ここでは見ない
  const sfpSplit = await isCollectionSplitAt(SCREEN_FLOW_POSITIONS_DEF, root);
  const erSplit = await isCollectionSplitAt(ER_LAYOUT_DEF, root);
  const sfp = sfpSplit ? null : await readScreenFlowPositions(root);
  if (sfp) {
    sources.push({
      entityKind: "screenFlowPositions", entityId: "screen-flow-positions.json",
      absPath: path.join(dataRoot, "screen-flow-positions.json"),
      data: sfp,
    });
  }

  // 10. er-layout.json (Phase F M-2): Table rename で positions[KEY] / logicalRelations 参照
  //    Codex 独立レビュー指摘: SCALAR_REF_FIELDS に targetTableId を追加しただけでは scan source
  //    に er-layout.json が含まれず実走査されない。logicalRelations の sourceTableId/targetTableId
  //    は汎用 walker で拾えるが、positions の object KEY は専用 handler が必要。
  const erLayout = erSplit ? null : await readErLayout(root);
  if (erSplit) {
    // 1 つ 1 ファイルの形 (#1831): 関連のファイル (テーブル ID)。位置のファイルは名前がテーブル ID (主ファイルに随伴して名前を変える)
    const assembled = await readErLayout(root) as { logicalRelations?: Array<{ id?: unknown }> } | null;
    const indexOf = new Map((assembled?.logicalRelations ?? []).map((t, i) => [t?.id, i]));
    const files = await collectJsonDirectoryPaths(path.join(dataRoot, "er-layout", "logical-relations"));
    const at = new Map<string, number>();
    for (const abs of files) { const raw = await readFileContentOrNull(abs); try { at.set(abs, indexOf.get((JSON.parse(raw ?? "null") as { value?: { id?: unknown } } | null)?.value?.id) ?? Number.MAX_SAFE_INTEGER); } catch { at.set(abs, Number.MAX_SAFE_INTEGER); } }
    files.sort((a, b) => (at.get(a)! - at.get(b)!) || (a < b ? -1 : a > b ? 1 : 0));
    for (const abs of files) {
      const raw = await readFileContentOrNull(abs);
      if (raw === null) continue;
      const data = JSON.parse(raw) as { value?: { id?: unknown } };
      const i = indexOf.get(data?.value?.id);
      sources.push({
        entityKind: "erLayoutRelations", entityId: `er-layout/logical-relations/${path.basename(abs)}`, absPath: abs, data,
        ...(i !== undefined ? { legacy: { filePath: toRel(erLayoutFile(dataRoot), dataRoot), entityKind: "erLayout", entityId: "er-layout.json", prefix: `/logicalRelations/${i}` } } : {}),
      });
    }
  }
  if (erLayout) {
    sources.push({
      entityKind: "erLayout", entityId: "er-layout.json",
      absPath: erLayoutFile(dataRoot),
      data: erLayout,
    });
  }

  // 10b. layout-components.json (独自部品の定義): 画面 rename で、差し込み口 (種類 = 画面) の既定値・
  //     定義の中の遷移先 (screenRef) ・他の独自部品の使い方の差し込み値に画面 ID が入る
  if (entityType === "screen") {
    const lcAbs = path.join(dataRoot, "layout-components.json");
    const lcRaw = await readFileContentOrNull(lcAbs);
    if (lcRaw !== null) {
      sources.push({ entityKind: "layoutComponents", entityId: "layout-components.json", absPath: lcAbs, data: JSON.parse(lcRaw) });
    }
    // 1 件 1 ファイルの形 (layout-components/<id>.json。#1801)
    for (const abs of await collectJsonDirectoryPaths(path.join(dataRoot, "layout-components"))) {
      const raw = await readFileContentOrNull(abs);
      if (raw !== null) sources.push({ entityKind: "layoutComponents", entityId: `layout-components/${path.basename(abs)}`, absPath: abs, data: JSON.parse(raw) });
    }
  }

  // 11. generic-definitions/<kind>/*.json (Phase I round 3+4 Must-fix E、Antigravity M-6)
  //     `relations[].ref` に top-level entity への path 形式 ref が記述される (例:
  //     "tables/transactions", "screens/dashboard", "process-flows/createTransaction" 等)。
  //     rename 時にこれを更新しないと orphan ref が永続化されるため、ここで scan source に含める。
  //     generic-definitions 自体の rename は I-6 scope 外 (top-level 7 entity rename のみ)。
  const gdDir = path.join(dataRoot, "generic-definitions");
  try {
    const kindDirs = await fs.readdir(gdDir, { withFileTypes: true });
    for (const kindEntry of kindDirs) {
      if (!kindEntry.isDirectory()) continue;
      const kind = kindEntry.name;
      const kindAbs = path.join(gdDir, kind);
      let files: string[];
      try {
        files = await fs.readdir(kindAbs);
      } catch {
        continue;
      }
      for (const f of files) {
        if (!f.endsWith(".json")) continue;
        const absPath = path.join(kindAbs, f);
        let data: unknown = null;
        try {
          const content = await fs.readFile(absPath, "utf-8");
          data = JSON.parse(content);
        } catch {
          continue; // 壊れた JSON は skip
        }
        if (!data || typeof data !== "object") continue;
        const name = f.replace(/\.json$/, "");
        sources.push({
          entityKind: "genericDefinition",
          entityId: `${kind}/${name}`,
          absPath,
          data,
        });
      }
    }
  } catch {
    // generic-definitions/ 不在は通常 case (workspace 初期化直後等) — 例外で 0 source 化のみ
  }

  // ── walk + update plan 作成 ────────────────────────────────
  const locations: RefLocation[] = [];
  const perFileUpdate = new Map<string, { original: string; updated: string; updatedData: unknown }>();
  // Phase H N-2 (Opus round 2): scan 中の非 fatal な異常を集積。
  const warnings: string[] = [];
  const onScanWarn = (msg: string) => warnings.push(msg);
  // Phase I round 3+4 Must-fix D: positions oldId+newId 同時存在は blocker として別 channel に分離。
  const positionsCollisions: string[] = [];
  const onCollision = (msg: string) => positionsCollisions.push(msg);
  // 1 つ 1 ファイルの形の位置のファイル (#1831): 名前を変える位置 (改名の予行に出す) と、新しい id の位置がもうあるとき (衝突)
  const splitLayout = entityType === "screen" && sfpSplit ? { def: SCREEN_FLOW_POSITIONS_DEF, kind: "screenFlowPositions", label: "画面フローの配置" }
    : entityType === "table" && erSplit ? { def: ER_LAYOUT_DEF, kind: "erLayout", label: "ER 図の配置" } : null;
  if (splitLayout) {
    const from = collectionEntryFile(splitLayout.def, 0, dataRoot, oldId);
    const to = collectionEntryFile(splitLayout.def, 0, dataRoot, newId);
    if (await fileExists(from)) {
      // 予行の返り (参照元・改名の場所) は、前の形と同じ形で出す (移す前と後で MCP の返りを同じにする)
      const single = splitLayout.kind === "screenFlowPositions" ? path.join(dataRoot, "screen-flow-positions.json") : erLayoutFile(dataRoot);
      locations.push({ filePath: toRel(single, dataRoot), entityKind: splitLayout.kind, entityId: path.basename(single), jsonPointer: `/positions/${oldId.replace(/~/g, "~0").replace(/\//g, "~1")}`, oldValue: oldId });
      if (await fileExists(to)) onCollision(`${splitLayout.label}: 旧 id "${oldId}" と新 id "${newId}" の位置のファイルが同時に存在します (${toRel(to, dataRoot)})`);
    }
  }

  const componentParamKinds = entityType === "screen" ? await loadComponentParamKinds(dataRoot) : new Map<string, Map<string, string>>();

  for (const src of sources) {
    // Phase F M-4 (Codex 独立レビュー): 旧実装は rename 対象 entity 自身を ref scan から常に
    // 除外していたため、自己参照 (例: Table の constraints[].referencedTableId === 自己 id、
    // self-referential ProcessFlow / Screen) が更新されず orphan ref を残していた。
    // 主 entity の identity (`id` / `meta.id`) は `withRewrittenId` で別途書換えるが、
    // それ以外の自己 ref は walker で拾わせるため、本 src skip は廃止した。
    //
    // 識別の二重置換は発生しない:
    //   - `withRewrittenId` で identity を `newId` に確定後、本 walker は scalarFields に対し
    //     value === oldId のみマッチするため、置換済 identity (=newId) は再 hit しない。
    //   - 自己参照 ref 値 (constraints[].referencedTableId 等) は oldId のままなのでマッチする。
    //
    // ただし、主ファイル自体は filePlans (rename 対象、新 path に書く) で扱うため、ref scan で
    // perFileUpdate には載せない (= 旧 path に upload しない)。代わりに「主 entity の自己 ref を
    // 含む新 content」を `renameEntityId` 本体で `withRewrittenId` 後にこの walker で再走査して
    // 構築する。ここでは「他 entity から自己 entity への参照を漏らさず拾う」目的で skip を解除。
    //
    // ファイル位置で言うと、主ファイルは「rename 対象 entity 自身」(`src.entityKind === entityType
    // && src.entityId === oldId`) で、そのファイルへの書き込みは `writeEntityById(newId, ...)`
    // が新 path に行う。本 walker でこれを `perFileUpdate.set(主ファイル absPath, ...)` してしまうと
    // 旧 path に対して書き込もうとして衝突するため、絶対 path 一致での skip 条件にする:
    const isPrimaryFile = src.entityKind === entityType && src.entityId === oldId;

    // Phase F M-4 (Codex): screen-flow-positions / harmony.json / er-layout.json は walker の
    // VALUE 一致ロジックでは捕捉できない (object KEY / entry 自身の id field) ため、専用 handler
    // で先に走査 + plan 化する。汎用 walker は変更しない (KEY 走査の generic 化は scope 外)。
    let specializedUpdated: unknown = src.data;
    let specializedHits = 0;
    const onSpecialMatch = (jsonPointer: string) => {
      specializedHits++;
      locations.push({
        filePath: toRel(src.absPath, dataRoot),
        entityKind: src.entityKind,
        entityId: src.entityId,
        jsonPointer,
        oldValue: oldId,
      });
    };
    if (src.entityKind === "screenFlowPositions" && entityType === "screen") {
      // Phase I round 3+4 Must-fix D: positions collision は blocker channel に分離
      specializedUpdated = rewriteScreenFlowPositionsKeys(
        src.data, oldId, newId, onSpecialMatch, onCollision,
      );
    } else if (src.entityKind === "project") {
      specializedUpdated = rewriteHarmonyEntitiesId(
        src.data, entityType, oldId, newId, onSpecialMatch,
      );
    } else if (src.entityKind === "erLayout" && entityType === "table") {
      // Phase F M-2: er-layout.json の positions[oldId] (object KEY) を新 id に migrate。
      // logicalRelations[].sourceTableId/targetTableId は SCALAR_REF_FIELDS で拾われる。
      // Phase I round 3+4 Must-fix D: positions collision は blocker channel に分離
      specializedUpdated = rewriteErLayoutPositionsKeys(
        src.data, oldId, newId, onSpecialMatch, onCollision,
      );
    }
    // 独自部品の差し込み口 (種類 = 画面) に入れた画面 ID
    if (entityType === "screen" && src.entityKind === "screen") {
      specializedUpdated = rewriteComponentScreenArgs(specializedUpdated, componentParamKinds, oldId, newId, onSpecialMatch);
    } else if (entityType === "screen" && src.entityKind === "layoutComponents") {
      specializedUpdated = rewriteLayoutComponentsScreenRefs(specializedUpdated, componentParamKinds, oldId, newId, onSpecialMatch);
    }
    // Phase I round 3+4 Must-fix E (Antigravity M-6): generic-definitions の path 形式 ref も走査
    if (src.entityKind === "genericDefinition") {
      specializedUpdated = rewriteGenericDefinitionPathRefs(
        specializedUpdated, entityType, oldId, newId, onSpecialMatch,
      );
    }
    // onScanWarn は将来の非 fatal warning 拡張余地のため引き続き保持 (現状未使用)
    void onScanWarn;

    // 汎用 walker (scalar / composite ref VALUE 一致 + array / map value)
    let hitCount = 0;
    const updated = walkAndReplace(specializedUpdated, "", {
      scalarFields, compositeFields, arrayFields, mapValueFields, oldId, newId,
      onMatch: (jsonPointer, oldValue) => {
        hitCount++;
        const lg = src.legacy && jsonPointer.startsWith("/value") ? src.legacy : null;
        locations.push({
          filePath: lg ? lg.filePath : toRel(src.absPath, dataRoot),
          entityKind: lg ? lg.entityKind : src.entityKind,
          entityId: lg ? lg.entityId : src.entityId,
          jsonPointer: lg ? `${lg.prefix}${jsonPointer.slice("/value".length)}` : jsonPointer,
          oldValue,
        });
      },
    });
    const totalHits = hitCount + specializedHits;
    if (totalHits > 0) {
      // 主ファイルは新 path に書き出されるため perFileUpdate には載せない (locations のみ反映)
      if (isPrimaryFile) continue;
      const originalContent = await readFileContentOrNull(src.absPath);
      if (originalContent !== null) {
        perFileUpdate.set(src.absPath, {
          original: originalContent,
          updated: formatDesignJson(src.absPath, updated, parseOrUndefined(originalContent)),
          updatedData: updated,
        });
      }
    }
  }

  return { locations, perFileUpdate, warnings, positionsCollisions };
}

// 参照の書き換え (独自部品の差し込み口・一覧・座標・汎用定義のパス参照) は renameRewriters.ts に分けた


/** test-only: undo store を全 root についてクリア */
export function _clearUndoStoreForTest(): void {
  _undoStore.clear();
  _referencePreflightCache.clear();
  _referencePreflightValidationCount = 0;
}
