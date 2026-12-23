/**
 * 「前回の編集の続き」の窓の「続ける」だけの形 (#1762)。
 * どのページで作ったか分からない下書きは、もう片方のページの編集かもしれないので、ここでは捨てない。理由を書き、「破棄」を出さない。
 */
import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ResumeOrDiscardDialog } from "./ResumeOrDiscardDialog";

describe("ResumeOrDiscardDialog の「続ける」だけの形 (#1762)", () => {
  it("canDiscard=false では「破棄」を出さず、理由を書く。「続ける」と「キャンセル」は使える", () => {
    const h = { onResume: vi.fn(), onDiscard: vi.fn(), onCancel: vi.fn() };
    render(<ResumeOrDiscardDialog {...h} canDiscard={false} />);
    expect(screen.queryByTestId("resume-discard")).toBeNull();
    expect(screen.getByTestId("resume-discard-unavailable").textContent).toContain("ここでは破棄できません");
    fireEvent.click(screen.getByTestId("resume-continue"));
    expect(h.onResume).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("resume-cancel"));
    expect(h.onCancel).toHaveBeenCalledTimes(1);
    expect(h.onDiscard).not.toHaveBeenCalled();
  });
  it("既定 (canDiscard を渡さない) は、これまでどおり「破棄」を出し、理由は出さない", () => {
    render(<ResumeOrDiscardDialog onResume={vi.fn()} onDiscard={vi.fn()} onCancel={vi.fn()} />);
    expect(screen.getByTestId("resume-discard")).toBeTruthy();
    expect(screen.queryByTestId("resume-discard-unavailable")).toBeNull();
  });
});
