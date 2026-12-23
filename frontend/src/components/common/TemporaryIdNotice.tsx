/**
 * 仮の ID の案内 (#1763)。作成の窓が入れた仮の ID (`screen-001` など) のままの設計を開いたとき、編集画面の上に 1 行で出す。
 * 仮であることと、直し方 (「ID を変更…」で意味のある英語の ID へ。参照もまとめて書き換わる) を見せる。設計の点検も「仮の ID が残っています」(情報) で知らせる。
 * 仮の ID の見分けは shared の isTemporaryId (作成の窓・点検と同じ決まり)。
 */
import { isTemporaryId, isTemporaryPhysicalName } from "@harmony/shared";
import "../../styles/temporaryIdNotice.css";

export interface TemporaryIdNoticeProps {
  id: string | undefined | null;
  /** テーブルの物理名 (仮の物理名 table_001 も知らせる) */
  physicalName?: string;
  /** 「ID を変更…」を押したとき (ID 変更の窓を開く)。無ければボタンを出さない */
  onRename?: () => void;
  /** ID を変更できない理由 (閲覧中・保存していない変更がある)。あればボタンを押せない */
  renameDisabledReason?: string | null;
}

export function TemporaryIdNotice({ id, physicalName, onRename, renameDisabledReason }: TemporaryIdNoticeProps) {
  const tempId = isTemporaryId(id ?? undefined);
  const tempPhysical = isTemporaryPhysicalName(physicalName);
  if (!tempId && !tempPhysical) return null;
  return (
    <div className="temp-id-notice" role="note" data-testid="temporary-id-notice">
      <span className="temp-id-notice-badge">仮</span>
      <span className="temp-id-notice-text">
        {tempId && <>ID <code>{id}</code> は仮の ID です (ファイル名・URL・参照に使われます)。意味のある英語の ID に変えてください。</>}
        {tempPhysical && <>物理名 <code>{physicalName}</code> は仮の名前です (DB のテーブル名になります)。英語の名前に直してください。</>}
      </span>
      {tempId && onRename && (
        <button type="button" className="btn btn-sm btn-outline-secondary temp-id-notice-btn" onClick={onRename} disabled={!!renameDisabledReason}
          title={renameDisabledReason ?? "ID を変更します (参照している設計もまとめて書き換えます)"} data-testid="temporary-id-rename">
          <i className="bi bi-tag" /> ID を変更…
        </button>
      )}
    </div>
  );
}
