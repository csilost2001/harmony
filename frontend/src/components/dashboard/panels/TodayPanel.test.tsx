/**
 * 今日やること (#1763): 要確認の警告があるのに「いま、やることはありません」と出ない。種類ごとの件数 (警告の件数) を出す。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => ({ issues: [] as Array<{ severity: string; section: string; message: string; key?: string; ref?: { kind: string; id: string } }>, skipped: [] as string[] }));
vi.mock("@harmony/shared", async (orig) => ({ ...(await orig<typeof import("@harmony/shared")>()), buildDesignDocument: () => ({ issues: h.issues }) }));
vi.mock("../../document/loadDesignInput", () => ({ loadDesignInput: async () => ({ input: { project: { name: "t" }, screens: [], flows: [], tables: [] }, skipped: h.skipped }) }));
vi.mock("../../../mcp/mcpBridge", () => ({ mcpBridge: { request: async () => ({ items: [] }), onBroadcast: () => () => undefined, onStatusChange: () => () => undefined } }));
vi.mock("../../../hooks/useWorkspacePath", () => ({ useWorkspacePath: () => ({ wsPath: (p: string) => `/w/x${p}`, wsId: "x" }) }));
vi.mock("../../../utils/draftStorage", () => ({ listAllDrafts: () => [] }));
import { TodayPanel } from "./TodayPanel";

beforeEach(() => { h.issues = []; h.skipped = []; localStorage.clear(); });

describe("今日やること", () => {
  it("警告があれば「やることはありません」と出さず、件数と 1 つ目を出す", async () => {
    h.issues = [
      { severity: "warning", section: "画面 顧客登録", message: "項目「phone」の結びつき先のカラム「電話番号」が、テーブル「顧客」にありません", ref: { kind: "screen", id: "customer-register" } },
      { severity: "warning", section: "テーブル 顧客", message: "主キーがありません", ref: { kind: "table", id: "customers" } },
      { severity: "info", section: "画面 x", message: "情報は、やることに入れない" },
    ];
    render(<MemoryRouter><TodayPanel /></MemoryRouter>);
    expect(await screen.findByTestId("today-panel")).toBeTruthy();
    expect(screen.queryByTestId("today-empty")).toBeNull();
    expect(screen.getByTestId("today-total").textContent).toBe("2");
    expect(screen.getByTestId("today-breakdown").textContent).toContain("要確認 (警告) 2 件");
    expect(screen.getAllByTestId("today-item")[0].textContent).toContain("画面 顧客登録");
  });

  it("何も無いときだけ「いま、やることはありません」", async () => {
    render(<MemoryRouter><TodayPanel /></MemoryRouter>);
    expect(await screen.findByTestId("today-empty")).toBeTruthy();
  });

  it("要確認のエラー・警告の件数は、設計の分析と同じ数え方 (読めなかったファイルはエラー・同じ印の指摘も 1 件ずつ。#1785)", async () => {
    const dup = { severity: "warning", section: "テーブル 顧客", message: "主キーがありません", key: "i-0000000000000001", ref: { kind: "table", id: "customers" } };
    h.issues = [dup, { ...dup }, { severity: "error", section: "画面 x", message: "壊れています", key: "i-0000000000000002" }];
    h.skipped = ["tables/broken.json"];
    const { issueCounts, skippedIssues } = await vi.importActual<typeof import("@harmony/shared")>("@harmony/shared");
    const c = issueCounts([...skippedIssues(h.skipped), ...h.issues] as never);
    render(<MemoryRouter><TodayPanel /></MemoryRouter>);
    expect(await screen.findByTestId("today-panel")).toBeTruthy();
    const text = screen.getByTestId("today-breakdown").textContent ?? "";
    expect(text).toContain(`要確認 (エラー) ${c.error} 件`);
    expect(text).toContain(`要確認 (警告) ${c.warning} 件`);
    expect(c).toMatchObject({ error: 2, warning: 2 });
  });
});
