/**
 * 編集セッションの共通表示: 他の保存のお知らせ・編集開始/保存/破棄のツールバー・各種確認ダイアログ。
 * useEditableDocument の `chrome` をそのまま渡す。
 */
import type { EditMode, SaveConflictInfo } from "../../hooks/useEditSession";
import { ServerChangeBanner } from "../common/ServerChangeBanner";
import { EditModeToolbar } from "./EditModeToolbar";
import { DiscardConfirmDialog, ForceReleaseConfirmDialog, ForcedOutChoiceDialog, AfterForceUnlockChoiceDialog } from "./ConfirmDialogs";
import { SaveConflictDialog } from "./SaveConflictDialog";
import { ResumeDraftBanner } from "./ResumeDraftBanner";
import type { LeftoverDifferent } from "../../hooks/useLeftoverDraft";
import "../../styles/editMode.css";

export interface EditSessionChromeProps {
  mode: EditMode;
  saving: boolean;
  /** 未保存の変更があるか (なければ「保存」を押せない) */
  dirty: boolean;
  serverChanged: boolean;
  /** 保存に失敗したときの案内 (なければ null) */
  saveError: string | null;
  onDismissSaveError: () => void;
  saveConflict: SaveConflictInfo | null;
  showDiscard: boolean;
  showForceRelease: boolean;
  /** 前回の編集の続き (中身が原本と違うときだけ。帯で出す #1764) */
  resumeLeftover: LeftoverDifferent | null;
  lockedByOther: { ownerSessionId: string } | null;
  onStartEditing: () => void | Promise<void>;
  onSave: () => void;
  onDiscardClick: () => void;
  onForceReleaseClick: () => void;
  onReloadServer: () => void | Promise<void>;
  onDismissServerBanner: () => void;
  onForcedOutChoice: (c: "discard" | "continue" | "adopt") => void | Promise<void>;
  onAfterForceUnlockChoice: (c: "discard" | "adopt" | "continue") => void | Promise<void>;
  onResume: () => void | Promise<void>;
  /** 続きを捨てる (帯の「捨てる」の確認のあと) */
  onResumeDiscard: () => void | Promise<void>;
  onDiscardConfirm: () => void | Promise<void>;
  onDiscardCancel: () => void;
  onForceReleaseConfirm: () => void | Promise<void>;
  onForceReleaseCancel: () => void;
  onSaveConflictOverwrite: () => void | Promise<void>;
  onSaveConflictCancel: () => void;
  /** true: 閲覧中 / 編集開始・保存の並びを、ここに帯で出さない (頁の見出しに EditSessionToolbar で置く #1765) */
  toolbarInHeader?: boolean;
}

/** 頁の見出しの右に置く、閲覧中 / 編集開始・保存・編集を終える・保存の状態 (#1765) */
export function EditSessionToolbar(p: EditSessionChromeProps) {
  return (
    <EditModeToolbar
      inline
      mode={p.mode}
      onStartEditing={p.onStartEditing}
      onSave={p.onSave}
      onDiscardClick={p.onDiscardClick}
      onForceReleaseClick={p.onForceReleaseClick}
      saving={p.saving}
      dirty={p.dirty}
      ownerLabel={p.lockedByOther?.ownerSessionId}
    />
  );
}

export function EditSessionChrome(p: EditSessionChromeProps) {
  const { mode } = p;
  return (
    <>
      {p.serverChanged && <ServerChangeBanner onReload={p.onReloadServer} onDismiss={p.onDismissServerBanner} />}
      {p.saveError && (
        <p className="edit-save-error" role="alert" data-testid="edit-save-error">
          <i className="bi bi-exclamation-triangle-fill" /> {p.saveError}
          <button type="button" className="edit-save-error__close" onClick={p.onDismissSaveError} aria-label="閉じる"><i className="bi bi-x-lg" /></button>
        </p>
      )}
      {!p.toolbarInHeader && <EditModeToolbar
        mode={mode}
        onStartEditing={p.onStartEditing}
        onSave={p.onSave}
        onDiscardClick={p.onDiscardClick}
        onForceReleaseClick={p.onForceReleaseClick}
        saving={p.saving}
        dirty={p.dirty}
        ownerLabel={p.lockedByOther?.ownerSessionId}
      />}
      {mode.kind === "force-released-pending" && <ForcedOutChoiceDialog previousDraftExists={mode.previousDraftExists} onChoice={p.onForcedOutChoice} />}
      {mode.kind === "after-force-unlock" && <AfterForceUnlockChoiceDialog previousOwner={mode.previousOwner} onChoice={p.onAfterForceUnlockChoice} />}
      {p.resumeLeftover && <ResumeDraftBanner leftover={p.resumeLeftover} onContinue={p.onResume} onDiscard={p.onResumeDiscard} />}
      {p.showDiscard && <DiscardConfirmDialog onConfirm={p.onDiscardConfirm} onCancel={p.onDiscardCancel} />}
      {p.showForceRelease && p.lockedByOther && <ForceReleaseConfirmDialog ownerSessionId={p.lockedByOther.ownerSessionId} onConfirm={p.onForceReleaseConfirm} onCancel={p.onForceReleaseCancel} />}
      {p.saveConflict && <SaveConflictDialog conflict={p.saveConflict} onOverwrite={p.onSaveConflictOverwrite} onCancel={p.onSaveConflictCancel} />}
    </>
  );
}
