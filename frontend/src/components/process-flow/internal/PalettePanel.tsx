// Phase-3 (#1145): ProcessFlowEditor.tsx 左サイドバー (パレット) を抽出。
// 基本ステップ button / カスタムステップ button / テンプレート dropdown。

import { useState, type ReactNode } from "react";
import type { StepKind as StepType } from "../../../types/v3";
import { STEP_TEMPLATES } from "../../../utils/processFlowMetadata";
import { ToolbarStepButton, CustomStepButton } from "./PaletteButtons";
import { HelpHint } from "../../help/HelpHint";
import { useVisibleStepKinds } from "./stepKindVisibility";

export interface PalettePanelProps {
  stepFilter: string;
  onChangeStepFilter: (q: string) => void;
  filteredStepTypes: StepType[];
  customStepCards: [string, { label: string; icon: string; description: string }][];
  showTemplates: boolean;
  onToggleTemplates: () => void;
  onAddStep: (kind: StepType) => void;
  onAddTemplate: (templateId: string) => void;
  isReadonly: boolean;
  /** 利用者が保存した工程の並び (スニペット) のメニュー */
  snippetSlot?: ReactNode;
  /** 工程の目次 (入れ子の構造を見渡し、該当の工程へ移る)。渡すと、パレットの上に「ブロック / 目次」の切り替えが出る */
  outlineSlot?: ReactNode;
}

export function PalettePanel({
  stepFilter,
  onChangeStepFilter,
  filteredStepTypes,
  customStepCards,
  showTemplates,
  onToggleTemplates,
  onAddStep,
  onAddTemplate,
  isReadonly,
  snippetSlot,
  outlineSlot,
}: PalettePanelProps) {
  const [tab, setTab] = useState<"blocks" | "outline">("blocks");
  // 「基本だけ」: 探す前は基本の 8 種と使っている種類だけ。探したときは、隠した種類も出す (#1766)
  const visible = useVisibleStepKinds(filteredStepTypes);
  const searching = stepFilter.trim() !== "";
  const stepTypes = searching ? filteredStepTypes : visible.kinds;
  return (
    <aside className="process-flow-palette-pane">
      <div className="process-flow-pane-header">
        <div>
          <h2>ブロック<HelpHint topic="processFlow.overview" /></h2>
        </div>
        {!isReadonly && tab === "blocks" && <span className="process-flow-pane-badge">D&D</span>}
      </div>
      {outlineSlot && (
        <div className="process-flow-palette-tabs" role="tablist" aria-label="左の欄の切り替え">
          <button type="button" role="tab" aria-selected={tab === "blocks"} className={tab === "blocks" ? "on" : ""} onClick={() => setTab("blocks")} data-testid="palette-tab-blocks">ブロック</button>
          <button type="button" role="tab" aria-selected={tab === "outline"} className={tab === "outline" ? "on" : ""} onClick={() => setTab("outline")} data-testid="palette-tab-outline">目次</button>
        </div>
      )}
      {tab === "outline" && outlineSlot ? outlineSlot : (<>
      <div className="process-flow-palette-search">
        <i className="bi bi-search" />
        <input
          value={stepFilter}
          onChange={(e) => onChangeStepFilter(e.target.value)}
          placeholder="ブロックを検索"
          aria-label="ブロックを検索"
        />
      </div>
      <div className="step-toolbar">
        <div className="process-flow-palette-section">基本ステップ</div>
        {stepTypes.map((type) => (
          <ToolbarStepButton
            key={type}
            type={type}
            onClick={() => onAddStep(type)}
            disabled={isReadonly}
          />
        ))}
        {stepTypes.length === 0 && (
          <div className="process-flow-palette-empty">該当するブロックがありません</div>
        )}
        {!searching && visible.hidden > 0 && (
          <button type="button" className="step-template-btn" onClick={visible.onShowAll} data-testid="palette-show-all-blocks"
            title="「基本だけ」で隠しているブロックも出す (表示の設定は変えない。探す欄に打てば、隠したブロックも探せる)">
            <i className="bi bi-three-dots" />
            すべてのブロック (ほかに {visible.hidden} 種)
          </button>
        )}
        {customStepCards.length > 0 && (
          <>
            <div className="step-toolbar-sep" />
            <div className="process-flow-palette-section">カスタム</div>
            {customStepCards.map(([id, step]) => (
              <CustomStepButton
                key={id}
                id={id}
                label={step.label}
                icon={step.icon}
                description={step.description}
              />
            ))}
          </>
        )}
        <div className="step-toolbar-sep" />
        <div className="process-flow-template-anchor">
          <button
            className="step-template-btn"
            onClick={onToggleTemplates}
            disabled={isReadonly}
          >
            <i className="bi bi-collection" />
            テンプレート
          </button>
          {showTemplates && (
            <div className="template-dropdown">
              {STEP_TEMPLATES.map((tpl) => (
                <div
                  key={tpl.id}
                  className="template-dropdown-item"
                  onClick={() => onAddTemplate(tpl.id ?? "")}
                >
                  <div className="template-dropdown-item-label">{tpl.label}</div>
                  <div className="template-dropdown-item-desc">{tpl.description}</div>
                </div>
              ))}
            </div>
          )}
        </div>
        {snippetSlot && <div className="process-flow-template-anchor">{snippetSlot}</div>}
      </div>
      </>)}
    </aside>
  );
}
