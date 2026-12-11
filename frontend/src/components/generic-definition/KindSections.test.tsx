/**
 * 汎用定義の、種類ごとの入力欄 (#1499): 状態遷移・初期データ・非機能要件・ジョブ。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { GenericDefinition } from "../../types/v3/generic-definition";

vi.mock("../../hooks/useWorkspaceReferences", () => ({
  useWorkspaceReferences: () => ({
    screens: [], viewDefinitions: [], components: [], exceptionTypes: [], modelEndpoints: [], secrets: [], events: [],
    externalSystems: [{ id: "workerApi", name: "ワーカー" }],
    tables: [{ id: "t1", name: "店舗", physicalName: "stores", columns: [{ physicalName: "store_code", name: "コード", primaryKey: false, notNull: true }] }],
    processFlows: [{ id: "f1", name: "出荷", kind: "screen" }],
  }),
}));
import { KindSections } from "./KindSections";

function Host({ initial }: { initial: GenericDefinition }) {
  const [def, setDef] = useState(initial);
  return (
    <>
      <KindSections def={def} updateDef={(fn) => setDef((p) => fn(p))} renderIssues={() => null} />
      <pre data-testid="dump">{JSON.stringify(def)}</pre>
    </>
  );
}
const dump = (): GenericDefinition => JSON.parse(screen.getByTestId("dump").textContent ?? "{}") as GenericDefinition;
const base = (kind: GenericDefinition["kind"], extra: Partial<GenericDefinition> = {}): GenericDefinition => ({ kind, name: "X", purpose: "p", responsibilities: ["r"], targets: ["backend"], ...extra });

describe("KindSections", () => {
  afterEach(() => cleanup());

  it("ほかの種類では、何も出さない", () => {
    render(<Host initial={base("message")} />);
    expect(screen.queryByTestId("gd-add-state")).toBeNull();
  });

  it("状態遷移: 状態と遷移を足し、最初の状態は 1 つだけ選べ、遷移の元・先は状態から選ぶ", () => {
    render(<Host initial={base("state-machine")} />);
    fireEvent.click(screen.getByTestId("gd-add-state"));
    fireEvent.click(screen.getByTestId("gd-add-state"));
    fireEvent.change(screen.getByLabelText("状態 1 の名前"), { target: { value: "A" } });
    fireEvent.change(screen.getByLabelText("状態 2 の名前"), { target: { value: "B" } });
    fireEvent.change(screen.getByLabelText("状態 1 の呼び名"), { target: { value: "はじめ" } });
    fireEvent.click(screen.getByLabelText("状態 1 は最初の状態"));
    fireEvent.click(screen.getByLabelText("状態 2 は最初の状態"));
    expect(dump().states).toEqual([{ name: "A", label: "はじめ" }, { name: "B", initial: true }]);
    fireEvent.click(screen.getByLabelText("状態 2 は終わりの状態"));
    expect(dump().states?.[1]).toEqual({ name: "B", initial: true, final: true });

    fireEvent.click(screen.getByTestId("gd-add-transition"));
    fireEvent.change(screen.getByLabelText("遷移 1 の元の状態"), { target: { value: "A" } });
    fireEvent.change(screen.getByLabelText("遷移 1 の先の状態"), { target: { value: "B" } });
    fireEvent.change(screen.getByLabelText("遷移 1 の契機"), { target: { value: "進める" } });
    fireEvent.change(screen.getByLabelText("遷移 1 の処理フロー"), { target: { value: "f1" } });
    expect(dump().transitions).toEqual([{ from: "A", to: "B", trigger: "進める", processFlowId: "f1" }]);
    // 元の選びには、定義にある状態だけが並ぶ
    const opts = within(screen.getByLabelText("遷移 1 の元の状態")).getAllByRole("option").map((o) => o.textContent);
    expect(opts).toEqual(["（選ぶ）", "はじめ (A)", "B"]);
    // 状態を消しても、遷移は残り、定義にない状態として見える
    fireEvent.click(screen.getAllByRole("button", { name: "削除" })[0]);
    expect(within(screen.getByLabelText("遷移 1 の元の状態")).getByRole("option", { name: "A (定義にない状態)" })).toBeTruthy();
  });

  it("状態遷移: 遷移の「条件の式」(#1646) を書け、空にすると欄が消える", () => {
    render(<Host initial={base("state-machine", { states: [{ name: "A", initial: true }, { name: "B", final: true }], transitions: [{ from: "A", to: "B", trigger: "進める", guard: "数がある" }] })} />);
    fireEvent.change(screen.getByLabelText("遷移 1 の条件の式"), { target: { value: "@row.qty > 0" } });
    expect(dump().transitions).toEqual([{ from: "A", to: "B", trigger: "進める", guard: "数がある", guardExpression: "@row.qty > 0" }]);
    fireEvent.change(screen.getByLabelText("遷移 1 の条件の式"), { target: { value: "" } });
    expect(dump().transitions).toEqual([{ from: "A", to: "B", trigger: "進める", guard: "数がある" }]);
  });

  it("状態遷移: 「作るときに使える」の印 (#1644)。最初の状態は印が付いた形で変えられず、最初の状態にすると印は外れる", () => {
    render(<Host initial={{ ...base("state-machine"), states: [{ name: "Draft", initial: true }, { name: "Ready" }, { name: "Done", final: true }] } as never} />);
    expect((screen.getByLabelText("状態 1 は作るときに使える状態") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("状態 1 は作るときに使える状態") as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("状態 2 は作るときに使える状態"));
    expect(dump().states?.[1]).toEqual({ name: "Ready", creatable: true });
    fireEvent.click(screen.getByLabelText("状態 2 は作るときに使える状態"));
    expect(dump().states?.[1]).toEqual({ name: "Ready" });
    fireEvent.click(screen.getByLabelText("状態 2 は作るときに使える状態"));
    fireEvent.click(screen.getByLabelText("状態 2 は最初の状態"));
    expect(dump().states?.slice(0, 2)).toEqual([{ name: "Draft" }, { name: "Ready", initial: true }]);
  });

  it("初期データ: テーブルを選び、行を JSON で直せる。不正な JSON は反映しない", () => {
    render(<Host initial={base("seed-data")} />);
    fireEvent.change(screen.getByLabelText("対象のテーブル"), { target: { value: "t1" } });
    expect(screen.getByText(/store_code \*/)).toBeTruthy();
    const ta0 = screen.getByTestId("gd-seed-rows");
    fireEvent.change(ta0, { target: { value: '[{"store_code":"TOKYO"}]' } });
    fireEvent.blur(ta0);
    const ta = screen.getByTestId("gd-seed-rows"); // 反映すると、欄は作り直される
    expect(dump().tableId).toBe("t1");
    expect(dump().rows).toEqual([{ store_code: "TOKYO" }]);
    fireEvent.change(ta, { target: { value: "[{" } });
    fireEvent.blur(ta);
    expect(dump().rows).toEqual([{ store_code: "TOKYO" }]);
    expect(screen.getByTestId("gd-seed-error").textContent).toContain("JSON として読めません");
    expect((screen.getByTestId("gd-seed-rows") as HTMLTextAreaElement).value).toBe("[{"); // 書いた文字は残る
    fireEvent.change(ta, { target: { value: '["x"]' } });
    fireEvent.blur(ta);
    expect(dump().rows).toEqual([{ store_code: "TOKYO" }]);
    expect(screen.getByTestId("gd-seed-error").textContent).toContain("配列にしてください");
    fireEvent.change(screen.getByTestId("gd-seed-rows"), { target: { value: '[{"store_code":"OSAKA"}]' } });
    fireEvent.blur(screen.getByTestId("gd-seed-rows"));
    expect(screen.queryByTestId("gd-seed-error")).toBeNull();
    expect(dump().rows).toEqual([{ store_code: "OSAKA" }]);
  });

  it("状態の名前を変えると、その状態を指す遷移も追う。名前が空のまま最初の状態にしても、名前の欄は消えない", () => {
    render(<Host initial={base("state-machine", { states: [{ name: "A", initial: true }, { name: "B" }], transitions: [{ from: "A", to: "B", trigger: "t" }] })} />);
    fireEvent.change(screen.getByLabelText("状態 1 の名前"), { target: { value: "Start" } });
    expect(dump().transitions?.[0]).toMatchObject({ from: "Start", to: "B" });
    fireEvent.click(screen.getByTestId("gd-add-state"));
    fireEvent.click(screen.getByLabelText("状態 3 は最初の状態"));
    expect(dump().states?.[2]).toEqual({ name: "", initial: true });
    expect(dump().states?.[0]).toEqual({ name: "Start" });
  });

  it("目標値・実行の種類は、未設定のうちは空で見せる (入れた値だけが定義になる)", () => {
    render(<Host initial={base("requirement")} />);
    expect((screen.getByLabelText("比べ方") as HTMLSelectElement).value).toBe("");
    expect((screen.getByLabelText("目標値") as HTMLInputElement).value).toBe("");
    cleanup();
    render(<Host initial={base("job-definition")} />);
    expect((screen.getByLabelText("実行の種類") as HTMLSelectElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("実行の種類"), { target: { value: "interval" } });
    fireEvent.change(screen.getByLabelText("実行の式"), { target: { value: "PT15M" } });
    fireEvent.change(screen.getByLabelText("実行の種類"), { target: { value: "cron" } });
    expect(dump().schedule).toEqual({ kind: "cron" }); // 種類を変えたら、前の式は消える
  });

  it("ジョブ: 起動のとき (#1633) は式とタイムゾーンを出さない", () => {
    render(<Host initial={base("job-definition")} />);
    fireEvent.change(screen.getByLabelText("実行の種類"), { target: { value: "cron" } });
    fireEvent.change(screen.getByLabelText("タイムゾーン"), { target: { value: "Asia/Tokyo" } });
    fireEvent.change(screen.getByLabelText("実行の種類"), { target: { value: "startup" } }); // 隠れるタイムゾーンも消える
    expect(screen.queryByLabelText("実行の式")).toBeNull();
    expect(screen.queryByLabelText("タイムゾーン")).toBeNull();
    expect(screen.getByText(/アプリが起動したときに 1 度だけ動きます/)).toBeTruthy();
    expect(dump().schedule).toEqual({ kind: "startup" });
  });

  it("ジョブ: 流れを受ける (#1632) — つなぐ先・道・出来事ごとの処理フローを入れ、種類を変えると流れの項目は消える", () => {
    render(<Host initial={base("job-definition")} />);
    fireEvent.change(screen.getByLabelText("実行の種類"), { target: { value: "stream" } });
    expect(screen.queryByLabelText("実行の式")).toBeNull();
    fireEvent.change(screen.getByLabelText("つなぐ先の外部システム"), { target: { value: "workerApi" } });
    fireEvent.change(screen.getByLabelText("流れの道"), { target: { value: "/v1/events/stream" } });
    fireEvent.click(screen.getByTestId("gd-add-stream-event"));
    fireEvent.change(screen.getByLabelText("出来事の名前 1"), { target: { value: "task.completed" } });
    fireEvent.change(screen.getByLabelText("出来事の処理フロー 1"), { target: { value: "f1" } });
    fireEvent.click(screen.getByTestId("gd-add-stream-event"));
    expect(dump().schedule).toEqual({ kind: "stream", systemRef: "workerApi", path: "/v1/events/stream", events: [{ event: "task.completed", processFlowId: "f1" }, { event: "", processFlowId: "" }] });
    fireEvent.click(screen.getByLabelText("出来事 2 を削除"));
    expect(dump().schedule?.events).toEqual([{ event: "task.completed", processFlowId: "f1" }]);
    fireEvent.change(screen.getByLabelText("実行の種類"), { target: { value: "manual" } });
    expect(dump().schedule).toEqual({ kind: "manual" });
  });

  it("非機能要件: 目標値を入れる", () => {
    render(<Host initial={base("requirement")} />);
    fireEvent.change(screen.getByLabelText("測るもの"), { target: { value: "応答時間" } });
    fireEvent.change(screen.getByLabelText("比べ方"), { target: { value: "<" } });
    fireEvent.change(screen.getByLabelText("目標値"), { target: { value: "300" } });
    fireEvent.change(screen.getByLabelText("単位"), { target: { value: "ms" } });
    fireEvent.change(screen.getByLabelText("対象の処理フロー"), { target: { value: "f1" } });
    expect(dump().measure).toEqual({ metric: "応答時間", operator: "<", value: 300, unit: "ms" });
    expect(dump().processFlowId).toBe("f1");
    fireEvent.change(screen.getByLabelText("単位"), { target: { value: "" } });
    expect(dump().measure).not.toHaveProperty("unit", "ms");
  });

  it("ジョブ: 同時に動かさない組 (#1645) を入れ、空白は打った時点で除き、空にすると欄が外れる", () => {
    render(<Host initial={base("job-definition")} />);
    fireEvent.change(screen.getByLabelText("同時に動かさない組"), { target: { value: " card-state " } });
    expect(dump().exclusionGroup).toBe("card-state");
    fireEvent.change(screen.getByLabelText("同時に動かさない組"), { target: { value: "" } });
    expect("exclusionGroup" in dump()).toBe(false);
  });

  it("ジョブ: 時刻・タイムゾーン・再実行を入れる。回数を空にすると再実行の方針ごと外れる", () => {
    render(<Host initial={base("job-definition")} />);
    fireEvent.change(screen.getByLabelText("実行の種類"), { target: { value: "cron" } });
    fireEvent.change(screen.getByLabelText("実行の式"), { target: { value: "0 2 * * *" } });
    fireEvent.change(screen.getByLabelText("タイムゾーン"), { target: { value: "Asia/Tokyo" } });
    fireEvent.change(screen.getByLabelText("実行する処理フロー"), { target: { value: "f1" } });
    expect(screen.queryByLabelText("最大の試行の回数")).toBeNull(); // 再実行しないうちは、欄を出さない
    fireEvent.click(screen.getByLabelText("失敗したら再実行する"));
    fireEvent.change(screen.getByLabelText("最大の試行の回数"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("間隔の取り方"), { target: { value: "exponential" } });
    fireEvent.change(screen.getByLabelText("最初の間隔"), { target: { value: "60" } });
    expect(dump().schedule).toEqual({ kind: "cron", expression: "0 2 * * *", timezone: "Asia/Tokyo" });
    expect(dump().retry).toEqual({ maxAttempts: 3, backoff: "exponential", intervalSeconds: 60 });
    expect(dump().processFlowId).toBe("f1");
    // 回数を打ち直す途中で空にしても、再実行の方針は消えない。外すのは「失敗したら再実行する」のチェック
    fireEvent.change(screen.getByLabelText("最大の試行の回数"), { target: { value: "" } });
    expect(dump().retry).toEqual({ maxAttempts: 3, backoff: "exponential", intervalSeconds: 60 });
    fireEvent.click(screen.getByLabelText("失敗したら再実行する"));
    expect(dump().retry).toBeUndefined();
    expect(screen.queryByLabelText("最大の試行の回数")).toBeNull();
    fireEvent.click(screen.getByLabelText("失敗したら再実行する"));
    expect(dump().retry).toEqual({ maxAttempts: 3 });
  });
});

describe("KindSections: DB の関数 (db-function、#1687)", () => {
  afterEach(() => cleanup());
  const fnBase = (extra: Partial<GenericDefinition> = {}): GenericDefinition => base("db-function", { name: "get_stock", ...extra });

  it("引数を足す・直す・並べ替える・消す", () => {
    render(<Host initial={fnBase()} />);
    expect(screen.queryByLabelText("引数 1 の名前")).toBeNull();
    fireEvent.click(screen.getByTestId("gd-add-param"));
    fireEvent.click(screen.getByTestId("gd-add-param"));
    fireEvent.change(screen.getByLabelText("引数 1 の名前"), { target: { value: "p_item_id" } });
    fireEvent.change(screen.getByLabelText("引数 1 の型"), { target: { value: "integer" } });
    fireEvent.change(screen.getByLabelText("引数 2 の名前"), { target: { value: "p_at" } });
    fireEvent.change(screen.getByLabelText("引数 2 の型"), { target: { value: "timestamptz" } });
    expect((dump() as { params?: unknown }).params).toEqual([{ name: "p_item_id", type: "integer" }, { name: "p_at", type: "timestamptz" }]);
    fireEvent.click(screen.getByLabelText("引数 2 を上へ"));
    expect((dump() as { params?: unknown }).params).toEqual([{ name: "p_at", type: "timestamptz" }, { name: "p_item_id", type: "integer" }]);
    expect(screen.getByLabelText("引数 1 を上へ")).toBeDisabled();
    expect(screen.getByLabelText("引数 2 を下へ")).toBeDisabled();
    fireEvent.click(screen.getByLabelText("引数 1 を下へ"));
    expect((dump() as { params?: Array<{ name: string }> }).params?.[0].name).toBe("p_item_id");
    fireEvent.click(screen.getByLabelText("引数 1 を削除"));
    expect((dump() as { params?: unknown }).params).toEqual([{ name: "p_at", type: "timestamptz" }]);
    fireEvent.click(screen.getByLabelText("引数 1 を削除"));
    expect("params" in dump()).toBe(false); // 空の配列は残さない
  });

  it("返りの型・印・言語・説明を入れる。印と言語は、決められた中から選ぶ", () => {
    render(<Host initial={fnBase()} />);
    fireEvent.change(screen.getByLabelText("返りの型"), { target: { value: "setof record" } });
    fireEvent.change(screen.getByLabelText("関数の印 (volatility)"), { target: { value: "immutable" } });
    fireEvent.change(screen.getByLabelText("関数の言語"), { target: { value: "plpgsql" } });
    fireEvent.change(screen.getByLabelText("関数の説明"), { target: { value: "在庫を数える" } });
    const d = dump() as GenericDefinition & Record<string, unknown>;
    expect(d.returns).toBe("setof record");
    expect(d.volatility).toBe("immutable");
    expect(d.language).toBe("plpgsql");
    expect(d.description).toBe("在庫を数える");
    const opts = (label: string) => Array.from(screen.getByLabelText(label).querySelectorAll("option")).map((o) => o.getAttribute("value"));
    expect(opts("関数の印 (volatility)")).toEqual(["immutable", "stable", "volatile"]);
    expect(opts("関数の言語")).toEqual(["sql", "plpgsql"]);
    // 印・言語の既定 (volatile・sql) を選んでいる状態で見せる
    cleanup();
    render(<Host initial={fnBase()} />);
    expect((screen.getByLabelText("関数の印 (volatility)") as HTMLSelectElement).value).toBe("volatile");
    expect((screen.getByLabelText("関数の言語") as HTMLSelectElement).value).toBe("sql");
  });

  it("本体は複数行の欄。行の配列で書かれていれば配列のまま、文字列なら文字列のまま保存し、空にしても形を忘れない", () => {
    render(<Host initial={fnBase({ body: ["SELECT 1", "  FROM t"] } as never)} />);
    const area = screen.getByLabelText("関数の本体 (SQL)") as HTMLTextAreaElement;
    expect(area.tagName).toBe("TEXTAREA");
    expect(area.value).toBe("SELECT 1\n  FROM t");
    fireEvent.change(area, { target: { value: "SELECT 2\n  FROM t" } });
    expect((dump() as { body?: unknown }).body).toEqual(["SELECT 2", "  FROM t"]);
    fireEvent.change(area, { target: { value: "" } });
    expect("body" in dump()).toBe(false);
    fireEvent.change(area, { target: { value: "SELECT 3\nFROM t" } });
    expect((dump() as { body?: unknown }).body).toEqual(["SELECT 3", "FROM t"]);
    cleanup();
    render(<Host initial={fnBase({ body: "SELECT 1" } as never)} />);
    fireEvent.change(screen.getByLabelText("関数の本体 (SQL)"), { target: { value: "SELECT 2\nFROM t" } });
    expect((dump() as { body?: unknown }).body).toBe("SELECT 2\nFROM t");
  });

  it("書き出す SQL の前提 (PostgreSQL・同名のオーバーロードは不可) を、画面の中で伝える", () => {
    render(<Host initial={fnBase()} />);
    expect(screen.getByTestId("gd-dbfn-note").textContent).toMatch(/PostgreSQL/);
    expect(screen.getByTestId("gd-dbfn-note").textContent).toMatch(/同じ名前/);
  });
});
