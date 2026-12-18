import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Harmony, ProjectId, Timestamp, Uuid, View, ViewId } from "../types/v3";
import { setFlowStorageBackend } from "./flowStore";
import { setScreenFlowPositionsStorageBackend } from "./screenFlowPositionsStore";
import type { ViewStorageBackend } from "./viewStore";
import { loadAllViews, loadViewValidationMap, setViewStorageBackend } from "./viewStore";

const TS = "2026-04-29T00:00:00.000Z" as Timestamp;
const VIEW_ID_1 = "view-summary" as ViewId;
const VIEW_ID_2 = "view-detail" as ViewId;
const ORPHAN_VIEW_ID = "view-orphan" as ViewId;

function view(id: ViewId, name: string): View {
  return {
    id,
    uuid: "11111111-1111-4111-8111-111111111111" as Uuid,
    name,
    physicalName: name.toLowerCase(),
    selectStatement: "select 1",
    outputColumns: [],
    dependencies: [],
    createdAt: TS,
    updatedAt: TS,
  } as unknown as View;
}

function project(viewIds: ViewId[]): Harmony {
  return ({
    schemaVersion: "v3",
    meta: {
      id: "test-project" as ProjectId,
      uuid: "11111111-1111-4111-8111-111111111111",
      name: "test",
      createdAt: TS,
      updatedAt: TS,
      mode: "upstream",
      maturity: "draft",
    },
    entities: {
      views: viewIds.map((id, index) => ({
        id,
        no: index + 1,
        name: `view-${index + 1}`,
        physicalName: `view_${index + 1}`,
        updatedAt: TS,
      })),
    },
  } as unknown) as Harmony;
}

function setProject(viewIds: ViewId[]): void {
  setFlowStorageBackend({
    loadProject: vi.fn().mockResolvedValue(project(viewIds)),
    saveProject: vi.fn().mockResolvedValue(undefined),
    deleteScreenData: vi.fn().mockResolvedValue(undefined),
  });
}

describe("loadViewValidationMap bulk load (#587)", () => {
  beforeEach(() => {
    localStorage.clear();
    setFlowStorageBackend(null);
    setScreenFlowPositionsStorageBackend({
      loadScreenFlowPositions: vi.fn().mockResolvedValue(null),
      saveScreenFlowPositions: vi.fn().mockResolvedValue(undefined),
    });
    setViewStorageBackend(null);
  });

  it("backend が listAllViews を提供する場合は 1 回だけ呼び出す", async () => {
    setProject([VIEW_ID_1, VIEW_ID_2]);
    const listAllViews = vi.fn().mockResolvedValue([
      view(VIEW_ID_1, "view_1"),
      view(VIEW_ID_2, "view_2"),
    ]);
    const loadView = vi.fn();
    setViewStorageBackend({
      loadView,
      listAllViews,
      saveView: vi.fn().mockResolvedValue(undefined),
      deleteView: vi.fn().mockResolvedValue(undefined),
    });

    const validationMap = await loadViewValidationMap();

    expect(listAllViews).toHaveBeenCalledTimes(1);
    expect(loadView).not.toHaveBeenCalled();
    expect(validationMap.size).toBe(2);
  });

  it("backend が listAllViews を提供しない場合は id ごとの loadView にフォールバックする", async () => {
    setProject([VIEW_ID_1, VIEW_ID_2]);
    const loadView = vi.fn(async (id: ViewId) => view(id, id === VIEW_ID_1 ? "view_1" : "view_2"));
    setViewStorageBackend({
      loadView: loadView as ViewStorageBackend["loadView"],
      saveView: vi.fn().mockResolvedValue(undefined),
      deleteView: vi.fn().mockResolvedValue(undefined),
    });

    const validationMap = await loadViewValidationMap();

    expect(loadView).toHaveBeenCalledTimes(2);
    expect(loadView).toHaveBeenCalledWith(VIEW_ID_1);
    expect(loadView).toHaveBeenCalledWith(VIEW_ID_2);
    expect(validationMap.size).toBe(2);
  });

  it("bulk 結果に harmony.json entry のない orphan が含まれていても validationMap から除外する", async () => {
    setProject([VIEW_ID_1]);
    setViewStorageBackend({
      loadView: vi.fn(),
      listAllViews: vi.fn().mockResolvedValue([
        view(VIEW_ID_1, "view_1"),
        view(ORPHAN_VIEW_ID, "orphan"),
      ]),
      saveView: vi.fn().mockResolvedValue(undefined),
      deleteView: vi.fn().mockResolvedValue(undefined),
    });

    const validationMap = await loadViewValidationMap();

    expect(validationMap.has(VIEW_ID_1)).toBe(true);
    expect(validationMap.has(ORPHAN_VIEW_ID)).toBe(false);
    expect(validationMap.size).toBe(1);
  });
});

describe("loadAllViews (画面項目などが、ビューを 1 件ずつ尋ねないための、まとめ読み)", () => {
  beforeEach(() => {
    setFlowStorageBackend(null);
    setViewStorageBackend(null);
  });

  it("listAllViews を提供する backend では、ビューの数に依らず 1 回で読み、一覧に載っていないものは除く", async () => {
    setProject([VIEW_ID_1, VIEW_ID_2]);
    const listAllViews = vi.fn().mockResolvedValue([view(VIEW_ID_1, "view_1"), view(VIEW_ID_2, "view_2"), view(ORPHAN_VIEW_ID, "orphan")]);
    const loadView = vi.fn();
    setViewStorageBackend({ loadView, listAllViews, saveView: vi.fn(), deleteView: vi.fn() });

    const views = await loadAllViews();

    expect(views.map((v) => v.id)).toEqual([VIEW_ID_1, VIEW_ID_2]);
    expect(listAllViews).toHaveBeenCalledTimes(1);
    expect(loadView).not.toHaveBeenCalled();
  });

  it("提供しない backend では、id ごとの loadView にフォールバックする (読めなかったものは除く)", async () => {
    setProject([VIEW_ID_1, VIEW_ID_2]);
    const loadView = vi.fn(async (id: ViewId) => (id === VIEW_ID_1 ? view(id, "view_1") : null));
    setViewStorageBackend({ loadView: loadView as ViewStorageBackend["loadView"], saveView: vi.fn(), deleteView: vi.fn() });

    expect((await loadAllViews()).map((v) => v.id)).toEqual([VIEW_ID_1]);
    expect(loadView).toHaveBeenCalledTimes(2);
  });
});
