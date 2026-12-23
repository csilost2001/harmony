/**
 * 区分のタブ (#1771): メニューで 1 項目にまとめた画面 (データ・プロジェクトの決まり・画面の部品) の、中のページを切り替える 1 行。
 * タブは今の一覧の画面の URL へ移るだけ (一覧の画面の中身・URL・アプリのタブは変えない)。
 * キーボード: ← → / Home / End で隣のタブへ移って開く (タブの並びの中の移動は Tab キーでなく矢印。WAI-ARIA の tablist)。
 * 高さは SECTION_TABS_HEIGHT で、AppShell が --tabbar-h に足す。
 */
import { useEffect, useRef, type KeyboardEvent } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
import { pathWithoutWorkspace, sectionForPath, sectionTabPage } from "../menuItems";
import "../../styles/sectionTabs.css";

/** 区分のタブの 1 行の高さ (px)。タブバーと合わせて --tabbar-h に入れる */
export const SECTION_TABS_HEIGHT = 34;

export function SectionTabs() {
  const location = useLocation();
  const navigate = useNavigate();
  const { wsPath } = useWorkspacePath();
  const found = sectionForPath(pathWithoutWorkspace(location.pathname));
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  // キーボードで移ったときは、開いた画面が読み込み後に入力欄へカーソルを取っても、タブへ戻す (続けて矢印で移れるように)
  const keepFocus = useRef<number | null>(null);

  useEffect(() => {
    const at = keepFocus.current;
    if (at === null || found?.tabIndex !== at) return;
    const timers = [0, 150, 400].map((ms) => window.setTimeout(() => {
      if (keepFocus.current === at && document.activeElement !== refs.current[at]) refs.current[at]?.focus();
    }, ms));
    const done = window.setTimeout(() => { keepFocus.current = null; }, 450);
    // 人が次の操作 (Ctrl+K で探す・ほかの所を押す) を始めたら、戻すのをやめる (打っている欄からカーソルを奪わない)。
    // 続けて矢印で移ったときは、このあとの open が決め直す
    const stop = () => { keepFocus.current = null; };
    window.addEventListener("keydown", stop, { capture: true });
    window.addEventListener("pointerdown", stop, { capture: true });
    return () => {
      timers.forEach(clearTimeout); clearTimeout(done);
      window.removeEventListener("keydown", stop, { capture: true });
      window.removeEventListener("pointerdown", stop, { capture: true });
    };
  }, [found?.tabIndex, location.pathname]);

  if (!found) return null;
  const { section, tabIndex } = found;
  const current = sectionTabPage(section.tabs[tabIndex]);

  const open = (i: number, byKey: boolean) => {
    const page = sectionTabPage(section.tabs[i]);
    keepFocus.current = byKey ? i : null;
    if (byKey) refs.current[i]?.focus();
    if (i !== tabIndex) navigate(wsPath(page.route));
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const n = section.tabs.length;
    const at = refs.current.findIndex((el) => el === document.activeElement);
    const from = at >= 0 ? at : tabIndex;
    const next = e.key === "ArrowRight" ? (from + 1) % n
      : e.key === "ArrowLeft" ? (from - 1 + n) % n
      : e.key === "Home" ? 0
      : e.key === "End" ? n - 1
      : null;
    if (next === null) return;
    e.preventDefault();
    open(next, true);
  };

  return (
    <div className="section-tabs" style={{ height: SECTION_TABS_HEIGHT }} data-testid="section-tabs" data-section={section.id}>
      <span className="section-tabs-title"><i className={`bi ${section.icon}`} aria-hidden="true" />{section.label}</span>
      <div className="section-tabs-list" role="tablist" aria-label={section.label} onKeyDown={onKeyDown}>
        {section.tabs.map((t, i) => {
          const page = sectionTabPage(t);
          const selected = i === tabIndex;
          return (
            <button
              key={t.pageId}
              ref={(el) => { refs.current[i] = el; }}
              type="button"
              role="tab"
              aria-selected={selected}
              tabIndex={selected ? 0 : -1}
              className={`section-tabs-tab${selected ? " active" : ""}`}
              title={page.description ? `${t.label}: ${page.description}` : t.label}
              onClick={() => open(i, false)}
              data-testid={`section-tab-${t.pageId}`}
            >
              {t.label}
            </button>
          );
        })}
      </div>
      {current.description && (
        <span className="section-tabs-hint" data-testid="section-tabs-hint">
          {section.tabs[tabIndex].label}: {current.description}
        </span>
      )}
    </div>
  );
}
