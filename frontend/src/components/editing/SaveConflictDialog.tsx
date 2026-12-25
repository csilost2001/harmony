/**
 * SaveConflictDialog.tsx — spec §9.3 last-save-wins 警告ダイアログ
 *
 * 複数の active EditSession が並存している状態で save を試みた際に表示される確認ダイアログ。
 * backend が `{ ok: false, conflict: { other: { ... } } }` を返した場合に useEditSession が本コンポーネントを表示する。
 *
 * data-testid="overwrite-confirm-btn" は e2e spec `multi-session-branching.spec.ts:123` が参照する。
 */

import { useRef } from "react";
import { friendlyLabel } from "../../utils/participantLabel";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import "../../styles/editMode.css";

export interface ConflictInfo {
  editSessionId: string;
  savedBy: string;
  savedAt: string;
  displayLabel: string;
  /** "external" = 編集セッションを通らない書き込み (AI の MCP・別の操作など) が、編集を始めた (読み直した) あとにあった (#1775) */
  kind?: "session" | "external";
}

export interface SaveConflictDialogProps {
  conflict: ConflictInfo;
  onOverwrite: () => void;
  onCancel: () => void;
  /** 上書きすると消える、ほかで足されたもの (画面の遷移・図の位置など) の知らせ。あるときだけ出す (#1831) */
  overwriteNotice?: string | null;
}

export function SaveConflictDialog({ conflict, onOverwrite, onCancel, overwriteNotice }: SaveConflictDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  // Esc は「上書きしない」(取り消し)。Tab はダイアログの中で循環する
  useFocusTrap(dialogRef, true, onCancel);
  const savedAtFormatted = (() => {
    try {
      const d = new Date(conflict.savedAt);
      return d.toLocaleString("ja-JP", { dateStyle: "short", timeStyle: "short" });
    } catch {
      return conflict.savedAt;
    }
  })();

  return (
    <div
      className="edit-mode-modal-backdrop"
      onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}
      role="presentation"
    >
      <div
        className="edit-mode-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="save-conflict-modal-title"
        tabIndex={-1}
        ref={dialogRef}
      >
        <div className="edit-mode-modal-header">
          <h5 id="save-conflict-modal-title" className="edit-mode-modal-title">
            上書き確認
          </h5>
          <button
            type="button"
            className="btn-close"
            onClick={onCancel}
            aria-label="閉じる"
          />
        </div>
        <div className="edit-mode-modal-body">
          {conflict.kind === "external" ? (
            <p data-testid="save-conflict-external">
              編集を始めたあと (または最後に読み直したあと) に、編集セッションを通らない書き込み (AI・別の操作など、{savedAtFormatted})
              で本体ファイルが更新されています。
            </p>
          ) : (
            <p>
              別の編集セッション (<strong>{friendlyLabel(conflict.displayLabel)}</strong>、{savedAtFormatted} 保存)
              で本体ファイルが更新されています。
            </p>
          )}
          <p>今回の保存で上書きしますか？</p>
          {overwriteNotice && <p data-testid="save-conflict-overwrite-notice" role="note"><strong>{overwriteNotice}</strong></p>}
          <p className="text-muted" style={{ fontSize: "0.85em" }}>
            ※ 上書きすると相手の保存済み内容は失われます (last-save-wins)。キャンセルすると、あなたの変更は残ります (保存はしません)。
          </p>
        </div>
        <div className="edit-mode-modal-footer">
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onCancel}
            data-testid="save-conflict-cancel"
          >
            キャンセル
          </button>
          <button
            type="button"
            className="btn btn-warning btn-sm"
            onClick={onOverwrite}
            data-testid="overwrite-confirm-btn"
          >
            上書きする
          </button>
        </div>
      </div>
    </div>
  );
}
