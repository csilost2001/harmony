import { describe, expect, it } from "vitest";
import { ownsPageHeader, PAGE_HEADER_OWNERS } from "./pageHeaderOwners";
import { breadcrumbFor } from "../../utils/breadcrumb";

describe("タブバーの下のパンくずの行を出さない編集画面 (#1765)", () => {
  it("設計 1 件を開く編集画面は、どれも自分の頁の見出しにパンくずを出す (タブバーの下の行は出さない)", () => {
    for (const t of ["design", "screen-items", "page-layout", "process-flow", "business-flow", "report", "table", "sequence", "view", "view-definition", "generic-definition"] as const) {
      expect(ownsPageHeader(t)).toBe(true);
    }
  });

  it("編集できる 1 枚の画面 (画面フロー・規約カタログ・拡張管理) も同じ", () => {
    for (const t of ["screen-flow", "conventions-catalog", "extensions"] as const) expect(ownsPageHeader(t)).toBe(true);
  });

  it("一覧の画面は、これまでどおりタブバーの下にパンくずの行を出す", () => {
    for (const t of ["table-list", "process-flow-list", "screen-list", "design-document"] as const) expect(ownsPageHeader(t)).toBe(false);
    expect(ownsPageHeader(undefined)).toBe(false);
  });

  it("自分で出す種類は、どれもパンくずがある (でないと、パンくずが消える)", () => {
    for (const t of PAGE_HEADER_OWNERS) expect(breadcrumbFor({ type: t, label: "x" })).not.toBeNull();
  });
});
