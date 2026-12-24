import { useState, useEffect, useCallback, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
import type { ScreenNode } from "../../types/flow";
import { SCREEN_KIND_LABELS, SCREEN_KIND_ICONS } from "../../types/flow";
import type { ScreenId, ScreenKind, Timestamp, PageLayoutId } from "../../types/v3";
import type { PageLayoutEntry } from "../../types/v3/harmony";
import { loadProject, saveProject, addScreen, removeScreen, DEFAULT_NODE_SIZE } from "../../store/flowStore";
import { buildDefaultScreen, loadScreenValidationMap, saveScreenEntity } from "../../store/screenStore";
import { duplicateScreenContent } from "../../store/duplicateScreen";
import { listPageLayouts } from "../../store/pageLayoutStore";
import { mcpBridge } from "../../mcp/mcpBridge";
import { makeTabId } from "../../store/tabStore";
import { renumber } from "../../utils/listOrder";
import { makeDuplicatedEntityId } from "../../utils/entityIdSuggestion";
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
import { ValidationBadge } from "../common/ValidationBadge";
import { MaturityBadge } from "../process-flow/MaturityBadge";
import { useListSelection } from "../../hooks/useListSelection";
import { useListClipboard } from "../../hooks/useListClipboard";
import { useListKeyboard } from "../../hooks/useListKeyboard";
import { useListFilter } from "../../hooks/useListFilter";
import { useListSort } from "../../hooks/useListSort";
import { useListEditor } from "../../hooks/useListEditor";
import { usePersistentState } from "../../hooks/usePersistentState";
import { ScreenEditModal, type ScreenFormData } from "./ScreenEditModal";
import { useDraftRegistry } from "../../hooks/useDraftRegistry";
import { RenameEntityDialog } from "../common/RenameEntityDialog";
import { RenameEntityUndoToast } from "../common/RenameEntityUndoToast";
import { useRenameEntityUndoToast } from "../common/useRenameEntityUndoToast";
import { handleRenameSuccess } from "../../utils/handleRenameSuccess";
import "../../styles/flow.css";
import "../../styles/screenList.css";
import "../../styles/editMode.css";
import { confirmDeletionImpact } from "../../utils/confirmDeletion";
import { useQuickCreate } from "../../hooks/useQuickCreate";
import { useReferencesDialog } from "../common/useReferencesDialog";
import { reportFailure } from "../../utils/failureToast";
import { createWithTemporaryId, EntityIdTakenError } from "../common/createWithTemporaryId";
import { EmptyState } from "../common/EmptyState";
import { LIST_TITLES } from "../common/listTitles";
import { UnreadableMark } from "../common/UnreadableMark";

const STORAGE_KEY = "list-view-mode:screen-list";
const TAB_ID = makeTabId("screen-list", "main");

interface ValidationSummary {
  errors: number;
  warnings: number;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString("ja-JP", {
      year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

export function ScreenListView() {
  const navigate = useNavigate();
  const { wsPath, wsId } = useWorkspacePath();
  const [query, setQuery] = useState("");
  const [viewMode, setViewMode] = usePersistentState<ViewMode>(STORAGE_KEY, "card");
  // 作れなかった理由 (打った ID がほかの人に先に使われた など)。作成の窓の中に出す (#1763)
  const [createError, setCreateError] = useState<string | null>(null);
  const [screenModal, setScreenModal] = useState<{ open: boolean; editId?: string; initial?: Partial<ScreenFormData> }>({ open: false });
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const references = useReferencesDialog();
  const { hasDraft } = useDraftRegistry();
  // #1330: ScreenListView 起点の Screen rename refactor。完了後は一覧に留まる (singleton 起動)。
  const [renameTarget, setRenameTarget] = useState<{ id: string; name: string } | null>(null);
  // Codex Round 1 Should-fix: rename 成功時 setRenameTarget(null) で `currentId` が空文字に
  // なり useRenameEntityUndoToast の key 切替で toast が即時 clear される race を回避するため、
  // toast 用に新 id (= rename 後 id) を保持する独立 state を用意する。
  const [renamedToastNewId, setRenamedToastNewId] = useState<string>("");
  const [renameUndoToast, setRenameUndoToast] = useRenameEntityUndoToast(
    "screen",
    renamedToastNewId,
    wsId,
  );
  const [validationMap, setValidationMap] = useState<Map<string, ValidationSummary>>(new Map());
  // pageLayoutId 選択 dropdown 用 (pl-4, #1025)
  const [pageLayouts, setPageLayouts] = useState<PageLayoutEntry[]>([]);

  const loadScreens = useCallback(async (): Promise<ScreenNode[]> => {
    mcpBridge.startWithoutEditor();
    const p = await loadProject();
    // purpose='gadget' はガジェット一覧 (/gadget/list) で管理するため除外 (pl-4, #1025)
    return p.screens.filter((s) => s.purpose !== "gadget");
  }, []);

  const commitScreens = useCallback(async ({ itemsInOrder, deletedIds }: { itemsInOrder: ScreenNode[]; deletedIds: string[] }) => {
    const project = await loadProject();
    // 削除: removeScreen はデザインデータも削除 + edges 掃除
    for (const id of deletedIds) {
      await removeScreen(project, id);
    }
    // 並び順反映 (purpose='gadget' はこのビューでは管理しないため分離して末尾に保持)
    const deletedSet = new Set(deletedIds);
    const orderMap = new Map(itemsInOrder.map((s, i) => [s.id, i]));
    const gadgetScreens = project.screens.filter((s) => s.purpose === "gadget" && !deletedSet.has(s.id));
    const pageScreens = project.screens
      .filter((s) => s.purpose !== "gadget" && !deletedSet.has(s.id))
      .sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));
    project.screens = renumber([...pageScreens, ...gadgetScreens]);
    await saveProject(project);
  }, []);

  const editor = useListEditor<ScreenNode>({
    getId: (s) => s.id,
    load: loadScreens,
    commit: commitScreens,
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

  const screens = editor.items;

  // PageLayout 一覧をロード (pageLayoutId 選択 dropdown 用, pl-4, #1025)
  useEffect(() => {
    listPageLayouts().then(setPageLayouts).catch((err) => reportFailure(err, "画面一覧の読み込み"));
  }, []);

  // 画面 validation map のロード (Puck data 検証 + cross-resource ref 検証 #1090 Phase 2)
  useEffect(() => {
    // react-hooks/set-state-in-effect 回避: 空入力時の同期 setState を削除し、
    // 常に loader 経由 (.then 内 setState は許可される非同期 path)。
    // loadScreenValidationMap() は screens 空でも空 Map を返すため安全。
    let cancelled = false;
    loadScreenValidationMap()
      .then((map) => {
        if (cancelled) return;
        const next = new Map<string, ValidationSummary>();
        for (const [id, errors] of map) {
          next.set(String(id), {
            errors: errors.filter((e) => e.severity === "error").length,
            warnings: errors.filter((e) => e.severity === "warning").length,
          });
        }
        setValidationMap(next);
      })
      .catch((err) => reportFailure(err, "画面一覧の読み込み"));
    return () => { cancelled = true; };
  }, [screens]);

  const lastEditors = useLastEditors();
  const rowMarks = useMemo(() => computeRowMarks(screens, (x) => String(x.id), (x) => x.name), [screens]);
  const isEditing = useCallback((x: ScreenNode) => hasDraft("screen-item", String(x.id)), [hasDraft]);
  const editing = useEditingOnly(screens, isEditing);
  const filter = useListFilter(editing.items);

  useEffect(() => {
    const q = query.trim().toLowerCase();
    if (!q) {
      filter.applyFilter(null);
      return;
    }
    filter.applyFilter((s) =>
      s.name.toLowerCase().includes(q) ||
      (s.path || "").toLowerCase().includes(q) ||
      (SCREEN_KIND_LABELS[s.kind] || "").toLowerCase().includes(q),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const sortAccessor = useCallback((s: ScreenNode, key: string): string | number => {
    switch (key) {
      case "name": return s.name;
      case "type": return SCREEN_KIND_LABELS[s.kind] ?? "";
      case "path": return s.path ?? "";
      case "hasDesign": return s.hasDesign ? 1 : 0;
      case "updatedAt": return s.updatedAt;
      default: return "";
    }
  }, []);

    const groupOptions = useMemo<ListGroupOption<ScreenNode>[]>(() => [
    { id: "kind", label: "種別", keyOf: (s) => SCREEN_KIND_LABELS[s.kind] ?? "" },
    { id: "maturity", label: "成熟度", keyOf: (s) => maturityGroupName(s.maturity) },
  ], []);
  const grouping = useListGrouping(groupOptions, "screen-list");
  const sortAccessorOpened = useOpenedSortAccessor(sortAccessor, "design", (x: ScreenNode) => String(x.id));
  const sort = useListSort(filter.filtered, sortAccessorOpened, grouping.active?.keyOf ?? null);
  const selection = useListSelection(sort.sorted, (s) => s.id);
  const clipboard = useListClipboard<ScreenNode>((s) => s.id);

  const handleActivate = useCallback((s: ScreenNode) => {
    if (editor.isDeleted(s.id)) return;
    navigate(wsPath(`/screen/design/${s.id}`));
  }, [navigate, editor, wsPath]);

  const handleDelete = (items: ScreenNode[]) => {
    editor.markDeleted(items.map((s) => s.id));
  };

  const handleReorder = (fromIdx: number, toIdx: number) => {
    // docs/spec/list-common.md §3.9: ソート中は DataList 側で D&D が無効化される
    const visible = sort.sorted;
    const fromId = visible[fromIdx]?.id;
    const toId = visible[toIdx]?.id;
    if (!fromId || !toId) return;
    const realFrom = editor.items.findIndex((s) => s.id === fromId);
    const realTo = editor.items.findIndex((s) => s.id === toId);
    if (realFrom < 0 || realTo < 0) return;
    editor.reorder(realFrom, realTo);
  };

  const moveBlock = (items: ScreenNode[], direction: "up" | "down") => {
    // docs/spec/list-common.md §3.9: ソート中は useListKeyboard 側で Alt+↑↓ が無効化される
    const ids = new Set(items.map((s) => s.id));
    const idxs = editor.items
      .map((s, i) => (ids.has(s.id) ? i : -1))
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

  const duplicateScreen = async (src: ScreenNode): Promise<string | null> => {
    const project = await loadProject();
    const s = project.screens.find((sc) => sc.id === src.id);
    if (!s) return null;
    // RFC #1284 (I-7) / #1299 Codex review M-2 / Round 3 G-1:
    // duplicate path も新規 entity 創成と同じく id は kebab-case (`-copy[-N]`)、
    // uuid は不変識別子なので新規発番。Phase A で `assertEntityId` strict 化後、
    // UUID 形式の id を流すと handler が reject するため必須。
    // existingIds で suffix collision avoidance + 64 字 schema 制約準拠 (G-1)。
    const existingIds = new Set(project.screens.map((sc) => sc.id as string));
    const newId = makeDuplicatedEntityId(s.id, existingIds) as ScreenId;
    const dup: ScreenNode = {
      ...s,
      id: newId,
      // no は renumber() で振り直されるため、...s 由来の値のままで良い (即上書き)
      name: s.name + " (コピー)",
      position: { x: s.position.x + 40, y: s.position.y + 40 },
      size: { ...DEFAULT_NODE_SIZE },
      hasDesign: false,
      thumbnail: undefined,
      createdAt: new Date().toISOString() as Timestamp,
      updatedAt: new Date().toISOString() as Timestamp,
    };
    project.screens.push(dup);
    project.screens = renumber(project.screens);
    await saveProject(project);
    // 画面項目とレイアウトも複製する
    await duplicateScreenContent(src.id, dup.id);
    return dup.id;
  };

  const handleDuplicate = async (items: ScreenNode[]) => {
    const newIds: string[] = [];
    for (const s of items) {
      const id = await duplicateScreen(s);
      if (id) newIds.push(id);
    }
    await editor.reload();
    if (newIds.length > 0) selection.setSelectedIds(new Set(newIds));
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

      // docs/spec/list-common.md §3.9: ソート中は useListKeyboard 側で Ctrl+V が無効化される
      clipboard.consume();
      const moved = clipItems;
      const pos0 = insertIdx ?? editor.items.length;
      const removedBefore = editor.items.slice(0, pos0).filter((s) => cutIds.has(s.id)).length;
      const remaining = editor.items.filter((s) => !cutIds.has(s.id));
      const pos = Math.min(remaining.length, pos0 - removedBefore);
      editor.setItems(() => {
        const next = [...remaining];
        next.splice(pos, 0, ...moved);
        return renumber(next);
      });
      selection.setSelectedIds(new Set(moved.map((s) => s.id)));
    } else {
      const newIds: string[] = [];
      for (const s of clipItems) {
        const id = await duplicateScreen(s);
        if (id) newIds.push(id);
      }
      clipboard.consume();
      await editor.reload();
      selection.setSelectedIds(new Set(newIds));
    }
  };

  const sortActive = sort.sortKeys.length > 0;

  const columnLabels = useMemo<Record<string, string>>(() => ({
    name: "画面名",
    type: "種別",
    path: "URL",
    hasDesign: "デザイン",
    updatedAt: "更新日時",
  }), []);

  // RFC #1284 / #1297 I-5 N-1: ScreenEditModal の existingScreenIds に渡す既存 id 配列を memoize
  const existingScreenIds = useMemo(() => editor.items.map((s) => s.id), [editor.items]);

  const handleAddNew = () => {
    setScreenModal({ open: true });
  };

  // クイックオープン (Ctrl+K) の「新しく作る」から来たときは、追加ダイアログを開く
  useQuickCreate("screen", handleAddNew);

  // docs/spec/list-common.md §3.11: 右クリックメニュー項目を構築
  const buildMenuItems = (target: ScreenNode | null): ContextMenuItem[] => {
    const hasSelection = selection.selectedIds.size > 0 || target !== null;
    const pasteBlocked = sortActive || !clipboard.hasContent;
    const pasteReason = sortActive ? "ソート中は無効 (ソート解除で利用可能)" : "クリップボードが空";
    const sortReason = "ソート中は無効 (ソート解除で利用可能)";

    // 空領域の右クリック: 「新規作成」のみの絞り込みメニュー
    if (target === null && selection.selectedIds.size === 0) {
      return [
        {
          key: "new", label: "新規作成", icon: "bi-plus-lg",
          disabled: sortActive, disabledReason: sortReason,
          onClick: handleAddNew,
        },
      ];
    }

    const items = target && !selection.isSelected(target.id)
      ? [target]
      : selection.selectedItems;

    return [
      {
        key: "new", label: "新規作成", icon: "bi-plus-lg", shortcut: "",
        disabled: sortActive, disabledReason: sortReason,
        onClick: handleAddNew,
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
          const allIds: string[] = editor.items.map((s) => s.id as string);
          const insertIndex = ids.length > 0
            ? Math.max(...ids.map((id) => allIds.indexOf(id))) + 1
            : null;
          handlePaste(insertIndex).catch((err) => reportFailure(err, "画面一覧の貼り付け"));
        },
      },
      { key: "sep2", separator: true },
      {
        key: "duplicate", label: "複製", icon: "bi-copy", shortcut: "Ctrl+D",
        disabled: !hasSelection || sortActive,
        disabledReason: sortActive ? sortReason : undefined,
        onClick: () => { if (items.length > 0) handleDuplicate(items).catch((err) => reportFailure(err, "画面一覧の複製")); },
      },
      {
        // #1330: ScreenListView 起点 Screen rename (単一選択のみ有効)
        key: "rename-id",
        label: "ID 変更…",
        icon: "bi-pencil-square",
        disabled: items.length !== 1 || sortActive,
        disabledReason: items.length !== 1
          ? "ID 変更は 1 件選択時のみ"
          : sortActive ? sortReason : undefined,
        onClick: () => {
          if (items.length === 1) setRenameTarget({ id: items[0].id, name: items[0].name });
        },
      },
      {
        key: "references", label: "参照元を見る", icon: "bi-diagram-3",
        disabled: items.length !== 1,
        disabledReason: items.length !== 1 ? "1 件選択時のみ有効" : undefined,
        onClick: () => {
          if (items.length === 1) references.show("screen", String(items[0].id), String(items[0].name ?? ""));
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

  const handleContextMenu = (e: React.MouseEvent, target: ScreenNode | null) => {
    setContextMenu({ x: e.clientX, y: e.clientY, items: buildMenuItems(target) });
  };

  const handleContextMenuKey = (first: ScreenNode | null, rect: DOMRect | null) => {
    // 右クリックと同様、対象行が未選択なら単独選択に切り替える (Windows エクスプローラ流)
    if (first && !selection.isSelected(first.id)) {
      selection.setSelectedIds(new Set([first.id]));
    }
    const x = rect ? rect.left : 100;
    const y = rect ? rect.bottom : 100;
    setContextMenu({ x, y, items: buildMenuItems(first) });
  };

  const handleRowDelete = (s: ScreenNode) => {
    handleDelete([s]);
  };

  useListKeyboard({
    markOpenHint: true,
    items: sort.sorted,
    getId: (s) => s.id,
    selection,
    clipboard,
    sort,
    layout: viewMode === "card" ? "grid" : "list",
    onActivate: handleActivate,
    onDelete: handleDelete,
    onDuplicate: (items) => { handleDuplicate(items).catch((err) => reportFailure(err, "画面一覧の複製")); },
    onMoveUp: (items) => moveBlock(items, "up"),
    onMoveDown: (items) => moveBlock(items, "down"),
    onPaste: (idx) => { handlePaste(idx).catch((err) => reportFailure(err, "画面一覧の貼り付け")); },
    onContextMenuKey: handleContextMenuKey,
  });

  const handleScreenSave = async (data: ScreenFormData) => {
    const project = await loadProject();
    if (screenModal.editId) {
      const s = project.screens.find((sc) => sc.id === screenModal.editId);
      if (s) {
        s.name = data.name;
        s.kind = data.type as ScreenKind;
        s.path = data.path;
        s.description = data.description;
        // pageLayoutId 更新 (purpose='page' のみ意味を持つ, pl-4, #1025)
        s.pageLayoutId = (data.pageLayoutId || undefined) as (PageLayoutId | undefined);
        s.updatedAt = new Date().toISOString() as Timestamp;
        await saveProject(project);
      }
    } else {
      // 先に画面の実体を「作るときだけの保存」で作る (同じ ID がサーバにあれば断られる)。同じ仮の ID が先に作られていたら、次の番号で作り直す (#1763)
      // 新しい画面は空の業務部品レイアウト (見出しだけ) を持つ
      const { id } = await createWithTemporaryId({
        id: data.id ?? "", kind: "screen", renumber: data.idSystemTemporary === true,
        existingIds: async () => (await loadProject()).screens.map((sc) => sc.id as string),
        create: async (sid) => {
          const base = await buildDefaultScreen(sid);
          await saveScreenEntity({
            ...base, name: data.name, kind: data.type as ScreenKind, path: data.path,
            layout: { version: 1, nodes: [{ id: "pageTitle", type: "heading", props: { text: data.name, level: 1 } }] } as typeof base.layout,
          }, { createOnly: true });
        },
      });
      // 一覧 (harmony.json) に載せる。サーバが、一覧に無い実体をすでに読み足していれば、それを直す (2 つ載せない)
      const latest = await loadProject();
      const listed = latest.screens.find((sc) => sc.id === id);
      if (listed) {
        Object.assign(listed, { name: data.name, kind: data.type as ScreenKind, path: data.path, description: data.description });
        await saveProject(latest);
      } else {
        const screen = await addScreen(latest, data.name, data.type as ScreenKind, { path: data.path, id });
        screen.description = data.description;
        await saveProject(latest);
      }
      setScreenModal({ open: false });
      // 作ったら、画面デザインを編集中で開く (#1763。画面デザイナが合図を読んで編集を始める)
      try { sessionStorage.setItem(`harmony-auto-edit:screen-layout:${id}`, "1"); } catch { /* 使えなくても開くだけ */ }
      navigate(wsPath(`/screen/design/${id}`));
      return;
    }
    setScreenModal({ open: false });
    await editor.reload();
  };

  const handleSave = () => {
    // 削除する設計を、ほかの設計が参照していれば、保存の前に確認する
    confirmDeletionImpact("screen", "画面", editor.deletedIds)
      .then((ok) => {
        if (!ok) return;
        selection.clearSelection();
        return editor.save();
      })
      .catch((err) => reportFailure(err, "画面一覧の保存"));
  };

  const handleReset = () => {
    if (!confirm("未保存の変更を破棄してサーバの状態に戻しますか？")) return;
    editor.reset().catch((err) => reportFailure(err, "画面一覧のリセット"));
    selection.clearSelection();
  };

  const columns = useMemo<DataListColumn<ScreenNode>[]>(() => [
    {
      key: "name",
      header: "画面名",
      sortable: true,
      sortAccessor: (s) => s.name,
      render: (s) => (
        <span className="screen-table-name">
          <i className={`bi ${SCREEN_KIND_ICONS[s.kind] ?? "bi-circle"} screen-table-icon`} />
          {s.name}
          <UnreadableMark item={s} />
        </span>
      ),
    },
    {
      key: "validation",
      header: "検証",
      width: "80px",
      align: "center",
      render: (s) => {
        const validation = validationMap.get(s.id);
        if (!validation) return null;
        if (validation.errors > 0) return <ValidationBadge severity="error" count={validation.errors} />;
        if (validation.warnings > 0) return <ValidationBadge severity="warning" count={validation.warnings} />;
        return null;
      },
    },
    {
      key: "maturity",
      header: "成熟度",
      width: "72px",
      align: "center",
      render: (s) => <MaturityBadge maturity={s.maturity} />,
    },
    {
      key: "type",
      header: "種別",
      width: "120px",
      sortable: true,
      sortAccessor: (s) => SCREEN_KIND_LABELS[s.kind] ?? "",
      render: (s) => <span className="screen-type-badge">{SCREEN_KIND_LABELS[s.kind] ?? s.kind}</span>,
    },
    {
      key: "path",
      header: "URL",
      sortable: true,
      sortAccessor: (s) => s.path ?? "",
      render: (s) => s.path || <span className="screen-table-empty-cell">—</span>,
    },
    {
      key: "hasDesign",
      header: "デザイン",
      width: "130px",
      sortable: true,
      sortAccessor: (s) => (s.hasDesign ? 1 : 0),
      render: (s) => (
        <span className={`screen-design-badge${s.hasDesign ? "" : " empty"}`}>
          <i className={`bi ${s.hasDesign ? "bi-brush-fill" : "bi-brush"}`} />
          {s.hasDesign ? "デザイン済" : "未デザイン"}
        </span>
      ),
    },
    {
      key: "updatedAt",
      header: "更新日時",
      width: "160px",
      sortable: true,
      sortAccessor: (s) => s.updatedAt,
      render: (s) => <><span className="screen-table-date">{formatDate(s.updatedAt)}</span><LastEditor edit={lastEditors.get(`screen:${s.id}`)} /></>,
    },
    {
      key: "screenItems",
      header: "表で見る",
      width: "100px",
      align: "center",
      render: (s) => (
        <button
          type="button"
          className="btn btn-sm btn-outline-secondary"
          onClick={(e) => { e.stopPropagation(); navigate(wsPath(`/screen/items/${s.id}`)); }}
          title="画面項目を表で見る (項目定義)"
          aria-label={`${s.name} を表で見る (画面項目定義)`}
        >
          <i className="bi bi-ui-checks-grid" />
          {hasDraft("screen-item", s.id) && (
            <span className="list-item-draft-mark ms-1" title="未保存の下書きがあります">●</span>
          )}
        </button>
      ),
    },
  ], [hasDraft, navigate, wsPath, validationMap, lastEditors]);

  const renderCard = (s: ScreenNode) => {
    const validation = validationMap.get(s.id);
    const hasError = (validation?.errors ?? 0) > 0;
    const hasWarning = (validation?.warnings ?? 0) > 0;
    return (
    <div className={`screen-card-content${hasError ? " has-error" : hasWarning ? " has-warning" : ""}`}>
      <div className="screen-card-head">
        <i className={`bi ${SCREEN_KIND_ICONS[s.kind] ?? "bi-circle"} screen-card-icon`} />
        <span className="screen-card-name">{s.name}</span>
        <span className="screen-type-badge">{SCREEN_KIND_LABELS[s.kind] ?? s.kind}</span>
        <MaturityBadge maturity={s.maturity} />
        {validation && validation.errors > 0 && <ValidationBadge severity="error" count={validation.errors} />}
        {validation && validation.errors === 0 && validation.warnings > 0 && <ValidationBadge severity="warning" count={validation.warnings} />}
      </div>
      {s.path && <div className="screen-card-path">{s.path}</div>}
      <div className="screen-card-meta">
        <span className={`screen-design-badge${s.hasDesign ? "" : " empty"}`}>
          <i className={`bi ${s.hasDesign ? "bi-brush-fill" : "bi-brush"}`} />
          {s.hasDesign ? "デザイン済" : "未デザイン"}
        </span>
        <span className="screen-card-date">{formatDate(s.updatedAt)}</span>
      </div>
      <div className="screen-card-actions">
        <button
          type="button"
          className="btn btn-sm btn-outline-secondary"
          onClick={(e) => { e.stopPropagation(); navigate(wsPath(`/screen/items/${s.id}`)); }}
          title="画面項目を表で見る (項目定義)"
          aria-label="表で見る (項目定義)"
        >
          <i className="bi bi-ui-checks-grid me-1" />
          表で見る
          {hasDraft("screen-item", s.id) && (
            <span className="list-item-draft-mark ms-1" title="未保存の下書きがあります">●</span>
          )}
        </button>
      </div>
    </div>
    );
  };

  const deletedCount = editor.deletedIds.size;

  return (
    <div className="screen-list-page">
      <div className="screen-list-header">
        <h2 className="screen-list-title">
          <i className="bi bi-list-ul" /> {LIST_TITLES.screen}
          <span className="screen-list-count">
            {screens.length - deletedCount} 画面{deletedCount > 0 ? ` (削除予定 ${deletedCount})` : ""}
          </span>
        </h2>
        <div className="screen-list-header-tools">
          <div className="screen-list-search">
            <i className="bi bi-search" />
            <input
              type="text"
              placeholder="画面名・URL・種別で絞り込み..."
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
            className="flow-btn flow-btn-primary"
            onClick={handleAddNew}
            disabled={sortActive}
            title={sortActive ? "ソート中は無効 (ソート解除で利用可能)" : undefined}
          >
            <i className="bi bi-plus-lg" /> 画面を追加
          </button>
          <button
            className="flow-btn flow-btn-ghost danger"
            onClick={() => handleDelete(selection.selectedItems)}
            disabled={selection.selectedIds.size === 0}
            title="削除 (Delete)"
          >
            <i className="bi bi-trash" /> 削除{selection.selectedIds.size > 0 ? ` (${selection.selectedIds.size})` : ""}
          </button>
          <span className="screen-list-saveline-sep" />
          <button
            className="flow-btn flow-btn-ghost"
            data-testid="list-reset-btn"
            onClick={handleReset}
            disabled={!editor.isDirty || editor.isSaving}
            title="変更を破棄"
          >
            <i className="bi bi-arrow-counterclockwise" /> リセット
          </button>
          <button
            className="flow-btn flow-btn-primary"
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

      <ListViewBar listKey="screen-list" query={query} onQuery={setQuery} sort={sort} facets={[editing.facet]} />

      <div className="screen-list-body">
        <DataList ariaLabel="画面の一覧"
          prefsKey="screen-list"
          rowMark={(x) => rowMarks.get(String(x.id)) ?? null}
          recentSort
          bulk={{ favoriteKey: (x) => `screen:${x.id}` , marker: (x) => ({ entityType: "screen", entityId: x.id }) }}
          grouping={grouping}
          dragRef={(s) => `@screen.${s.id}`}
          items={sort.sorted}
          columns={columns}
          getId={(s) => s.id}
          getNo={(s) => s.no}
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
          isItemGhost={(id) => editor.isDeleted(id)}
          emptyMessage={
            <EmptyState suggest={{ names: screens.map((x) => x.name ?? ""), query: query, onPick: setQuery }} noun="画面" icon="bi-window" hint="画面の入力項目や配置を設計します。最初の 1 画面から始めましょう" filtered={!!query} onCreate={handleAddNew} createLabel="画面を追加" onClear={() => setQuery("")} />
          }
        />
      </div>

      <ScreenEditModal
        open={screenModal.open}
        initial={screenModal.initial}
        title={screenModal.editId ? "画面の編集" : "新しい画面"}
        isCreate={!screenModal.editId}
        submitLabel={screenModal.editId ? "保存" : "作成して開く"}
        autoTemporaryId
        pageLayouts={screenModal.editId ? pageLayouts : undefined}
        existingScreenIds={existingScreenIds}
        error={createError}
        onSave={(data) => {
          setCreateError(null);
          handleScreenSave(data).catch((err) => { if (err instanceof EntityIdTakenError) setCreateError(err.message); else reportFailure(err, "画面一覧の保存"); });
        }}
        onClose={() => { setScreenModal({ open: false }); setCreateError(null); }}
      />

      {references.dialog}

      {contextMenu && (
        <ListContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextMenu.items}
          onClose={() => setContextMenu(null)}
        />
      )}

      {/* #1330: ScreenListView 起点の Screen rename refactor dialog */}
      {renameTarget && (
        <RenameEntityDialog
          entityType="screen"
          currentId={renameTarget.id}
          currentName={renameTarget.name}
          existingIds={editor.items.map((s) => s.id as string)}
          fetchExistingIds={async () => {
            const project = await loadProject();
            return (project.screens ?? []).map((s) => s.id);
          }}
          onClose={() => setRenameTarget(null)}
          onSuccess={(newId, operationId, extra) => {
            const target = renameTarget;
            // Codex Round 1 Should-fix: toast key を newId に固定するため
            // setRenameUndoToast より先に setRenamedToastNewId を呼ぶ
            setRenamedToastNewId(newId);
            setRenameTarget(null);
            handleRenameSuccess({
              entityType: "screen",
              oldId: target.id,
              newId,
              label: target.name || newId,
              navigate,
              wsPath,
              wsId,
              // #1330: List 起点 → 新 design tab を開かず一覧画面に留まる
              skipOpenNewTab: true,
              originRoute: () => "/screen/list",
            });
            // 一覧の reflect は backend の screenChanged broadcast で reload される
            editor.reload().catch((err) => reportFailure(err, "画面一覧の読み込み"));
            setRenameUndoToast({
              operationId, oldId: target.id, newId,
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
            // undo: newId → oldId に戻す。toast key は oldId に切替える前に setRenamedToastNewId。
            setRenamedToastNewId(renameUndoToast.oldId);
            handleRenameSuccess({
              entityType: "screen",
              oldId: renameUndoToast.newId,
              newId: renameUndoToast.oldId,
              label: renameUndoToast.oldId,
              navigate,
              wsPath,
              wsId,
              skipOpenNewTab: true,
              originRoute: () => "/screen/list",
            });
            editor.reload().catch((err) => reportFailure(err, "画面一覧の読み込み"));
            setRenameUndoToast(null);
            setRenamedToastNewId("");
          }}
          onDismiss={() => { setRenameUndoToast(null); setRenamedToastNewId(""); }}
        />
      )}
    </div>
  );
}
