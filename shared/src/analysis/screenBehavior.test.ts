/**
 * 画面の動きと結びの点検 (#1768)。仕様 docs/spec/screen-unified-editor.md 2.3.3・5.1・5.3
 * U-9: 新しい点検 (info。ボタンの終わったらの 1 つだけ warning) と、同梱のサンプルの error / warning の件数が変わらない
 */
import { describe, expect, it } from "vitest";
import type { DesignDocInput, DocFlow, DocScreen, DocTable } from "../designDocument.js";
import { buildDesignDocument } from "../designDocument.js";
import { checkScreenBehavior, sqlColumnAssignments } from "./screenBehavior.js";
import { issueHint } from "./issueHints.js";
import { issueFieldKey, screenItemFieldTarget } from "../screenEditorTerms.js";
import { bundledSamples, type SampleFs } from "../__fixtures__/bundledSamples.js";
import { dropBrokenFlowParts } from "../flowWords.js";
import { sanitizeProcessFlow, sanitizeScreen, sanitizeTable } from "../sanitizeDesign.js";

const fs = (await import("node:fs" as string)) as SampleFs;

const customer: DocTable = {
  id: "customer", name: "顧客", physicalName: "customers",
  columns: [{ id: "c-id", physicalName: "id", primaryKey: true }, { id: "c-name", physicalName: "name", name: "氏名" }, { id: "c-kana", physicalName: "name_kana", name: "氏名カナ" }],
};
const history: DocTable = { id: "history", name: "履歴", physicalName: "histories", columns: [{ id: "h-name", physicalName: "name", name: "氏名" }] };

const flow = (id: string, name: string, steps: unknown[], actionId = "act-save"): DocFlow => ({ meta: { id, name }, actions: [{ id: actionId, description: "登録", steps: steps as never, inputs: [{ name: "customerName" }] }] });
const insertName = (col = "name") => ({ id: "s1", kind: "dbAccess", description: "", tableId: "customer", operation: "INSERT", sql: `INSERT INTO customers (${col}) VALUES (@customerName)` });

const screen = (over: Partial<DocScreen> = {}, nameItem: Record<string, unknown> = {}): DocScreen => ({
  id: "customer-edit", name: "顧客の登録",
  items: [
    { id: "customerName", label: "氏名", direction: "in", binding: { kind: "tableColumn", ref: { tableId: "customer", columnId: "c-name" } }, ...nameItem } as never,
    { id: "saveButton", label: "登録する", events: [{ id: "click", handlerFlowId: "customer-save", argumentMapping: { customerName: "@screen.customer-edit.item.customerName" } }] } as never,
  ],
  layout: { version: 1, nodes: [{ id: "customerName", type: "field", itemRef: "customerName" }, { id: "saveButton", type: "button", itemRef: "saveButton" }] },
  ...over,
});

const input = (screens: DocScreen[], flows: DocFlow[], extra: Partial<DesignDocInput> = {}): DesignDocInput => ({
  project: { name: "試験" }, screens: [...screens, { id: "customer-list", name: "顧客一覧" }, { id: "done", name: "登録完了" }], flows, tables: [customer, history], ...extra,
});
const messages = (i: DesignDocInput) => checkScreenBehavior(i).map((x) => `${x.severity}: ${(x.detail ?? x.message)}`);

describe("入力の項目の結び (5.3。どれも情報)", () => {
  it("押したときの処理が、結んだ列に書けば、何も出さない", () => {
    expect(messages(input([screen()], [flow("customer-save", "顧客を登録する", [insertName()])]))).toEqual([]);
  });

  it("(1) この画面から呼ぶ処理が、結んだ表に書かない", () => {
    expect(messages(input([screen()], [flow("customer-save", "顧客を登録する", [{ id: "s1", kind: "dbAccess", description: "", tableId: "history", operation: "INSERT", sql: "INSERT INTO histories (name) VALUES (@customerName)" }])]))).toEqual([
      "info: 項目「氏名」はテーブル「顧客」の列「氏名」に結ばれていますが、この画面から呼ぶ処理は、テーブル「顧客」に書いていません (binding)",
    ]);
    // イベントが 1 つも無い画面も同じ
    const noEvents = screen();
    noEvents.items = noEvents.items!.slice(0, 1);
    expect(messages(input([noEvents], []))).toHaveLength(1);
  });

  it("(1) 呼ぶ共通処理の中で書いていれば、書いているとみなす。読むだけ・消すだけは書いていない", () => {
    const common: DocFlow = { meta: { id: "common-save", name: "共通の保存" }, actions: [{ id: "a", steps: [insertName()] as never }] };
    expect(messages(input([screen()], [flow("customer-save", "顧客を登録する", [{ id: "s1", kind: "commonProcess", description: "", refId: "common-save" }]), common]))).toEqual([]);
    const readOnly = flow("customer-save", "顧客を登録する", [{ id: "s1", kind: "dbAccess", description: "", tableId: "customer", operation: "SELECT", sql: "SELECT * FROM customers" }]);
    expect(messages(input([screen()], [readOnly]))).toHaveLength(1);
  });

  it("(1) 1 つの表に結んだ入力の項目が 2 つ以上なら、表ごとに 1 件", () => {
    const s = screen();
    s.items!.push({ id: "kana", label: "カナ", direction: "in", binding: { kind: "tableColumn", ref: { tableId: "customer", columnId: "c-kana" } } } as never);
    expect(messages(input([s], []))).toEqual(["info: 項目「氏名」「カナ」はテーブル「顧客」の列に結ばれていますが、この画面から呼ぶ処理は、テーブル「顧客」に書いていません (binding)"]);
  });

  it("(2) 項目の値を、結びと違う列に書く。結んだ列にも書くなら出さない。読み取れない SQL は比べない", () => {
    expect(messages(input([screen()], [flow("customer-save", "顧客を登録する", [insertName("name_kana")])]))).toEqual([
      "info: 項目「氏名」の結び (顧客.氏名) と、処理「顧客を登録する」が書く列 (顧客.氏名カナ) が違います (binding)",
    ]);
    expect(messages(input([screen()], [flow("customer-save", "顧客を登録する", [{ ...insertName(), sql: "INSERT INTO customers (name, name_kana) VALUES (@customerName, @inputs.customerName)" }])]))).toEqual([]);
    expect(messages(input([screen()], [flow("customer-save", "顧客を登録する", [{ ...insertName(), sql: undefined, naturalQuery: "氏名カナに入れる" }])]))).toEqual([]);
    // 更新の SET も読む
    expect(messages(input([screen()], [flow("customer-save", "顧客を登録する", [{ ...insertName(), operation: "UPDATE", sql: "UPDATE customers SET name_kana = @customerName, updated_at = NOW() WHERE id = @id" }])]))).toHaveLength(1);
  });

  it("(3) ビューの列・計算式・カタログを入力の項目に結ぶ", () => {
    expect(messages(input([screen({}, { binding: { kind: "viewColumn", ref: { viewId: "v", columnId: "c" } } })], []))).toEqual([
      "info: 項目「氏名」は入力の項目ですが、ビューの列に結ばれています。ビューの列は読むだけなので、入力の保存先になりません (binding)",
    ]);
    expect(messages(input([screen({}, { binding: { kind: "expression", path: "a + b" } })], []))).toEqual([
      "info: 項目「氏名」は入力の項目ですが、計算式に結ばれています。入力の項目には使いません (値の出所と保存先が決まりません) (binding)",
    ]);
    expect(messages(input([screen({}, { binding: { kind: "catalog" } })], []))[0]).toContain("カタログに結ばれています");
  });

  it("表示・入力と表示の項目には、新しい知らせを出さない (今の意味を変えない)", () => {
    for (const direction of ["out", "both", undefined]) {
      expect(messages(input([screen({}, { direction })], [])), String(direction)).toEqual([]);
      expect(messages(input([screen({}, { direction, binding: { kind: "viewColumn" } })], [])), String(direction)).toEqual([]);
    }
  });

  it("結び先の表が無いときは、参照の点検に任せる (ここでは出さない)", () => {
    expect(messages(input([screen({}, { binding: { kind: "tableColumn", ref: { tableId: "nope", columnId: "x" } } })], []))).toEqual([]);
  });
});

describe("ボタンの「終わったら」(2.3.3)", () => {
  const withDest = (steps: unknown[], screenRef = "customer-list") => {
    const s = screen();
    (s.layout!.nodes[1] as { props?: unknown }).props = { label: "登録する", screenRef };
    return input([s], [flow("customer-save", "顧客を登録する", [insertName(), ...steps])]);
  };
  const legacy = "info: ボタン「登録する」は、押したときの処理 (処理フロー「顧客を登録する」) と行き先の画面「顧客一覧」の両方を持ちます。前の版では、この行き先の意味が決まっていませんでした。いまは処理が成功して終わったあとに移ると読みます (押す前に移すなら、イベントを外して「押したら移る画面」にします) (props.screenRef)";

  it("イベントと行き先の両方を持つボタンは、前の版で意味が決まっていなかったことを知らせる (情報)", () => {
    expect(messages(withDest([]))).toEqual([legacy]);
  });

  it("最上位の画面遷移が別の画面へ移る → 警告 (終わったらは使われない)", () => {
    expect(messages(withDest([{ id: "t", kind: "screenTransition", description: "", targetScreenId: "done" }]))).toEqual([
      legacy,
      "warning: ボタン「登録する」の終わったら (画面「顧客一覧」) は使われません。処理フロー「顧客を登録する」 › アクション「登録」が、必ず画面「登録完了」へ移ります (props.screenRef)",
    ]);
  });

  it("最上位の画面遷移が同じ画面 → 情報 (重なっています)", () => {
    expect(messages(withDest([{ id: "t", kind: "screenTransition", description: "", targetScreenId: "customer-list" }]))[1]).toBe(
      "info: ボタン「登録する」の終わったら (画面「顧客一覧」) と、処理フロー「顧客を登録する」 › アクション「登録」の画面遷移が重なっています (どちらも画面「顧客一覧」へ移ります) (props.screenRef)",
    );
  });

  it("画面遷移が分岐の中だけ → 情報 (道によって移る画面が違う)", () => {
    const branch = { id: "b", kind: "branch", description: "", branches: [{ id: "b1", code: "A", condition: { kind: "expression", expression: "@x" }, steps: [{ id: "t", kind: "screenTransition", description: "", targetScreenId: "done" }] }] };
    expect(messages(withDest([branch]))[1]).toBe(
      "info: ボタン「登録する」: 処理フロー「顧客を登録する」 › アクション「登録」の道によって、移る画面が違います (画面「登録完了」 / ボタンの終わったら 画面「顧客一覧」) (props.screenRef)",
    );
  });

  // まとめ役の確認の指摘 1: 条件つき・手前で終わるかもしれない画面遷移を「必ず移る」と言わない
  const tr = (target: string, extra: Record<string, unknown> = {}) => ({ id: `t-${target}`, kind: "screenTransition", description: "", targetScreenId: target, ...extra });
  const severities = (i: DesignDocInput) => checkScreenBehavior(i).filter((x) => !(x.detail ?? x.message).includes("両方を持ちます")).map((x) => `${x.severity}: ${/使われません|重なっています|道によって/.exec((x.detail ?? x.message))?.[0] ?? (x.detail ?? x.message)}`);

  it("最上位でも条件 (runIf) の付いた画面遷移は、通らない道があるので情報 (道によって)", () => {
    expect(severities(withDest([tr("done", { runIf: "@ok == true" })]))).toEqual(["info: 道によって"]);
  });

  it("手前に条件つきの return・中に return を含む分岐・jump があれば、最上位の画面遷移も情報", () => {
    const condReturn = { id: "r", kind: "return", description: "", responseId: "ok", runIf: "@x" };
    const branchReturn = { id: "b", kind: "branch", description: "", branches: [{ id: "b1", steps: [{ id: "r2", kind: "return", description: "", responseId: "ok" }] }] };
    const jump = { id: "j", kind: "jump", description: "", jumpTo: "x" };
    for (const pre of [condReturn, branchReturn, jump]) expect(severities(withDest([pre, tr("done")])), String(pre.kind)).toEqual(["info: 道によって"]);
  });

  it("手前に条件の無い return があれば、そのあとの画面遷移は通らないので見ない", () => {
    expect(severities(withDest([{ id: "r", kind: "return", description: "", responseId: "ok" }, tr("done")]))).toEqual([]);
  });

  it("条件の無い最上位の画面遷移は、条件つきの画面遷移のあとでも警告 (どの道も、そこで別の画面へ移る)", () => {
    expect(severities(withDest([tr("customer-list", { runIf: "@x" }), tr("done")]))).toEqual(["warning: 使われません"]);
  });

  it("物理名の無い列に結んだ項目は、書く列と比べない (書きかけの設計。例外にもならない)", () => {
    const noPhys = { ...customer, columns: customer.columns!.map((c) => (c.id === "c-name" ? { id: "c-name", name: "氏名" } as never : c)) };
    const i = { ...input([screen()], [flow("customer-save", "顧客を登録する", [insertName("name_kana")])]), tables: [noPhys, history] };
    expect(() => checkScreenBehavior(i)).not.toThrow();
    expect(messages(i)).toEqual([]);
    expect(() => buildDesignDocument(i)).not.toThrow();
  });

  it("最上位の取引の囲み (transactionScope) の本体の中の画面遷移は、最上位と同じに読む (分岐ではない)", () => {
    const scope = (steps: unknown[], extra: Record<string, unknown> = {}) => ({ id: "tx", kind: "transactionScope", description: "", steps, ...extra });
    expect(severities(withDest([scope([insertName(), tr("done")])]))).toEqual(["warning: 使われません"]);
    // 入れ子の取引の囲みも同じ。条件つきの囲み・中に条件つきの return があるときは、通らない道があるかもしれない
    expect(severities(withDest([scope([scope([tr("done")])])]))).toEqual(["warning: 使われません"]);
    expect(severities(withDest([scope([tr("done")], { runIf: "@x" })]))).toEqual(["info: 道によって"]);
    expect(severities(withDest([scope([{ id: "r", kind: "return", description: "", responseId: "ok", runIf: "@x" }, tr("done")])]))).toEqual(["info: 道によって"]);
    // 確定のあと (onCommit) の中は、通らない道があるかもしれない側
    expect(severities(withDest([scope([insertName()], { onCommit: [tr("done")] })]))).toEqual(["info: 道によって"]);
    // 囲みの中で条件の無い return があれば、そのあとの画面遷移は通らない
    expect(severities(withDest([scope([{ id: "r", kind: "return", description: "", responseId: "ok" }]), tr("done")]))).toEqual([]);
  });

  it("通らない道があるかもしれない画面遷移が、どれもボタンの行き先と同じなら、重なり (情報)", () => {
    expect(severities(withDest([tr("customer-list", { runIf: "@x" })]))).toEqual(["info: 重なっています"]);
  });

  it("イベントの無いボタン (押したら移る画面)・行き先の無いボタン・リンクには出さない", () => {
    const s = screen();
    s.items![1] = { id: "saveButton", label: "戻る" } as never;
    (s.layout!.nodes[1] as { props?: unknown }).props = { screenRef: "customer-list" };
    s.layout!.nodes.push({ id: "lnk", type: "link", props: { screenRef: "done" } });
    expect(messages(input([s], [flow("customer-save", "顧客を登録する", [insertName()])]))).toEqual([
      "info: 項目「氏名」はテーブル「顧客」の列「氏名」に結ばれていますが、この画面から呼ぶ処理は、テーブル「顧客」に書いていません (binding)",
    ]);
    const noDest = screen();
    expect(messages(input([noDest], [flow("customer-save", "顧客を登録する", [insertName(), { id: "t", kind: "screenTransition", description: "", targetScreenId: "done" }])]))).toEqual([]);
  });

  it("独自部品の中のボタンも見る", () => {
    const s = screen();
    s.layout!.nodes[1] = { id: "inst", type: "component", componentRef: "save-bar", args: { item: "saveButton" } };
    const defs = [{ id: "save-bar", label: "保存の帯", params: [{ id: "item", kind: "item", label: "ボタン" }], nodes: [{ id: "b", type: "button", itemRef: "{{item}}", props: { screenRef: "customer-list" } }] }];
    const msgs = messages(input([s], [flow("customer-save", "顧客を登録する", [insertName()])], { layoutComponents: defs as never }));
    expect(msgs.some((m) => m.includes("両方を持ちます"))).toBe(true);
  });
});

describe("文の終わりの欄のキーで、右の詳細の飛び先が引ける・直し方の案内が付く", () => {
  it("新しい点検の文すべて", () => {
    const branch = { id: "b", kind: "branch", description: "", branches: [{ id: "b1", steps: [{ id: "t2", kind: "screenTransition", description: "", targetScreenId: "done" }] }] };
    const cases: DesignDocInput[] = [];
    const s1 = screen(); (s1.layout!.nodes[1] as { props?: unknown }).props = { screenRef: "customer-list" };
    cases.push(input([s1], [flow("customer-save", "顧客を登録する", [insertName("name_kana"), { id: "t", kind: "screenTransition", description: "", targetScreenId: "done" }])]));
    cases.push(input([s1], [flow("customer-save", "顧客を登録する", [{ id: "t", kind: "screenTransition", description: "", targetScreenId: "customer-list" }])]));
    cases.push(input([s1], [flow("customer-save", "顧客を登録する", [insertName(), branch])]));
    cases.push(input([screen({}, { binding: { kind: "viewColumn" } })], []));
    const issues = cases.flatMap((c) => checkScreenBehavior(c));
    const kinds = new Set(issues.map((x) => (x.detail ?? x.message).replace(/「[^」]*」/g, "").slice(0, 12)));
    expect(kinds.size).toBeGreaterThanOrEqual(6);
    for (const x of issues) {
      expect(issueHint(x), (x.detail ?? x.message)).toBeTruthy();
      const key = issueFieldKey(x);
      expect(key, (x.detail ?? x.message)).toBeDefined();
      expect(screenItemFieldTarget(key).tab, (x.detail ?? x.message)).toBe(key === "binding" ? "data" : "behavior");
    }
  });
});

describe("SQL の列と値の組", () => {
  it("追加・更新を読む。読めない書き方は null", () => {
    expect(sqlColumnAssignments("INSERT INTO t (a, \"b\") VALUES (@x, COALESCE(@y, 'a,b'))")).toEqual([["a", "@x"], ["b", "COALESCE(@y, 'a,b')"]]);
    expect(sqlColumnAssignments("UPDATE t SET a = @x, t.b = (SELECT 1) WHERE id = @id")).toEqual([["a", "@x"], ["b", "(SELECT 1)"]]);
    expect(sqlColumnAssignments("INSERT INTO t SELECT * FROM u")).toBeNull();
    expect(sqlColumnAssignments("INSERT INTO t (a, b) VALUES (@x)")).toBeNull();
    expect(sqlColumnAssignments("WITH x AS (SELECT 1) INSERT INTO t (a) VALUES (1)")).toBeNull();
    expect(sqlColumnAssignments("")).toBeNull();
  });
});

describe("U-9 同梱のサンプル: 新しい点検の error / warning は 0 件。情報は次のとおり", () => {
  it("どのサンプルも警告・誤りを出さない", () => {
    const infos: string[] = [];
    for (const s of bundledSamples(fs)) {
      const comps = (s.file("layout-components.json") as { components?: unknown[] } | undefined)?.components ?? [];
      const i: DesignDocInput = {
        project: { name: s.name },
        screens: s.dir("screens").map((f) => f.data as unknown as DocScreen),
        flows: s.dir("process-flows").map((f) => f.data as unknown as DocFlow),
        tables: s.dir("tables").map((f) => f.data as unknown as DocTable),
        layoutComponents: comps as never,
      };
      const issues = checkScreenBehavior(i);
      expect(issues.filter((x) => x.severity !== "info"), s.name).toEqual([]);
      for (const x of issues) infos.push(`${s.name} / ${x.section}: ${(x.detail ?? x.message)}`);
    }
    // 列に結んだ入力の項目は 6 件 (english-learning と -tailwind の「プロフィール/設定」の 3 件ずつ)。この画面には保存のイベントが無い
    expect(infos).toEqual([
      "english-learning / 画面 プロフィール/設定: 項目「表示名」「目標 CEFR レベル」「興味分野」はテーブル「ユーザー」の列に結ばれていますが、この画面から呼ぶ処理は、テーブル「ユーザー」に書いていません (binding)",
      "english-learning-tailwind / 画面 プロフィール/設定: 項目「表示名」「目標 CEFR レベル」「興味分野」はテーブル「ユーザー」の列に結ばれていますが、この画面から呼ぶ処理は、テーブル「ユーザー」に書いていません (binding)",
    ]);
  });

  it("設計書の要確認 (designer__check_design・check:design と同じ) に入る", () => {
    const i = input([screen()], []);
    const { issues } = buildDesignDocument(i);
    expect(issues.some((x) => (x.detail ?? x.message).includes("テーブル「顧客」に書いていません"))).toBe(true);
  });
});

describe("書きかけの設計でも落ちない (まとめ役の確認の指摘 2)", () => {
  /** 物理名の無い列・一覧の中の null・物でない欄を、いろいろな所に入れた設計 */
  const broken = () => ({
    project: { name: "書きかけ" },
    screens: [
      {
        id: "s", name: "画面",
        items: [null, "x", { label: "ID なし" }, { id: "a", label: "A", direction: "in", binding: { kind: "tableColumn", ref: { tableId: "t", columnId: "c" } }, events: [null, { id: "click", handlerFlowId: "f", argumentMapping: { v: "@this.item.a" } }, { id: "change", handlerFlowId: 3, argumentMapping: null }] },
          { id: "b", direction: "in", binding: { kind: "tableColumn", ref: null } }, { id: "c2", direction: "in", binding: "x" }],
        layout: { version: 1, nodes: [null, { id: "btn", type: "button", itemRef: "a", props: { screenRef: "s" } }, { id: "box", type: "section", children: [null, { id: "b2", type: "button", itemRef: "a", props: "x" }] }, { id: "no-type" }] },
      },
      { id: "s2", items: null, layout: { nodes: null } },
      { id: "s3", items: "x", layout: "x" },
    ],
    tables: [{ id: "t", name: "T", columns: [null, { id: "c" }, { id: "d", physicalName: "d" }, { name: "ID も物理名も無い" }] }, { id: "t2", columns: null }],
    flows: [
      { meta: { id: "f", name: "F" }, actions: [null, { id: "act", steps: [null, "x", { id: "s1", kind: "dbAccess", tableId: "t", operation: "INSERT", sql: "INSERT INTO t (d) VALUES (@v)" }, { id: "s2", kind: "screenTransition", targetScreenId: "s2", runIf: "@x" }, { id: "s3", kind: "branch", branches: [null, { id: "b", steps: null }] }] }] },
      { meta: { id: "g" }, actions: null },
    ],
    layoutComponents: [null, { id: "c", label: "C", params: null, nodes: [null] }],
  });

  it("点検そのものは、どんな崩れ方でも例外にならない (トップの一覧の中の null も)", () => {
    const b = broken() as Record<string, unknown>;
    b.screens = [null, ...(b.screens as unknown[])];
    b.tables = [null, ...(b.tables as unknown[])];
    b.flows = [null, { meta: null }, ...(b.flows as unknown[])];
    const issues = checkScreenBehavior(b as unknown as DesignDocInput);
    // 読める所は、ふつうに点検する: 条件つきの画面遷移。結んだ列 c は物理名が無いので、書く列とは比べない
    const msgs = issues.map((x) => (x.detail ?? x.message));
    expect(msgs).toEqual(expect.arrayContaining([expect.stringContaining("道によって、移る画面が違います")]));
    expect(msgs.some((m) => m.includes("が書く列"))).toBe(false);
  });

  it("実際の入口と同じ形 (読み込みで崩れをそろえてから設計書の要確認を作る) で、ほかの点検と一緒に最後まで動く", () => {
    // npm run check:design (scripts/lib/load-workspace.mjs) と designer__check_design・設計書 (backend/src/designInput.ts) は、
    // 画面・テーブル・処理フローを sanitize* でそろえてから buildDesignDocument に渡す
    const b = broken();
    const input = {
      ...b,
      screens: b.screens.map((x) => sanitizeScreen(x)),
      tables: b.tables.map((x) => sanitizeTable(x)),
      flows: b.flows.map((x) => { const c = structuredClone(x); dropBrokenFlowParts(c); return sanitizeProcessFlow(c); }),
      layoutComponents: [],
    } as unknown as DesignDocInput;
    const { issues } = buildDesignDocument(input);
    expect(issues.some((x) => (x.detail ?? x.message).includes("道によって、移る画面が違います"))).toBe(true);
    expect(issues.some((x) => (x.detail ?? x.message).includes("が書く列"))).toBe(false);
  });

  it("画面のそろえ (sanitizeScreen) は、部品の木の null・物でない欄も取り除く (原本は変えない)", () => {
    const raw = broken().screens[0];
    const s = sanitizeScreen(raw) as { layout: { nodes: Array<{ id: string; children?: Array<{ id: string; props?: unknown }> }> } };
    expect(s.layout.nodes.map((n) => n.id)).toEqual(["btn", "box", "no-type"]);
    expect(s.layout.nodes[1].children!.map((n) => n.id)).toEqual(["b2"]);
    expect(s.layout.nodes[1].children![0].props).toBeUndefined();
    expect(((raw.layout as { nodes: unknown[] }).nodes)[0]).toBeNull();
  });
});

describe("長い SQL でも遅くならない (まとめ役の確認の指摘 3)", () => {
  it("空白や WHERE が 6 万文字続く SQL 4 つと、20 万文字の SQL を、長さに比例する時間で読む", () => {
    const n = 60000;
    const sqls = [
      `UPDATE t SET a = @x${" ".repeat(n)}`,
      `UPDATE t SET a = @x ${"WHERE ".repeat(n / 6)}`,
      `INSERT INTO t${" ".repeat(n)}(a) VALUES (@x)`,
      `UPDATE t${" ".repeat(n)}SET`,
    ];
    const t0 = performance.now();
    for (const q of sqls) sqlColumnAssignments(q);
    const big = `UPDATE t SET ${Array.from({ length: 20000 }, (_, i) => `c${i} = @v${i}`).join(", ")} WHERE ${" ".repeat(10000)}id = 1`;
    expect(big.length).toBeGreaterThan(200000);
    const pairs = sqlColumnAssignments(big);
    const ms = performance.now() - t0;
    expect(pairs).toHaveLength(20000);
    expect(ms).toBeLessThan(200);
  });

  it("点検の全体でも、長い SQL を持つ処理を呼ぶ画面で遅くならない", () => {
    const longSql = `UPDATE customers SET name = @customerName ${"WHERE ".repeat(10000)}`;
    const i = input([screen()], [flow("customer-save", "顧客を登録する", Array.from({ length: 4 }, (_, k) => ({ ...insertName(), id: `s${k}`, operation: "UPDATE", sql: longSql })))]);
    const t0 = performance.now();
    checkScreenBehavior(i);
    expect(performance.now() - t0).toBeLessThan(200);
  });
});
