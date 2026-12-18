import { describe, expect, it, vi } from "vitest";
import { render, fireEvent, screen } from "@testing-library/react";
import { useState } from "react";
import { ResponseRedactionPanel } from "./ResponseRedactionPanel";
import type { ResponseRedaction } from "../../types/v3";

function Host({ initial, spy }: { initial?: ResponseRedaction; spy: (v: ResponseRedaction | undefined) => void }) {
  const [v, setV] = useState<ResponseRedaction | undefined>(initial);
  return <ResponseRedactionPanel value={v} onChange={(n) => { setV(n); spy(n); }} />;
}

describe("ResponseRedactionPanel (#1653 応答の伏せ字)", () => {
  it("入れると決まった型の組を既定で入れ、外すと宣言ごと取り除く", () => {
    const spy = vi.fn();
    render(<Host spy={spy} />);
    expect(screen.queryByTestId("response-redaction-patterns")).toBeNull();
    fireEvent.click(screen.getByTestId("response-redaction-on"));
    expect(spy).toHaveBeenLastCalledWith({ preset: "secretLike" });
    fireEvent.click(screen.getByTestId("response-redaction-on"));
    expect(spy).toHaveBeenLastCalledWith(undefined);
  });

  it("決まった型の組 (絞る) を選べる。上の組とはどちらか 1 つ。外すと、型が無ければ宣言ごと取り除く (#1710)", () => {
    const spy = vi.fn();
    render(<Host initial={{ preset: "secretLike" }} spy={spy} />);
    const assign = screen.getByTestId("response-redaction-preset-assign") as HTMLInputElement;
    expect(assign.checked).toBe(false);
    fireEvent.click(assign);
    expect(spy).toHaveBeenLastCalledWith({ preset: "secretAssign" });
    expect((screen.getByTestId("response-redaction-preset") as HTMLInputElement).checked).toBe(false);
    fireEvent.click(screen.getByTestId("response-redaction-preset"));
    expect(spy).toHaveBeenLastCalledWith({ preset: "secretLike" });
    fireEvent.click(screen.getByTestId("response-redaction-preset-assign"));
    fireEvent.click(screen.getByTestId("response-redaction-preset-assign"));
    expect(spy).toHaveBeenLastCalledWith(undefined);
  });

  it("自分の型は 1 行に 1 つ。改行を打っている途中でも消えない。範囲・置き換え・見る欄を書ける", () => {
    const spy = vi.fn();
    render(<Host initial={{ preset: "secretLike" }} spy={spy} />);
    const ta = screen.getByTestId("response-redaction-patterns") as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "ata_\n" } });
    expect(ta.value).toBe("ata_\n");
    fireEvent.change(ta, { target: { value: "ata_\natd_" } });
    expect(spy).toHaveBeenLastCalledWith({ preset: "secretLike", patterns: ["ata_", "atd_"] });
    fireEvent.change(screen.getByTestId("response-redaction-scope"), { target: { value: "match" } });
    fireEvent.change(screen.getByTestId("response-redaction-replacement"), { target: { value: "***" } });
    const f = screen.getByTestId("response-redaction-fields") as HTMLInputElement;
    fireEvent.change(f, { target: { value: "screen, " } });
    expect(f.value).toBe("screen, ");
    expect(spy).toHaveBeenLastCalledWith({ preset: "secretLike", patterns: ["ata_", "atd_"], scope: "match", replacement: "***", fields: ["screen"] });
    fireEvent.click(screen.getByTestId("response-redaction-case"));
    expect(spy.mock.calls.at(-1)?.[0].ignoreCase).toBe(false);
  });

  it("型も組も無い・読めない型は、その場で知らせる", () => {
    render(<Host initial={{ patterns: ["(a"] }} spy={vi.fn()} />);
    expect(screen.getByTestId("response-redaction-problems").textContent).toContain("正規表現として読めません");
    fireEvent.change(screen.getByTestId("response-redaction-patterns"), { target: { value: "" } });
    expect(screen.getByTestId("response-redaction-problems").textContent).toContain("1 つ以上");
  });

  it("原本が外から変わったら、打つ欄を作り直す", () => {
    const { rerender } = render(<ResponseRedactionPanel value={{ patterns: ["a"] }} onChange={vi.fn()} />);
    rerender(<ResponseRedactionPanel value={{ patterns: ["b", "c"] }} onChange={vi.fn()} />);
    expect((screen.getByTestId("response-redaction-patterns") as HTMLTextAreaElement).value).toBe("b\nc");
  });

  it("型も無いまま決まった組を外すと、宣言ごと外す ({} を残さない)。型があれば組だけ外す", () => {
    const spy = vi.fn();
    const { unmount } = render(<Host initial={{ preset: "secretLike" }} spy={spy} />);
    fireEvent.click(screen.getByTestId("response-redaction-preset"));
    expect(spy).toHaveBeenLastCalledWith(undefined);
    unmount();
    const spy2 = vi.fn();
    render(<Host initial={{ preset: "secretLike", patterns: ["ata_"] }} spy={spy2} />);
    fireEvent.click(screen.getByTestId("response-redaction-preset"));
    expect(spy2).toHaveBeenLastCalledWith({ patterns: ["ata_"] });
  });

  it("型の前後の空白を削らない", () => {
    const spy = vi.fn();
    render(<Host initial={{ preset: "secretLike" }} spy={spy} />);
    fireEvent.change(screen.getByTestId("response-redaction-patterns"), { target: { value: " key \nx" } });
    expect(spy).toHaveBeenLastCalledWith({ preset: "secretLike", patterns: [" key ", "x"] });
  });

  it("preset と scope: match を一緒に書くと、その場で知らせる (M1)", () => {
    render(<Host initial={{ preset: "secretLike", scope: "match", patterns: ["ata_"] }} spy={vi.fn()} />);
    expect(screen.getByTestId("response-redaction-problems").textContent).toContain("自分の型 (patterns) にだけ効きます");
  });
});
