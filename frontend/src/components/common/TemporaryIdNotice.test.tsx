import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { TemporaryIdNotice } from "./TemporaryIdNotice";

describe("TemporaryIdNotice (#1763)", () => {
  it("仮の ID なら、仮であることと直し方を出し、「ID を変更…」で ID 変更の窓を開く", () => {
    const onRename = vi.fn();
    render(<TemporaryIdNotice id="screen-001" onRename={onRename} />);
    expect(screen.getByTestId("temporary-id-notice").textContent).toContain("仮の ID");
    fireEvent.click(screen.getByTestId("temporary-id-rename"));
    expect(onRename).toHaveBeenCalledTimes(1);
  });
  it("変更できない理由があれば、ボタンは押せず、理由を title に出す", () => {
    render(<TemporaryIdNotice id="flow-002" onRename={() => {}} renameDisabledReason="編集モードに切り替えてから ID を変更できます" />);
    const btn = screen.getByTestId("temporary-id-rename") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
    expect(btn.title).toContain("編集モード");
  });
  it("テーブルの仮の物理名も知らせる", () => {
    render(<TemporaryIdNotice id="loans" physicalName="table_001" />);
    expect(screen.getByTestId("temporary-id-notice").textContent).toContain("table_001");
    expect(screen.queryByTestId("temporary-id-rename")).toBeNull();
  });
  it("意味のある ID なら出さない", () => {
    const { container } = render(<TemporaryIdNotice id="equipment-loan" physicalName="equipment_loans" onRename={() => {}} />);
    expect(container.textContent).toBe("");
  });
});
