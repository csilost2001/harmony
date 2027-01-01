import type {
  GenericDefinition,
  GenericDefinitionKind,
  GenericDefinitionSummary,
  GenericDefinitionTarget,
} from "../types/v3";

function kindSchemaRef(kind: GenericDefinitionKind): string {
  return `../../schemas/v3/generic-definitions/${kind}.v3.schema.json`;
}

export interface GenericDefinitionStorageBackend {
  listAll(kind: GenericDefinitionKind): Promise<unknown[]>;
  load(kind: GenericDefinitionKind, name: string): Promise<unknown>;
  save(kind: GenericDefinitionKind, name: string, data: unknown): Promise<void>;
  delete(kind: GenericDefinitionKind, name: string): Promise<void>;
}

let _backend: GenericDefinitionStorageBackend | null = null;

export function setGenericDefinitionStorageBackend(b: GenericDefinitionStorageBackend | null): void {
  _backend = b;
}

function requireBackend(): GenericDefinitionStorageBackend {
  if (!_backend) {
    throw new Error("genericDefinitionStore: backend が初期化されていません (wsBridge 未接続)");
  }
  return _backend;
}

function toSummary(raw: unknown): GenericDefinitionSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  if (typeof d.kind !== "string" || typeof d.name !== "string" || typeof d.purpose !== "string") {
    return null;
  }
  return {
    kind: d.kind as GenericDefinitionKind,
    name: d.name as string,
    purpose: d.purpose as string,
    targets: Array.isArray(d.targets) ? (d.targets as GenericDefinitionTarget[]) : [],
    fieldCount: Array.isArray(d.fields) ? d.fields.length : 0,
  };
}

export async function listGenericDefinitions(kind: GenericDefinitionKind): Promise<GenericDefinitionSummary[]> {
  const all = await requireBackend().listAll(kind);
  return all.map(toSummary).filter((s): s is GenericDefinitionSummary => s !== null);
}

/** その種類の定義を、中身ごと全部読む (見た目の決めごとのように、一覧の要約では足りない種類のため。#1859) */
export async function listAllGenericDefinitionsRaw(kind: GenericDefinitionKind): Promise<unknown[]> {
  return requireBackend().listAll(kind);
}

export async function loadGenericDefinition(
  kind: GenericDefinitionKind,
  name: string,
): Promise<GenericDefinition | null> {
  return (await requireBackend().load(kind, name)) as GenericDefinition | null;
}

/**
 * この画面の中で汎用定義を保存・削除したときの知らせ (#1859)。backend の知らせ (genericDefinitionChanged) は、
 * 一覧からの保存・削除では保存した画面自身に届かないため、同じ画面で開いている画面デザイナの見本が読み直せるよう、ここでも知らせる
 */
type LocalChangeListener = (kind: GenericDefinitionKind, name: string) => void;
const localChangeListeners = new Set<LocalChangeListener>();
export function onLocalGenericDefinitionChange(fn: LocalChangeListener): () => void {
  localChangeListeners.add(fn);
  return () => { localChangeListeners.delete(fn); };
}
const notifyLocalChange = (kind: GenericDefinitionKind, name: string) => { for (const fn of [...localChangeListeners]) fn(kind, name); };

export async function saveGenericDefinition(definition: GenericDefinition): Promise<void> {
  const toSave: GenericDefinition = {
    ...definition,
    $schema: kindSchemaRef(definition.kind),
  };
  await requireBackend().save(definition.kind, definition.name, toSave);
  notifyLocalChange(definition.kind, definition.name);
}

export async function deleteGenericDefinition(kind: GenericDefinitionKind, name: string): Promise<void> {
  await requireBackend().delete(kind, name);
  notifyLocalChange(kind, name);
}

export function createGenericDefinitionTemplate(params: {
  kind: GenericDefinitionKind;
  name: string;
  purpose: string;
  responsibilities: string[];
  targets: GenericDefinitionTarget[];
}): GenericDefinition {
  return {
    $schema: kindSchemaRef(params.kind),
    kind: params.kind,
    name: params.name,
    purpose: params.purpose,
    responsibilities: params.responsibilities,
    targets: params.targets,
  };
}
