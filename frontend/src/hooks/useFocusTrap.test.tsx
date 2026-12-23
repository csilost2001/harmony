import { describe, it, expect } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { useRef, useState } from "react";
import { useFocusTrap } from "./useFocusTrap";

function Dialog() {
  const ref = useRef<HTMLDivElement>(null);
  useFocusTrap(ref);
  return (
    <div ref={ref} role="dialog">
      <button data-testid="a">A</button>
      <button data-testid="b">B</button>
      <button data-testid="c" disabled>C</button>
    </div>
  );
}

describe("useFocusTrap", () => {
  it("開いたら最初の要素へ。Tab は中で循環し、Shift+Tab は逆に回る", () => {
    render(<><button data-testid="outside">外</button><Dialog /></>);
    expect(document.activeElement).toBe(screen.getByTestId("a"));
    screen.getByTestId("b").focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByTestId("a"));
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
    expect(document.activeElement).toBe(screen.getByTestId("b"));
  });

  it("閉じたら、開く前にフォーカスしていた要素へ戻す", () => {
    const { rerender } = render(<button data-testid="opener">開く</button>);
    screen.getByTestId("opener").focus();
    rerender(<><button data-testid="opener">開く</button><Dialog /></>);
    expect(document.activeElement).toBe(screen.getByTestId("a"));
    rerender(<button data-testid="opener">開く</button>);
    expect(document.activeElement).toBe(screen.getByTestId("opener"));
  });

  it("窓の中の欄が autoFocus で先にフォーカスを取っても、閉じたら窓を開いたボタンへ戻す (作成の窓。#1763)", () => {
    function AutoFocusDialog({ onClose }: { onClose: () => void }) {
      const ref = useRef<HTMLDivElement>(null);
      useFocusTrap(ref, true, onClose);
      return (
        <div ref={ref} role="dialog" aria-modal="true">
          <input data-testid="name" autoFocus />
          <button data-testid="cancel" onClick={onClose}>キャンセル</button>
        </div>
      );
    }
    function Page() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button data-testid="other">ほか</button>
          <button data-testid="opener" onClick={() => setOpen(true)}>画面を追加</button>
          {open && <AutoFocusDialog onClose={() => setOpen(false)} />}
        </>
      );
    }
    render(<Page />);
    // キャンセルで閉じる
    screen.getByTestId("opener").focus();
    fireEvent.click(screen.getByTestId("opener"));
    expect(document.activeElement).toBe(screen.getByTestId("name"));
    fireEvent.click(screen.getByTestId("cancel"));
    expect(document.activeElement).toBe(screen.getByTestId("opener"));
    // Esc で閉じる
    fireEvent.click(screen.getByTestId("opener"));
    expect(document.activeElement).toBe(screen.getByTestId("name"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("opener"));
  });
});
