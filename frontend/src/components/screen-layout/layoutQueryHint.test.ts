/** 「一覧の絞り込みにする」の案内を出す場面 (#1650 S-b) */
import { describe, expect, it } from "vitest";
import type { LayoutNode } from "@harmony/shared";
import { queryHintKind } from "./layoutQueryHint";

const nodes: LayoutNode[] = [
  { id: "sp", type: "search-panel", children: [{ id: "q", type: "field", itemRef: "q" }] },
  { id: "form", type: "form", children: [{ id: "name", type: "field", itemRef: "name" }] },
];
const item = (id: string, kind?: string) => ({ id, ...(kind ? { binding: { kind } } : {}) });

describe("queryHintKind", () => {
  it("検索条件 (search-panel) の中の、別の結びつきの入力の項目に出す", () => {
    expect(queryHintKind(item("q", "form"), "q", nodes, [item("q", "form")])).toBe("form");
  });
  it("ふつうの登録の入力 (検索条件の外・ほかに絞り込みが無い) には出さない", () => {
    expect(queryHintKind(item("name", "form"), "name", nodes, [item("name", "form")])).toBeNull();
  });
  it("同じ画面に絞り込みの入力が既にあれば、検索条件の外でも出す", () => {
    expect(queryHintKind(item("name", "form"), "name", nodes, [item("name", "form"), item("x", "queryParam")])).toBe("form");
  });
  it("経路・セッションの結びつき (routeParam / session)・既に問い合わせ・結びつきの無い項目には出さない", () => {
    for (const k of ["routeParam", "session", "queryParam", undefined]) expect(queryHintKind(item("q", k), "q", nodes, [])).toBeNull();
  });
});
