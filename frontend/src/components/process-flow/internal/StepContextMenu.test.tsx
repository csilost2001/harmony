import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { StepContextMenu } from "./StepContextMenu";

const base = {
  x: 0, y: 0, stepId: "s1", subTypePickerOpen: false, onToggleSubTypePicker: vi.fn(),
  onInsertBefore: vi.fn(), onInsertAfter: vi.fn(), onPasteBefore: vi.fn(), onPasteAfter: vi.fn(),
  onCopy: vi.fn(), onCut: vi.fn(), onDuplicate: vi.fn(), onAddSubStep: vi.fn(), onAskAi: vi.fn(), onDelete: vi.fn(),
};

describe("StepContextMenu の、キーの名前 (やめた「Ctrl+C コピー・Ctrl+V 貼付・右クリック 操作」の案内の代わり #1765)", () => {
  it("コピー・カット・貼り付け・削除の横に、キーの名前が出る", () => {
    render(<StepContextMenu {...base} hasClipboard />);
    expect(screen.getByRole("button", { name: /^コピー/ })).toHaveTextContent("Ctrl+C");
    expect(screen.getByRole("button", { name: /^カット/ })).toHaveTextContent("Ctrl+X");
    expect(screen.getByRole("button", { name: /^後に貼り付け/ })).toHaveTextContent("Ctrl+V");
    expect(screen.getByRole("button", { name: /^削除/ })).toHaveTextContent("Delete");
  });

  it("写したものが無いときも、貼り付けは見せたまま押せない (どのキーで何ができるかが分かる)", () => {
    render(<StepContextMenu {...base} hasClipboard={false} />);
    const paste = screen.getByRole("button", { name: /^後に貼り付け/ });
    expect(paste).toBeDisabled();
    expect(paste).toHaveTextContent("Ctrl+V");
    expect(screen.getByRole("button", { name: /^前に貼り付け/ })).toBeDisabled();
  });
});
