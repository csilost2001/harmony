/**
 * 一覧の読み込みが backend への往復を重ねないことの見張り (#1698)。
 * 一覧を 1 回読み込むと、harmony.json (loadProject) と画面フローの位置は 1 回ずつだけ問い合わせる。
 * 一覧の関数 (listTables() など) の前にもう 1 回 loadProject() すると、ここが 2 回になって落ちる。
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { setFlowDraftMode, setFlowStorageBackend } from "./flowStore";
import { setScreenFlowPositionsStorageBackend } from "./screenFlowPositionsStore";
import { setTableStorageBackend } from "./tableStore";
import { mcpBridge } from "../mcp/mcpBridge";
import {
  fetchFunctionCounts,
  loadSequenceListItems,
  loadViewDefinitionListItems,
  loadViewListItems,
  processFlowListLoader,
  tableListLoader,
  type ScreenOption,
} from "./listLoaders";
import type { Harmony } from "../types/v3";

const TS = "2026-12-12T00:00:00.000Z";

function mkProject(): Harmony {
  return {
    $schema: "../schemas/v3/harmony.v3.schema.json",
    schemaVersion: "v3",
    dataDir: "harmony",
    meta: {
      id: "list-loaders", uuid: "11111111-1111-4111-8111-111111111111", name: "一覧の読み込み",
      createdAt: TS, updatedAt: TS, mode: "upstream", maturity: "draft",
    },
    extensionsApplied: [],
    entities: {
      screens: [{ id: "s-1", no: 1, name: "画面1", kind: "list", path: "/s", hasDesign: false, updatedAt: TS }],
      processFlows: [{ id: "pf-1", no: 1, name: "処理1", actionCount: 0, notesCount: 0, updatedAt: TS, maturity: "draft" }],
      tables: [{ id: "t-1", no: 1, physicalName: "orders", name: "注文", columnCount: 0, updatedAt: TS, maturity: "draft" }],
      sequences: [{ id: "seq-1", no: 1, physicalName: "order_seq", name: "注文番号", updatedAt: TS, maturity: "draft" }],
      views: [{ id: "v-1", no: 1, physicalName: "order_view", name: "注文ビュー", updatedAt: TS, maturity: "draft" }],
      viewDefinitions: [{ id: "vd-1", no: 1, name: "注文一覧", kind: "list", updatedAt: TS, maturity: "draft" }],
    },
  } as unknown as Harmony;
}

const loadProjectCalls = vi.fn();
const loadPositionsCalls = vi.fn();
const listAllTablesCalls = vi.fn();

beforeEach(() => {
  vi.spyOn(mcpBridge, "startWithoutEditor").mockImplementation(() => undefined);
  setFlowDraftMode(false);
  localStorage.clear();
  loadProjectCalls.mockReset().mockImplementation(async () => mkProject());
  loadPositionsCalls.mockReset().mockImplementation(async () => null);
  listAllTablesCalls.mockReset().mockImplementation(async () => []);
  setFlowStorageBackend({
    loadProject: loadProjectCalls,
    saveProject: vi.fn().mockResolvedValue(undefined),
    deleteScreenData: vi.fn().mockResolvedValue(undefined),
  });
  setScreenFlowPositionsStorageBackend({
    loadScreenFlowPositions: loadPositionsCalls,
    saveScreenFlowPositions: vi.fn().mockResolvedValue(undefined),
  });
  setTableStorageBackend({
    loadTable: vi.fn().mockResolvedValue(null),
    listAllTables: listAllTablesCalls,
    saveTable: vi.fn().mockResolvedValue(undefined),
    deleteTable: vi.fn().mockResolvedValue(undefined),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  setFlowStorageBackend(null);
  setScreenFlowPositionsStorageBackend(null);
  setTableStorageBackend(null);
});

describe("一覧の読み込みは harmony.json と画面フローの位置を 1 回ずつだけ問い合わせる (#1698)", () => {
  let screens: ScreenOption[] = [];
  let projectName = "";
  const cases: Array<[string, () => Promise<unknown>, (r: unknown) => void]> = [
    ["処理フロー一覧", processFlowListLoader((s) => { screens = s; }), (r) => {
      expect((r as { id: string }[]).map((x) => x.id)).toEqual(["pf-1"]);
      expect(screens).toEqual([{ id: "s-1", name: "画面1" }]);
    }],
    ["テーブル一覧", tableListLoader((n) => { projectName = n; }), (r) => {
      expect((r as { id: string }[]).map((x) => x.id)).toEqual(["t-1"]);
      expect(projectName).toBe("一覧の読み込み");
    }],
    ["シーケンス一覧", loadSequenceListItems, (r) => expect((r as { id: string }[]).map((x) => x.id)).toEqual(["seq-1"])],
    ["ビュー一覧", loadViewListItems, (r) => expect((r as { id: string }[]).map((x) => x.id)).toEqual(["v-1"])],
    ["ビュー定義一覧", loadViewDefinitionListItems, (r) => expect((r as { id: string }[]).map((x) => String(x.id))).toEqual(["vd-1"])],
  ];

  it.each(cases)("%s", async (_name, load, check) => {
    const result = await load();
    check(result);
    expect(loadProjectCalls).toHaveBeenCalledTimes(1);
    expect(loadPositionsCalls).toHaveBeenCalledTimes(1);
  });

  it("ダッシュボードの機能別定義数: プロジェクトと全テーブルを同時に問い合わせ、harmony.json は 1 回だけ", async () => {
    let resolveProject: (v: Harmony) => void = () => undefined;
    loadProjectCalls.mockImplementation(() => new Promise<Harmony>((r) => { resolveProject = r; }));
    const counting = fetchFunctionCounts();
    await Promise.resolve();
    // harmony.json の応答を待たずに、全テーブルの問い合わせも出ている
    expect(listAllTablesCalls).toHaveBeenCalledTimes(1);
    resolveProject(mkProject());
    expect(await counting).toEqual({ screens: 1, tables: 1, processFlows: 1, foreignKeys: 0 });
    expect(loadProjectCalls).toHaveBeenCalledTimes(1);
    expect(loadPositionsCalls).toHaveBeenCalledTimes(1);
  });
});
