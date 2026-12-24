/**
 * ProcessFlow / step / catalog 関連 MCP tool handler (#261)
 *
 * 対象 (17 ツール):
 * - designer__list_process_flows / get_process_flow
 * - designer__add_process_flow / update_process_flow / delete_process_flow
 * - designer__add_action / add_step / update_step / remove_step / move_step
 * - designer__set_maturity / add_step_note
 * - designer__add_catalog_entry / remove_catalog_entry
 * - designer__export_arazzo (#427 P3-3)
 * - designer__solution_pack / solution_unpack (#427 P3-4)
 */
import { sanitizeProcessFlow } from "@harmony/shared";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";
import AdmZip from "adm-zip";
import {
  readProcessFlow,
  writeProcessFlow,
  deleteProcessFlow as deleteProcessFlowFile,
  listProcessFlows as listProcessFlowFiles,
  readProject,
  writeProject,
  resolveDataRoot,
  listExistingEntityIds,
  readExtensionsBundle,
  writeExtensionsFile,
  readExternalCatalogs,
  type ExtensionFileKind,
} from "../projectStorage.js";
import { updateExternalCatalogs, validateCatalogEntry } from "../catalogStore.js";
import {
  updateStep as editUpdateStep,
  findStep as editFindStep,
  removeStep as editRemoveStep,
  moveStep as editMoveStep,
  nestStep as editNestStep,
  setMaturity as editSetMaturity,
  addStepNote as editAddStepNote,
  addCatalogEntry as editAddCatalogEntry,
  removeCatalogEntry as editRemoveCatalogEntry,
  setCatalogEntry,
  deleteCatalogEntry,
  normalizeCatalogName,
  insertStepAt as editInsertStepAt,
  CATALOG_NAMES,
  PROJECT_CATALOG_NAMES,
  type ProcessFlowDoc,
  type CatalogName,
} from "../processFlowEdits.js";
import { assertEntityIdMcp, assertLocalIdMcp, saveAndBroadcast, type ToolHandler } from "../mcpHelpers.js";
import { assertEntityIdFree, createdResult, requestedId } from "../mcpCreateId.js";
import { EXPORT_DIR_NAME, EXPORT_MIME, INLINE_EXPORT_MAX_BYTES, ensureExportDir, exportFileOf, exportRelPath, inlineExport } from "../mcpExportDir.js";
import { wsBridge } from "../wsBridge.js";
import { withProjectLock } from "../storageCore.js";
import { validateEntitySchema } from "../projectStorageSchema.js";
import { locateEntityFile } from "../fileVersions.js";
import { readFileVersion } from "../writeExpectations.js";
import { guardReplace, hasEditingParticipant, inheritIdentity, isRefusal, textDone, stripReadMeta, writeIssues } from "../mcpReplaceGuard.js";
import { allStepIdsOf } from "./flowBatch.js";
import { assertEntityId, assertPathContained } from "../security/idValidator.js";

type ResponseTypeEntry = {
  description?: string;
  schema: Record<string, unknown>;
};

type ResponseTypesFile = {
  namespace: string;
  responseTypes: Record<string, ResponseTypeEntry>;
};

const EXTENSION_PACKAGE_TYPES: ExtensionFileKind[] = ["steps", "fieldTypes", "triggers", "dbOperations", "responseTypes"];

// ── v3 schema 規範ヘルパー (#1141 F-4 / S-9 / #1332 Codex 9 巡目 M3) ───────────

/**
 * Action / Step / Response / Branch 等の **LocalId** を採番する (#1332 M3)。
 *
 * 背景: 8 巡目までは `crypto.randomUUID()` で UUID v4 を生成していたが、
 * schema (`schemas/v3/process-flow.v3.schema.json`) は `Action.id: LocalId` /
 * `Step.id: LocalId` (`schemas/v3/common.v3.schema.json#LocalId`) と定義しており、
 * 実 sample (`examples/retail/harmony/process-flows/*.json`) も `act-001` / `step-01`
 * 等の kebab-case LocalId 形式。UUID 生成は schema/sample 違反の状態だった。
 * (tools.ts:944-955 の description も既に LocalId 形式と謳っており、実装が乖離していた)。
 *
 * 採番ルール:
 *   - 既存 ID 集合の中で同 prefix + 数字 suffix のものから最大値を抽出し +1
 *   - 衝突回避: 上記 +1 値が既に使われていれば更に increment
 *   - padding は呼び出し側で指定 (`act-` は 3 桁: `act-001`、`step-` は 2 桁: `step-01`)
 *
 * 階層命名 (`step-01-a-01` 等) は本 helper では扱わない (設計者が手動で組み直す)。
 */
export function nextLocalId(existingIds: Set<string>, prefix: string, padWidth: number): string {
  // 既存 ID から `<prefix>-<digits>` 形式を抽出して最大値を求める
  const escapedPrefix = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`^${escapedPrefix}-(\\d+)$`);
  let maxN = 0;
  for (const id of existingIds) {
    const m = id.match(re);
    if (m) {
      const n = parseInt(m[1], 10);
      if (Number.isFinite(n) && n > maxN) maxN = n;
    }
  }
  // maxN + 1 から開始、衝突したら +1 ずつ (intra-entity 階層命名と被るケースを想定)
  let candidateN = maxN + 1;
  // 最大試行回数は existingIds.size + 1 (理論上の上限)
  for (let attempt = 0; attempt <= existingIds.size; attempt++) {
    const candidate = `${prefix}-${String(candidateN).padStart(padWidth, "0")}`;
    if (!existingIds.has(candidate)) return candidate;
    candidateN++;
  }
  // 万一全て衝突する場合は padding を伸ばす (実運用では到達しないが安全側に)
  return `${prefix}-${String(candidateN).padStart(padWidth + 1, "0")}`;
}

/** ProcessFlow doc 内の全 action / step / response / branch / note / outcome の id を 1 つの Set に集める。 */
export function collectAllLocalIds(doc: ProcessFlowDoc): Set<string> {
  const ids = new Set<string>();
  const collectNotes = (notes: unknown): void => {
    if (!Array.isArray(notes)) return;
    for (const nRaw of notes) {
      if (!isRecord(nRaw)) continue;
      if (typeof nRaw.id === "string") ids.add(nRaw.id);
    }
  };
  const collectOutcomeSideEffects = (outcomes: unknown, collectFromSteps: (steps: unknown[]) => void): void => {
    if (!outcomes || typeof outcomes !== "object") return;
    for (const oc of Object.values(outcomes as Record<string, Record<string, unknown>>)) {
      if (oc && typeof oc === "object") {
        const sideEffects = (oc as { sideEffects?: unknown }).sideEffects;
        if (Array.isArray(sideEffects)) collectFromSteps(sideEffects);
      }
    }
  };
  const collectFromSteps = (steps: unknown[]): void => {
    if (!Array.isArray(steps)) return;
    for (const sRaw of steps) {
      if (!isRecord(sRaw)) continue;
      const s = sRaw as Record<string, unknown>;
      if (typeof s.id === "string") ids.add(s.id);
      collectNotes(s.notes);
      const branches = s.branches as Array<Record<string, unknown>> | undefined;
      if (Array.isArray(branches)) {
        for (const br of branches) {
          if (!isRecord(br)) continue;
          if (typeof br.id === "string") ids.add(br.id);
          const subSteps = br.steps as unknown[] | undefined;
          if (Array.isArray(subSteps)) collectFromSteps(subSteps);
        }
      }
      const elseBranch = s.elseBranch as Record<string, unknown> | undefined;
      if (isRecord(elseBranch)) {
        if (typeof elseBranch.id === "string") ids.add(elseBranch.id);
        const elseSteps = elseBranch.steps as unknown[] | undefined;
        if (Array.isArray(elseSteps)) collectFromSteps(elseSteps);
      }
      const innerSteps = s.steps as unknown[] | undefined;
      if (Array.isArray(innerSteps)) collectFromSteps(innerSteps);
      const subSteps = s.subSteps as unknown[] | undefined;
      if (Array.isArray(subSteps)) collectFromSteps(subSteps);
      const onCommit = s.onCommit as unknown[] | undefined;
      if (Array.isArray(onCommit)) collectFromSteps(onCommit);
      const onRollback = s.onRollback as unknown[] | undefined;
      if (Array.isArray(onRollback)) collectFromSteps(onRollback);
      const onApproved = s.onApproved as unknown[] | undefined;
      if (Array.isArray(onApproved)) collectFromSteps(onApproved);
      const onRejected = s.onRejected as unknown[] | undefined;
      if (Array.isArray(onRejected)) collectFromSteps(onRejected);
      const onTimeout = s.onTimeout as unknown[] | undefined;
      if (Array.isArray(onTimeout)) collectFromSteps(onTimeout);
      // 検証の工程の inlineBranch.ok / ng の中の工程
      const inline = s.inlineBranch as Record<string, unknown> | undefined;
      if (isRecord(inline)) {
        if (Array.isArray(inline.ok)) collectFromSteps(inline.ok);
        if (Array.isArray(inline.ng)) collectFromSteps(inline.ng);
      }
      collectOutcomeSideEffects(s.outcomes, collectFromSteps);
      const errorHandling = s.errorHandling as Record<string, unknown> | undefined;
      if (isRecord(errorHandling)) collectOutcomeSideEffects(errorHandling.outcomes, collectFromSteps);
    }
  };
  const actions = Array.isArray(doc.actions) ? doc.actions : [];
  for (const aRaw of actions) {
    if (!isRecord(aRaw)) continue;
    const a = aRaw as Record<string, unknown>;
    if (typeof a.id === "string") ids.add(a.id);
    collectNotes(a.notes);
    const responses = Array.isArray(a.responses) ? a.responses : [];
    for (const rRaw of responses) {
      if (!isRecord(rRaw)) continue;
      const r = rRaw as Record<string, unknown>;
      if (typeof r.id === "string") ids.add(r.id);
    }
    const aSteps = a.steps as unknown[] | undefined;
    collectFromSteps(Array.isArray(aSteps) ? aSteps : []);
  }
  const authoring = (doc as unknown as Record<string, unknown>).authoring as Record<string, unknown> | undefined;
  if (isRecord(authoring)) collectNotes(authoring.notes);
  return ids;
}

/**
 * ProcessFlow の EntityId (kebab-case) を暫定採番する (#1294 I-2 / RFC #1284)。
 * I-5 で UI 創成ダイアログから人間入力 + AI 提案に置き換える (本暫定形式は I-5 まで)。
 *
 * 形式: `flow-<8桁短縮>` (entity type 内 unique を担保するため `crypto.randomUUID().slice(0, 8)` を suffix)
 */
function newProcessFlowEntityId(): string {
  return `flow-${crypto.randomUUID().slice(0, 8)}`;
}

/**
 * v3 ProcessFlow entity の初期構造を生成する (#1141 F-4 / #1294 I-2)。
 * schemas/v3/process-flow.v3.schema.json 規範:
 *   - root: { $schema, meta, context?, actions, authoring? }
 *   - meta: { id (EntityId), uuid (UUID v4), name, description?, flowType, maturity?, createdAt, updatedAt, screenId?, ... }
 *     - #1263 Phase X1: meta.kind → meta.flowType に rename
 *     - #1294 I-2 / RFC #1284: id を kebab-case (EntityId) に変更、uuid を別 field として併記
 *   - actions: ActionDefinition[] (0 件許容)
 */
function buildV3ProcessFlow(opts: {
  id: string;
  uuid: string;
  name: string;
  flowType: string;
  screenId?: string;
  description?: string;
  now: string;
}): Record<string, unknown> {
  const { id, uuid, name, flowType, screenId, description, now } = opts;
  const meta: Record<string, unknown> = {
    id,
    uuid,
    name,
    flowType,
    maturity: "draft",
    createdAt: now,
    updatedAt: now,
  };
  if (description && description.length > 0) meta.description = description;
  if (screenId) meta.screenId = screenId;
  // $schema は v3 規範 path への相対参照 (sample data と同形式)。
  // backend は actual file path を解決して書くため、ここでは sample と同様に
  // process-flows/<id>.json から見た schema 相対パスを記述する。
  return {
    $schema: "../../../../schemas/v3/process-flow.v3.schema.json",
    meta,
    context: {},
    actions: [],
    authoring: {},
  };
}

/** 安全な isRecord 判定 */
function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * 処理フローの名前・種類・アクションの数などを、harmony.json の一覧 (entities.processFlows[]) に写す。
 * 処理フロー全体の置き換えと、アクション・meta の部分更新 (#1603) で使う
 */
export async function syncProcessFlowEntry(id: string, pfDef: Record<string, unknown>, root: string, now = new Date().toISOString()): Promise<void> {
  const pfMeta = isRecord(pfDef.meta) ? pfDef.meta : {};
  await withProjectLock(root, async () => {
    const pfProject = (await readProject(root) ?? {}) as Record<string, unknown>;
    const actions = Array.isArray(pfDef.actions) ? pfDef.actions : [];
    const name = (pfMeta.name as string | undefined) ?? (pfDef.name as string | undefined) ?? "(no-name)";
    // #1263 Phase X1: meta.flowType (旧 meta.kind) / legacy: type
    const flowType = (pfMeta.flowType as string | undefined) ?? (pfDef.type as string | undefined) ?? "other";
    const screenId = (pfMeta.screenId as string | undefined) ?? (pfDef.screenId as string | undefined);
    const maturity = (pfMeta.maturity as string | undefined) ?? (pfDef.maturity as string | undefined);
    upsertProcessFlowEntry(pfProject, { id, name, flowType, screenId, actionCount: actions.length, updatedAt: now, maturity });
    const projMeta = isRecord(pfProject.meta) ? pfProject.meta : {};
    projMeta.updatedAt = now;
    pfProject.meta = projMeta;
    await writeProject(pfProject, root);
  });
}

/**
 * harmony.json の entities.processFlows[] 一覧を upsert する (#1141 F-4)。
 * schemas/v3/harmony.v3.schema.json#ProcessFlowEntry に従う:
 *   - 必須: id (EntityId、kebab-case、RFC #1284 / #1332)、no (1..N)、name、updatedAt
 *   - 任意: flowType、screenId (EntityId)、actionCount、notesCount、maturity
 *   - #1263 Phase X1: kind → flowType に rename
 *
 * `no` は重複しない最大値 + 1 を採番する (sample harmony.json の運用に倣う)。
 */
function upsertProcessFlowEntry(
  project: Record<string, unknown>,
  entry: { id: string; name: string; flowType: string; screenId?: string; actionCount: number; updatedAt: string; maturity?: string },
): void {
  const entities = isRecord(project.entities) ? project.entities : {};
  const list = Array.isArray(entities.processFlows) ? entities.processFlows as Array<Record<string, unknown>> : [];
  const idx = list.findIndex((m) => isRecord(m) && m.id === entry.id);
  if (idx >= 0) {
    // 既存 entry: name/flowType/screenId/actionCount/updatedAt/maturity を更新、no は維持
    const prev = list[idx];
    list[idx] = {
      ...prev,
      name: entry.name,
      flowType: entry.flowType,
      ...(entry.screenId !== undefined ? { screenId: entry.screenId } : {}),
      actionCount: entry.actionCount,
      updatedAt: entry.updatedAt,
      ...(entry.maturity ? { maturity: entry.maturity } : {}),
    };
  } else {
    const maxNo = list.reduce((m, e) => {
      const n = isRecord(e) && typeof e.no === "number" ? e.no : 0;
      return Math.max(m, n);
    }, 0);
    const next: Record<string, unknown> = {
      id: entry.id,
      no: maxNo + 1,
      name: entry.name,
      flowType: entry.flowType,
      actionCount: entry.actionCount,
      updatedAt: entry.updatedAt,
    };
    if (entry.screenId) next.screenId = entry.screenId;
    if (entry.maturity) next.maturity = entry.maturity;
    list.push(next);
  }
  entities.processFlows = list;
  project.entities = entities;
}

/** harmony.json から processFlow entry を削除 (id 一致行を抜く) */
function removeProcessFlowEntry(project: Record<string, unknown>, id: string): void {
  const entities = isRecord(project.entities) ? project.entities : {};
  const list = Array.isArray(entities.processFlows) ? entities.processFlows as Array<Record<string, unknown>> : [];
  entities.processFlows = list.filter((m) => !(isRecord(m) && m.id === id));
  project.entities = entities;
}

function normalizeResponseTypesFile(raw: unknown): ResponseTypesFile {
  const file = raw && typeof raw === "object" ? raw as Partial<ResponseTypesFile> : {};
  const namespace = typeof file.namespace === "string" ? file.namespace : "";
  const responseTypes = file.responseTypes && typeof file.responseTypes === "object" && !Array.isArray(file.responseTypes)
    ? file.responseTypes as Record<string, ResponseTypeEntry>
    : {};
  return { namespace, responseTypes };
}

function namespacedKey(namespace: string | undefined, key: string): string {
  return namespace ? `${namespace}:${key}` : key;
}

async function readResponseTypesFile(root: string): Promise<ResponseTypesFile> {
  const bundle = await readExtensionsBundle(root);
  return normalizeResponseTypesFile(bundle.responseTypes);
}

async function writeResponseTypesFile(file: ResponseTypesFile, root: string): Promise<void> {
  await writeExtensionsFile("responseTypes", file, root, {
    // S-009: wsId=root はメッセージボディに含まれない (wsBridge が routing に使うのみ)。
    // broadcast JSON = { type, event, data } のみ。path はクライアントに漏洩しない。
    onAfterWrite: () => wsBridge.broadcast({ wsId: root, event: "extensionsChanged", data: { type: "responseTypes" } }),
  });
}

async function handleAddResponseTypeExtension(params: {
  namespace?: unknown;
  key?: unknown;
  schema?: unknown;
  description?: unknown;
}, root: string): Promise<{ content: Array<{ type: "text"; text: string }> }> {
  if (typeof params.key !== "string" || typeof params.schema !== "object" || params.schema === null || Array.isArray(params.schema)) {
    throw new McpError(ErrorCode.InvalidParams, "key, schema は必須です");
  }
  const namespace = typeof params.namespace === "string" ? params.namespace : "";
  const key = namespacedKey(namespace, params.key);
  const file = await readResponseTypesFile(root);
  file.responseTypes[key] = {
    schema: params.schema as Record<string, unknown>,
    ...(typeof params.description === "string" ? { description: params.description } : {}),
  };
  try {
    await writeResponseTypesFile(file, root);
  } catch (e) {
    throw new McpError(ErrorCode.InvalidParams, e instanceof Error ? e.message : String(e));
  }
  return { content: [{ type: "text", text: `responseTypes.${key} を追加/更新しました。` }] };
}

/**
 * 工程の書き込みを、画面で編集中の処理フローだけ、ブラウザの編集中の中身に当てる (保存で確定)。
 * 見ているだけ (編集を始めていない) の画面に当てると、保存の道が無く、読み直すと消える (#1797 A6)。
 * そのときは null を返し、呼ぶ側が原本のファイルへ書いて、画面に知らせる (processFlowChanged。変更の無い画面は読み直す)
 */
async function applyInBrowserIfEditing(root: string, processFlowId: string, command: { id: unknown; type: string; params: unknown }): Promise<unknown | null> {
  const editing = hasEditingParticipant(root, { file: "", label: "", session: { resourceType: "process-flow", resourceId: processFlowId } });
  if (!editing) return null;
  return wsBridge.tryCommand("applyProcessFlowMutation", command);
}

export const handleProcessFlowTool: ToolHandler = async (name, args, root, sessionId) => {
  const a = args ?? {};

  switch (name) {
    case "designer__list_process_flows": {
      // #1141 F-4 / #1263 Phase X1: v3 entity は meta.{name,flowType} に格納される。レガシー (flat) も移行猶予で表示。
      const pfList = await listProcessFlowFiles(root) as Array<Record<string, unknown>>;
      if (pfList.length === 0) {
        return { content: [{ type: "text", text: "処理フロー定義はまだありません。" }] };
      }
      const lines = pfList.map((pf) => {
        const meta = isRecord(pf.meta) ? pf.meta : {};
        const id = (meta.id as string | undefined) ?? (pf.id as string | undefined) ?? "(no-id)";
        const name = (meta.name as string | undefined) ?? (pf.name as string | undefined) ?? "(no-name)";
        // v3: meta.flowType (#1263 Phase X1) / legacy: type
        const flowType = (meta.flowType as string | undefined) ?? (pf.type as string | undefined) ?? "(no-flowType)";
        const actions = Array.isArray(pf.actions) ? pf.actions : [];
        return `- ${id}  ${name}（${flowType}）アクション:${actions.length}件`;
      });
      return { content: [{ type: "text", text: `処理フロー一覧 (${pfList.length}件):\n${lines.join("\n")}` }] };
    }

    case "designer__get_process_flow": {
      if (typeof a.processFlowId !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "processFlowId は必須です");
      }
      // S-002 + #1294 I-2: ID validation (RFC #1284 移行期間 compat = EntityId | UUID v4)
      assertEntityIdMcp(a.processFlowId, "processFlowId");
      // 版は、原本のファイルの版 (画面で開いている中身を返したときも、書くときに確かめるのはファイル)。版は中身より先に読む (間にほかの書き込みが入っても、版が古い側になり、書くときに安全に断られる。#1797)
      const pfVersion = await readFileVersion((await locateEntityFile(root, "process-flow", a.processFlowId)).absPath);
      // browser-first: ProcessFlowEditor が開いていれば live 状態を取得
      const liveData = await wsBridge.tryCommand("getProcessFlow", { id: a.processFlowId });
      const pfData = liveData ?? await readProcessFlow(a.processFlowId, root);
      if (!pfData) {
        throw new McpError(ErrorCode.InvalidParams, `処理フロー ${a.processFlowId} が見つかりません`);
      }
      const source = liveData ? "browser live (unsaved 変更を含む)" : "file";
      const enriched = { _version: pfVersion, _mcpSource: source, ...(pfData as Record<string, unknown>) };
      return { content: [{ type: "text", text: JSON.stringify(enriched, null, 2) }] };
    }

    case "designer__add_process_flow": {
      // #1141 F-4 / #1263 Phase X1: v3 構造で書き出す。flowType は ProcessFlowKind (旧 type → kind → flowType) に rename (#8 discriminator)。
      if (typeof a.name !== "string" || typeof a.flowType !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "name, flowType は必須です");
      }
      // #1332 Codex 9 巡目 M2: screenId は top-level Screen EntityId (schema: process-flow.v3 meta.screenId)。
      // 省略 = undefined はそのまま許容、文字列が渡れば EntityId 検証する。
      if (a.screenId !== undefined && a.screenId !== null) {
        assertEntityIdMcp(a.screenId, "screenId");
      }
      // 任意の id (#1804)。渡されなければ仮の ID。重なりは下の鍵の中で確かめる
      const wantedPfId = requestedId(a);
      // #1294 I-2 / RFC #1284: id は kebab-case EntityId、uuid は別途 UUID v4 で採番
      const pfId = wantedPfId ?? newProcessFlowEntityId();
      const pfUuid = crypto.randomUUID();
      const pfNow = new Date().toISOString();
      const pfDef = buildV3ProcessFlow({
        id: pfId,
        uuid: pfUuid,
        name: a.name,
        flowType: a.flowType,
        screenId: typeof a.screenId === "string" ? a.screenId : undefined,
        description: typeof a.description === "string" ? a.description : undefined,
        now: pfNow,
      });
      // harmony.json entities.processFlows[] の upsert (#1141 F-4)
      const pfName: string = a.name;
      const pfFlowType: string = a.flowType;
      // harmony.json の鍵の中で、重なりを確かめてから、ファイルと登録を書く (同じ ID の同時の 2 件を防ぐ。#1804)
      await withProjectLock(root, async () => {
        if (wantedPfId) await assertEntityIdFree(root, "processFlow", wantedPfId);
        await writeProcessFlow(pfId, pfDef, root);
        const pfProject = (await readProject(root) ?? {}) as Record<string, unknown>;
        upsertProcessFlowEntry(pfProject, {
          id: pfId,
          name: pfName,
          flowType: pfFlowType,
          screenId: typeof a.screenId === "string" ? a.screenId : undefined,
          actionCount: 0,
          updatedAt: pfNow,
          maturity: "draft",
        });
        // meta.updatedAt も更新 (v3 root は meta 配下)
        const projMeta = isRecord(pfProject.meta) ? pfProject.meta : {};
        projMeta.updatedAt = pfNow;
        pfProject.meta = projMeta;
        await writeProject(pfProject, root);
      });
      const pfVersionNow = await readFileVersion((await locateEntityFile(root, "process-flow", pfId)).absPath);
      return createdResult(`処理フロー「${a.name}」(${a.flowType}) を追加しました（ID: ${pfId}）`, "processFlow", pfId, !wantedPfId, { version: pfVersionNow, readWith: "designer__get_process_flow" });
    }

    case "designer__update_process_flow": {
      if (typeof a.processFlowId !== "string" || !a.definition) {
        throw new McpError(ErrorCode.InvalidParams, "processFlowId, definition は必須です");
      }
      // S-002 + #1294 I-2: ID validation (RFC #1284 移行期間 compat = EntityId | UUID v4)
      assertEntityIdMcp(a.processFlowId, "processFlowId");
      const pfDef = stripReadMeta(a.definition as Record<string, unknown>);
      // #1294 I-2 review Should-fix #2: meta.id と URL/path 上の processFlowId の整合性 check
      // rename は I-6 スコープのため、本 PR では「不一致 = エラー」で sealed する。
      const pfMetaIn = isRecord(pfDef.meta) ? pfDef.meta : null;
      const metaId = pfMetaIn && typeof pfMetaIn.id === "string" ? pfMetaIn.id : null;
      if (metaId !== null && metaId !== a.processFlowId) {
        throw new McpError(
          ErrorCode.InvalidParams,
          `processFlowId (${a.processFlowId}) と definition.meta.id (${metaId}) が不一致です。` +
            `rename は本 ISSUE スコープ外 (I-6) のため、両者が一致する状態で update を送ってください。`,
        );
      }
      const pfId: string = a.processFlowId;
      const pfNow = new Date().toISOString();
      const out = await guardReplace("designer__update_process_flow", root, {
        file: (await locateEntityFile(root, "process-flow", pfId)).absPath, label: `処理フロー ${pfId}`,
        session: { resourceType: "process-flow", resourceId: pfId }, readArgs: { processFlowId: pfId },
      }, a, async (prev) => {
        // v3: meta.updatedAt を更新 (legacy 互換のため root.updatedAt も touch)
        const pfMeta = pfMetaIn ?? {};
        pfDef.meta = pfMeta;
        // 作成日時と uuid (meta の中) は、渡されなくても元のものを引き継ぐ (#1797)
        inheritIdentity(prev, pfDef, "meta");
        pfMeta.updatedAt = pfNow;
        await writeProcessFlow(pfId, pfDef, root);
        return writeIssues(prev, pfDef, (d) => validateEntitySchema("processFlow", d), (d) => ({ "工程 (アクションをまたぐ)": isRecord(d) ? allStepIdsOf(d as unknown as ProcessFlowDoc) : [] }));
      });
      if (isRefusal(out)) return out;
      await syncProcessFlowEntry(pfId, pfDef, root, pfNow);
      wsBridge.broadcast({ wsId: root, event: "processFlowChanged", data: { processFlowId: pfId } });
      return textDone(`処理フロー ${pfId} を${out.replaced ? "更新" : "作成"}しました。`, out.fields, out.result);
    }

    case "designer__delete_process_flow": {
      if (typeof a.processFlowId !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "processFlowId は必須です");
      }
      // S-002 + #1294 I-2: ID validation (RFC #1284 移行期間 compat = EntityId | UUID v4)
      assertEntityIdMcp(a.processFlowId, "processFlowId");
      await deleteProcessFlowFile(a.processFlowId, root);
      const delId: string = a.processFlowId;
      await withProjectLock(root, async () => {
        const pfProject = (await readProject(root) ?? {}) as Record<string, unknown>;
        removeProcessFlowEntry(pfProject, delId);
        const projMeta = isRecord(pfProject.meta) ? pfProject.meta : {};
        projMeta.updatedAt = new Date().toISOString();
        pfProject.meta = projMeta;
        await writeProject(pfProject, root);
      });
      return { content: [{ type: "text", text: `処理フロー ${a.processFlowId} を削除しました。` }] };
    }

    case "designer__add_action": {
      if (typeof a.processFlowId !== "string" || typeof a.name !== "string" || typeof a.trigger !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "processFlowId, name, trigger は必須です");
      }
      // S-002 + #1294 I-2: ID validation (RFC #1284 移行期間 compat = EntityId | UUID v4)
      assertEntityIdMcp(a.processFlowId, "processFlowId");
      const pf = await readProcessFlow(a.processFlowId, root) as Record<string, unknown> | null;
      if (!pf) throw new McpError(ErrorCode.InvalidParams, `処理フロー ${a.processFlowId} が見つかりません`);
      const actions = Array.isArray(pf.actions) ? pf.actions as Array<Record<string, unknown>> : [];
      // #1332 Codex 9 巡目 M3: action.id は schema (Action.id: LocalId) 規範に従い
      // kebab-case LocalId で採番する (旧 UUID v4 は schema/sample 違反だった)。
      // 例: `act-001`, `act-002`, ... — 3 桁 padding は examples/retail/harmony/process-flows/* に合わせる。
      const existingIds = collectAllLocalIds(pf as unknown as ProcessFlowDoc);
      const actionId = nextLocalId(existingIds, "act", 3);
      // v3 ActionDefinition の最小形 (description 必須 + maturity 推奨)
      actions.push({
        id: actionId,
        name: a.name,
        description: typeof a.description === "string" ? a.description : "",
        trigger: a.trigger,
        maturity: "draft",
        steps: [],
      });
      pf.actions = actions;
      // v3: meta.updatedAt を更新
      const pfMeta = isRecord(pf.meta) ? pf.meta : {};
      pfMeta.updatedAt = new Date().toISOString();
      pf.meta = pfMeta;
      await writeProcessFlow(a.processFlowId, pf, root);
      return { content: [{ type: "text", text: `アクション「${a.name}」を追加しました（ID: ${actionId}）` }] };
    }

    case "designer__add_step": {
      // #1141 F-4: kind discriminator (旧 type) に統一
      if (typeof a.processFlowId !== "string" || typeof a.actionId !== "string" || typeof a.kind !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "processFlowId, actionId, kind は必須です");
      }
      // S-002 + #1299 I-7 + #1332 Codex 9 巡目 M3:
      // - processFlowId は top-level Screen EntityId (kebab-case)
      // - actionId は intra-entity LocalId (schema: Action.id: LocalId)。
      //   8 巡目までは assertUuid を要求していたが、schema/sample が kebab-case (例: `act-001`)
      //   であることから assertLocalIdMcp に修正した (tool description との整合)。
      assertEntityIdMcp(a.processFlowId, "processFlowId");
      assertLocalIdMcp(a.actionId, "actionId");
      // browser-first: ProcessFlowEditor が開いていれば in-memory に適用
      // browser 側 mutation handler (applyProcessFlowMutation) は #1149 で v3 化済 (kind を直接受容)。
      const addApplied = await applyInBrowserIfEditing(root, a.processFlowId as string, {
        id: a.processFlowId, type: "designer__add_step", params: a,
      });
      if (addApplied) {
        return { content: [{ type: "text", text: `ステップ（${a.kind}）をブラウザで追加しました（保存で確定）` }] };
      }
      // fallback: ファイル書き
      const pf = await readProcessFlow(a.processFlowId, root) as ProcessFlowDoc | null;
      if (!pf) throw new McpError(ErrorCode.InvalidParams, `処理フロー ${a.processFlowId} が見つかりません`);
      // #1332 Codex 9 巡目 M3: step.id は schema (Step.id: LocalId) 規範に従い
      // kebab-case LocalId で採番する (旧 UUID v4 は schema/sample 違反だった)。
      // 例: `step-01`, `step-02`, ... — 2 桁 padding は examples/retail/harmony/process-flows/* に合わせる。
      const existingIds = collectAllLocalIds(pf);
      const stepId = nextLocalId(existingIds, "step", 2);
      const detail = (a.detail ?? {}) as Record<string, unknown>;
      // v3: discriminator は `kind`。description は schema 上 required の variant が多いので必ず提供。
      const step = {
        id: stepId,
        kind: a.kind as string,
        description: typeof a.description === "string" ? a.description : "",
        ...detail,
      };
      if (a.parentStepId !== undefined) assertLocalIdMcp(a.parentStepId, "parentStepId");
      editInsertStepAt(pf, a.actionId as string, step, typeof a.position === "number" ? a.position : undefined, typeof a.parentStepId === "string" ? a.parentStepId : undefined);
      await saveAndBroadcast(a.processFlowId, pf, root);
      return { content: [{ type: "text", text: `ステップ（${a.kind}）を追加しました（ID: ${stepId}）` }] };
    }

    case "designer__update_step": {
      if (typeof a.processFlowId !== "string" || typeof a.stepId !== "string" || typeof a.patch !== "object" || a.patch === null) {
        throw new McpError(ErrorCode.InvalidParams, "processFlowId, stepId, patch は必須です");
      }
      // S-002 + #1294 I-2: ID validation (processFlowId は EntityId|UUID、stepId は LocalId なので維持)
      assertEntityIdMcp(a.processFlowId, "processFlowId");
      assertLocalIdMcp(a.stepId, "stepId"); // #1332 Codex 9 巡目 M3: stepId は schema (Step.id: LocalId) 規範
      const stepActionId = await resolveStepActionId(a, root);
      const updApplied = await applyInBrowserIfEditing(root, a.processFlowId as string, {
        id: a.processFlowId, type: "designer__update_step", params: a,
      });
      if (updApplied) {
        return { content: [{ type: "text", text: `ステップ ${a.stepId} をブラウザで更新しました（保存で確定）` }] };
      }
      // fallback
      const updPf = await readProcessFlow(a.processFlowId, root) as ProcessFlowDoc | null;
      if (!updPf) throw new McpError(ErrorCode.InvalidParams, `処理フロー ${a.processFlowId} が見つかりません`);
      try {
        editUpdateStep(updPf, a.stepId, a.patch as Record<string, unknown>, stepActionId);
      } catch (e) {
        throw new McpError(ErrorCode.InvalidParams, (e as Error).message);
      }
      await saveAndBroadcast(a.processFlowId, updPf, root);
      return { content: [{ type: "text", text: `ステップ ${a.stepId} を更新しました。` }] };
    }

    case "designer__remove_step": {
      if (typeof a.processFlowId !== "string" || typeof a.stepId !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "processFlowId, stepId は必須です");
      }
      // S-002 + #1294 I-2: ID validation (processFlowId は EntityId|UUID、stepId は LocalId なので維持)
      assertEntityIdMcp(a.processFlowId, "processFlowId");
      assertLocalIdMcp(a.stepId, "stepId"); // #1332 Codex 9 巡目 M3: stepId は schema (Step.id: LocalId) 規範
      const stepActionId = await resolveStepActionId(a, root);
      const rmApplied = await applyInBrowserIfEditing(root, a.processFlowId as string, {
        id: a.processFlowId, type: "designer__remove_step", params: a,
      });
      if (rmApplied) {
        return { content: [{ type: "text", text: `ステップ ${a.stepId} をブラウザで削除しました（保存で確定）` }] };
      }
      // fallback
      const rmPf = await readProcessFlow(a.processFlowId, root) as ProcessFlowDoc | null;
      if (!rmPf) throw new McpError(ErrorCode.InvalidParams, `処理フロー ${a.processFlowId} が見つかりません`);
      try {
        editRemoveStep(rmPf, a.stepId, stepActionId);
      } catch (e) {
        throw new McpError(ErrorCode.InvalidParams, (e as Error).message);
      }
      await saveAndBroadcast(a.processFlowId, rmPf, root);
      return { content: [{ type: "text", text: `ステップ ${a.stepId} を削除しました。` }] };
    }

    case "designer__move_step": {
      if (typeof a.processFlowId !== "string" || typeof a.stepId !== "string" || typeof a.newIndex !== "number") {
        throw new McpError(ErrorCode.InvalidParams, "processFlowId, stepId, newIndex は必須です");
      }
      // S-002 + #1294 I-2: ID validation (processFlowId は EntityId|UUID、stepId は LocalId なので維持)
      assertEntityIdMcp(a.processFlowId, "processFlowId");
      assertLocalIdMcp(a.stepId, "stepId"); // #1332 Codex 9 巡目 M3: stepId は schema (Step.id: LocalId) 規範
      const stepActionId = await resolveStepActionId(a, root);
      const mvApplied = await applyInBrowserIfEditing(root, a.processFlowId as string, {
        id: a.processFlowId, type: "designer__move_step", params: a,
      });
      if (mvApplied) {
        return { content: [{ type: "text", text: `ステップ ${a.stepId} をブラウザで位置 ${a.newIndex} に移動しました（保存で確定）` }] };
      }
      // fallback
      const mvPf = await readProcessFlow(a.processFlowId, root) as ProcessFlowDoc | null;
      if (!mvPf) throw new McpError(ErrorCode.InvalidParams, `処理フロー ${a.processFlowId} が見つかりません`);
      try {
        editMoveStep(mvPf, a.stepId, a.newIndex, stepActionId);
      } catch (e) {
        throw new McpError(ErrorCode.InvalidParams, (e as Error).message);
      }
      await saveAndBroadcast(a.processFlowId, mvPf, root);
      return { content: [{ type: "text", text: `ステップ ${a.stepId} を位置 ${a.newIndex} に移動しました。` }] };
    }

    case "designer__nest_step": {
      if (typeof a.processFlowId !== "string" || typeof a.stepId !== "string" || (a.direction !== "indent" && a.direction !== "outdent")) {
        throw new McpError(ErrorCode.InvalidParams, "processFlowId, stepId, direction (indent / outdent) は必須です");
      }
      assertEntityIdMcp(a.processFlowId, "processFlowId");
      assertLocalIdMcp(a.stepId, "stepId");
      const stepActionId = await resolveStepActionId(a, root);
      const nestApplied = await applyInBrowserIfEditing(root, a.processFlowId as string, {
        id: a.processFlowId, type: "designer__nest_step", params: a,
      });
      const label = a.direction === "indent" ? "インデント (直前の工程の配下へ)" : "アウトデント (親の次の位置へ)";
      if (nestApplied) {
        return { content: [{ type: "text", text: `ステップ ${a.stepId} を${label}ブラウザで動かしました（保存で確定）` }] };
      }
      const nestPf = await readProcessFlow(a.processFlowId, root) as ProcessFlowDoc | null;
      if (!nestPf) throw new McpError(ErrorCode.InvalidParams, `処理フロー ${a.processFlowId} が見つかりません`);
      try {
        editNestStep(nestPf, a.stepId, a.direction, stepActionId);
      } catch (e) {
        throw new McpError(ErrorCode.InvalidParams, (e as Error).message);
      }
      await saveAndBroadcast(a.processFlowId, nestPf, root);
      return { content: [{ type: "text", text: `ステップ ${a.stepId} を${label}動かしました。` }] };
    }

    case "designer__set_maturity": {
      if (typeof a.processFlowId !== "string" || typeof a.target !== "string" || typeof a.maturity !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "processFlowId, target, maturity は必須です");
      }
      // S-002 + #1294 I-2: ID validation (RFC #1284 移行期間 compat = EntityId | UUID v4)
      assertEntityIdMcp(a.processFlowId, "processFlowId");
      const pf = await readProcessFlow(a.processFlowId, root) as ProcessFlowDoc | null;
      if (!pf) throw new McpError(ErrorCode.InvalidParams, `処理フロー ${a.processFlowId} が見つかりません`);
      try {
        editSetMaturity(pf, a.target as "group" | "action" | "step", a.targetId as string | undefined, a.maturity as "draft" | "provisional" | "committed");
      } catch (e) {
        throw new McpError(ErrorCode.InvalidParams, (e as Error).message);
      }
      await saveAndBroadcast(a.processFlowId, pf, root);
      return { content: [{ type: "text", text: `maturity を ${a.maturity} に更新しました。` }] };
    }

    case "designer__add_step_note": {
      // #1187 提案 C: tool param 名を common.v3 Note.kind に合わせて `kind` に統一 (旧 `type` を廃止)
      if (typeof a.processFlowId !== "string" || typeof a.stepId !== "string" || typeof a.kind !== "string" || typeof a.body !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "processFlowId, stepId, kind, body は必須です");
      }
      // S-002 + #1294 I-2: ID validation (processFlowId は EntityId|UUID、stepId は LocalId なので維持)
      assertEntityIdMcp(a.processFlowId, "processFlowId");
      assertLocalIdMcp(a.stepId, "stepId"); // #1332 Codex 9 巡目 M3: stepId は schema (Step.id: LocalId) 規範
      const pf = await readProcessFlow(a.processFlowId, root) as ProcessFlowDoc | null;
      if (!pf) throw new McpError(ErrorCode.InvalidParams, `処理フロー ${a.processFlowId} が見つかりません`);
      try {
        const res = editAddStepNote(pf, a.stepId, a.kind as string, a.body as string);
        await saveAndBroadcast(a.processFlowId, pf, root);
        return { content: [{ type: "text", text: `付箋を追加しました (ID: ${res.id})` }] };
      } catch (e) {
        throw new McpError(ErrorCode.InvalidParams, (e as Error).message);
      }
    }

    case "designer__list_response_type_extensions": {
      const file = await readResponseTypesFile(root);
      return { content: [{ type: "text", text: JSON.stringify(file.responseTypes, null, 2) }] };
    }

    case "designer__get_response_type_extension": {
      if (typeof a.key !== "string") throw new McpError(ErrorCode.InvalidParams, "key は必須です");
      const file = await readResponseTypesFile(root);
      const entry = file.responseTypes[a.key];
      if (!entry) throw new McpError(ErrorCode.InvalidParams, `responseTypes.${a.key} が見つかりません`);
      return { content: [{ type: "text", text: JSON.stringify(entry, null, 2) }] };
    }

    case "designer__add_response_type_extension":
      return await handleAddResponseTypeExtension(a, root);

    case "designer__update_response_type_extension": {
      if (typeof a.key !== "string") throw new McpError(ErrorCode.InvalidParams, "key は必須です");
      const file = await readResponseTypesFile(root);
      const current = file.responseTypes[a.key];
      if (!current) throw new McpError(ErrorCode.InvalidParams, `responseTypes.${a.key} が見つかりません`);
      file.responseTypes[a.key] = {
        ...current,
        ...(typeof a.schema === "object" && a.schema !== null && !Array.isArray(a.schema) ? { schema: a.schema as Record<string, unknown> } : {}),
        ...(typeof a.description === "string" ? { description: a.description } : {}),
      };
      try {
        await writeResponseTypesFile(file, root);
      } catch (e) {
        throw new McpError(ErrorCode.InvalidParams, e instanceof Error ? e.message : String(e));
      }
      return { content: [{ type: "text", text: `responseTypes.${a.key} を更新しました。` }] };
    }

    case "designer__delete_response_type_extension": {
      if (typeof a.key !== "string") throw new McpError(ErrorCode.InvalidParams, "key は必須です");
      const file = await readResponseTypesFile(root);
      delete file.responseTypes[a.key];
      try {
        await writeResponseTypesFile(file, root);
      } catch (e) {
        throw new McpError(ErrorCode.InvalidParams, e instanceof Error ? e.message : String(e));
      }
      return { content: [{ type: "text", text: `responseTypes.${a.key} を削除しました。` }] };
    }

    case "designer__list_extension_packages": {
      const bundle = await readExtensionsBundle(root);
      const packages = EXTENSION_PACKAGE_TYPES.map((type) => {
        const content = bundle[type];
        const body = content && typeof content === "object" ? (content as Record<string, unknown>)[type] : undefined;
        const count = Array.isArray(body) ? body.length : body && typeof body === "object" ? Object.keys(body).length : 0;
        const namespace = content && typeof content === "object" && typeof (content as { namespace?: unknown }).namespace === "string"
          ? (content as { namespace: string }).namespace
          : "";
        return { type, namespace, count, exists: content !== null };
      });
      return { content: [{ type: "text", text: JSON.stringify(packages, null, 2) }] };
    }

    case "designer__get_extension_package": {
      if (typeof a.packageName !== "string" || !EXTENSION_PACKAGE_TYPES.includes(a.packageName as ExtensionFileKind)) {
        throw new McpError(ErrorCode.InvalidParams, "packageName が不正です");
      }
      const bundle = await readExtensionsBundle(root);
      return { content: [{ type: "text", text: JSON.stringify(bundle[a.packageName as ExtensionFileKind], null, 2) }] };
    }

    case "designer__add_catalog_entry": {
      if (typeof a.catalog !== "string" || typeof a.key !== "string" || typeof a.value !== "object" || a.value === null || Array.isArray(a.value)) {
        throw new McpError(ErrorCode.InvalidParams, "catalog, key, value (オブジェクト) は必須です");
      }
      if (a.catalog === "typeCatalog") {
        console.warn("[deprecation] add_catalog_entry catalogName=typeCatalog is forwarded to add_response_type_extension");
        const value = a.value as Record<string, unknown>;
        return await handleAddResponseTypeExtension({
          namespace: "",
          key: a.key,
          schema: value.schema,
          description: value.description,
        }, root);
      }
      const target = resolveCatalogTarget(a);
      const value = a.value as Record<string, unknown>;
      const errors = await validateCatalogEntry(target.catalog, a.key, value);
      if (errors.length) {
        throw new McpError(ErrorCode.InvalidParams, `${target.catalog}.${a.key} の形がスキーマに合いません (書いていません): ${formatCatalogErrors(errors)}`);
      }
      if (target.scope === "project") {
        await updateExternalCatalogs(root, (doc) => { setCatalogEntry(doc, target.catalog, a.key as string, value); return true; });
        return { content: [{ type: "text", text: `プロジェクト共通のカタログ (catalogs/external.json) の ${target.catalog}.${a.key} を追加/更新しました。処理フローに同じキーがあれば、そちらが優先されます。` }] };
      }
      const pf = await readProcessFlow(target.processFlowId, root) as ProcessFlowDoc | null;
      if (!pf) throw new McpError(ErrorCode.InvalidParams, `処理フロー ${target.processFlowId} が見つかりません`);
      editAddCatalogEntry(pf, target.catalog, a.key, value);
      await saveAndBroadcast(target.processFlowId, pf, root);
      return { content: [{ type: "text", text: `context.catalogs.${target.catalog}.${a.key} を追加/更新しました。` }] };
    }

    case "designer__remove_catalog_entry": {
      if (typeof a.catalog !== "string" || typeof a.key !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "catalog, key は必須です");
      }
      if (a.catalog === "typeCatalog") {
        console.warn("[deprecation] remove_catalog_entry catalogName=typeCatalog is forwarded to delete_response_type_extension");
        const file = await readResponseTypesFile(root);
        delete file.responseTypes[a.key];
        try {
          await writeResponseTypesFile(file, root);
        } catch (e) {
          throw new McpError(ErrorCode.InvalidParams, e instanceof Error ? e.message : String(e));
        }
        return { content: [{ type: "text", text: `responseTypes.${a.key} を削除しました。` }] };
      }
      const target = resolveCatalogTarget(a);
      if (target.scope === "project") {
        const removed = await updateExternalCatalogs(root, (doc) => deleteCatalogEntry(doc, target.catalog, a.key as string));
        if (!removed) throw new McpError(ErrorCode.InvalidParams, `プロジェクト共通のカタログに ${target.catalog}.${a.key} はありません`);
        return { content: [{ type: "text", text: `プロジェクト共通のカタログ (catalogs/external.json) の ${target.catalog}.${a.key} を削除しました。` }] };
      }
      const pf = await readProcessFlow(target.processFlowId, root) as ProcessFlowDoc | null;
      if (!pf) throw new McpError(ErrorCode.InvalidParams, `処理フロー ${target.processFlowId} が見つかりません`);
      if (!editRemoveCatalogEntry(pf, target.catalog, a.key)) {
        throw new McpError(ErrorCode.InvalidParams, `処理フロー ${target.processFlowId} の context.catalogs に ${target.catalog}.${a.key} はありません`);
      }
      await saveAndBroadcast(target.processFlowId, pf, root);
      return { content: [{ type: "text", text: `context.catalogs.${target.catalog}.${a.key} を削除しました。` }] };
    }

    case "designer__export_arazzo": {
      if (typeof a.processFlowId !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "processFlowId は必須です");
      }
      // #1332 Codex 9 巡目 M2: processFlowId は top-level EntityId (ProcessFlow)。
      assertEntityIdMcp(a.processFlowId, "processFlowId");
      const flow = await readProcessFlow(a.processFlowId, root) as Record<string, unknown> | null;
      if (!flow) throw new McpError(ErrorCode.InvalidParams, `処理フロー ${a.processFlowId} が見つかりません`);

      const fmt = (a.outputFormat as string | undefined) ?? "yaml";
      const arazzo = buildArazzoDoc(sanitizeProcessFlow(flow), await readExternalCatalogs(root)); // 書き出しは読み取りだけ。形の崩れた工程で落ちないよう、写しをそろえて渡す

      let text: string;
      if (fmt === "json") {
        text = JSON.stringify(arazzo, null, 2);
      } else {
        text = toYaml(arazzo).trimStart();
      }
      return { content: [{ type: "text", text }] };
    }

    case "designer__solution_pack": {
      // 処理フローの束を zip にする (#427・#1804 で直した)。書き先は作業先の .harmony-exports/ だけ (mcpExportDir.ts)
      const ids = a.processFlowIds as string[] | undefined;
      if (!Array.isArray(ids) || ids.length === 0) {
        throw new McpError(ErrorCode.InvalidParams, "processFlowIds は 1 件以上の配列が必要です");
      }
      if (typeof a.publisherPrefix !== "string" || typeof a.version !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "publisherPrefix, version は必須です");
      }
      // #1332 Codex 9 巡目 M2: processFlowIds[] の各要素は top-level EntityId (ProcessFlow)
      for (const id of ids) assertEntityIdMcp(id, "processFlowIds");
      const rawName = typeof a.fileName === "string" && a.fileName ? a.fileName
        : typeof a.outputPath === "string" && a.outputPath ? a.outputPath : `${a.publisherPrefix}-${a.version}`;
      if (/[\\/]/.test(rawName)) {
        throw new McpError(ErrorCode.InvalidParams, `書き先は作業先の ${EXPORT_DIR_NAME}/ だけになりました (#1804。設計のフォルダの中に zip を置かないため)。outputPath (または fileName) には、ファイル名だけ (例: ${path.basename(rawName) || "flows.zip"}) を渡してください。何も書いていません`);
      }
      const outPath = exportFileOf(root, rawName, ".zip", typeof a.fileName === "string" ? "fileName" : "outputPath");

      const zip = new AdmZip();
      const missing: string[] = [];
      const packed: string[] = [];
      for (const id of ids) {
        const doc = await readProcessFlow(id, root);
        if (!doc) { missing.push(id); continue; }
        zip.addFile(`process-flows/${id}.json`, Buffer.from(JSON.stringify(doc, null, 2), "utf8"));
        packed.push(id);
      }
      if (packed.length === 0) throw new McpError(ErrorCode.InvalidParams, `処理フローが 1 件も見つかりません: ${missing.join(", ")} (designer__list_process_flows で id を確かめてください)。何も書いていません`);
      const manifest = { publisher: a.publisherPrefix, version: a.version, processFlowIds: packed, createdAt: new Date().toISOString() };
      zip.addFile("manifest.json", Buffer.from(JSON.stringify(manifest, null, 2), "utf8"));
      await ensureExportDir(root);
      zip.writeZip(outPath);
      const rel = exportRelPath(root, outPath);
      // 小さい zip は、返りでも中身を渡す (ファイルを読める所に居ない AI のため。上限を超えたら場所だけ)
      const inline = a.includeContent === true ? inlineExport(root, outPath, fs.readFileSync(outPath), EXPORT_MIME.zip) : null;
      return {
        content: [
          { type: "text", text: `${rel} に ${packed.length} 件をパックしました。${missing.length ? `見つからない ID: ${missing.join(", ")}。` : ""}別のワークスペースへ取り込むときは、そのワークスペースの ${EXPORT_DIR_NAME}/ に置き、designer__solution_unpack に inputPath: "${path.basename(outPath)}" を渡します (既定は予行)` },
          { type: "text", text: JSON.stringify({ written: true, path: rel, absolutePath: outPath, packed, missing, contentIncluded: !!inline, ...(a.includeContent === true && !inline ? { contentNote: `大きい (${INLINE_EXPORT_MAX_BYTES / 1024} KB を超える) ので、中身は返りに入れていません` } : {}) }) },
          ...(inline ? [inline] : []),
        ],
      };
    }

    case "designer__solution_unpack": {
      // zip の処理フローを取り込む (#427・#1804 で直した)。id は今の形 (meta.id)。重なりは、処理フローの一覧 (process-flows/・古い actions/) で見る。
      // 書き込みは update_process_flow (create / overwrite) を通す (登録簿・画面への知らせ・版の確かめ・スキーマ違反の返りが、ほかの道具と同じ)。既定は予行
      if (typeof a.inputPath !== "string" || !a.inputPath) {
        throw new McpError(ErrorCode.InvalidParams, "inputPath は必須です (作業先の .harmony-exports/ に置いた zip のファイル名か、ワークスペースの中の道)");
      }
      // ファイル名だけなら、書き出しのフォルダ (無ければ、前の置き場の設計のフォルダ)。道なら、ワークスペースの中だけ (相対は、前と同じく設計のフォルダから。無ければワークスペースの根から)
      const dataRootForZip = await resolveDataRoot(root);
      let inPath: string;
      if (/[\\/]/.test(a.inputPath)) {
        if (path.isAbsolute(a.inputPath)) inPath = assertPathContained(a.inputPath, root);
        else {
          const fromData = assertPathContained(path.join(dataRootForZip, a.inputPath), root);
          inPath = fs.existsSync(fromData) ? fromData : assertPathContained(path.join(root, a.inputPath), root);
        }
      } else {
        inPath = exportFileOf(root, a.inputPath, ".zip", "inputPath");
        const legacy = path.join(dataRootForZip, a.inputPath);
        if (!fs.existsSync(inPath) && fs.existsSync(legacy)) inPath = assertPathContained(legacy, root);
      }
      if (!fs.existsSync(inPath)) throw new McpError(ErrorCode.InvalidParams, `zip が見つかりません: ${exportRelPath(root, inPath)} (designer__solution_pack は作業先の ${EXPORT_DIR_NAME}/ に書きます)`);
      const conflict = (a.conflictResolution as string | undefined) ?? "skip";
      if (!["skip", "overwrite", "rename"].includes(conflict)) throw new McpError(ErrorCode.InvalidParams, "conflictResolution は skip / overwrite / rename のどれかです");
      const prefix = typeof a.publisherPrefix === "string" && a.publisherPrefix ? a.publisherPrefix : "imported";
      if (conflict === "rename") assertEntityIdMcp(`${prefix}-x`, "publisherPrefix");
      const apply = a.apply === true;
      let zip: AdmZip;
      try { zip = new AdmZip(inPath); } catch (e) { throw new McpError(ErrorCode.InvalidParams, `zip として読めません: ${(e as Error).message}`); }
      const entries = zip.getEntries().filter(e => /^(process-flows|actions)\/[^/]+\.json$/.test(e.entryName) && !e.isDirectory);
      const existing = new Set(await listExistingEntityIds("processFlow", root).catch(() => [] as string[]));
      type Row = { entry: string; id?: string; writeId?: string; action: "create" | "overwrite" | "rename" | "skip"; code?: string; reason?: string; result?: string; version?: unknown; addedSchemaErrors?: unknown };
      const rows: Row[] = [];
      for (const entry of entries) {
        let doc: Record<string, unknown>;
        try { doc = JSON.parse(entry.getData().toString("utf8")); } catch { rows.push({ entry: entry.entryName, action: "skip", code: "parse error", reason: "JSON として読めません" }); continue; }
        // 今の形は meta.id。前の形 (最上位の id) も読む
        const meta = isRecord(doc.meta) ? doc.meta : null;
        const id = typeof meta?.id === "string" ? meta.id : typeof doc.id === "string" ? doc.id : undefined;
        if (!id) { rows.push({ entry: entry.entryName, action: "skip", code: "no id", reason: "処理フローの id (meta.id) がありません" }); continue; }
        try { assertEntityId(id, "id"); } catch { rows.push({ entry: entry.entryName, id, action: "skip", code: "invalid id", reason: "id の形が違います (kebab-case の EntityId)" }); continue; }
        if (!meta) { rows.push({ entry: entry.entryName, id, action: "skip", code: "legacy", reason: "前の形の処理フロー (meta が無い) は取り込めません。元のワークスペースで designer__migrate_schema を流してから、パックし直してください" }); continue; }
        if (!existing.has(id)) { rows.push({ entry: entry.entryName, id, writeId: id, action: "create" }); continue; }
        if (conflict === "skip") { rows.push({ entry: entry.entryName, id, action: "skip", code: "exists", reason: "同じ id の処理フローがあります (conflictResolution: overwrite で上書き、rename で別の id)" }); continue; }
        if (conflict === "overwrite") { rows.push({ entry: entry.entryName, id, writeId: id, action: "overwrite" }); continue; }
        let n = 1; let writeId = `${prefix}-${id}`;
        while (existing.has(writeId)) writeId = `${prefix}-${id}-${++n}`;
        rows.push({ entry: entry.entryName, id, writeId, action: "rename" });
      }
      if (apply) {
        for (const r of rows) {
          if (r.action === "skip" || !r.writeId) continue;
          const entry = entries.find((e) => e.entryName === r.entry)!;
          const doc = JSON.parse(entry.getData().toString("utf8")) as Record<string, unknown>;
          const meta = doc.meta as Record<string, unknown>;
          meta.id = r.writeId;
          // 別の id で取り込むときは、uuid をふり直す (元の処理フローと同じ uuid が 2 つにならないように)
          if (r.action === "rename") meta.uuid = crypto.randomUUID();
          const res = await handleProcessFlowTool("designer__update_process_flow", {
            processFlowId: r.writeId, definition: doc, ...(r.action === "overwrite" ? { overwrite: true } : { create: true }),
          }, root, sessionId);
          const fieldsText = (res as { content?: Array<{ text?: unknown }> })?.content?.[1]?.text;
          let f: Record<string, unknown> = {};
          try { f = typeof fieldsText === "string" ? JSON.parse(fieldsText) : {}; } catch { /* 文 */ }
          if ((res as { isError?: boolean })?.isError) { r.result = "failed"; r.reason = String((res as { content?: Array<{ text?: unknown }> }).content?.[0]?.text ?? "").slice(0, 300); continue; }
          r.result = "written"; r.version = f.version; r.addedSchemaErrors = f.addedSchemaErrors;
          existing.add(r.writeId);
        }
      }
      const count = (k: Row["action"]) => rows.filter((r) => r.action === k).length;
      const summary = `${apply ? `展開完了 (${rows.length} 件)` : "予行です (何も書いていません)"}: 新しく ${count("create")} 件・上書き ${count("overwrite")} 件・別の id で ${count("rename")} 件・取り込まない ${count("skip")} 件${apply ? "" : "。取り込むには apply: true を付けて、もう一度呼んでください"}`;
      // 1 件ごとの行は、前の形 (「OK: <id>」「SKIP (<わけ>): <ファイル>」) に合わせる
      const line = (r: Row): string => {
        if (r.action === "skip") return `SKIP (${r.code ?? "skip"}): ${r.entry}${r.reason ? ` — ${r.reason}` : ""}`;
        const to = r.writeId && r.writeId !== r.id ? `${r.writeId} (元の id: ${r.id})` : r.writeId;
        if (!apply) return `予定 (${r.action === "create" ? "新しく作る" : r.action === "overwrite" ? "上書き" : "別の id で作る"}): ${to}`;
        return r.result === "written" ? `OK: ${to}${r.action === "overwrite" ? " (上書き)" : ""}` : `FAILED: ${to} — ${r.reason ?? ""}`;
      };
      return {
        content: [
          { type: "text", text: `${summary}\n${rows.map(line).join("\n")}` },
          { type: "text", text: JSON.stringify({ applied: apply, conflictResolution: conflict, rows }) },
        ],
        ...(apply && rows.some((r) => r.result === "failed") ? { isError: true } : {}),
      };
    }

    // ── 拡張ポイント 専用ツール (#445) ──

    case "designer__add_step_extension": {
      if (typeof a.namespace !== "string" || typeof a.key !== "string" || typeof a.schema !== "object" || a.schema === null || Array.isArray(a.schema)) {
        throw new McpError(ErrorCode.InvalidParams, "namespace, key, schema は必須です");
      }
      const stepsBundle = await readExtensionsBundle(root);
      const rawSteps = stepsBundle.steps;
      const stepsFile = rawSteps && typeof rawSteps === "object" && !Array.isArray(rawSteps)
        ? rawSteps as { namespace?: string; steps?: Record<string, unknown> }
        : { namespace: a.namespace as string, steps: {} };
      const stepsMap: Record<string, unknown> = (stepsFile.steps && typeof stepsFile.steps === "object" && !Array.isArray(stepsFile.steps))
        ? stepsFile.steps as Record<string, unknown>
        : {};
      // キーは工程の名前だけ (PascalCase)。名前空間はファイルの namespace に持ち、処理フローからは「名前空間:名前」で参照する (extensions.v3 の stepKinds)。
      // 以前は「名前空間:名前」をキーにしていて、名前空間を渡すと必ずスキーマ違反で書けなかった (#1798 の試しで見つけた)
      const stepKey = a.key as string;
      stepsMap[stepKey] = {
        label: typeof a.label === "string" ? a.label : a.key,
        icon: typeof a.icon === "string" ? a.icon : "",
        description: typeof a.description === "string" ? a.description : "",
        schema: a.schema as Record<string, unknown>,
      };
      const newStepsFile = { namespace: typeof stepsFile.namespace === "string" ? stepsFile.namespace : (a.namespace as string), steps: stepsMap };
      try {
        await writeExtensionsFile("steps", newStepsFile, root, {
          onAfterWrite: () => wsBridge.broadcast({ wsId: root, event: "extensionsChanged", data: { type: "steps" } }),
        });
      } catch (e) {
        throw new McpError(ErrorCode.InvalidParams, e instanceof Error ? e.message : String(e));
      }
      return { content: [{ type: "text", text: `steps.${stepKey} を追加/更新しました。` }] };
    }

    case "designer__add_field_type_extension": {
      if (typeof a.namespace !== "string" || typeof a.kind !== "string" || typeof a.label !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "namespace, kind, label は必須です");
      }
      const ftBundle = await readExtensionsBundle(root);
      const rawFt = ftBundle.fieldTypes;
      const ftFile = rawFt && typeof rawFt === "object" && !Array.isArray(rawFt)
        ? rawFt as { namespace?: string; fieldTypes?: Array<{ kind: string; label: string }> }
        : { namespace: a.namespace as string, fieldTypes: [] };
      const ftArray: Array<{ kind: string; label: string }> = Array.isArray(ftFile.fieldTypes) ? ftFile.fieldTypes as Array<{ kind: string; label: string }> : [];
      const existing = ftArray.findIndex((ft) => ft.kind === a.kind);
      if (existing >= 0) {
        console.warn(`[extensions] fieldTypes.${a.kind} already exists — overwriting`);
        ftArray[existing] = { kind: a.kind as string, label: a.label as string };
      } else {
        ftArray.push({ kind: a.kind as string, label: a.label as string });
      }
      const newFtFile = { namespace: typeof ftFile.namespace === "string" ? ftFile.namespace : (a.namespace as string), fieldTypes: ftArray };
      try {
        await writeExtensionsFile("fieldTypes", newFtFile, root, {
          onAfterWrite: () => wsBridge.broadcast({ wsId: root, event: "extensionsChanged", data: { type: "fieldTypes" } }),
        });
      } catch (e) {
        throw new McpError(ErrorCode.InvalidParams, e instanceof Error ? e.message : String(e));
      }
      return { content: [{ type: "text", text: `fieldTypes.${a.kind} を追加/更新しました。` }] };
    }

    case "designer__add_trigger_extension": {
      if (typeof a.namespace !== "string" || typeof a.value !== "string" || typeof a.label !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "namespace, value, label は必須です");
      }
      const trBundle = await readExtensionsBundle(root);
      const rawTr = trBundle.triggers;
      const trFile = rawTr && typeof rawTr === "object" && !Array.isArray(rawTr)
        ? rawTr as { namespace?: string; triggers?: Array<{ value: string; label: string }> }
        : { namespace: a.namespace as string, triggers: [] };
      const trArray: Array<{ value: string; label: string }> = Array.isArray(trFile.triggers) ? trFile.triggers as Array<{ value: string; label: string }> : [];
      const existingTr = trArray.findIndex((t) => t.value === a.value);
      if (existingTr >= 0) {
        console.warn(`[extensions] triggers.${a.value} already exists — overwriting`);
        trArray[existingTr] = { value: a.value as string, label: a.label as string };
      } else {
        trArray.push({ value: a.value as string, label: a.label as string });
      }
      const newTrFile = { namespace: typeof trFile.namespace === "string" ? trFile.namespace : (a.namespace as string), triggers: trArray };
      try {
        await writeExtensionsFile("triggers", newTrFile, root, {
          onAfterWrite: () => wsBridge.broadcast({ wsId: root, event: "extensionsChanged", data: { type: "triggers" } }),
        });
      } catch (e) {
        throw new McpError(ErrorCode.InvalidParams, e instanceof Error ? e.message : String(e));
      }
      return { content: [{ type: "text", text: `triggers.${a.value} を追加/更新しました。` }] };
    }

    case "designer__add_db_operation_extension": {
      if (typeof a.namespace !== "string" || typeof a.value !== "string" || typeof a.label !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "namespace, value, label は必須です");
      }
      const dbBundle = await readExtensionsBundle(root);
      const rawDb = dbBundle.dbOperations;
      const dbFile = rawDb && typeof rawDb === "object" && !Array.isArray(rawDb)
        ? rawDb as { namespace?: string; dbOperations?: Array<{ value: string; label: string }> }
        : { namespace: a.namespace as string, dbOperations: [] };
      const dbArray: Array<{ value: string; label: string }> = Array.isArray(dbFile.dbOperations) ? dbFile.dbOperations as Array<{ value: string; label: string }> : [];
      const existingDb = dbArray.findIndex((d) => d.value === a.value);
      if (existingDb >= 0) {
        console.warn(`[extensions] dbOperations.${a.value} already exists — overwriting`);
        dbArray[existingDb] = { value: a.value as string, label: a.label as string };
      } else {
        dbArray.push({ value: a.value as string, label: a.label as string });
      }
      const newDbFile = { namespace: typeof dbFile.namespace === "string" ? dbFile.namespace : (a.namespace as string), dbOperations: dbArray };
      try {
        await writeExtensionsFile("dbOperations", newDbFile, root, {
          onAfterWrite: () => wsBridge.broadcast({ wsId: root, event: "extensionsChanged", data: { type: "dbOperations" } }),
        });
      } catch (e) {
        throw new McpError(ErrorCode.InvalidParams, e instanceof Error ? e.message : String(e));
      }
      return { content: [{ type: "text", text: `dbOperations.${a.value} を追加/更新しました。` }] };
    }

    case "designer__remove_extension": {
      const extType = a.type as string | undefined;
      if (!extType || !["steps", "fieldTypes", "triggers", "dbOperations", "responseTypes"].includes(extType)) {
        throw new McpError(ErrorCode.InvalidParams, "type は必須です (steps/fieldTypes/triggers/dbOperations/responseTypes)");
      }
      const removeBundle = await readExtensionsBundle(root);
      const rawRemove = removeBundle[extType as ExtensionFileKind];
      if (!rawRemove || typeof rawRemove !== "object" || Array.isArray(rawRemove)) {
        throw new McpError(ErrorCode.InvalidParams, `extensions/${extType} が見つかりません`);
      }
      const removeFile = rawRemove as Record<string, unknown>;

      if (extType === "steps") {
        if (typeof a.key !== "string") throw new McpError(ErrorCode.InvalidParams, "steps の remove には key が必要です");
        const stepsMap = (removeFile.steps && typeof removeFile.steps === "object" && !Array.isArray(removeFile.steps))
          ? { ...(removeFile.steps as Record<string, unknown>) }
          : {};
        // キーは名前だけ (extensions.v3)。古い形 (名前空間:名前) のキーも消す
        const legacyKey = namespacedKey(typeof a.namespace === "string" ? a.namespace : "", a.key as string);
        const rmKey = a.key as string;
        delete stepsMap[rmKey];
        delete stepsMap[legacyKey];
        try {
          await writeExtensionsFile("steps", { ...removeFile, steps: stepsMap }, root, {
            onAfterWrite: () => wsBridge.broadcast({ wsId: root, event: "extensionsChanged", data: { type: "steps" } }),
          });
        } catch (e) {
          throw new McpError(ErrorCode.InvalidParams, e instanceof Error ? e.message : String(e));
        }
        return { content: [{ type: "text", text: `steps.${rmKey} を削除しました。` }] };
      } else if (extType === "responseTypes") {
        if (typeof a.key !== "string") throw new McpError(ErrorCode.InvalidParams, "responseTypes の remove には key が必要です");
        const rtMap = (removeFile.responseTypes && typeof removeFile.responseTypes === "object" && !Array.isArray(removeFile.responseTypes))
          ? { ...(removeFile.responseTypes as Record<string, unknown>) }
          : {};
        const rmRtKey = a.key as string;
        delete rtMap[rmRtKey];
        delete rtMap[namespacedKey(typeof a.namespace === "string" ? a.namespace : "", a.key as string)];
        try {
          await writeExtensionsFile("responseTypes", { ...removeFile, responseTypes: rtMap }, root, {
            onAfterWrite: () => wsBridge.broadcast({ wsId: root, event: "extensionsChanged", data: { type: "responseTypes" } }),
          });
        } catch (e) {
          throw new McpError(ErrorCode.InvalidParams, e instanceof Error ? e.message : String(e));
        }
        return { content: [{ type: "text", text: `responseTypes.${rmRtKey} を削除しました。` }] };
      } else if (extType === "fieldTypes") {
        if (typeof a.value !== "string") throw new McpError(ErrorCode.InvalidParams, "fieldTypes の remove には value (kind) が必要です");
        const ftArr = Array.isArray(removeFile.fieldTypes) ? (removeFile.fieldTypes as Array<{ kind: string; label: string }>).filter((ft) => ft.kind !== a.value) : [];
        try {
          await writeExtensionsFile("fieldTypes", { ...removeFile, fieldTypes: ftArr }, root, {
            onAfterWrite: () => wsBridge.broadcast({ wsId: root, event: "extensionsChanged", data: { type: "fieldTypes" } }),
          });
        } catch (e) {
          throw new McpError(ErrorCode.InvalidParams, e instanceof Error ? e.message : String(e));
        }
        return { content: [{ type: "text", text: `fieldTypes kind=${a.value} を削除しました。` }] };
      } else if (extType === "triggers") {
        if (typeof a.value !== "string") throw new McpError(ErrorCode.InvalidParams, "triggers の remove には value が必要です");
        const trArr = Array.isArray(removeFile.triggers) ? (removeFile.triggers as Array<{ value: string; label: string }>).filter((t) => t.value !== a.value) : [];
        try {
          await writeExtensionsFile("triggers", { ...removeFile, triggers: trArr }, root, {
            onAfterWrite: () => wsBridge.broadcast({ wsId: root, event: "extensionsChanged", data: { type: "triggers" } }),
          });
        } catch (e) {
          throw new McpError(ErrorCode.InvalidParams, e instanceof Error ? e.message : String(e));
        }
        return { content: [{ type: "text", text: `triggers.${a.value} を削除しました。` }] };
      } else if (extType === "dbOperations") {
        if (typeof a.value !== "string") throw new McpError(ErrorCode.InvalidParams, "dbOperations の remove には value が必要です");
        const dbArr = Array.isArray(removeFile.dbOperations) ? (removeFile.dbOperations as Array<{ value: string; label: string }>).filter((d) => d.value !== a.value) : [];
        try {
          await writeExtensionsFile("dbOperations", { ...removeFile, dbOperations: dbArr }, root, {
            onAfterWrite: () => wsBridge.broadcast({ wsId: root, event: "extensionsChanged", data: { type: "dbOperations" } }),
          });
        } catch (e) {
          throw new McpError(ErrorCode.InvalidParams, e instanceof Error ? e.message : String(e));
        }
        return { content: [{ type: "text", text: `dbOperations.${a.value} を削除しました。` }] };
      }
      return { content: [{ type: "text", text: "削除完了。" }] };
    }

    case "designer__list_extensions": {
      const allBundle = await readExtensionsBundle(root);
      return { content: [{ type: "text", text: JSON.stringify(allBundle, null, 2) }] };
    }

    default:
      return null;
  }
};

// ---- Arazzo export helpers ----

interface ArazzoStep {
  stepId: string;
  operationId?: string;
  operationPath?: string;
  successCriteria?: unknown[];
}

interface ArazzoDoc {
  arazzo: string;
  info: { title: string; version: string };
  sourceDescriptions: Array<{ name: string; url: string; type: string }>;
  workflows: Array<{ workflowId: string; steps: ArazzoStep[] }>;
}

function collectNestedStepLists(s: Record<string, unknown>): Array<unknown[]> {
  const lists: Array<unknown[]> = [];
  const push = (v: unknown) => { if (Array.isArray(v)) lists.push(v as unknown[]); };
  // branch / loop / transactionScope / workflow inner steps
  push(s.steps);
  push(s.subSteps);
  push(s.onCommit);    // TransactionScopeStep
  push(s.onRollback);  // TransactionScopeStep
  push(s.onApproved);  // WorkflowStep
  push(s.onRejected);  // WorkflowStep
  push(s.onTimeout);   // WorkflowStep
  // branches
  if (Array.isArray(s.branches)) {
    for (const b of s.branches as Array<{ steps?: unknown[] }>) push(b.steps);
  }
  if (s.elseBranch) push((s.elseBranch as { steps?: unknown[] }).steps);
  // ExternalCallOutcomeSpec sideEffects
  if (s.outcomes && typeof s.outcomes === "object") {
    for (const oc of Object.values(s.outcomes as Record<string, { sideEffects?: unknown[] }>)) {
      if (oc && Array.isArray(oc.sideEffects)) lists.push(oc.sideEffects);
    }
  }
  if (s.errorHandling && typeof s.errorHandling === "object") {
    const outcomes = (s.errorHandling as { outcomes?: Record<string, { sideEffects?: unknown[] }> }).outcomes;
    if (outcomes && typeof outcomes === "object") {
      for (const oc of Object.values(outcomes)) {
        if (oc && Array.isArray(oc.sideEffects)) lists.push(oc.sideEffects);
      }
    }
  }
  return lists;
}

function collectExternalSteps(steps: unknown[]): Array<Record<string, unknown>> {
  const result: Array<Record<string, unknown>> = [];
  for (const step of steps) {
    const s = step as Record<string, unknown>;
    // v3 schema: discriminator は `kind`。レガシー `type` も移行猶予のため対応 (#1141)。
    const stepKind = (s.kind ?? s.type) as string | undefined;
    if (stepKind === "externalSystem") result.push(s);
    for (const nested of collectNestedStepLists(s)) {
      result.push(...collectExternalSteps(nested));
    }
  }
  return result;
}

/**
 * 工程を指す tool の actionId を確かめる (#1603)。actionId があれば形を検査して返す。
 * 無いときは、保存済みのファイルで同じ id の工程が複数のアクションにないかを見て、あればエラー
 * (画面で開いている処理フローに当てる前にも止めるため、ファイルで先に確かめる)。
 */
async function resolveStepActionId(a: Record<string, unknown>, root: string): Promise<string | undefined> {
  if (a.actionId !== undefined) {
    assertLocalIdMcp(a.actionId, "actionId");
    return a.actionId as string;
  }
  const pf = await readProcessFlow(a.processFlowId as string, root) as ProcessFlowDoc | null;
  if (pf) {
    try { editFindStep(pf, a.stepId as string); } catch (e) { throw new McpError(ErrorCode.InvalidParams, (e as Error).message); }
  }
  return undefined;
}

type CatalogTarget =
  | { scope: "project"; catalog: CatalogName }
  | { scope: "processFlow"; catalog: CatalogName; processFlowId: string };

/** add/remove_catalog_entry の書き先を決める (#1601)。processFlowId があれば処理フロー、無ければプロジェクト共通のカタログ。 */
function resolveCatalogTarget(a: Record<string, unknown>): CatalogTarget {
  const catalog = normalizeCatalogName(a.catalog as string);
  if (!catalog) {
    throw new McpError(ErrorCode.InvalidParams, `catalog が不正です: ${String(a.catalog)} (使えるもの: ${CATALOG_NAMES.join(" / ")})`);
  }
  if (a.processFlowId === undefined || a.processFlowId === null || a.processFlowId === "") {
    if (!(PROJECT_CATALOG_NAMES as readonly string[]).includes(catalog)) {
      throw new McpError(ErrorCode.InvalidParams, `${catalog} はプロジェクト共通のカタログに置けません (置けるもの: ${PROJECT_CATALOG_NAMES.join(" / ")})。processFlowId を指定してください`);
    }
    return { scope: "project", catalog };
  }
  if (typeof a.processFlowId !== "string") throw new McpError(ErrorCode.InvalidParams, "processFlowId は文字列で指定してください");
  // #1332 Codex 9 巡目 M2: processFlowId は top-level EntityId (ProcessFlow)。
  assertEntityIdMcp(a.processFlowId, "processFlowId");
  return { scope: "processFlow", catalog, processFlowId: a.processFlowId };
}

function formatCatalogErrors(errors: Array<{ instancePath?: string; message?: string; params?: unknown }>): string {
  return errors.slice(0, 5).map((e) => `${e.instancePath || "/"} ${e.message ?? ""}${e.params ? ` ${JSON.stringify(e.params)}` : ""}`.trim()).join("; ");
}

function buildArazzoDoc(flow: Record<string, unknown>, projectCatalogs?: unknown): ArazzoDoc {
  // v3: id・名前は meta、外部システムは context.catalogs.externalSystems (#1601)。プロジェクト共通のカタログも引き、処理フロー側を優先する
  const meta = (flow.meta ?? {}) as { id?: string; name?: string };
  const flowId = meta.id ?? "";
  const flowName = meta.name ?? flowId;
  const flowCatalog = ((flow.context as { catalogs?: { externalSystems?: unknown } } | undefined)?.catalogs?.externalSystems ?? {}) as Record<string, Record<string, unknown>>;
  const projectCatalog = ((projectCatalogs as { externalSystems?: unknown } | null | undefined)?.externalSystems ?? {}) as Record<string, Record<string, unknown>>;
  const catalog = { ...projectCatalog, ...flowCatalog };

  const allSteps: Array<Record<string, unknown>> = [];
  for (const action of (flow.actions ?? []) as Array<{ steps?: unknown[] }>) {
    if (Array.isArray(action.steps)) allSteps.push(...collectExternalSteps(action.steps));
  }

  const seenSystems = new Map<string, string>();
  for (const step of allSteps) {
    const sysRef = step.systemRef as string | undefined;
    const sysName = step.systemName as string | undefined;
    const key = sysRef ?? sysName ?? "unknown";
    if (!seenSystems.has(key)) {
      const entry = sysRef ? catalog[sysRef] : undefined;
      const url = (entry?.openApiSpec as string | undefined) ?? "#unknown";
      seenSystems.set(key, url);
    }
  }

  const sourceDescriptions = Array.from(seenSystems.entries()).map(([name, url]) => ({
    name,
    url,
    type: "openapi",
  }));

  const arazzoSteps: ArazzoStep[] = allSteps.map(step => {
    const s: ArazzoStep = { stepId: step.id as string };
    if (step.operationId) s.operationId = step.operationId as string;
    else if (step.operationRef) s.operationPath = step.operationRef as string;
    else if (step.httpCall) {
      const hc = step.httpCall as { method?: string; path?: string };
      s.operationPath = `${hc.method ?? "POST"} ${hc.path ?? "/"}`;
    }
    if (Array.isArray(step.successCriteria) && step.successCriteria.length > 0) {
      s.successCriteria = step.successCriteria;
    }
    return s;
  });

  return {
    arazzo: "1.0.1",
    info: { title: flowName, version: "1.0" },
    sourceDescriptions,
    workflows: [{ workflowId: flowId, steps: arazzoSteps }],
  };
}

function toYaml(obj: unknown, indent = 0): string {
  const pad = "  ".repeat(indent);
  if (obj === null || obj === undefined) return "null";
  if (typeof obj === "boolean") return obj ? "true" : "false";
  if (typeof obj === "number") return String(obj);
  if (typeof obj === "string") {
    const needsQuote =
      /[\n:#{}\[\],&*?|<>=!%@`]/.test(obj) ||
      obj.trim() !== obj ||
      /^(true|false|null|~|yes|no|on|off)$/i.test(obj) ||
      /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(obj);
    if (needsQuote) {
      return `"${obj.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    }
    return obj;
  }
  if (Array.isArray(obj)) {
    if (obj.length === 0) return "[]";
    return obj.map(item => `\n${pad}- ${toYaml(item, indent + 1).trimStart()}`).join("");
  }
  const entries = Object.entries(obj as Record<string, unknown>).filter(([, v]) => v !== undefined);
  if (entries.length === 0) return "{}";
  return entries
    .map(([k, v]) => {
      const valStr = toYaml(v, indent + 1);
      // non-empty objects/arrays: valStr starts with \n — omit space (key:\n  ...)
      // empty or scalar: valStr does not start with \n — add space (key: value)
      const sep = valStr.startsWith("\n") ? "" : " ";
      return `\n${pad}${k}:${sep}${valStr}`;
    })
    .join("");
}
