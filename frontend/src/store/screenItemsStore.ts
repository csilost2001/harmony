import type { ScreenItem, ScreenId, Timestamp, ScreenLayout } from "../types/v3";
import type { ScreenStream } from "@harmony/shared";
import { applyScreenEditorSave, screenEditorDocumentFromScreen } from "@harmony/shared";
import { loadScreenEntity, saveScreenEntity } from "./screenStore";

export interface ScreenItemsDocument {
  screenId: ScreenId;
  updatedAt: Timestamp;
  items: ScreenItem[];
  /** 画面レイアウト (業務部品の木)。未移行の画面では undefined。 */
  layout?: ScreenLayout;
  /**
   * 画面を開いている間、表示する値を読み直す間隔 (秒、1 以上)。未指定は読み直さない (#1635)。
   * null は「消す」の印 (保存で原本から欄を取り除く)。欄が無い保存は原本の値を残す (backend の writeScreenItems)。
   */
  refreshIntervalSeconds?: number | null;
  /** 画面の流し (#1635 の 2 段目)。null は「消す」の印。欄が無い保存は原本の値を残す */
  stream?: ScreenStream | null;
}

const _cache = new Map<string, ScreenItemsDocument>();

function nowTs(): Timestamp {
  return new Date().toISOString() as Timestamp;
}

export function createEmptyScreenItems(screenId: string): ScreenItemsDocument {
  return {
    screenId: screenId as ScreenId,
    updatedAt: nowTs(),
    items: [],
  };
}

export function setItemsInCache(file: ScreenItemsDocument): void {
  _cache.set(file.screenId, { ...file, items: [...file.items] });
}


export function clearItemsFromCache(screenId: string): void {
  _cache.delete(screenId);
}

export async function loadScreenItems(screenId: string): Promise<ScreenItemsDocument> {
  const cached = _cache.get(screenId);
  if (cached) return {
    ...cached,
    items: [...cached.items],
  };

  const screen = await loadScreenEntity(screenId);
  // 読み方は shared の 1 か所 (画面の設計を 1 つにまとめた画面・backend と同じ。#1768)
  return screenEditorDocumentFromScreen(screen as unknown as Record<string, unknown>) as unknown as ScreenItemsDocument;
}

export async function saveScreenItems(file: ScreenItemsDocument): Promise<void> {
  const screen = await loadScreenEntity(file.screenId);
  // 重ね方は shared の 1 か所 (backend の writeScreenItems と同じ。今の画面が扱わない欄は原本のまま残る #1768)
  const next = applyScreenEditorSave(screen as unknown as Record<string, unknown>, file as unknown as Record<string, unknown>, nowTs()) as unknown as typeof screen;
  await saveScreenEntity(next);
  _cache.delete(file.screenId);
}

export async function deleteScreenItems(screenId: string): Promise<void> {
  const screen = await loadScreenEntity(screenId);
  await saveScreenEntity({
    ...screen,
    items: [],
    updatedAt: nowTs(),
  });
  _cache.delete(screenId);
}
