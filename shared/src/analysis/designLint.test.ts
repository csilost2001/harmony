/**
 * 設計の書き間違いの検査 (shared/src/analysis/designLint.ts)。以前は shared に試験の実行がなく、frontend/src/utils に置いていた (#1611 で shared へ移した)。
 */
import { describe, expect, it } from "vitest";
import { FIELD_PATH_RE } from "./issueText.js";
import { checkDesignLint, forbiddenExpressionSyntax, issueHint, jsInSql, settingExpressionName, unknownExpressionFunctions, type DesignDocInput } from "../index.js";

const base = (): DesignDocInput => ({
  project: { name: "t" },
  screens: [{ id: "s1", name: "画面1", items: [{ id: "i1" }, { id: "i2" }] }],
  tables: [
    { id: "customers", name: "顧客", physicalName: "customers", columns: [{ id: "c-id", physicalName: "id", dataType: "BIGINT", primaryKey: true }, { id: "c-code", physicalName: "code", dataType: "VARCHAR", length: 10 }] },
    { id: "orders", name: "注文", physicalName: "orders",
      columns: [{ id: "o-id", physicalName: "id", dataType: "BIGINT", primaryKey: true }, { id: "o-cust", physicalName: "customer_id", dataType: "BIGINT" }, { id: "o-amount", physicalName: "amount", dataType: "DECIMAL", length: 12, scale: 0 }],
      indexes: [{ physicalName: "idx_orders_customer", columns: [{ columnId: "o-cust" }] }],
      constraints: [{ id: "fk", kind: "foreignKey", columnIds: ["o-cust"], referencedTableId: "customers", referencedColumnIds: ["c-id"] }] },
  ],
  flows: [{
    meta: { id: "f1", name: "処理1" },
    actions: [{ id: "a1", inputs: [{ name: "orderId" }], steps: [
      { id: "s-1", kind: "dbAccess", tableId: "orders", sql: "SELECT COALESCE(amount, 0) AS amount FROM orders WHERE id = @inputs.orderId AND note <> 'a => b'" },
      { id: "s-2", kind: "compute", expression: "Math.floor(@rows.map(r => r.amount).length * 1.1) + @fn.tax(@rows[0].amount)" },
      { id: "s-3", kind: "branch", branches: [{ id: "b", code: "A", condition: { kind: "expression", expression: "@amount > 0" }, steps: [{ id: "s-4", kind: "return", bodyExpression: "{ at: @now + duration('P1D') }" }] }] },
    ] }],
  }],
} as unknown as DesignDocInput);

const msgs = (i: DesignDocInput) => checkDesignLint(i).map((x) => `${x.severity}|${x.section}|${(x.detail ?? x.message)}`).join("\n");
type AnyFlow = { actions: Array<{ inputs: Array<{ name: string }>; steps: Array<Record<string, any>> }> };
const flowOf = (i: DesignDocInput) => i.flows[0] as unknown as AnyFlow;
type AnyTable = { columns: Array<Record<string, unknown>>; indexes?: Array<Record<string, unknown>>; constraints?: Array<Record<string, unknown>> };
const tableOf = (i: DesignDocInput, n: number) => i.tables[n] as unknown as AnyTable;

describe("checkDesignLint (設計の書き間違い)", () => {
  it("整った設計は 0 件 (SQL の中の SQL の関数・文字列の中の矢印・Math・@fn・一覧の関数・duration は指摘しない)", () => {
    expect(checkDesignLint(base())).toEqual([]);
  });

  it("桁数のない DECIMAL / NUMERIC を警告する (#1598)。桁数があれば出ない", () => {
    const i = base();
    tableOf(i, 1).columns.push({ id: "o-rate", physicalName: "rate", dataType: "DECIMAL" }, { id: "o-r2", physicalName: "rate2", dataType: "NUMERIC" });
    const out = msgs(i);
    expect(out).toContain("warning|テーブル 注文|カラム「rate」の DECIMAL に桁数がありません");
    expect(out).toContain("カラム「rate2」の NUMERIC に桁数がありません");
    expect(out).not.toContain("「amount」");
    // length だけあって scale がない: DDL は DECIMAL(7, 2) にするので、これも丸まる。null も「書いていない」
    const j = base();
    tableOf(j, 1).columns.push({ id: "o-r3", physicalName: "rate3", dataType: "DECIMAL", length: 7 }, { id: "o-r4", physicalName: "rate4", dataType: "DECIMAL", length: null });
    expect(msgs(j)).toContain("カラム「rate3」の DECIMAL に小数の桁数 (scale) がありません。DDL では DECIMAL(7, 2) になり");
    expect(msgs(j)).toContain("カラム「rate4」の DECIMAL に桁数がありません");
  });

  it("外部キーの列と参照先の列: 型・長さの食い違い、列の数の食い違い", () => {
    const i = base();
    tableOf(i, 1).columns[1].dataType = "INTEGER";
    expect(msgs(i)).toContain("外部キーの列「customer_id」(INTEGER) と、参照先「customers.id」(BIGINT) の型が違います");

    const j = base();
    tableOf(j, 1).columns.push({ id: "o-code", physicalName: "customer_code", dataType: "VARCHAR", length: 20 });
    tableOf(j, 1).constraints!.push({ id: "fk2", kind: "foreignKey", columnIds: ["o-code"], referencedTableId: "customers", referencedColumnIds: ["c-code"] });
    expect(msgs(j)).toContain("外部キーの列「customer_code」VARCHAR(20) と、参照先「customers.code」VARCHAR(10) の長さが違います");

    const k = base();
    tableOf(k, 1).constraints![0].columnIds = ["o-cust", "o-id"];
    expect(msgs(k)).toContain("列の数が、参照先と合っていません (2 列 → 1 列)");
  });

  it("索引: 同じ索引は警告、主キー・一意制約と同じ並びと、ほかの索引の先頭と同じ並びは info。一意の索引は残す", () => {
    const i = base();
    const t = tableOf(i, 1);
    t.indexes!.push(
      { physicalName: "idx_dup", columns: [{ columnId: "o-cust" }] },
      { physicalName: "idx_pk", columns: [{ columnId: "o-id" }] },
      { physicalName: "idx_long", columns: [{ columnId: "o-amount" }, { columnId: "o-cust" }] },
      { physicalName: "idx_short", columns: [{ columnId: "o-amount" }] },
      { physicalName: "idx_uq", columns: [{ columnId: "o-amount" }, { columnId: "o-id" }] },
    );
    t.constraints!.push({ id: "uq", kind: "unique", columnIds: ["o-amount", "o-id"] });
    const out = msgs(i);
    expect(out).toContain("warning|テーブル 注文|索引「idx_dup」は、索引「idx_orders_customer」と同じです (customer_id)");
    expect(out).toContain("info|テーブル 注文|索引「idx_pk」は、主キーと同じ列の並びです (id)");
    expect(out).toContain("info|テーブル 注文|索引「idx_uq」は、一意制約と同じ列の並びです (amount, id)");
    // 代用先は、制約の索引を先に選ぶ (要らないと指摘した索引 idx_uq を代用先にしない)
    expect(out).toContain("info|テーブル 注文|索引「idx_short」(amount) は、一意制約 (amount, id) の先頭の並びと同じです");
    // 一意の索引は、ほかの索引の先頭と同じでも、制約の役目があるので指摘しない
    const j = base();
    tableOf(j, 1).indexes = [{ physicalName: "uq_short", unique: true, columns: [{ columnId: "o-cust" }] }, { physicalName: "idx_long", columns: [{ columnId: "o-cust" }, { columnId: "o-amount" }] }];
    expect(checkDesignLint(j)).toEqual([]);
    // 制約が無ければ、長い索引が代用先
    const k = base();
    tableOf(k, 1).indexes = [{ physicalName: "idx_a", columns: [{ columnId: "o-amount" }] }, { physicalName: "idx_ab", columns: [{ columnId: "o-amount" }, { columnId: "o-cust" }] }];
    expect(msgs(k)).toContain("索引「idx_a」(amount) は、索引「idx_ab」(amount, customer_id) の先頭の並びと同じです。長い方で代用できます");
  });

  it("索引: 部分索引 (where)・方式 (method)・並び順が違うものは、別の索引として扱う (消すと役目が失われる)", () => {
    const set = (indexes: Array<Record<string, unknown>>, constraints: Array<Record<string, unknown>> = []) => {
      const i = base();
      tableOf(i, 1).indexes = indexes;
      tableOf(i, 1).constraints!.push(...constraints);
      return checkDesignLint(i).map((x) => `${x.severity}|${(x.detail ?? x.message)}`);
    };
    const c = (id: string, order?: string) => ({ columnId: id, ...(order ? { order } : {}) });
    // 部分一意索引と、ふつうの索引
    expect(set([{ physicalName: "idx_c", columns: [c("o-cust")] }, { physicalName: "uq_c_live", unique: true, where: "deleted_at IS NULL", columns: [c("o-cust")] }])).toEqual([]);
    // 方式が違う
    expect(set([{ physicalName: "idx_bt", method: "btree", columns: [c("o-cust")] }, { physicalName: "idx_gin", method: "gin", columns: [c("o-cust")] }])).toEqual([]);
    // 複数列で並び順が違う
    expect(set([{ physicalName: "idx_1", columns: [c("o-cust"), c("o-amount")] }, { physicalName: "idx_2", columns: [c("o-cust"), c("o-amount", "desc")] }])).toEqual([]);
    // 部分一意索引と、同じ列の一意制約
    expect(set([{ physicalName: "uq_live", unique: true, where: "x", columns: [c("o-cust")] }], [{ id: "uq", kind: "unique", columnIds: ["o-cust"] }])).toEqual([]);
    // 部分索引は、代用先にも、代用される側にもしない
    expect(set([{ physicalName: "idx_a", columns: [c("o-cust")] }, { physicalName: "idx_ab_open", where: "status = 'open'", columns: [c("o-cust"), c("o-amount")] }])).toEqual([]);
    expect(set([{ physicalName: "idx_a_open", where: "x", columns: [c("o-cust")] }, { physicalName: "idx_ab", columns: [c("o-cust"), c("o-amount")] }])).toEqual([]);
    // 一意の索引と、同じ形の一意でない索引: 「どちらか」ではなく、一意でない方が要らない
    const mixed = set([{ physicalName: "uq_c", unique: true, columns: [c("o-cust")] }, { physicalName: "idx_c", columns: [c("o-cust")] }]);
    expect(mixed).toEqual(["info|索引「idx_c」は、一意の索引「uq_c」と同じ列の並びです (customer_id)。一意の索引で代用できるので、要りません"]);
    // 1 列だけなら、昇順と降順は同じに使える
    expect(set([{ physicalName: "idx_asc", columns: [c("o-cust")] }, { physicalName: "idx_desc", columns: [c("o-cust", "desc")] }]).join()).toContain("索引「idx_desc」は、索引「idx_asc」と同じです");
  });

  it("名前の重複: 表示名 (同じ種類の中)・テーブルとカラムの物理名・画面項目の ID", () => {
    const i = base();
    (i.screens as unknown as Array<Record<string, unknown>>).push({ id: "s2", name: "画面1", items: [{ id: "x" }, { id: "x" }] });
    (i.tables as unknown as Array<Record<string, unknown>>).push({ id: "orders2", name: "注文", physicalName: "ORDERS", columns: [{ id: "a", physicalName: "id" }, { id: "b", physicalName: "ID" }] });
    (i.flows as unknown as Array<Record<string, unknown>>).push({ meta: { id: "f2", name: "処理1" }, actions: [] });
    const out = msgs(i);
    expect(out).toContain("画面の名前「画面1」が 2 件にあります (s1、s2)");
    expect(out).toContain("処理フローの名前「処理1」が 2 件にあります (f1、f2)");
    expect(out).toContain("テーブルの名前「注文」が 2 件にあります (orders、orders2)");
    expect(out).toContain("テーブルの物理名「orders」が 2 件にあります");
    expect(out).toContain("テーブルの物理名「orders」が 2 件にあります (orders、orders2)。大文字・小文字だけが違います");
    expect(out).toContain("カラムの物理名「id」が 2 回使われています (大文字・小文字だけが違います");
    expect(out).toContain("画面項目の ID「x」が 2 回使われています");
    // 種類が違えば、同じ名前でも指摘しない (画面「注文」とテーブル「注文」)
    const j = base();
    (j.screens[0] as unknown as Record<string, unknown>).name = "注文";
    expect(checkDesignLint(j)).toEqual([]);
  });

  it("式の欄の、式の言語にない関数を警告する (#1598)。SQL の関数には、SQL の側で書く案内を出す", () => {
    const i = base();
    const steps = flowOf(i).actions[0].steps;
    steps[1].expression = "COALESCE(@amount, 0) + round2(@x)";
    steps[2].branches[0].condition.expression = "Date(@at) > @now && new Date().toISOString() != ''";
    steps[2].branches[0].steps[0].bodyExpression = "{ label: 'COALESCE(a)', n: lower(@name) }";
    const out = msgs(i);
    expect(out).toContain("アクション a1 の工程 s-2: 式に、式の言語にない関数「COALESCE(」があります (expression)。SQL の関数は、DB アクセスの SQL の中だけで使えます");
    // 既定値の書き方は、括弧つきで案内する (括弧が無いと、あとに続く + などが「そうでないとき」の側に入って、計算結果が変わる)
    expect(out).toContain("式では、値が無いときの既定値は (@a != null ? @a : 既定値) と、括弧で囲んで書きます");
    expect(out.match(/既定値は \(/g)).toHaveLength(1); // lower( など、既定値と関係のない関数には出さない
    expect(out).toContain("関数「round2(」があります (expression)。使えるのは");
    expect(out).toContain("アクション a1 の工程 s-3: 式に、式の言語にない関数「Date(」があります (branches[0].condition.expression)");
    expect(out).toContain("アクション a1 の工程 s-4: 式に、式の言語にない関数「lower(」があります (bodyExpression)");
    // 文字列の値の中は、式ではない
    expect(out).not.toContain("工程 s-4: 式に、式の言語にない関数「COALESCE(」");
    // 道の中の工程を、道の持ち主の工程として二重に指摘しない
    expect(out.match(/関数「lower\(」/g)).toHaveLength(1);
  });

  it("入れ子の工程 (検証の ok / ng・失敗時の副作用) の式を、持ち主の工程と二重に指摘しない", () => {
    const i = base();
    flowOf(i).actions[0].steps.push(
      { id: "v", kind: "validation", inlineBranch: { ok: [{ id: "ok1", kind: "compute", expression: "foo(@orderId)" }], ng: [{ id: "ng1", kind: "compute", expression: "bar(@orderId)" }] } },
      { id: "e", kind: "externalSystem", errorHandling: { outcomes: { failure: { action: "abort", sideEffects: [{ id: "se1", kind: "compute", expression: "baz(@orderId)" }] } } } },
    );
    const out = checkDesignLint(i).map((x) => (x.detail ?? x.message));
    for (const fn of ["foo", "bar", "baz"]) expect(out.filter((m) => m.includes(`関数「${fn}(」`)), fn).toHaveLength(1);
    expect(out.join("\n")).toContain("工程 ok1: 式に");
    expect(out.join("\n")).toContain("工程 se1: 式に"); // 失敗時の副作用は errorHandling.outcomes の下 (スキーマの場所)
  });

  it("式の言語ではない式 (外部の呼び出しの成功判定の regex / jsonpath / xpath) は見ない。引数の対応 (argumentMapping) の値は見る", () => {
    const i = base();
    flowOf(i).actions[0].steps.push(
      { id: "x1", kind: "externalSystem", successCriteria: [{ type: "xpath", expression: "count(//item) > 0" }, { type: "regex", expression: "^ok(\\d+)$" }] },
    );
    expect(checkDesignLint(i)).toEqual([]);
    flowOf(i).actions[0].steps.push({ id: "x2", kind: "commonProcess", refId: "f1", argumentMapping: { orderId: "toInt(@orderId)", note: "@orderId" }, idempotencyKey: "order-@orderId" });
    const out = msgs(i);
    expect(out).toContain("工程 x2: 式に、式の言語にない関数「toInt(」があります (argumentMapping.orderId)");
    expect(out.match(/式の言語にない関数/g)).toHaveLength(1);
  });

  it("人向けの自由記述 (validation の conditions・説明) は、式として見ない", () => {
    const i = base();
    flowOf(i).actions[0].steps.push({ id: "s-9", kind: "validation", conditions: "数量は SUM(明細) 以下 (上限は max(…) を参照)", description: "check(必須)", rules: [{ field: "orderId", type: "required" }] });
    expect(checkDesignLint(i)).toEqual([]);
  });

  it("Claude を呼ぶ AI の工程に temperature / topP / topK があると警告する。effort・maxTokens・OpenAI 互換は警告しない", () => {
    const i = base();
    const f = i.flows[0] as unknown as { context?: unknown };
    f.context = { catalogs: { modelEndpoints: {
      claude: { provider: "anthropic", model: "claude-opus-5-6", defaults: { topK: 40, maxTokens: 16000 } },
      local: { provider: "openai", model: "gpt-4o", defaults: { temperature: 0.2 } },
    } } };
    flowOf(i).actions[0].steps.push(
      { id: "s-7", kind: "aiCall", modelRef: "claude", messages: [], parameters: { temperature: 0.2, effort: "low" } },
      { id: "s-8", kind: "aiCall", modelRef: "local", messages: [], parameters: { temperature: 0.5 } },
    );
    const out = msgs(i);
    expect(out).toContain("アクション a1 の工程 s-7: Claude に送られない推論パラメータ (parameters.temperature・modelEndpoints.claude.defaults.topK) があります");
    expect(out.match(/Claude に送られない/g)).toHaveLength(1);
    const human = checkDesignLint(i).find((x) => /Claude に送られない/.test(x.detail ?? x.message))!.message;
    expect(human).toContain("工程の「呼び出しの設定」の temperature・モデルの目録「claude」の既定の topK");
    expect(human).not.toMatch(FIELD_PATH_RE);
    for (const x of checkDesignLint(i).filter((y) => /Claude に送られない/.test(y.detail ?? y.message))) expect(issueHint(x)).toContain("effort");
    // プロジェクト共通の目録の endpoint も見る。消せば指摘は無い
    const j = base();
    j.projectCatalogs = { modelEndpoints: { claude: { provider: "anthropic", model: "claude-haiku-5-5", defaults: { temperature: 0 } } } };
    flowOf(j).actions[0].steps.push({ id: "s-7", kind: "aiCall", modelRef: "claude", messages: [], parameters: { effort: "low", maxTokens: 16000 } });
    expect(msgs(j)).toContain("modelEndpoints.claude.defaults.temperature) があります");
    expect(msgs(j)).toContain("目録 (modelEndpoints.claude.defaults) から消してください");
    const onlyCatalog = checkDesignLint(j).find((x) => /Claude に送られない/.test(x.detail ?? x.message));
    expect(onlyCatalog?.location?.field).toBeUndefined();
    expect(checkDesignLint(i).find((x) => /Claude に送られない/.test(x.detail ?? x.message))?.location?.field).toBe("parameters");
    (j.projectCatalogs.modelEndpoints as Record<string, { defaults: unknown }>).claude.defaults = { maxTokens: 16000 };
    expect(checkDesignLint(j)).toEqual([]);
  });

  it("SQL の中の JavaScript の式を警告する (#1598)。PostgreSQL の名前つき引数 (=>) は、正しい SQL", () => {
    const i = base();
    flowOf(i).actions[0].steps[0].sql = "SELECT * FROM orders WHERE account_id IN (@inputs.items.map(i => i.accountId)) -- @inputs.orderId";
    expect(msgs(i)).toContain("アクション a1 の工程 s-1: SQL の中に JavaScript の式 (.map() があります");
    expect(jsInSql("SELECT 1 -- x.map(y)\n/* x.filter(y) */ FROM t WHERE a = 'x.map(y)'")).toBeNull();
    expect(jsInSql("SELECT * FROM t WHERE id IN (@ids.filter (x => x > 0))")).toBe(".filter (");
    expect(jsInSql("SELECT a >= 1, b <= 2 FROM t")).toBeNull();
    expect(jsInSql("SELECT make_interval(days => @x) FROM t")).toBeNull();
    // 文字列の値の中の -- は、コメントの始まりではない (あとに続く式を見逃さない)
    expect(jsInSql("SELECT '--' AS sep, @ids.map(x => x) FROM t")).toBe(".map(");
    // SQL の '' (引用符の書き方) をまたいでも、値の終わりを取り違えない
    expect(jsInSql("SELECT 'it''s x.map(y)' FROM t")).toBeNull();
  });

  it("どの工程からも読まれていない入力を、入力ごとに info で知らせる。@inputs をまるごと渡すとき・工程が無いときは見ない", () => {
    const i = base();
    flowOf(i).actions[0].inputs.push({ name: "memo" }, { name: "order" });
    const out = msgs(i);
    expect(out).toContain("info|処理フロー 処理1|アクション a1 の入力「memo」は、どの工程からも読まれていません");
    expect(out).toContain("アクション a1 の入力「order」は、どの工程からも読まれていません");
    expect(out).not.toContain("入力「orderId」");
    const j = base();
    flowOf(j).actions[0].inputs.push({ name: "memo" });
    flowOf(j).actions[0].steps.push({ id: "s-8", kind: "commonProcess", refId: "x", argumentMapping: { all: "@inputs" } });
    expect(checkDesignLint(j)).toEqual([]);
    const k = base();
    flowOf(k).actions[0].steps = [];
    expect(checkDesignLint(k)).toEqual([]);
  });

  it("入力の読み方: 検証の rules[].field (@ なし)・@inputs['名前']・@名前 も、読んでいると数える", () => {
    const i = base();
    flowOf(i).actions[0].inputs.push({ name: "agree" }, { name: "address" }, { name: "tags" }, { name: "plain" }, { name: "quoted" }, { name: "dq" });
    flowOf(i).actions[0].steps.push(
      { id: "v", kind: "validation", rules: [{ field: "agree", type: "required" }, { field: "inputs.address.zip", type: "required" }, { field: "tags[0]", type: "required" }] },
      { id: "c", kind: "compute", expression: "@plain + @inputs['quoted'] + @inputs[\"dq\"]" },
    );
    expect(checkDesignLint(i)).toEqual([]);
    // 名前の一部が同じだけの別の入力は、読んでいると数えない
    flowOf(i).actions[0].inputs.push({ name: "agr" });
    expect(msgs(i)).toContain("入力「agr」は、どの工程からも読まれていません");
  });

  it("unknownExpressionFunctions: 前に . @ の付く呼び出し・語は関数として数えない", () => {
    expect(unknownExpressionFunctions("@managerOf(@id) && @items.some(i => i.q > 0) && Math.max(1, 2) > 0 && typeof (@x) == 'string'")).toEqual([]);
    expect(unknownExpressionFunctions("parseInt(@a) + parseInt(@b) + Number (@c)")).toEqual(["parseInt", "Number"]);
  });

  it("警告には、直し方の案内 (hint) が付く", () => {
    const i = base();
    tableOf(i, 1).columns.push({ id: "o-rate", physicalName: "rate", dataType: "DECIMAL" }, { id: "o-dup", physicalName: "RATE", dataType: "DECIMAL", length: 5, scale: 4 });
    tableOf(i, 1).columns[1].dataType = "INTEGER";
    tableOf(i, 1).indexes!.push({ physicalName: "idx_dup", columns: [{ columnId: "o-cust" }] });
    (i.screens as unknown as Array<Record<string, unknown>>).push({ id: "s2", name: "画面1", items: [{ id: "x" }, { id: "x" }] });
    (i.tables as unknown as Array<Record<string, unknown>>).push({ id: "orders2", name: "注文2", physicalName: "orders", columns: [] });
    const steps = flowOf(i).actions[0].steps;
    steps[0].sql = "SELECT * FROM t WHERE id IN (@ids.map(x => x))";
    steps[1].expression = "COALESCE(@a, 0)";
    flowOf(i).actions[0].inputs.push({ name: "memo" });
    const issues = checkDesignLint(i);
    expect(issues.length).toBeGreaterThanOrEqual(10);
    for (const x of issues) expect(issueHint(x), (x.detail ?? x.message)).toBeTruthy();
  });
});

describe("設定の参照 @setting.<名前> (#1648)", () => {
  const withSettings = (expr: string): DesignDocInput => {
    const i = base();
    (i.tables as unknown[]).push({ id: "setting", name: "設定", physicalName: "setting", columns: [{ id: "s-key", physicalName: "key", dataType: "VARCHAR", length: 100 }, { id: "s-val", physicalName: "value", dataType: "TEXT" }] });
    (i as unknown as { genericDefinitions: unknown[] }).genericDefinitions = [{ kind: "seed-data", name: "SettingDefaults", tableId: "setting", rows: [{ key: "agent.propose.perCard", value: "3" }, { key: "retry.max", value: "3" }] }];
    flowOf(i).actions[0].steps.push({ id: "s-9", kind: "compute", expression: expr });
    return i;
  };

  it("名前の作り方: キーの . のあとの先頭を大文字にしてつなぐ", () => {
    expect(settingExpressionName("retry.max")).toBe("retryMax");
    expect(settingExpressionName("agent.propose.perCard")).toBe("agentProposePerCard");
    expect(settingExpressionName("usage.stop.fiveHourPct")).toBe("usageStopFiveHourPct");
    expect(settingExpressionName("single")).toBe("single");
  });

  it("キーから作れる名前は指摘しない", () => {
    expect(checkDesignLint(withSettings("@setting.agentProposePerCard + @setting.retryMax"))).toEqual([]);
  });

  it("キーに無い名前を警告し、近いキーを案内する", () => {
    const r = msgs(withSettings("@setting.proposePerCard + @setting.retryMax"));
    expect(r).toContain("warning|処理フロー 処理1|式の「@setting.proposePerCard」");
    expect(r).toContain("近いキー: 「agent.propose.perCard」→ @setting.agentProposePerCard");
    expect(r).not.toContain("retryMax」は");
  });

  it("状態遷移の条件の式 (#1646) の @setting も照らす。文字のリテラルの中の @setting は数えない (#1677 のレビュー)", () => {
    const i = withSettings("@setting.retryMax");
    (i.genericDefinitions as unknown[]).push({ kind: "state-machine", name: "S", transitions: [{ from: "A", to: "B", trigger: "t", guardExpression: "@setting.retryMax > 0 && @row.note != '@setting.notInCatalog' && @setting.typo == 1" }] });
    const r = msgs(i);
    expect(r).toContain("warning|状態遷移 S|条件の式の「@setting.typo」");
    expect(r).not.toContain("notInCatalog");
    expect(r).not.toContain("retryMax」");
  });

  it("省略できる参照 (@setting?.x) も突き合わせる", () => {
    expect(msgs(withSettings("@setting?.retryMx"))).toContain("warning|処理フロー 処理1|式の「@setting.retryMx」");
  });

  it("目録 (設定の seed-data) が無い設計では突き合わせない", () => {
    const i = base();
    flowOf(i).actions[0].steps.push({ id: "s-9", kind: "compute", expression: "@setting.anything" });
    expect(checkDesignLint(i)).toEqual([]);
  });
});

describe("関数の目録の食い違い (#1648。実装は 1 つ)", () => {
  const fns = (sig: string, returnType = "boolean") => ({ functions: { isAgent: { signature: sig, returnType, description: "" } } });
  const withCatalogs = (common: string | null, ...flowSigs: string[]): DesignDocInput => {
    const i = base();
    if (common) (i as unknown as { projectCatalogs: unknown }).projectCatalogs = fns(common);
    (i as unknown as { flows: unknown[] }).flows = flowSigs.map((sig, n) => ({ meta: { id: `f${n}`, name: `処理${n}` }, context: { catalogs: fns(sig) }, actions: [] }));
    return i;
  };
  const fnIssues = (i: DesignDocInput) => checkDesignLint(i).filter((x) => (x.detail ?? x.message).startsWith("関数の目録の")).map((x) => `${x.severity}|${x.section}`);

  it("プロジェクト共通の目録と処理フローの目録で signature が違えばエラー (引数の名前の違いは問わない)", () => {
    expect(fnIssues(withCatalogs("isAgent(identity: object): boolean", "isAgent(who: object): boolean", "isAgent(identity: Identity): boolean"))).toEqual(["error|処理フロー 処理1"]);
  });

  it("処理フローどうしで違えば警告 (1 つの名前に 1 回)", () => {
    expect(fnIssues(withCatalogs(null, "isAgent(identity: object): boolean", "isAgent(identity: Identity): boolean", "isAgent(identity: string): boolean"))).toEqual(["warning|処理フロー 処理1"]);
  });

  it("処理フローどうしの警告に、生成が使う signature (id の順で先の処理フロー) を出す (差し戻し 3 の 2)", () => {
    const i = withCatalogs(null, "isAgent(identity: object): boolean", "isAgent(identity: Identity): boolean");
    (i.flows as unknown as Array<{ meta: { id: string } }>)[0].meta.id = "z-late";
    const w = checkDesignLint(i).find((x) => (x.detail ?? x.message).startsWith("関数の目録の"));
    expect(w?.section).toBe("処理フロー 処理0");
    expect(w?.message).toContain("id の順で先の処理フロー「処理1」の signature (isAgent(identity: Identity): boolean) を使います");
    expect(w?.message).toContain("エラーに上げる予定");
  });

  it("返りの型の無い signature は、目録の returnType で比べる", () => {
    const i = withCatalogs(null, "isAgent(identity: object)", "isAgent(identity: object): boolean");
    expect(fnIssues(i)).toEqual([]);
  });
});

describe("入力の検証の書き方 (#1647)", () => {
  const withValidation = (step: Record<string, unknown>) => {
    const i = base();
    flowOf(i).actions[0].steps.push({ id: "v-1", kind: "validation", fieldErrorsVar: "fieldErrors", ...step });
    return i;
  };

  it("文章だけの検証を警告する", () => {
    const r = msgs(withValidation({ conditions: "題は 1〜200 文字" }));
    expect(r).toContain("warning|処理フロー 処理1|アクション a1 の工程 v-1: 入力の検証が文章だけです");
  });

  it("確かめる値の無い rules と、条件の無い custom を警告する", () => {
    const r = msgs(withValidation({ rules: [
      { field: "a", type: "regex" }, { field: "b", type: "maxLength" }, { field: "c", type: "range" }, { field: "d", type: "enum", values: [] }, { field: "e", type: "custom" },
    ] }));
    for (const f of ["a", "b", "c", "d", "e"]) expect(r).toContain(`欄「${f}」の`);
  });

  it("整った rules は指摘しない。custom の式が rules で書ける形なら案内する", () => {
    expect(checkDesignLint(withValidation({ rules: [
      { field: "a", type: "required" }, { field: "a", type: "maxLength", lengthRef: "@conv.limit.x" }, { field: "b", type: "range", minRef: "@conv.limit.y" },
      { field: "c", type: "custom", condition: "@inputs.c == null && @inputs.d == null" },
    ] }))).toEqual([]);
    const r = msgs(withValidation({ rules: [
      { field: "a", type: "custom", condition: "@inputs.a != null && @inputs.a.length > 200" },
      { field: "b", type: "custom", condition: "@inputs.b < 1" },
      { field: "c", type: "custom", condition: "@inputs.a != null && @inputs.c.length > 5" },
    ] }));
    expect(r).not.toContain("欄「c」の custom");
    expect(r).toContain("info|処理フロー 処理1|アクション a1 の工程 v-1: 欄「a」の custom の式は、rules の maxLength (欄「a」)");
    expect(r).toContain("rules の range (欄「b」)");
  });
});

describe("式の仕様 §5 (書けない書き方) の点検 (HM-335・#1619)", () => {
  const kinds = (e: string) => forbiddenExpressionSyntax(e);
  it("§5 の書き方を、種類ごとに見つける", () => {
    expect(kinds("@a === 1")).toEqual(["==="]);
    expect(kinds("@a !== 1")).toEqual(["!=="]);
    expect(kinds("@a = 1")).toEqual(["代入"]);
    expect(kinds("@a += 1")).toEqual(["代入"]);
    expect(kinds("@a -= 1")).toEqual(["代入"]);
    expect(kinds("@a ||= 1")).toEqual(["代入"]);
    expect(kinds("@a++")).toEqual(["++/--"]);
    expect(kinds("--@a")).toEqual(["++/--"]);
    expect(kinds("function (x) { return x }")).toContain("function");
    expect(kinds("const x = 1")).toContain("var/let/const");
    expect(kinds("let x")).toEqual(["var/let/const"]);
    expect(kinds("new Date()")).toEqual(["new/this", "グローバル"]);
    expect(kinds("this.x")).toEqual(["new/this"]);
    expect(kinds("JSON.stringify(@a)")).toEqual(["グローバル"]);
    expect(kinds("Object.keys(@a)")).toEqual(["グローバル"]);
    expect(kinds("@a.match(/^a+$/i)")).toEqual(["正規表現"]);
    expect(kinds("`a${@b}`")).toEqual(["テンプレート文字列"]);
    expect(kinds("{ ...@a, b: 1 }")).toEqual(["スプレッド"]);
    expect(kinds("@xs.map(x => ({ ...x, n: 1 }))")).toEqual(["スプレッド"]);
    expect(kinds("await @a")).toEqual(["async/await"]);
    expect(kinds("async () => 1")).toEqual(["async/await"]);
    expect(kinds("@a === 1 && { ...@b }")).toEqual(["===", "スプレッド"]);
  });
  it("書ける書き方は、見つけない: 比べる・矢印・三項・割り算・文字の値・参照の名前・Math・duration・メッセージの引数", () => {
    for (const ok of [
      "@a == 1 && @b != 2 && @c <= 3 && @d >= 4 && @e < 5 && @f > 6",
      "@items.filter(i => i.q >= 1).map(i => i.id)",
      "@a != null ? @a : 0",
      "(@a + @b) / 2 / @c",
      "@a / @b / 2",
      "Math.floor(@x * 0.1) + Math.max(1, 2) + duration('P1D')",
      "@var.action.txResult.committed == true",
      "@inputs.new == 1 && @order.this != null && @row.const == 1 && @x.function == 2",
      "{ Date: @a, JSON: 1, new: 2, let: 3 }",
      "'a === b' + \"x = 1\" + 'new Date()' + '...' + '`'",
      "@conv.msg.stockShortage(productName=@item.name, available=@stock)",
      "@a ? @conv.msg.x(code=@b.c) : @conv.msg.y",
      "order-@registeredOrder.id",
      "@a - -1 == @b",
      "@fn.now()",
    ]) expect(kinds(ok), ok).toEqual([]);
  });
  it("メッセージの引数の外の = は、代入として見つける。引数の中の式の書けない書き方も見つける", () => {
    expect(kinds("@x = @conv.msg.a(p=@b)")).toEqual(["代入"]);
    expect(kinds("@conv.msg.a(p=@b === 1)")).toEqual(["==="]);
    expect(kinds("@conv.msg.a(p={ ...@b })")).toEqual(["スプレッド"]);
  });
  it("設計の点検が、式の欄ごとに警告する (種類・欄・直し方つき)。SQL・人向けの文・文字の値の中は見ない。同じ欄の === と !== は 1 件", () => {
    const i = base();
    const steps = flowOf(i).actions[0].steps;
    steps[0].description = "SQL で a === b としない。... を使わない";
    steps[1].expression = "@rows.map(r => ({ ...r, ok: r.a === 1 && r.b !== 2 }))";
    steps[2].branches[0].condition.expression = "@amount === 0";
    steps[2].branches[0].steps[0].bodyExpression = "{ at: new Date().toISOString(), note: 'a === b' }";
    steps[2].branches[0].steps[0].runIf = "@x = 1";
    const out = msgs(i);
    expect(out).toContain("アクション a1 の工程 s-2: 式に、式の言語で書けない書き方「スプレッド」があります (expression)。スプレッド (...) は書けません。項目を名前で並べたオブジェクト");
    expect(out).toContain("アクション a1 の工程 s-2: 式に、式の言語で書けない書き方「===」があります (expression)。=== / !== は書けません。== / != を使ってください");
    expect(out.match(/工程 s-2: 式に、式の言語で書けない書き方「===」/g)).toHaveLength(1); // === と !== は、同じ欄で 1 件
    expect(out).toContain("工程 s-3: 式に、式の言語で書けない書き方「===」があります (branches[0].condition.expression)");
    expect(out).toContain("工程 s-4: 式に、式の言語で書けない書き方「new/this」があります (bodyExpression)");
    expect(out).toContain("工程 s-4: 式に、式の言語で書けない書き方「グローバル」があります (bodyExpression)。Math と duration 以外のグローバル");
    expect(out).toContain("工程 s-4: 式に、式の言語で書けない書き方「代入」があります (runIf)。代入 (=・+=・-= など) は書けません");
    expect(out).toContain("仕様: docs/spec/process-flow-expression-language.md §5");
    // 説明の文・SQL・文字の値は、式ではない
    expect(out).not.toContain("工程 s-1: 式に、式の言語で書けない書き方");
    expect(out.match(/書けない書き方「===」/g)).toHaveLength(2); // s-2 と s-3 (s-4 の文字の値の === は数えない)
    for (const x of checkDesignLint(i).filter((x) => (x.detail ?? x.message).includes("書けない書き方"))) expect(x.severity).toBe("warning");
  });
  it("書ける式だけの設計には、警告を出さない (基本の設計)", () => {
    expect(msgs(base())).not.toContain("書けない書き方");
  });
  it("直し方の案内 (issueHint) が付く", () => {
    const i = base();
    flowOf(i).actions[0].steps[1].expression = "@a === 1";
    const issue = checkDesignLint(i).find((x) => (x.detail ?? x.message).includes("書けない書き方"))!;
    expect(issueHint(issue)).toContain("§5");
  });
});


describe("画面の遷移の ID の重複 (#1827)", () => {
  const screens = [{ id: "cart", name: "カート" }, { id: "dashboard", name: "ダッシュボード" }] as DesignDocInput["screens"];
  it("同じ ID の遷移が 2 本あれば警告。画面の名前でどの遷移かを並べる", () => {
    const issues = checkDesignLint({ ...base(), screens, transitions: [
      { id: "cart--dashboard", sourceScreenId: "cart", targetScreenId: "dashboard", label: "枝 1" },
      { id: "cart--dashboard", sourceScreenId: "cart", targetScreenId: "dashboard", label: "枝 2" },
      { id: "dashboard--cart", sourceScreenId: "dashboard", targetScreenId: "cart" },
    ] });
    const dup = issues.filter((i) => i.message.includes("画面の遷移の ID"));
    expect(dup).toHaveLength(1);
    expect(dup[0]).toMatchObject({ severity: "warning", section: "画面フロー", ref: { kind: "screen", id: "cart" } });
    expect(dup[0].message).toContain("「cart--dashboard」が 2 本にあります (カート → ダッシュボード、カート → ダッシュボード)");
  });
  it("ID が違えば (同じ組の 2 本目は --2)、知らせない", () => {
    const issues = checkDesignLint({ ...base(), screens, transitions: [
      { id: "cart--dashboard", sourceScreenId: "cart", targetScreenId: "dashboard" },
      { id: "cart--dashboard--2", sourceScreenId: "cart", targetScreenId: "dashboard" },
    ] });
    expect(issues.filter((i) => i.message.includes("画面の遷移の ID"))).toEqual([]);
  });
});
