/**
 * ダッシュボード画面
 *
 * react-grid-layout でパネルをドラッグ/リサイズ可能に配置し、
 * レイアウト状態を localStorage に永続化する。
 *
 * パネルの定義は `panelRegistry.ts` に集約。新規パネル追加時は
 * 本ファイルの変更は不要。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Responsive, WidthProvider, type Layout, type LayoutItem } from "react-grid-layout/legacy";
import { dashboardPanels, PREVIOUS_DEFAULT_ORDER } from "./panelRegistry";
import { buildDefaultLayouts, DASHBOARD_COLS, isPreviousDefaultLayout, movePanel, NARROW_BREAKPOINTS, panelKeyAction, resizePanel } from "./dashboardLayout";
import { PanelEmptyContext } from "./panelEmpty";
import "react-grid-layout/css/styles.css";
import "react-resizable/css/styles.css";
import "../../styles/dashboard.css";
import { PhoneApprovalQueue } from "./PhoneApprovalQueue";

const ResponsiveGridLayout = WidthProvider(Responsive);

const LAYOUT_STORAGE_KEY = "dashboard-layout-v1";
/** 利用者が自分で並べ替えた (動かした・大きさを変えた) 印。あれば、保存したレイアウトをそのまま使う (#1763) */
const CUSTOM_STORAGE_KEY = "dashboard-layout-custom-v1";
const HIDDEN_STORAGE_KEY = "dashboard-hidden-v1";
const ROW_HEIGHT = 80;
/** パネルの間のすき間 (react-grid-layout の既定の margin) */
const GRID_MARGIN = 10;
const NO_FOLDED_ROWS: ReadonlyMap<string, number> = new Map();
const BREAKPOINTS = { lg: 1200, md: 996, sm: 768, xs: 480, xxs: 0 };
const COLS = DASHBOARD_COLS;

// react-grid-layout v2: Layout = LayoutItem[]（breakpoint 毎の layout を保持する map）
type StoredLayouts = Partial<Record<string, Layout>>;

function loadStoredLayouts(): StoredLayouts | null {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as StoredLayouts) : null;
  } catch {
    return null;
  }
}

/**
 * 既存の保存済みレイアウトに対し、panelRegistry の最新 min/max 制約を反映する。
 * - 既存 item の w/h が minW/minH を下回っていれば引き上げる (過去の小さすぎる保存値の救済)
 * - 未登録の新パネルがあれば default を末尾追加
 */
function reconcileLayouts(stored: StoredLayouts, defaults: LayoutItem[]): StoredLayouts {
  const reconciled: StoredLayouts = {};
  const defaultById = new Map(defaults.map((d) => [d.i, d]));
  for (const [bp, layout] of Object.entries(stored)) {
    if (!layout) continue;
    const seen = new Set<string>();
    const merged: LayoutItem[] = layout.map((item) => {
      seen.add(item.i);
      const def = defaultById.get(item.i);
      if (!def) return item;
      const minW = def.minW ?? item.minW;
      const minH = def.minH ?? item.minH;
      return {
        ...item,
        w: minW != null ? Math.max(item.w, minW) : item.w,
        h: minH != null ? Math.max(item.h, minH) : item.h,
        minW,
        minH,
        maxW: def.maxW ?? item.maxW,
        maxH: def.maxH ?? item.maxH,
      };
    });
    for (const def of defaults) {
      if (!seen.has(def.i)) merged.push(def);
    }
    reconciled[bp] = merged;
  }
  return reconciled;
}

function loadHidden(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(HIDDEN_STORAGE_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch { return []; }
}
function storeHidden(ids: string[]): void {
  try { if (ids.length === 0) localStorage.removeItem(HIDDEN_STORAGE_KEY); else localStorage.setItem(HIDDEN_STORAGE_KEY, JSON.stringify(ids)); } catch { /* ignore */ }
}

/** 利用者が並べ替えたレイアウトを保存する (並べ替えた印も付ける)。開いただけでは保存しない (#1763) */
function storeLayouts(layouts: StoredLayouts): void {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layouts));
    localStorage.setItem(CUSTOM_STORAGE_KEY, "1");
  } catch { /* ignore */ }
}

/**
 * 自分で並べ替えた人か。並べ替えた印があるか、保存したレイアウトが以前の既定の並びと違えば、並べ替えた人 (並びを変えない)。
 * 以前は開いただけでも保存していたので、以前の既定の並びのままの保存は、並べ替えていないとみなす。
 */
function isCustomized(stored: StoredLayouts | null): boolean {
  try { if (localStorage.getItem(CUSTOM_STORAGE_KEY) === "1") return true; } catch { /* ignore */ }
  return !!stored && !isPreviousDefaultLayout(stored as Parameters<typeof isPreviousDefaultLayout>[0], PREVIOUS_DEFAULT_ORDER);
}

/** 登録済みパネルから初期レイアウトを生成 */
function buildDefaultLayout(): LayoutItem[] {
  let cursorY = 0;
  return dashboardPanels.map((p, i) => {
    const x = p.defaultLayout.x ?? (i * p.defaultLayout.w) % COLS.lg;
    const y = p.defaultLayout.y ?? cursorY;
    cursorY = y + p.defaultLayout.h;
    return {
      i: p.id,
      x,
      y,
      w: p.defaultLayout.w,
      h: p.defaultLayout.h,
      minW: p.defaultLayout.minW,
      minH: p.defaultLayout.minH,
      maxW: p.defaultLayout.maxW,
      maxH: p.defaultLayout.maxH,
    };
  });
}

export function DashboardView() {
  const defaultLayout = useMemo(() => buildDefaultLayout(), []);
  // 非表示にしたパネル (このブラウザにだけ覚える)
  const [hidden, setHidden] = useState<string[]>(loadHidden);
  // 自分で並べ替えた人は、保存した並びのまま (#117)。それ以外は既定の並びで、空のパネルを 1 行にたたむ (#1763)
  const [custom, setCustom] = useState<boolean>(() => isCustomized(loadStoredLayouts()));
  const [customLayouts, setCustomLayouts] = useState<StoredLayouts>(() => {
    const stored = loadStoredLayouts();
    if (stored && isCustomized(stored)) return reconcileLayouts(stored, defaultLayout);
    return { lg: defaultLayout };
  });
  // 空と知らせてきたパネル (たたむ) と、たたんだあとに押して広げたパネル
  const [emptyPanels, setEmptyPanels] = useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const reporters = useMemo(() => new Map(dashboardPanels.map((p) => [p.id, (empty: boolean) => setEmptyPanels((cur) => {
    if (cur.has(p.id) === empty) return cur;
    const next = new Set(cur);
    if (empty) next.add(p.id); else next.delete(p.id);
    return next;
  })] as const)), []);
  const collapsed = useMemo(() => {
    if (custom) return new Set<string>();
    return new Set(dashboardPanels.filter((p) => p.emptyLine && emptyPanels.has(p.id) && !expanded.has(p.id)).map((p) => p.id));
  }, [custom, emptyPanels, expanded]);
  const [breakpoint, setBreakpoint] = useState<keyof typeof COLS>("lg");
  // 狭い幅 (xs・xxs) だけ: たたんだ行の文が折り返して 1 行 (80px) に入らないパネルは、入る行数まで高くする (#1862)。
  // 行数は画面で測る (文の長さ・文字の大きさの設定・幅で変わるため)。広い幅は、いつも 1 行のまま
  const viewRef = useRef<HTMLDivElement>(null);
  const [measuredFoldRows, setMeasuredFoldRows] = useState<ReadonlyMap<string, number>>(NO_FOLDED_ROWS);
  const narrow = NARROW_BREAKPOINTS.includes(breakpoint);
  useEffect(() => {
    const root = viewRef.current;
    if (!narrow || collapsed.size === 0 || !root || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      const next = new Map<string, number>();
      for (const id of collapsed) {
        const panel = root.querySelector<HTMLElement>(`[data-testid="dashboard-panel-${id}"]`);
        const head = panel?.querySelector<HTMLElement>(".panel-header");
        const line = panel?.querySelector<HTMLElement>(".panel-collapsed-line");
        if (!panel || !head || !line) continue;
        const need = head.offsetHeight + line.scrollHeight + (panel.offsetHeight - panel.clientHeight);
        const rows = Math.max(1, Math.ceil((need + GRID_MARGIN) / (ROW_HEIGHT + GRID_MARGIN)));
        if (rows > 1) next.set(id, rows);
      }
      setMeasuredFoldRows((cur) => (cur.size === next.size && [...next].every(([k, v]) => cur.get(k) === v) ? cur : next));
    };
    const ro = new ResizeObserver(measure);
    root.querySelectorAll(".panel-collapsed-line").forEach((el) => ro.observe(el));
    return () => ro.disconnect();
  }, [narrow, collapsed]);
  const narrowFoldRows = narrow ? measuredFoldRows : NO_FOLDED_ROWS;
  // 既定の並びは、隠したパネルを除いて詰める (隠したパネルの場所を空けない)
  const defaultLayouts = useMemo(() => buildDefaultLayouts(dashboardPanels.filter((p) => !hidden.includes(p.id)), collapsed, narrowFoldRows) as StoredLayouts, [hidden, collapsed, narrowFoldRows]);
  const layouts = custom ? customLayouts : defaultLayouts;
  /** いま画面に出ているレイアウト (ドラッグ・大きさの変更の後に、並べ替えたものとして保存する) */
  const latestRef = useRef<StoredLayouts>(layouts);


  const [menuOpen, setMenuOpen] = useState(false);
  const setPanelHidden = (id: string, hide: boolean) => setHidden((cur) => {
    const next = hide ? [...new Set([...cur, id])] : cur.filter((x) => x !== id);
    storeHidden(next);
    return next;
  });
  const resetDashboard = () => {
    try { localStorage.removeItem(LAYOUT_STORAGE_KEY); localStorage.removeItem(CUSTOM_STORAGE_KEY); } catch { /* ignore */ }
    storeHidden([]);
    setHidden([]);
    setCustomLayouts({ lg: defaultLayout });
    setCustom(false);
    setExpanded(new Set());
    setMenuOpen(false);
  };
  const visiblePanels = dashboardPanels.filter((p) => !hidden.includes(p.id));

  const [announce, setAnnounce] = useState("");

  /** キーボードでのパネルの移動・大きさの変更 (ドラッグ / リサイズの代わり)。いまの幅のレイアウトを書き換えて保存する */
  const handlePanelKey = useCallback((e: React.KeyboardEvent, id: string, title: string) => {
    const act = panelKeyAction(e.nativeEvent);
    if (!act) return;
    e.preventDefault();
    const cols = COLS[breakpoint];
    // キーボードで動かした = 並べ替えた。いま出ている並び (既定の並びなら、それ) から始める
    const cur = custom ? layouts : latestRef.current;
    const base = (cur[breakpoint] ?? cur.lg ?? []) as LayoutItem[];
    const next = act.kind === "move" ? movePanel(base, id, act.dx, act.dy, cols) : resizePanel(base, id, act.dx, act.dy, cols);
    if (next.every((p, i) => p === base[i])) return;
    const all = { ...cur, [breakpoint]: next };
    setCustom(true);
    setCustomLayouts(all);
    storeLayouts(all);
    const p = next.find((x) => x.i === id);
    if (p) setAnnounce(`${title}: ${act.kind === "move" ? "位置" : "大きさ"}を変えました (列 ${p.x + 1}、行 ${p.y + 1}、幅 ${p.w}、高さ ${p.h})`);
  }, [breakpoint, custom, layouts]);

  // 開いただけ・パネルをたたんだだけでは保存しない (並べ替えていない人を、並べ替えた人と見分けるため #1763)。並べ替えた人は、変わった並びを覚える
  const handleLayoutChange = useCallback(
    (_current: Layout, allLayouts: StoredLayouts) => {
      latestRef.current = allLayouts;
      if (!custom) return;
      setCustomLayouts(allLayouts);
      storeLayouts(allLayouts);
    },
    [custom],
  );
  /** ドラッグ・大きさの変更を終えた = 並べ替えた。いまの並びを保存して、以後は、たたまない */
  const handleUserArrange = useCallback((_layout: Layout, oldItem: LayoutItem | null, newItem: LayoutItem | null) => {
    // 見出しを押しただけ (動いていない) なら、並べ替えたとはしない
    if (oldItem && newItem && oldItem.x === newItem.x && oldItem.y === newItem.y && oldItem.w === newItem.w && oldItem.h === newItem.h) return;
    // onLayoutChange は onDragStop の後に呼ばれることがあるので、次の描画で保存する
    setTimeout(() => {
      const all = latestRef.current;
      setCustom(true);
      setCustomLayouts(all);
      storeLayouts(all);
    }, 0);
  }, []);

  if (dashboardPanels.length === 0) {
    return (
      <div className="dashboard-view">
        <div className="dashboard-header">
          <h1 className="dashboard-title">
            <i className="bi bi-speedometer2" /> ダッシュボード
          </h1>
          <p className="dashboard-subtitle">ワークスペース全体の状況を俯瞰</p>
        </div>
        <div className="dashboard-placeholder">
          <i className="bi bi-grid-3x3-gap" />
          <p>パネルが未登録です（Issue #86 PR-5 以降で追加予定）</p>
        </div>
      </div>
    );
  }

  return (
    <div className="dashboard-view" ref={viewRef}>
      {/* スマホの幅だけ: 確認を待つ設計を先頭に (#1858。PC・タブレットの幅では何も出さない) */}
      <PhoneApprovalQueue />
      <div className="dashboard-header">
        <h1 className="dashboard-title">
          <i className="bi bi-speedometer2" /> ダッシュボード
        </h1>
        <p className="dashboard-subtitle">
          {/* パネルの操作の説明は、スマホの幅 (768px 未満) では出さない (ドラッグもキーボードも使えないため。CSS で隠す #1862) */}
          ワークスペース全体の状況を俯瞰 <span className="dashboard-hint" data-testid="dashboard-hint">（パネルはドラッグ/リサイズ可能。キーボードでは、パネルの見出しで Alt+矢印 = 移動、Alt+Shift+矢印 = 大きさ）</span>
        </p>
        <div className="dashboard-panel-menu">
          <button type="button" className="btn btn-sm btn-outline-secondary" aria-haspopup="true" aria-expanded={menuOpen} onClick={() => setMenuOpen((v) => !v)} data-testid="dashboard-panels-btn">
            <i className="bi bi-grid-3x3-gap" /> 表示するパネル{hidden.length > 0 ? ` (${hidden.length} 件を隠しています)` : ""}
          </button>
          {menuOpen && (
            <div className="dashboard-panel-menu-pop" role="group" aria-label="表示するパネル" data-testid="dashboard-panels-menu">
              {dashboardPanels.map((p) => (
                <label key={p.id}><input type="checkbox" checked={!hidden.includes(p.id)} onChange={(e) => setPanelHidden(p.id, !e.target.checked)} /> {p.title}</label>
              ))}
              <button type="button" className="btn btn-sm btn-link" onClick={resetDashboard} data-testid="dashboard-reset">初期の配置に戻す</button>
            </div>
          )}
        </div>
      </div>

      <ResponsiveGridLayout
        className="dashboard-grid"
        layouts={layouts}
        breakpoints={BREAKPOINTS}
        cols={COLS}
        rowHeight={ROW_HEIGHT}
        onLayoutChange={handleLayoutChange}
        onDragStop={handleUserArrange}
        onResizeStop={handleUserArrange}
        onBreakpointChange={(bp: string) => setBreakpoint(bp as keyof typeof COLS)}
        draggableHandle=".panel-drag-handle"
      >
        {visiblePanels.map((p) => {
          const PanelComponent = p.component;
          const folded = collapsed.has(p.id);
          return (
            <div key={p.id} className={`dashboard-panel${folded ? " is-collapsed" : ""}`} data-testid={`dashboard-panel-${p.id}`}>
              <div className="panel-header panel-drag-handle" tabIndex={0} role="group"
                aria-label={`パネル「${p.title}」 (Alt+矢印で移動、Alt+Shift+矢印で大きさを変える)`}
                title="ドラッグで移動。キーボードでは、ここにフォーカスして Alt+矢印で移動、Alt+Shift+矢印で大きさ"
                onKeyDown={(e) => handlePanelKey(e, p.id, p.title)} data-testid={`panel-handle-${p.id}`}>
                {p.icon && <i className={`bi ${p.icon}`} />}
                <span className="panel-title">{p.title}</span>
                <button type="button" className="panel-hide-btn" onClick={() => setPanelHidden(p.id, true)} onMouseDown={(e) => e.stopPropagation()}
                  title="このパネルを隠す (「表示するパネル」から戻せます)" aria-label={`パネル「${p.title}」を隠す`} data-testid={`panel-hide-${p.id}`}><i className="bi bi-eye-slash" /></button>
              </div>
              {folded && (
                <button type="button" className="panel-collapsed-line" onClick={() => setExpanded((cur) => new Set([...cur, p.id]))}
                  data-testid={`panel-collapsed-${p.id}`}>
                  {/* 読み上げの名前は、見えている文 (空の文・押すと広げる) を含める (axe の label-content-name-mismatch)。パネルの名前は見えない文で前に足す */}
                  <span className="visually-hidden">{p.title}: </span>{p.emptyLine}<span className="panel-collapsed-hint">押すと広げる</span>
                </button>
              )}
              {/* たたんでもパネルは置いたまま (中身が増えたら、空でなくなったと知らせて、広がる) */}
              <div className="panel-body" hidden={folded}>
                <PanelEmptyContext.Provider value={reporters.get(p.id) ?? null}>
                  <PanelComponent />
                </PanelEmptyContext.Provider>
              </div>
            </div>
          );
        })}
      </ResponsiveGridLayout>
      <div className="visually-hidden" role="status" aria-live="polite" data-testid="dashboard-announce">{announce}</div>
    </div>
  );
}
