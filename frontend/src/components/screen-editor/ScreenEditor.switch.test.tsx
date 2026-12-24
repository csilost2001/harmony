/**
 * 表示を切り替える前・保存の前に、打ちかけの欄を確定させる (#1768 仕様 4.7 の X-13。U-4。の部品の試験の分)。
 *
 * 見えない方の表示は外す (同じ欄が 2 つにならない) ので、外す前に欄から出たのと同じにしないと、欄から出たときの処理
 * (項目の ID の改名と、同じ画面の参照の付け替え・元に戻すの履歴への 1 つの積み) が行われないまま消える。
 * jsdom では、外した欄に blur が届かない (ブラウザでも届かないことがある) ので、確定させる処理を外すと、この試験は落ちる。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, fireEvent, act, cleanup } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useEffect, useState, useSyncExternalStore } from "react";

vi.mock("../../mcp/mcpBridge", () => ({
  mcpBridge: {
    on: vi.fn(), off: vi.fn(), send: vi.fn(),
    isConnected: () => false,
    getSessionId: () => "test-session-id",
    startWithoutEditor: vi.fn(),
    onStatusChange: vi.fn().mockReturnValue(() => {}),
    onBroadcast: vi.fn().mockReturnValue(() => {}),
    request: vi.fn().mockResolvedValue(null),
    getExtensions: vi.fn().mockResolvedValue({}),
    onExtensionsChanged: vi.fn().mockReturnValue(() => {}),
  },
}));
vi.mock("../../store/flowStore", () => ({ loadProject: vi.fn().mockResolvedValue({ screens: [{ id: "test-screen-id", name: "テスト画面" }] }) }));
vi.mock("../../store/conventionsStore", () => ({ loadConventions: vi.fn().mockResolvedValue(null) }));
vi.mock("../../store/processFlowStore", () => ({ listProcessFlows: vi.fn().mockResolvedValue([]) }));
vi.mock("../../store/tableStore", () => ({ listTables: vi.fn().mockResolvedValue([]), loadTable: vi.fn().mockResolvedValue(null), loadAllTables: vi.fn().mockResolvedValue([]) }));
vi.mock("../../store/viewStore", () => ({ listViews: vi.fn().mockResolvedValue([]), loadView: vi.fn().mockResolvedValue(null), loadAllViews: vi.fn().mockResolvedValue([]) }));
vi.mock("../../store/genericDefinitionStore", () => ({ listGenericDefinitions: vi.fn().mockResolvedValue([]) }));
vi.mock("../../store/layoutComponentStore", () => ({ useLayoutComponents: () => ({ components: [], loaded: true, reload: async () => {} }) }));
vi.mock("../../store/screenItemsStore", () => ({
  loadScreenItems: vi.fn(),
  saveScreenItems: vi.fn().mockResolvedValue(undefined),
  createEmptyScreenItems: vi.fn(),
}));
vi.mock("../../schemas/loadExtensions", () => ({ loadExtensionsFromBundle: vi.fn().mockReturnValue({ extensions: {} }) }));
vi.mock("../../schemas/conventionsValidator", () => ({ checkScreenItemConventionReferences: vi.fn().mockReturnValue([]) }));
vi.mock("../editing/ResumeOrDiscardDialog", () => ({ ResumeOrDiscardDialog: () => null }));
vi.mock("../screen-items/ScreenItemCandidatesModal", () => ({ ScreenItemCandidatesModal: () => null }));
vi.mock("../../utils/toast", async (orig) => ({ ...(await orig<typeof import("../../utils/toast")>()), showToast: vi.fn() }));

// デザインの表示は、1 つの編集 (host) の中身を出すだけの代わりにする (表で見るで打った値が届くかを見る)
vi.mock("../screen-layout/ScreenLayoutDesigner", () => ({
  ScreenLayoutDesigner: ({ host, viewSwitch }: { host: { doc: { items: Array<{ id: string; label: string }>; layout?: { nodes: Array<{ children?: Array<{ itemRef?: string }> }> } } | null; undo: () => void; canUndo: boolean }; viewSwitch: React.ReactNode }) => (
    <div data-testid="designer-stub">
      {viewSwitch}
      <span data-testid="stub-ids">{host.doc?.items.map((i) => i.id).join(",")}</span>
      <span data-testid="stub-labels">{host.doc?.items.map((i) => i.label).join(",")}</span>
      <span data-testid="stub-ref">{host.doc?.layout?.nodes[0]?.children?.[0]?.itemRef}</span>
      <button type="button" data-testid="stub-undo" disabled={!host.canUndo} onClick={host.undo}>戻す</button>
    </div>
  ),
}));

import { ScreenEditor } from "./ScreenEditor";
import { __setRefsCheckTimeoutForTest } from "../screen-items/refsCheckTimeout";
import { showToast } from "../../utils/toast";
import { mcpBridge } from "../../mcp/mcpBridge";
import { loadScreenItems } from "../../store/screenItemsStore";
import { getTabs, openTab, subscribe, _resetForTests } from "../../store/tabStore";

type Doc = Awaited<ReturnType<typeof loadScreenItems>>;

function original(): Doc {
  return {
    screenId: "test-screen-id",
    updatedAt: "2026-01-01T00:00:00Z",
    items: [
      { id: "customerId", label: "顧客ID", type: "string" },
      { id: "search", label: "検索", type: "string" },
    ],
    layout: { version: 1, nodes: [{ id: "form", type: "form", children: [{ id: "f1", type: "field", itemRef: "customerId" }, { id: "f2", type: "button", itemRef: "search" }] }] },
  } as unknown as Doc;
}

let calls: Array<{ method: string; params: unknown }>;
/** 項目 ID の参照の確かめの答え (遅らせる時間と、参照の数) */
let refsReply: { delayMs: number; totalRefs: number; fail?: "reject" | "never" } = { delayMs: 0, totalRefs: 0 };
function setBridge() {
  const handlers: Record<string, (p: unknown) => unknown> = {
    "editSession.list": () => ({ sessions: [] }),
    "editSession.create": () => ({ editSession: { id: "es-1", resourceType: "screen-item", resourceId: "test-screen-id", state: "Active", participants: { "test-session-id": { role: "Edit" } }, sequence: 0, payload: null } }),
    "editSession.save": () => ({ ok: true }),
    "editSession.update": () => ({ sequence: 1 }),
    "editSession.rebase": () => ({ ok: true }),
    checkScreenItemRefs: () => refsReply.fail === "never" ? new Promise(() => undefined)
      : refsReply.fail === "reject" ? new Promise((_r, rej) => setTimeout(() => rej(new Error("WebSocket が切断されました")), refsReply.delayMs))
      : new Promise((r) => setTimeout(() => r(refsReply.totalRefs
      ? { affectedProcessFlows: [{ id: "flow-1", name: "検索の処理", refCount: refsReply.totalRefs }], totalRefs: refsReply.totalRefs }
      : { affectedProcessFlows: [], totalRefs: 0 }), refsReply.delayMs)),
  };
  vi.mocked(mcpBridge.request).mockImplementation((async (method: string, params?: unknown) => {
    calls.push({ method, params });
    const h = handlers[method];
    return h ? h(params) : null;
  }) as never);
}

/** タブの表示 (デザイン / 表で見る) に合わせて描く (AppShell と同じ)。active は、アプリのタブが見えているか */
let setActiveForTest: (v: boolean) => void = () => undefined;
function Harness() {
  const tabs = useSyncExternalStore(subscribe, getTabs);
  const view = tabs.find((t) => t.id === "design:test-screen-id")?.view ?? "design";
  const [active, setActive] = useState(true);
  useEffect(() => { setActiveForTest = setActive; }, []);
  return <ScreenEditor screenId="test-screen-id" view={view} isActive={active} />;
}

function renderEditor() {
  openTab({ id: "design:test-screen-id", type: "design", resourceId: "test-screen-id", label: "テスト画面", view: "items" });
  return render(<MemoryRouter initialEntries={["/screen/items/test-screen-id"]}><Harness /></MemoryRouter>);
}

const q = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const idInput = (c: HTMLElement, row: number) => c.querySelector<HTMLInputElement>(`input[aria-label="行${row + 1}の項目 ID"]`)!;
const labelInput = (c: HTMLElement, row: number) => c.querySelector<HTMLInputElement>(`input[aria-label="行${row + 1}の項目名"]`)!;

async function startEditing(c: HTMLElement) {
  await waitFor(() => expect(q(c, "edit-mode-start")).not.toBeNull(), { timeout: 3000 });
  await act(async () => { fireEvent.click(q(c, "edit-mode-start")!); });
  await waitFor(() => expect(q(c, "edit-mode-save")).not.toBeNull(), { timeout: 3000 });
}

/** 欄に打つ (Enter も押さず、欄からも出ない) */
async function typeWithoutLeaving(el: HTMLInputElement, value: string) {
  await act(async () => { el.focus(); });
  await act(async () => { fireEvent.change(el, { target: { value } }); });
  expect(document.activeElement).toBe(el);
}

async function switchTo(c: HTMLElement, view: "design" | "items") {
  await act(async () => { fireEvent.click(q(c, view === "design" ? "screen-view-design" : "screen-view-items")!); });
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
}

beforeEach(() => {
  vi.mocked(showToast).mockClear();
  calls = [];
  refsReply = { delayMs: 0, totalRefs: 0 };
  localStorage.clear();
  sessionStorage.clear();
  _resetForTests();
  vi.mocked(loadScreenItems).mockImplementation(async () => original());
  setBridge();
});
afterEach(() => { cleanup(); __setRefsCheckTimeoutForTest(null); });

describe("表示の切り替えで、打ちかけの欄を確定させる (X-13・U-4)", () => {
  it("項目 ID を打って欄から出ずにデザインへ: 改名が確定し、デザインの部品の参照も付け替わる。表で見るに戻っても値は残り、元に戻すで 1 つ戻る", async () => {
    const { container } = renderEditor();
    await startEditing(container);
    await typeWithoutLeaving(idInput(container, 0), "custId");
    await switchTo(container, "design");
    await waitFor(() => expect(q(container, "designer-stub")).not.toBeNull());
    expect(q(container, "stub-ids")!.textContent).toBe("custId,search");
    expect(q(container, "stub-ref")!.textContent).toBe("custId");
    // 元に戻すの履歴に 1 つ積まれている (切り替えは積まない): 戻すと、ID も部品の参照も元へ
    await act(async () => { fireEvent.click(q(container, "stub-undo")!); });
    expect(q(container, "stub-ids")!.textContent).toBe("customerId,search");
    expect(q(container, "stub-ref")!.textContent).toBe("customerId");
    await switchTo(container, "items");
    await waitFor(() => expect(idInput(container, 0)).not.toBeNull());
    expect(idInput(container, 0).value).toBe("customerId");
  });

  it("項目名を打って欄から出ずにデザインへ: 値が届き、表で見るに戻っても残る", async () => {
    const { container } = renderEditor();
    await startEditing(container);
    await typeWithoutLeaving(labelInput(container, 1), "検索する");
    await switchTo(container, "design");
    expect(q(container, "stub-labels")!.textContent).toBe("顧客ID,検索する");
    await switchTo(container, "items");
    await waitFor(() => expect(labelInput(container, 1)).not.toBeNull());
    expect(labelInput(container, 1).value).toBe("検索する");
  });

  it("切り替えは編集ではない: 打たずに行き来しても、変更ありの印は付かず、元に戻すの履歴も増えない", async () => {
    const { container } = renderEditor();
    await startEditing(container);
    await switchTo(container, "design");
    expect((q(container, "stub-undo") as HTMLButtonElement).disabled).toBe(true);
    await switchTo(container, "items");
    expect(container.querySelector('[data-testid="edit-mode-save"]')?.hasAttribute("disabled") ?? true).toBe(true);
  });
});

describe("項目 ID の参照の確かめの答えが遅いとき (切り替え・アプリのタブが見えなくなる)", () => {
  it("参照あり: 答えの前に「デザイン」を押しても切り替えず、表で見るに留まって改名の確認を出す (部品と処理フローの参照を置き去りにしない)", async () => {
    refsReply = { delayMs: 300, totalRefs: 2 };
    const { container } = renderEditor();
    await startEditing(container);
    await typeWithoutLeaving(idInput(container, 0), "custId");
    await act(async () => { fireEvent.click(q(container, "screen-view-design")!); });
    await act(async () => { await new Promise((r) => setTimeout(r, 500)); });
    expect(q(container, "designer-stub")).toBeNull();
    expect(container.querySelector(".screen-items-table")).not.toBeNull();
    expect(q(container, "pending-rename-cancel")).not.toBeNull();
    expect(getTabs()[0].view).toBe("items");
    // やめる: ID は元に戻る。そのあとなら切り替えられ、部品の参照も元のまま
    await act(async () => { fireEvent.click(q(container, "pending-rename-cancel")!); });
    await switchTo(container, "design");
    await waitFor(() => expect(q(container, "designer-stub")).not.toBeNull());
    expect(q(container, "stub-ids")!.textContent).toBe("customerId,search");
    expect(q(container, "stub-ref")!.textContent).toBe("customerId");
  });

  it("参照なし: 答えの前に「デザイン」を押しても、答えを待ち、付け替えが済んでから切り替える", async () => {
    refsReply = { delayMs: 300, totalRefs: 0 };
    const { container } = renderEditor();
    await startEditing(container);
    await typeWithoutLeaving(idInput(container, 0), "custId");
    await act(async () => { fireEvent.click(q(container, "screen-view-design")!); });
    await waitFor(() => expect(q(container, "designer-stub")).not.toBeNull(), { timeout: 3000 });
    expect(q(container, "stub-ids")!.textContent).toBe("custId,search");
    expect(q(container, "stub-ref")!.textContent).toBe("custId");
  });

  it("参照あり: 答えの前にアプリのタブが見えなくなっても、表で見るを外さずに残し、確認の窓を出したままにする", async () => {
    refsReply = { delayMs: 300, totalRefs: 2 };
    const { container } = renderEditor();
    await startEditing(container);
    await typeWithoutLeaving(idInput(container, 0), "custId");
    await act(async () => { setActiveForTest(false); });
    await act(async () => { await new Promise((r) => setTimeout(r, 500)); });
    expect(container.querySelector(".screen-items-table")).not.toBeNull();
    expect(q(container, "pending-rename-cancel")).not.toBeNull();
    await act(async () => { setActiveForTest(true); });
    expect(q(container, "pending-rename-cancel")).not.toBeNull();
  });

  it("参照なし: 答えの前にアプリのタブが見えなくなっても、付け替えが済んでから表で見るを外す", async () => {
    refsReply = { delayMs: 300, totalRefs: 0 };
    const { container } = renderEditor();
    await startEditing(container);
    await typeWithoutLeaving(idInput(container, 0), "custId");
    await act(async () => { setActiveForTest(false); });
    await waitFor(() => expect(container.querySelector(".screen-items-table")).toBeNull(), { timeout: 3000 });
    await act(async () => { setActiveForTest(true); });
    await switchTo(container, "design");
    await waitFor(() => expect(q(container, "designer-stub")).not.toBeNull());
    expect(q(container, "stub-ref")!.textContent).toBe("custId");
  });
});

describe("項目 ID の参照の確かめの答えが来ないとき (通信が切れた・サーバが遅い)", () => {
  it("通信が切れて答えが来ない: 切り替えは固まらず、改名せずに ID を元に戻し (処理フローの参照を置き去りにしない)、そう知らせる", async () => {
    refsReply = { delayMs: 200, totalRefs: 0, fail: "reject" };
    const { container } = renderEditor();
    await startEditing(container);
    await typeWithoutLeaving(idInput(container, 0), "custId");
    await act(async () => { fireEvent.click(q(container, "screen-view-design")!); });
    await waitFor(() => expect(q(container, "designer-stub")).not.toBeNull(), { timeout: 3000 });
    expect(q(container, "stub-ids")!.textContent).toBe("customerId,search");
    expect(q(container, "stub-ref")!.textContent).toBe("customerId");
    expect(vi.mocked(showToast).mock.calls.some(([m]) => String(m).includes("打った ID「custId」は使わず、「customerId」に戻しました"))).toBe(true);
  });

  it("戻すのは ID だけ: 同じ行で打った項目名は残る", async () => {
    refsReply = { delayMs: 200, totalRefs: 0, fail: "reject" };
    const { container } = renderEditor();
    await startEditing(container);
    await typeWithoutLeaving(labelInput(container, 0), "顧客の番号");
    await typeWithoutLeaving(idInput(container, 0), "custId");
    await act(async () => { fireEvent.click(q(container, "screen-view-design")!); });
    await waitFor(() => expect(q(container, "designer-stub")).not.toBeNull(), { timeout: 3000 });
    expect(q(container, "stub-ids")!.textContent).toBe("customerId,search");
    expect(q(container, "stub-labels")!.textContent).toBe("顧客の番号,検索");
  });

  it("空だった ID に初めて打った (新しい項目): 確かめを待たず、戻さない", async () => {
    refsReply = { delayMs: 0, totalRefs: 0, fail: "never" };
    const { container } = renderEditor();
    await startEditing(container);
    await act(async () => { fireEvent.click(container.querySelector(".screen-items-add")!); });
    const last = await waitFor(() => { const el = idInput(container, 2); expect(el).not.toBeNull(); return el; });
    await typeWithoutLeaving(last, "newItem");
    await act(async () => { fireEvent.click(q(container, "screen-view-design")!); });
    await waitFor(() => expect(q(container, "designer-stub")).not.toBeNull(), { timeout: 2000 });
    expect(q(container, "stub-ids")!.textContent).toBe("customerId,search,newItem");
    expect(calls.some((c) => c.method === "checkScreenItemRefs")).toBe(false);
  });

  it("サーバが答えない: 待っていることを短く出し、待つ長さを過ぎたら ID を元に戻して切り替える (固まったままにならない)", async () => {
    __setRefsCheckTimeoutForTest(1500);
    refsReply = { delayMs: 0, totalRefs: 0, fail: "never" };
    const { container } = renderEditor();
    await startEditing(container);
    await typeWithoutLeaving(idInput(container, 0), "custId");
    await act(async () => { fireEvent.click(q(container, "screen-view-design")!); });
    await waitFor(() => expect(vi.mocked(showToast).mock.calls.some(([m]) => String(m).includes("参照を確かめています"))).toBe(true), { timeout: 3000 });
    expect(q(container, "designer-stub")).toBeNull();
    await waitFor(() => expect(q(container, "designer-stub")).not.toBeNull(), { timeout: 4000 });
    expect(q(container, "stub-ids")!.textContent).toBe("customerId,search");
    expect(q(container, "stub-ref")!.textContent).toBe("customerId");
  });
});

describe("保存 (Ctrl+S) の前に、打ちかけの欄を確定させる", () => {
  it("項目 ID を打って欄から出ずに Ctrl+S: 改名と部品の参照の付け替えが確定した中身で保存する", async () => {
    const { container } = renderEditor();
    await startEditing(container);
    await typeWithoutLeaving(idInput(container, 0), "custId");
    await act(async () => { fireEvent.keyDown(window, { key: "s", ctrlKey: true }); });
    await waitFor(() => expect(calls.some((c) => c.method === "editSession.save")).toBe(true), { timeout: 3000 });
    const sent = [...calls].reverse().find((c) => c.method === "editSession.update")!.params as { payload: { items: Array<{ id: string }>; layout: { nodes: Array<{ children: Array<{ itemRef: string }> }> } } };
    expect(sent.payload.items.map((i) => i.id)).toEqual(["custId", "search"]);
    expect(sent.payload.layout.nodes[0].children[0].itemRef).toBe("custId");
  });
});
