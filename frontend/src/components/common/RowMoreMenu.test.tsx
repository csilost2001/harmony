/**
 * 行の「…」(#1763): 中は文字つきで、キーボードだけで開いて選べる。
 */
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { RowMoreMenu } from "./RowMoreMenu";

describe("行の「…」", () => {
  const setup = () => {
    const detail = vi.fn(), reset = vi.fn();
    render(<RowMoreMenu rowLabel="行1" items={[
      { key: "detail", label: "詳細の欄を開く", onClick: detail },
      { key: "sep", separator: true },
      { key: "reset-id", label: "ID をリセット (自動採番の形に戻す)", onClick: reset },
    ]} />);
    return { detail, reset, btn: screen.getByTestId("item-row-more") };
  };

  it("ボタンは「行1のその他の操作」と読まれ、開くと中の項目は文字つき", () => {
    const { btn } = setup();
    expect(btn.getAttribute("aria-label")).toBe("行1のその他の操作");
    expect(btn.getAttribute("aria-haspopup")).toBe("menu");
    fireEvent.click(btn);
    expect(screen.getAllByRole("menuitem").map((b) => b.textContent)).toEqual(["詳細の欄を開く", "ID をリセット (自動採番の形に戻す)"]);
  });

  it("キーボードだけで: ↓ で開いて最初の項目へ、↓ で次へ (区切りは飛ばす)、Enter で選ぶ。閉じるとボタンへ戻る", () => {
    const { btn, reset, detail } = setup();
    btn.focus();
    fireEvent.keyDown(btn, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toBe("詳細の欄を開く");
    fireEvent.keyDown(window, { key: "ArrowDown" });
    expect(document.activeElement?.textContent).toContain("ID をリセット");
    fireEvent.keyDown(window, { key: "Enter" });
    expect(reset).toHaveBeenCalledTimes(1);
    expect(detail).not.toHaveBeenCalled();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(btn);
  });

  it("Esc で、選ばずに閉じる", () => {
    const { btn, detail } = setup();
    btn.focus();
    fireEvent.keyDown(btn, { key: "ArrowDown" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(detail).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(btn);
  });
});
