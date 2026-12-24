// Phase-3 (#1145): 94KB → 30KB 目標で以下を抽出:
//   - internal/PaletteButtons.tsx (ToolbarStepButton / StepInsertZone / EmptyFlowDropZone / CustomStepButton)
//   - internal/ActionHelpPopover.tsx
//   - internal/actionTriggerConstants.ts (trigger 定数 + ヘルパー)
//   - internal/AddActionModal.tsx
//   - internal/StepContextMenu.tsx
//   - internal/WarningsPanel.tsx
//   - internal/stepCardConstants.ts に ALL_STEP_TYPES を追加
// 残置: ProcessFlowEditor 本体 (state 統合 / D&D / edit-session 連携 / 主 JSX)。
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
// #1186 Phase 2-B: types/action → types/v3 + processFlowMetadata 移行
// ProcessFlow / Step は v3 strict 型、StepType は StepKind alias、ActionTrigger は v3 ActionTrigger
import type {
  ProcessFlow,
  ActionTrigger,
  Step,
  StepKind as StepType,
  Uuid,
  LocalId,
  Timestamp,
} from "../../types/v3";
import { STEP_TEMPLATES, STEP_TYPE_LABELS } from "../../utils/processFlowMetadata";
import {
  loadProcessFlow,
  saveProcessFlow,
  addAction,
  removeAction,
  addStep,
  removeStep,
  moveStep,
  addSubStep,
} from "../../store/processFlowStore";
import { applyProcessFlowMutation } from "./processFlowMutation";
import { clearJumpReferences, type StepWithSubSteps } from "../../utils/actionUtils";
import { hasBlockingErrors } from "../../utils/actionValidation";
import { aggregateValidation } from "../../utils/aggregatedValidation";
import { generateUUID } from "../../utils/uuid";
// #1332 Codex 10 巡目 M1: clone / paste 系の id 採番を LocalId に統一
import { nextLocalId, collectAllProcessFlowLocalIds } from "../../utils/localIdGenerator";
import { createDefaultStep } from "../../store/processFlowStore";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type CollisionDetection,
} from "@dnd-kit/core";
import { useResourceEditor } from "../../hooks/useResourceEditor";
import { useEditSession } from "../../hooks/useEditSession";
import { useSaveShortcut } from "../../hooks/useSaveShortcut";
import { useSessionUrlSync } from "../../hooks/useSessionUrlSync";
import { mcpBridge } from "../../mcp/mcpBridge";
import { sendDraftUpdate } from "../../utils/draftUpdate";
import { useSelectionKeyboard } from "../../hooks/useSelectionKeyboard";
import { TableSubToolbar } from "../table/TableSubToolbar";
import { DrawingOverlay } from "./DrawingOverlay";
import { type ScreenItemPickResult } from "./StructuredFieldsEditor";
import { ScreenItemPickerModal } from "./ScreenItemPickerModal";
import { applyProcessFlowDiffSelection, replaceProcessFlowContents } from "./AiDiffPreviewDialogUtils";
import { useEditLevel } from "../../hooks/useEditLevel";
import { useAiContextChips } from "../../hooks/useAiContextChips";
import { useCodexStatus } from "../../codex/useCodexStatus";
import { requestProcessFlowPartial, AiUnavailableError } from "../../codex/processFlowPartialRequest";
import { EditorHeader } from "../common/EditorHeader";
import { RenameEntityDialog } from "../common/RenameEntityDialog";
import { TemporaryIdNotice } from "../common/TemporaryIdNotice";
import { ReferencesButton } from "../common/ReferencesButton";
import { RenameEntityUndoToast } from "../common/RenameEntityUndoToast";
import { useRenameEntityUndoToast } from "../common/useRenameEntityUndoToast";
import { handleRenameSuccess } from "../../utils/handleRenameSuccess";
import { listProcessFlows } from "../../store/processFlowStore";
import { EditModeToolbar } from "../editing/EditModeToolbar";
import { setDirty as setTabDirty, makeTabId, getTabs } from "../../store/tabStore";
import "../../styles/editMode.css";
import "../../styles/processFlow.css";
// Phase-3 (#1145) で抽出した internal 部品群
import { AddActionModal } from "./internal/AddActionModal";
import { StepContextMenu } from "./internal/StepContextMenu";
import { WarningsPanel } from "./internal/WarningsPanel";
import { ALL_STEP_TYPES } from "./internal/stepCardConstants";
import { StepKindVisibilityContext, collectUsedStepKinds, type StepKindVisibility } from "./internal/stepKindVisibility";
import { isShownAllThisSession, markShownAllThisSession, useBasicOnly } from "../../store/featureLevelStore";
import { StepInsertMenu } from "./internal/StepInsertMenu";
import { usePageCommands } from "../../hooks/usePageCommands";
import { issueStepExpand } from "../../store/stepExpand";
import { collectVariables } from "../../utils/stepVariables";
import { findStepKind, type TransitionStats } from "../../utils/stepSuggestion";
import { loadStepTransitionStats } from "../../store/stepStatsStore";
import { focusStepHeader, useStepKeyboard } from "./internal/useStepKeyboard";
import { applyOutline, type OutlineLine } from "../../utils/processFlowOutline";
import { canIndentStep, canOutdentStep, indentStep, locateStep, outdentStep, wrapSteps } from "../../utils/stepTree";
import { ProcessFlowDialogs } from "./internal/ProcessFlowDialogs";
import { useProcessFlowCatalogs } from "./internal/useProcessFlowCatalogs";
import { useActionHelpPopover } from "./internal/useActionHelpPopover";
import { ActionPicker } from "./internal/ActionPicker";
import { FlowViewPicker } from "./internal/FlowViewPicker";
import { readFlowView, writeFlowView, type FlowView } from "./internal/flowViews";
import { EditSessionDropdown } from "../editing/EditSessionDropdown";
import { PalettePanel } from "./internal/PalettePanel";
import { InspectorPanel } from "./internal/InspectorPanel";
import { CanvasPane } from "./internal/CanvasPane";
import { EditorHeaderExtras } from "./internal/EditorHeaderExtras";
import { useWorkspaceReferences } from "../../hooks/useWorkspaceReferences";
import { reportFailure } from "../../utils/failureToast";
import { ClipboardHistoryMenu } from "../common/ClipboardHistoryMenu";
import { useListClipboard } from "../../hooks/useListClipboard";
import { SnippetMenu } from "../common/SnippetMenu";
import { showToast } from "../../utils/toast";
import { cloneStepsWithNewIds } from "../../utils/stepClone";
import { StepOutlinePanel } from "./internal/StepOutlinePanel";
import { useLeftoverDraft } from "../../hooks/useLeftoverDraft";
import { migrateProcessFlow } from "../../utils/actionMigration";
import { ResumeDraftBanner } from "../editing/ResumeDraftBanner";
import { markLiveEditing, releaseLiveEditing } from "../../utils/editSessionHints";
import { useJumpSelect } from "../../hooks/useJumpSelect";
import { selectFlowStepForJump } from "../../utils/issueJump";

export function ProcessFlowEditor() {
  const { processFlowId } = useParams<{ processFlowId: string }>();
  const navigate = useNavigate();
  const { wsPath, wsId } = useWorkspacePath();
  const [activeActionId, setActiveActionId] = useState<string | null>(null);
  const [showAddAction, setShowAddAction] = useState(false);
  // 画面項目ピッカー (#321) — Promise ベース: StructuredFieldsEditor に onPickScreenItem を渡す
  const [pickerOpen, setPickerOpen] = useState(false);
  const pickerResolveRef = useRef<((r: ScreenItemPickResult | null) => void) | null>(null);
  const [newActionName, setNewActionName] = useState("");
  const [newActionTrigger, setNewActionTrigger] = useState<ActionTrigger>("click");
  // カタログ群 (tables / screens / commonGroups / tableDefs / conventions /
  // extensions / genericDefNames / projectCatalogs) は Phase-3 で
  // useProcessFlowCatalogs フックに集約 (#1145)。
  const {
    tables,
    screens,
    commonGroups,
    tableDefs,
    conventions,
    extensions,
    genericDefNames,
    projectCatalogs,
    loadAll: loadAllCatalogs,
  } = useProcessFlowCatalogs();
  const [showTemplates, setShowTemplates] = useState(false);
  const [showWarningsPanel, setShowWarningsPanel] = useState(false);
  const [drawingMode, setDrawingMode] = useState(false);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; stepId: string } | null>(null);
  const [contextMenuSubTypePicker, setContextMenuSubTypePicker] = useState(false);
  const [isDraggingToolbarStep, setIsDraggingToolbarStep] = useState(false);
  const [stepFilter, setStepFilter] = useState("");
  // 「表示: ○○」(並べ方・流れ図・シーケンス図など #1765)。前と同じ所に覚える
  const [flowView, setFlowView] = useState<FlowView>(readFlowView);
  const changeFlowView = useCallback((v: FlowView) => { setFlowView(v); writeFlowView(v); }, []);
  // ActionHelpPopover の位置 / open-close debounce は useActionHelpPopover に集約 (#1145 Phase-3)。
  const {
    actionHelp,
    openActionHelp,
    scheduleCloseActionHelp,
    clearActionHelpCloseTimer,
  } = useActionHelpPopover();
  const [newStepIds, setNewStepIds] = useState<Set<string>>(new Set());

  // 選択・クリップボード state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  // 別の処理フローへも運べる共有のクリップボード (工程の種類ごと)
  const stepClipboard = useListClipboard<Step>((s) => s.id, { channel: "steps", sourceId: processFlowId ?? "" });
  const clipboard = stepClipboard.hasContent && stepClipboard.clipboard.mode
    ? { steps: stepClipboard.clipboard.items, mode: stepClipboard.clipboard.mode }
    : null;
  const lastSelectedIdRef = useRef<string | null>(null);

  const [showDiscardDialog, setShowDiscardDialog] = useState(false);
  const [showForceReleaseDialog, setShowForceReleaseDialog] = useState(false);
  const [showAiGenerateDialog, setShowAiGenerateDialog] = useState(false);
  const [showAiReviewDialog, setShowAiReviewDialog] = useState(false);
  // #1298 I-6 (RFC #1284): id rename refactor 用 state
  const [showRenameDialog, setShowRenameDialog] = useState(false);
  // Phase M Codex SF-1 (#1298 round 8): wsId scoped key
  const [renameUndoToast, setRenameUndoToast] = useRenameEntityUndoToast("processFlow", processFlowId, wsId);
  const [allProcessFlowIds, setAllProcessFlowIds] = useState<string[]>([]);
  useEffect(() => {
    (async () => {
      try {
        const list = await listProcessFlows();
        setAllProcessFlowIds(list.map((m) => m.id as unknown as string));
      } catch { /* backend 未接続時は空配列のまま */ }
    })();
  }, [processFlowId]);

  // #1076 AI 依頼 UX
  const { editLevel, setEditLevel } = useEditLevel(processFlowId);
  const aiChips = useAiContextChips();
  const { buildContextString } = aiChips;
  const { status: codexStatus } = useCodexStatus();
  const isCodexConnected = codexStatus.kind === "authenticated";
  const [aiRequestBusy, setAiRequestBusy] = useState(false);
  const [aiRequestError, setAiRequestError] = useState<string | null>(null);
  const [aiDiffProposed, setAiDiffProposed] = useState<ProcessFlow | null>(null);
  const [aiPromptSummary, setAiPromptSummary] = useState<string>("");
  const aiPanelRef = useRef<HTMLDivElement | null>(null);

  const handleNotFound = useCallback(() => navigate(wsPath("/process-flow/list"), { replace: true }), [navigate, wsPath]);

  const handleLoaded = useCallback((g: ProcessFlow) => {
    setActiveActionId((cur) => cur ?? (g.actions.length > 0 ? g.actions[0].id : null));
    // 規約 / extensions / table / screen / commonGroup 等のカタログを useProcessFlowCatalogs に委譲。
    loadAllCatalogs(g);
  }, [loadAllCatalogs]);

  const sessionId = mcpBridge.getSessionId();

  // URL ?session= 同期 (spec §11.2) — initialEditSessionId を useEditSession に渡すため先に呼ぶ
  const { syncSessionToUrl, initialEditSessionId: initialProcessFlowSessionId } = useSessionUrlSync({
    resourceType: "process-flow",
    resourceId: processFlowId ?? "",
  });

  // P2-2 fix (#907): URL ?session= から復元した initialEditSessionId を渡す (URL 招待 attach 復活)
  // #891 fix: useResourceEditor より前に呼び出し、viewerMode / viewerEditSessionId を渡せるようにする
  const { editSession, mode, loading: sessionLoading, actions: editActions, attach: editAttach, takeOver: editTakeOver, saveConflict, onSaveConflictOverwrite, onSaveConflictCancel } = useEditSession({
    resourceType: "process-flow",
    resourceId: processFlowId ?? "",
    sessionId,
    editSessionId: initialProcessFlowSessionId,
  });

  const {
    state: group,
    isDirty, isSaving, serverChanged,
    update: updateGroup,
    updateSilent: updateGroupSilent,
    commit: commitGroup,
    undo, redo, canUndo, canRedo, history, jumpTo,
    postSave: hookPostSave, beginSave, baseline,
    handleReset, dismissServerBanner,
  } = useResourceEditor<ProcessFlow>({
    tabType: "process-flow",
    mtimeKind: "processFlow",
    draftKind: "process-flow",
    id: processFlowId,
    load: loadProcessFlow,
    save: saveProcessFlow,
    broadcastName: "processFlowChanged",
    broadcastIdField: "processFlowId",
    onNotFound: handleNotFound,
    onLoaded: handleLoaded,
    // #891 fix: viewer mode で mid-edit broadcast を受信するため渡す
    // mode.kind の全バリアントを useResourceEditor の制限型にキャスト (非 viewer 値は内部で無視される)
    viewerMode: mode.kind as "viewer" | "editing" | "readonly" | undefined,
    viewerResourceType: "process-flow",
    viewerEditSessionId: editSession?.id,
    // I-7 Round 3 G-5 (#1299 Codex S-R2-1): rename-in-progress 判定の wsId scoping
    wsId,
  });

  const isReadonly = mode.kind !== "editing";

  // 「作成して編集」経由で sessionStorage に flag があれば、編集を始めた状態で開く。
  const autoEditFiredRef = useRef(false);
  useEffect(() => {
    if (autoEditFiredRef.current) return;
    if (!processFlowId) return;
    if (mode.kind !== "readonly") return;
    if (sessionLoading) return;
    const key = `harmony-auto-edit:process-flow:${processFlowId}`;
    if (sessionStorage.getItem(key) !== "1") return;
    autoEditFiredRef.current = true;
    sessionStorage.removeItem(key);
    void editActions.startEditing();
  }, [processFlowId, mode.kind, sessionLoading, editActions]);

  // #1258 workspace 参照情報 (componentRef / modelRef 補完用)
  const workspace = useWorkspaceReferences();
  // 要確認の「直す」: アクションを切り替え、工程を選ぶ (今の表示のまま。#1767)
  useJumpSelect(["step", "action"], processFlowId ? `/process-flow/edit/${processFlowId}` : undefined, (l) => selectFlowStepForJump(l, group, { action: setActiveActionId, steps: setSelectedIds }));

  // ProcessFlowEditor の live 状態を mcpBridge に公開 (#361 browser-first)
  const groupRef = useRef<ProcessFlow | null>(null);

  useEffect(() => {
    groupRef.current = group ?? null;
  }, [group]);

  useEffect(() => {
    if (!processFlowId) return;
    mcpBridge.setProcessFlowHandler(processFlowId, {
      get: () => groupRef.current,
      mutate: (type, params) => {
        updateGroup((g) => applyProcessFlowMutation(g, type, params as Record<string, unknown>));
      },
    });
    return () => mcpBridge.setProcessFlowHandler(processFlowId, null);
  }, [processFlowId, updateGroup]);

  const draftUpdateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scheduleDraftUpdate = useCallback(() => {
    if (draftUpdateTimer.current) clearTimeout(draftUpdateTimer.current);
    draftUpdateTimer.current = setTimeout(() => {
      if (!processFlowId || !groupRef.current) return;
      if (editSession?.id) {
        sendDraftUpdate(editSession.id, groupRef.current).catch((err) => reportFailure(err, "下書きの保存"));
      }
    }, 300);
  }, [processFlowId, editSession]);

  const updateGroupWithDraft = useCallback((fn: (g: ProcessFlow) => void) => {
    if (isReadonly) return;
    updateGroup(fn);
    scheduleDraftUpdate();
  }, [isReadonly, updateGroup, scheduleDraftUpdate]);

  const updateGroupSilentWithDraft = useCallback((fn: (g: ProcessFlow) => void) => {
    if (isReadonly) return;
    updateGroupSilent(fn);
    scheduleDraftUpdate();
  }, [isReadonly, updateGroupSilent, scheduleDraftUpdate]);

  const handleDiscard = useCallback(async () => {
    setShowDiscardDialog(false);
    await editActions.discard();
    await handleReset();
  }, [editActions, handleReset]);

  const handleForceRelease = useCallback(async () => {
    setShowForceReleaseDialog(false);
    await editActions.forceReleaseOther();
  }, [editActions]);

  // #1076 AI 依頼送信ハンドラ
  const handleAiSubmit = useCallback(async (prompt: string) => {
    if (!group || isReadonly) return;
    setAiRequestBusy(true);
    setAiRequestError(null);
    setAiPromptSummary(prompt.slice(0, 80));
    try {
      const contextString = buildContextString();
      const result = await requestProcessFlowPartial({
        current: group,
        contextString,
        prompt,
      });
      setAiDiffProposed(result.proposed);
    } catch (err) {
      if (err instanceof AiUnavailableError) {
        setAiRequestError("Codex が接続されていません。右上の Codex メニューからログインしてください。");
      } else {
        setAiRequestError(err instanceof Error ? err.message : String(err));
      }
    } finally {
      setAiRequestBusy(false);
    }
  }, [group, isReadonly, buildContextString]);

  // 保存時にバリデーションをチェック（blocking なエラーがあれば中断）
  const handleSave = useCallback(async () => {
    if (!group || isReadonly || hasBlockingErrors(aggregateValidation(group, {
      tables: tableDefs,
      conventions,
      extensions,
      genericDefinitionNames: genericDefNames,
      projectCatalogs,
    }))) return;
    // P1 fix (#908 round-5): debounce 中の draft を flush して即送信、その後 conflict check
    if (draftUpdateTimer.current) {
      clearTimeout(draftUpdateTimer.current);
      draftUpdateTimer.current = null;
    }
    // 保存する中身を覚える (応答までの間に打った変更を、保存済みと扱わない #1764)
    beginSave();
    if (groupRef.current && editSession?.id) {
      await sendDraftUpdate(editSession.id, groupRef.current);
    }
    // P1 fix (#908): conflict 時は hookPostSave をスキップして clean 化を防ぐ。
    const { conflicted, failed } = await editActions.save();
    if (conflicted || failed) return;
    await hookPostSave();
  }, [group, isReadonly, hookPostSave, tableDefs, conventions, extensions, genericDefNames, projectCatalogs, editActions, editSession, beginSave]);

  // D&D: PointerSensor に移動距離閾値を設定（クリックとドラッグを区別）
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
  );

  // D&D: ステップリストの境界外でのドロップをキャンセルするための ref
  const stepListRef = useRef<HTMLDivElement>(null);

  // ポインターがステップリスト内にあるときのみ衝突判定を行う
  const collisionDetection = useCallback<CollisionDetection>((args) => {
    const pointer = args.pointerCoordinates;
    if (pointer && stepListRef.current) {
      const { top, bottom } = stepListRef.current.getBoundingClientRect();
      if (pointer.y < top || pointer.y > bottom) return [];
    }
    return closestCenter(args);
  }, []);

  useSaveShortcut(() => {
    if (isDirty && !isSaving && !isReadonly) handleSave();
  });

  useEffect(() => {
    if (!processFlowId) return;
    const tabId = makeTabId("process-flow", processFlowId);
    setTabDirty(tabId, isDirty);
  }, [processFlowId, isDirty]);

  // 編集中のまま、アプリのタブを閉じずにほかのタブへ移ったときは、このセッションを「このページで編集中」として覚える (#1764 の条件)。
  // 右の欄などの、まだサーバにもブラウザの下書きにも届いていない変更が残りうるので、戻ったときの続きは中身で決めず、窓で聞く。
  // 編集を終えた (破棄・終える)・タブを閉じた・読み込み直した (メモリが消える) あとは、中身で比べてよい
  const unmountingRef = useRef(false);
  useEffect(() => { unmountingRef.current = false; return () => { unmountingRef.current = true; }; }, []);
  useEffect(() => {
    const sid = editSession?.id;
    if (mode.kind !== "editing" || !sid || !processFlowId) return;
    markLiveEditing(sid);
    return () => {
      const tabOpen = getTabs().some((t) => t.id === makeTabId("process-flow", processFlowId));
      if (!unmountingRef.current || !tabOpen) releaseLiveEditing(sid);
    };
  }, [mode.kind, editSession?.id, processFlowId]);

  // 前回の編集の続き (#1764): 中身 (サーバの下書き・このブラウザの下書き) が原本と同じなら、窓を出さずに片づける。
  // 違うときは、今までどおり窓で聞く (処理フローは今の確認を残す。サーバの番号でなく中身で比べるので、右の欄の変更が
  // サーバへ届いていなくても、このブラウザの下書きで違いが分かる)
  const resume = useLeftoverDraft({
    resourceType: "process-flow",
    resourceId: processFlowId,
    // 読み込みのときに足す既定値 (成熟度など) をそろえてから比べる (保存した中身と、読み込んだ原本の形が違うため)
    normalize: (d) => migrateProcessFlow(d),
    enabled: !!group && !sessionLoading && mode.kind === "readonly",
    draftKind: "process-flow",
    getOriginal: () => baseline,
    startEditing: editActions.startEditing,
    attach: editAttach,
    reset: handleReset,
  });

  const validationErrors = useMemo(
    () => group ? aggregateValidation(group, {
      tables: tableDefs,
      conventions,
      extensions,
      genericDefinitionNames: genericDefNames,
      projectCatalogs,
    }) : [],
    [group, tableDefs, conventions, extensions, genericDefNames, projectCatalogs],
  );

  // mcpBridge.onExtensionsChanged の watch は useProcessFlowCatalogs 内で管理 (Phase-3)。

  const customStepCards = Object.entries(extensions?.steps ?? {});
  // 「基本だけ」: ブロックを選ぶ所は、基本の 8 種と、この処理フローで使っている種類だけを出す (#1766)
  const basicOnly = useBasicOnly();
  // 「すべてのブロック」を押したか (このタブを開いているあいだ覚える。表示の設定は書き換えない)
  const [showAllBlocks, setShowAllBlocks] = useState(() => isShownAllThisSession("blocks"));
  const usedStepKinds = useMemo(() => collectUsedStepKinds(group?.actions ?? []), [group?.actions]);
  const stepKindVisibility = useMemo<StepKindVisibility>(() => ({
    basicOnly, showAll: showAllBlocks, used: usedStepKinds,
    onShowAll: () => { markShownAllThisSession("blocks"); setShowAllBlocks(true); },
  }), [basicOnly, showAllBlocks, usedStepKinds]);
  const normalizedStepFilter = stepFilter.trim().toLowerCase();
  const filteredStepTypes = normalizedStepFilter
    ? ALL_STEP_TYPES.filter((type) => {
      const label = STEP_TYPE_LABELS[type] ?? type;
      return type.toLowerCase().includes(normalizedStepFilter) || label.toLowerCase().includes(normalizedStepFilter);
    })
    : ALL_STEP_TYPES;

  const activeAction = group?.actions.find((a) => a.id === activeActionId) ?? null;
  const actionVariables = useMemo(
    () => (activeAction ? collectVariables(activeAction as unknown as Parameters<typeof collectVariables>[0], (group?.context?.ambientVariables ?? []).map((v) => String(v.name))) : []),
    [activeAction, group?.context?.ambientVariables],
  );
  const actionHelpTarget = actionHelp && group
    ? group.actions.find((act) => act.id === actionHelp.actionId) ?? null
    : null;
  const actionHelpTargetIndex = actionHelpTarget && group
    ? group.actions.findIndex((act) => act.id === actionHelpTarget.id)
    : -1;

  const handleAddAction = () => {
    const name = newActionName.trim();
    if (!name || !group) return;
    updateGroupWithDraft((g) => {
      const act = addAction(g, name, newActionTrigger);
      setActiveActionId(act.id);
    });
    setShowAddAction(false);
    setNewActionName("");
    setNewActionTrigger("click");
  };

  const handleDeleteAction = (actionId: string) => {
    // 取り消せる削除は、確認を出さずに実行する (UI 改善提案 第 5 弾 #87)
    updateGroupWithDraft((g) => {
      removeAction(g, actionId);
      if (activeActionId === actionId) {
        setActiveActionId(g.actions.length > 0 ? g.actions[0].id : null);
      }
    });
    showToast("アクションを削除しました (Ctrl+Z で戻せます)", "info");
  };

  /** アクションの名前を変える (見出しのアクションの一覧から #1765)。取り消せる */
  const handleRenameAction = (actionId: string, name: string) => {
    updateGroupWithDraft((g) => {
      const act = g.actions.find((a) => a.id === actionId);
      if (act) act.name = name;
    });
  };

  /** アクションの並びを 1 つ動かす (見出しのアクションの一覧から #1765)。取り消せる */
  const handleMoveAction = (actionId: string, delta: -1 | 1) => {
    updateGroupWithDraft((g) => {
      const i = g.actions.findIndex((a) => a.id === actionId);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= g.actions.length) return;
      const [act] = g.actions.splice(i, 1);
      g.actions.splice(j, 0, act);
    });
  };

  // ActionHelpPopover の位置 / open-close debounce は useActionHelpPopover に集約済 (Phase-3)。

  const handleAddStep = (kind: StepType, insertIndex?: number, focusNew = false) => {
    if (!activeAction) return;
    updateGroupWithDraft((g) => {
      const act = g.actions.find((a) => a.id === activeActionId);
      if (act) {
        const step = addStep(act, kind, insertIndex);
        setNewStepIds((prev) => new Set(prev).add(step.id));
        if (focusNew) pendingFocusStepRef.current = step.id;
      }
    });
  };

  // ── キーボード操作 (docs/spec/process-flow-keyboard.md) ──────────────────────
  /** 挿入メニュー。afterStepId = その工程の後ろへ (null なら末尾) */
  const [insertMenu, setInsertMenu] = useState<{ afterStepId: string | null } | null>(null);
  // コマンドパレット (Ctrl+K の「>」) に、この画面の操作を載せる
  usePageCommands(`process-flow:${processFlowId ?? ""}`, [
    ...(isReadonly ? [] : [{ id: "step-insert", label: "工程を挿入 (末尾に)", keywords: ["こうてい", "step", "insert", "ついか", "追加", "ステップ"], icon: "bi-plus-circle", hint: "Insert", run: () => setInsertMenu({ afterStepId: null }) }]),
    // 開閉は閲覧中でも使える (続編 第 8 弾 #145)
    { id: "steps-collapse", label: "工程をすべて畳む", keywords: ["こうてい", "たたむ", "collapse", "ステップ"], icon: "bi-chevron-bar-contract", run: () => issueStepExpand("collapse") },
    { id: "steps-expand", label: "工程をすべて開く", keywords: ["こうてい", "ひらく", "expand", "ステップ"], icon: "bi-chevron-bar-expand", run: () => issueStepExpand("expand") },
    { id: "steps-attention", label: "要確認の工程だけ開く", keywords: ["こうてい", "ようかくにん", "attention", "ステップ"], icon: "bi-exclamation-triangle", run: () => issueStepExpand("attention") },
  ]);
  // 挿入メニューで、「この後によく置かれる種類」を出すための統計 (開いたときに 1 回読む)
  const [stepStats, setStepStats] = useState<TransitionStats | undefined>(undefined);
  useEffect(() => {
    if (!insertMenu) return;
    let alive = true;
    loadStepTransitionStats().then((st) => { if (alive) setStepStats(st); }).catch(() => { /* 組み込みの目安だけで出す */ });
    return () => { alive = false; };
  }, [insertMenu]);
  /** 挿入した工程へ、描画のあとでフォーカスを移す */
  const pendingFocusStepRef = useRef<string | null>(null);

  const handleAddTemplate = (templateId: string) => {
    const tpl = STEP_TEMPLATES.find((t) => t.id === templateId);
    if (!tpl || !activeAction) return;
    updateGroupWithDraft((g) => {
      const act = g.actions.find((a) => a.id === activeActionId);
      if (!act) return;
      // #1332 Codex 10 巡目 M1: template の step.id は LocalId (`step-NN`) で採番。
      // template は固定 id を持たないため push 毎に group 全体から既存 id を取り直して衝突回避。
      for (const stepDef of (tpl.steps ?? [])) {
        const existingIds = collectAllProcessFlowLocalIds(g);
        const step = { ...stepDef, id: nextLocalId(existingIds, "step", 2) } as Step;
        act.steps.push(step);
      }
    });
    setShowTemplates(false);
  };

  const closeContextMenu = useCallback(() => {
    setContextMenu(null);
    setContextMenuSubTypePicker(false);
  }, []);

  const handleDeleteStep = useCallback((stepId: string) => {
    updateGroupWithDraft((g) => {
      const act = g.actions.find((a) => a.id === activeActionId);
      if (!act) return;
      clearJumpReferences(act.steps, stepId);
      removeStep(act, stepId);
    });
    closeContextMenu();
  }, [activeActionId, updateGroupWithDraft, closeContextMenu]);

  /** 前の工程の配下へ (キーボードの Tab と同じ。utils/stepTree.ts) */
  const handleIndentStep = (stepId: string) => {
    updateGroupWithDraft((g) => {
      const act = g.actions.find((a) => a.id === activeActionId);
      if (act) indentStep(act.steps, stepId);
    });
  };

  /** 選んだ工程 (右クリックした工程が選択に入っていなければ、その工程だけ) を、トランザクション・繰り返しで囲む (続編 第 8 弾 #147) */
  const handleWrapSteps = (clickedId: string, kind: "transactionScope" | "loop") => {
    const ids = selectedIds.has(clickedId) ? Array.from(selectedIds) : [clickedId];
    // 囲めるかは、複製した工程で先に確かめる (更新は、あとで状態の中で行われるため)
    const trial = wrapSteps(structuredClone(activeAction?.steps ?? []), ids, { id: "trial", kind } as unknown as Step);
    if (!trial.ok) { showToast(trial.reason, "info"); setContextMenu(null); return; }
    updateGroupWithDraft((g) => {
      const act = g.actions.find((a) => a.id === activeActionId);
      if (!act) return;
      wrapSteps(act.steps, ids, createDefaultStep(kind, collectAllProcessFlowLocalIds(g)));
    });
    showToast(`${ids.length} 工程を${kind === "loop" ? "繰り返し" : "トランザクション"}で囲みました (Ctrl+Z で戻せます)`, "info");
    setContextMenu(null);
  };

  /** 親の次の位置へ (キーボードの Shift+Tab と同じ。後ろの兄弟は配下へ引き継ぎ、実行順を変えない) */
  const handleOutdentSubStep = (_parentStepId: string, subStepId: string) => {
    updateGroupWithDraft((g) => {
      const act = g.actions.find((a) => a.id === activeActionId);
      if (act) outdentStep(act.steps, subStepId);
    });
  };

  const handleMoveStep = useCallback((fromIndex: number, toIndex: number) => {
    updateGroupWithDraft((g) => {
      const act = g.actions.find((a) => a.id === activeActionId);
      if (act) moveStep(act, fromIndex, toIndex);
    });
  }, [activeActionId, updateGroupWithDraft]);

  const handleDragStart = (event: { active: { data: { current?: Record<string, unknown> } } }) => {
    setIsDraggingToolbarStep(event.active.data.current?.kind === "toolbar-step");
  };

  const handleDragCancel = () => {
    setIsDraggingToolbarStep(false);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setIsDraggingToolbarStep(false);
    if (isReadonly) return;
    const { active, over } = event;
    if (!over || !activeAction) return;

    const dragKind = active.data.current?.kind;

    if (dragKind === "toolbar-step") {
      // #46: ツールバーからドロップ → 新規ステップを挿入
      const stepType = active.data.current?.stepType as StepType;
      let insertIndex = over.data.current?.insertIndex as number | undefined;
      if (insertIndex === undefined) {
        const overStepIndex = activeAction.steps.findIndex((s) => s.id === over.id);
        insertIndex = overStepIndex >= 0 ? overStepIndex : activeAction.steps.length;
      }
      handleAddStep(stepType, insertIndex);
    } else {
      // #47: ステップカードの並べ替え
      if (active.id === over.id) return;
      const fromIndex = activeAction.steps.findIndex((s) => s.id === active.id);
      const toIndex = activeAction.steps.findIndex((s) => s.id === over.id);
      if (fromIndex < 0 || toIndex < 0) return;
      handleMoveStep(fromIndex, toIndex);
    }
  };

  const handleStepChange = (stepId: string, changes: Partial<Step>) => {
    updateGroupSilentWithDraft((g) => {
      const act = g.actions.find((a) => a.id === activeActionId);
      if (!act) return;
      const step = act.steps.find((s) => s.id === stepId);
      if (step) Object.assign(step, changes);
    });
  };

  const handleAddSubStep = (parentStepId: string, kind: StepType) => {
    updateGroupWithDraft((g) => {
      const act = g.actions.find((a) => a.id === activeActionId);
      if (!act) return;
      const parent = act.steps.find((s) => s.id === parentStepId);
      if (parent) addSubStep(parent, kind, g);
    });
    closeContextMenu();
  };

  /** アウトライン (テキスト) の内容を、工程の並びへ反映する (docs/spec/process-flow-outline.md) */
  const handleApplyOutline = (lines: OutlineLine[]) => {
    updateGroupWithDraft((g) => {
      const act = g.actions.find((a) => a.id === activeActionId);
      if (!act) return;
      act.steps = applyOutline(act.steps, lines, collectAllProcessFlowLocalIds(g)).steps;
    });
  };

  const handleDuplicateStep = (stepId: string) => {
    updateGroupWithDraft((g) => {
      const act = g.actions.find((a) => a.id === activeActionId);
      if (!act) return;
      const idx = act.steps.findIndex((s) => s.id === stepId);
      if (idx < 0) return;
      const clone = JSON.parse(JSON.stringify(act.steps[idx])) as Step;
      // #1332 Codex 10 巡目 M1: clone 系の id 採番を LocalId (schema 規範) に統一。
      // group 全体から既存 id を取得し、衝突を回避しながら段階的に採番する。
      const existingIds = collectAllProcessFlowLocalIds(g);
      clone.id = nextLocalId(existingIds, "step", 2) as LocalId;
      existingIds.add(clone.id);
      const cloneWithSubs = clone as StepWithSubSteps;
      if (cloneWithSubs.subSteps) {
        cloneWithSubs.subSteps = cloneWithSubs.subSteps.map((s) => {
          const subId = nextLocalId(existingIds, "step", 2);
          existingIds.add(subId);
          return { ...s, id: subId as LocalId };
        });
      }
      act.steps.splice(idx + 1, 0, clone);
    });
    closeContextMenu();
  };

  // ── 選択操作 ──────────────────────────────────────────────────
  const handleStepClick = (stepId: string, e: React.MouseEvent) => {
    if (!activeAction) return;
    if (e.ctrlKey || e.metaKey) {
      // Ctrl+Click: トグル
      setSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(stepId)) next.delete(stepId);
        else next.add(stepId);
        return next;
      });
      lastSelectedIdRef.current = stepId;
    } else if (e.shiftKey && lastSelectedIdRef.current) {
      // Shift+Click: 範囲選択
      const steps = activeAction.steps;
      const lastIdx = steps.findIndex((s) => s.id === lastSelectedIdRef.current);
      const curIdx = steps.findIndex((s) => s.id === stepId);
      if (lastIdx >= 0 && curIdx >= 0) {
        const [from, to] = lastIdx < curIdx ? [lastIdx, curIdx] : [curIdx, lastIdx];
        const range = new Set<string>();
        for (let i = from; i <= to; i++) range.add(steps[i].id);
        setSelectedIds(range);
      }
    } else {
      // 通常クリック: 選択解除（展開/折りたたみはStepCard内で処理）
      setSelectedIds(new Set());
      lastSelectedIdRef.current = null;
    }
  };

  // ── クリップボード操作 ────────────────────────────────────────
  const handleCut = (ids = selectedIds) => {
    if (ids.size === 0 || !activeAction) return;
    const steps = activeAction.steps.filter((s) => ids.has(s.id));
    stepClipboard.cut(JSON.parse(JSON.stringify(steps)) as Step[]);
    updateGroupWithDraft((g) => {
      const act = g.actions.find((a) => a.id === activeActionId);
      if (!act) return;
      for (const id of ids) {
        clearJumpReferences(act.steps, id);
        removeStep(act, id);
      }
    });
    setSelectedIds(new Set());
    closeContextMenu();
  };

  const handleCopy = (ids = selectedIds) => {
    if (ids.size === 0 || !activeAction) return;
    const steps = activeAction.steps.filter((s) => ids.has(s.id));
    stepClipboard.copy(JSON.parse(JSON.stringify(steps)) as Step[]);
    closeContextMenu();
  };

  /** 工程を、新しい ID を付けて挿入する (貼り付け・スニペットの挿入の共通の処理)。挿入位置は、省略時は選択中の工程の直後 (なければ末尾) */
  const insertSteps = (srcSteps: readonly Step[], insertIndex?: number) => {
    if (!activeAction || srcSteps.length === 0) return;
    const targetIndex = insertIndex ?? (() => {
      // 選択中のステップがある場合: 最後の選択ステップの直後
      if (selectedIds.size > 0) {
        const lastIdx = Math.max(...activeAction.steps.map((s, i) => selectedIds.has(s.id) ? i : -1));
        return lastIdx >= 0 ? lastIdx + 1 : activeAction.steps.length;
      }
      return activeAction.steps.length;
    })();

    updateGroupWithDraft((g) => {
      const act = g.actions.find((a) => a.id === activeActionId);
      if (!act) return;
      // #1332 Codex 10 巡目 M1: paste 系の id 採番を LocalId (schema 規範) に統一。
      // 複数 step 同時 paste の衝突を避けるため existingIds を共有更新する。
      const existingIds = collectAllProcessFlowLocalIds(g);
      // 入れ子の中 (分岐・ループ・トランザクションなど、どの深さでも) の ID も新しくする
      const newSteps = cloneStepsWithNewIds(srcSteps, existingIds);
      act.steps.splice(targetIndex, 0, ...newSteps);
    });
    setSelectedIds(new Set());
    closeContextMenu();
  };

  const handlePaste = (insertIndex?: number) => {
    if (!clipboard || !activeAction) return;
    const foreign = stepClipboard.isForeign;
    insertSteps(clipboard.steps, insertIndex);
    // 切り取りは移動 (貼ったら空になる)。別の処理フローから切り取ったものは、元を消せないので、コピーに変わる
    stepClipboard.consume();
    if (foreign) showToast(`${clipboard.steps.length} 件の工程を貼り付けました (別の処理フローの工程です。変数・ジャンプ先の参照は、貼り付けた先で確かめてください)`, "info");
  };

  const getContextStepIndex = () => {
    if (!contextMenu || !activeAction) return -1;
    return activeAction.steps.findIndex((s) => s.id === contextMenu.stepId);
  };

  const handleContextInsert = (offset: 0 | 1) => {
    const idx = getContextStepIndex();
    if (idx < 0) return;
    handleAddStep("other", idx + offset);
    closeContextMenu();
  };

  const handleContextPaste = (offset: 0 | 1) => {
    const idx = getContextStepIndex();
    if (idx < 0) return;
    handlePaste(idx + offset);
  };

  const handleEscapeSelection = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const handleDeleteSelected = useCallback(() => {
    if (selectedIds.size === 0) return;
    for (const id of Array.from(selectedIds)) {
      handleDeleteStep(id);
    }
    setSelectedIds(new Set());
  }, [selectedIds, handleDeleteStep]);

  const handleMoveSelectedByKeyboard = useCallback((direction: -1 | 1) => {
    if (!activeAction || selectedIds.size !== 1) return;
    const id = Array.from(selectedIds)[0];
    const fromIndex = activeAction.steps.findIndex((s) => s.id === id);
    const toIndex = fromIndex + direction;
    if (fromIndex < 0 || toIndex < 0 || toIndex >= activeAction.steps.length) return;
    handleMoveStep(fromIndex, toIndex);
  }, [activeAction, selectedIds, handleMoveStep]);

  useSelectionKeyboard({
    onCut: handleCut,
    onCopy: handleCopy,
    onPaste: () => handlePaste(),
    onDelete: handleDeleteSelected,
    onMoveUp: () => handleMoveSelectedByKeyboard(-1),
    onMoveDown: () => handleMoveSelectedByKeyboard(1),
    onEscape: handleEscapeSelection,
    enabled: !isReadonly && (selectedIds.size > 0 || clipboard !== null),
  });

  // 工程の見出しを、キーボードだけで辿る・組み立てる (↑↓ / Enter / Insert / Tab ・ Shift+Tab ほか)
  useStepKeyboard({
    editing: !isReadonly,
    onInsert: (afterStepId) => setInsertMenu({ afterStepId }),
    // Tab: 直前の工程の配下へ (入れ子の中でも)。入った先が閉じていると見えないので、開いてからカーソルを戻す
    onIndent: (id) => {
      const steps = activeAction?.steps ?? [];
      if (!canIndentStep(steps, id)) return false;
      const loc = locateStep(steps, id);
      const parentId = loc ? loc.list[loc.index - 1]?.id : null;
      updateGroupWithDraft((g) => {
        const act = g.actions.find((a) => a.id === activeActionId);
        if (act) indentStep(act.steps, id);
      });
      setTimeout(() => {
        if (parentId) {
          const header = document.querySelector<HTMLElement>(`.step-card[data-step-id="${CSS.escape(String(parentId))}"] > .step-card-header`);
          if (header && header.getAttribute("data-expanded") !== "true") header.click();
        }
        setTimeout(() => focusStepHeader(id), 60);
      }, 60);
      return true;
    },
    // Shift+Tab: 親の次の位置へ
    onOutdent: (id) => {
      if (!canOutdentStep(activeAction?.steps ?? [], id)) return false;
      updateGroupWithDraft((g) => {
        const act = g.actions.find((a) => a.id === activeActionId);
        if (act) outdentStep(act.steps, id);
      });
      setTimeout(() => focusStepHeader(id), 60);
      return true;
    },
    onFocusStep: (id, topLevel, extending) => {
      if (!extending) lastSelectedIdRef.current = null; // ふつうに移ったら、範囲選択の起点は捨てる
      setSelectedIds(topLevel ? new Set([id]) : new Set());
    },
    // Shift+↑↓: 起点 (最初に選んだ工程) から、いま移った工程までを選ぶ (Shift+クリックの範囲選択と同じ)
    onExtendSelection: (fromId, toId) => {
      const steps = activeAction?.steps ?? [];
      const anchor = lastSelectedIdRef.current ?? fromId;
      const a = steps.findIndex((s) => s.id === anchor);
      const b = steps.findIndex((s) => s.id === toId);
      if (a < 0 || b < 0) return;
      lastSelectedIdRef.current = anchor;
      const [from, to] = a < b ? [a, b] : [b, a];
      setSelectedIds(new Set(steps.slice(from, to + 1).map((s) => s.id)));
    },
  });

  // 挿入した工程へフォーカス (最初の入力欄へ。なければ見出しへ)
  useEffect(() => {
    const id = pendingFocusStepRef.current;
    if (!id) return;
    // 依頼は、工程を足した描画で 1 回だけ試す。カードが無い (「流れ」表示・絞り込みで隠れている) ときは、依頼を捨てる。
    // 残しておくと、あとで別の工程に打ち込んだ時に、足した工程へフォーカスが飛んで、入力の場所を奪う (#1611 のレビュー)
    pendingFocusStepRef.current = null;
    const card = document.querySelector<HTMLElement>(`.step-card[data-step-id="${CSS.escape(id)}"]`);
    if (!card) return;
    const field = card.querySelector<HTMLElement>(":scope > .step-card-body textarea, :scope > .step-card-body input:not([type=checkbox]):not([type=radio]):not([disabled])");
    (field ?? card.querySelector<HTMLElement>(":scope > .step-card-header"))?.focus();
    setSelectedIds(new Set([id]));
    // 工程を足すと、設計 (group) と「新しく足した工程」(newStepIds) が変わる。その描画のあとで、足した工程のカードを探す
  }, [group, newStepIds, setSelectedIds]);

  /** 挿入メニューで種類を選んだ: 指定の工程 (入れ子の中なら、いちばん外の工程) の後ろに挿入。なければ末尾 */
  const handleInsertPick = (kind: StepType) => {
    const after = insertMenu?.afterStepId ?? null;
    setInsertMenu(null);
    const steps = activeAction?.steps ?? [];
    let index = steps.length;
    if (after) {
      let el: Element | null = document.querySelector(`.step-card[data-step-id="${CSS.escape(after)}"]`);
      for (let outer = el?.closest(".sub-steps")?.closest(".step-card-wrapper"); outer; outer = el?.closest(".sub-steps")?.closest(".step-card-wrapper")) {
        el = outer.querySelector(":scope > .step-card");
      }
      const topId = el?.getAttribute("data-step-id");
      const at = steps.findIndex((s) => s.id === topId);
      if (at >= 0) index = at + 1;
    }
    handleAddStep(kind, index, true);
  };

  // 画面項目ピッカーのコールバック (#321) — hooks は early return より前で定義
  const handlePickScreenItem = useCallback((): Promise<ScreenItemPickResult | null> => {
    return new Promise((resolve) => {
      pickerResolveRef.current = resolve;
      setPickerOpen(true);
    });
  }, []);

  if (!group || sessionLoading) return null;

  const lockedByOther = mode.kind === "locked-by-other" ? mode : null;

  const handleCommitStrokes = (shape: {
    type: "path";
    d: string;
    color?: string;
    strokeWidth?: number;
    anchorStepId?: string;
    anchorFieldPath?: string;
  }) => {
    const body = window.prompt(
      "描画マーカーへの指示を入力:\n(例: ここの SQL を affectedRowsCheck で補強して)",
    );
    if (!body || !body.trim()) return;
    updateGroupWithDraft((g) => {
      // anchor があれば Marker.anchor.stepId / anchor.fieldPath に反映:
      // /designer-work スラッシュコマンドは anchor.stepId / anchor.fieldPath を読むので、
      // AI 側は「どの step のどのフィールドへの指示か」を即座に把握できる。
      // ただし __meta-tab-* は ActionMetaTabBar の body 用擬似 ID (#309 フォローアップ) で
      // 実 step ID ではないため、anchor.stepId / anchor.fieldPath にはコピーしない
      // (anchor.shape は常に記録するので DrawingOverlay の位置追従は効く)。
      const isMetaTabAnchor = shape.anchorStepId?.startsWith("__meta-tab-") ?? false;
      g.authoring = { ...(g.authoring ?? {}), markers: [...(g.authoring?.markers ?? []), {
        id: generateUUID() as Uuid,
        kind: "todo" as const,
        body: body.trim(),
        anchor: {
          stepId: (isMetaTabAnchor ? undefined : shape.anchorStepId) as LocalId | undefined,
          fieldPath: isMetaTabAnchor ? undefined : shape.anchorFieldPath,
          shape: {
            kind: "path" as const,
            d: shape.d,
            color: shape.color,
            strokeWidth: shape.strokeWidth,
          },
        },
        author: "human" as const,
        createdAt: new Date().toISOString() as Timestamp,
      }] };
    });
    setDrawingMode(false);
  };

  const handleEraseMarker = (markerId: string) => {
    updateGroupWithDraft((g) => {
      g.authoring = { ...(g.authoring ?? {}), markers: (g.authoring?.markers ?? []).filter((m) => m.id !== markerId) };
    });
  };

  const handleExitDrawing = () => {
    setDrawingMode(false);
  };

  const handlePickerPick = (result: ScreenItemPickResult) => {
    pickerResolveRef.current?.(result);
    pickerResolveRef.current = null;
    setPickerOpen(false);
  };

  const handlePickerClose = () => {
    pickerResolveRef.current?.(null);
    pickerResolveRef.current = null;
    setPickerOpen(false);
  };

  return (
    <StepKindVisibilityContext.Provider value={stepKindVisibility}>
    <div className={`process-flow-page${isReadonly ? " readonly-mode" : ""}`} onClick={() => closeContextMenu()} style={{ position: "relative" }}>
      <TableSubToolbar />

      {resume.leftover?.heldOnly && <ResumeDraftBanner leftover={resume.leftover} onContinue={resume.onContinue} onDiscard={resume.onDiscard} />}
      <ProcessFlowDialogs
        group={group}
        mode={mode}
        lockedByOther={lockedByOther}
        showResumeDialog={!!resume.leftover && !resume.leftover.heldOnly}
        showDiscardDialog={showDiscardDialog}
        showForceReleaseDialog={showForceReleaseDialog}
        showAiGenerateDialog={showAiGenerateDialog}
        showAiReviewDialog={showAiReviewDialog}
        serverChanged={serverChanged}
        onForcedOutChoice={(choice) => editActions.handleForcedOut(choice as "continue" | "discard" | "adopt")}
        onAfterForceUnlockChoice={(choice) => editActions.handleAfterForceUnlock(choice as "continue" | "discard" | "adopt")}
        onResumeContinue={() => { void resume.onContinue(); }}
        onResumeDiscard={() => { void resume.onDiscard(); }}
        onCancelResume={resume.dismiss}
        onDiscardConfirm={handleDiscard}
        onDiscardCancel={() => setShowDiscardDialog(false)}
        onForceReleaseConfirm={handleForceRelease}
        onForceReleaseCancel={() => setShowForceReleaseDialog(false)}
        saveConflict={saveConflict}
        onSaveConflictOverwrite={async () => {
          try {
            await onSaveConflictOverwrite();
            await hookPostSave();
          } catch (e) {
            console.error("[ProcessFlowEditor] save overwrite failed:", e);
          }
        }}
        onSaveConflictCancel={onSaveConflictCancel}
        onServerReload={handleReset}
        onServerDismiss={dismissServerBanner}
        onCloseAiGenerate={() => setShowAiGenerateDialog(false)}
        onApplyAiGenerate={(next) => {
          updateGroupWithDraft((g) => {
            replaceProcessFlowContents(g, next);
          });
        }}
        onCloseAiReview={() => setShowAiReviewDialog(false)}
        aiDiffProposed={aiDiffProposed}
        aiPromptSummary={aiPromptSummary}
        onApplyAiDiff={(proposed) => {
          updateGroupWithDraft((g) => {
            replaceProcessFlowContents(g, proposed);
          });
          setAiDiffProposed(null);
        }}
        onApplyAiDiffSelected={(proposed, paths) => {
          updateGroupWithDraft((g) => {
            applyProcessFlowDiffSelection(g, proposed, paths);
          });
          setAiDiffProposed(null);
        }}
        onDiscardAiDiff={() => setAiDiffProposed(null)}
        onAddAiDiffMarker={(body) => {
          updateGroupWithDraft((g) => {
            const m = {
              id: generateUUID() as Uuid,
              kind: "chat" as const,
              body,
              author: "human" as const,
              createdAt: new Date().toISOString() as Timestamp,
            };
            g.authoring = {
              ...(g.authoring ?? {}),
              markers: [...(g.authoring?.markers ?? []), m],
            };
          });
          setAiDiffProposed(null);
        }}
      />


      <EditorHeader
        crumbOf="process-flow"
        title={group.meta?.name ?? ""}
        leftTools={
          <ActionPicker
            group={group}
            activeAction={activeAction}
            activeActionId={activeActionId}
            isReadonly={isReadonly}
            onSelectAction={setActiveActionId}
            onAddActionClick={() => setShowAddAction(true)}
            onDeleteAction={handleDeleteAction}
            onRenameAction={handleRenameAction}
            onMoveAction={handleMoveAction}
            onChangeActionMaturity={(actId, next) => {
              updateGroupSilent((g) => {
                const a = g.actions.find((a2) => a2.id === actId);
                if (a) a.maturity = next;
              });
            }}
            actionHelp={actionHelp}
            actionHelpTarget={actionHelpTarget}
            actionHelpTargetIndex={actionHelpTargetIndex}
            openActionHelp={openActionHelp}
            scheduleCloseActionHelp={scheduleCloseActionHelp}
            clearActionHelpCloseTimer={clearActionHelpCloseTimer}
          />
        }
        undoRedo={{ onUndo: undo, onRedo: redo, canUndo, canRedo, history, present: group, onJump: jumpTo }}
        extraRight={
          <>
            <EditorHeaderExtras
              showWarningsPanel={showWarningsPanel}
              validationErrors={validationErrors}
              onToggleWarnings={() => setShowWarningsPanel((v) => !v)}
            />
            <FlowViewPicker value={flowView} onChange={changeFlowView} disabled={!activeAction} />
            {processFlowId && <ReferencesButton entityType="processFlow" id={processFlowId} name={group.meta?.name ?? ""} />}
          </>
        }
        more={[
          ...(!isReadonly ? [{ key: "ai-generate", label: "AI 生成 (要件の文から処理フローを作る)…", icon: "bi-stars", onClick: () => setShowAiGenerateDialog(true) }] : []),
          { key: "ai-review", label: "AI レビュー (いまの処理フローを AI に見てもらう)…", icon: "bi-clipboard-check", onClick: () => setShowAiReviewDialog(true) },
          { key: "drawing", label: drawingMode ? "描画をやめる (赤線マーカー)" : "描画 (赤線マーカー: ドラッグで描き、離すとマーカーを起票)", icon: "bi-pencil", onClick: () => setDrawingMode((v) => !v) },
          { key: "sep-id", separator: true },
          {
            // #1298 I-6 (RFC #1284): id rename refactor
            key: "rename-id", testId: "rename-entity-open-btn-process-flow", label: "ID を変更 (参照している設計もまとめて書き換え)…", icon: "bi-tag",
            disabled: isReadonly || isDirty,
            disabledReason: isReadonly ? "編集モードに切り替えてから ID を変更できます" : "未保存の変更があります。保存または破棄してから ID を変更してください",
            onClick: () => setShowRenameDialog(true),
          },
        ]}
        editMode={
          <>
            <EditSessionDropdown
              resourceType="process-flow"
              resourceId={processFlowId ?? ""}
              currentMode={mode}
              currentSessionId={sessionId}
              onStartEditing={() => { void editActions.startEditing(); }}
              onViewerAttached={syncSessionToUrl}
              onAttachAsView={editAttach}
              onTakeOver={editTakeOver}
            />
            <EditModeToolbar
              inline
              mode={mode}
              onStartEditing={editActions.startEditing}
              onSave={handleSave}
              onDiscardClick={() => setShowDiscardDialog(true)}
              onForceReleaseClick={() => setShowForceReleaseDialog(true)}
              saving={isSaving}
              dirty={isDirty}
              ownerLabel={lockedByOther?.ownerSessionId}
            />
          </>
        }
        saveReset={isReadonly ? undefined : { isDirty, isSaving, onSave: handleSave, onReset: handleReset }}
      />

      {/* 仮の ID のままなら、直し方を出す (#1763) */}
      <TemporaryIdNotice id={processFlowId} onRename={() => setShowRenameDialog(true)}
        renameDisabledReason={isReadonly ? "編集モードに切り替えてから ID を変更できます" : isDirty ? "未保存の変更があります。保存または破棄してから ID を変更してください" : null} />

      {/* 警告詳細パネル (#261 UI 統合、Phase-3 で internal/WarningsPanel に抽出) */}
      {showWarningsPanel && (
        <WarningsPanel
          group={group}
          validationErrors={validationErrors}
          onClose={() => setShowWarningsPanel(false)}
          onUpdateProcessFlow={updateGroupWithDraft}
        />
      )}

      <div className="process-flow-workbench">
        <DndContext
          sensors={sensors}
          onDragStart={handleDragStart}
          onDragCancel={handleDragCancel}
          onDragEnd={handleDragEnd}
          collisionDetection={collisionDetection}
        >
          <div className="process-flow-workbench-grid">
            <PalettePanel
              stepFilter={stepFilter}
              onChangeStepFilter={setStepFilter}
              filteredStepTypes={filteredStepTypes}
              customStepCards={customStepCards}
              showTemplates={showTemplates}
              onToggleTemplates={() => setShowTemplates(!showTemplates)}
              onAddStep={handleAddStep}
              onAddTemplate={handleAddTemplate}
              isReadonly={isReadonly}
              outlineSlot={<StepOutlinePanel steps={activeAction?.steps ?? []} selectedIds={selectedIds} variables={actionVariables} />}
              snippetSlot={<>
                <ClipboardHistoryMenu clipboard={stepClipboard} noun="工程" disabled={isReadonly} describe={(st) => (st.description || st.id).slice(0, 24)} />
                <SnippetMenu kind="steps" popAlign="left" className="step-template-btn" selectionCount={selectedIds.size} readonly={isReadonly}
                  getSelection={() => (activeAction?.steps ?? []).filter((st) => selectedIds.has(st.id))}
                  onInsert={(sn) => { insertSteps(sn.items as unknown as Step[]); showToast(`スニペット「${sn.name}」を挿入しました (${sn.items.length} 工程)`, "info"); }} />
              </>}
            />

            <CanvasPane
              view={flowView}
              onChangeView={changeFlowView}
              group={group}
              activeAction={activeAction}
              tables={tables}
              screens={screens}
              commonGroups={commonGroups}
              conventions={conventions}
              workspace={workspace}
              isReadonly={isReadonly}
              isDraggingToolbarStep={isDraggingToolbarStep}
              clipboard={clipboard}
              newStepIds={newStepIds}
              selectedIds={selectedIds}
              validationErrors={validationErrors}
              editLevel={editLevel}
              stepListRef={stepListRef}
              aiChips={aiChips}
              aiPanelRef={aiPanelRef}
              handleAddStep={handleAddStep}
              handlePaste={handlePaste}
              handleStepChange={handleStepChange}
              commitGroup={commitGroup}
              handleMoveStep={handleMoveStep}
              handleDeleteStep={handleDeleteStep}
              handleDuplicateStep={handleDuplicateStep}
              handleAddSubStep={handleAddSubStep}
              handleIndentStep={handleIndentStep}
              onApplyOutline={handleApplyOutline}
              onAiRequest={(prompt) => { void handleAiSubmit(prompt); }}
              onUndo={undo}
              handleOutdentSubStep={handleOutdentSubStep}
              handleStepClick={handleStepClick}
              onNavigateCommon={(refId) => navigate(wsPath(`/process-flow/edit/${refId}`))}
              updateGroupWithDraft={updateGroupWithDraft}
              onContextMenu={(stepId, x, y) => setContextMenu({ x, y, stepId })}
              setSelectedIds={setSelectedIds}
              lastSelectedIdRef={lastSelectedIdRef}
            />
            {/* CanvasPane (#1145 Phase-3 で抽出): ステップリスト + D&D 挿入ゾーン */}

            <InspectorPanel
              editLevel={editLevel}
              onChangeEditLevel={setEditLevel}
              group={group}
              activeAction={activeAction}
              activeActionId={activeActionId}
              isReadonly={isReadonly}
              processFlowId={processFlowId}
              aiChips={aiChips}
              handleAiSubmit={handleAiSubmit}
              aiRequestBusy={aiRequestBusy}
              aiRequestError={aiRequestError}
              isCodexConnected={isCodexConnected}
              aiPanelRef={aiPanelRef}
              updateGroup={updateGroup}
              updateGroupSilent={updateGroupSilent}
              commitGroup={commitGroup}
              handlePickScreenItem={handlePickScreenItem}
            />
            {/* InspectorPanel (#1145 Phase-3 で抽出): AI 依頼 / Meta / HTTP contract / SLA / I/O */}
            <div className="process-flow-workbench-scroll-end" aria-hidden="true" />
          </div>
        </DndContext>
      </div>

      {/* コンテキストメニュー (Phase-3 で internal/StepContextMenu に抽出) */}
      {insertMenu && (
        <StepInsertMenu
          kinds={ALL_STEP_TYPES}
          where={insertMenu.afterStepId ? "選んだ工程の後ろに" : "末尾に"}
          suggest
          previousKind={insertMenu.afterStepId ? findStepKind(group, insertMenu.afterStepId) : undefined}
          stats={stepStats}
          onPick={handleInsertPick}
          onClose={() => { const id = insertMenu.afterStepId; setInsertMenu(null); if (id) setTimeout(() => focusStepHeader(id), 30); }}
        />
      )}

      {!isReadonly && contextMenu && (
        <StepContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          stepId={contextMenu.stepId}
          subTypePickerOpen={contextMenuSubTypePicker}
          hasClipboard={!!clipboard}
          onToggleSubTypePicker={setContextMenuSubTypePicker}
          onInsertBefore={() => handleContextInsert(0)}
          onInsertAfter={() => handleContextInsert(1)}
          onPasteBefore={() => handleContextPaste(0)}
          onPasteAfter={() => handleContextPaste(1)}
          onCopy={() => handleCopy(new Set([contextMenu.stepId]))}
          onCut={() => handleCut(new Set([contextMenu.stepId]))}
          onDuplicate={() => handleDuplicateStep(contextMenu.stepId)}
          onAddSubStep={(kind) => handleAddSubStep(contextMenu.stepId, kind)}
          onAskAi={() => {
            const step = group?.actions?.flatMap((a) => a.steps ?? []).find((s) => s.id === contextMenu.stepId);
            if (step) {
              const action = group?.actions?.find((a) =>
                (a.steps ?? []).some((s) => s.id === contextMenu.stepId),
              );
              const stepIndex = (action?.steps ?? []).findIndex((s) => s.id === contextMenu.stepId);
              const label = `S${stepIndex + 1}: ${step.description ?? step.kind ?? step.id}`;
              aiChips.addStepChip(String(contextMenu.stepId), label, step);
            }
            aiPanelRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
            setContextMenu(null);
          }}
          onDelete={() => handleDeleteStep(contextMenu.stepId)}
          onWrap={(kind) => handleWrapSteps(contextMenu.stepId, kind)}
          wrapCount={selectedIds.has(contextMenu.stepId) ? selectedIds.size : 1}
        />
      )}

      {/* アクション追加モーダル (Phase-3 で internal/AddActionModal に抽出) */}
      {showAddAction && !isReadonly && (
        <AddActionModal
          name={newActionName}
          trigger={newActionTrigger}
          onChangeName={setNewActionName}
          onChangeTrigger={setNewActionTrigger}
          onSubmit={handleAddAction}
          onCancel={() => setShowAddAction(false)}
        />
      )}
      {/* 赤線マーカー描画オーバーレイ (#261) */}
      <DrawingOverlay
        markers={group.authoring?.markers ?? []}
        drawing={drawingMode}
        onCommitStrokes={handleCommitStrokes}
        onEraseMarker={handleEraseMarker}
        onExitDrawing={handleExitDrawing}
      />
      {/* 画面項目ピッカー (#321) */}
      <ScreenItemPickerModal
        open={pickerOpen}
        onClose={handlePickerClose}
        onPick={handlePickerPick}
      />
      {/* AI 差分プレビューダイアログ (Phase-3 で ProcessFlowDialogs に統合) */}

      {/* #1298 I-6 (RFC #1284): id rename refactor dialog */}
      {showRenameDialog && processFlowId && (
        <RenameEntityDialog
          entityType="processFlow"
          currentId={processFlowId}
          currentName={group.meta?.name ?? ""}
          existingIds={allProcessFlowIds}
          // Phase J SF-α (#1298 round 5 Opus SF-1): dialog open 時の existingIds rehydration
          fetchExistingIds={async () => (await listProcessFlows()).map((p) => p.id)}
          onClose={() => setShowRenameDialog(false)}
          onSuccess={(newId, operationId, extra) => {
            setShowRenameDialog(false);
            handleRenameSuccess({
              entityType: "processFlow",
              oldId: processFlowId,
              newId,
              label: group.meta?.name ?? newId,
              navigate,
              wsPath,
              wsId,
            });
            setRenameUndoToast({
              operationId, oldId: processFlowId, newId,
              ttlMs: extra?.ttlMs,
            });
          }}
        />
      )}

      {/* rename 成功直後の undo toast (5 分 TTL) */}
      {renameUndoToast && (
        <RenameEntityUndoToast
          operationId={renameUndoToast.operationId}
          oldId={renameUndoToast.oldId}
          newId={renameUndoToast.newId}
          ttlMs={renameUndoToast.ttlMs}
          entityLabel="処理フロー"
          onUndo={() => {
            handleRenameSuccess({
              entityType: "processFlow",
              oldId: renameUndoToast.newId,
              newId: renameUndoToast.oldId,
              label: group.meta?.name ?? renameUndoToast.oldId,
              navigate,
              wsPath,
              wsId,
            });
            setRenameUndoToast(null);
          }}
          onDismiss={() => setRenameUndoToast(null)}
        />
      )}
    </div>
    </StepKindVisibilityContext.Provider>
  );
}

// ── browser-first 処理フロー変異ヘルパー ───────────────────────────────────
// #1149 (PR #1148 follow-up) で `./processFlowMutation.ts` に切り出し済。
// 切り出し理由: vitest unit test で巨大エディタ全体を巻き込まずに mutation
// ロジックを単体検証するため。v3 構造 (`kind` discriminator / LocalId 規範
// `act-NNN` / `step-NN` / `br-NN`) は同モジュール内で受容する (#1332 M1)。
