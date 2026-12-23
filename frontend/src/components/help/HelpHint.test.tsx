/**
 * 入力欄の「?」(#1766): 設計データでの欄の名前は、見出しでなく「?」の説明に出す。
 */
import { describe, it, expect, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { HelpHint } from "./HelpHint";
import { KeyName } from "../common/KeyName";

afterEach(() => cleanup());

describe("欄の「?」", () => {
  it("HelpHint: keyName を渡すと、説明の最後に設計データの名前が出る (見出しには出ない)", () => {
    render(<label>条件実行<HelpHint topic="processFlow.runIf" keyName="runIf" /></label>);
    expect(screen.queryByTestId("help-hint-key-name")).toBeNull();
    fireEvent.click(screen.getByTestId("help-processFlow.runIf"));
    expect(screen.getByTestId("help-hint-key-name")).toHaveTextContent("設計データの名前: runIf");
  });

  it("KeyName: 見出しの文字には出さず、ポインタを合わせると出る。欄を探す仕組みのために名前の文字は残す", () => {
    render(<label data-testid="l">分離レベル<KeyName>isolationLevel</KeyName></label>);
    const key = document.querySelector("[data-key-name]")!;
    expect(key.getAttribute("title")).toBe("設計データの名前: isolationLevel");
    expect(key.getAttribute("aria-hidden")).toBe("true");
    expect(key.querySelector(".visually-hidden")?.textContent).toBe("isolationLevel");
  });
});
