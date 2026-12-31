/**
 * 排他制約 (期間の重なりを断る。#1846): DDL の書き出し (PostgreSQL は出す・ほかの DB は出さずに理由) ・取り込み (読めない形は読み飛ばしを知らせる)・点検。
 */
import { describe, expect, it } from "vitest";
import { checkDesignLint, generateDdl, parseDdl, parseExclusion, type DdlTable, type DesignDocInput } from "./index.js";

const table = (constraints: DdlTable["constraints"]): DdlTable => ({
  id: "contracts", physicalName: "contracts", name: "契約",
  columns: [
    { id: "id", physicalName: "id", dataType: "BIGINT", primaryKey: true, notNull: true },
    { id: "target-id", physicalName: "target_id", dataType: "BIGINT", notNull: true },
    { id: "valid-from", physicalName: "valid_from", dataType: "DATE", notNull: true },
    { id: "valid-to", physicalName: "valid_to", dataType: "DATE", notNull: true },
  ],
  constraints,
});
const noOverlap = { id: "no-overlap", kind: "exclusion" as const, physicalName: "contracts_no_overlap", elements: [{ columnId: "target-id", operator: "=" }, { expression: "daterange(valid_from, valid_to, '[]')", operator: "&&" }], where: "deleted_at IS NULL" };

describe("排他制約の DDL の書き出し", () => {
  it("PostgreSQL は EXCLUDE USING gist を出し、範囲でない列に = を使うときは btree_gist の拡張を案内する", () => {
    const ddl = generateDdl(table([noOverlap]), "postgresql");
    expect(ddl).toMatch(/ALTER TABLE "?contracts"? ADD CONSTRAINT "?contracts_no_overlap"? EXCLUDE USING gist \("?target_id"? WITH =, \(daterange\(valid_from, valid_to, '\[\]'\)\) WITH &&\) WHERE \(deleted_at IS NULL\);/);
    expect(ddl).toContain("CREATE EXTENSION IF NOT EXISTS btree_gist;");
    // 式だけ (範囲どうし) なら、拡張は要らない
    const onlyRange = generateDdl(table([{ ...noOverlap, elements: [noOverlap.elements[1]] }]), "postgresql");
    expect(onlyRange).not.toContain("btree_gist");
    expect(generateDdl(table([{ ...noOverlap, method: "spgist" }]), "postgresql")).toContain("EXCLUDE USING spgist");
    // 範囲でない式に = を使うときも、拡張が要る
    expect(generateDdl(table([{ ...noOverlap, elements: [{ expression: "lower(code)", operator: "=" }, noOverlap.elements[1]] }]), "postgresql")).toContain("btree_gist");
  });
  it("PostgreSQL のほかの DB は、出さずに理由のコメントにする", () => {
    for (const d of ["mysql", "oracle", "sqlserver", "sqlite", "standard"] as const) {
      const ddl = generateDdl(table([noOverlap]), d);
      expect(ddl, d).not.toContain("EXCLUDE");
      expect(ddl, d).toContain(`排他制約 contracts_no_overlap (contracts) は、この DB (${d}) では表せないので出していません`);
    }
  });
});

describe("排他制約の DDL の取り込み", () => {
  const CREATE = "CREATE TABLE public.contracts (id bigint NOT NULL, target_id bigint NOT NULL, valid_from date NOT NULL, valid_to date NOT NULL, deleted_at timestamp);";
  it("pg_dump の ALTER TABLE … ADD CONSTRAINT … EXCLUDE を、列と式と演算子・条件つきの範囲ごと取り込む", () => {
    const r = parseDdl(`${CREATE}
ALTER TABLE ONLY public.contracts ADD CONSTRAINT contracts_no_overlap EXCLUDE USING gist (target_id WITH =, daterange(valid_from, valid_to, '[]'::text) WITH &&) WHERE ((deleted_at IS NULL));`);
    const t = r.tables[0];
    const c = t.constraints.find((x) => x.kind === "exclusion")!;
    const col = (name: string) => t.columns.find((x) => x.physicalName === name)!.id;
    expect(c).toMatchObject({ kind: "exclusion", physicalName: "contracts_no_overlap", elements: [{ columnId: col("target_id"), operator: "=" }, { expression: "daterange(valid_from, valid_to, '[]'::text)", operator: "&&" }], where: "(deleted_at IS NULL)" });
    expect(c).not.toHaveProperty("method"); // gist は既定なので書かない
    expect(r.skipped.filter((s) => s.includes("排他制約"))).toEqual([]);
  });
  it("CREATE TABLE の中の EXCLUDE (名前なし・括弧つきの式・spgist) も読む", () => {
    const r = parseDdl("CREATE TABLE rooms (room_id int, span tsrange, EXCLUDE USING spgist (room_id WITH =, (span) WITH &&));");
    expect(r.tables[0].constraints).toEqual([expect.objectContaining({ kind: "exclusion", method: "spgist", elements: [{ columnId: expect.any(String), operator: "=" }, { expression: "span", operator: "&&" }] })]);
  });
  it("書き出した DDL を取り込み直すと、同じ要素に戻る", () => {
    const ddl = generateDdl(table([{ ...noOverlap, where: undefined }]), "postgresql");
    const t = parseDdl(ddl).tables[0];
    const c = t.constraints.find((x) => x.kind === "exclusion") as { elements: Array<{ columnId?: string; expression?: string; operator: string }> };
    expect(c.elements.map((e) => [e.columnId ? t.columns.find((x) => x.id === e.columnId)?.physicalName : e.expression, e.operator])).toEqual([["target_id", "="], ["daterange(valid_from, valid_to, '[]')", "&&"]]);
  });
  it("読めない形 (演算子クラス・知らない索引の種類・知らない演算子・INCLUDE・ない列) は、読み飛ばしたことを知らせる", () => {
    const bad = [
      "EXCLUDE USING gist (target_id gist_int8_ops WITH =)",
      "EXCLUDE USING btree (target_id WITH =)",
      "EXCLUDE USING gist (target_id WITH ===)",
      "EXCLUDE USING gist (target_id WITH =) INCLUDE (valid_from)",
      "EXCLUDE USING gist (nothing WITH =)",
      "EXCLUDE USING gist (lower(code) DESC WITH =)",
      "EXCLUDE USING gist (daterange(valid_from, valid_to) WITH <<)", // 交換できない演算子は、PostgreSQL も受け付けない
    ];
    for (const b of bad) {
      const r = parseDdl(`${CREATE} ALTER TABLE contracts ADD CONSTRAINT x ${b};`);
      expect(r.tables[0].constraints.filter((c) => c.kind === "exclusion"), b).toEqual([]);
      expect(r.skipped.some((s) => s.startsWith("テーブル「contracts」の排他制約")), b).toBe(true);
    }
    expect(typeof parseExclusion("EXCLUDE USING gist (a WITH =", () => "a")).toBe("string");
  });
});

describe("排他制約の点検", () => {
  const input = (constraints: unknown[], database?: string): DesignDocInput => ({
    project: { name: "p" }, ...(database ? { database } : {}), screens: [], flows: [],
    tables: [{ ...table([]), constraints } as DesignDocInput["tables"][number]],
  });
  const exIssues = (i: DesignDocInput) => checkDesignLint(i).filter((x) => x.message.includes("排他制約"));
  it("正しい排他制約は、PostgreSQL では何も出さない", () => {
    expect(exIssues(input([noOverlap], "postgresql"))).toEqual([]);
    expect(exIssues(input([noOverlap]))).toEqual([]); // DB が決まっていなければ、DB の点検はしない
  });
  it("崩れた値 (文字でない式・条件) でも、点検と DDL は止まらない", () => {
    const broken = { ...noOverlap, elements: [{ expression: 5, operator: "&&" }], where: 7 } as unknown as typeof noOverlap;
    expect(() => exIssues(input([broken], "postgresql"))).not.toThrow();
    expect(() => generateDdl(table([broken]), "postgresql")).not.toThrow();
  });
  it("交換できない演算子 (<< @> など) は、PostgreSQL が受け付けないのでエラー", () => {
    const got = exIssues(input([{ ...noOverlap, elements: [{ expression: "daterange(valid_from, valid_to)", operator: "@>" }] }], "postgresql"));
    expect(got.map((x) => x.severity)).toEqual(["error"]);
  });
  it("列が無い・演算子が正しくない・要素が無い・索引の種類が正しくないは、エラー", () => {
    const got = exIssues(input([
      { ...noOverlap, id: "a", physicalName: "ex_a", elements: [{ columnId: "nothing", operator: "=" }] },
      { ...noOverlap, id: "b", physicalName: "ex_b", elements: [{ columnId: "target-id", operator: "===" }] },
      { ...noOverlap, id: "c", physicalName: "ex_c", elements: [] },
      { ...noOverlap, id: "d", physicalName: "ex_d", method: "btree" },
    ], "postgresql"));
    expect(got.map((x) => [x.severity, x.message.replace(/ \(使えるのは.*$/, "")])).toEqual([
      ["error", "排他制約「ex_a」の 1 つ目の要素の列「nothing」が、このテーブルにありません"],
      ["error", "排他制約「ex_b」の 1 つ目の要素の演算子「===」は使えません"],
      ["error", "排他制約「ex_c」に、比べる要素 (列か式と演算子) がありません"],
      ["error", "排他制約「ex_d」の索引の種類「btree」は使えません (gist か spgist)"],
    ]);
    expect(got[0].location).toMatchObject({ path: "/constraints/0/elements/0/columnId" });
  });
  it("PostgreSQL のほかの DB では「この DB では表せない」と知らせる", () => {
    const got = exIssues(input([noOverlap], "mysql"));
    expect(got).toHaveLength(1);
    expect(got[0].severity).toBe("warning");
    expect(got[0].message).toContain("この DB (mysql) では表せません");
  });
});
