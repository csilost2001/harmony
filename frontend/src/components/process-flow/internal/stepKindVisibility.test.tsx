/**
 * 「基本だけ」のときの処理フローのブロック (#1766): 基本の 8 種 + 使っている種類 + 「すべてのブロック」。探せば隠した種類も出る。
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DndContext } from "@dnd-kit/core";
import { BASIC_STEP_KINDS, StepKindVisibilityContext, collectUsedStepKinds, visibleStepKinds, type StepKindVisibility } from "./stepKindVisibility";
import { ALL_STEP_TYPES } from "./stepCardConstants";
import { PalettePanel } from "./PalettePanel";
import { StepInsertMenu } from "./StepInsertMenu";
import { STEP_TYPE_LABELS } from "../../../utils/processFlowMetadata";

afterEach(() => cleanup());

describe("出す種類", () => {
  it("「すべて」・「すべてのブロック」を押したあとは全部。「基本だけ」は 8 種 + 使っている種類 (元の並びのまま)", () => {
    const used = new Set<string>(["aiAgent", "closing"]);
    expect(visibleStepKinds(ALL_STEP_TYPES, { basicOnly: false, showAll: false, used })).toEqual(ALL_STEP_TYPES);
    expect(visibleStepKinds(ALL_STEP_TYPES, { basicOnly: true, showAll: true, used })).toEqual(ALL_STEP_TYPES);
    const basic = visibleStepKinds(ALL_STEP_TYPES, { basicOnly: true, showAll: false, used: new Set() });
    expect(basic).toHaveLength(8);
    expect(new Set(basic)).toEqual(new Set(BASIC_STEP_KINDS));
    const withUsed = visibleStepKinds(ALL_STEP_TYPES, { basicOnly: true, showAll: false, used });
    expect(withUsed).toHaveLength(10);
    expect(withUsed).toContain("aiAgent");
    expect(withUsed).toEqual(ALL_STEP_TYPES.filter((k) => withUsed.includes(k)));
  });

  it("使っている種類は、入れ子 (分岐・繰り返し・トランザクションの中) まで集める", () => {
    const actions = [{ id: "a1", steps: [
      { id: "s1", kind: "branch", branches: [{ id: "b1", steps: [{ id: "s2", kind: "cdc" }] }] },
      { id: "s3", kind: "transactionScope", steps: [{ id: "s4", kind: "eventPublish" }] },
    ] }];
    expect(collectUsedStepKinds(actions)).toEqual(new Set(["branch", "cdc", "transactionScope", "eventPublish"]));
  });
});

function withBasic(node: React.ReactNode, over: Partial<StepKindVisibility> = {}) {
  const v: StepKindVisibility = { basicOnly: true, showAll: false, used: new Set(["aiAgent"]), onShowAll: vi.fn(), ...over };
  render(<StepKindVisibilityContext.Provider value={v}><DndContext>{node}</DndContext></StepKindVisibilityContext.Provider>);
  return v;
}

const paletteProps = { onChangeStepFilter: () => {}, customStepCards: [], showTemplates: false, onToggleTemplates: () => {}, onAddStep: () => {}, onAddTemplate: () => {}, isReadonly: false };

describe("左のブロック", () => {
  it("「基本だけ」: 8 種と使っている種類 (AI エージェント) と「すべてのブロック (ほかに N 種)」", () => {
    const v = withBasic(<PalettePanel {...paletteProps} stepFilter="" filteredStepTypes={ALL_STEP_TYPES} />);
    const names = screen.getAllByRole("button").map((b) => b.textContent ?? "");
    for (const k of BASIC_STEP_KINDS) expect(names.some((n) => n.includes(STEP_TYPE_LABELS[k]))).toBe(true);
    expect(names.some((n) => n.includes(STEP_TYPE_LABELS.aiAgent))).toBe(true);
    expect(names.some((n) => n.includes(STEP_TYPE_LABELS.cdc))).toBe(false);
    const more = screen.getByTestId("palette-show-all-blocks");
    expect(more).toHaveTextContent(`すべてのブロック (ほかに ${ALL_STEP_TYPES.length - 9} 種)`);
    fireEvent.click(more);
    expect(v.onShowAll).toHaveBeenCalledTimes(1);
  });

  it("探したときは、隠した種類も出す", () => {
    withBasic(<PalettePanel {...paletteProps} stepFilter="cdc" filteredStepTypes={["cdc"]} />);
    expect(screen.getByText(STEP_TYPE_LABELS.cdc)).toBeInTheDocument();
    expect(screen.queryByTestId("palette-show-all-blocks")).toBeNull();
  });

  it("「すべて」: 全部出て「すべてのブロック」は出ない", () => {
    withBasic(<PalettePanel {...paletteProps} stepFilter="" filteredStepTypes={ALL_STEP_TYPES} />, { basicOnly: false });
    expect(screen.getByText(STEP_TYPE_LABELS.cdc)).toBeInTheDocument();
    expect(screen.queryByTestId("palette-show-all-blocks")).toBeNull();
  });
});

describe("挿入のメニュー", () => {
  it("打ち込む前は基本 + 使っている種類と「すべてのブロック」。打ち込めば隠した種類も探す。設計データの名前は出さない", () => {
    const v = withBasic(<StepInsertMenu kinds={ALL_STEP_TYPES} onPick={() => {}} onClose={() => {}} />);
    expect(screen.getAllByTestId("step-insert-item")).toHaveLength(9);
    expect(screen.getByTestId("step-insert-show-all")).toHaveTextContent(`ほかに ${ALL_STEP_TYPES.length - 9} 種`);
    expect(screen.getByTestId("step-insert-menu").textContent).not.toMatch(/dbAccess/);
    fireEvent.change(screen.getByTestId("step-insert-input"), { target: { value: "cdc" } });
    expect(screen.getAllByTestId("step-insert-item").map((e) => e.getAttribute("data-kind"))).toEqual(["cdc"]);
    expect(screen.queryByTestId("step-insert-show-all")).toBeNull();
    fireEvent.change(screen.getByTestId("step-insert-input"), { target: { value: "" } });
    fireEvent.click(screen.getByTestId("step-insert-show-all"));
    expect(v.onShowAll).toHaveBeenCalledTimes(1);
  });
});
