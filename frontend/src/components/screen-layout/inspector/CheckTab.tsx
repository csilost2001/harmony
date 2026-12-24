/**
 * 右の詳細の「チェック」(この部品・項目の要確認と「直す」。#1768 仕様 2.2)。
 * 指摘を並べ、それぞれに「直す」(直す欄のあるタブを開き、その欄に移って印を付ける)。列との食い違いは「列に合わせる」でその場で直せる。
 * 下に「ほかの部品の指摘 N 件」(押すとその部品へ)
 */
import type { CheckEntry, DetailTarget } from "./inspectorModel";

const ICON = { error: "bi-x-circle", warning: "bi-exclamation-triangle", info: "bi-info-circle" } as const;
const SOURCE = { layout: "画面の点検", design: "設計の点検", conv: "規約の参照", column: "列との食い違い" } as const;

export function CheckTab({ entries, editable, onFix, onApplyFix, others, onSelectOther, designLoading }: {
  entries: readonly CheckEntry[];
  editable: boolean;
  onFix: (t: DetailTarget) => void;
  onApplyFix: (e: CheckEntry) => void;
  /** ほかの部品の指摘 (部品の ID・名前・件数) */
  others: ReadonlyArray<{ nodeId: string; label: string; count: number }>;
  onSelectOther: (nodeId: string) => void;
  /** 設計の点検を読み込み中 */
  designLoading?: boolean;
}) {
  const total = others.reduce((n, o) => n + o.count, 0);
  return (
    <div className="sld-check" data-testid="detail-check">
      {entries.length === 0
        ? <p className="sld-hint" data-testid="detail-check-empty"><i className="bi bi-check-circle" aria-hidden="true" /> この部品の指摘はありません。{designLoading ? " (設計の点検を読み込んでいます…)" : ""}</p>
        : (
          <ul className="sld-issues" data-testid="detail-check-list">
            {entries.map((e) => (
              <li key={e.key} className={`sld-issue sld-check-item sld-issue-${e.severity}`} data-testid="detail-check-item" data-source={e.source}>
                <p className="sld-check-text"><i className={`bi ${ICON[e.severity]}`} aria-hidden="true" /> {e.text}</p>
                <span className="sld-check-tools">
                  <span className="sld-check-source">{SOURCE[e.source]}</span>
                  {e.fix && <button type="button" className="sld-btn" disabled={!editable} onClick={() => onApplyFix(e)} data-testid="detail-check-apply" title={editable ? undefined : "編集を始めると、直せます"}>{e.fix.label}</button>}
                  {e.target.tab !== "check" && <button type="button" className="sld-btn" onClick={() => onFix(e.target)} data-testid="detail-check-fix"><i className="bi bi-crosshair" /> 直す</button>}
                </span>
              </li>
            ))}
          </ul>
        )}
      {total > 0 && (
        <p className="sld-hint" data-testid="detail-check-others">
          ほかの部品の指摘 {total} 件:{" "}
          {others.slice(0, 8).map((o, k) => (
            <span key={o.nodeId}>{k > 0 && "・"}<button type="button" className="sld-link-btn" onClick={() => onSelectOther(o.nodeId)}>{o.label} ({o.count})</button></span>
          ))}
          {others.length > 8 && ` ほか ${others.length - 8} 部品`}
        </p>
      )}
    </div>
  );
}
