/**
 * 行の「…」(その他の操作) のボタンとメニュー (#1763)。中の項目は文字つき。キーボードだけで開いて選べる
 * (ボタンで Enter・Space・↓ → ↑↓ で移って Enter、Esc で閉じてボタンへ戻る)。メニューは一覧の右クリックメニューと同じ部品。
 */
import { useRef, useState } from "react";
import { ListContextMenu, type ContextMenuItem } from "./ListContextMenu";

export interface RowMoreMenuProps {
  /** 読み上げの名前に使う行の呼び名 (例: 「行3」) */
  rowLabel: string;
  items: ContextMenuItem[];
  /** 「…」の中で開いている欄があるか (ボタンの色で知らせる) */
  open?: boolean;
}

export function RowMoreMenu({ rowLabel, items, open = false }: RowMoreMenuProps) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const skipClickRef = useRef(false);
  const show = () => {
    const r = btnRef.current?.getBoundingClientRect();
    setAt(r ? { x: r.right - 220, y: r.bottom + 2 } : { x: 0, y: 0 });
  };
  return (
    <>
      <button ref={btnRef} type="button" className={`btn btn-sm btn-link p-0 row-more-btn ${open ? "text-primary" : "text-secondary"}`}
        title="その他の操作 (詳細・エラーメッセージ・イベントの欄・ID のリセット)" aria-label={`${rowLabel}のその他の操作`} aria-haspopup="menu" aria-expanded={!!at}
        data-testid="item-row-more"
        onMouseDown={() => { skipClickRef.current = !!at; }}
        onClick={() => { if (skipClickRef.current) { skipClickRef.current = false; return; } if (at) setAt(null); else show(); }}
        onKeyDown={(e) => { if (e.key === "ArrowDown" && !at) { e.preventDefault(); show(); } }}>
        <i className="bi bi-three-dots" />
      </button>
      {at && <ListContextMenu items={items} x={at.x} y={at.y} onClose={() => setAt(null)} />}
    </>
  );
}
