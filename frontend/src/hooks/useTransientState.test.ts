import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTransientState } from "./useTransientState";

describe("useTransientState", () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("出してから、決めた時間で元に戻る", () => {
    const { result } = renderHook(() => useTransientState<"idle" | "copied">("idle", 2000));
    act(() => result.current[1]("copied"));
    act(() => { vi.advanceTimersByTime(1999); });
    expect(result.current[0]).toBe("copied");
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current[0]).toBe("idle");
  });

  it("続けて出すと数え直す (2 回目が早く消えない)", () => {
    const { result } = renderHook(() => useTransientState<boolean>(false, 2000));
    act(() => result.current[1](true));
    act(() => { vi.advanceTimersByTime(1500); });
    act(() => result.current[1](true));
    act(() => { vi.advanceTimersByTime(1500); });
    expect(result.current[0]).toBe(true);
    act(() => { vi.advanceTimersByTime(500); });
    expect(result.current[0]).toBe(false);
  });

  it("最初の値を渡すと、すぐ消えてタイマーも残らない", () => {
    const { result } = renderHook(() => useTransientState<boolean>(false, 2000));
    act(() => result.current[1](true));
    act(() => result.current[1](false));
    expect(result.current[0]).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("閉じるとタイマーが残らず、閉じたあとに出しても始まらない", () => {
    const { result, unmount } = renderHook(() => useTransientState<boolean>(false, 2000));
    act(() => result.current[1](true));
    unmount();
    expect(vi.getTimerCount()).toBe(0);
    result.current[1](true);
    expect(vi.getTimerCount()).toBe(0);
  });
});
