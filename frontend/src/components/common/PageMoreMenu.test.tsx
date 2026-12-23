import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { PageMoreMenu } from "./PageMoreMenu";

describe("PageMoreMenu (頁の見出しの「… その他」#1765)", () => {
  it("文字つきのボタンで、開くと項目が文字つきで並ぶ。押すと実行して閉じる", () => {
    const run = vi.fn();
    render(<PageMoreMenu items={[{ key: "a", label: "ID を変更", icon: "bi-tag", onClick: run }, { key: "s", separator: true }, { key: "b", label: "Markdown をコピー", onClick: vi.fn() }]} />);
    const btn = screen.getByTestId("page-more-open");
    expect(btn).toHaveTextContent("その他");
    expect(btn).toHaveAttribute("title", expect.stringContaining("ID を変更・Markdown をコピー"));
    fireEvent.click(btn);
    expect(screen.getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["ID を変更", "Markdown をコピー"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "ID を変更" }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("キーボードだけで届く: ↓ で開き、↓ で次へ、Enter で実行", () => {
    const a = vi.fn(); const b = vi.fn();
    render(<PageMoreMenu items={[{ key: "a", label: "一つ目", onClick: a }, { key: "b", label: "二つ目", onClick: b }]} />);
    fireEvent.keyDown(screen.getByTestId("page-more-open"), { key: "ArrowDown" });
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "Enter" });
    expect(b).toHaveBeenCalledTimes(1);
    expect(a).not.toHaveBeenCalled();
  });

  it("押せない項目は、理由を添えて押せない。元の名前 (testId) を残せる", () => {
    const run = vi.fn();
    render(<PageMoreMenu items={[{ key: "r", testId: "rename-entity-open-btn-table", label: "ID を変更", disabled: true, disabledReason: "編集モードに切り替えてから", onClick: run }]} />);
    fireEvent.click(screen.getByTestId("page-more-open"));
    const item = screen.getByTestId("rename-entity-open-btn-table");
    expect(item).toBeDisabled();
    expect(item).toHaveAttribute("title", "編集モードに切り替えてから");
  });

  it("項目が無ければ、ボタンを出さない", () => {
    render(<PageMoreMenu items={[]} />);
    expect(screen.queryByTestId("page-more-open")).toBeNull();
  });
});
