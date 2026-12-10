import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { ScreenStreamEditor } from "./ScreenStreamEditor";
import { normalizeScreenStream, type ScreenStream } from "@harmony/shared";

vi.mock("../../store/processFlowStore", () => ({ loadAllProcessFlows: async () => new Map() }));

describe("画面の流しの編集 (#1635 の 2 段目)", () => {
  it("形の崩れた流し (on が無い・set が文字) でも落ちず、編集できる形にそろえる", () => {
    expect(normalizeScreenStream({ processFlowId: "f", actionId: "a" })).toEqual({ processFlowId: "f", actionId: "a", on: [] });
    expect(normalizeScreenStream({ processFlowId: 1, on: [{ event: "x", set: "a" }, "bad"] })).toEqual({ processFlowId: "", actionId: "", on: [{ event: "x" }] });
    expect(normalizeScreenStream("bad")).toBeUndefined();
    for (const broken of [{ processFlowId: "f", actionId: "a" }, { processFlowId: "f", actionId: "a", on: [{ event: "x", set: "a" }] }]) {
      const { unmount } = render(<ScreenStreamEditor value={broken as unknown as ScreenStream} editable targets={[]} hasRefreshInterval onChange={() => undefined} />);
      expect(screen.getByTestId("screen-stream-editor")).toBeTruthy();
      unmount();
    }
  });
});
