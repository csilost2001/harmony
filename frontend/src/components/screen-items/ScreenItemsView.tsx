/**
 * 画面項目定義ビュー (#318 プロトタイプ、#323 既存画面からの抽出対応)。
 *
 * #696: per-screen タブ化。useParams<{ screenId }> で画面 ID を取得し、
 * 1 画面 = 1 タブ = 1 draft モデルに統一。
 *
 * 項目追加経路 2 つ:
 * 1. 空欄追加 (従来)
 * 2. 業務部品デザイナで部品を置くときに作る / 未配置の項目を置く (docs/spec/screen-layout.md)
 */
import { matchesBinding } from "../../utils/shortcutBindings";
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useNavigate } from "react-router-dom";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
import { useGridKeyboard } from "../../hooks/useGridKeyboard";
import { TableSubToolbar } from "../table/TableSubToolbar";
import { EditorHeader } from "../common/EditorHeader";
import { useAfterUpdate } from "../../hooks/useAfterUpdate";
import { RenameEntityDialog } from "../common/RenameEntityDialog";
import { ReferencesButton } from "../common/ReferencesButton";
import { PasteItemsDialog } from "./PasteItemsDialog";
import { ScreenItemMainRow } from "./ScreenItemMainRow";
import { ItemsDetailPanel } from "./ItemsDetailPanel";
import { reconcileRowKeys } from "../../utils/itemRowKeys";
import { useScreenLayoutIssues } from "../screen-layout/useScreenLayoutIssues";
import { useScreenDesignIssues } from "../screen-layout/inspector/useScreenDesignIssues";
import { fieldKeyTarget, type DetailTab, type DetailTarget } from "../screen-layout/inspector/inspectorModel";
import type { ScreenRefs } from "../screen-layout/inspector/behaviorModel";
import { PendingItemDeleteDialog, PendingRenameDialog, PendingResetDialog, type PendingItemDelete, type PendingRename, type PendingReset } from "./ScreenItemsConfirmDialogs";
import { removeNode as removeLayoutNode, walkLayout as walkLayoutNodes } from "@harmony/shared";
import { nodesOrphanedByDelete } from "./itemDeletePlan";
import { useScreenItemsReferenceData } from "./useScreenItemsReferenceData";
import { ItemsFromTableDialog } from "./ItemsFromTableDialog";
import { ItemColumnMismatchPanel } from "./ItemColumnMismatchPanel";
import { itemSections, layoutOrder, reorderItems } from "../../utils/itemSections";
import { RemoteMarkerPanel } from "../common/RemoteMarkerPanel";
import { anchorPathItem } from "@harmony/shared";
import { unresolvedCountByPath } from "../../utils/markerDoc";
import { usePageCommands } from "../../hooks/usePageCommands";
import { buildTermIndex } from "../../utils/columnSuggestion";
import { draftErrorMessages, planItemAutofill } from "../../utils/itemSuggestion";
import { isPasteIntoField, looksLikeSpreadsheet } from "../../utils/pasteDetect";
import type { ParsedItem } from "../../utils/itemPaste";
import { RenameEntityUndoToast } from "../common/RenameEntityUndoToast";
import { useRenameEntityUndoToast } from "../common/useRenameEntityUndoToast";
import { handleRenameSuccess } from "../../utils/handleRenameSuccess";
import type { ScreenEditorHost } from "../screen-editor/useScreenEditorHost";
import { loadProject } from "../../store/flowStore";
import { checkScreenItemConventionReferences } from "../../schemas/conventionsValidator";
import type { ConventionIssue } from "../../schemas/conventionsValidator";
import { mcpBridge } from "../../mcp/mcpBridge";
import { sendDraftUpdate } from "../../utils/draftUpdate";
import type {
  ScreenItem,
  Identifier,
} from "../../types/v3";
import type { ScreenItemsDocument } from "../../store/screenItemsStore";
import type { Marker } from "../../types/v3";
import { generateAutoId, getFieldTypePrefix } from "../../utils/screenItemNaming";
import "../../styles/screen-items.css";
import "../../styles/editMode.css";

// #1145 Phase-6: 共通定数 + 出力設定 sub-form を `internal/` 配下に分離
import {
  DISPLAY_FORMAT_PRESETS,
  JS_IDENTIFIER_RE,
} from "./internal/screenItemsConstants";
import { EmptyState } from "../common/EmptyState";
import { reportFailure } from "../../utils/failureToast";
import { isInsideModal } from "../../utils/modalScope";
import { ClipboardHistoryMenu } from "../common/ClipboardHistoryMenu";
import { useListClipboard } from "../../hooks/useListClipboard";
import { BulkEditDialog } from "../common/BulkEditDialog";
import { applyBulkPatch } from "../../utils/bulkEdit";
import { ITEM_BULK_FIELDS } from "./bulkItemFields";
import { conflictingItemIds, planItemPaste } from "../../utils/itemClipboard";
import { showToast } from "../../utils/toast";
import { SnippetMenu } from "../common/SnippetMenu";
import { HelpHint } from "../help/HelpHint";
import { GridFillHandle } from "../common/GridFillHandle";
import { useRowDragReorder } from "../../hooks/useRowDragReorder";
import { moveItem } from "../../utils/rowReorder";
import { renameItemInDocument } from "./renameItemInDocument";
import { useLayoutComponents } from "../../store/layoutComponentStore";
import { useJumpSelect } from "../../hooks/useJumpSelect";
import { selectScreenItemForJump } from "../../utils/issueJump";
import { REFS_WAIT_NOTE_MS, refsCheckTimeoutMs, withTimeout } from "./refsCheckTimeout";

type ScreenMeta = { id: string; name: string; path?: string };

/** 打ち替えた項目の、いまの行 (参照を調べている間に行が動いていれば、ID で探し直す)。見つからなければ -1 */
function rowOfItem(items: readonly ScreenItem[], id: string, idx: number): number {
  return items[idx]?.id === id ? idx : items.findIndex((i) => i.id === id);
}

export interface ScreenItemsViewProps {
  /** 1 つの編集 (画面の設計のタブが持つ。#1768) */
  host: ScreenEditorHost;
  screenId: string;
  isActive?: boolean;
  /** 頁の見出しに置く「デザイン | 表で見る」の切り替え */
  viewSwitch?: React.ReactNode;
  /** 頁の見出しの編集の操作 (どちらの表示でも同じもの) */
  editMode?: React.ReactNode;
  /** デザインで選んだ部品の項目 (切り替えても選びを保つ。仕様 2.1) */
  selectedItemId?: string | null;
  onSelectItem?: (id: string | null) => void;
  /** 右の詳細で開いているタブ (表示を切り替えても保つ。画面の設計が持つ) */
  detailTab?: DetailTab;
  onDetailTabChange?: (t: DetailTab) => void;
  /** 「デザインに置く」: デザインに移って、その項目を置く (仕様 2.4) */
  onPlaceInDesign?: (itemId: string) => void;
  /** 項目 ID を打つ欄へ移る頼み (デザインの右の詳細の頭の ID を押したとき。seq が変わるたび) */
  editItemIdRequest?: { itemId: string; seq: number } | null;
  /** デザインの Ctrl+K から頼まれた、表で見るの窓を使う操作 (seq が変わるたび。7 章 A-21〜A-23) */
  itemsActionRequest?: { action: ItemsAction; seq: number } | null;
}

/** 表で見るの窓を使う操作 (デザインの Ctrl+K から頼む) */
export type ItemsAction = "fromTable" | "paste" | "messages";

/** 画面の設計の「表で見る」(今の項目定義の表と道具の帯) */
export function ScreenItemsView({ host, screenId, isActive = true, viewSwitch, editMode, selectedItemId, onSelectItem, detailTab: outerTab, onDetailTabChange, onPlaceInDesign, editItemIdRequest, itemsActionRequest }: ScreenItemsViewProps) {
  const navigate = useNavigate();
  const { wsPath, wsId } = useWorkspacePath();
  const [screens, setScreens] = useState<ScreenMeta[]>([]);
  // lintIssues は file / conventions から純粋に派生するため useMemo で derive
  // (React 19 `react-hooks/set-state-in-effect` 対応。宣言は、この部品の下のほうの useState)
  // 右の詳細: 開いているタブ・「動き」で開いているイベント・欄へ移る頼み (デザインと同じ。仕様 2.4)
  const [ownTab, setOwnTab] = useState<DetailTab>("look");
  const detailTab = outerTab ?? ownTab;
  const setDetailTab = onDetailTabChange ?? setOwnTab;
  const [openEvent, setOpenEvent] = useState<number | null>(null);
  const [detailFocus, setDetailFocus] = useState<{ field: string; seq: number } | null>(null);
  const goTarget = useCallback((t: DetailTarget) => {
    setDetailTab(t.tab);
    if (t.eventIndex !== undefined) setOpenEvent(t.eventIndex);
    if (t.field) setDetailFocus((f) => ({ field: t.field!, seq: (f?.seq ?? 0) + 1 }));
  }, [setDetailTab]);

  const afterUpdate = useAfterUpdate();

  // #1330: ScreenItemsView 起点の Screen rename refactor。完了後は Items 画面に留まる。
  const [showRenameDialog, setShowRenameDialog] = useState(false);
  const [showPasteItems, setShowPasteItems] = useState(false);
  const [showItemsFromTable, setShowItemsFromTable] = useState(false);
  // マーカー (AI への指示・質問): 項目ごとの未解決の件数 (行のバッジ)、追加欄への位置の指定・フォーカス
  const [itemMarkers, setItemMarkers] = useState<readonly Marker[]>([]);
  const itemMarkerCounts = useMemo(() => unresolvedCountByPath(itemMarkers), [itemMarkers]);
  const [markerAnchor, setMarkerAnchor] = useState("");
  const [markerFocus, setMarkerFocus] = useState(0);
  const openMarkers = useCallback((anchorPath?: string) => { setMarkerAnchor(anchorPath ?? ""); setMarkerFocus((n) => n + 1); }, []);
  const [pasteItemsInitial, setPasteItemsInitial] = useState("");
  const [allScreenIds, setAllScreenIds] = useState<string[]>([]);
  const [renameUndoToast, setRenameUndoToast] = useRenameEntityUndoToast(
    "screen",
    screenId ?? "",
    wsId,
  );

  /**
   * 項目 ID の欄で、人が打ち替えている途中の値 (行のキー → 打つ前の ID と、打った ID)。欄から出たときに改名として扱う。
   * 行のキーは項目に結ぶ (`reconcileRowKeys`) ので、行を動かす・元に戻しても、打ちかけの ID は同じ項目の行に残る。
   * 欄の文字の違いでなく、実際に打ったかで決める (元に戻すで欄の中身が替わっただけのときに、改名と取り違えない)
   */
  const idEdits = useRef<Map<string, { original: string; typed: string }>>(new Map());

  /** リネーム確認ダイアログの状態 */
  const [pendingRename, setPendingRename] = useState<PendingRename | null>(null);

  /** ID リセット確認ダイアログの状態 */
  const [pendingReset, setPendingReset] = useState<PendingReset | null>(null);

  /**
   * 選んでいる行。行の番号でなく行のキー (項目に結ぶ) で持つ: 行を動かす・元に戻す・やり直しでも、選びは同じ項目に残る (仕様 2.4)。
   * 書く側 (setSelectedIndices) は今までどおり行の番号で渡す。番号は次の描画の並び (書き換えのあと) で読んで、キーに直す
   */
  const [selection, setSelection] = useState<{ keys: ReadonlySet<string> } | { idx: ReadonlySet<number> }>({ keys: new Set() });

  // 規約・拡張定義・ワークスペースの参照・汎用定義・処理フロー / テーブル / ビューをロード (#1611 で useScreenItemsReferenceData へ移動)
  const { conventions, extensions, workspace, genericDefinitionsByKind, processFlows, tables, views } = useScreenItemsReferenceData(wsPath);

  // 画面一覧をロード (初回 + MCP 接続復帰時)。onNotFound ハンドリング用に画面一覧も保持。
  // #1330: rename dialog 用に allScreenIds (全 Screen.id 配列) も同時更新する。
  useEffect(() => {
    let mounted = true;
    const doLoad = () => {
      loadProject().then((p) => {
        if (!mounted) return;
        const metas = p.screens.map((s) => ({ id: s.id, name: s.name, path: (s as { path?: string }).path }));
        setScreens(metas);
        setAllScreenIds(p.screens.map((s) => s.id));
        // screenId が存在しない場合は画面一覧へ遷移
        if (screenId && !metas.some((m) => m.id === screenId)) {
          navigate(wsPath("/screen/list"), { replace: true });
        }
      }).catch((err) => reportFailure(err, "画面項目の読み込み"));
    };
    mcpBridge.startWithoutEditor();
    doLoad();
    const unsubStatus = mcpBridge.onStatusChange((s) => {
      if (s === "connected") doLoad();
    });
    return () => {
      mounted = false;
      unsubStatus();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [screenId]);

  // 編集セッション・文書・下書き・保存は、画面の設計のタブの 1 つの編集 (host) が持つ (#1768)
  const {
    editSession, mode, actions,
    doc: file, isDirty, isSaving, commit, undo, redo, canUndo, canRedo,
    postSave, handleReset, baseline, updateWithDraft, updateSilentWithDraft,
    trackCommit, blockSave, cancelDraftSync,
  } = host;

  const isReadonly = mode.kind !== "editing";
  const fileRef = useRef<ScreenItemsDocument | null>(null);
  useEffect(() => { fileRef.current = file ?? null; }, [file]);

  // 行のキー (項目に結ぶ)。前の描画の並びと突き合わせて引き継ぐ (React の「前の描画の情報を持つ」形。並びが変わった描画の中で 1 回だけ直す)
  const fileIds = useMemo(() => (file?.items ?? []).map((it) => String(it.id ?? "")), [file?.items]);
  const [keyState, setKeyState] = useState<{ ids: readonly string[]; keys: readonly string[]; seq: number }>({ ids: [], keys: [], seq: 0 });
  let rowKeys = keyState.keys;
  if (keyState.ids !== fileIds) {
    let seq = keyState.seq;
    rowKeys = reconcileRowKeys(keyState.ids, keyState.keys, fileIds, () => `row${++seq}`);
    setKeyState({ ids: fileIds, keys: rowKeys, seq });
  }
  // 出来事の処理 (打つ・選ぶ) が読む、描いた並びのキー
  const rowKeysRef = useRef<readonly string[]>([]);
  useLayoutEffect(() => { rowKeysRef.current = rowKeys; }, [rowKeys]);
  // 番号で渡された選びを、今の並びのキーに直す (描画の中で 1 回。React の「前の描画の情報を持つ」形)
  if ("idx" in selection && file) setSelection({ keys: new Set([...selection.idx].map((i) => rowKeys[i]).filter((k): k is string => !!k)) });
  const selectedIndices = useMemo(() => {
    if ("idx" in selection) return new Set(selection.idx);
    const out = new Set<number>();
    rowKeys.forEach((k, i) => { if (selection.keys.has(k)) out.add(i); });
    return out;
  }, [selection, rowKeys]);
  const setSelectedIndices = useCallback((next: Set<number> | ((prev: Set<number>) => Set<number>)) => {
    if (typeof next !== "function") { setSelection({ idx: next }); return; }
    const keysNow = rowKeysRef.current;
    setSelection((cur) => ({ idx: next("idx" in cur ? new Set(cur.idx) : new Set(keysNow.flatMap((k, i) => (cur.keys.has(k) ? [i] : [])))) }));
  }, []);
  // 要確認の「直す」: 項目の行を選び、右の詳細の欄のあるタブを開く (表示だけ。#1767・仕様 2.7.3)
  useJumpSelect("item", screenId ? `/screen/items/${screenId}` : undefined, (l) => {
    const at = selectScreenItemForJump(l, file?.items);
    if (!at) return false;
    setSelectedIndices(new Set([at.index]));
    const t = fieldKeyTarget(at.field);
    if (t) { setDetailTab(t.tab); if (t.eventIndex !== undefined) setOpenEvent(t.eventIndex); }
    return true;
  });
  // 独自部品の定義 (項目の ID を変えたとき、独自部品の差し込み口の値も付け替えるため #1775)
  const { components: layoutDefs } = useLayoutComponents();
  const layoutDefsRef = useRef(layoutDefs);
  useEffect(() => { layoutDefsRef.current = layoutDefs; }, [layoutDefs]);

  /**
   * 項目の ID を oldId → newId にしたとき、同じ画面の中の参照 (デザインの部品・リンクの引数・流し・自分のイベント) を
   * 一緒に付け替える (#1775 の 5)。ふつうの編集として、元に戻すの履歴に 1 つで積む (呼び出し側が commit する)。
   * 付け替えた参照の数を返す
   */
  const applyLocalRename = useCallback((oldId: string, newId: string): number => {
    let refs = 0;
    updateSilentWithDraft((f) => {
      const r = renameItemInDocument(f, oldId, newId, layoutDefsRef.current);
      refs = r.refs;
      f.items = r.doc.items;
      if (r.doc.layout !== undefined) f.layout = r.doc.layout;
      if (r.doc.stream !== undefined) f.stream = r.doc.stream;
    });
    return refs;
  }, [updateSilentWithDraft]);

  const handleAddItem = useCallback(() => {
    updateWithDraft((f) => {
      f.items.push({
        id: "" as Identifier,
        label: "",
        type: "string",
      });
    });
    // 追加した行の項目 ID 欄へ移り、すぐ打ち込めるようにする (画面の外なら見える位置へ)
    setTimeout(() => {
      const rows = document.querySelectorAll<HTMLTableRowElement>(".screen-items-table tbody tr");
      const input = rows[rows.length - 1]?.querySelector<HTMLInputElement>('input[placeholder="例: email"]');
      input?.scrollIntoView?.({ block: "nearest" });
      input?.focus();
    }, 0);
  }, [updateWithDraft]);

  // 行のキー操作 (Ctrl+Enter = 下に挿入 / Ctrl+Shift+Enter = 複製 / Alt+Delete = 削除)。行の番号は data-grid-row (項目の番号)
  const focusItemRow = useCallback((index: number) => {
    setTimeout(() => {
      const rows = document.querySelectorAll<HTMLElement>(".screen-items-table tbody tr[data-grid-row]");
      const input = rows[Math.min(index, rows.length - 1)]?.querySelector<HTMLInputElement>('input[placeholder="例: email"]');
      input?.scrollIntoView?.({ block: "nearest" });
      input?.focus();
    }, 0);
  }, []);
  const handleInsertItemBelow = useCallback((idx: number) => {
    updateWithDraft((f) => { f.items.splice(idx + 1, 0, { id: "" as Identifier, label: "", type: "string" }); });
    focusItemRow(idx + 1);
  }, [updateWithDraft, focusItemRow]);
  const handleDuplicateItemAt = useCallback((idx: number) => {
    const f = fileRef.current;
    const src = f?.items[idx];
    if (!f || !src) return;
    const plan = planItemPaste(f.items, [src]);
    if (plan.items.length === 0) return;
    updateWithDraft((doc) => { doc.items.splice(idx + 1, 0, ...plan.items); });
    focusItemRow(idx + 1);
  }, [updateWithDraft, focusItemRow]);
  // 画面に置いた項目の行を消すとき: 置いた部品をどうするかを聞く (部品も消す / 項目だけ消して部品を残す / やめる。#1768 X-12)
  const [pendingItemDelete, setPendingItemDelete] = useState<PendingItemDelete | null>(null);
  const pendingItemDeleteRun = useRef<((removeNodes: boolean) => void) | null>(null);
  const removeNodesOf = useCallback((f: ScreenItemsDocument, itemId: string) => {
    if (!f.layout) return;
    const ids: string[] = [];
    walkLayoutNodes(f.layout.nodes, (n) => { if (n.itemRef === itemId) ids.push(n.id); });
    f.layout = { ...f.layout, nodes: ids.reduce((ns, id) => removeLayoutNode(ns, id).nodes, f.layout.nodes) };
  }, []);
  /**
   * 消す前に、消したあと部品が無い項目を指すことになるかを見る (同じ ID の行がほかに残るなら、部品はその項目のものなので聞かない)。
   * 聞かなくてよければ、すぐに run (部品は消さない)
   */
  const confirmItemDelete = useCallback((idx: number, run: (removeNodes: boolean) => void, after?: () => void) => {
    const f = fileRef.current;
    const item = f?.items[idx];
    const nodeIds = f ? nodesOrphanedByDelete(f.items, [idx], f.layout?.nodes) : [];
    if (!item || nodeIds.length === 0) { run(false); after?.(); return; }
    setPendingItemDelete({ idx, itemId: item.id as string, label: String(item.label || item.id), nodeIds, after });
    pendingItemDeleteRun.current = run;
  }, []);
  /** 聞いた答え (null = やめる) */
  const answerItemDelete = useCallback((removeNodes: boolean | null) => {
    const p = pendingItemDelete;
    const run = pendingItemDeleteRun.current;
    pendingItemDeleteRun.current = null;
    setPendingItemDelete(null);
    if (removeNodes === null || !p || !run) return;
    run(removeNodes);
    p.after?.();
  }, [pendingItemDelete]);
  const handleDeleteItemAt = useCallback((idx: number) => {
    confirmItemDelete(idx, (removeNodes) => {
      const itemId = fileRef.current?.items[idx]?.id as string | undefined;
      updateWithDraft((f) => { f.items.splice(idx, 1); if (removeNodes && itemId) removeNodesOf(f, itemId); });
      setSelectedIndices(new Set());
    }, () => focusItemRow(Math.max(0, idx - 1)));
  }, [updateWithDraft, focusItemRow, confirmItemDelete, removeNodesOf, setSelectedIndices]);

  // 行を動かす (つまみのドラッグ / Alt+↑↓)
  const handleMoveItem = useCallback((from: number, to: number) => {
    const f = fileRef.current;
    if (!f || from === to || from < 0 || to < 0 || from >= f.items.length || to >= f.items.length) return;
    // 選び・打ちかけの ID は行のキー (項目に結ぶ) で持つので、行といっしょに動く
    updateWithDraft((doc) => { doc.items = moveItem(doc.items, from, to); });
    focusItemRow(to);
  }, [updateWithDraft, focusItemRow]);
  const rowDrag = useRowDragReorder({ onMove: handleMoveItem, disabled: isReadonly });

  // 表計算ソフトのように、Enter / ↑↓ で上下の行の同じ列へ移る (最後の行の Enter で行を追加)
  const gridKeys = useGridKeyboard({
    onMoveRow: isReadonly ? undefined : (i, dir) => handleMoveItem(i, i + dir),
    onAppendRow: isReadonly ? undefined : handleAddItem,
    onInsertRowBelow: isReadonly ? undefined : handleInsertItemBelow,
    onDuplicateRow: isReadonly ? undefined : handleDuplicateItemAt,
    onDeleteRow: isReadonly ? undefined : handleDeleteItemAt,
  });

  // 別の画面へも運べるコピー / 貼り付け (選んだ行をコピーして、ほかの画面の項目定義で貼り付ける)
  const clipboard = useListClipboard<ScreenItem>((i) => i.id, { channel: "screen-items", sourceId: screenId ?? "" });
  const [showBulk, setShowBulk] = useState(false);

  const handleCopySelected = useCallback(() => {
    const f = fileRef.current;
    if (!f || selectedIndices.size === 0) return;
    const picked = [...selectedIndices].sort((a, b) => a - b).map((i) => f.items[i]).filter(Boolean);
    clipboard.copy(picked);
    showToast(`${picked.length} 件の項目をコピーしました (ほかの画面の項目定義で貼り付けられます)`, "info");
  }, [clipboard, selectedIndices]);

  const handlePasteClipboard = useCallback(() => {
    const f = fileRef.current;
    if (isReadonly || !f || !clipboard.hasContent) return;
    const foreign = clipboard.isForeign;
    if (foreign) {
      const conflicts = conflictingItemIds(f.items, clipboard.clipboard.items);
      if (conflicts.length > 0 && !window.confirm(`この画面には、同じ ID の項目があります: ${conflicts.join(", ")}\nID に「Copy」を付けて貼り付けますか?`)) return;
    }
    const plan = planItemPaste(f.items, clipboard.consume());
    if (plan.items.length === 0) return;
    const start = f.items.length;
    updateWithDraft((doc) => { doc.items.push(...plan.items); });
    setSelectedIndices(new Set(plan.items.map((_, k) => start + k)));
    const note = plan.renamed.length > 0 ? `。ID を変えた項目 ${plan.renamed.length} 件 (${plan.renamed.map((r) => `${r.from} → ${r.to}`).join(", ")})` : "";
    showToast(`${plan.items.length} 件の項目を貼り付けました${note}`, "info");
  }, [clipboard, isReadonly, updateWithDraft, setSelectedIndices]);

  // 表の中で Ctrl+C / Ctrl+V (入力欄・選択肢の中は、ふつうのコピー・貼り付けのまま)
  const onTableKeyDown = useCallback((e: React.KeyboardEvent<HTMLTableElement>) => {
    // Esc: 右の詳細を閉じる (選びを外す。入力欄の中では、欄の Esc (補完を閉じるなど) を先にする。7 章 N-01)
    if (e.key === "Escape" && !e.defaultPrevented && !(e.target as HTMLElement).closest("input, select, textarea")) { setSelectedIndices(new Set()); return; }
    gridKeys.onKeyDown(e);
    if (e.defaultPrevented || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    const t = e.target as HTMLElement;
    const textLike = t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement || (t instanceof HTMLInputElement && t.type !== "checkbox");
    if (textLike) return;
    const k = e.key.toLowerCase();
    // ページ上で文字を選んでいるときの Ctrl+C は、ふつうのコピー (選んだ項目のコピーより優先)
    if (k === "c" && (window.getSelection()?.toString() ?? "") !== "") return;
    if (k === "c" && selectedIndices.size > 0) { e.preventDefault(); handleCopySelected(); }
    else if (k === "v" && clipboard.hasContent && !isReadonly) { e.preventDefault(); handlePasteClipboard(); }
  }, [gridKeys, selectedIndices, handleCopySelected, handlePasteClipboard, clipboard.hasContent, isReadonly, setSelectedIndices]);

  const handlePasteItems = useCallback((items: ParsedItem[], updates: Array<{ id: string; patch: Partial<ScreenItem> }>) => {
    updateWithDraft((f) => {
      for (const u of updates) {
        const target = f.items.find((it) => it.id === u.id);
        if (target) Object.assign(target, u.patch);
      }
      for (const it of items) f.items.push({ ...it } as ScreenItem);
    });
  }, [updateWithDraft]);

  const handleUpdateItem = useCallback((idx: number, patch: Partial<ScreenItem>) => {
    updateSilentWithDraft((f) => {
      Object.assign(f.items[idx], patch);
    });
  }, [updateSilentWithDraft]);

  /** 項目 ID の欄の下の知らせ (使えない ID・重なる ID。行のキーで持つ。打ち直すと消える。7 章 H-08) */
  const [idNotices, setIdNotices] = useState<Readonly<Record<string, string>>>({});
  const setIdNotice = useCallback((idx: number, msg: string | null) => {
    const key = rowKeysRef.current[idx];
    if (!key) return;
    setIdNotices((cur) => {
      if (!msg) { if (!(key in cur)) return cur; const next = { ...cur }; delete next[key]; return next; }
      return { ...cur, [key]: msg };
    });
  }, []);
  /** 項目 ID の欄に打った (打つ前の ID を覚える。改名は、欄から出たときに handleIdBlur がする) */
  const handleTypeId = useCallback((idx: number, value: string) => {
    const now = String(fileRef.current?.items[idx]?.id ?? "");
    const key = rowKeysRef.current[idx];
    const before = key ? idEdits.current.get(key) : undefined;
    if (key) idEdits.current.set(key, { original: before && before.typed === now ? before.original : now, typed: value });
    setIdNotice(idx, null);
    handleUpdateItem(idx, { id: value as Identifier });
  }, [handleUpdateItem, setIdNotice]);

  // 区画 (画面の配置での入れ物) ごとの絞り込みと、配置の順への並べ替え (続編 第 8 弾 #155)
  const [sectionFilter, setSectionFilter] = useState("");
  const sectionOf = useMemo(() => itemSections(file?.layout?.nodes, file?.items ?? []), [file?.layout, file?.items]);
  const sectionNames = useMemo(() => [...new Set(sectionOf.values())], [sectionOf]);
  const hiddenBySection = (item: ScreenItem) => !!sectionFilter && (sectionOf.get(String(item.id)) ?? "") !== sectionFilter;
  const handleReorderByLayout = useCallback(() => {
    updateWithDraft((doc) => { doc.items = reorderItems(doc.items, layoutOrder(doc.layout?.nodes, doc.items)); });
    setSelectedIndices(new Set());
    showToast("画面の配置の順に並べ替えました (Ctrl+Z で戻せます)", "info");
  }, [updateWithDraft, setSelectedIndices]);

  // ラベルを入れたら、まだ決めていない項目 ID・型・最大長を埋める (決めた値は変えない。Ctrl+Z で戻せる)
  const termIndex = useMemo(() => buildTermIndex(tables.map((t) => t.columns)), [tables]);
  const handleLabelBlur = useCallback((idx: number) => {
    const f = fileRef.current;
    const item = f?.items[idx];
    if (!f || !item) return;
    const others = f.items.filter((_, k) => k !== idx).map((it) => it.id);
    const plan = planItemAutofill(item, others, termIndex);
    if (!plan) return;
    updateWithDraft((doc) => { Object.assign(doc.items[idx], plan.patch); });
    showToast(plan.message, "info");
  }, [termIndex, updateWithDraft]);

  // エラーメッセージの下書き (必須・長さ・形式・範囲の設定から。書いていないものだけ)
  const handleDraftMessages = useCallback((indices: number[]) => {
    const msgKeys = new Set(Object.keys((conventions as unknown as { msg?: Record<string, unknown> } | null)?.msg ?? {}));
    updateWithDraft((doc) => {
      let filled = 0;
      for (const i of indices) {
        const it = doc.items[i];
        if (!it) continue;
        const draft = draftErrorMessages(it, msgKeys);
        const keys = Object.keys(draft);
        if (keys.length === 0) continue;
        it.errorMessages = { ...(it.errorMessages ?? {}), ...draft };
        filled += keys.length;
      }
      // 件数は更新関数の中で数えた値を、描画のあとに知らせる (更新関数は遅れて呼ばれ、直後に読むと 0 のことがある。#1627)
      afterUpdate(() => showToast(filled > 0 ? `エラーメッセージの下書きを ${filled} 件入れました (Ctrl+Z で元に戻せます)` : "下書きを入れられるメッセージがありません (必須・長さ・形式・範囲の設定があり、まだメッセージが無い項目が対象です)", "info"));
    });
  }, [conventions, updateWithDraft, afterUpdate]);

  const handleItemsFromTable = useCallback((items: ScreenItem[], tableName: string) => {
    const start = fileRef.current?.items.length ?? 0;
    updateWithDraft((doc) => { doc.items.push(...items); });
    setSelectedIndices(new Set(items.map((_, k) => start + k)));
    showToast(`テーブル「${tableName}」から ${items.length} 項目を追加しました`, "info");
  }, [updateWithDraft, setSelectedIndices]);

  // コマンドパレット (Ctrl+K の「>」) に、この画面の操作を載せる
  // いまフォーカスのある行の項目の、マーカーの位置 (無ければ全体)
  const focusedItemPath = (): string | undefined => {
    const row = document.activeElement?.closest("tr[data-grid-row]");
    const idx = row ? Number(row.getAttribute("data-grid-row")) : NaN;
    const item = Number.isInteger(idx) ? fileRef.current?.items[idx] : undefined;
    return item?.id ? anchorPathItem(item.id) : undefined;
  };
  // Ctrl+Alt+M: マーカーを追加 (フォーカスのある項目について)
  useEffect(() => {
    if (!isActive) return; // 見えていないタブ (いつも開いておく画面の設計のタブ) では受けない
    const onKey = (e: KeyboardEvent) => {
      if (matchesBinding(e, "addMarker") && !isInsideModal(e.target as HTMLElement | null)) {
        e.preventDefault();
        openMarkers(focusedItemPath());
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });
  usePageCommands(`screen-items:${screenId ?? ""}:markers`, !isActive ? [] : [
    { id: "marker-add", label: "AI に頼む (選んだ項目・カラムへのマーカーを追加)", keywords: ["まーかー", "marker", "ai", "しじ", "ついか", "注釈", "指示"], icon: "bi-megaphone", hint: "Ctrl+Alt+M", run: () => openMarkers(focusedItemPath()) },
  ]);
  usePageCommands(`screen-items:${screenId ?? ""}`, isReadonly || !isActive ? [] : [
    { id: "item-add", label: "画面項目を追加", keywords: ["こうもく", "item", "add", "ついか", "追加"], icon: "bi-plus-lg", run: handleAddItem },
    { id: "item-from-table", label: "テーブルから画面項目を作る", keywords: ["てーぶる", "table", "からむ", "一括"], icon: "bi-table", run: () => setShowItemsFromTable(true) },
    { id: "item-paste", label: "表 (Excel) から貼り付けて画面項目を追加", keywords: ["ぺーすと", "paste", "excel", "えくせる", "貼り付け"], icon: "bi-clipboard-data", run: () => setShowPasteItems(true) },
    { id: "item-messages", label: "エラーメッセージの下書きを入れる", keywords: ["めっせーじ", "message", "えらー", "検証", "下書き"], icon: "bi-chat-text", run: () => handleDraftMessages(fileRef.current?.items.map((_, k) => k) ?? []) },
  ]);

  const removeItemNow = useCallback((idx: number, removeNodes: boolean) => {
    const itemId = fileRef.current?.items[idx]?.id as string | undefined;
    updateWithDraft((f) => {
      f.items.splice(idx, 1);
      if (removeNodes && itemId) removeNodesOf(f, itemId);
    });
    setSelectedIndices((prev) => {
      const next = new Set<number>();
      for (const i of prev) {
        if (i < idx) next.add(i);
        else if (i > idx) next.add(i - 1);
      }
      return next;
    });
  }, [updateWithDraft, removeNodesOf, setSelectedIndices]);
  const handleRemoveItem = useCallback((idx: number) => confirmItemDelete(idx, (removeNodes) => removeItemNow(idx, removeNodes)), [confirmItemDelete, removeItemNow]);

  /** 複数インデックスのリセット用新 ID を計算 (バッチ内で重複しないよう pool を積み上げ) */
  const buildResets = useCallback((indices: number[]): Array<{ idx: number; oldId: string; newId: string }> => {
    if (!file) return [];
    const indicesSet = new Set(indices);
    const pool: string[] = file.items
      .filter((_, i) => !indicesSet.has(i))
      .map((item) => item.id as string)
      .filter(Boolean);

    return indices.map((idx) => {
      const item = file.items[idx];
      const prefix = item.direction === "out" ? "textDisplay" : getFieldTypePrefix(item.type);
      const newId = generateAutoId(prefix, pool);
      pool.push(newId);
      return { idx, oldId: item.id as string, newId };
    });
  }, [file]);

  /** ID リセット開始: 参照チェック → 確認ダイアログ or 即実行 */
  const handleResetItems = useCallback(async (indices: number[]) => {
    if (!file || !screenId) return;
    if (isDirty) {
      // 保存していない変更があるときは、保存してから戻す (7 章 H-07。前は断るだけだった)。保存できなければ戻さない
      if (!window.confirm("保存していない変更があります。保存してから、ID を自動の ID に戻しますか?")) return;
      await host.save();
      if (host.hasUnsavedChanges()) { showToast("保存できなかったので、ID は戻していません", "error"); return; }
    }
    const resets = buildResets(indices);
    if (resets.length === 0) return;

    // 空 ID 行はリネーム不要 (local に新 ID を直接セット)
    const toLocalSet = resets.filter((r) => !r.oldId);
    const toRename = resets.filter((r) => !!r.oldId);

    if (toLocalSet.length > 0) {
      updateSilentWithDraft((f) => {
        for (const { idx, newId } of toLocalSet) {
          f.items[idx].id = newId as Identifier;
        }
      });
      commit();
    }

    if (toRename.length === 0) return;

    // 参照チェック (全対象を並列チェック)
    let results: Array<{ affectedProcessFlows: Array<{ id: string; name: string; refCount: number }>; totalRefs: number }>;
    try {
      results = await Promise.all(
        toRename.map((r) =>
          mcpBridge.request("checkScreenItemRefs", {
            screenId: screenId,
            itemId: r.oldId,
          }) as Promise<{ affectedProcessFlows: Array<{ id: string; name: string; refCount: number }>; totalRefs: number }>,
        ),
      );
    } catch {
      // MCP 未接続等: ほかの設計の参照は調べられないので、同じ画面の中だけを付け替える
      results = toRename.map(() => ({ affectedProcessFlows: [], totalRefs: 0 }));
    }

    const totalRefs = results.reduce((s, r) => s + r.totalRefs, 0);

    // 処理フロー名でまとめる (同一グループが複数 reset で重複する可能性あり)
    const groupMap = new Map<string, { id: string; name: string; refCount: number }>();
    for (const r of results) {
      for (const ag of r.affectedProcessFlows) {
        const existing = groupMap.get(ag.id);
        if (existing) existing.refCount += ag.refCount;
        else groupMap.set(ag.id, { ...ag });
      }
    }
    const affectedGroups = [...groupMap.values()];

    if (totalRefs === 0) {
      // ほかの設計からの参照なし → 同じ画面の中の参照と一緒に、ふつうの編集として変える (元に戻すで戻せる #1775 の 5)。
      // 以前はサーバで変えてから ID だけを画面に写していたので、画面が持つデザインの部品は古い ID を指したまま、保存で書き戻していた
      for (const { oldId, newId } of toRename) applyLocalRename(oldId, newId);
      commit();
    } else {
      setPendingReset({ resets: toRename, affectedGroups, totalRefs });
    }
  }, [file, screenId, isDirty, buildResets, updateSilentWithDraft, commit, applyLocalRename, host]);

  /** リセット確認: renameScreenItem を順次実行 */
  const handleConfirmReset = useCallback(async () => {
    if (!pendingReset || !screenId) return;
    const { resets } = pendingReset;
    setPendingReset(null);
    try {
      for (const { oldId, newId } of resets) {
        await mcpBridge.request("renameScreenItem", {
          screenId: screenId,
          oldId,
          newId,
        });
      }
    } catch (e) {
      reportFailure(e, "項目 ID のリセット");
    }
    // サーバが書き換えた画面 (項目・デザインの部品・イベントの参照) を読み直す (#1775 の 6)。以前は ID だけを画面に写したので、
    // 画面が持つ古いデザインの部品を、次の保存でサーバの書き換えの上に書き戻していた (始める前に保存済みなので、失う変更は無い)
    await handleReset();
  }, [pendingReset, screenId, handleReset]);

  const handleCancelReset = useCallback(() => {
    setPendingReset(null);
  }, []);

  /** 行チェックボックスのトグル */
  const handleToggleRow = useCallback((idx: number) => {
    setSelectedIndices((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  }, [setSelectedIndices]);

  /** 項目の ID を、同じ画面の中の参照と一緒に変える (ふつうの編集。元に戻すで全部戻る #1775 の 5) */
  const renameLocally = useCallback((oldId: string, newId: string) => {
    const refs = applyLocalRename(oldId, newId);
    commit();
    if (refs > 0) showToast(`同じ画面の参照 ${refs} 件も ${newId} に付け替えました (元に戻すで戻せます)`, "info");
  }, [applyLocalRename, commit]);

  /** ID フィールドの blur 時: 変更あり + 参照あり → 確認ダイアログを表示 */
  const handleIdBlurInner = useCallback(async (idx: number, e: React.FocusEvent<HTMLInputElement>) => {
    const newId = e.target.value;
    const key = rowKeysRef.current[idx];
    const edit = key ? idEdits.current.get(key) : undefined;
    if (key) idEdits.current.delete(key);
    // 打っていない (行を動かした・元に戻したなどで、欄の中身が替わっただけ) なら、改名ではない
    const originalId = edit && edit.typed === newId ? edit.original : newId;

    if (newId === originalId || !originalId || !screenId) {
      commit();
      return;
    }

    // 空文字はリネーム不可 → 元の ID に戻す
    if (!newId) {
      updateSilentWithDraft((f) => { f.items[idx].id = originalId as Identifier; });
      commit();
      return;
    }

    // 無効な JS 識別子はバックエンドに送る前に弾く
    if (!JS_IDENTIFIER_RE.test(newId)) {
      // 窓でなく、欄の下に知らせる (7 章 H-08)
      setIdNotice(idx, `「${newId}」は ID に使えません。英字・_・$ で始まり、英数字・_・$ だけを使います (元の ID に戻しました)`);
      updateSilentWithDraft((f) => { f.items[idx].id = originalId as Identifier; });
      commit();
      return;
    }

    // 同画面内の他の項目との重複チェック
    if (file?.items.some((item, i) => i !== idx && item.id === newId)) {
      setIdNotice(idx, `ID「${newId}」は、この画面のほかの項目が使っています (元の ID に戻しました)`);
      updateSilentWithDraft((f) => { f.items[idx].id = originalId as Identifier; });
      commit();
      return;
    }

    // 参照の確かめの答えを待つ。答えが来ない (通信が切れた・サーバが遅い) まま決められないときは、ID を元に戻す (下の catch)。
    // 待っているあいだは、待っていることを短く出す (切り替え・保存は、この答えを待ってから進むため)
    const waitingNote = setTimeout(() => showToast(`項目 ID「${newId}」の参照を確かめています…`, "info"), REFS_WAIT_NOTE_MS);
    try {
      const result = await withTimeout(mcpBridge.request("checkScreenItemRefs", {
        screenId: screenId,
        itemId: originalId,
      }), refsCheckTimeoutMs()) as { affectedProcessFlows: Array<{ id: string; name: string; refCount: number }>; totalRefs: number };
      clearTimeout(waitingNote);
      if (!result || typeof result.totalRefs !== "number") throw new Error("参照の確かめの答えが読めません");

      if (result.totalRefs === 0) {
        renameLocally(originalId, newId);
        return;
      }

      // ID のほかに保存していない変更があるか (あれば、先に保存してから変える #1775 の 6)
      const cur = fileRef.current;
      let saveFirst = isDirty;
      if (cur && baseline) {
        const reverted = structuredClone(cur);
        const at = rowOfItem(reverted.items, newId, idx);
        if (reverted.items[at]) reverted.items[at].id = originalId as Identifier;
        saveFirst = JSON.stringify(reverted) !== JSON.stringify(baseline);
      }
      setPendingRename({
        idx,
        oldId: originalId,
        newId,
        affectedGroups: result.affectedProcessFlows,
        totalRefs: result.totalRefs,
        saveFirst,
      });
    } catch {
      clearTimeout(waitingNote);
      // 答えが来ない (通信が切れた・サーバが遅い・読めない): ほかの設計 (処理フロー) からの参照を調べられないので、改名せずに ID を元に戻す。
      // 同じ画面の中だけを付け替えると、処理フローの参照を古い ID のまま置き去りにする (以前はそうしていた)
      updateSilentWithDraft((f) => { const at = rowOfItem(f.items, newId, idx); if (f.items[at]) f.items[at].id = originalId as Identifier; });
      commit();
      // 戻すのは ID だけ (同じ行のほかの打った内容は残す)。打った ID を知らせに書く (打ち直せるように)
      showToast(`項目 ID の参照を確かめられなかったので、打った ID「${newId}」は使わず、「${originalId}」に戻しました (ほかの設計の参照を古い ID のまま残さないため)。つながってから、もう一度「${newId}」と打ってください`, "error");
    }
  }, [screenId, file, updateSilentWithDraft, commit, isDirty, baseline, renameLocally, setIdNotice]);
  /** 欄から出たときの改名。保存 (Ctrl+S・保存のボタン) は、これが済むのを待ってから中身を送る (打って Enter を押さずに保存したとき) */
  const handleIdBlur = useCallback((idx: number, e: React.FocusEvent<HTMLInputElement>) => trackCommit(handleIdBlurInner(idx, e)), [trackCommit, handleIdBlurInner]);
  // 改名の確認 (処理フローの参照あり) に答えるまでは、保存しない (部品が無い項目を指す中身を書かない。X-10)
  useEffect(() => blockSave(pendingRename ? "項目 ID の変更の確認に答えてから保存してください" : null), [blockSave, pendingRename]);

  /** リネーム確認: バックエンドに実行を委譲 */
  const handleConfirmRename = useCallback(async () => {
    if (!pendingRename || !screenId) return;
    const { idx, oldId, newId, saveFirst } = pendingRename;
    setPendingRename(null);
    // ID の欄は元に戻す (ID はサーバの改名で変え、そのあと読み直す)。以前は、ID だけを画面の中で変えたまま確定したので、
    // 画面が持つ古いデザインの部品 (古い ID を指す) を、次の保存で、サーバが付け替えた原本の上に書き戻していた (#1775 の 6)
    const cur = fileRef.current;
    const reverted = cur ? structuredClone(cur) : null;
    const revertId = (items: ScreenItem[]) => { const at = rowOfItem(items, newId, idx); if (items[at]) items[at].id = oldId as Identifier; };
    if (reverted) revertId(reverted.items);
    updateSilentWithDraft((f) => revertId(f.items));
    commit();
    // 保存していない変更があれば、先に保存する (保存できなければ、ID は変えない。打った内容は残る)
    if (saveFirst && reverted && editSession?.id) {
      cancelDraftSync();
      await sendDraftUpdate(editSession.id, reverted);
      const { conflicted, failed } = await actions.save();
      if (conflicted || failed) {
        showToast(`保存できなかったので、項目 ID は変えていません (${oldId} のまま)。保存してから、もう一度 ID を変えてください`, "error");
        return;
      }
      await postSave(reverted);
    }
    try {
      await mcpBridge.request("renameScreenItem", {
        screenId: screenId,
        oldId,
        newId,
      });
    } catch (e) {
      reportFailure(e, "項目 ID の変更");
      return;
    }
    // サーバが付け替えた画面 (項目・デザインの部品・イベントの参照) を読み直す。編集は続けられる
    // (wsBridge は送信元を除外して broadcast するため、このタブへの自動リロードはない)
    await handleReset();
    showToast(`項目 ID を ${oldId} → ${newId} に変え、処理フローの参照も付け替えました`);
  }, [pendingRename, screenId, updateSilentWithDraft, commit, editSession, actions, postSave, handleReset, cancelDraftSync]);

  /** リネームキャンセル: ローカル状態を元に戻す */
  const handleCancelRename = useCallback(() => {
    if (!pendingRename) return;
    const { idx, oldId, newId } = pendingRename;
    updateSilentWithDraft((f) => { const at = rowOfItem(f.items, newId, idx); if (f.items[at]) f.items[at].id = oldId as Identifier; });
    commit();
    setPendingRename(null);
  }, [pendingRename, updateSilentWithDraft, commit]);

  // @conv.* lint — useMemo で file / conventions から derive
  // (React 19 `react-hooks/set-state-in-effect` 対応)
  const lintIssues = useMemo<ConventionIssue[]>(
    () => (file && conventions ? checkScreenItemConventionReferences(file, conventions) : []),
    [file, conventions],
  );

  // 行インデックスごとの lint issues (行ハイライト用)
  const lintByRow = useMemo(() => {
    const map = new Map<number, ConventionIssue[]>();
    for (const issue of lintIssues) {
      const m = issue.path.match(/^items\[(\d+)\]/);
      if (m) {
        const idx = +m[1];
        if (!map.has(idx)) map.set(idx, []);
        map.get(idx)!.push(issue);
      }
    }
    return map;
  }, [lintIssues]);


  const itemCount = file?.items.length ?? 0;
  const allSelected = itemCount > 0 && selectedIndices.size === itemCount;
  const someSelected = selectedIndices.size > 0 && !allSelected;

  const handleToggleAll = useCallback(() => {
    if (allSelected) {
      setSelectedIndices(new Set());
    } else {
      setSelectedIndices(new Set(Array.from({ length: itemCount }, (_, i) => i)));
    }
  }, [allSelected, itemCount, setSelectedIndices]);

  // デザインで選んでいた部品の項目の行を、開いたときに選ぶ (仕様 2.1)。そのあとは、選んだ行の項目を 1 つの編集に知らせる
  // (デザインへ移ったときに、その項目を置いた部品を選ぶため)。行の番号でなく項目の ID で結ぶ (行を動かしても取り違えない)
  const restoreItemRef = useRef<string | null | undefined>(selectedItemId);
  const fileItems = file?.items;
  useEffect(() => {
    const want = restoreItemRef.current;
    if (want === undefined || !fileItems) return;
    restoreItemRef.current = undefined;
    const at = want ? fileItems.findIndex((it) => it.id === want) : -1;
    if (at < 0) return;
    setSelectedIndices(new Set([at]));
    setTimeout(() => document.querySelector(`.screen-items-table tbody tr[data-grid-row="${at}"]`)?.scrollIntoView?.({ block: "nearest" }), 0);
  }, [fileItems, setSelectedIndices]);
  const selectedOneId = selectedIndices.size === 1 ? String(fileItems?.[[...selectedIndices][0]]?.id ?? "") || null : null;
  useEffect(() => {
    if (restoreItemRef.current !== undefined) return;
    onSelectItem?.(selectedOneId);
  }, [selectedOneId, onSelectItem]);

  // ファイル切替時に選択・展開状態をリセット (React 19 公式 pattern:
  // "Storing information from previous renders" — prev !== current で render 中に setState、
  // 同値なら React は重複 update を skip するため無限ループにならない)。
  // useEffect から render 中の derive に移すことで `react-hooks/set-state-in-effect` 警告を解消。
  const [prevScreenIdForReset, setPrevScreenIdForReset] = useState(screenId);
  if (prevScreenIdForReset !== screenId) {
    setPrevScreenIdForReset(screenId);
    setSelectedIndices(new Set());
  }

  const selectedScreenName = screens.find((s) => s.id === screenId)?.name;

  // ── 右の詳細 (デザインと同じ部品。仕様 2.4) ──
  const selectedItems = useMemo(() => [...selectedIndices].sort((a, b) => a - b).map((i) => file?.items[i]).filter((it): it is ScreenItem => !!it), [selectedIndices, file?.items]);
  const detailItem = selectedItems.length === 1 ? selectedItems[0] : null;
  // 右の詳細が開いている間は「説明 (設計書用)」の列をたたむ (1366px で、ほかの列と行の操作が見えるように。右の詳細の「見た目」のメモで読める・直せる)
  const showDescription = selectedItems.length !== 1 || !detailItem?.id;
  const layoutIssues = useScreenLayoutIssues(file, file?.items ?? [], layoutDefs, screens, screenId);
  const designCheck = useScreenDesignIssues(screenId, file, isActive && !!file);
  const detailRefs = useMemo<ScreenRefs>(() => ({ workspace, conventions, genericDefinitionsByKind, screens }), [workspace, conventions, genericDefinitionsByKind, screens]);
  /** 画面に置いているか (行の番号の横の札。仕様 2.4) */
  const placedItemIds = useMemo(() => {
    const ids = new Set<string>();
    walkLayoutNodes(file?.layout?.nodes ?? [], (n) => { if (n.itemRef) ids.add(n.itemRef); });
    return ids;
  }, [file?.layout]);
  const placementOf = (item: ScreenItem): "placed" | "unplaced" | "nonVisual" | "noLayout" =>
    !file?.layout ? "noLayout" : placedItemIds.has(String(item.id)) ? "placed" : (item as { nonVisual?: boolean }).nonVisual ? "nonVisual" : "unplaced";
  /** 行を選ぶ (行の番号・入力欄でない所を押す・行の中の欄に入る)。複数を選んでいる中の行なら、選びはそのまま */
  // 表の「説明」の欄に入ったとき (押す・Tab): 行を選ぶと右の詳細が開いて「説明」の列がたたまれ、入った欄が消える。
  // そのときは、同じ操作の中で (その場で描き終えてから) 右の詳細の「見た目」の「説明 (設計書用)」へフォーカスを移す。
  // ほかのタブを開いていても「見た目」に切り替える。次の描画を待つと、その間に打った文字が欠けるため
  const focusDetailDescNow = useCallback(() => {
    const el = document.getElementById("sld-item-desc") as HTMLTextAreaElement | null;
    if (!el || el.disabled) return false;
    el.focus();
    const end = el.value.length;
    el.setSelectionRange?.(end, end);
    return true;
  }, []);
  const handleSelectRow = useCallback((idx: number, field?: "description") => {
    const prev = selectedIndices;
    const keep = prev.size > 1 && prev.has(idx);
    const already = prev.size === 1 && prev.has(idx);
    // 1 つだけを選ぶ (列がたたまれる) ときだけ移す。ID が空の行は右の詳細が案内だけなので移さない
    if (field === "description" && !keep && fileRef.current?.items[idx]?.id) {
      flushSync(() => {
        if (!already) setSelectedIndices(new Set([idx]));
        setDetailTab("look");
      });
      if (!focusDetailDescNow()) requestAnimationFrame(() => { focusDetailDescNow(); });
      return;
    }
    if (!keep && !already) setSelectedIndices(new Set([idx]));
  }, [setSelectedIndices, selectedIndices, setDetailTab, focusDetailDescNow]);
  const selectItemById = useCallback((id: string | null) => {
    const at = id ? (fileRef.current?.items.findIndex((it) => it.id === id) ?? -1) : -1;
    setSelectedIndices(at >= 0 ? new Set([at]) : new Set());
  }, [setSelectedIndices]);
  /** 項目 ID を打つ欄へ移る (右の詳細の頭の ID・デザインからの頼み。表の ID の列と同じ欄。仕様 2.6) */
  const focusItemIdInput = useCallback((id: string) => {
    const at = fileRef.current?.items.findIndex((it) => it.id === id) ?? -1;
    if (at < 0) return;
    setSelectedIndices(new Set([at]));
    setTimeout(() => {
      const input = document.querySelector<HTMLInputElement>(`.screen-items-table tbody tr[data-grid-row="${at}"] input[data-testid="item-id-input"]`);
      input?.scrollIntoView?.({ block: "nearest" });
      input?.focus();
      input?.select();
    }, 0);
  }, [setSelectedIndices]);
  const lastActionRequest = useRef<number | null>(null);
  useEffect(() => {
    if (!itemsActionRequest || !file || isReadonly || lastActionRequest.current === itemsActionRequest.seq) return;
    lastActionRequest.current = itemsActionRequest.seq;
    // 頼み (デザインの Ctrl+K) が来たときに 1 回だけ窓を開く (外からの出来事に合わせる用途)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 表で見るに移ってから、頼まれた窓を開く
    if (itemsActionRequest.action === "fromTable") setShowItemsFromTable(true);
    else if (itemsActionRequest.action === "paste") setShowPasteItems(true);
    else handleDraftMessages(file.items.map((_, k) => k));
  }, [itemsActionRequest, file, isReadonly, handleDraftMessages]);
  const lastIdRequest = useRef<number | null>(null);
  useEffect(() => {
    if (!editItemIdRequest || !file || lastIdRequest.current === editItemIdRequest.seq) return;
    lastIdRequest.current = editItemIdRequest.seq;
    focusItemIdInput(editItemIdRequest.itemId);
  }, [editItemIdRequest, file, focusItemIdInput]);

  return (
    <div
      className={`screen-items-view${isReadonly ? " readonly-mode" : ""}`}
      onPaste={(e) => {
        // Excel の項目定義の表を貼り付けたら、「表から貼り付け」を開く (入力欄の中は、ふつうの貼り付け)
        if (isReadonly || isPasteIntoField(e.target)) return;
        const text = e.clipboardData?.getData("text/plain");
        if (!looksLikeSpreadsheet(text)) return;
        e.preventDefault();
        setPasteItemsInitial(text ?? "");
        setShowPasteItems(true);
      }}
    >
      <TableSubToolbar />

      <EditorHeader
        crumbOf="design"
        editMode={editMode}
        title={
          <span className="fw-semibold">
            {selectedScreenName ?? screenId}
          </span>
        }
        leftTools={viewSwitch}
        undoRedo={{ onUndo: undo, onRedo: redo, canUndo, canRedo }}
        extraRight={
          <>
            {screenId && <ReferencesButton entityType="screen" id={screenId} name={selectedScreenName ?? ""} className="btn btn-sm btn-outline-secondary" />}
          </>
        }
        more={screenId ? [{
          // #1330: Screen rename refactor を ScreenItemsView 起点でも起動可能にする
          key: "rename-id", testId: "screen-items-rename-open-btn", label: "この画面の ID を変更 (参照を一括更新)…", icon: "bi-pencil-square",
          disabled: isReadonly || isDirty,
          disabledReason: isReadonly ? "編集モードに切り替えてから ID を変更できます" : "未保存の変更があります。保存または破棄してから ID を変更してください",
          onClick: () => setShowRenameDialog(true),
        }] : undefined}
        saveReset={isReadonly ? undefined : { isDirty, isSaving, onSave: host.save, onReset: () => host.setShowDiscard(true) }}
      />

      <div className="screen-items-content">
        {screenId && file && (
          <>
          {/* マーカー (AI への指示・質問)。設計の保存とは別に、その場で保存する */}
          <RemoteMarkerPanel
            type="screen"
            id={screenId}
            name={selectedScreenName ?? undefined}
            anchorChoices={file.items.filter((it) => it.id).map((it) => ({ value: anchorPathItem(it.id), label: `${it.label || it.id} (${it.id})` }))}
            readOnly={false}
            anchorDoc={file}
            onMarkersChange={setItemMarkers}
            presetAnchor={markerAnchor}
            focusToken={markerFocus}
            isOrphan={(m) => { const mm = m.anchor?.fieldPath?.match(/^\$\.items\[([^\]]+)\]$/); return !!mm && !file.items.some((it) => it.id === mm[1]); }}
            orphanTitle="紐付く画面項目が削除されました"
          />
          {lintIssues.length > 0 && (
            <div className="screen-items-lint-warnings">
              <i className="bi bi-exclamation-triangle-fill me-1" />
              <strong>@conv.* 参照エラー {lintIssues.length} 件</strong>
              <ul className="mb-0 mt-1">
                {lintIssues.map((issue, i) => (
                  <li key={i}>
                    <code className="me-1">{issue.value}</code>
                    <span className="text-muted">({issue.path})</span>
                    <span className="ms-1">{issue.message}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="screen-items-body">
          <div className="screen-items-table-wrap" data-region="項目の表">
            <GridFillHandle />
            <table className={`screen-items-table${showDescription ? "" : " is-detail-open"}`} onKeyDown={onTableKeyDown}>
              <colgroup>
                {/* 右の詳細と並べても 1366px で横に送らずに、操作の列まで見える幅 (#1768 仕様 2.4)。どの列にも幅を持たせ、欄を重ねない。
                    右の詳細が開いている間は「説明」の列をたたみ、その幅はほかの列に配られる */}
                <col style={{ width: 24 }} />
                <col style={{ width: 64 }} />
                <col style={{ width: "8em" }} />
                <col style={{ width: "7.5em" }} />
                <col style={{ width: "5.5em" }} />
                <col style={{ width: "5em" }} />
                <col style={{ width: "3.5em" }} />
                <col style={{ width: "4.5em" }} />
                <col style={{ width: "4.5em" }} />
                <col style={{ width: "7.5em" }} />
                {showDescription && <col style={{ width: "7em" }} />}
                <col style={{ width: 150 }} />
              </colgroup>
              <thead>
                <tr>
                  <th className="text-center">
                    <input
                      type="checkbox"
                      className="form-check-input"
                      checked={allSelected}
                      ref={(el) => { if (el) el.indeterminate = someSelected; }}
                      onChange={handleToggleAll}
                      aria-label="全選択"
                    />
                  </th>
                  <th>#</th>
                  <th>ID<HelpHint topic="screenItem.id" /></th>
                  <th>項目名<HelpHint topic="screenItem.label" /></th>
                  <th>型<HelpHint topic="screenItem.type" /></th>
                  <th>入出力<HelpHint topic="screenItem.direction" /></th>
                  <th className="text-center">必須<HelpHint topic="screenItem.required" /></th>
                  <th>最小桁</th>
                  <th>最大桁</th>
                  <th>入力書式<HelpHint topic="screenItem.pattern" /></th>
                  {showDescription && <th>説明 (設計書用)</th>}
                  <th className="text-center">操作</th>
                </tr>
              </thead>
              <tbody>
                {file.items.length === 0 && (
                  <tr>
                    <td colSpan={showDescription ? 12 : 11} className="screen-items-empty-row">
                      <EmptyState compact noun="画面項目" icon="bi-ui-checks" hint="画面に置く入力欄・表示欄・ボタンを 1 行ずつ定義します。Excel の項目定義表を貼り付けても作れます。"
                        onCreate={isReadonly ? undefined : handleAddItem} createLabel="項目を追加" />
                    </td>
                  </tr>
                )}
                {file.items.map((item, i) => (
                  <ScreenItemMainRow
                    key={rowKeys[i] ?? i}
                    item={item}
                    i={i}
                    isReadonly={isReadonly}
                    commit={commit}
                    hiddenBySection={hiddenBySection}
                    selectedIndices={selectedIndices}
                    rowDrag={rowDrag}
                    lintByRow={lintByRow}
                    itemMarkerCounts={itemMarkerCounts}
                    openMarkers={openMarkers}
                    handleTypeId={handleTypeId}
                    extensions={extensions}
                    conventions={conventions}
                    placement={placementOf(item)}
                    idNotice={idNotices[rowKeys[i] ?? ""]}
                    showDescription={showDescription}
                    handleToggleRow={handleToggleRow}
                    handleSelectRow={handleSelectRow}
                    handleUpdateItem={handleUpdateItem}
                    handleIdBlur={handleIdBlur}
                    handleLabelBlur={handleLabelBlur}
                    handleResetItems={handleResetItems}
                    handleRemoveItem={handleRemoveItem}
                  />
                ))}
              </tbody>
            </table>
            <div className="screen-items-toolbar">
              <button
                type="button"
                className="btn btn-sm btn-outline-primary screen-items-add"
                onClick={handleAddItem}
                disabled={isReadonly}
              >
                <i className="bi bi-plus-lg me-1" /> 項目追加
              </button>
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary"
                onClick={() => setShowPasteItems(true)}
                disabled={isReadonly}
                title="Excel などの項目定義の表を貼り付けて、画面項目をまとめて追加"
                data-testid="paste-items-open"
              >
                <i className="bi bi-clipboard-data me-1" /> 表から貼り付け
              </button>
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary"
                onClick={() => setShowItemsFromTable(true)}
                disabled={isReadonly || tables.length === 0}
                title="テーブルを選んで、そのカラムから画面項目をまとめて作る (型・必須・最大長・カラムとの紐づけ付き)"
                data-testid="items-from-table-open"
              >
                <i className="bi bi-table me-1" /> テーブルから作る
              </button>
              <button
                type="button"
                className="btn btn-sm btn-outline-secondary"
                onClick={() => handleDraftMessages(selectedIndices.size > 0 ? [...selectedIndices].sort((a, b) => a - b) : file.items.map((_, k) => k))}
                disabled={isReadonly || file.items.length === 0}
                title="必須・長さ・形式・範囲の設定から、まだ書いていないエラーメッセージの下書きを入れる (選んだ行、無ければ全行)"
                data-testid="items-draft-messages"
              >
                <i className="bi bi-chat-text me-1" /> メッセージの下書き
              </button>
              <button type="button" className="btn btn-sm btn-outline-secondary" onClick={handleCopySelected} disabled={selectedIndices.size === 0}
                title="選んだ項目をコピー (Ctrl+C)。ほかの画面の項目定義で貼り付けられます" data-testid="items-copy">
                <i className="bi bi-files me-1" /> コピー{selectedIndices.size > 0 ? ` (${selectedIndices.size})` : ""}
              </button>
              <button type="button" className="btn btn-sm btn-outline-secondary" onClick={handlePasteClipboard} disabled={isReadonly || !clipboard.hasContent}
                title={clipboard.hasContent ? `コピーした ${clipboard.clipboard.items.length} 件を、末尾に貼り付け (Ctrl+V)` : "コピーした項目がありません"} data-testid="items-paste">
                <i className="bi bi-clipboard-plus me-1" /> 貼り付け{clipboard.hasContent ? ` (${clipboard.clipboard.items.length})` : ""}
              </button>
              <ClipboardHistoryMenu clipboard={clipboard} noun="項目" disabled={isReadonly} describe={(it) => it.label || it.id} />
              <SnippetMenu kind="screen-items" className="btn btn-sm btn-outline-secondary" selectionCount={selectedIndices.size} readonly={isReadonly}
                getSelection={() => [...selectedIndices].sort((a, b) => a - b).map((i) => file.items[i]).filter(Boolean)}
                onInsert={(sn) => {
                  const plan = planItemPaste(fileRef.current?.items ?? [], sn.items as unknown as ScreenItem[]);
                  const start = fileRef.current?.items.length ?? 0;
                  updateWithDraft((doc) => { doc.items.push(...plan.items); });
                  setSelectedIndices(new Set(plan.items.map((_, k) => start + k)));
                  showToast(`スニペット「${sn.name}」を挿入しました (${plan.items.length} 項目${plan.renamed.length > 0 ? `。ID が重なる ${plan.renamed.length} 項目は Copy を付けました` : ""})`, "info");
                }} />
              <button type="button" className="btn btn-sm btn-outline-secondary" onClick={() => setShowBulk(true)} disabled={isReadonly || selectedIndices.size === 0}
                title="選んだ項目の型・必須・長さなどをまとめて変える" data-testid="items-bulk-edit">
                <i className="bi bi-sliders me-1" /> 一括変更
              </button>
              {selectedIndices.size > 0 && (
                <button
                  type="button"
                  className="btn btn-sm btn-outline-secondary"
                  onClick={() => handleResetItems([...selectedIndices].sort((a, b) => a - b))}
                  title="選択行の ID を自動採番形式にリセット"
                  disabled={isReadonly}
                >
                  <i className="bi bi-arrow-counterclockwise me-1" />
                  選択行のIDをリセット ({selectedIndices.size} 件)
                </button>
              )}
            </div>
            {sectionNames.length > 1 && (
              <div className="screen-items-sections" data-testid="item-sections">
                <label className="screen-items-section-select">区画
                  <select value={sectionFilter} onChange={(e) => setSectionFilter(e.target.value)} aria-label="区画で絞り込む" data-testid="item-section-filter">
                    <option value="">すべての区画</option>
                    {sectionNames.map((n) => <option key={n} value={n}>{n} ({file.items.filter((it) => sectionOf.get(String(it.id)) === n).length})</option>)}
                  </select>
                </label>
                <button type="button" className="btn btn-sm btn-outline-secondary" onClick={handleReorderByLayout} disabled={isReadonly || !file.layout}
                  title="項目を、画面の配置の順 (上から下・左から右) に並べ替える。配置に無い項目は末尾" data-testid="item-reorder-by-layout">
                  <i className="bi bi-sort-down me-1" /> 配置の順に並べ替え
                </button>
              </div>
            )}
            <ItemColumnMismatchPanel items={file.items} tables={tables} readOnly={isReadonly}
              onApply={(updates) => {
                updateWithDraft((doc) => { for (const u of updates) { const t = doc.items.find((it) => it.id === u.id); if (t) Object.assign(t, u.patch); } });
                showToast(`${updates.length} 件の項目を、カラムに合わせました (Ctrl+Z で戻せます)`, "info");
              }} />
            <datalist id="screen-items-display-format-list">
              {DISPLAY_FORMAT_PRESETS.map((f) => <option key={f} value={f} />)}
            </datalist>
            <datalist id="screen-items-process-flow-list">
              {processFlows.map((ag) => <option key={ag.id} value={ag.id}>{ag.name}</option>)}
            </datalist>
          </div>
          <ItemsDetailPanel
            doc={file}
            editable={!isReadonly}
            item={detailItem}
            selectedItems={selectedItems}
            screenId={screenId}
            screens={screens}
            components={layoutDefs}
            issues={layoutIssues}
            designIssues={designCheck.issues}
            designLoading={designCheck.loading}
            convIssues={lintIssues}
            refs={detailRefs}
            tables={tables}
            views={views}
            tab={detailTab}
            onTabChange={setDetailTab}
            openEvent={openEvent}
            onOpenEventChange={setOpenEvent}
            focus={detailFocus}
            onFix={goTarget}
            apply={(fn, c) => (c ? updateWithDraft(fn) : updateSilentWithDraft(fn))}
            onCommit={commit}
            onSelectItem={selectItemById}
            onDeleteItem={(id) => { const at = file.items.findIndex((it) => it.id === id); if (at >= 0) handleRemoveItem(at); }}
            onEditItemId={focusItemIdInput}
            onResetItemId={(id) => { const at = file.items.findIndex((it) => it.id === id); if (at >= 0) void handleResetItems([at]); }}
            onItemLabelDone={(id) => { const at = file.items.findIndex((it) => it.id === id); if (at >= 0) handleLabelBlur(at); }}
            onPlaceInDesign={onPlaceInDesign}
            placeDisabledReason={file.layout ? undefined : "まだデザインがありません。デザインで画面を作ってから置けます"}
            onBulkEdit={() => setShowBulk(true)}
          />
          </div>
          </>
        )}
      </div>

      {pendingRename && (
        <PendingRenameDialog pendingRename={pendingRename} handleCancelRename={handleCancelRename} handleConfirmRename={handleConfirmRename} />
      )}
      {pendingItemDelete && (
        <PendingItemDeleteDialog pending={pendingItemDelete}
          onCancel={() => answerItemDelete(null)} onRemoveBoth={() => answerItemDelete(true)} onRemoveItemOnly={() => answerItemDelete(false)} />
      )}

      {pendingReset && (
        <PendingResetDialog pendingReset={pendingReset} handleCancelReset={handleCancelReset} handleConfirmReset={handleConfirmReset} />
      )}

      {showBulk && file && (

        <BulkEditDialog<ScreenItem>

          title="画面項目の一括変更"

          fields={ITEM_BULK_FIELDS}

          items={[...selectedIndices].sort((a, b) => a - b).map((i) => file.items[i]).filter(Boolean)}

          itemLabel={(i) => `${i.id || "(ID 未入力)"}${i.label ? ` (${i.label})` : ""}`}

          onClose={() => setShowBulk(false)}

          onApply={(patches) => {

            const order = [...selectedIndices].sort((a, b) => a - b);

            updateWithDraft((doc) => {

              for (const p of patches) {

                const target = doc.items[order[p.index]];

                if (target) applyBulkPatch(target, p.patch);

              }

            });

            showToast(`${patches.length} 件の項目を変更しました (Ctrl+Z で元に戻せます)`, "info");

          }}

        />

      )}

      {showItemsFromTable && (
        <ItemsFromTableDialog tables={tables} existingIds={(file?.items ?? []).map((it) => it.id)} onApply={handleItemsFromTable} onClose={() => setShowItemsFromTable(false)} />
      )}
      {showPasteItems && (
        <PasteItemsDialog existing={file?.items ?? []} onApply={handlePasteItems} onClose={() => { setShowPasteItems(false); setPasteItemsInitial(""); }} initialText={pasteItemsInitial} />
      )}

      {/* #1330: ScreenItemsView 起点の Screen rename refactor dialog */}
      {showRenameDialog && screenId && (
        <RenameEntityDialog
          entityType="screen"
          currentId={screenId}
          currentName={selectedScreenName ?? ""}
          existingIds={allScreenIds}
          fetchExistingIds={async () => {
            const project = await loadProject();
            return (project.screens ?? []).map((s) => s.id);
          }}
          onClose={() => setShowRenameDialog(false)}
          onSuccess={(newId, operationId, extra) => {
            setShowRenameDialog(false);
            handleRenameSuccess({
              entityType: "screen",
              oldId: screenId,
              newId,
              label: selectedScreenName ?? newId,
              navigate,
              wsPath,
              wsId,
              // #1330: 表で見る起点 → 画面の設計のタブ (表で見る) + /screen/items/<newId> へ navigate (#1768 で 1 つのタブに)
              originTabType: "design",
              originRoute: (id) => `/screen/items/${id}`,
            });
            setRenameUndoToast({
              operationId, oldId: screenId, newId,
              ttlMs: extra?.ttlMs,
            });
          }}
        />
      )}

      {renameUndoToast && (
        <RenameEntityUndoToast
          operationId={renameUndoToast.operationId}
          oldId={renameUndoToast.oldId}
          newId={renameUndoToast.newId}
          ttlMs={renameUndoToast.ttlMs}
          entityLabel="画面"
          onUndo={() => {
            handleRenameSuccess({
              entityType: "screen",
              oldId: renameUndoToast.newId,
              newId: renameUndoToast.oldId,
              label: selectedScreenName ?? renameUndoToast.oldId,
              navigate,
              wsPath,
              wsId,
              originTabType: "screen-items",
              originRoute: (id) => `/screen/items/${id}`,
            });
            setRenameUndoToast(null);
          }}
          onDismiss={() => setRenameUndoToast(null)}
        />
      )}
    </div>
  );
}
