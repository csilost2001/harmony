/** 表で見るの行の削除で、置いた部品をどうするかを聞くか (#1768 X-12) */
import { describe, expect, it } from "vitest";
import type { LayoutNode } from "@harmony/shared";
import { nodesOrphanedByDelete } from "./itemDeletePlan";

const nodes: LayoutNode[] = [{ id: "form", type: "form", children: [{ id: "codeField", type: "field", itemRef: "code" }, { id: "nameField", type: "field", itemRef: "name" }] }];

describe("nodesOrphanedByDelete", () => {
  it("同じ ID の行が 2 つあり、1 行だけ消す: 残る方の項目が部品を使うので、聞かない", () => {
    expect(nodesOrphanedByDelete([{ id: "code" }, { id: "code" }, { id: "name" }], [1], nodes)).toEqual([]);
  });
  it("同じ ID の 2 行を両方消す: 部品を使う項目が無くなるので、聞く", () => {
    expect(nodesOrphanedByDelete([{ id: "code" }, { id: "code" }, { id: "name" }], [0, 1], nodes)).toEqual(["codeField"]);
  });
  it("部品のある項目 (ID が 1 つだけ) を消す: 聞く。部品の無い項目・ID の空の行は聞かない", () => {
    expect(nodesOrphanedByDelete([{ id: "code" }, { id: "name" }], [1], nodes)).toEqual(["nameField"]);
    expect(nodesOrphanedByDelete([{ id: "code" }, { id: "other" }], [1], nodes)).toEqual([]);
    expect(nodesOrphanedByDelete([{ id: "code" }, { id: "" }], [1], nodes)).toEqual([]);
    expect(nodesOrphanedByDelete([{ id: "code" }], [0], undefined)).toEqual([]);
  });
});
