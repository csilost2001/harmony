/**
 * プロジェクト独自部品の保存の形 (2 つ) と、読み出しのまとめ方の決まり (#1801)。
 *
 * - 前の形 (single): `<データフォルダ>/layout-components.json` に全部 (`{ version: 1, components: [...] }`)。並びは配列の順
 * - 新しい形 (split): `<データフォルダ>/layout-components/<部品の id>.json` に 1 件ずつ (`{ version: 1, order, component }`)。
 *   並びは order の小さい順 (同じ order は id の順。2 つの枝で同時に足しても、ファイルが別なので git の取り込みがぶつからない)
 *
 * 両方の形があるとき (移す途中で止まった・枝の取り込みで両方が入った) の決まり:
 * - 部品は両方の和。同じ id は新しい形の中身を使う (中身が違えば、点検で知らせる)
 * - 並びは、前の形のファイルの並びを土台にし、新しい形にしか無い部品を、その後ろに order の順で並べる
 * - 書き込みは断る (どちらに書くかで食い違いが増えないように)。移す命令をもう一度流すと片付く
 *
 * 読むだけの純関数。ファイルの読み書きは backend (projectStorageLayoutComponents.ts) と scripts/lib/load-workspace.mjs が行う。
 * 仕様: docs/spec/layout-components.md「保存の形」
 */
import type { LayoutComponentDef } from "./layoutComponents.js";
import { findOrderOverlaps, orderOverlapMessage } from "./orderOverlaps.js";

/** 前の形のファイル名 (データフォルダ直下) */
export const LAYOUT_COMPONENTS_FILE = "layout-components.json";
/** 新しい形のフォルダ名 (データフォルダ直下) */
export const LAYOUT_COMPONENTS_DIR = "layout-components";

/** 保存の形。none = どちらも無い (書くと新しい形 = 1 件 1 ファイルになる) / both = 両方ある (移しかけ。読めるが書けない) */
export type LayoutComponentsStorageMode = "single" | "split" | "both" | "none";

/** 新しい形のファイル 1 つの中身 */
export interface LayoutComponentFileDoc {
  $schema?: string;
  version: 1;
  /** 並び (小さい順)。同じ値は id の順 */
  order: number;
  component: LayoutComponentDef;
}

/** 読んだファイル (読めなければ error。中身は JSON を読んだそのまま) */
export interface StorageSourceFile { name: string; doc?: unknown; error?: string }

export interface LayoutComponentsSources {
  /** 前の形のファイル。無ければ null */
  single: { doc?: unknown; error?: string } | null;
  /** 新しい形のフォルダの中の `.json` (名前の順でなくてよい)。フォルダが無ければ null */
  files: StorageSourceFile[] | null;
}

export type LayoutComponentStorageIssueCode =
  | "single-unreadable" | "single-shape" | "file-unreadable" | "file-shape" | "file-name-mismatch" | "file-order" | "order-overlap"
  | "duplicate-in-folder" | "case-collision" | "both-forms" | "both-forms-differ";

export interface LayoutComponentStorageIssue {
  severity: "error" | "warning" | "info";
  code: LayoutComponentStorageIssueCode;
  message: string;
  /** データフォルダからの相対の道 (例 `layout-components/search-panel.json`) */
  file: string;
  componentId?: string;
}

export interface MergedLayoutComponents {
  mode: LayoutComponentsStorageMode;
  /** まとめた部品 (並びの決まりどおり) */
  components: LayoutComponentDef[];
  /** 部品 id → それを読んだ所 (`layout-components.json` か `layout-components/<名前>`) */
  sourceOf: Record<string, string>;
  /** 新しい形のファイルの order (id → order)。新しい形にある部品だけ */
  orderOf: Record<string, number>;
  issues: LayoutComponentStorageIssue[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * 文字コード (UTF-16 の符号単位) の順の比べ。並びを、動かす機械のロケールで変えないため (localeCompare は機械の言語で並びが変わる。
 * 例: デンマーク語では aa を å として最後に並べる)。2 つの枝で同じ order になった部品の並びを、どの機械でも同じにする
 */
export const compareCodeUnits = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** 新しい形のファイル名 (id は kebab-case の EntityId。呼ぶ側が安全な名前か確かめる) */
export const layoutComponentFileName = (id: string): string => `${id}.json`;
/** 新しい形のファイルの、データフォルダからの相対の道 */
export const layoutComponentRelPath = (id: string): string => `${LAYOUT_COMPONENTS_DIR}/${layoutComponentFileName(id)}`;

/** 保存の形 (ファイルの有無だけで決まる) */
export function layoutComponentsStorageMode(hasSingle: boolean, hasFolder: boolean): LayoutComponentsStorageMode {
  if (hasSingle && hasFolder) return "both";
  if (hasFolder) return "split";
  if (hasSingle) return "single";
  return "none";
}

/** キーの並びに左右されない JSON の文字列 (両方の形の中身が同じかを比べる) */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (isRecord(v)) return `{${Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(",")}}`;
  return JSON.stringify(v) ?? "null";
}

/** 新しい形のファイル 1 つの中身を作る */
export function makeLayoutComponentFile(component: LayoutComponentDef | Record<string, unknown>, order: number, schemaRef?: string): LayoutComponentFileDoc {
  return { ...(schemaRef ? { $schema: schemaRef } : {}), version: 1, order, component: component as LayoutComponentDef };
}

/** order を振るときの間隔 (あとで間に差し込むとき、ほかの部品の order を振り直さずに済むよう、間を空ける) */
export const LAYOUT_COMPONENT_ORDER_STEP = 10;

/** 新しく足す部品の order (いまある最大の次の間隔。無ければ 0)。ほかの部品の order は変えない */
export function nextLayoutComponentOrder(orders: Iterable<number>): number {
  let max: number | null = null;
  for (const o of orders) if (Number.isFinite(o) && (max === null || o > max)) max = o;
  return max === null ? 0 : Math.floor(max / LAYOUT_COMPONENT_ORDER_STEP) * LAYOUT_COMPONENT_ORDER_STEP + LAYOUT_COMPONENT_ORDER_STEP;
}

/**
 * 並び (ids の順) を保つ order を決める。いまの order (current。無い部品は undefined) を、できるだけ多く (増える並びの最長の列) そのまま残し、
 * 残せない部品だけに、前後の残した order の間の整数を振る (書き直すファイルを、動いた物だけにする)。
 * 間に整数の空きが無いときは、簡単な決まりで、全部を 0 から 10 おきに振り直す。返りは id → order (いまの order と同じものも含む)。
 *
 * 同じ order (枝を合わせると起きる。#1848) は、読むときの並び (同じ order は id の文字コードの順) と ids の順が合っていれば、そのまま残す
 * (ほかの件を足す保存が、関係のない重なりを黙って直さない)。重なりを直すのは、重なりだけを直す操作 (`strict: true`。orderOverlaps.ts) だけ。
 * `strict: true` は、同じ order を残さない (同じ order の組から 1 件だけを残し、ほかを間に振る)
 */
export function assignLayoutComponentOrders(ids: readonly string[], current: Readonly<Record<string, number | undefined>>, opts: { strict?: boolean } = {}): Record<string, number> {
  const n = ids.length;
  const ord = ids.map((id) => { const o = current[id]; return o !== undefined && Number.isInteger(o) ? o : undefined; });
  // 増える並びの最長の列 (O(n^2)。部品の数は多くても数百)
  const len = new Array<number>(n).fill(0), prev = new Array<number>(n).fill(-1);
  let best = -1;
  for (let i = 0; i < n; i++) {
    const oi = ord[i];
    if (oi === undefined) continue;
    len[i] = 1;
    for (let j = 0; j < i; j++) {
      const oj = ord[j];
      const before = oj !== undefined && (oj < oi || (!opts.strict && oj === oi && compareCodeUnits(ids[j], ids[i]) < 0));
      if (len[j] > 0 && before && len[j] + 1 > len[i]) { len[i] = len[j] + 1; prev[i] = j; }
    }
    if (best < 0 || len[i] > len[best]) best = i;
  }
  const keep = new Set<number>();
  for (let i = best; i >= 0; i = prev[i]) keep.add(i);
  const out: Record<string, number> = {};
  const step = LAYOUT_COMPONENT_ORDER_STEP;
  let i = 0;
  while (i < n) {
    if (keep.has(i)) { out[ids[i]] = ord[i]!; i++; continue; }
    // 残さない部品の連なり [i, j) を、前後の残した order の間に並べる
    let j = i;
    while (j < n && !keep.has(j)) j++;
    const lo = i > 0 ? out[ids[i - 1]] : undefined;
    const hi = j < n ? ord[j] : undefined;
    const count = j - i;
    if (lo !== undefined && hi !== undefined && hi - lo - 1 < count) {
      // 間が足りない: 全部を 10 おきに振り直す
      return Object.fromEntries(ids.map((id, k) => [id, k * step]));
    }
    for (let k = 1; k <= count; k++) {
      out[ids[i + k - 1]] = lo === undefined && hi === undefined ? (k - 1) * step
        : lo === undefined ? hi! - (count + 1 - k) * step
          : hi === undefined ? lo + k * step
            : lo + Math.max(k, Math.floor(((hi - lo) * k) / (count + 1)));
    }
    i = j;
  }
  return out;
}

/** ファイル名にできる id か (英数字・-・_ の 64 文字まで) */
export const isLayoutComponentFileId = (id: string): boolean => /^[A-Za-z0-9_-]{1,64}$/.test(id);

/** 大文字と小文字だけが違う id の組 (Windows・Mac では同じファイルになる)。見つかった順の [先, 後] */
export function caseCollisions(ids: Iterable<string>): Array<[string, string]> {
  const seen = new Map<string, string>();
  const out: Array<[string, string]> = [];
  for (const id of ids) {
    const k = id.toLowerCase();
    const had = seen.get(k);
    if (had !== undefined && had !== id) out.push([had, id]); else if (had === undefined) seen.set(k, id);
  }
  return out;
}

/** 新しい形のファイルの中身から、部品を取り出す (形が違えば undefined) */
export function componentOfFile(doc: unknown): LayoutComponentDef | undefined {
  return isRecord(doc) && isRecord(doc.component) && typeof doc.component.id === "string" ? doc.component as unknown as LayoutComponentDef : undefined;
}

/**
 * 2 つの形から読んだものを、決まりどおりにまとめる。読めないファイル・形の違うファイルは飛ばして、指摘にする (部品は捨てずに残る)。
 */
export function mergeLayoutComponentSources(src: LayoutComponentsSources): MergedLayoutComponents {
  const issues: LayoutComponentStorageIssue[] = [];
  const mode = layoutComponentsStorageMode(src.single !== null, src.files !== null);
  const sourceOf: Record<string, string> = {};
  const orderOf: Record<string, number> = {};

  // 前の形
  let singleList: LayoutComponentDef[] = [];
  if (src.single) {
    if (src.single.error !== undefined) {
      issues.push({ severity: "error", code: "single-unreadable", file: LAYOUT_COMPONENTS_FILE, message: `${LAYOUT_COMPONENTS_FILE} を読めません (${src.single.error})。中の独自部品は使えません` });
    } else if (!isRecord(src.single.doc) || !Array.isArray(src.single.doc.components)) {
      issues.push({ severity: "error", code: "single-shape", file: LAYOUT_COMPONENTS_FILE, message: `${LAYOUT_COMPONENTS_FILE} に components の一覧がありません` });
    } else {
      singleList = (src.single.doc.components as unknown[]).filter((c): c is LayoutComponentDef => isRecord(c) && typeof c.id === "string");
    }
  }

  // 新しい形
  const folder = new Map<string, { def: LayoutComponentDef; order: number; file: string }>();
  for (const f of [...(src.files ?? [])].sort((a, b) => compareCodeUnits(a.name, b.name))) {
    const rel = `${LAYOUT_COMPONENTS_DIR}/${f.name}`;
    if (f.error !== undefined) { issues.push({ severity: "error", code: "file-unreadable", file: rel, message: `${rel} を読めません (${f.error})。この独自部品は使えません` }); continue; }
    const def = componentOfFile(f.doc);
    if (!def) { issues.push({ severity: "error", code: "file-shape", file: rel, message: `${rel} は独自部品 1 件の形 ({ version: 1, order, component: { id, ... } }) になっていません` }); continue; }
    if (f.name !== layoutComponentFileName(def.id)) {
      issues.push({ severity: "warning", code: "file-name-mismatch", file: rel, componentId: def.id, message: `${rel} の独自部品の id「${def.id}」が、ファイル名と違います (ファイル名を ${layoutComponentFileName(def.id)} にしてください)` });
    }
    const rawOrder = isRecord(f.doc) ? f.doc.order : undefined;
    const order = typeof rawOrder === "number" && Number.isFinite(rawOrder) ? rawOrder : Number.POSITIVE_INFINITY;
    if (order === Number.POSITIVE_INFINITY) issues.push({ severity: "warning", code: "file-order", file: rel, componentId: def.id, message: `${rel} に並び (order の数) がありません。最後に並べます` });
    if (folder.has(def.id)) {
      issues.push({ severity: "error", code: "duplicate-in-folder", file: rel, componentId: def.id, message: `独自部品「${def.id}」が ${folder.get(def.id)!.file} と ${rel} の 2 つにあります。${folder.get(def.id)!.file} を使います` });
      continue;
    }
    folder.set(def.id, { def, order, file: rel });
  }

  // 並びの番号の重なり (#1848)
  for (const o of findOrderOverlaps([...folder.values()].map((x) => ({ id: x.def.id, order: Number.isFinite(x.order) ? x.order : undefined, file: x.file })))) {
    issues.push({ severity: "warning", code: "order-overlap", file: o.files[1], componentId: o.ids[1], message: orderOverlapMessage("独自部品", o) });
  }
  // 大文字と小文字だけが違う id (Windows・Mac では同じファイルになり、片方が片方を上書きする)
  for (const [a, b] of caseCollisions(folder.keys())) {
    issues.push({ severity: "error", code: "case-collision", file: folder.get(b)!.file, componentId: b, message: `独自部品「${a}」と「${b}」は、大文字と小文字だけが違います。Windows・Mac では同じファイルになるので、どちらかの id を変えてください` });
  }

  const byOrder = (a: { def: LayoutComponentDef; order: number }, b: { def: LayoutComponentDef; order: number }) =>
    (a.order === b.order ? 0 : a.order < b.order ? -1 : 1) || compareCodeUnits(a.def.id, b.def.id);

  const components: LayoutComponentDef[] = [];
  const seen = new Set<string>();
  if (mode === "both") {
    let differ = 0;
    for (const c of singleList) {
      if (seen.has(c.id)) continue; // 前の形の中の重なり (点検の validateComponentDefs が知らせる)
      seen.add(c.id);
      const f = folder.get(c.id);
      if (f) {
        if (stableJson(f.def) !== stableJson(c)) {
          differ++;
          issues.push({ severity: "warning", code: "both-forms-differ", file: f.file, componentId: c.id, message: `独自部品「${c.id}」の中身が、${LAYOUT_COMPONENTS_FILE} と ${f.file} で違います。${f.file} (新しい形) の中身を使います` });
        }
        components.push(f.def); sourceOf[c.id] = f.file; orderOf[c.id] = f.order;
      } else { components.push(c); sourceOf[c.id] = LAYOUT_COMPONENTS_FILE; }
    }
    for (const f of [...folder.values()].filter((x) => !seen.has(x.def.id)).sort(byOrder)) {
      seen.add(f.def.id); components.push(f.def); sourceOf[f.def.id] = f.file; orderOf[f.def.id] = f.order;
    }
    const onlyOld = components.filter((c) => sourceOf[c.id] === LAYOUT_COMPONENTS_FILE).length;
    issues.unshift({
      severity: "warning", code: "both-forms", file: LAYOUT_COMPONENTS_DIR,
      message: `独自部品が、前の形 (${LAYOUT_COMPONENTS_FILE}) と新しい形 (${LAYOUT_COMPONENTS_DIR}/) の両方にあります (前の形にだけある部品 ${onlyOld} 件・中身の違う部品 ${differ} 件)。読むときは両方を合わせ、同じ id は新しい形を使います。片付くまで独自部品の保存・削除はできません。移す命令 (designer__migrate_layout_components を apply: true で。to は残したい形) をもう一度流してください`,
    });
  } else if (mode === "split") {
    for (const f of [...folder.values()].sort(byOrder)) { components.push(f.def); sourceOf[f.def.id] = f.file; orderOf[f.def.id] = f.order; }
  } else {
    for (const c of singleList) { components.push(c); if (!(c.id in sourceOf)) sourceOf[c.id] = LAYOUT_COMPONENTS_FILE; }
  }
  return { mode, components, sourceOf, orderOf, issues };
}

/** 保存の形の指摘を、点検 (要確認) の指摘の形にする。区分は「独自部品の保存」 */
export function layoutComponentStorageDocIssues(issues: readonly LayoutComponentStorageIssue[]): Array<{ severity: "error" | "warning" | "info"; section: string; message: string; detail: string; location: { path: string; ids?: Record<string, string> } }> {
  return issues.map((i) => ({
    severity: i.severity, section: "独自部品の保存", message: i.message,
    detail: `[${i.code}] ${i.message}`,
    location: { path: i.file, ...(i.componentId ? { ids: { componentId: i.componentId } } : {}) },
  }));
}
