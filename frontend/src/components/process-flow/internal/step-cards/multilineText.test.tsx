// 長い文を行の配列でも書ける (#1686): 画面の欄で、配列は改行でつないで見せ、保存するときは書かれた形を保つ。
// (往復の純粋な部分は shared/src/multilineText.test.ts。ここは、画面の欄がそれを通して読み・書くことの確かめ)

import { describe, expect, it, vi } from "vitest";
import { render, fireEvent } from "@testing-library/react";
import { useState } from "react";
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

// ── 差し戻し (#1686): 改行を含む文字列の式・空にしたあとの形 ──
function Stateful({ kind, init, tablesProp }: { kind: "compute" | "dbAccess"; init: unknown; tablesProp?: typeof tables }) {
  const [step, setStep] = useState(() => base(kind === "compute" ? { kind, expression: init } : { kind, tableId: "orders", operation: "SELECT", sql: init }));
  const patch = (p: Record<string, unknown>) => setStep((s: never) => ({ ...(s as object), ...p }) as never);
  return (
    <>
      {kind === "compute"
        ? <ComputeStepCardBody step={step} allSteps={[]} onChange={patch} />
        : <DbAccessStepCardBody step={step} allSteps={[]} tables={tablesProp ?? tables} onChange={patch} />}
      <pre data-testid="dump">{JSON.stringify(step)}</pre>
    </>
  );
}
const dumped = (c: HTMLElement) => JSON.parse(c.querySelector('[data-testid="dump"]')!.textContent ?? "{}") as Record<string, unknown>;
const exprArea = (c: HTMLElement) => c.querySelector('[data-field-path="expression"] textarea') as HTMLTextAreaElement | null;
const exprInput = (c: HTMLElement) => c.querySelector('[data-field-path="expression"] input') as HTMLInputElement | null;

describe("compute の式の欄: 改行を含む文字列・空にしたあとの形 (#1686 の差し戻し)", () => {
  it("改行を含む「文字列」の式も、複数行の欄で見せ、改行を失わない", () => {
    const { container } = render(<Stateful kind="compute" init={"@a +\n@b"} />);
    expect(exprInput(container)).toBeNull();
    expect(exprArea(container)!.value).toBe("@a +\n@b");
    fireEvent.change(exprArea(container)!, { target: { value: "@a +\n@b +\n@c" } });
    expect(dumped(container).expression).toBe("@a +\n@b +\n@c"); // 文字列のまま
  });

  it("配列の式を一度空にしても、複数行の欄のまま・打ち直すと配列で保存する", () => {
    const { container } = render(<Stateful kind="compute" init={["@a +", "@b"]} />);
    fireEvent.change(exprArea(container)!, { target: { value: "" } });
    expect(exprInput(container)).toBeNull();
    expect(exprArea(container)).not.toBeNull();
    fireEvent.change(exprArea(container)!, { target: { value: "@c" } });
    expect(dumped(container).expression).toEqual(["@c"]);
  });

  it("文字列の式は、空にしても 1 行の欄のまま・文字列で保存する", () => {
    const { container } = render(<Stateful kind="compute" init="@a" />);
    fireEvent.change(exprInput(container)!, { target: { value: "" } });
    expect(exprInput(container)).not.toBeNull();
    fireEvent.change(exprInput(container)!, { target: { value: "@c" } });
    expect(dumped(container).expression).toBe("@c");
  });
});

describe("dbAccess の SQL の欄: 空にしたあとの形 (#1686 の差し戻し)", () => {
  const sqlArea = (c: HTMLElement) => c.querySelector('[data-field-path="sql"] textarea') as HTMLTextAreaElement;

  it("配列の sql を一度空にして打ち直しても、配列で保存する", () => {
    const { container } = render(<Stateful kind="dbAccess" init={["SELECT *", "  FROM orders"]} />);
    fireEvent.change(sqlArea(container), { target: { value: "" } });
    expect(dumped(container).sql).toBeUndefined();
    fireEvent.change(sqlArea(container), { target: { value: "SELECT 1\n FROM t" } });
    expect(dumped(container).sql).toEqual(["SELECT 1", " FROM t"]);
  });

  it("文字列の sql は、空にして打ち直しても文字列のまま", () => {
    const { container } = render(<Stateful kind="dbAccess" init="SELECT 1" />);
    fireEvent.change(sqlArea(container), { target: { value: "" } });
    fireEvent.change(sqlArea(container), { target: { value: "SELECT 2\nFROM t" } });
    expect(dumped(container).sql).toBe("SELECT 2\nFROM t");
  });

  it("別の工程に切り替わったら、覚えた形は引き継がない", () => {
    const arr = base({ id: "s-a", kind: "dbAccess", tableId: "orders", operation: "SELECT", sql: ["SELECT 1"] });
    const str = base({ id: "s-b", kind: "dbAccess", tableId: "orders", operation: "SELECT" });
    const onChange = vi.fn();
    const { container, rerender } = render(<DbAccessStepCardBody step={arr} allSteps={[]} tables={tables} onChange={onChange} />);
    rerender(<DbAccessStepCardBody step={str} allSteps={[]} tables={tables} onChange={onChange} />);
    fireEvent.change(sqlArea(container), { target: { value: "SELECT 9" } });
    expect(onChange).toHaveBeenLastCalledWith({ sql: "SELECT 9" });
  });
});

describe("compute の式の欄: 1 行の欄に複数行を貼り付ける (#1686 の再レビューの Nit 3)", () => {
  const paste = (el: HTMLElement, text: string) =>
    fireEvent.paste(el, { clipboardData: { getData: () => text } });
  it("改行を含む文字を貼ると、改行を保った文字列で入れ、複数行の欄に切り替わる", () => {
    function Host() {
      const [step, setStep] = useState(base({ kind: "compute", expression: "@a + " }));
      return <ComputeStepCardBody step={step} allSteps={[]} onChange={(p) => setStep({ ...(step as object), ...(p as object) } as never)} />;
    }
    const { container } = render(<Host />);
    const input = container.querySelector('[data-field-path="expression"] input') as HTMLInputElement;
    input.setSelectionRange(input.value.length, input.value.length);
    paste(input, "@b\r\n+ @c");
    const area = container.querySelector('[data-field-path="expression"] textarea') as HTMLTextAreaElement;
    expect(area).not.toBeNull();
    expect(area.value).toBe("@a + @b\n+ @c");
  });
  it("改行の無い文字の貼り付けには手を出さない", () => {
    const onChange = vi.fn();
    const { container } = render(<ComputeStepCardBody step={base({ kind: "compute", expression: "@a" })} allSteps={[]} onChange={onChange} />);
    const input = container.querySelector('[data-field-path="expression"] input') as HTMLInputElement;
    paste(input, " + @b");
    expect(onChange).not.toHaveBeenCalled();
  });
});
