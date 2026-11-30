/**
 * 画面項目の ID リネーム・ID リセットの確認ダイアログ。ScreenItemsView から #1611 で分けた。
 */
import { ModalShell } from "../common/ModalShell";

type AffectedGroup = { id: string; name: string; refCount: number };

export interface PendingRename {
  idx: number;
  oldId: string;
  newId: string;
  affectedGroups: AffectedGroup[];
  totalRefs: number;
}

export interface PendingReset {
  resets: Array<{ idx: number; oldId: string; newId: string }>;
  affectedGroups: AffectedGroup[];
  totalRefs: number;
}

export function PendingRenameDialog({ pendingRename, handleCancelRename, handleConfirmRename }: {
  pendingRename: PendingRename;
  handleCancelRename: () => void;
  handleConfirmRename: () => void;
}) {
  return (
    <ModalShell className="modal show d-block" style={{ background: "rgba(0,0,0,0.45)" }} onEscape={handleCancelRename}>
      <div className="modal-dialog">
        <div className="modal-content">
          <div className="modal-header">
            <h5 className="modal-title">ID リネームの確認</h5>
          </div>
          <div className="modal-body">
            <p>
              <code className="me-1">{pendingRename.oldId}</code>
              <span className="me-1">→</span>
              <code>{pendingRename.newId}</code>
            </p>
            <p className="mb-1">
              以下の処理フロー ({pendingRename.affectedGroups.length} 件、計 {pendingRename.totalRefs} 箇所) の参照が自動追従されます:
            </p>
            <ul className="mb-0">
              {pendingRename.affectedGroups.map((ag) => (
                <li key={ag.id}>{ag.name}（{ag.refCount} 箇所）</li>
              ))}
            </ul>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={handleCancelRename}>
              キャンセル
            </button>
            <button type="button" className="btn btn-primary" onClick={handleConfirmRename}>
              リネーム実行
            </button>
          </div>
        </div>
      </div>
    </ModalShell>
  );
}

export function PendingResetDialog({ pendingReset, handleCancelReset, handleConfirmReset }: {
  pendingReset: PendingReset;
  handleCancelReset: () => void;
  handleConfirmReset: () => void;
}) {
  return (
    <ModalShell className="modal show d-block" style={{ background: "rgba(0,0,0,0.45)" }} onEscape={handleCancelReset}>
      <div className="modal-dialog">
        <div className="modal-content">
          <div className="modal-header">
            <h5 className="modal-title">IDリセットの確認</h5>
          </div>
          <div className="modal-body">
            <p>以下の ID を自動採番形式にリセットします:</p>
            <ul className="mb-2">
              {pendingReset.resets.map(({ oldId, newId }) => (
                <li key={oldId}>
                  <code className="me-1">{oldId}</code>
                  <span className="me-1">→</span>
                  <code>{newId}</code>
                </li>
              ))}
            </ul>
            <p className="mb-1">
              以下の処理フロー ({pendingReset.affectedGroups.length} 件、計 {pendingReset.totalRefs} 箇所) の参照が自動追従されます:
            </p>
            <ul className="mb-0">
              {pendingReset.affectedGroups.map((ag) => (
                <li key={ag.id}>{ag.name}（{ag.refCount} 箇所）</li>
              ))}
            </ul>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={handleCancelReset}>
              キャンセル
            </button>
            <button type="button" className="btn btn-primary" onClick={handleConfirmReset}>
              リセット実行
            </button>
          </div>
        </div>
      </div>
    </ModalShell>
  );
}
