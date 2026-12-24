/**
 * 項目定義の画面で、内容が失われる道を塞ぐ (#1775)。ブラウザなしの部品の試験。
 *
 * - 項目の ID を変えると、同じ画面のデザインの部品・自分のイベントの参照が一緒に付け替わり、元に戻すで全部戻る (5)
 * - 処理フローから参照がある項目の ID を変えるとき、保存していない変更を先に保存してからサーバで変え、
 *   サーバが付け替えた画面を読み直す (古いデザインの部品で書き戻さない) (6)
 * - 保存できなかったとき (ファイルに書けない)、理由を知らせ、ブラウザの下書きと変更ありの印を残す。
 *   上書きの保存に失敗したときも同じ (2)
 *
 * mock の作りは ScreenItemsView.test.tsx と同じ (末端のモジュールだけを固定し、hook は実物を使う)。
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
vi.mock("../editing/ResumeOrDiscardDialog", () => ({ ResumeOrDiscardDialog: () => null }));
vi.mock("./ScreenItemCandidatesModal", () => ({ ScreenItemCandidatesModal: () => null }));
vi.mock("../../utils/toast", async (orig) => ({ ...(await orig<typeof import("../../utils/toast")>()), showToast: vi.fn() }));

// 画面の設計を 1 つにまとめた (#1768): 表で見る (今の項目定義の表) は、画面の設計の 1 つの編集 (ScreenEditor) の中で描く
import { ScreenEditor } from "../screen-editor/ScreenEditor";
import { mcpBridge } from "../../mcp/mcpBridge";
import { loadScreenItems } from "../../store/screenItemsStore";
import { showToast } from "../../utils/toast";

type Doc = Awaited<ReturnType<typeof loadScreenItems>>;
const DRAFT_KEY = "draft-screenEditor-test-screen-id";

/** 項目 2 件 (顧客 ID・検索ボタン)。デザインの部品が顧客 ID を置き、検索ボタンのイベントが顧客 ID を渡す */
function original(label = "検索"): Doc {
  return {
    screenId: "test-screen-id",
    updatedAt: "2026-01-01T00:00:00Z",
    items: [
      { id: "customerId", label: "顧客ID", type: "string" },
      { id: "search", label, type: "string", events: [{ id: "click", handlerFlowId: "flow-1",
        argumentMapping: { customerId: "@screen.test-screen-id.item.customerId" },
        effects: [{ kind: "clear", target: "customerId" }] }] },
    ],
    layout: { version: 1, nodes: [{ id: "form", type: "form", children: [{ id: "f1", type: "field", itemRef: "customerId" }, { id: "f2", type: "button", itemRef: "search" }] }] },
  } as unknown as Doc;
}

/** サーバの改名 (renameScreenItem) が書いたあとの画面 */
function renamedOnServer(label: string): Doc {
  const d = original(label) as unknown as { items: Array<Record<string, unknown>>; layout: { nodes: Array<{ children: Array<{ itemRef: string }> }> } };
  d.items[0].id = "custId";
  (d.items[1].events as Array<{ argumentMapping: Record<string, string>; effects: Array<{ target: string }> }>)[0] = {
    id: "click", handlerFlowId: "flow-1", argumentMapping: { customerId: "@screen.test-screen-id.item.custId" }, effects: [{ kind: "clear", target: "custId" }],
  } as never;
  d.layout.nodes[0].children[0].itemRef = "custId";
  return d as unknown as Doc;
}

let calls: Array<{ method: string; params: unknown }>;
let handlers: Record<string, (params: unknown) => unknown>;

function setBridge(over: Record<string, (params: unknown) => unknown> = {}) {
  handlers = {
    "editSession.list": () => ({ sessions: [] }),
    "editSession.create": () => ({ editSession: { id: "es-1", resourceType: "screen-item", resourceId: "test-screen-id", state: "Active", participants: { "test-session-id": { role: "Edit" } }, sequence: 0, payload: null } }),
    "editSession.save": () => ({ ok: true }),
    "editSession.update": () => ({ sequence: 1 }),
    "editSession.rebase": () => ({ ok: true }),
    ...over,
  };
  vi.mocked(mcpBridge.request).mockImplementation((async (method: string, params?: unknown) => {
    calls.push({ method, params });
    const h = handlers[method];
    return h ? h(params) : null;
  }) as never);
}

const lastUpdatePayload = () => [...calls].reverse().find((c) => c.method === "editSession.update")?.params as { payload: ReturnType<typeof original> & Record<string, unknown> } | undefined;
const methods = () => calls.map((c) => c.method).filter((m) => m !== "editSession.list");

function renderView() {
  return render(
    <MemoryRouter initialEntries={["/screen/items/test-screen-id"]}>
      <Routes><Route path="/screen/items/:screenId" element={<ScreenEditor screenId="test-screen-id" view="items" />} /></Routes>
    </MemoryRouter>,
  );
}

async function startEditing(container: HTMLElement) {
  await waitFor(() => expect(container.querySelector('[data-testid="edit-mode-start"]')).not.toBeNull(), { timeout: 3000 });
  await act(async () => { fireEvent.click(container.querySelector('[data-testid="edit-mode-start"]')!); });
  await waitFor(() => expect(container.querySelector('[data-testid="edit-mode-save"]')).not.toBeNull(), { timeout: 3000 });
}

const idInput = (container: HTMLElement, row: number) => container.querySelector<HTMLInputElement>(`input[aria-label="行${row + 1}の項目 ID"]`)!;
const labelInput = (container: HTMLElement, row: number) => container.querySelector<HTMLInputElement>(`input[aria-label="行${row + 1}の項目名"]`)!;

async function changeId(container: HTMLElement, row: number, value: string) {
  const el = idInput(container, row);
  await act(async () => { fireEvent.focus(el); });
  await act(async () => { fireEvent.change(el, { target: { value } }); });
  await act(async () => { fireEvent.blur(el); });
}

async function changeLabel(container: HTMLElement, row: number, value: string) {
  const el = labelInput(container, row);
  await act(async () => { fireEvent.focus(el); });
  await act(async () => { fireEvent.change(el, { target: { value } }); });
  await act(async () => { fireEvent.blur(el); });
}

/** 改名の確認の窓の実行の釦 (直す前の版は「リネーム実行」だけ) */
const renameConfirmBtn = () => [...document.querySelectorAll("button")].find((b) => /^(リネーム実行|保存して変える)$/.test(b.textContent ?? "")) ?? null;

async function clickSave(container: HTMLElement) {
  await act(async () => { fireEvent.click(container.querySelector('[data-testid="edit-mode-save"]')!); });
  // 保存は、打ちかけの欄 (フォーカスのある欄) を確定させてから送る (#1768)。確定の描き直しを 1 つ待つ
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

type Payload = { items: Array<{ id: string; label?: string; events?: Array<{ argumentMapping: Record<string, string>; effects: Array<{ target: string }> }> }>; layout: { nodes: Array<{ children: Array<{ itemRef: string }> }> } };
const asPayload = (p: unknown) => p as Payload;

beforeEach(async () => {
  localStorage.clear();
  await new Promise((r) => setTimeout(r, 350)); // 前の試験の、遅らせた下書きの送信を流し切る
  calls = [];
  vi.mocked(showToast).mockClear();
  vi.mocked(loadScreenItems).mockReset();
  vi.mocked(loadScreenItems).mockImplementation(async () => original());
});
afterEach(() => { cleanup(); });

describe("項目の ID を変える: 処理フローからの参照が無いとき (#1775 の 5)", () => {
  beforeEach(() => setBridge({ checkScreenItemRefs: () => ({ affectedProcessFlows: [], totalRefs: 0 }) }));

  it("同じ画面のデザインの部品・自分のイベントの参照が一緒に付け替わって保存される。元に戻すで全部戻る", async () => {
    const { container } = renderView();
    await startEditing(container);
    await changeId(container, 0, "custId");
    await clickSave(container);
    const saved = asPayload(lastUpdatePayload()!.payload);
    expect(saved.items[0].id).toBe("custId");
    // 直す前: 部品は古い ID (customerId) を指したまま保存され、無い項目を指していた
    expect(saved.layout.nodes[0].children[0].itemRef).toBe("custId");
    expect(saved.items[1].events![0].argumentMapping.customerId).toBe("@screen.test-screen-id.item.custId");
    expect(saved.items[1].events![0].effects[0].target).toBe("custId");
    expect(methods()).not.toContain("renameScreenItem"); // サーバの改名は使わない (ふつうの編集)

    // 元に戻す (1 回) → 項目・部品・イベントがすべて戻る
    const undoBtn = container.querySelector<HTMLButtonElement>('[data-testid="editor-header-undo"]')!;
    expect(undoBtn.disabled).toBe(false);
    await act(async () => { fireEvent.click(undoBtn); });
    expect(idInput(container, 0).value).toBe("customerId");
    await clickSave(container);
    const undone = asPayload(lastUpdatePayload()!.payload);
    expect(undone.items[0].id).toBe("customerId");
    expect(undone.layout.nodes[0].children[0].itemRef).toBe("customerId");
    expect(undone.items[1].events![0].argumentMapping.customerId).toBe("@screen.test-screen-id.item.customerId");
    expect(undone.items[1].events![0].effects[0].target).toBe("customerId");
  });
});

describe("行を動かす・元に戻すと、ID の欄の中身だけが替わる (ID の打ち替えと取り違えない)", () => {
  beforeEach(() => setBridge({ checkScreenItemRefs: () => ({ affectedProcessFlows: [], totalRefs: 0 }) }));
  /** 行 row の ID の欄で Alt+↓ (フォーカスは動かした先の行へ移る) */
  const moveDown = async (container: HTMLElement, row: number) => {
    await act(async () => { fireEvent.keyDown(idInput(container, row), { key: "ArrowDown", altKey: true }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
  };

  it("打たずに Alt+↓: 順だけが替わり、ID・部品・イベントの参照は変わらない", async () => {
    const { container } = renderView();
    await startEditing(container);
    await act(async () => { idInput(container, 0).focus(); });
    await moveDown(container, 0);
    // 直す前: 動かした customerId が、隣の search に書き換わり、search が 2 つになった
    expect([0, 1].map((i) => idInput(container, i).value)).toEqual(["search", "customerId"]);
    expect(document.activeElement).toBe(idInput(container, 1));
    await clickSave(container);
    const saved = asPayload(lastUpdatePayload()!.payload);
    expect(saved.items.map((i) => i.id)).toEqual(["search", "customerId"]);
    expect(saved.layout.nodes[0].children[0].itemRef).toBe("customerId");
    expect(methods()).not.toContain("checkScreenItemRefs");
  });

  it("動かしたあとに元に戻す: ID は変わらない", async () => {
    const { container } = renderView();
    await startEditing(container);
    await act(async () => { idInput(container, 0).focus(); });
    await moveDown(container, 0);
    await act(async () => { fireEvent.click(container.querySelector('[data-testid="editor-header-undo"]')!); });
    await act(async () => { idInput(container, 1).blur(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect([0, 1].map((i) => idInput(container, i).value)).toEqual(["customerId", "search"]);
  });

  it("打ち替えた直後に Alt+↓: 欄から出たときに、打ち替えた項目の参照だけが付け替わる", async () => {
    const { container } = renderView();
    await startEditing(container);
    await act(async () => { idInput(container, 0).focus(); });
    await act(async () => { fireEvent.change(idInput(container, 0), { target: { value: "custId" } }); });
    await moveDown(container, 0);
    await act(async () => { idInput(container, 1).blur(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    await clickSave(container);
    const saved = asPayload(lastUpdatePayload()!.payload);
    expect(saved.items.map((i) => i.id)).toEqual(["search", "custId"]);
    expect(saved.layout.nodes[0].children[0].itemRef).toBe("custId");
    expect(saved.items[0].events![0].effects[0].target).toBe("custId");
  });
});

describe("項目の ID を変える: 処理フローから参照があるとき (#1775 の 6)", () => {
  const refs = () => ({ affectedProcessFlows: [{ id: "flow-1", name: "検索の処理", refCount: 2 }], totalRefs: 2 });

  it("保存していない変更がある: 先に保存してからサーバで変え、サーバが付け替えた画面を読み直す (変更も付け替えも失わない)", async () => {
    let renamed = false;
    setBridge({
      checkScreenItemRefs: refs,
      renameScreenItem: () => { renamed = true; return { ok: true }; },
    });
    // サーバの原本: 保存した変更 (ラベル) を持ち、改名のあとは付け替え済み
    vi.mocked(loadScreenItems).mockImplementation(async () => (renamed ? renamedOnServer("検索する") : original()));
    const { container } = renderView();
    await startEditing(container);
    await changeLabel(container, 1, "検索する"); // 保存していない変更
    await changeId(container, 0, "custId");
    await waitFor(() => expect(renameConfirmBtn()).not.toBeNull());
    const buttonText = renameConfirmBtn()!.textContent;
    // 変える前に、元に戻すで戻せないことを窓に書く。保存しないなら「やめる」
    const noUndoNote = document.querySelector('[data-testid="pending-rename-no-undo"]')?.textContent ?? "";
    const cancelText = document.querySelector('[data-testid="pending-rename-cancel"]')?.textContent ?? "";
    calls = [];
    await act(async () => { fireEvent.click(renameConfirmBtn()!); });
    await waitFor(() => expect(methods()).toContain("renameScreenItem"));
    await waitFor(() => expect(idInput(container, 0).value).toBe("custId"));
    const firstCalls = [...calls];

    // 続けて編集して保存しても、サーバが付け替えた部品・イベントを古い ID で書き戻さない
    // (直す前: 画面が持つ古いデザインの部品 (customerId を指す) を、サーバの付け替えの上に書き戻し、部品が無い項目を指した)
    await changeLabel(container, 1, "検索します");
    await clickSave(container);
    const after = asPayload(lastUpdatePayload()!.payload);
    expect(after.items[0].id).toBe("custId");
    expect(after.layout.nodes[0].children[0].itemRef).toBe("custId");
    expect(after.items[1].events![0].argumentMapping.customerId).toBe("@screen.test-screen-id.item.custId");
    expect(after.items[1].label).toBe("検索します");

    // 順番: 下書き (ID は元のまま・ラベルの変更あり) → 保存 → サーバの改名 (保存していない変更を、読み直しで失わない)
    const seq = firstCalls.map((c) => c.method).filter((m) => ["editSession.update", "editSession.save", "renameScreenItem"].includes(m));
    expect(seq.slice(0, 3)).toEqual(["editSession.update", "editSession.save", "renameScreenItem"]);
    const savedFirst = asPayload((firstCalls.find((c) => c.method === "editSession.update")!.params as { payload: unknown }).payload);
    expect(savedFirst.items[0].id).toBe("customerId");
    expect(savedFirst.items[1].label).toBe("検索する");
    expect(buttonText).toBe("保存して変える");
    expect(noUndoNote).toMatch(/「元に戻す」では戻せません/);
    expect(cancelText).toBe("やめる");
    // 読み直したことをサーバに知らせる (編集セッションの元の版を覚え直す)
    expect(methods()).toContain("editSession.rebase");
  });

  it("保存していない変更がある: 「やめる」なら保存も改名もせず、ID は元に戻り、ほかの変更は残る", async () => {
    setBridge({ checkScreenItemRefs: refs, renameScreenItem: () => ({ ok: true }) });
    const { container } = renderView();
    await startEditing(container);
    await changeLabel(container, 1, "検索する");
    await changeId(container, 0, "custId");
    await waitFor(() => expect(document.querySelector('[data-testid="pending-rename-cancel"]')).not.toBeNull());
    expect(document.querySelector('[data-testid="pending-rename-cancel"]')!.textContent).toBe("やめる");
    calls = [];
    await act(async () => { fireEvent.click(document.querySelector('[data-testid="pending-rename-cancel"]')!); });
    expect(methods()).not.toContain("editSession.save");
    expect(methods()).not.toContain("renameScreenItem");
    expect(idInput(container, 0).value).toBe("customerId");
    expect(labelInput(container, 1).value).toBe("検索する");
    expect(localStorage.getItem(DRAFT_KEY)).toContain("検索する");
  });

  it("保存していない変更が無い: 保存せずにサーバで変え、読み直す", async () => {
    let renamed = false;
    setBridge({ checkScreenItemRefs: refs, renameScreenItem: () => { renamed = true; return { ok: true }; } });
    vi.mocked(loadScreenItems).mockImplementation(async () => (renamed ? renamedOnServer("検索") : original()));
    const { container } = renderView();
    await startEditing(container);
    await changeId(container, 0, "custId");
    await waitFor(() => expect(renameConfirmBtn()).not.toBeNull());
    expect(renameConfirmBtn()!.textContent).toBe("リネーム実行");
    calls = [];
    await act(async () => { fireEvent.click(renameConfirmBtn()!); });
    await waitFor(() => expect(methods()).toContain("renameScreenItem"));
    await waitFor(() => expect(idInput(container, 0).value).toBe("custId"));
    expect(methods()).not.toContain("editSession.save");
    // サーバが付け替えた画面を読み直したので、保存していない変更は無い (古い部品を持ったまま「変更あり」にならない)
    await waitFor(() => expect(localStorage.getItem(DRAFT_KEY)).toBeNull());
  });

  it("先の保存が衝突した (上書き確認になった): 改名はしない", async () => {
    setBridge({
      checkScreenItemRefs: refs,
      "editSession.save": () => ({ ok: false, conflict: { other: { editSessionId: "es-2", savedBy: "b", savedAt: "2026-12-23T00:00:00Z", displayLabel: "B", kind: "session" } } }),
      renameScreenItem: () => ({ ok: true }),
    });
    const { container } = renderView();
    await startEditing(container);
    await changeLabel(container, 1, "検索する");
    await changeId(container, 0, "custId");
    await waitFor(() => expect(renameConfirmBtn()).not.toBeNull());
    await act(async () => { fireEvent.click(renameConfirmBtn()!); });
    await waitFor(() => expect(container.querySelector('[data-testid="overwrite-confirm-btn"]')).not.toBeNull());
    expect(methods()).not.toContain("renameScreenItem");
    expect(idInput(container, 0).value).toBe("customerId");
    expect(labelInput(container, 1).value).toBe("検索する");
  });

  it("先の保存ができなかった: ID は変えず、打った変更は残る (サーバの改名もしない)", async () => {
    setBridge({
      checkScreenItemRefs: refs,
      "editSession.save": () => { throw new Error("保存できませんでした (ファイルに書けません: 「test-screen-id.json」を保存できませんでした: ディスクの空き容量が足りません)。変更は残っています"); },
      renameScreenItem: () => ({ ok: true }),
    });
    const { container } = renderView();
    await startEditing(container);
    await changeLabel(container, 1, "検索する");
    await changeId(container, 0, "custId");
    await waitFor(() => expect(renameConfirmBtn()).not.toBeNull());
    await act(async () => { fireEvent.click(renameConfirmBtn()!); });
    await new Promise((r) => setTimeout(r, 100));
    expect(methods()).not.toContain("renameScreenItem");
    await waitFor(() => expect(vi.mocked(showToast).mock.calls.some(([t]) => /項目 ID は変えていません/.test(String(t)))).toBe(true));
    expect(idInput(container, 0).value).toBe("customerId");
    expect(labelInput(container, 1).value).toBe("検索する");
    expect(localStorage.getItem(DRAFT_KEY)).toContain("検索する");
  });
});

describe("保存できなかったとき、下書きと変更ありの印を残す (#1775 の 2)", () => {
  const WRITE_FAILED = "保存できませんでした (ファイルに書けません: 「test-screen-id.json」を保存できませんでした: 書き込む権限がありません (EACCES))。変更は残っています";

  it("ふつうの保存: 理由を知らせ、ブラウザの下書きと打った内容を残す。もう一度保存すると書ける", async () => {
    let fail = true;
    setBridge({ "editSession.save": () => { if (fail) throw new Error(WRITE_FAILED); return { ok: true }; } });
    const { container } = renderView();
    await startEditing(container);
    await changeLabel(container, 1, "検索する");
    await clickSave(container);
    expect(vi.mocked(showToast)).toHaveBeenCalledWith(WRITE_FAILED, "error");
    expect(vi.mocked(showToast)).not.toHaveBeenCalledWith("保存しました");
    expect(localStorage.getItem(DRAFT_KEY)).toContain("検索する");
    expect(labelInput(container, 1).value).toBe("検索する");
    // もう一度
    fail = false;
    await clickSave(container);
    expect(vi.mocked(showToast)).toHaveBeenCalledWith("保存しました");
    expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
  });

  it("上書きの保存 (上書き確認のあと) に失敗: 下書きを消さない (以前は失敗しても消えた)", async () => {
    setBridge({
      "editSession.save": (p) => {
        if ((p as { force?: boolean }).force) throw new Error(WRITE_FAILED);
        return { ok: false, conflict: { other: { editSessionId: "", savedBy: "", savedAt: "2026-12-23T00:00:00Z", displayLabel: "編集セッションの外 (AI など)", kind: "external" } } };
      },
    });
    const { container } = renderView();
    await startEditing(container);
    await changeLabel(container, 1, "検索する");
    await clickSave(container);
    await waitFor(() => expect(container.querySelector('[data-testid="overwrite-confirm-btn"]')).not.toBeNull());
    // 編集セッションの外の書き込みの確認の文 (直したあと)
    const externalText = !!container.querySelector('[data-testid="save-conflict-external"]');
    await act(async () => { fireEvent.click(container.querySelector('[data-testid="overwrite-confirm-btn"]')!); });
    await waitFor(() => expect(calls.some((c) => c.method === "editSession.save" && (c.params as { force?: boolean }).force)).toBe(true));
    await new Promise((r) => setTimeout(r, 50));
    // 直す前: 上書きの失敗を握りつぶして postSave し、下書きを消していた
    expect(localStorage.getItem(DRAFT_KEY)).toContain("検索する");
    expect(labelInput(container, 1).value).toBe("検索する");
    await waitFor(() => expect(vi.mocked(showToast)).toHaveBeenCalledWith(WRITE_FAILED, "error"));
    expect(externalText).toBe(true);
  });

  it("上書き確認でキャンセル: 自分の変更は残り、保存しない", async () => {
    setBridge({
      "editSession.save": () => ({ ok: false, conflict: { other: { editSessionId: "", savedBy: "", savedAt: "2026-12-23T00:00:00Z", displayLabel: "編集セッションの外 (AI など)", kind: "external" } } }),
    });
    const { container } = renderView();
    await startEditing(container);
    await changeLabel(container, 1, "検索する");
    await clickSave(container);
    await waitFor(() => expect(container.querySelector('[data-testid="save-conflict-cancel"]')).not.toBeNull());
    await act(async () => { fireEvent.click(container.querySelector('[data-testid="save-conflict-cancel"]')!); });
    expect(calls.filter((c) => c.method === "editSession.save" && (c.params as { force?: boolean }).force)).toEqual([]);
    expect(localStorage.getItem(DRAFT_KEY)).toContain("検索する");
    expect(labelInput(container, 1).value).toBe("検索する");
  });
});
