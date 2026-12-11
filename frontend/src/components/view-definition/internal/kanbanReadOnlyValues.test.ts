import { formatReadOnlyValues, parseReadOnlyValues } from "./kanbanReadOnlyValues";

describe("読むだけにする値の入力の文字 (#1684)", () => {
  it("カンマ区切りで、true / false は真偽・数は数・\"…\" は文字・ほかは文字。同じ値は 1 つ・空の項目は捨てる", () => {
    expect(parseReadOnlyValues("Done, 7, true, false, 2.5, -1, \"1\", \"true\", Done,, ")).toEqual(["Done", 7, true, false, 2.5, -1, "1", "true"]);
    expect(parseReadOnlyValues("")).toEqual([]);
  });

  it("値 → 文字 → 値 で元に戻る (数・真偽に読み違えられる文字は \"…\" で囲む)", () => {
    const values = ["Done", 7, true, "1", "true", " x", ""];
    const text = formatReadOnlyValues(values);
    expect(text).toBe("Done, 7, true, \"1\", \"true\", \" x\", \"\"");
    expect(parseReadOnlyValues(text)).toEqual(values);
    expect(formatReadOnlyValues(undefined)).toBe("");
  });

  it("引用符の中のカンマ・引用符では切らず、値 → 文字 → 値 で元に戻る", () => {
    expect(parseReadOnlyValues("\"a,b\", c")).toEqual(["a,b", "c"]);
    const values = ["a,b", "say \"hi\"", "back\\slash", "x"];
    expect(parseReadOnlyValues(formatReadOnlyValues(values))).toEqual(values);
  });
});
