/**
 * KanbanSection (#1636): 列の順・列の中の状態の順を書いた順のまま保ち、変えられる。動きと指摘を出す。
 * 題材は ai-skills/generate-code/golden-examples/kanban-react/design.json (harbor のボードを縮めたもの)。
 */
import { useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import design from "../../../../../ai-skills/generate-code/golden-examples/kanban-react/design.json";
import type { ViewDefinition } from "../../../types/v3/view-definition";
import type { Identifier } from "../../../types/v3/common";
import { KanbanSection } from "./KanbanSection";

vi.mock("../../../store/genericDefinitionStore", () => ({
  listGenericDefinitions: async () => [{ name: "CardState" }],
  loadGenericDefinition: async () => design.genericDefinitions[0],
}));
vi.mock("../../../store/processFlowStore", () => ({
  loadAllProcessFlows: async () => new Map(design.flows.map((f) => [f.meta.id, f])),
}));
vi.mock("../../../store/tableStore", () => ({ loadAllTables: async () => design.tables }));
vi.mock("../../../store/flowStore", () => ({
  loadProject: async () => ({
    screens: [
      { id: "card-detail", name: "カードの詳細", path: "/cards/:cardId" },
      { id: "board-page", name: "ボード", path: "/board" },
      { id: "gadget-x", name: "ガジェット", path: "/g/:id", purpose: "gadget" },
    ],
  }),
}));

/** 最後に書き換えた結果 (書き換えの関数の中で入れる。描画の中では触らない) */
const store: { vd?: ViewDefinition } = {};
function Harness({ initial }: { initial: ViewDefinition }) {
  const [vd, setVd] = useState(initial);
  return (
    <KanbanSection
      viewDefinition={vd}
      columnNames={vd.columns.map((c) => c.name)}
      isReadonly={false}
      updateWithDraft={(fn) => setVd((prev) => { const d = structuredClone(prev); fn(d); store.vd = d; return d; })}
    />
  );
}

const base = (): ViewDefinition => structuredClone(design.viewDefinitions[0]) as unknown as ViewDefinition;
const mount = async (vd: ViewDefinition) => { await act(async () => { render(<Harness initial={vd} />); }); };

describe("KanbanSection", () => {
  it("列の中の状態は、チェックした順に後ろへ足す (状態遷移の順に並べ直さない)。前へ送れる", async () => {
    const vd = base();
    vd.kanban!.lanes = [{ id: "needsHuman" as Identifier, label: "人の手が要る", states: ["Stopped"] }];
    await mount(vd);
    fireEvent.click(screen.getByLabelText("列 1 に 判断待ち"));
    expect(store.vd!.kanban!.lanes![0].states).toEqual(["Stopped", "Waiting"]);
    fireEvent.click(screen.getByRole("button", { name: "列 1 の 判断待ち を前へ" }));
    expect(store.vd!.kanban!.lanes![0].states).toEqual(["Waiting", "Stopped"]);
  });

  it("列の順を上へ・下へ変えられる", async () => {
    await mount(base());
    fireEvent.click(screen.getByRole("button", { name: "列 2 を上へ" }));
    expect(store.vd!.kanban!.lanes!.slice(0, 2).map((l) => l.id)).toEqual(["ready", "draft"]);
    fireEvent.click(screen.getByRole("button", { name: "列 1 を下へ" }));
    expect(store.vd!.kanban!.lanes!.slice(0, 2).map((l) => l.id)).toEqual(["draft", "ready"]);
    expect(screen.getByRole("button", { name: "列 1 を上へ" })).toBeDisabled();
  });

  it("引いて動かせる動きと呼び先を出し、設定の誤りをその場で出す", async () => {
    await mount(base());
    const plan = screen.getByTestId("vd-kanban-plan");
    expect(within(plan).getByText(/起票 → 列「対応待ち」/)).toBeInTheDocument();
    expect(plan).toHaveTextContent("POST /api/cards/:id/transition");
    fireEvent.change(screen.getByLabelText("状態を変える共通の口"), { target: { value: "" } });
    expect(plan).toHaveTextContent("moveAction もありません");
  });

  // ─── #1684: カードのリンク・読むだけのカード・携帯の幅 ───
  it("カードのリンク: 画面を選ぶと、道の引数ごとに列を選べる。解いた道と対応が出る。「なし」で消える", async () => {
    const vd = base();
    delete vd.kanban!.cardLink;
    await mount(vd);
    const pick = await screen.findByLabelText("カードのリンク先の画面");
    // ガジェット (purpose = gadget) は、遷移先にならないので候補に出さない
    expect([...(pick as HTMLSelectElement).options].map((o) => o.value)).toEqual(["", "card-detail", "board-page"]);
    fireEvent.change(pick, { target: { value: "card-detail" } });
    expect(store.vd!.kanban!.cardLink).toEqual({ screenId: "card-detail" });
    // 道の引数 :cardId の列。既定は「同じ名前の列」で、無ければ指摘が出る
    const plan = screen.getByTestId("vd-kanban-plan");
    expect(plan).toHaveTextContent(":cardId");
    fireEvent.change(screen.getByLabelText("道の引数 :cardId の列"), { target: { value: "id" } });
    expect(store.vd!.kanban!.cardLink).toEqual({ screenId: "card-detail", params: { cardId: "id" } });
    expect(screen.getByTestId("vd-kanban-cardlink")).toHaveTextContent("/cards/:cardId");
    expect(screen.getByTestId("vd-kanban-cardlink")).toHaveTextContent("cardId ← id");
    fireEvent.change(screen.getByLabelText("道の引数 :cardId の列"), { target: { value: "" } });
    expect(store.vd!.kanban!.cardLink).toEqual({ screenId: "card-detail" }); // 同じ名前の列に戻す (params から消える)
    fireEvent.change(screen.getByLabelText("カードのリンク先の画面"), { target: { value: "" } });
    expect(store.vd!.kanban!.cardLink).toBeUndefined();
  });

  it("カードのリンク: 埋められない道の引数は、その場で error を出す", async () => {
    const vd = base();
    vd.kanban!.cardLink = { screenId: "card-detail", params: {} } as never;
    await mount(vd);
    const plan = await screen.findByTestId("vd-kanban-plan");
    expect(plan).toHaveTextContent(":cardId");
    expect(plan).toHaveTextContent("埋められません");
  });

  it("カードのリンク: 道に無い引数は、問い合わせとして足せる (名前と列)・消せる", async () => {
    await mount(base());
    fireEvent.click(await screen.findByRole("button", { name: "問い合わせの引数を足す" }));
    expect(Object.keys(store.vd!.kanban!.cardLink!.params!)).toEqual(["cardId", "param1"]);
    fireEvent.change(screen.getByLabelText("問い合わせの引数 1 の名前"), { target: { value: "from" } });
    fireEvent.change(screen.getByLabelText("問い合わせの引数 1 の列"), { target: { value: "title" } });
    expect(store.vd!.kanban!.cardLink!.params).toEqual({ cardId: "id", from: "title" });
    fireEvent.click(screen.getByRole("button", { name: "問い合わせの引数 1 を消す" }));
    expect(store.vd!.kanban!.cardLink!.params).toEqual({ cardId: "id" });
  });

  it("読むだけにする条件: 列を選ぶ・値を入れる (文字・数・真偽)。値が空なら「真のとき」。「なし」で消える", async () => {
    await mount(base());
    const col = await screen.findByLabelText("読むだけにする列");
    expect((col as HTMLSelectElement).value).toBe("claimedBy");
    expect(screen.getByText(/値が真 \(空の文字・0・false・未設定以外\) のとき/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("読むだけにする値"), { target: { value: "Done, 7, true, \"1\"" } });
    expect(store.vd!.kanban!.readOnlyWhen).toEqual({ column: "claimedBy", values: ["Done", 7, true, "1"] });
    fireEvent.change(screen.getByLabelText("読むだけにする値"), { target: { value: "" } });
    expect(store.vd!.kanban!.readOnlyWhen).toEqual({ column: "claimedBy" }); // 値を空にすると、真のとき
    fireEvent.change(col, { target: { value: "state" } });
    expect(store.vd!.kanban!.readOnlyWhen).toEqual({ column: "state" });
    fireEvent.change(col, { target: { value: "" } });
    expect(store.vd!.kanban!.readOnlyWhen).toBeUndefined();
  });

  it("携帯の幅での列の並べ方: 既定は縦に積む。横に並べて送るを選ぶと scroll、戻すと消える", async () => {
    await mount(base());
    const sel = await screen.findByLabelText("携帯の幅での列の並べ方");
    expect((sel as HTMLSelectElement).value).toBe("stack");
    fireEvent.change(sel, { target: { value: "scroll" } });
    expect(store.vd!.kanban!.narrowLayout).toBe("scroll");
    fireEvent.change(sel, { target: { value: "stack" } });
    expect(store.vd!.kanban!.narrowLayout).toBeUndefined();
  });

  it("携帯の幅での列の並べ方: 列の名前のタブで 1 列ずつ切り替える (tabs。#1691) を選べる", async () => {
    await mount(base());
    const sel = await screen.findByLabelText("携帯の幅での列の並べ方");
    expect(within(sel).getByRole("option", { name: /タブ/ })).toHaveAttribute("value", "tabs");
    fireEvent.change(sel, { target: { value: "tabs" } });
    expect(store.vd!.kanban!.narrowLayout).toBe("tabs");
    expect((sel as HTMLSelectElement).value).toBe("tabs");
    fireEvent.change(sel, { target: { value: "stack" } });
    expect(store.vd!.kanban!.narrowLayout).toBeUndefined();
  });

  // ─── #1684 レビュー ───
  it("読むだけにする値: 外から値が変わったとき (undo・リセットなど) は入力の文字も合わせ直す。打っている途中の文字は保つ", async () => {
    const a = base();
    a.kanban!.readOnlyWhen = { column: "state" as Identifier, values: ["Done"] };
    const b = base();
    b.kanban!.readOnlyWhen = { column: "state" as Identifier, values: ["Ready", 7] };
    const props = { columnNames: a.columns.map((c) => c.name), isReadonly: false, updateWithDraft: () => undefined };
    let utils!: ReturnType<typeof render>;
    await act(async () => { utils = render(<KanbanSection viewDefinition={a} {...props} />); });
    const input = await screen.findByLabelText("読むだけにする値");
    expect((input as HTMLInputElement).value).toBe("Done");
    fireEvent.change(input, { target: { value: "Done," } }); // 打っている途中 (末尾のカンマ)。親へ入る値は ["Done"] のまま
    await act(async () => { utils.rerender(<KanbanSection viewDefinition={structuredClone(a)} {...props} />); });
    expect((screen.getByLabelText("読むだけにする値") as HTMLInputElement).value).toBe("Done,");
    await act(async () => { utils.rerender(<KanbanSection viewDefinition={b} {...props} />); }); // undo などで別の値に
    expect((screen.getByLabelText("読むだけにする値") as HTMLInputElement).value).toBe("Ready, 7");
  });

  it("列の選択に、列に無い値のときは「(無い列)」の選択肢を出す (道の引数の列・読むだけにする列)", async () => {
    const vd = base();
    vd.kanban!.cardLink = { screenId: "card-detail", params: { cardId: "gone" as Identifier } };
    vd.kanban!.readOnlyWhen = { column: "missing" as Identifier };
    await mount(vd);
    const param = (await screen.findByLabelText("道の引数 :cardId の列")) as HTMLSelectElement;
    expect(param.value).toBe("gone");
    expect(within(param).getByRole("option", { name: "gone (無い列)" })).toBeInTheDocument();
    const col = screen.getByLabelText("読むだけにする列") as HTMLSelectElement;
    expect(col.value).toBe("missing");
    expect(within(col).getByRole("option", { name: "missing (無い列)" })).toBeInTheDocument();
  });

  it("問い合わせの引数の名前: 使えない名前・重なる名前は、入力欄の直下に理由を出す (設計へは入れない)", async () => {
    await mount(base());
    fireEvent.click(await screen.findByRole("button", { name: "問い合わせの引数を足す" }));
    const name = screen.getByLabelText("問い合わせの引数 1 の名前");
    fireEvent.change(name, { target: { value: "9bad" } });
    expect(screen.getByText(/英字か _ で始め/)).toBeInTheDocument();
    expect(Object.keys(store.vd!.kanban!.cardLink!.params!)).toEqual(["cardId", "param1"]);
    fireEvent.change(name, { target: { value: "cardId" } });
    expect(screen.getByText(/同じ名前の引数/)).toBeInTheDocument();
    fireEvent.change(name, { target: { value: "" } });
    expect(screen.getByText(/名前を入れてください/)).toBeInTheDocument();
    fireEvent.change(name, { target: { value: "from" } });
    expect(screen.queryByText(/英字か _ で始め|同じ名前の引数|名前を入れてください/)).toBeNull();
    expect(store.vd!.kanban!.cardLink!.params).toEqual({ cardId: "id", from: "id" });
  });
  it("問い合わせの引数の名前: params を省いて暗に埋める道の引数と同じ名前も、重なりとして止める (行が消えて道の引数に化けない)", async () => {
    const vd = base();
    vd.kanban!.cardLink = { screenId: "card-detail" } as never;
    await mount(vd);
    fireEvent.click(await screen.findByRole("button", { name: "問い合わせの引数を足す" }));
    const before = { ...store.vd!.kanban!.cardLink!.params! };
    fireEvent.change(screen.getByLabelText("問い合わせの引数 1 の名前"), { target: { value: "cardId" } });
    expect(screen.getByText(/同じ名前の引数/)).toBeInTheDocument();
    expect(screen.getByLabelText("問い合わせの引数 1 の名前")).toBeInTheDocument();
    expect(store.vd!.kanban!.cardLink!.params).toEqual(before);
  });
});
