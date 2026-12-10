import { describe, it, expect, vi } from "vitest";
import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { KeyValueRows } from "./KeyValueRows";

function Host({ initial, spy }: { initial?: Record<string, string>; spy: (v: Record<string, string> | undefined) => void }) {
  const [v, setV] = useState(initial);
  return (
    <>
      <KeyValueRows value={v} testId="kv" keyLabel="名前" valueLabel="値" onChange={(n) => { spy(n); setV(n); }} />
      <button type="button" onClick={() => setV({ reset: "1" })}>外から変える</button>
    </>
  );
}

describe("KeyValueRows (#1673)", () => {
  it("入力中は反映せず、欄を離れたときに反映する。名前の空の行は下書きとして残る", () => {
    const spy = vi.fn();
    render(<Host spy={spy} />);
    fireEvent.click(screen.getByTestId("kv-add"));
    fireEvent.change(screen.getByTestId("kv-key-0"), { target: { value: "id" } });
    expect(spy).not.toHaveBeenCalled();
    fireEvent.change(screen.getByTestId("kv-value-0"), { target: { value: "@s.id" } });
    fireEvent.blur(screen.getByTestId("kv-value-0"));
    expect(spy).toHaveBeenLastCalledWith({ id: "@s.id" });
    // 名前の空の行を足して欄を離れても、その行は消えない (値は反映しない)
    fireEvent.click(screen.getByTestId("kv-add"));
    fireEvent.change(screen.getByTestId("kv-value-1"), { target: { value: "x" } });
    fireEvent.blur(screen.getByTestId("kv-value-1"));
    expect(screen.getByTestId("kv-value-1")).toHaveProperty("value", "x");
  });

  it("名前が重なるあいだは反映せずに知らせ、前の行も黙って消えない", () => {
    const spy = vi.fn();
    render(<Host initial={{ a: "1" }} spy={spy} />);
    fireEvent.click(screen.getByTestId("kv-add"));
    fireEvent.change(screen.getByTestId("kv-key-1"), { target: { value: "a" } });
    fireEvent.blur(screen.getByTestId("kv-key-1"));
    expect(spy).not.toHaveBeenCalled();
    expect(screen.getByTestId("kv-dup").textContent).toContain("a");
    expect(screen.getByTestId("kv-key-0")).toHaveProperty("value", "a");
    expect(screen.getByTestId("kv-key-1")).toHaveProperty("value", "a");
  });

  it("外から値が変わったら (取り消しなど)、行を作り直す。全部消すと undefined", () => {
    const spy = vi.fn();
    render(<Host initial={{ a: "1" }} spy={spy} />);
    fireEvent.click(screen.getByText("外から変える"));
    expect(screen.getByTestId("kv-key-0")).toHaveProperty("value", "reset");
    fireEvent.click(screen.getByTestId("kv-remove-0"));
    expect(spy).toHaveBeenLastCalledWith(undefined);
  });
});
