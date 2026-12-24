import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { newScreenTransitionId } from "./screenTransitionId.js";

const COMMON = JSON.parse(fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../schemas/v3/common.v3.schema.json"), "utf-8"));
const LOCAL_ID = COMMON.$defs.LocalId as { pattern: string; maxLength?: number; minLength?: number };
const ENTITY_ID_MAX = COMMON.$defs.EntityId.maxLength as number;
/** スキーマの遷移の id の決まり (LocalId: 使える文字と長さ) に合うか */
const fitsLocalId = (id: string) => new RegExp(LOCAL_ID.pattern).test(id) && id.length >= (LOCAL_ID.minLength ?? 0) && id.length <= (LOCAL_ID.maxLength ?? Infinity);

describe("新しい画面の遷移の id (遷移元と遷移先から作る。#1827)", () => {
  it("遷移元と遷移先から作る。同じ組の 2 つ目からは後ろに番号", () => {
    expect(newScreenTransitionId("cart", "order-confirm", [])).toBe("cart--order-confirm");
    expect(newScreenTransitionId("cart", "order-confirm", ["cart--order-confirm"])).toBe("cart--order-confirm--2");
    expect(newScreenTransitionId("cart", "order-confirm", ["cart--order-confirm", "cart--order-confirm--2"])).toBe("cart--order-confirm--3");
  });

  it("2 つの枝で別々の組を足すと、別の id になる (以前の空いている番号 tr-NN では、どちらも同じ id だった)", () => {
    const existing = ["tr-01", "tr-02"];
    const a = newScreenTransitionId("dashboard", "cart", existing);
    const b = newScreenTransitionId("inventory-list", "dashboard", existing);
    expect(a).not.toBe(b);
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

  it("長い画面の ID 2 つ (画面の ID の上限の長さ) でも、スキーマの遷移の id の決まりに収まる", () => {
    const long = (c: string) => `${c}${"-x1".repeat(Math.floor((ENTITY_ID_MAX - 1) / 3))}`.slice(0, ENTITY_ID_MAX).replace(/-$/, "z");
    const s = long("s"), t = long("t");
    expect(s.length).toBeGreaterThanOrEqual(ENTITY_ID_MAX - 1);
    for (const used of [[], [`${s}--${t}`], [`${s}--${t}`, ...Array.from({ length: 98 }, (_, i) => `${s}--${t}--${i + 2}`)]]) {
      const id = newScreenTransitionId(s, t, used);
      expect(fitsLocalId(id), id).toBe(true);
      expect(used).not.toContain(id);
    }
  });

  it("画面の id が遷移の id の決まりに合わない古いデータのときだけ、今までの番号 (重ならない tr-NN)", () => {
    expect(newScreenTransitionId("画面1", "s2", ["tr-01"])).toBe("tr-02");
    expect(fitsLocalId(newScreenTransitionId("a.b", "c", []))).toBe(true);
  });
});
