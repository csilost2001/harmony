/** 設計の一部を指す場所と操作 (#1800)。ファイルを使わない純粋な関数の試験 */
import { describe, expect, it } from "vitest";
import { applyOp, changedPlaces, conflictOf, DesignPathError, outlineOf, parsePath, pointerOf, readOps, resolvePath, valueAt, type PatchOp } from "./designPointer.js";

const table = () => ({
  id: "cart", name: "カート",
  columns: [
    { id: "col-id", physicalName: "id", name: "ID" },
    { id: "col-status", physicalName: "status", name: "状態" },
    { id: "col-total", physicalName: "total", name: "合計" },
  ],
  "a/b": { "~x": 1 },
});
const tree = () => ({
  layout: { version: 1, nodes: [
    { id: "form", type: "form", children: [{ id: "name", type: "field" }, { id: "save", type: "button" }] },
    { id: "bar", type: "button-bar", children: [{ id: "cancel", type: "button" }] },
  ] },
});

describe("場所を解く", () => {
  it("番号・[欄=値]・**[欄=値]・欄の名前の ~1 ~0 を解く", () => {
    expect(pointerOf(resolvePath(table(), "/columns/1/name").tokens)).toBe("/columns/1/name");
    expect(pointerOf(resolvePath(table(), "/columns/[id=col-total]").tokens)).toBe("/columns/2");
    expect(pointerOf(resolvePath(table(), "/columns/[physicalName=status]/name").tokens)).toBe("/columns/1/name");
    expect(valueAt(table(), resolvePath(table(), "/a~1b/~0x").tokens)).toBe(1);
    expect(pointerOf(resolvePath(tree(), "/layout/nodes/**[id=cancel]").tokens)).toBe("/layout/nodes/1/children/0");
    expect(resolvePath(table(), "").tokens).toEqual([]);
  });

  it("当たらない・2 つ以上当たるときは断る (何に当たったかを言う)", () => {
    expect(() => resolvePath(table(), "/columns/[id=nope]")).toThrow(/いまあるもの: id=col-id, id=col-status, id=col-total/);
    const dup = { xs: [{ id: "a", k: "same" }, { id: "b", k: "same" }] };
    expect(() => resolvePath(dup, "/xs/[k=same]")).toThrow(/2 個あります \(番号: 0, 1\)/);
    const deep = { a: [{ id: "x" }], b: [{ id: "x" }] };
    expect(() => resolvePath(deep, "/**[id=x]")).toThrow(/2 個あります/);
    expect(() => resolvePath(table(), "/columns/9")).toThrow(/3 個しかありません/);
    expect(() => resolvePath(table(), "/nope")).toThrow(/欄「nope」がありません/);
    expect(() => resolvePath(table(), "/columns/name")).toThrow(/配列です/);
    expect(() => resolvePath(table(), "columns")).toThrow(/\/ で始めて/);
    expect(() => parsePath("/__proto__/x")).toThrow(DesignPathError);
  });

  it("入れる先は、最後 (-)・長さと同じ番号・新しい欄を許す", () => {
    expect(resolvePath(table(), "/columns/-", "insert")).toMatchObject({ tokens: ["columns", 3], exists: false });
    expect(resolvePath(table(), "/columns/3", "insert")).toMatchObject({ tokens: ["columns", 3], exists: false });
    expect(resolvePath(table(), "/comment", "insert")).toMatchObject({ tokens: ["comment"], exists: false });
    expect(() => resolvePath(table(), "/columns/-")).toThrow(/入れる先/);
  });
});

describe("操作", () => {
  it("insert: 最後・ID の前・ID の後ろ・新しい欄。既にある欄・配列そのものは断る", () => {
    const d = table();
    applyOp(d, { op: "insert", path: "/columns/-", value: { id: "c-last" } });
    applyOp(d, { op: "insert", path: "/columns/[id=col-status]", value: { id: "c-before" } });
    const r = applyOp(d, { op: "insert", path: "/columns/[id=col-status]", where: "after", value: { id: "c-after" } });
    expect(r.at).toBe("/columns/3");
    expect(d.columns.map((c) => c.id)).toEqual(["col-id", "c-before", "col-status", "c-after", "col-total", "c-last"]);
    applyOp(d, { op: "insert", path: "/comment", value: "備考" });
    expect((d as Record<string, unknown>).comment).toBe("備考");
    expect(() => applyOp(d, { op: "insert", path: "/name", value: "x" })).toThrow(/replace/);
    expect(() => applyOp(d, { op: "insert", path: "/columns", value: {} })).toThrow(/\/columns\/-/);
  });

  it("replace・remove。全体は替えない・消さない", () => {
    const d = table();
    const r = applyOp(d, { op: "replace", path: "/columns/[id=col-status]/name", value: "ステータス" });
    expect(r).toMatchObject({ at: "/columns/1/name", before: "状態", after: "ステータス" });
    applyOp(d, { op: "remove", path: "/columns/[id=col-id]" });
    expect(d.columns.map((c) => c.id)).toEqual(["col-status", "col-total"]);
    expect(() => applyOp(d, { op: "replace", path: "", value: {} })).toThrow(/全体/);
    expect(() => applyOp(d, { op: "remove", path: "" })).toThrow(/全体/);
  });

  it("move: 入れ子をまたいで、ID で指した先の後ろへ動かす。自分の中へは動かせない", () => {
    const d = tree();
    const r = applyOp(d, { op: "move", from: "/layout/nodes/**[id=save]", path: "/layout/nodes/**[id=cancel]", where: "after" });
    expect(r.at).toBe("/layout/nodes/1/children/1");
    expect(d.layout.nodes[0].children.map((n) => n.id)).toEqual(["name"]);
    expect(d.layout.nodes[1].children.map((n) => n.id)).toEqual(["cancel", "save"]);
    expect(() => applyOp(tree(), { op: "move", from: "/layout/nodes/[id=form]", path: "/layout/nodes/**[id=name]" })).toThrow(/自分の中へは動かせません/);
  });

  it("操作の並びの形を確かめる", () => {
    expect(() => readOps([])).toThrow(/1 つ以上/);
    expect(() => readOps([{ op: "add", path: "/x" }])).toThrow(/insert・replace・remove・move/);
    expect(() => readOps([{ op: "replace", path: "/x" }])).toThrow(/value が要ります/);
    expect(() => readOps([{ op: "move", path: "/x" }])).toThrow(/from/);
    expect(() => readOps(Array.from({ length: 101 }, () => ({ op: "remove", path: "/x" })))).toThrow(/100 個まで/);
    expect(readOps([{ op: "replace", path: "/x", value: null }])).toEqual([{ op: "replace", path: "/x", value: null }]);
  });

  it("形 (outline) は、配列の 1 つずつの id・名前と、物の欄ごとの型", () => {
    expect(outlineOf(table().columns)).toMatchObject({ type: "array", length: 3, items: [{ index: 0, id: "col-id", name: "ID", physicalName: "id" }, {}, {}] });
    expect(outlineOf(table())).toMatchObject({ type: "object", keys: { id: "\"cart\"", columns: "配列 (3 個)" } });
  });
});

describe("読んだ版といまの中身が違うときの確かめ (直す場所が変わっていなければ、両方を残す)", () => {
  const base = table();
  it("別の列が変わっただけなら、当ててよい", () => {
    const current = table();
    current.columns[2].name = "合計金額";             // ほかの人の変更 (別の列)
    current.columns.push({ id: "col-new", physicalName: "n", name: "新" });
    const ops: PatchOp[] = [{ op: "replace", path: "/columns/[id=col-status]/name", value: "ステータス" }, { op: "insert", path: "/columns/-", value: { id: "c2" } }];
    expect(conflictOf(base, current, ops)).toBeNull();
  });
  it("直す場所が変わっていたら断る", () => {
    const current = table();
    current.columns[1].name = "状態 (人が直した)";
    expect(conflictOf(base, current, [{ op: "replace", path: "/columns/[id=col-status]/name", value: "x" }])).toMatch(/中身が、読んだあとに変えられています/);
    const removed = table();
    removed.columns.splice(1, 1);
    expect(conflictOf(base, removed, [{ op: "remove", path: "/columns/[id=col-status]" }])).toMatch(/いまの中身では/);
  });
  it("配列の中を番号だけで指した操作は、版が違えば必ず断る (中身が同じでも)。最後 (-) は断らない", () => {
    const current = table();
    current.name = "カート (別の所の変更)";
    expect(conflictOf(base, current, [{ op: "insert", path: "/columns/1", value: { id: "z" } }])).toMatch(/番号で指して/);
    expect(conflictOf(base, current, [{ op: "replace", path: "/columns/1/name", value: "z" }])).toMatch(/番号で指して/);
    expect(conflictOf(base, current, [{ op: "move", from: "/columns/[id=col-id]", path: "/columns/0" }])).toMatch(/番号で指して/);
    expect(conflictOf(base, current, [{ op: "insert", path: "/columns/-", value: { id: "z" } }])).toBeNull();
    expect(conflictOf(base, current, [{ op: "insert", path: "/columns/[id=col-total]", where: "after", value: { id: "z" } }])).toBeNull();
  });
  it("指した ID の要素がある並び・親が、消えた・動いた・2 つになったときは断る", () => {
    const b = tree();
    // 別の親へ動いた (入れ子のどこでも探す書き方でも、親が変われば断る)
    const moved = tree();
    moved.layout.nodes[1].children.push(moved.layout.nodes[0].children.splice(1, 1)[0]);
    expect(conflictOf(b, moved, [{ op: "replace", path: "/layout/nodes/**[id=save]/type", value: "link" }])).toMatch(/並び・親が、読んだあとに動いています/);
    // 入れる先の手がかり (ID で指した 1 つ) が消えた
    const gone = tree();
    gone.layout.nodes[0].children.splice(1, 1);
    expect(conflictOf(b, gone, [{ op: "insert", path: "/layout/nodes/**[id=save]", value: { id: "x" } }])).toMatch(/解けません/);
    // 2 つになった
    const twice = tree();
    twice.layout.nodes[1].children.push({ id: "save", type: "button" });
    expect(conflictOf(b, twice, [{ op: "insert", path: "/layout/nodes/**[id=save]", where: "after", value: { id: "x" } }])).toMatch(/2 個あります/);
    // 同じ親の中で、ほかの部品が足されて番号がずれただけなら、当ててよい
    const shifted = tree();
    shifted.layout.nodes[0].children.unshift({ id: "title", type: "heading" });
    expect(conflictOf(b, shifted, [{ op: "replace", path: "/layout/nodes/**[id=save]/type", value: "link" }])).toBeNull();
    // 入れる先の手がかりの中身が変わっただけなら、当ててよい
    const edited = tree();
    (edited.layout.nodes[0].children[1] as Record<string, unknown>).label = "保存する";
    expect(conflictOf(b, edited, [{ op: "insert", path: "/layout/nodes/**[id=save]", where: "after", value: { id: "x" } }])).toBeNull();
  });
});

describe("読んだあとに変わっていた場所", () => {
  it("id を持つ物の配列は、id で突き合わせて [id=…] で書く", () => {
    const b = table();
    const c = table();
    c.columns[1].name = "ステータス";
    c.columns.splice(0, 1);
    c.columns.push({ id: "col-new", physicalName: "n", name: "新" });
    (c as Record<string, unknown>).comment = "備考";
    const { places, more } = changedPlaces(b, c);
    expect(places).toEqual(expect.arrayContaining([
      { at: "/columns/[id=col-status]/name", change: "changed" },
      { at: "/columns/[id=col-id]", change: "removed" },
      { at: "/columns/[id=col-new]", change: "added" },
      { at: "/comment", change: "added" },
    ]));
    expect(more).toBe(0);
    const r = table();
    r.columns.reverse();
    expect(changedPlaces(b, r).places).toEqual([{ at: "/columns", change: "reordered" }]);
  });
});
