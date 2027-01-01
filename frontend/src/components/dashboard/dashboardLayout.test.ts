import { describe, it, expect } from "vitest";
import { movePanel, panelKeyAction, resizePanel, type PanelItem } from "./dashboardLayout";
import { buildDefaultLayouts, isPreviousDefaultLayout } from "./dashboardLayout";

const layout: PanelItem[] = [
  { i: "a", x: 0, y: 0, w: 6, h: 3, minW: 4, minH: 3, maxW: 8 },
  { i: "b", x: 6, y: 0, w: 6, h: 4 },
];

describe("movePanel", () => {
  it("1 マスずつ動かし、ほかのパネルは変えない", () => {
    const r = movePanel(layout, "a", 1, 2, 12);
    expect(r[0]).toMatchObject({ x: 1, y: 2 });
    expect(r[1]).toBe(layout[1]);
  });
  it("左端・上端・右端 (列数 − 幅) を越えない。動かせなければ同じ配列の要素のまま", () => {
    expect(movePanel(layout, "a", -1, -1, 12)[0]).toBe(layout[0]);
    expect(movePanel(layout, "b", 1, 0, 12)[1]).toBe(layout[1]);
    expect(movePanel(layout, "a", 99, 0, 12)[0].x).toBe(6);
  });
  it("列数が少ない幅 (スマホ幅など) でも、はみ出さない", () => {
    expect(movePanel([{ i: "a", x: 0, y: 0, w: 4, h: 2 }], "a", 5, 0, 6)[0].x).toBe(2);
  });
});

describe("resizePanel", () => {
  it("最小・最大の大きさに収める", () => {
    expect(resizePanel(layout, "a", -9, -9, 12)[0]).toMatchObject({ w: 4, h: 3 });
    expect(resizePanel(layout, "a", 9, 0, 12)[0].w).toBe(8);
  });
  it("右端 (列数) を越えて広げない", () => {
    expect(resizePanel(layout, "b", 3, 1, 12)[1]).toMatchObject({ w: 6, h: 5 });
  });
  it("変わらなければ同じ要素のまま。知らない ID は何もしない", () => {
    expect(resizePanel(layout, "b", 0, 0, 12)[1]).toBe(layout[1]);
    expect(resizePanel(layout, "zzz", 1, 1, 12)).toEqual(layout);
  });
});

describe("panelKeyAction", () => {
  const k = (key: string, o: Partial<KeyboardEvent> = {}) => ({ key, altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, ...o });
  it("Alt+矢印 = 移動、Alt+Shift+矢印 = 大きさ", () => {
    expect(panelKeyAction(k("ArrowLeft", { altKey: true }))).toEqual({ kind: "move", dx: -1, dy: 0 });
    expect(panelKeyAction(k("ArrowDown", { altKey: true, shiftKey: true }))).toEqual({ kind: "resize", dx: 0, dy: 1 });
  });
  it("Alt が無い・Ctrl 付き・矢印以外は対象外", () => {
    expect(panelKeyAction(k("ArrowLeft"))).toBeNull();
    expect(panelKeyAction(k("ArrowLeft", { altKey: true, ctrlKey: true }))).toBeNull();
    expect(panelKeyAction(k("a", { altKey: true }))).toBeNull();
  });
});

describe("既定の並び (#1763)", () => {
  const panels = [
    { id: "a", defaultLayout: { w: 6, h: 5, minW: 4, minH: 4 } },
    { id: "b", defaultLayout: { w: 6, h: 4, minW: 4, minH: 3 } },
    { id: "c", defaultLayout: { w: 6, h: 4, minW: 4, minH: 3 } },
  ];
  it("広い幅は 2 列 (登録の順に左上から)、狭い幅は 1 列。たたむパネルは高さ 1", () => {
    const l = buildDefaultLayouts(panels, new Set(["c"]));
    expect(l.lg.map((p) => [p.i, p.x, p.y, p.w, p.h])).toEqual([["a", 0, 0, 6, 5], ["b", 6, 0, 6, 4], ["c", 0, 5, 6, 1]]);
    expect(l.md.map((p) => [p.x, p.w])).toEqual([[0, 5], [5, 5], [0, 5]]);
    expect(l.sm.map((p) => [p.x, p.y, p.w])).toEqual([[0, 0, 6], [0, 5, 6], [0, 9, 6]]);
    expect(l.lg[2].minH).toBe(1);
  });
  it("たたんだ行が折り返して入らないとき、狭い幅 (xs・xxs) だけ測った行数まで高くする。広い幅は 1 行のまま (#1862)", () => {
    const l = buildDefaultLayouts(panels, new Set(["c"]), new Map([["c", 2]]));
    expect(l.xs[2].h).toBe(2);
    expect(l.xxs[2].h).toBe(2);
    expect(l.xs[2].minH).toBe(2);
    for (const bp of ["lg", "md", "sm"] as const) expect(l[bp][2].h).toBe(1);
    // たたんでいないパネルには効かない
    expect(buildDefaultLayouts(panels, new Set(), new Map([["c", 2]])).xs[2].h).toBe(4);
  });
  it("以前の既定の並びのままか: 順と大きさが同じなら true。動かした・大きさを変えたら false", () => {
    const prev = [{ id: "a", w: 6, h: 4 }, { id: "b", w: 6, h: 5 }, { id: "c", w: 6, h: 3 }];
    const stored = { lg: [{ i: "a", x: 0, y: 0, w: 6, h: 4 }, { i: "b", x: 6, y: 0, w: 6, h: 5 }, { i: "c", x: 0, y: 4, w: 6, h: 3 }] };
    expect(isPreviousDefaultLayout(stored, prev)).toBe(true);
    expect(isPreviousDefaultLayout({ lg: [{ ...stored.lg[0], y: 9 }, stored.lg[1], stored.lg[2]] }, prev)).toBe(false);
    expect(isPreviousDefaultLayout({ lg: [{ ...stored.lg[0], w: 12 }, stored.lg[1], stored.lg[2]] }, prev)).toBe(false);
    // 狭い幅のレイアウトも見る (幅は列数までに切り詰めた値)
    expect(isPreviousDefaultLayout({ ...stored, xs: [{ i: "a", x: 0, y: 0, w: 4, h: 4 }, { i: "b", x: 0, y: 4, w: 4, h: 5 }, { i: "c", x: 0, y: 9, w: 4, h: 3 }] }, prev)).toBe(true);
    expect(isPreviousDefaultLayout({ ...stored, xs: [{ i: "b", x: 0, y: 0, w: 4, h: 5 }, { i: "a", x: 0, y: 5, w: 4, h: 4 }] }, prev)).toBe(false);
  });
});
