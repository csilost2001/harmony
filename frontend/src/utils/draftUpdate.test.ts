import { beforeEach, describe, expect, it, vi } from "vitest";

const request = vi.fn(async () => ({ ok: true }));
vi.mock("../mcp/mcpBridge", () => ({ mcpBridge: { request: (...a: unknown[]) => (request as (...x: unknown[]) => unknown)(...a) } }));

import { __resetEndedEditSessionsForTest, isEditSessionEnded, markEditSessionEnded, sendDraftUpdate, unmarkEditSessionEnded } from "./draftUpdate";

describe("sendDraftUpdate (#1701: 破棄のあとに下書きを送らない)", () => {
  beforeEach(() => { request.mockClear(); __resetEndedEditSessionsForTest(); });

  it("終わっていない編集セッションへは editSession.update を送る", async () => {
    await expect(sendDraftUpdate("es-1", { a: 1 })).resolves.toBe(true);
    expect(request).toHaveBeenCalledWith("editSession.update", { editSessionId: "es-1", payload: { a: 1 } });
  });

  it("破棄を始めた編集セッションへは送らない (他のセッションには送る)", async () => {
    markEditSessionEnded("es-1");
    expect(isEditSessionEnded("es-1")).toBe(true);
    await expect(sendDraftUpdate("es-1", { a: 1 })).resolves.toBe(false);
    expect(request).not.toHaveBeenCalled();
    await sendDraftUpdate("es-2", { a: 2 });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("破棄が失敗して取り消したら、また送る", async () => {
    markEditSessionEnded("es-1");
    unmarkEditSessionEnded("es-1");
    await expect(sendDraftUpdate("es-1", {})).resolves.toBe(true);
  });

  it("ID が空なら何も覚えない", () => {
    markEditSessionEnded(undefined);
    expect(isEditSessionEnded(undefined)).toBe(false);
  });
});
