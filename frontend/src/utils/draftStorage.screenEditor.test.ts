/**
 * 画面の下書きの名前 (#1768 仕様 4.2。U-3 の「下書きの名前」)。新しい種類はハイフンの無い `screenEditor`。
 * 前の版の 2 つの名前 (`draft-screen-layout-<ID>`・`draft-screen-items-<ID>`) は、一覧で種類を読み違えない。
 * ID がハイフンを含む画面どうし (`search` と `items-search`) で取り違えない。
 */
import { describe, it, expect, beforeEach } from "vitest";
import { draftSavedAt, listAllDrafts, loadDraft, saveDraft } from "./draftStorage";

beforeEach(() => localStorage.clear());

describe("画面の下書きの名前", () => {
  it("新しい下書きと前の版の 2 つの下書きは、ID がハイフンを含む画面どうしでも取り違えない", () => {
    saveDraft("screenEditor", "items-search", { a: 1 });
    saveDraft("screen-items", "search", { b: 2 });
    saveDraft("screen-layout", "items-search", { c: 3 });
    expect(loadDraft("screenEditor", "items-search")).toEqual({ a: 1 });
    expect(loadDraft("screen-items", "search")).toEqual({ b: 2 });
    const list = listAllDrafts().map((d) => `${d.kind}|${d.id}`).sort();
    expect(list).toEqual(["screen-items|search", "screen-layout|items-search", "screenEditor|items-search"]);
  });

  it("新しい下書きは、書いた時刻を別の名前に残す (一覧には数えない)。前の版の下書きには時刻が無い", () => {
    saveDraft("screenEditor", "cart", { a: 1 });
    expect(draftSavedAt("screenEditor", "cart")).toMatch(/^\d{4}-/);
    saveDraft("screen-items", "cart", { b: 1 });
    expect(draftSavedAt("screen-items", "cart")).toBeNull();
    expect(listAllDrafts().some((d) => d.key.startsWith("harmony.draftSavedAt"))).toBe(false);
  });
});
