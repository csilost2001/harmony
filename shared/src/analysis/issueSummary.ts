/**
 * 要確認の件数と、読めなかったファイルの指摘 (#1785)。
 * 要確認の一覧は「設計の分析」の 1 か所。ダッシュボード・設計書は件数と「見る」だけを出す。3 か所の件数が合うよう、
 * 数え方 (読めなかったファイルはエラーに数える) をここに 1 つだけ置く。AI (MCP) の check_design も同じ指摘を返す。
 */
import type { DocIssue } from "../designDocument.js";

export interface IssueCounts { error: number; warning: number; info: number }

/** 読めない (または見つからない) ため、点検に含まれていないファイルの指摘 (エラー)。画面・MCP・端末で同じ文 */
export function skippedIssues(skipped: readonly string[]): DocIssue[] {
  return skipped.map((s) => {
    const m = `${s} を読めない (または見つからない) ため、検査に含まれていません`;
    return { severity: "error", section: "読み込み", message: m, detail: m, location: { path: s } };
  });
}

/** 重大度ごとの件数 */
export function issueCounts(issues: readonly Pick<DocIssue, "severity">[]): IssueCounts {
  const c: IssueCounts = { error: 0, warning: 0, info: 0 };
  for (const i of issues) c[i.severity]++;
  return c;
}

/** 設計の分析の要確認の絞り込み (URL の `?sev=`)。problems = エラーと警告 */
export const ISSUE_SEVERITY_FILTERS = ["problems", "error", "warning", "info", "all"] as const;
export type IssueSeverityFilter = (typeof ISSUE_SEVERITY_FILTERS)[number];

export function matchesSeverityFilter(issue: Pick<DocIssue, "severity">, f: IssueSeverityFilter): boolean {
  return f === "all" || (f === "problems" ? issue.severity !== "info" : issue.severity === f);
}

/** ダッシュボード・設計書の「見る」が開く絞り込み: エラーか警告があればエラーと警告、無ければすべて */
export function defaultSeverityFilter(c: IssueCounts): IssueSeverityFilter {
  return c.error + c.warning > 0 ? "problems" : "all";
}
