import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { ActionPicker, type ActionPickerProps } from "./ActionPicker";
import { filterActions } from "./actionFilter";
import type { ActionDefinition, ProcessFlow } from "../../../types/v3";

const act = (id: string, name: string, trigger = "click"): ActionDefinition => ({ id, name, trigger, steps: [] } as unknown as ActionDefinition);
const flow = (actions: ActionDefinition[]): ProcessFlow => ({ meta: { id: "f", name: "注文" }, actions } as unknown as ProcessFlow);

function setup(actions: ActionDefinition[], over: Partial<ActionPickerProps> = {}) {
  const props: ActionPickerProps = {
    group: flow(actions), activeAction: actions[0] ?? null, activeActionId: actions[0]?.id ?? null, isReadonly: false,
    onSelectAction: vi.fn(), onAddActionClick: vi.fn(), onDeleteAction: vi.fn(), onRenameAction: vi.fn(), onMoveAction: vi.fn(),
    onChangeActionMaturity: vi.fn(), actionHelp: null, actionHelpTarget: null, actionHelpTargetIndex: -1,
    openActionHelp: vi.fn(), scheduleCloseActionHelp: vi.fn(), clearActionHelpCloseTimer: vi.fn(),
    ...over,
  };
  render(<ActionPicker {...props} />);
  return props;
}
const open = () => { fireEvent.click(screen.getByTestId("pf-action-menu")); return screen.getByRole("dialog", { name: "アクション" }); };

describe("ActionPicker (処理フローの見出しのアクション #1765)", () => {
  it("アクションが 0 のとき: 編集中は「アクションを追加」が直に出る (ドロップダウンを開かなくても見える)", () => {
    const p = setup([]);
    expect(screen.queryByTestId("pf-action-menu")).toBeNull();
    fireEvent.click(screen.getByTestId("pf-action-add"));
    expect(p.onAddActionClick).toHaveBeenCalledTimes(1);
  });

  it("アクションが 0 のとき: 閲覧中は「アクションがありません」", () => {
    setup([], { isReadonly: true });
    expect(screen.getByTestId("pf-action-empty")).toHaveTextContent("アクションがありません");
    expect(screen.queryByTestId("pf-action-add")).toBeNull();
  });

  it("アクションが 1 つ: ボタンに契機と名前。開くと 1 行で、上へ・下へは押せない", () => {
    setup([act("a1", "注文確定実行", "submit")]);
    expect(screen.getByTestId("pf-action-menu")).toHaveTextContent("注文確定実行");
    const dlg = open();
    expect(within(dlg).getAllByRole("listitem")).toHaveLength(1);
    expect(within(dlg).getByTestId("pf-action-up")).toBeDisabled();
    expect(within(dlg).getByTestId("pf-action-down")).toBeDisabled();
  });

  it("アクションが多いとき: 件数が出て、検索で絞り込み、選ぶと閉じる", () => {
    const list = Array.from({ length: 12 }, (_, i) => act(`a${i}`, `処理${i}`));
    list.push(act("x", "在庫を引き当てる"));
    const p = setup(list);
    expect(screen.getByTestId("pf-action-menu")).toHaveTextContent("13");
    const dlg = open();
    expect(within(dlg).getAllByRole("listitem")).toHaveLength(13);
    fireEvent.change(within(dlg).getByLabelText("アクションを検索"), { target: { value: "在庫" } });
    expect(within(dlg).getAllByRole("listitem")).toHaveLength(1);
    // 検索中は並べ替えられない (並びが分からないため)
    expect(within(dlg).getByTestId("pf-action-up")).toBeDisabled();
    fireEvent.click(within(dlg).getByText("在庫を引き当てる"));
    expect(p.onSelectAction).toHaveBeenCalledWith("x");
    expect(screen.queryByRole("dialog", { name: "アクション" })).toBeNull();
  });

  it("検索の欄で Enter を押すと、合う最初のアクションを選ぶ", () => {
    const p = setup([act("a", "検索する"), act("b", "登録する")]);
    const dlg = open();
    const input = within(dlg).getByLabelText("アクションを検索");
    fireEvent.change(input, { target: { value: "登録" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(p.onSelectAction).toHaveBeenCalledWith("b");
  });

  it("追加・名前の変更・並べ替え・削除が、一覧から届く", () => {
    const p = setup([act("a", "一つ目"), act("b", "二つ目")]);
    let dlg = open();
    const rows = within(dlg).getAllByRole("listitem");
    fireEvent.click(within(rows[1]).getByTestId("pf-action-up"));
    expect(p.onMoveAction).toHaveBeenCalledWith("b", -1);
    fireEvent.click(within(rows[0]).getByTestId("pf-action-down"));
    expect(p.onMoveAction).toHaveBeenCalledWith("a", 1);
    fireEvent.click(within(rows[1]).getByRole("button", { name: "「二つ目」を削除" }));
    expect(p.onDeleteAction).toHaveBeenCalledWith("b");
    // 名前の変更: Enter で 1 回だけ決まる (欄が消えるときの blur で、もう一度決めない)
    fireEvent.click(within(rows[0]).getByTestId("pf-action-rename"));
    const input = within(dlg).getByTestId("pf-action-rename-input");
    fireEvent.change(input, { target: { value: "新しい名前" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.blur(input);
    expect(p.onRenameAction).toHaveBeenCalledTimes(1);
    expect(p.onRenameAction).toHaveBeenCalledWith("a", "新しい名前");
    // 追加は一覧の下
    dlg = screen.getByRole("dialog", { name: "アクション" });
    fireEvent.click(within(dlg).getByTestId("pf-action-add"));
    expect(p.onAddActionClick).toHaveBeenCalledTimes(1);
  });

  it("名前の変更の欄で Esc を押すと、変えずに戻る (一覧は閉じない)", () => {
    const p = setup([act("a", "一つ目")]);
    const dlg = open();
    fireEvent.click(within(dlg).getByTestId("pf-action-rename"));
    const input = within(dlg).getByTestId("pf-action-rename-input");
    fireEvent.change(input, { target: { value: "やめる" } });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(p.onRenameAction).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "アクション" })).toBeInTheDocument();
  });

  it("閲覧中は、選べるが、追加・名前の変更・並べ替え・削除は出ない", () => {
    setup([act("a", "一つ目"), act("b", "二つ目")], { isReadonly: true });
    const dlg = open();
    expect(within(dlg).queryByTestId("pf-action-rename")).toBeNull();
    expect(within(dlg).queryByTestId("pf-action-up")).toBeNull();
    expect(within(dlg).queryByTestId("pf-action-add")).toBeNull();
    expect(within(dlg).getAllByRole("listitem")).toHaveLength(2);
  });

  it("filterActions: 名前・契機の名前・契機の値で絞り込む", () => {
    const list = [act("a", "検索", "click"), act("b", "初期表示", "load")];
    expect(filterActions(list, "").length).toBe(2);
    expect(filterActions(list, "load").map((a) => a.id)).toEqual(["b"]);
    expect(filterActions(list, "検索").map((a) => a.id)).toEqual(["a"]);
  });
});
