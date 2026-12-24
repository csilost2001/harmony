/** 同じ種類の中での選び直しは、結びのほかの欄と ref のほかの欄を残す (#1768) */
import { describe, expect, it } from "vitest";
import type { ScreenItemBinding } from "../types/v3";
import { withBindingRef } from "./bindingRef";

const b = { kind: "tableColumn", ref: { tableId: "t1", columnId: "c1", xRef: "keep" }, formatHint: "YYYY/MM/DD", sourceNote: "基幹から", xNote: 1 } as unknown as ScreenItemBinding;

describe("withBindingRef", () => {
  it("テーブル・列を選び直しても、書式の手がかり・出所のメモ・知らない欄は残る", () => {
    expect(withBindingRef(b, "tableColumn", { tableId: "t2", columnId: "" })).toEqual({ kind: "tableColumn", ref: { tableId: "t2", columnId: "", xRef: "keep" }, formatHint: "YYYY/MM/DD", sourceNote: "基幹から", xNote: 1 });
    expect(withBindingRef(b, "tableColumn", { columnId: "c9" })).toMatchObject({ ref: { tableId: "t1", columnId: "c9", xRef: "keep" }, formatHint: "YYYY/MM/DD" });
  });
  it("種類が違う・結びが無いときは、新しく作る", () => {
    expect(withBindingRef(b, "viewColumn", { viewId: "v", columnPhysicalName: "" })).toEqual({ kind: "viewColumn", ref: { viewId: "v", columnPhysicalName: "" } });
    expect(withBindingRef(undefined, "tableColumn", { tableId: "t", columnId: "c" })).toEqual({ kind: "tableColumn", ref: { tableId: "t", columnId: "c" } });
  });
  it("元の結びを書き換えない", () => {
    withBindingRef(b, "tableColumn", { tableId: "t3" });
    expect((b.ref as { tableId: string }).tableId).toBe("t1");
  });
});
