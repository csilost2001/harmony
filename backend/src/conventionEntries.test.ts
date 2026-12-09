/** 規約を 1 件ずつ扱う関数 (#1624)。MCP 越しの確かめは designAccess.test.ts */
import { describe, expect, it } from "vitest";
import { listConventionEntries, planConventionUpdate, summarizeConventions } from "./conventionEntries.js";

const base = () => ({
  version: "1.0.0",
  msg: { a: { template: "A" }, b: { template: "B の在庫" } },
  regex: { code: { pattern: "^[0-9]+$" } },
  extensionCategories: { shipping: { fast: { days: 1 } } },
});

describe("listConventionEntries", () => {
  it("拡張の区分も一覧に出て、区分で絞れる", async () => {
    const all = await listConventionEntries(base(), {});
    expect(all.map((e) => `${e.category}.${e.key}`)).toEqual(["msg.a", "msg.b", "regex.code", "shipping.fast"]);
    expect(await listConventionEntries(base(), { category: "shipping" })).toEqual([{ category: "shipping", key: "fast", value: { days: 1 } }]);
  });

  it("文の一部は値の中も探す (大文字小文字は区別しない)", async () => {
    expect((await listConventionEntries(base(), { query: "在庫" })).map((e) => e.key)).toEqual(["b"]);
    expect((await listConventionEntries(base(), { query: "CODE" })).map((e) => e.key)).toEqual(["code"]);
  });
});

describe("summarizeConventions", () => {
  it("区分ごとの件数 (拡張の区分は別に)", async () => {
    expect(await summarizeConventions(base())).toEqual({ categories: { regex: 1, msg: 2 }, extensionCategories: { shipping: 1 } });
  });
});

describe("planConventionUpdate", () => {
  it("元の規約は変えず、書いたあとの全体を返す", async () => {
    const doc = base();
    const r = await planConventionUpdate(doc, [{ op: "set", category: "msg", key: "c", value: { template: "C" } }]);
    expect(r).toMatchObject({ ok: true, changed: true });
    expect(r.next.msg).toHaveProperty("c");
    expect(doc.msg).not.toHaveProperty("c");
  });

  it("同じキーを 2 度指定すると、あとのものが勝つ", async () => {
    const r = await planConventionUpdate(base(), [
      { op: "set", category: "msg", key: "a", value: { template: "1" } },
      { op: "set", category: "msg", key: "a", value: { template: "2" } },
    ]);
    expect((r.next.msg as Record<string, unknown>).a).toEqual({ template: "2" });
  });

  it("拡張の区分: あるものには書け、値はオブジェクトだけ。無い区分は断る", async () => {
    const ok = await planConventionUpdate(base(), [{ op: "set", category: "shipping", key: "slow", value: { days: 5 } }]);
    expect(ok.ok).toBe(true);
    expect((ok.next.extensionCategories as Record<string, Record<string, unknown>>).shipping.slow).toEqual({ days: 5 });
    const notObject = await planConventionUpdate(base(), [{ op: "set", category: "shipping", key: "x", value: 3 }]);
    expect(notObject.results[0].result).toBe("invalid");
    const noCategory = await planConventionUpdate(base(), [{ op: "set", category: "billing", key: "x", value: {} }]);
    expect(noCategory.results[0].errors?.[0]).toMatch(/区分 billing はありません/);
  });

  it("区分が無い規約にも、スキーマの区分なら作って書く", async () => {
    const r = await planConventionUpdate({ version: "1.0.0" }, [{ op: "set", category: "limit", key: "max", value: { value: 10 } }]);
    expect(r).toMatchObject({ ok: true, changed: true });
    expect(r.next.limit).toEqual({ max: { value: 10 } });
  });

  it("スキーマの違反は、エラーの文を添えて invalid", async () => {
    const r = await planConventionUpdate(base(), [{ op: "set", category: "regex", key: "bad", value: { notPattern: 1 } }]);
    expect(r.ok).toBe(false);
    expect(r.results[0].errors?.length).toBeGreaterThan(0);
  });
});
