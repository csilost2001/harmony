/**
 * 「名前 → 値」の小さな表の編集 (問い合わせ・中身の対応など。#1673)。
 * 入力中は下書きを持ち、欄を離れたときに反映する (1 文字ごとに取り消しの履歴を積まない)。
 * 名前の空の行は反映しない。全部消すと undefined を返す。
 */
import { useState } from "react";

interface Props {
  value: Record<string, string> | undefined;
  onChange: (v: Record<string, string> | undefined) => void;
  disabled?: boolean;
  keyLabel: string;
  valueLabel: string;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  /** data-testid の頭 (行ごとに -key-<i> / -value-<i> / -remove-<i>、足すボタンは -add) */
  testId: string;
  inputClassName?: string;
  buttonClassName?: string;
}

type Row = { k: string; v: string };
const toRows = (v: Record<string, string> | undefined): Row[] => Object.entries(v ?? {}).map(([k, val]) => ({ k, v: val }));
const toValue = (rows: Row[]): Record<string, string> | undefined => {
  const kept = rows.filter((r) => r.k.trim());
  return kept.length ? Object.fromEntries(kept.map((r) => [r.k.trim(), r.v])) : undefined;
};

export function KeyValueRows({ value, onChange, disabled, keyLabel, valueLabel, keyPlaceholder, valuePlaceholder, testId, inputClassName = "form-control form-control-sm", buttonClassName = "btn btn-sm btn-outline-secondary py-0" }: Props) {
  const [rows, setRows] = useState<Row[]>(() => toRows(value));
  // 外から値が変わったとき (取り消しなど) だけ作り直す。中身が下書きの反映と同じなら作り直さない
  // (名前の空の行・名前の重なる行は下書きとして残す)
  const [last, setLast] = useState(value);
  if (last !== value) {
    setLast(value);
    if (JSON.stringify(value ?? null) !== JSON.stringify(toValue(rows) ?? null)) setRows(toRows(value));
  }
  const names = rows.map((r) => r.k.trim()).filter(Boolean);
  const dup = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
  const commit = (next: Row[]) => {
    const ns = next.map((r) => r.k.trim()).filter(Boolean);
    if (new Set(ns).size !== ns.length) return; // 名前が重なるあいだは反映しない (後の行だけが残って、前の行が黙って消えないように)
    const v = toValue(next);
    if (JSON.stringify(v ?? null) !== JSON.stringify(value ?? null)) onChange(v);
  };
  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <div>
      {rows.map((r, i) => (
        <div key={i} style={{ display: "flex", gap: 4, marginBottom: 2 }}>
          <input className={inputClassName} aria-label={`${keyLabel} ${i + 1}`} value={r.k} disabled={disabled} placeholder={keyPlaceholder} data-testid={`${testId}-key-${i}`}
            aria-invalid={dup.includes(r.k.trim()) || undefined}
            onChange={(e) => set(i, { k: e.target.value })} onBlur={() => commit(rows)} />
          <input className={inputClassName} aria-label={`${valueLabel} ${i + 1}`} value={r.v} disabled={disabled} placeholder={valuePlaceholder} data-testid={`${testId}-value-${i}`}
            onChange={(e) => set(i, { v: e.target.value })} onBlur={() => commit(rows)} />
          <button type="button" className={buttonClassName} disabled={disabled} title="この行を取り除く" aria-label={`${keyLabel} ${i + 1} を取り除く`} data-testid={`${testId}-remove-${i}`}
            onClick={() => { const next = rows.filter((_, j) => j !== i); setRows(next); commit(next); }}>×</button>
        </div>
      ))}
      {dup.length > 0 && <div role="alert" style={{ color: "var(--hm-warning)", fontSize: "0.8em" }} data-testid={`${testId}-dup`}>名前「{dup.join("」「")}」が重なっています。重なりを直すまで反映しません</div>}
      <button type="button" className={buttonClassName} disabled={disabled} data-testid={`${testId}-add`} onClick={() => setRows((rs) => [...rs, { k: "", v: "" }])}>+ 足す</button>
    </div>
  );
}
