/** 「編集を終える」(#1764 の 1・4・5) */
import { describe, it, expect, vi } from "vitest";
vi.mock("./toast", () => ({ showToast: vi.fn() }));
import { endEditingOrConfirm, ENDED_EDITING_MESSAGE } from "./endEditing";
import { showToast } from "./toast";

describe("endEditingOrConfirm", () => {
  it("保存していない変更が無ければ、確認なしに終えて、知らせを出す", async () => {
    const end = vi.fn(); const confirm = vi.fn();
    expect(await endEditingOrConfirm({ hasUnsavedChanges: () => false, end, confirm })).toBe("ended");
    expect(end).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    expect(showToast).toHaveBeenCalledWith(ENDED_EDITING_MESSAGE);
  });
  it("変更があれば (保存の直後に打った変更も)、確認の窓を出す。終えない", async () => {
    const end = vi.fn(); const confirm = vi.fn();
    expect(await endEditingOrConfirm({ hasUnsavedChanges: () => true, end, confirm })).toBe("confirm");
    expect(end).not.toHaveBeenCalled();
    expect(confirm).toHaveBeenCalledTimes(1);
  });
  it("保存の最中は、変更が無くても確認の窓を出す (何が保存済みか、まだ分からない)", async () => {
    const end = vi.fn(); const confirm = vi.fn();
    expect(await endEditingOrConfirm({ hasUnsavedChanges: () => false, isSaving: () => true, end, confirm })).toBe("confirm");
    expect(end).not.toHaveBeenCalled();
  });
});
