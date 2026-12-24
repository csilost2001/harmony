/**
 * 直す前の版の画面の編集の続きの引き継ぎ (#1768 仕様 4.4。U-3 の hook の分)。
 *
 * - まとめる前の 2 つのタブ (デザイン・項目定義) が別々に持っていた変更は、どちらも候補に出し、自動では選ばない (選ぶ窓)
 * - 続けても、前の版の下書きは消さない (前の版の画面へ戻しても・別のタブで開いたままでも残る)。新しい画面で保存が済むか、
 *   人が捨てるまで残す。引き継ぎ済みの中身は、次に開いたときに候補に出さない
 * - 選ばなかった方で、中身がサーバにだけあるものは、このブラウザの前の版の下書きの名前に写す
 * - 続きを作ったあとに原本が変わっていたら、続ける前に知らせる
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act, waitFor } from "@testing-library/react";

vi.mock("../../mcp/mcpBridge", () => ({
  mcpBridge: {
    request: vi.fn(),
    onBroadcast: vi.fn(() => () => undefined),
    getSessionId: vi.fn(() => "me"),
  },
}));
vi.mock("../../utils/failureToast", () => ({ reportFailure: vi.fn() }));
vi.mock("../../utils/toast", () => ({ showToast: vi.fn() }));

import { useLegacyScreenDrafts, adoptedLegacyHashes, SCREEN_EDITOR_DRAFT_KIND } from "./useLegacyScreenDrafts";
import { mcpBridge } from "../../mcp/mcpBridge";
import { rememberEditSessionOrigin, editSessionOrigin } from "../../utils/editSessionHints";
import { loadDraft, saveDraft } from "../../utils/draftStorage";
import { __resetEndedEditSessionsForTest } from "../../utils/draftUpdate";

const request = mcpBridge.request as ReturnType<typeof vi.fn>;

const original = {
  screenId: "s1", updatedAt: "2026-12-01T00:00:00.000Z",
  items: [{ id: "name", label: "氏名", type: "string" }],
  layout: { version: 1, nodes: [{ id: "h", type: "heading", props: { text: "顧客" } }] },
};
const withLabel = (label: string, updatedAt = original.updatedAt) => ({ ...structuredClone(original), updatedAt, items: [{ id: "name", label, type: "string" }] });
const withHeading = (text: string) => { const d = structuredClone(original); d.layout.nodes[0].props.text = text; return d; };

function setList(sessions: unknown[]) {
  request.mockImplementation(async (method: string) => {
    if (method === "editSession.list") return { sessions };
    if (method === "editSession.discard") return { discarded: true };
    return null;
  });
}
const ownSession = (id: string, payload: unknown) => ({
  id, resourceType: "screen-item", resourceId: "s1", state: "Active", sequence: 3, saveHistory: [],
  participants: { me: { role: "Edit" } }, payload, lastActivityAt: "2026-12-21T09:12:00.000Z",
});

function render(over: Partial<Parameters<typeof useLegacyScreenDrafts>[0]> = {}) {
  const startEditing = vi.fn(async () => undefined);
  const attach = vi.fn(async () => undefined);
  const reset = vi.fn(async () => undefined);
  const h = renderHook(() => useLegacyScreenDrafts({ screenId: "s1", enabled: true, readonly: true, getOriginal: () => original, startEditing, attach, reset, ...over }));
  return { ...h, startEditing, attach, reset };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  request.mockReset();
  __resetEndedEditSessionsForTest();
});

describe("useLegacyScreenDrafts", () => {
  it("2 つのタブが別々に持っていた変更 (デザイン・項目定義) は、どちらも候補に出し、自動では選ばず選ぶ窓を出す", async () => {
    setList([]);
    saveDraft("screen-layout", "s1", withHeading("デザインで直した"));
    saveDraft("screen-items", "s1", withLabel("項目定義で直した"));
    const { result, startEditing, attach } = render();
    await waitFor(() => expect(result.current.candidates).toHaveLength(2));
    expect(result.current.choosing).toBe(true);
    expect(startEditing).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
  });

  it("続けても前の版の下書きは消さない。新しい下書きに写し、引き継ぎ済みにする (次に開いても候補に出さない)", async () => {
    setList([]);
    const d = withLabel("項目定義で直した");
    saveDraft("screen-items", "s1", d);
    const { result, startEditing, unmount } = render();
    await waitFor(() => expect(result.current.candidates).toHaveLength(1));
    await act(async () => { await result.current.continueWith(result.current.candidates[0]); });
    expect(startEditing).toHaveBeenCalled();
    expect(loadDraft(SCREEN_EDITOR_DRAFT_KIND, "s1")).toEqual(d);
    expect(loadDraft("screen-items", "s1")).toEqual(d); // 前の版の下書きは残る
    unmount();
    const again = render();
    await waitFor(() => expect(request).toHaveBeenCalled());
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(again.result.current.candidates).toEqual([]);
    expect(loadDraft("screen-items", "s1")).toEqual(d);
  });

  it("新しい画面で保存が済んだら、引き継いだ中身の前の版の下書きと、同じ中身の前の版のセッションを片づける。引き継いでいない下書きは残す", async () => {
    const d = withLabel("引き継ぐ");
    rememberEditSessionOrigin("old-items", "screen-items");
    setList([ownSession("old-items", d)]);
    saveDraft("screen-items", "s1", d);
    saveDraft("screen-layout", "s1", withHeading("残す"));
    const { result } = render();
    await waitFor(() => expect(result.current.candidates).toHaveLength(2));
    const pick = result.current.candidates.find((c) => c.label.startsWith("項目定義"))!;
    await act(async () => { await result.current.continueWith(pick); });
    expect(editSessionOrigin("old-items")).toBe("screen"); // 入り直したセッションは新しい形の印
    // 保存が済む前は消えない
    expect(loadDraft("screen-items", "s1")).toEqual(d);
    // ほかの前の版のセッション (同じ中身) は保存が済んでから閉じる
    rememberEditSessionOrigin("old-dup", "screen-layout");
    setList([ownSession("old-dup", d)]);
    await act(async () => { await result.current.onSaved(); });
    expect(loadDraft("screen-items", "s1")).toBeNull();
    expect(loadDraft("screen-layout", "s1")).toEqual(withHeading("残す"));
    expect(request.mock.calls.filter((c) => c[0] === "editSession.discard").map((c) => (c[1] as { editSessionId: string }).editSessionId)).toEqual(["old-dup"]);
    expect(adoptedLegacyHashes("s1").size).toBe(0);
  });

  it("選ばなかった候補で、中身がサーバにだけあるものは、このブラウザの前の版の下書きの名前に写す", async () => {
    rememberEditSessionOrigin("old-layout", "screen-layout");
    setList([ownSession("old-layout", withHeading("サーバにだけある"))]);
    saveDraft("screen-items", "s1", withLabel("ブラウザの分"));
    const { result } = render();
    await waitFor(() => expect(result.current.candidates).toHaveLength(2));
    const local = result.current.candidates.find((c) => c.sources.some((s) => s.kind === "local"))!;
    await act(async () => { await result.current.continueWith(local); });
    expect(loadDraft("screen-layout", "s1")).toEqual(withHeading("サーバにだけある"));
    expect(result.current.candidates).toHaveLength(1);
  });

  it("中身が原本と同じものは黙って片づける (このブラウザの下書き・自分のセッション)。別のタブの欄は消さない", async () => {
    rememberEditSessionOrigin("same", "screen-items");
    setList([ownSession("same", structuredClone(original))]);
    saveDraft("screen-layout", "s1", structuredClone(original));
    localStorage.setItem("harmony.tabDraft:tab-b:screen-items:s1", JSON.stringify(structuredClone(original)));
    const { result } = render();
    await waitFor(() => expect(request.mock.calls.some((c) => c[0] === "editSession.discard")).toBe(true));
    expect(result.current.candidates).toEqual([]);
    expect(loadDraft("screen-layout", "s1")).toBeNull();
    expect(localStorage.getItem("harmony.tabDraft:tab-b:screen-items:s1")).not.toBeNull();
  });

  it("続きを作ったあとに原本が変わっていたら、続ける前に知らせる。やめれば何もしない", async () => {
    setList([]);
    saveDraft("screen-items", "s1", withLabel("古い元から", "2026-11-01T00:00:00.000Z"));
    const { result, startEditing } = render();
    await waitFor(() => expect(result.current.candidates).toHaveLength(1));
    act(() => { result.current.requestContinue(result.current.candidates[0]); });
    expect(result.current.baseWarning).toMatchObject({ draftBase: "2026-11-01T00:00:00.000Z", current: original.updatedAt });
    expect(startEditing).not.toHaveBeenCalled();
    act(() => { result.current.cancelBaseWarning(); });
    expect(result.current.baseWarning).toBeNull();
    expect(loadDraft("screen-items", "s1")).not.toBeNull();
    act(() => { result.current.requestContinue(result.current.candidates[0]); });
    await act(async () => { result.current.confirmBaseWarning(); await new Promise((r) => setTimeout(r, 10)); });
    expect(startEditing).toHaveBeenCalled();
  });

  it("捨てるは、利用者が選んだ候補の出どころだけを消す", async () => {
    setList([]);
    saveDraft("screen-layout", "s1", withHeading("捨てる"));
    saveDraft("screen-items", "s1", withLabel("残す"));
    const { result, reset } = render();
    await waitFor(() => expect(result.current.candidates).toHaveLength(2));
    const layout = result.current.candidates.find((c) => c.label.startsWith("デザイン"))!;
    await act(async () => { await result.current.discard(layout); });
    expect(loadDraft("screen-layout", "s1")).toBeNull();
    expect(loadDraft("screen-items", "s1")).toEqual(withLabel("残す"));
    expect(reset).toHaveBeenCalled();
  });

  it("新しい画面の保存していない変更 (新しい形の下書き) があるときは、前の版の続きで上書きせず、知らせて止める", async () => {
    setList([]);
    saveDraft("screen-items", "s1", withLabel("前の版の変更"));
    saveDraft(SCREEN_EDITOR_DRAFT_KIND, "s1", withLabel("新しい画面で打った変更"));
    const { result, startEditing, attach } = render();
    await waitFor(() => expect(result.current.candidates).toHaveLength(1));
    await act(async () => { await result.current.continueWith(result.current.candidates[0]); });
    expect(loadDraft(SCREEN_EDITOR_DRAFT_KIND, "s1")).toEqual(withLabel("新しい画面で打った変更"));
    expect(loadDraft("screen-items", "s1")).toEqual(withLabel("前の版の変更"));
    expect(startEditing).not.toHaveBeenCalled();
    expect(attach).not.toHaveBeenCalled();
    expect(adoptedLegacyHashes("s1").size).toBe(0);
    expect(result.current.candidates).toHaveLength(1);
  });

  it("引き継いだ編集を保存せずに捨てたら、引き継ぎ済みの印を外し、前の版の下書きを候補に戻す (消えない・捨てられる)", async () => {
    setList([]);
    const d = withLabel("引き継いで捨てる");
    saveDraft("screen-items", "s1", d);
    const { result } = render();
    await waitFor(() => expect(result.current.candidates).toHaveLength(1));
    await act(async () => { await result.current.continueWith(result.current.candidates[0]); });
    expect(result.current.candidates).toEqual([]);
    expect(adoptedLegacyHashes("s1").size).toBe(1);
    // 編集を終える (破棄): 新しい形の下書きは捨てられ、印を外す → 前の版の下書きが候補に戻る
    localStorage.removeItem(`draft-${SCREEN_EDITOR_DRAFT_KIND}-s1`);
    await act(async () => { result.current.onDiscarded(); });
    await waitFor(() => expect(result.current.candidates).toHaveLength(1));
    expect(adoptedLegacyHashes("s1").size).toBe(0);
    expect(loadDraft("screen-items", "s1")).toEqual(d);
  });
});
