/**
 * 一覧表の部品の見本 (列の名前と見本の行) を組み立てる (#1854)。
 *
 * 列は、画面項目の `presentation.columns` か、`presentation.viewDefinitionId` が指すビュー定義の `columns` から取る。
 * 設計の画面 (frontend の LayoutCanvas) と設計書 (designDocument.ts の layoutToHtml) は、どちらもここで作った形を描く
 * (描き方 = React / HTML の文字列 だけが違い、列・行・状態の中身は同じ)。
 */
import { sampleText, type PreviewState, type SampleMode } from "./sampleValues.js";

export interface ListPreviewColumn {
  id: string;
  label: string;
  type?: unknown;
  align?: "left" | "center" | "right";
  maxLength?: number;
}

/** 列を読むのに要るだけの、ビュー定義の形 (全体は schemas/v3/view-definition.v3.schema.json) */
export interface ListViewDefinitionLike {
  id: string;
  name?: string;
  columns?: unknown;
}

/** 一覧表の部品が指す画面項目の、列に関わる所だけ */
export interface ListItemLike {
  /** 列が無いとき、配列の要素の型 (`{ kind: "array", itemType: { kind: "object", fields } }`) の欄を列の代わりに使う */
  type?: unknown;
  presentation?: { viewDefinitionId?: string; columns?: ReadonlyArray<{ id: string; label?: string; type?: unknown }> };
}

export type ListColumnsResult =
  | { ok: true; columns: ListPreviewColumn[]; source: "item" }
  | { ok: true; columns: ListPreviewColumn[]; source: "itemType" }
  | { ok: true; columns: ListPreviewColumn[]; source: "viewDefinition"; viewDefinitionId: string; viewDefinitionName: string }
  | { ok: false; reason: "no-columns" | "view-definition-missing" | "view-definition-empty" | "view-definition-loading"; message: string; viewDefinitionId?: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function viewColumns(vd: ListViewDefinitionLike): ListPreviewColumn[] {
  const cols = Array.isArray(vd.columns) ? vd.columns : [];
  const out: ListPreviewColumn[] = [];
  cols.forEach((c, i) => {
    if (!isRecord(c)) return;
    const name = typeof c.name === "string" && c.name ? c.name : `col${i + 1}`;
    const label = typeof c.displayName === "string" && c.displayName ? c.displayName : name;
    const align = c.align === "left" || c.align === "center" || c.align === "right" ? c.align : undefined;
    const maxLength = typeof c.maxLength === "number" ? c.maxLength : undefined;
    out.push({ id: name, label, type: c.type, ...(align ? { align } : {}), ...(maxLength !== undefined ? { maxLength } : {}) });
  });
  return out;
}

/** 配列の要素が object のとき、その欄 (fields) を列にする (列もビュー定義も無い一覧表の見本のため) */
function itemTypeColumns(type: unknown): ListPreviewColumn[] {
  if (!isRecord(type) || type.kind !== "array" || !isRecord(type.itemType)) return [];
  const fields = Array.isArray(type.itemType.fields) ? type.itemType.fields : [];
  const out: ListPreviewColumn[] = [];
  fields.forEach((f, i) => {
    if (!isRecord(f)) return;
    const name = typeof f.name === "string" && f.name ? f.name : `col${i + 1}`;
    const label = typeof f.label === "string" && f.label ? f.label : name;
    out.push({ id: name, label, type: f.type });
  });
  return out;
}

/**
 * 一覧表の列を決める。
 * - 画面項目に列があれば、それを使う
 * - 列もビュー定義も無く、項目の型が「object の配列」なら、その欄を列にする
 * - 無くてビュー定義を指していれば、ビュー定義の列を使う (見つからない・列が無いときは理由の文つきで ok: false)
 * - `loading` はビュー定義をまだ読み込んでいる間 (画面で、読み込み前に「見つかりません」と出さないため)
 */
export function resolveListColumns(
  item: ListItemLike | undefined,
  findViewDefinition: (id: string) => ListViewDefinitionLike | undefined,
  opts: { loading?: boolean } = {},
): ListColumnsResult {
  const own = item?.presentation?.columns ?? [];
  if (own.length > 0) {
    return { ok: true, source: "item", columns: own.map((c) => ({ id: c.id, label: c.label ?? c.id, type: c.type })) };
  }
  const vdId = item?.presentation?.viewDefinitionId;
  if (!vdId) {
    const fromType = itemTypeColumns(item?.type);
    if (fromType.length > 0) return { ok: true, source: "itemType", columns: fromType };
    return { ok: false, reason: "no-columns", message: "列が未定義です" };
  }
  const vd = findViewDefinition(vdId);
  if (!vd) {
    if (opts.loading) return { ok: false, reason: "view-definition-loading", viewDefinitionId: vdId, message: `列はビュー定義「${vdId}」で定義 (読み込み中)` };
    return { ok: false, reason: "view-definition-missing", viewDefinitionId: vdId, message: `列はビュー定義「${vdId}」で定義されていますが、そのビュー定義が見つかりません` };
  }
  const columns = viewColumns(vd);
  if (columns.length === 0) return { ok: false, reason: "view-definition-empty", viewDefinitionId: vdId, message: `ビュー定義「${vd.name ?? vdId}」に列がありません` };
  return { ok: true, source: "viewDefinition", viewDefinitionId: vdId, viewDefinitionName: vd.name ?? vdId, columns };
}

/** サンプル値を流し込まないとき (「なし (入力例)」) の、型ごとの目安の値 */
export function placeholderSample(type: unknown, i: number): string {
  const t = typeof type === "string" ? type : "string";
  if (t === "integer") return String((i + 1) * 3);
  if (t === "number") return ((i + 1) * 1280).toLocaleString("ja-JP");
  if (t === "date") return `2026/10/0${i + 1}`;
  if (t === "datetime") return `2026/10/0${i + 1} 10:0${i}`;
  if (t === "boolean") return i % 2 === 0 ? "✓" : "";
  return "―";
}

export interface ListPreviewCell { text: string; numeric: boolean; align?: "left" | "center" | "right" }

export type ListPreviewBody =
  | { state: "rows"; rows: ListPreviewCell[][] }
  | { state: "loading"; rows: number }
  | { state: "empty"; message: string }
  | { state: "error"; message: string };

export const LIST_PREVIEW_MESSAGES = {
  empty: "該当するデータがありません",
  error: "データを取得できませんでした。時間をおいて、もう一度お試しください",
} as const;

/** 列と、見本の状態 (サンプル値・画面の状態) から、表の中身を作る */
export function listPreviewBody(
  columns: readonly ListPreviewColumn[],
  opts: { sampleMode?: SampleMode; previewState?: PreviewState; rows?: number } = {},
): ListPreviewBody {
  const { sampleMode = "off", previewState = "normal", rows = 3 } = opts;
  if (previewState === "empty") return { state: "empty", message: LIST_PREVIEW_MESSAGES.empty };
  if (previewState === "error") return { state: "error", message: LIST_PREVIEW_MESSAGES.error };
  if (previewState === "loading") return { state: "loading", rows };
  const out: ListPreviewCell[][] = [];
  for (let r = 0; r < rows; r++) {
    out.push(columns.map((c) => {
      const numeric = c.type === "integer" || c.type === "number";
      const text = sampleMode !== "off"
        ? (sampleText({ label: c.label, id: c.id, type: c.type, maxLength: c.maxLength }, sampleMode, r) || "―")
        : placeholderSample(c.type, r);
      return { text, numeric, ...(c.align ? { align: c.align } : {}) };
    }));
  }
  return { state: "rows", rows: out };
}
