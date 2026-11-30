// Phase-3 (#1145): ProcessFlowEditor.tsx 中央キャンバス (ステップリスト) を抽出。
// SortableContext + 各 SortableStepCard + StepInsertZone の組合せ。

import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import type { ActionDefinition, Marker, ProcessFlow, Step, StepType } from "../../../types/v3";
import type { ConventionsCatalog } from "../../../schemas/conventionsValidator";
import { SortableStepCard } from "../SortableStepCard";
import { EmptyFlowDropZone, StepInsertZone } from "./PaletteButtons";
import { getStepLabel } from "../../../utils/actionUtils";
import { generateUUID } from "../../../utils/uuid";
import { collectAllProcessFlowLocalIds } from "../../../utils/localIdGenerator";
import type { ValidationError } from "../../../utils/actionValidation";
import type { UseAiContextChipsResult } from "../../../hooks/useAiContextChips";
import type { EditLevel } from "../../../hooks/useEditLevel";
import type { WorkspaceRefs } from "../../../utils/reference-completer/types";
import { ProcessFlowDiagram } from "../diagram/ProcessFlowDiagram";
import { ProcessFlowTable } from "../diagram/ProcessFlowTable";
import { ViewLoading } from "../../common/ResourceLoading";
// 「流れ」表示は大きいので、開いたときに読み込む (入口の JS を増やさない)
const ProcessFlowStory = lazy(() => import("../story/ProcessFlowStory").then((m) => ({ default: m.ProcessFlowStory })));
import { useWorkspacePath } from "../../../hooks/useWorkspacePath";
import type { FlowContext } from "../diagram/flowStructure";
import { OutlineEditor } from "./OutlineEditor";
import { ALL_STEP_TYPES } from "./stepCardConstants";
import type { OutlineLine } from "../../../utils/processFlowOutline";

type FlowView = "cards" | "story" | "outline" | "diagram" | "table";
const VIEW_KEY = "harmony.processFlow.view";
const VIEWS: Array<{ key: FlowView; label: string; icon: string; title: string }> = [
  { key: "cards", label: "カード", icon: "bi-card-list", title: "ステップをカードで編集" },
  { key: "story", label: "流れ", icon: "bi-signpost-split", title: "入れ子・条件・出口・変数を、言葉で読む (AI が作った処理を確かめる)" },
  { key: "outline", label: "アウトライン", icon: "bi-text-left", title: "1 行 1 工程のテキストで書く (試作)" },
  { key: "diagram", label: "図", icon: "bi-diagram-3", title: "分岐・繰り返し・トランザクションを図で見る" },
  { key: "table", label: "表", icon: "bi-table", title: "処理記述表 (No / 処理 / 対象 / 条件) で見る" },
];

function readView(): FlowView {
  try {
    const v = localStorage.getItem(VIEW_KEY);
    if (v === "cards" || v === "story" || v === "outline" || v === "diagram" || v === "table") return v;
  } catch { /* storage 不可 */ }
  return "cards";
}

/** 入れ子のステップ ID から、それを含む最上位ステップの ID を返す */
function topLevelStepId(steps: readonly Step[], id: string): string | null {
  const contains = (s: Step): boolean => {
    if (s.id === id) return true;
    const x = s as Step & { steps?: Step[]; branches?: Array<{ steps: Step[] }>; elseBranch?: { steps: Step[] }; onCommit?: Step[]; onRollback?: Step[] };
    const kids = [...(x.steps ?? []), ...(x.subSteps ?? []), ...(x.branches ?? []).flatMap((b) => b.steps ?? []), ...(x.elseBranch?.steps ?? []), ...(x.onCommit ?? []), ...(x.onRollback ?? [])];
    return kids.some(contains);
  };
  return steps.find(contains)?.id ?? null;
}

export interface CanvasPaneProps {
  group: ProcessFlow | null;
  activeAction: ActionDefinition | null;
  tables: { id: string; physicalName: string; name: string; uniqueKeys?: string[][] }[];
  screens: { id: string; name: string }[];
  commonGroups: { id: string; name: string }[];
  conventions: ConventionsCatalog | null;
  isReadonly: boolean;
  isDraggingToolbarStep: boolean;
  clipboard: { steps: Step[]; mode: "cut" | "copy" } | null;
  newStepIds: Set<string>;
  selectedIds: Set<string>;
  validationErrors: ValidationError[];
  editLevel: EditLevel;
  stepListRef: RefObject<HTMLDivElement | null>;
  aiChips: UseAiContextChipsResult;
  aiPanelRef: RefObject<HTMLDivElement | null>;
  /** step 操作 */
  handleAddStep: (kind: StepType, insertIndex?: number) => void;
  handlePaste: (insertIndex?: number) => void;
  handleStepChange: (stepId: string, changes: Partial<Step>) => void;
  commitGroup: () => void;
  handleMoveStep: (fromIndex: number, toIndex: number) => void;
  handleDeleteStep: (stepId: string) => void;
  handleDuplicateStep: (stepId: string) => void;
  handleAddSubStep: (parentStepId: string, kind: StepType) => void;
  handleIndentStep: (stepId: string) => void;
  handleOutdentSubStep: (parentStepId: string, subStepId: string) => void;
  handleStepClick: (stepId: string, e: React.MouseEvent) => void;
  onNavigateCommon: (refId: string) => void;
  /** マーカー追加 (StepCard 内 onAddMarker) */
  updateGroupWithDraft: (fn: (g: ProcessFlow) => void) => void;
  /** context menu open */
  onContextMenu: (stepId: string, x: number, y: number) => void;
  /** 選択状態 */
  setSelectedIds: (ids: Set<string>) => void;
  /** 最終選択 ref (Shift+Click 範囲選択用) */
  lastSelectedIdRef: { current: string | null };
  /** アウトライン (テキスト) の内容を、工程の並びへ反映する */
  onApplyOutline: (lines: OutlineLine[]) => void;
  /** #1258 workspace 参照情報 (componentRef / modelRef 補完用) */
  workspace?: WorkspaceRefs;
  /** 「流れ」表示から、AI に頼む (編集中だけ) */
  onAiRequest?: (prompt: string) => void;
  /** 直前の操作を取り消す (流れ表示の「元に戻す」) */
  onUndo?: () => void;
}

export function CanvasPane({
  group,
  activeAction,
  tables,
  screens,
  commonGroups,
  conventions,
  isReadonly,
  isDraggingToolbarStep,
  clipboard,
  newStepIds,
  selectedIds,
  validationErrors,
  editLevel,
  stepListRef,
  aiChips,
  aiPanelRef,
  handleAddStep,
  handlePaste,
  handleStepChange,
  commitGroup,
  handleMoveStep,
  handleDeleteStep,
  handleDuplicateStep,
  handleAddSubStep,
  handleIndentStep,
  handleOutdentSubStep,
  handleStepClick,
  onNavigateCommon,
  updateGroupWithDraft,
  onContextMenu,
  setSelectedIds,
  lastSelectedIdRef,
  onApplyOutline,
  workspace,
  onAiRequest,
  onUndo,
}: CanvasPaneProps) {
  const { wsId } = useWorkspacePath();
  const [view, setView] = useState<FlowView>(readView);
  const [focusId, setFocusId] = useState<string | null>(null);
  // カード表示へ切り替えたあとにスクロールする先。先は ref に、合図 (何回目の依頼か) だけを状態に持つ (スクロールのあとで状態を戻す必要が無い)
  const scrollToRef = useRef<string | null>(null);
  const [scrollTick, setScrollTick] = useState(0);
  const changeView = useCallback((v: FlowView) => {
    setView(v);
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* storage 不可 */ }
  }, []);
  const ctx: FlowContext = useMemo(() => ({
    tableName: (id: string) => tables.find((t) => t.id === id)?.name,
    screenName: (id: string) => screens.find((s) => s.id === id)?.name,
  }), [tables, screens]);
  // アウトラインの `[種類:` のあとに出す、参照先の候補
  const refCandidates = useMemo(() => ({
    dbAccess: tables.map((t) => ({ id: t.id, label: t.name || t.physicalName })),
    commonProcess: commonGroups.map((c) => ({ id: c.id, label: c.name })),
    screenTransition: screens.map((s) => ({ id: s.id, label: s.name })),
    externalSystem: Object.keys(group?.context?.catalogs?.externalSystems ?? {}).map((k) => ({ id: k, label: k })),
  }), [tables, commonGroups, screens, group]);
  /** 「流れ」表示の編集: 編集中の下書きの、いま見ているアクションを直す (取り消し・やり直しの単位は、1 回の操作) */
  const activeActionId = activeAction?.id;
  const mutateActiveAction = useCallback((fn: (a: ActionDefinition) => void) => {
    updateGroupWithDraft((g) => {
      const act = g.actions.find((x) => x.id === activeActionId);
      if (act) fn(act);
    });
  }, [updateGroupWithDraft, activeActionId]);
  const flowIds = useCallback(() => collectAllProcessFlowLocalIds(group), [group]);
  const ambient = useMemo(() => (group?.context?.ambientVariables ?? []).map((v) => ({ name: v.name, label: v.label })), [group]);
  const highlighted = useMemo(() => new Set([...selectedIds, ...(focusId ? [focusId] : [])]), [selectedIds, focusId]);
  const selectFromView = useCallback((stepId: string) => {
    if (!activeAction) return;
    const top = topLevelStepId(activeAction.steps, stepId) ?? stepId;
    setFocusId(stepId);
    setSelectedIds(new Set([top]));
    lastSelectedIdRef.current = top;
  }, [activeAction, setSelectedIds, lastSelectedIdRef]);
  const openInCards = useCallback((stepId: string) => {
    selectFromView(stepId);
    scrollToRef.current = stepId;
    setScrollTick((n) => n + 1);
    changeView("cards");
  }, [selectFromView, changeView]);
  useEffect(() => {
    const target = scrollToRef.current;
    if (view !== "cards" || !target) return;
    scrollToRef.current = null;
    const el = stepListRef.current?.querySelector(`[data-step-id="${CSS.escape(target)}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [view, scrollTick, stepListRef]);

  return (
    <section className="process-flow-canvas-pane" aria-label="処理フローの工程" data-region="工程の一覧">
      <div className="process-flow-canvas-header">
        <div>
          <span className="process-flow-pane-kicker">Flow</span>
          <h2>{activeAction ? `${activeAction.name} の処理` : "処理フロー"}</h2>
        </div>
        <div className="pf-view-switch" role="tablist" aria-label="表示形式">
          {VIEWS.map((v) => (
            <button key={v.key} type="button" role="tab" aria-selected={view === v.key} className={view === v.key ? "active" : ""}
              title={v.title} onClick={() => changeView(v.key)} data-testid={`pf-view-${v.key}`}>
              <i className={`bi ${v.icon}`} /> {v.label}
            </button>
          ))}
        </div>
        {activeAction && (
          <div className="process-flow-canvas-metrics">
            <span>{activeAction.steps.length} steps</span>
            <span>{activeAction.inputs?.length ?? 0} inputs</span>
            <span>{activeAction.outputs?.length ?? 0} outputs</span>
          </div>
        )}
      </div>
      <div className="process-flow-content">
        {activeAction && view === "outline" ? (
          <OutlineEditor key={activeAction.id} steps={activeAction.steps} kinds={ALL_STEP_TYPES} readonly={isReadonly} onApply={onApplyOutline} refCandidates={refCandidates} />
        ) : activeAction && view === "story" ? (
          <Suspense fallback={<ViewLoading />}>
          <ProcessFlowStory
            key={activeAction.id}
            action={activeAction}
            reviewKey={`${wsId}:${group?.meta.id ?? "flow"}:${activeAction.id}`}
            ctx={ctx}
            selectedStepIds={highlighted}
            onSelectStep={selectFromView}
            onOpenStep={openInCards}
            editable={!isReadonly}
            onMutate={mutateActiveAction}
            flowIds={flowIds}
            tables={tables}
            ambient={ambient}
            externalSystems={Object.keys(group?.context?.catalogs?.externalSystems ?? {})}
            onAskAi={onAiRequest}
            onUndo={onUndo}
            problems={validationErrors}
          />
          </Suspense>
        ) : activeAction && view === "diagram" ? (
          <ProcessFlowDiagram action={activeAction} ctx={ctx} selectedStepIds={highlighted} onSelectStep={selectFromView} onOpenStep={openInCards} />
        ) : activeAction && view === "table" ? (
          <ProcessFlowTable action={activeAction} ctx={ctx} selectedStepIds={highlighted} onSelectStep={selectFromView} onOpenStep={openInCards} />
        ) : activeAction ? (
          <div className="step-editor">
            {activeAction.steps.length === 0 ? (
              <EmptyFlowDropZone disabled={isReadonly}>
                <i className="bi bi-plus-circle" />
                <strong>ステップがありません</strong>
                <span>
                  {isReadonly
                    ? "編集開始後にステップを追加できます。"
                    : "左のブロックをドラッグするか、ブロックをクリックして追加してください。"}
                </span>
                <StepInsertZone
                  index={0}
                  onClick={() => handleAddStep("other")}
                  onPaste={clipboard && !isReadonly ? () => handlePaste(0) : undefined}
                  dragVisible={isDraggingToolbarStep}
                  disabled={isReadonly}
                />
              </EmptyFlowDropZone>
            ) : (
              <SortableContext
                items={activeAction.steps.map((s) => s.id)}
                strategy={verticalListSortingStrategy}
              >
                <div
                  className={`step-list${isDraggingToolbarStep ? " drag-inserting" : ""}`}
                  ref={stepListRef}
                >
                  {activeAction.steps.map((step, index) => {
                    const stepMarkers = (group?.authoring?.markers ?? []).filter(
                      (m) => !m.resolvedAt && m.anchor?.stepId === step.id,
                    );
                    const markerCount = stepMarkers.length;
                    const markerTooltip =
                      markerCount > 0
                        ? `AI 依頼マーカー ${markerCount} 件:\n${stepMarkers
                            .map((m) => `- [${m.kind}] ${m.body.slice(0, 60)}`)
                            .join("\n")}`
                        : undefined;
                    const markerKinds =
                      markerCount > 0
                        ? {
                            todo: stepMarkers.filter((m) => m.kind === "todo").length,
                            question: stepMarkers.filter((m) => m.kind === "question").length,
                            attention: stepMarkers.filter((m) => m.kind === "attention").length,
                            chat: stepMarkers.filter((m) => m.kind === "chat").length,
                            // 検査の警告マーカーは新しく書かれない。古い原本に残るものの移行用の件数 (消すのは次の整理)
                            validator: stepMarkers.filter((m) => m.kind === "validator").length,
                          }
                        : undefined;
                    return (
                      <div key={step.id}>
                        <StepInsertZone
                          index={index}
                          onClick={() => handleAddStep("other", index)}
                          onPaste={
                            clipboard && !isReadonly ? () => handlePaste(index) : undefined
                          }
                          dragVisible={isDraggingToolbarStep}
                          disabled={isReadonly}
                        />
                        <SortableStepCard
                          step={step}
                          index={index}
                          label={getStepLabel(index)}
                          allSteps={activeAction.steps}
                          tables={tables}
                          screens={screens}
                          commonGroups={commonGroups}
                          workspace={workspace}
                          onChange={(changes) => handleStepChange(step.id, changes)}
                          onCommit={commitGroup}
                          onMoveUp={
                            index > 0 ? () => handleMoveStep(index, index - 1) : undefined
                          }
                          onMoveDown={
                            index < activeAction.steps.length - 1
                              ? () => handleMoveStep(index, index + 1)
                              : undefined
                          }
                          onDelete={() => handleDeleteStep(step.id)}
                          onDuplicate={() => handleDuplicateStep(step.id)}
                          onAddSubStep={(kind) => handleAddSubStep(step.id, kind)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            if (isReadonly) return;
                            setSelectedIds(new Set([step.id]));
                            lastSelectedIdRef.current = step.id;
                            onContextMenu(step.id, e.clientX, e.clientY);
                          }}
                          onNavigateCommon={onNavigateCommon}
                          defaultExpanded={newStepIds.has(step.id)}
                          selected={selectedIds.has(step.id)}
                          onHeaderClick={(e) => handleStepClick(step.id, e)}
                          onIndent={index > 0 ? () => handleIndentStep(step.id) : undefined}
                          onOutdentSubStep={(subId) =>
                            handleOutdentSubStep(step.id, subId)
                          }
                          validationErrors={validationErrors}
                          onAddMarker={(body, kind = "todo") => {
                            updateGroupWithDraft((g) => {
                              const m: Marker = {
                                id: generateUUID() as Marker["id"],
                                kind,
                                body,
                                anchor: { stepId: step.id },
                                author: "human",
                                createdAt: new Date().toISOString() as Marker["createdAt"],
                              };
                              g.authoring = {
                                ...(g.authoring ?? {}),
                                markers: [...(g.authoring?.markers ?? []), m],
                              };
                            });
                          }}
                          markerCount={markerCount}
                          markerTooltip={markerTooltip}
                          markerKinds={markerKinds}
                          conventions={conventions}
                          group={group}
                          editLevel={editLevel}
                          readOnly={isReadonly}
                          onAskAi={() => {
                            const label = `S${index + 1}: ${step.description ?? step.kind ?? step.id}`;
                            aiChips.addStepChip(String(step.id), label, step);
                            aiPanelRef.current?.scrollIntoView({
                              behavior: "smooth",
                              block: "nearest",
                            });
                          }}
                        />
                      </div>
                    );
                  })}
                  <StepInsertZone
                    index={activeAction.steps.length}
                    onClick={() => handleAddStep("other")}
                    onPaste={
                      clipboard && !isReadonly
                        ? () => handlePaste(activeAction.steps.length)
                        : undefined
                    }
                    dragVisible={isDraggingToolbarStep}
                    disabled={isReadonly}
                  />
                </div>
              </SortableContext>
            )}
          </div>
        ) : (
          <div className="step-empty process-flow-empty-drop">
            <i className="bi bi-lightning" />
            <strong>アクションがありません</strong>
            <span>{isReadonly ? "「編集開始」を押すと、上部の + ボタンからアクションを追加できます。" : "上部の + ボタンからアクションを追加してください。"}</span>
          </div>
        )}
      </div>
    </section>
  );
}
