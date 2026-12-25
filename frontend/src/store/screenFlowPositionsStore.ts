/**
 * screenFlowPositionsStore.ts (v3 Phase 3-β、#561)
 * 画面フロー UI 座標の永続化ストア。
 *
 * - `<dataDir>/screen-flow-positions.json` (単一ファイル、v3 schema 準拠)
 * - $schema 属性で v3 schema 参照を保存
 * - view-mode preview cache: `v3-screen-flow-positions-preview` (positions のみ)
 *
 * 業務情報 (Screen entity / ScreenTransitionEntry / ScreenGroupEntry) は
 * harmony.json + <dataDir>/screens/<id>.json で管理する。本 store は UI 座標のみ。
 */
import { shareInflight } from "../utils/sharedInflight";
import type { Position, ScreenFlowPositions, Timestamp, TransitionLayout } from "../types/v3";

export interface ScreenFlowPositionsStorageBackend {
  loadScreenFlowPositions(): Promise<unknown>;
  /** base: 書く側が読んだときの全体 (あれば、backend は読んだときから変えた所だけを書く。#1831) */
  saveScreenFlowPositions(data: unknown, base?: unknown): Promise<void>;
}

let _backend: ScreenFlowPositionsStorageBackend | null = null;

export function setScreenFlowPositionsStorageBackend(b: ScreenFlowPositionsStorageBackend | null): void {
  _backend = b;
}

function requireBackend(): ScreenFlowPositionsStorageBackend {
  if (!_backend) {
    throw new Error("画面フローレイアウトの保存には backend 接続が必要です。backend (port 5179) を起動してください。");
  }
  return _backend;
}

const SCREEN_FLOW_POSITIONS_PREVIEW_KEY = "v3-screen-flow-positions-preview";
const SCREEN_FLOW_POSITIONS_SCHEMA_REF = "../schemas/v3/screen-flow-positions.v3.schema.json";

function nowTs(): Timestamp {
  return new Date().toISOString() as Timestamp;
}

function createEmptyLayout(): ScreenFlowPositions {
  return {
    $schema: SCREEN_FLOW_POSITIONS_SCHEMA_REF,
    positions: {},
    transitions: {},
    updatedAt: nowTs(),
  };
}

/** 同時に出た読み出しを 1 回にまとめる (utils/sharedInflight.ts) */
const readPositionsShared = shareInflight(() => requireBackend().loadScreenFlowPositions());

export async function loadScreenFlowPositions(): Promise<ScreenFlowPositions> {
  return (await loadScreenFlowPositionsWithBase()).layout;
}

/** 配置 (画面に出す。プレビューの位置を重ねたもの) と、読んだときの全体 (保存の base に添える。プレビューを重ねない写し) */
export async function loadScreenFlowPositionsWithBase(): Promise<{ layout: ScreenFlowPositions; base: ScreenFlowPositions | undefined }> {
  const data = await readPositionsShared();
  const base = data ? structuredClone(data) as ScreenFlowPositions : undefined;
  return { layout: mergePreview(data ? data as ScreenFlowPositions : createEmptyLayout()), base };
}

function mergePreview(canonical: ScreenFlowPositions): ScreenFlowPositions {
  const preview = loadScreenFlowPositionsPreview();
  if (!preview) return canonical;
  return {
    ...canonical,
    positions: { ...canonical.positions, ...preview.positions },
  };
}

export function loadScreenFlowPositionsPreview(): Pick<ScreenFlowPositions, "positions"> | null {
  const raw = localStorage.getItem(SCREEN_FLOW_POSITIONS_PREVIEW_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ScreenFlowPositions>;
    return { positions: parsed.positions ?? {} };
  } catch {
    return null;
  }
}

export function saveScreenFlowPositionsPreview(layout: Pick<ScreenFlowPositions, "positions">): void {
  try {
    localStorage.setItem(SCREEN_FLOW_POSITIONS_PREVIEW_KEY, JSON.stringify({ positions: layout.positions ?? {} }));
  } catch { /* ignore */ }
}

export function clearScreenFlowPositionsPreview(): void {
  try {
    localStorage.removeItem(SCREEN_FLOW_POSITIONS_PREVIEW_KEY);
  } catch { /* ignore */ }
}

export async function loadScreenFlowPositionsCanonical(): Promise<ScreenFlowPositions> {
  const data = await readPositionsShared();
  if (data) return data as ScreenFlowPositions;
  return createEmptyLayout();
}

/**
 * 画面フローの配置を保存する。base は、この配置を読んだときの全体 (backend は、読んだときから変えた画面・グループ・線だけを書く。
 * 読んだあとに AI やほかの人が動かした箱を、古い配置で戻さない。#1831)。無ければ渡した全体で置き換える
 */
export async function saveScreenFlowPositionsCanonical(layout: ScreenFlowPositions, base?: ScreenFlowPositions): Promise<void> {
  readPositionsShared.invalidate();
  const toSave: ScreenFlowPositions = {
    ...layout,
    $schema: SCREEN_FLOW_POSITIONS_SCHEMA_REF,
    // 更新日時は、ファイルを作ったときの値のまま (箱を動かすたびに進めない。#1827。backend の書き込みも同じ決まり)
    updatedAt: layout.updatedAt || nowTs(),
  };
  await requireBackend().saveScreenFlowPositions(toSave, base);
  clearScreenFlowPositionsPreview();
}

export async function saveScreenFlowPositions(layout: ScreenFlowPositions, base?: ScreenFlowPositions): Promise<void> {
  await saveScreenFlowPositionsCanonical(layout, base);
}

/** entity ID (screen/group) の Position を取得 (未登録なら undefined)。 */
export function getPosition(layout: ScreenFlowPositions, id: string): Position | undefined {
  return layout.positions[id];
}

/** entity ID の Position を上書き。 */
export function setPosition(layout: ScreenFlowPositions, id: string, pos: Position): ScreenFlowPositions {
  return {
    ...layout,
    positions: { ...layout.positions, [id]: pos },
  };
}

/** entity ID の Position を削除 (画面/グループ削除時)。 */
export function removePosition(layout: ScreenFlowPositions, id: string): ScreenFlowPositions {
  if (!(id in layout.positions)) return layout;
  const next = { ...layout.positions };
  delete next[id];
  return { ...layout, positions: next };
}

/** transition ID の TransitionLayout を上書き。 */
export function setTransitionLayout(
  layout: ScreenFlowPositions,
  id: string,
  tl: TransitionLayout,
): ScreenFlowPositions {
  return {
    ...layout,
    transitions: { ...(layout.transitions ?? {}), [id]: tl },
  };
}

/** transition ID の TransitionLayout を削除。 */
export function removeTransitionLayout(layout: ScreenFlowPositions, id: string): ScreenFlowPositions {
  if (!layout.transitions || !(id in layout.transitions)) return layout;
  const next = { ...layout.transitions };
  delete next[id];
  return { ...layout, transitions: next };
}
