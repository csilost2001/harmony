/**
 * 同じブラウザの 2 つのタブ (下書きの欄はタブで共有) で、片方のタブの操作が、もう片方の編集中の下書きを消さない・
 * 上書きしない (#1764 の指摘 3 と条件)。ブラウザなしの試験。
 * 消す道: 保存のあと・リセット・編集を終える (読み直し)・元に戻して変更なしに戻ったとき。書く道: 打つ
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useResourceEditor } from "./useResourceEditor";
import { _resetForTests as resetTabs, openTab, makeTabId } from "../store/tabStore";
import { draftOwner, loadDraft, loadTabDraft } from "../utils/draftStorage";

/** いま操作しているタブ (参加者の ID はタブごと) */
let currentTab = "tab-a";
vi.mock("../mcp/mcpBridge", () => ({
  mcpBridge: {
    onBroadcast: () => () => undefined,
    onStatusChange: () => () => undefined,
    request: async () => ({ mtime: null }),
    getSessionId: () => currentTab,
  },
}));

interface Doc { id: string; name: string }
const load = async (id: string): Promise<Doc> => ({ id, name: "原本" });
const save = async (): Promise<void> => undefined;
const mount = () => renderHook(() => useResourceEditor<Doc>({
  tabType: "table", mtimeKind: "table", draftKind: "table", id: "t1", load, save, broadcastName: "tableChanged", enableUndoKeyboard: false,
}));
const sharedName = () => loadDraft<Doc>("table", "t1")?.name;

/** 指定のタブとして操作する */
async function as<T>(tab: string, fn: () => T | Promise<T>): Promise<T> {
  currentTab = tab;
  let out!: T;
  await act(async () => { out = await fn(); });
  return out;
}

beforeEach(() => {
  resetTabs();
  localStorage.clear();
  openTab({ id: makeTabId("table", "t1"), type: "table", resourceId: "t1", label: "t" });
});

describe("2 つのタブ: タブ B の操作が、タブ A の編集中の下書きを消さない・上書きしない", () => {
  it("打つ・保存のあと・リセット・読み直し (編集を終える)・元に戻して変更なし のどれでも、A の下書きは残る", async () => {
    currentTab = "tab-a";
    const a = mount();
    await waitFor(() => expect(a.result.current.state).not.toBeNull());
    await as("tab-a", () => a.result.current.update((d) => { d.name = "A の変更"; }));
    expect(sharedName()).toBe("A の変更");
    expect(draftOwner("table", "t1")).toBe("tab-a");

    currentTab = "tab-b";
    const b = mount();
    await waitFor(() => expect(b.result.current.state).not.toBeNull());
    // B は、A の下書きを自分の中身として読み込まない
    expect(b.result.current.state?.name).toBe("原本");
    expect(b.result.current.isDirty).toBe(false);

    // 打つ: B の下書きは B の欄へ (A の欄を上書きしない)
    await as("tab-b", () => b.result.current.update((d) => { d.name = "B の変更"; }));
    expect(sharedName()).toBe("A の変更");
    expect(loadTabDraft<Doc>("table", "t1", "tab-b")?.name).toBe("B の変更");

    // 保存のあと: B の下書きだけを消す
    await as("tab-b", () => { b.result.current.beginSave(); });
    await as("tab-b", () => b.result.current.postSave());
    expect(b.result.current.isDirty).toBe(false);
    expect(loadTabDraft<Doc>("table", "t1", "tab-b")).toBeNull();
    expect(sharedName()).toBe("A の変更");

    // リセット
    await as("tab-b", () => b.result.current.update((d) => { d.name = "B の 2 回目"; }));
    await as("tab-b", () => b.result.current.handleReset());
    expect(sharedName()).toBe("A の変更");

    // 編集を終える (セッションを閉じて読み直す)
    await as("tab-b", () => b.result.current.reload());
    expect(sharedName()).toBe("A の変更");

    // 元に戻して、保存した中身と同じ (変更なし) に戻った
    await as("tab-b", () => b.result.current.update((d) => { d.name = "B の 3 回目"; }));
    await as("tab-b", () => b.result.current.undo());
    await waitFor(() => expect(b.result.current.isDirty).toBe(false));
    expect(sharedName()).toBe("A の変更");

    // A は、自分の下書きを読み、保存すれば自分で消せる
    expect(a.result.current.state?.name).toBe("A の変更");
    await as("tab-a", () => { a.result.current.beginSave(); });
    await as("tab-a", () => a.result.current.postSave());
    expect(sharedName()).toBeUndefined();
    expect(draftOwner("table", "t1")).toBeNull();
  });

  it("持ち主の無い下書き (この決まりの前の下書き) は、今までどおり、どのタブのものとしても扱う", async () => {
    localStorage.setItem("draft-table-t1", JSON.stringify({ id: "t1", name: "前からの下書き" }));
    currentTab = "tab-b";
    const b = mount();
    await waitFor(() => expect(b.result.current.state?.name).toBe("前からの下書き"));
    expect(b.result.current.isDirty).toBe(true);
  });
});
