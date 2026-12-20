import { describe, expect, it } from "vitest";
import { Gen, cloneJson, deepEqualJson, forAll, mulberry32, seedOf } from "./propertyTest.js";

describe("性質の試験の道具", () => {
  it("同じ種なら同じ入力を作り、違う種なら違う入力になる", () => {
    const make = (seed: number) => new Gen(mulberry32(seed)).json(4);
    expect(make(7)).toEqual(make(7));
    expect(JSON.stringify(make(7))).not.toBe(JSON.stringify(make(8)));
  });
  it("落ちたら、種・入力・元の失敗が出て、その種で同じ入力を作り直せる", () => {
    let caught: Error | undefined;
    try { forAll("必ず落ちる", { seed: 5, runs: 50 }, (g) => g.int(0, 1000), (n) => { if (n % 7 === 3) throw new Error(`n=${n} は 7 で割って 3 余る`); }); } catch (e) { caught = e as Error; }
    expect(caught?.message).toMatch(/「必ず落ちる」が \d+ 回目 \(種 (\d+)\) で落ちました/);
    const seed = Number(/種 (\d+)/.exec(caught!.message)![1]);
    const n = new Gen(mulberry32(seed)).int(0, 1000);
    expect(caught!.message).toContain(`入力:\n${n}`);
    expect(caught!.message).toContain(`n=${n} は 7 で割って 3 余る`);
    expect(caught!.message).toContain(`PROPERTY_SEED=${seed} PROPERTY_RUNS=1`);
    // 1 回目の種は、基準の種そのもの (PROPERTY_SEED=<種> PROPERTY_RUNS=1 で、その回だけを流し直せる)
    expect(seedOf(seed, 0)).toBe(seed);
  });
  it("false を返しても落ちる。通れば何も起きない", () => {
    expect(() => forAll("false", { runs: 3 }, (g) => g.bool(), () => false)).toThrow(/false を返しました/);
    expect(() => forAll("通る", { runs: 20 }, (g) => g.string(), (s) => typeof s === "string")).not.toThrow();
  });
  it("作り手は、空・長い文・改行・絵文字・入れ子・重なる id を実際に出す", () => {
    const g = new Gen(mulberry32(1));
    const strings = Array.from({ length: 400 }, () => g.string());
    expect(strings.some((s) => s === "")).toBe(true);
    expect(strings.some((s) => s.length > 150)).toBe(true);
    expect(strings.some((s) => s.includes("\n"))).toBe(true);
    expect(strings.some((s) => s.includes("😀"))).toBe(true);
    const docs = Array.from({ length: 300 }, () => g.json(4));
    expect(docs.some((d) => JSON.stringify(d).includes('"id":"a"'))).toBe(true);
    expect(docs.some((d) => JSON.stringify(d).length > 400)).toBe(true);
  });
  it("deepEqualJson / cloneJson", () => {
    expect(deepEqualJson({ a: [1, { b: "x" }], c: null }, { c: null, a: [1, { b: "x" }] })).toBe(true);
    expect(deepEqualJson({ a: 1 }, { a: 2 })).toBe(false);
    expect(deepEqualJson([1], [1, 2])).toBe(false);
    expect(deepEqualJson({ a: undefined }, {})).toBe(false);
    const v = { a: [1, { b: "x" }] };
    expect(cloneJson(v)).toEqual(v);
    expect(cloneJson(v)).not.toBe(v);
  });
});
