/**
 * カラムタブ: 別の更新が待っているあいだに「カラム追加」を押しても、押して足したカラムの詳細が開く (#1627)
 *
 * 画面の `update(fn)` は React の state の更新関数で、ほかの更新が待っていると描画のときまで遅れて呼ばれる。
 * 以前は、足したカラムの ID を更新関数の中で決めて外で読んでいた (空のまま → 詳細が開かない)。その次の直しでは、
 * 描画した時点のカラムから ID を先に決めていたので、待っていた更新が同じ ID を使うと、addColumn が重なりを避けて
 * 別の ID を振り、待っていた更新のカラム (別のカラム) が開いていた。
 */
import { describe, it, expect, vi } from "vitest";
import { act, render, screen, within } from "@testing-library/react";
import { useCallback, useEffect, useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { ColumnsTab } from "./TableEditor";
import { addColumn } from "../../store/tableStore";
import type { Column, Table, TableId, Uuid, DisplayName, PhysicalName, Timestamp } from "../../types/v3";

vi.mock("../../mcp/mcpBridge", () => ({
  mcpBridge: {
    request: vi.fn(async () => null),
    onEvent: vi.fn(() => () => undefined),
    onStatusChange: vi.fn(() => () => undefined),
    getStatus: vi.fn(() => "disconnected"),
  },
}));

function makeTable(): Table {
  return {
    id: "orders" as TableId,
    uuid: "11111111-1111-4111-8111-111111111111" as Uuid,
    name: "注文" as DisplayName,
    physicalName: "orders" as PhysicalName,
    columns: [
      { id: "col-01", no: 1, physicalName: "id", name: "ID", dataType: "BIGINT", primaryKey: true },
      { id: "col-02", no: 2, physicalName: "customer_name", name: "顧客名", dataType: "VARCHAR" },
    ] as unknown as Column[],
    createdAt: "2026-12-01T00:00:00.000Z" as Timestamp,
    updatedAt: "2026-12-01T00:00:00.000Z" as Timestamp,
  };
}

/** 画面の useResourceEditor の update と同じ形 (state の更新関数の中で、複製を書き換える) */
type Update = (fn: (t: Table) => void) => void;
function Harness({ onReady }: { onReady: (update: Update) => void }) {
  const [table, setTable] = useState<Table>(makeTable);
  const update = useCallback((fn: (t: Table) => void) => {
    setTable((prev) => { const next = structuredClone(prev); fn(next); return next; });
  }, []);
  useEffect(() => { onReady(update); }, [onReady, update]);
  return <ColumnsTab table={table} update={update} />;
}

describe("ColumnsTab の「カラム追加」(#1627)", () => {
  it("別の更新が待っているあいだに押しても、押して足したカラムの詳細が開く", async () => {
    let updateFromOutside: Update = () => undefined;
    render(<MemoryRouter><Harness onReady={(u) => { updateFromOutside = u; }} /></MemoryRouter>);
    const addButton = screen.getAllByRole("button", { name: /カラム追加/ }).find((b) => b.closest(".columns-add-bar"))!;

    // 待っている更新 (別の操作で足したカラム) と、「カラム追加」を、同じ描画の前に重ねる
    await act(async () => {
      updateFromOutside((t) => { addColumn(t, { physicalName: "pending_col" as PhysicalName, name: "待っていた更新" as DisplayName }); });
      addButton.click();
    });

    const detail = await screen.findByTestId("column-detail");
    const physical = within(detail).getAllByRole("textbox")[0] as HTMLInputElement;
    expect(physical.value).toBe("new_column"); // 待っていた更新のカラム (pending_col) ではない
  });
});
