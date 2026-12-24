import { Fragment, useState, useEffect, useRef } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { clearActiveTab, getTabs, getActiveTabId } from "../store/tabStore";
import { useWorkspacePath } from "../hooks/useWorkspacePath";
import { MENU_ITEMS, DASHBOARD_ITEM, basicMenuItems, type MenuItem } from "./menuItems";
import { isShownAllThisSession, markShownAllThisSession, noteWorkspaceEntered, useBasicOnly } from "../store/featureLevelStore";
import { cachedMenuDesignCounts, itemsWithDesigns, loadMenuDesignCounts } from "../store/menuDesignCounts";
import "../styles/headerMenu.css";

function isDesignTabActive(): boolean {
  const activeId = getActiveTabId();
  return getTabs().some((t) => t.id === activeId && t.type === "design");
}


export function HeaderMenu() {
  const [open, setOpen] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const { wsId, wsPath } = useWorkspacePath();
  const menuRef = useRef<HTMLDivElement>(null);
  const basicOnly = useBasicOnly();
  // 「基本だけ」で「すべて表示」を押したか (このタブを開いているあいだ覚える。設定は書き換えない)
  const [showAll, setShowAll] = useState(() => isShownAllThisSession("menu"));
  const [withDesigns, setWithDesigns] = useState<Set<string>>(() => itemsWithDesigns(cachedMenuDesignCounts(wsId)));

  // ワークスペースに入った (作った直後でなく、サンプル・既にあるワークスペースを開いた) ら、このブラウザは初めてではない。
  // あとでワークスペースを作っても「基本だけ」に変えない (すでに使っている人の見え方を変えない)
  useEffect(() => { if (wsId) noteWorkspaceEntered(); }, [wsId]);

  // 「基本だけ」: ワークスペースが決まった時点で、隠す区分に設計があるかを前もって読む (開いたあとに項目が差し込まれて、ポインタの下がずれないように)
  useEffect(() => {
    if (!basicOnly || !wsId) return;
    let alive = true;
    loadMenuDesignCounts(wsId).then((c) => { if (alive) setWithDesigns(itemsWithDesigns(c)); }, () => { /* 読めなければ前の値のまま */ });
    return () => { alive = false; };
  }, [basicOnly, wsId]);

  // 「基本だけ」: 開くたびに読み直す (AI や取り込みで増えた設計を見落とさない。前もって読んだ値で先に出し、増えたときだけ足す)
  useEffect(() => {
    if (!open || !basicOnly || showAll || !wsId) return;
    let alive = true;
    loadMenuDesignCounts(wsId).then((c) => { if (alive) setWithDesigns(itemsWithDesigns(c)); }, () => { /* 読めなければ前の値のまま */ });
    return () => { alive = false; };
  }, [open, basicOnly, showAll, wsId]);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  // 開いたら、いまの画面の項目 (なければ先頭) へカーソルを置く。↑↓ / Home / End で移れる。Esc で閉じてボタンへ戻る
  useEffect(() => {
    if (!open) return;
    const items = () => [...(menuRef.current?.querySelectorAll<HTMLElement>(".header-menu-item") ?? [])];
    (menuRef.current?.querySelector<HTMLElement>(".header-menu-item.active") ?? items()[0])?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        menuRef.current?.querySelector<HTMLElement>(".header-menu-btn")?.focus();
        return;
      }
      if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
      const list = items();
      if (list.length === 0 || !menuRef.current?.contains(document.activeElement)) return;
      e.preventDefault();
      const at = list.indexOf(document.activeElement as HTMLElement);
      const next = e.key === "Home" ? 0 : e.key === "End" ? list.length - 1 : e.key === "ArrowDown" ? (at + 1) % list.length : (at - 1 + list.length) % list.length;
      list[next].focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const handleSelect = (route: string) => {
    // デザインタブがアクティブな場合は解除して非デザインルートを表示できるようにする
    if (isDesignTabActive()) {
      clearActiveTab();
    }
    // /workspace/* および /ai-settings は wsId なし (workspace 横断)、
    // その他は /w/:wsId/ プレフィックス付き
    const isWorkspaceScoped = !route.startsWith("/workspace/") && route !== "/ai-settings";
    const targetRoute = isWorkspaceScoped ? wsPath(route) : route;
    navigate(targetRoute);
    setOpen(false);
  };

  const isActive = (item: MenuItem) => {
    // /w/:wsId/ プレフィックス付きのパスでも一致判定するため、
    // pathname から /w/<wsId> プレフィックスを除去して比較
    const pathWithoutWs = location.pathname.replace(/^\/w\/[^/]+/, "");
    const normalizedPath = pathWithoutWs || "/";
    if (item.activePaths?.includes(normalizedPath)) return true;
    return item.activePrefixes?.some((p) => normalizedPath.startsWith(p)) ?? false;
  };

  const { shown: items, hidden } = basicOnly && !showAll
    ? basicMenuItems({ isActive, withDesigns })
    : { shown: MENU_ITEMS, hidden: 0 };

  return (
    <div className="header-menu" ref={menuRef}>
      <button
        className={`header-menu-btn${open ? " open" : ""}`}
        onClick={() => setOpen((v) => !v)}
        title="メニュー"
        aria-haspopup="true"
        aria-expanded={open}
      >
        <i className="bi bi-list" />
      </button>

      {open && (
        <div className="header-menu-dropdown" role="menu">
          <button
            key={DASHBOARD_ITEM.id}
            className={`header-menu-item${isActive(DASHBOARD_ITEM) ? " active" : ""}`}
            onClick={() => handleSelect(DASHBOARD_ITEM.route)}
            role="menuitem"
          >
            <i className={`bi ${DASHBOARD_ITEM.icon}`} />
            <span>{DASHBOARD_ITEM.label}</span>
          </button>

          <div className="header-menu-separator" />

          {items.map((item, i) => (
            <Fragment key={item.id}>
              {item.group && item.group !== items[i - 1]?.group && (
                <div className="header-menu-section-label" role="presentation">{item.group}</div>
              )}
              <button
                className={`header-menu-item${isActive(item) ? " active" : ""}`}
                onClick={() => handleSelect(item.route)}
                role="menuitem"
                title={item.description ? `${item.label}: ${item.description}` : undefined}
                data-testid={`header-menu-item-${item.id}`}
              >
                <i className={`bi ${item.icon}`} />
                <span>{item.label}</span>
                {/* まとめた画面は、中に何があるかを並べる (今までの一覧の名前で探しても見つかるように。#1771) */}
                {item.id.startsWith("section-") && item.description && (
                  <span className="header-menu-item-desc">{item.description}</span>
                )}
              </button>
            </Fragment>
          ))}

          {hidden > 0 && (
            <>
              <div className="header-menu-separator" />
              {/* 「基本だけ」: 1 回押せば全部出る (設定の窓を探させない。#1766) */}
              <button
                type="button"
                className="header-menu-item"
                role="menuitem"
                onClick={(e) => {
                  markShownAllThisSession("menu");
                  setShowAll(true);
                  // 押した所に、出てきた項目の先頭を置く (メニューは閉じない)
                  const menu = (e.currentTarget as HTMLElement).closest(".header-menu-dropdown");
                  requestAnimationFrame(() => menu?.querySelector<HTMLElement>(".header-menu-item.active, .header-menu-item")?.focus());
                }}
                title="「基本だけ」で隠している項目も出す (表示の設定は変えない。Ctrl+K からはいつも全部を探せる)"
                data-testid="header-menu-show-all"
              >
                <i className="bi bi-three-dots" />
                <span>すべて表示</span>
                <span className="header-menu-item-desc">ほかに {hidden} 項目</span>
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
