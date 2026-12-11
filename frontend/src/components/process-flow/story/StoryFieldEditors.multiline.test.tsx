// 長い文を行の配列でも書ける (#1686): 流れ表示の SQL の窓で、配列は改行でつないで見せ、保存するときは書かれた形を保つ。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ActionDefinition } from "../../../types/v3";
import { collectAllProcessFlowLocalIds } from "../../../utils/localIdGenerator";
import { ProcessFlowStory } from "./ProcessFlowStory";

const flowCtx = { tableName: () => undefined, screenName: () => undefined };
const make = (sql: unknown): ActionDefinition => ({
  id: "a1", name: "試験", trigger: "submit", inputs: [{ name: "customerId", label: "取引先ID", type: "integer" }],
  responses: [{ id: "200-ok", status: 200, description: "完了" }],
  steps: [{ id: "step-02", kind: "dbAccess", description: "取得", tableId: "t1", operation: "SELECT", sql, outputBinding: { name: "customer" } }],
}) as unknown as ActionDefinition;

function Harness({ sql }: { sql: unknown }) {
  const [action, setAction] = useState(make(sql));
  return (
    <>
      <ProcessFlowStory action={action} reviewKey="t:ml" ctx={flowCtx} selectedStepIds={new Set()} onSelectStep={vi.fn()} onOpenStep={vi.fn()} editable
        onMutate={(fn) => setAction((cur) => { const next = structuredClone(cur); fn(next); return next; })}
        flowIds={() => collectAllProcessFlowLocalIds({ actions: [action] })}
        tables={[{ id: "t1", name: "取引先", physicalName: "customers" }]} />
      <pre data-testid="dump">{JSON.stringify(action)}</pre>
    </>
  );
}
const sqlOf = (): unknown => (JSON.parse(screen.getByTestId("dump").textContent ?? "{}").steps[0] as { sql?: unknown }).sql;

describe("流れ: SQL の窓と行の配列 (#1686)", () => {
  beforeEach(() => { localStorage.clear(); Element.prototype.scrollIntoView = vi.fn(); });
  afterEach(() => cleanup());

  it("配列の sql は、改行でつないで窓に出し、直して決めると配列のまま保存する", () => {
    render(<Harness sql={["SELECT id, name", "  FROM customers", " WHERE id = @inputs.customerId"]} />);
    fireEvent.click(screen.getByTestId("pfs-edit-sql"));
    const pop = screen.getByTestId("pfs-popover");
    const ta = within(pop).getByTestId("pfs-sql") as HTMLTextAreaElement;
    expect(ta.value).toBe("SELECT id, name\n  FROM customers\n WHERE id = @inputs.customerId");
    fireEvent.change(ta, { target: { value: "SELECT id\n  FROM customers\n WHERE id = @inputs.customerId" } });
    fireEvent.click(within(pop).getByTestId("pfs-sql-apply"));
    expect(sqlOf()).toEqual(["SELECT id", "  FROM customers", " WHERE id = @inputs.customerId"]);
  });

  it("文字列の sql は、文字列のまま保存する", () => {
    render(<Harness sql="SELECT id FROM customers WHERE id = @inputs.customerId" />);
    fireEvent.click(screen.getByTestId("pfs-edit-sql"));
    const pop = screen.getByTestId("pfs-popover");
    fireEvent.change(within(pop).getByTestId("pfs-sql"), { target: { value: "SELECT id\nFROM customers" } });
    fireEvent.click(within(pop).getByTestId("pfs-sql-apply"));
    expect(sqlOf()).toBe("SELECT id\nFROM customers");
  });
});
