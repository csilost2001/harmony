/**
 * 生成のカンバン (#1636) を動かす: ai-skills/generate-code/golden-examples/kanban-react/generated の部品と設定 (harbor のボードを縮めた見本)。
 * 部品は templates/frontend/react-tailwind-next/kanban/ の写し (同じであることは backend の kanbanGen.golden.test.ts が確かめる)。
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Kanban } from "../../../ai-skills/generate-code/golden-examples/kanban-react/generated/Kanban";
import { boardKanbanConfig } from "../../../ai-skills/generate-code/golden-examples/kanban-react/generated/board-kanban.kanban";
import { allowedLanes, buildMoveRequest, dropTarget, groupRows } from "../../../ai-skills/generate-code/golden-examples/kanban-react/generated/kanban-model";

const rows = () => [
  { id: 1, number: 11, title: "起票のカード", state: "Draft", priority: 1, version: 3 },
  { id: 2, number: 12, title: "判断待ちのカード", state: "Waiting", priority: 2, version: 1 },
  { id: 3, number: 13, title: "止まったカード", state: "Stopped", priority: 3, version: 5 },
  { id: 4, number: 14, title: "対応中のカード", state: "Working", priority: 1, version: 2 },
  { id: 7, number: 17, title: "確認待ちのカード", state: "Confirming", priority: 2, version: 9 },
  { id: 9, number: 19, title: "取り下げたカード", state: "Withdrawn", priority: 1, version: 1 },
];

const lane = (label: string) => screen.getByRole("list", { name: label });
const card = (title: string) => screen.getByText(title).closest("article") as HTMLElement;
const respond = (status: number) => vi.fn(async () => new Response(status === 200 ? "{}" : JSON.stringify({ code: "CARD_CONFLICT" }), { status }));

describe("生成のカンバンの設定と判定 (kanban-model)", () => {
  it("列に状態をまとめ、列に無い状態は出さない", () => {
    const g = groupRows(boardKanbanConfig, rows());
    expect(g.get("needsHuman")!.map((r) => r.id)).toEqual([2, 3]);
    expect([...g.values()].flat().some((r) => r.id === 9)).toBe(false);
  });

  it("落とせる列は、人が起こせる遷移の先だけ", () => {
    const stopped = rows()[2];
    expect(allowedLanes(boardKanbanConfig, stopped).map((l) => l.id)).toEqual(["draft", "ready"]);
    expect(dropTarget(boardKanbanConfig, stopped, "working")).toBeNull();
    expect(allowedLanes(boardKanbanConfig, rows()[3])).toEqual([]); // 対応中は人が動かせない
  });

  it("呼び出しは、パスの :名前 を埋め、残りの入力を本文に入れる", () => {
    const m = dropTarget(boardKanbanConfig, rows()[0], "ready")!;
    expect(buildMoveRequest(boardKanbanConfig, m, rows()[0])).toEqual({ method: "POST", url: "/api/cards/1/transition", body: { to: "Ready", version: 3 } });
    const done = dropTarget(boardKanbanConfig, rows()[4], "done")!;
    expect(buildMoveRequest(boardKanbanConfig, done, rows()[4])).toEqual({ method: "POST", url: "/api/cards/7/complete", body: { version: 9 } });
  });
});

describe("生成のカンバンの部品 (Kanban.tsx)", () => {
  it("列の見出しと件数を出し、携帯の幅では列を縦に並べる", () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    expect(within(lane("人の手が要る")).getAllByRole("article")).toHaveLength(2);
    expect(within(lane("人の手が要る")).getByText("止まった")).toBeInTheDocument(); // まとめた列では、カードに状態の呼び名を出す
    expect(screen.queryByText("取り下げたカード")).toBeNull();
    const board = screen.getByRole("region", { name: "ボード (カンバン)" });
    expect(board.querySelector("[data-kanban-lanes]")!.className).toMatch(/flex-col/);
    expect(board.querySelector("[data-kanban-lanes]")!.className).toMatch(/md:flex-row/);
  });

  it("行ける列に落とすと、すぐ動かして遷移の口を呼び、読み直す", async () => {
    const fetcher = respond(200);
    const reload = vi.fn();
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={reload} fetcher={fetcher} />);
    fireEvent.dragStart(card("起票のカード"));
    fireEvent.dragOver(lane("対応待ち"));
    await act(async () => { fireEvent.drop(lane("対応待ち")); });
    expect(within(lane("対応待ち")).getByText("起票のカード")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledWith("/api/cards/1/transition", expect.objectContaining({ method: "POST", body: JSON.stringify({ to: "Ready", version: 3 }) }));
    expect(reload).toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("409 なら元の列に戻し、先に動いたと知らせて読み直す", async () => {
    const reload = vi.fn();
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={reload} fetcher={respond(409)} />);
    fireEvent.dragStart(card("止まったカード"));
    await act(async () => { fireEvent.drop(lane("対応待ち")); });
    expect(within(lane("人の手が要る")).getByText("止まったカード")).toBeInTheDocument();
    expect(within(lane("対応待ち")).queryByText("止まったカード")).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("先に動かされました");
    expect(reload).toHaveBeenCalled();
  });

  it("ほかの失敗でも元に戻して知らせる (読み直さない)", async () => {
    const reload = vi.fn();
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={reload} fetcher={respond(403)} />);
    fireEvent.dragStart(card("起票のカード"));
    await act(async () => { fireEvent.drop(lane("対応待ち")); });
    expect(within(lane("起票")).getByText("起票のカード")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("403");
    expect(reload).not.toHaveBeenCalled();
  });

  it("行けない列に落としても呼ばない", async () => {
    const fetcher = respond(200);
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={fetcher} />);
    fireEvent.dragStart(card("起票のカード"));
    await act(async () => { fireEvent.drop(lane("対応中")); });
    expect(fetcher).not.toHaveBeenCalled();
    expect(within(lane("起票")).getByText("起票のカード")).toBeInTheDocument();
  });

  it("触れる端末・キーボード用に、カードの「移す先」で行ける列だけを選べる", async () => {
    const fetcher = respond(200);
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={fetcher} />);
    const select = within(card("確認待ちのカード")).getByRole("combobox", { name: "移す先" });
    expect([...(select as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(["移す先…", "対応待ち", "完了"]);
    expect(within(card("対応中のカード")).queryByRole("combobox")).toBeNull();
    await act(async () => { fireEvent.change(select, { target: { value: "done" } }); });
    expect(fetcher).toHaveBeenCalledWith("/api/cards/7/complete", expect.objectContaining({ body: JSON.stringify({ version: 9 }) }));
  });
});
