import { isImeComposing, isPlainEnter } from "../../utils/imeKeys";
import { motionMs } from "../../theme/motionPrefs";
import { useState, useCallback, useRef, useEffect, useMemo } from "react";
import { useNavigate } from "react-router-dom";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  MiniMap,
  addEdge as rfAddEdge,
  reconnectEdge,
  useNodesState,
  useEdgesState,
  useReactFlow,
  ConnectionMode,
  type Connection,
  type FinalConnectionState,
  type Edge as RFEdge,
  type Node as RFNode,
  type NodeMouseHandler,
  MarkerType,
  BackgroundVariant,
  getNodesBounds,
  useStoreApi,
} from "@xyflow/react";
import { DiagramControls } from "../common/DiagramControls";
import { DiagramTools, type LegendItem } from "../common/DiagramTools";
import { DiagramGuides } from "../common/DiagramGuides";
import { useDiagramView, useViewportMemory } from "../../hooks/useDiagramView";
import { useSnapGuides, toGeom } from "../../hooks/useSnapGuides";
import { layoutWithGroups } from "../../utils/diagramGeom";
import { fingerprint, type DiagramConfig } from "../../utils/diagramView";
import { showToast } from "../../utils/toast";
import "@xyflow/react/dist/style.css";
import { projectImportFailureText } from "../../utils/errorText";
import { toScreenFlowPositionsPreview } from "../../utils/screenFlowPositionsPreview";

import ScreenNodeComponent from "./ScreenNode";
import GroupNodeComponent from "./GroupNodeComponent";
import { FlowSubToolbar } from "./FlowSubToolbar";
import { FlowMarkerPanel } from "./FlowMarkerPanel";
import { ScreenEditModal, type ScreenFormData } from "./ScreenEditModal";
import { EdgeEditModal, type EdgeFormData, type HandlePosition } from "./EdgeEditModal";
import type { FlowProject, ScreenNode, ScreenEdge, ScreenGroup } from "../../types/flow";
import type { Screen } from "../../types/v3/screen";
import type { Marker } from "../../types/v3/common";
import type { PageLayoutEntry } from "../../types/v3/harmony";
import { TRIGGER_LABELS } from "../../types/flow";
import type { ScreenGroupId, ScreenKind, Timestamp, PageLayoutId } from "../../types/v3";
import {
  loadProject,
  loadRawProject,
  saveProject,
  persistProject,
  addScreen,
  updateScreen,
  removeScreen,
  addEdge as storeAddEdge,
  updateEdge as storeUpdateEdge,
  removeEdge as storeRemoveEdge,
  addGroup as storeAddGroup,
  updateGroup as storeUpdateGroup,
  removeGroup as storeRemoveGroup,
  exportProjectJSON,
  importProjectJSON,
  generateMermaid,
  generateFlowMarkdown,
} from "../../store/flowStore";
import { buildDefaultScreen, loadScreenEntity, saveScreenEntity } from "../../store/screenStore";
import { loadScreenFlowPositionsCanonical } from "../../store/screenFlowPositionsStore";
import { overwriteLossNotice } from "../../utils/overwriteLoss";
import { createWithTemporaryId } from "../common/createWithTemporaryId";
import { listPageLayouts } from "../../store/pageLayoutStore";
import { clearScreenFlowPositionsPreview, saveScreenFlowPositionsPreview } from "../../store/screenFlowPositionsStore";
import { duplicateScreenContent } from "../../store/duplicateScreen";
import { makeDuplicatedEntityId } from "../../utils/entityIdSuggestion";
import { RenameEntityDialog } from "../common/RenameEntityDialog";
import { RenameEntityUndoToast } from "../common/RenameEntityUndoToast";
import { useRenameEntityUndoToast } from "../common/useRenameEntityUndoToast";
import { handleRenameSuccess } from "../../utils/handleRenameSuccess";
import { useUndoKeyboard } from "../../hooks/useUndoKeyboard";
import { useSaveShortcut } from "../../hooks/useSaveShortcut";
import { useFlowProjectSync } from "../../hooks/useFlowProjectSync";
import { useEditSession, useEditSessionRebase } from "../../hooks/useEditSession";
import { useSessionUrlSync } from "../../hooks/useSessionUrlSync";
import { EditModeToolbar } from "../editing/EditModeToolbar";
import { EditSessionDropdown } from "../editing/EditSessionDropdown";
import {
  DiscardConfirmDialog,
  ForceReleaseConfirmDialog,
  ForcedOutChoiceDialog,
  AfterForceUnlockChoiceDialog,
} from "../editing/ConfirmDialogs";
import { SaveConflictDialog } from "../editing/SaveConflictDialog";
import { ResumeOrDiscardDialog } from "../editing/ResumeOrDiscardDialog";
import { mcpBridge } from "../../mcp/mcpBridge";
import { sendDraftUpdate } from "../../utils/draftUpdate";
import { openTab, makeTabId, setDirty as setTabDirty } from "../../store/tabStore";
import { ServerChangeBanner } from "../common/ServerChangeBanner";
import { useErrorDialog } from "../common/ErrorDialogProvider";
import { acknowledgeServerMtime } from "../../utils/serverMtime";
import "../../styles/flow.css";
import "../../styles/editMode.css";
import { checkDeletionImpact } from "../../utils/confirmDeletion";
import { reportFailure, runReporting } from "../../utils/failureToast";
import { useResyncDraftOnReconnect } from "../../hooks/useResyncDraftOnReconnect";
import { EmptyState } from "../common/EmptyState";
import { AddTransitionDialog } from "./AddTransitionDialog";
import { useKeyboardNodeMove } from "../../hooks/useKeyboardNodeMove";
import { ownEditSessions } from "../../utils/editSessionHints";
import { endEditingOrConfirm } from "../../utils/endEditing";
import { useLatestRef } from "../../hooks/useLatestRef";

const FLOW_EDGE_KINDS = (Object.keys(TRIGGER_LABELS) as Array<keyof typeof TRIGGER_LABELS>).map((k) => ({ id: k, label: `遷移: ${TRIGGER_LABELS[k]}` }));
const FLOW_LEGEND: LegendItem[] = [
  { kind: "line", label: "画面から画面への遷移 (矢印の向きに進む。線の文字は、きっかけ)" },
  { kind: "box", label: "画面 (ダブルクリックで画面デザイナ)" },
  { kind: "box", label: "グループ (画面をまとめる枠。設定の「表示の絞り込み」で畳める)", className: "dgm-legend-group" },
  { kind: "icon", icon: "bi-megaphone", label: "未解決のマーカーがある画面" },
];

const nodeTypes = {
  screenNode: ScreenNodeComponent,
  groupNode: GroupNodeComponent,
};

function toRFNodesWithGroups(
  screens: ScreenNode[],
  groups: ScreenGroup[],
  screenEntities?: Map<string, Screen>,
): RFNode[] {
  // Group nodes must come first so ReactFlow knows about parents before children
  const groupNodes: RFNode[] = (groups ?? []).map((g) => ({
    id: g.id,
    type: "groupNode",
    position: g.position,
    style: { width: g.size.width, height: g.size.height },
    data: { ...g },
    zIndex: -1,
    selectable: true,
    draggable: true,
  }));

  const screenNodes: RFNode[] = screens.map((s) => {
    const entity = screenEntities?.get(s.id);
    const unresolvedCount = entity
      ? (entity.authoring?.markers ?? []).filter((m) => !m.resolvedAt).length
      : 0;
    const node: RFNode = {
      id: s.id,
      type: "screenNode",
      position: s.position,
      data: { ...s, unresolvedCount },
    };
    if (s.groupId) {
      node.parentId = s.groupId;
      node.extent = "parent";
    }
    return node;
  });

  return [...groupNodes, ...screenNodes];
}

function toRFEdges(edges: ScreenEdge[]): RFEdge[] {
  return edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    sourceHandle: e.sourceHandle,
    targetHandle: e.targetHandle,
    label: e.label || (TRIGGER_LABELS[e.trigger] ?? ""),
    data: { trigger: e.trigger },
    reconnectable: true,
    markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
    style: { strokeWidth: 2, stroke: "var(--hm-border-strong)" },
    labelStyle: { fontSize: 11, fill: "var(--hm-fg-2)" },
    labelBgStyle: { fill: "var(--hm-surface)", fillOpacity: 0.95 },
    labelBgPadding: [6, 4] as [number, number],
    labelBgBorderRadius: 4,
  }));
}

interface ContextMenu {
  x: number;
  y: number;
  type: "node" | "group" | "edge";
  targetId: string;
}

function FlowEditorInner() {
  const navigate = useNavigate();
  const { wsPath, wsId } = useWorkspacePath();
  // #1388 sub-section B (case A): projectRef を useState 化。旧 `projectRef.current` JSX access が
  // react-hooks/refs 警告 14 件を発生させていた根本原因 — render-time の ref read は React 19 /
  // React Compiler / eslint-plugin-react-hooks 7.x で不正動作 (再 render trigger 漏れ) を起こすため。
  //
  // **mutation pattern (#1388 follow-up で immutable 化)**: 各 mutation callback では
  // `const draft = structuredClone(project)` で draft を作成し、store 関数 (`updateScreen` / `addScreen` /
  // `storeAddEdge` 等、in-place mutation API のまま) に draft を渡して mutation させ、最後に
  // `setProject(draft)` で commit する pattern を採用する。これにより state を直接 mutation しない
  // React-canonical な実装になる。
  // - syncAndSave は optional `target` 引数を受け取り、caller が draft を passing できる
  //   (省略時は closure-captured project state)
  // - setProject(draft) と setNodes/setEdges を組み合わせて、ReactFlow visualization と project state を
  //   同 callback で同期更新する
  // - handleUndo / handleRedo / reloadProject / handleImportJSON / handleRenameProject も
  //   それぞれ新 reference で setProject() する正規 React state 更新
  // 全 callback の deps に `project` を加える (= callback 再生成許容、cost 不問前提)。
  const [project, setProject] = useState<FlowProject | null>(null);
  const latestProjectRef = useLatestRef(project); // 保存の応答のあとに、保存した中身と比べる (#1764)
  const { fitView, zoomTo, screenToFlowPosition, setViewport } = useReactFlow();
  const rfStore = useStoreApi();
  const { showError } = useErrorDialog();

  const viewportMemory = useViewportMemory(`screen-flow:${wsId ?? "default"}`);
  const [nodes, setNodes, onNodesChange] = useNodesState<RFNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<RFEdge>([]);
  const [projectName, setProjectName] = useState("読み込み中...");
  const [isLoading, setIsLoading] = useState(true);
  const [zoomLevel, setZoomLevel] = useState(1);
  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const isDirtyRef = useRef(false);
  const needsFitViewRef = useRef(false);

  const [showDiscardDialog, setShowDiscardDialog] = useState(false);
  const [showForceReleaseDialog, setShowForceReleaseDialog] = useState(false);
  const [showResumeDialog, setShowResumeDialog] = useState(false);

  // ── マーカーパネル ──
  const [markerPanelOpen, setMarkerPanelOpen] = useState(false);
  const [screenEntities, setScreenEntities] = useState<Map<string, Screen>>(new Map());
  // useCallback 内から最新 screenEntities を参照するための ref
  const screenEntitiesRef = useRef<Map<string, Screen>>(new Map());
  useEffect(() => { screenEntitiesRef.current = screenEntities; }, [screenEntities]);

  const sessionId = mcpBridge.getSessionId();

  // URL ?session= 同期 (spec §11.2) — initialEditSessionId を useEditSession に渡すため先に呼ぶ
  const { initialEditSessionId: initialFlowSessionId, syncSessionToUrl } = useSessionUrlSync({
    resourceType: "flow",
    resourceId: "singleton",
  });

  // P2-2 fix (#907): URL ?session= から復元した initialEditSessionId を渡す (URL 招待 attach 復活)
  const { editSession, mode, loading: sessionLoading, actions, attach, takeOver, saveCheckConflict, saveCommit, saveConflict, onSaveConflictCancel } = useEditSession({
    resourceType: "flow",
    resourceId: "singleton",
    sessionId,
    editSessionId: initialFlowSessionId,
  });

  // 上書き確認の窓に、上書きすると消える、ほかで足された遷移・画面の位置を出す (#1831)
  // どの上書き確認の知らせか (別の確認には、前の確認の知らせを出さない)
  const [overwriteNoticeOf, setOverwriteNoticeOf] = useState<{ conflict: unknown; text: string | null } | null>(null);
  const overwriteNotice = overwriteNoticeOf && overwriteNoticeOf.conflict === saveConflict ? overwriteNoticeOf.text : null;
  useEffect(() => {
    if (!saveConflict || !project) return;
    let alive = true;
    Promise.all([loadRawProject(), loadScreenFlowPositionsCanonical()]).then(([raw, pos]) => {
      if (!alive) return;
      const localNodes = [...project.screens.map((s) => s.id as string), ...(project.groups ?? []).map((g) => g.id as string)];
      setOverwriteNoticeOf({ conflict: saveConflict, text: overwriteLossNotice([
        { label: "遷移", current: (raw.entities?.screenTransitions ?? []).map((t) => t.id as string), local: project.edges.map((e) => e.id as string) },
        { label: "画面・グループの位置", current: Object.keys(pos.positions ?? {}), local: localNodes },
      ]) });
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [saveConflict, project]);

  const isReadonly = mode.kind !== "editing", { readRebased } = useEditSessionRebase(editSession?.id, !isReadonly); // 編集中は、読む前に元の版を覚え直してもらう (#1775)

  // Undo/Redo スタック
  const undoStackRef = useRef<FlowProject[]>([]);
  const redoStackRef = useRef<FlowProject[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const pushUndoSnapshot = useCallback(() => {
    if (!project) return;
    undoStackRef.current = [...undoStackRef.current, JSON.parse(JSON.stringify(project))].slice(-50);
    redoStackRef.current = [];
    setCanUndo(true);
    setCanRedo(false);
  }, [project]);

  const handleUndo = useCallback(() => {
    if (undoStackRef.current.length === 0 || !project) return;
    redoStackRef.current = [...redoStackRef.current, JSON.parse(JSON.stringify(project))];
    const prev = undoStackRef.current[undoStackRef.current.length - 1];
    undoStackRef.current = undoStackRef.current.slice(0, -1);
    setProject(prev);
    // purpose='gadget' は画面遷移図に表示しない (pl-4, #1025)
    setNodes(toRFNodesWithGroups(prev.screens.filter((s) => s.purpose !== "gadget"), prev.groups ?? [], screenEntitiesRef.current));
    setEdges(toRFEdges(prev.edges));
    setProjectName(prev.name);
    saveProject(prev).catch((err) => reportFailure(err, "画面フローの保存"));
    setCanUndo(undoStackRef.current.length > 0);
    setCanRedo(true);
  }, [project, setNodes, setEdges]);

  const handleRedo = useCallback(() => {
    if (redoStackRef.current.length === 0 || !project) return;
    undoStackRef.current = [...undoStackRef.current, JSON.parse(JSON.stringify(project))];
    const next = redoStackRef.current[redoStackRef.current.length - 1];
    redoStackRef.current = redoStackRef.current.slice(0, -1);
    setProject(next);
    // purpose='gadget' は画面遷移図に表示しない (pl-4, #1025)
    setNodes(toRFNodesWithGroups(next.screens.filter((s) => s.purpose !== "gadget"), next.groups ?? [], screenEntitiesRef.current));
    setEdges(toRFEdges(next.edges));
    setProjectName(next.name);
    saveProject(next).catch((err) => reportFailure(err, "画面フローの保存"));
    setCanUndo(true);
    setCanRedo(redoStackRef.current.length > 0);
  }, [project, setNodes, setEdges]);

  useUndoKeyboard(handleUndo, handleRedo, !isReadonly);

  // プロジェクトを読み込んで UI に反映
  // #1388 case A: local var 名 `project` は state 名と衝突するため `loaded` に rename。
  const reloadProject = useCallback(async () => {
    const loaded = await readRebased(loadProject, isDirtyRef); if (!loaded) return; // 読んでいる間に打ったら、打った中身を残す (#1775)
    setProject(loaded);
    // purpose='gadget' は画面遷移図に表示しない (pl-4, #1025)
    const pageScreens = loaded.screens.filter((s) => s.purpose !== "gadget");
    setNodes(toRFNodesWithGroups(pageScreens, loaded.groups ?? [], screenEntitiesRef.current));
    setEdges(toRFEdges(loaded.edges));
    setProjectName(loaded.name);
    needsFitViewRef.current = pageScreens.length > 0;
    setIsLoading(false);
    setIsDirty(false);
    isDirtyRef.current = false;
  }, [setNodes, setEdges, readRebased]);

  // ロード完了 or ノード変更後に全体フィット
  useEffect(() => {
    if (!isLoading && needsFitViewRef.current && nodes.length > 0) {
      needsFitViewRef.current = false;
      requestAnimationFrame(() => {
        // 前に見ていた位置へ (覚えていなければ全体を収める)
        const { width, height } = rfStore.getState();
        viewportMemory.restoreOrFit(setViewport, () => fitView({ padding: 0.3, maxZoom: 1, duration: motionMs(200) }), { bounds: getNodesBounds(nodes), size: { width, height } });
      });
    }
  }, [isLoading, nodes, fitView, setViewport, viewportMemory, rfStore]);

  const { serverChanged, dismissServerBanner, markExternalChangeForBanner } = useFlowProjectSync({
    reload: reloadProject,
    isDirtyRef,
    setIsDirty,
    navigate,
  });

  // Phase H SF-2 (Opus round 2 独立レビュー、#1298 I-6): rename / 関連 entity 変更の
  // broadcast を購読し、画面フロー図を最新化する。`useFlowProjectSync` は projectChanged のみ
  // 購読しているため、Screen / Table / ProcessFlow / PageLayout rename (entity 別 broadcast)
  // を受信せず stale 表示になっていた。
  //
  // Phase I round 3+4 SF-2 (Codex round 3 S-2 / round 4 S-2): 旧実装は dirty 中は単に return
  // していたため、ServerChangeBanner が立たず競合通知を見逃していた (useFlowProjectSync の
  // banner は projectChanged のみ購読)。本 phase で dirty 中も serverChanged 経路を発火する
  // 共通 handler を呼び出すように修正。
  useEffect(() => {
    const handleExternalChange = () => {
      if (isDirtyRef.current) {
        // dirty: banner で通知 (useFlowProjectSync 内の serverChanged 状態を立てる)
        markExternalChangeForBanner();
      } else {
        // clean: 自動 reload
        reloadProject().catch((err) => reportFailure(err, "画面フローの読み込み"));
      }
    };
    const unsubScreen = mcpBridge.onBroadcast("screenChanged", handleExternalChange);
    const unsubTable = mcpBridge.onBroadcast("tableChanged", handleExternalChange);
    const unsubProcessFlow = mcpBridge.onBroadcast("processFlowChanged", handleExternalChange);
    const unsubPageLayout = mcpBridge.onBroadcast("pageLayoutChanged", handleExternalChange);
    return () => {
      unsubScreen();
      unsubTable();
      unsubProcessFlow();
      unsubPageLayout();
    };
  }, [reloadProject, isDirtyRef, markExternalChangeForBanner]);

  // タブ dirty マーク
  useEffect(() => {
    const tabId = makeTabId("screen-flow", "main");
    setTabDirty(tabId, isDirty);
  }, [isDirty]);

  // 復元ダイアログ (readonly + draft 存在時)
  useEffect(() => {
    if (sessionLoading) return;
    if (mode.kind !== "readonly") return;
    let cancelled = false;
    (async () => {
      const res = await mcpBridge.request("editSession.list", { resourceType: "flow", resourceId: "singleton" }) as { sessions: Array<{ state?: string; participants?: Record<string, unknown> }> } | null;
      if (cancelled) return;
      // #980-A: 自分が participant として参加していた Active session のみ対象。
      const mySessionId = mcpBridge.getSessionId();
      // 「前回の編集の続き」になる自分のセッション (見ているだけのものは除く。破棄と同じ判断 #1762)
      const hasMyActiveSession = ownEditSessions(res?.sessions ?? [], mySessionId).length > 0;
      if (hasMyActiveSession) setShowResumeDialog(true);
    })().catch((err) => reportFailure(err, "編集セッションの確認"));
    return () => { cancelled = true; };
  }, [sessionLoading, mode.kind]);

  // (projectDefaultEditorKind / projectDefaultCssFramework は #1379 の TDZ 解消で上方移動済み)
  // pageLayoutId 選択 dropdown 用 (pl-4, #1025)
  const [pageLayouts, setPageLayouts] = useState<PageLayoutEntry[]>([]);

  // Modals
  const [screenModal, setScreenModal] = useState<{
    open: boolean;
    editId?: string;
    initial?: Partial<ScreenFormData>;
  }>({ open: false });
  const [showAddTransition, setShowAddTransition] = useState(false);
  // 線を引いたあと、その場で遷移のラベルを入れる小さな入力欄 / 何もない所へ線を落としたときの、新しい画面の作成 (UI 改善提案 第 3 弾 #50)
  const [quickLabel, setQuickLabel] = useState<{ edgeId: string; x: number; y: number } | null>(null);
  const quickPointer = useRef<{ x: number; y: number } | null>(null);
  const [pendingFrom, setPendingFrom] = useState<{ nodeId: string; handle: string; pos: { x: number; y: number } } | null>(null);
  const [edgeModal, setEdgeModal] = useState<{
    open: boolean;
    editId?: string;
    initial?: Partial<EdgeFormData>;
  }>({ open: false });

  // Context menu
  const [contextMenu, setContextMenu] = useState<ContextMenu | null>(null);

  // #1330: ScreenFlow node 右クリック起点の Screen rename refactor。
  // 完了後は ScreenFlow に留まる (singleton 起動)。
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

  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener("click", close);
    return () => window.removeEventListener("click", close);
  }, [contextMenu]);

  // PageLayout 一覧をロード (pageLayoutId 選択 dropdown 用, pl-4, #1025)
  useEffect(() => {
    listPageLayouts().then(setPageLayouts).catch((err) => reportFailure(err, "画面フローの読み込み"));
  }, []);

  // ノード位置変更時の保存デバウンス。
  // #1388 follow-up: caller が immutable update した draft を渡せるよう、optional 引数 `target` を受け取る。
  // 省略時は closure-captured project (= 現在 render の state) を使う。caller が setProject(draft) する直前に
  // 同 draft を渡せば、setState の非同期性を回避して即時に「最新値」を persist できる。
  const saveDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncAndSave = useCallback((target?: FlowProject) => {
    const effective = target ?? project;
    if (!effective) return;
    saveScreenFlowPositionsPreview(toScreenFlowPositionsPreview(effective));
    if (saveDebounceRef.current) clearTimeout(saveDebounceRef.current);
    saveDebounceRef.current = setTimeout(() => {
      if (!isReadonly) {
        saveProject(effective).catch((err) => reportFailure(err, "画面フローの保存"));
        // ドラフト更新 (edit-session-draft)
        if (editSession?.id) sendDraftUpdate(editSession.id, effective).catch((err) => reportFailure(err, "下書きの保存"));
      }
    }, 300);
  }, [project, isReadonly, editSession]);

  // 接続が切れて戻ったとき、編集中の内容を下書きへ送り直す
  useResyncDraftOnReconnect(!isReadonly && !!editSession?.id, isDirty, () => {
    if (editSession?.id && project) sendDraftUpdate(editSession.id, project).catch((err) => reportFailure(err, "下書きの保存"));
  });

  const nodesRef = useRef<RFNode[]>([]);
  const snap = useSnapGuides(() => nodesRef.current, !isReadonly);
  const onNodeDragStop = useCallback((e: React.MouseEvent | MouseEvent | TouchEvent, dragged: RFNode) => {
    if (!project) return;
    // ほかの画面の端・中央にそろっていれば、その位置に吸い付かせる (Shift を押していたら、そのまま)
    const at = snap.finish(dragged, (e as MouseEvent).shiftKey);
    const node = at.x === dragged.position.x && at.y === dragged.position.y ? dragged : { ...dragged, position: at };
    if (node !== dragged) setNodes((nds) => nds.map((n) => (n.id === node.id ? { ...n, position: at } : n)));
    // #1388 follow-up: in-place mutation を排し、draft (structuredClone) で位置更新 → setProject(draft) で commit。
    const draft = structuredClone(project);
    const screen = draft.screens.find((s) => s.id === node.id);
    if (screen) {
      screen.position = node.position;
      setProject(draft);
      syncAndSave(draft);
      return;
    }
    const group = (draft.groups ?? []).find((g) => g.id === node.id);
    if (group) {
      group.position = node.position;
      setProject(draft);
      syncAndSave(draft);
    }
  }, [project, syncAndSave, snap, setNodes]);

  // 矢印キー・整列・等間隔・自動配置で動かした画面・グループの位置を、保存へ回す (React Flow は、キーでの移動を onNodeDragStop に通知しない)
  const nodesForKeyboardRef = useRef(nodes);
  useEffect(() => { nodesForKeyboardRef.current = nodes; nodesRef.current = nodes; });
  const commitMoved = (moved: RFNode[]) => {
    if (!project) return;
    pushUndoSnapshot();
    const draft = structuredClone(project);
    for (const n of moved) {
      const target = draft.screens.find((s) => s.id === n.id) ?? (draft.groups ?? []).find((g) => g.id === n.id);
      if (target) target.position = n.position;
      // 自動配置で広げたグループの大きさも、保存する
      const g = (draft.groups ?? []).find((x) => x.id === n.id);
      if (g && typeof n.style?.width === "number" && typeof n.style?.height === "number") g.size = { width: n.style.width, height: n.style.height };
    }
    setProject(draft);
    syncAndSave(draft);
  };
  const onCanvasKeyUp = useKeyboardNodeMove<RFNode>(() => nodesForKeyboardRef.current, commitMoved, !isReadonly);

  // 画面フローの自動配置 (続編 第 7 弾 #126): 遷移の向きに沿って、左から右へ階層配置する。
  // グループは、グループの枠ごと (グループの中の遷移は、枠のあいだのつながりとして) 並べ、グループの中の画面は、枠の中で並べる。
  // 画面は縮めない。入りきらないときは、画面どうしのすき間を詰め、それでも入らなければ、グループの枠を広げる
  const handleAutoLayout = () => {
    const all = nodesForKeyboardRef.current.filter((n) => !n.hidden);
    const screens = all.filter((n) => n.type === "screenNode");
    if (screens.length < 2) { showToast("自動配置できる画面が 2 つ以上ありません", "info"); return; }
    const geom = all.map((n) => ({ ...toGeom(n), ...(n.parentId ? { parentId: n.parentId } : {}), ...(n.type === "groupNode" ? { isGroup: true } : {}) }));
    const { positions: pos, sizes } = layoutWithGroups(geom, edges.map((e) => ({ source: e.source, target: e.target })), { dx: 100, dy: 50 });
    const moved = all.filter((n) => pos.has(n.id)).map((n) => {
      const size = sizes.get(n.id);
      return { ...n, position: pos.get(n.id)!, ...(size ? { style: { ...n.style, width: size.w, height: size.h } } : {}) };
    });
    const byId = new Map(moved.map((n) => [n.id, n]));
    setNodes((nds) => nds.map((n) => byId.get(n.id) ?? n));
    commitMoved(moved);
    setTimeout(() => fitView({ padding: 0.3, maxZoom: 1, duration: 300 }), 60);
    showToast("画面とグループを自動で並べました (Ctrl+Z で戻せます)", "info");
  };

  // 図の見え方 (検索・強調・絞り込み・線の形・グループの折りたたみ・基準との差分)
  const diagramConfig = useMemo<DiagramConfig>(() => ({
    textsOf: (n) => { const d = n.data as unknown as { name?: string; path?: string; kind?: string }; return [n.id, d.name ?? "", d.path ?? ""]; },
    kindOfEdge: (e) => String((e.data as { trigger?: string } | undefined)?.trigger ?? "other"),
    fingerprintOf: (n) => { const d = n.data as unknown as { name?: string; path?: string; kind?: string }; return fingerprint(JSON.stringify([d.name, d.path, d.kind, n.parentId ?? ""])); },
    labelOf: (n) => `${n.type === "groupNode" ? "グループ" : "画面"} ${(n.data as { name?: string }).name ?? n.id}`,
  }), []);
  const dv = useDiagramView(`screen-flow:${wsId ?? "default"}`, nodes, edges, diagramConfig);
  const flowCanvasRef = useRef<HTMLDivElement>(null);
  const flowGroups = useMemo(() => nodes.filter((n) => n.type === "groupNode").map((n) => ({ id: n.id, label: String((n.data as { name?: string }).name ?? n.id) })), [nodes]);

  const onConnect = useCallback((connection: Connection) => {
    if (isReadonly || !connection.source || !connection.target || !project) return;
    pushUndoSnapshot();
    // #1388 follow-up: in-place mutation を排し、draft (structuredClone) で edge 追加 → setProject(draft) で commit。
    const draft = structuredClone(project);
    storeAddEdge(
      draft,
      connection.source,
      connection.target,
      "",
      "click",
      connection.sourceHandle ?? undefined,
      connection.targetHandle ?? undefined,
    ).then((edge) => {
      setProject(draft);
      // 線を引いた直後の位置に、ラベルの入力欄を出す (「遷移を追加」ボタンからのときは出さない)
      const at = quickPointer.current;
      quickPointer.current = null;
      if (at) setQuickLabel({ edgeId: edge.id, x: at.x, y: at.y });
      setEdges((eds) => rfAddEdge({
        ...connection,
        id: edge.id,
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
        style: { strokeWidth: 2, stroke: "var(--hm-border-strong)" },
        labelStyle: { fontSize: 11, fill: "var(--hm-fg-2)" },
        labelBgStyle: { fill: "var(--hm-surface)", fillOpacity: 0.95 },
        labelBgPadding: [6, 4] as [number, number],
        labelBgBorderRadius: 4,
      }, eds));
    }).catch((err) => reportFailure(err, "画面フローの読み込み"));
    // #1388 Codex Round 1 Must-fix: project / pushUndoSnapshot を deps に追加し旧
    // eslint suppression directive を削除した。useRef 時代は `projectRef.current` が常に最新値を
    // 返すため deps から外せたが、useState 化後は closure capture pattern になるため deps 必須。
    // 初回 render で project===null を捕捉すると以降の接続作成が常に no-op になる regression。
  }, [project, isReadonly, setEdges, pushUndoSnapshot]);

  /** 線を離したとき: つながった (ラベルの入力欄を出す) / 何もない所へ落とした (その位置に、新しい画面を作って、つなぐ) */
  const onConnectEnd = useCallback((event: MouseEvent | TouchEvent, state: FinalConnectionState) => {
    if (isReadonly) return;
    const pt = "changedTouches" in event ? event.changedTouches[0] : event;
    if (state.isValid) { quickPointer.current = { x: pt.clientX, y: pt.clientY }; return; }
    if (!state.toNode && state.fromNode && state.fromHandle?.type === "source") {
      setPendingFrom({ nodeId: state.fromNode.id, handle: state.fromHandle.id ?? "bottom", pos: screenToFlowPosition({ x: pt.clientX, y: pt.clientY }) });
      setScreenModal({ open: true });
    }
  }, [isReadonly, screenToFlowPosition]);

  const commitQuickLabel = useCallback(async (value: string) => {
    const target = quickLabel;
    setQuickLabel(null);
    const label = value.trim();
    if (!target || !project || !label) return;
    pushUndoSnapshot();
    const draft = structuredClone(project);
    await storeUpdateEdge(draft, target.edgeId, { label });
    setProject(draft);
    setEdges((eds) => eds.map((e) => (e.id === target.edgeId ? { ...e, label } : e)));
  }, [quickLabel, project, setEdges, pushUndoSnapshot]);

  const onNodeDoubleClick: NodeMouseHandler = useCallback((_event, node) => {
    if (node.type === "screenNode") {
      const screenName = (node.data as { name?: string }).name ?? node.id;
      openTab({ id: makeTabId("design", node.id), type: "design", resourceId: node.id, label: screenName });
    }
    navigate(wsPath(`/screen/design/${node.id}`));
  }, [navigate, wsPath]);

  // キーボード: フォーカスのある画面 (ノード) で Enter = 画面デザイナを開く (ダブルクリックの代わり)
  const onCanvasKeyDown = useCallback((e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Enter" || isImeComposing(e)) return;
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, select, button")) return;
    const id = t.closest(".react-flow__node")?.getAttribute("data-id");
    const node = id ? nodesForKeyboardRef.current.find((n) => n.id === id) : undefined;
    if (node) { e.preventDefault(); onNodeDoubleClick(e as unknown as React.MouseEvent, node); }
  }, [onNodeDoubleClick]);

  const onNodeContextMenu: NodeMouseHandler = useCallback((event, node) => {
    event.preventDefault();
    const type = node.type === "groupNode" ? "group" : "node";
    setContextMenu({ x: event.clientX, y: event.clientY, type, targetId: node.id });
  }, []);

  const onEdgeContextMenu = useCallback((event: React.MouseEvent, edge: RFEdge) => {
    event.preventDefault();
    setContextMenu({ x: event.clientX, y: event.clientY, type: "edge", targetId: edge.id });
  }, []);

  const onEdgeDoubleClick = useCallback((_event: React.MouseEvent, edge: RFEdge) => {
    if (!project) return;
    const storeEdge = project.edges.find((e) => e.id === edge.id);
    if (storeEdge) {
      setEdgeModal({
        open: true,
        editId: edge.id,
        initial: {
          label: storeEdge.label,
          trigger: storeEdge.trigger,
          sourceHandle: (storeEdge.sourceHandle ?? "bottom") as HandlePosition,
          targetHandle: (storeEdge.targetHandle ?? "top") as HandlePosition,
        },
      });
    }
  }, [project]);

  // ── Screen Modal Actions ──

  const handleOpenAddScreen = useCallback(() => {
    if (isReadonly) return;
    setScreenModal({ open: true });
  }, [isReadonly]);

  const handleScreenSave = useCallback(async (data: ScreenFormData) => {
    if (!project) return;
    pushUndoSnapshot();
    // #1388 follow-up: in-place mutation を排し、draft (structuredClone) に対して store 関数を call → setProject(draft) で commit。
    const draft = structuredClone(project);
    if (screenModal.editId) {
      await updateScreen(draft, screenModal.editId, {
        name: data.name,
        kind: data.type as ScreenKind,
        path: data.path,
        description: data.description,
        // pageLayoutId 更新 (purpose='page' のみ意味を持つ, pl-4, #1025)
        pageLayoutId: (data.pageLayoutId || undefined) as (PageLayoutId | undefined),
      });
      setNodes((nds) => nds.map((n) => {
        if (n.id !== screenModal.editId) return n;
        const screen = draft.screens.find((s) => s.id === n.id)!;
        return { ...n, data: { ...screen } };
      }));
    } else {
      const { id: newId } = await createWithTemporaryId({ id: data.id ?? "", kind: "screen", renumber: data.idSystemTemporary === true, existingIds: async () => (await loadProject()).screens.map((sc) => String(sc.id)), // 先に実体を作るときだけの保存で作る (先にあれば断られ、仮の ID なら次の番号で作り直す #1763)
        create: async (sid) => { const base = await buildDefaultScreen(sid); await saveScreenEntity({ ...base, name: data.name, kind: data.type as ScreenKind, path: data.path, layout: { version: 1, nodes: [{ id: "pageTitle", type: "heading", props: { text: data.name, level: 1 } }] } as typeof base.layout }, { createOnly: true }); } });
      const screen = draft.screens.find((sc) => sc.id === newId) ?? await addScreen(draft, data.name, data.type as ScreenKind, { path: data.path, id: newId });
      screen.description = data.description;
      // 線を何もない所へ落として作るときは、その位置に置き、元の画面からの遷移もつなぐ
      let newEdge: Awaited<ReturnType<typeof storeAddEdge>> | null = null;
      if (pendingFrom && draft.screens.some((sc) => sc.id === pendingFrom.nodeId)) {
        screen.position = pendingFrom.pos;
        newEdge = await storeAddEdge(draft, pendingFrom.nodeId, screen.id, "", "click", pendingFrom.handle, "top");
      }
      await saveProject(draft);
      setNodes((nds) => [...nds, {
        id: screen.id,
        type: "screenNode" as const,
        position: screen.position,
        data: { ...screen },
      }]);
      if (newEdge && pendingFrom) {
        const from = pendingFrom;
        const made = newEdge;
        setEdges((eds) => rfAddEdge({
          id: made.id, source: from.nodeId, target: screen.id, sourceHandle: from.handle, targetHandle: "top",
          markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
          style: { strokeWidth: 2, stroke: "var(--hm-border-strong)" },
          labelStyle: { fontSize: 11, fill: "var(--hm-fg-2)" },
          labelBgStyle: { fill: "var(--hm-surface)", fillOpacity: 0.95 },
          labelBgPadding: [6, 4] as [number, number],
          labelBgBorderRadius: 4,
        }, eds));
      }
    }
    setPendingFrom(null);
    setProject(draft);
    setScreenModal({ open: false });
  }, [project, screenModal.editId, setNodes, setEdges, pushUndoSnapshot, pendingFrom]);

  // ── Edge Modal Actions ──

  const handleEdgeSave = useCallback(async (data: EdgeFormData) => {
    if (!edgeModal.editId || !project) return;
    pushUndoSnapshot();
    const draft = structuredClone(project);
    await storeUpdateEdge(draft, edgeModal.editId, {
      label: data.label,
      trigger: data.trigger,
      sourceHandle: data.sourceHandle,
      targetHandle: data.targetHandle,
    });
    setProject(draft);
    setEdges((eds) => eds.map((e) => {
      if (e.id !== edgeModal.editId) return e;
      return {
        ...e,
        label: data.label || (TRIGGER_LABELS[data.trigger] ?? ""),
        sourceHandle: data.sourceHandle,
        targetHandle: data.targetHandle,
      };
    }));
    setEdgeModal({ open: false });
  }, [project, edgeModal.editId, setEdges, pushUndoSnapshot]);

  const handleEdgeDeleteFromModal = useCallback(async () => {
    if (!edgeModal.editId || !project) return;
    const draft = structuredClone(project);
    await storeRemoveEdge(draft, edgeModal.editId);
    setProject(draft);
    setEdges((eds) => eds.filter((e) => e.id !== edgeModal.editId));
    setEdgeModal({ open: false });
  }, [project, edgeModal.editId, setEdges]);

  // ── Context Menu Actions ──

  const handleEditNode = useCallback(() => {
    if (!contextMenu || !project) return;
    const screen = project.screens.find((s) => s.id === contextMenu.targetId);
    if (screen) {
      setScreenModal({
        open: true,
        editId: screen.id,
        initial: {
          name: screen.name,
          type: screen.kind,
          path: screen.path,
          description: screen.description,
          pageLayoutId: screen.pageLayoutId ? String(screen.pageLayoutId) : undefined,
        },
      });
    }
    setContextMenu(null);
  }, [project, contextMenu]);

  const handleDuplicateNode = useCallback(async () => {
    if (!contextMenu || !project) return;
    pushUndoSnapshot();
    const screen = project.screens.find((s) => s.id === contextMenu.targetId);
    if (screen) {
      // RFC #1284 / #1329: duplicate 経路でも kebab-case id を発番する。
      // 元 id + `-copy[-N]` で uniqueness 衝突回避 (TableListView duplicate と同パターン)。
      const existingIds = new Set<string>(project.screens.map((s) => s.id));
      const newId = makeDuplicatedEntityId(screen.id, existingIds);
      const draft = structuredClone(project);
      const dup = await addScreen(
        draft,
        `${screen.name} (コピー)`,
        screen.kind,
        {
          id: newId,
          path: screen.path,
          position: { x: screen.position.x + 30, y: screen.position.y + 30 },
        },
      );
      dup.description = screen.description;
      await saveProject(draft);
      // 画面項目とレイアウトも複製する
      await duplicateScreenContent(screen.id, dup.id);
      setProject(draft);
      setNodes((nds) => [...nds, {
        id: dup.id,
        type: "screenNode" as const,
        position: dup.position,
        data: { ...dup },
      }]);
    }
    setContextMenu(null);
  }, [project, contextMenu, setNodes, pushUndoSnapshot]);

  const handleDeleteNode = useCallback(async () => {
    if (!contextMenu || !project) return;
    pushUndoSnapshot();
    const screen = project.screens.find((s) => s.id === contextMenu.targetId);
    // ほかの設計 (業務フロー・帳票・処理フロー等) から参照されていれば、先に知らせる (画面フロー自身の遷移は参照に数えない)
    // 参照されているときは、参照元の確認 1 回で済ませる (削除してよいかは、その確認で聞く)。参照がなければ、ふつうの確認
    const impact = screen ? await checkDeletionImpact("screen", "画面", [contextMenu.targetId], ["screenFlow"], "画面のデザインデータも削除されます。") : null;
    if (screen && impact && (impact.referenced ? impact.confirmed : confirm(`「${screen.name}」を削除しますか？\nデザインデータも削除されます。`))) {
      const draft = structuredClone(project);
      await removeScreen(draft, contextMenu.targetId);
      setProject(draft);
      setNodes((nds) => nds.filter((n) => n.id !== contextMenu.targetId));
      setEdges((eds) => eds.filter(
        (e) => e.source !== contextMenu.targetId && e.target !== contextMenu.targetId
      ));
    }
    setContextMenu(null);
  }, [project, contextMenu, setNodes, setEdges, pushUndoSnapshot]);

  const handleDesignNode = useCallback(() => {
    if (!contextMenu) return;
    const screenId = contextMenu.targetId;
    const screenName = nodes.find((n) => n.id === screenId)?.data
      ? ((nodes.find((n) => n.id === screenId)!.data as { name?: string }).name ?? screenId)
      : screenId;
    openTab({ id: makeTabId("design", screenId), type: "design", resourceId: screenId, label: screenName });
    navigate(wsPath(`/screen/design/${screenId}`));
    setContextMenu(null);
  }, [contextMenu, navigate, nodes, wsPath]);

  // #1330: ScreenFlow 起点 Screen rename refactor 起動 (context menu item)。
  const handleRenameNode = useCallback(() => {
    if (!contextMenu || !project) return;
    const screen = project.screens.find((s) => s.id === contextMenu.targetId);
    if (screen) {
      setRenameTarget({ id: screen.id, name: screen.name });
    }
    setContextMenu(null);
  }, [project, contextMenu]);

  // ── Marker Panel Actions ──

  /** panel を開く時だけ全 screen entity を lazy load */
  const handleToggleMarkerPanel = useCallback(async () => {
    const opening = !markerPanelOpen;
    setMarkerPanelOpen(opening);
    if (opening && project) {
      const map = new Map<string, Screen>();
      await Promise.all(
        project.screens.map(async (s) => {
          try {
            const entity = await loadScreenEntity(s.id);
            map.set(s.id, entity);
          } catch {
            // 読み込み失敗時はスキップ (ghost screen)
          }
        }),
      );
      setScreenEntities(map);
    }
  }, [project, markerPanelOpen]);

  /** marker 追加/解決/削除時に screen entity を更新して保存 */
  const handleMarkerChange = useCallback(
    async (screenId: string, updatedMarkers: Marker[]) => {
      // Should-fix #1003: panel open 後に追加された画面は screenEntities に未登録の場合があるため
      // entity が無ければ on-demand で load して Map に追加する (silent fail 防止)
      let entity = screenEntities.get(screenId);
      if (!entity) {
        try {
          entity = await loadScreenEntity(screenId);
          setScreenEntities((prev) => {
            const next = new Map(prev);
            next.set(screenId, entity!);
            return next;
          });
        } catch {
          // ghost screen (entity ファイルが存在しない) の場合はスキップ
          return;
        }
      }
      const updated: Screen = {
        ...entity,
        authoring: {
          ...(entity.authoring ?? {}),
          markers: updatedMarkers.length > 0 ? updatedMarkers : undefined,
        },
      };
      await saveScreenEntity(updated);
      setScreenEntities((prev) => {
        const next = new Map(prev);
        next.set(screenId, updated);
        return next;
      });
    },
    [screenEntities],
  );

  // ── Group Actions ──

  const handleAddGroup = useCallback(async () => {
    if (!project) return;
    const name = prompt("グループ名を入力してください", "グループ");
    if (!name) return;
    const draft = structuredClone(project);
    const group = await storeAddGroup(draft, name.trim(), { x: 80, y: 80 });
    setProject(draft);
    setNodes((nds) => [{
      id: group.id,
      type: "groupNode",
      position: group.position,
      style: { width: group.size.width, height: group.size.height },
      data: { ...group },
      zIndex: -1,
      selectable: true,
      draggable: true,
    }, ...nds]);
  }, [project, setNodes]);

  const handleRenameGroup = useCallback(async () => {
    if (!contextMenu || !project) return;
    const group = (project.groups ?? []).find((g) => g.id === contextMenu.targetId);
    if (!group) return;
    const name = prompt("新しいグループ名を入力してください", group.name);
    if (!name || name.trim() === group.name) { setContextMenu(null); return; }
    const draft = structuredClone(project);
    await storeUpdateGroup(draft, group.id, { name: name.trim() });
    setProject(draft);
    setNodes((nds) => nds.map((n) =>
      n.id === group.id ? { ...n, data: { ...n.data, name: name.trim() } } : n
    ));
    setContextMenu(null);
  }, [project, contextMenu, setNodes]);

  const handleDeleteGroup = useCallback(async () => {
    if (!contextMenu || !project) return;
    const group = (project.groups ?? []).find((g) => g.id === contextMenu.targetId);
    if (!group) return;
    // 画面はグループから外れるだけで、取り消せる削除は、確認を出さずに実行する (UI 改善提案 第 5 弾 #87)
    pushUndoSnapshot();
    const draft = structuredClone(project);
    await storeRemoveGroup(draft, contextMenu.targetId);
    setProject(draft);
    setNodes(toRFNodesWithGroups(draft.screens, draft.groups ?? [], screenEntitiesRef.current));
    setContextMenu(null);
    showToast(`グループ「${group.name}」を削除しました (画面は残ります。Ctrl+Z で戻せます)`, "info");
  }, [project, contextMenu, setNodes, pushUndoSnapshot]);

  const handleAssignGroup = useCallback(async (groupId: ScreenGroupId) => {
    if (!contextMenu || !project) return;
    const draft = structuredClone(project);
    const screen = draft.screens.find((s) => s.id === contextMenu.targetId);
    const group = (draft.groups ?? []).find((g) => g.id === groupId);
    if (!screen || !group) return;
    // Convert absolute position to relative within the group
    const absPos = screen.groupId
      ? (() => {
          const cur = (draft.groups ?? []).find((g) => g.id === screen.groupId);
          return cur
            ? { x: screen.position.x + cur.position.x, y: screen.position.y + cur.position.y }
            : screen.position;
        })()
      : screen.position;
    screen.position = {
      x: Math.max(10, absPos.x - group.position.x),
      y: Math.max(32, absPos.y - group.position.y),
    };
    screen.groupId = groupId;
    screen.updatedAt = new Date().toISOString() as Timestamp;
    await saveProject(draft);
    setProject(draft);
    setNodes(toRFNodesWithGroups(draft.screens, draft.groups ?? [], screenEntitiesRef.current));
    setContextMenu(null);
  }, [project, contextMenu, setNodes]);

  const handleUnassignGroup = useCallback(async () => {
    if (!contextMenu || !project) return;
    const draft = structuredClone(project);
    const screen = draft.screens.find((s) => s.id === contextMenu.targetId);
    if (!screen || !screen.groupId) return;
    const group = (draft.groups ?? []).find((g) => g.id === screen.groupId);
    if (group) {
      screen.position = {
        x: screen.position.x + group.position.x,
        y: screen.position.y + group.position.y,
      };
    }
    screen.groupId = undefined;
    screen.updatedAt = new Date().toISOString() as Timestamp;
    await saveProject(draft);
    setProject(draft);
    setNodes(toRFNodesWithGroups(draft.screens, draft.groups ?? [], screenEntitiesRef.current));
    setContextMenu(null);
  }, [project, contextMenu, setNodes]);

  // ── Edge Context Menu Actions ──

  const handleEditEdge = useCallback(() => {
    if (!contextMenu || contextMenu.type !== "edge" || !project) return;
    const storeEdge = project.edges.find((e) => e.id === contextMenu.targetId);
    if (storeEdge) {
      setEdgeModal({
        open: true,
        editId: storeEdge.id,
        initial: {
          label: storeEdge.label,
          trigger: storeEdge.trigger,
          sourceHandle: (storeEdge.sourceHandle ?? "bottom") as HandlePosition,
          targetHandle: (storeEdge.targetHandle ?? "top") as HandlePosition,
        },
      });
    }
    setContextMenu(null);
  }, [project, contextMenu]);

  const handleDeleteEdge = useCallback(async () => {
    if (!contextMenu || contextMenu.type !== "edge" || !project) return;
    pushUndoSnapshot();
    const draft = structuredClone(project);
    await storeRemoveEdge(draft, contextMenu.targetId);
    setProject(draft);
    setEdges((eds) => eds.filter((e) => e.id !== contextMenu.targetId));
    setContextMenu(null);
  }, [project, contextMenu, setEdges, pushUndoSnapshot]);

  // ドラッグによるエッジ端点の付け替え
  const onReconnect = useCallback((oldEdge: RFEdge, newConnection: Connection) => {
    setEdges((eds) => reconnectEdge(oldEdge, newConnection, eds));
    if (!project) return;
    const draft = structuredClone(project);
    storeUpdateEdge(draft, oldEdge.id, {
      sourceHandle: (newConnection.sourceHandle ?? oldEdge.sourceHandle ?? "bottom") as HandlePosition,
      targetHandle: (newConnection.targetHandle ?? oldEdge.targetHandle ?? "top") as HandlePosition,
    }).then(() => setProject(draft)).catch((err) => reportFailure(err, "画面フローの読み込み"));
  }, [project, setEdges]);

  const onEdgesDelete = useCallback((deletedEdges: RFEdge[]) => {
    if (!project) return;
    const draft = structuredClone(project);
    Promise.all(deletedEdges.map((e) => storeRemoveEdge(draft, e.id)))
      .then(() => setProject(draft))
      .catch((err) => reportFailure(err, "画面フローの読み込み"));
  }, [project]);

  const onNodesDelete = useCallback((deletedNodes: RFNode[]) => {
    if (!project) return;
    const draft = structuredClone(project);
    const promises = deletedNodes.map((n) => {
      if (draft.screens.find((s) => s.id === n.id)) {
        return removeScreen(draft, n.id);
      }
      if ((draft.groups ?? []).find((g) => g.id === n.id)) {
        return storeRemoveGroup(draft, n.id).then(() => {
          // Rebuild nodes to reflect ungrouped screens (draft の更新を即時反映)
          setNodes(toRFNodesWithGroups(draft.screens, draft.groups ?? [], screenEntitiesRef.current));
          return true;
        });
      }
      return Promise.resolve(false);
    });
    Promise.all(promises).then(() => setProject(draft)).catch((err) => reportFailure(err, "画面フローの読み込み"));
  }, [project, setNodes]);

  // ── Project-level Actions ──

  const handleRenameProject = useCallback(async (name: string) => {
    if (!project) return;
    // #1388 case A: state を直接 mutation せず、immutable update + setProject で更新
    const updated = { ...project, name };
    setProject(updated);
    await saveProject(updated);
    setProjectName(name);
  }, [project]);

  const handleClearAll = useCallback(async () => {
    if (!project) return;
    if (!confirm("すべての画面と遷移を削除しますか？\n各画面のデザインデータも削除されます。")) return;
    const draft = structuredClone(project);
    // スナップショットを取ってから削除（removeScreen が配列を変更するため）
    for (const s of [...draft.screens]) {
      await removeScreen(draft, s.id).catch((err) => reportFailure(err, "画面の削除"));
    }
    setProject(draft);
    setNodes([]);
    setEdges([]);
  }, [project, setNodes, setEdges]);

  // ── ファイル操作 ──

  const handleExportJSON = useCallback(() => {
    if (!project) return;
    const json = exportProjectJSON(project);
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${project.name || "flow-project"}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [project]);

  const handleImportJSON = useCallback(async (json: string) => {
    try {
      const imported = await importProjectJSON(json);
      setProject(imported);
      setNodes(toRFNodesWithGroups(imported.screens, imported.groups ?? [], screenEntitiesRef.current));
      setEdges(toRFEdges(imported.edges));
      setProjectName(imported.name);
      needsFitViewRef.current = imported.screens.length > 0;
    } catch (e) {
      showError({
        title: "ワークスペースの取り込みに失敗しました",
        message: projectImportFailureText(e),
        error: e,
      });
    }
  }, [setNodes, setEdges, showError]);

  const handleZoomChange = useCallback((zoom: number) => {
    const clamped = Math.min(2, Math.max(0.25, zoom));
    zoomTo(clamped, { duration: 150 });
  }, [zoomTo]);

  const handleFitView = useCallback(() => {
    fitView({ padding: 0.3, maxZoom: 1, duration: motionMs(200) });
  }, [fitView]);

  const handleCopyMermaid = useCallback(() => {
    if (!project) return;
    const mermaid = generateMermaid(project);
    navigator.clipboard.writeText(mermaid).then(
      () => alert("Mermaid 記法をクリップボードにコピーしました"),
      (e) => showError({
        title: "クリップボードへのコピーに失敗しました",
        error: e,
        message: e instanceof Error ? e.message : "ブラウザがクリップボードへのアクセスを拒否した可能性があります。",
      }),
    );
  }, [project, showError]);

  const handleExportMarkdown = useCallback(() => {
    if (!project) return;
    const md = generateFlowMarkdown(project);
    const blob = new Blob([md], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${project.name || "flow-project"}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }, [project]);

  const handleSave = useCallback(async () => {
    if (!project || isSaving || isReadonly) return;
    // pending debounce があればキャンセルして即 flush
    // 編集開始直後に保存した場合 draft が空のまま commitDraft に到達してゾンビロックになるのを防ぐ
    if (saveDebounceRef.current) {
      clearTimeout(saveDebounceRef.current);
      saveDebounceRef.current = null;
    }
    if (editSession?.id) {
      await sendDraftUpdate(editSession.id, project);
    }
    setIsSaving(true);
    try {
      // P2 fix (#912): 2 段階保存。flow は backend editSession.save で本体書き込みを skip し、
      // 代わりに frontend persistProject() が harmony.json + screen-flow-positions.json を書く設計のため、
      // saveHistory 記録が persist 失敗時に先行記録される問題を解消するため checkOnly → persist → commit の順で実行する。
      const checkResult = await saveCheckConflict();
      if (checkResult.conflicted || checkResult.failed) return;
      await persistProject(project);
      const commitResult = await saveCommit();
      if (commitResult.failed) return;
      if (JSON.stringify(latestProjectRef.current) === JSON.stringify(project)) { setIsDirty(false); isDirtyRef.current = false; } // 応答までの間に変えたら、変更ありのまま (#1764)
      dismissServerBanner();
      await acknowledgeServerMtime("project");
    } catch (e) {
      console.error("[FlowEditor] save failed:", e);
      showError({
        title: "画面フローの保存に失敗しました",
        error: e,
      });
    } finally {
      setIsSaving(false);
    }
  }, [project, isSaving, isReadonly, saveCheckConflict, saveCommit, showError, dismissServerBanner, editSession, latestProjectRef]);

  const handleDiscard = useCallback(async () => {
    setShowDiscardDialog(false);
    await actions.discard();
    undoStackRef.current = [];
    redoStackRef.current = [];
    setCanUndo(false);
    setCanRedo(false);
    clearScreenFlowPositionsPreview();
    await reloadProject();
    dismissServerBanner();
    await acknowledgeServerMtime("project");
  }, [actions, reloadProject, dismissServerBanner]);

  const handleForceRelease = useCallback(async () => {
    setShowForceReleaseDialog(false);
    await actions.forceReleaseOther();
  }, [actions]);

  const handleResumeContinue = useCallback(async () => {
    setShowResumeDialog(false);
    await actions.startEditing();
  }, [actions]);

  const handleResumeDiscard = useCallback(async () => {
    setShowResumeDialog(false);
    await actions.discard();
    clearScreenFlowPositionsPreview();
    await reloadProject();
  }, [actions, reloadProject]);

  const handleReset = useCallback(async () => {
    undoStackRef.current = [];
    redoStackRef.current = [];
    setCanUndo(false);
    setCanRedo(false);
    await reloadProject();
    dismissServerBanner();
    await acknowledgeServerMtime("project");
  }, [reloadProject, dismissServerBanner]);

  useSaveShortcut(() => {
    if (isDirty && !isSaving && !isReadonly) handleSave();
  });

  // Should-fix #1003: screenEntities が更新されたとき (marker 追加/解決/panel open 時) に
  // 各 ScreenNode の data.unresolvedCount を同期して badge 表示を最新に保つ
  useEffect(() => {
    if (screenEntities.size === 0) return;
    setNodes((nds) =>
      nds.map((n) => {
        if (n.type !== "screenNode") return n;
        const entity = screenEntities.get(n.id);
        if (!entity) return n;
        const unresolvedCount = (entity.authoring?.markers ?? []).filter((m) => !m.resolvedAt).length;
        if ((n.data as { unresolvedCount?: number }).unresolvedCount === unresolvedCount) return n;
        return { ...n, data: { ...n.data, unresolvedCount } };
      })
    );
  }, [screenEntities, setNodes]);

  const isEmpty = !isLoading && nodes.filter((n) => n.type === "screenNode").length === 0;
  const screenCount = nodes.filter((n) => n.type === "screenNode").length;
  const flowScreenNodes = useMemo(
    () => (project?.screens ?? []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [nodes],
  );
  const lockedByOther = mode.kind === "locked-by-other" ? mode : null;

  // 編集を始め、読んだ中身を元の版にする (#1775)
  const startEditingAndReload = () => { void actions.startEditing().then(reloadProject).catch((err) => reportFailure(err, "画面フローの読み込み")); /* 元の版 = 読んだ中身 #1775 */ };
  return (
    <div className={`flow-root${isReadonly ? " readonly-mode" : ""}`}>
      {showDiscardDialog && (
        <DiscardConfirmDialog
          onConfirm={() => { void handleDiscard(); }}
          onCancel={() => setShowDiscardDialog(false)}
        />
      )}
      {showForceReleaseDialog && lockedByOther && (
        <ForceReleaseConfirmDialog
          ownerSessionId={lockedByOther.ownerSessionId}
          ownerLabel={lockedByOther.ownerLabel}
          onConfirm={() => { void handleForceRelease(); }}
          onCancel={() => setShowForceReleaseDialog(false)}
        />
      )}
      {mode.kind === "force-released-pending" && (
        <ForcedOutChoiceDialog
          previousDraftExists={mode.previousDraftExists}
          onChoice={(choice) => { void actions.handleForcedOut(choice); if (choice !== "continue") void reloadProject(); }}
        />
      )}
      {mode.kind === "after-force-unlock" && (
        <AfterForceUnlockChoiceDialog
          previousOwner={mode.previousOwner}
          onChoice={(choice) => { void actions.handleAfterForceUnlock(choice); if (choice === "discard") void reloadProject(); }}
        />
      )}
      {showResumeDialog && (
        <ResumeOrDiscardDialog
          onResume={() => { void handleResumeContinue(); }}
          onDiscard={() => { void handleResumeDiscard(); }}
          onCancel={() => setShowResumeDialog(false)}
        />
      )}
      {serverChanged && (
        <ServerChangeBanner
          onReload={handleReset}
          onDismiss={dismissServerBanner}
        />
      )}
      <FlowSubToolbar
        editMode={<>
          <EditSessionDropdown resourceType="flow" resourceId="singleton" currentMode={mode} currentSessionId={sessionId} onStartEditing={startEditingAndReload}
            onViewerAttached={syncSessionToUrl} onAttachAsView={attach} onTakeOver={takeOver} />
          <EditModeToolbar inline mode={mode} onStartEditing={startEditingAndReload} onSave={() => { void handleSave(); }}
            onDiscardClick={() => { void endEditingOrConfirm({ hasUnsavedChanges: () => isDirtyRef.current, isSaving: () => isSaving, end: handleDiscard, confirm: () => setShowDiscardDialog(true) }); }}
            onForceReleaseClick={() => setShowForceReleaseDialog(true)} saving={isSaving} dirty={isDirty} ownerLabel={lockedByOther?.ownerSessionId} />
        </>}
        projectName={projectName}
        screenCount={screenCount}
        zoomLevel={zoomLevel}
        onAddScreen={handleOpenAddScreen}
        onAddTransition={isReadonly || screenCount < 1 ? undefined : () => setShowAddTransition(true)}
        onAddGroup={() => { handleAddGroup().catch((err) => reportFailure(err, "グループの追加")); }}
        onRenameProject={(name) => { handleRenameProject(name).catch((err) => reportFailure(err, "ワークスペース名の変更")); }}
        onClearAll={() => { handleClearAll().catch((err) => reportFailure(err, "画面フローの全削除")); }}
        onExportJSON={handleExportJSON}
        onImportJSON={(json) => { handleImportJSON(json).catch((err) => reportFailure(err, "画面フローの取り込み")); }}
        onCopyMermaid={handleCopyMermaid}
        onExportMarkdown={handleExportMarkdown}
        onZoomChange={handleZoomChange}
        onFitView={handleFitView}
        onUndo={handleUndo}
        onRedo={handleRedo}
        canUndo={canUndo}
        canRedo={canRedo}
        isDirty={isDirty}
        isSaving={isSaving}
        onSave={() => { runReporting(handleSave, "画面フローの保存"); }}
        onReset={() => { handleReset().catch((err) => reportFailure(err, "画面フローのリセット")); }}
        onToggleMarkerPanel={() => { handleToggleMarkerPanel().catch((err) => reportFailure(err, "マーカーの表示")); }}
        markerPanelOpen={markerPanelOpen}
      />

      {/* マーカーパネル (flow-canvas の右側にオーバーレイ表示) */}
      {markerPanelOpen && (
        <div className="flow-marker-panel-overlay">
          <FlowMarkerPanel
            screens={flowScreenNodes}
            screenEntities={screenEntities}
            onMarkerChange={(screenId, markers) =>
              handleMarkerChange(screenId, markers)
            }
            onClose={() => setMarkerPanelOpen(false)}
          />
        </div>
      )}

      <div className="flow-canvas" ref={flowCanvasRef} onKeyUp={onCanvasKeyUp} onKeyDown={onCanvasKeyDown}>
        {isLoading ? (
          <div className="flow-loading">
            <div className="spinner" />
            <p>ワークスペースを読み込み中...</p>
          </div>
        ) : (
          <ReactFlow
            nodes={dv.decorated.nodes}
            edges={dv.decorated.edges}
            onNodeDrag={snap.onNodeDrag}
            onMoveEnd={viewportMemory.onMoveEnd}
            onNodesChange={onNodesChange}
            onEdgesChange={isReadonly ? undefined : onEdgesChange}
            onConnect={isReadonly ? undefined : onConnect}
            onConnectEnd={isReadonly ? undefined : onConnectEnd}
            onNodeDragStop={onNodeDragStop}
            onNodeDoubleClick={onNodeDoubleClick}
            onNodeContextMenu={isReadonly ? undefined : onNodeContextMenu}
            onEdgeDoubleClick={isReadonly ? undefined : onEdgeDoubleClick}
            onEdgeContextMenu={isReadonly ? undefined : onEdgeContextMenu}
            onReconnect={isReadonly ? undefined : onReconnect}
            onEdgesDelete={isReadonly ? undefined : onEdgesDelete}
            onNodesDelete={isReadonly ? undefined : onNodesDelete}
            onViewportChange={(vp) => setZoomLevel(vp.zoom)}
            nodeTypes={nodeTypes}
            connectionMode={ConnectionMode.Loose}
            nodesDraggable
            nodesConnectable={!isReadonly}
            edgesReconnectable={!isReadonly}
            deleteKeyCode={isReadonly ? null : ["Backspace", "Delete"]}
            defaultEdgeOptions={{
              markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
              style: { strokeWidth: 2, stroke: "var(--hm-border-strong)" },
            }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1} />
            <DiagramControls buttons={false} />
            <DiagramGuides guides={snap.guides} />
            <DiagramTools
              title="画面フロー" fileStem="screen-flow" textKind="screenFlow" api={dv} nodes={nodes} readOnly={isReadonly}
              onMoved={commitMoved} onNodesChange={(fn) => setNodes(fn)} canvasRef={flowCanvasRef}
              edgeKinds={FLOW_EDGE_KINDS} legend={FLOW_LEGEND} groups={flowGroups}
              extraButtons={!isReadonly ? (
                <button type="button" className="dgm-btn" onClick={handleAutoLayout} title="自動配置: 遷移の向きに沿って、画面とグループを左から右へ並べる (グループの中の画面は、枠の中で並べる)" aria-label="自動配置" data-testid="flow-auto-layout"><i className="bi bi-diagram-3" /></button>
              ) : null} />
            <MiniMap
              nodeColor="var(--hm-accent)"
              maskColor="color-mix(in srgb, var(--hm-bg) 70%, transparent)"
              style={{ borderRadius: 8 }}
            />
          </ReactFlow>
        )}

        {isEmpty && (
          <div className="flow-empty-state">
            <EmptyState noun="画面" icon="bi-diagram-3" hint="画面のあいだの遷移 (どの画面からどの画面へ進むか) を、線でつないで描きます。" onCreate={handleOpenAddScreen} createLabel="最初の画面を追加" />
          </div>
        )}
      </div>

      {/* Context Menu */}
      {contextMenu && (
        <div
          className="flow-context-menu"
          style={{ left: contextMenu.x, top: contextMenu.y }}
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.type === "group" ? (
            <>
              <button className="flow-context-menu-item" onClick={() => { handleRenameGroup().catch((err) => reportFailure(err, "グループ名の変更")); }}>
                <i className="bi bi-pencil" /> グループ名を変更
              </button>
              <div className="flow-context-menu-separator" />
              <button className="flow-context-menu-item danger" onClick={() => { handleDeleteGroup().catch((err) => reportFailure(err, "グループの削除")); }}>
                <i className="bi bi-trash" /> グループを削除
              </button>
            </>
          ) : contextMenu.type === "node" ? (
            <>
              <button className="flow-context-menu-item" onClick={handleDesignNode}>
                <i className="bi bi-pencil-square" /> デザインを開く
              </button>
              <button className="flow-context-menu-item" onClick={handleEditNode}>
                <i className="bi bi-gear" /> プロパティ編集
              </button>
              <button className="flow-context-menu-item" onClick={() => { handleDuplicateNode().catch((err) => reportFailure(err, "画面の複製")); }}>
                <i className="bi bi-copy" /> 複製
              </button>
              <button className="flow-context-menu-item" onClick={handleRenameNode} data-testid="flow-node-rename-id-btn">
                <i className="bi bi-pencil-square" /> ID 変更…
              </button>
              {(() => {
                const screen = project?.screens.find((s) => s.id === contextMenu.targetId);
                const groups = project?.groups ?? [];
                if (!screen) return null;
                if (screen.groupId) {
                  return (
                    <>
                      <div className="flow-context-menu-separator" />
                      <button className="flow-context-menu-item" onClick={() => { handleUnassignGroup().catch((err) => reportFailure(err, "グループからの除外")); }}>
                        <i className="bi bi-collection" /> グループから外す
                      </button>
                    </>
                  );
                }
                if (groups.length > 0) {
                  return (
                    <>
                      <div className="flow-context-menu-separator" />
                      {groups.map((g) => (
                        <button key={g.id} className="flow-context-menu-item" onClick={() => { handleAssignGroup(g.id).catch((err) => reportFailure(err, "グループへの割り当て")); }}>
                          <i className="bi bi-collection" /> 「{g.name}」に追加
                        </button>
                      ))}
                    </>
                  );
                }
                return null;
              })()}
              <div className="flow-context-menu-separator" />
              <button className="flow-context-menu-item danger" onClick={() => { handleDeleteNode().catch((err) => reportFailure(err, "画面の削除")); }}>
                <i className="bi bi-trash" /> 削除
              </button>
            </>
          ) : (
            <>
              <button className="flow-context-menu-item" onClick={handleEditEdge}>
                <i className="bi bi-pencil" /> 遷移を編集
              </button>
              <div className="flow-context-menu-separator" />
              <button className="flow-context-menu-item danger" onClick={() => { handleDeleteEdge().catch((err) => reportFailure(err, "画面遷移の削除")); }}>
                <i className="bi bi-trash" /> 遷移を削除
              </button>
            </>
          )}
        </div>
      )}

      {quickLabel && (
        <input
          className="flow-quick-label" style={{ left: quickLabel.x, top: quickLabel.y }} autoFocus placeholder="遷移ラベル (Enter で確定・Esc でスキップ)"
          aria-label="遷移ラベル" data-testid="flow-quick-label"
          onKeyDown={(e) => {
            if (isImeComposing(e)) return;
            if (isPlainEnter(e)) { e.preventDefault(); commitQuickLabel(e.currentTarget.value).catch((err) => reportFailure(err, "画面遷移のラベルの保存")); }
            else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setQuickLabel(null); }
          }}
          onBlur={(e) => { commitQuickLabel(e.currentTarget.value).catch((err) => reportFailure(err, "画面遷移のラベルの保存")); }}
        />
      )}

      {/* Screen Modal */}
      <ScreenEditModal
        open={screenModal.open}
        initial={screenModal.initial}
        title={screenModal.editId ? "画面の編集" : "新しい画面"}
        isCreate={!screenModal.editId}
        submitLabel={screenModal.editId ? "保存" : "作成して図に置く"}
        pageLayouts={screenModal.editId ? pageLayouts : undefined}
        existingScreenIds={project?.screens.map((s) => s.id) ?? []}
        onSave={(data) => { handleScreenSave(data).catch((err) => reportFailure(err, "画面の保存")); }}
        onClose={() => { setScreenModal({ open: false }); setPendingFrom(null); }}
      />

      {/* Edge Modal */}
      {showAddTransition && project && (
        <AddTransitionDialog
          screens={project.screens.filter((sc) => sc.purpose !== "gadget").map((sc) => ({ id: sc.id, name: sc.name }))}
          onAdd={(source, target) => onConnect({ source, target, sourceHandle: "bottom", targetHandle: "top" })}
          onClose={() => setShowAddTransition(false)}
        />
      )}
      <EdgeEditModal
        open={edgeModal.open}
        initial={edgeModal.initial}
        onSave={(data) => { handleEdgeSave(data).catch((err) => reportFailure(err, "画面遷移の保存")); }}
        onDelete={edgeModal.editId ? () => { handleEdgeDeleteFromModal().catch((err) => reportFailure(err, "画面遷移の削除")); } : undefined}
        onClose={() => setEdgeModal({ open: false })}
      />

      {saveConflict && (
        <SaveConflictDialog
          conflict={saveConflict}
          overwriteNotice={overwriteNotice}
          onOverwrite={async () => {
            // P2 fix (#912): flow は backend editSession.save で write skip されるため、
            // 上書き確認後に frontend で persistProject() を先に実行し、saveCommit() で saveHistory を記録する。
            // (persist 失敗時に saveHistory が先行記録される問題を解消)
            // Should-fix (#916 review): project が null なら persist 不能 — dialog を閉じて状態リセット。
            if (!project) {
              onSaveConflictCancel();
              return;
            }
            try {
              // 上書きを選んだ: 画面の遷移と配置は、読んだときの値を添えずに、画面に持っている全体で置き換える (#1831。規約・ER 図の上書きと同じ)
              await persistProject(project, { overwrite: true });
              const commitResult = await saveCommit();
              if (commitResult.failed) return;
              setIsDirty(false);
              isDirtyRef.current = false;
              dismissServerBanner();
              await acknowledgeServerMtime("project");
            } catch (e) {
              console.error("[FlowEditor] save overwrite failed:", e);
            }
          }}
          onCancel={onSaveConflictCancel}
        />
      )}

      {/* #1330: ScreenFlow 起点の Screen rename refactor dialog */}
      {renameTarget && (
        <RenameEntityDialog
          entityType="screen"
          currentId={renameTarget.id}
          currentName={renameTarget.name}
          existingIds={project?.screens.map((s) => s.id) ?? []}
          fetchExistingIds={async () => {
            const project = await loadProject();
            return (project.screens ?? []).map((s) => s.id);
          }}
          onClose={() => setRenameTarget(null)}
          onSuccess={(newId, operationId, extra) => {
            const target = renameTarget;
            // Codex Round 1 Should-fix: toast key 用に newId を先に固定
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
              // #1330: Flow 起点 → 新 design tab を開かず ScreenFlow 画面に留まる
              skipOpenNewTab: true,
              originRoute: () => "/screen/flow",
            });
            // node graph を新 id で reload
            loadProject().then((p) => {
              setProject(p);
              setNodes((nds) => nds.map((n) => n.id === target.id
                ? { ...n, id: newId, data: { ...n.data, id: newId } as RFNode["data"] }
                : n));
              setEdges((eds) => eds.map((e) => ({
                ...e,
                source: e.source === target.id ? newId : e.source,
                target: e.target === target.id ? newId : e.target,
              })));
            }).catch((err) => reportFailure(err, "画面フローの読み込み"));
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
            const oldId = renameUndoToast.newId;
            const newId = renameUndoToast.oldId;
            // undo: newId(=元 oldId) を toast key に切替
            setRenamedToastNewId(newId);
            handleRenameSuccess({
              entityType: "screen",
              oldId,
              newId,
              label: newId,
              navigate,
              wsPath,
              wsId,
              skipOpenNewTab: true,
              originRoute: () => "/screen/flow",
            });
            loadProject().then((p) => {
              setProject(p);
              setNodes((nds) => nds.map((n) => n.id === oldId
                ? { ...n, id: newId, data: { ...n.data, id: newId } as RFNode["data"] }
                : n));
              setEdges((eds) => eds.map((e) => ({
                ...e,
                source: e.source === oldId ? newId : e.source,
                target: e.target === oldId ? newId : e.target,
              })));
            }).catch((err) => reportFailure(err, "画面フローの読み込み"));
            setRenameUndoToast(null);
            setRenamedToastNewId("");
          }}
          onDismiss={() => { setRenameUndoToast(null); setRenamedToastNewId(""); }}
        />
      )}
    </div>
  );
}

export function FlowEditor() {
  return (
    <ReactFlowProvider>
      <FlowEditorInner />
    </ReactFlowProvider>
  );
}
