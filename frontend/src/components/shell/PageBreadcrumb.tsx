/**
 * パンくず: タブバーの下に 1 行、「区分 › 一覧 › いま開いている設計」を出す (UI 改善提案 続編 第 6 弾 #108)。
 * 一覧の部分を押すと、一覧のタブへ移る (無ければ開く)。高さは BREADCRUMB_HEIGHT で、AppShell が --tabbar-h に足す。
 *
 * 編集画面 (PAGE_HEADER_OWNERS の種類のタブ) では、この 1 行を出さない。編集画面は、自分の頁の見出し (EditorHeader) の
 * 左に同じパンくずを出し、右に閲覧中 / 編集開始・保存などを並べる (上の段を「アプリの帯・タブ・頁の見出し」の 3 段にする #1765)。
 */
import { useEffect, useState, type ReactNode } from "react";
import { getActiveTabId, getTabs, makeTabId, openTab, subscribe, type TabType } from "../../store/tabStore";
import { ownsPageHeader } from "./pageHeaderOwners";
import { BREADCRUMB_HEIGHT, breadcrumbFor, type Crumb } from "../../utils/breadcrumb";
import "../../styles/pageBreadcrumb.css";

/** いま開いているタブのパンくず (無ければ null。編集画面は自分で出すので null) */
function useActiveBreadcrumb() {
  const pick = () => {
    const tab = getTabs().find((t) => t.id === getActiveTabId());
    return ownsPageHeader(tab?.type) ? null : breadcrumbFor(tab);
  };
  const [state, setState] = useState(pick);
  useEffect(() => subscribe(() => setState(pick())), []);
  return state;
}

/**
 * パンくずの並び (「区分 › 一覧 › いまの設計」)。タブバーの下の行と、編集画面の頁の見出しの両方で使う。
 * current を渡すと、最後の 1 つ (いまの設計の名前) をその中身に置き換える (名前の横の印などを出すため)。
 */
export function CrumbTrail({ crumbs, current }: { crumbs: Crumb[]; current?: ReactNode }) {
  return (
    <ol>
      {crumbs.map((c, i) => {
        const last = i === crumbs.length - 1;
        return (
          <li key={`${i}:${c.label}`} aria-current={last ? "page" : undefined}>
            {c.open && !last ? (
              <button type="button" className="page-breadcrumb-link" data-testid="breadcrumb-link"
                onClick={() => openTab({ id: makeTabId(c.open!.type, c.open!.resourceId), type: c.open!.type, resourceId: c.open!.resourceId, label: c.open!.label })}>
                {c.label}
              </button>
            ) : last && current !== undefined ? (
              <span className="page-breadcrumb-current">{current}</span>
            ) : <span className={last ? "page-breadcrumb-current" : "page-breadcrumb-group"}>{c.label}</span>}
            {!last && <i className="bi bi-chevron-right page-breadcrumb-sep" aria-hidden="true" />}
          </li>
        );
      })}
    </ol>
  );
}

/**
 * 編集画面の頁の見出しの左に置くパンくず (#1765)。「区分 › 一覧 › 」のあとに current (名前・名前の欄など) を置く。
 * 一覧の所を押すと一覧のタブへ移る (1 回で戻れる)。設計 1 件でない画面 (画面フロー・規約カタログなど) は、最後の画面名が頁の見出し (h1) になる。
 */
export function PageCrumbNav({ tabType, current, list }: { tabType: TabType; current?: ReactNode; list?: Crumb }) {
  const base = breadcrumbFor({ type: tabType, label: "" });
  if (!base) return null;
  const crumbs = list && base.length === 3 ? [base[0], list, base[2]] : base;
  const inCrumb = crumbs[crumbs.length - 1].label === "";
  return (
    <nav className="page-breadcrumb page-breadcrumb--inline" aria-label="パンくず" data-testid="page-breadcrumb">
      <CrumbTrail crumbs={crumbs} current={inCrumb ? current : <span role="heading" aria-level={1}>{crumbs[crumbs.length - 1].label}</span>} />
    </nav>
  );
}

export function PageBreadcrumb() {
  const crumbs = useActiveBreadcrumb();
  if (!crumbs) return null;
  return (
    <nav className="page-breadcrumb" aria-label="パンくず" style={{ height: BREADCRUMB_HEIGHT }} data-testid="page-breadcrumb">
      <CrumbTrail crumbs={crumbs} />
    </nav>
  );
}
