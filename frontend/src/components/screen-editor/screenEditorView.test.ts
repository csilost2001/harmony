/**
 * 画面の設計の切り替えの道と、?session= の行き先 (#1768 仕様 2.1・2.7.1)
 */
import { describe, it, expect, beforeEach } from "vitest";
import { swapViewPath } from "./screenEditorView";
import { resolveSessionParam, urlIsForScreen } from "./useScreenEditorHost";
import { rememberEditSessionOrigin } from "../../utils/editSessionHints";

describe("swapViewPath", () => {
  it("道だけを置き換え、問い合わせ (?session=) と # は残す", () => {
    expect(swapViewPath("/w/ws1/screen/design/cart", "?session=es1", "#item=name", "items")).toBe("/w/ws1/screen/items/cart?session=es1#item=name");
    expect(swapViewPath("/w/ws1/screen/items/cart", "", "", "design")).toBe("/w/ws1/screen/design/cart");
  });
});

describe("urlIsForScreen", () => {
  it("いつも開いておくタブのうち、URL が指す画面のタブだけが ?session= を使う (ハイフンを含む ID でも取り違えない)", () => {
    expect(urlIsForScreen("/w/ws1/screen/items/items-search", "items-search")).toBe(true);
    expect(urlIsForScreen("/w/ws1/screen/design/search", "items-search")).toBe(false);
    expect(urlIsForScreen("/w/ws1/table/edit/cart", "cart")).toBe(false);
  });
});

describe("resolveSessionParam (?session= の行き先)", () => {
  beforeEach(() => sessionStorage.clear());
  const me = "me";
  it("見つからない・終わったセッションは開かない", () => {
    expect(resolveSessionParam("x", [], me)).toEqual({ attach: false, reason: "ended" });
    expect(resolveSessionParam("x", [{ id: "x", state: "Discarded", participants: {} }], me)).toEqual({ attach: false, reason: "ended" });
  });
  it("自分の前の版のセッションは、見る人として入らず、前の版の続きの引き継ぎに任せる", () => {
    rememberEditSessionOrigin("old", "screen-items");
    expect(resolveSessionParam("old", [{ id: "old", state: "Active", participants: { me: { role: "Edit" } } }], me)).toEqual({ attach: false, reason: "own-legacy" });
  });
  it("新しい形の自分のセッション・ほかの人のセッションは、今と同じく入る", () => {
    rememberEditSessionOrigin("new", "screen");
    expect(resolveSessionParam("new", [{ id: "new", state: "Active", participants: { me: { role: "Edit" } } }], me)).toEqual({ attach: true });
    expect(resolveSessionParam("other", [{ id: "other", state: "Active", participants: { someone: { role: "Edit" } } }], me)).toEqual({ attach: true });
  });
});
