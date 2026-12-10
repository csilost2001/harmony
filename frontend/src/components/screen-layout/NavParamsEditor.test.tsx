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
    expect(onChange).toHaveBeenLastCalledWith({ id: "@row.id", tab: "" }, false);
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
});
