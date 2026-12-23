/**
 * ワークスペースの外の画面 (AI 設定) でアプリのタブを押したときの行き先 (#1771)。
 * ワークスペースの中のタブは、開いているワークスペースの URL (/w/<id>/…)。ワークスペースの一覧のタブは、ワークスペースの外。
 */
import { getTabs } from "../../store/tabStore";
import { tabPath } from "../../routing/tabPaths";

/** 押されたタブの行き先。ワークスペースが開いていなければ、ワークスペースの外のタブだけ */
export function outsideTabTarget(tabId: string, wsId: string | null | undefined): string | null {
  const tab = getTabs().find((t) => t.id === tabId);
  if (!tab) return null;
  if (tab.type === "workspace-list") return tabPath("", tab);
  return wsId ? tabPath(`/w/${wsId}`, tab) : null;
}
