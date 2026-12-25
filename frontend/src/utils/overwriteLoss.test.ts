import { describe, expect, it } from "vitest";
import { overwriteLossNotice, overwriteLosses } from "./overwriteLoss";

describe("上書きで消える、ほかで足されたもの (#1831)", () => {
  it("原本にあって画面に無いものを種類ごとに数え、名前を 5 件まで出す", () => {
    const items = [
      { label: "遷移", current: ["a", "b", "ai-added"], local: ["a", "b"] },
      { label: "画面の位置", current: ["s1", "p1", "p2", "p3", "p4", "p5", "p6"], local: ["s1"] },
      { label: "関連", current: ["r1"], local: ["r1"] },
    ];
    expect(overwriteLosses(items)).toEqual([{ label: "遷移", ids: ["ai-added"] }, { label: "画面の位置", ids: ["p1", "p2", "p3", "p4", "p5", "p6"] }]);
    const text = overwriteLossNotice(items)!;
    expect(text).toContain("遷移 1 件 (ai-added)");
    expect(text).toContain("画面の位置 6 件 (p1、p2、p3、p4、p5 ほか 1 件)");
    expect(text).toContain("保存前の版に残り、1 件ずつ戻せます");
  });

  it("消えるものが無ければ null (窓に何も足さない)", () => {
    expect(overwriteLossNotice([{ label: "遷移", current: ["a"], local: ["a", "b"] }])).toBeNull();
  });
});
