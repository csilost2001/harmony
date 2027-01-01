import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { summarizeApprovalChanges } from "./approvalDiff.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const load = () => JSON.parse(fs.readFileSync(path.join(REPO, "examples/retail/harmony/screens/product-search.json"), "utf-8"));
type N = { id: string; type: string; props?: Record<string, unknown>; children?: N[]; itemRef?: string };
const find = (nodes: N[], id: string): { arr: N[]; i: number } | null => {
  for (let i = 0; i < nodes.length; i++) { if (nodes[i].id === id) return { arr: nodes, i }; const r = find(nodes[i].children ?? [], id); if (r) return r; }
  return null;
};

describe("承認の控えとの差 (変わった所)", () => {
  it("画面: 5 か所の変更が、部品・項目ごとに 5 つの番号になる (図の上から順)。並びの変化も出す", () => {
    const before = load();
    const after = load();
    after.items.find((i: { id: string }) => i.id === "productCode").maxLength = 10;
    const sc = find(after.layout.nodes, "storeCode")!; sc.arr.splice(sc.i + 1, 0, { id: "lowStockOnly", type: "text", props: { text: "在庫が少ないものだけ" } });
    const b = find(after.layout.nodes, "searchInventoryButton")!; b.arr[b.i].props = { ...b.arr[b.i].props, label: "在庫を調べる" };
    const t5 = find(after.layout.nodes, "text5")!; t5.arr.splice(t5.i, 1);
    const cart = find(after.layout.nodes, "cartButton")!; const [c] = cart.arr.splice(cart.i, 1); cart.arr.unshift(c);
    // マーカー・更新の時刻・成熟度は差に入れない
    after.updatedAt = "2027-01-01T00:00:00.000Z"; after.maturity = "draft"; after.authoring = { markers: [{ id: "m", kind: "todo", body: "x", author: "human", createdAt: "2027-01-01T00:00:00.000Z" }] };

    const { changes } = summarizeApprovalChanges("screen", before, after);
    expect(changes.map((x) => [x.no, x.type, x.title])).toEqual([
      [1, "changed", "項目「商品コード」の最大の文字数を変えた"],
      [2, "added", "文章「在庫が少ないものだけ」を足した"],
      [3, "changed", "ボタン「在庫を調べる」の言葉を変えた"],
      [4, "changed", "区画「section」の並びを変えた"],
      [5, "removed", "文章「在庫あり在庫 11 個以上 / 低在庫在庫 10…」を消した"],
    ]);
    expect(changes[0]).toMatchObject({ targets: ["productCode"], lines: [{ label: "最大の文字数", before: "20", after: "10" }] });
    expect(changes[1].lines).toEqual([{ label: "足した", after: "在庫が少ないものだけ" }]);
    expect(changes[2].lines).toEqual([{ label: "言葉", before: "在庫照会", after: "在庫を調べる" }]);
    expect(changes[3].lines[0].after).toMatch(/^カートへ進む → 照会結果:/);
    expect(changes[4].targets).toEqual(["text5"]);
  });
  it("同じ内容なら、変わった所は無い。前の版が無い (null) ときも落ちない", () => {
    expect(summarizeApprovalChanges("screen", load(), load()).changes).toEqual([]);
    expect(summarizeApprovalChanges("table", null, { id: "t", columns: [] }).changes.length).toBeGreaterThan(0);
  });
});
