import { shouldBeOpen, useStepExpandCommand } from "../../store/stepExpand";
import { KeyName } from "../common/KeyName";
import { matchesBinding } from "../../utils/shortcutBindings";
import { useVisibleStepKinds } from "./internal/stepKindVisibility";
import { ConvCompletionInput } from "../common/ConvCompletionInput";
import { StepMarkerDialog } from "./internal/StepMarkerDialog";
import { useState } from "react";
import type { DraggableAttributes, DraggableSyntheticListeners } from "@dnd-kit/core";
// #1186 Phase 2-B: types/action → types/v3 + processFlowMetadata 移行
import type {
  LocalId,
  ProcessFlow,
  Step,
  StepKind as StepType,
} from "../../types/v3";
import type { WorkspaceRefs } from "../../utils/reference-completer/types";
import {
  STEP_TYPE_LABELS,
  STEP_TYPE_ICONS,
  STEP_TYPE_COLORS,
  WORKFLOW_PATTERN_LABELS,
} from "../../utils/processFlowMetadata";
import type { ValidationError } from "../../utils/actionValidation";
import { getBindingName, getBindingOperation } from "../../utils/outputBinding";
import { isExtensionStep, type StepWithSubSteps } from "../../utils/actionUtils";
import { outdentStep } from "../../utils/stepTree";
import { addSubStep } from "../../store/processFlowStore";
// #1332 Codex 10 巡目 M1: sub step duplicate / 追加時の id 採番を LocalId に統一
import { nextLocalId, collectAllProcessFlowLocalIds } from "../../utils/localIdGenerator";
import { MaturityBadge } from "./MaturityBadge";
import { NotesPanel } from "./NotesPanel";
import { StepAdvancedMetadataPanel } from "./StepAdvancedMetadataPanel";
import { AutoResizeTextarea } from "./internal/AutoResizeTextarea";
import { ALL_SUB_STEP_TYPES } from "./internal/stepCardConstants";
import { stepSummaryText } from "./internal/stepSummaryText";
import { HelpHint } from "../help/HelpHint";
import {
  AiAgentStepCardBody,
  AiCallStepCardBody,
  AuditStepCardBody,
  BranchStepCardBody,
  CommonProcessStepCardBody,
  ComponentCallStepCardBody,
  ComputeStepCardBody,
  DbAccessStepCardBody,
  DisplayUpdateStepCardBody,
  EventPublishStepCardBody,
  EventSubscribeStepCardBody,
  ExternalSystemStepCardBody,
  JumpStepCardBody,
  LogStepCardBody,
  LoopStepCardBody,
  ReturnStepCardBody,
  ScreenTransitionStepCardBody,
  TransactionScopeStepCardBody,
  ValidationStepCardBody,
  WorkflowStepCardBody,
} from "./internal/step-cards";

// ─── StepCard ────────────────────────────────────────────────────────────────

interface StepCardProps {
  step: Step;
  index: number;
  label: string;
  allSteps: Step[];
  tables: { id: string; physicalName: string; name: string }[];
  screens: { id: string; name: string }[];
  commonGroups: { id: string; name: string }[];
  conventions?: import("../../schemas/conventionsValidator").ConventionsCatalog | null;
  /** TX スコープ等で context.catalogs.errors を参照するために必要 (#415) */
  group?: ProcessFlow | null;
  onChange: (changes: Partial<Step>) => void;
  onCommit?: () => void;
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onAddSubStep: (type: StepType) => void;
  onContextMenu: (e: React.MouseEvent) => void;
  onNavigateCommon: (refId: string) => void;
  defaultExpanded?: boolean;
  dragHandleListeners?: DraggableSyntheticListeners;
  dragHandleAttributes?: DraggableAttributes;
  selected?: boolean;
  onHeaderClick?: (e: React.MouseEvent) => void;
  onIndent?: () => void;
  onOutdent?: () => void;
  onOutdentSubStep?: (subStepId: string) => void;
  depth?: number;
  validationErrors?: ValidationError[];
  /** この step を対象に AI マーカーを起票 (#261)。body は UI 側で prompt で取る */
  onAddMarker?: (body: string, kind?: "todo" | "question" | "attention" | "chat") => void;
  /** この step に紐付いた未解決マーカー数 (#261 badge 表示用) */
  markerCount?: number;
  /** この step の未解決 marker tooltip 本文 */
  markerTooltip?: string;
  /** kind 別未解決件数 (#261 色分け badge 表示用、省略時は markerCount のみ表示) */
  markerKinds?: { todo: number; question: number; attention: number; chat: number; validator: number };
  /** #1076 編集レベル (rough / detail / implementation)。デフォルトは implementation (全項目) */
  editLevel?: "rough" | "detail" | "implementation";
  /** #1076 AI 依頼ボタン押下時のコールバック */
  onAskAi?: () => void;
  readOnly?: boolean;
  /** #1258 workspace 参照情報 (componentRef / modelRef 補完用) */
  workspace?: WorkspaceRefs;
}

export function StepCard({
  step,
  label,
  allSteps,
  tables,
  screens,
  commonGroups,
  conventions,
  group,
  onChange,
  onCommit,
  onMoveUp,
  onMoveDown,
  onDelete,
  onDuplicate,
  onAddSubStep,
  onContextMenu,
  onNavigateCommon,
  defaultExpanded,
  dragHandleListeners,
  dragHandleAttributes,
  selected,
  onHeaderClick,
  onIndent,
  onOutdent,
  onOutdentSubStep,
  depth = 0,
  validationErrors = [],
  onAddMarker,
  markerCount = 0,
  markerTooltip,
  markerKinds,
  editLevel = "implementation",
  onAskAi,
  readOnly = false,
  workspace,
}: StepCardProps) {
  // 「基本だけ」: 基本の 8 種と、この処理フローで使っている種類だけ。「すべてのブロック」で全部 (#1766)
  const subKinds = useVisibleStepKinds(ALL_SUB_STEP_TYPES);
  const [expanded, setExpanded] = useState(defaultExpanded ?? false);
  // 「すべて畳む / 開く / 要確認だけ開く」の合図に従う (続編 第 8 弾 #145)。合図の世代が変わったときだけ、自分の開閉を決め直す
  const expandCmd = useStepExpandCommand();
  const [seenEpoch, setSeenEpoch] = useState(expandCmd.epoch);
  const [showMenu, setShowMenu] = useState(false);
  // AI への指示・質問を付けるダイアログ (右クリックメニュー / Ctrl+Alt+M)
  const [showMarkerDialog, setShowMarkerDialog] = useState(false);
  const [showSubTypePicker, setShowSubTypePicker] = useState(false);
  // 旧 collapsedBranchIds / loopBodyCollapsed は branch / loop body sub-component 内に
  // 内部化済 (Phase-2 #1145)。state lift する必要がある場合は本 component に戻す。

  const color = STEP_TYPE_COLORS[step.kind];
  const stepWithSubs = step as StepWithSubSteps;
  const subSteps = stepWithSubs.subSteps ?? [];
  /** subSteps 変更を親の onChange に通知する際に型を合わせるキャスト */
  const onChangeWithSubs = onChange as (changes: Partial<StepWithSubSteps>) => void;
  const myErrors = validationErrors.filter((e) => e.stepId === step.id);
  const hasError = myErrors.some((e) => e.severity === "error");
  const hasWarning = myErrors.some((e) => e.severity === "warning");
  if (seenEpoch !== expandCmd.epoch) {
    setSeenEpoch(expandCmd.epoch);
    setExpanded(shouldBeOpen(expandCmd.mode, myErrors.length > 0 || markerCount > 0));
  }

  // ── サブステップ管理 ────────────────────────────────────────────────────────

  /** 入れ子の中の工程にサブステップを追加する。振り分けは最上位と同じ (繰り返し・TX は本体 steps、それ以外は subSteps) */
  const handleSubAddSubStep = (parentSubIdx: number, type: StepType) => {
    const arr = structuredClone(subSteps);
    addSubStep(arr[parentSubIdx], type, group ?? undefined);
    onChangeWithSubs({ subSteps: arr });
    onCommit?.();
  };

  /** 配下の工程を 1 つ外へ出す。キーボードの Shift+Tab と同じ意味 (後ろの兄弟は配下へ引き継ぎ、実行順を変えない) */
  const handleOutdentFromSubSteps = (_parentSubId: string, stepToOutdentId: string) => {
    const copy = structuredClone(subSteps);
    if (!outdentStep(copy, stepToOutdentId)) return;
    onChangeWithSubs({ subSteps: copy.length > 0 ? copy : undefined });
    onCommit?.();
  };

  // 旧 toggleBranchCollapse / setBranchAt / moveBranchUp/Down / deleteBranch /
  // addBranch / addElseBranch は BranchStepCardBody (Phase-2 #1145) に移管済。

  // ────────────────────────────────────────────────────────────────────────────

  const cardClass = [
    "step-card",
    selected ? "selected" : "",
    hasError ? "has-error" : "",
    hasWarning && !hasError ? "has-warning" : "",
  ].filter(Boolean).join(" ");

  return (
    <div className="step-card-wrapper" data-edit-level={editLevel} data-deeplink={`step:${step.id}`}>
      {showMarkerDialog && onAddMarker && (
        <StepMarkerDialog
          stepLabel={`${label} ${STEP_TYPE_LABELS[step.kind]}`}
          onSubmit={(body, kind) => { onAddMarker(body, kind); setShowMarkerDialog(false); }}
          onClose={() => setShowMarkerDialog(false)}
        />
      )}
      <div
        className={cardClass}
        data-step-id={step.id}
        data-edit-level={editLevel}
        style={{ borderLeftColor: color }}
        onContextMenu={onContextMenu}
      >
        <div
          className="step-card-header"
          tabIndex={0}
          // 中にボタン (ドラッグ・メニュー等) があるので role="button" にはしない (入れ子の操作部品を避ける)。開閉は名前で伝える
          role="group"
          data-expanded={expanded}
          aria-label={`${label} ${STEP_TYPE_LABELS[step.kind]} (${expanded ? "開いています" : "閉じています"})`}
          onKeyDown={(e) => {
            // Ctrl+Alt+M: この工程に、AI への指示・質問を付ける (工程の見出しにフォーカスがあるとき)
            if (e.target === e.currentTarget && onAddMarker && !readOnly && matchesBinding(e.nativeEvent, "addMarker")) {
              e.preventDefault();
              e.stopPropagation();
              setShowMarkerDialog(true);
            }
          }}
          onClick={(e) => {
            if ((e.target as HTMLElement).closest("[data-drag-handle]")) return;
            if ((e.ctrlKey || e.metaKey || e.shiftKey) && onHeaderClick) {
              onHeaderClick(e);
            } else {
              if (onHeaderClick) onHeaderClick(e);
              setExpanded(!expanded);
            }
          }}
        >
          {!readOnly && (dragHandleListeners || dragHandleAttributes) && (
            <span
              className="step-card-drag-handle"
              title="ドラッグで移動"
              data-drag-handle
              {...dragHandleAttributes}
              {...dragHandleListeners}
            >
              <i className="bi bi-grip-vertical" />
            </span>
          )}
          <span className="step-card-number">{label}</span>
          <i className={`step-card-icon ${STEP_TYPE_ICONS[step.kind]}`} style={{ color }} />
          <span className="step-card-type-label">{STEP_TYPE_LABELS[step.kind]}</span>
          <MaturityBadge
            maturity={step.maturity}
            onChange={(next) => onChange({ maturity: next } as Partial<Step>)}
          />
          {step.notes && step.notes.length > 0 && (
            <span
              className="step-notes-count-badge"
              title={`付箋 ${step.notes.length} 件`}
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 2,
                padding: "0 4px",
                color: "var(--hm-fg-muted)",
                fontSize: 11,
                flexShrink: 0,
              }}
            >
              <i className="bi bi-sticky" />
              {step.notes.length}
            </span>
          )}
          {markerCount > 0 && (
            markerKinds ? (
              <span
                className="step-marker-badges"
                title={markerTooltip ?? `AI 依頼マーカー ${markerCount} 件`}
              >
                {markerKinds.todo > 0 && (
                  <span className="step-marker-chip kind-todo" title={`AI 依頼 (TODO) ${markerKinds.todo} 件`}>
                    <i className="bi bi-robot" />{markerKinds.todo}
                  </span>
                )}
                {markerKinds.question > 0 && (
                  <span className="step-marker-chip kind-question" title={`質問 ${markerKinds.question} 件`}>
                    <i className="bi bi-question-circle-fill" />{markerKinds.question}
                  </span>
                )}
                {markerKinds.attention > 0 && (
                  <span className="step-marker-chip kind-attention" title={`注意 ${markerKinds.attention} 件`}>
                    <i className="bi bi-exclamation-triangle-fill" />{markerKinds.attention}
                  </span>
                )}
                {markerKinds.chat > 0 && (
                  <span className="step-marker-chip kind-chat" title={`メモ ${markerKinds.chat} 件`}>
                    <i className="bi bi-chat-dots-fill" />{markerKinds.chat}
                  </span>
                )}
                {/* 検査の警告マーカーは、いまは原本に書き込まない。古い原本に残っているものを、保存し直すまで見せる移行用の表示 */}
                {markerKinds.validator > 0 && (
                  <span className="step-marker-chip kind-validator" title={`バリデーター ${markerKinds.validator} 件`}>
                    <i className="bi bi-shield-exclamation" />{markerKinds.validator}
                  </span>
                )}
              </span>
            ) : (
              <span
                className="step-marker-badge"
                title={markerTooltip ?? `AI 依頼マーカー ${markerCount} 件`}
              >
                <i className="bi bi-megaphone-fill" />
                {markerCount}
              </span>
            )
          )}
          {step.runIf && (
            <button
              type="button"
              className="btn btn-link p-0"
              title={`runIf: ${step.runIf} (クリックで編集)`}
              onClick={(e) => { e.stopPropagation(); setExpanded(true); }}
              style={{ color: "color-mix(in srgb, var(--hm-hue-blue) 80%, var(--hm-fg))", fontSize: 11, flexShrink: 0, lineHeight: 1 }}
            >
              <i className="bi bi-funnel" />
            </button>
          )}
          {step.compensatesFor && (
            <button
              type="button"
              className="btn btn-link p-0"
              title={`Saga 補償 → ${step.compensatesFor} (クリックで編集)`}
              onClick={(e) => { e.stopPropagation(); setExpanded(true); }}
              style={{ color: "color-mix(in srgb, var(--hm-hue-red) 80%, var(--hm-fg))", fontSize: 11, flexShrink: 0, lineHeight: 1 }}
            >
              <i className="bi bi-arrow-counterclockwise" />
            </button>
          )}
          {step.externalChain && (
            <button
              type="button"
              className="btn btn-link p-0"
              title={`chain: ${step.externalChain.chainId} (${step.externalChain.phase}) (クリックで編集)`}
              onClick={(e) => { e.stopPropagation(); setExpanded(true); }}
              style={{ color: "color-mix(in srgb, var(--hm-hue-orange) 80%, var(--hm-fg))", fontSize: 11, flexShrink: 0, lineHeight: 1 }}
            >
              <i className="bi bi-link-45deg" />
            </button>
          )}
          {step.kind === "dbAccess" && !isExtensionStep(step) && step.affectedRowsCheck && (
            <button
              type="button"
              className="btn btn-link p-0"
              title={`行数チェック: ${step.affectedRowsCheck.operator}${step.affectedRowsCheck.expected} → ${step.affectedRowsCheck.onViolation} (クリックで編集)`}
              onClick={(e) => { e.stopPropagation(); setExpanded(true); }}
              style={{ color: "color-mix(in srgb, var(--hm-hue-cyan) 80%, var(--hm-fg))", fontSize: 11, flexShrink: 0, lineHeight: 1 }}
            >
              <i className="bi bi-shield-check" />
            </button>
          )}
          {step.kind === "externalSystem" && !isExtensionStep(step) && step.errorHandling?.outcomes && Object.keys(step.errorHandling?.outcomes).length > 0 && (
            <button
              type="button"
              className="btn btn-link p-0"
              title={`outcomes: ${Object.keys(step.errorHandling?.outcomes).join(", ")} (クリックで編集)`}
              onClick={(e) => { e.stopPropagation(); setExpanded(true); }}
              style={{ color: "color-mix(in srgb, var(--hm-hue-cyan) 80%, var(--hm-fg))", fontSize: 11, flexShrink: 0, lineHeight: 1 }}
            >
              <i className="bi bi-diagram-3" />
            </button>
          )}
          {step.kind === "externalSystem" && !isExtensionStep(step) && step.fireAndForget && (
            <span title="fire-and-forget" style={{ color: "color-mix(in srgb, var(--hm-hue-amber) 80%, var(--hm-fg))", fontSize: 11, flexShrink: 0 }}>
              <i className="bi bi-fire" />
            </span>
          )}
          {step.kind === "workflow" && !isExtensionStep(step) && (
            <span
              className="badge"
              title={step.pattern}
              style={{
                background: "color-mix(in srgb, var(--hm-hue-cyan) 10%, var(--hm-surface))",
                color: "color-mix(in srgb, var(--hm-hue-cyan) 80%, var(--hm-fg))",
                fontSize: 11,
                flexShrink: 0,
              }}
            >
              {WORKFLOW_PATTERN_LABELS[step.pattern]} / {step.approvers.length}件
            </span>
          )}
          <span className="step-card-description">{stepSummaryText(step, allSteps)}</span>
          {step.kind === "commonProcess" && !isExtensionStep(step) && step.refId && (
            <button
              className="btn btn-link btn-sm p-0 text-success"
              onClick={(e) => { e.stopPropagation(); onNavigateCommon(step.refId); }}
              title="共通処理の定義を開く"
            >
              <i className="bi bi-box-arrow-up-right" />
            </button>
          )}
          {onAskAi && (
            <button
              type="button"
              className="step-card-ai-btn"
              title="AI に依頼 (AI 依頼パネルに追加)"
              onClick={(e) => { e.stopPropagation(); onAskAi(); }}
            >
              <i className="bi bi-robot" />
            </button>
          )}
          {!readOnly && <div className="d-flex gap-1 ms-auto" style={{ flexShrink: 0 }}>
            {onOutdent && (
              <button className="step-card-menu-btn" onClick={(e) => { e.stopPropagation(); onOutdent(); }} title="上位レベルに移動（アウトデント）">
                <i className="bi bi-chevron-left" />
              </button>
            )}
            {onIndent && (
              <button className="step-card-menu-btn" onClick={(e) => { e.stopPropagation(); onIndent(); }} title="前のステップのサブステップに移動（インデント）">
                <i className="bi bi-chevron-right" />
              </button>
            )}
            {onMoveUp && (
              <button className="step-card-menu-btn" onClick={(e) => { e.stopPropagation(); onMoveUp(); }} title="上に移動">
                <i className="bi bi-chevron-up" />
              </button>
            )}
            {onMoveDown && (
              <button className="step-card-menu-btn" onClick={(e) => { e.stopPropagation(); onMoveDown(); }} title="下に移動">
                <i className="bi bi-chevron-down" />
              </button>
            )}
            <div style={{ position: "relative" }}>
              <button
                className="step-card-menu-btn"
                onClick={(e) => { e.stopPropagation(); setShowMenu(!showMenu); setShowSubTypePicker(false); }}
              >
                <i className="bi bi-three-dots" />
              </button>
              {showMenu && (
                <div
                  className="step-context-menu"
                  style={{ top: "100%", right: 0, position: "absolute" }}
                  onClick={(e) => e.stopPropagation()}
                >
                  {!showSubTypePicker ? (
                    <>
                      <button className="step-context-menu-item" onClick={() => { onDuplicate(); setShowMenu(false); }}>
                        <i className="bi bi-copy" /> 複製
                      </button>
                      <button className="step-context-menu-item" onClick={() => setShowSubTypePicker(true)}>
                        <i className="bi bi-diagram-2" /> サブステップ追加 ▶
                      </button>
                      {onAddMarker && (
                        <button
                          className="step-context-menu-item"
                          onClick={() => {
                            setShowMenu(false);
                            setShowMarkerDialog(true);
                          }}
                        >
                          <i className="bi bi-robot" /> AI に指摘
                        </button>
                      )}
                      <div className="step-context-menu-sep" />
                      <button className="step-context-menu-item danger" onClick={() => { onDelete(); setShowMenu(false); }}>
                        <i className="bi bi-trash" /> 削除
                      </button>
                    </>
                  ) : (
                    <>
                      <button className="step-context-menu-item" onClick={() => setShowSubTypePicker(false)}>
                        <i className="bi bi-arrow-left" /> 戻る
                      </button>
                      <div className="step-context-menu-sep" />
                      {subKinds.kinds.map((t) => (
                        <button
                          key={t}
                          className="step-context-menu-item"
                          onClick={() => { onAddSubStep(t); setShowMenu(false); setShowSubTypePicker(false); }}
                        >
                          <i className={`bi ${STEP_TYPE_ICONS[t]}`} style={{ color: STEP_TYPE_COLORS[t] }} />
                          {" "}{STEP_TYPE_LABELS[t]}
                        </button>
                      ))}
{subKinds.hidden > 0 && (<button type="button" className="step-context-menu-item" onClick={subKinds.onShowAll} data-testid="sub-step-show-all" title="「基本だけ」で隠しているブロックも出す (表示の設定は変えない)"><i className="bi bi-three-dots" /> すべてのブロック (ほかに {subKinds.hidden} 種)</button>)}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>}
        </div>

        {/* バリデーションメッセージ */}
        {myErrors.map((e, i) => (
          <div key={i} className={`step-validation-msg ${e.severity}`}>
            <i className={`bi ${e.severity === "error" ? "bi-x-circle-fill" : "bi-exclamation-triangle-fill"}`} />
            {e.message}
          </div>
        ))}

        {/* 展開時: 編集フォーム */}
        {expanded && (
          <div className="step-card-body">
            <div className="row g-2 mb-2">
              <div className="col-12">
                <label className="form-label">処理概要</label>
                <AutoResizeTextarea
                  value={step.description}
                  onChange={(e) => onChange({ description: e.target.value })}
                  onBlur={onCommit}
                  placeholder="処理の説明"
                />
              </div>
            </div>
            <div className="row g-2 mb-2 step-card-section" data-field-path="runIf" data-level-min="detail">
              <div className="col-12">
                <label className="form-label small">
                  <i className="bi bi-funnel me-1" />
                  条件実行<KeyName>runIf</KeyName><HelpHint topic="processFlow.runIf" />
                  <span className="text-muted ms-1" style={{ fontSize: "0.75rem" }}>
                    — 真偽式、偽なら本ステップを skip
                  </span>
                </label>
                <ConvCompletionInput
                  className="form-control form-control-sm"
                  value={step.runIf ?? ""}
                  onValueChange={(v) => onChange({ runIf: v || undefined } as Partial<Step>)}
                  onCommit={onCommit}
                  conventions={conventions ?? null}
                  flow={group}
                  stepId={step.id}
                  placeholder="例: @paymentMethod == 'credit_card'"
                  disabled={readOnly}
                />
              </div>
            </div>
            <div className="row g-2 mb-2">
              <div className="col-8">
                <label className="form-label small">
                  <i className="bi bi-box-arrow-right me-1" />
                  結果変数名<KeyName>outputBinding</KeyName>
                </label>
                <input
                  type="text"
                  className="form-control form-control-sm"
                  value={getBindingName(step.outputBinding) ?? ""}
                  onChange={(e) => {
                    const name = e.target.value;
                    const op = getBindingOperation(step.outputBinding);
                    // #1269 Phase B Round 1 M-1: existing expose / transformations / initialValue を保全
                    // するため step.outputBinding を spread ベースに変更。name 削除時のみ全削除。
                    const existing = step.outputBinding;
                    if (!name) {
                      onChange({ outputBinding: undefined } as Partial<Step>);
                    } else if (op === "assign") {
                      onChange({ outputBinding: { ...existing, name, operation: undefined } } as Partial<Step>);
                    } else {
                      onChange({ outputBinding: { ...existing, name, operation: op } } as Partial<Step>);
                    }
                  }}
                  onBlur={onCommit}
                  placeholder="例: duplicateCustomer / subtotal / enrichedItems"
                />
              </div>
              <div className="col-4">
                <label className="form-label small">代入方式</label>
                <select
                  className="form-select form-select-sm"
                  value={getBindingOperation(step.outputBinding)}
                  onChange={(e) => {
                    const name = getBindingName(step.outputBinding);
                    const op = e.target.value as "assign" | "accumulate" | "push";
                    if (!name) {
                      // 名前未入力時は代入方式だけ先に決めても undefined 維持 (空の binding を作らない)
                      return;
                    }
                    // #1269 Phase B Round 1 M-1: existing expose / transformations / initialValue を保全
                    const existing = step.outputBinding;
                    if (op === "assign") {
                      onChange({ outputBinding: { ...existing, name, operation: undefined } } as Partial<Step>);
                    } else {
                      onChange({ outputBinding: { ...existing, name, operation: op } } as Partial<Step>);
                    }
                  }}
                >
                  <option value="assign">assign (代入)</option>
                  <option value="accumulate">accumulate (累積)</option>
                  <option value="push">push (追加)</option>
                </select>
              </div>
            </div>
            {getBindingName(step.outputBinding) && (
              <div className="row g-2 mb-2">
                <div className="col-4">
                  <label className="form-label small" htmlFor={`ob-shape-${step.id}`}>結果の形</label>
                  <select
                    id={`ob-shape-${step.id}`}
                    className="form-select form-select-sm"
                    aria-label="結果の形"
                    value={typeof step.outputBinding === "object" && step.outputBinding?.shape ? step.outputBinding.shape : ""}
                    disabled={readOnly}
                    onChange={(e) => {
                      const name = getBindingName(step.outputBinding);
                      if (!name) return;
                      const shape = e.target.value === "one" || e.target.value === "list" ? e.target.value : undefined;
                      onChange({ outputBinding: { ...(typeof step.outputBinding === "object" ? step.outputBinding : {}), name, shape } } as Partial<Step>);
                      onCommit?.();
                    }}
                  >
                    <option value="">決めない (推定)</option>
                    <option value="one">1 件</option>
                    <option value="list">一覧 (0 件以上)</option>
                  </select>
                </div>
                <div className="col-8 small text-muted d-flex align-items-end">
                  決めておくと、あとの工程の式の読み方 (一覧を項目名で読む・1 件を添字で読む) の食い違いを、点検が見つけます。
                </div>
              </div>
            )}
            <div className="step-card-section" data-level-min="implementation">
              <StepAdvancedMetadataPanel
                step={step}
                onChange={onChange}
                onCommit={onCommit}
              />
            </div>
            <NotesPanel
              notes={step.notes}
              onChange={(notes) => onChange({ notes } as Partial<Step>)}
            />

            {/* ── ステップ種別別詳細 (detail 以上で表示) ─────── */}
            {/*
             * Phase-2 (#1145) で 15 種の kind body を sub-component に分離。
             * dispatch 順は元の StepCard.tsx と同一。
             */}
            <div className="step-card-section" data-level-min="detail">
              {step.kind === "validation" && !isExtensionStep(step) && (
                <ValidationStepCardBody
                  step={step}
                  allSteps={allSteps}
                  onChange={onChange}
                  onCommit={onCommit}
                  conventions={conventions}
                  readOnly={readOnly}
                />
              )}

              {step.kind === "dbAccess" && !isExtensionStep(step) && (
                <DbAccessStepCardBody
                  step={step}
                  allSteps={allSteps}
                  tables={tables}
                  onChange={onChange}
                  onCommit={onCommit}
                  readOnly={readOnly}
                  conventions={conventions}
                  group={group}
                  workspace={workspace}
                />
              )}

              {step.kind === "externalSystem" && !isExtensionStep(step) && (
                <ExternalSystemStepCardBody
                  step={step}
                  allSteps={allSteps}
                  onChange={onChange}
                  onCommit={onCommit}
                  readOnly={readOnly}
                  workspace={workspace}
                  group={group}
                />
              )}

              {step.kind === "commonProcess" && !isExtensionStep(step) && (
                <CommonProcessStepCardBody
                  step={step}
                  allSteps={allSteps}
                  commonGroups={commonGroups}
                  onChange={onChange}
                  onCommit={onCommit}
                  readOnly={readOnly}
                />
              )}

              {step.kind === "compute" && !isExtensionStep(step) && (
                <ComputeStepCardBody
                  step={step}
                  allSteps={allSteps}
                  onChange={onChange}
                  onCommit={onCommit}
                  conventions={conventions}
                  group={group}
                  readOnly={readOnly}
                />
              )}

              {step.kind === "return" && !isExtensionStep(step) && (
                <ReturnStepCardBody
                  step={step}
                  allSteps={allSteps}
                  onChange={onChange}
                  onCommit={onCommit}
                  conventions={conventions}
                  group={group}
                  readOnly={readOnly}
                />
              )}

              {step.kind === "screenTransition" && !isExtensionStep(step) && (
                <ScreenTransitionStepCardBody
                  step={step}
                  allSteps={allSteps}
                  screens={screens}
                  onChange={onChange}
                  onCommit={onCommit}
                  readOnly={readOnly}
                />
              )}

              {step.kind === "displayUpdate" && !isExtensionStep(step) && (
                <DisplayUpdateStepCardBody
                  step={step}
                  allSteps={allSteps}
                  onChange={onChange}
                  onCommit={onCommit}
                  readOnly={readOnly}
                />
              )}

              {step.kind === "branch" && !isExtensionStep(step) && (
                <BranchStepCardBody
                  step={step}
                  allSteps={allSteps}
                  tables={tables}
                  screens={screens}
                  commonGroups={commonGroups}
                  validationErrors={validationErrors}
                  conventions={conventions}
                  group={group}
                  onChange={onChange}
                  onCommit={onCommit}
                  onNavigateCommon={onNavigateCommon}
                  readOnly={readOnly}
                />
              )}

              {step.kind === "loop" && !isExtensionStep(step) && (
                <LoopStepCardBody
                  step={step}
                  allSteps={allSteps}
                  tables={tables}
                  screens={screens}
                  commonGroups={commonGroups}
                  validationErrors={validationErrors}
                  conventions={conventions}
                  group={group}
                  onChange={onChange}
                  onCommit={onCommit}
                  onNavigateCommon={onNavigateCommon}
                  readOnly={readOnly}
                />
              )}

              {step.kind === "log" && !isExtensionStep(step) && (
                <LogStepCardBody
                  step={step}
                  allSteps={allSteps}
                  onChange={onChange}
                  onCommit={onCommit}
                  conventions={conventions}
                  readOnly={readOnly}
                />
              )}

              {step.kind === "audit" && !isExtensionStep(step) && (
                <AuditStepCardBody
                  step={step}
                  allSteps={allSteps}
                  onChange={onChange}
                  onCommit={onCommit}
                  conventions={conventions}
                  readOnly={readOnly}
                />
              )}

              {step.kind === "transactionScope" && !isExtensionStep(step) && (
                <TransactionScopeStepCardBody
                  step={step}
                  allSteps={allSteps}
                  tables={tables}
                  screens={screens}
                  commonGroups={commonGroups}
                  validationErrors={validationErrors}
                  conventions={conventions}
                  group={group}
                  onChange={onChange}
                  onCommit={onCommit}
                  onNavigateCommon={onNavigateCommon}
                  readOnly={readOnly}
                />
              )}

              {step.kind === "jump" && !isExtensionStep(step) && (
                <JumpStepCardBody
                  step={step}
                  allSteps={allSteps}
                  onChange={onChange}
                  onCommit={onCommit}
                  readOnly={readOnly}
                />
              )}

              {step.kind === "workflow" && !isExtensionStep(step) && (
                <WorkflowStepCardBody
                  step={step}
                  allSteps={allSteps}
                  tables={tables}
                  screens={screens}
                  commonGroups={commonGroups}
                  validationErrors={validationErrors}
                  conventions={conventions}
                  group={group}
                  onChange={onChange}
                  onCommit={onCommit}
                  onNavigateCommon={onNavigateCommon}
                  readOnly={readOnly}
                />
              )}

              {/* #1260 Phase 2 sub-section B: eventPublish / eventSubscribe dispatch */}
              {/* #1282: group + conventions を追加 (payload/filter resolver context 用) */}
              {step.kind === "eventPublish" && !isExtensionStep(step) && (
                <EventPublishStepCardBody
                  step={step}
                  allSteps={allSteps}
                  onChange={onChange}
                  onCommit={onCommit}
                  readOnly={readOnly}
                  workspace={workspace}
                  group={group}
                  conventions={conventions}
                />
              )}

              {step.kind === "eventSubscribe" && !isExtensionStep(step) && (
                <EventSubscribeStepCardBody
                  step={step}
                  allSteps={allSteps}
                  onChange={onChange}
                  onCommit={onCommit}
                  readOnly={readOnly}
                  workspace={workspace}
                  group={group}
                  conventions={conventions}
                />
              )}

              {/* Phase-3 (#1145、#1163 review Phase-2 補足) 追加 3 dispatch: componentCall / aiCall / aiAgent */}
              {step.kind === "componentCall" && !isExtensionStep(step) && (
                <ComponentCallStepCardBody
                  step={step}
                  allSteps={allSteps}
                  onChange={onChange}
                  onCommit={onCommit}
                  readOnly={readOnly}
                  workspace={workspace}
                />
              )}

              {step.kind === "aiCall" && !isExtensionStep(step) && (
                <AiCallStepCardBody
                  step={step}
                  allSteps={allSteps}
                  onChange={onChange}
                  onCommit={onCommit}
                  readOnly={readOnly}
                  workspace={workspace}
                />
              )}

              {step.kind === "aiAgent" && !isExtensionStep(step) && (
                <AiAgentStepCardBody
                  step={step}
                  allSteps={allSteps}
                  onChange={onChange}
                  onCommit={onCommit}
                  readOnly={readOnly}
                  workspace={workspace}
                />
              )}
            </div>{/* end step-card-section data-level-min="detail" */}

          </div>
        )}
      </div>

      {/* サブステップ（再帰レンダリング） */}
      {subSteps.length > 0 && (
        <div className="sub-steps">
          {subSteps.map((sub, si) => (
            <div key={sub.id} className="mb-1">
              <StepCard
                step={sub}
                index={si}
                label={`${label}-S-${si + 1}`}
                allSteps={allSteps}
                tables={tables}
                screens={screens}
                commonGroups={commonGroups}
                onChange={(changes) => {
                  const arr = subSteps.slice();
                  const idx = arr.findIndex((s: Step) => s.id === sub.id);
                  if (idx >= 0) {
                    arr[idx] = { ...arr[idx], ...changes } as Step;
                    onChangeWithSubs({ subSteps: arr });
                  }
                }}
                onCommit={onCommit}
                onMoveUp={si > 0 ? () => {
                  const arr = subSteps.slice();
                  [arr[si - 1], arr[si]] = [arr[si], arr[si - 1]];
                  onChangeWithSubs({ subSteps: arr });
                  onCommit?.();
                } : undefined}
                onMoveDown={si < subSteps.length - 1 ? () => {
                  const arr = subSteps.slice();
                  [arr[si], arr[si + 1]] = [arr[si + 1], arr[si]];
                  onChangeWithSubs({ subSteps: arr });
                  onCommit?.();
                } : undefined}
                onDelete={() => {
                  const rest = subSteps.filter((s: Step) => s.id !== sub.id);
                  onChangeWithSubs({ subSteps: rest.length > 0 ? rest : undefined }); // 空の配列は書かない
                  onCommit?.();
                }}
                onDuplicate={() => {
                  // #1332 Codex 10 巡目 M1: subSteps の duplicate id 採番を LocalId に統一。
                  // group context があれば全体衝突回避、無ければ siblings ローカル。
                  const clone = JSON.parse(JSON.stringify(sub)) as Step;
                  const ids = group ? collectAllProcessFlowLocalIds(group) : new Set<string>(subSteps.map((s: Step) => String(s.id)));
                  clone.id = nextLocalId(ids, "step", 2) as LocalId;
                  const arr = subSteps.slice();
                  arr.splice(si + 1, 0, clone);
                  onChangeWithSubs({ subSteps: arr });
                  onCommit?.();
                }}
                onAddSubStep={(type) => handleSubAddSubStep(si, type)}
                onContextMenu={(e) => e.preventDefault()}
                onNavigateCommon={onNavigateCommon}
                depth={depth + 1}
                onOutdent={onOutdentSubStep ? () => onOutdentSubStep(sub.id) : undefined}
                onOutdentSubStep={(subSubId) => handleOutdentFromSubSteps(sub.id, subSubId)}
                validationErrors={validationErrors}
                conventions={conventions}
                group={group}
                editLevel={editLevel}
                onAskAi={onAskAi}
                readOnly={readOnly}
                workspace={workspace}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
