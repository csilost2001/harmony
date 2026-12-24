/**
 * 「詳しい設定」の畳み (#1766): 「すべて」では畳まない。「基本だけ」では畳み、値があれば開いて件数を出す。
 * 要確認の「直す」が中の欄へ飛んだときは、畳みを開く (表示の設定は書き換えない)。
 */
import { describe, it, expect, afterEach } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { AdvancedFold } from "./AdvancedFold";
import { setFeatureLevel, getFeatureLevel } from "../../store/featureLevelStore";
import { markJumpField } from "../../utils/issueJump";

afterEach(() => { cleanup(); setFeatureLevel("all"); });

describe("詳しい設定", () => {
  it("「すべて」では畳まずに中身をそのまま出す (見出しも出さない)", () => {
    setFeatureLevel("all");
    render(<AdvancedFold filled={0}><label>読み直しの間隔</label></AdvancedFold>);
    expect(screen.queryByTestId("advanced-fold")).toBeNull();
    expect(screen.getByText("読み直しの間隔")).toBeVisible();
    expect(screen.queryByText("詳しい設定")).not.toBeVisible();
  });

  it("表示の設定を切り替えても、中の欄を作り直さない (打ちかけの値が消えない)", () => {
    setFeatureLevel("all");
    render(<AdvancedFold filled={0}><input data-testid="draft" /></AdvancedFold>);
    const input = screen.getByTestId("draft") as HTMLInputElement;
    input.value = "打ちかけ";
    act(() => setFeatureLevel("basic"));
    expect(screen.getByTestId("draft")).toBe(input);
    expect((screen.getByTestId("draft") as HTMLInputElement).value).toBe("打ちかけ");
    act(() => setFeatureLevel("all"));
    expect(screen.getByTestId("draft")).toBe(input);
  });

  it("「基本だけ」: 値が無ければ閉じて畳む。値があれば開いて「値あり N 件」", () => {
    setFeatureLevel("basic");
    render(<><AdvancedFold filled={0} testId="a"><label>読み直しの間隔</label></AdvancedFold><AdvancedFold filled={2} testId="b"><label>流し</label></AdvancedFold></>);
    expect((screen.getByTestId("a") as HTMLDetailsElement).open).toBe(false);
    expect(screen.queryByTestId("a-count")).toBeNull();
    expect((screen.getByTestId("b") as HTMLDetailsElement).open).toBe(true);
    expect(screen.getByTestId("b-count")).toHaveTextContent("値あり 2 件");
  });

  it("値を全部消しても、開いた畳みは自動では閉じない (打ち直している欄が隠れない)。閉じるのは利用者の操作だけ", () => {
    setFeatureLevel("basic");
    const { rerender } = render(<AdvancedFold filled={1}><input data-testid="f" /></AdvancedFold>);
    const fold = () => screen.getByTestId("advanced-fold") as HTMLDetailsElement;
    expect(fold().open).toBe(true);
    rerender(<AdvancedFold filled={0}><input data-testid="f" /></AdvancedFold>);
    expect(fold().open).toBe(true);
    rerender(<AdvancedFold filled={1}><input data-testid="f" /></AdvancedFold>);
    expect(fold().open).toBe(true);
    // 利用者が閉じれば閉じる (値が入っていても、選んだとおり)
    act(() => { fold().open = false; fold().dispatchEvent(new Event("toggle")); });
    rerender(<AdvancedFold filled={2}><input data-testid="f" /></AdvancedFold>);
    expect(fold().open).toBe(false);
    expect(screen.getByTestId("advanced-fold-count")).toHaveTextContent("値あり 2 件");
  });

  it("あとから値が入ったら開く (読み込み・取り込み・別の人の保存)", () => {
    setFeatureLevel("basic");
    const { rerender } = render(<AdvancedFold filled={0}><input /></AdvancedFold>);
    expect((screen.getByTestId("advanced-fold") as HTMLDetailsElement).open).toBe(false);
    rerender(<AdvancedFold filled={1}><input /></AdvancedFold>);
    expect((screen.getByTestId("advanced-fold") as HTMLDetailsElement).open).toBe(true);
  });

  it("「直す」で中の欄に飛ぶと、畳みを開く。表示の設定は「基本だけ」のまま", () => {
    setFeatureLevel("basic");
    render(<AdvancedFold filled={0}><label data-testid="f">入力書式<input /></label></AdvancedFold>);
    const fold = screen.getByTestId("advanced-fold") as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    markJumpField(screen.getByTestId("f"));
    expect(fold.open).toBe(true);
    expect(screen.getByTestId("f").classList.contains("issue-jump-mark")).toBe(true);
    expect(getFeatureLevel()).toBe("basic");
  });
});
