import type { EditMode } from "../../hooks/useEditSession";
import "../../styles/editMode.css";
import { friendlyLabel } from "../../utils/participantLabel";
import { getActiveTabId } from "../../store/tabStore";
import { getChangeSource, requestShowChanges } from "../../utils/changeSource";
import { describeSaveStatus, useSaveStatus } from "../../store/saveStatus";
import { useBridgeConnected } from "../../hooks/useBridgeConnected";

interface Props {
  mode: EditMode;
  onStartEditing: () => void;
  onSave: () => void;
  onDiscardClick: () => void;
  onForceReleaseClick: () => void;
  saving?: boolean;
  /** 未保存の変更があるか。false のあいだは「保存」を押せない (省略時は常に押せる) */
  dirty?: boolean;
  ownerLabel?: string;
  /**
   * 頁の見出しの右に、ほかのボタンと 1 行で並べる (独立の帯にしない #1765)。帯の背景・下線を付けず、
   * 「← 押すと…」の案内は、幅に余裕があるときだけ出す (編集開始のボタンの名前の補足 (title) には、いつも出る)
   */
  inline?: boolean;
}

export function EditModeToolbar({
  mode,
  onStartEditing,
  onSave,
  onDiscardClick,
  onForceReleaseClick,
  saving = false,
  dirty,
  ownerLabel,
  inline = false,
}: Props) {
  const cls = (state: string) => `edit-mode-toolbar edit-mode-toolbar--${state}${inline ? " edit-mode-toolbar--inline" : ""}`;
  const status = useSaveStatus();
  const connected = useBridgeConnected();
  if (mode.kind === "readonly") {
    return (
      <div className={cls("readonly")} data-testid="edit-mode-toolbar">
        <span className="edit-mode-state" data-testid="edit-mode-state">
          <i className="bi bi-eye" />
          閲覧中
        </span>
        <button
          type="button"
          className="edit-mode-btn edit-mode-btn-primary"
          onClick={onStartEditing}
          title="編集を始める (押すと、入力や追加ができるようになります)"
          data-testid="edit-mode-start"
        >
          <i className="bi bi-pencil me-1" />
          編集開始
        </button>
        <span className="edit-mode-hint" data-testid="edit-mode-readonly-hint">← 押すと、入力や追加ができるようになります</span>
      </div>
    );
  }

  if (mode.kind === "editing") {
    return (
      <div className={cls("editing")} data-testid="edit-mode-toolbar">
        <span className="edit-mode-state edit-mode-state--editing" data-testid="edit-mode-state">
          <i className="bi bi-pencil-square" />
          編集中
        </span>
        <button
          type="button"
          className="edit-mode-btn edit-mode-btn-success"
          onClick={onSave}
          disabled={saving || dirty === false}
          title={dirty === false ? "変更がないので、保存するものはありません" : "保存 (Ctrl+S)"}
          data-testid="edit-mode-save"
        >
          {saving ? (
            <>
              <i className="bi bi-hourglass-split me-1" />
              保存中...
            </>
          ) : (
            <>
              <i className="bi bi-check-lg me-1" />
              保存
            </>
          )}
        </button>
        {dirty === true && !!getChangeSource(getActiveTabId()) && (
          <button
            type="button"
            className="edit-mode-btn edit-mode-btn-secondary"
            onClick={requestShowChanges}
            disabled={saving}
            title="保存する前に、何が変わったかを確かめる"
            data-testid="edit-mode-changes"
          >
            <i className="bi bi-card-checklist me-1" />
            変更点
          </button>
        )}
        <button
          type="button"
          className="edit-mode-btn edit-mode-btn-secondary"
          onClick={onDiscardClick}
          disabled={saving}
          title={dirty === false ? "編集をやめて、閲覧に戻ります (保存した内容は残ります)" : "編集をやめて、保存していない変更を捨てます"}
          data-testid="edit-mode-discard"
        >
          {/* 変更が無い (保存済み) ときは、「破棄」だと、保存した内容まで消えるように読めるので、「編集を終える」と出す (ISSUE #1528 e) */}
          <i className={`bi ${dirty === false ? "bi-box-arrow-left" : "bi-x-lg"} me-1`} />
          {dirty === false ? "編集を終える" : "破棄"}
        </button>
        {dirty !== undefined && (() => {
          const st = describeSaveStatus(dirty, status, connected);
          return <span className={`edit-mode-save-status is-${st.tone}`} role="status" title={st.text} data-testid="edit-mode-save-status">{st.text}</span>;
        })()}
      </div>
    );
  }

  if (mode.kind === "locked-by-other") {
    const label = friendlyLabel(ownerLabel ?? mode.ownerSessionId);
    return (
      <div className={cls("locked")} data-testid="edit-mode-toolbar">
        <span className="edit-mode-lock-info" data-testid="edit-mode-lock-info">
          <i className="bi bi-lock-fill me-1" />
          {label} が編集中
        </span>
        <button
          type="button"
          className="edit-mode-btn edit-mode-btn-warning"
          onClick={onForceReleaseClick}
          data-testid="edit-mode-force-release"
        >
          <i className="bi bi-unlock me-1" />
          強制解除
        </button>
      </div>
    );
  }

  if (mode.kind === "force-released-pending") {
    return (
      <div className={cls("force-released")} data-testid="edit-mode-toolbar">
        <span className="edit-mode-alert" data-testid="edit-mode-forced-out-notice">
          <i className="bi bi-exclamation-triangle-fill me-1" />
          編集権限が解除されました
        </span>
      </div>
    );
  }

  if (mode.kind === "after-force-unlock") {
    return (
      <div className={cls("after-force-unlock")} data-testid="edit-mode-toolbar">
        <span className="edit-mode-alert" data-testid="edit-mode-after-force-unlock-notice">
          <i className="bi bi-unlock-fill me-1" />
          強制解除完了 — 引継ぎを選択してください
        </span>
      </div>
    );
  }

  return null;
}
