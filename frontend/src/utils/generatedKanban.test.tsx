/**
 * 生成のカンバン (#1636) を動かす: ai-skills/generate-code/golden-examples/kanban-react/generated の部品と設定 (harbor のボードを縮めた見本)。
 * 部品は templates/frontend/react-tailwind-next/kanban/ の写し (同じであることは backend の kanbanGen.golden.test.ts が確かめる)。
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import axe from "axe-core";
import { buildScreenHref } from "@harmony/shared";
import { Kanban, type KanbanCardContext } from "../../../ai-skills/generate-code/golden-examples/kanban-react/generated/Kanban";
import { boardKanbanConfig } from "../../../ai-skills/generate-code/golden-examples/kanban-react/generated/board-kanban.kanban";
import { allowedLanes, buildCardHref, buildMoveRequest, describeMoveFailure, dropTarget, groupRows, isReadOnly, type KanbanConfig } from "../../../ai-skills/generate-code/golden-examples/kanban-react/generated/kanban-model";

const rows = () => [
  { id: 1, number: 11, title: "起票のカード", state: "Draft", priority: 1, version: 3 },
  { id: 2, number: 12, title: "判断待ちのカード", state: "Waiting", priority: 2, version: 1 },
  { id: 3, number: 13, title: "止まったカード", state: "Stopped", priority: 3, version: 5 },
  { id: 4, number: 14, title: "対応中のカード", state: "Working", priority: 1, version: 2 },
  { id: 7, number: 17, title: "確認待ちのカード", state: "Confirming", priority: 2, version: 9 },
  { id: 9, number: 19, title: "取り下げたカード", state: "Withdrawn", priority: 1, version: 1 },
];
/** 「担当」(claimedBy) に文字が入っていれば読むだけのカード。空の文字なら動かせる */
const withClaim = (id: number, claimedBy: unknown) => rows().map((r) => (r.id === id ? { ...r, claimedBy } : r));

/** 任意の設定を 1 つ外した設定 (exactOptionalPropertyTypes のため、undefined を入れずに消す) */
const without = (c: KanbanConfig, k: "cardLink" | "readOnlyWhen"): KanbanConfig => { const o = { ...c }; delete o[k]; return o; };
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

describe("カードのリンク (cardLink。#1684)", () => {
  const link = (path: string, args: Array<{ name: string; column: string }>): KanbanConfig => ({ ...boardKanbanConfig, cardLink: { screenId: "card-detail", path, args } });

  it("見本の設定は、カードの画面 /cards/:cardId へ、列 id の値で埋める", () => {
    expect(boardKanbanConfig.cardLink).toEqual({ screenId: "card-detail", path: "/cards/:cardId", args: [{ name: "cardId", column: "id" }] });
    expect(buildCardHref(boardKanbanConfig, rows()[0])).toBe("/cards/1");
  });

  it("道の引数は encodeURIComponent で埋め、道に無い名前は問い合わせにする (値も encode)", () => {
    const cfg = link("/cards/:cardId", [{ name: "cardId", column: "title" }, { name: "from", column: "priority" }, { name: "q", column: "number" }]);
    expect(buildCardHref(cfg, { title: "a b/c?#あ", priority: "x&y=z", number: 3 })).toBe("/cards/a%20b%2Fc%3F%23%E3%81%82?from=x%26y%3Dz&q=3");
  });

  it("省ける :名前? は、値が空なら前の / ごと消す。省けない引数の値が空なら、リンクにしない (null)", () => {
    const cfg = link("/cards/:cardId/:tab?", [{ name: "cardId", column: "id" }, { name: "tab", column: "tab" }]);
    expect(buildCardHref(cfg, { id: 5, tab: "" })).toBe("/cards/5");
    expect(buildCardHref(cfg, { id: 5, tab: "log" })).toBe("/cards/5/log");
    expect(buildCardHref(cfg, { id: null, tab: "log" })).toBeNull();
    expect(buildCardHref(cfg, { id: "", tab: "log" })).toBeNull();
    expect(buildCardHref(without(boardKanbanConfig, "cardLink"), { id: 5 })).toBeNull(); // cardLink が無ければ、リンクではない
  });

  it("カード全体がその画面へのリンクで、列の文字がリンクの中に入る。「移す先」はリンクの外", () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    const a = within(card("確認待ちのカード")).getByRole("link");
    expect(a).toHaveAttribute("href", "/cards/7");
    expect(a).toHaveTextContent("確認待ちのカード");
    expect(a.getAttribute("draggable")).toBe("false"); // 引くのはカード (article)。リンクの既定のドラッグにしない
    expect(a.contains(within(card("確認待ちのカード")).getByRole("combobox", { name: "移す先" }))).toBe(false);
  });

  it("cardLink が無い設定では、リンクを作らない (今までどおり)", () => {
    render(<Kanban config={without(boardKanbanConfig, "cardLink")} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("読むだけのカード (readOnlyWhen。#1684)", () => {
  it("列の値が真 (JavaScript の truthy) なら読むだけ。空の文字・0・false・null・undefined は動かせる", () => {
    const rule = boardKanbanConfig.readOnlyWhen;
    expect(rule).toEqual({ column: "claimedBy" });
    for (const v of ["taro", 1, true, "0", "false"]) expect(isReadOnly(boardKanbanConfig, { claimedBy: v }), String(v)).toBe(true);
    for (const v of ["", 0, false, null, undefined]) expect(isReadOnly(boardKanbanConfig, { claimedBy: v }), String(v)).toBe(false);
    expect(isReadOnly(boardKanbanConfig, {})).toBe(false); // 列そのものが無い行
  });

  it("values があれば、そのどれかと等しいときだけ読むだけ (文字・数・真偽)", () => {
    const cfg: KanbanConfig = { ...boardKanbanConfig, readOnlyWhen: { column: "state", values: ["Draft", 7, true] } };
    expect(isReadOnly(cfg, { state: "Draft" })).toBe(true);
    expect(isReadOnly(cfg, { state: 7 })).toBe(true);
    expect(isReadOnly(cfg, { state: true })).toBe(true);
    expect(isReadOnly(cfg, { state: "Ready" })).toBe(false);
    expect(isReadOnly(cfg, { state: "" })).toBe(false); // values があるときは、真かどうかでは見ない
    expect(isReadOnly(without(cfg, "readOnlyWhen"), { state: "Draft" })).toBe(false);
  });

  it("読むだけのカードは、引けず・落とせず・「移す先」が無く、錠の印と読み上げの説明が付く", async () => {
    const fetcher = respond(200);
    render(<Kanban config={boardKanbanConfig} rows={withClaim(1, "taro")} reload={vi.fn()} fetcher={fetcher} />);
    const c = card("起票のカード");
    expect(c.getAttribute("draggable")).toBe("false");
    expect(within(c).queryByRole("combobox")).toBeNull();
    expect(within(c).getByRole("img", { name: /読むだけ/ })).toBeInTheDocument();
    expect(c).toHaveAttribute("data-read-only", "true");
    expect(dropTarget(boardKanbanConfig, { ...rows()[0], claimedBy: "taro" }, "ready")).toBeNull();
    expect(allowedLanes(boardKanbanConfig, { ...rows()[0], claimedBy: "taro" })).toEqual([]);
    // 引き始めて落としても、呼ばない
    fireEvent.dragStart(c);
    await act(async () => { fireEvent.drop(lane("対応待ち")); });
    expect(fetcher).not.toHaveBeenCalled();
    expect(within(lane("起票")).getByText("起票のカード")).toBeInTheDocument();
  });

  it("担当が空の文字のカードは、今までどおり引けて「移す先」がある (錠の印は無い)", () => {
    render(<Kanban config={boardKanbanConfig} rows={withClaim(1, "")} reload={vi.fn()} fetcher={respond(200)} />);
    const c = card("起票のカード");
    expect(c.getAttribute("draggable")).toBe("true");
    expect(within(c).getByRole("combobox", { name: "移す先" })).toBeInTheDocument();
    expect(within(c).queryByRole("img")).toBeNull();
    expect(c).not.toHaveAttribute("data-read-only");
  });

  it("読むだけのカードも、リンクは付く", () => {
    render(<Kanban config={boardKanbanConfig} rows={withClaim(1, "taro")} reload={vi.fn()} fetcher={respond(200)} />);
    expect(within(card("起票のカード")).getByRole("link")).toHaveAttribute("href", "/cards/1");
  });
});

describe("携帯の幅の並べ方 (narrowLayout) と押すものの大きさ (#1684)", () => {
  const lanesOf = () => screen.getByRole("region", { name: "ボード (カンバン)" }).querySelector("[data-kanban-lanes]") as HTMLElement;

  it("既定は stack: 携帯で列を縦に積み、md 以上で横", () => {
    expect(boardKanbanConfig.narrowLayout).toBe("stack");
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    expect(lanesOf().className).toMatch(/\bflex-col\b/);
    expect(lanesOf().className).not.toMatch(/snap-x/);
    expect(lanesOf()).toHaveAttribute("data-narrow-layout", "stack");
  });

  it("scroll: 携帯でも列を横に並べ、スナップ付きで横に送れる", () => {
    render(<Kanban config={{ ...boardKanbanConfig, narrowLayout: "scroll" }} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    const cls = lanesOf().className;
    expect(cls).toMatch(/\bflex-row\b/);
    expect(cls).toMatch(/\boverflow-x-auto\b/);
    expect(cls).toMatch(/\bsnap-x\b/);
    expect(cls).toMatch(/\bsnap-mandatory\b/);
    expect(cls).toMatch(/\bmd:snap-none\b/); // md 以上は横に並ぶだけなので、スナップは外す
    expect(cls).not.toMatch(/\bflex-col\b/);
    expect(lanesOf()).toHaveAttribute("data-narrow-layout", "scroll");
    const laneEl = lane("対応待ち").closest("[data-lane]") as HTMLElement; // 列を包む section (見出しと一覧を持つ)
    expect(laneEl.className).toMatch(/\bsnap-start\b/);
    expect(laneEl.className).toMatch(/\bshrink-0\b/);
    expect(laneEl.className).not.toMatch(/\bw-full\b/);
  });

  it("押すもの (移す先のボタン・カードのリンク) は、どちらの並べ方でも 44px (min-h-11) 以上", () => {
    for (const narrowLayout of ["stack", "scroll"] as const) {
      const { unmount } = render(<Kanban config={{ ...boardKanbanConfig, narrowLayout }} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
      const c = card("確認待ちのカード");
      expect(within(c).getByRole("combobox", { name: "移す先" }).className, narrowLayout).toMatch(/\bmin-h-11\b/);
      expect(c.className, narrowLayout).toMatch(/\bmin-h-11\b/); // カード全体がリンクの押す面
      unmount();
    }
  });
});

describe("カードのリンクの href は shared の buildScreenHref と同じ解釈 (#1684 レビュー)", () => {
  const cases: Array<{ name: string; path: string; args: Array<{ name: string; column: string }>; row: Record<string, unknown> }> = [
    { name: "道の末尾", path: "/cards/:cardId", args: [{ name: "cardId", column: "id" }], row: { id: "a b/c?#あ" } },
    { name: "道の区切りの途中 (item-:cardId)", path: "/cards/item-:cardId", args: [{ name: "cardId", column: "id" }], row: { id: 12 } },
    { name: "2 つの引数", path: "/:a/:b/edit", args: [{ name: "a", column: "x" }, { name: "b", column: "y" }], row: { x: "p q", y: 7 } },
    { name: "省ける引数 (値あり)", path: "/cards/:cardId/:tab?", args: [{ name: "cardId", column: "id" }, { name: "tab", column: "tab" }], row: { id: 5, tab: "log" } },
    { name: "省ける引数 (値なし)", path: "/cards/:cardId/:tab?", args: [{ name: "cardId", column: "id" }, { name: "tab", column: "tab" }], row: { id: 5 } },
    { name: "問い合わせ", path: "/cards/:cardId", args: [{ name: "cardId", column: "id" }, { name: "from", column: "t" }, { name: "q", column: "n" }], row: { id: 1, t: "x&y=z", n: 3 } },
    { name: "道に引数が無く、問い合わせだけ", path: "/board", args: [{ name: "q", column: "n" }], row: { n: "あ" } },
    { name: "真偽・数", path: "/cards/:cardId", args: [{ name: "cardId", column: "id" }, { name: "done", column: "d" }], row: { id: 0, d: false } },
  ];
  for (const c of cases) {
    it(c.name, () => {
      const values = Object.fromEntries(c.args.map((a) => [a.name, c.row[a.column]]));
      const config = { cardLink: { screenId: "x", path: c.path, args: c.args } };
      expect(buildCardHref(config, c.row)).toBe(buildScreenHref(c.path, values));
    });
  }

  it("物・Date・配列の値は、リンクにしない (null。buildScreenHref は例外にするが、部品は描画を止めない。文字・数・真偽だけ)", () => {
    const config = { cardLink: { screenId: "x", path: "/cards/:cardId", args: [{ name: "cardId", column: "id" }, { name: "q", column: "q" }] } };
    for (const bad of [{ a: 1 }, new Date(0), [1, 2]]) {
      expect(buildCardHref(config, { id: bad, q: "x" })).toBeNull();
      expect(buildCardHref(config, { id: 1, q: bad })).toBeNull();
    }
  });
});

describe("部品の構造と読み上げ (#1684 レビュー)", () => {
  it("リンクは next/link の Link (basePath と、ページを読み直さない遷移のため)", () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    expect(within(card("確認待ちのカード")).getByRole("link")).toHaveAttribute("data-next-link", "true");
  });

  it("列は section (見出しで名付け) で包み、role=list の直下は listitem だけ (aria-required-children)。ドラッグの受け口は包む側", async () => {
    const fetcher = respond(200);
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={fetcher} />);
    const list = lane("対応待ち");
    for (const child of Array.from(list.children)) expect(child.getAttribute("role")).toBe("listitem");
    const section = list.closest("section[data-lane]") as HTMLElement;
    expect(section).not.toBeNull();
    const heading = within(section).getByRole("heading", { level: 3 });
    expect(section.getAttribute("aria-labelledby")).toBe(heading.id);
    expect(list.contains(heading)).toBe(false);
    // 受け口は section。list に落としても (イベントが包む側へ上がって) 動く
    fireEvent.dragStart(card("起票のカード"));
    expect(fireEvent.dragOver(section)).toBe(false);
    await act(async () => { fireEvent.drop(list); });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("読むだけのカード: 錠の印は z-10 (リンクの面の上)、リンクに「読むだけ」を添える", () => {
    render(<Kanban config={boardKanbanConfig} rows={withClaim(1, "taro")} reload={vi.fn()} fetcher={respond(200)} />);
    const c = card("起票のカード");
    expect(within(c).getByRole("img", { name: /読むだけ/ }).getAttribute("class")).toMatch(/\bz-10\b/);
    expect(within(c).getByRole("link", { name: /読むだけ/ })).toBeInTheDocument();
    expect(within(c).getByRole("link").querySelector(".sr-only")).not.toBeNull();
  });
});


// ─── #1691: 見た目を生成先で差し替えられる形 (CSS 変数・描く関数・印) と、携帯の幅のタブ ───

describe("見た目は CSS 変数 (既定の値つきの Tailwind の任意値) で差し替えられる (#1691)", () => {
  const src = readFileSync(resolve(__dirname, "../../../ai-skills/generate-code/templates/frontend/react-tailwind-next/kanban/Kanban.tsx"), "utf8");

  it("雛形に、色を直に書いたクラス (text-gray-700・bg-amber-50・ring-blue-500 など) が無い", () => {
    const direct = src.match(/\b(?:[a-z]+:)*(?:text|bg|border|ring|outline|from|to|via|fill|stroke|shadow|divide|placeholder|accent|caret|decoration)-(?:white|black|(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3})\b/g);
    expect(direct).toBeNull();
    expect(src).not.toMatch(/\bshadow-(?:sm|md|lg|xl)\b/); // 影も変数
    expect(src).not.toMatch(/\brounded(?:-(?:sm|md|lg|xl|2xl|full))?\b(?!-\[)/); // 角丸も変数
  });

  it("列の面・カードの面・線・文字・影・角丸・知らせを --kanban-* の変数で描き、既定の値は今の見た目", () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(409)} />);
    const section = lane("対応待ち").closest("section[data-lane]") as HTMLElement;
    expect(section.className).toContain("bg-[color:var(--kanban-lane-bg,#f3f4f6)]");
    expect(section.className).toContain("rounded-[var(--kanban-lane-radius,0.5rem)]");
    const c = card("起票のカード");
    expect(c.className).toContain("bg-[color:var(--kanban-card-bg,#ffffff)]");
    expect(c.className).toContain("border-[color:var(--kanban-border,#e5e7eb)]");
    expect(c.className).toContain("rounded-[var(--kanban-radius,0.25rem)]");
    expect(c.className).toContain("shadow-[var(--kanban-card-shadow,0_1px_2px_0_rgb(0_0_0/0.05))]");
    const heading = within(section).getByRole("heading", { level: 3 });
    expect(heading.className).toContain("text-[color:var(--kanban-text,#374151)]");
  });

  it("知らせ (role=alert) も変数で描く", async () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(409)} />);
    fireEvent.dragStart(card("止まったカード"));
    await act(async () => { fireEvent.drop(lane("対応待ち")); });
    const alert = screen.getByRole("alert");
    expect(alert.className).toContain("bg-[color:var(--kanban-alert-bg,#fffbeb)]");
    expect(alert.className).toContain("text-[color:var(--kanban-alert-text,#78350f)]");
  });
});

describe("描く関数と印を props で渡せる (renderCard・renderColumnHeader・badges。#1691)", () => {
  it("renderCard はカードの中身だけを描く。引く・「移す先」・読むだけ・リンクは雛形の側に残る", async () => {
    const renderCard = vi.fn((row: Record<string, unknown>, ctx: KanbanCardContext) => (
      <span data-custom-card>{`${String(row.title)} / ${ctx.stateLabel} / ${ctx.lane.label}${ctx.readOnly ? " / 読むだけ" : ""}`}</span>
    ));
    const fetcher = respond(200);
    render(<Kanban config={boardKanbanConfig} rows={withClaim(2, "taro")} reload={vi.fn()} fetcher={fetcher} renderCard={renderCard} />);
    const c = screen.getByText("起票のカード / 起票 / 起票").closest("article") as HTMLElement;
    expect(c).toHaveAttribute("draggable", "true");
    expect(within(c).getByRole("link")).toHaveAttribute("href", "/cards/1"); // リンクは中身を包む
    expect(within(c).getByRole("combobox", { name: "移す先" })).toBeInTheDocument();
    const ro = screen.getByText("判断待ちのカード / 判断待ち / 人の手が要る / 読むだけ").closest("article") as HTMLElement;
    expect(ro).toHaveAttribute("draggable", "false");
    expect(within(ro).getByRole("img", { name: /読むだけ/ })).toBeInTheDocument();
    expect(within(ro).queryByRole("combobox")).toBeNull();
    // 既定の描き方 (列ごとの行) は出さない
    expect(screen.queryByText("起票のカード")).toBeNull();
    const ctx = renderCard.mock.calls.find(([r]) => r.id === 1)![1];
    expect(ctx).toMatchObject({ state: "Draft", stateLabel: "起票", readOnly: false, moving: false, href: "/cards/1", columns: boardKanbanConfig.cardColumns });
    expect(ctx.targets.map((t) => t.id)).toEqual(["ready"]);
    // 引いて落とすのも雛形のまま
    fireEvent.dragStart(c);
    await act(async () => { fireEvent.drop(lane("対応待ち")); });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("renderColumnHeader は列の見出しの中身を描く。見出し (h3) と列の名付けは雛形の側", () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)}
      renderColumnHeader={(l, ctx) => <><b>{l.label}</b><i>{`${ctx.count} 枚`}</i></>} />);
    const section = lane("人の手が要る").closest("section[data-lane]") as HTMLElement;
    const heading = within(section).getByRole("heading", { level: 3 });
    expect(heading).toHaveTextContent("人の手が要る2 枚");
    expect(section.getAttribute("aria-labelledby")).toBe(heading.id);
  });

  it("badges はカードに印を出す。tone は状態の色の変数 (--kanban-tone-<tone>-*)。無ければ neutral", () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)}
      badges={(row) => (row.priority === 1 ? [{ label: "急ぎ", tone: "danger" }, { label: "P1" }] : [])} />);
    const c = card("起票のカード");
    const urgent = within(c).getByText("急ぎ");
    expect(urgent.className).toContain("bg-[color:var(--kanban-tone-danger-bg,#fee2e2)]");
    expect(urgent.className).toContain("text-[color:var(--kanban-tone-danger-text,#991b1b)]");
    expect(within(c).getByText("P1").className).toContain("bg-[color:var(--kanban-tone-neutral-bg,#e5e7eb)]");
    expect(within(card("判断待ちのカード")).queryByText("急ぎ")).toBeNull();
    expect(within(c).getByText("起票のカード")).toBeInTheDocument(); // 既定の描き方のまま、印を足す
  });

  it("渡さなければ今の描き方 (列ごとの行・まとめた列の状態の呼び名・件数)", () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    const section = lane("人の手が要る").closest("section[data-lane]") as HTMLElement;
    expect(within(section).getByRole("heading", { level: 3 })).toHaveTextContent("人の手が要る2");
    expect(within(card("止まったカード")).getByText("止まった")).toBeInTheDocument();
  });
});

describe("携帯の幅で列を 1 つずつ切り替える (narrowLayout: tabs。#1691)", () => {
  const tabsConfig: KanbanConfig = { ...boardKanbanConfig, narrowLayout: "tabs" };
  const sectionOf = (label: string) => lane(label).closest("section[data-lane]") as HTMLElement;

  it("列の名前のタブ (件数つき) を role=tablist で並べ、md 以上では隠す。選んだ列だけを携帯の幅で出す", () => {
    render(<Kanban config={tabsConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    const tablist = screen.getByRole("tablist", { name: "列" });
    expect(tablist.className).toMatch(/(^|\s)md:hidden(\s|$)/);
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(boardKanbanConfig.lanes.map((l) => `${l.label}${groupRows(boardKanbanConfig, rows()).get(l.id)!.length} 件`));
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(tabs[0]).toHaveAttribute("tabindex", "0");
    expect(tabs[1]).toHaveAttribute("aria-selected", "false");
    expect(tabs[1]).toHaveAttribute("tabindex", "-1");
    expect(tabs[0].getAttribute("aria-controls")).toBe(sectionOf("起票").id);
    for (const t of tabs) expect(t.className).toMatch(/\bmin-h-11\b/); // 押すものは 44px 以上
    for (const t of tabs) expect(t.className).toMatch(/\bmin-w-11\b/);
    // 選んだ列だけ。ほかの列は携帯の幅で隠し、md 以上では出す
    expect(sectionOf("起票").className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(sectionOf("対応待ち").className).toMatch(/(^|\s)hidden(\s|$)/);
    expect(sectionOf("対応待ち").className).toMatch(/(^|\s)md:flex(\s|$)/);
    const board = screen.getByRole("region", { name: "ボード (カンバン)" }).querySelector("[data-kanban-lanes]") as HTMLElement;
    expect(board).toHaveAttribute("data-narrow-layout", "tabs");
    expect(board.className).toMatch(/md:flex-row/); // md 以上は stack と同じ横並び
  });

  it("押す・矢印キー (左右・Home・End) でタブを移り、選んだ列を出す。フォーカスも移る", () => {
    render(<Kanban config={tabsConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    const tab = (name: RegExp) => screen.getByRole("tab", { name });
    fireEvent.click(tab(/^人の手が要る/));
    expect(tab(/^人の手が要る/)).toHaveAttribute("aria-selected", "true");
    expect(sectionOf("人の手が要る").className).not.toMatch(/(^|\s)hidden(\s|$)/);
    expect(sectionOf("起票").className).toMatch(/(^|\s)hidden(\s|$)/);
    fireEvent.keyDown(tab(/^人の手が要る/), { key: "ArrowRight" });
    const next = screen.getAllByRole("tab")[4]; // 人の手が要る (4 つ目) の次
    expect(next).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(next);
    expect(sectionOf("レビュー").className).not.toMatch(/(^|\s)hidden(\s|$)/);
    fireEvent.keyDown(next, { key: "ArrowLeft" });
    expect(screen.getAllByRole("tab")[3]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(screen.getAllByRole("tab")[3], { key: "End" });
    const all = screen.getAllByRole("tab");
    expect(all[all.length - 1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(all[all.length - 1], { key: "ArrowRight" }); // 端から先頭へ回る
    expect(all[0]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(all[0], { key: "ArrowLeft" });
    expect(all[all.length - 1]).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(all[all.length - 1], { key: "Home" });
    expect(all[0]).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(all[0]);
  });

  it("stack と scroll にはタブを出さない", () => {
    for (const narrowLayout of ["stack", "scroll"] as const) {
      const { unmount } = render(<Kanban config={{ ...boardKanbanConfig, narrowLayout }} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
      expect(screen.queryByRole("tablist"), narrowLayout).toBeNull();
      unmount();
    }
  });
});

describe("axe (読み上げとキーボードの決まり。色のコントラストは jsdom で測れないので外す。#1691)", () => {
  const check = async (el: HTMLElement) => {
    const r = await axe.run(el, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    return r.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
  };
  for (const narrowLayout of ["stack", "scroll", "tabs"] as const) {
    it(`${narrowLayout}: 違反が無い (読むだけ・リンク・印・描く関数つき)`, async () => {
      const { container } = render(<Kanban config={{ ...boardKanbanConfig, narrowLayout }} rows={withClaim(2, "taro")} reload={vi.fn()} fetcher={respond(200)}
        badges={(row) => (row.priority === 1 ? [{ label: "急ぎ", tone: "warning" }] : [])}
        renderColumnHeader={(l, ctx) => <>{l.label}<span className="sr-only">{`${ctx.count} 件`}</span></>} />);
      expect(await check(container)).toEqual([]);
    });
  }
});

// ─── PR #1694 のレビュー ───

describe("雛形の部品は 'use client' で始まる (App Router のサーバーの部品から import できる。レビュー Must-fix 1)", () => {
  for (const f of ["templates/frontend/react-tailwind-next/kanban/Kanban.tsx", "golden-examples/kanban-react/generated/Kanban.tsx"]) {
    it(f, () => {
      expect(readFileSync(resolve(__dirname, "../../../ai-skills/generate-code", f), "utf8").startsWith("'use client';\n")).toBe(true);
    });
  }
});

describe("tabs の列は tabpanel・移したあとのフォーカスと知らせ・タブへ落とす (レビュー Should-fix 1・2、Nit 1・4)", () => {
  const tabsConfig: KanbanConfig = { ...boardKanbanConfig, narrowLayout: "tabs" };

  it("tabs のときだけ、列の section は role=tabpanel (タブと同じ数・タブの aria-controls が指す)。stack / scroll では付けない", () => {
    const { unmount } = render(<Kanban config={tabsConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    const tabs = screen.getAllByRole("tab");
    const panels = Array.from(document.querySelectorAll('[role="tabpanel"]'));
    expect(panels).toHaveLength(tabs.length);
    for (const t of tabs) expect(document.getElementById(t.getAttribute("aria-controls")!)!.getAttribute("role")).toBe("tabpanel");
    unmount();
    for (const narrowLayout of ["stack", "scroll"] as const) {
      const r = render(<Kanban config={{ ...boardKanbanConfig, narrowLayout }} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
      expect(document.querySelectorAll('[role="tabpanel"]'), narrowLayout).toHaveLength(0);
      r.unmount();
    }
  });

  it("tabs で「移す先」を選んで動かせたら、選んでいるタブにフォーカスを戻し、「『〜』へ移しました」を role=status で知らせる", async () => {
    render(<Kanban config={tabsConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("");
    const select = within(card("起票のカード")).getByRole("combobox", { name: "移す先" });
    select.focus();
    await act(async () => { fireEvent.change(select, { target: { value: "ready" } }); });
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: /^起票/ }));
    expect(status).toHaveTextContent("「対応待ち」へ移しました");
  });

  it("stack で「移す先」を選んで動かせたら、移した先の列の見出しにフォーカスを移し、知らせる", async () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    const select = within(card("起票のカード")).getByRole("combobox", { name: "移す先" });
    select.focus();
    await act(async () => { fireEvent.change(select, { target: { value: "ready" } }); });
    const heading = within(lane("対応待ち").closest("section[data-lane]") as HTMLElement).getByRole("heading", { level: 3 });
    expect(document.activeElement).toBe(heading);
    expect(screen.getByRole("status")).toHaveTextContent("「対応待ち」へ移しました");
  });

  it("失敗したら、移しましたとは知らせない (知らせは role=alert)", async () => {
    render(<Kanban config={tabsConfig} rows={rows()} reload={vi.fn()} fetcher={respond(409)} />);
    const select = within(card("止まったカード")).getByRole("combobox", { name: "移す先" });
    await act(async () => { fireEvent.change(select, { target: { value: "ready" } }); });
    expect(screen.getByRole("status")).toHaveTextContent("");
    expect(screen.getByRole("alert")).toBeInTheDocument();
  });

  it("タブへ落とすと、その列へ移す (落とせる列のタブだけが受ける)", async () => {
    const fetcher = respond(200);
    render(<Kanban config={tabsConfig} rows={rows()} reload={vi.fn()} fetcher={fetcher} />);
    fireEvent.dragStart(card("起票のカード"));
    expect(fireEvent.dragOver(screen.getByRole("tab", { name: /^対応中/ }))).toBe(true); // 行けない列は受けない (preventDefault しない)
    const ready = screen.getByRole("tab", { name: /^対応待ち/ });
    expect(fireEvent.dragOver(ready)).toBe(false);
    await act(async () => { fireEvent.drop(ready); });
    expect(fetcher).toHaveBeenCalledWith("/api/cards/1/transition", expect.objectContaining({ method: "POST" }));
  });

  it("列が 0 個なら、空のタブの並びを出さない", () => {
    render(<Kanban config={{ ...tabsConfig, lanes: [] }} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    expect(screen.queryByRole("tablist")).toBeNull();
  });
});

describe("描く関数と印・変数の約束を守る試験 (レビュー Should-fix 3・4)", () => {
  it("renderCard と badges を同時に渡しても、印が出る", () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)}
      renderCard={(row) => <span>{`中身 ${String(row.id)}`}</span>}
      badges={(row) => (row.id === 1 ? [{ label: "急ぎ", tone: "danger" }] : [])} />);
    const c = screen.getByText("中身 1").closest("article") as HTMLElement;
    expect(within(c).getByText("急ぎ")).toBeInTheDocument();
  });

  it("動かしている途中は ctx.moving が true", async () => {
    let finish: (r: Response) => void = () => undefined;
    const fetcher = vi.fn(() => new Promise<Response>((res) => { finish = res; }));
    const seen: Array<[unknown, boolean]> = [];
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={fetcher}
      renderCard={(row, ctx) => { seen.push([row.id, ctx.moving]); return <span>{`中身 ${String(row.id)}${ctx.moving ? " 動かし中" : ""}`}</span>; }} />);
    const select = within(screen.getByText("中身 1").closest("article") as HTMLElement).getByRole("combobox", { name: "移す先" });
    await act(async () => { fireEvent.change(select, { target: { value: "ready" } }); });
    expect(screen.getByText("中身 1 動かし中")).toBeInTheDocument();
    expect(seen.some(([id, m]) => id === 1 && m)).toBe(true);
    await act(async () => { finish(new Response("{}", { status: 200 })); });
    expect(screen.queryByText("中身 1 動かし中")).toBeNull();
  });

  it("カードの文字は --kanban-card-text、「移す先」の面と文字は --kanban-control-bg / --kanban-control-text", () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    const c = card("起票のカード");
    expect(c.className).toContain("text-[color:var(--kanban-card-text,inherit)]");
    const select = within(c).getByRole("combobox", { name: "移す先" });
    expect(select.className).toContain("bg-[color:var(--kanban-control-bg,#ffffff)]");
    expect(select.className).toContain("text-[color:var(--kanban-control-text,inherit)]");
  });
});

describe("既定の色のコントラスト (雛形の既定の値から計算し、KANBAN.md の表とも突き合わせる。レビュー Nit 2・3)", () => {
  const src = readFileSync(resolve(__dirname, "../../../ai-skills/generate-code/templates/frontend/react-tailwind-next/kanban/Kanban.tsx"), "utf8");
  const md = readFileSync(resolve(__dirname, "../../../ai-skills/generate-code/templates/frontend/react-tailwind-next/KANBAN.md"), "utf8");
  const defaults = new Map<string, string>();
  for (const m of src.matchAll(/var\((--kanban-[a-z-]+),(#[0-9a-f]{6})\)/g)) {
    expect(defaults.get(m[1]) ?? m[2], `${m[1]} の既定の値が場所で違う`).toBe(m[2]);
    defaults.set(m[1], m[2]);
  }
  const lum = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const ratio = (a: string, b: string) => { const [x, y] = [lum(defaults.get(a)!), lum(defaults.get(b)!)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

  it("文字と面の組は 4.5:1 以上", () => {
    const pairs: Array<[string, string]> = [
      ["--kanban-text", "--kanban-lane-bg"], ["--kanban-text", "--kanban-card-bg"],
      ["--kanban-muted", "--kanban-lane-bg"], ["--kanban-muted", "--kanban-card-bg"],
      ["--kanban-alert-text", "--kanban-alert-bg"],
      ...["neutral", "info", "success", "warning", "danger"].map((t): [string, string] => [`--kanban-tone-${t}-text`, `--kanban-tone-${t}-bg`]),
    ];
    for (const [fg, bg] of pairs) expect(ratio(fg, bg), `${fg} / ${bg}`).toBeGreaterThanOrEqual(4.5);
  });

  it("KANBAN.md の表の既定の値は、雛形の既定の値と同じ", () => {
    for (const [name, value] of defaults) {
      const row = md.split("\n").find((l) => l.startsWith("|") && l.includes(`\`${name}\``) || (name.startsWith("--kanban-tone-") && l.includes("--kanban-tone-<tone>")));
      expect(row, name).toBeDefined();
      expect(row!.toLowerCase(), name).toContain(value);
    }
  });
});

// ─── PR #1694 の再レビュー ───

describe("「移す先」で動かしたときのフォーカス (再レビュー Should-fix・Nit 1・2)", () => {
  const tabsConfig: KanbanConfig = { ...boardKanbanConfig, narrowLayout: "tabs" };
  const deferred = () => {
    let finish: (r: Response) => void = () => undefined;
    const fetcher = vi.fn(() => new Promise<Response>((res) => { finish = res; }));
    return { fetcher, finish: (r: Response) => finish(r) };
  };

  it("仮に移した直後 (呼び出しの途中) に、フォーカスは body に落ちず、移した先の列の見出しにある", async () => {
    const d = deferred();
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={d.fetcher} />);
    const select = within(card("起票のカード")).getByRole("combobox", { name: "移す先" });
    select.focus();
    await act(async () => { fireEvent.change(select, { target: { value: "ready" } }); });
    expect(document.activeElement).toBe(within(lane("対応待ち").closest("section[data-lane]") as HTMLElement).getByRole("heading", { level: 3 }));
    await act(async () => { d.finish(new Response("{}", { status: 200 })); });
  });

  it("失敗 (409) したら、元のカードの「移す先」へフォーカスを戻す (stack)", async () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(409)} />);
    const select = within(card("止まったカード")).getByRole("combobox", { name: "移す先" });
    select.focus();
    await act(async () => { fireEvent.change(select, { target: { value: "ready" } }); });
    expect(within(lane("人の手が要る")).getByText("止まったカード")).toBeInTheDocument();
    expect(document.activeElement).toBe(within(card("止まったカード")).getByRole("combobox", { name: "移す先" }));
    expect(document.activeElement).not.toBe(document.body);
  });

  it("失敗 (つながらない) したら、tabs でも元のカードの「移す先」へフォーカスを戻す", async () => {
    render(<Kanban config={tabsConfig} rows={rows()} reload={vi.fn()} fetcher={vi.fn(async () => { throw new Error("offline"); })} />);
    const select = within(card("起票のカード")).getByRole("combobox", { name: "移す先" });
    select.focus();
    await act(async () => { fireEvent.change(select, { target: { value: "ready" } }); });
    expect(document.activeElement).toBe(within(card("起票のカード")).getByRole("combobox", { name: "移す先" }));
  });

  it("呼び出しの途中で別のタブを選んだら、終わったあとも、その (今の) タブのフォーカスを動かさない", async () => {
    const d = deferred();
    render(<Kanban config={tabsConfig} rows={rows()} reload={vi.fn()} fetcher={d.fetcher} />);
    const select = within(card("起票のカード")).getByRole("combobox", { name: "移す先" });
    select.focus();
    await act(async () => { fireEvent.change(select, { target: { value: "ready" } }); });
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: /^起票/ }));
    const other = screen.getByRole("tab", { name: /^対応中/ });
    fireEvent.click(other);
    other.focus();
    await act(async () => { d.finish(new Response("{}", { status: 200 })); });
    expect(document.activeElement).toBe(other);
    expect(other).toHaveAttribute("aria-selected", "true");
  });

  it("tabs の空の列の tabpanel は tabIndex=0 (フォーカスが入る)。カードのある列には付けない", () => {
    render(<Kanban config={tabsConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    const panelOf = (label: string) => document.getElementById(screen.getByRole("tab", { name: new RegExp(`^${label}`) }).getAttribute("aria-controls")!)!;
    expect(panelOf("完了")).toHaveAttribute("tabindex", "0");
    expect(panelOf("起票")).not.toHaveAttribute("tabindex");
  });
});

// ─── カードごとの操作の口 (renderCardActions。#1696) ───

describe("カードごとの操作 (renderCardActions。#1696)", () => {
  const menu = (row: Record<string, unknown>, ctx: KanbanCardContext) => (
    <button type="button" aria-label={`そのほか ${String(row.id)}`} disabled={ctx.readOnly || ctx.moving}>…</button>
  );
  const actionsOf = (c: HTMLElement) => c.querySelector("[data-kanban-card-actions]") as HTMLElement | null;

  it("カードの枠 (article) の中・リンクの外に描き、包む要素は z-10 で既定は右上 (CSS 変数で変えられる)", () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} renderCardActions={menu} />);
    const c = card("起票のカード");
    const btn = within(c).getByRole("button", { name: "そのほか 1" });
    const link = within(c).getByRole("link");
    expect(c.contains(btn)).toBe(true);
    expect(link.contains(btn)).toBe(false);
    const wrap = actionsOf(c)!;
    expect(wrap.contains(btn)).toBe(true);
    expect(wrap.className).toContain("z-10");
    expect(wrap.className).toContain("absolute");
    expect(wrap.className).toContain("top-[var(--kanban-actions-top,0.25rem)]");
    expect(wrap.className).toContain("right-[var(--kanban-actions-right,0.25rem)]");
    expect(c.className).toContain("pr-[var(--kanban-actions-space,3rem)]"); // 中身が操作の下に潜らない
  });

  it("押しても、リンクは動かず (click がリンクへ届かない)、操作の関数だけが呼ばれる", () => {
    const onClick = vi.fn();
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)}
      renderCardActions={(row) => <button type="button" onClick={onClick}>{`操作 ${String(row.id)}`}</button>} />);
    const c = card("起票のカード");
    const linkClicked = vi.fn();
    within(c).getByRole("link").addEventListener("click", linkClicked);
    fireEvent.click(within(c).getByRole("button", { name: "操作 1" }));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(linkClicked).not.toHaveBeenCalled();
  });

  it("操作の中で押してから引いても、カードのドラッグは始まらない (落としても呼ばない)。カードの面から引けば今までどおり", async () => {
    const fetcher = respond(200);
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={fetcher} renderCardActions={menu} />);
    const c = card("起票のカード");
    fireEvent.pointerDown(within(c).getByRole("button", { name: "そのほか 1" }));
    const started = fireEvent.dragStart(c);
    expect(started).toBe(false); // 既定 (ドラッグ) を止めた
    fireEvent.dragOver(lane("対応待ち"));
    await act(async () => { fireEvent.drop(lane("対応待ち")); });
    expect(fetcher).not.toHaveBeenCalled();
    expect(within(lane("起票")).getByText("起票のカード")).toBeInTheDocument();
    // カードの面 (リンク) から引けば動く
    fireEvent.pointerDown(within(c).getByRole("link"));
    expect(fireEvent.dragStart(c)).toBe(true);
    await act(async () => { fireEvent.drop(lane("対応待ち")); });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("操作の中の要素が引かれても (dragstart の的が操作の中)、カードのドラッグにしない", () => {
    const fetcher = respond(200);
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={fetcher}
      renderCardActions={() => <span draggable data-testid="grip">≡</span>} />);
    const c = card("起票のカード");
    expect(fireEvent.dragStart(within(c).getByTestId("grip"))).toBe(false);
  });

  it("Tab の順は リンク → 操作 → 移す先", () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} renderCardActions={menu} />);
    const c = card("起票のカード");
    const order = [...c.querySelectorAll<HTMLElement>("a[href], button, select")].filter((el) => el.tabIndex >= 0);
    expect(order).toEqual([within(c).getByRole("link"), within(c).getByRole("button", { name: "そのほか 1" }), within(c).getByRole("combobox", { name: "移す先" })]);
  });

  it("読むだけのカードにも描き (ctx.readOnly で関数が決める)、錠の印とは重ならない (錠の左)", () => {
    const seen: Array<[unknown, boolean]> = [];
    render(<Kanban config={boardKanbanConfig} rows={withClaim(2, "taro")} reload={vi.fn()} fetcher={respond(200)}
      renderCardActions={(row, ctx) => { seen.push([row.id, ctx.readOnly]); return menu(row, ctx); }} />);
    const ro = card("判断待ちのカード");
    expect(within(ro).getByRole("button", { name: "そのほか 2" })).toBeDisabled();
    expect(within(ro).getByRole("img", { name: /読むだけ/ })).toBeInTheDocument();
    expect(actionsOf(ro)!.className).toContain("right-[calc(var(--kanban-actions-right,0.25rem)+1.5rem)]");
    expect(seen).toContainEqual([2, true]);
    expect(within(card("起票のカード")).getByRole("button", { name: "そのほか 1" })).toBeEnabled();
  });

  it("呼び出しの途中も描き、ctx.moving が true", async () => {
    let finish: (r: Response) => void = () => undefined;
    const fetcher = vi.fn(() => new Promise<Response>((res) => { finish = res; }));
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={fetcher} renderCardActions={menu} />);
    const select = within(card("起票のカード")).getByRole("combobox", { name: "移す先" });
    await act(async () => { fireEvent.change(select, { target: { value: "ready" } }); });
    expect(within(card("起票のカード")).getByRole("button", { name: "そのほか 1" })).toBeDisabled();
    await act(async () => { finish(new Response("{}", { status: 200 })); });
    expect(within(card("起票のカード")).getByRole("button", { name: "そのほか 1" })).toBeEnabled();
  });

  it("ctx は renderCard と同じ中身", () => {
    const fromCard: KanbanCardContext[] = [];
    const fromActions: KanbanCardContext[] = [];
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)}
      renderCard={(row, ctx) => { if (row.id === 1) fromCard.push(ctx); return <span>{String(row.title)}</span>; }}
      renderCardActions={(row, ctx) => { if (row.id === 1) fromActions.push(ctx); return null; }} />);
    expect(fromActions.at(-1)).toEqual(fromCard.at(-1));
  });

  it("渡さない・関数が null を返すときは、包む要素も余白も付けない (今の描き方)", () => {
    const { unmount } = render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} />);
    expect(document.querySelector("[data-kanban-card-actions]")).toBeNull();
    expect(card("起票のカード").className).not.toContain("--kanban-actions-space");
    unmount();
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} renderCardActions={(row, ctx) => (row.id === 1 ? menu(row, ctx) : null)} />);
    expect(actionsOf(card("起票のカード"))).not.toBeNull();
    expect(actionsOf(card("対応中のカード"))).toBeNull();
    expect(card("対応中のカード").className).not.toContain("--kanban-actions-space");
  });

  for (const narrowLayout of ["stack", "tabs"] as const) {
    it(`axe: ${narrowLayout} で違反が無い (ボタンがリンクの中に無い。読むだけ・リンクつき)`, async () => {
      const { container } = render(<Kanban config={{ ...boardKanbanConfig, narrowLayout }} rows={withClaim(2, "taro")} reload={vi.fn()} fetcher={respond(200)} renderCardActions={menu} />);
      const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
      expect(r.violations.map((v) => v.id)).toEqual([]);
      for (const b of container.querySelectorAll("[data-kanban-card-actions] button")) expect(b.closest("a")).toBeNull();
    });
  }
});

// ─── PR #1697 のレビュー ───

describe("カードごとの操作のレビュー (PR #1697 の Should-fix 1・2、Nit 1・2)", () => {
  const menu = (row: Record<string, unknown>) => <button type="button" aria-label={`そのほか ${String(row.id)}`}>…</button>;
  const actionsOf = (c: HTMLElement) => c.querySelector("[data-kanban-card-actions]") as HTMLElement;

  it("操作の中のボタンが pointerdown の伝わりを止めても、そこから引けばカードのドラッグは始まらない (Should-fix 1)", async () => {
    const fetcher = respond(200);
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={fetcher}
      renderCardActions={(row) => <button type="button" onPointerDown={(e) => e.stopPropagation()}>{`止める ${String(row.id)}`}</button>} />);
    const c = card("起票のカード");
    fireEvent.pointerDown(within(c).getByRole("button", { name: "止める 1" }));
    expect(fireEvent.dragStart(c)).toBe(false);
    await act(async () => { fireEvent.drop(lane("対応待ち")); });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("操作で押して引かずに、次にリンクから引けば、カードのドラッグは始まる (印を戻す。Nit 1)", () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} renderCardActions={menu} />);
    const c = card("起票のカード");
    fireEvent.pointerDown(within(c).getByRole("button", { name: "そのほか 1" }));
    fireEvent.pointerDown(within(c).getByRole("link"));
    expect(fireEvent.dragStart(c)).toBe(true);
  });

  it("操作の中のメニューを開いている (フォーカスがある・open の要素がある) ときは、包む要素とカードを z-20 に上げ、「移す先」(z-10) やほかのカードの上に出す (Should-fix 2)", () => {
    render(<Kanban config={boardKanbanConfig} rows={rows()} reload={vi.fn()} fetcher={respond(200)} renderCardActions={menu} />);
    const c = card("起票のカード");
    for (const el of [actionsOf(c), c]) {
      expect(el.className).toContain("focus-within:z-20");
      expect(el.className).toContain("has-[[open]]:z-20");
    }
    expect(card("対応中のカード").className).toContain("focus-within:z-20"); // 操作のあるカードはどれも
  });

  it("操作のあるカードは、操作 (44px) が下の端からはみ出さない高さ (Nit 2)。無いカードは今の min-h-11", () => {
    render(<Kanban config={without(boardKanbanConfig, "cardLink")} rows={withClaim(2, "taro")} reload={vi.fn()} fetcher={respond(200)}
      renderCardActions={(row) => (row.id === 2 ? menu(row) : null)} />);
    const ro = card("判断待ちのカード");
    expect(ro.className).toContain("min-h-[calc(var(--kanban-actions-top,0.25rem)+3rem)]");
    expect(ro.className).not.toMatch(/(^|\s)min-h-11(\s|$)/);
    expect(card("起票のカード").className).toMatch(/(^|\s)min-h-11(\s|$)/);
    expect(card("起票のカード").className).not.toContain("focus-within:z-20");
  });

  it("axe: KANBAN.md の例の <details> のメニュー (開いた状態) でも違反が無く、メニューはリンクの外", async () => {
    const { container } = render(<Kanban config={boardKanbanConfig} rows={withClaim(2, "taro")} reload={vi.fn()} fetcher={respond(200)}
      renderCardActions={(row, ctx) => (ctx.readOnly ? null : (
        <details className="relative" open={row.id === 1}>
          <summary aria-label={`そのほか (${String(row.title)})`} className="flex min-h-11 min-w-11 list-none">…</summary>
          <div className="absolute right-0 top-full flex flex-col">
            <button type="button" disabled={ctx.moving} className="min-h-11">保留</button>
            <button type="button" disabled={ctx.moving} className="min-h-11">取り下げ</button>
          </div>
        </details>
      ))} />);
    const r = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
    expect(r.violations.map((v) => v.id)).toEqual([]);
    const hold = within(card("起票のカード")).getByRole("button", { name: "保留" });
    expect(hold.closest("a")).toBeNull();
    expect(actionsOf(card("判断待ちのカード"))).toBeNull(); // 読むだけのカードは null を返したので何も足さない
  });
});
