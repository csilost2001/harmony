/**
 * ScreenItemsView 統合 component test (#1304 scaffold + #1314 interaction)
 *
 * ScreenItemsView.tsx (events panel / items table / lintIssues 等) の統合 render baseline と編集動作を担保する。
 *
 * mock 戦略:
 *   - 末端モジュール (mcpBridge / store 群 / schema) を vi.mock で固定
 *   - React hooks (useResourceEditor / useEditSession 等) は実 hook を使い、
 *     mcpBridge / store 経由の I/O をモック値で吸収する
 *     (hooks を mock すると実 hook の依存 import が二重変換されて OOM になるため)
 *   - 重い子コンポーネント (SaveConflictDialog / ResumeOrDiscardDialog 等) は no-op mock
 *
 * Step 1: scaffold render baseline (6 test)
 * Step 2: 編集動作 interaction (12 test) — #1314
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, waitFor, fireEvent, act, cleanup } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";

// ---------------------------------------------------------------------------
// mcpBridge mock (最重要: html2canvas / grapesjs の重い import を遮断)
// ---------------------------------------------------------------------------
vi.mock("../../mcp/mcpBridge", () => ({
  mcpBridge: {
    on: vi.fn(),
    off: vi.fn(),
    send: vi.fn(),
    isConnected: () => false,
    getSessionId: () => "test-session-id",
    startWithoutEditor: vi.fn(),
    onStatusChange: vi.fn().mockReturnValue(() => {}),
    onBroadcast: vi.fn().mockReturnValue(() => {}),
    // デフォルト: editSession.list → empty (active session なし) / それ以外 → null
    request: vi.fn().mockImplementation((method: string) => {
      if (method === "editSession.list") {
        return Promise.resolve({ sessions: [] });
      }
      if (method === "editSession.create") {
        return Promise.resolve({
          editSession: {
            id: "mock-session-id",
            resourceType: "screen-item",
            resourceId: "test-screen-id",
            state: "Active",
            participants: { "test-session-id": { role: "Edit" } },
            sequence: 0,
            payload: null,
          },
        });
      }
      return Promise.resolve(null);
    }),
    getExtensions: vi.fn().mockResolvedValue({}),
    onExtensionsChanged: vi.fn().mockReturnValue(() => {}),
  },
}));

// ---------------------------------------------------------------------------
// store mocks (backend I/O を遮断)
// ---------------------------------------------------------------------------
vi.mock("../../store/flowStore", () => ({
  // test-screen-id を screens に含める (存在しない場合に navigate("/screen/list") が呼ばれてアンマウントするため)
  loadProject: vi.fn().mockResolvedValue({
    screens: [{ id: "test-screen-id", name: "テスト画面" }],
  }),
}));

vi.mock("../../store/conventionsStore", () => ({
  loadConventions: vi.fn().mockResolvedValue(null),
}));

vi.mock("../../store/processFlowStore", () => ({
  listProcessFlows: vi.fn().mockResolvedValue([]),
}));

vi.mock("../../store/tableStore", () => ({
  listTables: vi.fn().mockResolvedValue([]),
  loadTable: vi.fn().mockResolvedValue(null),
}));

vi.mock("../../store/viewStore", () => ({
  listViews: vi.fn().mockResolvedValue([]),
  loadView: vi.fn().mockResolvedValue(null),
}));

vi.mock("../../store/genericDefinitionStore", () => ({
  listGenericDefinitions: vi.fn().mockResolvedValue([]),
}));

vi.mock("../../store/screenItemsStore", () => ({
  loadScreenItems: vi.fn().mockResolvedValue({
    screenId: "test-screen-id",
    updatedAt: "2026-01-01T00:00:00Z",
    items: [],
  }),
  saveScreenItems: vi.fn().mockResolvedValue(undefined),
  createEmptyScreenItems: vi.fn().mockReturnValue({
    screenId: "test-screen-id",
    updatedAt: "2026-01-01T00:00:00Z",
    items: [],
  }),
}));

// items 1 件 fixture (S-3 用: events toggle / fragments panel の render 条件を満たす)
// #1355: branded type を bypass するため as unknown as でキャスト
const FIXTURE_SCREEN_ITEMS_ONE_ITEM = ({
  screenId: "test-screen-id",
  updatedAt: "2026-01-01T00:00:00Z",
  items: [
    { id: "customerId", label: "顧客ID", type: "string" as const },
  ],
} as unknown) as Awaited<ReturnType<typeof import("../../store/screenItemsStore").loadScreenItems>>;

// ---------------------------------------------------------------------------
// schema / validator mocks (重い処理回避)
// ---------------------------------------------------------------------------
vi.mock("../../schemas/loadExtensions", () => ({
  loadExtensionsFromBundle: vi.fn().mockReturnValue({ extensions: {} }),
}));

vi.mock("../../schemas/conventionsValidator", () => ({
  checkScreenItemConventionReferences: vi.fn().mockReturnValue([]),
}));

// ---------------------------------------------------------------------------
// 重い子 component mocks (modal 系は DOM に出てこない方が test 軽い)
// ---------------------------------------------------------------------------
// Step 3: dialog mock を marker 出力型に変更 (props 駆動で testid 出力)
// Step 1/2 の test は dialog 条件 (saveConflict truthy or showResumeDialog=true) を
// 満たさないため marker は出現せず、後方互換性を維持する。
vi.mock("../editing/SaveConflictDialog", () => ({
  SaveConflictDialog: ({ conflict }: { conflict: unknown }) =>
    conflict ? <div data-testid="save-conflict-dialog" /> : null,
}));
// #1764: 続きは窓 (ResumeOrDiscardDialog) でなく帯 (ResumeDraftBanner) で出す。同じ marker を出す mock に付け替えた (セレクタの追従)
vi.mock("../editing/ResumeDraftBanner", () => ({
  ResumeDraftBanner: ({ onContinue }: { onContinue?: () => void }) => (
    <div data-testid="resume-or-discard-dialog">
      <button data-testid="resume-or-discard-resume" onClick={onContinue}>resume</button>
    </div>
  ),
}));
vi.mock("./ScreenItemCandidatesModal", () => ({
  ScreenItemCandidatesModal: () => null,
}));

// ---------------------------------------------------------------------------
// SUT import (vi.mock() hoisting 後)
// ---------------------------------------------------------------------------
// 画面の設計を 1 つにまとめた (#1768): 表で見る (今の項目定義の表) は、画面の設計の 1 つの編集 (ScreenEditor) の中で描く
import { ScreenEditor } from "../screen-editor/ScreenEditor";
import { rememberEditSessionOrigin } from "../../utils/editSessionHints";
import { mcpBridge } from "../../mcp/mcpBridge";

// ---------------------------------------------------------------------------
// render helper
// ---------------------------------------------------------------------------
function renderWithRouter(screenId = "test-screen-id") {
  return render(
    <MemoryRouter initialEntries={[`/screen/items/${screenId}`]}>
      <Routes>
        <Route path="/screen/items/:screenId" element={<ScreenEditor screenId={screenId} view="items" />} />
      </Routes>
    </MemoryRouter>,
  );
}

// ---------------------------------------------------------------------------
// Step 2 fixtures
// ---------------------------------------------------------------------------

/** argumentMapping 1 件付きイベントを持つ item */
const FIXTURE_WITH_EVENT_ARGMAP = (({
  screenId: "test-screen-id",
  updatedAt: "2026-01-01T00:00:00Z",
  items: [
    {
      id: "customerId",
      label: "顧客ID",
      type: "string" as const,
      events: [
        {
          id: "ev-1",
          handlerFlowId: "flow-1",
          argumentMapping: { orderId: "@var.action.id" },
        },
      ],
    },
  ],
}) as unknown) as Awaited<ReturnType<typeof import("../../store/screenItemsStore").loadScreenItems>>;

/** effects[] 1 件 (setReadonly, value:boolean) 付きイベントを持つ item */
const FIXTURE_WITH_EVENT_EFFECT_BOOL = (({
  screenId: "test-screen-id",
  updatedAt: "2026-01-01T00:00:00Z",
  items: [
    {
      id: "customerId",
      label: "顧客ID",
      type: "string" as const,
      events: [
        {
          id: "ev-1",
          handlerFlowId: "flow-1",
          effects: [{ kind: "setReadonly" as const, target: "customerId", value: true }],
        },
      ],
    },
  ],
}) as unknown) as Awaited<ReturnType<typeof import("../../store/screenItemsStore").loadScreenItems>>;

/** effects[] 1 件 (setReadonly, value:string 式) 付きイベントを持つ item */
const FIXTURE_WITH_EVENT_EFFECT_EXPR = (({
  screenId: "test-screen-id",
  updatedAt: "2026-01-01T00:00:00Z",
  items: [
    {
      id: "customerId",
      label: "顧客ID",
      type: "string" as const,
      events: [
        {
          id: "ev-1",
          handlerFlowId: "flow-1",
          effects: [{ kind: "setReadonly" as const, target: "customerId", value: "@var.foo" }],
        },
      ],
    },
  ],
}) as unknown) as Awaited<ReturnType<typeof import("../../store/screenItemsStore").loadScreenItems>>;

/** items 2 件 */
const FIXTURE_WITH_TWO_ITEMS = (({
  screenId: "test-screen-id",
  updatedAt: "2026-01-01T00:00:00Z",
  items: [
    { id: "customerId", label: "顧客ID", type: "string" as const },
    { id: "productId", label: "商品ID", type: "string" as const },
  ],
}) as unknown) as Awaited<ReturnType<typeof import("../../store/screenItemsStore").loadScreenItems>>;

// ---------------------------------------------------------------------------
// helper: 「編集開始」ボタンをクリックして editing モードに切り替える
//   (mode.kind === "editing" になると isReadonly=false → updateWithDraft が有効化)
// ---------------------------------------------------------------------------
async function startEditingMode(container: HTMLElement): Promise<void> {
  // 「編集開始」ボタンが出るまで待つ (mode=readonly の時に表示される)
  // data-testid="edit-mode-start" を使うと確実
  await waitFor(() => {
    const btn = container.querySelector<HTMLButtonElement>('[data-testid="edit-mode-start"]');
    expect(btn).not.toBeNull();
  }, { timeout: 3000 });
  const startBtn = container.querySelector<HTMLButtonElement>('[data-testid="edit-mode-start"]')!;
  await act(async () => {
    fireEvent.click(startBtn);
  });
  // edit mode になるまで待つ (「保存」ボタン data-testid="edit-mode-save" が出る)
  await waitFor(() => {
    const saveBtn = container.querySelector<HTMLButtonElement>('[data-testid="edit-mode-save"]');
    expect(saveBtn).not.toBeNull();
  }, { timeout: 3000 });
}

// ---------------------------------------------------------------------------
// helper: その項目のイベントを開く。#1768 の 4 段目で行を開く欄 (イベントの欄) をやめたので、行を選んで右の詳細の「動き」で
// 最初のイベントを開き、「終わったあとにすること」の畳みを開く (セレクタの追従。効果の欄は同じ部品 EventEffectsEditor)
// ---------------------------------------------------------------------------
async function expandEventPanel(container: HTMLElement): Promise<void> {
  await waitFor(() => expect(container.querySelector('tr[data-grid-row="0"] td.screen-items-no')).not.toBeNull(), { timeout: 3000 });
  await act(async () => { fireEvent.click(container.querySelector('tr[data-grid-row="0"] td.screen-items-no')!); });
  await waitFor(() => expect(container.querySelector('[data-testid="detail-tab-behavior"]')).not.toBeNull(), { timeout: 3000 });
  await act(async () => { fireEvent.click(container.querySelector('[data-testid="detail-tab-behavior"]')!); });
  await waitFor(() => expect(container.querySelector('[data-event-index="0"] .sld-event-head')).not.toBeNull(), { timeout: 3000 });
  const ev = container.querySelector('[data-event-index="0"]')!;
  if (!ev.classList.contains("is-open")) await act(async () => { fireEvent.click(ev.querySelector(".sld-event-head")!); });
  await waitFor(() => expect(container.querySelector('[data-event-index="0"] details.sld-effects-fold')).not.toBeNull(), { timeout: 3000 });
  const fold = container.querySelector<HTMLDetailsElement>('[data-event-index="0"] details.sld-effects-fold')!;
  fold.open = true;
}

// ---------------------------------------------------------------------------
// afterEach cleanup (act() 警告 24 件解消 — #1313 scaffold から継承の pre-existing)
// ---------------------------------------------------------------------------
afterEach(async () => {
  cleanup();
  // 試験ごとの画面項目 (mockResolvedValue) を、既定 (項目 0 件) に戻す。
  // 編集を始めると原本を読み直すので (#1775: 元の版 = 画面が実際に読んだ中身)、1 回目だけの差し替え (Once) では足りない
  const { loadScreenItems } = await import("../../store/screenItemsStore");
  vi.mocked(loadScreenItems).mockResolvedValue({ screenId: "test-screen-id", updatedAt: "2026-01-01T00:00:00Z", items: [] } as never);
});

// ---------------------------------------------------------------------------
// tests (Step 1: scaffold render baseline)
// ---------------------------------------------------------------------------
describe("ScreenItemsView (統合 scaffold)", () => {
  it("1. 基本 render が成功する (例外なく描画)", async () => {
    const { container } = renderWithRouter();
    expect(container.firstChild).not.toBeNull();
    // 非同期 useEffect の state 更新が act() 外で起きる警告を解消するため、初期 load 完了まで待つ
    await waitFor(() => {
      expect(container.querySelector(".screen-items-view")).not.toBeNull();
    }, { timeout: 3000 });
  });

  it("2. screen-items-view container が存在する", async () => {
    const { container } = renderWithRouter();
    // ScreenItemsView のルート div は className "screen-items-view" を持つ
    // waitFor で非同期 useEffect の完了を待ち、act() 外の state 更新警告を解消する
    await waitFor(() => {
      const view = container.querySelector(".screen-items-view");
      expect(view).not.toBeNull();
    }, { timeout: 3000 });
  });

  it("3. items 0 件で items table 領域が render される (非同期ロード後)", async () => {
    const { container } = renderWithRouter();
    // items table は file ロード完了後に <table> 要素として描画される
    await waitFor(() => {
      const table = container.querySelector("table");
      expect(table).not.toBeNull();
    }, { timeout: 3000 });
  });

  it("4. items 1 件状態で、行を選ぶと右の詳細にその項目が出て、「動き」のタブがある (行を開く欄はやめた #1768 仕様 2.4)", async () => {
    const { loadScreenItems } = await import("../../store/screenItemsStore");
    vi.mocked(loadScreenItems).mockResolvedValue(FIXTURE_SCREEN_ITEMS_ONE_ITEM);

    const { container } = renderWithRouter();
    await waitFor(() => expect(container.querySelector('tr[data-grid-row="0"] td.screen-items-no')).not.toBeNull(), { timeout: 3000 });
    // 行の操作は 2 つ (自動の ID に戻す・削除)。行を開く「…」は無い
    expect(container.querySelector('[data-testid="item-row-more"]')).toBeNull();
    expect(container.querySelector('[data-testid="item-row-reset-id"]')).not.toBeNull();
    fireEvent.click(container.querySelector('tr[data-grid-row="0"] td.screen-items-no')!);
    await waitFor(() => expect(container.querySelector('[data-testid="layout-inspector"]')).not.toBeNull(), { timeout: 3000 });
    expect(container.querySelector('[data-testid="detail-tab-behavior"]')).not.toBeNull();
  });

  it("5. screen-items-toolbar と「項目追加」ボタンが render される", async () => {
    const { container } = renderWithRouter();
    // S-1: items 0 件でもツールバーは必ず render される
    // screen-items-toolbar div の存在と、その中の「項目追加」ボタンを具体的に確認
    await waitFor(() => {
      const toolbar = container.querySelector(".screen-items-toolbar");
      expect(toolbar).not.toBeNull();
      // 「項目追加」ボタン (.screen-items-add) が 1 つ以上存在すること
      const addButtons = container.querySelectorAll(".screen-items-add");
      expect(addButtons.length).toBeGreaterThan(0);
    }, { timeout: 3000 });
  });
});

// ---------------------------------------------------------------------------
// tests (Step 2: 編集動作 interaction — #1314)
// ---------------------------------------------------------------------------
describe("ScreenItemsView (Step 2: 編集動作)", () => {
  // Step 2 全体で editing mode の mock を有効にする
  // (mcpBridge.request が editSession.create に EditSession オブジェクトを返す)
  beforeEach(() => {
    vi.mocked(mcpBridge.request).mockImplementation((method: string) => {
      if (method === "editSession.list") {
        return Promise.resolve({ sessions: [] });
      }
      if (method === "editSession.create") {
        return Promise.resolve({
          editSession: {
            id: "mock-session-id",
            resourceType: "screen-item",
            resourceId: "test-screen-id",
            state: "Active",
            participants: { "test-session-id": { role: "Edit" } },
            sequence: 0,
            payload: null,
          },
        });
      }
      return Promise.resolve(null);
    });
  });

  // -------------------------------------------------------------------------
  describe("argumentMapping CRUD (#1288 連動)", () => {
    // #1768 の 4 段目: イベントの欄 (行を開く欄) をやめ、右の詳細の「動き」の「渡す値」で同じことをする (セレクタの追従)。
    // アクションの入力に無い名前の受け渡しは、消さずに「入力に無い」の札で並ぶ (仕様 2.3.5)
    it("7. 渡す値の名前を足すと、受け渡しの行が +1 (1件 → 2件)", async () => {
      const { loadScreenItems } = await import("../../store/screenItemsStore");
      vi.mocked(loadScreenItems).mockResolvedValue(FIXTURE_WITH_EVENT_ARGMAP);

      const { container } = renderWithRouter();
      await startEditingMode(container);
      await expandEventPanel(container);

      await waitFor(() => expect(container.querySelectorAll(".sld-arg-row").length).toBe(1), { timeout: 3000 });
      const addInput = container.querySelector<HTMLInputElement>('input[aria-label="渡す値の名前を足す"]')!;
      await act(async () => { fireEvent.change(addInput, { target: { value: "storeCode" } }); });
      await act(async () => { fireEvent.keyDown(addInput, { key: "Enter" }); });
      await waitFor(() => expect(container.querySelectorAll(".sld-arg-row").length).toBe(2), { timeout: 3000 });
      expect(container.querySelector('[data-testid="detail-arg-storeCode"]')).not.toBeNull();
    });

    it("8. 渡す値の欄の変更が DOM に反映される", async () => {
      const { loadScreenItems } = await import("../../store/screenItemsStore");
      vi.mocked(loadScreenItems).mockResolvedValue(FIXTURE_WITH_EVENT_ARGMAP);

      const { container } = renderWithRouter();
      await startEditingMode(container);
      await expandEventPanel(container);

      await waitFor(() => {
        const v = container.querySelector<HTMLInputElement>('[data-testid="detail-arg-orderId"] input');
        expect(v?.value).toBe("@var.action.id");
      }, { timeout: 3000 });
      const v = container.querySelector<HTMLInputElement>('[data-testid="detail-arg-orderId"] input')!;
      await act(async () => { fireEvent.change(v, { target: { value: "@screen.customerId" } }); });
      await waitFor(() => expect(container.querySelector<HTMLInputElement>('[data-testid="detail-arg-orderId"] input')!.value).toBe("@screen.customerId"), { timeout: 3000 });
    });

    it("9. 受け渡しを消すボタンで、受け渡しの行が -1 (1件 → 0件)", async () => {
      const { loadScreenItems } = await import("../../store/screenItemsStore");
      vi.mocked(loadScreenItems).mockResolvedValue(FIXTURE_WITH_EVENT_ARGMAP);

      const { container } = renderWithRouter();
      await startEditingMode(container);
      await expandEventPanel(container);

      await waitFor(() => expect(container.querySelectorAll(".sld-arg-row").length).toBe(1), { timeout: 3000 });
      const delBtn = container.querySelector<HTMLButtonElement>('[data-testid="detail-arg-orderId"] button[title="この受け渡しを消す"]');
      expect(delBtn).not.toBeNull();
      await act(async () => { fireEvent.click(delBtn!); });
      await waitFor(() => expect(container.querySelectorAll(".sld-arg-row").length).toBe(0), { timeout: 3000 });
    });
  });

  // -------------------------------------------------------------------------
  describe("effects[] CRUD (#1287 連動)", () => {
    it("10. 「効果追加」ボタンで effect が +1 (0件 → 1件)", async () => {
      const { loadScreenItems } = await import("../../store/screenItemsStore");
      // argumentMapping のみのfixture (effects なし)
      vi.mocked(loadScreenItems).mockResolvedValue(({
        ...FIXTURE_WITH_EVENT_ARGMAP,
        items: [
          { ...FIXTURE_WITH_EVENT_ARGMAP.items[0], events: [{ id: "ev-1", handlerFlowId: "flow-1" }] },
        ],
      } as unknown) as Awaited<ReturnType<typeof loadScreenItems>>);

      const { container } = renderWithRouter();
      await startEditingMode(container);
      await expandEventPanel(container);

      // 初期 0 件
      await waitFor(() => {
        const effectRows = container.querySelectorAll(".screen-items-event-effect-row");
        expect(effectRows.length).toBe(0);
      }, { timeout: 3000 });

      // 「効果追加」ボタン (title="効果を追加")
      const addEffectBtn = Array.from(container.querySelectorAll("button")).find(
        (btn) => btn.title === "効果を追加"
      );
      expect(addEffectBtn).not.toBeUndefined();
      await act(async () => {
        fireEvent.click(addEffectBtn!);
      });

      await waitFor(() => {
        const effectRows = container.querySelectorAll(".screen-items-event-effect-row");
        expect(effectRows.length).toBe(1);
      }, { timeout: 3000 });
    });

    it("11. kind selector を setReadonly → setOptions に変更すると ReferenceCompletionInput が出現する", async () => {
      const { loadScreenItems } = await import("../../store/screenItemsStore");
      vi.mocked(loadScreenItems).mockResolvedValue(FIXTURE_WITH_EVENT_EFFECT_BOOL);

      const { container } = renderWithRouter();
      await startEditingMode(container);
      await expandEventPanel(container);

      // effect row の select を確認 (初期 setReadonly)
      await waitFor(() => {
        const effectRow = container.querySelector(".screen-items-event-effect-row");
        expect(effectRow).not.toBeNull();
        const select = effectRow!.querySelector<HTMLSelectElement>(
          "select.screen-items-event-effect-kind"
        );
        expect(select).not.toBeNull();
        expect(select!.value).toBe("setReadonly");
      }, { timeout: 3000 });

      const effectRow = container.querySelector(".screen-items-event-effect-row")!;
      const kindSelect = effectRow.querySelector<HTMLSelectElement>(
        "select.screen-items-event-effect-kind"
      )!;

      await act(async () => {
        fireEvent.change(kindSelect, { target: { value: "setOptions" } });
      });

      // setOptions 用の placeholder "@options.<name> / catalogRef / 式" が出現すること
      await waitFor(() => {
        const optionsInput = container.querySelector<HTMLInputElement>(
          "input[placeholder='例: @options.<name> / catalogRef / 式']"
        ) ?? container.querySelector<HTMLElement>("[placeholder='例: @options.<name> / catalogRef / 式']");
        expect(optionsInput).not.toBeNull();
      }, { timeout: 3000 });
    });

    it("12. value (boolean) checkbox の変更が DOM に反映される (true → false)", async () => {
      const { loadScreenItems } = await import("../../store/screenItemsStore");
      vi.mocked(loadScreenItems).mockResolvedValue(FIXTURE_WITH_EVENT_EFFECT_BOOL);

      const { container } = renderWithRouter();
      await startEditingMode(container);
      await expandEventPanel(container);

      // boolean checkbox が存在し checked=true
      await waitFor(() => {
        const checkbox = container.querySelector<HTMLInputElement>(
          ".screen-items-event-effect-value-boolean input[type='checkbox']"
        );
        expect(checkbox).not.toBeNull();
        expect(checkbox!.checked).toBe(true);
      }, { timeout: 3000 });

      const checkbox = container.querySelector<HTMLInputElement>(
        ".screen-items-event-effect-value-boolean input[type='checkbox']"
      )!;

      await act(async () => {
        fireEvent.click(checkbox);
      });

      await waitFor(() => {
        const updated = container.querySelector<HTMLInputElement>(
          ".screen-items-event-effect-value-boolean input[type='checkbox']"
        );
        expect(updated!.checked).toBe(false);
      }, { timeout: 3000 });
    });

    it("13. 削除ボタンで effect が -1 (1件 → 0件)", async () => {
      const { loadScreenItems } = await import("../../store/screenItemsStore");
      vi.mocked(loadScreenItems).mockResolvedValue(FIXTURE_WITH_EVENT_EFFECT_BOOL);

      const { container } = renderWithRouter();
      await startEditingMode(container);
      await expandEventPanel(container);

      // 初期 1 件
      await waitFor(() => {
        const effectRows = container.querySelectorAll(".screen-items-event-effect-row");
        expect(effectRows.length).toBe(1);
      }, { timeout: 3000 });

      // 削除ボタン (title="効果を削除")
      const delEffectBtn = Array.from(container.querySelectorAll("button")).find(
        (btn) => btn.title === "効果を削除"
      );
      expect(delEffectBtn).not.toBeUndefined();
      await act(async () => {
        fireEvent.click(delEffectBtn!);
      });

      await waitFor(() => {
        const effectRows = container.querySelectorAll(".screen-items-event-effect-row");
        expect(effectRows.length).toBe(0);
      }, { timeout: 3000 });
    });
  });

  // -------------------------------------------------------------------------
  describe("setReadonly UI mode 切替 (#1303 課題 1)", () => {
    it("14. boolean → 式モード切替: 「式に切替」click で checkbox 消えて text input 出現", async () => {
      const { loadScreenItems } = await import("../../store/screenItemsStore");
      vi.mocked(loadScreenItems).mockResolvedValue(FIXTURE_WITH_EVENT_EFFECT_BOOL);

      const { container } = renderWithRouter();
      await startEditingMode(container);
      await expandEventPanel(container);

      // boolean モードの確認 (checkbox あり)
      await waitFor(() => {
        const checkbox = container.querySelector(
          ".screen-items-event-effect-value-boolean input[type='checkbox']"
        );
        expect(checkbox).not.toBeNull();
      }, { timeout: 3000 });

      // 「式に切替」button
      const switchBtn = Array.from(container.querySelectorAll("button")).find(
        (btn) => btn.title === "式モードに切替"
      );
      expect(switchBtn).not.toBeUndefined();
      await act(async () => {
        fireEvent.click(switchBtn!);
      });

      await waitFor(() => {
        // checkbox が消えること
        const checkbox = container.querySelector(
          ".screen-items-event-effect-value-boolean input[type='checkbox']"
        );
        expect(checkbox).toBeNull();
        // expression input が出現すること
        const exprInput = container.querySelector<HTMLInputElement>(
          "input[placeholder='例: @var.* / TemplateString 式']"
        );
        expect(exprInput).not.toBeNull();
      }, { timeout: 3000 });
    });

    it("15. 式 → boolean モード切替: 「boolean に戻す」click で text input 消えて checkbox 出現", async () => {
      const { loadScreenItems } = await import("../../store/screenItemsStore");
      vi.mocked(loadScreenItems).mockResolvedValue(FIXTURE_WITH_EVENT_EFFECT_EXPR);

      const { container } = renderWithRouter();
      await startEditingMode(container);
      await expandEventPanel(container);

      // expression モードの確認 (text input あり)
      await waitFor(() => {
        const exprInput = container.querySelector<HTMLInputElement>(
          "input[placeholder='例: @var.* / TemplateString 式']"
        );
        expect(exprInput).not.toBeNull();
      }, { timeout: 3000 });

      // 「boolean に戻す」button
      const switchBtn = Array.from(container.querySelectorAll("button")).find(
        (btn) => btn.title === "boolean モードに切替"
      );
      expect(switchBtn).not.toBeUndefined();
      await act(async () => {
        fireEvent.click(switchBtn!);
      });

      await waitFor(() => {
        // expression input が消えること
        const exprInput = container.querySelector(
          "input[placeholder='例: @var.* / TemplateString 式']"
        );
        expect(exprInput).toBeNull();
        // checkbox が出現すること (boolean モードに戻った)
        const checkbox = container.querySelector(
          ".screen-items-event-effect-value-boolean input[type='checkbox']"
        );
        expect(checkbox).not.toBeNull();
      }, { timeout: 3000 });
    });
  });

  // -------------------------------------------------------------------------
  describe("items table 行 CRUD", () => {
    it("16. 「項目追加」ボタンで tbody tr が +1 (0件 → 1件)", async () => {
      const { container } = renderWithRouter();

      // 編集モードに切り替え
      await startEditingMode(container);

      // 初期 0 件: table は render されているが tbody の data 行はない
      await waitFor(() => {
        const table = container.querySelector("table");
        expect(table).not.toBeNull();
      }, { timeout: 3000 });

      // .screen-items-add ボタン (「項目追加」の方、最初の 1 つ)
      await waitFor(() => {
        const addBtn = container.querySelector<HTMLButtonElement>(".screen-items-add");
        expect(addBtn).not.toBeNull();
      }, { timeout: 3000 });

      const addBtn = container.querySelector<HTMLButtonElement>(".screen-items-add")!;
      await act(async () => {
        fireEvent.click(addBtn);
      });

      await waitFor(() => {
        // items 行は aria-label="行X を選択" で識別できる (checkbox 列)
        const rowCheckboxes = container.querySelectorAll("[aria-label*='を選択']:not([aria-label='全選択'])");
        expect(rowCheckboxes.length).toBe(1);
      }, { timeout: 3000 });
    });

    it("17. 既存 item の削除ボタンで tbody tr が -1 (2件 → 1件)", async () => {
      const { loadScreenItems } = await import("../../store/screenItemsStore");
      vi.mocked(loadScreenItems).mockResolvedValue(FIXTURE_WITH_TWO_ITEMS);

      const { container } = renderWithRouter();
      await startEditingMode(container);

      // 初期 2 件確認
      await waitFor(() => {
        const rowCheckboxes = container.querySelectorAll("[aria-label*='を選択']:not([aria-label='全選択'])");
        expect(rowCheckboxes.length).toBe(2);
      }, { timeout: 3000 });

      // 最初の行の「削除」(文字つき。#1763 でセレクタを追従)
      const delBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-testid="item-row-delete"]'))[0];
      expect(delBtn).not.toBeUndefined();
      await act(async () => {
        fireEvent.click(delBtn);
      });

      await waitFor(() => {
        const rowCheckboxes = container.querySelectorAll("[aria-label*='を選択']:not([aria-label='全選択'])");
        expect(rowCheckboxes.length).toBe(1);
      }, { timeout: 3000 });
    });

    it("18. 連続「項目追加」2 回で tbody tr が 2 件になる (件数増加のみ確認、auto-id 採番は handleAddItem 外で実施)", async () => {
      const { container } = renderWithRouter();

      // 編集モードに切り替え
      await startEditingMode(container);

      // table が render されるまで待つ
      await waitFor(() => {
        const addBtn = container.querySelector<HTMLButtonElement>(".screen-items-add");
        expect(addBtn).not.toBeNull();
      }, { timeout: 3000 });

      // S-3: 初期状態 (0 件) を明示 — 他 CRUD test の両端 assert パターンに整合
      const initialRows = container.querySelectorAll("[aria-label*='を選択']:not([aria-label='全選択'])");
      expect(initialRows.length).toBe(0);

      const addBtn = container.querySelector<HTMLButtonElement>(".screen-items-add")!;

      // 1 回目追加
      await act(async () => {
        fireEvent.click(addBtn);
      });
      await waitFor(() => {
        const rows = container.querySelectorAll("[aria-label*='を選択']:not([aria-label='全選択'])");
        expect(rows.length).toBe(1);
      }, { timeout: 3000 });

      // 2 回目追加
      await act(async () => {
        fireEvent.click(addBtn);
      });
      await waitFor(() => {
        const rows = container.querySelectorAll("[aria-label*='を選択']:not([aria-label='全選択'])");
        expect(rows.length).toBe(2);
      }, { timeout: 3000 });
    });
  });
});

// ---------------------------------------------------------------------------
// tests (Step 3: autosave / draft / lock — #1315)
//
// 設計: ISSUE #1315 comment
//   https://github.com/csilost2001/harmony/issues/1315#issuecomment-4528558182
//
// 観点 (test 19-25):
//   - autosave debounce (#19-#21): updateWithDraft 経由の editSession.update が
//     300ms debounce で 1 回に圧縮されること、保存時には即 flush されること
//   - edit-session draft (#22-#23): readonly mode で自分の Active session が
//     残っていた場合に ResumeOrDiscardDialog が出現、Resume click で startEditing
//     (= editSession.create) が呼ばれること
//   - lock / saveConflict (#24-#25): backend が {ok:false, conflict:...} を返した
//     場合に SaveConflictDialog が表示されること、editSession.list が正しい
//     {resourceType, resourceId} で呼ばれていること (sanity)
// ---------------------------------------------------------------------------

/**
 * editing mode 用の mock implementation を返す。
 * editSession.list / editSession.create / editSession.save / editSession.update を
 * デフォルト挙動 (それぞれ妥当な response) で返す factory。
 * 個別 test は必要に応じて mockImplementation を差し替えて override する。
 */
function makeDefaultBridgeImpl(overrides: Partial<Record<string, (params: unknown) => unknown | Promise<unknown>>> = {}) {
  return (method: string, params?: unknown) => {
    if (overrides[method]) {
      return Promise.resolve(overrides[method]!(params));
    }
    if (method === "editSession.list") {
      return Promise.resolve({ sessions: [] });
    }
    if (method === "editSession.create") {
      return Promise.resolve({
        editSession: {
          id: "mock-session-id",
          resourceType: "screen-item",
          resourceId: "test-screen-id",
          state: "Active",
          participants: { "test-session-id": { role: "Edit" } },
          sequence: 0,
          payload: null,
        },
      });
    }
    if (method === "editSession.save") {
      return Promise.resolve({ ok: true });
    }
    if (method === "editSession.update") {
      return Promise.resolve(null);
    }
    return Promise.resolve(null);
  };
}

describe("ScreenItemsView (Step 3: autosave / draft / lock)", () => {
  beforeEach(async () => {
    // editing mode サポート (Step 2 と同等の base impl + editSession.save/update を追加)
    vi.mocked(mcpBridge.request).mockImplementation(makeDefaultBridgeImpl() as never);

    // Step 1/2 test が localStorage に draft を残す + setTimeout(300) が pending のまま
    // 終わるため、Step 3 の autosave debounce 観測前に必ず flush + clear する。
    //   - localStorage.clear(): 旧 draft (effects 等) が useResourceEditor.reload で
    //     restoreされてしまい計測前の payload を汚染するのを防ぐ
    //   - 350ms 待機: 前 test の updateSilentWithDraft 由来の setTimeout(300) が
    //     unmount 後も pending で残っており、本 test の計測窓に紛れ込むのを防ぐ
    //   (PR #1326 review MF-1: fake timer → real timer 切替に伴う追加防御)
    localStorage.clear();
    await new Promise((resolve) => setTimeout(resolve, 350));
    vi.mocked(mcpBridge.request).mockClear();
  });

  // -------------------------------------------------------------------------
  describe("autosave debounce (#19-#21)", () => {
    it("19. 編集 1 回 → 300ms 後に editSession.update が 1 回呼ばれる", async () => {
      const { loadScreenItems } = await import("../../store/screenItemsStore");
      vi.mocked(loadScreenItems).mockResolvedValue(FIXTURE_SCREEN_ITEMS_ONE_ITEM);

      const { container } = renderWithRouter();
      await startEditingMode(container);

      // editing mode 移行時に editSession.create が呼ばれているので clear して計測開始
      vi.mocked(mcpBridge.request).mockClear();

      // ID 列の input (Identifier 入力欄) を 1 回編集 → updateSilentWithDraft 経由で
      // debounce timer が start する
      // tbody の最初の行の最初の text input (= ID 入力欄) を取得
      const idInput = container.querySelector<HTMLInputElement>(
        "tbody tr input[type='text']"
      );
      expect(idInput).not.toBeNull();

      await act(async () => {
        fireEvent.change(idInput!, { target: { value: "customerCode" } });
      });

      // debounce 完了 (300ms) を超えて 350ms 実時間待機
      // (fake timer + shouldAdvanceTime は full-file 実行で real-time 二重計上による
      //  事前 flush flake を起こすため real timer に統一、PR #1326 review MF-1)
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 350));
      });

      // editSession.update が **1 回だけ** 呼ばれたこと
      const updateCalls = vi.mocked(mcpBridge.request).mock.calls.filter(
        ([m]) => m === "editSession.update"
      );
      expect(updateCalls.length).toBe(1);
    });

    it("20. 連続 2 編集 (各 100ms 間隔) → debounce で 1 回に圧縮される", async () => {
      const { loadScreenItems } = await import("../../store/screenItemsStore");
      vi.mocked(loadScreenItems).mockResolvedValue(FIXTURE_SCREEN_ITEMS_ONE_ITEM);

      const { container } = renderWithRouter();
      await startEditingMode(container);

      vi.mocked(mcpBridge.request).mockClear();

      const idInput = container.querySelector<HTMLInputElement>(
        "tbody tr input[type='text']"
      );
      expect(idInput).not.toBeNull();

      // 1 回目編集
      await act(async () => {
        fireEvent.change(idInput!, { target: { value: "x1" } });
      });

      // 100ms 経過 (debounce 未 flush) — real timer wait
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
      });

      // 2 回目編集 (previous timer reset)
      await act(async () => {
        fireEvent.change(idInput!, { target: { value: "x2" } });
      });

      // 300ms 進める (合計 400ms だが 2 回目から 300ms = flush) — real timer wait
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 300));
      });

      // editSession.update は 1 回だけ呼ばれること (debounce 圧縮)
      const updateCalls = vi.mocked(mcpBridge.request).mock.calls.filter(
        ([m]) => m === "editSession.update"
      );
      expect(updateCalls.length).toBe(1);
    });

    it("21. 「保存」click → editSession.save 呼ばれる + editSession.update flush + 保存後 timer 残存しない", async () => {
      const { loadScreenItems } = await import("../../store/screenItemsStore");
      vi.mocked(loadScreenItems).mockResolvedValue(FIXTURE_SCREEN_ITEMS_ONE_ITEM);

      const { container } = renderWithRouter();
      await startEditingMode(container);

      vi.mocked(mcpBridge.request).mockClear();

      const idInput = container.querySelector<HTMLInputElement>(
        "tbody tr input[type='text']"
      );
      expect(idInput).not.toBeNull();

      // 編集 → debounce timer start
      await act(async () => {
        fireEvent.change(idInput!, { target: { value: "x" } });
      });

      // 100ms だけ実時間 wait (debounce 300ms 未満なので pending のまま)
      // 続いて 即座に「保存」click → handleSave 内で clearTimeout + 直接 flush するため
      // editSession.update は **厳密に 1 回** だけ呼ばれる
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 100));
      });

      // 「保存」button click
      const saveBtn = container.querySelector<HTMLButtonElement>('[data-testid="edit-mode-save"]');
      expect(saveBtn).not.toBeNull();
      await act(async () => {
        fireEvent.click(saveBtn!);
      });

      // editSession.save が呼ばれること
      await waitFor(() => {
        const saveCalls = vi.mocked(mcpBridge.request).mock.calls.filter(
          ([m]) => m === "editSession.save"
        );
        expect(saveCalls.length).toBe(1);
      }, { timeout: 3000 });

      // editSession.update は handleSave 内で clearTimeout + 直接 flush するため
      // **厳密に 1 回** (PR #1326 review SF-1: MF-1 解消で flake 要因消滅、tighten 可能)
      const afterSaveUpdateCount = vi.mocked(mcpBridge.request).mock.calls.filter(
        ([m]) => m === "editSession.update"
      ).length;
      expect(afterSaveUpdateCount).toBe(1);

      // さらに 400ms 実時間待っても update は増えない (handleSave 内で timer cleared)
      // = 保存処理の本質契約: pending debounce が save 後にゾンビ発火しない
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 400));
      });
      const finalUpdateCount = vi.mocked(mcpBridge.request).mock.calls.filter(
        ([m]) => m === "editSession.update"
      ).length;
      expect(finalUpdateCount).toBe(afterSaveUpdateCount);
    });
  });

  // -------------------------------------------------------------------------
  describe("edit-session draft (#22-#23)", () => {
    it("22. editSession.list が my Active session を返す → ResumeOrDiscardDialog marker 表示", async () => {
      // #1768: 印の分からないセッションは前の版の続き (仕様 4.4) になったので、この画面 (新しい形) で作ったセッションとして試す
      rememberEditSessionOrigin("es-existing", "screen");
      // editSession.list を「my Active session 1 件」を返すよう差し替え
      vi.mocked(mcpBridge.request).mockImplementation(
        makeDefaultBridgeImpl({
          "editSession.list": () => ({
            sessions: [
              {
                id: "es-existing",
                resourceType: "screen-item",
                resourceId: "test-screen-id",
                state: "Active",
                participants: { "test-session-id": { role: "Edit" } },
                // 保存していない変更が残っている (sequence が、最後の保存より進んでいる)。ISSUE #1528 で、確認を出す条件を「未保存の変更が残っているとき」に絞った
                sequence: 2,
                saveHistory: [],
                payload: null,
              },
            ],
          }),
        }) as never,
      );

      const { container } = renderWithRouter();

      // readonly mode のままで Resume dialog 表示を待つ (startEditingMode は呼ばない)
      await waitFor(() => {
        const marker = container.querySelector('[data-testid="resume-or-discard-dialog"]');
        expect(marker).not.toBeNull();
      }, { timeout: 3000 });
    });

    it("22b. 保存したまま (編集中のまま) 残っている自分のセッションは、続きではないので、確認を出さない (ISSUE #1528)", async () => {
      vi.mocked(mcpBridge.request).mockImplementation(
        makeDefaultBridgeImpl({
          "editSession.list": () => ({
            sessions: [
              {
                id: "es-saved",
                resourceType: "screen-item",
                resourceId: "test-screen-id",
                state: "Active",
                participants: { "test-session-id": { role: "Edit" } },
                sequence: 2,
                saveHistory: [{ savedBy: "test-session-id", savedAt: "2026-10-17T00:00:00.000Z", sequence: 2 }],
                payload: null,
              },
            ],
          }),
        }) as never,
      );

      const { container } = renderWithRouter();
      await act(async () => { await new Promise((r) => setTimeout(r, 400)); });
      expect(container.querySelector('[data-testid="resume-or-discard-dialog"]')).toBeNull();
    });

    it("23. Resume click → startEditing (editSession.create) が呼ばれる", async () => {
      rememberEditSessionOrigin("es-existing", "screen"); // #1768 (22 と同じ)
      vi.mocked(mcpBridge.request).mockImplementation(
        makeDefaultBridgeImpl({
          "editSession.list": () => ({
            sessions: [
              {
                id: "es-existing",
                resourceType: "screen-item",
                resourceId: "test-screen-id",
                state: "Active",
                participants: { "test-session-id": { role: "Edit" } },
                // 保存していない変更が残っている (sequence が、最後の保存より進んでいる)。ISSUE #1528 で、確認を出す条件を「未保存の変更が残っているとき」に絞った
                sequence: 2,
                saveHistory: [],
                payload: null,
              },
            ],
          }),
        }) as never,
      );

      const { container } = renderWithRouter();

      await waitFor(() => {
        const marker = container.querySelector('[data-testid="resume-or-discard-dialog"]');
        expect(marker).not.toBeNull();
      }, { timeout: 3000 });

      // resume click 前の create 呼び出し履歴をクリア
      vi.mocked(mcpBridge.request).mockClear();

      const resumeBtn = container.querySelector<HTMLButtonElement>(
        '[data-testid="resume-or-discard-resume"]'
      );
      expect(resumeBtn).not.toBeNull();
      await act(async () => {
        fireEvent.click(resumeBtn!);
      });

      await waitFor(() => {
        const createCalls = vi.mocked(mcpBridge.request).mock.calls.filter(
          ([m]) => m === "editSession.create"
        );
        expect(createCalls.length).toBeGreaterThanOrEqual(1);
      }, { timeout: 3000 });
    });
  });

  // -------------------------------------------------------------------------
  describe("lock / saveConflict (#24-#25)", () => {
    it("24. 保存 click → backend 返却 {ok:false, conflict} → SaveConflictDialog marker 表示", async () => {
      vi.mocked(mcpBridge.request).mockImplementation(
        makeDefaultBridgeImpl({
          "editSession.save": () => ({
            ok: false,
            conflict: {
              other: {
                savedAt: "2026-01-02T00:00:00Z",
                ownerSessionId: "other-session",
              },
            },
          }),
        }) as never,
      );

      const { loadScreenItems } = await import("../../store/screenItemsStore");
      vi.mocked(loadScreenItems).mockResolvedValue(FIXTURE_SCREEN_ITEMS_ONE_ITEM);

      const { container } = renderWithRouter();
      await startEditingMode(container);

      // 変更がなければ「保存」は押せないので、項目 ID を 1 文字変えてから「保存」click
      const idInput = container.querySelector<HTMLInputElement>('.screen-items-table input[placeholder="例: email"]');
      expect(idInput).not.toBeNull();
      await act(async () => { fireEvent.change(idInput!, { target: { value: `${idInput!.value}x` } }); });
      const saveBtn = container.querySelector<HTMLButtonElement>('[data-testid="edit-mode-save"]');
      expect(saveBtn).not.toBeNull();
      await act(async () => {
        fireEvent.click(saveBtn!);
      });

      // SaveConflictDialog marker が表示されること
      await waitFor(() => {
        const marker = container.querySelector('[data-testid="save-conflict-dialog"]');
        expect(marker).not.toBeNull();
      }, { timeout: 3000 });
    });

    it("25. mcpBridge.request の calls 履歴に editSession.list {resourceType:'screen-item', resourceId:'test-screen-id'} が含まれる (sanity)", async () => {
      renderWithRouter();

      // ResumeOrDiscardDialog effect が editSession.list を呼ぶことを待つ
      await waitFor(() => {
        const listCalls = vi.mocked(mcpBridge.request).mock.calls.filter(
          ([m]) => m === "editSession.list"
        );
        expect(listCalls.length).toBeGreaterThanOrEqual(1);
      }, { timeout: 3000 });

      // params が想定通り {resourceType, resourceId} を持つ call が存在すること
      const matchedCall = vi.mocked(mcpBridge.request).mock.calls.find(([m, params]) => {
        if (m !== "editSession.list") return false;
        const p = params as { resourceType?: string; resourceId?: string } | undefined;
        return p?.resourceType === "screen-item" && p?.resourceId === "test-screen-id";
      });
      expect(matchedCall).toBeDefined();
    });
  });
});


// ---------------------------------------------------------------------------
// U-7 (#1768 X-12): 画面に置いた項目の行を消すとき、置いた部品をどうするかを聞く
// ---------------------------------------------------------------------------
describe("ScreenItemsView (U-7: 置いた項目の行の削除)", () => {
  const FIXTURE_PLACED = (({
    screenId: "test-screen-id",
    updatedAt: "2026-01-01T00:00:00Z",
    items: [
      { id: "customerId", label: "顧客ID", type: "string" as const },
      { id: "productId", label: "商品ID", type: "string" as const },
    ],
    layout: { version: 1, nodes: [{ id: "form", type: "form", children: [{ id: "customerId", type: "field", itemRef: "customerId" }] }] },
  }) as unknown) as Awaited<ReturnType<typeof import("../../store/screenItemsStore").loadScreenItems>>;

  const rows = (c: HTMLElement) => c.querySelectorAll("[aria-label*='を選択']:not([aria-label='全選択'])").length;
  /** 最後に送った下書き (編集セッションの中身) */
  const lastDraft = () => {
    const calls = vi.mocked(mcpBridge.request).mock.calls.filter(([m]) => m === "editSession.update");
    return (calls.at(-1)?.[1] as { payload?: { items: Array<{ id: string }>; layout?: { nodes: Array<{ children?: unknown[] }> } } } | undefined)?.payload;
  };
  async function openAndDelete(index: number) {
    const { loadScreenItems } = await import("../../store/screenItemsStore");
    vi.mocked(loadScreenItems).mockResolvedValue(structuredClone(FIXTURE_PLACED));
    vi.mocked(mcpBridge.request).mockClear();
    const r = renderWithRouter();
    await startEditingMode(r.container);
    await waitFor(() => expect(rows(r.container)).toBe(2), { timeout: 3000 });
    const del = Array.from(r.container.querySelectorAll<HTMLButtonElement>('[data-testid="item-row-delete"]'))[index];
    await act(async () => { fireEvent.click(del); });
    return r;
  }

  it("置いていない項目は、聞かずに消す", async () => {
    const { container } = await openAndDelete(1);
    expect(container.querySelector('[data-testid="item-delete-choice"]')).toBeNull();
    await waitFor(() => expect(rows(container)).toBe(1), { timeout: 3000 });
  });

  it("置いた項目は「部品も消す / 項目だけ消して部品を残す / やめる」を聞く。やめると何も変わらない", async () => {
    const { container } = await openAndDelete(0);
    expect(container.querySelector('[data-testid="item-delete-choice"]')?.textContent).toContain("部品 1 つに置いてあります");
    await act(async () => { fireEvent.click(container.querySelector('[data-testid="item-delete-cancel"]')!); });
    expect(container.querySelector('[data-testid="item-delete-choice"]')).toBeNull();
    expect(rows(container)).toBe(2);
  });

  it("「部品も消す」は、項目と、それを置いた部品の両方を消す", async () => {
    const { container } = await openAndDelete(0);
    await act(async () => { fireEvent.click(container.querySelector('[data-testid="item-delete-both"]')!); });
    await waitFor(() => expect(rows(container)).toBe(1), { timeout: 3000 });
    await waitFor(() => expect(lastDraft()?.layout?.nodes[0].children).toEqual([]), { timeout: 3000 });
  });

  it("「項目だけ消して部品を残す」は、部品を残す", async () => {
    const { container } = await openAndDelete(0);
    await act(async () => { fireEvent.click(container.querySelector('[data-testid="item-delete-item-only"]')!); });
    await waitFor(() => expect(rows(container)).toBe(1), { timeout: 3000 });
    await waitFor(() => expect(lastDraft()?.items.map((i) => i.id)).toEqual(["productId"]), { timeout: 3000 });
    expect(lastDraft()?.layout?.nodes[0].children).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// 表で見る (#1768 の 4 段目。仕様 2.4・2.5・2.6・7 章): 行を開く欄をやめ、行を選ぶと右の詳細。札・デザインに置く・ID の見せ方
// ---------------------------------------------------------------------------
describe("表で見る (#1768 仕様 2.4: 行を選ぶと右の詳細)", () => {
  const FIXTURE = (({
    screenId: "test-screen-id",
    updatedAt: "2026-01-01T00:00:00Z",
    items: [
      { id: "customerId", label: "顧客ID", type: "string" as const },
      { id: "qty", label: "数量", type: "integer" as const },
      { id: "hiddenKey", label: "隠し値", type: "string" as const, nonVisual: true },
      { id: "rows", label: "一覧", type: { kind: "array", itemType: "json" }, direction: "out" as const },
    ],
    layout: { version: 1, nodes: [{ id: "form", type: "form", children: [{ id: "customerId", type: "field", itemRef: "customerId" }] }] },
  }) as unknown) as Awaited<ReturnType<typeof import("../../store/screenItemsStore").loadScreenItems>>;
  const rowEl = (c: HTMLElement, i: number) => c.querySelector<HTMLTableRowElement>(`tr[data-grid-row="${i}"]`)!;
  async function open(edit = false) {
    const { loadScreenItems } = await import("../../store/screenItemsStore");
    vi.mocked(loadScreenItems).mockResolvedValue(structuredClone(FIXTURE));
    const r = renderWithRouter();
    if (edit) await startEditingMode(r.container);
    await waitFor(() => expect(rowEl(r.container, 3)).not.toBeNull(), { timeout: 3000 });
    return r;
  }
  const select = async (c: HTMLElement, i: number) => { await act(async () => { fireEvent.click(rowEl(c, i).querySelector("td.screen-items-no")!); }); };

  it("見出しは 2.5 の名前 (項目名・入出力・最小桁・最大桁・入力書式・説明 (設計書用))。英語の名前・前の名前は出さない。型は日本語の名前", async () => {
    const { container } = await open();
    const heads = Array.from(container.querySelectorAll(".screen-items-table thead th")).map((th) => th.textContent?.replace(/\?/g, "").trim());
    expect(heads).toEqual(["", "#", "ID", "項目名", "型", "入出力", "必須", "最小桁", "最大桁", "入力書式", "説明 (設計書用)", "操作"]);
    const typeOf = (i: number) => rowEl(container, i).querySelectorAll("td")[4].querySelector("input")!;
    expect(typeOf(0).value).toBe("文字");
    expect(typeOf(1).value).toBe("整数");
    // 構造の型は名前を出して読むだけ
    expect(typeOf(3).value).toBe("配列");
    expect(typeOf(3).disabled).toBe(true);
  });

  it("道具の帯は今のまま (項目追加・表から貼り付け・テーブルから作る・メッセージの下書き・コピー・貼り付け・貼り付けの履歴・スニペット・一括変更・区画で絞り込む・配置の順に並べ替え。7 章 B)", async () => {
    const { loadScreenItems } = await import("../../store/screenItemsStore");
    const two = structuredClone(FIXTURE) as unknown as { layout: { nodes: unknown[] } };
    two.layout.nodes.push({ id: "sec2", type: "section", props: { title: "明細" }, children: [{ id: "qty", type: "field", itemRef: "qty" }] });
    vi.mocked(loadScreenItems).mockResolvedValue(two as never);
    const { container } = renderWithRouter();
    await waitFor(() => expect(rowEl(container, 3)).not.toBeNull(), { timeout: 3000 });
    const bar = container.querySelector(".screen-items-toolbar")!;
    expect(bar.textContent).toContain("項目追加");
    for (const id of ["paste-items-open", "items-from-table-open", "items-draft-messages", "items-copy", "items-paste", "snippet-open", "items-bulk-edit", "item-section-filter", "item-reorder-by-layout"]) {
      expect(container.querySelector(`[data-testid="${id}"]`), id).not.toBeNull();
    }
  });

  it("行を開く欄 (詳細・エラーメッセージ・イベント) は無く、行の操作は「自動の ID に戻す」と「削除」の 2 つ", async () => {
    const { container } = await open();
    const ops = rowEl(container, 0).querySelector(".screen-items-actions-cell")!;
    expect(Array.from(ops.querySelectorAll("button")).map((b) => b.getAttribute("data-testid"))).toEqual(["item-row-reset-id", "item-row-delete"]);
    expect(container.querySelector(".screen-items-detail-row, .screen-items-error-row, .screen-items-event-row")).toBeNull();
  });

  it("行を選ぶと右の詳細にその項目が出て、タブは選び替えても保つ。Esc で閉じる (N-01)", async () => {
    const { container } = await open();
    expect(container.querySelector('[data-testid="layout-inspector"]')).toBeNull();
    await select(container, 0);
    await waitFor(() => expect(container.querySelector('[data-testid="detail-head-id"]')?.textContent).toContain("customerId"));
    await act(async () => { fireEvent.click(container.querySelector('[data-testid="detail-tab-data"]')!); });
    await select(container, 1);
    await waitFor(() => expect(container.querySelector('[data-testid="detail-head-id"]')?.textContent).toContain("qty"));
    expect(container.querySelector('[data-testid="detail-tab-data"]')?.getAttribute("aria-selected")).toBe("true");
    await act(async () => { fireEvent.keyDown(rowEl(container, 1).querySelector("td.screen-items-no")!, { key: "Escape" }); });
    await waitFor(() => expect(container.querySelector('[data-testid="layout-inspector"]')).toBeNull());
  });

  it("ID がまだ空の行を選ぶと、右の詳細は「ID を入れると直せます」の案内 (空の欄の詳細を出さない)", async () => {
    const { container } = await open(true);
    await act(async () => { fireEvent.click(container.querySelector(".screen-items-add")!); });
    await waitFor(() => expect(rowEl(container, 4)).not.toBeNull());
    await select(container, 4);
    await waitFor(() => expect(container.querySelector('[data-testid="items-detail-no-id"]')).not.toBeNull());
    expect(container.querySelector('[data-testid="layout-inspector"]')).toBeNull();
  });

  it("右の詳細が開いている間は「説明 (設計書用)」の列をたたみ (右の詳細の見た目で読める)、閉じると戻す", async () => {
    const { container } = await open();
    const heads = () => Array.from(container.querySelectorAll(".screen-items-table thead th")).map((th) => th.textContent?.replace(/\?/g, "").trim());
    expect(heads()).toContain("説明 (設計書用)");
    await select(container, 0);
    await waitFor(() => expect(container.querySelector('[data-testid="layout-inspector"]')).not.toBeNull());
    expect(heads()).not.toContain("説明 (設計書用)");
    expect(rowEl(container, 0).querySelectorAll("td").length).toBe(11);
    expect(container.querySelector("#sld-item-desc")).not.toBeNull();
    await act(async () => { fireEvent.keyDown(rowEl(container, 0).querySelector("td.screen-items-no")!, { key: "Escape" }); });
    await waitFor(() => expect(heads()).toContain("説明 (設計書用)"));
  });

  it("編集中は、行の番号の欄の「行のつまみ」を押しても、その行を選ぶ", async () => {
    const { container } = await open(true);
    const grip = rowEl(container, 1).querySelector<HTMLElement>(".row-grip")!;
    expect(grip).not.toBeNull();
    await act(async () => { fireEvent.click(grip); });
    await waitFor(() => expect(container.querySelector('[data-testid="detail-head-id"]')?.textContent).toContain("qty"));
  });

  it("選んでいない行の「自動の ID」「削除」に入っても (押し下げ)、行は選ばない (右の詳細が開いて列がずれ、押せなくなるのを防ぐ)", async () => {
    const { container } = await open(true);
    const reset = rowEl(container, 1).querySelector<HTMLButtonElement>('[data-testid="item-row-reset-id"]')!;
    await act(async () => { reset.focus(); fireEvent.focus(reset); });
    expect(container.querySelector('[data-testid="layout-inspector"]')).toBeNull();
    expect(rowEl(container, 1).getAttribute("aria-selected")).toBe("false");
    // 入力欄に入れば選ぶ
    const label = rowEl(container, 1).querySelector<HTMLInputElement>("input[aria-label='行2の項目名']")!;
    await act(async () => { label.focus(); fireEvent.focus(label); });
    await waitFor(() => expect(rowEl(container, 1).getAttribute("aria-selected")).toBe("true"));
  });

  /** 文書の中で次 (dir=1) / 前 (dir=-1) の、Tab で移れる要素 (ブラウザの Tab の順と同じく、文書の順。tabindex が負・使えない・隠れたものは飛ばす) */
  const tabTo = (from: Element, dir: 1 | -1): HTMLElement => {
    const all = Array.from(document.querySelectorAll<HTMLElement>("input, select, textarea, button, a[href], [tabindex]"))
      .filter((el) => !(el as HTMLInputElement).disabled && el.tabIndex >= 0 && !el.closest("[hidden], [style*='display: none']"));
    const at = all.indexOf(from as HTMLElement);
    return all[at + dir];
  };

  it("選んでいない行の「説明」の欄に入ると、同じ操作の中で行を選び、右の詳細の「見た目」の「説明 (設計書用)」へ移る。すぐ 1 文字ずつ打っても欠けずに入る", async () => {
    const { container } = await open(true);
    const desc = rowEl(container, 1).querySelector<HTMLInputElement>("input[aria-label='行2の説明 (設計書用)']")!;
    // 入った同じ操作の中で移っている (待たない)
    act(() => { desc.focus(); });
    expect((document.activeElement as HTMLElement | null)?.id).toBe("sld-item-desc");
    expect(container.querySelector('[data-testid="detail-head-id"]')?.textContent).toContain("qty");
    // 列はたたまれ、入った欄は消えている
    expect(rowEl(container, 1).querySelector("input[aria-label='行2の説明 (設計書用)']")).toBeNull();
    const box = document.activeElement as HTMLTextAreaElement;
    for (const v of ["数", "数量", "数量の入力"]) {
      act(() => { fireEvent.change(box, { target: { value: v } }); });
      expect(document.activeElement).toBe(box);
    }
    await act(async () => { fireEvent.blur(box); });
    // 右の詳細を閉じると列が戻り、行 2 (数量) の説明に入っている。ほかの行には入らない
    await act(async () => { fireEvent.keyDown(rowEl(container, 1).querySelector("td.screen-items-no")!, { key: "Escape" }); });
    await waitFor(() => expect(rowEl(container, 1).querySelector<HTMLInputElement>("input[aria-label='行2の説明 (設計書用)']")?.value).toBe("数量の入力"));
    expect(rowEl(container, 0).querySelector<HTMLInputElement>("input[aria-label='行1の説明 (設計書用)']")?.value).toBe("");
  });

  it("ほかのタブ (データ) を開いていても、説明の欄に入ると「見た目」に切り替えて移る", async () => {
    const { container } = await open(true);
    await select(container, 0);
    await act(async () => { fireEvent.click(container.querySelector('[data-testid="detail-tab-data"]')!); });
    await act(async () => { fireEvent.keyDown(rowEl(container, 0).querySelector("td.screen-items-no")!, { key: "Escape" }); });
    await waitFor(() => expect(container.querySelector('[data-testid="layout-inspector"]')).toBeNull());
    const desc = rowEl(container, 1).querySelector<HTMLInputElement>("input[aria-label='行2の説明 (設計書用)']")!;
    act(() => { desc.focus(); });
    expect(container.querySelector('[data-testid="detail-tab-look"]')?.getAttribute("aria-selected")).toBe("true");
    expect((document.activeElement as HTMLElement | null)?.id).toBe("sld-item-desc");
  });

  it("Tab・Shift+Tab で説明の欄のあたりを通っても、迷子にならない (body に落ちない)", async () => {
    const { container } = await open(true);
    // Tab: 行 2 の入力書式に入るとその行を選び、説明の列はたたまれる。次の Tab は、同じ行の「自動の ID」(欄は飛ばす。消えた欄には行かない)
    const pattern = rowEl(container, 1).querySelectorAll("td")[9].querySelector("input")!;
    act(() => { pattern.focus(); });
    expect(rowEl(container, 1).querySelector("input[aria-label='行2の説明 (設計書用)']")).toBeNull();
    const next = tabTo(pattern, 1);
    expect(next.getAttribute("data-testid")).toBe("item-row-reset-id");
    act(() => { next.focus(); });
    expect(document.activeElement).toBe(next);
    // Esc で閉じ (選びを外し)、行 3 の「自動の ID」から Shift+Tab で説明へ (右の詳細の説明へ移る)
    await act(async () => { fireEvent.keyDown(next, { key: "Escape" }); });
    await waitFor(() => expect(container.querySelector('[data-testid="layout-inspector"]')).toBeNull());
    const reset = rowEl(container, 2).querySelector<HTMLButtonElement>('[data-testid="item-row-reset-id"]')!;
    act(() => { reset.focus(); });
    const prev = tabTo(reset, -1);
    expect(prev.getAttribute("aria-label")).toBe("行3の説明 (設計書用)");
    act(() => { prev.focus(); });
    expect((document.activeElement as HTMLElement | null)?.id).toBe("sld-item-desc");
    expect(container.querySelector('[data-testid="detail-head-id"]')?.textContent).toContain("hiddenKey");
    // 右の詳細の説明から Shift+Tab すると、右の詳細の 1 つ前の欄 (補足説明) へ戻る (body に落ちない)。
    // Tab は、次の欄があればそこへ (この試験の画面では説明が最後の欄なので、ブラウザの外へ出るのは画面の外の動き)
    const back = tabTo(document.activeElement!, -1);
    expect(back.id).toBe("sld-item-help");
    act(() => { back.focus(); });
    expect(document.activeElement).toBe(back);
    const fwd = tabTo(back, 1);
    expect(fwd.id).toBe("sld-item-desc");
  });

  it("見るだけ (編集していない) ときは、説明の欄は押せない形のまま。行の番号を押すと右の詳細で説明を読める (壊れない)", async () => {
    const { container } = await open(false);
    const desc = rowEl(container, 1).querySelector<HTMLInputElement>("input[aria-label='行2の説明 (設計書用)']")!;
    expect(desc.disabled).toBe(true);
    act(() => { fireEvent.click(desc); });
    await select(container, 1);
    await waitFor(() => expect(container.querySelector('[data-testid="detail-head-id"]')?.textContent).toContain("qty"));
    const box = container.querySelector<HTMLTextAreaElement>("#sld-item-desc")!;
    expect(box).not.toBeNull();
    expect(box.disabled).toBe(true);
    expect(document.activeElement).not.toBe(box);
  });

  it("画面に置いていない項目に札「画面に置いていない」、画面に表示しない項目に「画面に表示しない」。置いた項目には出さない", async () => {
    const { container } = await open();
    expect(container.querySelector('[data-testid="item-placement-0"]')).toBeNull();
    expect(container.querySelector('[data-testid="item-placement-1"]')?.textContent).toBe("画面に置いていない");
    expect(container.querySelector('[data-testid="item-placement-2"]')?.textContent).toBe("画面に表示しない");
  });

  it("置いていない項目の右の詳細: 見た目に「デザインに置く」(部品の欄は出さない。押すとデザインに移って置くのは E2E の screen-detail-tabs.spec.ts)", async () => {
    const { container } = await open(true);
    await select(container, 1);
    await waitFor(() => expect(container.querySelector('[data-testid="detail-unplaced-note"]')).not.toBeNull());
    expect(container.querySelector("#sld-node-id")).toBeNull(); // 部品 ID (部品の欄) は無い
    expect(container.querySelector("#sld-item-label")).not.toBeNull();
    expect(container.querySelector<HTMLButtonElement>('[data-testid="detail-place-in-design"]')!.disabled).toBe(false);
  });

  it("置いた項目の右の詳細はデザインと同じ部品 (部品の欄もある)。頭の ID を押すと、表の ID の欄に移る (2.6)。頭に「自動の ID に戻す」(D-15)", async () => {
    const { container } = await open(true);
    await select(container, 0);
    await waitFor(() => expect(container.querySelector('[data-testid="layout-inspector"]')?.getAttribute("data-node-id")).toBe("customerId"));
    expect(container.querySelector('[data-testid="detail-head-reset-id"]')).not.toBeNull();
    await act(async () => { fireEvent.click(container.querySelector('[data-testid="detail-head-id"]')!); });
    await waitFor(() => expect(document.activeElement).toBe(rowEl(container, 0).querySelector('input[data-testid="item-id-input"]')));
  });

  it("複数の行を選ぶと、右の詳細はまとめて変える欄と「一括変更…」", async () => {
    const { container } = await open(true);
    const checks = container.querySelectorAll<HTMLInputElement>("tbody input[aria-label$='を選択']");
    await act(async () => { fireEvent.click(checks[0]); fireEvent.click(checks[1]); });
    await waitFor(() => expect(container.querySelector('[data-testid="items-detail-multi"]')).not.toBeNull());
    await act(async () => { fireEvent.click(container.querySelector('[data-testid="items-multi-required-on"]')!); });
    await waitFor(() => expect(rowEl(container, 1).querySelector<HTMLInputElement>("input[aria-label='行2の必須']")!.checked).toBe(true));
    expect(container.querySelector('[data-testid="items-multi-bulk"]')).not.toBeNull();
  });

  it("ID の欄で 1 文字ずつ打ち、途中で後ろの行の ID と同じになっても (q → qt → qty → qty2)、フォーカス・打ちかけの値・選びは動かず、欄を出ると改名として扱う", async () => {
    const { container } = await open(true);
    await select(container, 0);
    const id = rowEl(container, 0).querySelector<HTMLInputElement>('input[data-testid="item-id-input"]')!;
    await act(async () => { id.focus(); fireEvent.focus(id); });
    for (const v of ["q", "qt", "qty", "qty2"]) {
      await act(async () => { fireEvent.change(id, { target: { value: v } }); });
      // 同じ欄のまま (行を作り直していない)・打ちかけの値・後ろの行・選び
      expect(rowEl(container, 0).querySelector('input[data-testid="item-id-input"]'), v).toBe(id);
      expect(document.activeElement, v).toBe(id);
      expect(id.value).toBe(v);
      expect(rowEl(container, 1).querySelector<HTMLInputElement>('input[data-testid="item-id-input"]')!.value).toBe("qty");
      expect(rowEl(container, 0).getAttribute("aria-selected"), v).toBe("true");
      expect(rowEl(container, 1).getAttribute("aria-selected"), v).toBe("false");
    }
    // 途中で重なった所 (qty) で欄を出ると、打つ前の ID を覚えているので、重なる ID を元に戻せる。知らせは打った行の下
    await act(async () => { fireEvent.change(id, { target: { value: "qty" } }); });
    await act(async () => { fireEvent.blur(id); });
    await waitFor(() => expect(id.value).toBe("customerId"));
    expect(container.querySelector('[data-testid="item-id-notice-0"]')?.textContent).toContain("ほかの項目が使っています");
    expect(container.querySelector('[data-testid="item-id-notice-1"]')).toBeNull();
    expect(rowEl(container, 1).querySelector<HTMLInputElement>('input[data-testid="item-id-input"]')!.value).toBe("qty");
  });

  it("使えない ID は、窓でなく欄の下に知らせて元に戻す (H-08)", async () => {
    const { container } = await open(true);
    const id = rowEl(container, 1).querySelector<HTMLInputElement>('input[data-testid="item-id-input"]')!;
    await act(async () => { fireEvent.focus(id); fireEvent.change(id, { target: { value: "1bad" } }); });
    await act(async () => { fireEvent.blur(id); });
    await waitFor(() => expect(container.querySelector('[data-testid="item-id-notice-1"]')?.textContent).toContain("ID に使えません"));
    expect(rowEl(container, 1).querySelector<HTMLInputElement>('input[data-testid="item-id-input"]')!.value).toBe("qty");
  });

  it("行を動かして元に戻しても、選びと右の詳細は同じ項目に付いたまま (行の番号に結ばない)", async () => {
    const { container } = await open(true);
    await select(container, 0);
    await waitFor(() => expect(container.querySelector('[data-testid="detail-head-id"]')?.textContent).toContain("customerId"));
    const label0 = rowEl(container, 0).querySelector<HTMLInputElement>("input[aria-label='行1の項目名']")!;
    await act(async () => { fireEvent.keyDown(label0, { key: "ArrowDown", altKey: true }); });
    await waitFor(() => expect(rowEl(container, 1).querySelector<HTMLInputElement>('input[data-testid="item-id-input"]')!.value).toBe("customerId"));
    await new Promise((r) => setTimeout(r, 1000)); // 動かしたあと 1 秒待って見る
    expect(container.querySelector('[data-testid="detail-head-id"]')?.textContent).toContain("customerId");
    expect(rowEl(container, 1).getAttribute("aria-selected")).toBe("true");
    expect(rowEl(container, 0).getAttribute("aria-selected")).toBe("false");
    // 元に戻す (Ctrl+Z の代わりに見出しの「元に戻す」)
    const undo = container.querySelector<HTMLButtonElement>('[data-testid="undo-btn"], button[title^="元に戻す"]')!;
    await act(async () => { fireEvent.click(undo); });
    await waitFor(() => expect(rowEl(container, 0).querySelector<HTMLInputElement>('input[data-testid="item-id-input"]')!.value).toBe("customerId"));
    await new Promise((r) => setTimeout(r, 1000));
    expect(rowEl(container, 0).getAttribute("aria-selected")).toBe("true");
    expect(container.querySelector('[data-testid="detail-head-id"]')?.textContent).toContain("customerId");
  });
});
