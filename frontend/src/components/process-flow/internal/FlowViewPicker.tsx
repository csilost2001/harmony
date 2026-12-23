/**
 * 処理フローの見出しの「表示: ○○ ▾」(#1765)。並べ方 (カード・流れ・アウトライン・図・表) と、流れ図・シーケンス図・判定表・
 * 机上演習・式を試すを、1 つの切り替えにまとめる。キーボード: Enter・Space・↓ で開き、↑↓・Home・End で選び、Enter で決め、Esc で閉じる。
 */
import { useEffect, useRef, type KeyboardEvent } from "react";
import { FLOW_VIEW_GROUPS, FLOW_VIEWS, flowViewDef, type FlowView } from "./flowViews";
import { usePopover } from "./usePopover";

interface Props {
  value: FlowView;
  onChange: (v: FlowView) => void;
  disabled?: boolean;
}

export function FlowViewPicker({ value, onChange, disabled }: Props) {
  const { open, setOpen, close, rootRef, triggerRef } = usePopover<HTMLDivElement>();
  const menuRef = useRef<HTMLDivElement>(null);
  const cur = flowViewDef(value);
  // 開いたら、いまの表示にフォーカスを置く
  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector<HTMLElement>(`[data-view="${value}"]`)?.focus();
  }, [open, value]);
  const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitemradio]") ?? []);
  const onMenuKey = (e: KeyboardEvent) => {
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => { e.preventDefault(); list[(n + list.length) % list.length]?.focus(); };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(list.length - 1);
    else if (e.key === "Tab") close();
  };
  const pick = (v: FlowView) => { onChange(v); close(true); };
  return (
    <div className="pf-picker" ref={rootRef}>
      <button ref={triggerRef} type="button" className="btn btn-sm btn-outline-secondary pf-picker-btn" disabled={disabled}
        aria-haspopup="menu" aria-expanded={open} data-testid="pf-view-menu" title={`表示を切り替える (いまは「${cur.label}」: ${cur.title})`}
        onClick={() => setOpen(!open)}
        onKeyDown={(e) => { if (e.key === "ArrowDown" && !open) { e.preventDefault(); setOpen(true); } }}>
        <i className={`bi ${cur.icon}`} aria-hidden="true" /> 表示: <strong>{cur.label}</strong> <i className="bi bi-chevron-down pf-picker-caret" aria-hidden="true" />
      </button>
      {open && (
        <div ref={menuRef} className="pf-picker-menu pf-view-menu" role="menu" aria-label="表示" onKeyDown={onMenuKey}>
          {(Object.keys(FLOW_VIEW_GROUPS) as Array<keyof typeof FLOW_VIEW_GROUPS>).map((g) => (
            <div key={g} role="group" aria-label={FLOW_VIEW_GROUPS[g]} className="pf-picker-group">
              <div className="pf-picker-group-label" aria-hidden="true">{FLOW_VIEW_GROUPS[g]}</div>
              {FLOW_VIEWS.filter((v) => v.group === g).map((v) => (
                <button key={v.key} type="button" role="menuitemradio" aria-checked={value === v.key} data-view={v.key}
                  className={`pf-picker-item${value === v.key ? " is-on" : ""}`} title={v.title} tabIndex={-1}
                  data-testid={`pf-view-${v.key}`} onClick={() => pick(v.key)}>
                  <i className={`bi ${v.icon}`} aria-hidden="true" />
                  <span className="pf-picker-item-label">{v.label}</span>
                  {value === v.key && <i className="bi bi-check2 pf-picker-check" aria-hidden="true" />}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
