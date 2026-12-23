/**
 * 画面項目 ID のリネーム処理 (#332)。
 *
 * - screen-items JSON の `id` フィールドを更新
 * - 画面 HTML (GrapesJS JSON 内の name/id 属性) を更新
 * - 業務部品の木 (layout) の itemRef と、独自部品の差し込み値 (画面項目) を更新
 * - 同じ画面のイベントの参照 (渡す値・効果の `@this.item.<旧>` / `@screen.<この画面>.item.<旧>`・効果の対象) を更新 (#1775)
 * - 全処理フローの `screenItemRef.itemId` を更新
 */
import { renameEventItemRefs, renameLayoutItemRefs, renameNavItemRefs, renameStreamTargets, type LayoutComponentDef, type LayoutNode } from "@harmony/shared";
import {
  readScreenItems,
  writeScreenItems,
  readScreen,
  writeScreen,
  readScreenEntity,
  writeScreenEntity,
  readLayoutComponents,
  listProcessFlows,
  readProcessFlow,
  writeProcessFlow,
} from "./projectStorage.js";

// JS 識別子として有効かチェック
const JS_IDENTIFIER_RE = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;

const JS_RESERVED = new Set([
  "break","case","catch","class","const","continue","debugger","default",
  "delete","do","else","export","extends","false","finally","for",
  "function","if","import","in","instanceof","let","new","null","return",
  "static","super","switch","this","throw","true","try","typeof","var",
  "void","while","with","yield","enum","await","implements","package",
  "protected","interface","private","public",
]);

export interface CheckRefsResult {
  affectedProcessFlows: Array<{ id: string; name: string; refCount: number }>;
  totalRefs: number;
}

export interface RenameResult {
  screenItemsUpdated: boolean;
  screenHtmlUpdated: boolean;
  /** 業務部品の木 (layout) の参照を更新したか */
  layoutUpdated: boolean;
  processFlowsUpdated: string[];
  refsRenamed: number;
  warnings: string[];
}

// ── 参照カウント (変更なし) ──────────────────────────────────────────────

function countRefsInValue(val: unknown, screenId: string, itemId: string): number {
  if (!val || typeof val !== "object") return 0;
  if (Array.isArray(val)) {
    return val.reduce<number>((s, v) => s + countRefsInValue(v, screenId, itemId), 0);
  }
  const obj = val as Record<string, unknown>;
  const ref = obj.screenItemRef as Record<string, unknown> | undefined;
  if (ref && ref.screenId === screenId && ref.itemId === itemId) {
    return 1;
  }
  return Object.values(obj).reduce<number>((s, v) => s + countRefsInValue(v, screenId, itemId), 0);
}

export async function checkScreenItemRefs(screenId: string, itemId: string, root: string): Promise<CheckRefsResult> {
  const ags = (await listProcessFlows(root)) as Array<{ id: string; name: string }>;
  const affected: Array<{ id: string; name: string; refCount: number }> = [];
  let totalRefs = 0;
  for (const agMeta of ags) {
    const ag = await readProcessFlow(agMeta.id, root);
    if (!ag) continue;
    const count = countRefsInValue(ag, screenId, itemId);
    if (count > 0) {
      affected.push({ id: agMeta.id, name: agMeta.name ?? agMeta.id, refCount: count });
      totalRefs += count;
    }
  }
  return { affectedProcessFlows: affected, totalRefs };
}

// ── 処理フロー内の参照リネーム ──────────────────────────────────

function renameRefsInValue(
  val: unknown,
  screenId: string,
  oldId: string,
  newId: string,
): { updated: unknown; count: number } {
  if (!val || typeof val !== "object") return { updated: val, count: 0 };

  if (Array.isArray(val)) {
    let total = 0;
    const arr = val.map((v) => {
      const r = renameRefsInValue(v, screenId, oldId, newId);
      total += r.count;
      return r.updated;
    });
    return { updated: arr, count: total };
  }

  const obj = val as Record<string, unknown>;
  let total = 0;
  const result: Record<string, unknown> = {};

  for (const [key, v] of Object.entries(obj)) {
    if (
      key === "screenItemRef" &&
      v && typeof v === "object" &&
      (v as Record<string, unknown>).screenId === screenId &&
      (v as Record<string, unknown>).itemId === oldId
    ) {
      result[key] = { ...(v as Record<string, unknown>), itemId: newId };
      total++;
    } else {
      const r = renameRefsInValue(v, screenId, oldId, newId);
      result[key] = r.updated;
      total += r.count;
    }
  }

  return { updated: result, count: total };
}

// ── 画面 HTML (GrapesJS JSON) 内のリネーム ──────────────────────────────

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// 二重引用符・単引用符の両形式に対応。クォートなし属性 (name=value) は未対応
// (GrapesJS は常に引用符付きで出力するため実用上問題なし)
function renameAttrInHtml(html: string, oldId: string, newId: string): { html: string; changed: boolean } {
  const esc = escapeRegex(oldId);
  let changed = false;
  let result = html;
  for (const attr of ["name", "id"]) {
    result = result.replace(
      new RegExp(`(\\b${attr}=["'])${esc}(["'])`, "g"),
      (_, p1, p2) => { changed = true; return `${p1}${newId}${p2}`; },
    );
  }
  return { html: result, changed };
}

function renameInScreenValue(val: unknown, oldId: string, newId: string): { updated: unknown; changed: boolean } {
  if (typeof val === "string") {
    const r = renameAttrInHtml(val, oldId, newId);
    return { updated: r.html, changed: r.changed };
  }
  if (Array.isArray(val)) {
    let changed = false;
    const arr = val.map((v) => {
      const r = renameInScreenValue(v, oldId, newId);
      if (r.changed) changed = true;
      return r.updated;
    });
    return { updated: arr, changed };
  }
  if (val && typeof val === "object") {
    const obj = val as Record<string, unknown>;
    let changed = false;
    const result: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(obj)) {
      // GrapesJS component attributes オブジェクトを直接操作
      if (key === "attributes" && v && typeof v === "object" && !Array.isArray(v)) {
        const attrs = v as Record<string, unknown>;
        const newAttrs = { ...attrs };
        if (attrs.name === oldId) { newAttrs.name = newId; changed = true; }
        if (attrs.id === oldId)   { newAttrs.id   = newId; changed = true; }
        result[key] = newAttrs;
      } else {
        const r = renameInScreenValue(v, oldId, newId);
        if (r.changed) changed = true;
        result[key] = r.updated;
      }
    }
    return { updated: result, changed };
  }
  return { updated: val, changed: false };
}

// ── 複数 ID の一括 AG 参照更新 ──────────────────────────────────────────

/**
 * mapping の全エントリに対して処理フロー内の screenItemRef.itemId を更新する。
 * screen-items ファイルや画面 HTML は触らない (browser-first パスで使用)。
 */
export async function updateProcessFlowRefs(
  screenId: string,
  mapping: Record<string, string>,
  root: string,
): Promise<{ processFlowsUpdated: string[]; refsRenamed: number }> {
  const ags = (await listProcessFlows(root)) as Array<{ id: string; name: string }>;
  const updatedAgs: string[] = [];
  let refsRenamed = 0;

  for (const agMeta of ags) {
    const ag = await readProcessFlow(agMeta.id, root);
    if (!ag) continue;

    let current = ag as unknown;
    let count = 0;

    for (const [oldId, newId] of Object.entries(mapping)) {
      const r = renameRefsInValue(current, screenId, oldId, newId);
      count += r.count;
      current = r.updated;
    }

    if (count > 0) {
      (current as Record<string, unknown>).updatedAt = new Date().toISOString();
      await writeProcessFlow(agMeta.id, current, root);
      updatedAgs.push(agMeta.id);
      refsRenamed += count;
    }
  }

  return { processFlowsUpdated: updatedAgs, refsRenamed };
}

// ── 公開 API ────────────────────────────────────────────────────────────

export async function renameScreenItemId(
  screenId: string,
  oldId: string,
  newId: string,
  root: string,
): Promise<RenameResult> {
  const warnings: string[] = [];

  // バリデーション
  if (!oldId) throw new Error("oldId は必須です");
  if (!newId) throw new Error("newId は必須です");
  if (!JS_IDENTIFIER_RE.test(newId)) {
    throw new Error(
      `"${newId}" は有効な JS 識別子ではありません。英字/_/$で始まり、英数字/_/$のみ使用可能です。`,
    );
  }
  if (JS_RESERVED.has(newId)) {
    warnings.push(`"${newId}" は JS 予約語です。動作はしますが推奨しません。`);
  }

  // screen-items ファイルを読み込み
  const siFile = (await readScreenItems(screenId, root)) as {
    screenId: string;
    version: string;
    updatedAt: string;
    items: Array<{ id: string; [key: string]: unknown }>;
  } | null;
  if (!siFile) throw new Error(`画面項目ファイルが見つかりません: screenId=${screenId}`);

  const itemIdx = siFile.items.findIndex((item) => item.id === oldId);
  if (itemIdx < 0) throw new Error(`画面項目 "${oldId}" が見つかりません (screenId=${screenId})`);

  if (siFile.items.some((item) => item.id === newId)) {
    throw new Error(`ID "${newId}" は既に同じ画面内で使用されています`);
  }

  // 1. screen-items JSON を更新
  siFile.items[itemIdx].id = newId;
  siFile.updatedAt = new Date().toISOString();
  await writeScreenItems(screenId, siFile, root);

  // 1b. 業務部品の木 (layout) の itemRef と、独自部品の差し込み値 (画面項目) を更新
  let layoutUpdated = false;
  const entity = (await readScreenEntity(screenId, root)) as { layout?: { version: 1; nodes: LayoutNode[] } } & Record<string, unknown> | null;
  if (entity) {
    let next: Record<string, unknown> = entity;
    if (entity.layout && Array.isArray(entity.layout.nodes)) {
      const defs = (await readLayoutComponents(root)).components as unknown as LayoutComponentDef[];
      const { nodes, count } = renameLayoutItemRefs(entity.layout.nodes, { [oldId]: newId }, defs);
      if (count > 0) { next = { ...next, layout: { ...entity.layout, nodes } }; layoutUpdated = true; }
    }
    // 画面の流しの置き換え先 (#1635 の 2 段目)
    const st = renameStreamTargets(entity.stream, { [oldId]: newId });
    if (st.count > 0) { next = { ...next, stream: st.stream }; layoutUpdated = true; }
    // リンクの引数・一覧の行のリンクの @item.<旧> (#1650)
    const nav = renameNavItemRefs(next as { items?: unknown; layout?: unknown }, oldId, newId);
    if (nav.count > 0) { next = nav.screen as Record<string, unknown>; layoutUpdated = true; }
    // 同じ画面のイベントの参照 (#1775)。画面の ID と uuid のどちらで名指していても付け替える
    const ownIds = [screenId, typeof entity.uuid === "string" ? entity.uuid : ""].filter(Boolean);
    const ev = renameEventItemRefs(next as { items?: unknown }, ownIds, oldId, newId);
    if (ev.count > 0) { next = ev.screen as Record<string, unknown>; layoutUpdated = true; }
    if (next !== entity) await writeScreenEntity(screenId, { ...next, updatedAt: new Date().toISOString() }, root);
  }

  // 2. 画面 HTML (GrapesJS JSON) を更新
  let screenHtmlUpdated = false;
  const screenDoc = await readScreen(screenId, root);
  if (screenDoc) {
    const { updated, changed } = renameInScreenValue(screenDoc, oldId, newId);
    if (changed) {
      await writeScreen(screenId, updated, root);
      screenHtmlUpdated = true;
    }
  }

  // 3. 全処理フローの screenItemRef を更新
  const ags = (await listProcessFlows(root)) as Array<{ id: string; name: string }>;
  const updatedAgs: string[] = [];
  let refsRenamed = 0;
  for (const agMeta of ags) {
    const ag = await readProcessFlow(agMeta.id, root);
    if (!ag) continue;
    const { updated, count } = renameRefsInValue(ag, screenId, oldId, newId);
    if (count > 0) {
      (updated as Record<string, unknown>).updatedAt = new Date().toISOString();
      await writeProcessFlow(agMeta.id, updated, root);
      updatedAgs.push(agMeta.id);
      refsRenamed += count;
    }
  }

  return {
    screenItemsUpdated: true,
    screenHtmlUpdated,
    layoutUpdated,
    processFlowsUpdated: updatedAgs,
    refsRenamed,
    warnings,
  };
}
