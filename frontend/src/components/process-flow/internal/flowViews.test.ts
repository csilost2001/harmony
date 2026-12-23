import { describe, expect, it } from "vitest";
import { FLOW_VIEW_KEY, FLOW_VIEWS, REMEMBERED_FLOW_VIEWS, readFlowView, writeFlowView } from "./flowViews";

function memStorage(init: Record<string, string> = {}) {
  const m = new Map(Object.entries(init));
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); }, map: m };
}

describe("処理フローの「表示: ○○」の覚え方 (#1765)", () => {
  it("並べ方 5 つと、もとの「図で見る」の 5 つの、全部で 10 の表示がある", () => {
    expect(FLOW_VIEWS.map((v) => v.key)).toEqual(["cards", "outline", "story", "diagram", "table", "flowchart", "sequence", "decision", "walk", "eval"]);
  });

  it("前の版で覚えた並べ方 (cards・story・outline・diagram・table) は、そのまま読める (同じ所に覚えている)", () => {
    for (const v of ["cards", "story", "outline", "diagram", "table"]) {
      expect(readFlowView(memStorage({ [FLOW_VIEW_KEY]: v }))).toBe(v);
    }
  });

  it("覚えていない・知らない値のときは、カード", () => {
    expect(readFlowView(memStorage())).toBe("cards");
    expect(readFlowView(memStorage({ [FLOW_VIEW_KEY]: "nonsense" }))).toBe("cards");
    expect(readFlowView(null)).toBe("cards");
  });

  it("並べ方を選ぶと覚える", () => {
    const st = memStorage();
    writeFlowView("story", st);
    expect(st.map.get(FLOW_VIEW_KEY)).toBe("story");
  });

  it("流れ図・シーケンス図・判定表・机上演習・式を試すは、次に開くときの既定として覚えない (前の並べ方を残す)", () => {
    const st = memStorage({ [FLOW_VIEW_KEY]: "table" });
    for (const v of ["flowchart", "sequence", "decision", "walk", "eval"] as const) {
      expect(REMEMBERED_FLOW_VIEWS.has(v)).toBe(false);
      writeFlowView(v, st);
      expect(st.map.get(FLOW_VIEW_KEY)).toBe("table");
    }
    // 何かの理由で入っていても、既定にしない
    expect(readFlowView(memStorage({ [FLOW_VIEW_KEY]: "walk" }))).toBe("cards");
  });

  it("保存できないとき (storage が使えない) も、落ちない", () => {
    const broken = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); } };
    expect(readFlowView(broken)).toBe("cards");
    expect(() => writeFlowView("cards", broken)).not.toThrow();
  });
});
