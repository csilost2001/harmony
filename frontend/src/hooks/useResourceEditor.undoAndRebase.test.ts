/**
 * useResourceEditor (多くの編集画面が使う共通の部品) で、内容を失わないこと (#1775)。
 *
 * - 保存 → 元に戻す → 保存: 元に戻した内容が保存される (以前は元に戻しても「変更なし」のままで、保存できなかった)
 * - 保存 → 元に戻す → 開き直す: 元に戻した内容が下書きとして残り、変更ありのまま開く
 * - 元に戻して、保存した内容と同じになったら「変更なし」に戻る
 * - 開いただけ・読み直しただけでは「変更あり」にならない
 * - 編集中に読み直すときは、読む前に編集セッションの元の版を覚え直してもらい (editSession.rebase)、応答を待ってから読む
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";

const h = vi.hoisted(() => ({
  calls: [] as string[],
  params: [] as unknown[],
  rebaseGate: null as null | Promise<void>,
  handlers: new Map<string, Set<(d: unknown) => void>>(),
}));

vi.mock("../mcp/mcpBridge", () => ({
  mcpBridge: {
    onBroadcast(event: string, handler: (d: unknown) => void) {
      if (!h.handlers.has(event)) h.handlers.set(event, new Set());
      h.handlers.get(event)!.add(handler);
      return () => h.handlers.get(event)?.delete(handler);
    },
    onStatusChange(cb: (s: string) => void) { cb("disconnected"); return () => undefined; },
    request: async (method: string, params?: unknown) => {
      h.calls.push(method);
      h.params.push(params);
      if (method === "editSession.rebase") { if (h.rebaseGate) await h.rebaseGate; h.calls.push("rebase:done"); return { ok: true }; }
      return { mtime: null };
    },
  },
}));

import { useResourceEditor } from "./useResourceEditor";
import { _resetForTests as resetTabs, openTab, makeTabId, getTabs } from "../store/tabStore";
import { hasDraft, loadDraft } from "../utils/draftStorage";

interface Doc { id: string; name: string }

function mount(opts: { mode?: "editing" | "readonly"; sessionId?: string; load?: (id: string) => Promise<Doc | null> } = {}) {
  const load = opts.load ?? vi.fn(async (id: string) => { h.calls.push("load"); return { id, name: "保存した内容" }; });
  const save = vi.fn(async () => undefined);
  const hook = renderHook((p: { mode: "editing" | "readonly"; sid?: string }) => useResourceEditor<Doc>({
    tabType: "table", mtimeKind: "table", draftKind: "table", id: "t1", load, save,
    broadcastName: "tableChanged", broadcastIdField: "tableId", enableUndoKeyboard: false,
    viewerMode: p.mode, viewerEditSessionId: p.sid,
  }), { initialProps: { mode: opts.mode ?? "readonly", sid: opts.sessionId } });
  return { hook, load, save };
}

const tabDirty = () => getTabs().find((t) => t.id === makeTabId("table", "t1"))?.isDirty;

beforeEach(() => {
  resetTabs();
  localStorage.clear();
  h.calls.length = 0;
  h.params.length = 0;
  h.rebaseGate = null;
  h.handlers.clear();
  openTab({ id: makeTabId("table", "t1"), type: "table", resourceId: "t1", label: "テスト" });
});

describe("保存 → 元に戻す", () => {
  it("保存 → 元に戻す → 保存: 元に戻した内容が変更ありになり、保存される", async () => {
    const { hook, save } = mount();
    await waitFor(() => expect(hook.result.current.state).not.toBeNull());
    act(() => hook.result.current.update((d) => { d.name = "変更 1"; }));
    await act(async () => { await hook.result.current.handleSave(); });
    expect(hook.result.current.isDirty).toBe(false);

    act(() => hook.result.current.undo());
    await waitFor(() => expect(hook.result.current.isDirty).toBe(true));
    expect(hook.result.current.state?.name).toBe("保存した内容");
    expect(tabDirty()).toBe(true);
    expect(loadDraft<Doc>("table", "t1")?.name).toBe("保存した内容");

    await act(async () => { await hook.result.current.handleSave(); });
    expect(save).toHaveBeenLastCalledWith(expect.objectContaining({ name: "保存した内容" }));
    expect(hook.result.current.isDirty).toBe(false);
  });

  it("保存 → 元に戻す → 開き直す: 元に戻した内容が下書きとして残り、変更ありのまま開く", async () => {
    const first = mount();
    await waitFor(() => expect(first.hook.result.current.state).not.toBeNull());
    act(() => first.hook.result.current.update((d) => { d.name = "変更 1"; }));
    // 編集セッションの保存のあと (postSave) でも同じ
    await act(async () => { await first.hook.result.current.postSave(); });
    act(() => first.hook.result.current.undo());
    await waitFor(() => expect(first.hook.result.current.isDirty).toBe(true));
    first.hook.unmount();

    // 開き直す (サーバの原本は「変更 1」)
    const second = mount({ load: async (id) => ({ id, name: "変更 1" }) });
    await waitFor(() => expect(second.hook.result.current.state).not.toBeNull());
    expect(second.hook.result.current.state?.name).toBe("保存した内容");
    expect(second.hook.result.current.isDirty).toBe(true);
  });

  it("元に戻して、やり直して、保存した内容と同じになったら「変更なし」に戻る", async () => {
    const { hook } = mount();
    await waitFor(() => expect(hook.result.current.state).not.toBeNull());
    act(() => hook.result.current.update((d) => { d.name = "変更 1"; }));
    await act(async () => { await hook.result.current.postSave(); });
    act(() => hook.result.current.undo());
    await waitFor(() => expect(hook.result.current.isDirty).toBe(true));
    act(() => hook.result.current.redo());
    await waitFor(() => expect(hook.result.current.isDirty).toBe(false));
    expect(hasDraft("table", "t1")).toBe(false);
    expect(tabDirty()).toBe(false);
  });
});

describe("開いただけ・読み直しただけでは変更ありにならない", () => {
  it("開いただけ", async () => {
    const { hook } = mount();
    await waitFor(() => expect(hook.result.current.state).not.toBeNull());
    expect(hook.result.current.isDirty).toBe(false);
    expect(hasDraft("table", "t1")).toBe(false);
  });

  it("読み直しただけ (変更の通知・「読み直す」・編集の開始)", async () => {
    const { hook } = mount();
    await waitFor(() => expect(hook.result.current.state).not.toBeNull());
    await act(async () => { h.handlers.get("tableChanged")?.forEach((fn) => fn({ tableId: "t1" })); });
    await act(async () => { await hook.result.current.handleReset(); });
    await act(async () => { await hook.result.current.reload(); });
    hook.rerender({ mode: "editing", sid: "es-1" });
    await waitFor(() => expect(h.calls).toContain("editSession.rebase"));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(hook.result.current.isDirty).toBe(false);
    expect(hasDraft("table", "t1")).toBe(false);
    expect(tabDirty()).toBe(false);
  });
});

describe("編集中の読み直しは、読む前に元の版を覚え直してもらう", () => {
  it("rebase の応答を待ってから読む (応答の前に読まない)", async () => {
    const { hook } = mount({ mode: "editing", sessionId: "es-1" });
    await waitFor(() => expect(hook.result.current.state).not.toBeNull());
    let open: () => void = () => undefined;
    h.rebaseGate = new Promise<void>((r) => { open = r; });
    h.calls.length = 0;
    let done = false;
    act(() => { void hook.result.current.handleReset().then(() => { done = true; }); });
    await new Promise((r) => setTimeout(r, 30));
    expect(h.calls).toEqual(["editSession.rebase"]); // まだ読んでいない
    expect(done).toBe(false);
    await act(async () => { open(); await new Promise((r) => setTimeout(r, 30)); });
    expect(h.calls.slice(0, 3)).toEqual(["editSession.rebase", "rebase:done", "load"]);
    expect(done).toBe(true);
  });

  it("下書きがあるとき (前の原本から作った編集を続ける) の読み直しでは、元を覚え直さない", async () => {
    const { hook } = mount({ mode: "editing", sessionId: "es-1" });
    await waitFor(() => expect(hook.result.current.state).not.toBeNull());
    act(() => hook.result.current.update((d) => { d.name = "打ちかけ"; }));
    h.calls.length = 0;
    await act(async () => { await hook.result.current.reload(); });
    expect(h.calls).not.toContain("editSession.rebase");
    expect(hook.result.current.state?.name).toBe("打ちかけ");
  });

  it("閲覧中の読み直しでは知らせない", async () => {
    const { hook } = mount();
    await waitFor(() => expect(hook.result.current.state).not.toBeNull());
    await act(async () => { await hook.result.current.handleReset(); });
    expect(h.calls).not.toContain("editSession.rebase");
  });
});

describe("読み直しの間に打ったとき (編集を始めた直後など)", () => {
  const forgets = () => h.params.filter((p) => (p as { forget?: boolean } | undefined)?.forget === true).length;

  async function typeDuringLoad(serverName: string) {
    let finish: (d: Doc) => void = () => undefined;
    let first = true;
    const load = vi.fn((id: string) => {
      if (first) { first = false; return Promise.resolve({ id, name: "保存した内容" }); }
      return new Promise<Doc>((r) => { finish = r; });
    });
    const { hook } = mount({ mode: "editing", sessionId: "es-1", load });
    await waitFor(() => expect(hook.result.current.state?.name).toBe("保存した内容"));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2)); // 編集を始めたときの読み直し (まだ届かない)
    h.params.length = 0;
    act(() => hook.result.current.update((d) => { d.name = "打った内容"; })); // 読んでいる間に打つ
    await act(async () => { finish({ id: "t1", name: serverName }); await new Promise((r) => setTimeout(r, 30)); });
    return hook;
  }

  it("読んだ原本が前と違う (AI が書いた): 打った中身を残し、元を忘れてもらう (次の保存を上書き確認にする)", async () => {
    const hook = await typeDuringLoad("AI の変更");
    expect(hook.result.current.state?.name).toBe("打った内容");
    expect(hook.result.current.isDirty).toBe(true);
    expect(forgets()).toBe(1);
  });

  it("読んだ原本が前と同じ: 打った中身を残し、余計な確認のもとになる知らせは送らない", async () => {
    const hook = await typeDuringLoad("保存した内容");
    expect(hook.result.current.state?.name).toBe("打った内容");
    expect(forgets()).toBe(0);
  });

  it("打った変更は「元に戻す」で戻せる (読み直しが、履歴を消さない)。やり直しもできる", async () => {
    const hook = await typeDuringLoad("保存した内容");
    expect(hook.result.current.canUndo).toBe(true); // 直す前: 打った中身は残るが、履歴だけが消えて押せなかった
    act(() => hook.result.current.undo());
    await waitFor(() => expect(hook.result.current.state?.name).toBe("保存した内容"));
    await waitFor(() => expect(hook.result.current.isDirty).toBe(false));
    act(() => hook.result.current.redo());
    await waitFor(() => expect(hook.result.current.state?.name).toBe("打った内容"));
    await waitFor(() => expect(hook.result.current.isDirty).toBe(true));
  });

  it("読んだ原本が前と違うときに元に戻しても、変更ありのまま (原本と同じと取り違えない)", async () => {
    const hook = await typeDuringLoad("AI の変更");
    expect(hook.result.current.canUndo).toBe(true);
    act(() => hook.result.current.undo());
    await waitFor(() => expect(hook.result.current.state?.name).toBe("保存した内容"));
    expect(hook.result.current.isDirty).toBe(true);
  });
});
