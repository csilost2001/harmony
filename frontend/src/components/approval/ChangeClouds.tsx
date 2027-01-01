/**
 * 図の上の「変わった所」の囲み (製図の直した所の表し方: 雲の形の囲みと、三角の番号。#1856・#1858)。
 * 図 (紙面) の中の `[data-node-id]` の位置を測って、SVG を重ねる。番号は、下の説明・承認の一覧と同じ。
 */
import { useLayoutEffect, useState, type RefObject } from "react";

export interface CloudTarget { no: number; ids: readonly string[] }
interface Box { no: number; ids: string; x: number; y: number; w: number; h: number }

/** 四角の周りを、外へふくらむ弧でなぞる (時計回り) */
export function cloudPath(x: number, y: number, w: number, h: number, bump = 9): string {
  const seg = (len: number) => Math.max(1, Math.round(len / (bump * 2)));
  const nx = seg(w), ny = seg(h);
  const sx = w / nx, sy = h / ny;
  let d = `M ${x} ${y}`;
  for (let i = 0; i < nx; i++) d += ` a ${sx / 2} ${sx / 2 * 0.8} 0 0 1 ${sx} 0`;
  for (let i = 0; i < ny; i++) d += ` a ${sy / 2 * 0.8} ${sy / 2} 0 0 1 0 ${sy}`;
  for (let i = 0; i < nx; i++) d += ` a ${sx / 2} ${sx / 2 * 0.8} 0 0 1 ${-sx} 0`;
  for (let i = 0; i < ny; i++) d += ` a ${sy / 2 * 0.8} ${sy / 2} 0 0 1 0 ${-sy}`;
  return `${d} Z`;
}

export function ChangeClouds({ hostRef, targets, current, deps }: { hostRef: RefObject<HTMLElement | null>; targets: readonly CloudTarget[]; current: number | null; deps: string }) {
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const measure = () => {
      const hr = host.getBoundingClientRect();
      const out: Box[] = [];
      for (const t of targets) {
        let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
        for (const id of t.ids) {
          const el = host.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(id)}"]`);
          if (!el) continue;
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          x1 = Math.min(x1, r.left); y1 = Math.min(y1, r.top); x2 = Math.max(x2, r.right); y2 = Math.max(y2, r.bottom);
        }
        if (x1 === Infinity) continue;
        const pad = 6;
        out.push({ no: t.no, ids: t.ids.join(" "), x: x1 - hr.left + host.scrollLeft - pad, y: y1 - hr.top + host.scrollTop - pad, w: x2 - x1 + pad * 2, h: y2 - y1 + pad * 2 });
      }
      setBoxes(out);
      setSize({ w: host.scrollWidth, h: host.scrollHeight });
    };
    let raf = 0;
    const later = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(measure); };
    measure();
    // 紙面の幅・一覧表の列 (ビュー定義) などは、あとから変わる。紙面の大きさと、中身の変化のたびに測り直す
    const ro = new ResizeObserver(later);
    ro.observe(host);
    for (const p of Array.from(host.querySelectorAll(".sld-paper, .apr-table-paper"))) ro.observe(p);
    const mo = new MutationObserver(() => {
      for (const p of Array.from(host.querySelectorAll(".sld-paper, .apr-table-paper"))) ro.observe(p);
      later();
    });
    mo.observe(host, { childList: true, subtree: true });
    // 幅などの動き (transition) の終わりと、文字の書体が届いたあと (文字の幅が変わる) にも測り直す
    host.addEventListener("transitionend", later);
    let alive = true;
    void document.fonts?.ready.then(() => { if (alive) later(); });
    const t1 = window.setTimeout(later, 300), t2 = window.setTimeout(later, 1200);
    return () => { alive = false; host.removeEventListener("transitionend", later); ro.disconnect(); mo.disconnect(); cancelAnimationFrame(raf); window.clearTimeout(t1); window.clearTimeout(t2); };
  }, [hostRef, targets, deps]);

  return (
    <svg className="apr-clouds" width={size.w} height={size.h} aria-hidden="true" data-testid="apr-clouds">
      {boxes.map((b) => {
        const on = current === null || current === b.no;
        const tx = b.x + b.w - 4, ty = b.y - 4, s = 26;
        return (
          <g key={`${b.no}:${b.x}:${b.y}`} className={`apr-cloud${on ? " is-on" : ""}`} data-testid="apr-cloud" data-no={b.no} data-ids={b.ids}>
            <path d={cloudPath(b.x, b.y, Math.max(b.w, 24), Math.max(b.h, 18))} />
            <polygon points={`${tx},${ty - s * 0.55} ${tx + s * 0.55},${ty + s * 0.4} ${tx - s * 0.55},${ty + s * 0.4}`} />
            <text x={tx} y={ty + s * 0.3}>{b.no}</text>
          </g>
        );
      })}
    </svg>
  );
}

/** 三角の番号 (説明・一覧の行の頭) */
export function ChangeNo({ no }: { no: number }) {
  return (
    <svg className="apr-no" width="30" height="26" viewBox="0 0 30 26" aria-label={`変更 ${no}`} role="img">
      <polygon points="15,1 29,25 1,25" />
      <text x="15" y="21">{no}</text>
    </svg>
  );
}
