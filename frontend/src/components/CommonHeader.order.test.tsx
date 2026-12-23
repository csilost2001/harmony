/**
 * 帯の右の並びが、どの画面でも同じ (#1763)。「検索・お気に入り・通知・利用者・その他」。
 * 以前は、設計のタブに入ると「レビュー」「あゆみ」が増えて並びが変わった。いまは「その他」の中にしまう。
 */
import { describe, it, expect, vi } from "vitest";
import { render, act } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

let tab: { id: string; type: string; resourceId: string; label: string } | null = null;
vi.mock("../hooks/useActiveTab", () => ({ useActiveTab: () => tab }));
vi.mock("../codex/useCodexStatus", () => ({ useCodexStatus: () => ({ status: { kind: "authenticated" } }) }));
vi.mock("../mcp/mcpBridge", () => ({
  mcpBridge: {
    request: vi.fn(async () => null), onBroadcast: () => () => undefined, onStatusChange: () => () => undefined, onEvent: () => () => undefined,
    getStatus: () => "connected", startWithoutEditor: () => undefined, getSessionId: () => "s",
  },
}));
import { CommonHeader } from "./CommonHeader";

/** 帯の右に見えているボタン (名前) の並び */
function rightButtons(container: HTMLElement): string[] {
  const right = container.querySelector(".common-header-right")!;
  return [...right.querySelectorAll<HTMLButtonElement>("button")]
    .filter((b) => !b.closest("[role=dialog]") && !b.closest("[role=menu]"))
    .map((b) => b.getAttribute("aria-label") || b.textContent?.trim() || "");
}

describe("帯の右の並び", () => {
  it("一覧のタブと、設計 (テーブル・画面・処理フロー) のタブで、同じ 5 つが同じ順に並ぶ", async () => {
    const seen: string[][] = [];
    for (const t of [null, { id: "table-list:main", type: "table-list", resourceId: "main", label: "テーブル一覧" }, { id: "table:orders", type: "table", resourceId: "orders", label: "注文" }, { id: "design:cart", type: "design", resourceId: "cart", label: "カート" }, { id: "process-flow:f1", type: "process-flow", resourceId: "f1", label: "処理" }]) {
      tab = t;
      const { container, unmount } = render(<MemoryRouter><CommonHeader /></MemoryRouter>);
      await act(async () => { await Promise.resolve(); });
      seen.push(rightButtons(container));
      unmount();
    }
    expect(seen[0]).toHaveLength(5);
    expect(seen[0][0]).toContain("クイックオープン");
    expect(seen[0][1]).toContain("お気に入り");
    expect(seen[0][4]).toContain("その他");
    for (const s of seen) expect(s).toEqual(seen[0]);
  });
});
