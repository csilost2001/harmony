/**
 * 区分のタブ (#1771): まとめた画面の中のページを、マウスとキーボード (← → / Home / End) で切り替える。
 * 切り替えは今の URL へ移るだけ (/w/<wsId>/table/er など)。
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { SectionTabs } from "./SectionTabs";

afterEach(() => { cleanup(); });

function Where() {
  const loc = useLocation();
  return <output data-testid="where">{loc.pathname}</output>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/w/:wsId/*" element={<><SectionTabs /><Where /></>} />
      </Routes>
    </MemoryRouter>,
  );
}
const where = () => screen.getByTestId("where").textContent;
const selected = () => screen.getAllByRole("tab").find((t) => t.getAttribute("aria-selected") === "true")?.textContent;

describe("区分のタブ (#1771)", () => {
  it("データの画面: 5 つのタブが並び、いまのページのタブが選ばれている", () => {
    renderAt("/w/ws1/view/list");
    expect(screen.getByRole("tablist", { name: "データ" })).toBeTruthy();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["テーブル", "ER 図", "DB のビュー", "ビュー定義", "シーケンス"]);
    expect(selected()).toBe("DB のビュー");
    // 選ばれたタブだけが Tab キーで止まる (ほかは矢印で移る)
    expect(screen.getAllByRole("tab").map((t) => t.getAttribute("tabindex"))).toEqual(["-1", "-1", "0", "-1", "-1"]);
  });

  it("DB のビューとビュー定義は、説明で違いが分かる", () => {
    renderAt("/w/ws1/view/list");
    expect(screen.getByTestId("section-tabs-hint").textContent).toContain("DB のビュー: データベースに作るビュー");
    cleanup();
    renderAt("/w/ws1/view-definition/list");
    expect(screen.getByTestId("section-tabs-hint").textContent).toContain("ビュー定義: 一覧の画面の表示");
    expect(screen.getByTestId("section-tabs-hint").textContent).toContain("データベースには作らない");
  });

  it("キーボードで切り替える: → で次、← で前 (端で回る)、Home / End で端。移った先のタブにカーソルが残る", () => {
    renderAt("/w/ws1/table/list");
    const first = screen.getByRole("tab", { name: "テーブル" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(where()).toBe("/w/ws1/table/er");
    expect(selected()).toBe("ER 図");
    expect(document.activeElement?.textContent).toBe("ER 図");
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(where()).toBe("/w/ws1/sequence/list");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    expect(where()).toBe("/w/ws1/table/list");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(where()).toBe("/w/ws1/sequence/list");
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(where()).toBe("/w/ws1/table/list");
    expect(document.activeElement?.textContent).toBe("テーブル");
  });

  it("押すと、そのページの今の URL を開く (プロジェクトの決まり・画面の部品)", () => {
    renderAt("/w/ws1/conventions/catalog");
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["規約", "汎用定義", "拡張", "技術スタック"]);
    fireEvent.click(screen.getByRole("tab", { name: "技術スタック" }));
    expect(where()).toBe("/w/ws1/project/tech-stack");
    fireEvent.click(screen.getByRole("tab", { name: "汎用定義" }));
    expect(where()).toBe("/w/ws1/generic-definition");
    fireEvent.click(screen.getByRole("tab", { name: "拡張" }));
    expect(where()).toBe("/w/ws1/extensions");
    cleanup();
    renderAt("/w/ws1/page-layout/list");
    fireEvent.click(screen.getByRole("tab", { name: "ガジェット" }));
    expect(where()).toBe("/w/ws1/gadget/list");
  });

  it("開いた画面が入力欄にカーソルを取っても、キーボードで移ったときはタブへ戻す", async () => {
    renderAt("/w/ws1/table/list");
    const input = document.createElement("input");
    document.body.appendChild(input);
    const first = screen.getByRole("tab", { name: "テーブル" });
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    input.focus(); // 読み込まれた一覧が、検索の欄にカーソルを置いたつもり
    await act(async () => { await new Promise((r) => setTimeout(r, 200)); });
    expect(document.activeElement?.textContent).toBe("ER 図");
    input.remove();
  });

  it("キーボードで移ったあと、人が次の操作 (Ctrl+K など) を始めたら、カーソルをタブへ戻さない", async () => {
    renderAt("/w/ws1/table/list");
    const first = screen.getAllByRole("tab")[0];
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    // すぐに検索の窓を開いて打ち始める
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    const input = document.createElement("input");
    document.body.appendChild(input);
    input.focus();
    await act(async () => { await new Promise((r) => setTimeout(r, 500)); });
    expect(document.activeElement).toBe(input);
    input.remove();
  });

  it("まとめた画面でない所・編集の画面では出ない", () => {
    for (const p of ["/w/ws1/", "/w/ws1/screen/list", "/w/ws1/table/edit/orders", "/w/ws1/generic-definition/message/E001"]) {
      renderAt(p);
      expect(screen.queryByTestId("section-tabs"), p).toBeNull();
      cleanup();
    }
  });
});
