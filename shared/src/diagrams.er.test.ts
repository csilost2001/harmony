/**
 * ER 図 (erToMermaid): 外部キーの線・制約を張らない外部キーと論理リレーションの点線・表の名前がぶつかったときの振り直し。
 */
import { describe, expect, it } from "vitest";
import { erToMermaid } from "./diagrams.js";
import type { DocTable } from "./designDocument.js";

const tables = (): DocTable[] => [
  { id: "customers", name: "顧客", physicalName: "customers", columns: [{ id: "c-id", physicalName: "id", dataType: "BIGINT", primaryKey: true }] },
  { id: "orders", name: "注文", physicalName: "orders",
    columns: [{ id: "o-id", physicalName: "id", dataType: "BIGINT", primaryKey: true }, { id: "o-cust", physicalName: "customer_id", dataType: "BIGINT" }, { id: "o-shop", physicalName: "shop_id", dataType: "BIGINT" }],
    constraints: [
      { id: "fk1", kind: "foreignKey", columnIds: ["o-cust"], referencedTableId: "customers", referencedColumnIds: ["c-id"] },
      { id: "fk2", kind: "foreignKey", columnIds: ["o-shop"], referencedTableId: "shops", referencedColumnIds: ["s-id"], noConstraint: true },
    ] },
  { id: "shops", name: "店舗", physicalName: "shops", columns: [{ id: "s-id", physicalName: "id", dataType: "BIGINT", primaryKey: true }] },
];

describe("erToMermaid", () => {
  it("既定: 外部キー (制約を張るもの) だけを実線で出す。FK の印は、その列だけ", () => {
    const m = erToMermaid(tables());
    expect(m).toContain('customers ||--o{ orders : "customer_id"');
    expect(m).not.toContain("||..o{");
    expect(m).toMatch(/BIGINT customer_id FK/);
    expect(m).not.toMatch(/BIGINT shop_id FK/);
  });

  it("includeNoConstraint: 制約を張らない外部キーを点線で出す。logical: 論理リレーションを点線で出す (ラベルが無ければ「論理」)", () => {
    const m = erToMermaid(tables(), { includeNoConstraint: true, logical: [{ parentId: "shops", childId: "customers", label: "よく行く店" }, { parentId: "customers", childId: "shops" }, { parentId: "no-such", childId: "orders" }] });
    expect(m).toContain('shops ||..o{ orders : "shop_id"');
    expect(m).toContain('shops ||..o{ customers : "よく行く店"');
    expect(m).toContain('customers ||..o{ shops : "論理"');
    // 無いテーブルを指す関係は出さない
    expect(m.split("\n").filter((l) => l.includes("||..o{"))).toHaveLength(3);
  });

  it("物理名がぶつかる (日本語の名前が同じ記号になる) とき、点線も、振り直した名前を使う (自分への線にならない)", () => {
    const t: DocTable[] = [
      { id: "a", name: "受注", physicalName: "受注", columns: [] },
      { id: "b", name: "顧客", physicalName: "顧客", columns: [] },
    ];
    const m = erToMermaid(t, { logical: [{ parentId: "b", childId: "a", label: 'x"|y' }] });
    const line = m.split("\n").find((l) => l.includes("||..o{"))!;
    const [parent, child] = line.trim().split(" ||..o{ ").map((x) => x.split(" ")[0]);
    expect(parent).not.toBe(child);
    // 図の記法を壊す文字 (引用符・縦線) は置き換える
    expect(line).toContain(`"x'｜y"`);
  });
});
