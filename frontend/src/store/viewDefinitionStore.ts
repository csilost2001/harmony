import type {
  DisplayName,
  TableId,
  Timestamp,
  Uuid,
  ViewDefinition,
  ViewDefinitionEntry,
  ViewDefinitionId,
  ViewDefinitionKind,
} from "../types/v3";
import { generateFallbackEntityId } from "../utils/entityIdSuggestion";
import { generateUUID } from "../utils/uuid";
import {
  checkViewDefinitions,
  type ViewDefinitionIssue,
} from "../schemas/viewDefinitionValidator";
import { loadProject, loadRawProject, saveProject, saveRawProject } from "./flowStore";
import { loadAllTables } from "./tableStore";
import { renumber, nextNo } from "../utils/listOrder";

export interface ViewDefinitionStorageBackend {
  loadViewDefinition(viewDefinitionId: string): Promise<unknown>;
  listAllViewDefinitions?(): Promise<unknown[]>;
  /** createOnly: 新しく作るときだけ書く (同じ ID がサーバにあれば `[entity-exists]` で断られる。作成の窓が使う #1763) */
  saveViewDefinition(viewDefinitionId: string, data: unknown, opts?: { createOnly?: boolean }): Promise<void>;
  deleteViewDefinition(viewDefinitionId: string): Promise<void>;
}

let _backend: ViewDefinitionStorageBackend | null = null;

export function setViewDefinitionStorageBackend(b: ViewDefinitionStorageBackend | null): void {
  _backend = b;
}

const VIEW_DEFINITION_SCHEMA_REF = "../../schemas/v3/view-definition.v3.schema.json";

function requireBackend(): ViewDefinitionStorageBackend {
  if (!_backend) {
    throw new Error("viewDefinitionStore: backend が初期化されていません (wsBridge 未接続)");
  }
  return _backend;
}

function nowTs(): Timestamp {
  return new Date().toISOString() as Timestamp;
}

// TODO(#666): Remove after ViewDefinitionId is no longer a nested brand over Uuid.
function toViewDefinitionId(id: string): ViewDefinitionId {
  return id as unknown as ViewDefinitionId;
}

export async function listViewDefinitions(): Promise<ViewDefinitionEntry[]> {
  // listViews() / listTables() と同じパターン: FlowProject.viewDefinitions = entities.viewDefinitions。
  // entities.viewDefinitions は composeFlowProject で FlowProject に展開される。
  const project = await loadProject();
  return project.viewDefinitions ?? [];
}

export async function loadViewDefinition(
  viewDefinitionId: string,
): Promise<ViewDefinition | null> {
  const raw = (await requireBackend().loadViewDefinition(viewDefinitionId)) as ViewDefinition | null;
  // uuid 補完は backend (readEntityAndEnsureUuid) 責務。frontend では補完しない。
  return raw;
}

export async function loadViewDefinitionValidationMap(): Promise<
  Map<ViewDefinitionId, ViewDefinitionIssue[]>
> {
  const backend = requireBackend();

  let viewDefinitions: ViewDefinition[];
  // 一覧の要約 (harmony.json) と全件は互いに依らないので、同時に問い合わせる (順に待つと往復が直列に重なる。#1698)
  if (backend.listAllViewDefinitions) {
    const [entries, all] = await Promise.all([listViewDefinitions(), backend.listAllViewDefinitions() as Promise<ViewDefinition[]>]);
    const entryIds = new Set(entries.map((entry) => String(entry.id)));
    viewDefinitions = all.filter((vd) => entryIds.has(String(vd.id)));
  } else {
    const entries = await listViewDefinitions();
    viewDefinitions = (await Promise.all(entries.map((entry) => loadViewDefinition(String(entry.id)))))
      .filter((vd): vd is ViewDefinition => vd !== null);
  }

  const tables = await loadAllTables();

  const issues = checkViewDefinitions(viewDefinitions, tables);
  const validationMap = new Map<ViewDefinitionId, ViewDefinitionIssue[]>();

  for (const vd of viewDefinitions) {
    validationMap.set(toViewDefinitionId(String(vd.id)), []);
  }
  for (const issue of issues) {
    const id = toViewDefinitionId(issue.viewDefinitionId);
    validationMap.set(id, [...(validationMap.get(id) ?? []), issue]);
  }

  return validationMap;
}

export async function saveViewDefinition(vd: ViewDefinition, opts?: { createOnly?: boolean }): Promise<void> {
  const toSave: ViewDefinition = {
    ...vd,
    $schema: VIEW_DEFINITION_SCHEMA_REF,
    updatedAt: nowTs(),
  };

  await requireBackend().saveViewDefinition(toSave.id, toSave, opts);

  await syncViewDefinitionMeta(toSave);
}

export async function createViewDefinition(
  name: DisplayName,
  kind: ViewDefinitionKind,
  sourceTableId: TableId,
  description?: string,
  opts?: { id?: string; createOnly?: boolean },
): Promise<ViewDefinition> {
  // RFC #1284 / #1297 I-5: UI 創成ダイアログから kebab-case id が渡される。
  // 空文字 / whitespace-only も fallback に流す (S-1 defense-in-depth)。
  const ts = nowTs();
  const viewDefinition: ViewDefinition = {
    $schema: VIEW_DEFINITION_SCHEMA_REF,
    id: ((opts?.id && opts.id.trim()) || generateFallbackEntityId("vd")) as ViewDefinitionId,
    // RFC #1284 / Round 6 Phase B: uuid は不変識別子 (UUID v4)、創成時に発番。
    uuid: generateUUID() as Uuid,
    name,
    description,
    kind,
    sourceTableId,
    columns: [],
    createdAt: ts,
    updatedAt: ts,
  };
  await saveViewDefinition(viewDefinition, opts?.createOnly ? { createOnly: true } : undefined);
  return viewDefinition;
}

export async function deleteViewDefinition(viewDefinitionId: string): Promise<void> {
  await requireBackend().deleteViewDefinition(viewDefinitionId);
}

interface CommitViewDefinitionsDeps {
  loadProject: typeof loadProject;
  saveProject: typeof saveProject;
  deleteViewDefinition: typeof deleteViewDefinition;
  loadRawProject?: typeof loadRawProject;
  saveRawProject?: typeof saveRawProject;
}

export async function commitViewDefinitions(
  { itemsInOrder, deletedIds }: { itemsInOrder: ViewDefinitionEntry[]; deletedIds: string[] },
  deps: CommitViewDefinitionsDeps = { loadProject, saveProject, deleteViewDefinition, loadRawProject, saveRawProject },
): Promise<void> {
  const loadRaw = deps.loadRawProject ?? loadRawProject;
  const saveRaw = deps.saveRawProject ?? saveRawProject;
  const raw = await loadRaw();
  if (!raw.entities) raw.entities = {};
  const deletedSet = new Set(deletedIds);
  const orderMap = new Map(itemsInOrder.map((v, i) => [v.id, i]));
  raw.entities.viewDefinitions = (raw.entities.viewDefinitions ?? [])
    .filter((v) => !deletedSet.has(String(v.id)))
    .sort(
      (a, b) =>
        (orderMap.get(a.id) ?? Number.MAX_SAFE_INTEGER) -
        (orderMap.get(b.id) ?? Number.MAX_SAFE_INTEGER),
    )
    .map((v, i) => ({ ...v, no: i + 1 }));
  await saveRaw(raw);
  for (const id of deletedIds) {
    await deps.deleteViewDefinition(id);
  }
}

async function syncViewDefinitionMeta(vd: ViewDefinition): Promise<void> {
  // flowStore.saveRawProject() で entities.viewDefinitions を harmony.json に確実に永続化する。
  const raw = await loadRawProject();
  if (!raw.entities) raw.entities = {};
  const entries = raw.entities.viewDefinitions ?? [];

  const idx = entries.findIndex((entry) => String(entry.id) === String(vd.id));
  const meta: ViewDefinitionEntry = {
    id: toViewDefinitionId(String(vd.id)),
    no: idx >= 0 ? entries[idx].no : nextNo(entries),
    name: vd.name,
    kind: vd.kind,
    sourceTableId: vd.sourceTableId,
    columnCount: vd.columns?.length,
    updatedAt: vd.updatedAt,
    maturity: vd.maturity,
  };

  if (idx >= 0) {
    entries[idx] = meta;
  } else {
    entries.push(meta);
  }
  raw.entities.viewDefinitions = renumber(entries);
  await saveRawProject(raw);
}
