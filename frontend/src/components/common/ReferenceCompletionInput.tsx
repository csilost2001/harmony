import { useReferenceCompletion } from "../../hooks/useReferenceCompletion";
import type { CompletionContext, Resolver } from "../../utils/reference-completer/types";
import { CompletionPopup, COMPLETION_TITLE } from "./CompletionPopup";
import { FieldHint } from "./FieldHint";

interface ReferenceCompletionInputProps {
  value: string;
  onValueChange: (v: string) => void;
  onCommit?: () => void;
  /** 有効化する Resolver 一覧。 */
  resolvers: Resolver[];
  /** CompletionContext。conventions / workspace / flow / extensions 等を渡す。 */
  ctx: CompletionContext;
  className?: string;
  style?: React.CSSProperties;
  placeholder?: string;
  disabled?: boolean;
  title?: string;
  /** 候補一覧のアクセシビリティ上の名前 (既定 "補完候補")。 */
  popupLabel?: string;
  /** 式・条件の欄 (書き間違いの指摘と、平文の言い直しを出す) */
  expression?: boolean;
  /** 入力欄の id (label の htmlFor 用) */
  id?: string;
  testId?: string;
  /** 値の誤りを外から知らせる (書き間違いの指摘が無くても aria-invalid にする) */
  invalid?: boolean;
  autoFocus?: boolean;
}

/**
 * 統合 reference 補完ポップアップ付き input。
 *
 * 渡された resolvers / ctx に基づいて補完候補を計算し、
 * ↑↓ / Enter / Tab / Esc / Ctrl+Space でポップアップ操作ができる (日本語の変換中は何もしない)。
 */
export function ReferenceCompletionInput({
  value,
  onValueChange,
  onCommit,
  resolvers,
  ctx,
  className,
  style,
  placeholder,
  disabled,
  title,
  popupLabel,
  expression,
  id,
  testId,
  invalid,
  autoFocus,
}: ReferenceCompletionInputProps) {
  const { inputRef, candidates, isOpen, safeIndex, pick, handlers, hints, preview, applyFix } = useReferenceCompletion<HTMLInputElement>({
    value,
    onValueChange,
    onCommit,
    resolvers,
    ctx,
    pickOnEnter: true,
    expression,
  });

  return (
    <div style={{ position: "relative" }}>
      <input
        ref={inputRef}
        type="text"
        className={className}
        style={style}
        value={value}
        placeholder={placeholder}
        title={title ?? COMPLETION_TITLE}
        autoComplete="off"
        disabled={disabled}
        id={id}
        data-testid={testId}
        autoFocus={autoFocus}
        aria-invalid={hints.length > 0 || invalid ? true : undefined}
        {...handlers}
      />
      {isOpen && <CompletionPopup candidates={candidates} activeIndex={safeIndex} onPick={pick} ariaLabel={popupLabel} />}
      {hints.map((h, i) => <FieldHint key={i} hint={h} onFix={h.fix ? () => applyFix(h.fix!) : undefined} testId="reference-hint" />)}
      {preview && <div className="field-preview" data-testid="condition-preview">{preview}</div>}
    </div>
  );
}
