/**
 * テーブル編集の、カラムの変更の帯の文 (#1762)。
 * 列を消したときは「消しています」、型・桁・制約を変えたときは「変えています」、両方なら両方を書く。
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ColumnImpactNotice } from "./ColumnImpactNotice";
import type { Column } from "../../types/v3";

vi.mock("../../mcp/mcpBridge", () => ({
  mcpBridge: {
    request: vi.fn(async () => null),
    onEvent: vi.fn(() => () => undefined),
    onStatusChange: vi.fn(() => () => undefined),
    getStatus: vi.fn(() => "disconnected"),
  },
}));

const col = (id: string, name: string, extra: Partial<Record<string, unknown>> = {}): Column =>
  ({ id, no: 1, physicalName: id, name, dataType: "VARCHAR", length: 20, ...extra }) as unknown as Column;

const baseline: Column[] = [col("c1", "顧客名"), col("c2", "住所"), col("c3", "電話番号")];

function headText(columns: Column[]): string {
  render(<MemoryRouter><ColumnImpactNotice tableId="customers" baseline={baseline} columns={columns} /></MemoryRouter>);
  return screen.getByTestId("column-impact-notice").querySelector(".col-impact-head span")!.textContent ?? "";
}

describe("ColumnImpactNotice の帯の文 (#1762)", () => {
  it("列を消しただけなら「消しています」と書き、「変えています」とは書かない", () => {
    const text = headText([baseline[0], baseline[2]]);
    expect(text).toContain("1 個のカラムを消しています (住所)");
    expect(text).not.toContain("変え");
  });

  it("型などを変えただけなら「変えています」と書き、「消し」とは書かない", () => {
    const text = headText([col("c1", "顧客名", { length: 40 }), baseline[1], baseline[2]]);
    expect(text).toContain("1 個のカラムの型・桁・制約を変えています (顧客名)");
    expect(text).not.toContain("消し");
  });

  it("消した列と変えた列があれば、両方を書く", () => {
    const text = headText([col("c1", "顧客名", { notNull: true }), col("c3", "電話番号", { dataType: "CHAR" })]);
    expect(text).toContain("1 個のカラムを消し (住所)、2 個のカラムの型・桁・制約を変えています (顧客名、電話番号)");
  });

  it("変更が無ければ帯を出さない", () => {
    render(<MemoryRouter><ColumnImpactNotice tableId="customers" baseline={baseline} columns={baseline} /></MemoryRouter>);
    expect(screen.queryByTestId("column-impact-notice")).toBeNull();
  });
});
