/**
 * rename の補助関数 (値の走査・置換 / ファイルの読み書き / entity 種別ごとの read・id 書き換え)。
 * renameEntity.ts から #1611 で分けた (動きは変えていない。公開の export は renameEntity.ts から出し直す)。
 */
import { readScreenEntity, readTable, readProcessFlow, readSequence, readView, readViewDefinition, readPageLayout } from "./projectStorage.js";
import type { RenameEntityType } from "./renameTypes.js";
import { escapeJsonPointerToken } from "./renameCommon.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { guardedFileWrite, unlinkLocked } from "./writeExpectations.js";
import { SCALAR_REF_FIELDS, COMPOSITE_REF_FIELDS, ARRAY_REF_FIELDS, MAP_VALUE_REF_FIELDS } from "./renameEntityConsts.js";

// ── helpers ────────────────────────────────────────────────────────────────

/**
 * walk: 値 v 内の参照 (field 名一致 + 値一致) を再帰的に走査し、
 * onMatch(jsonPointer, oldValue) を呼ぶ + 必要に応じて値を newId に置換した copy を返す。
 *
 * - mutate しない (新 object/array を返す。input は変更されない)
 * - scalar field: `{ [fieldName]: oldId }` を発見したら置換
 * - composite ref: `{ [parent]: { ..., [sub]: oldId, ... } }` を発見したら置換
 */
type WalkOpts = {
  scalarFields: Set<string>;
  compositeFields: Array<{ parent: string; sub: string }>;
  arrayFields: Set<string>;
  mapValueFields: Set<string>;
  oldId: string;
  newId: string;
  onMatch: (jsonPointer: string, oldValue: string) => void;
};

export function walkAndReplace(value: unknown, pointer: string, opts: WalkOpts): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value !== "object") return value;

  if (Array.isArray(value)) {
    return value.map((v, i) => walkAndReplace(v, `${pointer}/${i}`, opts));
  }

  const obj = value as Record<string, unknown>;
  const result: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(obj)) {
    const childPointer = `${pointer}/${escapeJsonPointerToken(key)}`;
    // 初期データの行 (seed-data の rows) は値であって、参照ではない。キー名が tableId などでも、書き換えない
    if (pointer === "" && key === "rows" && obj.kind === "seed-data") { result[key] = v; continue; }

    // composite ref check: 親 field 名一致 + 内部の sub field 一致
    const composite = opts.compositeFields.find((c) => c.parent === key);
    if (composite && v && typeof v === "object" && !Array.isArray(v)) {
      const inner = v as Record<string, unknown>;
      if (inner[composite.sub] === opts.oldId) {
        // ヒット: sub field を置換
        // N-3 (Opus 独立レビュー #1298): 旧実装は composite ヒット後に `walkAndReplace(newInner, ...)`
        // を呼んでいたが、sub field 値は既に newId に置換済で scalar match を再発火させる余地は無く
        // (oldId とは一致しない)、他 field 走査は外側 entries loop で実施されないため再帰は redundant。
        // 直接 `{ ...inner, [sub]: newId }` を結果に格納する。
        opts.onMatch(`${childPointer}/${escapeJsonPointerToken(composite.sub)}`, opts.oldId);
        result[key] = { ...inner, [composite.sub]: opts.newId };
        continue;
      }
    }

    // Phase F M-3 (Codex): array<EntityId> 形の ref (View.dependencies / CdcStep.tableIds)
    if (opts.arrayFields.has(key) && Array.isArray(v)) {
      let arrayMutated = false;
      const newArr = v.map((item, i) => {
        if (typeof item === "string" && item === opts.oldId) {
          opts.onMatch(`${childPointer}/${i}`, opts.oldId);
          arrayMutated = true;
          return opts.newId;
        }
        return item;
      });
      // 配列内に sub-object が混在するケースは想定外 (schema 上 items=EntityId のみ) だが、
      // 安全策として置換が無ければ通常再帰で内部 sub-object を走査する余地を残す。
      if (arrayMutated) {
        result[key] = newArr;
        continue;
      }
    }

    // Phase F M-3 (Codex): object map で value が EntityId (PageLayout.assignments)
    if (opts.mapValueFields.has(key) && v && typeof v === "object" && !Array.isArray(v)) {
      const innerMap = v as Record<string, unknown>;
      let mapMutated = false;
      const newMap: Record<string, unknown> = {};
      for (const [mk, mv] of Object.entries(innerMap)) {
        if (typeof mv === "string" && mv === opts.oldId) {
          opts.onMatch(`${childPointer}/${escapeJsonPointerToken(mk)}`, opts.oldId);
          newMap[mk] = opts.newId;
          mapMutated = true;
        } else {
          newMap[mk] = mv;
        }
      }
      if (mapMutated) {
        result[key] = newMap;
        continue;
      }
    }

    // scalar field check: field 名一致 + 値一致 (string)
    if (opts.scalarFields.has(key) && typeof v === "string" && v === opts.oldId) {
      opts.onMatch(childPointer, opts.oldId);
      result[key] = opts.newId;
      continue;
    }

    // 通常再帰
    result[key] = walkAndReplace(v, childPointer, opts);
  }
  return result;
}

/** read raw file content (utf-8) — restore 用に bytes ではなく string を保持 */
/**
 * Phase J Nit N-3 (#1298 round 5 Opus N-3): byte-exact 比較は trailing newline / BOM /
 * format-on-save 等の cosmetic 差分で false positive を起こすため、JSON parse 後の
 * deep-equal で fuzzy match を行う。両方 parse 可なら structural equality、片方でも parse 不可なら
 * 通常の文字列比較に fallback。
 */
export function isContentEquivalent(a: string, b: string): boolean {
  if (a === b) return true;
  // 軽量 fallback: trailing whitespace / BOM strip + 再比較
  const stripA = a.replace(/^﻿/, "").trim();
  const stripB = b.replace(/^﻿/, "").trim();
  if (stripA === stripB) return true;
  // JSON parse 比較 (structural deep equal)
  try {
    const pa = JSON.parse(a);
    const pb = JSON.parse(b);
    return jsonDeepEqual(pa, pb);
  } catch {
    return false;
  }
}

function jsonDeepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  if (typeof a !== typeof b) return false;
  if (typeof a !== "object") return a === b;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!jsonDeepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  const aObj = a as Record<string, unknown>;
  const bObj = b as Record<string, unknown>;
  const ak = Object.keys(aObj).sort();
  const bk = Object.keys(bObj).sort();
  if (ak.length !== bk.length) return false;
  for (let i = 0; i < ak.length; i++) {
    if (ak[i] !== bk[i]) return false;
    if (!jsonDeepEqual(aObj[ak[i]], bObj[ak[i]])) return false;
  }
  return true;
}

export async function writeFileContent(absPath: string, content: string): Promise<void> {
  await fs.mkdir(path.dirname(absPath), { recursive: true });
  // 同じファイルへのほかの書き込み (MCP の置き換えの版の確かめを含む) と重ならないように、同じ鍵で書く (#1797)
  await guardedFileWrite(absPath, content, () => fs.writeFile(absPath, content, "utf-8"));
  // 読み出しの写し (一覧の要約・1 件 1 ファイルの遷移や配置など) に、このファイルを読み直す印を付ける (名前の同じファイルの中身だけを変えると、フォルダの状態は変わらない)
  await (await import("./registrySummaries.js")).noteOwnWrite(absPath);
}

async function tryUnlink(absPath: string): Promise<void> {
  try { await unlinkLocked(absPath, { backup: "best-effort" }); } catch { /* ignore */ }
}

/**
 * 旧ファイル削除 (strict)。Phase F M-6 (Codex 独立レビュー)。
 *
 * ENOENT (既に削除済 / 存在しない) のみ tolerant、それ以外の error (permission denied / I/O error 等) は
 * throw する。commit phase の旧ファイル削除に使用し、削除失敗時は同一 uuid file が複数残らないよう
 * 上位 catch で snapshot から完全 restore する。
 *
 * Test seam: `_setStrictUnlinkOverrideForTest()` で fault injection 可能 (`*  as fs` の namespace import
 * は vi.spyOn で差し替えできないため、module-level の差し替え seam を用意する)。
 */
let _strictUnlinkOverride: ((absPath: string) => Promise<void>) | null = null;

export async function strictUnlink(absPath: string): Promise<void> {
  if (_strictUnlinkOverride) {
    return _strictUnlinkOverride(absPath);
  }
  try {
    // 書き込みと同じ鍵で消す: 置き換えの道具が版を確かめてから書くまでの間に、改名の消しが割り込まない (#1797)
    await unlinkLocked(absPath);
  } catch (e) {
    const code = (e as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") return; // 既に存在しない: tolerant
    throw e;
  }
}

/** test-only: strictUnlink を fault inject 用に差し替える (test 終了時に null で reset 必須) */
export function _setStrictUnlinkOverrideForTest(
  override: ((absPath: string) => Promise<void>) | null,
): void {
  _strictUnlinkOverride = override;
}

export async function fileExists(absPath: string): Promise<boolean> {
  try { await fs.access(absPath); return true; } catch { return false; }
}

export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** dataRoot 相対 path 表示用 (snapshot/preview の filePath カラム表記) */
export function toRel(absPath: string, dataRoot: string): string {
  return path.relative(dataRoot, absPath).replace(/\\/g, "/");
}

// ── EntityType 別 read/write thin wrapper (uuid preserve のため) ──────────────

export async function readEntityRaw(
  entityType: RenameEntityType, id: string, root: string,
): Promise<unknown | null> {
  switch (entityType) {
    case "screen":         return readScreenEntity(id, root);
    case "table":          return readTable(id, root);
    case "processFlow":    return readProcessFlow(id, root);
    case "sequence":       return readSequence(id, root);
    case "view":           return readView(id, root);
    case "viewDefinition": return readViewDefinition(id, root);
    case "pageLayout":     return readPageLayout(id, root);
  }
}

/** entity の id を newId に書き換えた copy を返す。
 *
 * - ProcessFlow は **meta.id** を持つ (top-level id は schema 違反 — process-flow.v3.schema.json
 *   は `additionalProperties: false` で root を `meta` / `actions` 等に限定)。
 *   M-1/M-5 (Opus 独立レビュー): top-level `id` を付けず、meta.id を常時 set する。
 * - 他 6 entity (Screen / Table / Sequence / View / ViewDefinition / PageLayout) は
 *   EntityMeta を直接展開して top-level に `id` を持つ。
 */
export function withRewrittenId(entityType: RenameEntityType, data: unknown, newId: string): unknown {
  if (!data || typeof data !== "object") return data;
  const obj = data as Record<string, unknown>;
  if (entityType === "processFlow") {
    const baseMeta = obj.meta && typeof obj.meta === "object" && !Array.isArray(obj.meta)
      ? (obj.meta as Record<string, unknown>) : null;
    const meta = baseMeta ? { ...baseMeta, id: newId } : { id: newId };
    // top-level id を意図せず混入させない (process-flow.v3 schema: additionalProperties: false)
    const { id: _droppedTopLevelId, ...rest } = obj;
    void _droppedTopLevelId;
    return { ...rest, meta };
  }
  return { ...obj, id: newId };
}

/**
 * 主 entity 内の **自己参照** (例: Table の constraints[].referencedTableId が自己 id)
 * を newId に書き換えた copy を返す。Phase F M-4 (Codex 独立レビュー)。
 *
 * `withRewrittenId` は identity field (`id` / `meta.id`) のみ書き換え、自己 ref は触らない。
 * その後本関数で同じ rename 規約 (SCALAR / COMPOSITE / ARRAY / MAP) を適用して自己参照も rewrite する。
 *
 * 注: identity field は既に newId に確定しているため、walker (value === oldId のみ match) で
 * 二重置換されない。自己参照 (例: referencedTableId === oldId) のみが置換される。
 *
 * `pageLayout` の `processFlowId` (kind=pageLayout が ProcessFlow を参照) のような entity 跨り
 * 参照は ARRAY/MAP/COMPOSITE/SCALAR 全部 entity rename 対象 entityType に紐付くため、自己 entity 型
 * の rename ではマッチしない。
 */
export function rewriteSelfRefsInPrimary(
  entityType: RenameEntityType, data: unknown, oldId: string, newId: string,
): { rewritten: unknown; hits: number } {
  let hits = 0;
  const rewritten = walkAndReplace(data, "", {
    scalarFields: new Set(SCALAR_REF_FIELDS[entityType]),
    compositeFields: COMPOSITE_REF_FIELDS[entityType],
    arrayFields: new Set(ARRAY_REF_FIELDS[entityType]),
    mapValueFields: new Set(MAP_VALUE_REF_FIELDS[entityType]),
    oldId,
    newId,
    onMatch: () => { hits++; },
  });
  return { rewritten, hits };
}

/**
 * Phase I round 3+4 Nit N-1 (Opus round 4): entity data 内の identity field (id) を取得。
 * filename-id drift detection 用 (N-1)。
 *
 * - ProcessFlow: meta.id
 * - 他 6 entity: top-level id
 *
 * null を返すケース: data 形状不正、id field 不在 (旧 fixture 等)。null の場合は drift
 * check を skip する (誤検出回避)。
 */
export function extractIdentityForDriftCheck(entityType: RenameEntityType, data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  if (entityType === "processFlow") {
    const meta = obj.meta && typeof obj.meta === "object" && !Array.isArray(obj.meta)
      ? (obj.meta as Record<string, unknown>) : null;
    const id = meta?.id;
    return typeof id === "string" ? id : null;
  }
  const id = obj.id;
  return typeof id === "string" ? id : null;
}

/** entity から uuid を取得 (ProcessFlow は meta.uuid、それ以外は root.uuid) */
export function extractUuid(entityType: RenameEntityType, data: unknown): string | null {
  if (!data || typeof data !== "object") return null;
  const obj = data as Record<string, unknown>;
  if (entityType === "processFlow") {
    const meta = obj.meta && typeof obj.meta === "object" && !Array.isArray(obj.meta)
      ? (obj.meta as Record<string, unknown>) : null;
    const u = meta?.uuid;
    return typeof u === "string" && u.length > 0 ? u : null;
  }
  const u = obj.uuid;
  return typeof u === "string" && u.length > 0 ? u : null;
}


export function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
