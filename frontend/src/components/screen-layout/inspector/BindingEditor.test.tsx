/**
 * 値の出所と保存先の選び直し (#1768): 同じ種類の中でテーブル・列・ビューを選び直しても、書式の手がかり・出所のメモ・知らない欄は消えない。
 * 右の詳細 (BindingEditor) と、表で見るの詳細の行 (OutputFields) の両方を見る。部品の試験
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import type { ScreenItem, Table, View } from "../../../types/v3";
import { BindingEditor } from "./BindingEditor";
import { OutputFields } from "../../screen-items/internal/sections/OutputFields";

afterEach(() => cleanup());

const tables = [
  { id: "t1", name: "顧客", columns: [{ id: "c1", name: "氏名", physicalName: "name", dataType: "VARCHAR", length: 50 }] },
  { id: "t2", name: "注文", columns: [{ id: "c2", name: "顧客名", physicalName: "customer_name", dataType: "VARCHAR", length: 80 }] },
] as unknown as Table[];
const views = [
  { id: "v1", name: "顧客ビュー", outputColumns: [{ physicalName: "name", name: "氏名" }] },
  { id: "v2", name: "注文ビュー", outputColumns: [{ physicalName: "customer_name", name: "顧客名" }] },
] as unknown as View[];
const extra = { formatHint: "全角", sourceNote: "基幹の顧客台帳から", xNote: "知らない欄" };
const itemWith = (binding: Record<string, unknown>, direction = "in"): ScreenItem => ({ id: "name", label: "氏名", type: "string", direction, maxLength: 50, binding: { ...binding, ...extra } } as unknown as ScreenItem);

function RightDetail({ initial, onSeen }: { initial: ScreenItem; onSeen: (i: ScreenItem) => void }) {
  const [item, setItem] = useState(initial);
  return <BindingEditor item={item} editable tables={tables} views={views} processFlows={[]} onCommit={() => undefined}
    onItemChange={(fn) => setItem((cur) => { const next = fn(cur); onSeen(next); return next; })} />;
}

describe("同じ種類の中の選び直しで、結びのほかの欄を残す", () => {
  it("右の詳細: テーブル → 列を選び直しても、書式の手がかり・出所のメモ・知らない欄 (ref の中も) が残る", () => {
    let last: ScreenItem | undefined;
    render(<RightDetail initial={itemWith({ kind: "tableColumn", ref: { tableId: "t1", columnId: "c1", xRef: "残す" } })} onSeen={(i) => { last = i; }} />);
    fireEvent.change(screen.getByTestId("detail-binding-table"), { target: { value: "t2" } });
    fireEvent.change(screen.getByTestId("detail-binding-column"), { target: { value: "c2" } });
    expect(last!.binding).toEqual({ kind: "tableColumn", ref: { tableId: "t2", columnId: "c2", xRef: "残す" }, ...extra });
  });
  it("右の詳細: ビュー → ビューの列を選び直しても残る。種類を替えるときは確かめる (やめると変えない)", () => {
    let last: ScreenItem | undefined;
    render(<RightDetail initial={itemWith({ kind: "viewColumn", ref: { viewId: "v1", columnPhysicalName: "name" } })} onSeen={(i) => { last = i; }} />);
    fireEvent.change(screen.getByLabelText("ビュー"), { target: { value: "v2" } });
    fireEvent.change(screen.getByLabelText("ビューの列"), { target: { value: "customer_name" } });
    expect(last!.binding).toEqual({ kind: "viewColumn", ref: { viewId: "v2", columnPhysicalName: "customer_name" }, ...extra });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.change(screen.getByTestId("detail-binding-kind"), { target: { value: "tableColumn" } });
    expect(confirm).toHaveBeenCalledOnce();
    expect(last!.binding?.kind).toBe("viewColumn");
    confirm.mockRestore();
  });
  it("表で見るの詳細の行 (表示の項目): テーブル → 列を選び直しても残る", () => {
    const item = itemWith({ kind: "tableColumn", ref: { tableId: "t1", columnId: "c1", xRef: "残す" } }, "out");
    const onUpdate = vi.fn();
    const { container } = render(<OutputFields item={item} idx={0} onUpdate={onUpdate} onCommit={vi.fn()} tables={tables} views={views} />);
    const selects = container.querySelectorAll("select");
    fireEvent.change(selects[1], { target: { value: "t2" } });
    expect(onUpdate).toHaveBeenLastCalledWith(0, { binding: { kind: "tableColumn", ref: { tableId: "t2", columnId: "", xRef: "残す" }, ...extra } });
    fireEvent.change(selects[2], { target: { value: "c1" } });
    expect(onUpdate).toHaveBeenLastCalledWith(0, { binding: { kind: "tableColumn", ref: { tableId: "t1", columnId: "c1", xRef: "残す" }, ...extra } });
  });
});
