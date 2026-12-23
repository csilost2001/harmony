/**
 * 頁の見出しの右の「… その他」(#1765)。編集画面の見出しで、よく使わない操作 (ID の変更・AI 生成・描画・書き出しなど) を、
 * 文字つきでここにしまう。メニューは一覧の右クリックと同じ部品 (ListContextMenu) で、↑↓・Enter・Esc で操作できる。
 * 開くボタンは Enter・Space・↓ で開き、閉じるとボタンへフォーカスが戻る。
 */
import { useRef, useState } from "react";
import { ListContextMenu, type ContextMenuItem } from "./ListContextMenu";

export interface PageMoreMenuProps {
  items: ContextMenuItem[];
  /** ボタンの data-testid (既定 page-more-open) */
  testId?: string;
}

export function PageMoreMenu({ items, testId = "page-more-open" }: PageMoreMenuProps) {
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  // 開いているメニューを、このボタンの押下で閉じたとき (メニューの外の押下で閉じる) に、同じ押下の click で開き直さない
  const skipClickRef = useRef(false);
  const visible = items.filter((it) => !it.separator);
  if (visible.length === 0) return null;
  const close = () => setMenuAt(null);
  const open = () => {
    const r = btnRef.current?.getBoundingClientRect();
    // メニューの右端をボタンの右端にそろえる (はみ出す分は ListContextMenu が反対側へ寄せる)
    setMenuAt(r ? { x: Math.max(4, r.right - 300), y: r.bottom + 4 } : { x: 0, y: 0 });
  };
  const names = visible.map((it) => it.label).filter(Boolean).join("・");
  return (
    <>
      <button ref={btnRef} type="button" className="btn btn-sm btn-outline-secondary page-more-btn" data-testid={testId}
        title={`その他の操作: ${names}`} aria-haspopup="menu" aria-expanded={!!menuAt}
        onMouseDown={() => { skipClickRef.current = !!menuAt; }}
        onClick={() => { if (skipClickRef.current) { skipClickRef.current = false; return; } if (menuAt) close(); else open(); }}
        onKeyDown={(e) => { if (e.key === "ArrowDown" && !menuAt) { e.preventDefault(); open(); } }}>
        <i className="bi bi-three-dots" />
        <span>その他</span>
      </button>
      {menuAt && <ListContextMenu items={items} x={menuAt.x} y={menuAt.y} onClose={close} />}
    </>
  );
}
