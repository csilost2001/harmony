/**
 * 右の詳細の欄の部品 (見出し・文字・数・打ちかけを持つ欄)。
 *
 * - 欄の外枠に `data-detail-field` (欄の印。screenEditorTerms.ts の飛び先の表の名前) を付ける。要確認の「直す」がこの印で欄を探す
 * - 打っている間は文書を書き換え (元に戻すの履歴には積まない)、欄を離れたときに 1 つ積む (仕様 4.5)。打った文字が、部品の選び替え・
 *   表示の切り替え・保存・別のタブ・詳細を閉じる、で消えないように、打ちかけを欄の中にだけ持つ欄 (選択肢など) は、外れるときにも確定させる
 */
import { useEffect, useState, type ReactNode } from "react";
import { useLatestRef } from "../../../hooks/useLatestRef";
import { KeyName } from "../../common/KeyName";

export function Row({ label, children, htmlFor, field, keyName, hint }: {
  label: ReactNode; children: ReactNode; htmlFor?: string;
  /** 欄の印 (要確認の「直す」が探す) */
  field?: string;
  /** 設計データの欄の名前 (「?」で見せる) */
  keyName?: string;
  hint?: ReactNode;
}) {
  return (
    <div className="sld-row" data-detail-field={field}>
      <label className="sld-field-label" htmlFor={htmlFor}>{label}{keyName && <KeyName>{keyName}</KeyName>}</label>
      {children}
      {hint && <p className="sld-hint">{hint}</p>}
    </div>
  );
}

/** 入力中は onLive、フォーカスを外すと onDone を呼ぶテキスト入力 (値は文書に直に書くので、外れても打った文字は残る) */
export function TextInput({ id, value, onLive, onDone, disabled, multiline, placeholder, mono, testId, ariaLabel, list }: {
  id: string; value: string; onLive: (v: string) => void; onDone: () => void; disabled: boolean; multiline?: boolean; placeholder?: string; mono?: boolean; testId?: string; ariaLabel?: string;
  /** 候補の datalist の id (1 行の欄だけ) */
  list?: string;
}) {
  const cls = `sld-input${mono ? " sld-mono" : ""}`;
  return multiline ? (
    <textarea id={id} className={cls} rows={4} value={value} disabled={disabled} placeholder={placeholder} data-testid={testId} aria-label={ariaLabel}
      onChange={(e) => onLive(e.target.value)} onBlur={onDone} />
  ) : (
    <input id={id} className={cls} value={value} disabled={disabled} placeholder={placeholder} data-testid={testId} aria-label={ariaLabel} list={list}
      onChange={(e) => onLive(e.target.value)} onBlur={onDone} />
  );
}

export function NumberInput({ id, value, onChange, disabled, min, max, testId }: { id: string; value: number | undefined; onChange: (v: number | undefined) => void; disabled: boolean; min?: number; max?: number; testId?: string }) {
  return (
    <input id={id} type="number" className="sld-input sld-num" value={value ?? ""} min={min} max={max} disabled={disabled} data-testid={testId}
      onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />
  );
}

/**
 * 打ちかけを欄の中に持ち、離れたとき (と、欄が外れるとき) に確定させる文字の欄。打っている途中の形のまま文書に書けない欄
 * (1 行 1 件の選択肢・部品の ID など) に使う。
 *
 * - 原本の値が外から変わったら (元に戻す・ほかの人の変更)、打ちかけが無ければ表示を合わせる
 * - 欄が外れる (部品の選び替え・詳細を閉じる・表示の切り替え) ときは、ブラウザは離れたこと (blur) を知らせないので、外れる前に確定させる
 */
export function DraftField({ value, onCommit, render }: {
  value: string;
  /** 確定 (打ちかけが原本の値と違うときだけ呼ぶ) */
  onCommit: (draft: string) => void;
  render: (p: { value: string; onChange: (v: string) => void; onBlur: () => void }) => ReactNode;
}) {
  // 打ちかけ (null = 打ちかけ無し。原本の値をそのまま出す。元に戻す・ほかの人の変更は、打ちかけが無ければすぐ出る)
  const [draft, setDraft] = useState<string | null>(null);
  const latest = useLatestRef({ draft, value, onCommit });
  const flush = () => {
    if (draft !== null && draft !== value) onCommit(draft);
    setDraft(null);
  };
  // 外れるときに確定させる (打った文字を捨てない)
  useEffect(() => () => { const { draft: d, value: v, onCommit: c } = latest.current; if (d !== null && d !== v) c(d); }, [latest]);
  return <>{render({ value: draft ?? value, onChange: setDraft, onBlur: flush })}</>;
}
