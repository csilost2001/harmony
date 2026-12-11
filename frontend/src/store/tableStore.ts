/**
 * tableStore.ts (v3, #556)
 * テーブル設計書の永続化ストア。
 *
 * - <workspace>/<dataDir>/tables/<EntityId>.json (per-entity ファイル、ファイル名は kebab-case の EntityId)
 * - $schema 属性で v3 schema 参照を保存
 * - harmony.json の entities.tables (互換的に project.tables[]) で v3 TableEntry を管理
 * - RFC #1284 / #1332: id は EntityId (kebab-case)、不変識別子は別フィールド uuid (UUID v4) に保持
 */
import type {
  Table,
  TableEntry,
  TableId,
  Column,
  Index,
  Constraint,
  TriggerDefinition,
  DefaultDefinition,
  PhysicalName,
  DisplayName,
  LocalId,
  Timestamp,
  Uuid,
} from "../types/v3";
import { loadProject, saveProject } from "./flowStore";
import { generateFallbackEntityId } from "../utils/entityIdSuggestion";
import { generateUUID } from "../utils/uuid";
import { validateTable } from "../utils/tableValidation";
import type { ValidationError } from "../utils/actionValidation";
import { renumber, nextNo } from "../utils/listOrder";

// ─── ストレージバックエンド ──────────────────────────────────────────────

export interface TableStorageBackend {
  loadTable(tableId: string): Promise<unknown>;
  listAllTables?(): Promise<unknown[]>;
  saveTable(tableId: string, data: unknown): Promise<void>;
  deleteTable(tableId: string): Promise<void>;
}

let _backend: TableStorageBackend | null = null;

export function setTableStorageBackend(b: TableStorageBackend | null): void {
  _backend = b;
}

const TABLE_SCHEMA_REF = "../../schemas/v3/table.v3.schema.json";

function requireBackend(): TableStorageBackend {
  if (!_backend) {
    throw new Error("tableStore: backend が初期化されていません (wsBridge 未接続)");
  }
  return _backend;
}

function nowTs(): Timestamp {
  return new Date().toISOString() as Timestamp;
}

// ─── 公開 API ────────────────────────────────────────────────────────────

/**
 * Table 変更通知 (#1001)。`saveTable` / `deleteTable` / `commitTables` の成功後に emit される。
 *
 * mcpBridge の `tableChanged` broadcast は backend が `excludeClientId` で originating client
 * を除外するため、**同一 client 内の SPA 遷移先** (例: TableEditor で保存 → ViewDefinitionEditor)
 * では受け取れない。この local pubsub は同一 client 内の listener を即時に refresh させる。
 *
 * cross-client (他ブラウザ tab / 他ユーザー) の変更は引き続き mcpBridge.onBroadcast("tableChanged")
 * 経由で受け取る。両方を listen する hook を書くこと (例: ViewDefinitionEditor.useTableOptions)。
 */
export interface TableChangeEvent {
  tableId: TableId;
  /** true なら deleteTable 起因 */
  deleted?: boolean;
}

type TableChangeListener = (event: TableChangeEvent) => void;
const _tableChangeListeners = new Set<TableChangeListener>();

export function onTableChange(listener: TableChangeListener): () => void {
  _tableChangeListeners.add(listener);
  return () => { _tableChangeListeners.delete(listener); };
}

function _emitTableChange(event: TableChangeEvent): void {
  _tableChangeListeners.forEach((l) => {
    try { l(event); } catch (e) { console.error("[tableStore] listener error:", e); }
  });
}

/**
 * Phase J Must-fix E (#1298 round 4 Antigravity M-7): rename / undo 経路から呼ばれる
 * local pubsub 発火関数。handleRenameSuccess が同一 client 内の他コンポーネント
 * (FlowEditor / Dashboard 等の Table cache を持つ panel) を即時 invalidate するために使用。
 *
 * 旧実装は backend broadcast (`tableChanged`) のみに依存していたが、これは backend → frontend
 * の往復が必要で、同一 client 内の SPA 遷移先には届かないタイミング window があった。
 * 本 export で同期的に他コンポーネントへ反映される。
 */
export function _emitTableChangeForRename(event: TableChangeEvent): void {
  _emitTableChange(event);
}

/** テーブル一覧を取得 (harmony.json の TableEntry[]) */
export async function listTables(): Promise<TableEntry[]> {
  const project = await loadProject();
  return project.tables ?? [];
}

/** テーブル定義を読み込み (columns の no を配列順で補完) */
export async function loadTable(tableId: string): Promise<Table | null> {
  const raw = (await requireBackend().loadTable(tableId)) as Table | null;
  if (!raw) return null;
  // uuid 補完は backend (readEntityAndEnsureUuid) 責務。frontend では補完しない。
  // docs/spec/list-common.md §3.10: 読み込み時に no を配列順で補完
  raw.columns = renumber(raw.columns ?? []);
  return raw;
}

export async function loadAllTables(): Promise<Table[]> {
  const entries = await listTables();
  const entryIds = new Set(entries.map((entry) => entry.id));
  const backend = requireBackend();

  if (backend.listAllTables) {
    const all = (await backend.listAllTables()) as Table[];
    return all.filter((table) => entryIds.has(table.id));
  }

  return (await Promise.all(entries.map((entry) => loadTable(entry.id))))
    .filter((t): t is Table => t !== null);
}

export async function loadTableValidationMap(): Promise<Map<TableId, ValidationError[]>> {
  const tables = await loadAllTables();
  const validationMap = new Map<TableId, ValidationError[]>();

  for (const table of tables) {
    validationMap.set(table.id, validateTable(table, tables));
  }

  return validationMap;
}

/** テーブル定義を保存 (harmony.json の TableEntry も同期) */
export async function saveTable(table: Table): Promise<void> {
  // $schema は spread 後に明示的に上書きして、旧 v1/v2 由来の $schema を必ず v3 ref に書き換える。
  const toSave: Table = { ...table, $schema: TABLE_SCHEMA_REF, updatedAt: nowTs() };

  await requireBackend().saveTable(toSave.id, toSave);

  await syncTableMeta(toSave);

  _emitTableChange({ tableId: toSave.id });
}

/** テーブルを新規作成 */
export async function createTable(
  physicalName: PhysicalName,
  name: DisplayName,
  description?: string,
  category?: string,
  opts?: { id?: string },
): Promise<Table> {
  // RFC #1284 / #1297 I-5: UI 創成ダイアログから kebab-case id が渡される。
  // 渡されない programmatic path (ErDiagram inline create / 旧 test 等) は fallback。
  // 空文字 / whitespace-only も fallback に流す (S-1 defense-in-depth)。
  const ts = nowTs();
  const table: Table = {
    $schema: TABLE_SCHEMA_REF,
    id: ((opts?.id && opts.id.trim()) || generateFallbackEntityId("tbl")) as TableId,
    // RFC #1284 / Round 6 Phase B: uuid は不変識別子 (UUID v4)、創成時に発番。
    uuid: generateUUID() as Uuid,
    name,
    description,
    physicalName,
    category,
    columns: [],
    indexes: [],
    createdAt: ts,
    updatedAt: ts,
  };
  await saveTable(table);
  return table;
}

/** テーブルを削除 (per-file 削除 + harmony.json メタ削除) */
export async function deleteTable(tableId: string): Promise<void> {
  await requireBackend().deleteTable(tableId);
  _emitTableChange({ tableId: tableId as TableId, deleted: true });
}

interface CommitTablesDeps {
  loadProject: typeof loadProject;
  saveProject: typeof saveProject;
  deleteTable: typeof deleteTable;
}

export async function commitTables(
  { itemsInOrder, deletedIds }: { itemsInOrder: TableEntry[]; deletedIds: string[] },
  deps: CommitTablesDeps = { loadProject, saveProject, deleteTable },
): Promise<void> {
  const project = await deps.loadProject();
  const deletedSet = new Set(deletedIds);
  const orderMap = new Map(itemsInOrder.map((t, i) => [t.id, i]));
  project.tables = (project.tables ?? [])
    .filter((t) => !deletedSet.has(t.id))
    .sort((a, b) => (orderMap.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (orderMap.get(b.id) ?? Number.MAX_SAFE_INTEGER))
    .map((t, i) => ({ ...t, no: i + 1 }));
  await deps.saveProject(project);
  for (const id of deletedIds) {
    await deps.deleteTable(id);
  }
}

// ─── カラム操作 (Table mutate ヘルパー) ──────────────────────────────────

/** カラムを追加 (column.id は LocalId 形式で `col-NN` 採番) */
/**
 * 新しいカラムに付ける ID を count 個決める (既存と重ならない `col-NN`。addColumn が振るものと同じ形)。
 * 画面の追加の操作は、状態の更新関数の外で ID を先に決めてから addColumn に渡す。更新関数は、ほかの更新が
 * 待っていると描画のときまで遅れて呼ばれるので、中で決めた ID を外で読むと空のままになる (#1627)
 */
export function nextColumnIds(columns: ReadonlyArray<{ id: string }>, count = 1): string[] {
  const taken = new Set(columns.map((c) => c.id as string));
  const out: string[] = [];
  let n = columns.length + 1;
  while (out.length < count) {
    const id = `col-${String(n).padStart(2, "0")}`;
    if (!taken.has(id)) { out.push(id); taken.add(id); }
    n++;
  }
  return out;
}

export function addColumn(
  table: Table,
  partial?: Partial<Column>,
): Column {
  // id は、すでにあるカラムと重ならないものにする (複製で元の id が渡されても、新しい id を振る)
  const taken = new Set(table.columns.map((c) => c.id as string));
  let n = table.columns.length + 1;
  let id = partial?.id && !taken.has(partial.id) ? partial.id : `col-${String(n).padStart(2, "0")}`;
  while (taken.has(id)) { n++; id = `col-${String(n).padStart(2, "0")}`; }
  const col: Column = {
    id: id as LocalId,
    no: nextNo(table.columns),
    physicalName: (partial?.physicalName ?? "new_column") as PhysicalName,
    name: (partial?.name ?? "新規カラム") as DisplayName,
    dataType: partial?.dataType ?? "VARCHAR",
    length: partial?.length,
    scale: partial?.scale,
    notNull: partial?.notNull,
    primaryKey: partial?.primaryKey,
    unique: partial?.unique,
    defaultValue: partial?.defaultValue,
    autoIncrement: partial?.autoIncrement,
    comment: partial?.comment,
  };
  table.columns.push(col);
  table.columns = renumber(table.columns);
  return col;
}

/** カラムを削除 (Index / Constraint / Default の columnId 参照も連動削除) */
export function removeColumn(table: Table, columnId: string): void {
  const idx = table.columns.findIndex((c) => c.id === columnId);
  if (idx < 0) return;
  table.columns.splice(idx, 1);
  table.columns = renumber(table.columns);
  // Index の columnId 参照を削除、空 Index は削除
  table.indexes = (table.indexes ?? [])
    .map((i) => ({ ...i, columns: i.columns.filter((ic) => ic.columnId !== columnId) }))
    .filter((i) => i.columns.length > 0);
  // Constraint の columnIds 参照を削除、空 Constraint は削除
  table.constraints = (table.constraints ?? [])
    .map((c) => {
      if (c.kind === "unique" || c.kind === "foreignKey") {
        return { ...c, columnIds: c.columnIds.filter((id) => id !== columnId) };
      }
      return c;
    })
    .filter((c) => c.kind === "check" || c.columnIds.length > 0) as Constraint[];
  // Default の columnId が一致するものを削除
  table.defaults = (table.defaults ?? []).filter((d) => d.columnId !== columnId);
}

// ─── インデックス操作 ───────────────────────────────────────────────────

export function addIndex(table: Table, partial?: Partial<Index>): Index {
  const n = (table.indexes ?? []).length + 1;
  const idx: Index = {
    id: (partial?.id ?? `idx-${String(n).padStart(2, "0")}`) as LocalId,
    physicalName: (partial?.physicalName ?? `idx_${table.physicalName}_${n}`) as PhysicalName,
    columns: partial?.columns ?? [],
    unique: partial?.unique,
    method: partial?.method,
    where: partial?.where,
    description: partial?.description,
  };
  table.indexes = [...(table.indexes ?? []), idx];
  return idx;
}

export function removeIndex(table: Table, indexId: string): void {
  table.indexes = (table.indexes ?? []).filter((i) => i.id !== indexId);
}

// ─── 制約操作 ───────────────────────────────────────────────────────────

export function addConstraint(
  table: Table,
  constraint: Omit<Constraint, "id">,
): Constraint {
  const n = (table.constraints ?? []).length + 1;
  const c = { id: `con-${String(n).padStart(2, "0")}` as LocalId, ...constraint } as Constraint;
  table.constraints = [...(table.constraints ?? []), c];
  return c;
}

export function removeConstraint(table: Table, constraintId: string): void {
  table.constraints = (table.constraints ?? []).filter((c) => c.id !== constraintId);
}

// ─── DEFAULT 値操作 ─────────────────────────────────────────────────────

export function addDefault(table: Table, def: DefaultDefinition): void {
  table.defaults = [...(table.defaults ?? []), def];
}

export function removeDefault(table: Table, columnId: string): void {
  table.defaults = (table.defaults ?? []).filter((d) => d.columnId !== columnId);
}

// ─── トリガー操作 ───────────────────────────────────────────────────────

export function addTrigger(
  table: Table,
  partial?: Partial<TriggerDefinition>,
): TriggerDefinition {
  const n = (table.triggers ?? []).length + 1;
  const t: TriggerDefinition = {
    id: (partial?.id ?? `trg-${String(n).padStart(2, "0")}`) as LocalId,
    physicalName: (partial?.physicalName ?? `trg_${table.physicalName}_${n}`) as PhysicalName,
    timing: partial?.timing ?? "BEFORE",
    events: partial?.events ?? ["INSERT"],
    whenCondition: partial?.whenCondition,
    body: partial?.body ?? "",
    description: partial?.description,
  };
  table.triggers = [...(table.triggers ?? []), t];
  return t;
}

export function removeTrigger(table: Table, triggerId: string): void {
  table.triggers = (table.triggers ?? []).filter((t) => t.id !== triggerId);
}

// ─── 並び替え ───────────────────────────────────────────────────────────

/** テーブル一覧の並び順を変更 (project.tables の物理順) */
export async function reorderTables(fromIndex: number, toIndex: number): Promise<void> {
  const project = await loadProject();
  if (!project.tables) return;
  if (fromIndex < 0 || toIndex < 0) return;
  if (fromIndex >= project.tables.length || toIndex >= project.tables.length) return;
  if (fromIndex === toIndex) return;
  const [moved] = project.tables.splice(fromIndex, 1);
  project.tables.splice(toIndex, 0, moved);
  project.tables = renumber(project.tables);
  await saveProject(project);
}

// ─── 内部 ────────────────────────────────────────────────────────────────

/** harmony.json の TableEntry を同期 */
async function syncTableMeta(table: Table): Promise<void> {
  const project = await loadProject();
  if (!project.tables) project.tables = [];

  const idx = project.tables.findIndex((t) => t.id === table.id);
  const meta: TableEntry = {
    id: table.id,
    no: idx >= 0 ? project.tables[idx].no : nextNo(project.tables),
    name: table.name,
    physicalName: table.physicalName,
    category: table.category,
    columnCount: table.columns.length,
    updatedAt: table.updatedAt,
    maturity: table.maturity,
  };

  if (idx >= 0) {
    project.tables[idx] = meta;
  } else {
    project.tables.push(meta);
  }
  project.tables = renumber(project.tables);
  await saveProject(project);
}
