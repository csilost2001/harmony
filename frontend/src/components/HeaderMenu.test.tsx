/**
 * ヘッダーメニュー (#1771): 22 のどのページを開いていても、メニューの当たる項目 (まとめた画面ならその項目) が選ばれて見える。
 * まとめた画面の項目は、名前の横に中身 (テーブル・ER 図・…) を出す。
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { HeaderMenu } from "./HeaderMenu";
import { MENU_ITEMS, PAGE_ITEMS } from "./menuItems";

afterEach(() => { cleanup(); });

/** ページ → メニューで選ばれて見える項目の名前 */
const EXPECTED: Record<string, string> = {
  "/screen/flow": "画面フロー", "/screen/list": "画面一覧",
  "/page-layout/list": "画面の部品", "/gadget/list": "画面の部品",
  "/process-flow/list": "処理フロー一覧", "/business-flow/list": "業務フロー", "/report/list": "帳票",
  "/table/list": "データ", "/table/er": "データ", "/view/list": "データ", "/view-definition/list": "データ", "/sequence/list": "データ",
  "/conventions/catalog": "プロジェクトの決まり", "/generic-definition": "プロジェクトの決まり", "/extensions": "プロジェクトの決まり", "/project/tech-stack": "プロジェクトの決まり",
  "/document": "設計書", "/analysis": "設計の分析", "/markers": "マーカー (AI への指示)", "/operations": "連携と運用",
  "/workspace/list": "ワークスペース", "/ai-settings": "AI 設定",
};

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

describe("ヘッダーメニュー: いまの区分が分かる (#1771)", () => {
  it("14 項目が並ぶ", () => {
    openMenuAt("/screen/list");
    expect(screen.getAllByRole("menuitem")).toHaveLength(MENU_ITEMS.length + 1); // + ダッシュボード
  });

  it.each(PAGE_ITEMS.map((p) => [p.route, EXPECTED[p.route]]))("%s を開いていると「%s」が選ばれている", (route, label) => {
    expect(label).toBeTruthy();
    openMenuAt(route);
    const active = document.querySelectorAll(".header-menu-item.active");
    expect(active).toHaveLength(1);
    expect(active[0].querySelector("span")?.textContent).toBe(label);
  });

  it("1 件の編集の画面でも、その区分の項目が選ばれている", () => {
    openMenuAt("/table/edit/orders");
    expect(document.querySelector(".header-menu-item.active span")?.textContent).toBe("データ");
    cleanup();
    openMenuAt("/generic-definition/message/E001");
    expect(document.querySelector(".header-menu-item.active span")?.textContent).toBe("プロジェクトの決まり");
  });

  it("まとめた画面の項目は、名前の横に中身を出す", () => {
    openMenuAt("/");
    expect(screen.getByTestId("header-menu-item-section-data").textContent).toContain("テーブル・ER 図・DB のビュー・ビュー定義・シーケンス");
    expect(screen.getByTestId("header-menu-item-section-project-rules").textContent).toContain("規約・汎用定義・拡張・技術スタック");
    expect(screen.getByTestId("header-menu-item-section-screen-parts").textContent).toContain("ページレイアウト・ガジェット");
  });
});
