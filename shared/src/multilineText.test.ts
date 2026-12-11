/**
 * 長い文を行の配列でも書ける (MultilineText。#1686): 配列は "\n" でつないだ 1 つの文字列と同じ。
 */
import { describe, expect, it } from "vitest";
import { formOf, fromEditorText, fromEditorTextAs, isMultilineText, mapMultilineText, textOf, textOrEmpty, toEditorText } from "./multilineText.js";

describe("textOf", () => {
  it("文字列はそのまま返す", () => { expect(textOf("SELECT 1")).toBe("SELECT 1"); });
  it("配列は \\n でつなぐ", () => { expect(textOf(["SELECT *", "  FROM orders", " WHERE id = @id"])).toBe("SELECT *\n  FROM orders\n WHERE id = @id"); });
  it("1 要素の配列は、その 1 行", () => { expect(textOf(["a"])).toBe("a"); });
  it("空文字列は空文字列のまま (未設定と区別する)", () => { expect(textOf("")).toBe(""); });
  it("未設定・文字列でないもの・文字列でない要素を含む配列は undefined", () => {
    expect(textOf(undefined)).toBeUndefined();
    expect(textOf(null)).toBeUndefined();
    expect(textOf(1)).toBeUndefined();
    expect(textOf({})).toBeUndefined();
    expect(textOf([])).toBeUndefined();
    expect(textOf(["a", 1])).toBeUndefined();
  });
});

describe("textOrEmpty / isMultilineText", () => {
  it("textOrEmpty は、読めなければ空文字列", () => {
    expect(textOrEmpty(["a", "b"])).toBe("a\nb");
    expect(textOrEmpty(undefined)).toBe("");
    expect(textOrEmpty(3)).toBe("");
  });
  it("isMultilineText: 文字列か、1 行以上の文字列の配列", () => {
    expect(isMultilineText("x")).toBe(true);
    expect(isMultilineText(["x"])).toBe(true);
    expect(isMultilineText([])).toBe(false);
    expect(isMultilineText(["x", 2])).toBe(false);
    expect(isMultilineText(undefined)).toBe(false);
  });
});

describe("mapMultilineText (書かれた形を保って変換する)", () => {
  it("文字列は文字列のまま・配列は行ごとに変換して配列のまま", () => {
    const up = (s: string) => s.toUpperCase();
    expect(mapMultilineText("a b", up)).toBe("A B");
    expect(mapMultilineText(["a", "b"], up)).toEqual(["A", "B"]);
    expect(mapMultilineText(undefined, up)).toBeUndefined();
  });
});

describe("画面の編集欄の往復 (toEditorText / fromEditorText)", () => {
  it("配列は、改行でつないで見せる", () => { expect(toEditorText(["a", "b"])).toBe("a\nb"); expect(toEditorText(undefined)).toBe(""); });
  it("もとが配列なら、行で分けた配列で戻す", () => { expect(fromEditorText(["a", "b"], "a\nb\nc")).toEqual(["a", "b", "c"]); });
  it("もとが文字列 (または未設定) なら、文字列のまま戻す", () => {
    expect(fromEditorText("a", "a\nb")).toBe("a\nb");
    expect(fromEditorText(undefined, "a\nb")).toBe("a\nb");
  });
  it("往復で形が保たれる", () => {
    const arr = ["SELECT *", "  FROM t", ""];
    expect(fromEditorText(arr, toEditorText(arr))).toEqual(arr);
    expect(fromEditorText("x\ny", toEditorText("x\ny"))).toBe("x\ny");
  });
  it("空にしたら undefined (欄を消す)。配列が空になることはない", () => {
    expect(fromEditorText(["a"], "")).toBeUndefined();
    expect(fromEditorText("a", "")).toBeUndefined();
    expect(fromEditorText(["a"], "   \n ")).toBeUndefined();
  });
  it("\\r\\n の改行も行に分ける", () => { expect(fromEditorText(["a"], "a\r\nb")).toEqual(["a", "b"]); });
});

describe("書かれた形を覚えて戻す (formOf / fromEditorTextAs。#1686 の差し戻し)", () => {
  it("formOf: 配列は lines、文字列は text。空・未設定は undefined (形が分からない)", () => {
    expect(formOf(["a"])).toBe("lines");
    expect(formOf("a")).toBe("text");
    expect(formOf("")).toBeUndefined();
    expect(formOf(undefined)).toBeUndefined();
    expect(formOf([])).toBeUndefined();
  });
  it("fromEditorTextAs: 覚えた形で戻す (空のあいだに、もとの値が消えていても)", () => {
    expect(fromEditorTextAs("lines", "a\nb")).toEqual(["a", "b"]);
    expect(fromEditorTextAs("lines", "a")).toEqual(["a"]);
    expect(fromEditorTextAs("text", "a\nb")).toBe("a\nb");
    expect(fromEditorTextAs("lines", "  ")).toBeUndefined();
  });
  it("fromEditorText は、もとの値の形で fromEditorTextAs に渡したのと同じ", () => {
    expect(fromEditorText(["x"], "a\nb")).toEqual(fromEditorTextAs("lines", "a\nb"));
    expect(fromEditorText("x", "a\nb")).toEqual(fromEditorTextAs("text", "a\nb"));
    expect(fromEditorText(undefined, "a")).toBe("a");
  });
});
