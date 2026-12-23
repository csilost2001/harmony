import type { Sequence, SequenceEntry, SequenceId, PhysicalName, DisplayName, Timestamp, Uuid } from "../types/v3";
import { generateFallbackEntityId } from "../utils/entityIdSuggestion";
import { generateUUID } from "../utils/uuid";
import { loadProject, saveProject } from "./flowStore";
import { renumber, nextNo } from "../utils/listOrder";

// ─── ストレージバックエンド ──────────────────────────────────────────────

export interface SequenceStorageBackend {
  loadSequence(sequenceId: string): Promise<unknown>;
  /** createOnly: 新しく作るときだけ書く (同じ ID がサーバにあれば `[entity-exists]` で断られる。作成の窓が使う #1763) */
  saveSequence(sequenceId: string, data: unknown, opts?: { createOnly?: boolean }): Promise<void>;
  deleteSequence(sequenceId: string): Promise<void>;
}

let _backend: SequenceStorageBackend | null = null;

export function setSequenceStorageBackend(b: SequenceStorageBackend | null): void {
  _backend = b;
}

const SEQUENCE_SCHEMA_REF = "../../schemas/v3/sequence.v3.schema.json";

function requireBackend(): SequenceStorageBackend {
  if (!_backend) {
    throw new Error("sequenceStore: backend が初期化されていません (wsBridge 未接続)");
  }
  return _backend;
}

function nowTs(): Timestamp {
  return new Date().toISOString() as Timestamp;
}

// ─── 公開 API ────────────────────────────────────────────────────────────

/** シーケンス一覧を取得（harmony.json のメタ情報、v3 SequenceEntry[]） */
export async function listSequences(): Promise<SequenceEntry[]> {
  const project = await loadProject();
  return project.sequences ?? [];
}

/** シーケンス定義を読み込み */
export async function loadSequence(sequenceId: string): Promise<Sequence | null> {
  const raw = (await requireBackend().loadSequence(sequenceId)) as Sequence | null;
  // uuid 補完は backend (readEntityAndEnsureUuid) 責務。frontend では補完しない。
  return raw;
}

/** シーケンス定義を保存（harmony.json のメタも同期） */
export async function saveSequence(sequence: Sequence, opts?: { createOnly?: boolean }): Promise<void> {
  // $schema は spread 後に明示的に上書きして、旧 v1/v2 由来の $schema を必ず v3 ref に書き換える。
  const toSave: Sequence = { ...sequence, $schema: SEQUENCE_SCHEMA_REF, updatedAt: nowTs() };

  await requireBackend().saveSequence(toSave.id, toSave, opts);

  await syncSequenceMeta(toSave);
}

/** シーケンスを新規作成 */
export async function createSequence(
  physicalName: PhysicalName,
  name: DisplayName,
  description?: string,
  opts?: { id?: string; createOnly?: boolean },
): Promise<Sequence> {
  // RFC #1284 / #1297 I-5: UI 創成ダイアログから kebab-case id が渡される。
  // 空文字 / whitespace-only も fallback に流す (S-1 defense-in-depth)。
  const ts = nowTs();
  const sequence: Sequence = {
    $schema: SEQUENCE_SCHEMA_REF,
    id: ((opts?.id && opts.id.trim()) || generateFallbackEntityId("seq")) as SequenceId,
    // RFC #1284 / Round 6 Phase B: uuid は不変識別子 (UUID v4)、創成時に発番。
    uuid: generateUUID() as Uuid,
    name,
    description,
    physicalName,
    startValue: 1,
    increment: 1,
    cache: 1,
    cycle: false,
    usedBy: [],
    createdAt: ts,
    updatedAt: ts,
  };
  await saveSequence(sequence, opts?.createOnly ? { createOnly: true } : undefined);
  return sequence;
}

/** シーケンスを削除 */
export async function deleteSequence(sequenceId: string): Promise<void> {
  await requireBackend().deleteSequence(sequenceId);
}

interface CommitSequencesDeps {
  loadProject: typeof loadProject;
  saveProject: typeof saveProject;
  deleteSequence: typeof deleteSequence;
}

export async function commitSequences(
  { itemsInOrder, deletedIds }: { itemsInOrder: SequenceEntry[]; deletedIds: string[] },
  deps: CommitSequencesDeps = { loadProject, saveProject, deleteSequence },
): Promise<void> {
  const project = await deps.loadProject();
  const deletedSet = new Set(deletedIds);
  const orderMap = new Map(itemsInOrder.map((s, i) => [s.id, i]));
  project.sequences = (project.sequences ?? [])
    .filter((s) => !deletedSet.has(s.id))
    .sort((a, b) => (orderMap.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (orderMap.get(b.id) ?? Number.MAX_SAFE_INTEGER))
    .map((s, i) => ({ ...s, no: i + 1 }));
  await deps.saveProject(project);
  for (const id of deletedIds) {
    await deps.deleteSequence(id);
  }
}

// ─── 内部 ────────────────────────────────────────────────────────────────

async function syncSequenceMeta(sequence: Sequence): Promise<void> {
  const project = await loadProject();
  if (!project.sequences) project.sequences = [];

  const idx = project.sequences.findIndex((s) => s.id === sequence.id);
  const meta: SequenceEntry = {
    id: sequence.id,
    no: idx >= 0 ? project.sequences[idx].no : nextNo(project.sequences),
    name: sequence.name,
    physicalName: sequence.physicalName,
    conventionRef: sequence.conventionRef,
    updatedAt: sequence.updatedAt,
    maturity: sequence.maturity,
  };

  if (idx >= 0) {
    project.sequences[idx] = meta;
  } else {
    project.sequences.push(meta);
  }
  project.sequences = renumber(project.sequences);
  await saveProject(project);
}
