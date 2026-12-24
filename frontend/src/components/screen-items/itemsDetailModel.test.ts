import { describe, expect, it } from "vitest";
import type { LayoutNode } from "@harmony/shared";
import type { ScreenItem } from "../../types/v3/screen-item";
import { nodeForDetail } from "./itemsDetailModel";

const item = (id: string, extra: Record<string, unknown> = {}) => ({ id, label: id, type: "string", ...extra }) as unknown as ScreenItem;

describe("表で見るの右の詳細で開く部品 (#1768 仕様 2.1・2.4)", () => {
  const nodes: LayoutNode[] = [
    { id: "form", type: "form", children: [{ id: "saveButton", type: "button", itemRef: "saveButton" }] },
    { id: "bar", type: "button-bar", children: [{ id: "saveButton2", type: "button", itemRef: "saveButton" }] },
  ] as LayoutNode[];
  it("置いた項目は、見た目の順で最初の部品。参照する部品の数も返す", () => {
    expect(nodeForDetail(item("saveButton"), nodes)).toMatchObject({ placed: true, count: 2, node: { id: "saveButton" } });
  });
  it("置いていない項目は仮の部品 (一覧の項目は一覧、ほかは入力の項目)", () => {
    expect(nodeForDetail(item("memo"), nodes)).toEqual({ placed: false, count: 0, node: { id: "memo", type: "field", itemRef: "memo" } });
    expect(nodeForDetail(item("rows", { type: { kind: "array", itemType: "json" } }), nodes).node.type).toBe("table");
    expect(nodeForDetail(item("go", { type: "button" }), nodes).node.type).toBe("field");
  });
});
