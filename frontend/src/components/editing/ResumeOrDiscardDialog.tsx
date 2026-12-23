import { useEffect, useRef } from "react";
import { useFocusTrap } from "../../hooks/useFocusTrap";
import "../../styles/editMode.css";

export interface ResumeOrDiscardDialogProps {
  onResume: () => void;
  onDiscard: () => void;
  onCancel: () => void;
  /**
   * false のとき「破棄して本体を読み込む」を出さない (#1762)。どのページで作ったか分からない下書きは、
   * もう片方のページ (画面デザイン / 画面項目) の編集かもしれないので、ここでは捨てず、「続ける」だけを出す
   */
  canDiscard?: boolean;
}

export function ResumeOrDiscardDialog({ onResume, onDiscard, onCancel, canDiscard = true }: ResumeOrDiscardDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);

  // 開いたら、ダイアログ自身にフォーカスする (フォーカスの閉じ込めより先に宣言する: すでに中にあれば、動かさない)
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);
  // Esc は「あとで決める」(取り消し)。Tab はダイアログの中で循環する
  useFocusTrap(dialogRef, true, onCancel);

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
        aria-labelledby="resume-or-discard-title"
        tabIndex={-1}
        ref={dialogRef}
      >
        <div className="edit-mode-modal-header">
          <h5 id="resume-or-discard-title" className="edit-mode-modal-title">
            前回の編集の続き (未保存の下書き) があります
          </h5>
          <button
            type="button"
            className="btn-close"
            onClick={onCancel}
            aria-label="閉じる"
          />
        </div>
        <div className="edit-mode-modal-body">
          <p>保存していない編集の下書きが残っています。続きを編集しますか？</p>
          {!canDiscard && (
            <p className="edit-mode-modal-note" data-testid="resume-discard-unavailable">
              この下書きは、どのページ (画面デザイン / 画面項目) で作ったものか分からないため、ここでは破棄できません。
            </p>
          )}
          <div className="edit-mode-modal-footer">
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={onCancel}
              data-testid="resume-cancel"
            >
              キャンセル
            </button>
            {canDiscard && (
              <button
                type="button"
                className="btn btn-outline-danger btn-sm"
                onClick={onDiscard}
                data-testid="resume-discard"
              >
                破棄して本体を読み込む
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={onResume}
              data-testid="resume-continue"
            >
              続ける
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
