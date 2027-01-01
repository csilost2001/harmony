/**
 * 紙面の、見た目の決めごと (#1859) と部品の意味の欄: 決めごとの色が紙面の変数になる・暗い配色・空のとき・読み込み中・長い文・大事さ。
 * 課題の最初の試しの結果から: 決めごとも欄も無い画面は、紙面に何も足さない (今までの見た目)。
 */
import { describe, it, expect, vi } from "vitest";
import { render } from "@testing-library/react";
import type { LayoutNode } from "@harmony/shared";
import type { ScreenItem } from "../../types/v3/screen-item";
import { LayoutCanvas, type LayoutCanvasProps } from "./LayoutCanvas";

const items = [
  { id: "rows", label: "取引一覧", direction: "out", type: { kind: "array", itemType: "json" }, presentation: { kind: "table", columns: [{ id: "memo", label: "メモ", type: "string" }] } },
  { id: "total", label: "合計", direction: "out", type: "integer" },
] as unknown as ScreenItem[];
const tokens = { kind: "design-tokens", name: "AppStyle", colors: { primary: { light: "#111111", dark: "#eeeeee" }, background: { light: "#fafafa", dark: "#101010" } }, pressed: { effect: "scale" } };

const setup = (nodes: LayoutNode[], extra: Partial<LayoutCanvasProps> = {}) => render(
  <LayoutCanvas
    nodes={nodes} items={items} width={390} density="standard"
    selectedId={null} editable={false} showNotes={false}
    screenNameById={new Map([["create", "取引入力"]])} issuesByNode={new Map()} components={[]}
    onSelect={vi.fn()} onDrop={vi.fn()} viewDefinitions={[]} designTokens={null}
    {...extra}
  />,
);
const paper = (c: HTMLElement) => c.querySelector<HTMLElement>('[data-testid="layout-paper"]')!;

describe("紙面: 見た目の決めごと (#1859)", () => {
  it("決めごとが無い画面は、紙面の変数も印も足さない (今までの見た目)", () => {
    const { container } = setup([{ id: "t", type: "table", itemRef: "rows" }]);
    const p = paper(container);
    expect(p.getAttribute("style")).not.toContain("--pv-");
    expect(p.hasAttribute("data-pressed")).toBe(false);
    expect(p.hasAttribute("data-color-scheme")).toBe(false);
  });
  it("決めごとの色が紙面の変数になり、暗い配色を選ぶと暗い色になる", () => {
    const light = setup([{ id: "t", type: "table", itemRef: "rows" }], { designTokens: tokens });
    expect(paper(light.container).style.getPropertyValue("--pv-accent")).toBe("#111111");
    expect(paper(light.container).getAttribute("data-pressed")).toBe("scale");
    light.unmount();
    const dark = setup([{ id: "t", type: "table", itemRef: "rows" }], { designTokens: tokens, colorScheme: "dark" });
    expect(paper(dark.container).style.getPropertyValue("--pv-accent")).toBe("#eeeeee");
    expect(paper(dark.container).getAttribute("data-color-scheme")).toBe("dark");
  });
});

describe("紙面: 部品の意味の欄 (#1859)", () => {
  const table = (props: LayoutNode["props"]): LayoutNode[] => [{ id: "t", type: "table", itemRef: "rows", props }];

  it("データなし: 空のときの文と次の操作 (行き先の画面の名前つき)", () => {
    const { container } = setup(table({ emptyText: "まだ取引がありません", emptyAction: { label: "取引を入力する", screenRef: "create" } }), { previewState: "empty" });
    const empty = container.querySelector('[data-testid="pv-empty-state"]')!;
    expect(empty.textContent).toContain("まだ取引がありません");
    expect(empty.textContent).toContain("取引を入力する");
    expect(empty.textContent).toContain("→ 取引入力");
  });
  it("欄を書かない一覧のデータなしは、今までの文のまま", () => {
    const { container } = setup(table(undefined), { previewState: "empty" });
    expect(container.querySelector('[data-testid="pv-empty-state"]')).toBeNull();
    expect(container.querySelector(".pv-table-state")?.textContent).toContain("該当するデータがありません");
  });
  it("読み込み中: 回る印と添える文。欄が無ければ骨組みの行", () => {
    const spin = setup(table({ loading: "spinner", loadingText: "読み込んでいます" }), { previewState: "loading" });
    expect(spin.container.querySelector(".pv-spinner")).toBeTruthy();
    expect(spin.container.textContent).toContain("読み込んでいます");
    spin.unmount();
    const plain = setup(table(undefined), { previewState: "loading" });
    expect(plain.container.querySelector(".pv-spinner")).toBeNull();
    expect(plain.container.querySelectorAll(".pv-skeleton").length).toBeGreaterThan(0);
  });
  it("長い文: 行数で切る (行数は変数)・表示の項目にも効く", () => {
    const { container } = setup([...table({ longText: "clamp", maxLines: 1 }), { id: "total", type: "field", itemRef: "total", props: { maxLines: 3 } }], { sampleMode: "long" });
    const cell = container.querySelector<HTMLElement>(".pv-table tbody td .pv-clamp")!;
    expect(cell.style.getPropertyValue("--pv-clamp")).toBe("1");
    const field = container.querySelector<HTMLElement>(".pv-display.pv-clamp")!;
    expect(field.style.getPropertyValue("--pv-clamp")).toBe("3");
  });
  it("大事さ: 目立たせる・控えめの印。ふつうは印なし", () => {
    const { container } = setup([
      { id: "a", type: "field", itemRef: "total", props: { importance: "high" } },
      { id: "b", type: "text", props: { text: "前月比", importance: "low" } },
      { id: "c", type: "text", props: { text: "ふつう", importance: "normal" } },
    ]);
    expect(container.querySelectorAll(".pv-imp-high")).toHaveLength(1);
    expect(container.querySelectorAll(".pv-imp-low")).toHaveLength(1);
    expect(container.querySelectorAll(".pv-imp-normal")).toHaveLength(0);
  });
});
