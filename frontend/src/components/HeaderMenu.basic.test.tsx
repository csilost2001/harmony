/**
 * ヘッダーメニューの「基本だけ」(#1766): よく使う 8 項目 + 一番下の「すべて表示」。1 回押せば全部出る。
 * 開いている画面の項目と、設計が 1 件でもある区分の項目は、隠さずに出す。
 */
import { describe, it, expect, afterEach, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

const counts = vi.hoisted(() => ({ value: {} as Record<string, number>, loads: 0 }));
vi.mock("../store/menuDesignCounts", () => ({
  cachedMenuDesignCounts: () => ({}),
  itemsWithDesigns: (c: Record<string, number>) => new Set(Object.entries(c).filter(([, n]) => n > 0).map(([k]) => k)),
  loadMenuDesignCounts: () => { counts.loads++; return Promise.resolve(counts.value); },
}));

import { HeaderMenu } from "./HeaderMenu";
import { BASIC_MENU_ITEM_IDS, MENU_ITEMS } from "./menuItems";
import { __resetShownAllForTest, setFeatureLevel } from "../store/featureLevelStore";

beforeEach(() => { localStorage.clear(); counts.value = {}; counts.loads = 0; __resetShownAllForTest(); });
afterEach(() => { cleanup(); setFeatureLevel("all"); });

function renderAt(route: string) {
  const url = route.startsWith("/workspace/") || route === "/ai-settings" ? route : `/w/ws1${route}`;
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/w/:wsId/*" element={<HeaderMenu />} />
        <Route path="*" element={<HeaderMenu />} />
      </Routes>
    </MemoryRouter>,
  );
}

function openMenuAt(route: string) {
  const url = route.startsWith("/workspace/") || route === "/ai-settings" ? route : `/w/ws1${route}`;
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/w/:wsId/*" element={<HeaderMenu />} />
        <Route path="*" element={<HeaderMenu />} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByTitle("メニュー"));
}

const shownIds = () => Array.from(document.querySelectorAll("[data-testid^='header-menu-item-']")).map((e) => e.getAttribute("data-testid")!.replace("header-menu-item-", ""));

describe("ヘッダーメニュー: 基本だけ (#1766)", () => {
  it("「すべて」(既定) では 14 項目が並び、「すべて表示」は出ない", () => {
    openMenuAt("/");
    expect(shownIds()).toEqual(MENU_ITEMS.map((m) => m.id));
    expect(screen.queryByTestId("header-menu-show-all")).toBeNull();
  });

  it("「基本だけ」では 8 項目と、一番下に「すべて表示」(ほかの数つき)。1 回押せば全部出て、表示の設定は変わらない", async () => {
    setFeatureLevel("basic");
    openMenuAt("/");
    await waitFor(() => expect(shownIds()).toEqual(BASIC_MENU_ITEM_IDS));
    const more = screen.getByTestId("header-menu-show-all");
    expect(more).toHaveTextContent("すべて表示");
    expect(more).toHaveTextContent(`ほかに ${MENU_ITEMS.length - 8} 項目`);
    // 一番下 (最後の項目)
    const all = screen.getAllByRole("menuitem");
    expect(all[all.length - 1]).toBe(more);
    fireEvent.click(more);
    expect(shownIds()).toEqual(MENU_ITEMS.map((m) => m.id));
    expect(screen.queryByTestId("header-menu-show-all")).toBeNull();
    expect(localStorage.getItem("harmony.featureLevel")).toBe("basic");
    // 閉じて開き直しても全部のまま (このタブを開いているあいだ)
    cleanup();
    openMenuAt("/");
    expect(shownIds()).toEqual(MENU_ITEMS.map((m) => m.id));
  });

  it("隠す区分の画面を開いているあいだは (URL・Ctrl+K・リンクから来ても)、その項目も出て選ばれている", async () => {
    setFeatureLevel("basic");
    openMenuAt("/report/edit/r1");
    await waitFor(() => expect(shownIds()).toContain("report-list"));
    expect(document.querySelector(".header-menu-item.active span")?.textContent).toBe("帳票");
    cleanup();
    openMenuAt("/ai-settings");
    expect(shownIds()).toContain("ai-settings");
  });

  it("隠す区分に設計が 1 件でもあれば、その項目を出す (AI や取り込みで増えた設計を見落とさない)", async () => {
    setFeatureLevel("basic");
    counts.value = { "business-flow-list": 2, "report-list": 0, "section-screen-parts": 1, markers: 0 };
    openMenuAt("/");
    await waitFor(() => expect(shownIds()).toContain("business-flow-list"));
    expect(shownIds()).toContain("section-screen-parts");
    expect(shownIds()).not.toContain("report-list");
    expect(screen.getByTestId("header-menu-show-all")).toHaveTextContent(`ほかに ${MENU_ITEMS.length - 10} 項目`);
  });

  it("ワークスペースが決まった時点で件数を前もって読む。開いたときは、はじめから設計のある項目が出ている (あとから差し込まれない)", async () => {
    setFeatureLevel("basic");
    counts.value = { "report-list": 1 };
    renderAt("/");
    await waitFor(() => expect(counts.loads).toBe(1));
    await new Promise((r) => setTimeout(r, 0));
    fireEvent.click(screen.getByTitle("メニュー"));
    expect(shownIds()).toContain("report-list");
  });

  it("「すべて」のときは件数を読まない", async () => {
    renderAt("/");
    fireEvent.click(screen.getByTitle("メニュー"));
    await new Promise((r) => setTimeout(r, 0));
    expect(counts.loads).toBe(0);
  });

  it("ワークスペースに入ると、初めての印を外す (あとで作っても「基本だけ」にしない)", () => {
    localStorage.setItem("harmony.freshBrowser", "1");
    renderAt("/workspace/select");
    expect(localStorage.getItem("harmony.freshBrowser")).toBe("1");
    cleanup();
    renderAt("/");
    expect(localStorage.getItem("harmony.freshBrowser")).toBeNull();
  });
});
