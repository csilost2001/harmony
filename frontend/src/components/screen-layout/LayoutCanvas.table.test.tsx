/**
 * 紙面の一覧表: 列をビュー定義で決めているときも、列の名前と見本の行を描く (#1854)。
 * 見本の状態 (データなし・長い値) も、この表に効く。
 */
import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import type { LayoutNode, ListViewDefinitionLike } from "@harmony/shared";
import type { ScreenItem } from "../../types/v3/screen-item";
import { LayoutCanvas, type LayoutCanvasProps } from "./LayoutCanvas";

const view: ListViewDefinitionLike = {
  id: "property-list-viewer",
  name: "物件一覧",
  columns: [
    { name: "propertyCode", displayName: "物件コード", type: "string" },
    { name: "name", displayName: "物件名", type: "string" },
    { name: "price10kYen", displayName: "価格 (万円)", type: "integer", align: "right" },
  ],
};
const nodes: LayoutNode[] = [{ id: "t", type: "table", itemRef: "rows" }];
const items = [{ id: "rows", label: "物件一覧", direction: "out", type: { kind: "array", itemType: "json" }, presentation: { kind: "table", viewDefinitionId: "property-list-viewer" } }] as unknown as ScreenItem[];

const setup = (extra: Partial<LayoutCanvasProps> = {}) => render(
  <LayoutCanvas
    nodes={nodes} items={items} width={1440} density="standard"
    selectedId={null} editable={false} showNotes={false}
    screenNameById={new Map()} issuesByNode={new Map()} components={[]}
    onSelect={vi.fn()} onDrop={vi.fn()}
    viewDefinitions={[view]}
    {...extra}
  />,
);

describe("紙面の一覧表 (ビュー定義の列。#1854)", () => {
  it("ビュー定義の列の名前と、見本の行 (3 行) を描く", () => {
    const { container } = setup();
    const ths = [...container.querySelectorAll(".pv-table th")].map((th) => th.textContent);
    expect(ths).toEqual(["物件コード", "物件名", "価格 (万円)"]);
    expect(container.querySelectorAll(".pv-table tbody tr")).toHaveLength(3);
    expect(container.querySelector(".pv-table-empty")).toBeNull();
    expect(container.querySelector("[data-columns-source]")?.getAttribute("data-columns-source")).toBe("viewDefinition");
  });

  it("「データなし」の状態では、列の名前はそのままに、データが無い旨を出す", () => {
    const { container } = setup({ previewState: "empty" });
    expect(container.querySelectorAll(".pv-table th")).toHaveLength(3);
    expect(container.querySelector(".pv-table-state")?.textContent).toContain("該当するデータがありません");
  });

  it("「長い値」のサンプルは、ふつうの値より長い文字を流し込む", () => {
    const cell = (mode: "typical" | "long") => {
      const { container, unmount } = setup({ sampleMode: mode });
      const text = container.querySelector(".pv-table tbody td")?.textContent ?? "";
      unmount();
      return text;
    };
    expect(cell("long").length).toBeGreaterThan(cell("typical").length);
  });

  it("ビュー定義が見つからないときは、今の枠のまま理由の文を出す", () => {
    const { container } = setup({ viewDefinitions: [] });
    const empty = container.querySelector(".pv-table-empty");
    expect(empty?.textContent).toContain("見つかりません");
    expect(empty?.getAttribute("data-reason")).toBe("view-definition-missing");
  });
});
