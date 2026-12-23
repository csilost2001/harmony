/**
 * AI 設定の画面のアプリのタブの帯 (#1771): どのタブも選ばない形で出し、タブを押すと元のワークスペースのその画面の URL へ移る。
 */
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { AiSettingsWorkspaceRedirect, OutsideWorkspaceTabBar } from "./OutsideWorkspaceTabBar";
import { outsideTabTarget } from "./outsideTabTarget";
import { _resetForTests, getActiveTabId, makeTabId, openTab, setActiveTab } from "../../store/tabStore";

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>;
}

beforeEach(() => {
  // jsdom には無い (タブの帯が、選んだタブを見える所へ寄せるのに使う)
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
  _resetForTests();
  openTab({ id: makeTabId("table-list", "main"), type: "table-list", resourceId: "main", label: "テーブル一覧" });
  openTab({ id: makeTabId("workspace-list", "main"), type: "workspace-list", resourceId: "main", label: "ワークスペース" });
});
afterEach(() => { cleanup(); _resetForTests(); });

describe("AI 設定の画面のアプリのタブの帯 (#1771)", () => {
  it("行き先: ワークスペースの中のタブは /w/<id>/…、ワークスペースの一覧はワークスペースの外", () => {
    expect(outsideTabTarget(makeTabId("table-list", "main"), "ws1")).toBe("/w/ws1/table/list");
    expect(outsideTabTarget(makeTabId("workspace-list", "main"), "ws1")).toBe("/workspace/list");
    // ワークスペースが開いていなければ、ワークスペースの中のタブへは移らない
    expect(outsideTabTarget(makeTabId("table-list", "main"), null)).toBeNull();
    expect(outsideTabTarget("none", "ws1")).toBeNull();
  });

  it("開くと、どのタブも選ばない (AI 設定はタブではない)", () => {
    render(<MemoryRouter initialEntries={["/ai-settings"]}><Routes><Route path="*" element={<><OutsideWorkspaceTabBar /><Where /></>} /></Routes></MemoryRouter>);
    expect(getActiveTabId()).toBe("");
    expect(screen.getByTestId("where").textContent).toBe("/ai-settings");
  });

  it("ワークスペースの一覧のタブを押すと、ワークスペースの一覧へ移る", () => {
    render(<MemoryRouter initialEntries={["/ai-settings"]}><Routes><Route path="*" element={<><OutsideWorkspaceTabBar /><Where /></>} /></Routes></MemoryRouter>);
    act(() => { setActiveTab(makeTabId("workspace-list", "main")); });
    expect(screen.getByTestId("where").textContent).toBe("/workspace/list");
  });

  it("覚えていた /w/<id>/ai-settings から開くと /ai-settings へ移り、タブを押すとそのワークスペースのその画面へ戻る", () => {
    render(
      <MemoryRouter initialEntries={["/w/ws9/ai-settings"]}>
        <Routes>
          <Route path="/w/:wsId/ai-settings" element={<AiSettingsWorkspaceRedirect />} />
          <Route path="*" element={<><OutsideWorkspaceTabBar /><Where /></>} />
        </Routes>
      </MemoryRouter>,
    );
    expect(screen.getByTestId("where").textContent).toBe("/ai-settings");
    act(() => { setActiveTab(makeTabId("table-list", "main")); });
    expect(screen.getByTestId("where").textContent).toBe("/w/ws9/table/list");
  });
});
