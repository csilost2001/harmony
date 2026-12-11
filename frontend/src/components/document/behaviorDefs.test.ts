/**
 * 設計書の「状態遷移・初期データ・要件・ジョブ」の章と、状態遷移図 (Mermaid) の書き出し (#1499)。
 */
import { describe, expect, it } from "vitest";
import { buildDesignDocument, stateMachineToMermaid, type DesignDocInput } from "@harmony/shared";

const input = (g: unknown[]): DesignDocInput => ({
  project: { name: "t" }, screens: [],
  tables: [{ id: "t1", name: "注文", columns: [{ id: "c1", physicalName: "code", dataType: "VARCHAR" }] }],
  flows: [{ meta: { id: "f1", name: "出荷" }, actions: [{ id: "a1" }] }],
  genericDefinitions: g,
  generatedAt: "2026-10-29T00:00:00.000Z",
} as unknown as DesignDocInput);

const defs = [
  { kind: "state-machine", name: "OrderStatus", purpose: "注文の状態", states: [{ name: "pending", label: "注文済み", initial: true }, { name: "shipped", label: "出荷済み", final: true }], transitions: [{ from: "pending", to: "shipped", trigger: "出荷する", guard: "在庫あり", processFlowId: "f1" }], stateColumn: { tableId: "t1", columnId: "c1" } },
  { kind: "seed-data", name: "Seed", purpose: "初期", tableId: "t1", rows: [{ code: "<b>X</b>" }, { code: "Y" }] },
  { kind: "requirement", name: "Resp", purpose: "応答", measure: { metric: "応答時間", operator: "<=", value: 2000, unit: "ms", percentile: "p95" }, processFlowId: "f1" },
  { kind: "job-definition", name: "Nightly", purpose: "夜間", schedule: { kind: "cron", expression: "0 2 * * *", timezone: "Asia/Tokyo" }, retry: { maxAttempts: 3, backoff: "exponential" }, processFlowId: "f1" },
];

describe("設計書: 状態遷移・初期データ・要件・ジョブ", () => {
  it("初期データの行のキー・入れ子の値も、HTML として解釈されない", () => {
    const html = buildDesignDocument(input([{ kind: "seed-data", name: "X", tableId: "t1", rows: [{ "<img src=x onerror=alert(1)>": { a: "<i>" } }] }])).html;
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain("{&quot;a&quot;:&quot;&lt;i&gt;&quot;}");
  });

  it("定義がなければ、章を出さない", () => {
    expect(buildDesignDocument(input([])).html).not.toContain("behavior-defs");
  });

  it("4 種類の定義を章にして、処理フローへのリンクと Mermaid の図を出す。値は HTML として解釈されない", () => {
    const html = buildDesignDocument(input(defs)).html;
    expect(html).toContain('id="behavior-defs"');
    expect(html).toContain("状態遷移: OrderStatus");
    expect(html).toContain("stateDiagram-v2");
    expect(html).toContain("pending --&gt; shipped : 出荷する [在庫あり]");
    expect(html).toContain("初期データ: Seed");
    expect(html).not.toContain("<b>X</b>");
    expect(html).toContain("&lt;b&gt;X&lt;/b&gt;");
    expect(html).toContain("p95 &lt;= 2000 ms");
    expect(html).toContain("cron 0 2 * * * (Asia/Tokyo)");
    expect(html).toContain("最大 3 回・だんだん長く");
    expect(html).toMatch(/href="#[^"]*f1[^"]*"/);
  });

  it("作るときに使える状態 (#1644) を、状態の種類に出す", () => {
    const sm = { ...defs[0], states: [{ name: "pending", initial: true }, { name: "ready", creatable: true, final: true }] };
    const html = buildDesignDocument(input([sm])).html;
    expect(html).toContain("<td>作るときに使える・終わり</td>");
    expect(html).toContain("<td>最初</td>");
  });

  it("遷移の条件の式 (#1646) を、言葉の条件の下に出す", () => {
    const sm = { ...defs[0], transitions: [{ from: "pending", to: "shipped", trigger: "出荷", guard: "届け先がある", guardExpression: "@row.address != null" }] };
    const html = buildDesignDocument(input([sm])).html;
    expect(html).toContain("<td>届け先がある<br><code>@row.address != null</code></td>");
    expect(stateMachineToMermaid({ transitions: [{ from: "a", to: "b", trigger: "t", guardExpression: "@row.n > 0" }] })).toContain("a --> b : t [@row.n > 0]");
  });
});

describe("stateMachineToMermaid", () => {
  it("最初の状態・終わりの状態・契機と条件・呼び名を出す。名前の記号は図の id にできる形にする", () => {
    const text = stateMachineToMermaid(defs[0] as never);
    expect(text.split("\n")).toEqual([
      "stateDiagram-v2",
      '  state "注文済み" as pending',
      '  state "出荷済み" as shipped',
      "  [*] --> pending",
      "  pending --> shipped : 出荷する [在庫あり]",
      "  shipped --> [*]",
    ]);
    expect(stateMachineToMermaid({ states: [{ name: "a-b", label: 'x"y' }], transitions: [{ from: "a-b", to: "a-b", trigger: "再\n試行" }] })).toContain('a_b --> a_b : 再 試行');
    expect(stateMachineToMermaid({})).toBe("stateDiagram-v2");
    // 作るときに使える状態 (#1644) は、始まりからの矢印に「作るとき」を付ける
    expect(stateMachineToMermaid({ states: [{ name: "Draft", initial: true }, { name: "Ready", creatable: true }] }).split("\n")).toEqual(expect.arrayContaining(["  [*] --> Draft", "  [*] --> Ready : 作るとき"]));
  });
});

describe("初期データの書き出し (SQL)", () => {
  const table = { id: "t1", name: "店舗", physicalName: "stores", columns: [
    { id: "c-id", physicalName: "id", dataType: "BIGINT" }, { id: "c-code", physicalName: "store_code", dataType: "VARCHAR" },
    { id: "c-act", physicalName: "is_active", dataType: "BOOLEAN" }, { id: "c-qty", physicalName: "qty", dataType: "INTEGER" }, { id: "c-note", physicalName: "note", dataType: "TEXT" },
  ] };
  it("カラムの id でも物理名でも、物理名にそろえて INSERT 文にする (文字は引用符で囲み、'' で逃がす。数・真偽・null はそのまま)", async () => {
    const { seedDataToSql } = await import("@harmony/shared");
    const sql = seedDataToSql(table as never, [{ "c-code": "O'HARA", is_active: "true", qty: "12", note: null }, { store_code: "X", id: 5 }]);
    expect(sql.split("\n")).toEqual([
      "-- 店舗 (stores) の初期データ 2 行",
      `INSERT INTO "stores" ("store_code", "is_active", "qty", "note") VALUES ('O''HARA', TRUE, 12, NULL);`,
      `INSERT INTO "stores" ("id", "store_code") VALUES (5, 'X');`,
      "",
    ]);
  });
  it("コメントに改行が入っても、次の行を実行する文にしない。数の文字は、10 進の数だけ引用符なし", async () => {
    const { seedDataToSql } = await import("@harmony/shared");
    const t = { ...table, name: "T\n); DROP TABLE x;--" };
    const sql = seedDataToSql(t as never, [{ qty: "0x10" }, { qty: "1e3" }, { qty: "-5" }]);
    expect(sql.split("\n").filter((l) => l.startsWith("DROP") || l.startsWith(");"))).toEqual([]);
    expect(sql).toContain("VALUES ('0x10')");
    expect(sql).toContain("VALUES ('1e3')");
    expect(sql).toContain("VALUES (-5)");
  });

  it("テーブルにないキーは、書き出さず、報告する", async () => {
    const { normalizeSeedRows } = await import("@harmony/shared");
    const r = normalizeSeedRows(table as never, [{ code: 1, zzz: 2 }, { yyy: 1 }]);
    expect(r.unknownKeys.sort()).toEqual(["code", "yyy", "zzz"]);
    expect(r.rows).toEqual([{}, {}]);
  });
});

describe("設計書: ジョブの同時に動かさない組 (#1645)", () => {
  it("ジョブの表に「同時に動かさない組」を出す", () => {
    const html = buildDesignDocument(input([{ ...defs[3], exclusionGroup: "card-state" }])).html;
    expect(html).toContain("<th>同時に動かさない組</th>");
    expect(html).toContain("<td>card-state</td>");
    // どのジョブにも組が無ければ、列を出さない
    expect(buildDesignDocument(input([defs[3]])).html).not.toContain("<th>同時に動かさない組</th>");
  });
});

describe("設計書: DB の関数 (#1687)", () => {
  const fn = { kind: "db-function", name: "get_stock", purpose: "在庫数を返す", params: [{ name: "p_item_id", type: "integer" }, { name: "p_at", type: "timestamptz" }], returns: "integer", volatility: "stable", language: "sql", body: ["SELECT <1>", " WHERE true"] };

  it("定義があれば章を出し、引数・返り・印・言語と本体を載せる。値は HTML として解釈されない", () => {
    const html = buildDesignDocument(input([fn])).html;
    expect(html).toContain('id="db-functions"');
    expect(html).toContain("DB の関数");
    expect(html).toContain("get_stock");
    expect(html).toContain("p_item_id integer");
    expect(html).toContain("stable");
    expect(html).toContain("SELECT &lt;1&gt;\n WHERE true");
    expect(html).not.toContain("SELECT <1>");
  });

  it("定義が無ければ章を出さない。ほかの章の見出しは変えない", () => {
    expect(buildDesignDocument(input([])).html).not.toContain("db-functions");
    expect(buildDesignDocument(input([defs[3]])).html).toContain("状態遷移・初期データ・要件・ジョブ");
  });
});
