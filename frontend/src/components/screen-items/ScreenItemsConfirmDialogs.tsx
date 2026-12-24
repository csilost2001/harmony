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
  /**
   * ID のほかに保存していない変更があるか (#1775 の 6)。あれば、先に保存してから、サーバで ID を変える
   * (サーバが処理フローと画面のファイルを書き換えるので、保存していない変更を、そのあとの読み直しで失わないため)
   */
  saveFirst?: boolean;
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
            <p className="mt-2 mb-1" data-testid="pending-rename-no-undo">
              <strong>この変更は「元に戻す」では戻せません。</strong>処理フローのファイルも書き換えるためです。戻すときは、もう一度 ID を変えてください。
            </p>
            {pendingRename.saveFirst ? (
              <p className="mb-0" data-testid="pending-rename-note">
                保存していない変更があります。「保存して変える」を押すと、先にこの画面を保存してから ID を変え、変えたあとの画面を読み直します。
                保存できなかったとき (衝突を含む) は、ID は変えません。保存したくなければ「やめる」を押してください (ID は元に戻り、ほかの変更はそのまま残ります)。
              </p>
            ) : (
              <p className="mb-0" data-testid="pending-rename-note">ID を変えたあと、サーバが書き換えた画面を読み直します。</p>
            )}
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={handleCancelRename} data-testid="pending-rename-cancel">
              {pendingRename.saveFirst ? "やめる" : "キャンセル"}
            </button>
            <button type="button" className="btn btn-primary" onClick={handleConfirmRename} data-testid="pending-rename-confirm">
              {pendingRename.saveFirst ? "保存して変える" : "リネーム実行"}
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
            <p className="mt-2 mb-0">
              <strong>この変更は「元に戻す」では戻せません。</strong>処理フローのファイルも書き換えるためです。リセットのあと、サーバが書き換えた画面を読み直します。
            </p>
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

/** 画面に置いた項目の行を消すとき、置いた部品をどうするか (#1768 X-12) */
export interface PendingItemDelete {
  idx: number;
  itemId: string;
  label: string;
  /** その項目を置いた部品の ID */
  nodeIds: string[];
  /** あとで続けること (キーボードで消したときの、次の行への移動など) */
  after?: () => void;
}

export function PendingItemDeleteDialog({ pending, onRemoveBoth, onRemoveItemOnly, onCancel }: {
  pending: PendingItemDelete;
  onRemoveBoth: () => void;
  onRemoveItemOnly: () => void;
  onCancel: () => void;
}) {
  return (
    <ModalShell className="modal show d-block" style={{ background: "rgba(0,0,0,0.45)" }} onEscape={onCancel}>
      <div className="modal-dialog" data-testid="item-delete-choice">
        <div className="modal-content">
          <div className="modal-header">
            <h5 className="modal-title">画面に置いてある項目を消します</h5>
          </div>
          <div className="modal-body">
            <p className="mb-1">項目「{pending.label}」(<code>{pending.itemId}</code>) は、デザインの部品 {pending.nodeIds.length} つに置いてあります。</p>
            <p className="mb-0">項目だけを消すと、部品は無い項目を指したまま残ります (要確認の誤りになります)。どちらも「元に戻す」で戻せます。</p>
          </div>
          <div className="modal-footer">
            <button type="button" className="btn btn-secondary" onClick={onCancel} data-testid="item-delete-cancel">やめる</button>
            <button type="button" className="btn btn-outline-secondary" onClick={onRemoveItemOnly} data-testid="item-delete-item-only">項目だけ消して部品を残す</button>
            <button type="button" className="btn btn-danger" onClick={onRemoveBoth} data-testid="item-delete-both" autoFocus>部品も消す</button>
          </div>
        </div>
      </div>
    </ModalShell>
  );
}
