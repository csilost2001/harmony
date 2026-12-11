/**
 * DB の関数 (汎用定義 db-function、#1687): SQL の中の関数呼び出しの読み取りと、CREATE OR REPLACE FUNCTION の書き出し。
 */
import { describe, expect, it } from "vitest";
import { DB_FUNCTION_RESERVED_WORDS, dbFunctionProblems, dbFunctionSetProblems, dbFunctionToSql, dbFunctionsToSql, findSqlFunctionCalls } from "./dbFunction.js";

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

  it("AS の直後の名前 (別名・列名の並び) は呼び出しではない", () => {
    expect(calls("SELECT * FROM t AS foo(a, b)")).toEqual([]);
    expect(calls("SELECT cast(x AS int)")).toEqual(["cast/1"]);
  });

  it("WITH 名前 (列名, …) AS ( の CTE の列名の並びは、呼び出しではない。関数の呼び出しの後の AS ( は呼び出し", () => {
    expect(calls("WITH w (a, b) AS (SELECT 1, 2) SELECT * FROM w")).toEqual([]);
    expect(calls("WITH RECURSIVE w (a, b) AS MATERIALIZED (SELECT 1, 2) SELECT * FROM w")).toEqual([]);
    expect(calls("WITH x AS (SELECT 1), w (a, b) AS (VALUES (1, 2)) SELECT * FROM w")).toEqual([]);
    expect(calls("SELECT * FROM f_rows(1) AS (a int, b int)")).toEqual(["f_rows/1"]);
  });

  it("AS NOT MATERIALIZED ( の MATERIALIZED を、呼び出しとして拾わない", () => {
    expect(calls("WITH w (a, b) AS NOT MATERIALIZED (SELECT 1, 2) SELECT * FROM w")).toEqual([]);
    expect(calls("WITH w AS NOT MATERIALIZED (SELECT f(1, 2)) SELECT * FROM w")).toEqual(["f/2"]);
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

describe("型・名前の検証 (属性の注入を通さない)", () => {
  const bad = (extra: Record<string, unknown>, word: string) => { const p = dbFunctionProblems(fn(extra)).join(); expect(p).toContain(word); };

  it("返りの型に、関数の属性 (STRICT・SECURITY DEFINER・SET など) を足せない", () => {
    bad({ returns: "int STRICT SECURITY DEFINER SET search_path TO public" }, "返りの型");
    bad({ returns: "int LANGUAGE plpgsql" }, "返りの型");
    bad({ returns: "setof int; select 1" }, "返りの型");
  });

  it("引数の型に、別の引数・DEFAULT を足せない", () => {
    bad({ params: [{ name: "a", type: "int, b int" }] }, "引数 1");
    bad({ params: [{ name: "a", type: "int DEFAULT 5" }] }, "引数 1");
    bad({ params: [{ name: "a", type: "int) RETURNS int AS $$ x $$ LANGUAGE sql; --" }] }, "引数 1");
    bad({ params: [{ name: "a", type: "setof int" }] }, "引数 1");
  });

  it("引数の名前に、IN / OUT / INOUT / VARIADIC と PostgreSQL の予約語を使えない (引用符で囲んで直さない)", () => {
    for (const n of ["OUT", "out", "inout", "VARIADIC", "in", "select", "user", "table"]) bad({ params: [{ name: n, type: "int" }] }, "引数 1");
  });

  it("関数の名前に、PostgreSQL の予約語を使えない", () => {
    for (const n of ["user", "select", "table", "position", "coalesce"]) bad({ name: n }, "名前");
  });

  it("引数の名前の重複は、書き出せない", () => {
    bad({ params: [{ name: "a", type: "int" }, { name: "A", type: "int" }] }, "重複");
  });

  it("型の文法: 識別子 (.識別子)・語 0〜3 個・(数[,数])・[] は通る", () => {
    for (const t of ["double precision", "character varying(20)", "timestamp(3) with time zone", "timestamp with time zone", "int[]", "numeric(10, 2)", "text[][]", "public.my_type", "INTEGER", "int[3]"]) {
      expect(dbFunctionProblems(fn({ params: [{ name: "p", type: t }], returns: t }))).toEqual([]);
    }
    for (const t of ["setof record", "SETOF record", "TABLE(id integer, name text)", "table (a numeric(10,2), b text[])", "setof public.my_type", "void", "trigger"]) {
      expect(dbFunctionProblems(fn({ returns: t }))).toEqual([]);
    }
    bad({ returns: "TABLE(id integer, id2 int) STRICT" }, "返りの型");
    bad({ returns: "TABLE(select int)" }, "返りの型");
    bad({ returns: "TABLE(id integer DEFAULT 1)" }, "返りの型");
  });
});

describe("関数どうしの並びと、書き出し全体の検査", () => {
  it("呼ぶ側の名前が先でも、呼ばれる側を先に並べる。先頭に check_function_bodies を切る", () => {
    const sql = dbFunctionsToSql([fn({ name: "a_first", params: [], body: "SELECT z_last()" }), fn({ name: "z_last", params: [], body: "SELECT 1" })]);
    expect(sql.startsWith("SET check_function_bodies = false;\n")).toBe(true);
    expect(sql.indexOf("FUNCTION z_last(")).toBeLessThan(sql.indexOf("FUNCTION a_first("));
  });

  it("連鎖 (a → b → c) も、c・b・a の順。関係のないものは名前の順", () => {
    const sql = dbFunctionsToSql([fn({ name: "a", params: [], body: "SELECT b()" }), fn({ name: "b", params: [], body: "SELECT c()" }), fn({ name: "c", params: [], body: "SELECT 1" }), fn({ name: "d", params: [], body: "SELECT 1" })]);
    const at = (n: string) => sql.indexOf(`FUNCTION ${n}(`);
    expect(at("c")).toBeLessThan(at("b"));
    expect(at("b")).toBeLessThan(at("a"));
    expect(at("c")).toBeLessThan(at("d"));
  });

  it("循環 (a ⇄ b) は、名前の順で書き出す (落ちない)", () => {
    const sql = dbFunctionsToSql([fn({ name: "b", params: [], language: "plpgsql", body: "BEGIN RETURN a(); END" }), fn({ name: "a", params: [], language: "plpgsql", body: "BEGIN RETURN b(); END" })]);
    expect(sql.indexOf("FUNCTION a(")).toBeLessThan(sql.indexOf("FUNCTION b("));
  });

  it("関数が無ければ、空の文字列", () => { expect(dbFunctionsToSql([])).toBe(""); });

  it("関数どうしの呼び出しの引数の数が合わなければ書き出さない (自分自身の再帰も)", () => {
    const callee = fn({ name: "callee", params: [{ name: "x", type: "int" }], body: "SELECT x" });
    const caller = fn({ name: "caller", params: [], body: "SELECT callee(1, 2)" });
    expect(dbFunctionSetProblems([callee, caller]).join()).toContain("引数 2 つ");
    expect(() => dbFunctionsToSql([callee, caller])).toThrow(/引数 2 つ/);
    const rec = fn({ name: "rec", params: [{ name: "x", type: "int" }], language: "plpgsql", body: "BEGIN RETURN rec(); END" });
    expect(dbFunctionSetProblems([rec]).join()).toContain("引数 0 つ");
    expect(dbFunctionSetProblems([callee, fn({ name: "ok", params: [], body: "SELECT callee(1)" })])).toEqual([]);
  });

  it("同じ名前の関数が 2 つあれば書き出さない", () => {
    expect(dbFunctionSetProblems([fn({ name: "x" }), fn({ name: "x" })]).join()).toContain("同じ名前");
  });
});

describe("予約語の一覧", () => {
  it("並びが整っていて、重複がない (スキーマの pattern の先読みと同じ並び。frontend の genericChecks.test.ts が突き合わせる)", () => {
    expect([...DB_FUNCTION_RESERVED_WORDS]).toEqual([...new Set([...DB_FUNCTION_RESERVED_WORDS])].sort());
  });
});

describe("型の文法 (interval の区間・%TYPE・語の並びの絞り込み)", () => {
  const typeOk = (t: string) => dbFunctionProblems(fn({ params: [{ name: "p", type: t }] })).length === 0;
  const returnsOk = (t: string) => dbFunctionProblems(fn({ returns: t })).length === 0;

  it("正しい型を通す: interval の区間・%TYPE・%ROWTYPE・with / without time zone・varying・precision", () => {
    for (const t of ["interval", "interval year", "interval year to month", "interval day to second", "interval day to second(3)", "interval hour", "INTERVAL MINUTE TO SECOND", "interval(3)",
      "users.id%TYPE", "public.users.id%TYPE", "users%ROWTYPE", "public.users%ROWTYPE", "users.id%type",
      "timestamp(3) with time zone", "time without time zone", "timestamp without time zone", "character varying", "character varying(20)", "bit varying(8)", "national character varying(5)", "double precision", "int[]", "numeric(10, 2)"]) {
      expect(`${t}: ${typeOk(t)}`).toBe(`${t}: true`);
    }
    for (const t of ["interval day to second(3)", "users.id%TYPE", "setof users", "TABLE(a interval hour, b character varying(3), c users.id%TYPE)"]) expect(`${t}: ${returnsOk(t)}`).toBe(`${t}: true`);
  });

  it("型の後ろの語は決まった並びだけ。語の重ねがけ・語だけ・合わない組み合わせは拒む", () => {
    for (const t of ["int with with with", "precision", "varying", "with", "without", "zone", "int varying", "int precision", "int with time zone", "double", "character precision", "interval foo", "interval to month", "int year to month", "timestamp with time"]) {
      expect(`${t}: ${typeOk(t)}`).toBe(`${t}: false`);
    }
  });

  it("引用符つきの型名・大文字の列名 TABLE(Id int) は、表せないものとして通さない", () => {
    expect(typeOk('"My Type"')).toBe(false);
    expect(returnsOk("TABLE(Id int)")).toBe(false);
    expect(returnsOk('TABLE("id" int)')).toBe(false);
  });
});

describe("関数の名前: 予約語でなくても、呼び出しの読み取りが関数と見なさない語は断る", () => {
  it("update・insert・delete・set・if・return・returns・over・by・join・like・conflict・materialized は関数の名前にできない。引数の名前には使える", () => {
    for (const n of ["update", "insert", "delete", "set", "if", "return", "returns", "over", "by", "join", "like", "conflict", "materialized", "ilike", "similar"]) {
      expect(`${n}: ${dbFunctionProblems(fn({ name: n })).some((m) => m.includes("名前"))}`).toBe(`${n}: true`);
      expect(`${n}: ${dbFunctionProblems(fn({ params: [{ name: n, type: "int" }] })).length}`).toBe(`${n}: 0`);
    }
  });
});

describe("トリガーの関数 (返りが trigger)", () => {
  it("関数の本体から呼べない (トリガーの関数は、テーブルのトリガーからだけ使える)", () => {
    const trg = fn({ name: "tg_audit", params: [], returns: "trigger", language: "plpgsql", body: "BEGIN RETURN NEW; END" });
    const caller = fn({ name: "caller", params: [], body: "SELECT tg_audit()" });
    expect(dbFunctionSetProblems([trg, caller]).join()).toContain("トリガーの関数");
    expect(dbFunctionSetProblems([trg, fn({ name: "other", params: [], body: "SELECT 1" })])).toEqual([]);
  });
});
