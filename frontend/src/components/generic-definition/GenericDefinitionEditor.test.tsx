import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { GenericDefinitionEditor } from "./GenericDefinitionEditor";

const saveGenericDefinition = vi.fn();
let broadcastHandler: ((data: unknown) => void) | null = null;

/**
 * #1368: mcpBridge.request の per-method スタブ。各 test で挙動を上書き可能。
 * - editSession.create: { editSession: { id: "test-es-1" } }
 * - editSession.update: { sequence: 1 }
 * - editSession.save: デフォルト { ok: true } / conflict 時は { ok: false, conflict: {...} }
 * - editSession.discard: { discarded: true }
 */
const mcpRequest = vi.fn(async (method: string, _params?: unknown) => {
  switch (method) {
    case "editSession.create":
      return { editSession: { id: "test-es-1" } };
    case "editSession.update":
      return { sequence: 1 };
    case "editSession.save":
      return { ok: true };
    case "editSession.discard":
      return { discarded: true };
    default:
      return {};
  }
});

vi.mock("../../hooks/useWorkspacePath", () => ({
  useWorkspacePath: () => ({ wsPath: (path: string) => path }),
}));

vi.mock("../../store/tabStore", () => ({
  makeTabId: vi.fn(() => "tab-id"),
  openTab: vi.fn(),
  setDirty: vi.fn(),
  getActiveTabId: vi.fn(() => "tab-id"),
}));

vi.mock("../../store/genericDefinitionStore", () => ({
  loadGenericDefinition: vi.fn(async () => ({
    kind: "data-contract",
    name: "Order",
    purpose: "initial purpose",
    responsibilities: ["responsibility"],
    targets: ["backend"],
    fields: [],
    operations: [],
    relations: [],
    constraints: [],
  })),
  saveGenericDefinition: (...args: unknown[]) => saveGenericDefinition(...args),
  deleteGenericDefinition: vi.fn(),
}));

vi.mock("../../schemas/genericDefinitionValidator", () => ({
  validateGenericDefinition: vi.fn(() => []),
}));

vi.mock("../../mcp/mcpBridge", () => ({
  mcpBridge: {
    onBroadcast: vi.fn((_event: string, handler: (data: unknown) => void) => {
      broadcastHandler = handler;
      return () => undefined;
    }),
    // #1331: useEditSession 依存 — test では EditSession 連携は no-op で良い
    getSessionId: vi.fn(() => "test-session"),
    request: (method: string, params?: unknown) => mcpRequest(method, params),
    onStatusChange: vi.fn(() => () => undefined),
    getStatus: vi.fn(() => "connected"),
    startWithoutEditor: vi.fn(),
  },
}));

beforeEach(() => {
  saveGenericDefinition.mockReset();
  mcpRequest.mockClear();
  broadcastHandler = null;
});

/**
 * helper: editor を render して initial purpose input が出るまで待つ。
 */
async function renderEditor() {
  const result = render(
    <MemoryRouter initialEntries={["/generic-definition/data-contract/Order"]}>
      <Routes>
        <Route path="/generic-definition/:kind/:name" element={<GenericDefinitionEditor />} />
      </Routes>
    </MemoryRouter>,
  );
  await screen.findByDisplayValue("initial purpose");
  await beginEditing();
  return result;
}

/** 「編集開始」を押して、編集中 (保存ボタンが出る) になるまで待つ */
async function beginEditing() {
  fireEvent.click(await screen.findByTestId("edit-mode-start"));
  await screen.findByTestId("edit-mode-save");
}

describe("GenericDefinitionEditor — Phase K stale save prevention", () => {
  it("dirty 編集中に rename reload を受信したら再読込まで保存を block する", async () => {
    render(
      <MemoryRouter initialEntries={["/generic-definition/data-contract/Order"]}>
        <Routes>
          <Route path="/generic-definition/:kind/:name" element={<GenericDefinitionEditor />} />
        </Routes>
      </MemoryRouter>,
    );

    const purpose = await screen.findByDisplayValue("initial purpose");
    await beginEditing();
    fireEvent.change(purpose, { target: { value: "dirty purpose" } });
    expect(broadcastHandler).not.toBeNull();
    act(() => broadcastHandler?.({ reload: true }));

    const save = screen.getByRole("button", { name: "保存" }) as HTMLButtonElement;
    await waitFor(() => expect(screen.getByTestId("generic-definition-reload-banner")).toBeTruthy());
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(saveGenericDefinition).not.toHaveBeenCalled();
  });
});

describe("GenericDefinitionEditor — #1368 editSession.save 経路統合", () => {
  it("save click は editSession.update + editSession.save 経由で commit する (saveGenericDefinition 直呼びはしない)", async () => {
    await renderEditor();

    // 編集して dirty 状態にしてから save
    const purpose = screen.getByDisplayValue("initial purpose");
    fireEvent.change(purpose, { target: { value: "edited purpose" } });

    const save = screen.getByRole("button", { name: "保存" }) as HTMLButtonElement;
    fireEvent.click(save);

    // editSession.create → editSession.update → editSession.save の順で呼ばれる
    await waitFor(() => {
      const calls = mcpRequest.mock.calls.map((c) => c[0] as string);
      expect(calls).toContain("editSession.update");
      expect(calls).toContain("editSession.save");
    });

    // editSession.save の params に force: true が無い (通常 save path)
    const saveCalls = mcpRequest.mock.calls.filter((c) => c[0] === "editSession.save");
    expect(saveCalls.length).toBeGreaterThanOrEqual(1);
    const saveParams = saveCalls[0][1] as { force?: boolean } | undefined;
    expect(saveParams?.force).toBeUndefined();

    // saveGenericDefinition 直呼び path は使われていない (#1368 で editSession.save に統合)
    expect(saveGenericDefinition).not.toHaveBeenCalled();
  });

  it("editSession.save が { ok: false, conflict: { other } } を返したら SaveConflictDialog を表示する", async () => {
    // editSession.save を conflict response に切替
    mcpRequest.mockImplementation(async (method: string) => {
      switch (method) {
        case "editSession.create":
          return { editSession: { id: "test-es-conflict" } };
        case "editSession.update":
          return { sequence: 1 };
        case "editSession.save":
          return {
            ok: false,
            conflict: {
              other: {
                editSessionId: "other-es-1",
                savedBy: "alice@session-xyz",
                savedAt: "2026-05-27T12:00:00.000Z",
                displayLabel: "Alice",
              },
            },
          };
        default:
          return {};
      }
    });

    await renderEditor();

    const purpose = screen.getByDisplayValue("initial purpose");
    fireEvent.change(purpose, { target: { value: "edited" } });

    const save = screen.getByRole("button", { name: "保存" }) as HTMLButtonElement;
    fireEvent.click(save);

    // SaveConflictDialog の上書き button が表示される
    await waitFor(() => {
      expect(screen.getByTestId("overwrite-confirm-btn")).toBeTruthy();
    });
    // 衝突相手 displayLabel が dialog 内に表示される
    expect(screen.getByText(/Alice/)).toBeTruthy();
  });

  it("SaveConflictDialog で上書きを click すると editSession.save に force: true で再呼出する", async () => {
    // 1 回目 save は conflict、2 回目 (overwrite) は ok=true
    let saveCount = 0;
    mcpRequest.mockImplementation(async (method: string) => {
      switch (method) {
        case "editSession.create":
          return { editSession: { id: "test-es-overwrite" } };
        case "editSession.update":
          return { sequence: 1 };
        case "editSession.save":
          saveCount += 1;
          if (saveCount === 1) {
            return {
              ok: false,
              conflict: {
                other: {
                  editSessionId: "other-es-2",
                  savedBy: "bob",
                  savedAt: "2026-05-27T12:00:00.000Z",
                  displayLabel: "Bob",
                },
              },
            };
          }
          return { ok: true };
        case "editSession.discard":
          return { discarded: true };
        default:
          return {};
      }
    });

    await renderEditor();

    const purpose = screen.getByDisplayValue("initial purpose");
    fireEvent.change(purpose, { target: { value: "overwrite test" } });

    const save = screen.getByRole("button", { name: "保存" }) as HTMLButtonElement;
    fireEvent.click(save);

    // dialog 表示まで待つ
    const overwriteBtn = await waitFor(() => screen.getByTestId("overwrite-confirm-btn"));
    fireEvent.click(overwriteBtn);

    // 2 回目の editSession.save が force: true で呼ばれる
    await waitFor(() => {
      const saveCalls = mcpRequest.mock.calls.filter((c) => c[0] === "editSession.save");
      expect(saveCalls.length).toBeGreaterThanOrEqual(2);
      const second = saveCalls[1][1] as { force?: boolean };
      expect(second.force).toBe(true);
    });
  });

  it("handleSaveOverwrite は reloadBanner 中なら force save を block する (Codex Round 1 Should-fix)", async () => {
    // 1 回目 save は conflict、reloadBanner 立てた後に overwrite click → block
    mcpRequest.mockImplementation(async (method: string) => {
      switch (method) {
        case "editSession.create":
          return { editSession: { id: "test-es-overwrite-block" } };
        case "editSession.update":
          return { sequence: 1 };
        case "editSession.save":
          return {
            ok: false,
            conflict: {
              other: {
                editSessionId: "other-es-3",
                savedBy: "carol",
                savedAt: "2026-05-27T12:00:00.000Z",
                displayLabel: "Carol",
              },
            },
          };
        default:
          return {};
      }
    });

    await renderEditor();

    const purpose = screen.getByDisplayValue("initial purpose");
    fireEvent.change(purpose, { target: { value: "overwrite block test" } });

    const save = screen.getByRole("button", { name: "保存" }) as HTMLButtonElement;
    fireEvent.click(save);

    // conflict dialog 表示まで待つ
    const overwriteBtn = await waitFor(() => screen.getByTestId("overwrite-confirm-btn"));

    // dialog 表示中に rename/undo 由来の reload broadcast を受信させる
    expect(broadcastHandler).not.toBeNull();
    act(() => broadcastHandler?.({ reload: true }));
    await waitFor(() => expect(screen.getByTestId("generic-definition-reload-banner")).toBeTruthy());

    // 上書き click → block (force: true で editSession.save が呼ばれない)
    const saveCallsBefore = mcpRequest.mock.calls.filter((c) => c[0] === "editSession.save").length;
    fireEvent.click(overwriteBtn);

    // しばらく待っても editSession.save の force: true 呼出は増えない
    await new Promise((resolve) => setTimeout(resolve, 50));
    const saveCallsAfter = mcpRequest.mock.calls.filter((c) => c[0] === "editSession.save");
    expect(saveCallsAfter.length).toBe(saveCallsBefore); // 増えない
    expect(saveCallsAfter.every((c) => !(c[1] as { force?: boolean })?.force)).toBe(true);
  });
});

describe("GenericDefinitionEditor — 未保存の変更の扱い", () => {
  it("変更がないあいだは保存を押せず、変更すると押せる。変更点のボタンも変更後に出る", async () => {
    await renderEditor();
    const save = screen.getByRole("button", { name: "保存" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(screen.queryByTestId("edit-mode-changes")).toBeNull();
    fireEvent.change(screen.getByDisplayValue("initial purpose"), { target: { value: "edited purpose" } });
    expect((screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByTestId("edit-mode-changes")).toBeTruthy();
    // 元の値へ戻せば、また変更なし
    fireEvent.change(screen.getByDisplayValue("edited purpose"), { target: { value: "initial purpose" } });
    expect((screen.getByRole("button", { name: "保存" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("変更するとタブに未保存の印を付け、戻すと外す", async () => {
    const { setDirty } = await import("../../store/tabStore");
    vi.mocked(setDirty).mockClear();
    await renderEditor();
    fireEvent.change(screen.getByDisplayValue("initial purpose"), { target: { value: "x" } });
    await waitFor(() => expect(setDirty).toHaveBeenLastCalledWith("tab-id", true));
    fireEvent.change(screen.getByDisplayValue("x"), { target: { value: "initial purpose" } });
    await waitFor(() => expect(setDirty).toHaveBeenLastCalledWith("tab-id", false));
  });

  it("編集開始までは入力欄を触れず、破棄で最後に保存した内容へ戻って閲覧に戻る", async () => {
    render(
      <MemoryRouter initialEntries={["/generic-definition/data-contract/Order"]}>
        <Routes><Route path="/generic-definition/:kind/:name" element={<GenericDefinitionEditor />} /></Routes>
      </MemoryRouter>,
    );
    const purpose = await screen.findByDisplayValue("initial purpose") as HTMLTextAreaElement;
    expect(screen.getByTestId("generic-definition-body")).toHaveProperty("disabled", true);
    expect(purpose.matches(":disabled")).toBe(true);
    expect(mcpRequest.mock.calls.some((c) => c[0] === "editSession.create")).toBe(false); // 開いただけでは作らない
    await beginEditing();
    expect(purpose.matches(":disabled")).toBe(false);
    fireEvent.change(purpose, { target: { value: "edited" } });
    fireEvent.click(screen.getByTestId("edit-mode-discard"));
    fireEvent.click(await screen.findByTestId("discard-confirm"));
    await waitFor(() => expect(screen.getByTestId("edit-mode-start")).toBeTruthy());
    await waitFor(() => expect((screen.getByTestId("generic-definition-body") as HTMLFieldSetElement).disabled).toBe(true));
    expect(await screen.findByDisplayValue("initial purpose")).toBeTruthy();
    expect(saveGenericDefinition).not.toHaveBeenCalled();
  });

  it("編集中に別の汎用定義へ移る (Ctrl+K など) と、移った先は閲覧中から始まる", async () => {
    function GoOther() {
      const navigate = useNavigate();
      return <button type="button" data-testid="go-other" onClick={() => navigate("/generic-definition/data-contract/Other")}>移る</button>;
    }
    render(
      <MemoryRouter initialEntries={["/generic-definition/data-contract/Order"]}>
        <GoOther />
        <Routes><Route path="/generic-definition/:kind/:name" element={<GenericDefinitionEditor />} /></Routes>
      </MemoryRouter>,
    );
    await screen.findByDisplayValue("initial purpose");
    await beginEditing();
    expect(screen.getByTestId("edit-mode-save")).toBeTruthy();
    fireEvent.click(screen.getByTestId("go-other"));
    await waitFor(() => expect(screen.getByTestId("edit-mode-start")).toBeTruthy());
    expect((screen.getByTestId("generic-definition-body") as HTMLFieldSetElement).disabled).toBe(true);
    expect(screen.queryByTestId("edit-mode-save")).toBeNull();
  });
});


describe("GenericDefinitionEditor — 元の版 = 画面が実際に読んだ中身 (#1775)", () => {
  const base = { kind: "data-contract", name: "Order", purpose: "initial purpose", responsibilities: ["responsibility"], targets: ["backend"], fields: [], operations: [], relations: [], constraints: [] };
  const methods = () => mcpRequest.mock.calls.map(([m, p]) => (m === "editSession.rebase" && (p as { forget?: boolean })?.forget ? "rebase(forget)" : m));
  beforeEach(async () => {
    // ほかの試験が差し替えた応答 (保存の衝突など) を、既定に戻す
    mcpRequest.mockImplementation(async (method: string) => {
      switch (method) {
        case "editSession.create": return { editSession: { id: "test-es-1" } };
        case "editSession.update": return { sequence: 1 };
        case "editSession.save": return { ok: true };
        case "editSession.discard": return { discarded: true };
        default: return {};
      }
    });
    const { loadGenericDefinition } = await import("../../store/genericDefinitionStore");
    vi.mocked(loadGenericDefinition).mockResolvedValue(base as never);
  });

  it("保存のあとにセッションを作り直したら、元を覚えてから読み直す (保存から作り直すまでの間に AI が書いた変更を、読まずに読んだことにしない)", async () => {
    const { loadGenericDefinition } = await import("../../store/genericDefinitionStore");
    await renderEditor();
    fireEvent.change(screen.getByDisplayValue("initial purpose"), { target: { value: "saved purpose" } });
    // 保存のあと、作り直すまでの間に AI が書いた
    vi.mocked(loadGenericDefinition).mockResolvedValue({ ...base, purpose: "AI の purpose" } as never);
    mcpRequest.mockClear();
    fireEvent.click(screen.getByTestId("edit-mode-save"));
    await screen.findByDisplayValue("AI の purpose", undefined, { timeout: 3000 });
    const seq = methods().filter((m) => ["editSession.save", "editSession.discard", "editSession.create", "editSession.rebase"].includes(m));
    expect(seq).toEqual(["editSession.save", "editSession.discard", "editSession.create", "editSession.rebase"]);
    vi.mocked(loadGenericDefinition).mockResolvedValue(base as never);
  });

  it("読み直しの間に打ったら、打った中身を残し、読んだ中身が違えば元を忘れてもらう", async () => {
    const { loadGenericDefinition } = await import("../../store/genericDefinitionStore");
    await renderEditor();
    let finish: (v: unknown) => void = () => undefined;
    vi.mocked(loadGenericDefinition).mockImplementationOnce(() => new Promise((r) => { finish = r; }) as never);
    const before = vi.mocked(loadGenericDefinition).mock.calls.length;
    act(() => broadcastHandler?.({ reload: true })); // 変更が無いので、黙って読み直す
    await waitFor(() => expect(loadGenericDefinition).toHaveBeenCalledTimes(before + 1));
    fireEvent.change(screen.getByDisplayValue("initial purpose"), { target: { value: "typed purpose" } });
    mcpRequest.mockClear();
    await act(async () => { finish({ ...base, purpose: "AI の purpose" }); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getByDisplayValue("typed purpose")).toBeTruthy();
    expect(methods()).toContain("rebase(forget)");
  });

  it("読み直しの間に打っても、読んだ中身が同じなら、元を忘れる知らせは送らない", async () => {
    const { loadGenericDefinition } = await import("../../store/genericDefinitionStore");
    await renderEditor();
    let finish: (v: unknown) => void = () => undefined;
    vi.mocked(loadGenericDefinition).mockImplementationOnce(() => new Promise((r) => { finish = r; }) as never);
    const before = vi.mocked(loadGenericDefinition).mock.calls.length;
    act(() => broadcastHandler?.({ reload: true }));
    await waitFor(() => expect(loadGenericDefinition).toHaveBeenCalledTimes(before + 1));
    fireEvent.change(screen.getByDisplayValue("initial purpose"), { target: { value: "typed purpose" } });
    mcpRequest.mockClear();
    await act(async () => { finish(base); await new Promise((r) => setTimeout(r, 20)); });
    expect(screen.getByDisplayValue("typed purpose")).toBeTruthy();
    expect(methods()).not.toContain("rebase(forget)");
  });
  for (const changed of [true, false]) {
    it(`保存のあとの作り直しの間に打ったら、打った中身を残す${changed ? "。原本が変わっていれば元を忘れてもらう" : "。原本が同じなら知らせは送らない"}`, async () => {
      const { loadGenericDefinition } = await import("../../store/genericDefinitionStore");
      await renderEditor();
      fireEvent.change(screen.getByDisplayValue("initial purpose"), { target: { value: "saved purpose" } });
      // 2 回目の create (保存のあとの作り直し) を止める
      let release: () => void = () => undefined;
      const gate = new Promise<void>((r) => { release = r; });
      const defaultImpl = mcpRequest.getMockImplementation()!;
      mcpRequest.mockImplementation(async (method: string, params?: unknown) => {
        if (method === "editSession.create") { await gate; return { editSession: { id: "test-es-2" } }; }
        return defaultImpl(method, params);
      });
      vi.mocked(loadGenericDefinition).mockResolvedValue((changed ? { ...base, purpose: "AI の purpose" } : { ...base, purpose: "saved purpose" }) as never);
      mcpRequest.mockClear();
      fireEvent.click(screen.getByTestId("edit-mode-save"));
      await waitFor(() => expect(methods()).toEqual(expect.arrayContaining(["editSession.save", "editSession.discard", "editSession.create"])));
      // 保存のすぐあとに打ち続ける
      fireEvent.change(screen.getByDisplayValue("saved purpose"), { target: { value: "typed after save" } });
      mcpRequest.mockClear();
      await act(async () => { release(); await new Promise((r) => setTimeout(r, 50)); });
      await waitFor(() => expect(methods()).toContain("editSession.rebase"));
      expect(screen.getByDisplayValue("typed after save")).toBeTruthy();
      if (changed) expect(methods()).toContain("rebase(forget)");
      else expect(methods()).not.toContain("rebase(forget)");
    });
  }
});
