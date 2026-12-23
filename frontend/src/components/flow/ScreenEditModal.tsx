import { useState, useEffect, useId, useRef } from "react";
import type { ScreenType } from "../../types/flow";
import { SCREEN_TYPE_LABELS } from "../../types/flow";
import type { PageLayoutEntry } from "../../types/v3/harmony";
import { EntityIdInput, type EntityIdValidationState } from "../common/EntityIdInput";
import { useFocusTrap } from "../../hooks/useFocusTrap";

export interface ScreenFormData {
  name: string;
  type: ScreenType;
  path: string;
  description: string;
  /** purpose='page' のときに設定する PageLayout ID (編集時のみ)。 */
  pageLayoutId?: string;
  /**
   * RFC #1284 / #1297 I-5: kebab-case Screen id。
   * isCreate=true のときのみ意味を持つ (新規作成時に store/addScreen に渡す)。
   */
  id?: string;
  /** ID が、窓が入れた仮の ID のままか (作るときに重なったら、これが true のときだけ次の番号で作り直す #1763) */
  idSystemTemporary?: boolean;
}

interface Props {
  open: boolean;
  initial?: Partial<ScreenFormData>;
  title: string;
  /** true のとき新規作成 (画面 ID の入力を表示する)。false は編集モード。 */
  isCreate?: boolean;
  /**
   * purpose='page' の画面を編集するとき、pageLayoutId 選択 dropdown に表示する一覧。
   * undefined のとき (= gadget 画面 / 一覧未取得) は dropdown を非表示にする。
   */
  pageLayouts?: PageLayoutEntry[];
  /**
   * RFC #1284 / #1297 I-5: isCreate=true のとき、既存 Screen id の uniqueness check に使う。
   * isCreate=false のときは無視される。
   */
  existingScreenIds?: readonly string[];
  /** 決めるボタンの文字 (既定: 作るときは「作成」、直すときは「保存」)。一覧の窓は「作成して開く」(#1763) */
  submitLabel?: string;
  /** 英語の ID を作れない名前のとき、仮の ID (screen-001 など) を最初から入れる (一覧の作成の窓。#1763) */
  autoTemporaryId?: boolean;
  /** 作れなかった理由 (打った ID がほかの人に先に使われた など)。窓の中に出す。打った内容は残る (#1763) */
  error?: string | null;
  onSave: (data: ScreenFormData) => void;
  onClose: () => void;
}

const defaultData: ScreenFormData = {
  name: "",
  type: "other",
  path: "",
  description: "",
};

export function ScreenEditModal({
  open,
  initial,
  title,
  isCreate = false,
  pageLayouts,
  existingScreenIds = [],
  submitLabel,
  autoTemporaryId = false,
  error,
  onSave,
  onClose,
}: Props) {
  const [form, setForm] = useState<ScreenFormData>({
    ...defaultData,
    ...initial,
  });
  // RFC #1284 / #1297 I-5: 創成モードのみ id field の validation 状態を保持。
  // S-3: edit モード (isCreate=false) では EntityIdInput を render しない → onValidationChange が
  // 呼ばれない → 初期値が永続的に stale になる懸念があるため、isCreate に応じて初期値を分岐させる。
  // edit 時は valid 扱い (= submit guard 通過) として固定し、create 時のみ厳格 validation を要求する。
  // 窓の題と結びつける (読み上げで「○○、ダイアログ」と分かるように #1762)
  const titleId = useId();
  // ほかの窓と同じく、フォーカスを窓の中に閉じ込め、Esc で閉じ、閉じたら元の場所へ戻す
  const dialogRef = useRef<HTMLDivElement>(null);
  useFocusTrap(dialogRef, open, onClose);
  const [idValidation, setIdValidation] = useState<EntityIdValidationState>(
    isCreate
      ? { isFormatValid: false, isUnique: true, isInvalid: true }
      : { isFormatValid: true, isUnique: true, isInvalid: false },
  );

  useEffect(() => {
    if (open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- modal open は外部イベント (open prop 変化) と同期する用途
      setForm({
        ...defaultData,
        ...initial,
      });
      // S-3: isCreate に応じて idValidation を初期化 (edit 時は valid 固定で submit guard 通過)
      setIdValidation(
        isCreate
          ? { isFormatValid: false, isUnique: true, isInvalid: true }
          : { isFormatValid: true, isUnique: true, isInvalid: false },
      );
    }
  }, [open, initial, isCreate]);

  if (!open) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) return;
    // 創成モードのみ id validation を強制
    if (isCreate && idValidation.isInvalid) return;
    onSave({ ...form, name: form.name.trim(), id: form.id?.trim(), idSystemTemporary: idValidation.isSystemTemporary === true });
  };

  return (
    <div className="flow-modal-overlay" onClick={onClose}>
      <div ref={dialogRef} className="flow-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} onClick={(e) => e.stopPropagation()}>
        <div className="flow-modal-header">
          <h3 id={titleId}>{title}</h3>
          <button className="flow-modal-close" onClick={onClose}>
            <i className="bi bi-x-lg" />
          </button>
        </div>
        <form onSubmit={handleSubmit}>
          <div className="flow-modal-body">
            <label htmlFor="screen-name">名前 *</label>
            <input
              id="screen-name"
              type="text"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="例: 顧客一覧"
              autoFocus
            />

            <label htmlFor="screen-type">種別</label>
            <select
              id="screen-type"
              value={form.type}
              onChange={(e) => setForm((f) => ({ ...f, type: e.target.value as ScreenType }))}
            >
              {(Object.entries(SCREEN_TYPE_LABELS) as [ScreenType, string][]).map(([key, label]) => (
                <option key={key} value={key}>{label}</option>
              ))}
            </select>

            {/* pageLayoutId 選択 — purpose='page' の画面かつ pageLayouts prop が渡された時のみ表示 (pl-4, #1025) */}
            {!isCreate && pageLayouts !== undefined && (
              <>
                <label htmlFor="screen-page-layout">ページレイアウト</label>
                <select
                  id="screen-page-layout"
                  value={form.pageLayoutId ?? ""}
                  onChange={(e) => setForm((f) => ({ ...f, pageLayoutId: e.target.value || undefined }))}
                >
                  <option value="">— 未指定 —</option>
                  {pageLayouts.map((pl) => (
                    <option key={String(pl.id)} value={String(pl.id)}>{pl.name}</option>
                  ))}
                </select>
              </>
            )}

            <label htmlFor="screen-desc">説明</label>
            <textarea
              id="screen-desc"
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="画面の用途や備考"
              rows={3}
            />

            <label htmlFor="screen-path">想定URL</label>
            <input
              id="screen-path"
              type="text"
              value={form.path}
              onChange={(e) => setForm((f) => ({ ...f, path: e.target.value }))}
              placeholder="例: /customers"
            />

            {isCreate && (
              <>
                <label htmlFor="screen-id">ID <small>(kebab-case)</small></label>
                <EntityIdInput
                  value={form.id ?? ""}
                  onChange={(id) => setForm((f) => ({ ...f, id }))}
                  name={form.name}
                  existingIds={existingScreenIds}
                  entityLabel="画面"
                  inputId="screen-id"
                  onValidationChange={setIdValidation}
                  temporaryKind={autoTemporaryId ? "screen" : undefined}
                />
              </>
            )}

            {error && <div className="create-dialog-error" role="alert" data-testid="create-dialog-error">{error}</div>}
          </div>
          <div className="flow-modal-footer">
            <button type="button" className="flow-btn flow-btn-secondary" onClick={onClose}>
              キャンセル
            </button>
            <button
              type="submit"
              className="flow-btn flow-btn-primary"
              disabled={!form.name.trim() || (isCreate && idValidation.isInvalid)}
            >
              <i className="bi bi-check-lg" /> {submitLabel ?? (isCreate ? "作成" : "保存")}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
