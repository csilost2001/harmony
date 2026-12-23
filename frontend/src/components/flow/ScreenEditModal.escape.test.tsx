/**
 * 画面の作成の窓の Esc (#1762)。
 * 窓は role="dialog" になり、ほかの窓と同じく Esc で閉じるようになった。打った文字をうっかり失わないよう、
 * 日本語の変換中の Esc では閉じない (変換だけを取り消す)。
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { ScreenEditModal } from "./ScreenEditModal";

vi.mock("../../mcp/mcpBridge", () => ({
  mcpBridge: { request: vi.fn(async () => null), onEvent: vi.fn(() => () => undefined), onStatusChange: vi.fn(() => () => undefined), getStatus: vi.fn(() => "disconnected") },
}));

function open() {
  const onClose = vi.fn();
  render(<ScreenEditModal open title="画面の追加" isCreate existingScreenIds={[]} onSave={vi.fn()} onClose={onClose} />);
  return onClose;
}

describe("画面の作成の窓の Esc (#1762)", () => {
  it("題を名前にした dialog で、開いたときは画面名の欄にフォーカスがある", () => {
    open();
    const dialog = screen.getByRole("dialog", { name: "画面の追加" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(dialog.querySelector("#screen-name"));
  });

  it("日本語の変換中の Esc では閉じず、打った文字が残る", () => {
    const onClose = open();
    const input = screen.getByLabelText("画面名 *") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "顧客とうろく" } });
    fireEvent.keyDown(input, { key: "Escape", isComposing: true });
    fireEvent.keyDown(input, { key: "Escape", keyCode: 229 }); // Safari の変換中
    expect(onClose).not.toHaveBeenCalled();
    expect(input.value).toBe("顧客とうろく");
  });

  it("変換していないときの Esc は、「キャンセル」と同じに閉じる", () => {
    const onClose = open();
    fireEvent.keyDown(screen.getByLabelText("画面名 *"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
