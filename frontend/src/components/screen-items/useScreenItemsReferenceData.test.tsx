/**
 * 画面項目の参照データ: ビューを 1 件ずつでなく、まとめて 1 回で読む (frontend/AGENTS.md の「backend への問い合わせ」)。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";

const loadAllViews = vi.hoisted(() => vi.fn());
const loadView = vi.hoisted(() => vi.fn());
const listViews = vi.hoisted(() => vi.fn());
const loadAllTables = vi.hoisted(() => vi.fn());

vi.mock("../../store/viewStore", () => ({ loadAllViews, loadView, listViews }));
vi.mock("../../store/tableStore", () => ({ loadAllTables }));
vi.mock("../../store/processFlowStore", () => ({ listProcessFlows: vi.fn().mockResolvedValue([]) }));
vi.mock("../../store/genericDefinitionStore", () => ({ listGenericDefinitions: vi.fn().mockResolvedValue([]) }));
vi.mock("../../store/conventionsStore", () => ({ loadConventions: vi.fn().mockResolvedValue(null) }));
vi.mock("../../hooks/useWorkspaceReferences", () => ({ useWorkspaceReferences: () => ({}) }));
vi.mock("../../schemas/loadExtensions", () => ({ loadExtensionsFromBundle: () => ({ extensions: undefined }) }));
vi.mock("../../mcp/mcpBridge", () => ({
  mcpBridge: { getExtensions: vi.fn().mockResolvedValue({}), onExtensionsChanged: () => () => undefined },
}));

import { useScreenItemsReferenceData } from "./useScreenItemsReferenceData";

describe("useScreenItemsReferenceData のビュー読み込み", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    loadAllTables.mockResolvedValue([]);
  });

  it("ビューは loadAllViews を 1 回呼んで読む (ビューの数に比例して尋ねない)", async () => {
    const views = Array.from({ length: 50 }, (_, i) => ({ id: `v-${i}` }));
    loadAllViews.mockResolvedValue(views);
    const { result } = renderHook(() => useScreenItemsReferenceData((s) => s));
    await waitFor(() => expect(result.current.views).toHaveLength(50));
    expect(loadAllViews).toHaveBeenCalledTimes(1);
    expect(loadView).not.toHaveBeenCalled();
    expect(listViews).not.toHaveBeenCalled();
  });
});
