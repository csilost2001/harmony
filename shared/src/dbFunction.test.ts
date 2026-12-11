/**
 * DB の関数 (汎用定義 db-function、#1687): SQL の中の関数呼び出しの読み取りと、CREATE OR REPLACE FUNCTION の書き出し。
 */
import { describe, expect, it } from "vitest";
import { dbFunctionProblems, dbFunctionToSql, dbFunctionsToSql, findSqlFunctionCalls } from "./dbFunction.js";

const calls = (sql: string) => findSqlFunctionCalls(sql).map((c) => `${c.qualifier ? `${c.qualifier}.` : ""}${c.name}/${c.argCount}`);

describe("findSqlFunctionCalls: SQL の中の `名前(…)` と引数の数", () => {
  it("引数の数をトップレベルのカンマで数える。空は 0", () => {
    expect(calls("SELECT get_stock(1, 2)")).toEqual(["get_stock/2"]);
    expect(calls("SELECT now_jst()")).toEqual(["now_jst/0"]);
    expect(calls("SELECT now_jst(  \n )")).toEqual(["now_jst/0"]);
    expect(calls("SELECT one(1)")).toEqual(["one/1"]);
  });

  it("かっこの入れ子・文字列・配列の [] の中のカンマは数えない。入れ子の呼び出しも見つける", () => {
    expect(calls("SELECT f(g(1, 2), 3)")).toEqual(["f/2", "g/2"]);
    expect(calls("SELECT f('a,b', 2)")).toEqual(["f/2"]);
    expect(calls("SELECT f('it''s, ok')")).toEqual(["f/1"]);
    expect(calls("SELECT f(ARRAY[1,2,3], 4)")).toEqual(["f/2"]);
    expect(calls("SELECT f((1, 2), 3)")).toEqual(["f/2"]);
    expect(calls("SELECT f(CASE WHEN a IN (1,2) THEN 1 ELSE 2 END, 9)")).toEqual(["f/2"]);
    expect(calls('SELECT f("a,b", 2)')).toEqual(["f/2"]);
    expect(calls("SELECT f($$a,b$$, 2)")).toEqual(["f/2"]);
    expect(calls("SELECT f($q$a,b$q$, 2)")).toEqual(["f/2"]);
  });

  it("キャスト・名前つきの引数・SELECT の副問い合わせも 1 つと数える", () => {
    expect(calls("SELECT f(1::integer, 'x'::text)")).toEqual(["f/2"]);
    expect(calls("SELECT f(a => 1, b => 2)")).toEqual(["f/2"]);
    expect(calls("SELECT f((SELECT max(x) FROM t), 1)")).toEqual(["f/2", "max/1"]);
  });

  it("名前は小文字にそろえる。スキーマ修飾は、最後の名前で読み、修飾も返す", () => {
    expect(calls("SELECT GET_STOCK(1)")).toEqual(["get_stock/1"]);
    expect(calls("SELECT public.get_stock(1, 2)")).toEqual(["public.get_stock/2"]);
    expect(calls('SELECT "public"."get_stock"(1)')).toEqual(["public.get_stock/1"]);
  });

  it("文字列・コメントの中の呼び出しは見つけない", () => {
    expect(calls("SELECT 'f(1, 2)'")).toEqual([]);
    expect(calls("SELECT 1 -- f(1, 2)\n")).toEqual([]);
    expect(calls("SELECT 1 /* f(1, 2) */")).toEqual([]);
    expect(calls("SELECT $$ f(1, 2) $$")).toEqual([]);
  });

  it("INSERT INTO の表名 (名前 (カラム, …)) は呼び出しではない。FROM の関数は呼び出し", () => {
    expect(calls("INSERT INTO stock (a, b) VALUES (1, 2)")).toEqual([]);
    expect(calls("SELECT * FROM f_rows(1)")).toEqual(["f_rows/1"]);
  });

  it("閉じていない呼び出しは、読まない", () => {
    expect(calls("SELECT f(1, 2")).toEqual([]);
  });
});

const fn = (extra: Record<string, unknown> = {}) => ({
  kind: "db-function", name: "get_stock", purpose: "在庫", responsibilities: ["r"], targets: ["backend"],
  params: [{ name: "p_item_id", type: "integer" }, { name: "p_at", type: "timestamptz" }], returns: "integer",
  volatility: "stable", language: "sql", body: "SELECT 1", ...extra,
});

describe("dbFunctionToSql: CREATE OR REPLACE FUNCTION", () => {
  it("名前・引数・返り・言語・印・本体を、1 つの文にする", () => {
    expect(dbFunctionToSql(fn())).toBe([
      "CREATE OR REPLACE FUNCTION get_stock(p_item_id integer, p_at timestamptz) RETURNS integer LANGUAGE sql STABLE AS $$",
      "SELECT 1",
      "$$;",
      "",
    ].join("\n"));
  });

  it("印と言語を省くと、volatile と sql。引数が無くても () を付ける。行の配列の本体は、改行でつなぐ", () => {
    const sql = dbFunctionToSql(fn({ params: undefined, volatility: undefined, language: undefined, returns: "boolean", body: ["SELECT true", " WHERE 1 = 1"] }));
    expect(sql).toBe("CREATE OR REPLACE FUNCTION get_stock() RETURNS boolean LANGUAGE sql VOLATILE AS $$\nSELECT true\n WHERE 1 = 1\n$$;\n");
  });

  it("本体に $$ が含まれるときは、ぶつからない区切りにする", () => {
    const a = dbFunctionToSql(fn({ language: "plpgsql", body: "BEGIN EXECUTE $$select 1$$; END" }));
    expect(a).toContain("AS $fn$\nBEGIN EXECUTE $$select 1$$; END\n$fn$;");
    const b = dbFunctionToSql(fn({ language: "plpgsql", body: "x $$ y $fn$ z" }));
    expect(b).toContain("AS $fn1$\n");
    expect(b).toContain("\n$fn1$;");
  });

  it("本体の最後が $ でも、閉じる区切りとつながらない (区切りの前に改行を入れる)", () => {
    const sql = dbFunctionToSql(fn({ body: "SELECT '$'" })).split("\n");
    expect(sql[sql.length - 2]).toBe("$$;");
  });

  it("複数の関数は、名前の順に、空行で区切る", () => {
    const out = dbFunctionsToSql([fn({ name: "b_fn" }), fn({ name: "a_fn" })]);
    expect(out.indexOf("a_fn(")).toBeLessThan(out.indexOf("b_fn("));
    expect(out).toContain("$$;\n\nCREATE OR REPLACE FUNCTION b_fn");
  });

  it("書き出せない定義 (名前・型・本体・印・言語) は、理由つきで例外にする。SQL を壊す文字を通さない", () => {
    expect(dbFunctionProblems(fn())).toEqual([]);
    expect(dbFunctionProblems(fn({ name: "GetStock" })).join()).toContain("名前");
    expect(dbFunctionProblems(fn({ name: "x; DROP TABLE t" })).join()).toContain("名前");
    expect(dbFunctionProblems(fn({ returns: "integer; DROP TABLE t" })).join()).toContain("返りの型");
    expect(dbFunctionProblems(fn({ returns: undefined })).join()).toContain("返りの型");
    expect(dbFunctionProblems(fn({ params: [{ name: "a b", type: "integer" }] })).join()).toContain("引数 1");
    expect(dbFunctionProblems(fn({ params: [{ name: "a", type: "int--" }] })).join()).toContain("引数 1");
    expect(dbFunctionProblems(fn({ body: "  " })).join()).toContain("本体");
    expect(dbFunctionProblems(fn({ volatility: "fast" })).join()).toContain("印");
    expect(dbFunctionProblems(fn({ language: "c" })).join()).toContain("言語");
    expect(() => dbFunctionToSql(fn({ name: "x; DROP TABLE t" }))).toThrow(/名前/);
  });

  it("型は、numeric(10,2)・text[]・setof record・TABLE(...)・timestamp with time zone も書ける", () => {
    for (const t of ["numeric(10,2)", "text[]", "setof record", "TABLE(id integer, name text)", "timestamp with time zone", "public.my_type"]) {
      expect(dbFunctionProblems(fn({ returns: t }))).toEqual([]);
    }
  });
});
