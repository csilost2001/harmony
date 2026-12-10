/**
 * リンクの引数 (行き先の道の :名前 に入れる値) の欄 (#1650)。部品のリンク / ボタンの props.params と、
 * 一覧の行のリンク (presentation.rowLink.params) で使う。行き先の道の引数を先に並べ、ほかの名前 (問い合わせの文字列) も足せる。
 * 値は定数・@route.<この画面の経路の名前>・@item.<画面項目>・(行のリンクだけ) @row.<行の中の道>。仕様: docs/spec/screen-layout.md §6.4
 */
import { useState } from "react";
import { screenPathParams } from "@harmony/shared";
import { isPlainEnter } from "../../utils/imeKeys";

export interface NavParamsEditorProps {
  idPrefix: string;
  /** 行き先の画面の道 (引数の名前を出すため) */
  targetPath?: string;
  /** この画面の経路 (同じ名前があれば、空欄でもその値が渡る) */
  screenPath?: string;
  params: Record<string, string> | undefined;
  editable: boolean;
  /** 行のリンク (@row.* を勧める) */
  forRow?: boolean;
  /** commit=false は入力中 (undo 履歴に積まない) */
  onChange: (next: Record<string, string> | undefined, commit: boolean) => void;
}

const clean = (p: Record<string, string>): Record<string, string> | undefined => {
  const out = Object.fromEntries(Object.entries(p).filter(([, v]) => v.trim() !== ""));
  return Object.keys(out).length ? out : undefined;
};

export function NavParamsEditor({ idPrefix, targetPath, screenPath, params, editable, forRow, onChange }: NavParamsEditorProps) {
  const pathNames = screenPathParams(targetPath);
  const routeNames = screenPathParams(screenPath);
  const cur = params ?? {};
  const names = [...pathNames, ...Object.keys(cur).filter((k) => !pathNames.includes(k))];
  const [newName, setNewName] = useState("");
  const remove = (k: string) => { const next = { ...cur }; delete next[k]; onChange(clean(next), true); };
  const addName = () => {
    const n = newName.trim();
    if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(n) || names.includes(n)) return;
    setNewName("");
    onChange({ ...cur, [n]: forRow ? `@row.${n}` : "" }, !!forRow);
  };
  return (
    <div className="sld-row" data-testid={`${idPrefix}-params`}>
      <span className="sld-field-label">引数 (行き先の道の値・問い合わせ)</span>
      {names.length === 0 && <p className="sld-hint">行き先の道に引数はありません。問い合わせ (?名前=値) を付けるときは名前を足します。</p>}
      {names.map((n) => {
        const inPath = pathNames.includes(n);
        const missing = inPath && !(cur[n] ?? "").trim() && !routeNames.includes(n);
        const ph = routeNames.includes(n) ? `既定: この画面の @route.${n}` : forRow ? `例: @row.${n}` : `例: @item.${n} / @route.${n} / 定数`;
        return (
          <div key={n} className="sld-param-row">
            <label className="sld-mono sld-param-name" htmlFor={`${idPrefix}-param-${n}`}>{inPath ? `:${n}` : `?${n}`}</label>
            <input id={`${idPrefix}-param-${n}`} className="sld-input sld-mono" value={cur[n] ?? ""} disabled={!editable} placeholder={ph}
              aria-invalid={missing || undefined} data-testid={`${idPrefix}-param-${n}`}
              onChange={(e) => onChange({ ...cur, [n]: e.target.value }, false)}
              onBlur={() => onChange(clean(cur), true)} />
            {!inPath && <button type="button" className="sld-icon-btn danger" disabled={!editable} title="引数を消す" aria-label={`引数 ${n} を消す`} onClick={() => remove(n)}><i className="bi bi-x" /></button>}
            {missing && <p className="sld-hint sld-hint-error" role="alert">「{n}」に渡す値がありません (行き先の道に要ります)</p>}
          </div>
        );
      })}
      <div className="sld-param-row">
        <input className="sld-input sld-mono" value={newName} disabled={!editable} placeholder="例: cardId (問い合わせの名前)" aria-label="足す引数の名前"
          data-testid={`${idPrefix}-param-new`}
          onChange={(e) => setNewName(e.target.value)} onKeyDown={(e) => { if (isPlainEnter(e)) addName(); }} />
        <button type="button" className="sld-btn" disabled={!editable || !newName.trim()} onClick={addName}><i className="bi bi-plus" /> 足す</button>
      </div>
    </div>
  );
}
