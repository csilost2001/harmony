/**
 * ワークスペースの外の画面 (AI 設定) にも出す、アプリのタブの帯 (#1771)。
 * AI 設定はタブではないので、開いている間はどのタブも選ばない。タブを押すと、そのタブの画面を、
 * 開いているワークスペースの URL (/w/<id>/…) で開く (ワークスペースの中では AppShell がタブと URL をそろえるが、ここには無いため)。
 * 戻る・進む・メニューで戻る道は今までどおり。
 */
import { useEffect, useRef } from "react";
import { Navigate, useLocation, useNavigate, useParams } from "react-router-dom";
import { TabBar } from "../TabBar";
import { clearActiveTab, getActiveTabId, getTabs, subscribe } from "../../store/tabStore";
import { getState as getWorkspaceState } from "../../store/workspaceStore";
import { outsideTabTarget } from "./outsideTabTarget";

/** タブの帯の高さ (px)。ワークスペースの中 (AppShell) と同じ */
const TABBAR_HEIGHT = 32;

/** AI 設定の画面の URL の中に、どのワークスペースから来たかを持たせる (読み込み直しても残る) */
type FromWorkspaceState = { fromWorkspace?: string } | null;

/**
 * 前に覚えた /w/<id>/ai-settings (ブックマーク・最近使ったもの) は、/ai-settings へ移す。
 * そのワークスペースを覚えておき、タブを押したときはそこへ戻す (サーバが別のワークスペースを開いていても)
 */
export function AiSettingsWorkspaceRedirect() {
  const { wsId } = useParams<{ wsId: string }>();
  return <Navigate to="/ai-settings" replace state={{ fromWorkspace: wsId } satisfies FromWorkspaceState} />;
}

export function OutsideWorkspaceTabBar() {
  const navigate = useNavigate();
  const fromWorkspace = (useLocation().state as FromWorkspaceState)?.fromWorkspace;
  const fromRef = useRef(fromWorkspace);
  useEffect(() => { fromRef.current = fromWorkspace; }, [fromWorkspace]);
  useEffect(() => {
    // AI 設定はタブではない: どのタブも選んでいない形で出す (押したタブへ移れるように)
    clearActiveTab();
    const setHeight = () => document.documentElement.style.setProperty("--tabbar-h", `${getTabs().length > 0 ? TABBAR_HEIGHT : 0}px`);
    setHeight();
    return subscribe(() => {
      setHeight();
      const id = getActiveTabId();
      if (!id) return;
      const to = outsideTabTarget(id, fromRef.current ?? getWorkspaceState().active?.id);
      if (to) navigate(to);
    });
  }, [navigate]);
  return <TabBar />;
}
