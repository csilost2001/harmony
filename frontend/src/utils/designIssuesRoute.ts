/**
 * 要確認の一覧 (設計の分析の「要確認」) を開く道 (#1785)。ダッシュボード・設計書の「見る」が使う。
 * `?tab=issues&sev=<絞り込み>` は DesignAnalysisView が読む。
 */
import type { IssueSeverityFilter } from "@harmony/shared";

export function designIssuesRoute(sev: IssueSeverityFilter = "all"): string {
  return `/analysis?tab=issues&sev=${sev}`;
}
