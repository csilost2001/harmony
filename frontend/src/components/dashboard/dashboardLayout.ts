/**
 * ダッシュボードのパネルを、キーボードで動かす・大きさを変えるための純関数 (ドラッグ / リサイズの代わり)。
 * 位置は列・行の 1 マスずつ。範囲 (0 以上・列数まで) と、パネルごとの最小 / 最大の大きさに収める。
 * 重なりは、react-grid-layout が詰め直す (上へ詰める)。
 */
export interface PanelItem { i: string; x: number; y: number; w: number; h: number; minW?: number; minH?: number; maxW?: number; maxH?: number }

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

/** パネルを (dx, dy) マス動かす。動かせなければ (端) 同じ配列を返す */
export function movePanel<T extends PanelItem>(layout: readonly T[], id: string, dx: number, dy: number, cols: number): T[] {
  return layout.map((p) => {
    if (p.i !== id) return p;
    const x = clamp(p.x + dx, 0, cols - p.w);
    const y = Math.max(0, p.y + dy);
    return x === p.x && y === p.y ? p : { ...p, x, y };
  });
}

/** パネルの大きさを (dw, dh) マス変える。最小 / 最大と、右端 (列数) を越えない */
export function resizePanel<T extends PanelItem>(layout: readonly T[], id: string, dw: number, dh: number, cols: number): T[] {
  return layout.map((p) => {
    if (p.i !== id) return p;
    const w = clamp(p.w + dw, p.minW ?? 1, Math.min(p.maxW ?? cols, cols - p.x));
    const h = clamp(p.h + dh, p.minH ?? 1, p.maxH ?? Number.MAX_SAFE_INTEGER);
    return w === p.w && h === p.h ? p : { ...p, w, h };
  });
}

/** 押されたキーを、動かす / 大きさを変える操作にする。Alt+矢印 = 移動、Alt+Shift+矢印 = 大きさ。それ以外は null */
export function panelKeyAction(e: Pick<KeyboardEvent, "key" | "altKey" | "shiftKey" | "ctrlKey" | "metaKey">): { kind: "move" | "resize"; dx: number; dy: number } | null {
  if (!e.altKey || e.ctrlKey || e.metaKey) return null;
  const d = e.key === "ArrowLeft" ? [-1, 0] : e.key === "ArrowRight" ? [1, 0] : e.key === "ArrowUp" ? [0, -1] : e.key === "ArrowDown" ? [0, 1] : null;
  if (!d) return null;
  return { kind: e.shiftKey ? "resize" : "move", dx: d[0], dy: d[1] };
}

// ── 既定の並び (#1763) ────────────────────────────────────────────────────

/** 幅ごとの列数 (react-grid-layout の breakpoints と同じ名前) */
export const DASHBOARD_COLS = { lg: 12, md: 10, sm: 6, xs: 4, xxs: 2 } as const;
export type DashboardBreakpoint = keyof typeof DASHBOARD_COLS;

export interface PanelDefault { id: string; defaultLayout: { w: number; h: number; minW?: number; minH?: number; maxW?: number; maxH?: number } }

/**
 * 既定の並び: 登録の順に、広い幅 (lg・md) は 2 列、狭い幅は 1 列で、左上から詰める。
 * たたむパネル (collapsed) は高さ 1 (1 行)。上へ詰めるのは react-grid-layout (縦に詰める)。
 * 狭い幅 (xs・xxs) だけは、たたんだ行の文が折り返して 1 行に入らないとき、narrowFoldedRows の行数まで高くする
 * (画面で測った数。広い幅は、いつも 1 行のまま #1862)。
 */
export const NARROW_BREAKPOINTS: readonly DashboardBreakpoint[] = ["xs", "xxs"];
export function buildDefaultLayouts(
  panels: readonly PanelDefault[],
  collapsed: ReadonlySet<string> = new Set(),
  narrowFoldedRows: ReadonlyMap<string, number> = new Map(),
): Record<DashboardBreakpoint, PanelItem[]> {
  const out = {} as Record<DashboardBreakpoint, PanelItem[]>;
  for (const bp of Object.keys(DASHBOARD_COLS) as DashboardBreakpoint[]) {
    const cols = DASHBOARD_COLS[bp];
    const perRow = cols >= 10 ? 2 : 1;
    const w = Math.floor(cols / perRow);
    let y = 0;
    let rowH = 0;
    const narrow = NARROW_BREAKPOINTS.includes(bp);
    out[bp] = panels.map((p, i) => {
      const folded = collapsed.has(p.id);
      const foldedH = narrow ? Math.max(1, narrowFoldedRows.get(p.id) ?? 1) : 1;
      const h = folded ? foldedH : p.defaultLayout.h;
      const col = i % perRow;
      if (col === 0 && i > 0) { y += rowH; rowH = 0; }
      rowH = Math.max(rowH, h);
      return {
        i: p.id, x: col * w, y, w, h,
        minW: Math.min(p.defaultLayout.minW ?? 1, w), minH: folded ? foldedH : p.defaultLayout.minH,
        maxW: p.defaultLayout.maxW, maxH: p.defaultLayout.maxH,
      };
    });
  }
  return out;
}

/**
 * 保存されたレイアウトが、以前の既定の並びのまま (自分で並べ替えていない) か。
 * 以前は、開いただけでもレイアウトを保存していたため、保存があっても並べ替えたとは限らない。
 * どの幅のレイアウトも、以前の既定の順 (上から・左から) と大きさのままなら true。少しでも違えば false (並べ替えた人の並びは変えない側に倒す)。
 */
export function isPreviousDefaultLayout(
  stored: Partial<Record<string, ReadonlyArray<Pick<PanelItem, "i" | "x" | "y" | "w" | "h">> | undefined>>,
  previous: ReadonlyArray<{ id: string; w: number; h: number }>,
): boolean {
  const byId = new Map(previous.map((p, idx) => [p.id, { ...p, idx }] as const));
  const entries = Object.entries(stored).filter(([, l]) => Array.isArray(l) && l.length > 0);
  if (entries.length === 0) return true;
  for (const [bp, layout] of entries) {
    const cols = (DASHBOARD_COLS as Record<string, number>)[bp] ?? 12;
    const known = (layout ?? []).filter((it) => byId.has(it.i));
    for (const it of known) {
      const p = byId.get(it.i)!;
      if (it.w !== Math.min(p.w, cols) || it.h !== p.h) return false;
    }
    const order = [...known].sort((a, b) => a.y - b.y || a.x - b.x).map((it) => byId.get(it.i)!.idx);
    for (let k = 1; k < order.length; k++) if (order[k] < order[k - 1]) return false;
  }
  return true;
}
