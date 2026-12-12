import { describe, it, expect, beforeEach, vi } from "vitest";
import type { FlowStorageBackend } from "./flowStore";
import {
  composeFlowProject,
  decomposeFlowProject,
  loadProject,
  persistProject,
  saveProject,
  addScreen,
  setFlowDraftMode,
  setFlowStorageBackend,
} from "./flowStore";
import { setScreenFlowPositionsStorageBackend } from "./screenFlowPositionsStore";
import type { FlowProject } from "../types/flow";
import type {
  LocalId,
  Position,
  ProcessFlowId,
  Harmony,
  ProjectId,
  ScreenGroupId,
  ScreenId,
  ScreenFlowPositions,
  Timestamp,
  Uuid,
} from "../types/v3";

const TS = "2026-04-28T00:00:00.000Z" as Timestamp;
const PROJECT_ID = "test-project" as ProjectId;
const PROJECT_UUID = "11111111-1111-4111-8111-111111111111" as unknown as Uuid;
const SCREEN_ID = "screen-one" as ScreenId;
const SCREEN_ID_2 = "screen-two" as ScreenId;
const GROUP_ID = "group-default" as ScreenGroupId;
const EDGE_ID = "edge-01" as LocalId;
const FLOW_ID = "flow-default" as ProcessFlowId;

function mkEmptyProject(): FlowProject {
  return {
    version: 1,
    name: "テスト",
    screens: [],
    groups: [],
    edges: [],
    updatedAt: TS,
  };
}

function mkPersistedProject(): Harmony {
  return {
    $schema: "../schemas/v3/harmony.v3.schema.json",
    schemaVersion: "v3",
    dataDir: "harmony",
    meta: {
      id: PROJECT_ID,
      uuid: PROJECT_UUID,
      name: "実プロジェクト",
      createdAt: TS,
      updatedAt: TS,
      mode: "upstream",
      maturity: "draft",
    },
    extensionsApplied: [],
    entities: {
      screens: [
        {
          id: SCREEN_ID,
          no: 1,
          name: "画面1",
          kind: "list",
          path: "/screens",
          hasDesign: false,
          groupId: GROUP_ID,
          updatedAt: TS,
        },
        {
          id: SCREEN_ID_2,
          no: 2,
          name: "画面2",
          kind: "detail",
          path: "/screens/:id",
          hasDesign: true,
          updatedAt: TS,
        },
      ],
      screenGroups: [{ id: GROUP_ID, name: "グループ", color: "#0d6efd" }],
      screenTransitions: [
        {
          id: EDGE_ID,
          sourceScreenId: SCREEN_ID,
          targetScreenId: SCREEN_ID_2,
          label: "詳細へ",
          trigger: "click",
        },
      ],
      processFlows: [
        {
          id: FLOW_ID,
          no: 1,
          name: "処理",
          screenId: SCREEN_ID,
          actionCount: 1,
          notesCount: 0,
          updatedAt: TS,
          maturity: "draft",
        },
      ],
    },
  };
}

function mkLayout(): ScreenFlowPositions {
  return {
    $schema: "../schemas/v3/screen-flow-positions.v3.schema.json",
    positions: {
      [SCREEN_ID]: { x: 10, y: 20, width: 200, height: 100 } satisfies Position,
      [SCREEN_ID_2]: { x: 260, y: 20, width: 200, height: 100 } satisfies Position,
      [GROUP_ID]: { x: 0, y: 0, width: 500, height: 300, color: "#0d6efd" } satisfies Position,
    },
    transitions: {
      [EDGE_ID]: { sourceHandle: "right", targetHandle: "left" },
    },
    updatedAt: TS,
  };
}

function mkNonEmptyProject(): FlowProject {
  return composeFlowProject(mkPersistedProject(), mkLayout());
}

describe("flowStore データ消失ガード (2026-04-22)", () => {
  beforeEach(() => {
    setFlowStorageBackend(null);
    setScreenFlowPositionsStorageBackend({
      loadScreenFlowPositions: vi.fn().mockResolvedValue(null),
      saveScreenFlowPositions: vi.fn().mockResolvedValue(undefined),
    });
    setFlowDraftMode(false);
    localStorage.clear();
  });

  it("loadProject: backend が null を返しても空 project を backend に書き込まない", async () => {
    const saveMock = vi.fn().mockResolvedValue(undefined);
    const backend: FlowStorageBackend = {
      loadProject: vi.fn().mockResolvedValue(null),
      saveProject: saveMock,
      deleteScreenData: vi.fn().mockResolvedValue(undefined),
    };
    setFlowStorageBackend(backend);

    const result = await loadProject();

    expect(result.screens).toHaveLength(0);
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("loadProject: backend null + localStorage 空でも backend には書き込まない", async () => {
    const saveMock = vi.fn().mockResolvedValue(undefined);
    const backend: FlowStorageBackend = {
      loadProject: vi.fn().mockResolvedValue(null),
      saveProject: saveMock,
      deleteScreenData: vi.fn().mockResolvedValue(undefined),
    };
    setFlowStorageBackend(backend);

    const result = await loadProject();

    expect(result.screens).toHaveLength(0);
    expect(saveMock).not.toHaveBeenCalled();
  });

  it("loadProject: localStorage に有効データがあれば backend に v3 Harmony として移行する", async () => {
    const saveMock = vi.fn().mockResolvedValue(undefined);
    const backend: FlowStorageBackend = {
      loadProject: vi.fn().mockResolvedValue(null),
      saveProject: saveMock,
      deleteScreenData: vi.fn().mockResolvedValue(undefined),
    };
    setFlowStorageBackend(backend);
    localStorage.setItem("v3-project", JSON.stringify(mkPersistedProject()));

    const result = await loadProject();

    expect(result.screens).toHaveLength(2);
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock.mock.calls[0][0]).toMatchObject({ schemaVersion: "v3" });
  });

  it("loadProject: backend 空 + 旧 localStorage key flow-project を v3-project に rename + backend に migrate", async () => {
    // backend 接続経由の 1 度きり救済 path (#923 シリーズで本体 fallback は廃止)。
    // localStorage の旧 flow-project を v3-project に rename しつつ backend に書き戻す。
    localStorage.setItem("flow-project", JSON.stringify({
      version: 1,
      name: "legacy",
      screens: [
        {
          id: SCREEN_ID,
          no: 1,
          name: "旧画面",
          kind: "list",
          path: "/legacy",
          hasDesign: false,
          createdAt: TS,
          updatedAt: TS,
        },
      ],
      groups: [],
      edges: [],
      updatedAt: TS,
    }));

    const saveMock = vi.fn().mockResolvedValue(undefined);
    const backend: FlowStorageBackend = {
      loadProject: vi.fn().mockResolvedValue(null),
      saveProject: saveMock,
      deleteScreenData: vi.fn().mockResolvedValue(undefined),
    };
    setFlowStorageBackend(backend);

    const result = await loadProject();

    expect(result.name).toBe("legacy");
    expect(result.screens).toHaveLength(1);
    expect(localStorage.getItem("flow-project")).toBeNull();
    expect(JSON.parse(localStorage.getItem("v3-project") ?? "{}")).toMatchObject({ schemaVersion: "v3" });
    expect(saveMock).toHaveBeenCalledTimes(1);
    expect(saveMock.mock.calls[0][0]).toMatchObject({ schemaVersion: "v3" });
  });

  it("loadProject: backend 未設定なら明示エラー (#924 fallback 廃止)", async () => {
    setFlowStorageBackend(null);
    setScreenFlowPositionsStorageBackend(null);
    await expect(loadProject()).rejects.toThrow(/backend が初期化されていません/);
  });

  it("saveProject: 空 project で非空 backend を上書きしない (data-loss guard)", async () => {
    const saveMock = vi.fn().mockResolvedValue(undefined);
    const backend: FlowStorageBackend = {
      loadProject: vi.fn().mockResolvedValue(mkPersistedProject()),
      saveProject: saveMock,
      deleteScreenData: vi.fn().mockResolvedValue(undefined),
    };
    setFlowStorageBackend(backend);

    await saveProject(mkEmptyProject());

    expect(saveMock).not.toHaveBeenCalled();
  });

  it("saveProject: 空 project でも backend が空なら保存する (初回)", async () => {
    const saveMock = vi.fn().mockResolvedValue(undefined);
    const backend: FlowStorageBackend = {
      loadProject: vi.fn().mockResolvedValue(null),
      saveProject: saveMock,
      deleteScreenData: vi.fn().mockResolvedValue(undefined),
    };
    setFlowStorageBackend(backend);

    await saveProject(mkEmptyProject());

    expect(saveMock).toHaveBeenCalledTimes(1);
  });

  it("saveProject: 非空 project はガードの影響を受けない", async () => {
    const saveMock = vi.fn().mockResolvedValue(undefined);
    const backend: FlowStorageBackend = {
      loadProject: vi.fn().mockResolvedValue(mkPersistedProject()),
      saveProject: saveMock,
      deleteScreenData: vi.fn().mockResolvedValue(undefined),
    };
    setFlowStorageBackend(backend);

    await saveProject(mkNonEmptyProject());

    expect(saveMock).toHaveBeenCalledTimes(1);
  });

  it("persistProject: 同じ data-loss guard が適用される", async () => {
    const saveMock = vi.fn().mockResolvedValue(undefined);
    const backend: FlowStorageBackend = {
      loadProject: vi.fn().mockResolvedValue(mkPersistedProject()),
      saveProject: saveMock,
      deleteScreenData: vi.fn().mockResolvedValue(undefined),
    };
    setFlowStorageBackend(backend);

    await persistProject(mkEmptyProject());

    expect(saveMock).not.toHaveBeenCalled();
  });
});

describe("addScreen opts (#825)", () => {
  function makePassiveBackend(): FlowStorageBackend {
    return {
      loadProject: vi.fn().mockResolvedValue(null),
      saveProject: vi.fn().mockResolvedValue(undefined),
      deleteScreenData: vi.fn().mockResolvedValue(undefined),
    };
  }

  beforeEach(() => {
    setFlowStorageBackend(makePassiveBackend());
    setScreenFlowPositionsStorageBackend({
      loadScreenFlowPositions: vi.fn().mockResolvedValue(null),
      saveScreenFlowPositions: vi.fn().mockResolvedValue(undefined),
    });
    setFlowDraftMode(false);
    localStorage.clear();
  });

  it("opts 省略時は path='' position=自動配置で画面が追加される", async () => {
    const project = mkEmptyProject();
    const screen = await addScreen(project, "テスト画面", "list");
    expect(screen.name).toBe("テスト画面");
    expect(screen.kind).toBe("list");
    expect(screen.path).toBe("");
    expect(screen.position).toEqual({ x: 100, y: 150 });
  });

  it("opts.path / opts.position を指定するとその値が使われる", async () => {
    const project = mkEmptyProject();
    const screen = await addScreen(project, "パス付き画面", "form", {
      path: "/test",
      position: { x: 200, y: 300 },
    });
    expect(screen.path).toBe("/test");
    expect(screen.position).toEqual({ x: 200, y: 300 });
  });
});

describe("flowStore v3 compose/decompose", () => {
  it("Harmony entities と ScreenFlowPositions を FlowProject に合成し、保存 shape に戻せる", () => {
    const project = mkPersistedProject();
    const layout = mkLayout();

    const flow = composeFlowProject(project, layout);

    expect(flow.screens[0]).toMatchObject({
      id: SCREEN_ID,
      position: { x: 10, y: 20 },
      size: { width: 200, height: 100 },
      groupId: GROUP_ID,
    });
    expect(flow.edges[0]).toMatchObject({
      id: EDGE_ID,
      source: SCREEN_ID,
      target: SCREEN_ID_2,
      sourceHandle: "right",
      targetHandle: "left",
    });

    const decomposed = decomposeFlowProject(flow, layout);

    expect(decomposed.project).toMatchObject({
      $schema: "../schemas/v3/harmony.v3.schema.json",
      schemaVersion: "v3",
      entities: {
        screens: project.entities?.screens,
        screenGroups: project.entities?.screenGroups,
        screenTransitions: project.entities?.screenTransitions,
        processFlows: project.entities?.processFlows,
      },
    });
    expect(decomposed.layout.positions[SCREEN_ID]).toMatchObject({ x: 10, y: 20, width: 200, height: 100 });
    expect(decomposed.layout.transitions?.[EDGE_ID]).toEqual({ sourceHandle: "right", targetHandle: "left" });
  });
});

describe("loadProject の問い合わせの順 (#1698)", () => {
  beforeEach(() => {
    setFlowDraftMode(false);
    localStorage.clear();
  });

  it("harmony.json の応答を待たずに、画面フローの位置も同時に問い合わせる (往復を直列に重ねない)", async () => {
    let resolveProject: (v: unknown) => void = () => undefined;
    const projectPending = new Promise((r) => { resolveProject = r; });
    const loadPositions = vi.fn().mockResolvedValue(mkLayout());
    setScreenFlowPositionsStorageBackend({
      loadScreenFlowPositions: loadPositions,
      saveScreenFlowPositions: vi.fn().mockResolvedValue(undefined),
    });
    setFlowStorageBackend({
      loadProject: vi.fn(() => projectPending) as unknown as FlowStorageBackend["loadProject"],
      saveProject: vi.fn().mockResolvedValue(undefined),
      deleteScreenData: vi.fn().mockResolvedValue(undefined),
    });

    const loading = loadProject();
    await Promise.resolve();
    // harmony.json の応答がまだでも、位置の問い合わせはもう出ている
    expect(loadPositions).toHaveBeenCalledTimes(1);
    resolveProject(mkPersistedProject());
    const result = await loading;
    // 合成の結果は今までと同じ (位置も反映される)
    expect(result).toEqual(mkNonEmptyProject());
    expect(loadPositions).toHaveBeenCalledTimes(1);
  });
});
