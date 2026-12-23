// Phase-3 (#1145): ProcessFlowEditor.tsx からステップカードの右クリックコンテキストメニューを抽出。
// 通常モード ⇔ サブステップ追加 (subType picker) モードの切替を内部 prop 経由で受ける。

import type { StepKind as StepType } from "../../../types/v3";
import { useVisibleStepKinds } from "./stepKindVisibility";
import { STEP_TYPE_ICONS, STEP_TYPE_LABELS, STEP_TYPE_COLORS } from "../../../utils/processFlowMetadata";
import { ALL_SUB_STEP_TYPES } from "./stepCardConstants";

export interface StepContextMenuProps {
  x: number;
  y: number;
  stepId: string;
  /** subType picker mode (サブステップ追加候補一覧を表示) */
  subTypePickerOpen: boolean;
  /** クリップボードが空かどうかで「貼り付け」項目を出すか決める */
  hasClipboard: boolean;
  /** subType picker 切替 */
  onToggleSubTypePicker: (open: boolean) => void;
  /** 「前/後ろに挿入」(other ステップ) */
  onInsertBefore: () => void;
  onInsertAfter: () => void;
  /** 「前/後ろに貼り付け」 */
  onPasteBefore: () => void;
  onPasteAfter: () => void;
  /** 単一ステップ操作 */
  onCopy: () => void;
  onCut: () => void;
  onDuplicate: () => void;
  onAddSubStep: (kind: StepType) => void;
  /** AI 依頼 (group / step lookup は親側で実施済の前提) */
  onAskAi: () => void;
  onDelete: () => void;
  /** 選んだ工程 (無ければ、この工程) を、トランザクション・繰り返しで囲む (続編 第 8 弾 #147) */
  onWrap?: (kind: "transactionScope" | "loop") => void;
  /** 囲む対象の数 (メニューの文言に出す) */
  wrapCount?: number;
}

export function StepContextMenu({
  x,
  y,
  stepId: _stepId,
  subTypePickerOpen,
  hasClipboard,
  onToggleSubTypePicker,
  onInsertBefore,
  onInsertAfter,
  onPasteBefore,
  onPasteAfter,
  onCopy,
  onCut,
  onDuplicate,
  onAddSubStep,
  onAskAi,
  onDelete,
  onWrap,
  wrapCount = 1,
}: StepContextMenuProps) {
  // 「基本だけ」: 基本の 8 種と、この処理フローで使っている種類だけ。「すべてのブロック」で全部 (#1766)
  const subKinds = useVisibleStepKinds(ALL_SUB_STEP_TYPES);
  return (
    <div
      className="step-context-menu"
      style={{ top: y, left: x }}
      onClick={(e) => e.stopPropagation()}
    >
      {!subTypePickerOpen ? (
        <>
          <button className="step-context-menu-item" onClick={onInsertBefore}>
            <i className="bi bi-plus-circle" /> 前に挿入
          </button>
          <button className="step-context-menu-item" onClick={onInsertAfter}>
            <i className="bi bi-plus-square" /> 後に挿入
          </button>
          {/* 貼り付け・コピー・カット・削除は、キーの名前を横に出す (もとの処理フローの見出しの下の「Ctrl+C コピー・Ctrl+V 貼付」の案内の代わり #1765)。
              写したものが無いときも、貼り付けは見せたまま押せなくする (どのキーで何ができるかが分かるように) */}
          <button className="step-context-menu-item" onClick={onPasteBefore} disabled={!hasClipboard}
            title={hasClipboard ? undefined : "先に工程をコピーかカットすると、貼り付けられます"}>
            <i className="bi bi-clipboard-plus" /> 前に貼り付け
          </button>
          <button className="step-context-menu-item" onClick={onPasteAfter} disabled={!hasClipboard}
            title={hasClipboard ? "選んだ工程の後ろに貼り付け (Ctrl+V)" : "先に工程をコピーかカットすると、貼り付けられます"}>
            <i className="bi bi-clipboard-plus" /> 後に貼り付け<kbd className="step-context-menu-key">Ctrl+V</kbd>
          </button>
          <div className="step-context-menu-sep" />
          <button className="step-context-menu-item" onClick={onCopy}>
            <i className="bi bi-files" /> コピー<kbd className="step-context-menu-key">Ctrl+C</kbd>
          </button>
          <button className="step-context-menu-item" onClick={onCut}>
            <i className="bi bi-scissors" /> カット<kbd className="step-context-menu-key">Ctrl+X</kbd>
          </button>
          <button className="step-context-menu-item" onClick={onDuplicate}>
            <i className="bi bi-copy" /> 複製
          </button>
          <button
            className="step-context-menu-item"
            onClick={() => onToggleSubTypePicker(true)}
          >
            <i className="bi bi-diagram-2" /> サブステップ追加 ▶
          </button>
          {onWrap && (
            <>
              <button className="step-context-menu-item" onClick={() => onWrap("transactionScope")} data-testid="step-wrap-tx">
                <i className="bi bi-shield-check" /> {wrapCount > 1 ? `選んだ ${wrapCount} 工程` : "この工程"}をトランザクションで囲む
              </button>
              <button className="step-context-menu-item" onClick={() => onWrap("loop")} data-testid="step-wrap-loop">
                <i className="bi bi-arrow-repeat" /> {wrapCount > 1 ? `選んだ ${wrapCount} 工程` : "この工程"}を繰り返しで囲む
              </button>
            </>
          )}
          <div className="step-context-menu-sep" />
          <button className="step-context-menu-item" onClick={onAskAi}>
            <i className="bi bi-robot" /> このステップを AI に依頼
          </button>
          <button className="step-context-menu-item danger" onClick={onDelete}>
            <i className="bi bi-trash" /> 削除<kbd className="step-context-menu-key">Delete</kbd>
          </button>
        </>
      ) : (
        <>
          <button
            className="step-context-menu-item"
            onClick={() => onToggleSubTypePicker(false)}
          >
            <i className="bi bi-arrow-left" /> 戻る
          </button>
          <div className="step-context-menu-sep" />
          {subKinds.kinds.map((t: StepType) => (
            <button
              key={t}
              className="step-context-menu-item"
              onClick={() => onAddSubStep(t)}
            >
              <i className={`bi ${STEP_TYPE_ICONS[t]}`} style={{ color: STEP_TYPE_COLORS[t] }} />
              {" "}
              {STEP_TYPE_LABELS[t]}
            </button>
          ))}
{subKinds.hidden > 0 && (<button type="button" className="step-context-menu-item" onClick={subKinds.onShowAll} data-testid="sub-step-show-all" title="「基本だけ」で隠しているブロックも出す (表示の設定は変えない)"><i className="bi bi-three-dots" /> すべてのブロック (ほかに {subKinds.hidden} 種)</button>)}
        </>
      )}
    </div>
  );
}
