import { describe, expect, it } from "vitest";
import { newScreenTransitionId } from "./screenTransitionId.js";

// スキーマの id の決まり (LocalId) に、長い画面の ID 2 つでも収まることは、スキーマのファイルを読む backend/src/screenTransitionId.schema.test.ts で見る
describe("新しい画面の遷移の id (遷移元と遷移先から作る。#1827)", () => {
  it("遷移元と遷移先から作る。同じ組の 2 つ目からは後ろに番号", () => {
    expect(newScreenTransitionId("cart", "order-confirm", [])).toBe("cart--order-confirm");
    expect(newScreenTransitionId("cart", "order-confirm", ["cart--order-confirm"])).toBe("cart--order-confirm--2");
    expect(newScreenTransitionId("cart", "order-confirm", ["cart--order-confirm", "cart--order-confirm--2"])).toBe("cart--order-confirm--3");
  });

  it("2 つの枝で別々の組を足すと、別の id になる (以前の空いている番号 tr-NN では、どちらも同じ id だった)", () => {
    const existing = ["tr-01", "tr-02"];
    expect(newScreenTransitionId("dashboard", "cart", existing)).not.toBe(newScreenTransitionId("inventory-list", "dashboard", existing));
  });

  it("今ある全部の id と重ならない (画面の ID を変えたあと、前の画面の名前の id が残っていても)", () => {
    // 画面 a を c に改名したあと、遷移 a--b は id のまま c → b を指す。新しく作った画面 a から b へ足すと、名前は同じ組になる
    const existing = ["a--b", "a--b--2", "tr-01"];
    const id = newScreenTransitionId("a", "b", existing);
    expect(existing).not.toContain(id);
    expect(id).toBe("a--b--3");
    // 画面の id に番号が付いた形 (b-2) と、2 つ目の印 (--2) は重ならない
    expect(newScreenTransitionId("a", "b-2", ["a--b--2"])).toBe("a--b-2");
  });

  it("画面の id が遷移の id の決まりに合わない古いデータのときだけ、今までの番号 (重ならない tr-NN)", () => {
    expect(newScreenTransitionId("画面1", "s2", ["tr-01"])).toBe("tr-02");
    expect(newScreenTransitionId("a.b", "c", [])).toBe("tr-01");
  });
});
