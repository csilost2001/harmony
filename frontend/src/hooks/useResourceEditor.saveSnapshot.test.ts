/**
 * 保存の直後に打った変更を失わない (#1764 の 5)。
 * 下書きを消し「保存済み」にするのは、保存した中身 (beginSave で覚えたもの) と今の中身が同じときだけ。
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useResourceEditor } from "./useResourceEditor";
import { _resetForTests as resetTabs, openTab, makeTabId } from "../store/tabStore";
import { loadDraft, saveDraft } from "../utils/draftStorage";

vi.mock("../mcp/mcpBridge", () => ({
  mcpBridge: {
    onBroadcast: () => () => undefined,
    onStatusChange: () => () => undefined,
    request: async () => ({ mtime: null }),
  },
}));

interface Doc { id: string; name: string; note?: string }

const load = async (id: string): Promise<Doc> => ({ id, name: "原本" });
const save = async (): Promise<void> => undefined;

function mount() {
  return renderHook(() => useResourceEditor<Doc>({
    tabType: "table", mtimeKind: "table", draftKind: "table", id: "t1",
    load,
    save,
    broadcastName: "tableChanged", enableUndoKeyboard: false,
  }));
}

beforeEach(() => {
  resetTabs();
  localStorage.clear();
  openTab({ id: makeTabId("table", "t1"), type: "table", resourceId: "t1", label: "t" });
});

describe("保存した中身と今の中身 (#1764 の 5)", () => {
  it("同じなら保存済み: 変更なしになり、下書きを消す", async () => {
    const hook = mount();
    await waitFor(() => expect(hook.result.current.state).not.toBeNull());
    act(() => hook.result.current.update((d) => { d.name = "保存する"; }));
    act(() => { hook.result.current.beginSave(); });
    await act(async () => { await hook.result.current.postSave(); });
    expect(hook.result.current.isDirty).toBe(false);
    expect(hook.result.current.hasUnsavedChanges()).toBe(false);
    expect(loadDraft("table", "t1")).toBeNull();
    expect(hook.result.current.baseline?.name).toBe("保存する");
  });

  it("保存を押してから応答までの間に打った: 保存済みと扱わず、今の中身を下書きに残す。元 (変更点の基準) は保存した中身", async () => {
    const hook = mount();
    await waitFor(() => expect(hook.result.current.state).not.toBeNull());
    act(() => hook.result.current.update((d) => { d.name = "保存する"; }));
    act(() => { hook.result.current.beginSave(); });
    act(() => hook.result.current.update((d) => { d.note = "応答の前に打った"; }));
    await act(async () => { await hook.result.current.postSave(); });
    expect(hook.result.current.isDirty).toBe(true);
    expect(hook.result.current.hasUnsavedChanges()).toBe(true);
    expect(loadDraft<Doc>("table", "t1")?.note).toBe("応答の前に打った");
    expect(hook.result.current.baseline).toEqual({ id: "t1", name: "保存する" });
  });

  it("保存した中身を渡したとき (改名の前の保存など) も同じ判断", async () => {
    const hook = mount();
    await waitFor(() => expect(hook.result.current.state).not.toBeNull());
    act(() => hook.result.current.update((d) => { d.name = "打ち続けた"; }));
    await act(async () => { await hook.result.current.postSave({ id: "t1", name: "保存した" }); });
    expect(hook.result.current.isDirty).toBe(true);
    expect(loadDraft<Doc>("table", "t1")?.name).toBe("打ち続けた");
  });

  it("同じブラウザの別のタブが同じ下書きの欄に書いた別の中身は、保存しても消さない", async () => {
    const hook = mount();
    await waitFor(() => expect(hook.result.current.state).not.toBeNull());
    act(() => hook.result.current.update((d) => { d.name = "このタブの変更"; }));
    act(() => { hook.result.current.beginSave(); });
    saveDraft("table", "t1", { id: "t1", name: "別のタブの変更" }); // 別のタブが、あとから書いた
    await act(async () => { await hook.result.current.postSave(); });
    expect(hook.result.current.isDirty).toBe(false);
    expect(loadDraft<Doc>("table", "t1")?.name).toBe("別のタブの変更");
  });
});
