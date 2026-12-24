/**
 * 右の詳細の 4 つのタブ (#1768 仕様 2.2・2.3)。部品の試験。
 *
 * - 1 つの項目のイベントが、名前を付けていない種類も含めて「動き」に全部並ぶ (E2E-3 の部品の分)
 * - ボタンの「押したとき」: イベントが無ければ「押したら移る画面」、あれば「終わったら」
 * - 打ちかけの選択肢は、部品の選び替えで欄が外れても消えない
 * - チェックの「直す」で、直す欄のタブに移る
 */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { useState } from "react";
import type { LayoutIssue, LayoutNode } from "@harmony/shared";
import type { ScreenItem } from "../../types/v3/screen-item";
import { LayoutInspector, type LayoutInspectorProps } from "./LayoutInspector";

vi.mock("../../mcp/mcpBridge", () => ({ mcpBridge: { onBroadcast: () => () => undefined, request: async () => null } }));

const items: ScreenItem[] = [
  { id: "storeFilter", label: "店舗", type: "string", direction: "in", events: [
    { id: "change", label: "在庫照会", handlerFlowId: "lookup" },
    { id: "blur", handlerFlowId: "check" },
    { id: "click-create", label: "新規作成", handlerFlowId: "lookup" },
  ] } as unknown as ScreenItem,
  { id: "save", label: "登録する", type: "string" } as ScreenItem,
];
const nodes: LayoutNode[] = [
  { id: "storeFilter", type: "field", itemRef: "storeFilter" },
  { id: "save", type: "button", itemRef: "save", props: { screenRef: "list" } },
  { id: "back", type: "button", props: { label: "戻る", screenRef: "list" } },
];

function Harness({ initial, issues = [], onItem }: { initial: string; issues?: LayoutIssue[]; onItem?: (id: string, fn: (i: ScreenItem) => ScreenItem) => void }) {
  const [sel, setSel] = useState<string>(initial);
  const [its, setIts] = useState(items);
  const props: LayoutInspectorProps = {
    editable: true, node: nodes.find((n) => n.id === sel) ?? null, nodes, items: its, issues, screens: [{ id: "list", name: "一覧" }],
    onNodeChange: () => undefined,
    onItemChange: (id, fn) => { onItem?.(id, fn); setIts((xs) => xs.map((x) => (x.id === id ? fn(x) : x))); },
    onRenameNode: () => undefined, onMove: () => undefined, onDuplicate: () => undefined, onDelete: () => undefined, onAddChild: () => undefined,
    onSelect: (id) => setSel(id ?? ""), onCommit: () => undefined, screenId: "inventory-list",
  };
  return (
    <MemoryRouter>
      <button type="button" onClick={() => setSel("save")}>選び替え</button>
      <LayoutInspector {...props} />
    </MemoryRouter>
  );
}

describe("右の詳細の 4 つのタブ", () => {
  it("入力の項目の「動き」に、イベントが原本の順に全部並ぶ。名前の無い種類も消えずに札つき", () => {
    render(<Harness initial="storeFilter" />);
    fireEvent.click(screen.getByTestId("detail-tab-behavior"));
    const heads = [0, 1, 2].map((k) => screen.getByTestId(`detail-event-head-${k}`).textContent ?? "");
    expect(heads[0]).toContain("在庫照会 (値が変わったとき)");
    expect(heads[1]).toContain("離れたとき");
    expect(heads[2]).toContain("新規作成 (click-create)");
    expect(heads[2]).toContain("名前を付けていない種類");
    // 行を開くと欄 (種類・呼ぶ処理フロー・渡す値・終わったら・終わったあとにすること)
    fireEvent.click(screen.getByTestId("detail-event-head-1"));
    expect(screen.getByTestId("detail-event-1").querySelector('[data-detail-field="handlerFlowId"]')).not.toBeNull();
    expect(screen.getByTestId("detail-effects-1").textContent).toContain("終わったあとにすること (0)");
  });

  it("「ほかの名前…」で、この項目にすでにある種類は足さず、理由を出す。無い名前なら足す行が出る", () => {
    render(<Harness initial="storeFilter" />);
    fireEvent.click(screen.getByTestId("detail-tab-behavior"));
    fireEvent.change(screen.getByTestId("detail-add-event-kind"), { target: { value: "__other" } });
    const other = screen.getByTestId("detail-add-event-other");
    fireEvent.change(other, { target: { value: "click-create" } });
    expect(screen.getByTestId("detail-add-event-other-error").textContent).toContain("click-create");
    fireEvent.keyDown(other, { key: "Enter" });
    expect(screen.queryByTestId("detail-event-new")).toBeNull();
    fireEvent.change(other, { target: { value: "click-delete" } });
    expect(screen.queryByTestId("detail-add-event-other-error")).toBeNull();
    fireEvent.keyDown(other, { key: "Enter" });
    expect(screen.getByTestId("detail-event-new").textContent).toContain("click-delete");
  });

  it("ボタン: イベントが無ければ「押したら移る画面」と「処理を呼ぶ…」。項目の無いボタンも同じ", () => {
    render(<Harness initial="save" />);
    fireEvent.click(screen.getByTestId("detail-tab-behavior"));
    expect(screen.getByTestId("detail-press").textContent).toContain("押したら移る画面");
    expect(screen.getByTestId("detail-call-flow")).toBeTruthy();
  });

  it("打ちかけの選択肢は、部品を選び替えて欄が外れても、確定して残る", () => {
    const seen: Array<ScreenItem["options"]> = [];
    render(<Harness initial="storeFilter" onItem={(_id, fn) => { seen.push(fn(items[0]).options); }} />);
    fireEvent.click(screen.getByTestId("detail-tab-data"));
    fireEvent.change(screen.getByTestId("detail-options"), { target: { value: "S-001:東京本店\nS-002:大阪" } });
    fireEvent.click(screen.getByText("選び替え"));
    expect(seen.at(-1)).toEqual([{ value: "S-001", label: "東京本店" }, { value: "S-002", label: "大阪" }]);
  });

  it("チェック: この部品の指摘の数がタブの札に出て、「直す」で直す欄のタブへ移る", () => {
    const issues: LayoutIssue[] = [{ severity: "warning", code: "missing-screen", message: "ボタン「登録する」の行き先の画面がありません (props.screenRef)", nodeId: "save" }];
    render(<Harness initial="save" issues={issues} />);
    expect(screen.getByTestId("detail-check-count").textContent).toBe("1");
    fireEvent.click(screen.getByTestId("detail-tab-check"));
    fireEvent.click(screen.getByTestId("detail-check-fix"));
    expect(screen.getByTestId("detail-tab-behavior").getAttribute("aria-selected")).toBe("true");
    // 直す欄のタブの上にも、その指摘を出す
    expect(document.querySelector(".sld-inline-issue")?.textContent).toContain("行き先の画面がありません");
  });

  it("見出しには値が無いので「データ」は押せず、理由を title に出す", () => {
    const heading: LayoutNode = { id: "h", type: "heading", props: { text: "在庫一覧" } };
    render(<MemoryRouter><LayoutInspector editable node={heading} nodes={[heading]} items={[]} issues={[]} screens={[]} onNodeChange={() => undefined} onItemChange={() => undefined}
      onRenameNode={() => undefined} onMove={() => undefined} onDuplicate={() => undefined} onDelete={() => undefined} onAddChild={() => undefined} onSelect={() => undefined} onCommit={() => undefined} /></MemoryRouter>);
    const data = screen.getByTestId("detail-tab-data") as HTMLButtonElement;
    expect(data.disabled).toBe(true);
    expect(data.title).toBe("見出しには値がありません");
  });
});
