import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { analyzeExpression, analyzeReferences, describeCondition, editDistance, nearestName } from "./referenceHints";
import type { Resolver } from "./reference-completer/types";

describe("editDistance / nearestName", () => {
  it("1 文字の違い・入れ替えを近いとみなす", () => {
    expect(editDistance("cart", "crat")).toBe(1);
    expect(editDistance("cart", "carts")).toBe(1);
    expect(editDistance("abc", "xyz")).toBe(3);
  });
  it("近い名前を返す。一致があれば null。短すぎる・遠いものは null", () => {
    expect(nearestName("crat", ["cart", "customer", "order"])).toBe("cart");
    expect(nearestName("cart", ["cart", "carts"])).toBeNull();
    expect(nearestName("ab", ["abc"])).toBeNull();
    expect(nearestName("shipmnt", ["shipment", "order"])).toBe("shipment");
    expect(nearestName("zzzzzz", ["cart", "order"])).toBeNull();
  });
});

const fake: Resolver = {
  id: "fake",
  match(value, pos) {
    const before = value.slice(0, pos);
    const m = /@screen\.$/.exec(before);
    if (!m) return null;
    return { phase: "active", resolverId: "fake", prefix: "", replaceLen: 0, candidates: [{ value: "cart" }, { value: "order-list" }, { value: "customer-master" }] };
  },
};

describe("analyzeReferences", () => {
  it("打ち間違いに、近い名前と、直した全文を返す", () => {
    const h = analyzeReferences("@screen.crat === 1", [fake], {});
    expect(h).toHaveLength(1);
    expect(h[0].message).toContain("近い名前: cart");
    expect(h[0].fix).toBe("@screen.cart === 1");
  });
  it("存在する参照・近い名前が無い参照・参照でない文字は、指摘しない", () => {
    expect(analyzeReferences("@screen.cart", [fake], {})).toEqual([]);
    expect(analyzeReferences("@screen.unrelatedname", [fake], {})).toEqual([]);
    expect(analyzeReferences("plain text", [fake], {})).toEqual([]);
  });
});

describe("analyzeExpression", () => {
  const msgs = (s: string) => analyzeExpression(s).map((h) => h.message);
  it("正しい式は、指摘なし", () => {
    expect(msgs("@inputs.amount >= 10000 && @inputs.status !== 'locked'")).toEqual([]);
    expect(msgs("(@a.b > 1) || !@c.d")).toEqual([]);
    expect(msgs("")).toEqual([]);
  });
  it("括弧・引用符の閉じ忘れ", () => {
    expect(msgs("(@a.b > 1")[0]).toContain("括弧が閉じていません");
    expect(msgs("@a.b > 1)")[0]).toContain("対応する開き括弧がありません");
    expect(msgs("@a.b === 'x")[0]).toContain("引用符 ' が閉じていません");
    expect(msgs("(@a.b]")[0]).toContain("括弧が対応していません");
  });
  it("演算子の並びの間違い", () => {
    expect(msgs("@a.b >")[0]).toContain("演算子 > の後に値がありません");
    expect(msgs("&& @a.b")[0]).toContain("演算子 && の前に値がありません");
    expect(msgs("@a.b >= && @c.d")[0]).toContain("のあとに、演算子 && が続いています");
  });
  it("「=」は代入。AND / OR は && / ||", () => {
    expect(msgs("@a.b = 1")[0]).toContain("「===」");
    expect(msgs("@a.b === 1 AND @c.d === 2")[0]).toContain("「&&」「||」");
  });
});

describe("analyzeExpression: 正しい式を、間違いと指摘しない", () => {
  const ok = (s: string) => expect(analyzeExpression(s).map((h) => h.message), s).toEqual([]);
  it("アロー関数・べき乗・単項の + -・文字列の中の AND / OR・正規表現", () => {
    ok("@inventoryRows.map(r => r.qty)");
    ok("@inventoryItems.some(r => r.isLowStock)");
    ok("@cartItems.reduce((sum, item) => sum + item.price, 0)");
    ok("@aiResponse.items.filter(t => t.confidence >= 0.8)");
    ok("@a.b ** 2");
    ok("+5 > 3");
    ok("-@a.b < 0");
    ok("@a.b === 'AND' || @a.c === \"A OR B\"");
    ok("/abc/.test(@a.b)");
    ok("@a.b && /^[0-9]+$/.test(@a.b)");
  });
  it("メッセージの名前つき引数 (@conv.msg.<key>(name=式)) の「=」は、代入とみなさない (#1623)", () => {
    ok("@conv.msg.stockShortage(productName=@row.name, available=@row.available, requested=@row.requested)");
    ok("@rows.length > 0 ? @conv.msg.stockShortage(productName=@rows[0].productName, available=Math.floor(@a), requested=@b) : @conv.msg.stockShortageUnknown");
    ok("@msg.orderConfirmed(orderNumber=@var.action.newOrderNumber)");
    // メッセージ以外の呼び出しの「=」・引数の中の比較の書き間違いは、これまでどおり指摘する
    expect(analyzeExpression("Math.max(a=1, 2)")).toHaveLength(1);
    expect(analyzeExpression("@conv.msg.x(n=@a = 1)")).toHaveLength(1);
  });
  it("日本語の語を含む自由記述の条件は、検査しない", () => {
    ok("在庫数 < 注文数");
    ok("在庫が不足していて (要確認");
  });
  it("書き間違いは、これまでどおり指摘する", () => {
    expect(analyzeExpression("@a.b = 1")).toHaveLength(1);
    expect(analyzeExpression("@a.b >=")).toHaveLength(1);
    expect(analyzeExpression("(@a.b > 1")).toHaveLength(1);
  });
});

describe("analyzeExpression: examples/ の処理フローの式は、すべて指摘なし", () => {
  it("runIf・条件・式の欄にある、すべての文字列", () => {
    const root = path.resolve(__dirname, "../../../examples");
    const found: string[] = [];
    const walkFiles = (dir: string) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walkFiles(p);
        else if (e.name.endsWith(".json") && p.includes(`${path.sep}process-flows${path.sep}`)) {
          const walk = (v: unknown) => {
            if (Array.isArray(v)) v.forEach(walk);
            else if (v && typeof v === "object") {
              for (const [k, x] of Object.entries(v)) {
                if (typeof x === "string" && ["runIf", "condition", "expression", "expr", "when"].includes(k) && x.includes("@")) found.push(x);
                else walk(x);
              }
            }
          };
          walk(JSON.parse(fs.readFileSync(p, "utf-8")));
        }
      }
    };
    walkFiles(root);
    expect(found.length).toBeGreaterThan(20); // 式が、実際に集まっている
    const bad = found.filter((s) => analyzeExpression(s).length > 0);
    expect(bad).toEqual([]);
  });
});

describe("describeCondition", () => {
  it("単純な比較を、平文にする", () => {
    expect(describeCondition("@inputs.amount >= 10000")).toBe("inputs.amount が 10000 以上 のとき");
    expect(describeCondition("@inputs.status !== 'locked'")).toBe("inputs.status が locked と異なる のとき");
  });
  it("&& / || を、かつ / または にする。真偽だけの参照も", () => {
    expect(describeCondition("@a.b > 1 && !@c.d")).toBe("a.b が 1 より大きい、かつ c.d が偽 (空) のとき");
    expect(describeCondition("@a.b === 1 || @a.c")).toBe("a.b が 1 と等しい、または a.c が真 (値がある) のとき");
  });
  it("複雑な式 (括弧・三項) は、言い直さない", () => {
    expect(describeCondition("(@a.b > 1)")).toBeNull();
    expect(describeCondition("@a.b ? 1 : 2")).toBeNull();
    expect(describeCondition("")).toBeNull();
  });
});
