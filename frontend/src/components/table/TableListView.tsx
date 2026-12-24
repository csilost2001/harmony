import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
import type { Table, TableEntry, TableId, PhysicalName, DisplayName, Timestamp } from "../../types/v3";
import { type SqlDialect, SQL_DIALECT_LABELS } from "../../utils/ddlGenerator";
import { createTable, loadTable, saveTable, loadTableValidationMap, commitTables, addColumn } from "../../store/tableStore";
import { TABLE_STARTERS, starterColumns } from "./tableStarters";
import { isValidPhysicalName, suggestPhysicalName } from "../../utils/columnSuggestion";
import { isTemporaryPhysicalName, nextTemporaryId, temporaryPhysicalNameOf } from "@harmony/shared";
import { createWithTemporaryId, EntityIdTakenError } from "../common/createWithTemporaryId";
import { loadProject } from "../../store/flowStore";
import { tableListLoader } from "../../store/listLoaders";
import { generateAllDdl, generateAllTableMarkdown } from "../../utils/ddlGenerator";
import { mcpBridge } from "../../mcp/mcpBridge";
import { makeTabId } from "../../store/tabStore";
import { TableSubToolbar } from "./TableSubToolbar";
import { DataList, type DataListColumn } from "../common/DataList";
import { useListGrouping } from "../../hooks/useListGrouping";
import { maturityGroupName, type ListGroupOption } from "../../utils/listGroup";
import { useEditingOnly } from "../../hooks/useEditingOnly";
import { useOpenedSortAccessor } from "../../hooks/useOpenedSortAccessor";
import { LastEditor } from "../common/LastEditor";
import { useLastEditors } from "../../hooks/useLastEditors";
import { computeRowMarks } from "../../utils/rowMarks";
import { ListViewBar } from "../common/ListViewBar";
import { FilterBar } from "../common/FilterBar";
import { SortBar } from "../common/SortBar";
import { ListContextMenu, type ContextMenuItem } from "../common/ListContextMenu";
import { ViewModeToggle, type ViewMode } from "../common/ViewModeToggle";
import { EntityIdInput, type EntityIdValidationState } from "../common/EntityIdInput";
import { ValidationBadge } from "../common/ValidationBadge";
import { MaturityBadge } from "../process-flow/MaturityBadge";
import { useListSelection } from "../../hooks/useListSelection";
import { useListClipboard } from "../../hooks/useListClipboard";
import { useListKeyboard } from "../../hooks/useListKeyboard";
import { useListFilter } from "../../hooks/useListFilter";
import { useListSort } from "../../hooks/useListSort";
import { useListEditor } from "../../hooks/useListEditor";
import { usePersistentState } from "../../hooks/usePersistentState";
import { generateUUID } from "../../utils/uuid";
import { renumber } from "../../utils/listOrder";
import { makeDuplicatedEntityId } from "../../utils/entityIdSuggestion";
import { useDraftRegistry } from "../../hooks/useDraftRegistry";
import { EditSessionBadge } from "../editing/EditSessionBadge";
import { DraftHistoryModal } from "../editing/DraftHistoryModal";
import "../../styles/table.css";
import "../../styles/editMode.css";
import { confirmDeletionImpact } from "../../utils/confirmDeletion";
import { useQuickCreate } from "../../hooks/useQuickCreate";
import { useReferencesDialog } from "../common/useReferencesDialog";
import { reportFailure } from "../../utils/failureToast";
import { EmptyState } from "../common/EmptyState";
import { isImeComposing } from "../../utils/imeKeys";
import { asciiFieldProps } from "../../utils/fieldNormalize";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { LIST_TITLES } from "../common/listTitles";
import { UnreadableMark } from "../common/UnreadableMark";

const STORAGE_KEY = "list-view-mode:table-list";
const TAB_ID = makeTabId("table-list", "main");

interface ValidationSummary {
  errors: number;
  warnings: number;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleDateString("ja-JP");
  } catch {
    return iso;
  }
}

export function TableListView() {
  const navigate = useNavigate();
  const { wsPath } = useWorkspacePath();
  const [projectName, setProjectName] = useState("ワークスペース");
  const [query, setQuery] = useState("");
  const { hasDraft } = useDraftRegistry();
  const [viewMode, setViewMode] = usePersistentState<ViewMode>(STORAGE_KEY, "card");
  const [showAdd, setShowAdd] = useState(false);
  // クイックオープン (Ctrl+K) の「新しく作る」から来たときは、追加ダイアログを開く
  useQuickCreate("table", () => setShowAdd(true));
  const [addName, setAddName] = useState("");
  const [addLogical, setAddLogical] = useState("");
  const [addCategory, setAddCategory] = useState("");
  const [addDescription, setAddDescription] = useState("");
  // 作れなかった理由 (打った ID がほかの人に先に使われた など)。窓の中に出し、打った内容は残す (#1763)
  // どの ID で作れなかったか (ID を変えた・開き直して別の ID になったら、出さない)
  const [addError, setAddError] = useState<{ id: string; message: string } | null>(null);
  // スターター (最初から入れておくカラムの組)。物理名は、利用者が自分で触るまで、表示名から自動で入れる
  const [addStarter, setAddStarter] = usePersistentState<string>("harmony.table.addStarter", "empty");
  const physTouched = useRef(false);
  // RFC #1284 / #1297 I-5: kebab-case Table id + AI 提案ボタン + uniqueness 警告
  const [addId, setAddId] = useState("");
  const [addIdValidation, setAddIdValidation] = useState<EntityIdValidationState>({ isFormatValid: false, isUnique: true, isInvalid: true });
  // 追加の窓: フォーカスを中に閉じ込め、Esc で閉じる (「キャンセル」と同じ。#1762)
  const addDialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(addDialogRef, showAdd, () => { setShowAdd(false); setAddId(""); });
  const [exportDialect, setExportDialect] = useState<SqlDialect>("postgresql");
  const [showExport, setShowExport] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const references = useReferencesDialog();
  const [validationMap, setValidationMap] = useState<Map<string, ValidationSummary>>(new Map());
  // #893: draft history modal
  const [historyModal, setHistoryModal] = useState<{ resourceId: string } | null>(null);

  // 読み込みは store/listLoaders.ts の関数をそのまま使う (harmony.json を 1 回だけ読む。#1698)
  const loadTables = useMemo(() => tableListLoader(setProjectName), []);

  const editor = useListEditor<TableEntry>({
    getId: (t) => t.id,
    load: loadTables,
    commit: commitTables,
    tabId: TAB_ID,
    renumber,
  });

  useEffect(() => {
    editor.reload();
    const unsubStatus = mcpBridge.onStatusChange((s) => {
      if (s === "connected" && !editor.isDirty) editor.reload();
    });
    const unsubProj = mcpBridge.onBroadcast("projectChanged", () => {
      if (!editor.isDirty) editor.reload();
    });
    return () => { unsubStatus(); unsubProj(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const allTables = editor.items;

  useEffect(() => {
    // react-hooks/set-state-in-effect 回避: 空入力時の同期 setState を削除し、
    // 常に loader 経由 (.then 内 setState は許可される非同期 path)。
    // loadTableValidationMap() は tables 空でも空 Map を返すため安全。
    let cancelled = false;
    loadTableValidationMap()
      .then((map) => {
        if (cancelled) return;
        const next = new Map<string, ValidationSummary>();
        for (const [id, errors] of map) {
          next.set(id, {
            errors: errors.filter((e) => e.severity === "error").length,
            warnings: errors.filter((e) => e.severity === "warning").length,
          });
        }
        setValidationMap(next);
      })
      .catch((err) => reportFailure(err, "テーブル一覧の読み込み"));
    return () => { cancelled = true; };
  }, [allTables]);

  const getErrorPriority = useCallback((id: string): number => {
    const validation = validationMap.get(id);
    if (!validation) return 0;
    if (validation.errors > 0) return 2;
    if (validation.warnings > 0) return 1;
    return 0;
  }, [validationMap]);

  const lastEditors = useLastEditors();
  const rowMarks = useMemo(() => computeRowMarks(allTables, (x) => String(x.id), (x) => x.name), [allTables]);
  const isEditing = useCallback((x: TableEntry) => hasDraft("table", String(x.id)), [hasDraft]);
  const editing = useEditingOnly(allTables, isEditing);
  const filter = useListFilter(editing.items);
  useEffect(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      filter.applyFilter(null);
      return;
    }
    filter.applyFilter((t) =>
      t.name.toLowerCase().includes(q) ||
      (t.physicalName ?? "").toLowerCase().includes(q) ||
      (t.category ?? "").toLowerCase().includes(q),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const sortAccessor = useCallback((t: TableEntry, key: string): string | number => {
    switch (key) {
      case "name": return t.name;
      case "physicalName": return t.physicalName ?? "";
      case "category": return t.category ?? "";
      case "columnCount": return t.columnCount ?? 0;
      case "updatedAt": return t.updatedAt;
      case "errorPriority": return getErrorPriority(t.id);
      default: return "";
    }
  }, [getErrorPriority]);

    const groupOptions = useMemo<ListGroupOption<TableEntry>[]>(() => [
    { id: "category", label: "カテゴリ", keyOf: (t) => t.category ?? "" },
    { id: "maturity", label: "成熟度", keyOf: (t) => maturityGroupName(t.maturity) },
  ], []);
  const grouping = useListGrouping(groupOptions, "table-list");
  const sortAccessorOpened = useOpenedSortAccessor(sortAccessor, "table", (x: TableEntry) => String(x.id));
  const sort = useListSort(filter.filtered, sortAccessorOpened, grouping.active?.keyOf ?? null);
  const selection = useListSelection(sort.sorted, (t) => t.id);
  const clipboard = useListClipboard<TableEntry>((t) => t.id);

  const handleActivate = useCallback((t: TableEntry) => {
    if (editor.isDeleted(t.id)) return; // 削除マーク中は編集画面に遷移しない
    navigate(wsPath(`/table/edit/${t.id}`));
  }, [navigate, editor, wsPath]);

  const handleDelete = (items: TableEntry[]) => {
    // ghost 方式: マークするだけ
    editor.markDeleted(items.map((t) => t.id));
  };

  const handleReorder = (fromIdx: number, toIdx: number) => {
    // docs/spec/list-common.md §3.9: ソート中は DataList 側で D&D が無効化されており
    // ここには到達しない想定
    const visible = sort.sorted;
    const fromId = visible[fromIdx]?.id;
    const toId = visible[toIdx]?.id;
    if (!fromId || !toId) return;
    const realFrom = editor.items.findIndex((t) => t.id === fromId);
    const realTo = editor.items.findIndex((t) => t.id === toId);
    if (realFrom < 0 || realTo < 0) return;
    editor.reorder(realFrom, realTo);
  };

  const moveBlock = (items: TableEntry[], direction: "up" | "down") => {
    // docs/spec/list-common.md §3.9: ソート中は useListKeyboard 側で Alt+↑↓ が無効化されており
    // ここには到達しない想定
    const ids = new Set(items.map((t) => t.id));
    const idxs = editor.items
      .map((t, i) => (ids.has(t.id) ? i : -1))
      .filter((i) => i >= 0)
      .sort((a, b) => a - b);
    if (idxs.length === 0) return;
    if (direction === "up") {
      if (idxs[0] === 0) return;
      editor.setItems((prev) => {
        const next = [...prev];
        const [moved] = next.splice(idxs[0] - 1, 1);
        next.splice(idxs[idxs.length - 1], 0, moved);
        return renumber(next);
      });
    } else {
      if (idxs[idxs.length - 1] === editor.items.length - 1) return;
      editor.setItems((prev) => {
        const next = [...prev];
        const [moved] = next.splice(idxs[idxs.length - 1] + 1, 1);
        next.splice(idxs[0], 0, moved);
        return renumber(next);
      });
    }
  };

  const handleDuplicate = async (items: TableEntry[]) => {
    // 複製は新規エンティティ生成 → 即永続化。Column.id (LocalId) は元のまま保持。
    // RFC #1284 (I-7) / #1299 Codex review M-2 / Round 3 G-1:
    // id は kebab-case (`-copy[-N]`)、uuid は不変識別子なので新規発番。
    // 元 full の uuid を spread で流すと identity collision (同一 uuid の別 entity) 発生。
    // existingIds で suffix collision avoidance + 64 字 schema 制約準拠 (G-1)。
    const idSet = new Set<string>(editor.items.map((t) => String(t.id)));
    const newIds: string[] = [];
    for (const t of items) {
      const full = await loadTable(t.id);
      if (!full) continue;
      const ts = new Date().toISOString() as Timestamp;
      const newId = makeDuplicatedEntityId(String(full.id), idSet) as TableId;
      idSet.add(String(newId));
      const dup: Table = {
        ...full,
        id: newId,
        uuid: generateUUID() as Table["uuid"],
        physicalName: (full.physicalName + "_copy") as PhysicalName,
        name: (full.name + " (コピー)") as DisplayName,
        // Column.id (LocalId) は内部参照に使われているので維持。新規 Table 内では再衝突しない
        columns: full.columns.map((c) => ({ ...c })),
        indexes: (full.indexes ?? []).map((i) => ({ ...i })),
        createdAt: ts,
        updatedAt: ts,
      };
      await saveTable(dup);
      newIds.push(dup.id);
    }
    await editor.reload();
    if (newIds.length > 0) selection.setSelectedIds(new Set<string>(newIds));
  };

  const handlePaste = async (insertIdx: number | null) => {
    const mode = clipboard.clipboard.mode;
    const clipItems = clipboard.clipboard.items;
    if (!clipItems.length) return;

    if (mode === "cut") {
      // No-op: 貼り付け対象自身が選択中
      const cutIds = new Set<string>(clipItems.map((c) => c.id));
      const selIds = selection.selectedIds;
      const sameSet = selIds.size === cutIds.size && [...selIds].every((id) => cutIds.has(id));
      if (sameSet) return;

      // Cut → 並び替え (draft)
      // docs/spec/list-common.md §3.9: ソート中は useListKeyboard 側で Ctrl+V が無効化されており
      // ここには到達しない想定
      clipboard.consume();
      const moved = clipItems;
      const pos0 = insertIdx ?? editor.items.length;
      const removedBefore = editor.items.slice(0, pos0).filter((t) => cutIds.has(t.id)).length;
      const remaining = editor.items.filter((t) => !cutIds.has(t.id));
      const pos = Math.min(remaining.length, pos0 - removedBefore);
      editor.setItems(() => {
        const next = [...remaining];
        next.splice(pos, 0, ...moved);
        return renumber(next);
      });
      selection.setSelectedIds(new Set(moved.map((t) => t.id)));
    } else {
      // Copy → 新規エンティティ生成 (即永続化)
      // RFC #1284 (I-7) / #1299 Codex review M-2 / Round 3 G-1: id は kebab-case (`-copy[-N]`)、
      // uuid は不変識別子なので新規発番 (handleDuplicate と同パターン)。
      // existingIds で suffix collision avoidance + 64 字 schema 制約準拠 (G-1)。
      const idSet = new Set<string>(editor.items.map((t) => String(t.id)));
      const newIds: string[] = [];
      for (const t of clipItems) {
        const full = await loadTable(t.id);
        if (!full) continue;
        const ts = new Date().toISOString() as Timestamp;
        const newId = makeDuplicatedEntityId(String(full.id), idSet) as TableId;
        idSet.add(String(newId));
        const dup: Table = {
          ...full,
          id: newId,
          uuid: generateUUID() as Table["uuid"],
          physicalName: (full.physicalName + "_copy") as PhysicalName,
          name: (full.name + " (コピー)") as DisplayName,
          columns: full.columns.map((c) => ({ ...c })),
          indexes: (full.indexes ?? []).map((i) => ({ ...i })),
          createdAt: ts,
          updatedAt: ts,
        };
        await saveTable(dup);
        newIds.push(dup.id);
      }
      clipboard.consume();
      await editor.reload();
      selection.setSelectedIds(new Set<string>(newIds));
    }
  };

  const sortActive = sort.sortKeys.length > 0;

  const columnLabels = useMemo<Record<string, string>>(() => ({
    physicalName: "物理名",
    name: "表示名",
    category: "カテゴリ",
    columnCount: "カラム",
    updatedAt: "更新日",
  }), []);

  // RFC #1284 / #1297 I-5 N-1: EntityIdInput に渡す既存 id 配列を memoize
  const existingIds = useMemo(() => editor.items.map((t) => t.id), [editor.items]);

  // 表示名から物理名を自動で入れる (利用者が物理名を触るまで)。辞書で英語にできなければ、仮の物理名 (table_001。ID も table-001) を入れる (#1763)
  const existingPhysicalNames = useMemo(() => editor.items.map((t) => String(t.physicalName ?? "")), [editor.items]);
  const autoPhysicalName = (logical: string): string => {
    if (!logical.trim()) return "";
    const sug = suggestPhysicalName(logical)?.name ?? "";
    return isValidPhysicalName(sug) ? sug : temporaryPhysicalNameOf(nextTemporaryId("table", existingIds, existingPhysicalNames));
  };

  const handleAdd = async () => {
    const physical = addName.trim();
    const display = addLogical.trim();
    const id = addId.trim();
    if (!physical || !display || addIdValidation.isInvalid) return;
    // 作るときだけの保存で作る。同じ仮の ID が先に作られていたら、次の番号で作り直す (仮の物理名も同じ番号にそろえる。#1763)
    const { result: table } = await createWithTemporaryId({
      id, kind: "table", renumber: addIdValidation.isSystemTemporary === true,
      existingIds: async () => ((await loadProject()).tables ?? []).map((t) => t.id as string),
      create: (tid) => createTable((isTemporaryPhysicalName(physical) && tid !== id ? temporaryPhysicalNameOf(tid) : physical) as PhysicalName, display as DisplayName, addDescription.trim(), addCategory || undefined, { id: tid, createOnly: true }),
    });
    const starter = starterColumns(addStarter);
    if (starter.length > 0) {
      for (const c of starter) addColumn(table, c);
      await saveTable(table);
    }
    setShowAdd(false);
    setAddName("");
    setAddLogical("");
    setAddCategory("");
    setAddDescription("");
    setAddId("");
    physTouched.current = false;
    // #960: 作ったら編集中で開く (sessionStorage 経由)。
    sessionStorage.setItem(`harmony-auto-edit:table:${table.id}`, "1");
    navigate(wsPath(`/table/edit/${table.id}`));
  };
  const submitAdd = () => {
    setAddError(null);
    handleAdd().catch((err) => { if (err instanceof EntityIdTakenError) setAddError({ id: err.id, message: err.message }); else reportFailure(err, "テーブル一覧の作成"); });
  };

  // docs/spec/list-common.md §3.11: 右クリックメニュー項目を構築
  const buildMenuItems = (target: TableEntry | null): ContextMenuItem[] => {
    const hasSelection = selection.selectedIds.size > 0 || target !== null;
    const pasteBlocked = sortActive || !clipboard.hasContent;
    const pasteReason = sortActive ? "ソート中は無効 (ソート解除で利用可能)" : "クリップボードが空";
    const sortReason = "ソート中は無効 (ソート解除で利用可能)";

    if (target === null && selection.selectedIds.size === 0) {
      return [
        {
          key: "new", label: "新規作成", icon: "bi-plus-lg",
          disabled: sortActive, disabledReason: sortReason,
          onClick: () => setShowAdd(true),
        },
      ];
    }

    const items = target && !selection.isSelected(target.id)
      ? [target]
      : selection.selectedItems;

    return [
      {
        key: "new", label: "新規作成", icon: "bi-plus-lg",
        disabled: sortActive, disabledReason: sortReason,
        onClick: () => setShowAdd(true),
      },
      { key: "sep1", separator: true },
      {
        key: "copy", label: "コピー", icon: "bi-files", shortcut: "Ctrl+C",
        disabled: !hasSelection,
        onClick: () => { if (items.length > 0) clipboard.copy(items); },
      },
      {
        key: "cut", label: "切り取り", icon: "bi-scissors", shortcut: "Ctrl+X",
        disabled: !hasSelection,
        onClick: () => { if (items.length > 0) clipboard.cut(items); },
      },
      {
        key: "paste", label: "貼り付け", icon: "bi-clipboard", shortcut: "Ctrl+V",
        disabled: pasteBlocked, disabledReason: pasteBlocked && sortActive ? sortReason : pasteReason,
        onClick: () => {
          const ids = Array.from(selection.selectedIds);
          const allIds: string[] = editor.items.map((t) => t.id);
          const insertIndex = ids.length > 0
            ? Math.max(...ids.map((id) => allIds.indexOf(id))) + 1
            : null;
          handlePaste(insertIndex).catch((err) => reportFailure(err, "テーブル一覧の貼り付け"));
        },
      },
      { key: "sep2", separator: true },
      {
        key: "duplicate", label: "複製", icon: "bi-copy", shortcut: "Ctrl+D",
        disabled: !hasSelection || sortActive,
        disabledReason: sortActive ? sortReason : undefined,
        onClick: () => { if (items.length > 0) handleDuplicate(items).catch((err) => reportFailure(err, "テーブル一覧の複製")); },
      },
      { key: "sep3", separator: true },
      {
        key: "delete", label: "削除", icon: "bi-trash", shortcut: "Delete",
        disabled: !hasSelection, danger: true,
        onClick: () => { if (items.length > 0) handleDelete(items); },
      },
      { key: "sep4", separator: true },
      {
        key: "start-editing", label: "編集開始 (新しい編集セッション)", icon: "bi-pencil",
        disabled: items.length !== 1,
        disabledReason: items.length !== 1 ? "1 件選択時のみ有効" : undefined,
        onClick: () => {
          if (items.length === 1) navigate(wsPath(`/table/edit/${encodeURIComponent(items[0].id)}`));
        },
      },
      {
        key: "draft-sessions", label: "編集セッションの一覧", icon: "bi-layers",
        disabled: items.length !== 1,
        disabledReason: items.length !== 1 ? "1 件選択時のみ有効" : undefined,
        onClick: () => {
          if (items.length === 1) navigate(wsPath(`/table/edit/${encodeURIComponent(items[0].id)}`));
        },
      },
      {
        key: "references", label: "参照元を見る", icon: "bi-diagram-3",
        disabled: items.length !== 1,
        disabledReason: items.length !== 1 ? "1 件選択時のみ有効" : undefined,
        onClick: () => {
          if (items.length === 1) references.show("table", String(items[0].id), String(items[0].name ?? ""));
        },
      },
      {
        key: "history", label: "履歴 (過去の編集セッション)", icon: "bi-clock-history",
        disabled: items.length !== 1,
        disabledReason: items.length !== 1 ? "1 件選択時のみ有効" : undefined,
        onClick: () => {
          if (items.length === 1) setHistoryModal({ resourceId: items[0].id });
        },
      },
    ];
  };

  const handleContextMenu = (e: React.MouseEvent, target: TableEntry | null) => {
    setContextMenu({ x: e.clientX, y: e.clientY, items: buildMenuItems(target) });
  };

  const handleContextMenuKey = (first: TableEntry | null, rect: DOMRect | null) => {
    if (first && !selection.isSelected(first.id)) {
      selection.setSelectedIds(new Set<string>([first.id]));
    }
    const x = rect ? rect.left : 100;
    const y = rect ? rect.bottom : 100;
    setContextMenu({ x, y, items: buildMenuItems(first) });
  };

  const handleRowDelete = (t: TableEntry) => {
    handleDelete([t]);
  };

  useListKeyboard({
    markOpenHint: true,
    items: sort.sorted,
    getId: (t) => t.id,
    selection,
    clipboard,
    sort,
    layout: viewMode === "card" ? "grid" : "list",
    onActivate: handleActivate,
    onDelete: handleDelete,
    onDuplicate: (items) => { handleDuplicate(items).catch((err) => reportFailure(err, "テーブル一覧の複製")); },
    onMoveUp: (items) => moveBlock(items, "up"),
    onMoveDown: (items) => moveBlock(items, "down"),
    onPaste: (idx) => { handlePaste(idx).catch((err) => reportFailure(err, "テーブル一覧の貼り付け")); },
    onContextMenuKey: handleContextMenuKey,
  });

  const handleExportDdl = async () => {
    const defs: Table[] = [];
    for (const t of allTables) {
      if (editor.isDeleted(t.id)) continue;
      const td = await loadTable(t.id);
      if (td) defs.push(td);
    }
    const ddl = generateAllDdl(defs, exportDialect);
    downloadText(`${projectName}_ddl.sql`, ddl);
    setShowExport(false);
  };

  const handleExportMarkdown = async () => {
    const defs: Table[] = [];
    for (const t of allTables) {
      if (editor.isDeleted(t.id)) continue;
      const td = await loadTable(t.id);
      if (td) defs.push(td);
    }
    const md = generateAllTableMarkdown(defs, projectName);
    downloadText(`${projectName}_tables.md`, md);
  };

  const handleSave = () => {
    // 削除する設計を、ほかの設計が参照していれば、保存の前に確認する
    confirmDeletionImpact("table", "テーブル", editor.deletedIds)
      .then((ok) => {
        if (!ok) return;
        selection.clearSelection();
        return editor.save();
      })
      .catch((err) => reportFailure(err, "テーブル一覧の保存"));
  };

  const handleReset = () => {
    if (!confirm("未保存の変更を破棄してサーバの状態に戻しますか？")) return;
    editor.reset().catch((err) => reportFailure(err, "テーブル一覧のリセット"));
    selection.clearSelection();
  };

  const columns = useMemo<DataListColumn<TableEntry>[]>(() => [
    {
      key: "draft",
      header: "",
      width: "32px",
      align: "center",
      render: (t) => hasDraft("table", t.id)
        ? <span className="list-item-draft-mark" title="未保存の下書きがあります">●</span>
        : null,
    },
    {
      key: "session",
      header: "",
      width: "48px",
      align: "center",
      render: (t) => <EditSessionBadge resourceType="table" resourceId={t.id} />,
    },
    {
      key: "physicalName",
      header: "物理名",
      sortable: true,
      sortAccessor: (t) => t.physicalName ?? "",
      render: (t) => <code className="table-list-name-code">{t.physicalName ?? ""}</code>,
    },
    {
      key: "name",
      header: "表示名",
      sortable: true,
      sortAccessor: (t) => t.name,
      render: (t) => <>{t.name}<UnreadableMark item={t} /></>,
    },
    {
      key: "category",
      header: "カテゴリ",
      width: "120px",
      sortable: true,
      sortAccessor: (t) => t.category ?? "",
      render: (t) => t.category ? <span className="table-card-category">{t.category}</span> : null,
    },
    {
      key: "maturity",
      header: "成熟度",
      width: "80px",
      align: "center",
      sortable: true,
      sortAccessor: (t) => {
        const order: Record<string, number> = { draft: 0, provisional: 1, committed: 2 };
        return order[t.maturity ?? "draft"] ?? 0;
      },
      render: (t) => <MaturityBadge maturity={t.maturity ?? "draft"} />,
    },
    {
      key: "columnCount",
      header: "カラム",
      width: "80px",
      align: "right",
      sortable: true,
      sortAccessor: (t) => t.columnCount ?? 0,
      render: (t) => <span className="table-list-col-count">{t.columnCount ?? 0}</span>,
    },
    {
      key: "validation",
      header: "検証",
      width: "100px",
      align: "center",
      sortable: true,
      sortAccessor: (t) => getErrorPriority(t.id),
      render: (t) => {
        const validation = validationMap.get(t.id);
        if (!validation) return null;
        if (validation.errors > 0) return <ValidationBadge severity="error" count={validation.errors} />;
        if (validation.warnings > 0) return <ValidationBadge severity="warning" count={validation.warnings} />;
        return <i className="bi bi-check-lg view-validation-ok" title="問題なし" />;
      },
    },
    {
      key: "updatedAt",
      header: "更新日",
      width: "120px",
      sortable: true,
      sortAccessor: (t) => t.updatedAt,
      render: (t) => <><span className="table-list-date">{formatDate(t.updatedAt)}</span><LastEditor edit={lastEditors.get(`table:${t.id}`)} /></>,
    },
  ], [getErrorPriority, validationMap, hasDraft, lastEditors]);

  const renderCard = (t: TableEntry) => {
    const validation = validationMap.get(t.id);
    const hasError = (validation?.errors ?? 0) > 0;
    const hasWarning = (validation?.warnings ?? 0) > 0;
    return (
      <div className={`table-card-content${hasError ? " has-error" : hasWarning ? " has-warning" : ""}`}>
        <div className="table-card-header">
          <MaturityBadge maturity={t.maturity ?? "draft"} />
          <span className="table-card-name">{t.physicalName ?? ""}</span>
          {t.category && <span className="table-card-category">{t.category}</span>}
          {hasDraft("table", t.id) && (
            <span className="list-item-draft-mark" title="未保存の下書きがあります">●</span>
          )}
          <EditSessionBadge resourceType="table" resourceId={t.id} />
          {validation && (hasError || hasWarning) && (
            <span className="table-validation-badges">
              <ValidationBadge severity="error" count={validation.errors} />
              <ValidationBadge severity="warning" count={validation.warnings} />
            </span>
          )}
        </div>
        <div className="table-card-logical">{t.name}</div>
        <div className="table-card-meta">
          <span><i className="bi bi-columns-gap" /> {t.columnCount ?? 0} カラム</span>
          <span className="table-card-date">{formatDate(t.updatedAt)}</span>
        </div>
      </div>
    );
  };

  const selectedCount = selection.selectedIds.size;
  const deletedCount = editor.deletedIds.size;

  return (
    <div className="table-list-page">
      <TableSubToolbar />

      <div className="table-list-content">
        <div className="table-list-header">
          <h2 className="table-list-title">
            <i className="bi bi-table" /> {LIST_TITLES.table}
            <span className="table-list-count">{allTables.length - deletedCount} テーブル{deletedCount > 0 ? ` (削除予定 ${deletedCount})` : ""}</span>
          </h2>
          <div className="table-list-actions">
            <div className="table-list-search">
              <i className="bi bi-search" />
              <input
                type="text"
                placeholder="表示名・物理名・カテゴリで絞り込み..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              {query && (
                <button className="clear-btn" onClick={() => setQuery("")} title="クリア">
                  <i className="bi bi-x-circle-fill" />
                </button>
              )}
            </div>
            <ViewModeToggle mode={viewMode} onChange={setViewMode} storageKey={STORAGE_KEY} />
            {allTables.length > 0 && (
              <>
                <button className="tbl-btn tbl-btn-ghost" onClick={handleExportMarkdown} title="Markdown エクスポート">
                  <i className="bi bi-file-earmark-text" /> Markdown
                </button>
                <button className="tbl-btn tbl-btn-ghost" onClick={() => setShowExport(true)} title="DDL エクスポート">
                  <i className="bi bi-code-square" /> DDL
                </button>
              </>
            )}
            <button
              className="tbl-btn tbl-btn-primary"
              onClick={() => setShowAdd(true)}
              disabled={sortActive}
              title={sortActive ? "ソート中は無効 (ソート解除で利用可能)" : undefined}
            >
              <i className="bi bi-plus-lg" /> テーブルを追加
            </button>
            <button
              className="tbl-btn tbl-btn-ghost danger"
              onClick={() => handleDelete(selection.selectedItems)}
              disabled={selectedCount === 0}
              title="削除 (Delete)"
            >
              <i className="bi bi-trash" /> 削除{selectedCount > 0 ? ` (${selectedCount})` : ""}
            </button>
            <span className="tbl-saveline-sep" />
            <button
              className="tbl-btn tbl-btn-ghost"
              data-testid="list-reset-btn"
              onClick={handleReset}
              disabled={!editor.isDirty || editor.isSaving}
              title="変更を破棄"
            >
              <i className="bi bi-arrow-counterclockwise" /> リセット
            </button>
            <button
              className="tbl-btn tbl-btn-primary"
              data-testid="list-save-btn"
              onClick={handleSave}
              disabled={!editor.isDirty || editor.isSaving}
              title="変更を保存"
            >
              <i className="bi bi-save" /> {editor.isSaving ? "保存中..." : "保存"}
            </button>
          </div>
        </div>

        <FilterBar
          isActive={filter.isActive}
          totalCount={filter.totalCount}
          visibleCount={filter.visibleCount}
          label={query ? `検索: "${query}"` : undefined}
          onClear={() => { setQuery(""); filter.clearFilter(); }}
        />

        <SortBar sort={sort} columnLabels={columnLabels} />

        <ListViewBar listKey="table-list" query={query} onQuery={setQuery} sort={sort} facets={[editing.facet]} />

        <DataList ariaLabel="テーブルの一覧"
          prefsKey="table-list"
          rowMark={(x) => rowMarks.get(String(x.id)) ?? null}
          recentSort
          bulk={{ favoriteKey: (x) => `table:${x.id}` , marker: (x) => ({ entityType: "table", entityId: x.id }) }}
          grouping={grouping}
          dragRef={(t) => `@table.${t.id}`}
          items={sort.sorted}
          columns={columns}
          getId={(t) => t.id}
          getNo={(t) => t.no}
          onRowDelete={handleRowDelete}
          onContextMenu={handleContextMenu}
          selection={selection}
          clipboard={clipboard}
          sort={sort}
          openHint onActivate={handleActivate}
          onReorder={handleReorder}
          layout={viewMode === "card" ? "grid" : "list"}
          renderCard={renderCard}
          showNumColumn={viewMode === "table"}
          variant="dark"
          className="tables-data-list"
          isItemGhost={(id) => editor.isDeleted(id)}
          emptyMessage={
            <EmptyState suggest={{ names: allTables.map((x) => x.name ?? ""), query: query, onPick: setQuery }} noun="テーブル定義" icon="bi-table" hint="画面や処理が使うデータの置き場所と列を決めます" filtered={!!query} onCreate={() => setShowAdd(true)} createLabel="テーブルを追加" onClear={() => setQuery("")} />
          }
        />

        {/* 作成の窓 (画面・処理フローと、題・欄の順・決めるボタンをそろえる #1763) */}
        {showAdd && (
          <div className="tbl-modal-overlay" onClick={() => setShowAdd(false)}>
            <div ref={addDialogRef} className="tbl-modal" role="dialog" aria-modal="true" aria-labelledby="table-add-dialog-title" onClick={(e) => e.stopPropagation()}>
              <div className="tbl-modal-title" id="table-add-dialog-title">新しいテーブル</div>
              <label className="tbl-field">
                <span>名前 * <small>(表示名)</small></span>
                <input
                  type="text"
                  value={addLogical}
                  onChange={(e) => {
                    setAddLogical(e.target.value);
                    // 物理名をまだ決めていなければ、表示名から入れる (辞書で英語にできなければ仮の物理名)
                    if (!physTouched.current) setAddName(autoPhysicalName(e.target.value));
                  }}
                  placeholder="例: 顧客マスタ"
                  autoFocus
                  data-testid="table-add-name"
                  onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) submitAdd(); }}
                />
              </label>
              <label className="tbl-field">
                <span>種別 <small>(カテゴリ)</small></span>
                <select value={addCategory} onChange={(e) => setAddCategory(e.target.value)}>
                  <option value="">（なし）</option>
                  <option value="マスタ">マスタ</option>
                  <option value="トランザクション">トランザクション</option>
                  <option value="中間テーブル">中間テーブル</option>
                  <option value="ログ">ログ</option>
                  <option value="設定">設定</option>
                  <option value="その他">その他</option>
                </select>
              </label>
              <label className="tbl-field">
                <span>最初のカラム</span>
                <select value={addStarter} onChange={(e) => setAddStarter(e.target.value)} data-testid="table-add-starter">
                  {TABLE_STARTERS.map((st) => <option key={st.id} value={st.id} title={st.description}>{st.label}</option>)}
                </select>
              </label>
              <label className="tbl-field">
                <span>説明</span>
                <textarea value={addDescription} onChange={(e) => setAddDescription(e.target.value)} placeholder="テーブルの用途や備考" rows={2} data-testid="table-add-description" />
              </label>
              <label className="tbl-field">
                <span>物理名 <small>(snake_case。DB のテーブル名)</small></span>
                <input
                  type="text"
                  value={addName}
                  onChange={(e) => { physTouched.current = e.target.value !== ""; setAddName(e.target.value); }}
                  placeholder="例: customers"
                  {...asciiFieldProps}
                  data-testid="table-add-physical"
                  onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) submitAdd(); }}
                />
                {isTemporaryPhysicalName(addName.trim()) && (
                  <small className="tbl-field-temporary" role="note" data-testid="table-add-physical-temporary">
                    <span className="entity-id-input__temporary-badge">仮の物理名</span>
                    名前から英語の物理名を作れなかったため、仮の物理名を入れました。DB のテーブル名になるので、英語の名前に直してください (作ったあとでも、テーブル編集で直せます)。
                  </small>
                )}
              </label>
              <label className="tbl-field">
                <span>ID <small>(kebab-case)</small></span>
                <EntityIdInput
                  value={addId}
                  onChange={setAddId}
                  name={addLogical}
                  idSource={addName}
                  existingIds={existingIds}
                  entityLabel="テーブル"
                  inputId="tbl-id-input"
                  onEnter={submitAdd}
                  onValidationChange={setAddIdValidation}
                  temporaryKind="table"
                />
              </label>
              {addError && addError.id === addId.trim() && <div className="create-dialog-error" role="alert" data-testid="create-dialog-error">{addError.message}</div>}
              <div className="tbl-modal-btns">
                <button className="tbl-btn tbl-btn-ghost" onClick={() => { setShowAdd(false); setAddId(""); }}>
                  キャンセル
                </button>
                <button
                  className="tbl-btn tbl-btn-primary"
                  onClick={submitAdd}
                  disabled={!addName.trim() || !addLogical.trim() || addIdValidation.isInvalid}
                >
                  作成して開く
                </button>
              </div>
            </div>
          </div>
        )}

        {/* DDL エクスポートモーダル */}
        {showExport && (
          <div className="tbl-modal-overlay" onClick={() => setShowExport(false)}>
            <div className="tbl-modal" onClick={(e) => e.stopPropagation()}>
              <div className="tbl-modal-title">DDL エクスポート</div>
              <label className="tbl-field">
                <span>SQL ダイアレクト</span>
                <select
                  value={exportDialect}
                  onChange={(e) => setExportDialect(e.target.value as SqlDialect)}
                >
                  {Object.entries(SQL_DIALECT_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </label>
              <div className="tbl-modal-btns">
                <button className="tbl-btn tbl-btn-ghost" onClick={() => setShowExport(false)}>
                  キャンセル
                </button>
                <button className="tbl-btn tbl-btn-primary" onClick={handleExportDdl}>
                  <i className="bi bi-download" /> ダウンロード
                </button>
              </div>
            </div>
          </div>
        )}

        {references.dialog}

        {contextMenu && (
          <ListContextMenu
            x={contextMenu.x}
            y={contextMenu.y}
            items={contextMenu.items}
            onClose={() => setContextMenu(null)}
          />
        )}

        {/* #893: draft history modal */}
        {historyModal && (
          <DraftHistoryModal
            resourceType="table"
            resourceId={historyModal.resourceId}
            isOpen={true}
            onClose={() => setHistoryModal(null)}
            onRestore={(editSessionId) => {
              setHistoryModal(null);
              navigate(wsPath(`/table/edit/${encodeURIComponent(historyModal.resourceId)}?session=${encodeURIComponent(editSessionId)}`));
            }}
          />
        )}
      </div>
    </div>
  );
}

function downloadText(filename: string, text: string): void {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
