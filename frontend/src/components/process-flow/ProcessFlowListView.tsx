import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useNavigate } from "react-router-dom";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
// #1186 Phase 2-D: types/action → types/v3 + processFlowMetadata 移行
// #1233 Batch 5b: ProcessFlowMeta (v3 inner) → ProcessFlowEntry (harmony.json entity shape)
import type { ProcessFlowEntry, ProcessFlowType, ProcessFlow, LocalId } from "../../types/v3";
type ProcessFlowMeta = ProcessFlowEntry; // ファイル内 alias、差分最小化 (#1233 Batch 5b)
import { PROCESS_FLOW_TYPE_LABELS, PROCESS_FLOW_TYPE_ICONS } from "../../utils/processFlowMetadata";
import { maturityLabel } from "@harmony/shared";
import {
  loadProcessFlow,
  loadAllProcessFlows,
  saveProcessFlow,
  createProcessFlow,
  deleteProcessFlow,
} from "../../store/processFlowStore";
import { loadProject, saveProject } from "../../store/flowStore";
import { processFlowListLoader } from "../../store/listLoaders";
import { aggregateValidation } from "../../utils/aggregatedValidation";
import type { TableDefinition as ValidatorTableDef } from "../../schemas/sqlColumnValidator";
import type { ConventionsCatalog } from "../../schemas/conventionsValidator";
import type { GenericDefinitionNames } from "../../schemas/referentialIntegrity";
import type { ProjectCatalogs } from "../../schemas/projectCatalogs";
import { loadConventions } from "../../store/conventionsStore";
import { loadAllTables } from "../../store/tableStore";
import { listGenericDefinitions } from "../../store/genericDefinitionStore";
import { mcpBridge } from "../../mcp/mcpBridge";
import { makeTabId } from "../../store/tabStore";
import { TableSubToolbar } from "../table/TableSubToolbar";
import { DataList, type DataListColumn } from "../common/DataList";
import { FilterBar } from "../common/FilterBar";
import { useListGrouping } from "../../hooks/useListGrouping";
import { maturityGroupName, type ListGroupOption } from "../../utils/listGroup";
import { useEditingOnly } from "../../hooks/useEditingOnly";
import { useOpenedSortAccessor } from "../../hooks/useOpenedSortAccessor";
import { computeRowMarks } from "../../utils/rowMarks";
import { ListViewBar, type ListFacet } from "../common/ListViewBar";
import { SortBar } from "../common/SortBar";
import { ListContextMenu, type ContextMenuItem } from "../common/ListContextMenu";
import { ViewModeToggle, type ViewMode } from "../common/ViewModeToggle";
import { EntityIdInput, type EntityIdValidationState } from "../common/EntityIdInput";
import { ValidationBadge } from "../common/ValidationBadge";
import { MaturityBadge } from "./MaturityBadge";
import { useListSelection } from "../../hooks/useListSelection";
import { useListClipboard } from "../../hooks/useListClipboard";
import { useListKeyboard } from "../../hooks/useListKeyboard";
import { useListFilter } from "../../hooks/useListFilter";
import { useListSort } from "../../hooks/useListSort";
import { useListEditor } from "../../hooks/useListEditor";
import { usePersistentState } from "../../hooks/usePersistentState";
import { generateUUID } from "../../utils/uuid";
// #1332 Codex 10 巡目 M1: duplicate 経路の Action/Step id 採番を LocalId に統一
import { nextLocalId } from "../../utils/localIdGenerator";
import { renumber } from "../../utils/listOrder";
import { makeDuplicatedEntityId } from "../../utils/entityIdSuggestion";
import { useDraftRegistry } from "../../hooks/useDraftRegistry";
import { EditSessionBadge } from "../editing/EditSessionBadge";
import { DraftHistoryModal } from "../editing/DraftHistoryModal";
import "../../styles/processFlow.css";
import "../../styles/editMode.css";
import { confirmDeletionImpact } from "../../utils/confirmDeletion";
import { useQuickCreate } from "../../hooks/useQuickCreate";
import { useReferencesDialog } from "../common/useReferencesDialog";
import { reportFailure } from "../../utils/failureToast";
import { createWithTemporaryId, EntityIdTakenError } from "../common/createWithTemporaryId";
import { EmptyState } from "../common/EmptyState";
import { presetEditLevel } from "../../hooks/useEditLevel";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import { LIST_TITLES } from "../common/listTitles";
import { UnreadableMark } from "../common/UnreadableMark";

const ALL_TYPES: ProcessFlowType[] = ["screen", "batch", "scheduled", "system", "common", "other"];
const STORAGE_KEY = "list-view-mode:process-flow-list";
const TAB_ID = makeTabId("process-flow-list", "main");

interface ValidationSummary {
  errors: number;
  warnings: number;
}

interface MarkerSummary {
  todo: number;
  question: number;
  attention: number;
  chat: number;
  total: number;
}

const MARKER_BADGE_META: Array<{ kind: "todo" | "question" | "attention" | "chat"; icon: string; label: string }> = [
  { kind: "todo", icon: "bi-robot", label: "AI 依頼" },
  { kind: "question", icon: "bi-question-circle-fill", label: "質問" },
  { kind: "attention", icon: "bi-exclamation-triangle-fill", label: "注意" },
  { kind: "chat", icon: "bi-chat-dots-fill", label: "メモ" },
];

export function ProcessFlowListView() {
  const navigate = useNavigate();
  const { wsPath } = useWorkspacePath();
  const { hasDraft } = useDraftRegistry();
  const [filterType, setFilterType] = useState<ProcessFlowType | "all">("all");
  const [filterErrorsOnly, setFilterErrorsOnly] = useState(false);
  const [filterMarkersOnly, setFilterMarkersOnly] = useState(false);
  const [filterMaturity, setFilterMaturity] = useState<"all" | "draft" | "provisional" | "committed">("all");
  const [validationMap, setValidationMap] = useState<Map<string, ValidationSummary>>(new Map());
  const [markerMap, setMarkerMap] = useState<Map<string, MarkerSummary>>(new Map());
  const [showAdd, setShowAdd] = useState(false);
  // クイックオープン (Ctrl+K) の「新しく作る」から来たときは、追加ダイアログを開く
  useQuickCreate("process-flow", () => setShowAdd(true));
  const [addName, setAddName] = useState("");
  const [addType, setAddType] = useState<ProcessFlowType>("screen");
  const [addScreenId, setAddScreenId] = useState("");
  const [addDescription, setAddDescription] = useState("");
  // RFC #1284 / #1297 I-5: kebab-case ProcessFlow id + AI 提案ボタン + uniqueness 警告
  const [addId, setAddId] = useState("");
  const [addIdValidation, setAddIdValidation] = useState<EntityIdValidationState>({ isFormatValid: false, isUnique: true, isInvalid: true });
  // 新規作成の窓: フォーカスを中に閉じ込め、Esc で閉じる (「キャンセル」と同じ。#1762)
  const addDialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(addDialogRef, showAdd, () => { setShowAdd(false); setAddId(""); });
  const [screens, setScreens] = useState<{ id: string; name: string }[]>([]);
  const [tableDefs, setTableDefs] = useState<ValidatorTableDef[]>([]);
  const [conventions, setConventions] = useState<ConventionsCatalog | null>(null);
  // #1090: Generic Definition Catalog の name set (componentRef / exceptionTypeRef 検証用)
  const [genericDefNames, setGenericDefNames] = useState<GenericDefinitionNames>({});
  const [projectCatalogs, setProjectCatalogs] = useState<ProjectCatalogs | null>(null);
  const [viewMode, setViewMode] = usePersistentState<ViewMode>(STORAGE_KEY, "card");
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; items: ContextMenuItem[] } | null>(null);
  const references = useReferencesDialog();
  // #893: draft history modal
  const [historyModal, setHistoryModal] = useState<{ resourceId: string } | null>(null);

  // 読み込みは store/listLoaders.ts の関数をそのまま使う (harmony.json を 1 回だけ読む。#1698)
  const loadGroups = useMemo(() => processFlowListLoader(setScreens), []);

  const commitGroups = useCallback(async ({ itemsInOrder, deletedIds }: { itemsInOrder: ProcessFlowMeta[]; deletedIds: string[] }) => {
    for (const id of deletedIds) {
      await deleteProcessFlow(id);
    }
    const project = await loadProject();
    if (project.processFlows) {
      const deletedSet = new Set(deletedIds);
      const orderMap = new Map(itemsInOrder.map((g, i) => [g.id, i]));
      project.processFlows = project.processFlows
        .filter((g) => !deletedSet.has(g.id))
        .sort((a, b) => (orderMap.get(a.id) ?? 0) - (orderMap.get(b.id) ?? 0));
      await saveProject(project);
    }
  }, []);

  const editor = useListEditor<ProcessFlowMeta>({
    getId: (g) => g.id,
    load: loadGroups,
    commit: commitGroups,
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

  // SQL 列検査 / 規約参照のためにテーブル定義・規約カタログをロード (#261 UI 統合)
  useEffect(() => {
    let cancelled = false;
    // テーブルは 1 回の問い合わせでまとめて読む (1 件ずつ尋ねない)
    loadAllTables().then((tables) => {
      const defs = tables.map((full) => ({
        // sqlColumnValidator は物理名で SQL 列を検証するため v3 では physicalName を渡す。
        id: full.id,
        name: full.physicalName,
        columns: (full.columns ?? []).map((c) => ({ name: c.physicalName })),
      } as ValidatorTableDef));
      if (!cancelled) setTableDefs(defs);
    }).catch((err) => reportFailure(err, "処理フロー一覧の読み込み"));
    // 規約カタログは wsBridge / localStorage 経由で取得 (#317)
    loadConventions()
      .then((c) => { if (!cancelled) setConventions(c as ConventionsCatalog | null); })
      .catch(() => setConventions(null));
    // #1090: Generic Definition Catalog の name set を取得 (componentRef / exceptionTypeRef 検証用)
    Promise.all([
      listGenericDefinitions("component-definition").catch(() => []),
      listGenericDefinitions("exception-type").catch(() => []),
    ]).then(([components, exceptions]) => {
      if (cancelled) return;
      setGenericDefNames({
        "component-definition": new Set(components.map((c) => c.name)),
        "exception-type": new Set(exceptions.map((e) => e.name)),
      });
    });
    mcpBridge.request("loadProjectCatalogs")
      .then((c) => { if (!cancelled) setProjectCatalogs(c as ProjectCatalogs | null); })
      .catch(() => setProjectCatalogs(null));
    return () => { cancelled = true; };
  }, []);

  const groups = editor.items;

  // バックグラウンドでバリデーション実行
  useEffect(() => {
    if (groups.length === 0) return;
    let cancelled = false;
    (async () => {
      // 全処理フローを 1 回の問い合わせでまとめて読み、1 件ずつ検査する (件数だけ往復しない)
      const all = await loadAllProcessFlows().catch(() => new Map<string, ProcessFlow>());
      let n = 0;
      for (const meta of groups) {
        if (cancelled) break;
        const group = all.get(meta.id) ?? await loadProcessFlow(meta.id);
        if (!group || cancelled) continue;
        if (++n % 10 === 0) await new Promise((r) => setTimeout(r, 0)); // 画面の描画に間を空ける
        const errs = aggregateValidation(group, {
          tables: tableDefs,
          conventions,
          genericDefinitionNames: genericDefNames,
          projectCatalogs,
        });
        setValidationMap((prev) => {
          const next = new Map(prev);
          next.set(meta.id, {
            errors: errs.filter((e) => e.severity === "error").length,
            warnings: errs.filter((e) => e.severity === "warning").length,
          });
          return next;
        });
        const openMarkers = (group.authoring?.markers ?? []).filter((m) => !m.resolvedAt);
        const summary: MarkerSummary = {
          todo: openMarkers.filter((m) => m.kind === "todo").length,
          question: openMarkers.filter((m) => m.kind === "question").length,
          attention: openMarkers.filter((m) => m.kind === "attention").length,
          chat: openMarkers.filter((m) => m.kind === "chat").length,
          total: openMarkers.length,
        };
        setMarkerMap((prev) => {
          const next = new Map(prev);
          next.set(meta.id, summary);
          return next;
        });
      }
    })();
    return () => { cancelled = true; };
  }, [groups, tableDefs, conventions, genericDefNames, projectCatalogs]);

  const getErrorPriority = useCallback((id: string): number => {
    const v = validationMap.get(id);
    if (!v) return 0;
    if (v.errors > 0) return 2;
    if (v.warnings > 0) return 1;
    return 0;
  }, [validationMap]);

  /** 絞り込みのチップと、保存した絞り込みに渡す (種別・要確認・マーカー・成熟度。検索語は無い) */
  const listFacets: ListFacet[] = [
    { key: "type", label: "種別", value: filterType === "all" ? "" : filterType, text: PROCESS_FLOW_TYPE_LABELS[filterType as ProcessFlowType] ?? String(filterType), set: (v) => setFilterType((v || "all") as ProcessFlowType | "all") },
    { key: "errors", label: "要確認", value: filterErrorsOnly ? "1" : "", text: "あり", set: (v) => setFilterErrorsOnly(v === "1") },
    { key: "markers", label: "マーカー", value: filterMarkersOnly ? "1" : "", text: "あり", set: (v) => setFilterMarkersOnly(v === "1") },
    { key: "maturity", label: "成熟度", value: filterMaturity === "all" ? "" : filterMaturity, text: filterMaturity, set: (v) => setFilterMaturity((v || "all") as typeof filterMaturity) },
  ];

  const rowMarks = useMemo(() => computeRowMarks(groups, (x) => String(x.id), (x) => x.name), [groups]);
  const isEditing = useCallback((x: ProcessFlowMeta) => hasDraft("process-flow", String(x.id)), [hasDraft]);
  const editing = useEditingOnly(groups, isEditing);
  const filter = useListFilter(editing.items);

  useEffect(() => {
    const hasTypeFilter = filterType !== "all";
    const hasMaturityFilter = filterMaturity !== "all";
    if (!hasTypeFilter && !filterErrorsOnly && !filterMarkersOnly && !hasMaturityFilter) {
      filter.applyFilter(null);
      return;
    }
    filter.applyFilter((g) => {
      if (hasTypeFilter && g.flowType !== filterType) return false;
      if (filterErrorsOnly && getErrorPriority(g.id) === 0) return false;
      if (filterMarkersOnly && (markerMap.get(g.id)?.total ?? 0) === 0) return false;
      if (hasMaturityFilter) {
        const m = g.maturity ?? "draft";
        if (m !== filterMaturity) return false;
      }
      return true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filterType, filterErrorsOnly, filterMarkersOnly, filterMaturity, validationMap, markerMap]);

  const sortAccessor = useCallback((g: ProcessFlowMeta, key: string): string | number => {
    switch (key) {
      case "name": return g.name;
      case "type": return PROCESS_FLOW_TYPE_LABELS[g.flowType as ProcessFlowType] ?? g.flowType ?? "";
      case "actionCount": return g.actionCount ?? 0;
      case "screenId": return g.screenId ? 1 : 0;
      case "errorPriority": return getErrorPriority(g.id);
      case "maturity": {
        // draft < provisional < committed で昇順ソート (未指定は draft 扱い)
        const order: Record<string, number> = { draft: 0, provisional: 1, committed: 2 };
        return order[g.maturity ?? "draft"] ?? 0;
      }
      case "notesCount": return g.notesCount ?? 0;
      case "markerCount": return markerMap.get(g.id)?.total ?? 0;
      default: return "";
    }
  }, [getErrorPriority, markerMap]);

    const groupOptions = useMemo<ListGroupOption<ProcessFlowMeta>[]>(() => [
    { id: "type", label: "種別", keyOf: (g) => PROCESS_FLOW_TYPE_LABELS[g.flowType as ProcessFlowType] ?? g.flowType ?? "" },
    { id: "maturity", label: "成熟度", keyOf: (g) => maturityGroupName(g.maturity) },
  ], []);
  const grouping = useListGrouping(groupOptions, "process-flow-list");
  const sortAccessorOpened = useOpenedSortAccessor(sortAccessor, "process-flow", (x: ProcessFlowMeta) => String(x.id));
  const sort = useListSort(filter.filtered, sortAccessorOpened, grouping.active?.keyOf ?? null);
  const selection = useListSelection(sort.sorted, (g) => g.id);
  const clipboard = useListClipboard<ProcessFlowMeta>((g) => g.id);

  const handleActivate = useCallback((g: ProcessFlowMeta) => {
    if (editor.isDeleted(g.id)) return;
    navigate(wsPath(`/process-flow/edit/${g.id}`));
  }, [navigate, editor, wsPath]);

  const handleDelete = (items: ProcessFlowMeta[]) => {
    editor.markDeleted(items.map((g) => g.id));
  };

  const handleReorder = (fromIdx: number, toIdx: number) => {
    // docs/spec/list-common.md §3.9: ソート中は DataList 側で D&D が無効化される
    const visible = sort.sorted;
    const fromId = visible[fromIdx]?.id;
    const toId = visible[toIdx]?.id;
    if (!fromId || !toId) return;
    const realFrom = editor.items.findIndex((g) => g.id === fromId);
    const realTo = editor.items.findIndex((g) => g.id === toId);
    if (realFrom < 0 || realTo < 0) return;
    editor.reorder(realFrom, realTo);
  };

  const moveBlock = (items: ProcessFlowMeta[], direction: "up" | "down") => {
    // docs/spec/list-common.md §3.9: ソート中は useListKeyboard 側で Alt+↑↓ が無効化される
    const ids = new Set(items.map((g) => g.id));
    const idxs = editor.items
      .map((g, i) => (ids.has(g.id) ? i : -1))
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

  const duplicateGroup = async (
    src: ProcessFlowMeta,
    existingIds: Set<string>,
  ): Promise<string | null> => {
    const full = await loadProcessFlow(src.id);
    if (!full) return null;
    // v3 ProcessFlow では id は meta.id にネスト、name も meta.name。
    // 旧仕様 (top-level id/name) のまま spread すると元 id のまま file 上書きされる bug 発生。
    // RFC #1284 (I-7) / #1299 Round 3 G-1:
    //   id は kebab-case (`-copy[-N]`)、uuid は不変識別子なので新規 entity として新 UUID 生成。
    //   makeDuplicatedEntityId で 64 字 schema 制約 + uniqueness 担保 (Date.now() 連続複製 race 回避)。
    const newId = makeDuplicatedEntityId(String(full.meta.id), existingIds);
    existingIds.add(newId);
    const newUuid = generateUUID();
    const nowTs = new Date().toISOString();
    const dup: ProcessFlow = {
      ...full,
      meta: {
        ...full.meta,
        id: newId as ProcessFlow["meta"]["id"],
        uuid: newUuid as ProcessFlow["meta"]["uuid"],
        name: full.meta.name + " (コピー)",
        createdAt: nowTs as ProcessFlow["meta"]["createdAt"],
        updatedAt: nowTs as ProcessFlow["meta"]["updatedAt"],
      },
      // #1332 Codex 10 巡目 M1: duplicate 時の Action.id / Step.id は schema 規範 (LocalId) で採番。
      // 同 doc 内 (= 新 dup 内) の連番衝突を回避するため existingIds を共有更新する。
      actions: (() => {
        const dupIds = new Set<string>();
        return full.actions.map((a) => {
          const aid = nextLocalId(dupIds, "act", 3);
          dupIds.add(aid);
          return {
            ...a,
            id: aid as LocalId,
            steps: a.steps.map((s) => {
              const sid = nextLocalId(dupIds, "step", 2);
              dupIds.add(sid);
              return { ...s, id: sid as LocalId };
            }),
          };
        });
      })(),
    };
    await saveProcessFlow(dup);
    return newId;
  };

  const handleDuplicate = async (items: ProcessFlowMeta[]) => {
    // RFC #1284 (I-7) / #1299 Round 3 G-1: 既存 id 集合を確保し、複製 callsite で suffix collision 回避。
    const idSet = new Set<string>(editor.items.map((g) => String(g.id)));
    const newIds: string[] = [];
    for (const g of items) {
      const id = await duplicateGroup(g, idSet);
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
      const cutIds = new Set(clipItems.map((c) => c.id as string));
      const selIds = selection.selectedIds;
      const sameSet = selIds.size === cutIds.size && [...selIds].every((id) => cutIds.has(id));
      if (sameSet) return;

      // docs/spec/list-common.md §3.9: ソート中は useListKeyboard 側で Ctrl+V が無効化される
      clipboard.consume();
      const moved = clipItems;
      const pos0 = insertIdx ?? editor.items.length;
      const removedBefore = editor.items.slice(0, pos0).filter((g) => cutIds.has(g.id)).length;
      const remaining = editor.items.filter((g) => !cutIds.has(g.id));
      const pos = Math.min(remaining.length, pos0 - removedBefore);
      editor.setItems(() => {
        const next = [...remaining];
        next.splice(pos, 0, ...moved);
        return renumber(next);
      });
      selection.setSelectedIds(new Set(moved.map((g) => g.id)));
    } else {
      // RFC #1284 (I-7) / #1299 Round 3 G-1: 既存 id 集合を確保し、複製 callsite で suffix collision 回避。
      const idSet = new Set<string>(editor.items.map((g) => String(g.id)));
      const newIds: string[] = [];
      for (const g of clipItems) {
        const id = await duplicateGroup(g, idSet);
        if (id) newIds.push(id);
      }
      clipboard.consume();
      await editor.reload();
      selection.setSelectedIds(new Set(newIds));
    }
  };

  const sortActive = sort.sortKeys.length > 0;

  const columnLabels = useMemo<Record<string, string>>(() => ({
    name: "名前",
    type: "種別",
    actionCount: "アクション",
    screenId: "画面紐付け",
    errorPriority: "検証",
    markerCount: "マーカー",
  }), []);

  // RFC #1284 / #1297 I-5 N-1: EntityIdInput に渡す既存 id 配列を memoize
  const existingIds = useMemo(() => editor.items.map((p) => p.id), [editor.items]);

  const handleAdd = async () => {
    const name = addName.trim();
    const id = addId.trim();
    if (!name || addIdValidation.isInvalid) return;
    // 作るときだけの保存で作る。同じ仮の ID が先に作られていたら、次の番号で作り直す (#1763)
    const { result: group } = await createWithTemporaryId({
      id, kind: "processFlow", renumber: addIdValidation.isSystemTemporary === true,
      existingIds: async () => ((await loadProject()).processFlows ?? []).map((f) => f.id as string),
      create: (fid) => createProcessFlow(
        name,
        addType,
        addType === "screen" && addScreenId ? addScreenId : undefined,
        addDescription.trim() || undefined,
        { id: fid, createOnly: true },
      ),
    });
    setShowAdd(false);
    setAddName("");
    setAddType("screen");
    setAddScreenId("");
    setAddDescription("");
    setAddId("");
    // 作った直後は、SQL・結果変数などの実装の欄を隠した「詳細」から始める (テーブル・遷移先などは選べる。深さは、編集画面の切り替えで変えられる)
    presetEditLevel(group.meta.id, "detail");
    // 作成した処理フローは、編集を始めた状態で開く
    try { sessionStorage.setItem(`harmony-auto-edit:process-flow:${group.meta.id}`, "1"); } catch { /* 使えなくても開くだけ */ }
    navigate(wsPath(`/process-flow/edit/${group.meta.id}`));
  };
  // 作れなかった理由 (打った ID がほかの人に先に使われた など)。窓の中に出し、打った内容は残す (#1763)
  // どの ID で作れなかったか (ID を変えた・開き直して別の ID になったら、出さない)
  const [addError, setAddError] = useState<{ id: string; message: string } | null>(null);
  const submitAdd = () => {
    setAddError(null);
    handleAdd().catch((err) => { if (err instanceof EntityIdTakenError) setAddError({ id: err.id, message: err.message }); else reportFailure(err, "処理フロー一覧の作成"); });
  };

  // docs/spec/list-common.md §3.11: 右クリックメニュー項目を構築
  const buildMenuItems = (target: ProcessFlowMeta | null): ContextMenuItem[] => {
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
          const allIds = editor.items.map((g) => g.id as string);
          const insertIndex = ids.length > 0
            ? Math.max(...ids.map((id) => allIds.indexOf(id))) + 1
            : null;
          handlePaste(insertIndex).catch((err) => reportFailure(err, "処理フロー一覧の貼り付け"));
        },
      },
      { key: "sep2", separator: true },
      {
        key: "duplicate", label: "複製", icon: "bi-copy", shortcut: "Ctrl+D",
        disabled: !hasSelection || sortActive,
        disabledReason: sortActive ? sortReason : undefined,
        onClick: () => { if (items.length > 0) handleDuplicate(items).catch((err) => reportFailure(err, "処理フロー一覧の複製")); },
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
          if (items.length === 1) navigate(wsPath(`/process-flow/edit/${encodeURIComponent(items[0].id)}`));
        },
      },
      {
        key: "draft-sessions", label: "編集セッションの一覧", icon: "bi-layers",
        disabled: items.length !== 1,
        disabledReason: items.length !== 1 ? "1 件選択時のみ有効" : undefined,
        onClick: () => {
          if (items.length === 1) navigate(wsPath(`/process-flow/edit/${encodeURIComponent(items[0].id)}`));
        },
      },
      {
        key: "references", label: "参照元を見る", icon: "bi-diagram-3",
        disabled: items.length !== 1,
        disabledReason: items.length !== 1 ? "1 件選択時のみ有効" : undefined,
        onClick: () => {
          if (items.length === 1) references.show("processFlow", String(items[0].id), String(items[0].name ?? ""));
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

  const handleContextMenu = (e: React.MouseEvent, target: ProcessFlowMeta | null) => {
    setContextMenu({ x: e.clientX, y: e.clientY, items: buildMenuItems(target) });
  };

  const handleContextMenuKey = (first: ProcessFlowMeta | null, rect: DOMRect | null) => {
    if (first && !selection.isSelected(first.id)) {
      selection.setSelectedIds(new Set([first.id]));
    }
    const x = rect ? rect.left : 100;
    const y = rect ? rect.bottom : 100;
    setContextMenu({ x, y, items: buildMenuItems(first) });
  };

  const handleRowDelete = (g: ProcessFlowMeta) => {
    handleDelete([g]);
  };

  useListKeyboard({
    markOpenHint: true,
    items: sort.sorted,
    getId: (g) => g.id,
    selection,
    clipboard,
    sort,
    layout: viewMode === "card" ? "grid" : "list",
    onActivate: handleActivate,
    onDelete: handleDelete,
    onDuplicate: (items) => { handleDuplicate(items).catch((err) => reportFailure(err, "処理フロー一覧の複製")); },
    onMoveUp: (items) => moveBlock(items, "up"),
    onMoveDown: (items) => moveBlock(items, "down"),
    onPaste: (idx) => { handlePaste(idx).catch((err) => reportFailure(err, "処理フロー一覧の貼り付け")); },
    onContextMenuKey: handleContextMenuKey,
  });

  const handleSave = () => {
    // 削除する設計を、ほかの設計が参照していれば、保存の前に確認する
    confirmDeletionImpact("processFlow", "処理フロー", editor.deletedIds)
      .then((ok) => {
        if (!ok) return;
        selection.clearSelection();
        return editor.save();
      })
      .catch((err) => reportFailure(err, "処理フロー一覧の保存"));
  };

  const handleReset = () => {
    if (!confirm("未保存の変更を破棄してサーバの状態に戻しますか？")) return;
    editor.reset().catch((err) => reportFailure(err, "処理フロー一覧のリセット"));
    selection.clearSelection();
  };

  const renderMarkerBadges = useCallback((g: ProcessFlowMeta) => {
    const m = markerMap.get(g.id);
    if (!m || m.total === 0) return null;
    const tooltip = MARKER_BADGE_META
      .filter((b) => m[b.kind] > 0)
      .map((b) => `${b.label}: ${m[b.kind]}`)
      .join(" / ");
    return (
      <span className="process-flow-marker-badges" title={`AI 依頼マーカー ${m.total} 件 (${tooltip})`}>
        {MARKER_BADGE_META.map((b) => {
          const count = m[b.kind];
          if (count === 0) return null;
          return (
            <span key={b.kind} className={`process-flow-marker-badge kind-${b.kind}`}>
              <i className={`bi ${b.icon}`} />
              {count}
            </span>
          );
        })}
      </span>
    );
  }, [markerMap]);

  const columns = useMemo<DataListColumn<ProcessFlowMeta>[]>(() => [
    {
      key: "draft",
      header: "",
      width: "32px",
      align: "center",
      render: (g) => hasDraft("process-flow", g.id)
        ? <span className="list-item-draft-mark" title="未保存の下書きがあります">●</span>
        : null,
    },
    {
      key: "session",
      header: "",
      width: "48px",
      align: "center",
      render: (g) => <EditSessionBadge resourceType="process-flow" resourceId={g.id} />,
    },
    {
      key: "name",
      header: "名前",
      sortable: true,
      sortAccessor: (g) => g.name,
      render: (g) => <span className="process-flow-list-name">{g.name}<UnreadableMark item={g} /></span>,
    },
    {
      key: "type",
      header: "種別",
      width: "130px",
      sortable: true,
      sortAccessor: (g) => PROCESS_FLOW_TYPE_LABELS[g.flowType as ProcessFlowType] ?? g.flowType ?? "",
      render: (g) => (
        <span className={`process-flow-type-badge ${g.flowType}`}>
          <i className={`${PROCESS_FLOW_TYPE_ICONS[g.flowType as ProcessFlowType] ?? "bi-three-dots"} me-1`} />
          {PROCESS_FLOW_TYPE_LABELS[g.flowType as ProcessFlowType] ?? g.flowType}
        </span>
      ),
    },
    {
      key: "maturity",
      header: "成熟度",
      width: "80px",
      align: "center",
      sortable: true,
      sortAccessor: (g) => {
        const order: Record<string, number> = { draft: 0, provisional: 1, committed: 2 };
        return order[g.maturity ?? "draft"] ?? 0;
      },
      render: (g) => <MaturityBadge maturity={g.maturity} />,
    },
    {
      key: "actionCount",
      header: "アクション",
      width: "90px",
      align: "right",
      sortable: true,
      sortAccessor: (g) => g.actionCount ?? 0,
      render: (g) => <span>{g.actionCount}</span>,
    },
    {
      key: "notesCount",
      header: "付箋",
      width: "70px",
      align: "right",
      sortable: true,
      sortAccessor: (g) => g.notesCount ?? 0,
      render: (g) => (g.notesCount ?? 0) > 0 ? <span><i className="bi bi-sticky me-1" />{g.notesCount}</span> : null,
    },
    {
      key: "markerCount",
      header: "マーカー",
      width: "140px",
      align: "left",
      sortable: true,
      sortAccessor: (g) => markerMap.get(g.id)?.total ?? 0,
      render: (g) => renderMarkerBadges(g),
    },
    {
      key: "screenId",
      header: "画面紐付け",
      width: "110px",
      align: "center",
      sortable: true,
      sortAccessor: (g) => (g.screenId ? 1 : 0),
      render: (g) => g.screenId ? <i className="bi bi-display" title="画面紐付きあり" /> : null,
    },
    {
      key: "errorPriority",
      header: "検証",
      width: "100px",
      align: "center",
      sortable: true,
      sortAccessor: (g) => getErrorPriority(g.id),
      render: (g) => {
        const v = validationMap.get(g.id);
        if (!v) return null;
        if (v.errors > 0) return <ValidationBadge severity="error" count={v.errors} />;
        if (v.warnings > 0) return <ValidationBadge severity="warning" count={v.warnings} />;
        return <i className="bi bi-check-lg process-flow-validation-ok" title="問題なし" />;
      },
    },
  ], [validationMap, getErrorPriority, markerMap, hasDraft, renderMarkerBadges]);

  const renderCard = (g: ProcessFlowMeta) => {
    const v = validationMap.get(g.id);
    const hasError = (v?.errors ?? 0) > 0;
    const hasWarning = (v?.warnings ?? 0) > 0;
    return (
      <div className={`process-flow-card-content${hasError ? " has-error" : hasWarning ? " has-warning" : ""}`}>
        <div className="process-flow-card-head">
          <span className={`process-flow-type-badge ${g.flowType}`}>
            <i className={`${PROCESS_FLOW_TYPE_ICONS[g.flowType as ProcessFlowType] ?? "bi-three-dots"} me-1`} />
            {PROCESS_FLOW_TYPE_LABELS[g.flowType as ProcessFlowType] ?? g.flowType}
          </span>
          <MaturityBadge maturity={g.maturity} />
          <span className="process-flow-card-name">{g.name}</span>
          {hasDraft("process-flow", g.id) && (
            <span className="list-item-draft-mark" title="未保存の下書きがあります">●</span>
          )}
          <EditSessionBadge resourceType="process-flow" resourceId={g.id} />
          {v && (hasError || hasWarning) && (
            <span className="process-flow-validation-badges">
              <ValidationBadge severity="error" count={v.errors} />
              <ValidationBadge severity="warning" count={v.warnings} />
            </span>
          )}
        </div>
        <div className="process-flow-card-meta">
          <span><i className="bi bi-lightning me-1" />アクション: {g.actionCount}件</span>
          {g.screenId && <span><i className="bi bi-display me-1" />画面紐付き</span>}
          {(g.notesCount ?? 0) > 0 && (
            <span title={`付箋 ${g.notesCount} 件`}>
              <i className="bi bi-sticky me-1" />付箋: {g.notesCount}
            </span>
          )}
          {renderMarkerBadges(g)}
        </div>
      </div>
    );
  };

  const typeCounts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const g of groups) if (g.flowType != null) c[g.flowType] = (c[g.flowType] ?? 0) + 1;
    return c;
  }, [groups]);

  const deletedCount = editor.deletedIds.size;

  return (
    <div className="process-flow-page">
      <TableSubToolbar />

      <div className="process-flow-content">
        <div className="process-flow-list-header">
          <h5 aria-level={2}>
            <i className="bi bi-diagram-3 me-2" />{LIST_TITLES.processFlow}
            {deletedCount > 0 && <span className="process-flow-list-deleted-count"> (削除予定 {deletedCount})</span>}
          </h5>
          {(() => {
            const summary = { draft: 0, provisional: 0, committed: 0, notes: 0 };
            for (const g of groups) {
              const m = g.maturity ?? "draft";
              if (m === "draft") summary.draft++;
              else if (m === "provisional") summary.provisional++;
              else summary.committed++;
              summary.notes += g.notesCount ?? 0;
            }
            if (groups.length === 0) return null;
            return (
              <div className="d-flex align-items-center gap-2 ms-3" style={{ fontSize: "0.8rem" }}>
                <span className="text-muted">全体:</span>
                <span title="確定" style={{ color: "color-mix(in srgb, var(--hm-hue-green) 80%, var(--hm-fg))" }}>
                  <i className="bi bi-circle-fill" /> {summary.committed}
                </span>
                <span title="暫定" style={{ color: "color-mix(in srgb, var(--hm-hue-orange) 80%, var(--hm-fg))" }}>
                  <i className="bi bi-circle-fill" /> {summary.provisional}
                </span>
                <span title="下書き" style={{ color: "color-mix(in srgb, var(--hm-hue-orange) 80%, var(--hm-fg))" }}>
                  <i className="bi bi-circle-fill" /> {summary.draft}
                </span>
                {summary.notes > 0 && (
                  <span title={`付箋 ${summary.notes} 件`} className="text-muted">
                    <i className="bi bi-sticky" /> {summary.notes}
                  </span>
                )}
                {(() => {
                  const total = MARKER_BADGE_META.reduce((acc, b) => {
                    for (const m of markerMap.values()) acc += m[b.kind];
                    return acc;
                  }, 0);
                  if (total === 0) return null;
                  const tooltip = MARKER_BADGE_META.map((b) => {
                    let n = 0;
                    for (const m of markerMap.values()) n += m[b.kind];
                    return n > 0 ? `${b.label}: ${n}` : null;
                  }).filter(Boolean).join(" / ");
                  return (
                    <span title={`マーカー ${total} 件 (${tooltip})`} className="text-muted">
                      <i className="bi bi-robot" /> {total}
                    </span>
                  );
                })()}
              </div>
            );
          })()}
          <div className="process-flow-list-header-right">
            <ViewModeToggle mode={viewMode} onChange={setViewMode} storageKey={STORAGE_KEY} />
            <button
              className="btn btn-primary btn-sm"
              onClick={() => setShowAdd(true)}
              disabled={sortActive}
              title={sortActive ? "ソート中は無効 (ソート解除で利用可能)" : undefined}
            >
              <i className="bi bi-plus-lg me-1" />処理フローを追加
            </button>
            <button
              className="btn btn-outline-danger btn-sm"
              onClick={() => handleDelete(selection.selectedItems)}
              disabled={selection.selectedIds.size === 0}
              title="削除 (Delete)"
            >
              <i className="bi bi-trash" /> 削除{selection.selectedIds.size > 0 ? ` (${selection.selectedIds.size})` : ""}
            </button>
            <span className="process-flow-saveline-sep" />
            <button
              className="btn btn-outline-secondary btn-sm"
              data-testid="list-reset-btn"
              onClick={handleReset}
              disabled={!editor.isDirty || editor.isSaving}
              title="変更を破棄"
            >
              <i className="bi bi-arrow-counterclockwise" /> リセット
            </button>
            <button
              className="btn btn-primary btn-sm"
              data-testid="list-save-btn"
              onClick={handleSave}
              disabled={!editor.isDirty || editor.isSaving}
              title="変更を保存"
            >
              <i className="bi bi-save" /> {editor.isSaving ? "保存中..." : "保存"}
            </button>
          </div>
        </div>

        {/* フィルタバー */}
        <div className="process-flow-list-filters">
          <button
            className={`btn btn-sm ${filterType === "all" ? "btn-primary" : "btn-outline-secondary"}`}
            onClick={() => setFilterType("all")}
          >
            すべて ({groups.length})
          </button>
          {ALL_TYPES.map((t) => {
            const count = typeCounts[t] ?? 0;
            if (count === 0) return null;
            return (
              <button
                key={t}
                className={`btn btn-sm ${filterType === t ? "btn-primary" : "btn-outline-secondary"}`}
                onClick={() => setFilterType(t)}
              >
                {PROCESS_FLOW_TYPE_LABELS[t]} ({count})
              </button>
            );
          })}

          <div className="process-flow-list-filter-sep" />

          <label className="process-flow-list-check-label">
            <input
              type="checkbox"
              checked={filterErrorsOnly}
              onChange={(e) => setFilterErrorsOnly(e.target.checked)}
            />
            エラーありのみ
          </label>

          <label className="process-flow-list-check-label">
            <input
              type="checkbox"
              checked={filterMarkersOnly}
              onChange={(e) => setFilterMarkersOnly(e.target.checked)}
            />
            <i className="bi bi-robot" /> マーカーありのみ
          </label>

          <div className="process-flow-list-filter-sep" />

          <label className="process-flow-list-check-label" style={{ display: "flex", alignItems: "center", gap: 4 }}>
            成熟度:
            <select
              className="form-select form-select-sm"
              value={filterMaturity}
              onChange={(e) => setFilterMaturity(e.target.value as typeof filterMaturity)}
              style={{ width: "auto", fontSize: "0.85rem" }}
            >
              <option value="all">すべて</option>
              <option value="draft">🟡 {maturityLabel("draft")}</option>
              <option value="provisional">🟠 {maturityLabel("provisional")}</option>
              <option value="committed">🟢 {maturityLabel("committed")}</option>
            </select>
          </label>
        </div>

        <FilterBar
          isActive={filter.isActive}
          totalCount={filter.totalCount}
          visibleCount={filter.visibleCount}
          label={(() => {
            const parts: string[] = [];
            if (filterType !== "all") parts.push(`種別: ${PROCESS_FLOW_TYPE_LABELS[filterType]}`);
            if (filterErrorsOnly) parts.push("エラーあり");
            if (filterMarkersOnly) parts.push("マーカーあり");
            if (filterMaturity !== "all") parts.push(`成熟度: ${maturityLabel(filterMaturity)}`);
            return parts.length > 0 ? parts.join(" + ") : undefined;
          })()}
          onClear={() => { setFilterType("all"); setFilterErrorsOnly(false); setFilterMarkersOnly(false); setFilterMaturity("all"); }}
        />

        <SortBar sort={sort} columnLabels={columnLabels} />

        <ListViewBar listKey="process-flow-list" query="" onQuery={() => undefined} facets={listFacets} sort={sort} />

        <DataList ariaLabel="処理フローの一覧"
          prefsKey="process-flow-list"
          rowMark={(x) => rowMarks.get(String(x.id)) ?? null}
          recentSort
          bulk={{ favoriteKey: (x) => `process-flow:${x.id}` , marker: (x) => ({ entityType: "processFlow", entityId: x.id }) }}
          grouping={grouping}
          dragRef={(g) => `@flow.${g.id}`}
          items={sort.sorted}
          columns={columns}
          getId={(g) => g.id}
          getNo={(g) => g.no}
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
          className="process-flow-data-list"
          isItemGhost={(id) => editor.isDeleted(id)}
          emptyMessage={
            <EmptyState noun="処理フロー定義" icon="bi-lightning" hint="ボタンを押したときの処理を、入力チェック・DB アクセスなどの手順で書きます" filtered={groups.length > 0} onCreate={() => setShowAdd(true)} createLabel="処理フローを追加" />
          }
        />
      </div>

      {/* 新規作成モーダル */}
      {showAdd && (
        <div className="process-flow-modal-overlay" onClick={() => setShowAdd(false)}>
          <div ref={addDialogRef} className="process-flow-modal" role="dialog" aria-modal="true" aria-labelledby="process-flow-add-dialog-title" onClick={(e) => e.stopPropagation()}>
            <h6 id="process-flow-add-dialog-title">新しい処理フロー</h6>
            <div className="form-group">
              <label className="form-label">名前 *</label>
              <input
                className="form-control form-control-sm"
                value={addName}
                onChange={(e) => setAddName(e.target.value)}
                placeholder="例: ログイン画面、月次集計バッチ"
                autoFocus
              />
            </div>
            <div className="form-group">
              <label className="form-label">種別 *</label>
              <select
                className="form-select form-select-sm"
                value={addType}
                onChange={(e) => setAddType(e.target.value as ProcessFlowType)}
              >
                {ALL_TYPES.map((t) => (
                  <option key={t} value={t}>{PROCESS_FLOW_TYPE_LABELS[t]}</option>
                ))}
              </select>
            </div>
            {addType === "screen" && (
              <div className="form-group">
                <label className="form-label">紐付け画面</label>
                <select
                  className="form-select form-select-sm"
                  value={addScreenId}
                  onChange={(e) => setAddScreenId(e.target.value)}
                >
                  <option value="">（なし）</option>
                  {screens.map((s) => (
                    <option key={s.id} value={s.id}>{s.name}</option>
                  ))}
                </select>
                {!addScreenId && (
                  <div className="form-text" data-testid="add-flow-screen-hint">
                    画面を選ばずに作ると、「画面に紐付いていない」要確認が出ます。あとから処理フローの基本情報で選べます。
                  </div>
                )}
              </div>
            )}
            <div className="form-group">
              <label className="form-label">説明</label>
              <textarea
                className="form-control form-control-sm"
                rows={2}
                value={addDescription}
                onChange={(e) => setAddDescription(e.target.value)}
                placeholder="処理フローの概要"
              />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="process-flow-id-input">ID <small>(kebab-case)</small></label>
              <EntityIdInput
                value={addId}
                onChange={setAddId}
                name={addName}
                existingIds={existingIds}
                entityLabel="処理フロー"
                inputId="process-flow-id-input"
                onEnter={submitAdd}
                onValidationChange={setAddIdValidation}
                temporaryKind="processFlow"
              />
            </div>
            {addError && addError.id === addId.trim() && <div className="create-dialog-error" role="alert" data-testid="create-dialog-error">{addError.message}</div>}
            <div className="process-flow-modal-footer">
              <button className="btn btn-outline-secondary btn-sm" onClick={() => { setShowAdd(false); setAddId(""); }}>
                キャンセル
              </button>
              <button className="btn btn-primary btn-sm" onClick={submitAdd} disabled={!addName.trim() || addIdValidation.isInvalid}>
                作成して開く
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
          resourceType="process-flow"
          resourceId={historyModal.resourceId}
          isOpen={true}
          onClose={() => setHistoryModal(null)}
          onRestore={(editSessionId) => {
            setHistoryModal(null);
            navigate(wsPath(`/process-flow/edit/${encodeURIComponent(historyModal.resourceId)}?session=${encodeURIComponent(editSessionId)}`));
          }}
        />
      )}
    </div>
  );
}
