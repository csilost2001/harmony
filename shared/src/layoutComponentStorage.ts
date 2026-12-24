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

/** 前の形のファイル名 (データフォルダ直下) */
export const LAYOUT_COMPONENTS_FILE = "layout-components.json";
/** 新しい形のフォルダ名 (データフォルダ直下) */
export const LAYOUT_COMPONENTS_DIR = "layout-components";

/** 保存の形。none = どちらも無い (書くと前の形になる) / both = 両方ある (移しかけ。読めるが書けない) */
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
  | "single-unreadable" | "single-shape" | "file-unreadable" | "file-shape" | "file-name-mismatch" | "file-order"
  | "duplicate-in-folder" | "both-forms" | "both-forms-differ";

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

/** 新しく足す部品の order (いまある最大 + 1。無ければ 0) */
export function nextLayoutComponentOrder(orders: Iterable<number>): number {
  let max = -1;
  for (const o of orders) if (Number.isFinite(o) && o > max) max = o;
  return Math.floor(max) + 1;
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
  for (const f of [...(src.files ?? [])].sort((a, b) => a.name.localeCompare(b.name))) {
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

  const byOrder = (a: { def: LayoutComponentDef; order: number }, b: { def: LayoutComponentDef; order: number }) =>
    (a.order === b.order ? 0 : a.order < b.order ? -1 : 1) || a.def.id.localeCompare(b.def.id);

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
