import { useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type MouseEvent as ReactMouseEvent } from "react";
import { DEFAULT_ROW_HEIGHT, shouldWindow, useWindowingSuspended, visibleRange, type WindowRange } from "../../utils/windowing";
import { announce } from "../../utils/announce";
import {
  DndContext,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
  rectSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  createColumnHelper,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
} from "@tanstack/react-table";
import type { ListSelection } from "../../hooks/useListSelection";
import type { ListClipboard } from "../../hooks/useListClipboard";
import type { ListSort } from "../../hooks/useListSort";
import { useColumnPrefs } from "../../hooks/useColumnPrefs";
import { applyColumnPrefs, moveColumnTo, setWidth, type ColumnPrefs } from "../../utils/columnPrefs";
import { ColumnPrefsMenu } from "./ColumnPrefsMenu";
import { SelectByConditionMenu } from "./SelectByConditionMenu";
import { ListContextMenu } from "./ListContextMenu";
import { EXPORT_FORMATS, exportRows, toCsv, writeClipboardText, type ExportFormat } from "../../utils/tableExport";
import { buildXlsx } from "@harmony/shared";
import { saveBytesFile, saveTextFile, withBom } from "../analysis/fileIo";
import { groupSegments, UNSET_GROUP_LABEL } from "../../utils/listGroup";
import type { ListGrouping } from "../../hooks/useListGrouping";
import { ListPeek } from "./ListPeek";
import { SelectionActionBar, type BulkConfig } from "./SelectionActionBar";
import { hasOpenModal } from "../../utils/modalScope";
import { showToast } from "../../utils/toast";
import { setRefDragData } from "../../utils/refDrag";
import { UnreadableMark } from "./UnreadableMark";
import { useLongPress } from "../../hooks/useLongPress";
import "../../styles/dataList.css";
import { markOpenHintSeen, useOpenHint } from "../../utils/openHint";

export interface DataListColumn<T> {
  key: string;
  header: ReactNode;
  render: (item: T, index: number) => ReactNode;
  width?: string;
  align?: "left" | "center" | "right";
  className?: string;
  /** ヘッダクリックでソート可能にする */
  sortable?: boolean;
  /** ソート時の比較キー。sortable=true の場合に必須 */
  sortAccessor?: (item: T) => string | number;
}

export type DataListLayout = "list" | "grid";

interface Props<T> {
  /** 表の名前 (読み上げ用。例: 「テーブルのカラム」)。省略すると、名前なし */
  ariaLabel?: string;
  items: T[];
  columns: DataListColumn<T>[];
  getId: (item: T) => string;
  /**
   * No 列に表示する物理順の取得関数 (docs/spec/list-common.md §3.10)。
   * 省略すると表示位置 (index + 1) にフォールバック。
   * 一覧系アイテム (no フィールドを持つ) では `(item) => item.no` を渡すこと。
   */
  getNo?: (item: T) => number;
  selection?: ListSelection<T>;
  clipboard?: ListClipboard<T>;
  sort?: ListSort<T>;
  onActivate?: (item: T, index: number) => void;
  /** 一覧の上に、開き方の案内 (ダブルクリック / Enter) を出す。画面・テーブルなどの一覧に付ける (ISSUE #1528)。表の中の行 (カラムの表など) には付けない */
  openHint?: boolean;
  onReorder?: (fromIndex: number, toIndex: number) => void;
  /**
   * 行の削除ボタン (行ゴミ箱, docs/spec/list-common.md §3.11 / §4.6)。
   * 指定時のみ各行の右端にホバー表示。ソート中も有効 (削除は §3.9 の例外)
   */
  onRowDelete?: (item: T) => void;
  /**
   * 右クリックメニュー (docs/spec/list-common.md §3.11 / §4.6)。
   * 行または空領域の右クリック時に呼ばれる。item=null は空領域 (背景) の右クリック。
   * 実装側で `<ListContextMenu>` を表示する。
   */
  onContextMenu?: (e: ReactMouseEvent, item: T | null) => void;
  /** "list" = 表 (既定) / "grid" = カード */
  layout?: DataListLayout;
  /** grid レイアウト時のカードレンダラ (columns は使われない) */
  renderCard?: (item: T, index: number) => ReactNode;
  showNumColumn?: boolean;
  emptyMessage?: ReactNode;
  className?: string;
  variant?: "light" | "dark";
  /** 削除マーク等で ghost 表示する項目判定 (clipboard.isItemCut と OR される) */
  isItemGhost?: (id: string) => boolean;
  /**
   * 指定すると、列の幅 (見出しの右端のドラッグ)・表示 / 非表示・並び (見出しのドラッグ・「列の設定」) を、
   * この key でブラウザに覚える (UI 改善提案 第 3 弾 #47)。画面ごとに別の key にする。
   */
  prefsKey?: string;
  /**
   * 行が表す参照 (例: `@table.orders`)。指定すると、表表示の行を、入力欄 (参照の補完つき) へドラッグして、参照を入れられる (UI 改善提案 第 3 弾 #51)。
   * キーボードでは「表としてコピー」のメニューの「参照をコピー」→ 入力欄へ貼り付け。null を返す行は、ドラッグできない
   */
  dragRef?: (item: T) => string | null;
  /**
   * グループ表示の選び方 (useListGrouping)。選んでいるときは、同じグループの行が続くように並べた items を渡すこと
   * (useListSort の第 3 引数に grouping.active?.keyOf を渡せば、そうなる)。見出しの行を挟み、見出しで畳める (UI 改善提案 続編 第 6 弾 #102)
   */
  grouping?: ListGrouping<T>;
  /** のぞき見・クイックルックの見出し (省略時は ID)。Space で選んでいる行の中身をカードで見る (続編 第 6 弾 #103 #112) */
  peekTitle?: (item: T) => ReactNode;
  /** 複数の行を選んだとき、下にまとめての操作 (お気に入り・マーカー) を出す (続編 第 6 弾 #110) */
  bulk?: BulkConfig<T>;
  /** 「最近開いた順」の並べ替えボタンを出す (useOpenedSortAccessor で値を足した一覧だけ。続編 第 6 弾 #111) */
  recentSort?: boolean;
  /** 行の印 (名前の重なり・ID の形式など)。理由の文を返すと、No 列に警告の印を出す。問題が無ければ null (続編 第 6 弾 #118) */
  rowMark?: (item: T) => string | null;
}

export function DataList<T>({
  ariaLabel,
  items, columns: allColumns, getId, getNo, selection, clipboard, sort,
  onActivate, openHint, onReorder, onRowDelete, onContextMenu,
  layout = "list",
  renderCard,
  showNumColumn = true,
  emptyMessage,
  className,
  variant = "light",
  isItemGhost,
  prefsKey,
  dragRef,
  grouping,
  peekTitle,
  bulk,
  recentSort,
  rowMark,
}: Props<T>) {
  // ── 列の設定 (幅・表示・並び) ─────────────────────────────────────────
  const [prefs, setPrefs] = useColumnPrefs(prefsKey);
  const columns = useMemo(() => (prefsKey ? applyColumnPrefs(allColumns, prefs) : allColumns), [prefsKey, allColumns, prefs]);
  const orderedAll = useMemo(() => applyColumnPrefs(allColumns, { ...prefs, hidden: [] }), [allColumns, prefs]);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | "button" | null>(null);
  // 件数の変化を、スクリーンリーダーへ伝える (絞り込み・追加・削除。最初の表示では伝えない。続編 第 10 弾 #187)
  const announcedCount = useRef<number | null>(null);
  useEffect(() => {
    if (announcedCount.current !== null && announcedCount.current !== items.length) announce(`${items.length} 件を表示`);
    announcedCount.current = items.length;
  }, [items.length]);
  // 開き方の案内 (ダブルクリック / Enter)。一度でも開いた (または消した) ら、このブラウザでは以後出さない (ISSUE #1528 a)
  const showOpenHint = useOpenHint();
  const activate = useMemo(() => (onActivate ? (item: T, index: number) => { if (openHint) markOpenHintSeen(); onActivate(item, index); } : undefined), [onActivate, openHint]);
  const [showCondition, setShowCondition] = useState(false);
  const [copyMenu, setCopyMenu] = useState<{ x: number; y: number } | null>(null);
  const [groupMenu, setGroupMenu] = useState<{ x: number; y: number } | null>(null);
  /** 表としてコピー: 選んでいる行 (無ければ、見えている行すべて) を、画面に出ている列だけで、他のアプリへ渡せる形にする */
  const copyRefs = async () => {
    const picked = selection && selection.selectedIds.size > 0 ? items.filter((i) => selection.selectedIds.has(getId(i))) : [];
    const refs = picked.map((i) => dragRef?.(i)).filter((r): r is string => !!r);
    if (refs.length === 0) { showToast("参照をコピーする行を、先に選んでください", "info"); return; }
    const ok = await writeClipboardText(refs.join("\n"));
    showToast(ok ? `参照 ${refs.length} 件をコピーしました (入力欄に貼り付けられます)` : "コピーできませんでした (ブラウザがクリップボードを許可していません)", ok ? "info" : "error");
  };
  const copyAsTable = async (format: ExportFormat) => {
    const cols = columns.filter((c) => typeof c.header === "string" && c.sortAccessor);
    const picked = selection && selection.selectedIds.size > 0 ? items.filter((i) => selection.selectedIds.has(getId(i))) : items;
    const text = exportRows(format, cols.map((c) => c.header as string), picked.map((i) => cols.map((c) => c.sortAccessor!(i))));
    const ok = await writeClipboardText(text);
    const label = EXPORT_FORMATS.find((f) => f.format === format)!.label;
    showToast(ok ? `${picked.length} 行を ${label} でコピーしました` : "コピーできませんでした (ブラウザがクリップボードを許可していません)", ok ? "info" : "error");
  };
  /** 表を CSV / Excel のファイルとして保存する (画面に出ている列だけ。選んでいる行があれば、その行だけ) */
  const saveAsFile = (kind: "csv" | "xlsx") => {
    const cols = columns.filter((c) => typeof c.header === "string" && c.sortAccessor);
    const picked = selection && selection.selectedIds.size > 0 ? items.filter((i) => selection.selectedIds.has(getId(i))) : items;
    const headers = cols.map((c) => c.header as string);
    const rows = picked.map((i) => cols.map((c) => c.sortAccessor!(i)));
    const stem = `${prefsKey ?? "list"}-${new Date().toISOString().slice(0, 10)}`;
    if (kind === "csv") saveTextFile(`${stem}.csv`, withBom(toCsv(headers, rows)), "text/csv");
    else saveBytesFile(`${stem}.xlsx`, buildXlsx([{ name: "一覧", rows: [{ cells: headers, style: 1 }, ...rows.map((r) => ({ cells: r.map((v) => String(v ?? "")) }))], colWidths: headers.map(() => 18) }]), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    showToast(`${picked.length} 行を ${kind === "csv" ? "CSV" : "Excel"} ファイルとして保存しました`);
  };

  // ── グループ表示 ──────────────────────────────────────────────────────
  const groupKeyOf = grouping?.active?.keyOf ?? null;
  const groupActive = !!groupKeyOf && layout === "list";
  const [collapsedGroups, setCollapsedGroups] = useState<ReadonlySet<string>>(new Set());
  const toggleGroup = (key: string) => setCollapsedGroups((cur) => { const n = new Set(cur); if (n.has(key)) n.delete(key); else n.add(key); return n; });

  // ── のぞき見 (Space: 選んでいる行のカード。Alt+ホバー: ポインタの近くにカード) ──────────
  const rootRef = useRef<HTMLDivElement>(null);
  const [quickLook, setQuickLook] = useState(false);
  const [hoverPeek, setHoverPeek] = useState<{ id: string; x: number; y: number } | null>(null);
  const peekFor = (id: string) => {
    const index = items.findIndex((i) => getId(i) === id);
    if (index < 0) return null;
    const item = items[index];
    const fields = allColumns.filter((c) => typeof c.header === "string" && c.header !== "").map((c) => ({ label: c.header as string, value: c.render(item, index) }));
    return { title: peekTitle ? peekTitle(item) : id, fields };
  };
  const firstSelectedId = (() => {
    if (!selection || selection.selectedIds.size === 0) return null;
    return items.map(getId).find((id) => selection.selectedIds.has(id)) ?? null;
  })();
  useEffect(() => {
    if (!prefsKey || layout !== "list") return;
    const visible = () => !!rootRef.current && rootRef.current.getClientRects().length > 0;
    const onKey = (e: KeyboardEvent) => {
      if (!visible()) return;
      if (e.key === "Escape" && quickLook) { e.preventDefault(); e.stopPropagation(); setQuickLook(false); return; }
      if (e.key === "Alt") return;
      if (e.key !== " " || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      const t = e.target as HTMLElement | null;
      if (t?.closest?.("input, textarea, select, button, a[href], summary, [contenteditable='true'], [role='dialog']")) return;
      if (hasOpenModal()) return;
      if (quickLook) { e.preventDefault(); setQuickLook(false); return; }
      if (!selection || selection.selectedIds.size === 0) return;
      e.preventDefault();
      setQuickLook(true);
    };
    const clearHover = () => setHoverPeek(null);
    const onKeyUp = (e: KeyboardEvent) => { if (e.key === "Alt") clearHover(); };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", clearHover);
    return () => { document.removeEventListener("keydown", onKey, true); document.removeEventListener("keyup", onKeyUp); window.removeEventListener("blur", clearHover); };
  }, [prefsKey, layout, quickLook, selection]);
  // 選んでいる行が無くなったら閉じる
  useEffect(() => { if (quickLook && !firstSelectedId) setQuickLook(false); }, [quickLook, firstSelectedId]);

  // 条件で選べる列 (並べ替えに使う値の取り出し方がある列)
  const conditionColumns = useMemo(
    () => allColumns.filter((c) => typeof c.header === "string" && c.sortAccessor).map((c) => ({ key: c.key, label: c.header as string, accessor: c.sortAccessor! })),
    [allColumns],
  );
  const [dragCol, setDragCol] = useState<string | null>(null);
  const [overCol, setOverCol] = useState<string | null>(null);
  const headRef = useRef<HTMLTableRowElement>(null);
  const measured = () => {
    const out: Record<string, number> = {};
    headRef.current?.querySelectorAll<HTMLElement>("th[data-col-key]").forEach((th) => { out[th.dataset.colKey!] = th.getBoundingClientRect().width; });
    return out;
  };
  const startResize = (e: ReactPointerEvent<HTMLElement>, key: string) => {
    e.preventDefault(); e.stopPropagation();
    const th = e.currentTarget.closest("th") as HTMLElement;
    const startX = e.clientX;
    const startW = th.getBoundingClientRect().width;
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setPrefs((p) => setWidth(p, key, startW + ev.clientX - startX));
    const up = () => { target.removeEventListener("pointermove", move); target.removeEventListener("pointerup", up); target.removeEventListener("pointercancel", up); };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };
  const onHeaderDrop = (e: ReactDragEvent, target: string) => {
    e.preventDefault();
    if (dragCol && dragCol !== target) {
      const keys = orderedAll.map((c) => c.key);
      setPrefs((p: ColumnPrefs) => ({ ...p, order: moveColumnTo(keys, dragCol, target) }));
    }
    setDragCol(null); setOverCol(null);
  };

  // docs/spec/list-common.md §3.9: ソート中は「並び替え Read-only モード」
  // D&D ハンドル・ドロップを無効化する
  const sortActive = (sort?.sortKeys.length ?? 0) > 0;
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
  );

  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);

  const tanstackColumns = useMemo<ColumnDef<T>[]>(() => {
    const helper = createColumnHelper<T>();
    return columns.map((col) =>
      helper.display({
        id: col.key,
        header: () => col.header,
        cell: (ctx) => col.render(ctx.row.original, ctx.row.index),
        meta: { align: col.align, className: col.className, width: col.width, sortable: col.sortable },
      }),
    );
  }, [columns]);

  // TanStack Table のフックは React 19 の incompatible-library ルールに引っかかるが、
  // 推奨どおりのトップレベル呼び出しであり、戻り値は同期レンダーでのみ使用する。
  // eslint-disable-next-line react-hooks/incompatible-library
  const table = useReactTable({
    data: items,
    columns: tanstackColumns,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (row) => getId(row),
  });

  const handleDragStart = (e: { active: { id: string | number } }) => {
    setActiveDragId(String(e.active.id));
    setOverId(null);
  };

  const handleDragOver = (e: DragOverEvent) => {
    setOverId(e.over ? String(e.over.id) : null);
  };

  const handleDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    setActiveDragId(null);
    setOverId(null);
    if (sortActive || groupActive) return;
    if (!over || !onReorder) return;
    if (active.id === over.id) return;
    const fromIndex = items.findIndex((it) => getId(it) === active.id);
    const toIndex = items.findIndex((it) => getId(it) === over.id);
    if (fromIndex < 0 || toIndex < 0) return;
    onReorder(fromIndex, toIndex);
  };

  const handleDragCancel = () => {
    setActiveDragId(null);
    setOverId(null);
  };

  // 行が多い一覧は、見える範囲の行だけ描く (続編 第 10 弾 #192)。画面内の検索を開いている間は止める
  const windowSuspended = useWindowingSuspended();
  const windowed = layout === "list" && shouldWindow(items.length, groupActive, windowSuspended);
  const bodyRef = useRef<HTMLTableSectionElement>(null);
  const rowHeight = useRef(DEFAULT_ROW_HEIGHT);
  const [range, setRange] = useState<WindowRange>({ start: 0, end: 60 });
  useEffect(() => {
    if (!windowed) return;
    const body = bodyRef.current;
    if (!body) return;
    // スクロールする入れ物 (いちばん近い overflow が auto / scroll の親。なければ、文書全体)
    let parent: HTMLElement | null = body.parentElement;
    while (parent && !/(auto|scroll)/.test(getComputedStyle(parent).overflowY)) parent = parent.parentElement;
    const scroller: HTMLElement | Window = parent ?? window;
    let raf = 0;
    const compute = () => {
      raf = 0;
      const row = body.querySelector<HTMLElement>("tr.data-list-row");
      if (row) rowHeight.current = Math.max(20, row.getBoundingClientRect().height);
      const top = body.getBoundingClientRect().top;
      const scrollTop = parent ? parent.scrollTop : window.scrollY;
      const viewport = parent ? parent.clientHeight : window.innerHeight;
      const base = parent ? parent.getBoundingClientRect().top : 0;
      // 一覧の先頭 (tbody の先頭。上の余白の行も tbody の中にある) の、入れ物の先頭からの距離
      const listTop = top - base + scrollTop;
      const next = visibleRange({ scrollTop, viewport, listTop, rowHeight: rowHeight.current, count: items.length });
      setRange((cur) => (cur.start === next.start && cur.end === next.end ? cur : next));
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(compute); };
    scroller.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    schedule(); // 最初の範囲 (描画のあとに測る)
    return () => { scroller.removeEventListener("scroll", schedule); window.removeEventListener("resize", schedule); if (raf) cancelAnimationFrame(raf); };
  }, [windowed, items.length]);

  const showHandle = !!onReorder && layout === "list";
  const handleDisabled = showHandle && (sortActive || groupActive);
  const ids = items.map(getId);
  const rootClass = [
    "data-list",
    `data-list-layout-${layout}`,
    `data-list-${variant}`,
    items.length === 0 ? "data-list-empty" : "",
    prefsKey ? "data-list-has-prefs" : "",
    className ?? "",
  ].filter(Boolean).join(" ");

  /**
   * 仕様 §3.1「何もない領域のクリック: 選択解除 (一覧コンテナの背景領域に限定)」
   * 行/カード/ヘッダ/インタラクティブ要素の外側クリックで選択解除する。
   */
  const handleRootClick = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!selection) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('[data-row-id], button, input, select, textarea, th, a')) {
      return;
    }
    selection.clearSelection();
  };

  /**
   * docs/spec/list-common.md §3.11: 空領域右クリック
   * 行の右クリックは DataListRow / DataListCard 側で個別に捕捉。
   * ここでは「行以外の場所 (背景・ヘッダ等)」での右クリックを拾って item=null で呼ぶ。
   */
  const handleRootContextMenu = (e: ReactMouseEvent<HTMLDivElement>) => {
    if (!onContextMenu) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (target.closest('[data-row-id]')) return; // 行の右クリックは行側で拾う
    e.preventDefault();
    onContextMenu(e, null);
  };

  if (items.length === 0) {
    return (
      <div
        className={rootClass}
        data-testid="data-list"
        onClick={handleRootClick}
        onContextMenu={onContextMenu ? handleRootContextMenu : undefined}
      >
        {emptyMessage ?? <span>データがありません</span>}
      </div>
    );
  }

  const strategy = layout === "grid" ? rectSortingStrategy : verticalListSortingStrategy;

  /** ドロップ位置インジケータ: 対象行が active より下なら bottom-line、上なら top-line */
  const dropIndicatorFor = (rowId: string): "top" | "bottom" | null => {
    if (!activeDragId || !overId) return null;
    if (rowId !== overId) return null;
    if (activeDragId === overId) return null;
    const activeIdx = items.findIndex((it) => getId(it) === activeDragId);
    const overIdx = items.findIndex((it) => getId(it) === overId);
    if (activeIdx < 0 || overIdx < 0) return null;
    return activeIdx < overIdx ? "bottom" : "top";
  };

  const isRowGhost = (id: string): boolean => {
    if (isItemGhost?.(id)) return true;
    if (clipboard?.isItemCut(id)) return true;
    return false;
  };

  return (
    <div
      ref={rootRef}
      className={rootClass}
      data-testid="data-list"
      onClick={handleRootClick}
      onContextMenu={onContextMenu ? handleRootContextMenu : undefined}
    >
      {openHint && activate && showOpenHint && items.length > 0 && (
        <p className="data-list-open-hint" data-testid="data-list-open-hint">
          <i className="bi bi-info-circle" aria-hidden="true" /> 行 (カード) を<strong>ダブルクリック</strong>、または選んで <kbd>Enter</kbd> で開きます。1 回のクリックは選ぶだけです。
          <button type="button" className="data-list-open-hint-close" aria-label="この案内を消す" onClick={(e) => { e.stopPropagation(); markOpenHintSeen(); }}><i className="bi bi-x-lg" aria-hidden="true" /></button>
        </p>
      )}
      {prefsKey && layout === "list" && (
      <div className="data-list-colmenu-bar">
        {grouping && grouping.options.length > 0 && (
          <button type="button" className={`data-list-colmenu-btn data-list-group-btn${grouping.active ? " is-on" : ""}`} aria-haspopup="menu" aria-pressed={!!grouping.active}
            title={grouping.active ? `${grouping.active.label}でまとめています (押すと変える)` : "同じ値の行をまとめて、見出しで畳めるようにします"} aria-label="グループ表示" data-testid="data-list-group-btn"
            onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setMenuAt(null); setShowCondition(false); setCopyMenu(null); setGroupMenu(groupMenu ? null : { x: r.left, y: r.bottom + 2 }); }}>
            <i className="bi bi-collection" />
          </button>
        )}
        {recentSort && sort && (
          <button type="button" className={`data-list-colmenu-btn data-list-recent-btn${sort.getSortDirection("opened") ? " is-on" : ""}`} aria-pressed={!!sort.getSortDirection("opened")}
            title="最近開いた順に並べる (このブラウザで開いた順。もう一度押すと元の並びに戻ります)" aria-label="最近開いた順" data-testid="data-list-recent"
            onClick={(e) => { e.stopPropagation(); if (sort.getSortDirection("opened")) sort.clearSort(); else sort.setSortKeys([{ columnKey: "opened", direction: "asc" }]); }}>
            <i className="bi bi-clock-history" />
          </button>
        )}
        {conditionColumns.length > 0 && (
          <button type="button" className="data-list-colmenu-btn data-list-condmenu-btn" title="表としてコピー・保存 (Markdown・TSV・JSON・CSV・Excel。他のアプリや AI へ渡せます)" aria-label="表としてコピー" aria-haspopup="true"
            onClick={(e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); setMenuAt(null); setShowCondition(false); setGroupMenu(null); setCopyMenu(copyMenu ? null : { x: r.left, y: r.bottom + 2 }); }} data-testid="data-list-copymenu">
            <i className="bi bi-clipboard-data" />
          </button>
        )}
        {selection && conditionColumns.length > 0 && (
          <button type="button" className="data-list-colmenu-btn data-list-condmenu-btn" title="条件で行を選ぶ" aria-label="条件で行を選ぶ" aria-haspopup="true"
            onClick={(e) => { e.stopPropagation(); setMenuAt(null); setCopyMenu(null); setShowCondition((v) => !v); }} data-testid="data-list-condmenu">
            <i className="bi bi-ui-checks" />
          </button>
        )}
        <button type="button" className="data-list-colmenu-btn" title="列の設定 (表示・並び・幅)" aria-label="列の設定" aria-haspopup="true" onClick={(e) => { e.stopPropagation(); setShowCondition(false); setCopyMenu(null); setMenuAt(menuAt ? null : "button"); }} data-testid="data-list-colmenu">
          <i className="bi bi-layout-three-columns" />
        </button>
        {groupMenu && grouping && (
          <ListContextMenu x={groupMenu.x} y={groupMenu.y} onClose={() => setGroupMenu(null)}
            items={[
              { key: "group-none", label: "まとめない", icon: grouping.active ? "bi-circle" : "bi-check-circle-fill", onClick: () => grouping.setGroup(null) },
              ...grouping.options.map((o) => ({ key: `group-${o.id}`, label: `${o.label}でまとめる`, icon: grouping.active?.id === o.id ? "bi-check-circle-fill" : "bi-circle", onClick: () => grouping.setGroup(o.id) })),
            ]} />
        )}
        {copyMenu && (
          <ListContextMenu x={copyMenu.x} y={copyMenu.y} onClose={() => setCopyMenu(null)}
            items={[
              ...EXPORT_FORMATS.map((f) => ({ key: `copy-${f.format}`, label: `${selection && selection.selectedIds.size > 0 ? `選んだ ${selection.selectedIds.size} 行` : `すべての ${items.length} 行`}を ${f.label} でコピー`, icon: "bi-clipboard", onClick: () => { void copyAsTable(f.format); } })),
              { key: "save-csv", label: `${selection && selection.selectedIds.size > 0 ? `選んだ ${selection.selectedIds.size} 行` : `すべての ${items.length} 行`}を CSV ファイルで保存 (Excel で開けます)`, icon: "bi-filetype-csv", onClick: () => saveAsFile("csv") },
              { key: "save-xlsx", label: `${selection && selection.selectedIds.size > 0 ? `選んだ ${selection.selectedIds.size} 行` : `すべての ${items.length} 行`}を Excel ファイル (.xlsx) で保存`, icon: "bi-file-earmark-excel", onClick: () => saveAsFile("xlsx") },
              ...(dragRef ? [{ key: "copy-refs", label: "選んだ行の参照 (@…) をコピー", icon: "bi-at", disabled: !selection || selection.selectedIds.size === 0, disabledReason: "参照をコピーする行を、先に選んでください", onClick: () => { void copyRefs(); } }] : []),
            ]} />
        )}
        {showCondition && selection && (
          <SelectByConditionMenu items={items} getId={getId} columns={conditionColumns} selectedIds={selection.selectedIds}
            onSelect={(ids) => selection.setSelectedIds(ids)} onClose={() => setShowCondition(false)} />
        )}
        {menuAt && (
        <ColumnPrefsMenu
          columns={orderedAll.map((c) => ({ key: c.key, label: typeof c.header === "string" ? c.header : c.key }))}
          prefs={prefs}
          measured={measured()}
          onChange={setPrefs}
          onClose={() => setMenuAt(null)}
          at={menuAt === "button" ? undefined : menuAt}
        />
        )}
      </div>
      )}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragStart={handleDragStart}
        onDragOver={handleDragOver}
        onDragEnd={handleDragEnd}
        onDragCancel={handleDragCancel}
      >
        <SortableContext items={ids} strategy={strategy}>
          {layout === "list" ? (
            <table className="data-list-table" role="grid" aria-multiselectable={selection ? true : undefined} aria-rowcount={items.length + 1} aria-label={ariaLabel}>
              <thead>
                <tr ref={headRef}>
                  {showHandle && <th className="data-list-th-handle" aria-label="並び替えハンドル" />}
                  {showNumColumn && <th className="data-list-th-num">No</th>}
                  {onRowDelete && <th className="data-list-th-row-delete" aria-label="削除" />}
                  {table.getHeaderGroups()[0].headers.map((header) => {
                    const col = columns.find((c) => c.key === header.column.id)!;
                    const widthPx = prefs.widths[col.key];
                    const dir = sort?.getSortDirection(col.key) ?? null;
                    const rank = sort?.getSortRank(col.key) ?? null;
                    const isSortable = !!col.sortable && !!sort;
                    return (
                      <th
                        key={col.key}
                        role="columnheader"
                        aria-sort={isSortable ? (dir === "asc" ? "ascending" : dir === "desc" ? "descending" : "none") : undefined}
                        data-col-key={col.key}
                        className={[col.className, isSortable ? "data-list-th-sortable" : "", dir ? "data-list-th-sorted" : "", overCol === col.key && dragCol !== col.key ? "data-list-th-dropover" : ""].filter(Boolean).join(" ")}
                        style={widthPx ? { width: widthPx, minWidth: widthPx, maxWidth: widthPx, textAlign: col.align } : { width: col.width, textAlign: col.align }}
                        onClick={isSortable ? (e) => sort!.toggleSort(col.key, { addKey: e.shiftKey }) : undefined}
                        draggable={!!prefsKey}
                        onDragStart={prefsKey ? (e) => { setDragCol(col.key); e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", col.key); } : undefined}
                        onDragOver={prefsKey && dragCol ? (e) => { e.preventDefault(); setOverCol(col.key); } : undefined}
                        onDrop={prefsKey ? (e) => onHeaderDrop(e, col.key) : undefined}
                        onDragEnd={prefsKey ? () => { setDragCol(null); setOverCol(null); } : undefined}
                        onContextMenu={prefsKey ? (e) => { e.preventDefault(); e.stopPropagation(); setMenuAt({ x: e.clientX, y: e.clientY }); } : undefined}
                      >
                        <span className="data-list-th-content">
                          {rank !== null && <span className="data-list-sort-rank">{toCircled(rank)}</span>}
                          {col.header as ReactNode}
                          {dir && <i className={`bi ${dir === "asc" ? "bi-caret-up-fill" : "bi-caret-down-fill"} data-list-sort-icon`} />}
                        </span>
                        {prefsKey && (
                          <span
                            className="data-list-col-resize" role="separator" aria-orientation="vertical" aria-label="列の幅 (ドラッグで変える。ダブルクリックで自動)"
                            title="ドラッグで幅を変える / ダブルクリックで自動に戻す" data-testid={`data-list-col-resize-${col.key}`}
                            draggable={false}
                            onPointerDown={(e) => startResize(e, col.key)}
                            onClick={(e) => e.stopPropagation()}
                            onDoubleClick={(e) => { e.stopPropagation(); setPrefs((p) => setWidth(p, col.key, null)); }}
                          />
                        )}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody ref={bodyRef}>
                {(() => {
                  const segs = groupActive ? groupSegments(items, groupKeyOf!) : null;
                  const colSpan = (showHandle ? 1 : 0) + (showNumColumn ? 1 : 0) + (onRowDelete ? 1 : 0) + columns.length;
                  const rowOf = (item: T, index: number) => {
                    const id = getId(item);
                    return (
                      <DataListRow
                        key={id}
                        item={item}
                        index={index}
                        getId={getId}
                        getNo={getNo}
                        columns={columns}
                        selection={selection}
                        ghost={isRowGhost(id)}
                        onActivate={activate}
                        onRowDelete={onRowDelete}
                        onContextMenu={onContextMenu}
                        showHandle={showHandle}
                        handleDisabled={handleDisabled}
                        showNumColumn={showNumColumn}
                        dropIndicator={dropIndicatorFor(id)}
                        refText={dragRef?.(item) ?? null}
                        mark={rowMark?.(item) ?? null}
                        onAltHover={prefsKey ? (e) => { if (e.altKey) setHoverPeek((h) => (h && h.id === id ? { ...h, x: e.clientX, y: e.clientY } : { id, x: e.clientX, y: e.clientY })); else if (hoverPeek) setHoverPeek(null); } : undefined}
                        onHoverEnd={() => setHoverPeek((h) => (h?.id === id ? null : h))}
                      />
                    );
                  };
                  if (!segs && windowed) {
                    const start = Math.min(range.start, items.length);
                    const end = Math.min(Math.max(range.end, start), items.length);
                    const spacer = (key: string, rows: number) => rows > 0 ? (
                      <tr key={key} className="data-list-spacer" aria-hidden="true" data-testid={key}><td colSpan={colSpan} style={{ height: rows * rowHeight.current, padding: 0, border: 0 }} /></tr>
                    ) : null;
                    return [spacer("data-list-spacer-top", start), ...items.slice(start, end).map((item, i) => rowOf(item, start + i)), spacer("data-list-spacer-bottom", items.length - end)];
                  }
                  if (!segs) return items.map(rowOf);
                  return segs.flatMap((seg) => {
                    const open = !collapsedGroups.has(seg.key);
                    return [
                      <tr key={`group:${seg.key}`} className="data-list-group-row" data-testid="data-list-group" data-group={seg.key}>
                        <td colSpan={colSpan}>
                          <button type="button" className="data-list-group-toggle" aria-expanded={open} onClick={() => toggleGroup(seg.key)} data-testid="data-list-group-toggle">
                            <i className={`bi ${open ? "bi-caret-down-fill" : "bi-caret-right-fill"}`} aria-hidden="true" />
                            <b>{seg.key === UNSET_GROUP_LABEL ? seg.key : `${grouping!.active!.label}: ${seg.key}`}</b>
                            <span className="data-list-group-count">{seg.count} 件</span>
                          </button>
                        </td>
                      </tr>,
                      ...(open ? items.slice(seg.start, seg.start + seg.count).map((item, i) => rowOf(item, seg.start + i)) : []),
                    ];
                  });
                })()}
              </tbody>
            </table>
          ) : (
            <div className="data-list-grid">
              {items.map((item, index) => {
                const id = getId(item);
                const card = (
                  <DataListCard
                    key={id}
                    item={item}
                    index={index}
                    getId={getId}
                    selection={selection}
                    ghost={isRowGhost(id)}
                    onActivate={activate}
                    onRowDelete={onRowDelete}
                    onContextMenu={onContextMenu}
                    renderCard={renderCard}
                    draggable={!!onReorder && !sortActive && !groupKeyOf}
                    dropIndicator={dropIndicatorFor(id)}
                  />
                );
                // グループ表示のとき: グループの先頭のカードの前に、見出しを 1 行で挟む
                const gk = groupKeyOf ? (groupKeyOf(item) || UNSET_GROUP_LABEL) : null;
                const prevKey = groupKeyOf && index > 0 ? (groupKeyOf(items[index - 1]) || UNSET_GROUP_LABEL) : null;
                if (gk !== null && gk !== prevKey) {
                  return [
                    <div key={`group:${gk}:${index}`} className="data-list-group-head" data-testid="data-list-group">
                      <b>{gk === UNSET_GROUP_LABEL ? gk : `${grouping!.active!.label}: ${gk}`}</b>
                    </div>,
                    card,
                  ];
                }
                return card;
              })}
            </div>
          )}
        </SortableContext>
      </DndContext>
      {bulk && selection && selection.selectedIds.size >= 2 && layout === "list" && (
        <SelectionActionBar items={items.filter((i) => selection.selectedIds.has(getId(i)))} bulk={bulk} onClear={() => selection.clearSelection()} />
      )}
      {quickLook && firstSelectedId && (() => { const p = peekFor(firstSelectedId); return p ? <ListPeek title={p.title} fields={p.fields} onClose={() => setQuickLook(false)} /> : null; })()}
      {!quickLook && hoverPeek && (() => { const p = peekFor(hoverPeek.id); return p ? <ListPeek title={p.title} fields={p.fields} at={{ x: hoverPeek.x, y: hoverPeek.y }} /> : null; })()}
    </div>
  );
}

interface RowProps<T> {
  item: T;
  index: number;
  getId: (item: T) => string;
  getNo?: (item: T) => number;
  columns: DataListColumn<T>[];
  selection?: ListSelection<T>;
  ghost: boolean;
  onActivate?: (item: T, index: number) => void;
  onRowDelete?: (item: T) => void;
  onContextMenu?: (e: ReactMouseEvent, item: T | null) => void;
  showHandle: boolean;
  handleDisabled: boolean;
  showNumColumn: boolean;
  dropIndicator: "top" | "bottom" | null;
  /** 入力欄へドラッグして入れられる参照 (無ければ、ドラッグできない) */
  refText: string | null;
  /** 行の印の理由 (無ければ null) */
  mark?: string | null;
  /** ポインタが行の上で動いた (Alt を押していたら、のぞき見を出す) */
  onAltHover?: (e: ReactMouseEvent) => void;
  onHoverEnd?: () => void;
}

function DataListRow<T>({
  item, index, getId, getNo, columns, selection, ghost, onActivate, onRowDelete, onContextMenu,
  showHandle, handleDisabled, showNumColumn, dropIndicator, refText, mark, onAltHover, onHoverEnd,
}: RowProps<T>) {
  const id = getId(item);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id, disabled: handleDisabled });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : ghost ? 0.5 : undefined,
  };

  const selected = selection?.isSelected(id) ?? false;
  const indicatorClass = dropIndicator === "top"
    ? " drop-indicator-top"
    : dropIndicator === "bottom"
      ? " drop-indicator-bottom"
      : "";

  const handleProps = handleDisabled ? {} : { ...attributes, ...listeners };
  // タッチ・ペンの長押し = 右クリック (UI 改善提案 第 3 弾 #59)
  const longPress = useLongPress((x, y) => {
    if (!onContextMenu) return;
    if (selection && !selection.isSelected(id)) selection.setSelectedIds(new Set([id]));
    onContextMenu({ preventDefault: () => undefined, stopPropagation: () => undefined, clientX: x, clientY: y } as unknown as ReactMouseEvent, item);
  }, !!onContextMenu);

  const handleContextMenu = (e: ReactMouseEvent) => {
    if (!onContextMenu) return;
    e.preventDefault();
    // 右クリックで未選択行ならその行を選択 (エクスプローラ流)
    if (selection && !selection.isSelected(id)) {
      selection.setSelectedIds(new Set([id]));
    }
    onContextMenu(e, item);
  };

  return (
    <tr
      ref={setNodeRef}
      style={style}
      className={`data-list-row${selected ? " selected" : ""}${ghost ? " ghost" : ""}${indicatorClass}`}
      aria-selected={selection ? selected : undefined}
      aria-rowindex={index + 2}
      onClick={(e) => selection?.handleRowClick(id, e)}
      onDoubleClick={() => onActivate?.(item, index)}
      onContextMenu={onContextMenu ? handleContextMenu : undefined}
      onMouseMove={onAltHover}
      onMouseLeave={onHoverEnd}
      data-testid="data-list-row"
      data-row-id={id}
      {...longPress}
      draggable={!!refText}
      onDragStart={refText ? (e) => {
        // 並べ替えのつまみ (dnd-kit) のドラッグとは、別のもの
        if ((e.target as HTMLElement).closest(".data-list-td-handle")) { e.preventDefault(); return; }
        setRefDragData(e.dataTransfer, refText);
      } : undefined}
    >
      {showHandle && (
        <td
          className={`data-list-td-handle${handleDisabled ? " disabled" : ""}`}
          {...handleProps}
          aria-label={handleDisabled ? "並び替え (ソート中は無効)" : "並び替え"}
          title={handleDisabled ? "ソート中は無効 (ソート解除で利用可能)" : undefined}
        >
          <i className="bi bi-grip-vertical" />
        </td>
      )}
      {showNumColumn && (
        <td className="data-list-td-num">
          {mark && <i className="bi bi-exclamation-triangle-fill data-list-row-mark" role="img" aria-label={`要確認: ${mark}`} title={mark} data-testid="data-list-row-mark" />}
          {getNo ? getNo(item) : index + 1}
        </td>
      )}
      {onRowDelete && (
        <td className="data-list-td-row-delete-cell">
          <button
            type="button"
            className="data-list-td-row-delete"
            aria-label="この行を削除"
            title="削除"
            onClick={(e) => { e.stopPropagation(); onRowDelete(item); }}
          >
            <i className="bi bi-trash" />
          </button>
        </td>
      )}
      {columns.map((col) => (
        <td
          key={col.key}
          className={col.className}
          style={{ textAlign: col.align }}
        >
          {col.render(item, index)}
        </td>
      ))}
    </tr>
  );
}

interface CardProps<T> {
  item: T;
  index: number;
  getId: (item: T) => string;
  selection?: ListSelection<T>;
  ghost: boolean;
  onActivate?: (item: T, index: number) => void;
  onRowDelete?: (item: T) => void;
  onContextMenu?: (e: ReactMouseEvent, item: T | null) => void;
  renderCard?: (item: T, index: number) => ReactNode;
  draggable: boolean;
  dropIndicator: "top" | "bottom" | null;
}

function DataListCard<T>({
  item, index, getId, selection, ghost, onActivate, onRowDelete, onContextMenu,
  renderCard, draggable, dropIndicator,
}: CardProps<T>) {
  const id = getId(item);
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: !draggable,
  });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : ghost ? 0.5 : undefined,
    position: "relative" as const,
  };
  const selected = selection?.isSelected(id) ?? false;
  const indicatorClass = dropIndicator === "top"
    ? " drop-indicator-left"
    : dropIndicator === "bottom"
      ? " drop-indicator-right"
      : "";

  const handleContextMenu = (e: ReactMouseEvent) => {
    if (!onContextMenu) return;
    e.preventDefault();
    if (selection && !selection.isSelected(id)) {
      selection.setSelectedIds(new Set([id]));
    }
    onContextMenu(e, item);
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`data-list-card${selected ? " selected" : ""}${ghost ? " ghost" : ""}${indicatorClass}`}
      onClick={(e) => selection?.handleRowClick(id, e)}
      onDoubleClick={() => onActivate?.(item, index)}
      onContextMenu={onContextMenu ? handleContextMenu : undefined}
      data-testid="data-list-card"
      data-row-id={id}
      // 並べ替えの部品が付ける属性のうち、役割は「ボタン」にしない: カードの中には操作部品 (メニュー・削除など) があり、
      // ボタンの中の操作部品は、読み上げ・キーボードで届かない (axe の nested-interactive。#1611)。フォーカスと、並べ替えの操作の説明 (aria-describedby) は残す
      {...(draggable ? { tabIndex: attributes.tabIndex, "aria-describedby": attributes["aria-describedby"], "aria-disabled": attributes["aria-disabled"], role: "group", "aria-roledescription": "並べ替えできる項目" } : {})}
      {...(draggable ? listeners : {})}
    >
      {renderCard ? renderCard(item, index) : <span>{id}</span>}
      {/* 設計のファイルが読めない行 (一覧を持たない形。#1829) は、どの一覧のカードにも印を出す */}
      <UnreadableMark item={item} />
      {onRowDelete && (
        <button
          type="button"
          className="data-list-card-row-delete"
          aria-label="このカードを削除"
          title="削除"
          onClick={(e) => { e.stopPropagation(); onRowDelete(item); }}
          onPointerDown={(e) => e.stopPropagation()} /* カード全体が D&D ハンドルのため伝播を止める */
        >
          <i className="bi bi-trash" />
        </button>
      )}
    </div>
  );
}

function toCircled(n: number): string {
  // ① ② ③ ...
  if (n < 1 || n > 20) return String(n);
  const base = 0x2460; // ①
  return String.fromCharCode(base + n - 1);
}
