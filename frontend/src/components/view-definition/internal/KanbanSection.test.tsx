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
});
