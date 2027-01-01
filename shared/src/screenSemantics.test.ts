/**
 * 部品の意味の欄 (#1859): 空のとき・読み込み中・長い文・大事さ。使える種類・点検・長い文の行数・独自部品の差し込み。
 * 課題の最初の試しの結果から: 欄を書かない部品には、点検が何も足さない (前の設計は今までどおり)。
 */
import { describe, expect, it } from "vitest";
import { SEMANTIC_PROP_TYPES, clampLinesOf, semanticPropProblems, validateLayout, type LayoutNode } from "./screenLayout.js";
import { expandComponentNode, validateLayoutWithComponents, type LayoutComponentDef } from "./layoutComponents.js";

const node = (type: LayoutNode["type"], props: LayoutNode["props"] = {}, extra: Partial<LayoutNode> = {}): LayoutNode => ({ id: "n1", type, props, ...extra });

describe("部品の意味の欄", () => {
  it("長い文の行数: clamp は maxLines か 2・maxLines だけは clamp・wrap は切らない", () => {
    expect(clampLinesOf(undefined)).toBeUndefined();
    expect(clampLinesOf({ longText: "clamp" })).toBe(2);
    expect(clampLinesOf({ longText: "clamp", maxLines: 3 })).toBe(3);
    expect(clampLinesOf({ maxLines: 1 })).toBe(1);
    expect(clampLinesOf({ longText: "wrap" })).toBeUndefined();
  });
  it("欄を書かない部品は、点検が何も言わない", () => {
    for (const t of ["table", "field", "heading", "text", "section", "button"] as const) expect(semanticPropProblems(node(t))).toEqual([]);
  });
  it("その種類で使えない欄・wrap と maxLines・文言の無い次の操作を知らせる", () => {
    expect(semanticPropProblems(node("heading", { emptyText: "なし" })).join()).toContain("見出しでは使われません");
    expect(semanticPropProblems(node("text", { longText: "wrap", maxLines: 2 })).length).toBe(1);
    expect(semanticPropProblems(node("table", { emptyAction: { label: "" } })).length).toBe(1);
    expect(semanticPropProblems(node("table", { emptyText: "0 件", emptyAction: { label: "登録する" }, loading: "spinner", longText: "clamp", maxLines: 1, importance: "high" }))).toEqual([]);
  });
  it("使える種類の表: 一覧表は全部の欄を使える。ボタンは使えない", () => {
    for (const s of Object.values(SEMANTIC_PROP_TYPES)) expect(s.has("button")).toBe(false);
    for (const k of ["emptyText", "loading", "longText", "importance"] as const) expect(SEMANTIC_PROP_TYPES[k].has("table")).toBe(true);
  });
  it("validateLayout は warning (screen-semantics) で出す。保存は止めない", () => {
    const issues = validateLayout({ version: 1, nodes: [{ id: "h", type: "heading", props: { text: "見出し", emptyText: "x" } }] }, []);
    const sem = issues.filter((i) => i.code === "screen-semantics");
    expect(sem).toHaveLength(1);
    expect(sem[0].severity).toBe("warning");
  });
  it("次の操作の行き先の画面が無いときは missing-screen", () => {
    const issues = validateLayoutWithComponents({ version: 1, nodes: [{ id: "rows", type: "table", itemRef: "rows", props: { emptyAction: { label: "登録", screenRef: "nowhere" } } }] },
      [{ id: "rows", label: "一覧" }], [], new Set(["home"]));
    expect(issues.some((i) => i.code === "missing-screen" && i.message.includes("nowhere"))).toBe(true);
  });
  it("独自部品の差し込み口は、空のときの文・次の操作・読み込み中の文にも入る", () => {
    const def: LayoutComponentDef = {
      id: "list-card", label: "一覧の札",
      params: [{ id: "empty", label: "空の文", kind: "text" }, { id: "go", label: "行き先", kind: "screen" }, { id: "act", label: "操作", kind: "text", default: "登録する" }],
      nodes: [{ id: "t", type: "text", props: { text: "x", emptyText: "{{empty}}", loadingText: "{{empty}} を読み込み中" } },
        { id: "tb", type: "table", itemRef: "rows", props: { emptyAction: { label: "{{act}}", screenRef: "{{go}}" } } }],
    } as LayoutComponentDef;
    const out = expandComponentNode({ id: "c", type: "component", componentRef: "list-card", args: { empty: "まだありません", go: "create" } }, [def]);
    const [t, tb] = out.nodes as LayoutNode[];
    expect(t.props?.emptyText).toBe("まだありません");
    expect(t.props?.loadingText).toBe("まだありません を読み込み中");
    expect(tb.props?.emptyAction).toEqual({ label: "登録する", screenRef: "create" });
    const noGo = expandComponentNode({ id: "c", type: "component", componentRef: "list-card", args: {} }, [def]);
    expect((noGo.nodes[1] as LayoutNode).props?.emptyAction).toEqual({ label: "登録する" });
  });
});
