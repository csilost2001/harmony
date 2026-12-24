import { useState, useEffect, useCallback, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
import type { View, ViewEntry, ViewId, PhysicalName, DisplayName, Timestamp } from "../../types/v3";
import { loadViewListItems } from "../../store/listLoaders";
import { createView, loadView, saveView, loadViewValidationMap, commitViews } from "../../store/viewStore";
import { generateUUID } from "../../utils/uuid";
import { mcpBridge } from "../../mcp/mcpBridge";
import { makeTabId } from "../../store/tabStore";
import { MaturityBadge } from "../process-flow/MaturityBadge";
import { DataList, type DataListColumn } from "../common/DataList";
import { useOpenedSortAccessor } from "../../hooks/useOpenedSortAccessor";
import { useEditingOnly } from "../../hooks/useEditingOnly";
import { computeRowMarks } from "../../utils/rowMarks";
import { ListViewBar } from "../common/ListViewBar";
import { FilterBar } from "../common/FilterBar";
import { SortBar } from "../common/SortBar";
import { ListContextMenu, type ContextMenuItem } from "../common/ListContextMenu";
import { ViewModeToggle, type ViewMode } from "../common/ViewModeToggle";
import { EntityIdInput, type EntityIdValidationState } from "../common/EntityIdInput";
import { ValidationBadge } from "../common/ValidationBadge";
import { useListSelection } from "../../hooks/useListSelection";
import { useListClipboard } from "../../hooks/useListClipboard";
import { useListKeyboard } from "../../hooks/useListKeyboard";
import { useListFilter } from "../../hooks/useListFilter";
import { useListSort } from "../../hooks/useListSort";
import { useListEditor } from "../../hooks/useListEditor";
import { usePersistentState } from "../../hooks/usePersistentState";
import { renumber } from "../../utils/listOrder";
import { makeDuplicatedEntityId } from "../../utils/entityIdSuggestion";
import { useDraftRegistry } from "../../hooks/useDraftRegistry";
import "../../styles/table.css";
import "../../styles/editMode.css";
import { confirmDeletionImpact } from "../../utils/confirmDeletion";
import { useQuickCreate } from "../../hooks/useQuickCreate";
import { useReferencesDialog } from "../common/useReferencesDialog";
import { reportFailure } from "../../utils/failureToast";
import { loadProject } from "../../store/flowStore";
import { createWithTemporaryId, EntityIdTakenError } from "../common/createWithTemporaryId";
import { EmptyState } from "../common/EmptyState";
import { isImeComposing } from "../../utils/imeKeys";
import { LIST_TITLES } from "../common/listTitles";
import { UnreadableMark } from "../common/UnreadableMark";

const STORAGE_KEY = "list-view-mode:view-list";
const TAB_ID = makeTabId("view-list", "main");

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

export function ViewListView() {
  const navigate = useNavigate();
  const { wsPath } = useWorkspacePath();
  const { hasDraft } = useDraftRegistry();
  const [query, setQuery] = useState("");
  const [viewMode, setViewMode] = usePersistentState<ViewMode>(STORAGE_KEY, "card");
  const [showAdd, setShowAdd] = useState(false);
  // クイックオープン (Ctrl+K) の「新しく作る」から来たときは、追加ダイアログを開く
  useQuickCreate("view", () => setShowAdd(true));
  const [addPhysicalName, setAddPhysicalName] = useState("");
  const [addName, setAddName] = useState("");
  const [addPhysicalNameError, setAddPhysicalNameError] = useState("");
  // RFC #1284 / #1297 I-5: kebab-case View id + AI 提案ボタン + uniqueness 警告
  const [addId, setAddId] = useState("");
  const [addIdValidation, setAddIdValidation] = useState<EntityIdValidationState>({ isFormatValid: false, isUnique: true, isInvalid: true });
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const references = useReferencesDialog();
  const [validationMap, setValidationMap] = useState<Map<string, ValidationSummary>>(new Map());

  const editor = useListEditor<ViewEntry>({
    getId: (v) => v.id,
    // 読み込みは store/listLoaders.ts の関数をそのまま渡す (harmony.json を 1 回だけ読む。#1698)
    load: loadViewListItems,
    commit: commitViews,
    tabId: TAB_ID,
    renumber,
  });

  useEffect(() => {
    editor.reload();
    const unsubStatus = mcpBridge.onStatusChange((s) => {
      if (s === "connected" && !editor.isDirty) editor.reload();
    });
    const unsubView = mcpBridge.onBroadcast("viewChanged", () => {
      if (!editor.isDirty) editor.reload();
    });
    const unsubProj = mcpBridge.onBroadcast("projectChanged", () => {
      if (!editor.isDirty) editor.reload();
    });
    return () => { unsubStatus(); unsubView(); unsubProj(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const allViews = editor.items;

  useEffect(() => {
    // react-hooks/set-state-in-effect 回避: 空入力時の同期 setState を削除し、
    // 常に loader 経由 (.then 内 setState は許可される非同期 path)。
    // loadViewValidationMap() は views 空でも空 Map を返すため安全。
    let cancelled = false;
    loadViewValidationMap()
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
      .catch((err) => reportFailure(err, "ビュー一覧の読み込み"));
    return () => { cancelled = true; };
  }, [allViews]);

  const getErrorPriority = useCallback((id: string): number => {
    const v = validationMap.get(id);
    if (!v) return 0;
    if (v.errors > 0) return 2;
    if (v.warnings > 0) return 1;
    return 0;
  }, [validationMap]);

  const rowMarks = useMemo(() => computeRowMarks(allViews, (x) => String(x.id), (x) => x.name), [allViews]);
  const isEditing = useCallback((x: ViewEntry) => hasDraft("view", String(x.id)), [hasDraft]);
  const editing = useEditingOnly(allViews, isEditing);
  const filter = useListFilter(editing.items);
  useEffect(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      filter.applyFilter(null);
      return;
    }
    filter.applyFilter((v) =>
      v.name.toLowerCase().includes(q) ||
      (v.physicalName ?? "").toLowerCase().includes(q),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const sortAccessor = useCallback((v: ViewEntry, key: string): string | number => {
    switch (key) {
      case "name": return v.name;
      case "physicalName": return v.physicalName ?? "";
      case "updatedAt": return v.updatedAt;
      default: return "";
    }
  }, []);

  const sortAccessorOpened = useOpenedSortAccessor(sortAccessor, "view", (x: ViewEntry) => String(x.id));
  const sort = useListSort(filter.filtered, sortAccessorOpened);
  const selection = useListSelection(sort.sorted, (v) => v.id);
  const clipboard = useListClipboard<ViewEntry>((v) => v.id);

  const handleActivate = useCallback((v: ViewEntry) => {
    if (editor.isDeleted(v.id)) return;
    navigate(wsPath(`/view/edit/${encodeURIComponent(v.id)}`));
  }, [navigate, editor, wsPath]);

  const handleDelete = (items: ViewEntry[]) => {
    editor.markDeleted(items.map((v) => v.id));
  };

  const makeCopyPhysicalName = (basePhysical: string, existing: Set<string>): string => {
    let candidate = basePhysical + "_copy";
    let n = 2;
    while (existing.has(candidate)) {
      candidate = `${basePhysical}_copy_${n}`;
      n++;
    }
    return candidate;
  };

  const handleDuplicate = async (items: ViewEntry[]) => {
    // RFC #1284 (I-7) / #1299 Codex review M-2 / Round 3 G-1:
    // id は kebab-case (`-copy[-N]`)、uuid は不変識別子なので新規発番。
    // 元 full の uuid を spread で流すと identity collision (同一 uuid の別 entity) 発生。
    // existingIds で suffix collision avoidance + 64 字 schema 制約準拠 (G-1)。
    const newIds: string[] = [];
    const existingPhysical = new Set<string>(editor.items.map((v) => v.physicalName ?? ""));
    const idSet = new Set<string>(editor.items.map((v) => String(v.id)));
    for (const m of items) {
      const full = await loadView(m.id);
      if (!full) continue;
      const newPhysical = makeCopyPhysicalName(full.physicalName ?? full.name, existingPhysical);
      existingPhysical.add(newPhysical);
      const ts = new Date().toISOString() as Timestamp;
      const newId = makeDuplicatedEntityId(String(full.id), idSet) as ViewId;
      idSet.add(String(newId));
      const completed: View = {
        ...full,
        id: newId,
        uuid: generateUUID() as View["uuid"],
        physicalName: newPhysical as PhysicalName,
        createdAt: ts,
        updatedAt: ts,
      };
      await saveView(completed);
      newIds.push(newId);
    }
    await editor.reload();
    if (newIds.length > 0) selection.setSelectedIds(new Set<string>(newIds));
  };

  const handlePaste = async (insertIdx: number | null) => {
    const mode = clipboard.clipboard.mode;
    const clipItems = clipboard.clipboard.items;
    if (!clipItems.length) return;

    if (mode === "cut") {
      const cutIds = new Set<string>(clipItems.map((c) => c.id));
      const selIds = selection.selectedIds;
      const sameSet = selIds.size === cutIds.size && [...selIds].every((id) => cutIds.has(id));
      if (sameSet) return;

      clipboard.consume();
      const moved = clipItems;
      const pos0 = insertIdx ?? editor.items.length;
      const removedBefore = editor.items.slice(0, pos0).filter((v) => cutIds.has(v.id)).length;
      const remaining = editor.items.filter((v) => !cutIds.has(v.id));
      const pos = Math.min(remaining.length, pos0 - removedBefore);
      editor.setItems(() => {
        const next = [...remaining];
        next.splice(pos, 0, ...moved);
        return renumber(next);
      });
      selection.setSelectedIds(new Set<string>(moved.map((v) => v.id)));
    } else {
      await handleDuplicate(clipItems);
      clipboard.consume();
    }
  };

  const handleReorder = (fromIdx: number, toIdx: number) => {
    const visible = sort.sorted;
    const fromId = visible[fromIdx]?.id;
    const toId = visible[toIdx]?.id;
    if (!fromId || !toId) return;
    const realFrom = editor.items.findIndex((v) => v.id === fromId);
    const realTo = editor.items.findIndex((v) => v.id === toId);
    if (realFrom < 0 || realTo < 0) return;
    editor.reorder(realFrom, realTo);
  };

  const moveBlock = (items: ViewEntry[], direction: "up" | "down") => {
    const ids = new Set(items.map((v) => v.id));
    const idxs = editor.items
      .map((v, i) => (ids.has(v.id) ? i : -1))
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

  const sortActive = sort.sortKeys.length > 0;

  const columnLabels = useMemo<Record<string, string>>(() => ({
    name: "表示名",
    physicalName: "物理名",
    updatedAt: "更新日",
  }), []);

  // RFC #1284 / #1297 I-5 N-1: EntityIdInput に渡す既存 id 配列を memoize
  const existingIds = useMemo(() => editor.items.map((v) => v.id), [editor.items]);

  // 作れなかった理由 (打った ID がほかの人に先に使われた など)。窓の中に出し、打った内容は残す (#1763)
  // どの ID で作れなかったか (ID を変えた・開き直して別の ID になったら、出さない)
  const [addCreateError, setAddCreateError] = useState<{ id: string; message: string } | null>(null);
  const submitAdd = () => {
    setAddCreateError(null);
    handleAdd().catch((err) => { if (err instanceof EntityIdTakenError) setAddCreateError({ id: err.id, message: err.message }); else reportFailure(err, "ビュー一覧の作成"); });
  };
  const handleAdd = async () => {
    const physical = addPhysicalName.trim();
    const name = addName.trim();
    const id = addId.trim();
    if (!physical || !name || addIdValidation.isInvalid) return;
    if (editor.items.some((v) => v.physicalName === physical)) {
      setAddPhysicalNameError(`物理名 "${physical}" は既に存在します`);
      return;
    }
    // RFC #1284 / #1297 I-5: kebab-case id を UI から受け取って store に渡す
    // 作るときだけの保存で作る。「仮の ID を付ける」の ID が先に使われていたら、次の番号で作り直す (打った ID は変えない #1763)
    const { result: v } = await createWithTemporaryId({ id, kind: "view", renumber: addIdValidation.isSystemTemporary === true, existingIds: async () => ((await loadProject()).views ?? []).map((x) => String(x.id)), create: (vid) => createView(physical as PhysicalName, name as DisplayName, undefined, { id: vid, createOnly: true }) });
    setShowAdd(false);
    setAddPhysicalName("");
    setAddName("");
    setAddId("");
    setAddPhysicalNameError("");
    // #960: 「作成して編集」は auto-edit モードで Editor を開く (sessionStorage 経由)。
    sessionStorage.setItem(`harmony-auto-edit:view:${v.id}`, "1");
    navigate(wsPath(`/view/edit/${encodeURIComponent(v.id)}`));
  };

  const buildMenuItems = (target: ViewEntry | null): ContextMenuItem[] => {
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
          const allIds: string[] = editor.items.map((v) => v.id);
          const insertIndex = ids.length > 0
            ? Math.max(...ids.map((id) => allIds.indexOf(id))) + 1
            : null;
          handlePaste(insertIndex).catch((err) => reportFailure(err, "ビュー一覧の貼り付け"));
        },
      },
      { key: "sep2", separator: true },
      {
        key: "duplicate", label: "複製", icon: "bi-copy", shortcut: "Ctrl+D",
        disabled: !hasSelection || sortActive,
        disabledReason: sortActive ? sortReason : undefined,
        onClick: () => { if (items.length > 0) handleDuplicate(items).catch((err) => reportFailure(err, "ビュー一覧の複製")); },
      },
      {
        key: "references", label: "参照元を見る", icon: "bi-diagram-3",
        disabled: items.length !== 1,
        disabledReason: items.length !== 1 ? "1 件選択時のみ有効" : undefined,
        onClick: () => {
          if (items.length === 1) references.show("view", String(items[0].id), String(items[0].name ?? ""));
        },
      },
      { key: "sep3", separator: true },
      {
        key: "delete", label: "削除", icon: "bi-trash", shortcut: "Delete",
        disabled: !hasSelection, danger: true,
        onClick: () => { if (items.length > 0) handleDelete(items); },
      },
    ];
  };

  const handleContextMenu = (e: React.MouseEvent, target: ViewEntry | null) => {
    setContextMenu({ x: e.clientX, y: e.clientY, items: buildMenuItems(target) });
  };

  const handleContextMenuKey = (first: ViewEntry | null, rect: DOMRect | null) => {
    if (first && !selection.isSelected(first.id)) {
      selection.setSelectedIds(new Set<string>([first.id]));
    }
    const x = rect ? rect.left : 100;
    const y = rect ? rect.bottom : 100;
    setContextMenu({ x, y, items: buildMenuItems(first) });
  };

  const handleRowDelete = (v: ViewEntry) => {
    handleDelete([v]);
  };

  useListKeyboard({
    markOpenHint: true,
    items: sort.sorted,
    getId: (v) => v.id,
    selection,
    clipboard,
    sort,
    layout: viewMode === "card" ? "grid" : "list",
    onActivate: handleActivate,
    onDelete: handleDelete,
    onDuplicate: (items) => { handleDuplicate(items).catch((err) => reportFailure(err, "ビュー一覧の複製")); },
    onMoveUp: (items) => moveBlock(items, "up"),
    onMoveDown: (items) => moveBlock(items, "down"),
    onPaste: (idx) => { handlePaste(idx).catch((err) => reportFailure(err, "ビュー一覧の貼り付け")); },
    onContextMenuKey: handleContextMenuKey,
  });

  const handleSave = () => {
    // 削除する設計を、ほかの設計が参照していれば、保存の前に確認する
    confirmDeletionImpact("view", "DB ビュー", editor.deletedIds)
      .then((ok) => {
        if (!ok) return;
        selection.clearSelection();
        return editor.save();
      })
      .catch((err) => reportFailure(err, "ビュー一覧の保存"));
  };

  const handleReset = () => {
    if (!confirm("未保存の変更を破棄してサーバの状態に戻しますか？")) return;
    editor.reset().catch((err) => reportFailure(err, "ビュー一覧のリセット"));
    selection.clearSelection();
  };

  const columns = useMemo<DataListColumn<ViewEntry>[]>(() => [
    {
      key: "draft",
      header: "",
      width: "32px",
      align: "center",
      render: (v) => hasDraft("view", v.id)
        ? <span className="list-item-draft-mark" title="未保存の下書きがあります">●</span>
        : null,
    },
    {
      key: "name",
      header: "表示名",
      sortable: true,
      sortAccessor: (v) => v.name,
      render: (v) => <span>{v.name}<UnreadableMark item={v} /></span>,
    },
    {
      key: "physicalName",
      header: "物理名",
      sortable: true,
      sortAccessor: (v) => v.physicalName ?? "",
      render: (v) => v.physicalName
        ? <code className="seq-list-name-code">{v.physicalName}</code>
        : null,
    },
    {
      key: "updatedAt",
      header: "更新日",
      width: "120px",
      sortable: true,
      sortAccessor: (v) => v.updatedAt,
      render: (v) => <span className="seq-list-date">{formatDate(v.updatedAt)}</span>,
    },
    {
      key: "maturity",
      header: "成熟度",
      width: "80px",
      align: "center",
      sortable: true,
      sortAccessor: (v) => {
        const order: Record<string, number> = { draft: 0, provisional: 1, committed: 2 };
        return order[v.maturity ?? "draft"] ?? 0;
      },
      render: (v) => <MaturityBadge maturity={v.maturity} />,
    },
    {
      key: "validation",
      header: "検証",
      width: "100px",
      align: "center",
      sortable: true,
      sortAccessor: (v) => getErrorPriority(v.id),
      render: (v) => {
        const validation = validationMap.get(v.id);
        if (!validation) return null;
        if (validation.errors > 0) {
          return <ValidationBadge severity="error" count={validation.errors} />;
        }
        if (validation.warnings > 0) {
          return <ValidationBadge severity="warning" count={validation.warnings} />;
        }
        return <i className="bi bi-check-lg view-validation-ok" title="問題なし" />;
      },
    },
  ], [getErrorPriority, validationMap, hasDraft]);

  const renderCard = (v: ViewEntry) => {
    const validation = validationMap.get(v.id);
    const hasError = (validation?.errors ?? 0) > 0;
    const hasWarning = (validation?.warnings ?? 0) > 0;
    return (
      <div className={`seq-card-content${hasError ? " has-error" : hasWarning ? " has-warning" : ""}`}>
        <div className="seq-card-header">
          <MaturityBadge maturity={v.maturity} />
          <span className="seq-card-name">{v.name}</span>
          {hasDraft("view", v.id) && (
            <span className="list-item-draft-mark" title="未保存の下書きがあります">●</span>
          )}
          {validation && (hasError || hasWarning) && (
            <span className="view-validation-badges">
              <ValidationBadge severity="error" count={validation.errors} />
              <ValidationBadge severity="warning" count={validation.warnings} />
            </span>
          )}
        </div>
        {v.physicalName && (
          <div className="seq-card-description"><code>{v.physicalName}</code></div>
        )}
        <div className="seq-card-meta">
          <span className="seq-card-date">{formatDate(v.updatedAt)}</span>
        </div>
      </div>
    );
  };

  const selectedCount = selection.selectedIds.size;
  const deletedCount = editor.deletedIds.size;

  return (
    <div className="table-list-page">
      <div className="table-list-content">
        <div className="table-list-header">
          <h2 className="table-list-title">
            <i className="bi bi-eye" /> {LIST_TITLES.view}
            <span className="table-list-count">
              {allViews.length - deletedCount} 件{deletedCount > 0 ? ` (削除予定 ${deletedCount})` : ""}
            </span>
          </h2>
          <div className="table-list-actions">
            <div className="table-list-search">
              <i className="bi bi-search" />
              <input
                type="text"
                placeholder="表示名・物理名で絞り込み..."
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
            <button
              className="tbl-btn tbl-btn-primary"
              onClick={() => setShowAdd(true)}
              disabled={sortActive}
              title={sortActive ? "ソート中は無効 (ソート解除で利用可能)" : undefined}
            >
              <i className="bi bi-plus-lg" /> ビューを追加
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

        <ListViewBar listKey="view-list" query={query} onQuery={setQuery} sort={sort} facets={[editing.facet]} />

        <DataList ariaLabel="DB ビューの一覧"
          prefsKey="view-list"
          rowMark={(x) => rowMarks.get(String(x.id)) ?? null}
          recentSort
          bulk={{ favoriteKey: (x) => `view:${x.id}` , marker: (x) => ({ entityType: "view", entityId: x.id }) }}
          dragRef={(v) => `@view.${v.id}`}
          items={sort.sorted}
          columns={columns}
          getId={(v) => v.id}
          getNo={(v) => v.no}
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
          className="views-data-list"
          isItemGhost={(id) => editor.isDeleted(id)}
          emptyMessage={
            <EmptyState suggest={{ names: allViews.map((x) => x.name ?? ""), query: query, onPick: setQuery }} noun="ビュー" icon="bi-eye" hint="データベースのビュー (保存済みの検索) を定義します" filtered={!!query} onCreate={() => setShowAdd(true)} createLabel="ビューを追加" onClear={() => setQuery("")} />
          }
        />

        {showAdd && (
          <div className="tbl-modal-overlay" onClick={() => { setShowAdd(false); setAddPhysicalNameError(""); }}>
            <div className="tbl-modal" onClick={(e) => e.stopPropagation()}>
              <div className="tbl-modal-title">ビュー追加</div>
              <label className="tbl-field">
                <span>物理名 <small>(snake_case、例: v_customer_with_last_order)</small></span>
                <input
                  type="text"
                  value={addPhysicalName}
                  onChange={(e) => { setAddPhysicalName(e.target.value); setAddPhysicalNameError(""); }}
                  placeholder="例: v_customer_with_last_order"
                  autoFocus
                  className={addPhysicalNameError ? "input-error" : undefined}
                  onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) submitAdd(); }}
                />
                {addPhysicalNameError && <span className="tbl-field-error">{addPhysicalNameError}</span>}
              </label>
              <label className="tbl-field">
                <span>表示名</span>
                <input
                  type="text"
                  value={addName}
                  onChange={(e) => setAddName(e.target.value)}
                  placeholder="例: 顧客最終購入日ビュー"
                  onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) submitAdd(); }}
                />
              </label>
              <label className="tbl-field">
                <span>ID <small>(kebab-case)</small></span>
                <EntityIdInput
                  value={addId}
                  onChange={setAddId}
                  name={addName}
                  idSource={addPhysicalName}
                  existingIds={existingIds}
                  entityLabel="DB ビュー"
                  inputId="view-id-input"
                  onEnter={submitAdd}
                  onValidationChange={setAddIdValidation}
                />
              </label>
              {addCreateError && addCreateError.id === addId.trim() && <div className="create-dialog-error" role="alert" data-testid="create-dialog-error">{addCreateError.message}</div>}
              <div className="tbl-modal-btns">
                <button className="tbl-btn tbl-btn-ghost" onClick={() => { setShowAdd(false); setAddPhysicalNameError(""); setAddId(""); }}>
                  キャンセル
                </button>
                <button
                  className="tbl-btn tbl-btn-primary"
                  onClick={submitAdd}
                  disabled={!addPhysicalName.trim() || !addName.trim() || addIdValidation.isInvalid}
                >
                  作成して編集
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
      </div>
    </div>
  );
}
