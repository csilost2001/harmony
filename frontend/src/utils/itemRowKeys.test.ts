import { describe, expect, it } from "vitest";
import { reconcileRowKeys } from "./itemRowKeys";

const gen = () => { let n = 0; return () => `k${++n}`; };

describe("reconcileRowKeys (表で見るの行を項目に結ぶ #1768)", () => {
  it("行を動かすと、キーは項目といっしょに動く", () => {
    expect(reconcileRowKeys(["a", "b", "c"], ["1", "2", "3"], ["b", "a", "c"], gen())).toEqual(["2", "1", "3"]);
  });
  it("元に戻す (動かす前の並びに戻る) と、キーも戻る", () => {
    const moved = reconcileRowKeys(["a", "b", "c"], ["1", "2", "3"], ["c", "a", "b"], gen());
    expect(reconcileRowKeys(["c", "a", "b"], moved, ["a", "b", "c"], gen())).toEqual(["1", "2", "3"]);
  });
  it("ID を打ち替えている行は、同じ位置のキーを保つ (打ちかけの値が別の項目へ移らない)", () => {
    expect(reconcileRowKeys(["a", "b", "c"], ["1", "2", "3"], ["a", "bx", "c"], gen())).toEqual(["1", "2", "3"]);
  });
  it("途中に足した行・消した行のほかは、キーを保つ", () => {
    expect(reconcileRowKeys(["a", "b"], ["1", "2"], ["a", "", "b"], gen())).toEqual(["1", "k1", "2"]);
    expect(reconcileRowKeys(["a", "b", "c"], ["1", "2", "3"], ["a", "c"], gen())).toEqual(["1", "3"]);
  });
  it("同じ ID (空の ID を含む) が 2 つあっても、前の順に引き継ぎ、キーが重ならない", () => {
    const keys = reconcileRowKeys(["", "", "a"], ["1", "2", "3"], ["a", "", ""], gen());
    expect(keys).toEqual(["3", "1", "2"]);
    expect(new Set(keys).size).toBe(3);
  });
  it("ID を打ち替えた行と、ほかの行の移動が同時でも、キーが重ならない", () => {
    const keys = reconcileRowKeys(["a", "b", "c"], ["1", "2", "3"], ["c", "x", "a"], gen());
    expect(keys).toEqual(["3", "2", "1"]);
  });
  it("打っている途中の ID が後ろの行の ID と同じになっても、キーは入れ替わらない (打っている行を作り直さない)", () => {
    const step1 = reconcileRowKeys(["nam", "name"], ["r0", "r1"], ["name", "name"], gen());
    expect(step1).toEqual(["r0", "r1"]);
    const step2 = reconcileRowKeys(["name", "name"], step1, ["name2", "name"], gen());
    expect(step2).toEqual(["r0", "r1"]);
    // 前の行の ID と同じになるときも同じ
    expect(reconcileRowKeys(["name", "nam"], ["r0", "r1"], ["name", "name"], gen())).toEqual(["r0", "r1"]);
  });
  it("同じ ID が 2 つある並びで 1 つを動かしても、キーは項目といっしょに動く", () => {
    expect(reconcileRowKeys(["x", "y", "x"], ["1", "2", "3"], ["x", "x", "y"], gen())).toEqual(["1", "3", "2"]);
  });
});

