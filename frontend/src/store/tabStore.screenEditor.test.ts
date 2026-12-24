/**
 * 画面の設計は、画面ごとに 1 つのタブ (#1768 仕様 2.7.1。U-3 の「古いタブ・お気に入りの移し」)。
 * 前の版の「項目定義」のタブ (`screen-items`) を覚えているブラウザは、同じ画面の 1 つのタブの「表で見る」で開く。両方を覚えていたら 1 つにまとめる。
 */
import { describe, it, expect, beforeEach } from "vitest";
import { getTabs, getActiveTabId, openTab, setTabView, getClosedTabs, makeTabId, migrateScreenItemsTab, _resetForTests, _reloadFromStorageForTests } from "./tabStore";
import { tabPath } from "../routing/tabPaths";

beforeEach(() => {
  _resetForTests();
  localStorage.clear();
});

describe("前の版の項目定義のタブの移し", () => {
  it("覚えている項目定義のタブは、同じ画面のタブ (表で見る) になる。名前の「(項目定義)」は外す", () => {
    localStorage.setItem("harmony-open-tabs", JSON.stringify([{ id: "screen-items:cart", type: "screen-items", resourceId: "cart", label: "カート (項目定義)", isPinned: true }]));
    localStorage.setItem("harmony-active-tab", "screen-items:cart");
    _reloadFromStorageForTests();
    expect(getTabs()).toEqual([expect.objectContaining({ id: "design:cart", type: "design", resourceId: "cart", label: "カート", view: "items", isPinned: true })]);
    expect(getActiveTabId()).toBe("design:cart");
    expect(tabPath("/w/ws1", getTabs()[0])).toBe("/w/ws1/screen/items/cart");
  });

  it("デザインと項目定義の両方を覚えていたら 1 つにまとめる (先に開いた方の位置。固定はどちらかにあれば残す)", () => {
    localStorage.setItem("harmony-open-tabs", JSON.stringify([
      { id: "design:cart", type: "design", resourceId: "cart", label: "カート" },
      { id: "table:orders", type: "table", resourceId: "orders", label: "注文" },
      { id: "screen-items:cart", type: "screen-items", resourceId: "cart", label: "カート (項目定義)", isPinned: true },
    ]));
    _reloadFromStorageForTests();
    expect(getTabs().map((t) => t.id)).toEqual(["design:cart", "table:orders"]);
    expect(getTabs()[0].isPinned).toBe(true);
    expect(getTabs()[0].view ?? "design").toBe("design");
  });

  it("閉じたタブの記録も移す (開き直すと表で見る)", () => {
    localStorage.setItem("harmony-closed-tabs", JSON.stringify([{ id: "screen-items:cart", type: "screen-items", resourceId: "cart", label: "カート (項目定義)" }]));
    _reloadFromStorageForTests();
    expect(getClosedTabs()).toEqual([expect.objectContaining({ id: "design:cart", type: "design", view: "items" })]);
  });

  it("項目定義のタブを開こうとしても (前の版の呼び出し)、同じ画面の 1 つのタブで開く", () => {
    openTab({ id: makeTabId("design", "cart"), type: "design", resourceId: "cart", label: "カート" });
    openTab({ id: makeTabId("screen-items", "cart"), type: "screen-items", resourceId: "cart", label: "カート (項目定義)" });
    expect(getTabs()).toHaveLength(1);
    expect(getTabs()[0]).toMatchObject({ id: "design:cart", view: "items" });
  });

  it("migrateScreenItemsTab はほかのタブを変えない", () => {
    const t = { id: "design:a", type: "design" as const, resourceId: "a", label: "a" };
    expect(migrateScreenItemsTab(t)).toBe(t);
  });
});

describe("表示の切り替え", () => {
  it("setTabView でタブの表示が変わり、道も替わる (デザイン ⇔ 表で見る)", () => {
    openTab({ id: makeTabId("design", "cart"), type: "design", resourceId: "cart", label: "カート" });
    expect(tabPath("", getTabs()[0])).toBe("/screen/design/cart");
    setTabView("cart", "items");
    expect(tabPath("", getTabs()[0])).toBe("/screen/items/cart");
    setTabView("cart", "design");
    expect(tabPath("", getTabs()[0])).toBe("/screen/design/cart");
  });
  it("表示は覚えておく (読み込み直しても同じ表示で開く)", () => {
    openTab({ id: makeTabId("design", "cart"), type: "design", resourceId: "cart", label: "カート", view: "items" });
    _resetForTests();
    _reloadFromStorageForTests();
    expect(getTabs()[0].view).toBe("items");
  });
});
