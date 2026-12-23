import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { FlowViewPicker } from "./FlowViewPicker";

describe("FlowViewPicker (処理フローの「表示: ○○」#1765)", () => {
  it("ボタンに、いまの表示の名前が出る", () => {
    render(<FlowViewPicker value="story" onChange={() => undefined} />);
    expect(screen.getByTestId("pf-view-menu")).toHaveTextContent("表示: 流れ");
  });

  it("開くと 10 の表示が並び、いまのものに印が付く。押すと切り替わって閉じる", () => {
    const onChange = vi.fn();
    render(<FlowViewPicker value="cards" onChange={onChange} />);
    fireEvent.click(screen.getByTestId("pf-view-menu"));
    const items = screen.getAllByRole("menuitemradio");
    expect(items).toHaveLength(10);
    expect(screen.getByTestId("pf-view-cards")).toHaveAttribute("aria-checked", "true");
    for (const k of ["outline", "story", "diagram", "table", "flowchart", "sequence", "decision", "walk", "eval"]) {
      expect(screen.getByTestId(`pf-view-${k}`)).toHaveAttribute("aria-checked", "false");
    }
    fireEvent.click(screen.getByTestId("pf-view-flowchart"));
    expect(onChange).toHaveBeenCalledWith("flowchart");
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("キーボードだけで選べる: ↓ で開き、いまの表示にフォーカス、↓ で次へ、Enter で決める", async () => {
    const onChange = vi.fn();
    render(<FlowViewPicker value="cards" onChange={onChange} />);
    const btn = screen.getByTestId("pf-view-menu");
    btn.focus();
    fireEvent.keyDown(btn, { key: "ArrowDown" });
    await vi.waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("pf-view-cards")));
    fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("pf-view-outline"));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(screen.getByTestId("pf-view-eval"));
    fireEvent.click(document.activeElement!); // Enter はボタンの click になる
    expect(onChange).toHaveBeenCalledWith("eval");
  });

  it("Esc で閉じ、開いたボタンへフォーカスが戻る", async () => {
    render(<FlowViewPicker value="cards" onChange={() => undefined} />);
    const btn = screen.getByTestId("pf-view-menu");
    fireEvent.click(btn);
    expect(screen.getByRole("menu")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    await vi.waitFor(() => expect(document.activeElement).toBe(btn));
  });
});
