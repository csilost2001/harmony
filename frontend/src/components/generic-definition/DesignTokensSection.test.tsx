/**
 * 見た目の決めごと (汎用定義 design-tokens。#1859) の入力欄: 色の役割・独自の役割・段・空にすると欄ごと消える。
 */
import { afterEach, describe, expect, it } from "vitest";
import { useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { GenericDefinition } from "../../types/v3/generic-definition";
import { DesignTokensSection } from "./DesignTokensSection";
import { DEFAULT_DESIGN_TOKENS } from "@harmony/shared";

function Host({ initial }: { initial: GenericDefinition }) {
  const [def, setDef] = useState(initial);
  return (
    <>
      <DesignTokensSection def={def} updateDef={(fn) => setDef((p) => fn(p))} renderIssues={() => null} />
      <pre data-testid="dump">{JSON.stringify(def)}</pre>
    </>
  );
}
const dump = (): GenericDefinition => JSON.parse(screen.getByTestId("dump").textContent ?? "{}") as GenericDefinition;
const base = (extra: Partial<GenericDefinition> = {}): GenericDefinition => ({ kind: "design-tokens", name: "AppStyle", purpose: "p", responsibilities: ["r"], targets: ["frontend"], ...extra });

describe("見た目の決めごとの入力欄", () => {
  afterEach(() => cleanup());

  it("標準の役割が全部並び、明るい・暗いの見本が出る", () => {
    render(<Host initial={base()} />);
    for (const r of ["background", "surface", "text", "textMuted", "primary", "onPrimary", "danger", "focus"]) expect(screen.getByTestId(`gd-tokens-color-${r}`)).toBeTruthy();
    expect(screen.getByTestId("gd-tokens-preview-light")).toBeTruthy();
    expect(screen.getByTestId("gd-tokens-preview-dark")).toBeTruthy();
  });

  it("色を打つと書き、空にすると欄ごと消える (書いていない決めごとは今までの形)", () => {
    render(<Host initial={base()} />);
    fireEvent.change(screen.getByLabelText("primary の明るい色"), { target: { value: "#123456" } });
    expect(dump().colors).toEqual({ primary: { light: "#123456" } });
    fireEvent.change(screen.getByLabelText("primary の暗い色"), { target: { value: "#abcdef" } });
    expect(dump().colors?.primary).toEqual({ light: "#123456", dark: "#abcdef" });
    fireEvent.change(screen.getByLabelText("primary の明るい色"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("primary の暗い色"), { target: { value: "" } });
    expect(dump().colors).toBeUndefined();
  });

  it("暗い色を先に入れると、明るい色を既定の値で埋める (明るい色の無い形を保存しない)", () => {
    render(<Host initial={base()} />);
    fireEvent.change(screen.getByLabelText("text の暗い色"), { target: { value: "#eeeeee" } });
    expect(dump().colors?.text).toEqual({ light: DEFAULT_DESIGN_TOKENS.colors.text.light, dark: "#eeeeee" });
  });

  it("形の誤った色は書かない (打っている途中の文字は残す)", () => {
    render(<Host initial={base()} />);
    const el = screen.getByLabelText("text の明るい色") as HTMLInputElement;
    fireEvent.change(el, { target: { value: "#12" } });
    expect(dump().colors).toBeUndefined();
    expect(el.value).toBe("#12");
    expect(el.getAttribute("aria-invalid")).toBe("true");
  });

  it("独自の役割を足して消せる", () => {
    render(<Host initial={base()} />);
    fireEvent.change(screen.getByLabelText("足す役割の名前"), { target: { value: "dangerSoft" } });
    fireEvent.click(screen.getByTestId("gd-tokens-add-role"));
    expect(screen.getByTestId("gd-tokens-color-dangerSoft")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("dangerSoft の明るい色"), { target: { value: "#fdecef" } });
    expect(dump().colors?.dangerSoft).toEqual({ light: "#fdecef" });
    fireEvent.click(screen.getByLabelText("役割 dangerSoft を削除"));
    expect(dump().colors).toBeUndefined();
  });

  it("明るさの比が 4.5 未満なら、その行に知らせる", () => {
    render(<Host initial={base({ colors: { text: { light: "#cccccc" } } })} />);
    expect(screen.getByTestId("gd-tokens-color-text").textContent).toContain("4.5 未満");
  });

  it("押したときの反応を選べる", () => {
    render(<Host initial={base()} />);
    fireEvent.change(screen.getByLabelText("押したときの反応"), { target: { value: "scale" } });
    expect(dump().pressed?.effect).toBe("scale");
  });
});
