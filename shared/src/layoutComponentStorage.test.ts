/**
 * 独自部品の保存の形 (#1801) の、読み出しのまとめ方の決まり (純関数)。
 * 前の形だけ・新しい形だけ・両方 (移しかけ) の和と優先・並び (order・同じ order は id の順)・指摘・order の振り方。
 */
import { describe, expect, it } from "vitest";
import {
  assignLayoutComponentOrders, caseCollisions, layoutComponentStorageDocIssues, makeLayoutComponentFile, mergeLayoutComponentSources, nextLayoutComponentOrder,
  type StorageSourceFile,
} from "./layoutComponentStorage.js";
import type { LayoutComponentDef } from "./layoutComponents.js";

const def = (id: string, label = id): LayoutComponentDef => ({ id, label, params: [], nodes: [] });
const file = (d: LayoutComponentDef, order: number, name = `${d.id}.json`): StorageSourceFile => ({ name, doc: makeLayoutComponentFile(d, order) });
const ids = (m: { components: LayoutComponentDef[] }) => m.components.map((c) => c.id);

describe("前の形 (1 つのファイル) だけ", () => {
  it("配列の順に読む。指摘は無い", () => {
    const m = mergeLayoutComponentSources({ single: { doc: { version: 1, components: [def("b"), def("a")] } }, files: null });
    expect(m.mode).toBe("single");
    expect(ids(m)).toEqual(["b", "a"]);
    expect(m.issues).toEqual([]);
  });
  it("読めなければ部品は無く、error の指摘", () => {
    const m = mergeLayoutComponentSources({ single: { error: "Unexpected token" }, files: null });
    expect(m.components).toEqual([]);
    expect(m.issues.map((i) => [i.severity, i.code])).toEqual([["error", "single-unreadable"]]);
  });
});

describe("新しい形 (1 件 1 ファイル) だけ", () => {
  it("order の小さい順。ファイルの読んだ順に左右されない", () => {
    const m = mergeLayoutComponentSources({ single: null, files: [file(def("z"), 0), file(def("a"), 20), file(def("m"), 10)] });
    expect(m.mode).toBe("split");
    expect(ids(m)).toEqual(["z", "m", "a"]);
    expect(m.orderOf).toEqual({ z: 0, m: 10, a: 20 });
  });
  it("2 つの枝で同じ order になっても、並びは id の順に毎回同じに決まる (ファイルの並びを変えても同じ)", () => {
    const fs1 = [file(def("base"), 0), file(def("from-branch-b"), 10), file(def("from-branch-a"), 10)];
    const a = mergeLayoutComponentSources({ single: null, files: fs1 });
    const b = mergeLayoutComponentSources({ single: null, files: [...fs1].reverse() });
    expect(ids(a)).toEqual(["base", "from-branch-a", "from-branch-b"]);
    expect(ids(b)).toEqual(ids(a));
  });
  it("同じ order の並びは文字コードの順で、動かす機械のロケールに左右されない (localeCompare を逆にしても同じ)", () => {
    const files = [file(def("z-panel"), 10), file(def("aa-panel"), 10), file(def("B-upper"), 10)];
    const expected = ["B-upper", "aa-panel", "z-panel"]; // 文字コードの順 (大文字が先)
    expect(ids(mergeLayoutComponentSources({ single: null, files }))).toEqual(expected);
    const original = String.prototype.localeCompare;
    // デンマーク語のように aa を最後に並べる機械の代わり: 機械の言語の比べを、逆の順にする
    String.prototype.localeCompare = function (this: string, other: string) { return -original.call(this, other); } as typeof original;
    try {
      expect(ids(mergeLayoutComponentSources({ single: null, files }))).toEqual(expected);
      expect(ids(mergeLayoutComponentSources({ single: null, files: [...files].reverse() }))).toEqual(expected);
    } finally {
      String.prototype.localeCompare = original;
    }
  });
  it("ファイル名と id の食い違い・order の無いファイル・読めないファイル・形の違うファイルを指摘する (部品は捨てない)", () => {
    const m = mergeLayoutComponentSources({ single: null, files: [
      file(def("real-id"), 0, "other-name.json"),
      { name: "no-order.json", doc: { version: 1, component: def("no-order") } },
      { name: "broken.json", error: "Unexpected end of JSON input" },
      { name: "shape.json", doc: { version: 1, components: [] } },
    ] });
    expect(ids(m)).toEqual(["real-id", "no-order"]); // order の無いものは最後
    expect(m.issues.map((i) => i.code).sort()).toEqual(["file-name-mismatch", "file-order", "file-shape", "file-unreadable"]);
    expect(m.issues.find((i) => i.code === "file-name-mismatch")!.message).toContain("real-id.json");
  });
  it("大文字と小文字だけが違う id を error で指摘する", () => {
    const m = mergeLayoutComponentSources({ single: null, files: [file(def("Panel"), 0), file(def("panel"), 10)] });
    expect(m.issues.map((i) => [i.severity, i.code])).toEqual([["error", "case-collision"]]);
  });
});

describe("両方の形がある (移しかけ・取り込み)", () => {
  it("和をとり、同じ id は新しい形を使う。並びは前の形の並びが土台で、新しい形にだけある部品は後ろに order の順", () => {
    const m = mergeLayoutComponentSources({
      single: { doc: { version: 1, components: [def("c"), def("a"), def("b")] } },
      files: [file(def("a"), 50), file(def("x"), 5), file(def("w"), 1)],
    });
    expect(m.mode).toBe("both");
    expect(ids(m)).toEqual(["c", "a", "b", "w", "x"]);
    expect(m.sourceOf).toMatchObject({ c: "layout-components.json", a: "layout-components/a.json", w: "layout-components/w.json" });
    expect(m.issues.map((i) => i.code)).toEqual(["both-forms"]);
    expect(m.issues[0].severity).toBe("warning");
  });
  it("中身が違えば、新しい形の中身を使い、食い違いを指摘する", () => {
    const m = mergeLayoutComponentSources({
      single: { doc: { version: 1, components: [def("a", "古い名前")] } },
      files: [file(def("a", "新しい名前"), 0)],
    });
    expect(m.components[0].label).toBe("新しい名前");
    expect(m.issues.map((i) => i.code)).toEqual(["both-forms", "both-forms-differ"]);
  });
  it("中身が同じ (キーの並びだけ違う) なら、食い違いにしない", () => {
    const d = def("a");
    const reordered = { nodes: [], params: [], label: "a", id: "a" } as LayoutComponentDef;
    const m = mergeLayoutComponentSources({ single: { doc: { version: 1, components: [d] } }, files: [file(reordered, 0)] });
    expect(m.issues.map((i) => i.code)).toEqual(["both-forms"]);
  });
  it("点検の指摘の形 (区分「独自部品の保存」・位置はファイル)", () => {
    const m = mergeLayoutComponentSources({ single: { doc: { version: 1, components: [def("a", "x")] } }, files: [file(def("a", "y"), 0)] });
    const docIssues = layoutComponentStorageDocIssues(m.issues);
    expect(docIssues[1]).toMatchObject({ severity: "warning", section: "独自部品の保存", location: { path: "layout-components/a.json", ids: { componentId: "a" } } });
    expect(docIssues[1].detail).toContain("[both-forms-differ]");
  });
});

describe("order の振り方", () => {
  it("新しく足す部品は、いまの最大の次の間隔 (ほかは変えない)", () => {
    expect(nextLayoutComponentOrder([])).toBe(0);
    expect(nextLayoutComponentOrder([0, 10, 20])).toBe(30);
    expect(nextLayoutComponentOrder([0, 15])).toBe(20);
  });
  it("前の形から移すとき (order が無い) は 0 から 10 おき", () => {
    expect(assignLayoutComponentOrders(["a", "b", "c"], {})).toEqual({ a: 0, b: 10, c: 20 });
  });
  it("いまの order をできるだけ残し、残せない物だけに間の値を振る", () => {
    // b だけ order が無い (前の形にだけあった) → a と c の間
    const got = assignLayoutComponentOrders(["a", "b", "c", "d"], { a: 0, c: 10, d: 20 });
    expect(got.a).toBe(0); expect(got.c).toBe(10); expect(got.d).toBe(20);
    expect(got.b).toBeGreaterThan(0); expect(got.b).toBeLessThan(10);
    // 並びが逆の物は、最長の増える列を残し、ほかを動かす
    const moved = assignLayoutComponentOrders(["x", "y", "z"], { x: 30, y: 10, z: 20 });
    expect(moved.y).toBe(10); expect(moved.z).toBe(20); expect(moved.x).toBeLessThan(10);
  });
  it("間に整数の空きが無ければ、全部を 10 おきに振り直す", () => {
    expect(assignLayoutComponentOrders(["a", "b", "c"], { a: 0, c: 1 })).toEqual({ a: 0, b: 10, c: 20 });
  });
  it("大文字と小文字だけが違う組を見つける", () => {
    expect(caseCollisions(["a", "B", "b", "A", "c"])).toEqual([["B", "b"], ["a", "A"]]);
  });
});
