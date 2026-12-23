/**
 * EntityIdInput — top-level entity 創成ダイアログ用の id 入力 component (RFC #1284 / メタ #1292 / ISSUE #1297)
 *
 * 7 entity (Screen / Table / ProcessFlow / Sequence / View / ViewDefinition /
 * PageLayout) の創成ダイアログで再利用する:
 *   - kebab-case 形式 validation (リアルタイム)
 *   - 同 entity type 内 uniqueness check (リアルタイム)
 *   - 衝突時: suffix 候補 + 「適用」ボタン
 *   - 「AI 提案」ボタン: name から Codex で id 生成
 *
 * 親 (modal) は本 component の `isInvalid` prop で submit ボタンの enable/disable を判定する。
 *
 * `temporaryKind` を渡した窓 (画面・テーブル・処理フロー。#1763) は、名前から英語の ID を作れないとき、
 * 仮の ID (`screen-001` など、既存と重ならない番号) を最初から入れる。仮であることと直し方 (あとで「ID 変更」) を、欄の下に出す。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isTemporaryId, nextTemporaryId, temporaryKindOfLabel, type TemporaryIdKind } from "@harmony/shared";
import { isValidEntityId } from "../../utils/entityIdValidation";
import {
  entityIdCandidates,
  requestAiSuggestedEntityId,
  suggestUniqueIdSuffix,
} from "../../utils/entityIdSuggestion";
import "../../styles/entityIdInput.css";
import { isImeComposing } from "../../utils/imeKeys";
import { asciiFieldProps } from "../../utils/fieldNormalize";

export interface EntityIdInputProps {
  /** id field 現在値 */
  value: string;
  /** 変更コールバック (sanitize はしない、生の文字列を渡す) */
  onChange: (id: string) => void;
  /** AI 提案ボタン押下時、生成基となる現在の name (空でも OK、空時は AI 提案 disable) */
  name: string;
  /** 既存 entity id 配列 (uniqueness check 用、同 entity type 内 limited) */
  existingIds: readonly string[];
  /** AI prompt 用ラベル (例: "画面", "テーブル定義", "処理フロー") */
  entityLabel: string;
  /** disabled 状態 (親 form 全体の disable に追従) */
  disabled?: boolean;
  /** HTML id (label 関連付け用) */
  inputId?: string;
  /** placeholder (default: `例: today-sales`) */
  placeholder?: string;
  /** Enter キー押下時のコールバック (modal submit 用) */
  onEnter?: () => void;
  /**
   * ID の自動入力に使う英数字の名前 (物理名など)。省略時は name を使う。
   * 英数字が含まれていれば、ID が未入力のあいだ (利用者がまだ ID を触っていないあいだ) は、
   * そこから作った ID を自動で入れる。
   */
  idSource?: string;
  /** validation 状態変化通知 — 親 modal の submit ボタン制御に使う */
  onValidationChange?: (state: EntityIdValidationState) => void;
  /**
   * 仮の ID を自動で入れる種類 (#1763)。渡すと、名前から英語の ID を作れないとき (日本語の名前など)、
   * 利用者が ID を触るまでは、仮の ID (`screen-001` など) を入れる。渡さない窓は、これまでどおり「仮の ID を付ける」を押す
   */
  temporaryKind?: TemporaryIdKind;
}

export interface EntityIdValidationState {
  isFormatValid: boolean;
  isUnique: boolean;
  /** 空文字も invalid 扱い (空は submit 不可) */
  isInvalid: boolean;
  /**
   * 窓が入れた仮の ID (自動の仮の ID・「仮の ID を付ける」) のままか (#1763)。利用者が打った・直した ID は false。
   * 作るときに同じ ID がサーバにすでにあれば、true のときだけ次の番号で作り直してよい (打った ID は勝手に変えない)
   */
  isSystemTemporary?: boolean;
}

export function EntityIdInput({
  value,
  onChange,
  name,
  existingIds,
  entityLabel,
  disabled = false,
  inputId,
  placeholder = "例: today-sales",
  onEnter,
  idSource,
  onValidationChange,
  temporaryKind,
}: EntityIdInputProps) {
  const [aiBusy, setAiBusy] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  const existingSet = useMemo(() => new Set(existingIds), [existingIds]);

  // 利用者が ID を自分で触ったら、以後は自動入力しない。最初から値がある (改名など) ときも自動入力しない
  // 描画で読む分は状態 (touched)、effect・非同期の処理が読む分は ref (最新の値をすぐ読む)。両方を markTouched でそろえる
  const touchedRef = useRef(value.trim().length > 0);
  const [touched, setTouched] = useState(() => value.trim().length > 0);
  const markTouched = useCallback(() => { touchedRef.current = true; setTouched(true); }, []);
  const lastAutoRef = useRef<string | null>(null);
  // 「仮の ID を付ける」で窓が入れた仮の ID。利用者が打ち直したら、もう窓の仮の ID ではない (自動で入れた仮の ID は、下の autoId で見分ける)
  const [buttonTemp, setButtonTemp] = useState<string | null>(null);
  const changeByUser = useCallback((id: string) => {
    markTouched();
    setButtonTemp(null);
    onChange(id);
  }, [onChange, markTouched]);

  // validation 計算 (空も isInvalid=true)
  const trimmed = value.trim();
  const isFormatValid = trimmed.length > 0 && isValidEntityId(trimmed);
  const isUnique = trimmed.length === 0 || !existingSet.has(trimmed);
  const isInvalid = trimmed.length === 0 || !isFormatValid || !isUnique;


  const handleAiSuggest = useCallback(async () => {
    if (!name.trim() || aiBusy) return;
    setAiBusy(true);
    setAiError(null);
    try {
      const suggested = await requestAiSuggestedEntityId({
        name,
        entityLabel,
        existingIds,
      });
      markTouched();
      onChange(suggested);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setAiError(msg);
    } finally {
      setAiBusy(false);
    }
  }, [name, aiBusy, entityLabel, existingIds, onChange, markTouched]);

  const handleApplySuggestion = useCallback(() => {
    if (!trimmed) return;
    const suggested = suggestUniqueIdSuffix(trimmed, existingIds);
    if (suggested !== trimmed) changeByUser(suggested);
  }, [trimmed, existingIds, changeByUser]);

  // 未入力のとき: 保存できない理由と、すぐ進められる手段を出す
  const emptyAndNamed = trimmed.length === 0 && (name.trim().length > 0 || (idSource ?? "").trim().length > 0);
  const candidateSource = (idSource ?? "").trim() ? (idSource as string) : name;
  const idCandidates = useMemo(() => entityIdCandidates(candidateSource, existingIds), [candidateSource, existingIds]);
  const asciiCandidate = idCandidates[0] ?? null;
  // 英語の ID を作れない名前でも作れるように、仮の ID を入れる (名前を入れたあと。temporaryKind を渡した窓だけ)
  const hasSource = name.trim().length > 0 || (idSource ?? "").trim().length > 0;
  const temporaryId = useMemo(
    () => (temporaryKind && hasSource && !asciiCandidate ? nextTemporaryId(temporaryKind, existingIds) : null),
    [temporaryKind, hasSource, asciiCandidate, existingIds],
  );
  const autoId = touched ? null : (asciiCandidate ?? temporaryId);
  // 窓が入れた仮の ID のままか (自動で入れたまま触っていない・「仮の ID を付ける」のまま)
  const isSystemTemporary = trimmed.length > 0 && isTemporaryId(trimmed) && ((!touched && trimmed === autoId) || buttonTemp === trimmed);

  // 親に validation 状態を伝える
  useEffect(() => {
    onValidationChange?.({ isFormatValid, isUnique, isInvalid, isSystemTemporary });
  }, [isFormatValid, isUnique, isInvalid, isSystemTemporary, onValidationChange]);

  useEffect(() => {
    if (touchedRef.current) return;
    if (value.trim().length === 0 && name.trim().length === 0 && (idSource ?? "").trim().length === 0) {
      lastAutoRef.current = null;
      return;
    }
    // 自動入力した値のままか、まだ空のときだけ追従する
    if (value === (lastAutoRef.current ?? "")) {
      const next = autoId ?? "";
      if (next !== value) {
        lastAutoRef.current = next || null;
        onChange(next);
      }
    }
  }, [autoId, value, name, idSource, onChange]);
  // 「仮の ID を付ける」も、自動の仮の ID・点検の見分けと同じ決まり (shared の temporaryId) で付ける
  const handleUseTemporaryId = useCallback(() => {
    const temp = nextTemporaryId(temporaryKind ?? temporaryKindOfLabel(entityLabel), existingIds);
    changeByUser(temp);
    setButtonTemp(temp);
  }, [temporaryKind, entityLabel, existingIds, changeByUser]);

  const showFormatError = trimmed.length > 0 && !isFormatValid;
  const showUniqueError = trimmed.length > 0 && isFormatValid && !isUnique;
  const suggestedUnique = showUniqueError
    ? suggestUniqueIdSuffix(trimmed, existingIds)
    : null;

  return (
    <div className="entity-id-input">
      <div className="entity-id-input__row">
        <input
          id={inputId}
          type="text"
          className={`form-control form-control-sm entity-id-input__field${isInvalid && trimmed.length > 0 ? " is-invalid" : ""}`}
          value={value}
          onChange={(e) => changeByUser(e.target.value)}
          onKeyDown={(e) => {
            if ((e.key === "Enter" && !isImeComposing(e)) && onEnter && !isInvalid) {
              e.preventDefault();
              onEnter();
            }
          }}
          placeholder={placeholder}
          disabled={disabled || aiBusy}
          {...asciiFieldProps}
          data-testid="entity-id-input"
        />
        <button
          type="button"
          className="btn btn-outline-secondary btn-sm entity-id-input__ai-btn"
          onClick={handleAiSuggest}
          disabled={disabled || aiBusy || !name.trim()}
          title={!name.trim() ? "名前を入力してから AI 提案を利用してください" : `${entityLabel}名から id を AI が提案します`}
          data-testid="entity-id-ai-button"
        >
          {aiBusy
            ? <><i className="bi bi-hourglass-split" /> 生成中…</>
            : <><i className="bi bi-robot" /> AI 提案</>}
        </button>
      </div>

      <div className="entity-id-input__hint form-text">
        kebab-case 英単語 (例: <code>today-sales</code>)。ファイル名 / URL / 参照値に使われます。
      </div>

      {isFormatValid && isUnique && isTemporaryId(trimmed) && (
        <div className="entity-id-input__temporary form-text" role="note" data-testid="entity-id-temporary-note">
          <span className="entity-id-input__temporary-badge">仮の ID</span>
          名前から英語の ID を作れなかったため、仮の ID <code>{trimmed}</code> を入れました。このまま作れます。
          ファイル名・URL・参照に使われるので、英語の ID をここに入れるか、作ったあとに編集画面の「ID 変更」で直してください (設計の点検も「仮の ID が残っています」で知らせます)。
        </div>
      )}

      {emptyAndNamed && (
        <div className="entity-id-input__empty-hint form-text" data-testid="entity-id-empty-hint">
          ID を入力すると保存できます。
          {idCandidates.length > 0 ? (
            idCandidates.map((cand, k) => (
              <button
                key={cand}
                type="button"
                className="btn btn-link btn-sm entity-id-input__apply-btn p-0 ms-1"
                onClick={() => changeByUser(cand)}
                disabled={disabled}
                data-testid={k === 0 ? "entity-id-use-candidate" : `entity-id-use-candidate-${k + 1}`}
              >
                <code>{cand}</code> を使う
              </button>
            ))
          ) : (
            <>
              この名前には ID にできない言葉があるため、英語で入力するか、
              <button
                type="button"
                className="btn btn-link btn-sm entity-id-input__apply-btn p-0"
                onClick={handleUseTemporaryId}
                disabled={disabled}
                data-testid="entity-id-use-temporary"
              >
                仮の ID を付ける
              </button>
              (あとから「ID 変更」で直せます)。
            </>
          )}
        </div>
      )}

      {showFormatError && (
        <div className="entity-id-input__error invalid-feedback d-block" data-testid="entity-id-format-error">
          <i className="bi bi-exclamation-circle" /> 形式が不正です。小文字英字で始まり、英数字とハイフン (<code>-</code>) のみ使用可能 (例: <code>today-sales</code>、最大 64 字)。
        </div>
      )}

      {showUniqueError && suggestedUnique && (
        <div className="entity-id-input__error invalid-feedback d-block" data-testid="entity-id-unique-error">
          <i className="bi bi-exclamation-circle" /> この id は既に存在します。
          <button
            type="button"
            className="btn btn-link btn-sm entity-id-input__apply-btn p-0 ms-1"
            onClick={handleApplySuggestion}
            disabled={disabled}
            data-testid="entity-id-apply-suggested"
          >
            <code>{suggestedUnique}</code> を適用
          </button>
        </div>
      )}

      {aiError && (
        <div className="entity-id-input__error alert alert-warning py-1 px-2 mb-0 mt-1" data-testid="entity-id-ai-error">
          <i className="bi bi-exclamation-triangle" /> AI 提案に失敗しました: {aiError}
          <br />
          <small>手動で入力してください。</small>
        </div>
      )}
    </div>
  );
}
