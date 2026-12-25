import { useState, useEffect, useCallback, useMemo, useRef, useId } from "react";
import { useNavigate } from "react-router-dom";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
import { useSessionUrlSync } from "../../hooks/useSessionUrlSync";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  MiniMap,
  useNodesState,
  useEdgesState,
  useReactFlow,
  getNodesBounds,
  useStoreApi,
  type Edge as RFEdge,
  type Node as RFNode,
  type NodeMouseHandler,
  type Connection,
  ConnectionMode,
  MarkerType,
  BackgroundVariant,
} from "@xyflow/react";
import { DiagramControls } from "../common/DiagramControls";
import { ServerChangeBanner } from "../common/ServerChangeBanner";
import { DiagramTools, type LegendItem } from "../common/DiagramTools";
import { DiagramGuides } from "../common/DiagramGuides";
import { useDiagramView, useViewportMemory } from "../../hooks/useDiagramView";
import { useSnapGuides } from "../../hooks/useSnapGuides";
import { fingerprint, type DiagramConfig } from "../../utils/diagramView";
import { diagramToPngDataUrl, downloadDataUrl } from "../../utils/diagramExport";
import { columnTypeMismatch } from "../../utils/columnTypeCompat";
import "@xyflow/react/dist/style.css";

import ErTableNodeComponent, { type ErTableNodeData } from "./ErTableNode";
import { TableSubToolbar } from "./TableSubToolbar";
import type { Table, ErLayout, LogicalRelation, PhysicalName, DisplayName, LocalId, TableId } from "../../types/v3";
import { CARDINALITY_LABELS, type ErCardinality } from "../../utils/erUtils";
import { loadAllTables, loadTable, createTable } from "../../store/tableStore";
import { clearErLayoutPreview, loadErLayout, loadErLayoutCanonical, peekErLayout, saveErLayoutCanonical, saveErLayoutPreview } from "../../store/erLayoutStore";
import { overwriteLossNotice } from "../../utils/overwriteLoss";
import { loadProject } from "../../store/flowStore";
import { getAllRelations, autoLayout, generateErMermaid, pickEdgeSides } from "../../utils/erUtils";
import { generateSpecJson } from "../../utils/specExporter";
import { mcpBridge } from "../../mcp/mcpBridge";
import { sendDraftUpdate } from "../../utils/draftUpdate";
import { generateUUID } from "../../utils/uuid";
import { useUndoKeyboard } from "../../hooks/useUndoKeyboard";
import { useSaveShortcut } from "../../hooks/useSaveShortcut";
import { useEditSession } from "../../hooks/useEditSession";
import { EntityIdInput, type EntityIdValidationState } from "../common/EntityIdInput";
import { createWithTemporaryId, EntityIdTakenError } from "../common/createWithTemporaryId";
import { EditSessionDropdown } from "../editing/EditSessionDropdown";
import { SaveConflictDialog } from "../editing/SaveConflictDialog";
import "../../styles/er.css";
import { reportFailure, runReporting } from "../../utils/failureToast";
import { useKeyboardNodeMove } from "../../hooks/useKeyboardNodeMove";
import { EmptyState } from "../common/EmptyState";
import { isImeComposing } from "../../utils/imeKeys";
import { SearchableSelect } from "../common/SearchableSelect";
import { asciiFieldProps } from "../../utils/fieldNormalize";
import { showToast } from "../../utils/toast";
import { LoadingBlock } from "../common/LoadingBlock";
import { useFocusTrap } from "../../hooks/useFocusTrap";

const nodeTypes = { erTableNode: ErTableNodeComponent };

const ER_EDGE_KINDS = [{ id: "physical", label: "物理リレーション (外部キー)" }, { id: "logical", label: "論理リレーション" }];
const ER_LEGEND: LegendItem[] = [
  { kind: "line", label: "物理リレーション (外部キー制約のあるつながり)" },
  { kind: "dashed", label: "論理リレーション (設計上のつながり。制約は無い)" },
  { kind: "icon", icon: "bi-key-fill", label: "主キー" },
  { kind: "icon", icon: "bi-link-45deg", label: "外部キー" },
  { kind: "box", label: "テーブル (ダブルクリック / Enter で編集画面。カラムの行の端から線を引くとカラム間のリレーション)" },
];

function ErDiagramInner() {
  const navigate = useNavigate();
  const { wsPath, wsId } = useWorkspacePath();
  const { fitView, setViewport } = useReactFlow();
  const rfStore = useStoreApi();
  const [nodes, setNodes, onNodesChange] = useNodesState<RFNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<RFEdge>([]);
  const [projectName, setProjectName] = useState("ワークスペース");
  const [tables, setTables] = useState<Table[]>([]);
  const [layout, setLayout] = useState<ErLayout | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [showAddRelation, setShowAddRelation] = useState(false);
  const [pendingConnection, setPendingConnection] = useState<{ sourceTableId: string; targetTableId: string; sourceColumnId?: string; targetColumnId?: string } | null>(null);
  const [showExport, setShowExport] = useState(false);
  const [showAddTable, setShowAddTable] = useState(false);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const layoutRef = useRef<ErLayout | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const sessionId = mcpBridge.getSessionId();
  const viewportMemory = useViewportMemory(`er:${wsId ?? "default"}`);
  const firstFitDone = useRef(false);

  const { syncSessionToUrl, initialEditSessionId } = useSessionUrlSync({
    resourceType: "er-layout",
    resourceId: "singleton",
  });

  const {
    editSession,
    mode,
    actions,
    attach,
    takeOver,
    saveCheckConflict,
    saveCommit,
    saveConflict,
    onSaveConflictCancel,
  } = useEditSession({
    resourceType: "er-layout",
    resourceId: "singleton",
    sessionId,
    editSessionId: initialEditSessionId,
  });

  const isReadonly = mode.kind !== "editing";

  // 上書き確認の窓に、上書きすると消える、ほかで足されたテーブルの位置・関連を出す (#1831)
  // どの上書き確認の知らせか (別の確認には、前の確認の知らせを出さない)
  const [overwriteNoticeOf, setOverwriteNoticeOf] = useState<{ conflict: unknown; text: string | null } | null>(null);
  const overwriteNotice = overwriteNoticeOf && overwriteNoticeOf.conflict === saveConflict ? overwriteNoticeOf.text : null;
  useEffect(() => {
    if (!saveConflict) return;
    let alive = true;
    peekErLayout().then((cur) => {
      if (!alive || !cur) return;
      const local = layoutRef.current;
      setOverwriteNoticeOf({ conflict: saveConflict, text: overwriteLossNotice([
        { label: "テーブルの位置", current: Object.keys(cur.positions ?? {}), local: Object.keys(local?.positions ?? {}) },
        { label: "外部キーの無い関連", current: (cur.logicalRelations ?? []).map((r) => r.id), local: (local?.logicalRelations ?? []).map((r) => r.id) },
      ]) });
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [saveConflict]);

  // Undo/Redo スタック（レイアウト変更のみ対象）
  const undoStackRef = useRef<ErLayout[]>([]);
  const redoStackRef = useRef<ErLayout[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);

  const pushLayoutUndo = useCallback(() => {
    if (!layoutRef.current) return;
    undoStackRef.current = [...undoStackRef.current, JSON.parse(JSON.stringify(layoutRef.current))].slice(-50);
    redoStackRef.current = [];
    setCanUndo(true);
    setCanRedo(false);
  }, []);

  const persistLayoutChange = useCallback((ly: ErLayout) => {
    saveErLayoutPreview(ly);
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      if (!isReadonly && editSession?.id) {
        sendDraftUpdate(editSession.id, ly).catch((err) => reportFailure(err, "下書きの保存"));
      }
    }, 300);
  }, [editSession, isReadonly]);

  const handleUndo = useCallback(() => {
    if (undoStackRef.current.length === 0) return;
    if (layoutRef.current) {
      redoStackRef.current = [...redoStackRef.current, JSON.parse(JSON.stringify(layoutRef.current))];
    }
    const prev = undoStackRef.current[undoStackRef.current.length - 1];
    undoStackRef.current = undoStackRef.current.slice(0, -1);
    layoutRef.current = prev;
    setLayout({ ...prev });
    persistLayoutChange(prev);
    setCanUndo(undoStackRef.current.length > 0);
    setCanRedo(true);
  }, [persistLayoutChange]);

  const handleRedo = useCallback(() => {
    if (redoStackRef.current.length === 0) return;
    if (layoutRef.current) {
      undoStackRef.current = [...undoStackRef.current, JSON.parse(JSON.stringify(layoutRef.current))];
    }
    const next = redoStackRef.current[redoStackRef.current.length - 1];
    redoStackRef.current = redoStackRef.current.slice(0, -1);
    layoutRef.current = next;
    setLayout({ ...next });
    persistLayoutChange(next);
    setCanUndo(true);
    setCanRedo(redoStackRef.current.length > 0);
  }, [persistLayoutChange]);

  useUndoKeyboard(handleUndo, handleRedo);

  // Load data
  useEffect(() => {
    mcpBridge.startWithoutEditor();
    (async () => {
      const p = await loadProject();
      setProjectName(p.name);
      // 全テーブルを 1 回の問い合わせでまとめて読む (1 件ずつ尋ねると、テーブルの数だけ往復する)
      setTables(await loadAllTables());
      const ly = await loadErLayout();
      setLayout(ly);
      layoutRef.current = ly;
      setIsLoading(false);
    })();
  }, []);

  // Build nodes and edges when data changes
  useEffect(() => {
    if (isLoading || tables.length === 0) return;

    const positions = layout?.positions ?? {};
    const needsAutoLayout = tables.some((t) => !positions[t.id]);

    let finalPositions = positions;
    if (needsAutoLayout) {
      const relations = getAllRelations(tables, layout);
      const autoPos = autoLayout(tables, relations);
      finalPositions = { ...autoPos, ...positions };
    }

    const rfNodes: RFNode[] = tables.map((t) => ({
      id: t.id,
      type: "erTableNode",
      position: finalPositions[t.id] ?? { x: 0, y: 0 },
      data: {
        tableId: t.id,
        physicalName: t.physicalName,
        name: t.name,
        category: t.category,
        columns: t.columns,
      } satisfies ErTableNodeData,
    }));
    // 位置を動かして作り直しても、選んでいるテーブルは選んだまま (整列・等間隔のあとも、続けて操作できる)
    setNodes((prev) => { const sel = new Set(prev.filter((n) => n.selected).map((n) => n.id)); return sel.size ? rfNodes.map((n) => (sel.has(n.id) ? { ...n, selected: true } : n)) : rfNodes; });

    const relations = getAllRelations(tables, layout);
    const rfEdges: RFEdge[] = relations.map((rel) => {
      const sides = pickEdgeSides(
        finalPositions[rel.sourceTableId] ?? { x: 0, y: 0 },
        finalPositions[rel.targetTableId] ?? { x: 0, y: 0 },
        rel.sourceTableId === rel.targetTableId,
      );
      return {
      id: rel.id,
      source: rel.sourceTableId,
      target: rel.targetTableId,
      sourceHandle: sides.sourceHandle,
      targetHandle: sides.targetHandle,
      label: rel.sourceColumnName || rel.label || "",
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
      style: {
        strokeWidth: 2,
        stroke: rel.physical ? "#64748b" : "#7c6bff",
        strokeDasharray: rel.physical ? undefined : "6 4",
      },
      labelStyle: { fontSize: 11, fill: rel.physical ? "var(--hm-fg-muted)" : "var(--hm-accent)" },
      labelBgStyle: { fill: "var(--hm-surface)", fillOpacity: 0.95 },
      labelBgPadding: [6, 4] as [number, number],
      labelBgBorderRadius: 4,
      data: { physical: rel.physical, cardinality: rel.cardinality },
    };
    });
    setEdges(rfEdges);

    // 最初に開いたときだけ、前に見ていた位置へ (覚えていなければ全体を収める)。動かすたびに全体へ戻さない
    if (!firstFitDone.current) {
      firstFitDone.current = true;
      setTimeout(() => {
        const { width, height } = rfStore.getState();
        viewportMemory.restoreOrFit(setViewport, () => fitView({ padding: 0.3, maxZoom: 1, duration: 200 }), { bounds: getNodesBounds(rfNodes), size: { width, height } });
      }, 100);
    }
  }, [isLoading, tables, layout, setNodes, setEdges, fitView, setViewport, viewportMemory, rfStore]);

  useEffect(() => {
    if (mode.kind === "editing" && editSession?.id && layoutRef.current) {
      sendDraftUpdate(editSession.id, layoutRef.current).catch((err) => reportFailure(err, "下書きの保存"));
    }
  }, [mode.kind, editSession?.id]);

  // AI (MCP) などが ER 図の配置を書いたとき (#1804): 閲覧中なら読み直す。編集中なら帯で知らせる (保存のときは上書き確認が出る。黙って消さない)
  const [serverChanged, setServerChanged] = useState(false);
  const modeKindRef = useRef(mode.kind);
  useEffect(() => { modeKindRef.current = mode.kind; }, [mode.kind]);
  useEffect(() => mcpBridge.onBroadcast("erLayoutChanged", () => {
    if (modeKindRef.current === "editing") { setServerChanged(true); return; }
    loadErLayoutCanonical().then((ly) => { layoutRef.current = ly; setLayout(ly); }).catch((err) => reportFailure(err, "ER 図の読み直し"));
  }), []);
  const handleServerReload = useCallback(async () => {
    // 帯の「再読み込み」: 人の編集中の配置を捨てて、いまの配置を読む (人が選んだときだけ)
    clearErLayoutPreview();
    const ly = await loadErLayoutCanonical();
    layoutRef.current = ly;
    setLayout(ly);
    const esId = editSession?.id;
    if (esId) await sendDraftUpdate(esId, ly);
    setServerChanged(false);
  }, [editSession]);

  useEffect(() => {
    if (mode.kind !== "viewer" || !editSession?.payload) return;
    const next = editSession.payload as ErLayout;
    layoutRef.current = next;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- viewer mode mirrors an externally supplied edit-session payload.
    setLayout({ ...next });
  }, [mode.kind, editSession?.payload]);

  const dragStartedRef = useRef(false);
  const onNodeDragStart = useCallback(() => {
    if (!dragStartedRef.current) {
      pushLayoutUndo();
      dragStartedRef.current = true;
    }
  }, [pushLayoutUndo]);

  const nodesRef = useRef<RFNode[]>([]);
  const snap = useSnapGuides(() => nodesRef.current, !isReadonly);
  const onNodeDragStop = useCallback((e: React.MouseEvent | MouseEvent | TouchEvent, dragged: RFNode) => {
    dragStartedRef.current = false;
    // ほかのテーブルの端・中央にそろっていれば、その位置に吸い付かせる (Shift を押していたら、そのまま)
    const at = snap.finish(dragged, (e as MouseEvent).shiftKey);
    const node = at.x === dragged.position.x && at.y === dragged.position.y ? dragged : { ...dragged, position: at };
    if (node !== dragged) setNodes((nds) => nds.map((n) => (n.id === node.id ? { ...n, position: at } : n)));
    const current = layoutRef.current ?? { positions: {} as Record<string, { x: number; y: number }>, logicalRelations: [] as LogicalRelation[], updatedAt: new Date().toISOString() as never };
    const ly = {
      ...current,
      positions: {
        ...current.positions,
        [node.id]: { x: Math.round(node.position.x), y: Math.round(node.position.y) },
      },
    };
    layoutRef.current = ly;
    setLayout({ ...ly });
    persistLayoutChange(ly);
  }, [persistLayoutChange, snap, setNodes]);

  // 矢印キー・整列・等間隔で動かしたテーブルの位置を、保存へ回す (React Flow は、キーでの移動を onNodeDragStop に通知しない)
  const nodesForKeyboardRef = useRef(nodes);
  useEffect(() => { nodesForKeyboardRef.current = nodes; nodesRef.current = nodes; });
  const commitMoved = (moved: RFNode[]) => {
    pushLayoutUndo();
    const current = layoutRef.current ?? { positions: {} as Record<string, { x: number; y: number }>, logicalRelations: [] as LogicalRelation[], updatedAt: new Date().toISOString() as never };
    const positions = { ...current.positions };
    for (const n of moved) positions[n.id] = { x: Math.round(n.position.x), y: Math.round(n.position.y) };
    const ly = { ...current, positions };
    layoutRef.current = ly;
    setLayout({ ...ly });
    persistLayoutChange(ly);
  };
  const onCanvasKeyUp = useKeyboardNodeMove<RFNode>(() => nodesForKeyboardRef.current, commitMoved, !isReadonly);

  // 図の見え方 (検索・強調・絞り込み・線の形・カラム表示・基準との差分)
  const diagramConfig = useMemo<DiagramConfig>(() => ({
    textsOf: (n) => { const d = n.data as unknown as ErTableNodeData; return [n.id, d.physicalName, d.name, d.category ?? ""]; },
    kindOfEdge: (e) => ((e.data as { physical?: boolean } | undefined)?.physical ? "physical" : "logical"),
    fingerprintOf: (n) => { const d = n.data as unknown as ErTableNodeData; return fingerprint(JSON.stringify([d.physicalName, d.name, d.category, d.columns.map((c) => [c.id, c.physicalName, c.dataType, c.length, c.scale, c.primaryKey])])); },
    labelOf: (n) => { const d = n.data as unknown as ErTableNodeData; return `テーブル ${d.name} (${d.physicalName})。Enter で編集画面を開く`; },
  }), []);
  const dv = useDiagramView(`er:${wsId ?? "default"}`, nodes, edges, diagramConfig);

  // Double click to navigate to table editor
  const onNodeDoubleClick: NodeMouseHandler = useCallback((_event, node) => {
    navigate(wsPath(`/table/edit/${node.id}`));
  }, [navigate, wsPath]);

  // キーボード: フォーカスのあるテーブル (ノード) で Enter = 編集画面を開く (ダブルクリックの代わり)
  const onCanvasKeyDown = useCallback((e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key !== "Enter" || isImeComposing(e)) return;
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea, select, button")) return;
    const id = t.closest(".react-flow__node")?.getAttribute("data-id");
    if (id) { e.preventDefault(); navigate(wsPath(`/table/edit/${id}`)); }
  }, [navigate, wsPath]);

  // Handle drag-to-connect: open logical relation modal pre-filled
  const onConnect = useCallback((connection: Connection) => {
    if (isReadonly) return;
    if (!connection.source || !connection.target) return;
    if (connection.source === connection.target) return;
    // カラムの行のつまみ (col:<カラム ID>) からつないだときは、カラムも入れておく
    const colOf = (h: string | null | undefined) => (h && h.startsWith("col:") ? h.slice(4) : undefined);
    setPendingConnection({
      sourceTableId: connection.source,
      targetTableId: connection.target,
      sourceColumnId: colOf(connection.sourceHandle),
      targetColumnId: colOf(connection.targetHandle),
    });
    setShowAddRelation(true);
  }, [isReadonly]);

  // Auto layout
  const handleAutoLayout = useCallback(() => {
    pushLayoutUndo();
    const relations = getAllRelations(tables, layout);
    const autoPos = autoLayout(tables, relations);
    const current = layoutRef.current ?? { positions: {} as Record<string, { x: number; y: number }>, logicalRelations: [] as LogicalRelation[], updatedAt: new Date().toISOString() as never };
    const ly = { ...current, positions: autoPos };
    layoutRef.current = ly;
    setLayout({ ...ly });
    persistLayoutChange(ly);

    setNodes((nds) => nds.map((n) => ({
      ...n,
      position: autoPos[n.id] ?? n.position,
    })));
    setTimeout(() => fitView({ padding: 0.3, maxZoom: 1, duration: 300 }), 50);
  }, [tables, layout, setNodes, fitView, persistLayoutChange, pushLayoutUndo]);

  // Add logical relation
  const handleAddLogicalRelation = useCallback((rel: Omit<LogicalRelation, "id">) => {
    if (isReadonly) return;
    pushLayoutUndo();
    // LocalId pattern: 開始は英数字、内部は - / _ 可。"lr-<short>" 形式で採番。
    const short = generateUUID().split("-")[0];
    const current = layoutRef.current ?? { positions: {}, logicalRelations: [], updatedAt: new Date().toISOString() as never };
    const ly = {
      ...current,
      logicalRelations: [
        ...(current.logicalRelations ?? []),
        { ...rel, id: `lr-${short}` as LocalId },
      ],
    };
    layoutRef.current = ly;
    setLayout({ ...ly });
    persistLayoutChange(ly);
    setShowAddRelation(false);
  }, [isReadonly, persistLayoutChange, pushLayoutUndo]);

  // Remove logical relation
  const handleRemoveEdge = useCallback((edgeId: string) => {
    if (isReadonly) return;
    pushLayoutUndo();
    const ly = layoutRef.current;
    if (!ly?.logicalRelations) return;
    ly.logicalRelations = ly.logicalRelations.filter((r) => r.id !== edgeId);
    layoutRef.current = ly;
    setLayout({ ...ly });
    persistLayoutChange(ly);
  }, [isReadonly, persistLayoutChange, pushLayoutUndo]);

  // Add table from ER diagram
  // RFC #1284 / #1329: kebab-case id を modal で受け取って createTable に渡す (UUID 形式禁止)。
  const handleAddTable = useCallback(async (physicalName: string, displayName: string, id: string, category: string | undefined, renumber: boolean) => {
    if (isReadonly) return;
    // 作るときだけの保存で作る。「仮の ID を付ける」の ID が先に使われていたら、次の番号で作り直す (打った ID は変えない #1763)
    const { result: table } = await createWithTemporaryId({
      id, kind: "table", renumber,
      existingIds: async () => ((await loadProject()).tables ?? []).map((t) => String(t.id)),
      create: (tid) => createTable(physicalName as PhysicalName, displayName as DisplayName, "", category, { id: tid, createOnly: true }),
    });
    const newTable = await loadTable(table.id);
    if (newTable) {
      setTables((prev) => [...prev, newTable]);
    }
    setShowAddTable(false);
  }, [isReadonly]);

  const handleSave = useCallback(async () => {
    if (isReadonly || !layoutRef.current) return;
    if (saveTimerRef.current) {
      clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    if (editSession?.id) {
      await sendDraftUpdate(editSession.id, layoutRef.current);
    }
    const checkResult = await saveCheckConflict();
    if (checkResult.conflicted || checkResult.failed) return;
    await saveErLayoutCanonical(layoutRef.current);
    const commitResult = await saveCommit();
    if (commitResult.failed) return;
  }, [editSession, isReadonly, saveCheckConflict, saveCommit]);

  const handleDiscard = useCallback(async () => {
    await actions.discard();
    clearErLayoutPreview();
    const ly = await loadErLayoutCanonical();
    layoutRef.current = ly;
    setLayout(ly);
    undoStackRef.current = [];
    redoStackRef.current = [];
    setCanUndo(false);
    setCanRedo(false);
  }, [actions]);

  useSaveShortcut(() => {
    if (!isReadonly) runReporting(handleSave, "ER 図の保存");
  });

  // Export Mermaid
  const handleExportMermaid = useCallback(() => {
    const relations = getAllRelations(tables, layout);
    const mermaid = generateErMermaid(tables, relations);
    navigator.clipboard.writeText(mermaid);
    setShowExport(false);
  }, [tables, layout]);

  // Export Spec JSON (AI向け統合仕様書)
  const handleExportSpecJson = useCallback(async () => {
    setShowExport(false);
    const project = await loadProject();
    const spec = generateSpecJson(project, tables, layout);
    const json = JSON.stringify(spec, null, 2);
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${projectName}_spec.json`;
    a.click();
    URL.revokeObjectURL(url);
  }, [projectName, tables, layout]);

  // Export PNG (図の全体。表示している範囲だけではない)
  const handleExportPng = useCallback(async () => {
    setShowExport(false);
    const root = canvasRef.current?.querySelector(".react-flow") as HTMLElement | null;
    if (!root) return;
    const visible = nodesRef.current.filter((n) => !n.hidden);
    if (visible.length === 0) return;
    try {
      downloadDataUrl(`${projectName}_er.png`, await diagramToPngDataUrl(root, getNodesBounds(visible)));
    } catch (e) { reportFailure(e, "ER 図の画像の書き出し"); }
  }, [projectName]);

  if (isLoading) {
    return (
      <div className="er-diagram-page">
        <TableSubToolbar />
        <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", color: "var(--hm-fg-muted)" }}>
          <LoadingBlock what="ER 図" />
        </div>
      </div>
    );
  }

  return (
    <div className="er-diagram-page">
      <h1 className="visually-hidden">ER 図</h1>
      <TableSubToolbar />
      {serverChanged && mode.kind === "editing" && (
        <ServerChangeBanner onReload={() => { handleServerReload().catch((err) => reportFailure(err, "ER 図の読み直し")); }} onDismiss={() => setServerChanged(false)} />
      )}
      <div className="edit-mode-toolbar edit-mode-toolbar--readonly" style={{ justifyContent: "flex-end" }}>
        {mode.kind === "editing" && (
          <>
            <button type="button" className="btn btn-success btn-sm" onClick={() => { runReporting(handleSave, "ER 図の保存"); }}>
              <i className="bi bi-check-lg me-1" /> 保存
            </button>
            <button type="button" className="btn btn-outline-secondary btn-sm" onClick={() => { handleDiscard().catch((err) => reportFailure(err, "ER 図の破棄")); }}>
              <i className="bi bi-x-lg me-1" /> 破棄
            </button>
          </>
        )}
        <EditSessionDropdown
          resourceType="er-layout"
          resourceId="singleton"
          currentMode={mode}
          currentSessionId={sessionId}
          onStartEditing={() => { void actions.startEditing(); }}
          onViewerAttached={syncSessionToUrl}
          onAttachAsView={attach}
          onTakeOver={takeOver}
        />
      </div>

      <div className="er-diagram-canvas" ref={canvasRef}>
        {tables.length === 0 ? (
          <div style={{ flex: 1, display: "flex", alignItems: "center", justifyContent: "center", height: "100%" }}>
            <EmptyState noun="テーブル定義" icon="bi-diagram-3" hint="テーブルを定義すると、ここに ER 図が描かれます。" onCreate={() => navigate(wsPath("/table/list"))} createLabel="テーブル設計へ" />
          </div>
        ) : (
          <ReactFlow
            onKeyUp={onCanvasKeyUp}
            onKeyDown={onCanvasKeyDown}
            nodes={dv.decorated.nodes}
            edges={dv.decorated.edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            nodeTypes={nodeTypes}
            onNodeDragStart={onNodeDragStart}
            onNodeDrag={snap.onNodeDrag}
            onMoveEnd={viewportMemory.onMoveEnd}
            onNodeDragStop={onNodeDragStop}
            onNodeDoubleClick={onNodeDoubleClick}
            onConnect={onConnect}
            connectionMode={ConnectionMode.Loose}
            onEdgeDoubleClick={(_e, edge) => {
              if (isReadonly) return;
              if (!(edge.data as { physical?: boolean })?.physical) {
                // 取り消せる削除は、確認を出さずに実行する (UI 改善提案 第 5 弾 #87)
                handleRemoveEdge(edge.id);
                showToast("論理リレーションを削除しました (Ctrl+Z で戻せます)", "info");
              }
            }}
            deleteKeyCode={[]}
            nodesConnectable={!isReadonly}
            defaultEdgeOptions={{
              markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
              style: { strokeWidth: 2, stroke: "var(--hm-border-strong)" },
            }}
          >
            <Background variant={BackgroundVariant.Dots} gap={20} size={1} />
            <DiagramControls />
            <DiagramGuides guides={snap.guides} />
            <DiagramTools
              title="ER 図" fileStem="er-diagram" textKind="er" api={dv} nodes={nodes} readOnly={isReadonly}
              onMoved={commitMoved} onNodesChange={(fn) => setNodes(fn)} canvasRef={canvasRef}
              edgeKinds={ER_EDGE_KINDS} legend={ER_LEGEND} columnModes />
            <MiniMap
              nodeColor="var(--hm-accent)"
              maskColor="color-mix(in srgb, var(--hm-bg) 70%, transparent)"
              style={{ borderRadius: 8 }}
            />
          </ReactFlow>
        )}
      </div>

      {/* Toolbar */}
      <div className="er-toolbar">
        <div className="er-toolbar-group">
          <button className="tbl-btn tbl-btn-ghost tbl-btn-sm" onClick={handleUndo} disabled={!canUndo} title="元に戻す (Ctrl+Z)">
            <i className="bi bi-arrow-counterclockwise" />
          </button>
          <button className="tbl-btn tbl-btn-ghost tbl-btn-sm" onClick={handleRedo} disabled={!canRedo} title="やり直し (Ctrl+Y)">
            <i className="bi bi-arrow-clockwise" />
          </button>
          <button className="tbl-btn tbl-btn-ghost tbl-btn-sm" onClick={handleAutoLayout} title="自動配置">
            <i className="bi bi-grid-3x3-gap" /> 自動配置
          </button>
          <button className="tbl-btn tbl-btn-ghost tbl-btn-sm" onClick={() => fitView({ padding: 0.3, maxZoom: 1, duration: 300 })} title="全体表示">
            <i className="bi bi-arrows-fullscreen" /> 全体表示
          </button>
        </div>
        <div className="er-toolbar-sep" />
        <button
          className="tbl-btn tbl-btn-primary tbl-btn-sm"
          onClick={() => setShowAddTable(true)}
          disabled={isReadonly}
          title="テーブル追加"
        >
          <i className="bi bi-plus-lg" /> テーブル追加
        </button>
        <button
          className="tbl-btn tbl-btn-ghost tbl-btn-sm"
          onClick={() => setShowAddRelation(true)}
          disabled={isReadonly}
          title="リレーション追加"
        >
          <i className="bi bi-link-45deg" /> リレーション追加
        </button>
        <div className="er-toolbar-sep" />
        <div style={{ position: "relative" }}>
          <button className="tbl-btn tbl-btn-ghost tbl-btn-sm" onClick={() => setShowExport(!showExport)}>
            <i className="bi bi-download" /> エクスポート
          </button>
          {showExport && (
            <div className="er-export-menu">
              <button onClick={handleExportSpecJson}>
                <i className="bi bi-filetype-json" /> 統合仕様書 (JSON)
              </button>
              <button onClick={handleExportMermaid}>
                <i className="bi bi-clipboard" /> Mermaid をコピー
              </button>
              <button onClick={handleExportPng}>
                <i className="bi bi-image" /> PNG ダウンロード
              </button>
            </div>
          )}
        </div>
        <span className="er-toolbar-info">
          {tables.length} テーブル / {edges.length} リレーション
          <span style={{ marginLeft: 8, fontSize: 11, color: "var(--hm-fg-faint)" }}>ダブルクリックでテーブル編集</span>
        </span>
      </div>

      {/* Add Table Modal */}
      {showAddTable && (
        <AddTableFromErModal
          existingIds={tables.map((t) => t.id)}
          onAdd={handleAddTable}
          onClose={() => setShowAddTable(false)}
        />
      )}

      {saveConflict && (
        <SaveConflictDialog
          conflict={saveConflict}
          overwriteNotice={overwriteNotice}
          onOverwrite={async () => {
            if (!layoutRef.current) {
              onSaveConflictCancel();
              return;
            }
            // 上書きを選んだ: 読んだときの全体を添えず、人の配置 (画面に持っている全体) で置き換える
            await saveErLayoutCanonical(layoutRef.current, { overwrite: true });
            await saveCommit();
          }}
          onCancel={onSaveConflictCancel}
        />
      )}

      {/* Add Logical Relation Modal */}
      {showAddRelation && (
        <AddRelationModal
          tables={tables}
          initialSourceTableId={pendingConnection?.sourceTableId}
          initialTargetTableId={pendingConnection?.targetTableId}
          initialSourceColumnId={pendingConnection?.sourceColumnId}
          initialTargetColumnId={pendingConnection?.targetColumnId}
          onAdd={handleAddLogicalRelation}
          onClose={() => { setShowAddRelation(false); setPendingConnection(null); }}
        />
      )}
    </div>
  );
}

export function ErDiagram() {
  return (
    <ReactFlowProvider>
      <ErDiagramInner />
    </ReactFlowProvider>
  );
}

// ── 論理リレーション追加モーダル ──────────────────────────────────────────

/** テスト (Esc の扱い #1762) からも使う */
export function AddRelationModal({
  tables, initialSourceTableId, initialTargetTableId, initialSourceColumnId, initialTargetColumnId, onAdd, onClose,
}: {
  tables: Table[];
  initialSourceTableId?: string;
  initialTargetTableId?: string;
  initialSourceColumnId?: string;
  initialTargetColumnId?: string;
  onAdd: (rel: Omit<LogicalRelation, "id">) => void;
  onClose: () => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, true, onClose);
  const [srcTableId, setSrcTableId] = useState(initialSourceTableId ?? "");
  const [srcColId, setSrcColId] = useState(initialSourceColumnId ?? "");
  const [tgtTableId, setTgtTableId] = useState(initialTargetTableId ?? "");
  const [tgtColId, setTgtColId] = useState(() => {
    if (initialTargetColumnId) return initialTargetColumnId;
    if (initialTargetTableId) {
      const tgt = tables.find((t) => t.id === initialTargetTableId);
      const pk = tgt?.columns.find((c) => c.primaryKey);
      return pk?.id ?? "";
    }
    return "";
  });
  const [cardinality, setCardinality] = useState<ErCardinality>("one-to-many");
  const [label, setLabel] = useState("");

  const srcTable = tables.find((t) => t.id === srcTableId);
  const tgtTable = tables.find((t) => t.id === tgtTableId);
  const hasColumns = srcTable && srcTable.columns.length > 0 && tgtTable && tgtTable.columns.length > 0;
  // カラムを両方選んでいて、型が合わないときは知らせる (追加はできる)
  const srcCol = srcTable?.columns.find((c) => c.id === srcColId);
  const tgtCol = tgtTable?.columns.find((c) => c.id === tgtColId);
  const typeWarning = srcCol && tgtCol ? columnTypeMismatch(srcCol, tgtCol) : null;

  const handleSubmit = () => {
    if (!srcTableId || !tgtTableId) return;
    onAdd({
      sourceTableId: srcTableId as TableId,
      sourceColumnId: (srcColId || undefined) as LocalId | undefined,
      targetTableId: tgtTableId as TableId,
      targetColumnId: (tgtColId || undefined) as LocalId | undefined,
      cardinality,
      label: label.trim() || undefined,
    });
  };

  return (
    <div className="tbl-modal-overlay" onClick={onClose}>
      <div ref={dialogRef} className="er-relation-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(e) => e.stopPropagation()}>
        <div className="tbl-modal-title" id={titleId}>
          <i className="bi bi-link-45deg" /> リレーション追加
        </div>
        <p style={{ fontSize: 12, color: "var(--hm-fg-muted)", marginBottom: 16 }}>
          テーブル間の関連をER図に追加します（点線で表示）。カラムは後から設定できます。
        </p>

        {/* メモ欄（目立つ位置に配置） */}
        <label className="tbl-field" style={{ marginBottom: 16 }}>
          <span><i className="bi bi-chat-left-text" /> メモ（リレーションの説明）</span>
          <input
            type="text"
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="例: 顧客は複数の注文を持つ"
            autoFocus
            style={{ fontSize: 14, padding: "8px 10px" }}
          />
        </label>

        <div className="er-relation-row">
          <div style={{ flex: 1 }}>
            <label className="tbl-field">
              <span>参照元テーブル（多側 / FK側）</span>
              <SearchableSelect value={srcTableId} onChange={(v) => { setSrcTableId(v); setSrcColId(""); }} emptyLabel="選択..."
                options={tables.map((t) => ({ value: t.id, label: t.physicalName, hint: t.name }))} historyKey="table" ariaLabel="参照元テーブル" />
            </label>
            {hasColumns && (
              <label className="tbl-field">
                <span>参照元カラム <small style={{ color: "var(--hm-fg-faint)" }}>（任意）</small></span>
                <select value={srcColId} onChange={(e) => setSrcColId(e.target.value)}>
                  <option value="">（未定）</option>
                  {srcTable?.columns.map((c) => <option key={c.id} value={c.id}>{c.physicalName}（{c.name}）</option>)}
                </select>
              </label>
            )}
          </div>
          <span className="er-relation-arrow">→</span>
          <div style={{ flex: 1 }}>
            <label className="tbl-field">
              <span>参照先テーブル（1側）</span>
              <SearchableSelect value={tgtTableId} onChange={(v) => { setTgtTableId(v); setTgtColId(""); }} emptyLabel="選択..."
                options={tables.map((t) => ({ value: t.id, label: t.physicalName, hint: t.name }))} historyKey="table" ariaLabel="参照先テーブル" />
            </label>
            {hasColumns && (
              <label className="tbl-field">
                <span>参照先カラム <small style={{ color: "var(--hm-fg-faint)" }}>（任意）</small></span>
                <select value={tgtColId} onChange={(e) => setTgtColId(e.target.value)}>
                  <option value="">（未定）</option>
                  {tgtTable?.columns.map((c) => {
                    const icons = c.primaryKey ? "🔑 " : c.unique ? "🔗 " : "";
                    return <option key={c.id} value={c.id}>{icons}{c.physicalName}（{c.name}）</option>;
                  })}
                </select>
              </label>
            )}
          </div>
        </div>

        {typeWarning && <div className="er-relation-warning" role="alert" data-testid="er-relation-type-warning"><i className="bi bi-exclamation-triangle" /> {typeWarning}</div>}

        <label className="tbl-field">
          <span>カーディナリティ</span>
          <select value={cardinality} onChange={(e) => setCardinality(e.target.value as ErCardinality)}>
            {Object.entries(CARDINALITY_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
        </label>

        <div className="tbl-modal-btns">
          <button className="tbl-btn tbl-btn-ghost" onClick={onClose}>キャンセル</button>
          <button
            className="tbl-btn tbl-btn-primary"
            onClick={handleSubmit}
            disabled={!srcTableId || !tgtTableId}
          >
            追加
          </button>
        </div>
      </div>
    </div>
  );
}

// ── ER図からテーブル追加モーダル ──────────────────────────────────────────

function AddTableFromErModal({
  existingIds, onAdd, onClose,
}: {
  existingIds: readonly string[];
  /** 作る。作れなかったら失敗を返す (打った ID がほかの人に先に使われた: 窓の中に理由を出す #1763) */
  onAdd: (physicalName: string, displayName: string, id: string, category: string | undefined, renumber: boolean) => Promise<void>;
  onClose: () => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, true, onClose);
  const [physicalName, setPhysicalName] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [category, setCategory] = useState("");
  // RFC #1284 / #1329: kebab-case id 入力欄 (EntityIdInput) を ER 図 inline create にも追加。
  // TableListView add dialog と同パターン (全創成経路で EntityIdInput 経由化が RFC 目標)。
  const [id, setId] = useState("");
  const [idValidation, setIdValidation] = useState<EntityIdValidationState>({
    isFormatValid: false,
    isUnique: true,
    isInvalid: true,
  });
  const [createError, setCreateError] = useState<string | null>(null);
  const canSubmit = !!physicalName.trim() && !!displayName.trim() && !idValidation.isInvalid;
  const submit = () => {
    if (!canSubmit) return;
    setCreateError(null);
    onAdd(physicalName.trim(), displayName.trim(), id.trim(), category || undefined, idValidation.isSystemTemporary === true)
      .catch((err) => { if (err instanceof EntityIdTakenError) setCreateError(err.message); else reportFailure(err, "ER 図のテーブルの作成"); });
  };

  return (
    <div className="tbl-modal-overlay" onClick={onClose}>
      <div ref={dialogRef} className="tbl-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(e) => e.stopPropagation()}>
        <div className="tbl-modal-title" id={titleId}>
          <i className="bi bi-plus-lg" /> 新しいテーブル
        </div>
        <label className="tbl-field">
          <span>物理名 <small>(snake_case)</small></span>
          <input
            type="text"
            value={physicalName}
            onChange={(e) => setPhysicalName(e.target.value)}
            placeholder="例: customers"
            {...asciiFieldProps}
            autoFocus
            onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) submit(); }}
          />
        </label>
        <label className="tbl-field">
          <span>表示名</span>
          <input
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="例: 顧客マスタ"
            onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) submit(); }}
          />
        </label>
        <label className="tbl-field">
          <span>ID <small>(kebab-case)</small></span>
          <EntityIdInput
            value={id}
            onChange={setId}
            name={displayName}
            existingIds={existingIds}
            entityLabel="テーブル定義"
            onEnter={submit}
            onValidationChange={setIdValidation}
          />
        </label>
        <label className="tbl-field">
          <span>カテゴリ</span>
          <select value={category} onChange={(e) => setCategory(e.target.value)}>
            <option value="">（なし）</option>
            <option value="マスタ">マスタ</option>
            <option value="トランザクション">トランザクション</option>
            <option value="中間テーブル">中間テーブル</option>
            <option value="ログ">ログ</option>
            <option value="設定">設定</option>
            <option value="その他">その他</option>
          </select>
        </label>
        {createError && <div className="create-dialog-error" role="alert" data-testid="create-dialog-error">{createError}</div>}
        <div className="tbl-modal-btns">
          <button className="tbl-btn tbl-btn-ghost" onClick={onClose}>キャンセル</button>
          <button
            className="tbl-btn tbl-btn-primary"
            onClick={submit}
            disabled={!canSubmit}
          >
            作成して図に置く
          </button>
        </div>
      </div>
    </div>
  );
}
