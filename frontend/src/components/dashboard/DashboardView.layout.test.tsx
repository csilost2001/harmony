/**
 * ダッシュボードの既定の並びと、空のパネルのたたみ、並べ替えた人の並び (#1763)。
 * react-grid-layout は shim に置き換え、渡したレイアウト (lg) を見る。各パネルは mock で、空かどうかだけ知らせる。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";

let lastProps: { layouts?: Record<string, Array<{ i: string; x: number; y: number; w: number; h: number }>>; onDragStop?: (...a: unknown[]) => void; onLayoutChange?: (c: unknown, all: unknown) => void } = {};
vi.mock("react-grid-layout/legacy", () => ({
  Responsive: (props: typeof lastProps & { children: ReactNode }) => { lastProps = props; return <div data-testid="grid-shim">{props.children}</div>; },
  WidthProvider: <T,>(c: T) => c,
}));

const h = vi.hoisted(() => ({ empties: new Set<string>() }));
const empties = h.empties;
vi.mock("./panels/FunctionCountsPanel", async () => ({ FunctionCountsPanel: (await import("./panelEmpty.testPanel")).makePanel("function-counts", h.empties) }));
vi.mock("./panels/UnsavedDraftsPanel", async () => ({ UnsavedDraftsPanel: (await import("./panelEmpty.testPanel")).makePanel("unsaved-drafts", h.empties) }));
vi.mock("./panels/RecentEditsPanel", async () => ({ RecentEditsPanel: (await import("./panelEmpty.testPanel")).makePanel("recent-edits", h.empties) }));
vi.mock("./panels/ProcessFlowMaturityPanel", async () => ({ ProcessFlowMaturityPanel: (await import("./panelEmpty.testPanel")).makePanel("process-flow-maturity", h.empties) }));
vi.mock("./panels/GettingStartedPanel", async () => ({ GettingStartedPanel: (await import("./panelEmpty.testPanel")).makePanel("getting-started", h.empties) }));
vi.mock("./panels/DesignIssuesPanel", async () => ({ DesignIssuesPanel: (await import("./panelEmpty.testPanel")).makePanel("design-issues", h.empties) }));
vi.mock("./panels/DesignProgressPanel", async () => ({ DesignProgressPanel: (await import("./panelEmpty.testPanel")).makePanel("design-progress", h.empties) }));
vi.mock("./panels/FavoritesPanel", async () => ({ FavoritesPanel: (await import("./panelEmpty.testPanel")).makePanel("favorites", h.empties) }));
vi.mock("./panels/MarkersSummaryPanel", async () => ({ MarkersSummaryPanel: (await import("./panelEmpty.testPanel")).makePanel("markers-summary", h.empties) }));
vi.mock("./panels/TodayPanel", async () => ({ TodayPanel: (await import("./panelEmpty.testPanel")).makePanel("today", h.empties) }));

const { DashboardView } = await import("./DashboardView");
const { PREVIOUS_DEFAULT_ORDER } = await import("./panelRegistry");

const lgOrder = () => [...(lastProps.layouts?.lg ?? [])].sort((a, b) => a.y - b.y || a.x - b.x).map((p) => p.i);
const lgOf = (id: string) => lastProps.layouts!.lg.find((p) => p.i === id)!;

/** 以前の既定の並びを開いただけのときに保存されていたレイアウト (縦に詰めたもの) */
const previousStored = () => ({
  lg: [
    { i: "today", x: 0, y: 0, w: 6, h: 4 }, { i: "getting-started", x: 6, y: 0, w: 6, h: 5 },
    { i: "favorites", x: 0, y: 4, w: 6, h: 4 }, { i: "function-counts", x: 6, y: 5, w: 6, h: 3 },
    { i: "design-issues", x: 0, y: 8, w: 6, h: 4 }, { i: "design-progress", x: 6, y: 8, w: 6, h: 4 },
    { i: "process-flow-maturity", x: 0, y: 12, w: 6, h: 3 }, { i: "markers-summary", x: 6, y: 12, w: 6, h: 4 },
    { i: "unsaved-drafts", x: 0, y: 15, w: 6, h: 4 }, { i: "recent-edits", x: 6, y: 16, w: 6, h: 5 },
  ],
});

beforeEach(() => { localStorage.clear(); empties.clear(); lastProps = {}; });

describe("ダッシュボードの既定の並び", () => {
  it("はじめかた → 要確認 (件数・今日やること) → 最近編集したもの → お気に入り → 集計 の順に、左上から 2 列で並ぶ", () => {
    render(<DashboardView />);
    expect(lgOrder().slice(0, 5)).toEqual(["getting-started", "design-issues", "today", "recent-edits", "favorites"]);
    // 要確認は 1 段目 (いちばん上の行。1366×768 の最初の画面に入る)
    expect(lgOf("design-issues").y).toBe(0);
    expect(lgOf("getting-started").y).toBe(0);
  });

  it("空のパネル (お気に入りなし・下書きなし・マーカーなし) は 1 行にたたまれ、押すと広がる。要確認は空でもたたまない", () => {
    for (const id of ["favorites", "unsaved-drafts", "markers-summary", "design-issues"]) empties.add(id);
    render(<DashboardView />);
    expect(lgOf("favorites").h).toBe(1);
    expect(lgOf("unsaved-drafts").h).toBe(1);
    expect(lgOf("markers-summary").h).toBe(1);
    expect(lgOf("design-issues").h).toBe(4);
    expect(screen.getByTestId("panel-collapsed-favorites").textContent).toContain("お気に入りは、まだありません");
    fireEvent.click(screen.getByTestId("panel-collapsed-favorites"));
    expect(lgOf("favorites").h).toBe(4);
    // たたんだだけ・広げただけでは、並べ替えたことにしない (保存しない)
    expect(localStorage.getItem("dashboard-layout-v1")).toBeNull();
  });

  it("以前の既定の並びのまま保存されていた (開いただけの) 人も、新しい既定の並びになる", () => {
    localStorage.setItem("dashboard-layout-v1", JSON.stringify(previousStored()));
    render(<DashboardView />);
    expect(lgOrder()[0]).toBe("getting-started");
    expect(lgOrder()[1]).toBe("design-issues");
    // 保存してあるレイアウトは消さない
    expect(localStorage.getItem("dashboard-layout-v1")).not.toBeNull();
  });
});

describe("自分で並べ替えた人のダッシュボードは変わらない", () => {
  it("並べ替えた印があれば、保存した並びのまま開く (空のパネルもたたまない)", () => {
    const mine = previousStored();
    localStorage.setItem("dashboard-layout-v1", JSON.stringify(mine));
    localStorage.setItem("dashboard-layout-custom-v1", "1");
    empties.add("favorites");
    render(<DashboardView />);
    expect(lgOrder()).toEqual(PREVIOUS_DEFAULT_ORDER.map((p) => p.id));
    expect(lgOf("favorites").h).toBe(4);
    expect(screen.queryByTestId("panel-collapsed-favorites")).toBeNull();
  });

  it("印が無くても、以前の既定の並びと違う (動かした・大きさを変えた) 保存なら、その並びのまま", () => {
    const mine = previousStored();
    mine.lg[0] = { ...mine.lg[0], h: 6 }; // 今日やることを大きくした
    localStorage.setItem("dashboard-layout-v1", JSON.stringify(mine));
    render(<DashboardView />);
    expect(lgOrder()[0]).toBe("today");
    expect(lgOf("today").h).toBe(6);
  });

  it("既定の並びでドラッグして動かすと、並べ替えた人になり、その並びを覚える", () => {
    render(<DashboardView />);
    const moved = { ...lgOf("favorites"), x: 0, y: 0 };
    const all = { lg: [moved, ...lastProps.layouts!.lg.filter((p) => p.i !== "favorites")] };
    act(() => { lastProps.onLayoutChange?.(all.lg, all); });
    vi.useFakeTimers();
    act(() => { lastProps.onDragStop?.(all.lg, lgOf("favorites"), moved); vi.runAllTimers(); });
    vi.useRealTimers();
    expect(localStorage.getItem("dashboard-layout-custom-v1")).toBe("1");
    expect(JSON.parse(localStorage.getItem("dashboard-layout-v1")!).lg[0].i).toBe("favorites");
  });

  it("見出しを押しただけ (動いていない) なら、並べ替えたことにしない", () => {
    render(<DashboardView />);
    const it0 = lgOf("today");
    act(() => { lastProps.onDragStop?.(lastProps.layouts!.lg, it0, { ...it0 }); });
    expect(localStorage.getItem("dashboard-layout-custom-v1")).toBeNull();
  });
});
