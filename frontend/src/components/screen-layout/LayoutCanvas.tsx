/**
 * 業務部品デザイナのキャンバス。部品の木を「完成画面に近い見た目」で描画し、
 * 選択・ドラッグ移動・ドロップを受け付ける。
 *
 * キャンバスは設計対象アプリの見本なので、アプリ UI のテーマ (ライト / ダーク) に関係なく
 * 紙面 (明色) で描く。色は styles/screenLayout.css の --pv-* を使う。
 * プロジェクトに見た目の決めごと (汎用定義 design-tokens。#1859) があれば、その値で --pv-* を上書きする
 * (決めごとを 1 か所変えると、全部の画面の見本が変わる)。暗い配色は、決めごとに暗い色を書いたときだけ選べる。
 */
import { measureSelection, type MeasureLabel } from "./layoutMeasure";
import { sampleText, type PreviewState, type SampleMode } from "../../utils/sampleValues";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import DOMPurify from "dompurify";
import { CONTAINER_TYPES, LAYOUT_NODE_LABELS, WIDTH_CLASS_LABELS, clampLinesOf, designTokensPreviewVars, designTokensPressedEffect, previewIsDark, expandComponentNode, findParent, listPreviewBody, resolveListColumns, type LayoutComponentDef, type LayoutNode, type LayoutNodeProps, type LayoutNodeType, type ListItemLike, type ListPreviewColumn, type ListViewDefinitionLike, type PreviewColorScheme } from "@harmony/shared";
import { useDesignTokens, type DesignTokensDef } from "./useDesignTokens";
import { useReferencedViewDefinitions } from "./useReferencedViewDefinitions";
import type { ScreenItem } from "../../types/v3/screen-item";
import { ROOT_ID, computeDropTarget, getDragPayload, setDragPayload, DND_MIME, type DropTarget, type DragPayload } from "./layoutDnd";
import { inlineTarget } from "./layoutInline";
import { columnPairOf, pairAfterDelta, spanDeltaFromPixels } from "./layoutResize";
import { isImeComposing, isPlainEnter } from "../../utils/imeKeys";
import { useLongPress } from "../../hooks/useLongPress";

export interface CanvasContextValue {
  itemsById: Map<string, ScreenItem>;
  screenNameById: Map<string, string>;
  selectedId: string | null;
  editable: boolean;
  showNotes: boolean;
  /** 紙面に流し込むサンプル値 (なし = 入力例) と、画面の状態 (続編 第 8 弾 #141 #142) */
  sampleMode?: SampleMode;
  previewState?: PreviewState;
  /** 一覧表の列を任せているビュー定義 (省略すると、紙面が画面項目から読み込む。#1854) */
  viewDefinitions?: readonly ListViewDefinitionLike[];
  viewDefinitionsLoading?: boolean;
  /** 選んだ部品の寸法と、まわりとのすき間を、紙面の上に出す (続編 第 8 弾 #143) */
  showMeasures?: boolean;
  /**
   * 見た目の決めごと (汎用定義 design-tokens。#1859)。省くと紙面が読み込む。null = 決めごとを使わない (今までの見た目)
   */
  designTokens?: DesignTokensDef | null;
  /** 紙面の配色 (明るい / 暗い)。暗いは、決めごとに暗い色があるときだけ効く (#1859) */
  colorScheme?: PreviewColorScheme;
  issuesByNode: Map<string, "error" | "warning">;
  /** 部品ごとの未解決のマーカーの数 (部品を指すもの + その部品の項目を指すもの。#1853) */
  markerCountByNode?: ReadonlyMap<string, number>;
  /** プロジェクト独自部品の定義 (参照部品を展開して描くため) */
  components: LayoutComponentDef[];
  /** mod: toggle = Ctrl / Cmd+クリック (選択に入れる / 外す)、range = Shift+クリック (範囲) */
  onSelect: (id: string | null, mod?: "toggle" | "range") => void;
  /** 複数選択のとき、選ばれている部品すべて (省略すると selectedId だけ) */
  selectedIds?: ReadonlySet<string>;
  /** 部品の木 (段の幅をドラッグで変えるときに、隣の段を知るため) */
  nodes?: readonly LayoutNode[];
  /** 紙面の上で文言を直している部品 (未指定なら、その場の編集は使えない) */
  editingId?: string | null;
  onStartInline?: (id: string) => void;
  /** move: 確定して、次 (1) / 前 (-1) の文言へ移る */
  onInlineCommit?: (id: string, value: string, move?: -1 | 0 | 1) => void;
  onInlineCancel?: () => void;
  /** 右クリック / Shift+F10 のメニュー (座標は画面) */
  onContextMenu?: (id: string, x: number, y: number) => void;
  /** 段の境界のドラッグ。2 つの段の幅を、live=入力中 / commit=確定 で書き換える */
  onResizeColumns?: (leftId: string, rightId: string, leftSpan: number, rightSpan: number, commit: boolean) => void;
}

const Ctx = createContext<CanvasContextValue | null>(null);
const useCanvas = (): CanvasContextValue => {
  const v = useContext(Ctx);
  if (!v) throw new Error("LayoutCanvas context missing");
  return v;
};

// ── 項目の見た目 ────────────────────────────────────────────────────────────

function typeLabel(item: ScreenItem): string {
  const t = item.type as unknown;
  if (typeof t === "string") {
    return ({ string: "文字", number: "数値", integer: "整数", boolean: "真偽", date: "日付", datetime: "日時", json: "JSON" } as Record<string, string>)[t] ?? t;
  }
  const k = (t as { kind?: string })?.kind;
  return k === "array" ? "一覧" : k === "domain" ? "ドメイン" : k ?? "?";
}

/** 長い文を何行で切るか (#1859): 切るなら class と行数の変数 */
function clampAttrs(props: LayoutNodeProps | undefined): { className: string; style?: React.CSSProperties } {
  const n = clampLinesOf(props);
  if (n !== undefined) return { className: " pv-clamp", style: { ["--pv-clamp" as string]: String(n) } as React.CSSProperties };
  return { className: props?.longText === "wrap" ? " pv-wrap" : "" };
}

/** 読み込み中の出し方 (#1859): 回る印 (spinner) か骨組み (skeleton。省いたとき)。文があれば添える */
function LoadingView({ props, rows = 1 }: { props: LayoutNodeProps | undefined; rows?: number }) {
  if (props?.loading === "spinner") {
    return <div className="pv-spinner-wrap" aria-label="読み込み中"><span className="pv-spinner" aria-hidden="true" />{props.loadingText && <span className="pv-loading-text">{props.loadingText}</span>}</div>;
  }
  return (
    <div className="pv-loading" aria-label="読み込み中">
      {Array.from({ length: rows }, (_, i) => <div key={i} className="pv-skeleton" />)}
      {props?.loadingText && <span className="pv-loading-text">{props.loadingText}</span>}
    </div>
  );
}

/** 値が無いとき (#1859): 部品の空のときの文と次の操作。無ければ既定の文 */
function EmptyView({ props, fallback, className = "pv-empty-state" }: { props: LayoutNodeProps | undefined; fallback: string; className?: string }) {
  const { screenNameById } = useCanvas();
  const act = props?.emptyAction;
  return (
    <div className={className} data-testid="pv-empty-state">
      <span className="pv-empty-text">{props?.emptyText || fallback}</span>
      {act?.label && <span className="pv-btn pv-btn-primary pv-empty-action">{act.label}{act.screenRef && <span className="pv-goto">→ {screenNameById.get(act.screenRef) ?? act.screenRef}</span>}</span>}
    </div>
  );
}

function FieldControl({ item, props }: { item: ScreenItem; props?: LayoutNodeProps }) {
  const { sampleMode = "off", previewState = "normal" } = useCanvas();
  const t = typeof item.type === "string" ? item.type : "string";
  const ph = (item.placeholder as string | undefined) ?? "";
  // 読み込み中: 値の代わりに、薄い帯 (骨組み) か回る印 (#1859)
  if (previewState === "loading" && t !== "boolean") return props?.loading || props?.loadingText ? <LoadingView props={props} /> : <div className="pv-skeleton" aria-label="読み込み中" />;
  // データなし: 表示の項目に空のときの文があれば、それを出す (#1859)
  if (previewState === "empty" && item.direction === "out" && (props?.emptyText || props?.emptyAction)) return <EmptyView props={props} fallback="（なし）" className="pv-empty-state pv-empty-inline" />;
  const sample = sampleMode === "off" ? "" : sampleText({ label: item.label as string, id: item.id as string, type: item.type, maxLength: item.maxLength as number | undefined, min: item.min as number | undefined, max: item.max as number | undefined }, sampleMode);
  const clamp = clampAttrs(props);
  if (item.direction === "out") {
    return <div className={`pv-display${clamp.className}`} style={clamp.style}>{sample || ph || `（${item.label}）`}</div>;
  }
  if (sampleMode !== "off" && sample && t !== "boolean" && !item.options?.length) {
    return <div className={`pv-input pv-sample${t === "integer" || t === "number" ? " pv-num" : ""}`}><span className={clamp.className.trim() || undefined} style={clamp.style}>{sample}</span></div>;
  }
  if (item.options?.length) {
    return <div className="pv-input pv-select"><span>{item.options[0]?.label ?? "選択"}</span><i className="bi bi-chevron-down" /></div>;
  }
  if (t === "boolean") {
    return <div className="pv-check"><span className="pv-checkbox" />{item.label}</div>;
  }
  if (t === "date" || t === "datetime") {
    return <div className="pv-input"><span className="pv-ph">{ph || (t === "date" ? "YYYY/MM/DD" : "YYYY/MM/DD hh:mm")}</span><i className={`bi ${t === "date" ? "bi-calendar3" : "bi-clock"}`} /></div>;
  }
  if (t === "string" && (item.maxLength ?? 0) >= 200) {
    return <div className="pv-input pv-textarea"><span className="pv-ph">{ph}</span></div>;
  }
  return <div className={`pv-input${t === "integer" || t === "number" ? " pv-num" : ""}`}><span className="pv-ph">{ph}</span></div>;
}

function ItemNotes({ item }: { item: ScreenItem }) {
  const bits = [typeLabel(item)];
  if (item.maxLength) bits.push(`${item.maxLength}桁`);
  if (item.min !== undefined || item.max !== undefined) bits.push(`${item.min ?? ""}〜${item.max ?? ""}`);
  if (item.pattern) bits.push("書式あり");
  return (
    <span className="pv-notes">
      <code>{item.id}</code>
      {bits.map((b) => <span key={b}>{b}</span>)}
    </span>
  );
}

function FieldView({ node }: { node: LayoutNode }) {
  const { itemsById, showNotes, previewState = "normal" } = useCanvas();
  const item = node.itemRef ? itemsById.get(node.itemRef) : undefined;
  if (!item) {
    return <div className="pv-missing"><i className="bi bi-exclamation-triangle" /> 画面項目が未設定です{node.itemRef ? `（${node.itemRef} が見つかりません）` : ""}</div>;
  }
  const t = typeof item.type === "string" ? item.type : "";
  return (
    <div className="pv-field">
      {t !== "boolean" && (
        <div className="pv-label">
          {item.label}
          {item.required && <span className="pv-required">必須</span>}
          {showNotes && <ItemNotes item={item} />}
        </div>
      )}
      <FieldControl item={item} props={node.props} />
      {previewState === "error" && item.required && t !== "boolean" && <div className="pv-error"><i className="bi bi-exclamation-circle" /> {item.label}を入力してください</div>}
      {item.helperText && <div className="pv-help">{item.helperText as string}</div>}
    </div>
  );
}

function TableView({ node }: { node: LayoutNode }) {
  const { itemsById, showNotes, sampleMode = "off", previewState = "normal", viewDefinitions = [], viewDefinitionsLoading = false } = useCanvas();
  const item = node.itemRef ? itemsById.get(node.itemRef) : undefined;
  // 列 (画面項目の列か、ビュー定義の列) と見本の行は、設計書と同じ関数で作る (@harmony/shared の listPreview。#1854)
  const res = resolveListColumns(item as ListItemLike | undefined, (id) => viewDefinitions.find((v) => v.id === id), { loading: viewDefinitionsLoading });
  const title = node.props?.title ?? item?.label;
  const fromView = res.ok && res.source === "viewDefinition" ? res.viewDefinitionName : null;
  return (
    <div className="pv-table-wrap" data-columns-source={res.ok ? res.source : undefined}>
      {title && (
        <div className="pv-table-title">
          {title}
          {showNotes && item && <ItemNotes item={item} />}
          {showNotes && fromView && <span className="pv-notes"><span>列: ビュー定義「{fromView}」</span></span>}
        </div>
      )}
      {!item ? (
        <div className="pv-missing"><i className="bi bi-exclamation-triangle" /> 一覧の画面項目が未設定です</div>
      ) : !res.ok ? (
        <div className="pv-table-empty" data-reason={res.reason}>
          <i className="bi bi-table" /> {res.reason === "no-columns" ? "列が未定義です（右の詳細で列を追加）" : res.message}
        </div>
      ) : (
        // 横にはみ出す列は、.pv-table-wrap (overflow-x: auto) の中でスクロールする (390px の幅でも紙面を押し広げない)
        <table className="pv-table" title={fromView ? `列はビュー定義「${fromView}」から` : undefined}>
          <thead><tr>{res.columns.map((c) => <th key={c.id}>{c.label}</th>)}</tr></thead>
          <tbody><TableBody columns={res.columns} sampleMode={sampleMode} previewState={previewState} props={node.props} /></tbody>
        </table>
      )}
    </div>
  );
}

function TableBody({ columns, sampleMode, previewState, props }: { columns: ListPreviewColumn[]; sampleMode: SampleMode; previewState: PreviewState; props?: LayoutNodeProps }) {
  const body = listPreviewBody(columns, { sampleMode, previewState });
  // データなし: 部品の空のときの文と次の操作 (#1859)。無ければ既定の文
  if (body.state === "empty") return <tr><td colSpan={columns.length} className="pv-table-state">{props?.emptyText || props?.emptyAction ? <EmptyView props={props} fallback={body.message} /> : body.message}</td></tr>;
  if (body.state === "error") return <tr><td colSpan={columns.length} className="pv-table-state pv-error"><i className="bi bi-exclamation-circle" /> {body.message}</td></tr>;
  // 読み込み中: 回る印か文を書いた部品は、表の中に 1 つ出す (#1859)。無ければ骨組みの行
  if (body.state === "loading" && (props?.loading === "spinner" || props?.loadingText)) return <tr><td colSpan={columns.length} className="pv-table-state"><LoadingView props={props} rows={2} /></td></tr>;
  if (body.state === "loading") return <>{Array.from({ length: body.rows }, (_, r) => <tr key={r}>{columns.map((c) => <td key={c.id}><div className="pv-skeleton" /></td>)}</tr>)}</>;
  const clamp = clampAttrs(props);
  return <>{body.rows.map((row, r) => (
    <tr key={r}>{row.map((cell, k) => <td key={columns[k].id} className={cell.numeric || cell.align === "right" ? "pv-num" : ""} style={cell.align === "center" && !cell.numeric ? { textAlign: "center" } : undefined}>{clamp.className ? <span className={clamp.className.trim()} style={clamp.style}>{cell.text}</span> : cell.text}</td>)}</tr>
  ))}</>;
}

// ── 部品 1 つ ──────────────────────────────────────────────────────────────

function NodeContent({ node }: { node: LayoutNode }) {
  const { itemsById, screenNameById, previewState = "normal" } = useCanvas();
  const p = node.props ?? {};
  switch (node.type) {
    case "heading": {
      const Tag = (`h${p.level ?? 2}`) as "h1" | "h2" | "h3";
      const cl = clampAttrs(p);
      return <Tag className={`pv-h pv-h${p.level ?? 2}${cl.className}`} style={cl.style}>{p.text || "見出し"}</Tag>;
    }
    case "text": {
      const cl = clampAttrs(p);
      return <p className={`pv-text pv-tone-${p.tone ?? "normal"}${cl.className}`} style={cl.style}>{p.text || "文章"}</p>;
    }
    case "field":
      return <FieldView node={node} />;
    case "table":
      return <TableView node={node} />;
    case "button": {
      const item = node.itemRef ? itemsById.get(node.itemRef) : undefined;
      const label = p.label || item?.label || "ボタン";
      return (
        <span className={`pv-btn pv-btn-${p.variant ?? "secondary"}`}>
          {label}
          {p.screenRef && <span className="pv-goto">→ {screenNameById.get(p.screenRef) ?? p.screenRef}</span>}
        </span>
      );
    }
    case "link":
      return <span className="pv-link">{p.label || "リンク"}{p.screenRef && <span className="pv-goto">→ {screenNameById.get(p.screenRef) ?? p.screenRef}</span>}</span>;
    case "message-area":
      return previewState === "error"
        ? <div className="pv-message pv-error"><i className="bi bi-exclamation-triangle" /> 入力内容に誤りがあります。赤字の項目を確認してください</div>
        : <div className="pv-message"><i className="bi bi-info-circle" /> メッセージ表示領域（処理結果・エラーをここに表示）</div>;
    case "image":
      return <div className="pv-image"><i className="bi bi-image" /> {p.alt || "画像"}</div>;
    case "divider":
      return <hr className="pv-divider" />;
    case "html":
      return <div className="pv-html" dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(p.html ?? "") }} />;
    default:
      return null;
  }
}

function containerClass(node: LayoutNode): string {
  switch (node.type) {
    case "form":
    case "search-panel":
      return `pv-grid pv-cols-${node.props?.columns ?? 1}`;
    case "columns":
      return "pv-columns";
    case "button-bar":
      return `pv-bar pv-align-${node.props?.align ?? "left"}`;
    default:
      return "pv-stack";
  }
}

/** 独自部品の参照部品: 定義を展開して見せる。中の部品は選択・移動できず、参照部品ごと 1 つとして扱う */
function ComponentBody({ node, parentType }: { node: LayoutNode; parentType: LayoutNodeType | null }) {
  const { components, previewState = "normal" } = useCanvas();
  const p = node.props;
  const def = components.find((c) => c.id === node.componentRef);
  const expanded = useMemo(() => expandComponentNode(node, components).nodes as LayoutNode[], [node, components]);
  if (!def) {
    return <div className="pv-missing"><i className="bi bi-exclamation-triangle" /> 独自部品「{node.componentRef ?? "?"}」の定義が見つかりません</div>;
  }
  return (
    <div className="pv-component">
      <div className="pv-component-head"><i className={def.implementation?.kind === "handwritten" ? "bi bi-pencil-square" : "bi bi-puzzle"} /> {def.label}{def.implementation?.kind === "handwritten" && <span className="pv-handwritten"> (手書き: {def.implementation.module || "置き場所が未設定"})</span>}</div>
      {/* 独自部品の意味の欄 (#1859): 読み込み中・空のときは、中身の代わりにその出し方を見せる */}
      {previewState === "loading" && (p?.loading || p?.loadingText) ? <LoadingView props={p} rows={2} />
        : previewState === "empty" && (p?.emptyText || p?.emptyAction) ? <EmptyView props={p} fallback="（なし）" />
        : <div className="pv-stack">
        {expanded.map((n) => <NodeView key={n.id} node={n} parentType={parentType} frozen />)}
        {expanded.length === 0 && <div className="pv-empty-slot" data-testid={def.implementation?.kind === "handwritten" ? "pv-handwritten-slot" : "pv-empty-component"}>{def.implementation?.kind === "handwritten" ? "（ここに手書きの部品が入ります）" : "（この独自部品は空です）"}</div>}
      </div>}
    </div>
  );
}

/** 紙面の上で、文言をその場で直す小さな入力欄。Enter 確定・Esc 取り消し・Tab で次の文言へ */
function InlineEditor({ node }: { node: LayoutNode }) {
  const { itemsById, onInlineCommit, onInlineCancel } = useCanvas();
  const target = inlineTarget(node, node.itemRef ? itemsById.get(node.itemRef) : undefined);
  const [value, setValue] = useState(target?.value ?? "");
  const ref = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const done = useRef(false);
  useEffect(() => { ref.current?.focus(); ref.current?.select(); }, []);
  if (!target) return null;
  const finish = (move: -1 | 0 | 1) => { if (done.current) return; done.current = true; onInlineCommit?.(node.id, value, move); };
  const onKeyDown = (e: ReactKeyboardEvent) => {
    e.stopPropagation();
    if (isImeComposing(e)) return;
    if (e.key === "Escape") { e.preventDefault(); done.current = true; onInlineCancel?.(); }
    else if (isPlainEnter(e)) { e.preventDefault(); finish(0); }
    else if (e.key === "Tab") { e.preventDefault(); finish(e.shiftKey ? -1 : 1); }
  };
  const common = {
    ref, value, className: "sld-inline-editor", "aria-label": `${LAYOUT_NODE_LABELS[node.type]}の文言`, placeholder: target.placeholder,
    "data-testid": "layout-inline-editor", onKeyDown, onBlur: () => finish(0),
    onClick: (e: { stopPropagation: () => void }) => e.stopPropagation(), onDoubleClick: (e: { stopPropagation: () => void }) => e.stopPropagation(),
    onMouseDown: (e: { stopPropagation: () => void }) => e.stopPropagation(),
  };
  return target.multiline
    ? <textarea {...common} rows={Math.max(2, value.split("\n").length)} onChange={(e) => setValue(e.target.value)} />
    : <input {...common} onChange={(e) => setValue(e.target.value)} />;
}

/** 段の右端の境界。ドラッグ (または Alt+Shift+←→) で、隣の段との幅の配分を変える */
function ColumnHandle({ node }: { node: LayoutNode }) {
  const { nodes, onResizeColumns } = useCanvas();
  const [tip, setTip] = useState<string | null>(null);
  const drag = useRef<{ x: number; rowWidth: number; total: number; baseLeft: number; baseRight: number; rightId: string; last: string } | null>(null);
  const pair = nodes ? columnPairOf(nodes, node.id) : null;
  if (!pair || !onResizeColumns) return null;
  const pos = findParent(nodes ?? [], node.id);
  const total = (pos?.parent?.children ?? []).reduce((a, c) => a + (c.props?.span ?? 6), 0);
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault(); e.stopPropagation();
    const row = e.currentTarget.closest(".pv-columns")?.getBoundingClientRect().width ?? 0;
    drag.current = { x: e.clientX, rowWidth: row, total, baseLeft: pair.baseLeft, baseRight: pair.baseRight, rightId: pair.right.id, last: "" };
    e.currentTarget.setPointerCapture(e.pointerId);
  };
  const move = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const r = pairAfterDelta(d.baseLeft, d.baseRight, spanDeltaFromPixels(e.clientX - d.x, d.rowWidth, d.total));
    const key = `${r.leftSpan}:${r.rightSpan}`;
    if (key === d.last) return;
    d.last = key;
    setTip(`${r.leftSpan} : ${r.rightSpan}`);
    onResizeColumns(node.id, d.rightId, r.leftSpan, r.rightSpan, false);
  };
  const up = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = null;
    setTip(null);
    if (!d) return;
    e.currentTarget.releasePointerCapture(e.pointerId);
    const r = pairAfterDelta(d.baseLeft, d.baseRight, spanDeltaFromPixels(e.clientX - d.x, d.rowWidth, d.total));
    onResizeColumns(node.id, d.rightId, r.leftSpan, r.rightSpan, true);
  };
  return (
    <div className="sld-col-handle" role="separator" aria-orientation="vertical" aria-label={`${node.id} と次の段の境界 (ドラッグで幅を変える。Alt+Shift+←→ でも)`}
      title="ドラッグで、この段と次の段の幅の配分を変える" data-testid={`layout-col-handle-${node.id}`}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onClick={(e) => e.stopPropagation()} draggable={false}>
      {tip && <span className="sld-col-tip">{tip}</span>}
    </div>
  );
}

function NodeView({ node, parentType, frozen = false }: { node: LayoutNode; parentType: LayoutNodeType | null; frozen?: boolean }) {
  const { selectedId, selectedIds, editable, onSelect, issuesByNode, markerCountByNode, editingId, itemsById, onStartInline, onContextMenu, previewState = "normal" } = useCanvas();
  const [activeTab, setActiveTab] = useState(0);
  const selected = selectedIds ? selectedIds.has(node.id) : selectedId === node.id;
  const editing = editingId === node.id;
  // タッチ・ペンの長押し = 右クリック (UI 改善提案 第 3 弾 #59)
  const longPress = useLongPress((x, y) => { onContextMenu?.(node.id, x, y); }, !!onContextMenu && !frozen);
  const issue = issuesByNode.get(node.id);
  const isContainer = CONTAINER_TYPES.has(node.type);
  const p = node.props ?? {};

  const onDragStart = (e: DragEvent) => {
    if (!editable || (e.target as HTMLElement).closest?.(".sld-col-handle")) { e.preventDefault(); return; }
    e.stopPropagation();
    const payload: DragPayload = { kind: "move-node", nodeId: node.id, nodeType: node.type };
    setDragPayload(payload);
    e.dataTransfer.setData(DND_MIME, JSON.stringify(payload));
    e.dataTransfer.effectAllowed = "move";
  };

  const style = node.type === "column" ? { flex: `${p.span ?? 6} 1 0` } : undefined;
  const span = parentType === "form" || parentType === "search-panel"
    ? (node.type === "field" || node.type === "html" ? undefined : { gridColumn: "1 / -1" }) : undefined;

  // 展開表示の中の部品 (frozen) は選択・移動・ドロップの対象にしない。クリックは参照部品へ伝わる
  const dropAttrs = (parentId: string, type: LayoutNodeType) => (frozen ? {} : { "data-drop-parent": parentId, "data-drop-parent-type": type });

  let body: ReactNode;
  if (node.type === "component") {
    body = <ComponentBody node={node} parentType={parentType} />;
  } else if (!isContainer) {
    body = <NodeContent node={node} />;
  } else if (node.type === "tabs") {
    const tabs = node.children ?? [];
    const idx = Math.min(activeTab, Math.max(tabs.length - 1, 0));
    body = (
      <div className="pv-tabs">
        <div className="pv-tab-strip">
          {tabs.map((t, i) => (
            <button key={t.id} type="button" className={`pv-tab${i === idx ? " active" : ""}`} onClick={(e) => { e.stopPropagation(); setActiveTab(i); if (!frozen) onSelect(t.id); }}>
              {t.props?.title || `タブ ${i + 1}`}
            </button>
          ))}
        </div>
        {tabs[idx] && (
          <div {...dropAttrs(node.id, "tabs")} className="pv-stack">
            <NodeView node={tabs[idx]} parentType="tabs" frozen={frozen} />
          </div>
        )}
      </div>
    );
  } else {
    const kids = node.children ?? [];
    const list = (
      <div {...dropAttrs(node.id, node.type)} className={containerClass(node)}>
        {kids.map((c) => <NodeView key={c.id} node={c} parentType={node.type} frozen={frozen} />)}
        {kids.length === 0 && <div className="pv-empty-slot">{editable && !frozen ? "ここに部品をドラッグ" : "（空）"}</div>}
      </div>
    );
    body = (
      <div className={`pv-container pv-${node.type}${node.type === "section" ? ` pv-variant-${p.variant ?? "card"}` : ""}`}>
        {(node.type === "section" || node.type === "form" || node.type === "search-panel") && (p.title || node.type === "search-panel") && (
          <div className="pv-container-title">{p.title || "検索条件"}</div>
        )}
        {/* 読み込み中の出し方を書いた区画・入力フォーム (#1859): 中身の上に出す */}
        {previewState === "loading" && (p.loading || p.loadingText) && (node.type === "section" || node.type === "form") && <LoadingView props={p} />}
        {list}
      </div>
    );
  }

  // 大事さ (#1859): high = 目立たせる / low = 控えめ。色と大きさは紙面の変数 (見た目の決めごと) が決める
  const imp = p.importance && p.importance !== "normal" ? ` pv-imp-${p.importance}` : "";
  if (frozen) {
    return <div className={`sld-node is-frozen${imp}`} style={{ ...style, ...span }}>{body}</div>;
  }

  return (
    <div
      data-node-id={node.id}
      data-deeplink={`node:${node.id}`}
      data-node-type={node.type}
      className={`sld-node${selected ? " is-selected" : ""}${issue ? ` has-${issue}` : ""}${imp}`}
      style={{ ...style, ...span }}
      draggable={editable && !editing}
      onDragStart={onDragStart}
      onDragEnd={() => setDragPayload(null)}
      onClick={(e) => { e.stopPropagation(); onSelect(node.id, e.ctrlKey || e.metaKey ? "toggle" : e.shiftKey ? "range" : undefined); }}
      onDoubleClick={(e) => {
        if (!editable || !onStartInline || !inlineTarget(node, node.itemRef ? itemsById.get(node.itemRef) : undefined)) return;
        e.stopPropagation();
        onStartInline(node.id);
      }}
      onContextMenu={(e) => {
        if (!onContextMenu) return;
        e.preventDefault(); e.stopPropagation();
        onContextMenu(node.id, e.clientX, e.clientY);
      }}
      data-testid={`layout-node-${node.id}`}
      {...longPress}
    >
      <span className="sld-node-tag">{LAYOUT_NODE_LABELS[node.type]}<code>{node.id}</code></span>
      <NodeMarks node={node} item={node.itemRef ? itemsById.get(node.itemRef) : undefined} markerCount={markerCountByNode?.get(node.id) ?? 0} />
      {body}
      {editing && <InlineEditor node={node} />}
      {editable && node.type === "column" && <ColumnHandle node={node} />}
    </div>
  );
}

// ── 一覧とリンクの印 (#1650) ────────────────────────────────────────────────

/** 紙面の部品の右上に、幅ごとの出し分け・行の選択・行のリンク・リンクの引数の印を出す (どの部品がスマホで隠れるかを見渡せるように) */
function NodeMarks({ node, item, markerCount = 0 }: { node: LayoutNode; item: ScreenItem | undefined; markerCount?: number }) {
  const marks: Array<{ key: string; icon: string; title: string; text?: string }> = [];
  if (markerCount > 0) marks.push({ key: "marker", icon: "bi-megaphone", title: `AI へのマーカー (未解決 ${markerCount} 件)`, text: String(markerCount) });
  const hide = node.props?.hideOn ?? [];
  if (hide.length) marks.push({ key: "hide", icon: "bi-eye-slash", title: `この幅では出さない: ${hide.map((w) => WIDTH_CLASS_LABELS[w]).join("・")}`, text: hide.map((w) => WIDTH_CLASS_LABELS[w].slice(0, 1)).join("") });
  if (node.props?.params && Object.keys(node.props.params).length) marks.push({ key: "params", icon: "bi-signpost", title: `リンクの引数: ${Object.entries(node.props.params).map(([k, v]) => `${k}=${v}`).join(" / ")}` });
  const pr = item?.presentation;
  if (pr?.selection === "single") marks.push({ key: "sel", icon: "bi-check2-square", title: "行を選べる一覧" });
  if (pr?.rowLink) marks.push({ key: "rowlink", icon: "bi-box-arrow-up-right", title: `行のリンク → ${pr.rowLink.screenRef}` });
  if (!marks.length) return null;
  return (
    <span className="sld-node-marks" data-testid={`layout-node-marks-${node.id}`}>
      {marks.map((m) => <span key={m.key} className="sld-node-mark" title={m.title} aria-label={m.title} data-mark={m.key}><i className={`bi ${m.icon}`} aria-hidden="true" />{m.text}</span>)}
    </span>
  );
}

// ── 寸法とすき間 (続編 第 8 弾 #143) ───────────────────────────────────────

/** 選んでいる部品の寸法と、直前・直後の兄弟・入れ物の内側とのすき間を、紙面の上に重ねて描く。表示だけ (クリックを受けない) */
function MeasureOverlay({ paperRef, selectedId, deps }: { paperRef: React.RefObject<HTMLDivElement | null>; selectedId: string | null; deps: unknown }) {
  const [labels, setLabels] = useState<MeasureLabel[]>([]);
  useEffect(() => {
    const paper = paperRef.current;
    if (!paper) return;
    const compute = () => {
      if (!selectedId) { setLabels([]); return; }
      const el = paper.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(selectedId)}"]`);
      if (!el) { setLabels([]); return; }
      const origin = paper.getBoundingClientRect();
      const box = (e: Element) => { const b = e.getBoundingClientRect(); return { x: b.left - origin.left, y: b.top - origin.top, w: b.width, h: b.height }; };
      const parentEl = el.parentElement?.closest<HTMLElement>("[data-node-id]") ?? null;
      const siblingEls = Array.from(el.parentElement?.children ?? []).filter((c) => c !== el && c instanceof HTMLElement && c.hasAttribute("data-node-id"));
      const idx = Array.from(el.parentElement?.children ?? []).indexOf(el);
      const near = siblingEls.filter((c) => Math.abs(Array.from(el.parentElement?.children ?? []).indexOf(c) - idx) === 1);
      setLabels(measureSelection(box(el), near.map(box), parentEl ? box(parentEl) : null));
    };
    // 描画のあとに測る (部品の大きさは、描画が済まないと分からない)
    const raf = requestAnimationFrame(compute);
    const ro = new ResizeObserver(compute);
    ro.observe(paper);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); };
  }, [paperRef, selectedId, deps]);
  if (labels.length === 0) return null;
  return (
    <div className="sld-measures" aria-hidden="true" data-testid="layout-measures">
      {labels.map((l, i) => l.kind === "size"
        ? <span key={i} className="sld-measure-size" style={{ left: l.x, top: l.y }}>{l.text}</span>
        : <span key={i} className="sld-measure-gap" style={{ left: l.box.x, top: l.box.y, width: l.box.w, height: l.box.h }}><b>{l.text}</b></span>)}
    </div>
  );
}

// ── キャンバス本体 ─────────────────────────────────────────────────────────

export interface LayoutCanvasProps extends Omit<CanvasContextValue, "itemsById" | "nodes"> {
  nodes: LayoutNode[];
  items: ScreenItem[];
  width: number;
  density: "standard" | "compact";
  onDrop: (payload: DragPayload, target: { parentId: string | null; index: number }) => void;
}

export function LayoutCanvas({ nodes, items, width, density, onDrop, ...ctx }: LayoutCanvasProps) {
  const paperRef = useRef<HTMLDivElement>(null);
  const itemsById = useMemo(() => new Map(items.map((i) => [i.id as string, i])), [items]);
  const [target, setTarget] = useState<DropTarget | null>(null);
  // 一覧表の列を任せているビュー定義 (呼び出し側が渡さなければ、ここで読む。#1854)
  const loadedViews = useReferencedViewDefinitions(ctx.viewDefinitions ? [] : items);
  // 見た目の決めごと (呼び出し側が渡さなければ、ここで読む。null は使わない。#1859)
  const loadedTokens = useDesignTokens(ctx.designTokens !== undefined);
  const tokens = ctx.designTokens === undefined ? loadedTokens.def : ctx.designTokens ?? undefined;
  const scheme = ctx.colorScheme ?? "light";
  const paperVars = useMemo(() => designTokensPreviewVars(tokens, scheme, density), [tokens, scheme, density]);
  const pressed = tokens ? designTokensPressedEffect(tokens) : undefined;
  const value = useMemo(() => ({
    ...ctx, itemsById, nodes,
    viewDefinitions: ctx.viewDefinitions ?? loadedViews.viewDefinitions,
    viewDefinitionsLoading: ctx.viewDefinitions ? ctx.viewDefinitionsLoading : loadedViews.loading,
  }), [ctx, itemsById, nodes, loadedViews]);

  const handleDragOver = (e: DragEvent) => {
    const payload = getDragPayload();
    if (!payload || !ctx.editable) return;
    // 紙面の上下の端へ寄せると、自動でスクロールする (長い画面でも、端まで運べる)
    const sc = e.currentTarget as HTMLElement;
    const sr = sc.getBoundingClientRect();
    if (e.clientY < sr.top + 56) sc.scrollTop -= 18;
    else if (e.clientY > sr.bottom - 56) sc.scrollTop += 18;
    const t = computeDropTarget(e.target as Element, e.clientX, e.clientY, payload, nodes);
    if (t) {
      e.preventDefault();
      e.dataTransfer.dropEffect = payload.kind === "move-node" ? "move" : "copy";
    }
    setTarget(t);
  };

  const handleDrop = (e: DragEvent) => {
    e.preventDefault();
    const payload = getDragPayload();
    const t = payload ? computeDropTarget(e.target as Element, e.clientX, e.clientY, payload, nodes) : null;
    setTarget(null);
    setDragPayload(null);
    if (payload && t) onDrop(payload, { parentId: t.parentId, index: t.index });
  };

  return (
    <Ctx.Provider value={value}>
      <div
        className="sld-canvas-scroll"
        // スクロールする領域は、キーボードでも入ってスクロールできるようにする (axe の scrollable-region-focusable。#1611)
        tabIndex={0}
        role="region"
        aria-label="画面デザインの紙面"
        data-theme-audit-skip
        onClick={() => ctx.onSelect(null)}
        onDragOver={handleDragOver}
        onDragLeave={(e) => { if (e.currentTarget === e.target) setTarget(null); }}
        onDrop={handleDrop}
        data-testid="layout-canvas"
      >
        <div ref={paperRef} className={`sld-paper pv-density-${density}${ctx.showNotes ? " pv-show-notes" : ""}${tokens ? " pv-has-tokens" : ""}`} style={{ ...(paperVars as React.CSSProperties), width }}
          data-color-scheme={previewIsDark(tokens, scheme) ? "dark" : undefined} data-pressed={pressed} data-design-tokens={tokens ? String(tokens.name) : undefined} data-testid="layout-paper">
          {ctx.showMeasures && <MeasureOverlay paperRef={paperRef} selectedId={ctx.selectedId} deps={`${nodes.length}:${width}:${density}:${ctx.sampleMode}:${ctx.previewState}:${ctx.showNotes}`} />}
          <div data-drop-parent={ROOT_ID} className="pv-stack pv-root">
            {nodes.map((n) => <NodeView key={n.id} node={n} parentType={null} />)}
            {nodes.length === 0 && (
              <div className="pv-empty-root">
                <i className="bi bi-columns-gap" />
                <p>左の「部品」から、画面に置きたい部品をここへドラッグしてください。</p>
              </div>
            )}
          </div>
        </div>
        {target && <div className="sld-drop-line" style={{ left: target.line.left, top: target.line.top, width: target.line.width, height: target.line.height }} />}
      </div>
    </Ctx.Provider>
  );
}
