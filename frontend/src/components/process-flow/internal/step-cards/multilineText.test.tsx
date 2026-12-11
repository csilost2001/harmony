// 長い文を行の配列でも書ける (#1686): 画面の欄で、配列は改行でつないで見せ、保存するときは書かれた形を保つ。
// (往復の純粋な部分は shared/src/multilineText.test.ts。ここは、画面の欄がそれを通して読み・書くことの確かめ)

import { describe, expect, it, vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { ComputeStepCardBody, DbAccessStepCardBody } from "./index";
import { ActionTransactionField } from "../../ActionTransactionField";
import type { ActionDefinition } from "../../../../types/v3";

const base = (o: Record<string, unknown>) => ({ id: "s-1", description: "", ...o }) as never;
const tables = [{ id: "orders", physicalName: "orders", name: "注文" }];
const sqlArea = (c: HTMLElement) => c.querySelector('[data-field-path="sql"] textarea') as HTMLTextAreaElement;

describe("dbAccess の SQL の欄 (#1686)", () => {
  it("配列の sql は、改行でつないで見せる", () => {
    const step = base({ kind: "dbAccess", tableId: "orders", operation: "SELECT", sql: ["SELECT *", "  FROM orders"] });
    const { container } = render(<DbAccessStepCardBody step={step} allSteps={[]} tables={tables} onChange={() => {}} />);
    expect(sqlArea(container).value).toBe("SELECT *\n  FROM orders");
  });

  it("もとが配列なら、直した結果も行の配列で戻す", () => {
    const onChange = vi.fn();
    const step = base({ kind: "dbAccess", tableId: "orders", operation: "SELECT", sql: ["SELECT *", "  FROM orders"] });
    const { container } = render(<DbAccessStepCardBody step={step} allSteps={[]} tables={tables} onChange={onChange} />);
    fireEvent.change(sqlArea(container), { target: { value: "SELECT *\n  FROM orders\n WHERE id = @id" } });
    expect(onChange).toHaveBeenLastCalledWith({ sql: ["SELECT *", "  FROM orders", " WHERE id = @id"] });
  });

  it("もとが文字列なら、文字列のまま戻す (改行があっても配列にしない)", () => {
    const onChange = vi.fn();
    const step = base({ kind: "dbAccess", tableId: "orders", operation: "SELECT", sql: "SELECT 1" });
    const { container } = render(<DbAccessStepCardBody step={step} allSteps={[]} tables={tables} onChange={onChange} />);
    fireEvent.change(sqlArea(container), { target: { value: "SELECT 1\nFROM orders" } });
    expect(onChange).toHaveBeenLastCalledWith({ sql: "SELECT 1\nFROM orders" });
  });

  it("空にしたら欄を消す", () => {
    const onChange = vi.fn();
    const step = base({ kind: "dbAccess", tableId: "orders", operation: "SELECT", sql: ["SELECT 1"] });
    const { container } = render(<DbAccessStepCardBody step={step} allSteps={[]} tables={tables} onChange={onChange} />);
    fireEvent.change(sqlArea(container), { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith({ sql: undefined });
  });
});

describe("compute の式の欄 (#1686)", () => {
  it("配列の式は、複数行の欄で見せ、直しても配列のまま戻す", () => {
    const onChange = vi.fn();
    const step = base({ kind: "compute", expression: ["@a +", "@b"] });
    const { container } = render(<ComputeStepCardBody step={step} allSteps={[]} onChange={onChange} />);
    const ta = container.querySelector('[data-field-path="expression"] textarea') as HTMLTextAreaElement;
    expect(ta.value).toBe("@a +\n@b");
    fireEvent.change(ta, { target: { value: "@a +\n@b +\n@c" } });
    expect(onChange).toHaveBeenLastCalledWith({ expression: ["@a +", "@b +", "@c"] });
  });

  it("文字列の式は、これまでどおり 1 行の欄で、文字列のまま戻す", () => {
    const onChange = vi.fn();
    const step = base({ kind: "compute", expression: "@a + @b" });
    const { container } = render(<ComputeStepCardBody step={step} allSteps={[]} onChange={onChange} />);
    const input = container.querySelector('[data-field-path="expression"] input') as HTMLInputElement;
    expect(input.value).toBe("@a + @b");
    fireEvent.change(input, { target: { value: "@a - @b" } });
    expect(onChange).toHaveBeenLastCalledWith({ expression: "@a - @b" });
  });
});

describe("アクションの「取引の中でだけ呼ばれる」(#1686)", () => {
  const action = (o: Record<string, unknown> = {}) => ({ id: "act-1", name: "a", trigger: "auto", steps: [], ...o }) as unknown as ActionDefinition;

  it("チェックすると transaction: mandatory、外すと undefined", () => {
    const onChange = vi.fn();
    const { getByRole, rerender } = render(<ActionTransactionField action={action()} onChange={onChange} />);
    const box = getByRole("checkbox") as HTMLInputElement;
    expect(box.checked).toBe(false);
    fireEvent.click(box);
    expect(onChange).toHaveBeenLastCalledWith({ transaction: "mandatory" });
    rerender(<ActionTransactionField action={action({ transaction: "mandatory" })} onChange={onChange} />);
    expect((getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(getByRole("checkbox"));
    expect(onChange).toHaveBeenLastCalledWith({ transaction: undefined });
  });
});
