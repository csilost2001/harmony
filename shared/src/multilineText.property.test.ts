/** 性質の試験 (ランダムな入力・種つき。#1557 の 35): 長い文の編集欄との往復。落ちたら、種と入力が出る (propertyTest.ts) */
import { describe, expect, it } from "vitest";
import { forAll, type Gen } from "./propertyTest.js";
import { fromEditorText, fromEditorTextAs, textOf, toEditorText, formOf } from "./multilineText.js";

const hasContent = (s: string): boolean => s.trim() !== "";
const normalizeNewlines = (s: string): string => s.replace(/\r\n|\r|\n/g, "\n");
/** 行の配列 (各行は改行を含まない。空行・空白だけの行・絵文字・長い行も出る) */
const lines = (g: Gen): string[] => Array.from({ length: g.int(1, 8) }, () => g.string(30).replace(/\r\n|\r|\n/g, " "));

describe("fromEditorText / toEditorText の往復 (性質の試験)", () => {
  it("行の配列 → 編集欄の文 → 行の配列で、変わらない (中身のある配列)", () => {
    forAll("配列の往復", { seed: 101 }, lines, (arr) => {
      if (!hasContent(arr.join("\n"))) return true; // 空白だけの配列は、欄を消す (undefined) 決まり
      expect(fromEditorText(arr, toEditorText(arr))).toEqual(arr);
    });
  });
  it("文字列 → 編集欄の文 → 文字列で、変わらない (改行の種類も、空も、長い文も)", () => {
    forAll("文字列の往復", { seed: 102 }, (g) => g.string(80), (s) => {
      expect(toEditorText(s)).toBe(s);
      if (hasContent(s)) expect(fromEditorText(s, toEditorText(s))).toBe(s);
      else expect(fromEditorText(s, toEditorText(s))).toBeUndefined();
    });
  });
  it("編集欄の文 → 行の配列 → 編集欄の文で、改行の種類 (CRLF・CR) だけが LF にそろう。ほかは変わらない", () => {
    forAll("改行の正規化", { seed: 103 }, (g) => g.string(80), (t) => {
      if (!hasContent(t)) return true;
      const arr = fromEditorTextAs("lines", t) as string[];
      expect(Array.isArray(arr) && arr.length > 0).toBe(true);
      expect(arr.every((l) => !/[\r\n]/.test(l))).toBe(true);
      expect(toEditorText(arr)).toBe(normalizeNewlines(t));
      expect(textOf(arr)).toBe(normalizeNewlines(t));
    });
  });
  it("空白だけの文は、どの形でも欄を消す (undefined)。形は、書かれた値から決まる", () => {
    forAll("空白だけ", { seed: 104 }, (g) => Array.from({ length: g.int(0, 6) }, () => g.pick([" ", "\n", "\t", "\r\n", "　"])).join(""), (blank) => {
      expect(fromEditorTextAs("text", blank)).toBeUndefined();
      expect(fromEditorTextAs("lines", blank)).toBeUndefined();
      expect(fromEditorText(["x"], blank)).toBeUndefined();
    });
    forAll("形", { seed: 105 }, lines, (arr) => { expect(formOf(arr)).toBe("lines"); });
    expect(formOf("")).toBeUndefined();
  });
});
