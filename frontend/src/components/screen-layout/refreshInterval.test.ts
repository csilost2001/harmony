import { describe, it, expect } from "vitest";
import { parseRefreshInterval } from "./layoutModel";

describe("読み直しの間隔の入力 (#1635)", () => {
  it("1 以上の整数だけを数にし、空欄・0・負・小数・文字は指定なし", () => {
    expect(parseRefreshInterval("30")).toBe(30);
    expect(parseRefreshInterval(" 1 ")).toBe(1);
    for (const bad of ["", "  ", "0", "-5", "1.5", "abc"]) expect(parseRefreshInterval(bad), bad).toBeUndefined();
  });
});
