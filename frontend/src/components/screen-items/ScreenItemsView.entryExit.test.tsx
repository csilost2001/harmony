/**
 * 編集の出入りを軽くする・保存していない変更を失わない (#1764)。ブラウザなしの部品の試験 (項目定義の画面で確かめる。
 * 「編集を終える」・続きの判断・保存の直後の変更・通信が切れたときは、どの編集画面も同じ共通の部品を使う)。
 *
 * - 1: 保存済み (変更なし) で「編集を終える」→ 確認なしに閲覧へ戻り、知らせが出る
 * - 2: 中身が原本と同じ続きは出さない (同じ / 違う / 比べられない)。違うときは窓でなく帯
 * - 4: 保存していない変更があるときの「破棄」には、今までどおり確認が出る
 * - 5: 保存を押してから応答までの間に打った変更は残り、「編集を終える」で確認が出る
 * - 6: 通信が切れても、打った変更と下書きは残り、「保存済み」と出さない
 * - コメント: 見ているだけで入っているセッション (ほかの人の編集) は、続きにも、片づけの対象にもしない
 *
 * mock の作りは ScreenItemsView.saveSafety.test.tsx と同じ。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, fireEvent, act, cleanup } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";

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
vi.mock("./ScreenItemCandidatesModal", () => ({ ScreenItemCandidatesModal: () => null }));
vi.mock("../../utils/toast", async (orig) => ({ ...(await orig<typeof import("../../utils/toast")>()), showToast: vi.fn() }));

// 画面の設計を 1 つにまとめた (#1768): 表で見る (今の項目定義の表) は、画面の設計の 1 つの編集 (ScreenEditor) の中で描く
import { ScreenEditor } from "../screen-editor/ScreenEditor";
import { mcpBridge } from "../../mcp/mcpBridge";
import { loadScreenItems } from "../../store/screenItemsStore";
import { showToast } from "../../utils/toast";
import { rememberEditSessionOrigin } from "../../utils/editSessionHints";

type Doc = Awaited<ReturnType<typeof loadScreenItems>>;
const DRAFT_KEY = "draft-screenEditor-test-screen-id";
const OWNER_KEY = "harmony.draftOwner:screenEditor:test-screen-id";
const ME = "test-session-id";

function original(label = "検索"): Doc {
  return {
    screenId: "test-screen-id",
    updatedAt: "2026-01-01T00:00:00Z",
    items: [
      { id: "customerId", label: "顧客ID", type: "string" },
      { id: "search", label, type: "string" },
    ],
  } as unknown as Doc;
}

let calls: Array<{ method: string; params: unknown }>;
let handlers: Record<string, (params: unknown) => unknown>;

function setBridge(over: Record<string, (params: unknown) => unknown> = {}) {
  handlers = {
    "editSession.list": () => ({ sessions: [] }),
    "editSession.create": () => ({ editSession: { id: "es-1", resourceType: "screen-item", resourceId: "test-screen-id", state: "Active", participants: { [ME]: { role: "Edit" } }, sequence: 0, payload: null } }),
    "editSession.save": () => ({ ok: true }),
    "editSession.update": () => ({ sequence: 1 }),
    "editSession.rebase": () => ({ ok: true }),
    "editSession.discard": () => ({ discarded: true }),
    ...over,
  };
  vi.mocked(mcpBridge.request).mockImplementation((async (method: string, params?: unknown) => {
    calls.push({ method, params });
    const h = handlers[method];
    return h ? h(params) : null;
  }) as never);
}

const called = (method: string) => calls.filter((c) => c.method === method);

function renderView() {
  return render(
    <MemoryRouter initialEntries={["/screen/items/test-screen-id"]}>
      <Routes><Route path="/screen/items/:screenId" element={<ScreenEditor screenId="test-screen-id" view="items" />} /></Routes>
    </MemoryRouter>,
  );
}

const q = (c: HTMLElement, id: string) => c.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function startEditing(container: HTMLElement) {
  await waitFor(() => expect(q(container, "edit-mode-start")).not.toBeNull(), { timeout: 3000 });
  await act(async () => { fireEvent.click(q(container, "edit-mode-start")!); });
  await waitFor(() => expect(q(container, "edit-mode-save")).not.toBeNull(), { timeout: 3000 });
}

const labelInput = (container: HTMLElement, row: number) => container.querySelector<HTMLInputElement>(`input[aria-label="行${row + 1}の項目名"]`)!;

async function changeLabel(container: HTMLElement, row: number, value: string) {
  const el = labelInput(container, row);
  await act(async () => { fireEvent.focus(el); });
  await act(async () => { fireEvent.change(el, { target: { value } }); });
  await act(async () => { fireEvent.blur(el); });
}

async function clickSave(container: HTMLElement) {
  await act(async () => { fireEvent.click(q(container, "edit-mode-save")!); });
}

async function clickEnd(container: HTMLElement) {
  await act(async () => { fireEvent.click(q(container, "edit-mode-discard")!); });
}

/** 一覧に出す、自分の (このページで作った) セッション */
function ownSession(over: Record<string, unknown> = {}) {
  rememberEditSessionOrigin("es-old", "screen");
  return { id: "es-old", resourceType: "screen-item", resourceId: "test-screen-id", state: "Active", participants: { [ME]: { role: "Edit" } }, sequence: 2, saveHistory: [{ sequence: 2 }], payload: original(), ...over };
}

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.clear();
  await new Promise((r) => setTimeout(r, 350)); // 前の試験の、遅らせた下書きの送信を流し切る
  calls = [];
  vi.mocked(showToast).mockClear();
  vi.mocked(loadScreenItems).mockReset();
  vi.mocked(loadScreenItems).mockImplementation(async () => original());
});
afterEach(() => { cleanup(); });

describe("「編集を終える」(#1764 の 1・4)", () => {
  it("保存したあと (変更なし): 確認の窓を出さずに閲覧へ戻り、知らせを出す。編集セッションは閉じる", async () => {
    setBridge();
    const { container } = renderView();
    await startEditing(container);
    await changeLabel(container, 1, "検索する");
    await clickSave(container);
    await waitFor(() => expect(q(container, "edit-mode-discard")?.textContent).toContain("編集を終える"));
    await clickEnd(container);
    expect(document.querySelector('[data-testid="discard-confirm"]')).toBeNull();
    await waitFor(() => expect(q(container, "edit-mode-start")).not.toBeNull());
    expect(called("editSession.discard").length).toBe(1);
    expect(vi.mocked(showToast)).toHaveBeenCalledWith("閲覧に戻りました (保存した内容は残っています)");
  });

  it("保存していない変更がある: 今までどおり確認の窓が出る。キャンセルなら変更は残る", async () => {
    setBridge();
    const { container } = renderView();
    await startEditing(container);
    await changeLabel(container, 1, "検索する");
    await clickEnd(container);
    await waitFor(() => expect(document.querySelector('[data-testid="discard-confirm"]')).not.toBeNull());
    await act(async () => { fireEvent.click(document.querySelector('[data-testid="discard-cancel"]')!); });
    expect(labelInput(container, 1).value).toBe("検索する");
    expect(called("editSession.discard").length).toBe(0);
    expect(localStorage.getItem(DRAFT_KEY)).toContain("検索する");
  });
});

describe("保存の直後に打った変更 (#1764 の 5)", () => {
  it("保存の応答の前に打った変更は、保存済みと扱わず残る。下書きにも残り、「編集を終える」で確認が出る", async () => {
    let release: () => void = () => undefined;
    setBridge({ "editSession.save": () => new Promise((r) => { release = () => r({ ok: true }); }) });
    const { container } = renderView();
    await startEditing(container);
    await changeLabel(container, 1, "保存する変更");
    await act(async () => { fireEvent.click(q(container, "edit-mode-save")!); });
    await waitFor(() => expect(called("editSession.save").length).toBe(1));
    // 応答を待っている間に打つ
    await changeLabel(container, 0, "応答の前に打った");
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 20)); });
    expect(labelInput(container, 0).value).toBe("応答の前に打った");
    expect(localStorage.getItem(DRAFT_KEY)).toContain("応答の前に打った");
    expect(q(container, "edit-mode-discard")?.textContent).toContain("破棄");
    await clickEnd(container);
    await waitFor(() => expect(document.querySelector('[data-testid="discard-confirm"]')).not.toBeNull());
    expect(called("editSession.discard").length).toBe(0);
  });

  it("応答の後に打った変更も、保存済みとは扱わない (保存した中身と同じときだけ下書きを消す)", async () => {
    setBridge();
    const { container } = renderView();
    await startEditing(container);
    await changeLabel(container, 1, "保存する変更");
    await clickSave(container);
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    await changeLabel(container, 0, "保存の直後に打った");
    expect(localStorage.getItem(DRAFT_KEY)).toContain("保存の直後に打った");
    await clickEnd(container);
    await waitFor(() => expect(document.querySelector('[data-testid="discard-confirm"]')).not.toBeNull());
  });
});

describe("通信が切れたとき (#1764 の 6)", () => {
  it("編集中に切れた (下書きを送れない): 打った変更と、このブラウザの下書きは残る", async () => {
    setBridge({ "editSession.update": () => { throw new Error("wsBridge に接続されていません"); } });
    const { container } = renderView();
    await startEditing(container);
    await changeLabel(container, 1, "切れている間に打った");
    await new Promise((r) => setTimeout(r, 400));
    expect(labelInput(container, 1).value).toBe("切れている間に打った");
    expect(localStorage.getItem(DRAFT_KEY)).toContain("切れている間に打った");
  });

  it("保存の応答の前に切れた: 保存済みと扱わず、下書きも消さない。「保存しました」と出さない", async () => {
    setBridge({ "editSession.save": () => { throw new Error("WebSocket が切断されました"); } });
    const { container } = renderView();
    await startEditing(container);
    await changeLabel(container, 1, "保存中に切れた");
    await clickSave(container);
    expect(vi.mocked(showToast)).not.toHaveBeenCalledWith("保存しました");
    expect(localStorage.getItem(DRAFT_KEY)).toContain("保存中に切れた");
    expect(labelInput(container, 1).value).toBe("保存中に切れた");
    expect(q(container, "edit-mode-save-status")?.textContent).not.toMatch(/原本と同じ/);
    expect(q(container, "edit-mode-discard")?.textContent).toContain("破棄");
  });

  it("つなぎ直して開くと、このブラウザの下書きから続けられる (帯の「続ける」)", async () => {
    setBridge({ "editSession.list": () => ({ sessions: [ownSession({ sequence: 3, saveHistory: [], payload: null })] }) });
    localStorage.setItem(DRAFT_KEY, JSON.stringify(original("切れている間に打った")));
    const { container } = renderView();
    await waitFor(() => expect(q(container, "resume-banner")).not.toBeNull(), { timeout: 3000 });
    expect(q(container, "resume-banner-count")?.textContent).toBe("保存していない変更が 1 件あります");
    await act(async () => { fireEvent.click(q(container, "resume-continue")!); });
    await waitFor(() => expect(q(container, "edit-mode-save")).not.toBeNull(), { timeout: 3000 });
    expect(labelInput(container, 1).value).toBe("切れている間に打った");
  });
});

describe("前回の編集の続き (#1764 の 2)", () => {
  it("同じ: 自分のセッションの中身が原本と同じなら、窓も帯も出さず、そのセッションを閉じる", async () => {
    setBridge({ "editSession.list": () => ({ sessions: [ownSession()] }) });
    const { container } = renderView();
    await waitFor(() => expect(called("editSession.discard").length).toBe(1), { timeout: 3000 });
    expect((called("editSession.discard")[0].params as { editSessionId: string }).editSessionId).toBe("es-old");
    expect(q(container, "resume-banner")).toBeNull();
    expect(document.querySelector(".edit-mode-modal-backdrop")).toBeNull();
  });

  it("違う: 窓ではなく帯で、変更の件数と [続ける] [捨てる] を出す。「捨てる」は確認のあとで捨てる", async () => {
    setBridge({ "editSession.list": () => ({ sessions: [ownSession({ sequence: 3, payload: original("前回の変更") })] }) });
    const { container } = renderView();
    await waitFor(() => expect(q(container, "resume-banner")).not.toBeNull(), { timeout: 3000 });
    expect(document.querySelector(".edit-mode-modal-backdrop")).toBeNull();
    expect(q(container, "resume-banner-count")?.textContent).toBe("保存していない変更が 1 件あります");
    expect(q(container, "resume-continue")).not.toBeNull();
    await act(async () => { fireEvent.click(q(container, "resume-discard")!); });
    // 保存していない変更を捨てるので、確認が出る
    expect(document.querySelector('[data-testid="discard-confirm"]')).not.toBeNull();
    expect(called("editSession.discard").length).toBe(0);
    await act(async () => { fireEvent.click(document.querySelector('[data-testid="discard-confirm"]')!); });
    await waitFor(() => expect(called("editSession.discard").length).toBe(1));
    await waitFor(() => expect(q(container, "resume-banner")).toBeNull());
  });

  it("違う (サーバの下書きだけ): 「続ける」で、そのセッションに入り直して中身を読む", async () => {
    setBridge({
      "editSession.list": () => ({ sessions: [ownSession({ sequence: 3, payload: original("前回の変更") })] }),
      "editSession.attachAsView": () => ({ participant: { role: "Edit" }, payload: original("前回の変更"), sequence: 3 }),
    });
    const { container } = renderView();
    await waitFor(() => expect(q(container, "resume-banner")).not.toBeNull(), { timeout: 3000 });
    await act(async () => { fireEvent.click(q(container, "resume-continue")!); });
    await waitFor(() => expect(called("editSession.attachAsView").length).toBe(1));
    expect((called("editSession.attachAsView")[0].params as { editSessionId: string }).editSessionId).toBe("es-old");
    expect(called("editSession.create").length).toBe(0);
  });

  it("違う (このブラウザの下書きとサーバの下書きが両方あり、中身も違う): 「続ける」は黙って片方を選ばない。使った方と、残した方を知らせ、サーバの下書きは閉じない (#1764 の条件)", async () => {
    setBridge({ "editSession.list": () => ({ sessions: [ownSession({ sequence: 3, payload: original("サーバの下書き") })] }) });
    localStorage.setItem(DRAFT_KEY, JSON.stringify(original("このブラウザの下書き")));
    const { container } = renderView();
    await waitFor(() => expect(q(container, "resume-banner")).not.toBeNull(), { timeout: 3000 });
    await act(async () => { fireEvent.click(q(container, "resume-continue")!); });
    await waitFor(() => expect(q(container, "edit-mode-save")).not.toBeNull(), { timeout: 3000 });
    expect(labelInput(container, 1).value).toBe("このブラウザの下書き");
    expect(vi.mocked(showToast).mock.calls.some(([t]) => /このブラウザの下書きで続けます。.*サーバの下書き.*残しています/.test(String(t)))).toBe(true);
    expect(called("editSession.discard").length).toBe(0);
  });

  it("このブラウザの下書きが原本と同じで、サーバの下書きだけが違う: サーバの下書きで続け、そのことを知らせる (指摘 1)", async () => {
    setBridge({
      "editSession.list": () => ({ sessions: [ownSession({ sequence: 3, payload: original("サーバの下書き") })] }),
      "editSession.attachAsView": () => ({ participant: { role: "Edit" }, payload: original("サーバの下書き"), sequence: 3 }),
    });
    localStorage.setItem(DRAFT_KEY, JSON.stringify(original()));
    const { container } = renderView();
    await waitFor(() => expect(q(container, "resume-banner")).not.toBeNull(), { timeout: 3000 });
    await act(async () => { fireEvent.click(q(container, "resume-continue")!); });
    await waitFor(() => expect(called("editSession.attachAsView").length).toBe(1));
    expect(called("editSession.create").length).toBe(0);
    expect(vi.mocked(showToast).mock.calls.some(([t]) => /サーバの下書き \(前の編集\) で続けます。このブラウザの下書きは原本と同じ中身/.test(String(t)))).toBe(true);
  });

  it("別のタブで編集中かもしれない下書き (見分けられない): 帯に書き、「捨てる」でもその下書きは消さない (指摘 3)", async () => {
    setBridge({ "editSession.list": () => ({ sessions: [{ id: "es-other", resourceType: "screen-item", resourceId: "test-screen-id", state: "Active", participants: { "other-tab": { role: "Edit" } }, sequence: 3, saveHistory: [], payload: null }] }) });
    localStorage.setItem(DRAFT_KEY, JSON.stringify(original("別のタブの変更")));
    localStorage.setItem(OWNER_KEY, "other-tab");
    const { container } = renderView();
    await waitFor(() => expect(q(container, "resume-banner")).not.toBeNull(), { timeout: 3000 });
    expect(q(container, "resume-maybe-other-tab")).not.toBeNull();
    await act(async () => { fireEvent.click(q(container, "resume-discard")!); });
    await act(async () => { fireEvent.click(document.querySelector('[data-testid="discard-confirm"]')!); });
    await new Promise((r) => setTimeout(r, 50));
    expect(localStorage.getItem(DRAFT_KEY)).toContain("別のタブの変更");
    expect(called("editSession.discard").length).toBe(0); // 別のタブのセッションは閉じない
  });

  it("別のタブで編集中 (書いたタブがつながっている): その下書きを続きとして出さず、消さず、黙って隠さずに知らせる (指摘 3・条件)", async () => {
    setBridge({ "editSession.list": () => ({ sessions: [{ id: "es-other", resourceType: "screen-item", resourceId: "test-screen-id", state: "Active", participants: { "other-tab": { role: "Edit", connected: true } }, sequence: 3, saveHistory: [], payload: null }] }) });
    localStorage.setItem(DRAFT_KEY, JSON.stringify(original("別のタブの変更")));
    localStorage.setItem(OWNER_KEY, "other-tab");
    const { container } = renderView();
    await waitFor(() => expect(q(container, "resume-banner")).not.toBeNull(), { timeout: 3000 });
    expect(q(container, "resume-banner")?.textContent).toContain("このブラウザに保存していない変更が残っています (別のタブか、ほかの人が編集中のため、いまは続けられません)");
    expect(q(container, "resume-continue")).toBeNull();
    expect(q(container, "resume-discard")).toBeNull();
    // 閲覧中の画面にも、その下書きを読み込まない (このタブの下書きではない)
    expect(labelInput(container, 1).value).toBe("検索");
    expect(localStorage.getItem(DRAFT_KEY)).toContain("別のタブの変更");
  });

  it("持ち主でないタブが自分の欄に書いて閉じた下書きも、新しいタブで前回の続きとして出る。続けると引き継ぎ、残り続けない (指摘 4)", async () => {
    setBridge({ "editSession.list": () => ({ sessions: [] }) });
    const tabKey = "harmony.tabDraft:closed-tab-b:screenEditor:test-screen-id";
    localStorage.setItem(tabKey, JSON.stringify(original("閉じたタブ B の変更")));
    const { container } = renderView();
    await waitFor(() => expect(q(container, "resume-banner")).not.toBeNull(), { timeout: 3000 });
    expect(q(container, "resume-banner-count")?.textContent).toBe("保存していない変更が 1 件あります");
    await act(async () => { fireEvent.click(q(container, "resume-continue")!); });
    await waitFor(() => expect(q(container, "edit-mode-save")).not.toBeNull(), { timeout: 3000 });
    await waitFor(() => expect(labelInput(container, 1).value).toBe("閉じたタブ B の変更"));
    expect(localStorage.getItem(tabKey)).toBeNull();
    expect(localStorage.getItem(DRAFT_KEY)).toContain("閉じたタブ B の変更");
  });

  it("閉じたタブの欄の続きを「捨てる」と、その欄が消える (残り続けない)", async () => {
    setBridge({ "editSession.list": () => ({ sessions: [] }) });
    const tabKey = "harmony.tabDraft:closed-tab-b:screenEditor:test-screen-id";
    localStorage.setItem(tabKey, JSON.stringify(original("閉じたタブ B の変更")));
    const { container } = renderView();
    await waitFor(() => expect(q(container, "resume-banner")).not.toBeNull(), { timeout: 3000 });
    await act(async () => { fireEvent.click(q(container, "resume-discard")!); });
    await act(async () => { fireEvent.click(document.querySelector('[data-testid="discard-confirm"]')!); });
    await waitFor(() => expect(localStorage.getItem(tabKey)).toBeNull());
  });

  it("閉じたタブの下書きが 2 つ (1 つは原本と同じ): 違う方を続きに出し、原本と同じ方は片づける (指摘 6)", async () => {
    setBridge({ "editSession.list": () => ({ sessions: [] }) });
    const sameKey = "harmony.tabDraft:closed-a:screenEditor:test-screen-id";
    const diffKey = "harmony.tabDraft:closed-b:screenEditor:test-screen-id";
    localStorage.setItem(sameKey, JSON.stringify(original()));
    localStorage.setItem(diffKey, JSON.stringify(original("閉じたタブ B の変更")));
    const { container } = renderView();
    await waitFor(() => expect(q(container, "resume-banner")).not.toBeNull(), { timeout: 3000 });
    expect(q(container, "resume-banner-count")?.textContent).toBe("保存していない変更が 1 件あります");
    await waitFor(() => expect(localStorage.getItem(sameKey)).toBeNull());
    expect(localStorage.getItem(diffKey)).toContain("閉じたタブ B の変更");
  });

  it("比べられない (中身が届いていない変更がある): 違うとみなして帯を出す (件数は出さない)", async () => {
    setBridge({ "editSession.list": () => ({ sessions: [ownSession({ sequence: 5, saveHistory: [{ sequence: 2 }], payload: null })] }) });
    const { container } = renderView();
    await waitFor(() => expect(q(container, "resume-banner")).not.toBeNull(), { timeout: 3000 });
    expect(q(container, "resume-banner-count")?.textContent).toBe("保存していない変更があります");
    expect(called("editSession.discard").length).toBe(0);
  });

  it("見ているだけで入っているセッション (ほかの人の編集) は、中身が違っても帯を出さず、閉じない", async () => {
    setBridge({ "editSession.list": () => ({ sessions: [ownSession({ participants: { [ME]: { role: "View" }, other: { role: "Edit" } }, payload: original("ほかの人の変更"), sequence: 3 })] }) });
    const { container } = renderView();
    await waitFor(() => expect(called("editSession.list").length).toBeGreaterThan(0), { timeout: 3000 });
    await new Promise((r) => setTimeout(r, 100));
    expect(q(container, "resume-banner")).toBeNull();
    expect(called("editSession.discard").length).toBe(0);
  });

  // #1768 で 1 つの編集にまとめた: 前の版のページ (画面デザイン) で作ったセッションは、前回の続き (新しい形) の帯には出さず、
  // 閉じない。前の版の続きの帯に出す (仕様 4.4。以前は「見ない」だった)
  it("前の版のページ (画面デザイン) で作ったセッションは、前回の続きの帯には出さず・閉じず、前の版の続きの帯に出す", async () => {
    rememberEditSessionOrigin("es-design", "screen-layout");
    setBridge({ "editSession.list": () => ({ sessions: [{ ...ownSession({ payload: original("デザインの変更"), sequence: 3 }), id: "es-design" }] }) });
    const { container } = renderView();
    await waitFor(() => expect(called("editSession.list").length).toBeGreaterThan(0), { timeout: 3000 });
    await waitFor(() => expect(q(container, "legacy-banner")).not.toBeNull(), { timeout: 3000 });
    expect(q(container, "resume-banner")).toBeNull();
    expect(called("editSession.discard").length).toBe(0);
  });
});
