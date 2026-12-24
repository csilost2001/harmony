/**
 * flowStore.preserveFields.test.ts — 画面フロー・画面の一覧の保存で、組み立て直さない欄を持ち越す (HM-373)
 *
 * 画面フロー・画面の一覧の保存は harmony.json を組み立て直して丸ごと書く
 * (decomposeFlowProject → persistFlowProject → saveProject)。以前は entities.pageLayouts と
 * いちばん外の authoring が落ち、ページレイアウトの一覧から設計が消えて見えた。
 * 保存の前後で、組み立て直さない欄が変わらないことを確かめる。
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import * as fs from "fs";
import * as path from "path";
import { fileURLToPath } from "url";
import type { FlowStorageBackend } from "./flowStore";
import {
  composeFlowProject,
  decomposeFlowProject,
  saveProject,
  setFlowDraftMode,
  setFlowStorageBackend,
} from "./flowStore";
import { setScreenFlowPositionsStorageBackend } from "./screenFlowPositionsStore";
import type { Harmony, ScreenFlowPositions, Timestamp } from "../types/v3";

const here = path.dirname(fileURLToPath(import.meta.url));
const RETAIL_HARMONY = path.resolve(here, "../../../examples/retail/harmony.json");

const TS = "2026-12-25T00:00:00.000Z" as Timestamp;

const AUTHORING = {
  markers: [
    {
      id: "6f1c1d1e-2b9a-4d6e-9b0f-3c1a2d4e5f60",
      kind: "todo",
      body: "ワークスペース全体への覚え書き",
      author: "human",
      createdAt: TS,
    },
  ],
};

/** examples/retail の harmony.json に、いちばん外の authoring と meta.version を足したもの */
function loadRetail(): Harmony {
  const raw = JSON.parse(fs.readFileSync(RETAIL_HARMONY, "utf-8")) as Harmony;
  return {
    ...raw,
    meta: { ...raw.meta, version: "1.2.0" },
    authoring: AUTHORING,
  } as unknown as Harmony;
}

function emptyLayout(): ScreenFlowPositions {
  return { positions: {}, transitions: {}, updatedAt: TS } as unknown as ScreenFlowPositions;
}

/** JSON に書いたあとの形 (undefined の欄は消える) */
function asWritten<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

describe("decomposeFlowProject: 組み立て直さない欄を持ち越す (HM-373)", () => {
  it("examples/retail のページレイアウトの一覧が保存のあとも残る", () => {
    const existing = loadRetail();
    expect(existing.entities?.pageLayouts?.length).toBeGreaterThan(0);

    const flow = composeFlowProject(existing, emptyLayout());
    const { project } = asWritten(decomposeFlowProject(flow, emptyLayout(), existing));

    expect(project.entities?.pageLayouts).toEqual(existing.entities?.pageLayouts);
  });

  it("いちばん外の authoring が保存のあとも残る", () => {
    const existing = loadRetail();
    const flow = composeFlowProject(existing, emptyLayout());
    const { project } = asWritten(decomposeFlowProject(flow, emptyLayout(), existing));

    expect((project as unknown as { authoring?: unknown }).authoring).toEqual(AUTHORING);
  });

  it("meta の組み立て直さない欄 (version) が保存のあとも残る", () => {
    const existing = loadRetail();
    const flow = composeFlowProject(existing, emptyLayout());
    const { project } = asWritten(decomposeFlowProject(flow, emptyLayout(), existing));

    expect(project.meta.version).toBe("1.2.0");
  });

  it("保存の前後で、組み立て直さない欄が変わらない (いちばん外・meta・entities)", () => {
    const existing = loadRetail();
    const flow = composeFlowProject(existing, emptyLayout());
    const { project } = asWritten(decomposeFlowProject(flow, emptyLayout(), existing));

    // 画面フローが組み立て直す欄 (それ以外は前と同じでなければならない)
    const rebuiltTop = new Set(["$schema", "meta", "entities"]);
    const rebuiltMeta = new Set(["name", "updatedAt"]);
    const rebuiltEntities = new Set([
      "screens",
      "screenGroups",
      "screenTransitions",
      "tables",
      "processFlows",
      "sequences",
      "views",
    ]);

    const before = existing as unknown as Record<string, unknown>;
    const after = project as unknown as Record<string, unknown>;
    for (const key of Object.keys(before)) {
      if (rebuiltTop.has(key)) continue;
      expect(after[key], `いちばん外の ${key}`).toEqual(before[key]);
    }
    const metaBefore = existing.meta as unknown as Record<string, unknown>;
    const metaAfter = project.meta as unknown as Record<string, unknown>;
    for (const key of Object.keys(metaBefore)) {
      if (rebuiltMeta.has(key)) continue;
      expect(metaAfter[key], `meta.${key}`).toEqual(metaBefore[key]);
    }
    const entBefore = (existing.entities ?? {}) as Record<string, unknown>;
    const entAfter = (project.entities ?? {}) as Record<string, unknown>;
    for (const key of Object.keys(entBefore)) {
      if (rebuiltEntities.has(key)) continue;
      expect(entAfter[key], `entities.${key}`).toEqual(entBefore[key]);
    }
  });

  it("画面フローで変えた欄は、持ち越しより画面フローの値が勝つ", () => {
    const existing = loadRetail();
    const flow = composeFlowProject(existing, emptyLayout());
    flow.name = "名前を変えた";
    flow.screens = flow.screens.slice(1);
    const { project } = asWritten(decomposeFlowProject(flow, emptyLayout(), existing));

    expect(project.meta.name).toBe("名前を変えた");
    expect(project.entities?.screens?.length).toBe((existing.entities?.screens?.length ?? 0) - 1);
    // ページレイアウトの一覧は変わらない
    expect(project.entities?.pageLayouts).toEqual(existing.entities?.pageLayouts);
  });
});

describe("saveProject: 画面フローの保存でページレイアウトの一覧と authoring が残る (HM-373)", () => {
  let saved: Harmony | null = null;
  let stored: Harmony;

  beforeEach(() => {
    saved = null;
    stored = loadRetail();
    setFlowDraftMode(false);
    setScreenFlowPositionsStorageBackend({
      loadScreenFlowPositions: vi.fn().mockResolvedValue(emptyLayout()),
      saveScreenFlowPositions: vi.fn().mockResolvedValue(undefined),
    });
    setFlowStorageBackend(({
      loadProject: vi.fn().mockImplementation(() => Promise.resolve(stored)),
      saveProject: vi.fn().mockImplementation((p: unknown) => {
        saved = asWritten(p as Harmony);
        stored = saved;
        return Promise.resolve();
      }),
      deleteScreenData: vi.fn().mockResolvedValue(undefined),
    } as unknown) as FlowStorageBackend);
  });

  it("保存したファイルに entities.pageLayouts と authoring が残る", async () => {
    const before = loadRetail();
    await saveProject(composeFlowProject(stored, emptyLayout()));

    expect(saved).not.toBeNull();
    expect(saved!.entities?.pageLayouts).toEqual(before.entities?.pageLayouts);
    expect((saved as unknown as { authoring?: unknown }).authoring).toEqual(AUTHORING);
  });
});
