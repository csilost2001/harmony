import type { View, ViewEntry, ViewId, PhysicalName, DisplayName, Timestamp, Uuid } from "../types/v3";
import { generateFallbackEntityId } from "../utils/entityIdSuggestion";
import { generateUUID } from "../utils/uuid";
import { validateView } from "../utils/viewValidation";
import type { ValidationError } from "../utils/actionValidation";
import { loadProject, saveProject } from "./flowStore";
import { renumber, nextNo } from "../utils/listOrder";

// ─── ストレージバックエンド ──────────────────────────────────────────────

export interface ViewStorageBackend {
  loadView(viewId: string): Promise<unknown>;
  listAllViews?(): Promise<unknown[]>;
  /** createOnly: 新しく作るときだけ書く (同じ ID がサーバにあれば `[entity-exists]` で断られる。作成の窓が使う #1763) */
  saveView(viewId: string, data: unknown, opts?: { createOnly?: boolean }): Promise<void>;
  deleteView(viewId: string): Promise<void>;
}

let _backend: ViewStorageBackend | null = null;

export function setViewStorageBackend(b: ViewStorageBackend | null): void {
  _backend = b;
}

const VIEW_SCHEMA_REF = "../../schemas/v3/view.v3.schema.json";

function requireBackend(): ViewStorageBackend {
  if (!_backend) {
    throw new Error("viewStore: backend が初期化されていません (wsBridge 未接続)");
  }
  return _backend;
}

function nowTs(): Timestamp {
  return new Date().toISOString() as Timestamp;
}

// ─── 公開 API ────────────────────────────────────────────────────────────

/** ビュー一覧を取得 (harmony.json の views エントリ、v3 ViewEntry[]) */
export async function listViews(): Promise<ViewEntry[]> {
  const project = await loadProject();
  return project.views ?? [];
}

/** ビュー定義を読み込み (per-entity ファイル) */
export async function loadView(viewId: string): Promise<View | null> {
  const raw = (await requireBackend().loadView(viewId)) as View | null;
  // uuid 補完は backend (readEntityAndEnsureUuid) 責務。frontend では補完しない。
  return raw;
}

/** 全ビューを 1 回の問い合わせでまとめて読む (1 件ずつ尋ねない。loadAllTables と同じ形。一覧に載っているものだけ) */
export async function loadAllViews(): Promise<View[]> {
  const backend = requireBackend();
  // 一覧の要約 (harmony.json) と全件は互いに依らないので、同時に問い合わせる (順に待つと往復が直列に重なる。#1698)
  if (backend.listAllViews) {
    const [entries, all] = await Promise.all([listViews(), backend.listAllViews() as Promise<View[]>]);
    const entryIds = new Set(entries.map((entry) => entry.id));
    return all.filter((view) => entryIds.has(view.id));
  }

  const entries = await listViews();
  return (await Promise.all(entries.map((entry) => loadView(entry.id))))
    .filter((v): v is View => v !== null);
}

export async function loadViewValidationMap(): Promise<Map<ViewId, ValidationError[]>> {
  const views = await loadAllViews();

  const validationMap = new Map<ViewId, ValidationError[]>();

  for (const view of views) {
    validationMap.set(view.id, validateView(view, views));
  }

  return validationMap;
}

/** ビュー定義を保存 (per-entity ファイル + harmony.json メタ同期) */
export async function saveView(view: View, opts?: { createOnly?: boolean }): Promise<void> {
  // $schema は spread 後に明示的に上書きして、旧 v1/v2 由来の $schema を必ず v3 ref に書き換える。
  const toSave: View = { ...view, $schema: VIEW_SCHEMA_REF, updatedAt: nowTs() };

  await requireBackend().saveView(toSave.id, toSave, opts);

  await syncViewMeta(toSave);
}

/** ビューを新規作成 */
export async function createView(
  physicalName: PhysicalName,
  name: DisplayName,
  description?: string,
  opts?: { id?: string; createOnly?: boolean },
): Promise<View> {
  // RFC #1284 / #1297 I-5: UI 創成ダイアログから kebab-case id が渡される。
  // 空文字 / whitespace-only も fallback に流す (S-1 defense-in-depth)。
  const ts = nowTs();
  const view: View = {
    $schema: VIEW_SCHEMA_REF,
    id: ((opts?.id && opts.id.trim()) || generateFallbackEntityId("view")) as ViewId,
    // RFC #1284 / Round 6 Phase B: uuid は不変識別子 (UUID v4)、創成時に発番。
    uuid: generateUUID() as Uuid,
    name,
    description,
    physicalName,
    selectStatement: "",
    outputColumns: [],
    dependencies: [],
    createdAt: ts,
    updatedAt: ts,
  };
  await saveView(view, opts?.createOnly ? { createOnly: true } : undefined);
  return view;
}

/** ビューを削除 (per-entity ファイル + harmony.json メタ削除) */
export async function deleteView(viewId: string): Promise<void> {
  await requireBackend().deleteView(viewId);
}

interface CommitViewsDeps {
  loadProject: typeof loadProject;
  saveProject: typeof saveProject;
  deleteView: typeof deleteView;
}

export async function commitViews(
  { itemsInOrder, deletedIds }: { itemsInOrder: ViewEntry[]; deletedIds: string[] },
  deps: CommitViewsDeps = { loadProject, saveProject, deleteView },
): Promise<void> {
  const project = await deps.loadProject();
  const deletedSet = new Set(deletedIds);
  const orderMap = new Map(itemsInOrder.map((v, i) => [v.id, i]));
  project.views = (project.views ?? [])
    .filter((v) => !deletedSet.has(v.id))
    .sort((a, b) => (orderMap.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (orderMap.get(b.id) ?? Number.MAX_SAFE_INTEGER))
    .map((v, i) => ({ ...v, no: i + 1 }));
  await deps.saveProject(project);
  for (const id of deletedIds) {
    await deps.deleteView(id);
  }
}

// ─── 内部 ────────────────────────────────────────────────────────────────

async function syncViewMeta(view: View): Promise<void> {
  const project = await loadProject();
  if (!project.views) project.views = [];

  const idx = project.views.findIndex((v) => v.id === view.id);
  const meta: ViewEntry = {
    id: view.id,
    no: idx >= 0 ? project.views[idx].no : nextNo(project.views),
    name: view.name,
    physicalName: view.physicalName,
    updatedAt: view.updatedAt,
    maturity: view.maturity,
  };

  if (idx >= 0) {
    project.views[idx] = meta;
  } else {
    project.views.push(meta);
  }
  project.views = renumber(project.views);
  await saveProject(project);
}
