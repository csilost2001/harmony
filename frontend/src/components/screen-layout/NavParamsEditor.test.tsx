import { describe, it, expect, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { NavParamsEditor } from "./NavParamsEditor";

describe("リンクの引数の欄 (#1650)", () => {
  it("行き先の道の :名前 ごとに欄を出し、空なら知らせる。この画面の経路に同じ名前があれば知らせない", () => {
    const { rerender } = render(<NavParamsEditor idPrefix="t" targetPath="/projects/[projectId]/cards/:cardId" screenPath="/projects/:projectId" params={undefined} editable onChange={() => undefined} />);
    expect(screen.getByTestId("t-param-projectId")).toBeTruthy();
    expect(screen.getByTestId("t-param-cardId")).toBeTruthy();
    const alerts = screen.getAllByRole("alert").map((a) => a.textContent);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain("cardId");
    rerender(<NavParamsEditor idPrefix="t" targetPath="/projects/[projectId]/cards/:cardId" screenPath="/projects/:projectId" params={{ cardId: "@row.id" }} editable onChange={() => undefined} />);
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });

  it("入力中は commit=false、欄を離れると空の値を取り除いて commit=true", () => {
    const onChange = vi.fn();
    render(<NavParamsEditor idPrefix="t" targetPath="/sessions/:id" params={{ id: "1", tab: "" }} editable onChange={onChange} />);
    const input = screen.getByTestId("t-param-id");
    fireEvent.change(input, { target: { value: "@row.id" } });
    expect(onChange).toHaveBeenLastCalledWith({ id: "@row.id" }, false);
    fireEvent.blur(input);
    expect(onChange).toHaveBeenLastCalledWith({ id: "1" }, true);
  });

  it("道に無い名前 (問い合わせ) を足せる。行のリンクでは @row.<名前> を入れる", () => {
    const onChange = vi.fn();
    render(<NavParamsEditor idPrefix="t" targetPath="/log" params={undefined} editable forRow onChange={onChange} />);
    fireEvent.change(screen.getByTestId("t-param-new"), { target: { value: "cardId" } });
    fireEvent.click(screen.getByText("足す"));
    expect(onChange).toHaveBeenLastCalledWith({ cardId: "@row.cardId" }, true);
  });

  it("部品のリンクで問い合わせの名前を足しても、値を入れるまで原本に書かない (空の値はスキーマ違反)", () => {
    const onChange = vi.fn();
    render(<NavParamsEditor idPrefix="t" targetPath="/log" params={undefined} editable onChange={onChange} />);
    fireEvent.change(screen.getByTestId("t-param-new"), { target: { value: "tab" } });
    fireEvent.click(screen.getByText("足す"));
    expect(onChange).not.toHaveBeenCalled();
    const input = screen.getByTestId("t-param-tab");
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "open" } });
    expect(onChange).toHaveBeenLastCalledWith({ tab: "open" }, false);
  });

  it("入力中に値を空にすると、その場で取り除く (保存がいつ来ても空の値を書かない)", () => {
    const onChange = vi.fn();
    render(<NavParamsEditor idPrefix="t" targetPath="/sessions/:id" params={{ id: "1" }} editable onChange={onChange} />);
    fireEvent.change(screen.getByTestId("t-param-id"), { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith(undefined, false);
  });

  it("省ける引数 (:名前?) は、空でも知らせない", () => {
    render(<NavParamsEditor idPrefix="t" targetPath="/post/edit/:postId?" params={undefined} editable onChange={() => undefined} />);
    expect(screen.getByTestId("t-param-postId")).toBeTruthy();
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });

  it("保存済みの問い合わせの値を空にしても、欄は残る (打ち直せる)。× で消せる", () => {
    const onChange = vi.fn();
    const { rerender } = render(<NavParamsEditor idPrefix="t" targetPath="/log" params={{ tab: "open" }} editable onChange={onChange} />);
    fireEvent.change(screen.getByTestId("t-param-tab"), { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith(undefined, false);
    rerender(<NavParamsEditor idPrefix="t" targetPath="/log" params={undefined} editable onChange={onChange} />);
    const input = screen.getByTestId("t-param-tab");
    fireEvent.change(input, { target: { value: "closed" } });
    expect(onChange).toHaveBeenLastCalledWith({ tab: "closed" }, false);
    rerender(<NavParamsEditor idPrefix="t" targetPath="/log" params={undefined} editable onChange={onChange} />);
    fireEvent.click(screen.getByRole("button", { name: "引数 tab を消す" }));
    expect(screen.queryByTestId("t-param-tab")).toBeNull();
  });

  it("引数の欄で @item.<一覧>.selectedRow を補完する (行を選べる一覧だけ)", () => {
    const items = [{ id: "sessions", selectable: true }, { id: "name" }];
    render(<NavParamsEditor idPrefix="t" targetPath="/sessions/:id" params={{ id: "@item.sessions." }} items={items} editable onChange={() => undefined} />);
    const input = screen.getByTestId("t-param-id") as HTMLInputElement;
    fireEvent.focus(input);
    input.setSelectionRange(input.value.length, input.value.length);
    fireEvent.select(input);
    expect(screen.getByRole("option", { name: /一覧で選んだ行/ })).toBeTruthy();
  });
});
