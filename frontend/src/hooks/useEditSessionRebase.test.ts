/**
 * 「先に知らせて読む」の共通の部品 (#1775)。画面フローの画面が使う。
 * 読んでいる間に打ったら打った中身を残し、読んだ中身が前に読んだものと違うときだけ、元を忘れてもらう
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const h = vi.hoisted(() => ({ params: [] as unknown[] }));
vi.mock("../mcp/mcpBridge", () => ({ mcpBridge: { request: async (_m: string, p?: unknown) => { h.params.push(p); return { ok: true }; } } }));

import { useEditSessionRebase } from "./useEditSessionRebase";

const forgets = () => h.params.filter((p) => (p as { forget?: boolean }).forget === true).length;

beforeEach(() => { h.params.length = 0; });

describe("readRebased", () => {
  it("読む前に知らせ、打っていなければ読んだ中身を返す", async () => {
    const { result } = renderHook(() => useEditSessionRebase("es-1", true));
    const dirty = { current: false };
    let got: unknown;
    await act(async () => { got = await result.current.readRebased(async () => ({ v: 1 }), dirty); });
    expect(got).toEqual({ v: 1 });
    expect(h.params).toEqual([{ editSessionId: "es-1" }]);
  });

  it("読んでいる間に打った・読んだ中身が前と違う: null を返し (打った中身を残す)、元を忘れてもらう", async () => {
    const { result } = renderHook(() => useEditSessionRebase("es-1", true));
    const dirty = { current: false };
    await act(async () => { await result.current.readRebased(async () => ({ v: 1 }), dirty); });
    let got: unknown = "x";
    await act(async () => { got = await result.current.readRebased(async () => { dirty.current = true; return { v: 2 }; }, dirty); });
    expect(got).toBeNull();
    expect(forgets()).toBe(1);
  });

  it("読んでいる間に打った・読んだ中身が前と同じ: null を返し、知らせは送らない (余計な確認を出さない)", async () => {
    const { result } = renderHook(() => useEditSessionRebase("es-1", true));
    const dirty = { current: false };
    await act(async () => { await result.current.readRebased(async () => ({ v: 1 }), dirty); });
    let got: unknown = "x";
    await act(async () => { got = await result.current.readRebased(async () => { dirty.current = true; return { v: 1 }; }, dirty); });
    expect(got).toBeNull();
    expect(forgets()).toBe(0);
  });

  it("閲覧中は知らせない", async () => {
    const { result } = renderHook(() => useEditSessionRebase("es-1", false));
    await act(async () => { await result.current.readRebased(async () => ({ v: 1 }), { current: false }); });
    expect(h.params).toEqual([]);
  });
});
