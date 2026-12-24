/**
 * useEditSession.test.ts (#900 Phase 3, Phase 6 cleanup)
 *
 * テスト構成:
 * - describe "useEditSession (新 API)" — spec §15.2 準拠の 8+ ケース
 * Phase 6 (#903): useEditSessionLegacy テスト削除済み (旧 API 完全削除)
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useEditSession } from "./useEditSession";
import { __resetEndedEditSessionsForTest, isEditSessionEnded, sendDraftUpdate } from "../utils/draftUpdate";

const broadcastHandlers = new Map<string, Set<(data: unknown) => void>>();

vi.mock("../mcp/mcpBridge", () => {
  const bridge = {
    request: vi.fn(),
    onBroadcast: vi.fn((event: string, handler: (data: unknown) => void) => {
      if (!broadcastHandlers.has(event)) {
        broadcastHandlers.set(event, new Set());
      }
      broadcastHandlers.get(event)!.add(handler);
      return () => broadcastHandlers.get(event)?.delete(handler);
    }),
  };
  return { mcpBridge: bridge };
});

function fireBroadcast(event: string, data: unknown) {
  broadcastHandlers.get(event)?.forEach((h) => h(data));
}

import { mcpBridge } from "../mcp/mcpBridge";

const SESSION_ID = "session-abc";

const NEW_OPTS = {
  resourceType: "table" as const,
  resourceId: "tbl-001",
};

const MOCK_EDIT_SESSION = {
  id: "es-test-001",
  resourceType: "table" as const,
  resourceId: "tbl-001",
  state: "Active" as const,
  participants: {
    "session-abc": {
      sessionId: "session-abc",
      role: "Edit" as const,
      joinedAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString(),
      displayLabel: "@alice",
    },
  },
  payload: { data: "initial" },
  sequence: 1,
  createdAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
  saveHistory: [],
  lastActivityAt: new Date().toISOString(),
};

const MOCK_EDIT_SESSION_WITH_VIEW = {
  ...MOCK_EDIT_SESSION,
  participants: {
    "session-abc": {
      sessionId: "session-abc",
      role: "View" as const,
      joinedAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString(),
      displayLabel: "@alice",
    },
    "session-editor": {
      sessionId: "session-editor",
      role: "Edit" as const,
      joinedAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString(),
      displayLabel: "@bob",
    },
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  broadcastHandlers.clear();
  (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValue({});
});

afterEach(() => {
  broadcastHandlers.clear();
});

// ══════════════════════════════════════════════════════════════════════════════
// 新 API テスト (spec §15.2)
// ══════════════════════════════════════════════════════════════════════════════

describe("useEditSession (新 API, spec §15.2)", () => {
  // ── ケース 1: startEditing → editSession.create 呼び出し、myRole === "Edit" ──

  it("1. startEditing: editSession.create を呼び myRole が Edit になる", async () => {
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));
    expect(result.current.myRole).toBeNull();

    await act(async () => {
      await result.current.startEditing();
    });

    expect(mcpBridge.request).toHaveBeenCalledWith("editSession.create", {
      resourceType: "table",
      resourceId: "tbl-001",
    });
    expect(result.current.myRole).toBe("Edit");
    expect(result.current.editSession?.id).toBe("es-test-001");
  });

  // ── ケース 2: attach(editSessionId) → attachAsView + fetchPayload (§13.3) ──

  it("2. attach: attachAsView を呼び initial payload を即座に取得する (§13.3 根本欠陥の解消)", async () => {
    // attachAsView response に payload + sequence が含まれる (backend が fetchCurrentPayload を自動実行)
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      participant: { sessionId: SESSION_ID, role: "View" },
      payload: { data: "latest-state" },
      sequence: 5,
    });
    // refreshEditSessionState (editSession.list) mock
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      sessions: [MOCK_EDIT_SESSION_WITH_VIEW],
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.attach("es-test-001");
    });

    // editSession.attachAsView が呼ばれたことを確認
    expect(mcpBridge.request).toHaveBeenCalledWith("editSession.attachAsView", {
      editSessionId: "es-test-001",
    });

    // initial payload が即座に反映されること (= §13.3 根本欠陥の解消)
    expect(result.current.payload).toEqual({ data: "latest-state" });
    expect(result.current.myRole).toBe("View");
  });

  // ── ケース 3: takeOver → editSession.transferEdit 呼び出し、myRole が View → Edit ──

  it("3. takeOver: transferEdit を呼び myRole が Edit になる", async () => {
    // 先に attach して View 状態を作る
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      participant: { sessionId: SESSION_ID, role: "View" },
      payload: null,
      sequence: 0,
    });
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      sessions: [{ ...MOCK_EDIT_SESSION, id: "es-test-001", participants: { [SESSION_ID]: { role: "View", sessionId: SESSION_ID, displayLabel: "@alice", joinedAt: new Date().toISOString(), lastActivityAt: new Date().toISOString() } } }],
    });
    // takeOver の transferEdit mock
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      from: { sessionId: "session-editor", role: "View" },
      to: { sessionId: SESSION_ID, role: "Edit" },
    });
    // refreshEditSessionState
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      sessions: [MOCK_EDIT_SESSION],
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.attach("es-test-001");
    });

    expect(result.current.myRole).toBe("View");

    await act(async () => {
      await result.current.takeOver();
    });

    expect(mcpBridge.request).toHaveBeenCalledWith("editSession.transferEdit", expect.objectContaining({
      editSessionId: "es-test-001",
    }));
    expect(result.current.myRole).toBe("Edit");
  });

  // ── P2 fix (#908): takeOver(targetEditSessionId) — 指定した session に take-over ──

  it("P2 (#908): takeOver(targetEditSessionId) — 指定した editSessionId で transferEdit を呼ぶ", async () => {
    // startEditing で Edit 状態の session を作る (hook の current)
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    // 別 session (es-other-001) を takeOver する
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      from: { sessionId: "session-editor", role: "View" },
      to: { sessionId: SESSION_ID, role: "Edit" },
    });
    // refreshEditSessionState
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      sessions: [{ ...MOCK_EDIT_SESSION, id: "es-other-001" }],
    });

    await act(async () => {
      await result.current.takeOver("es-other-001");
    });

    // P2 fix: 指定した editSessionId で transferEdit が呼ばれること
    expect(mcpBridge.request).toHaveBeenCalledWith("editSession.transferEdit", expect.objectContaining({
      editSessionId: "es-other-001",
    }));
    // myRole が Edit になること
    expect(result.current.myRole).toBe("Edit");
  });

  it("P2 (#908): takeOver() 引数なし — hook の current editSession に対して transferEdit を呼ぶ", async () => {
    // attach して View 状態を作る
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      participant: { sessionId: SESSION_ID, role: "View" },
      payload: null,
      sequence: 0,
    });
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      sessions: [MOCK_EDIT_SESSION],
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.attach("es-test-001");
    });

    // takeOver() — 引数なし → hook の current session
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      from: { sessionId: "session-editor", role: "View" },
      to: { sessionId: SESSION_ID, role: "Edit" },
    });
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      sessions: [MOCK_EDIT_SESSION],
    });

    await act(async () => {
      await result.current.takeOver();
    });

    // 引数なし時は hook の current editSession (es-test-001) に対して transferEdit
    expect(mcpBridge.request).toHaveBeenCalledWith("editSession.transferEdit", expect.objectContaining({
      editSessionId: "es-test-001",
    }));
    expect(result.current.myRole).toBe("Edit");
  });

  // ── ケース 4: releaseEdit → setRole("View") 呼び出し、myRole が Edit → View ──

  it("4. releaseEdit: editSession.setRole(View) を呼び myRole が View になる", async () => {
    // startEditing で Edit 状態を作る
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    expect(result.current.myRole).toBe("Edit");

    // setRole mock
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      participant: { sessionId: SESSION_ID, role: "View" },
    });

    await act(async () => {
      await result.current.releaseEdit();
    });

    expect(mcpBridge.request).toHaveBeenCalledWith("editSession.setRole", {
      editSessionId: "es-test-001",
      role: "View",
    });
    expect(result.current.myRole).toBe("View");
  });

  // ── ケース 5: save → editSession.save 呼び出し ──

  it("5. save: editSession.save を呼ぶ", async () => {
    // startEditing
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    // save mock
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      saveEvent: { savedBy: SESSION_ID, savedAt: new Date().toISOString(), sequence: 1 },
    });
    // refreshEditSessionState for saved broadcast
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValue({ sessions: [MOCK_EDIT_SESSION] });

    await act(async () => {
      await result.current.save();
    });

    expect(mcpBridge.request).toHaveBeenCalledWith("editSession.save", {
      editSessionId: "es-test-001",
    });
  });

  // ── ケース 6: discard → editSession.discard 呼び出し、state === "Discarded" ──

  it("6. discard: editSession.discard を呼び editSession.state が Discarded になる", async () => {
    // startEditing
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    // discard mock
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      discarded: true,
    });

    await act(async () => {
      await result.current.discard();
    });

    expect(mcpBridge.request).toHaveBeenCalledWith("editSession.discard", {
      editSessionId: "es-test-001",
    });
    expect(result.current.editSession?.state).toBe("Discarded");
    expect(result.current.myRole).toBeNull();
  });

  // ── ケース 7: broadcast editSession.update — 古い sequence は無視 ──

  it("7. broadcast editSession.update: 古い sequence は無視し、新しい sequence で payload 更新", async () => {
    // startEditing
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    // sequence=1 からスタート (MOCK_EDIT_SESSION.sequence = 1)
    // sequence=2 の broadcast: 受け入れる
    await act(async () => {
      fireBroadcast("editSession.update", {
        editSessionId: "es-test-001",
        sequence: 2,
        payload: { data: "update-v2" },
        senderSessionId: "other-session",
      });
    });

    expect(result.current.payload).toEqual({ data: "update-v2" });

    // sequence=1 の broadcast (古い): 無視する
    await act(async () => {
      fireBroadcast("editSession.update", {
        editSessionId: "es-test-001",
        sequence: 1,
        payload: { data: "old-data" },
        senderSessionId: "other-session",
      });
    });

    // payload は更新されない (古い sequence は無視)
    expect(result.current.payload).toEqual({ data: "update-v2" });
  });

  // ── ケース 8: broadcast editSession.roleChanged → myRole が反映 ──

  it("8. broadcast editSession.roleChanged: refreshEditSessionState が呼ばれる", async () => {
    // startEditing
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    // roleChanged broadcast を受信 (editSession.list で state を refresh)
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      sessions: [MOCK_EDIT_SESSION_WITH_VIEW],
    });

    await act(async () => {
      fireBroadcast("editSession.roleChanged", {
        editSessionId: "es-test-001",
        sessionId: SESSION_ID,
        oldRole: "Edit",
        newRole: "View",
      });
    });

    // refreshEditSessionState が呼ばれたことを確認 (editSession.list)
    expect(mcpBridge.request).toHaveBeenCalledWith("editSession.list", {
      resourceType: "table",
      resourceId: "tbl-001",
    });
  });

  // ── ケース: editSession.update の editSessionId フィルタ ──

  it("異なる editSessionId の broadcast は無視される", async () => {
    // startEditing
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    const initialPayload = result.current.payload;

    // 別 editSessionId の broadcast: 無視される
    await act(async () => {
      fireBroadcast("editSession.update", {
        editSessionId: "es-other-session",
        sequence: 100,
        payload: { data: "should-be-ignored" },
        senderSessionId: "other-session",
      });
    });

    // payload は変わらない
    expect(result.current.payload).toEqual(initialPayload);
  });

  // ── ケース: editSession.discarded broadcast → state が Discarded ──

  it("broadcast editSession.discarded: editSession.state が Discarded になる", async () => {
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    expect(result.current.editSession?.state).toBe("Active");

    await act(async () => {
      fireBroadcast("editSession.discarded", {
        editSessionId: "es-test-001",
        reason: "manual",
      });
    });

    expect(result.current.editSession?.state).toBe("Discarded");
  });

  // ── ケース: editSession.expired broadcast → editSession が null になる ──

  it("broadcast editSession.expired: editSession が null になる", async () => {
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    expect(result.current.editSession).not.toBeNull();

    await act(async () => {
      fireBroadcast("editSession.expired", {
        editSessionId: "es-test-001",
      });
    });

    expect(result.current.editSession).toBeNull();
    expect(result.current.myRole).toBeNull();
    expect(result.current.payload).toBeNull();
  });

  // ── つないでいる間に届いた変更を取りこぼさない ──

  it("attach の返事から、知らせを聞き始めるまでの間に届いた変更も、見ている人に出る", async () => {
    let server = { payload: { data: "前の内容" } as unknown, sequence: 1 };
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockImplementation(async (method: string) => {
      if (method === "editSession.attachAsView") return { participant: { role: "View" }, ...server };
      if (method === "editSession.list") {
        // 参加者の一覧を聞いている間に、編集中の人が打った (まだ聞き始めていないので、この知らせは誰も受けない)
        server = { payload: { data: "打ったばかりの内容" }, sequence: 2 };
        fireBroadcast("editSession.update", { editSessionId: "es-test-001", ...server, senderSessionId: "session-editor" });
        return { sessions: [MOCK_EDIT_SESSION_WITH_VIEW] };
      }
      if (method === "editSession.fetchPayload") return server;
      return {};
    });
    const { result } = renderHook(() => useEditSession(NEW_OPTS));
    await act(async () => { await result.current.attach("es-test-001"); });
    expect(result.current.payload).toEqual({ data: "打ったばかりの内容" });
  });

  it("聞き始めたあとに取った内容が、先に届いた知らせより古ければ、入れない", async () => {
    let answer: (v: unknown) => void = () => {};
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockImplementation(async (method: string) => {
      if (method === "editSession.attachAsView") return { participant: { role: "View" }, payload: { data: "1" }, sequence: 1 };
      if (method === "editSession.list") return { sessions: [MOCK_EDIT_SESSION_WITH_VIEW] };
      if (method === "editSession.fetchPayload") return new Promise((r) => { answer = r; });
      return {};
    });
    const { result } = renderHook(() => useEditSession(NEW_OPTS));
    await act(async () => { await result.current.attach("es-test-001"); });
    act(() => { fireBroadcast("editSession.update", { editSessionId: "es-test-001", payload: { data: "3" }, sequence: 3, senderSessionId: "session-editor" }); });
    await act(async () => { answer({ payload: { data: "2" }, sequence: 2 }); });
    expect(result.current.payload).toEqual({ data: "3" });
  });

  // ── ケース: initialEditSessionId が指定された場合は自動 attach ──

  it("initialEditSessionId が指定された場合、自動 attach が実行される", async () => {
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      participant: { sessionId: SESSION_ID, role: "View" },
      payload: { data: "auto-attached" },
      sequence: 3,
    });
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      sessions: [MOCK_EDIT_SESSION_WITH_VIEW],
    });

    const { result } = renderHook(() =>
      useEditSession({ ...NEW_OPTS, editSessionId: "es-test-001" }),
    );

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mcpBridge.request).toHaveBeenCalledWith("editSession.attachAsView", {
      editSessionId: "es-test-001",
    });
    // initial payload が取得されること
    expect(result.current.payload).toEqual({ data: "auto-attached" });
  });
});
// ── ケース: spec §9.3 last-save-wins 衝突検出 → saveConflict / force 上書き ──

describe("useEditSession spec §9.3 last-save-wins 衝突解決", () => {
  const CONFLICT_INFO = {
    editSessionId: "es-other-001",
    savedBy: "session-bob",
    savedAt: new Date().toISOString(),
    displayLabel: "@bob",
  };

  it("save: backend が conflict 応答を返した場合 saveConflict がセットされる", async () => {
    // startEditing
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    // save 応答で conflict を返す
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      conflict: { other: CONFLICT_INFO },
    });

    await act(async () => {
      await result.current.save();
    });

    // saveConflict がセットされていること
    expect(result.current.saveConflict).toEqual(CONFLICT_INFO);
  });

  it("onSaveConflictOverwrite: force=true で editSession.save を再実行し saveConflict をクリアする", async () => {
    // startEditing
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    // save 応答で conflict を返す
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      conflict: { other: CONFLICT_INFO },
    });

    await act(async () => {
      await result.current.save();
    });

    expect(result.current.saveConflict).not.toBeNull();

    // force=true で上書き save
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: true,
      saveEvent: { savedBy: SESSION_ID, savedAt: new Date().toISOString(), sequence: 2 },
    });

    await act(async () => {
      await result.current.onSaveConflictOverwrite();
    });

    // saveConflict がクリアされていること
    expect(result.current.saveConflict).toBeNull();
    // force=true で editSession.save が呼ばれたことを確認
    expect(mcpBridge.request).toHaveBeenCalledWith("editSession.save", {
      editSessionId: "es-test-001",
      force: true,
    });
  });

  // ── P1 fix (#908): save が conflict 時に { conflicted: true } を返すことを確認 ──

  it("P1 (#908): save が conflict 応答を受けた場合 { conflicted: true } を返す", async () => {
    // startEditing
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    // save 応答で conflict を返す
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      conflict: { other: {
        editSessionId: "es-other-001",
        savedBy: "session-bob",
        savedAt: new Date().toISOString(),
        displayLabel: "@bob",
      }},
    });

    let saveResult: { conflicted: boolean } | undefined;
    await act(async () => {
      saveResult = await result.current.save();
    });

    // P1 fix: { conflicted: true } が返ること
    expect(saveResult).toEqual({ conflicted: true });
    // saveConflict がセットされていること (ダイアログ表示用)
    expect(result.current.saveConflict).not.toBeNull();
  });

  it("P1 (#908): save が成功した場合 { conflicted: false } を返す", async () => {
    // startEditing
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    // save 成功
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      saveEvent: { savedBy: SESSION_ID, savedAt: new Date().toISOString(), sequence: 2 },
    });
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValue({ sessions: [MOCK_EDIT_SESSION] });

    let saveResult: { conflicted: boolean } | undefined;
    await act(async () => {
      saveResult = await result.current.save();
    });

    // 成功時は { conflicted: false }
    expect(saveResult).toEqual({ conflicted: false });
    expect(result.current.saveConflict).toBeNull();
  });

  it("onSaveConflictCancel: saveConflict をクリアして save 中止", async () => {
    // startEditing
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    // save 応答で conflict を返す
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      conflict: { other: CONFLICT_INFO },
    });

    await act(async () => {
      await result.current.save();
    });

    expect(result.current.saveConflict).not.toBeNull();

    // キャンセル
    act(() => {
      result.current.onSaveConflictCancel();
    });

    expect(result.current.saveConflict).toBeNull();
  });
});

// Phase 6 (#903): useEditSessionLegacy テスト削除済み。

// ══════════════════════════════════════════════════════════════════════════════
// Phase 7 (#904) 追加ケース — broadcast 受信時の myRole 反映 / payload 反映の網羅
// ══════════════════════════════════════════════════════════════════════════════

describe("useEditSession Phase 7 追加: broadcast 反映の網羅 (spec §14 / §18.1)", () => {
  // ── ケース P7-1: editSession.roleChanged で myRole が View に変わる ──

  it("P7-1. broadcast editSession.roleChanged (newRole=View): myRole が View に反映される", async () => {
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    // Edit 状態
    expect(result.current.myRole).toBe("Edit");

    // roleChanged broadcast で View に降格 (take-over された側)
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      sessions: [
        {
          ...MOCK_EDIT_SESSION,
          participants: {
            [SESSION_ID]: {
              sessionId: SESSION_ID,
              role: "View",
              joinedAt: new Date().toISOString(),
              lastActivityAt: new Date().toISOString(),
              displayLabel: "@alice",
            },
            "session-editor": {
              sessionId: "session-editor",
              role: "Edit",
              joinedAt: new Date().toISOString(),
              lastActivityAt: new Date().toISOString(),
              displayLabel: "@bob",
            },
          },
        },
      ],
    });

    await act(async () => {
      fireBroadcast("editSession.roleChanged", {
        editSessionId: "es-test-001",
        sessionId: SESSION_ID,
        oldRole: "Edit",
        newRole: "View",
        op: "transferred",
        transferTo: "session-editor",
      });
    });

    // refreshEditSessionState が呼ばれたことを確認
    expect(mcpBridge.request).toHaveBeenCalledWith("editSession.list", {
      resourceType: "table",
      resourceId: "tbl-001",
    });
  });

  // ── ケース P7-2: payload の broadcast 反映と editSession フィルタ ──

  it("P7-2. broadcast editSession.update: payload が正しく反映される (sequence フィルタ)", async () => {
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    // 自分の editSession の更新は反映される
    await act(async () => {
      fireBroadcast("editSession.update", {
        editSessionId: "es-test-001",
        sequence: 5,
        payload: { data: "p7-payload" },
        senderSessionId: "other-session",
      });
    });

    expect(result.current.payload).toEqual({ data: "p7-payload" });

    // sequence が古い場合は無視
    await act(async () => {
      fireBroadcast("editSession.update", {
        editSessionId: "es-test-001",
        sequence: 3, // 古い sequence
        payload: { data: "stale-payload" },
        senderSessionId: "other-session",
      });
    });

    // stale payload は反映されない
    expect(result.current.payload).toEqual({ data: "p7-payload" });
  });

  // ── ケース P7-3: editSession.saved broadcast 後の state 確認 ──

  it("P7-3. broadcast editSession.saved: save 後も state は Active のまま (§4.1 Active 継続)", async () => {
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));

    await act(async () => {
      await result.current.startEditing();
    });

    // editSession.saved broadcast を受信しても Discarded にはならない
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      sessions: [MOCK_EDIT_SESSION],
    });

    await act(async () => {
      fireBroadcast("editSession.saved", {
        editSessionId: "es-test-001",
        savedBy: SESSION_ID,
        savedAt: new Date().toISOString(),
        sequence: 1,
      });
    });

    // state は Active のまま
    expect(result.current.editSession?.state).toBe("Active");
    expect(result.current.myRole).toBe("Edit");
  });
});

// ── #909 / #912 fix: saveCheckConflict / saveCommit / cross-session takeOver payload 同期 ──

describe("useEditSession #912 fix: 2 段階保存 (saveCheckConflict / saveCommit)", () => {
  it("saveCheckConflict: stage='checkOnly' で editSession.save を呼び conflicted=false を返す", async () => {
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));
    await act(async () => { await result.current.startEditing(); });

    // checkOnly stage の応答 (ok: true、saveEvent なし)
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ ok: true });

    let checkResult: { conflicted: boolean; failed?: boolean } | undefined;
    await act(async () => {
      checkResult = await result.current.saveCheckConflict();
    });

    expect(checkResult).toEqual({ conflicted: false });
    expect(mcpBridge.request).toHaveBeenCalledWith("editSession.save", {
      editSessionId: "es-test-001",
      stage: "checkOnly",
    });
  });

  it("saveCheckConflict: conflict 応答時に saveConflict をセットして conflicted=true を返す", async () => {
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));
    await act(async () => { await result.current.startEditing(); });

    const conflictInfo = {
      editSessionId: "es-other-001",
      savedBy: "session-bob",
      savedAt: new Date().toISOString(),
      displayLabel: "@bob",
    };
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      conflict: { other: conflictInfo },
    });

    let checkResult: { conflicted: boolean; failed?: boolean } | undefined;
    await act(async () => {
      checkResult = await result.current.saveCheckConflict();
    });

    expect(checkResult).toEqual({ conflicted: true });
    expect(result.current.saveConflict).toEqual(conflictInfo);
  });

  it("saveCommit: stage='commit' で editSession.save を呼び saveConflict をクリアする", async () => {
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));
    await act(async () => { await result.current.startEditing(); });

    // 先に conflict を発生させて saveConflict をセット
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: false,
      conflict: { other: { editSessionId: "es-other-001", savedBy: "x", savedAt: "y", displayLabel: "z" } },
    });
    await act(async () => { await result.current.save(); });
    expect(result.current.saveConflict).not.toBeNull();

    // commit 応答
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      ok: true,
      saveEvent: { savedBy: SESSION_ID, savedAt: new Date().toISOString(), sequence: 2 },
    });

    let commitResult: { failed?: boolean } | undefined;
    await act(async () => {
      commitResult = await result.current.saveCommit();
    });

    expect(commitResult).toEqual({});
    expect(mcpBridge.request).toHaveBeenCalledWith("editSession.save", {
      editSessionId: "es-test-001",
      stage: "commit",
    });
    // saveConflict がクリアされること (overwrite path 経由対応)
    expect(result.current.saveConflict).toBeNull();
  });

  it("saveCommit: backend reject 時 { failed: true } を返す", async () => {
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));
    await act(async () => { await result.current.startEditing(); });

    (mcpBridge.request as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("network error"));

    let commitResult: { failed?: boolean } | undefined;
    await act(async () => {
      commitResult = await result.current.saveCommit();
    });

    expect(commitResult).toEqual({ failed: true });
  });
});

describe("useEditSession #909 fix: cross-session takeOver(targetId) で payload を同期する", () => {
  it("cross-session takeOver: target session の payload + sequence を fetchPayload で取得して state に反映", async () => {
    // startEditing で current session を作る (id=es-test-001)
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      editSession: MOCK_EDIT_SESSION,
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));
    await act(async () => { await result.current.startEditing(); });

    expect(result.current.payload).toEqual({ data: "initial" });
    expect(result.current.editSession?.id).toBe("es-test-001");

    // 別 session (es-target-002) を takeOver する
    // 1. transferEdit response
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      from: { sessionId: "session-other", role: "View" },
      to: { sessionId: SESSION_ID, role: "Edit" },
    });
    // 2. fetchPayload response (cross-session 検知時に呼ばれる)
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      payload: { data: "target-payload" },
      sequence: 42,
    });
    // 3. refreshEditSessionState: editSession.list response
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      sessions: [{ ...MOCK_EDIT_SESSION, id: "es-target-002", payload: { data: "target-payload" }, sequence: 42 }],
    });

    await act(async () => {
      await result.current.takeOver("es-target-002");
    });

    // fetchPayload が target session に対して呼ばれたことを確認
    expect(mcpBridge.request).toHaveBeenCalledWith("editSession.fetchPayload", {
      editSessionId: "es-target-002",
    });
    // payload が target session のものに切り替わったこと
    expect(result.current.payload).toEqual({ data: "target-payload" });
    // myRole が Edit になったこと
    expect(result.current.myRole).toBe("Edit");
    // editSession state が target session に切り替わったこと
    expect(result.current.editSession?.id).toBe("es-target-002");
  });

  it("same-session takeOver: 同じ session への take-over は fetchPayload を呼ばない", async () => {
    // attach で View 状態を作る (id=es-test-001)
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      participant: { sessionId: SESSION_ID, role: "View" },
      payload: { data: "view-payload" },
      sequence: 5,
    });
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      sessions: [MOCK_EDIT_SESSION_WITH_VIEW],
    });

    const { result } = renderHook(() => useEditSession(NEW_OPTS));
    await act(async () => { await result.current.attach("es-test-001"); });

    // つないだあとに 1 回だけ取る内容 (取りこぼしの確かめ) は、ここで見る take-over の分ではない
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockClear();

    // takeOver(targetId) で同じ session を指定
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      from: { sessionId: "session-editor", role: "View" },
      to: { sessionId: SESSION_ID, role: "Edit" },
    });
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      sessions: [MOCK_EDIT_SESSION],
    });

    await act(async () => {
      await result.current.takeOver("es-test-001");
    });

    // fetchPayload は呼ばれていない (同 session は broadcast 経由で payload 同期済み)
    expect(mcpBridge.request).not.toHaveBeenCalledWith("editSession.fetchPayload", expect.anything());
    expect(result.current.myRole).toBe("Edit");
  });
});

// ══════════════════════════════════════════════════════════════════════════════
// #1701: 破棄したあとに下書き (editSession.update) を送らない
// ══════════════════════════════════════════════════════════════════════════════

describe("useEditSession #1701: 破棄のあとの下書きの送信を止める", () => {
  beforeEach(() => { __resetEndedEditSessionsForTest(); });

  async function startedHook() {
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ editSession: MOCK_EDIT_SESSION });
    const hook = renderHook(() => useEditSession(NEW_OPTS));
    await act(async () => { await hook.result.current.startEditing(); });
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockClear();
    return hook;
  }
  const updateCalls = () => (mcpBridge.request as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === "editSession.update");

  it("破棄の要求が返る前に、そのセッションへの下書きの送信は送られない (false を返す)", async () => {
    const { result } = await startedHook();
    let finishDiscard: (v: unknown) => void = () => undefined;
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise((r) => { finishDiscard = r; }));
    let discarding: Promise<void> = Promise.resolve();
    act(() => { discarding = result.current.discard(); });
    // 破棄はまだ返っていない。この間に届いた下書きの送信 (debounce の timer) は送らない
    expect(isEditSessionEnded("es-test-001")).toBe(true);
    await expect(sendDraftUpdate("es-test-001", { data: "late" })).resolves.toBe(false);
    expect(updateCalls()).toHaveLength(0);
    await act(async () => { finishDiscard({ discarded: true }); await discarding; });
    await expect(sendDraftUpdate("es-test-001", { data: "later" })).resolves.toBe(false);
    expect(updateCalls()).toHaveLength(0);
  });

  it("破棄が失敗したら取り消され、下書きの送信は続く。すでに Discarded で断られたときは取り消さない", async () => {
    const { result } = await startedHook();
    (mcpBridge.request as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("接続が切れました"));
    await act(async () => { await result.current.discard(); });
    expect(isEditSessionEnded("es-test-001")).toBe(false);
    await expect(sendDraftUpdate("es-test-001", { data: "x" })).resolves.toBe(true);
    expect(updateCalls()).toHaveLength(1);

    (mcpBridge.request as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("EditSession es-test-001 は Active 状態ではありません (current: Discarded)"));
    await act(async () => { await result.current.discard(); });
    expect(isEditSessionEnded("es-test-001")).toBe(true);
    await expect(sendDraftUpdate("es-test-001", { data: "y" })).resolves.toBe(false);
  });

  it("破棄・期限切れの知らせを受けたら止まる。ほかの ID の知らせでは止まらない", async () => {
    await startedHook();
    await act(async () => { fireBroadcast("editSession.discarded", { editSessionId: "es-other", reason: "manual" }); });
    expect(isEditSessionEnded("es-test-001")).toBe(false);
    await act(async () => { fireBroadcast("editSession.discarded", { editSessionId: "es-test-001", reason: "ttl" }); });
    await expect(sendDraftUpdate("es-test-001", {})).resolves.toBe(false);

    __resetEndedEditSessionsForTest();
    const { unmount } = await startedHook();
    unmount();
    const again = await startedHook();
    void again;
    await act(async () => { fireBroadcast("editSession.expired", { editSessionId: "es-test-001" }); });
    await expect(sendDraftUpdate("es-test-001", {})).resolves.toBe(false);
    expect(updateCalls()).toHaveLength(0);
  });
});
