/**
 * 右の詳細の「状態と大事さ」(#1859): その部品の種類で使える欄だけを出し、空にすると欄を消す。
 */
import { afterEach, describe, expect, it } from "vitest";
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { LayoutNode, LayoutNodeProps } from "@harmony/shared";
import { SemanticPropsEditor } from "./SemanticPropsEditor";

function Host({ initial }: { initial: LayoutNode }) {
  const [node, setNode] = useState(initial);
  const setProp = <K extends keyof LayoutNodeProps>(k: K, v: LayoutNodeProps[K] | undefined) => setNode((n) => {
    const props = { ...(n.props ?? {}) } as LayoutNodeProps;
    if (v === undefined || v === "") delete props[k]; else props[k] = v;
    return { ...n, props };
  });
  return (
    <>
      <SemanticPropsEditor node={node} editable setProp={setProp} onCommit={() => {}} screens={[{ id: "create", name: "取引入力" }]} />
      <pre data-testid="dump">{JSON.stringify(node.props ?? {})}</pre>
    </>
  );
}
const props = (): LayoutNodeProps => JSON.parse(screen.getByTestId("dump").textContent ?? "{}") as LayoutNodeProps;

describe("状態と大事さ (#1859)", () => {
  afterEach(() => cleanup());

  it("一覧表: 全部の欄。ボタン: 何も出さない。見出し: 長い文と大事さだけ", () => {
    render(<Host initial={{ id: "t", type: "table", itemRef: "rows" }} />);
    for (const l of ["空のときの文", "空のときの次の操作", "読み込み中", "長い文", "大事さ"]) expect(screen.getByText(l)).toBeTruthy();
    cleanup();
    render(<Host initial={{ id: "b", type: "button", props: { label: "x" } }} />);
    expect(screen.queryByTestId("layout-semantic-props")).toBeNull();
    cleanup();
    render(<Host initial={{ id: "h", type: "heading", props: { text: "x" } }} />);
    expect(screen.queryByText("空のときの文")).toBeNull();
    expect(screen.getByText("長い文")).toBeTruthy();
    expect(screen.getByText("大事さ")).toBeTruthy();
  });

  it("空のときの次の操作: 文言を書いてから行き先を選ぶ。文言を消すと欄ごと消える", () => {
    render(<Host initial={{ id: "t", type: "table", itemRef: "rows" }} />);
    const sel = screen.getByTestId("layout-empty-action-screen") as HTMLSelectElement;
    expect(sel.disabled).toBe(true);
    fireEvent.change(screen.getByPlaceholderText(/取引を入力する/), { target: { value: "取引を入力する" } });
    fireEvent.change(screen.getByTestId("layout-empty-action-screen"), { target: { value: "create" } });
    expect(props().emptyAction).toEqual({ label: "取引を入力する", screenRef: "create" });
    fireEvent.change(screen.getByTestId("layout-empty-action-screen"), { target: { value: "" } });
    fireEvent.change(screen.getByPlaceholderText(/取引を入力する/), { target: { value: "" } });
    expect(props().emptyAction).toBeUndefined();
  });

  it("空のときの次の操作: 行き先を選んだまま文言を消しても、文言の無い形を残さない", () => {
    render(<Host initial={{ id: "t", type: "table", itemRef: "rows" }} />);
    fireEvent.change(screen.getByPlaceholderText(/取引を入力する/), { target: { value: "入力する" } });
    fireEvent.change(screen.getByTestId("layout-empty-action-screen"), { target: { value: "create" } });
    fireEvent.change(screen.getByPlaceholderText(/取引を入力する/), { target: { value: "" } });
    expect(props().emptyAction).toBeUndefined();
  });

  it("長い文: 行数で切るときだけ行数の欄。折り返すに変えると行数を消す", () => {
    render(<Host initial={{ id: "t", type: "text", props: { text: "x" } }} />);
    expect(screen.queryByTestId("layout-max-lines")).toBeNull();
    fireEvent.change(screen.getByLabelText("長い文"), { target: { value: "clamp" } });
    fireEvent.change(screen.getByTestId("layout-max-lines"), { target: { value: "3" } });
    expect(props()).toMatchObject({ longText: "clamp", maxLines: 3 });
    fireEvent.change(screen.getByLabelText("長い文"), { target: { value: "wrap" } });
    expect(props().maxLines).toBeUndefined();
    expect(props().longText).toBe("wrap");
  });

  it("大事さ: 書かないに戻すと欄を消す", () => {
    render(<Host initial={{ id: "t", type: "text", props: { text: "x" } }} />);
    fireEvent.change(screen.getByLabelText("大事さ"), { target: { value: "high" } });
    expect(props().importance).toBe("high");
    fireEvent.change(screen.getByLabelText("大事さ"), { target: { value: "" } });
    expect(props().importance).toBeUndefined();
  });
});
