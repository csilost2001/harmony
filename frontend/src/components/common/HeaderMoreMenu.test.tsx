/**
 * 帯の右の「その他」(#1763)。しまったもの (ショートカット一覧・配色・表示の設定・AI の接続・この設計のレビューとあゆみ) が文字つきで中にあり、
 * キーボードだけで開いて選べる。AI の接続が切れたことは、開かなくても分かる。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

let tab: { type: string; resourceId: string } | null = null;
vi.mock("../../hooks/useActiveTab", () => ({ useActiveTab: () => tab }));
let codexKind = "authenticated";
vi.mock("../../codex/useCodexStatus", () => ({ useCodexStatus: () => ({ status: { kind: codexKind } }) }));
const navigate = vi.fn();
vi.mock("react-router-dom", async (orig) => ({ ...(await orig<typeof import("react-router-dom")>()), useNavigate: () => navigate }));
import { HeaderMoreMenu } from "./HeaderMoreMenu";
import { onHeaderPanelRequest, type HeaderPanelName } from "../../utils/headerPanels";
import { getAppThemePref, setAppThemePref } from "../../theme/appTheme";

const mount = (count = 0) => render(<MemoryRouter><HeaderMoreMenu reviewOpenCount={count} /></MemoryRouter>);
const items = () => screen.getAllByRole("menuitem").map((b) => b.textContent ?? "");

beforeEach(() => { tab = null; codexKind = "authenticated"; navigate.mockReset(); });

describe("帯の「その他」", () => {
  it("ボタンは文字つき。中は文字つきで、ショートカット一覧・配色・表示の設定・AI の接続がある (設計のタブでなければ、レビュー・あゆみは無い)", () => {
    mount();
    expect(screen.getByTestId("header-more-open").textContent).toContain("その他");
    fireEvent.click(screen.getByTestId("header-more-open"));
    const got = items();
    expect(got.some((t) => t.includes("キーボードショートカット一覧"))).toBe(true);
    expect(got.some((t) => t.startsWith("配色"))).toBe(true);
    expect(got.some((t) => t.includes("表示の設定"))).toBe(true);
    expect(got.some((t) => t.includes("AI の接続"))).toBe(true);
    expect(got.some((t) => t.includes("レビュー"))).toBe(false);
  });

  it("設計のタブでは、この設計のレビュー (未解決の数つき)・あゆみも中に出る", () => {
    tab = { type: "table", resourceId: "orders" };
    mount(2);
    expect(screen.getByTestId("review-badge").textContent).toBe("2");
    fireEvent.click(screen.getByTestId("header-more-open"));
    expect(items()[0]).toContain("未解決 2 件");
    expect(items()[1]).toContain("あゆみ");
  });

  it("キーボードだけで開いて選べる (↓ で開き、↓ で移って Enter)。選ぶと、そのパネルを開く合図を出す", () => {
    const got: HeaderPanelName[] = [];
    const offs = (["shortcuts", "display"] as const).map((n) => onHeaderPanelRequest(n, () => got.push(n)));
    mount();
    const btn = screen.getByTestId("header-more-open");
    btn.focus();
    fireEvent.keyDown(btn, { key: "ArrowDown" });
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(document.activeElement?.textContent).toContain("キーボードショートカット一覧");
    fireEvent.keyDown(window, { key: "Enter" });
    expect(got).toEqual(["shortcuts"]);
    // 閉じたら、ボタンへフォーカスが戻る
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(btn);
    fireEvent.keyDown(btn, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "Enter" });
    expect(got).toEqual(["shortcuts", "display"]);
    offs.forEach((o) => o());
  });

  it("配色は押すたびに OS の設定 → ライト → ダークの順に切り替わる (これまでの配色の切り替えと同じ)", () => {
    setAppThemePref("system");
    mount();
    fireEvent.click(screen.getByTestId("header-more-open"));
    fireEvent.click(screen.getByTestId("list-context-menu-item-theme"));
    expect(getAppThemePref()).toBe("light");
    fireEvent.click(screen.getByTestId("header-more-open"));
    fireEvent.click(screen.getByTestId("list-context-menu-item-theme"));
    expect(getAppThemePref()).toBe("dark");
    setAppThemePref("system");
  });

  it("AI の接続が切れていれば、開かなくても分かる (ボタンの印と名前)。中の項目から AI 設定へ移れる", () => {
    codexKind = "no-server";
    mount();
    const btn = screen.getByTestId("header-more-open");
    expect(screen.getByTestId("header-more-ai-alert")).toBeTruthy();
    expect(btn.getAttribute("aria-label")).toContain("AI の接続が切れています");
    fireEvent.click(btn);
    fireEvent.click(screen.getByTestId("list-context-menu-item-ai"));
    expect(navigate).toHaveBeenCalledWith("/ai-settings");
  });

  it("つながっているときは印を出さない", () => {
    mount();
    expect(screen.queryByTestId("header-more-ai-alert")).toBeNull();
    expect(screen.getByTestId("header-more-open").getAttribute("aria-label")).toBe("その他");
  });
});
