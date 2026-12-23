/**
 * 頁の見出しにパンくずを自分で出す編集画面 (#1765)。タブバーの下のパンくずの行 (PageBreadcrumb) と AppShell の高さの計算が使う。
 */
import type { TabType } from "../../store/tabStore";

/**
 * 頁の見出しに自分でパンくずを出す編集画面のタブの種類 (#1765)。この種類のタブが前にあるときは、タブバーの下のパンくずの行を出さない。
 * ここに足す種類の画面は、EditorHeader に crumbOf を渡して、パンくずを出すこと (でないと、パンくずが消える)。
 */
export const PAGE_HEADER_OWNERS: ReadonlySet<TabType> = new Set<TabType>([
  "design", "screen-items", "page-layout", "process-flow", "business-flow", "report",
  "table", "sequence", "view", "view-definition", "generic-definition",
  "screen-flow", "conventions-catalog", "extensions",
]);

/** このタブの画面が、頁の見出しに自分でパンくずを出すか */
export function ownsPageHeader(type: TabType | undefined | null): boolean {
  return !!type && PAGE_HEADER_OWNERS.has(type);
}
