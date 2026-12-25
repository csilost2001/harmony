/**
 * erLayoutStore.ts (v3, #556)
 * ER 図レイアウトの永続化ストア。
 *
 * - data/er-layout.json (単一ファイル、v3 schema 準拠)
 * - $schema 属性で v3 schema 参照を保存
 * - view-mode preview cache: v3-er-layout-preview (positions のみ)
 */
import type { ErLayout, Timestamp } from "../types/v3";

export interface ErLayoutStorageBackend {
  loadErLayout(): Promise<unknown>;
  /** base: 書く側が読んだときの全体 (あれば、backend は読んだときから変えた所だけを書く。#1831) */
  saveErLayout(data: unknown, base?: unknown): Promise<void>;
}

let _backend: ErLayoutStorageBackend | null = null;

export function setErLayoutStorageBackend(b: ErLayoutStorageBackend | null): void {
  _backend = b;
}

function requireBackend(): ErLayoutStorageBackend {
  if (!_backend) {
    throw new Error("ER レイアウトの保存には backend 接続が必要です。backend (port 5179) を起動してください。");
  }
  return _backend;
}

// ─── view-mode preview cache (per-browser) ───────────────────────────────

const ER_LAYOUT_PREVIEW_KEY = "v3-er-layout-preview";

const ER_LAYOUT_SCHEMA_REF = "../schemas/v3/er-layout.v3.schema.json";

function nowTs(): Timestamp {
  return new Date().toISOString() as Timestamp;
}

function createEmptyLayout(): ErLayout {
  return {
    $schema: ER_LAYOUT_SCHEMA_REF,
    positions: {},
    logicalRelations: [],
    updatedAt: nowTs(),
  };
}

// ─── 公開 API ────────────────────────────────────────────────────────────

export async function loadErLayout(): Promise<ErLayout> {
  const data = await requireBackend().loadErLayout();
  canonicalBase = data ? structuredClone(data) as ErLayout : undefined;
  const canonical = data ? data as ErLayout : createEmptyLayout();
  const preview = loadErLayoutPreview();
  if (!preview) return canonical;
  return {
    ...canonical,
    positions: { ...canonical.positions, ...preview.positions },
  };
}

export function loadErLayoutPreview(): Pick<ErLayout, "positions"> | null {
  const raw = localStorage.getItem(ER_LAYOUT_PREVIEW_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ErLayout>;
    return { positions: parsed.positions ?? {} };
  } catch {
    return null;
  }
}

export function saveErLayoutPreview(layout: Pick<ErLayout, "positions">): void {
  try {
    localStorage.setItem(ER_LAYOUT_PREVIEW_KEY, JSON.stringify({ positions: layout.positions ?? {} }));
  } catch { /* ignore */ }
}

export function clearErLayoutPreview(): void {
  try {
    localStorage.removeItem(ER_LAYOUT_PREVIEW_KEY);
  } catch { /* ignore */ }
}

/** いまの原本の配置を読むだけ (保存の base を変えない。上書き確認の窓に、消えるものを出すため。#1831) */
export async function peekErLayout(): Promise<ErLayout | null> {
  const data = await requireBackend().loadErLayout();
  return data ? data as ErLayout : null;
}

/**
 * ER 図を最後に読んだ・保存したときの全体 (保存の base に添える。#1831)。ER 図の画面は 1 つなので、ここに 1 つ持つ。
 * 読んだときの全体が分からない (読む前の保存) ときは undefined (backend は渡した全体で置き換える)
 */
let canonicalBase: ErLayout | undefined;

export async function loadErLayoutCanonical(): Promise<ErLayout> {
  const data = await requireBackend().loadErLayout();
  canonicalBase = data ? structuredClone(data) as ErLayout : undefined;
  if (data) return data as ErLayout;
  return createEmptyLayout();
}

/**
 * ER 図の配置を保存する。読んだときの全体を添え、読んだときから変えた所だけを書く (#1831)。
 * opts.overwrite (上書き確認で「上書きする」を選んだとき): 添えずに、渡した全体で置き換える (人の配置を、そのまま書く)
 */
export async function saveErLayoutCanonical(layout: ErLayout, opts: { overwrite?: boolean } = {}): Promise<void> {
  // $schema は spread 後に明示的に上書きして、旧 v1/v2 由来の $schema を必ず v3 ref に書き換える。
  const toSave: ErLayout = { ...layout, $schema: ER_LAYOUT_SCHEMA_REF, updatedAt: nowTs() };
  // 読んだときから変えたテーブルの位置・関連だけを書く (読んだあとに AI・ほかの人が動かした箱を、古い全体で戻さない)
  await requireBackend().saveErLayout(toSave, opts.overwrite ? undefined : canonicalBase);
  canonicalBase = structuredClone(toSave);
  clearErLayoutPreview();
}

export async function saveErLayout(layout: ErLayout): Promise<void> {
  await saveErLayoutCanonical(layout);
}
