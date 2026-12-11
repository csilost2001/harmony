/**
 * DB の関数 (#1687): 書き出した SQL を、実際の PostgreSQL (PGlite = WebAssembly 版) に流して、作れて呼べることを確かめる。
 * 起動に時間がかかるので、1 つのファイル・1 つの DB にまとめる。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { dbFunctionsToSql, dbFunctionToSql } from "./dbFunction.js";

const def = (name: string, extra: Record<string, unknown> = {}) => ({ kind: "db-function", name, purpose: "p", responsibilities: ["r"], targets: ["backend"], returns: "integer", params: [], volatility: "stable", language: "sql", body: "SELECT 1", ...extra });

let db: PGlite;
beforeAll(async () => {
  db = new PGlite();
  await db.exec("CREATE TABLE stocks (item_id int, qty int); INSERT INTO stocks VALUES (1, 5), (1, 3), (2, 7);");
}, 60_000);
afterAll(async () => { await db.close(); });

describe("書き出した SQL を PostgreSQL に流す", () => {
  it("関数どうしの依存 (名前の順では呼ぶ側が先) を、そのまま流せて、呼べる。何度流しても通る", async () => {
    const defs = [
      def("a_first", { body: "SELECT z_last() + 1" }),
      def("m_mid", { params: [{ name: "p_item_id", type: "integer" }], body: "SELECT sum(qty)::int FROM stocks WHERE item_id = p_item_id" }),
      def("z_last", { body: "SELECT m_mid(1)" }),
    ];
    const sql = dbFunctionsToSql(defs);
    await db.exec(sql);
    await db.exec(sql);
    expect((await db.query<{ v: number }>("SELECT a_first() AS v")).rows[0].v).toBe(9);
  });

  it("RETURNS TABLE・setof・plpgsql・numeric(10,2) と配列の引数・本体の $$", async () => {
    await db.exec(dbFunctionsToSql([
      def("rows_t", { returns: "TABLE(id integer, q integer)", params: [{ name: "p", type: "integer" }], body: "SELECT item_id, qty FROM stocks WHERE item_id = p ORDER BY qty" }),
      def("rows_s", { returns: "setof stocks", body: "SELECT * FROM stocks" }),
      def("plp", { returns: "boolean", language: "plpgsql", volatility: "immutable", params: [{ name: "a", type: "numeric(10,2)" }, { name: "b", type: "text[]" }], body: ["BEGIN", "  RETURN a > 0 AND array_length(b, 1) > 0;", "END"] }),
      def("dollar", { returns: "text", language: "plpgsql", volatility: "volatile", body: "BEGIN EXECUTE $$select 1$$; RETURN 'a$'; END" }),
      def("tz", { returns: "text", params: [{ name: "t", type: "timestamp with time zone" }, { name: "d", type: "double precision" }, { name: "v", type: "character varying(10)" }], body: "SELECT t::date::text || d || v" }),
    ]));
    expect((await db.query("SELECT * FROM rows_t(1)")).rows).toEqual([{ id: 1, q: 3 }, { id: 1, q: 5 }]);
    expect((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM rows_s()")).rows[0].n).toBe(3);
    expect((await db.query<{ v: boolean }>("SELECT plp(1.5, ARRAY['x']) AS v")).rows[0].v).toBe(true);
    expect((await db.query<{ v: string }>("SELECT dollar() AS v")).rows[0].v).toBe("a$");
    expect((await db.query<{ v: string }>("SELECT tz('2026-12-11T00:00:00Z', 1.5, 'x') AS v")).rows[0].v).toBe("2026-12-111.5x");
  });

  it("印と言語が、関数の属性として入る", async () => {
    await db.exec(dbFunctionToSql(def("attr_fn", { volatility: "immutable", language: "plpgsql", body: "BEGIN RETURN 1; END" })));
    const r = await db.query<{ provolatile: string; lanname: string; prosecdef: boolean }>("SELECT p.provolatile, l.lanname, p.prosecdef FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang WHERE proname = 'attr_fn'");
    expect(r.rows).toEqual([{ provolatile: "i", lanname: "plpgsql", prosecdef: false }]);
  });

  it("interval の区間・%TYPE・表の行の型と、トリガーの関数 (EXECUTE FUNCTION の引数は TG_ARGV の文字列で、宣言した引数と関係ない)", async () => {
    await db.exec(dbFunctionsToSql([
      def("iv", { returns: "interval day to second", params: [{ name: "a", type: "interval day to second(3)" }, { name: "b", type: "stocks.item_id%TYPE" }, { name: "c", type: "time without time zone" }], body: "SELECT a" }),
      def("row_qty", { returns: "integer", params: [{ name: "r", type: "stocks" }], body: "SELECT r.qty" }),
      def("tg_stamp", { returns: "trigger", language: "plpgsql", volatility: "volatile", body: "BEGIN NEW.qty := NEW.qty + TG_ARGV[0]::int; RETURN NEW; END" }),
    ]));
    expect((await db.query<{ v: string }>("SELECT iv(interval '1 day', 1, time '10:00')::text AS v")).rows[0].v).toBe("1 day");
    expect((await db.query<{ v: number }>("SELECT row_qty(ROW(1, 5)::stocks) AS v")).rows[0].v).toBe(5);
    await db.exec("CREATE TABLE trg_t (qty int); CREATE TRIGGER trg_t_stamp BEFORE INSERT ON trg_t FOR EACH ROW EXECUTE FUNCTION tg_stamp('7'); INSERT INTO trg_t VALUES (1);");
    expect((await db.query<{ qty: number }>("SELECT qty FROM trg_t")).rows[0].qty).toBe(8);
    await expect(db.query("SELECT tg_stamp()")).rejects.toThrow(/trigger/i); // 普通の SQL からは呼べない
  });
});
