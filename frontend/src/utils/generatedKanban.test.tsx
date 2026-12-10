/**
 * 生成のカンバン (#1636) を動かす: ai-skills/generate-code/golden-examples/kanban-react/generated の部品と設定 (harbor のボードを縮めた見本)。
 * 部品は templates/frontend/react-tailwind-next/kanban/ の写し (同じであることは backend の kanbanGen.golden.test.ts が確かめる)。
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { Kanban } from "../../../ai-skills/generate-code/golden-examples/kanban-react/generated/Kanban";
import { boardKanbanConfig } from "../../../ai-skills/generate-code/golden-examples/kanban-react/generated/board-kanban.kanban";
import { allowedLanes, buildMoveRequest, describeMoveFailure, dropTarget, groupRows } from "../../../ai-skills/generate-code/golden-examples/kanban-react/generated/kanban-model";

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

  it("条件の式で断られた 409 (TRANSITION_GUARD_FAILED) は、先に動いたとは言わず、条件に合わないと知らせる (レビューの指摘 1)", async () => {
    const reload = vi.fn();
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ code: "TRANSITION_GUARD_FAILED", message: "届け先がありません" }), { status: 409 }));
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={reload} fetcher={fetcher} />);
    fireEvent.dragStart(card("起票のカード"));
    await act(async () => { fireEvent.drop(lane("対応待ち")); });
    expect(within(lane("起票")).getByText("起票のカード")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("条件に合わない");
    expect(screen.getByRole("alert")).toHaveTextContent("届け先がありません");
    expect(screen.getByRole("alert")).not.toHaveTextContent("先に動かされました");
    expect(reload).not.toHaveBeenCalled();
  });

  it("動かせたあとに読み直しが失敗しても、元に戻さず、読み直せなかったことだけ知らせる (レビューの指摘 2)", async () => {
    const reload = vi.fn(async () => { throw new Error("network"); });
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={reload} fetcher={respond(200)} />);
    fireEvent.dragStart(card("起票のカード"));
    await act(async () => { fireEvent.drop(lane("対応待ち")); });
    expect(within(lane("対応待ち")).getByText("起票のカード")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("読み直せませんでした");
    expect(screen.getByRole("alert")).not.toHaveTextContent("動かせませんでした");
  });

  it("呼び出し中に届いた新しい行は、失敗で元に戻すときも消さない (レビューの指摘 3)", async () => {
    let answer!: (r: Response) => void;
    const fetcher = vi.fn(() => new Promise<Response>((r) => { answer = r; }));
    const { rerender } = render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={fetcher} />);
    fireEvent.dragStart(card("起票のカード"));
    await act(async () => { fireEvent.drop(lane("対応待ち")); });
    const fresh = rows().map((r) => (r.id === 3 ? { ...r, state: "Ready", version: 6 } : r)); // ほかの人が止まったカードを戻した
    rerender(<Kanban config={boardKanbanConfig} rows={fresh} reload={vi.fn()} fetcher={fetcher} />);
    expect(within(lane("対応待ち")).getByText("起票のカード")).toBeInTheDocument(); // 動かしている途中の見せ方は残る
    await act(async () => { answer(new Response("{}", { status: 500 })); });
    expect(within(lane("起票")).getByText("起票のカード")).toBeInTheDocument();
    expect(within(lane("対応待ち")).getByText("止まったカード")).toBeInTheDocument();
  });

  it("落とせない列では dragover の既定を止めない (落ちない)。落とせる列では止める (Nit 7)", () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    fireEvent.dragStart(card("起票のカード"));
    expect(fireEvent.dragOver(lane("対応中"))).toBe(true); // 既定のまま (落とせない)
    expect(fireEvent.dragOver(lane("対応待ち"))).toBe(false); // preventDefault (落とせる)
  });

  it("呼び出し中にほかのカードを落とすと、黙らずに知らせ、呼ばない (Nit 6)", async () => {
    const fetcher = vi.fn(() => new Promise<Response>(() => undefined));
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={fetcher} />);
    fireEvent.dragStart(card("起票のカード"));
    await act(async () => { fireEvent.drop(lane("対応待ち")); });
    fireEvent.dragStart(card("止まったカード"));
    await act(async () => { fireEvent.drop(lane("起票")); });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert")).toHaveTextContent("動かしている途中");
  });

  it("「動かしている途中です」の知らせは、最初の呼び出しが成功したら消える (再レビューの Nit 1)", async () => {
    let answer!: (r: Response) => void;
    const fetcher = vi.fn(() => new Promise<Response>((r) => { answer = r; }));
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={fetcher} />);
    fireEvent.dragStart(card("起票のカード"));
    await act(async () => { fireEvent.drop(lane("対応待ち")); });
    fireEvent.dragStart(card("止まったカード"));
    await act(async () => { fireEvent.drop(lane("起票")); });
    expect(screen.getByRole("alert")).toHaveTextContent("動かしている途中");
    await act(async () => { answer(new Response("{}", { status: 200 })); });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("鍵の別名 (keyAliases) にも同じ鍵の値を渡す (再レビューの Nit 2)", () => {
    const move = { from: "Draft", to: "Ready", lane: "ready", call: { method: "POST", path: "/api/cards/:cardId/transition", keyInput: "cardId", keyAliases: ["id"], toInput: "to", versionInput: "version" } };
    const req = buildMoveRequest(boardKanbanConfig, move, rows()[0]);
    expect(req.url).toBe(`/api/cards/${rows()[0].id}/transition`);
    expect(req.body).toEqual({ id: rows()[0].id, to: "Ready", version: rows()[0].version });
  });
});

describe("失敗の知らせ方 (describeMoveFailure)", () => {
  it("409 の code で、版のぶつかりと条件の不成立を分ける", () => {
    expect(describeMoveFailure(409, { code: "TRANSITION_GUARD_FAILED", message: "届け先がありません" })).toEqual({ message: "条件に合わないので動かせません: 届け先がありません", reload: false });
    expect(describeMoveFailure(409, { code: "CONCURRENT_UPDATE" }).reload).toBe(true);
    expect(describeMoveFailure(409, { code: "CARD_CONFLICT" }).message).toContain("先に動かされました");
    expect(describeMoveFailure(409, null).reload).toBe(true);
    expect(describeMoveFailure(403, { message: "人が動かせない動きです" })).toEqual({ message: "動かせませんでした (403): 人が動かせない動きです", reload: false });
  });
});
