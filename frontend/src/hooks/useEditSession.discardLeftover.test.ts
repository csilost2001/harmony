/**
 * 「前回の編集の続き」の窓の「破棄して本体を読み込む」(#1762)。
 *
 * 原因: 破棄 (actions.discard) は、この画面が覚えている編集セッションにだけ向いていた。
 * 読み込み直した画面は、セッションを覚えていない (窓は、サーバの一覧で自分の Active なセッションを見つけて出る) ので、
 * 破棄の要求を 1 つも送らずに「アクティブでありません」で終わり、下書きが残って、開き直すとまた窓が出た。
 * 同じ画面で前のセッションを終えていると、その終わったセッションを破棄しようとして「Active 状態ではありません
 * (current: Discarded)」で断られていた。どちらも、画面には何も出なかった。
 *
 * いま: 覚えている Active なセッションが無ければ、サーバの一覧から自分の Active なセッションを探して破棄する。
 * すでに破棄済みなら、破棄できたものとして進む。ほかの理由の失敗は、理由を知らせに出す。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("../mcp/mcpBridge", () => ({
  mcpBridge: {
    request: vi.fn(),
    onBroadcast: vi.fn(() => () => undefined),
    getSessionId: vi.fn(() => "me"),
  },
}));
vi.mock("../utils/failureToast", () => ({ reportFailure: vi.fn() }));

import { useEditSession } from "./useEditSession";
import { mcpBridge } from "../mcp/mcpBridge";
import { reportFailure } from "../utils/failureToast";
import { __resetEndedEditSessionsForTest, isEditSessionEnded } from "../utils/draftUpdate";
import { rememberEditSessionOrigin } from "../utils/editSessionHints";

const request = mcpBridge.request as ReturnType<typeof vi.fn>;
const OPTS = { resourceType: "table" as const, resourceId: "cart-item" };

const participant = (who: string, role: "Edit" | "View") => ({ sessionId: who, role, joinedAt: "", lastActivityAt: "", displayLabel: who });
const session = (id: string, state: "Active" | "Discarded", who: string, extra: Record<string, ReturnType<typeof participant>> = {}) => ({
  id, resourceType: "table", resourceId: "cart-item", state,
  participants: { [who]: participant(who, "Edit"), ...extra },
  payload: null, sequence: 3, createdAt: "", expiresAt: "", saveHistory: [], lastActivityAt: "",
});

/** 一覧の応答: 自分の残った下書き・他人の編集中・自分の終わったもの */
const LIST = { sessions: [session("es-mine", "Active", "me"), session("es-other", "Active", "someone"), session("es-old", "Discarded", "me")] };

const discardCalls = () => request.mock.calls.filter((c) => c[0] === "editSession.discard").map((c) => (c[1] as { editSessionId: string }).editSessionId);

beforeEach(() => {
  sessionStorage.clear();
  request.mockReset();
  (reportFailure as ReturnType<typeof vi.fn>).mockClear();
  __resetEndedEditSessionsForTest();
});

describe("useEditSession の破棄: 読み込み直した画面の「前回の編集の続き」(#1762)", () => {
  it("成功: 覚えているセッションが無くても、自分の Active なセッションを破棄する (他人のもの・終わったものには送らない)", async () => {
    request.mockImplementation(async (method: string) => (method === "editSession.list" ? LIST : { discarded: true }));
    const { result } = renderHook(() => useEditSession(OPTS));
    await act(async () => { await result.current.discard(); });

    expect(request).toHaveBeenCalledWith("editSession.list", { resourceType: "table", resourceId: "cart-item" });
    expect(discardCalls()).toEqual(["es-mine"]);
    expect(isEditSessionEnded("es-mine")).toBe(true);
    expect(result.current.error).toBeNull();
    expect(result.current.mode.kind).toBe("readonly");
    expect(reportFailure).not.toHaveBeenCalled();
  });

  it("破棄済み: 相手のセッションがすでに破棄済みで断られても、破棄できたものとして進む (知らせを出さない)", async () => {
    request.mockImplementation(async (method: string) => {
      if (method === "editSession.list") return LIST;
      throw new Error("EditSession es-mine は Active 状態ではありません (current: Discarded)");
    });
    const { result } = renderHook(() => useEditSession(OPTS));
    await act(async () => { await result.current.discard(); });

    expect(discardCalls()).toEqual(["es-mine"]);
    expect(isEditSessionEnded("es-mine")).toBe(true);
    expect(result.current.error).toBeNull();
    expect(reportFailure).not.toHaveBeenCalled();
  });

  it("ほかの失敗: 理由を画面の知らせに出し、そのセッションへの下書きの送信は止めない", async () => {
    request.mockImplementation(async (method: string) => {
      if (method === "editSession.list") return LIST;
      throw new Error("接続が切れました");
    });
    const { result } = renderHook(() => useEditSession(OPTS));
    await act(async () => { await result.current.discard(); });

    expect(result.current.error?.message).toBe("接続が切れました");
    expect(reportFailure).toHaveBeenCalledTimes(1);
    expect((reportFailure as ReturnType<typeof vi.fn>).mock.calls[0][1]).toBe("編集の破棄");
    expect(isEditSessionEnded("es-mine")).toBe(false);
  });

  it("同じ画面で前のセッションを終えたあとでも、終わったセッションではなく、残っている自分のセッションを破棄する", async () => {
    request.mockImplementation(async (method: string) => {
      if (method === "editSession.create") return { editSession: session("es-old", "Active", "me") };
      if (method === "editSession.list") return LIST;
      return { discarded: true };
    });
    const { result } = renderHook(() => useEditSession(OPTS));
    await act(async () => { await result.current.startEditing(); });
    await act(async () => { await result.current.discard(); }); // 編集を終える (es-old)
    expect(discardCalls()).toEqual(["es-old"]);
    await act(async () => { await result.current.discard(); }); // 窓の「破棄して本体を読み込む」
    expect(discardCalls()).toEqual(["es-old", "es-mine"]);
    expect(result.current.error).toBeNull();
  });

  it("見ているだけ (View) で入っている、ほかの人の編集セッションには、破棄を送らない", async () => {
    request.mockImplementation(async (method: string) => (method === "editSession.list"
      ? { sessions: [session("es-theirs", "Active", "someone", { me: participant("me", "View") })] }
      : { discarded: true }));
    const { result } = renderHook(() => useEditSession(OPTS));
    await act(async () => { await result.current.discard(); });
    expect(discardCalls()).toEqual([]);
    expect(result.current.error).toBeNull();
    expect(reportFailure).not.toHaveBeenCalled();
  });

  it("自分の編集と、ほかの人の編集 (自分は見ているだけ) が両方あるとき、自分の分だけを捨てる", async () => {
    request.mockImplementation(async (method: string) => (method === "editSession.list"
      ? { sessions: [session("es-theirs", "Active", "someone", { me: participant("me", "View") }), session("es-mine", "Active", "me", { someone: participant("someone", "View") })] }
      : { discarded: true }));
    const { result } = renderHook(() => useEditSession(OPTS));
    await act(async () => { await result.current.discard(); });
    expect(discardCalls()).toEqual(["es-mine"]);
    expect(isEditSessionEnded("es-theirs")).toBe(false);
  });

  it("画面項目の窓の「破棄」は、同じ画面のデザインのページで編集中のセッションを捨てない", async () => {
    rememberEditSessionOrigin("es-design", "screen-layout");
    rememberEditSessionOrigin("es-items", "screen-items");
    request.mockImplementation(async (method: string) => (method === "editSession.list"
      ? { sessions: [session("es-design", "Active", "me"), session("es-items", "Active", "me")] }
      : { discarded: true }));
    const { result } = renderHook(() => useEditSession({ resourceType: "screen-item", resourceId: "cart", origin: "screen-items" }));
    await act(async () => { await result.current.discard(); });
    expect(discardCalls()).toEqual(["es-items"]);
    expect(isEditSessionEnded("es-design")).toBe(false);
  });

  it("作ったページを覚える: このページで作ったセッションだけが、あとで破棄の対象になる", async () => {
    request.mockImplementation(async (method: string) => {
      if (method === "editSession.create") return { editSession: session("es-new", "Active", "me") };
      if (method === "editSession.list") return { sessions: [session("es-new", "Active", "me"), session("es-design", "Active", "me")] };
      return { discarded: true };
    });
    const items = renderHook(() => useEditSession({ resourceType: "screen-item", resourceId: "cart", origin: "screen-items" }));
    await act(async () => { await items.result.current.startEditing(); });
    items.unmount();
    // 読み込み直した画面項目のページ (セッションを覚えていない)
    const again = renderHook(() => useEditSession({ resourceType: "screen-item", resourceId: "cart", origin: "screen-items" }));
    await act(async () => { await again.result.current.discard(); });
    expect(discardCalls()).toEqual(["es-new"]);
  });

  it("見ているだけで入っている (URL から入り直した) セッションを覚えていても、それは捨てず、自分のセッションだけを捨てる", async () => {
    const theirs = session("es-theirs", "Active", "someone", { me: participant("me", "View") });
    request.mockImplementation(async (method: string) => {
      if (method === "editSession.attachAsView") return { participant: participant("me", "View"), payload: { data: "相手の変更" }, sequence: 5 };
      if (method === "editSession.list") return { sessions: [theirs, session("es-mine", "Active", "me")] };
      return { discarded: true };
    });
    const { result } = renderHook(() => useEditSession(OPTS));
    await act(async () => { await result.current.attach("es-theirs"); });
    expect(result.current.mode.kind).toBe("viewer");
    await act(async () => { await result.current.discard(); });
    expect(discardCalls()).toEqual(["es-mine"]);
    // 見ているだけのまま、相手の内容を見続ける
    expect(result.current.mode.kind).toBe("viewer");
    expect(result.current.editSession?.state).toBe("Active");
  });
});
