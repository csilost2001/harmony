import { describe, it, expect, beforeEach, vi } from "vitest";
import type { FlowProject } from "../types/flow";
import type { PhysicalName, Table, TableEntry, TableId, Timestamp } from "../types/v3";
import type { FlowStorageBackend } from "./flowStore";
import { setFlowDraftMode, setFlowStorageBackend } from "./flowStore";
import { setScreenFlowPositionsStorageBackend } from "./screenFlowPositionsStore";
import type { TableStorageBackend } from "./tableStore";
import { commitTables, deleteTable, onTableChange, saveTable, setTableStorageBackend } from "./tableStore";

const TS = "2026-04-29T00:00:00.000Z" as Timestamp;

function tableEntry(id: string, no: number): TableEntry {
  return {
    id: id as TableId,
    no,
    name: `table ${id}`,
    physicalName: `table_${id}` as unknown as PhysicalName,
    columnCount: 0,
    updatedAt: TS,
  };
}

function projectWithTables(tables: TableEntry[]): FlowProject {
  return {
    version: 1,
    name: "test",
    screens: [],
    groups: [],
    edges: [],
    tables,
    updatedAt: TS,
  };
}

describe("tableStore delete/commit batching", () => {
  beforeEach(() => {
    setTableStorageBackend(null);
    setFlowStorageBackend(null);
    setFlowDraftMode(false);
    localStorage.clear();
  });

  it("deleteTable does not save harmony.json", async () => {
    const saveProject = vi.fn().mockResolvedValue(undefined);
    const flowBackend: FlowStorageBackend = {
      loadProject: vi.fn().mockResolvedValue(projectWithTables([tableEntry("a", 1)])),
      saveProject,
      deleteScreenData: vi.fn().mockResolvedValue(undefined),
    };
    const tableBackend: TableStorageBackend = {
      loadTable: vi.fn().mockResolvedValue(null),
      saveTable: vi.fn().mockResolvedValue(undefined),
      deleteTable: vi.fn().mockResolvedValue(undefined),
    };
    setFlowStorageBackend(flowBackend);
    setTableStorageBackend(tableBackend);

    await deleteTable("a");

    expect(tableBackend.deleteTable).toHaveBeenCalledWith("a");
    expect(saveProject).not.toHaveBeenCalled();
  });

  it("commitTables saves harmony.json once regardless of deletedIds count", async () => {
    const project = projectWithTables([tableEntry("a", 1), tableEntry("b", 2), tableEntry("c", 3)]);
    const loadProject = vi.fn().mockResolvedValue(project);
    const saveProject = vi.fn().mockResolvedValue(undefined);
    const deleteTable = vi.fn().mockResolvedValue(undefined);

    await commitTables({
      itemsInOrder: [tableEntry("c", 1), tableEntry("a", 2)],
      deletedIds: ["b", "missing"],
    }, { loadProject, saveProject, deleteTable });

    expect(saveProject).toHaveBeenCalledTimes(1);
    expect(saveProject).toHaveBeenCalledWith(project);
    expect(project.tables?.map((t) => t.id)).toEqual(["c", "a"]);
    expect(project.tables?.map((t) => t.no)).toEqual([1, 2]);
    expect(deleteTable).toHaveBeenCalledTimes(2);
    expect(deleteTable).toHaveBeenNthCalledWith(1, "b");
    expect(deleteTable).toHaveBeenNthCalledWith(2, "missing");
  });
});

describe("tableStore onTableChange subscription (#1001)", () => {
  beforeEach(() => {
    setTableStorageBackend(null);
    setFlowStorageBackend(null);
    setScreenFlowPositionsStorageBackend(null);
    setFlowDraftMode(false);
    localStorage.clear();
  });

  function setupBackends() {
    // saveTable は syncTableMeta → flowStore.loadProject → screenFlowPositionsStore.loadScreenFlowPositions
    // までチェーンするので、3 backend すべて mock する必要がある
    const flowBackend: FlowStorageBackend = {
      loadProject: vi.fn().mockResolvedValue(projectWithTables([])),
      saveProject: vi.fn().mockResolvedValue(undefined),
      deleteScreenData: vi.fn().mockResolvedValue(undefined),
    };
    const tableBackend: TableStorageBackend = {
      loadTable: vi.fn().mockResolvedValue(null),
      saveTable: vi.fn().mockResolvedValue(undefined),
      deleteTable: vi.fn().mockResolvedValue(undefined),
    };
    const screenFlowPositionsBackend = {
      loadScreenFlowPositions: vi.fn().mockResolvedValue(null),
      saveScreenFlowPositions: vi.fn().mockResolvedValue(undefined),
    };
    setFlowStorageBackend(flowBackend);
    setTableStorageBackend(tableBackend);
    setScreenFlowPositionsStorageBackend(screenFlowPositionsBackend);
    return { flowBackend, tableBackend, screenFlowPositionsBackend };
  }

  // RFC #1284: id は kebab-case EntityId、uuid は UUID v4 (不変識別子)
  const TABLE_ID_1 = "table-one";   // kebab-case EntityId
  const TABLE_ID_2 = "table-two";   // kebab-case EntityId
  const UUID_1 = "11111111-aaaa-4bbb-8ccc-111111111111";
  const UUID_2 = "22222222-aaaa-4bbb-8ccc-222222222222";

  function makeTable(id: string, label: string): Table {
    return {
      $schema: "../../schemas/v3/table.v3.schema.json",
      id: id as TableId,
      uuid: (id === TABLE_ID_1 ? UUID_1 : UUID_2) as Table["uuid"],
      name: `table ${label}`,
      physicalName: `table_${label}` as Table["physicalName"],
      columns: [],
      createdAt: TS,
      updatedAt: TS,
    };
  }

  it("saveTable は listener を { tableId } で呼び出す", async () => {
    setupBackends();
    const listener = vi.fn();
    const unsub = onTableChange(listener);

    await saveTable(makeTable(TABLE_ID_1, "t1"));

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({ tableId: TABLE_ID_1 });

    unsub();
  });

  it("deleteTable は listener を { tableId, deleted: true } で呼び出す", async () => {
    setupBackends();
    const listener = vi.fn();
    const unsub = onTableChange(listener);

    await deleteTable(TABLE_ID_1);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith({ tableId: TABLE_ID_1, deleted: true });

    unsub();
  });

  it("unsubscribe 後は listener が呼ばれない", async () => {
    setupBackends();
    const listener = vi.fn();
    const unsub = onTableChange(listener);

    unsub();
    await saveTable(makeTable(TABLE_ID_2, "t2"));

    expect(listener).not.toHaveBeenCalled();
  });

  it("listener が throw しても他 listener は実行される", async () => {
    setupBackends();
    const consoleErrSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const failing = vi.fn().mockImplementation(() => { throw new Error("oops"); });
    const ok = vi.fn();
    const unsubA = onTableChange(failing);
    const unsubB = onTableChange(ok);

    await saveTable(makeTable(TABLE_ID_1, "t1"));

    expect(failing).toHaveBeenCalledTimes(1);
    expect(ok).toHaveBeenCalledTimes(1);
    expect(consoleErrSpy).toHaveBeenCalled();

    unsubA();
    unsubB();
    consoleErrSpy.mockRestore();
  });
});

describe("addColumn — id は、すでにあるカラムと重ならない", () => {
  const mk = (ids: string[]) => ({ columns: ids.map((id) => ({ id, physicalName: id, name: id, dataType: "VARCHAR" })) } as unknown as import("../types/v3").Table);

  it("元のカラムの id を渡して複製しても (複製で起きる)、新しい id になる", async () => {
    const { addColumn } = await import("./tableStore");
    const t = mk(["col-01"]);
    const a = addColumn(t, { id: "col-01" as never, physicalName: "id_copy" as never });
    const b = addColumn(t, { id: "col-01" as never, physicalName: "id_copy2" as never });
    expect(new Set(t.columns.map((c) => c.id)).size).toBe(3);
    expect([a.id, b.id]).not.toContain("col-01");
  });

  it("途中のカラムを消したあとでも、重ならない / 空いている id を渡せばそのまま使う", async () => {
    const { addColumn } = await import("./tableStore");
    const t = mk(["col-01", "col-03"]);
    expect(addColumn(t).id).toBe("col-04");
    expect(addColumn(t, { id: "col-99" as never }).id).toBe("col-99");
    expect(new Set(t.columns.map((c) => c.id)).size).toBe(4);
  });
});

describe("列を消すと、排他制約からその列の要素を外す (#1846)", () => {
  it("要素が残れば制約を残し、無くなれば制約ごと消す", async () => {
    const { removeColumn } = await import("./tableStore");
    const t = {
      id: "contracts", physicalName: "contracts", name: "契約",
      columns: [{ id: "a", no: 1, physicalName: "a", name: "a", dataType: "BIGINT" }, { id: "b", no: 2, physicalName: "b", name: "b", dataType: "BIGINT" }],
      constraints: [
        { id: "ex1", kind: "exclusion", elements: [{ columnId: "a", operator: "=" }, { expression: "tsrange(x, y)", operator: "&&" }] },
        { id: "ex2", kind: "exclusion", elements: [{ columnId: "a", operator: "=" }] },
      ],
    } as unknown as Table;
    removeColumn(t, "a");
    expect(t.constraints).toEqual([{ id: "ex1", kind: "exclusion", elements: [{ expression: "tsrange(x, y)", operator: "&&" }] }]);
  });
});
