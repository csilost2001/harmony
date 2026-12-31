/** 並びの番号の重なりだけを直す決め方 (#1848) */
import { describe, expect, it } from "vitest";
import { findOrderOverlaps, planOrderOverlapFix, readingOrder, type OrderedItem } from "./index.js";

const items = (spec: Array<[string, number | undefined]>): OrderedItem[] => spec.map(([id, order]) => ({ id, order, file: `${id}.json` }));
/** 直したあとの読む順と、重なりが無いこと */
function after(list: OrderedItem[]): { ids: string[]; overlaps: number } {
  const fixes = new Map(planOrderOverlapFix(list).map((f) => [f.id, f.to]));
  const next = list.map((x) => ({ ...x, order: fixes.get(x.id) ?? x.order }));
  return { ids: readingOrder(next).map((x) => x.id), overlaps: findOrderOverlaps(next).length };
}

describe("重なりだけを直す", () => {
  it("前後に空きがあれば、重なった件だけを書く", () => {
    expect(planOrderOverlapFix(items([["a", 0], ["b", 10], ["c", 10], ["d", 20]]))).toEqual([{ id: "c", file: "c.json", from: 10, to: 15 }]);
  });
  it("後ろに空きが無ければ前の空きを使う。重なっていない件は書かない (a:10・b:10・c:11)", () => {
    const list = items([["a", 10], ["b", 10], ["c", 11]]);
    const fixes = planOrderOverlapFix(list);
    expect(fixes.map((f) => f.id)).toEqual(["a"]);
    expect(fixes.every((f) => !f.shifted)).toBe(true);
    expect(after(list)).toEqual({ ids: ["a", "b", "c"], overlaps: 0 });
  });
  it("前後のどちらにも空きが無いときだけ、後ろの件をずらし、ずらした件に印を付ける", () => {
    const list = items([["x", 9], ["a", 10], ["b", 10], ["c", 11], ["d", 12], ["e", 20]]);
    const fixes = planOrderOverlapFix(list);
    expect(fixes).toEqual([
      { id: "b", file: "b.json", from: 10, to: 11 },
      { id: "c", file: "c.json", from: 11, to: 12, shifted: true },
      { id: "d", file: "d.json", from: 12, to: 13, shifted: true },
    ]);
    expect(after(list)).toEqual({ ids: ["x", "a", "b", "c", "d", "e"], overlaps: 0 });
  });
  it("整数でない order の重なりも直す。末尾の重なりは 10 おきに後ろへ", () => {
    const frac = items([["a", 1.5], ["b", 1.5], ["c", 3]]);
    expect(after(frac)).toEqual({ ids: ["a", "b", "c"], overlaps: 0 });
    expect(planOrderOverlapFix(frac).length).toBe(1);
    expect(planOrderOverlapFix(items([["a", 30], ["b", 30], ["c", 30]]))).toEqual([
      { id: "b", file: "b.json", from: 30, to: 40 }, { id: "c", file: "c.json", from: 30, to: 50 },
    ]);
  });
  it("order の無い件は直さず、重なりが無ければ何もしない", () => {
    expect(planOrderOverlapFix(items([["a", 0], ["b", undefined], ["c", undefined]]))).toEqual([]);
  });
});
