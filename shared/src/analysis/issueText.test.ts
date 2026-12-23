/**
 * 要確認の指摘の、人向けの文と機械向けの文・位置 (#1785)。
 * - 人向けの文 (message) に、内部の ID と欄の道が残らない (全部の種類の指摘で)。名前の無いものは「名前の無い項目 (n 番目)」
 * - 機械向けの文 (detail) は、これまでの文のまま (抑制の印・直し方の案内・飛び先が外れない)
 * - 2 つの文は同じ値から作る (位置の ID は機械向けの文に出る。人向けの文の名前は、その ID のものの名前)
 */
import { describe, expect, it } from "vitest";
import { buildDesignDocument, type DesignDocInput, type DocIssue } from "../designDocument.js";
import { screenItemFieldTarget, issueFieldKey } from "../screenEditorTerms.js";
import { issueHint } from "./issueHints.js";
import { issueJump } from "./issueJump.js";
import { issueKey } from "./suppress.js";
import { FIELD_PAREN_RE, FIELD_PATH_RE, FlowPlace, POINTER_RE, both, field, finalizeIssue, issueText, itemPart, missingRef, stepNumbers, stripFieldPaths } from "./issueText.js";

// 内部の ID (人に見せないもの)。どれも「zz」で始めて、文に紛れ込んだら見つかるようにする
const INTERNAL_IDS = [
  "zzItemPhone", "zzItemMail", "zzItemNoName", "zzColName", "zzColGone", "zzAct1", "zzAct2", "zzStep1", "zzStep2", "zzStep3", "zzStep4", "zzStep5", "zzStep6", "zzStep7", "zzStep8", "zzStep9", "zzStepDup",
  "zzResp200", "zzRespGone", "zzRespNgGone", "zzFk1", "zzScenario1", "zzEv1", "zzNodeSec", "zzNodeLink", "zzActCommon", "zzActExt", "zzStepExt",
  // 画面を開いたときに読む処理・業務フロー・帳票・状態遷移・カンバン・権限の表
  // 画面の部品の配置 (ない項目に結んだ部品・同じ ID の部品・独自部品の中の部品)
  "zzItemGone", "zzNodeGoneField", "zzNodeDup", "zzNodeComp", "zzInnerBtn",
  "zzItemList", "zzItemFilter", "zzActLoad", "zzBfStep1", "zzBfGone", "zzLane1", "zzLaneGone", "zzSec1", "zzFld1", "zzActX", "zzActGone2", "zzColGone3", "zzLaneK", "zzActUpd",
];

/** いろいろな種類の指摘が出る設計 (名前はどれも付けてある。名前の無い項目が 1 つ) */
function fixture(): DesignDocInput {
  return {
    project: { name: "試験" },
    screens: [{
      id: "customer-edit", name: "顧客の編集", kind: "form", path: "/customers/edit",
      items: [
        { id: "zzItemPhone", label: "電話番号", type: "string", direction: "in", binding: { kind: "tableColumn", ref: { tableId: "customers", columnId: "zzColGone" } }, events: [{ id: "zzEv1", handlerFlowId: "customer-save", handlerActionId: "zzActGone" }] },
        { id: "zzItemMail", label: "メール", type: "string", direction: "in", binding: { kind: "tableColumn", ref: { tableId: "no-such-table" } }, events: [{ id: "change", handlerFlowId: "no-such-flow" }] },
        { id: "zzItemNoName", type: "string", direction: "out", binding: { kind: "tableColumn", ref: { tableId: "customers", columnId: "zzColGone2" } } },
        { id: "zzItemPhone", label: "電話番号 (控え)", type: "string", direction: "out" },
        // 画面を開いたときに読む処理 (trigger: load) に結んだ一覧と、その処理が受け取らない絞り込み
        { id: "zzItemList", label: "月の一覧", type: "string", direction: "out", binding: { kind: "flowVariable", processFlowId: "monthly-list", path: "rows" } },
        { id: "zzItemFilter", label: "絞り込み", type: "string", direction: "in", binding: { kind: "queryParam", path: "keyword" } },
      ],
      layout: { nodes: [{ id: "zzNodeSec", type: "section", children: [
        { id: "zzNodeLink", type: "link", props: { label: "一覧へ", screenRef: "customer-list" } },
        { id: "f1", type: "field", itemRef: "zzItemPhone" }, { id: "f2", type: "field", itemRef: "zzItemMail" }, { id: "f3", type: "field", itemRef: "zzItemNoName" },
        // 項目の ID を変えたあとによく起きる、ない項目に結んだ部品
        { id: "zzNodeGoneField", type: "field", itemRef: "zzItemGone" },
      ] }, {
        id: "bar", type: "button-bar", children: [
          { id: "zzNodeDup", type: "button", props: { label: "保存" } },
          { id: "zzNodeDup", type: "button", props: { label: "戻る" } },
        ],
      }, { id: "zzNodeComp", type: "component", componentRef: "search-panel" }] },
    }, {
      id: "customer-list", name: "顧客の一覧", kind: "list", path: "/customers/[storeId]",
      items: [], layout: { nodes: [] },
    }],
    tables: [{
      id: "customers", name: "顧客", physicalName: "customers",
      columns: [{ id: "zzColName", name: "氏名", physicalName: "name", dataType: "VARCHAR", length: 50 }],
      constraints: [{ id: "zzFk1", kind: "foreignKey", columnIds: ["zzColName"], referencedTableId: "no-such-ref-table", referencedColumnIds: ["x"] }, { id: "zzFk2", kind: "foreignKey", columnIds: ["zzColName"], referencedTableId: "customers", referencedColumnIds: ["zzColMissing"] }],
    }],
    flows: [{
      meta: { id: "customer-save", name: "顧客を登録する", screenId: "no-such-screen" },
      authoring: { testScenarios: [{ id: "zzScenario1", name: "正常系", then: [{ kind: "dbRow", tableId: "customers", match: { nope_col: 1 } }, { kind: "errorMessage", msgKey: "no.such.msg" }] }] },
      actions: [{
        id: "zzAct1", name: "登録する", inputs: [{ name: "unusedInput" }],
        responses: [{ id: "zzResp200", status: 200 }],
        steps: [
          { id: "zzStep1", kind: "dbAccess", description: "顧客を探す", tableId: "no-such-db-table", operation: "SELECT", sql: "SELECT * FROM customers WHERE id IN (@ids.map(x => x.id))", outputBinding: { name: "rows", shape: "list" } },
          { id: "zzStep2", kind: "screenTransition", description: "一覧へ移る", targetScreenId: "no-such-target" },
          { id: "zzStep3", kind: "compute", description: "件数を数える", expression: "COALESCE(@rows.name, 0) === 1" },
          { id: "zzStep4", kind: "branch", description: "分ける", branches: [{ id: "b1", code: "A", condition: { kind: "expression", expression: " " }, steps: [{ id: "zzStep5", kind: "return", description: "返す", responseId: "zzRespGone" }] }] },
          { id: "zzStep6", kind: "validation", description: "入力を確かめる", conditions: "電話番号は必須", inlineBranch: { ngResponseId: "zzRespNgGone" } },
          { id: "zzStep7", kind: "externalSystem", description: "通知する", fireAndForget: true, responseRedaction: { preset: "secretLike" } },
          { id: "zzStep8", kind: "commonProcess", description: "共通を呼ぶ", refId: "common-audit", argumentMapping: { extraArg: "@x" } },
          { id: "zzStepDup", kind: "compute", description: "一つ目", expression: "1" },
          { id: "zzStepDup", kind: "compute", description: "二つ目", expression: "2" },
          { id: "zzStep9", kind: "commonProcess", description: "取引の外で呼ぶ", refId: "common-tx" },
          { id: "zzStepTx", kind: "transactionScope", description: "取引", steps: [{ id: "zzStepTxCall", kind: "commonProcess", description: "外部を含む共通", refId: "common-ext" }] },
        ],
      }, {
        id: "zzAct2", name: "消す", responses: [], steps: [{ id: "zzStep1", kind: "compute", description: "同じ ID", expression: "1" }],
      }],
    }, {
      meta: { id: "monthly-list", name: "月の一覧" },
      actions: [{ id: "zzActLoad", name: "月の一覧を読む", trigger: "load", inputs: [{ name: "yearMonth", label: "年月", required: true }], steps: [] }],
    }, {
      meta: { id: "price-update", name: "価格を直す" },
      actions: [{ id: "zzActUpd", httpRoute: { method: "POST", path: "/prices" }, steps: [] }],
    }, {
      meta: { id: "common-audit", name: "監査を残す" },
      actions: [{ id: "zzActCommon", name: "残す", inputs: [{ name: "who", label: "操作した人", required: true }], steps: [] }],
    }, {
      meta: { id: "common-tx", name: "取引の中だけ" },
      actions: [{ id: "zzActTx", name: "書く", transaction: "mandatory", steps: [] }],
    }, {
      meta: { id: "common-ext", name: "外部を呼ぶ共通" },
      actions: [{ id: "zzActExt", name: "呼ぶ", steps: [{ id: "zzStepExt", kind: "externalSystem", description: "外部の API" }] }],
    }],
    limits: {}, regex: {}, messages: { ok: { template: "OK" } },
    layoutComponents: [{ id: "search-panel", label: "検索パネル", params: [], nodes: [{ id: "zzInnerBtn", type: "button", props: { label: "クリア", screenRef: "no-such-screen-x" } }] }],
    roles: { admin: { name: "管理者", permissions: ["price.view"] } },
    permissions: { "price.view": { resource: "価格", action: "見る" } },
    businessFlows: [{
      id: "order-flow", name: "注文の業務",
      lanes: [{ id: "zzLane1", name: "窓口" }],
      steps: [
        { id: "zzBfStep1", lane: "zzLaneGone", kind: "start", next: [{ to: "zzBfGone" }] },
        { id: "zzBfStep1", lane: "zzLane1", kind: "end", name: "終わる" },
      ],
    }],
    reports: [{
      id: "delivery", name: "納品書",
      sections: [
        { id: "zzSec1", kind: "detail", fields: [{ id: "zzFld1", kind: "field" }, { id: "zzFld1", kind: "field", label: "数量", source: "@param.qty" }] },
        { id: "zzSec1", kind: "reportHeader", fields: [] },
      ],
      params: [{ id: "qty", label: "数量" }],
    }],
    genericDefinitions: [{
      kind: "state-machine", name: "OrderStatus",
      states: [{ name: "a", initial: true }, { name: "b", final: true }],
      transitions: [{ trigger: "進める", from: "a", to: "b", actionId: "zzActX" }, { trigger: "戻す", from: "a", to: "b", processFlowId: "customer-save", actionId: "zzActGone2" }],
      stateColumn: { tableId: "customers", columnId: "zzColGone3" },
    }],
    viewDefinitions: [{
      id: "board", name: "ボード", kind: "kanban", groupBy: "status", columns: [{ name: "status" }],
      kanban: { stateMachine: "OrderStatus", lanes: [{ id: "zzLaneK", label: "未着手", states: ["a"] }, { id: "zzLaneK", states: ["b"] }] },
    }, {
      // カンバンの設定を、表示の種類が一覧のビュー定義に置いた
      id: "board-list", name: "一覧", kind: "list", kanban: { stateMachine: "OrderStatus" },
    }],
    checkSettings: { version: 1, suppressions: [], rules: [{ id: "r1", name: "入力例が要る", target: "screenItem", path: "placeholder", check: { type: "required" }, severity: "warning" }] },
  } as unknown as DesignDocInput;
}

/** 機械向けの文で、出ることを確かめる指摘 (どれも人向けの文が別に作られる) */
const EXPECTED_DETAILS = [
  "呼び出す画面「no-such-screen」がありません (meta.screenId)",
  "試験シナリオ zzScenario1「正常系」 の then[0] (dbRow): match のキー「nope_col」",
  "試験シナリオ zzScenario1「正常系」 の then[1] (errorMessage): msgKey「no.such.msg」",
  "アクション zzAct1 の工程 zzStep1: テーブル「no-such-db-table」がありません (tableId)",
  "アクション zzAct1 の工程 zzStep2: 遷移先の画面「no-such-target」がありません (targetScreenId)",
  "アクション zzAct1 の工程 zzStep3: 変数「rows」は一覧 (shape: list) と宣言されていますが",
  "アクション zzAct1 の工程 zzStep5: レスポンス「zzRespGone」が、このアクションの responses にありません (responseId)",
  "アクション zzAct1 の工程 zzStep6: NG のときのレスポンス「zzRespNgGone」が",
  "アクション zzAct1 の工程 zzStep7: 応答を待たない (fireAndForget) ので",
  "アクション zzAct1 の工程 zzStep8: 呼び先の処理フロー「監査を残す」の入力に、引数「extraArg」がありません (argumentMapping)",
  "アクション zzAct1 の工程 zzStep8: 呼び先の処理フロー「監査を残す」の必須の入力「who」に",
  "アクション zzAct1 の工程 zzStep4: 道「A」の条件が空です",
  "アクション zzAct1 で、工程の id「zzStepDup」が 2 回使われています",
  "アクションをまたいで、同じ工程の id が使われています",
  "アクション zzAct1 の工程 zzStep9: 取引の中でだけ呼べる処理フロー「取引の中だけ」",
  "アクション zzAct1 の工程 zzStepTxCall: 取引の中で呼ぶ処理フロー「外部を呼ぶ共通」が、外部システムを呼んでいます (処理フロー「外部を呼ぶ共通」の工程 zzStepExt)",
  "項目「zzItemPhone」の結びつき先のカラム「zzColGone」が、テーブル「顧客」にありません (binding.ref.columnId)",
  "項目「zzItemMail」の結びつき先のテーブル「no-such-table」がありません (binding.ref.tableId)",
  "項目「zzItemNoName」の結びつき先のカラム「zzColGone2」",
  "項目「zzItemPhone」のイベントが呼ぶアクション「zzActGone」が、処理フロー「顧客を登録する」にありません (handlerActionId)",
  "項目「zzItemMail」のイベントが呼ぶ処理フロー「no-such-flow」がありません (handlerFlowId)",
  "外部キーの参照先のテーブル「no-such-ref-table」がありません (referencedTableId)",
  "外部キーの参照先のカラム「zzColMissing」が、テーブル「顧客」にありません (referencedColumnIds)",
  "画面項目の ID「zzItemPhone」が 2 回使われています",
  "アクション zzAct1 の工程 zzStep1: SQL の中に JavaScript の式",
  "アクション zzAct1 の工程 zzStep3: 式に、式の言語にない関数「COALESCE(」があります (expression)",
  "アクション zzAct1 の工程 zzStep3: 式に、式の言語で書けない書き方「===」があります (expression)",
  "アクション zzAct1 の工程 zzStep6: 入力の検証が文章だけです",
  "アクション zzAct1 の入力「unusedInput」は、どの工程からも読まれていません",
  // 画面の部品の配置
  "画面項目「zzItemGone」が存在しません (部品「zzNodeGoneField」)",
  "部品 ID「zzNodeDup」が重複しています",
  "遷移先の画面「no-such-screen-x」が存在しません (部品「zzNodeComp」)",
  // カンバンの設定の置き場所
  "kanban の設定は、kind = kanban のときだけ使います (いまは list)",
  // 画面を開いたときに読む処理
  "画面を開いたときに読むアクション monthly-list/zzActLoad の必須の入力「yearMonth」を、この画面が渡せません (画面の経路の :yearMonth・問い合わせの名前「yearMonth」の絞り込みの入力 (binding.kind = queryParam)",
  "絞り込みの入力「zzItemFilter」(問い合わせの名前「keyword」) を受け取る入力が、画面を開いたときに読むアクション (monthly-list/zzActLoad) にありません",
  // 業務フロー
  "工程 ID「zzBfStep1」が重複しています",
  "工程「zzBfStep1」の次の工程「zzBfGone」が存在しません",
  "工程「zzBfStep1」のレーン「zzLaneGone」が存在しません",
  // 帳票
  "部 ID「zzSec1」が重複しています",
  "項目 ID「zzFld1」が重複しています",
  "明細部の項目「zzFld1」にデータの出どころがありません",
  // 状態遷移
  "遷移「進める」にアクション「zzActX」がありますが、処理フロー (processFlowId) がありません",
  "遷移「戻す」のアクション「zzActGone2」が、処理フロー「顧客を登録する」にありません",
  "状態を入れるカラム「zzColGone3」が、テーブル「顧客」にありません",
  // カンバン
  "カンバン: 列の id「zzLaneK」が重なっています",
  // 独自ルール
  "ルール「入力例が要る」: 画面項目「顧客の編集 / zzItemNoName」の placeholder",
  // 権限の表
  "更新を伴う操作「zzActUpd」",
];

const doc = () => buildDesignDocument(fixture());

/** 人向けの文に残ってはいけないもの */
function leftovers(message: string): string[] {
  const out: string[] = [];
  for (const id of INTERNAL_IDS) if (message.includes(id)) out.push(`ID ${id}`);
  // 「」の中は、設計に書いた値 (名前・規約のキー `no.such.msg` など) なので、欄の道としては見ない
  const plain = message.replace(/「[^」]*」/g, "「」");
  const p = FIELD_PATH_RE.exec(plain); if (p) out.push(`欄の道 ${p[0]}`);
  const q = FIELD_PAREN_RE.exec(plain); if (q) out.push(`欄の名前 ${q[0]}`);
  const r = POINTER_RE.exec(plain); if (r) out.push(`位置 ${r[0]}`);
  return out;
}

describe("人向けの文と機械向けの文・位置 (#1785)", () => {
  it("この設計で、決めた種類の指摘がどれも出る (機械向けの文は、これまでの文のまま)", () => {
    const details = doc().issues.map((i) => i.detail ?? "");
    for (const d of EXPECTED_DETAILS) expect(details.some((x) => x.includes(d)), `${d}\n${details.filter((x) => x.includes(d.slice(0, 22))).join("\n")}`).toBe(true);
  });

  it("この設計の全部の指摘 (処理フロー・画面と画面の部品の配置・テーブル・業務フロー・帳票・汎用定義の状態遷移・カンバン・権限の表・独自ルール) で、人向けの文に内部の ID・欄の道・設計の中の位置 (JSON Pointer) が残っていない", () => {
    const bad = doc().issues.flatMap((i) => leftovers(i.message).map((x) => `${x}: ${i.message}`));
    expect(bad).toEqual([]);
  });

  it("どの指摘も、人向けの文・機械向けの文・位置の 3 つを持つ。位置の ID は、機械向けの文か設計の中にある (同じ値から作る)", () => {
    for (const i of doc().issues) {
      expect(typeof i.detail, i.message).toBe("string");
      expect(i.location, i.message).toBeDefined();
      for (const [k, v] of Object.entries(i.location?.ids ?? {})) {
        // 機械向けの文に出る ID か、設計の中の ID (工程の重複などは、ID を文に書かないものもある)
        expect(i.detail!.includes(v) || JSON.stringify(fixture()).includes(`"${v}"`), `${k}=${v}: ${i.detail}`).toBe(true);
      }
    }
  });

  it("人向けの文は、表示名で書く。名前の無いものは「名前の無い項目 (n 番目)」、無い列は「列」", () => {
    const msgs = doc().issues.map((i) => i.message);
    expect(msgs).toContain("項目「電話番号」の結びつき先の列が、テーブル「顧客」にありません");
    expect(msgs).toContain("名前の無い項目 (3 番目)の結びつき先の列が、テーブル「顧客」にありません");
    expect(msgs).toContain("項目「メール」の「値が変わったとき」のイベントが呼ぶ処理フロー「no-such-flow」がありません");
    expect(msgs.some((m) => m.startsWith("処理「登録する」の工程 1「顧客を探す」: テーブル「no-such-db-table」がありません"))).toBe(true);
    expect(msgs.some((m) => m.startsWith("処理「登録する」の工程 4-A-1「返す」: 返す応答が、この処理の応答の一覧にありません"))).toBe(true);
    expect(msgs.some((m) => m.includes("同じ ID の工程が 2 つあります (処理「登録する」の工程 8「一つ目」・処理「登録する」の工程 9「二つ目」)"))).toBe(true);
    expect(msgs.some((m) => m.includes("必須の入力「操作した人」に、引数が渡されていません"))).toBe(true);
    expect(msgs.some((m) => m.startsWith("同じ ID の項目が 2 つあります (項目「電話番号」・項目「電話番号 (控え)」)"))).toBe(true);
    // 画面を開いたときに読む処理は、処理の名前と結びの種類の名前で
    expect(msgs.some((m) => m.startsWith("画面を開いたときに読む処理フロー「月の一覧」の処理「月の一覧を読む」の必須の入力「年月」を、この画面が渡せません") && m.includes("結びの種類「一覧の絞り込み (URL の問い合わせ)」") && m.includes("結びの種類「画面の経路の値」"))).toBe(true);
    expect(msgs).toContain("絞り込みの入力「絞り込み」 (問い合わせの名前「keyword」) を受け取る入力が、画面を開いたときに読む処理 (処理フロー「月の一覧」の処理「月の一覧を読む」) にありません");
    // 画面の部品の配置も、部品の名前で (ない項目・同じ ID の部品・独自部品の中の部品)
    expect(msgs).toContain("項目 (4 番目)に結んだ画面項目がありません (消されたか、ID が変わった項目)");
    expect(msgs.some((m) => m.startsWith("同じ ID の部品が 2 つ以上あります (ボタン「保存」・ボタン「戻る」)"))).toBe(true);
    expect(msgs).toContain("遷移先の画面「no-such-screen-x」が存在しません (独自部品 (1 番目))");
    expect(msgs).toContain("カンバンの設定は、表示の種類が「カンバン」のときだけ使います (いまは「一覧」)");
    // 業務フロー・帳票・状態遷移・カンバン・独自ルール・権限の表も、名前で書く
    expect(msgs.some((m) => m.startsWith("同じ ID の工程が 2 つ以上あります (名前の無い工程 (1 番目)・工程「終わる」)"))).toBe(true);
    expect(msgs).toContain("名前の無い工程 (1 番目)からつながる先の工程がありません (消されたか、ID が変わった工程)");
    expect(msgs.some((m) => m.startsWith("同じ ID の項目が 2 つ以上あります (明細部の名前の無い項目 (1 番目)・明細部の項目「数量」)"))).toBe(true);
    expect(msgs).toContain("明細部の名前の無い項目 (1 番目)にデータの出どころがありません");
    expect(msgs).toContain("状態を入れる列が、テーブル「顧客」にありません (消されたか、ID が変わった列)");
    expect(msgs.some((m) => m.startsWith("カンバン: 同じ ID の列が 2 つ以上あります (列「未着手」・名前の無い列 (2 番目))"))).toBe(true);
    expect(msgs.filter((m) => m.startsWith("ルール")), msgs.filter((m) => m.startsWith("ルール")).join("\n")).toContain("ルール「入力例が要る」: 画面項目「顧客の編集 / 名前の無い項目 (3 番目)」の「placeholder」が必要です");
    expect(msgs.some((m) => m.startsWith("更新を伴う操作「名前の無い処理 1 番目」"))).toBe(true);
  });

  it("前から保存されている抑制 (機械向けの文から作った印) が、そのまま効く。人向けの文を変えても外れない", () => {
    const before = doc().issues.find((i) => i.detail?.includes("zzColGone」"))!;
    // これまでの抑制: 印は、これまでの文 (= 機械向けの文) から作られていた
    const key = issueKey({ severity: before.severity, section: before.section, message: before.detail! });
    expect(before.key).toBe(key);
    const input = fixture();
    input.checkSettings = { version: 1, rules: [], suppressions: [{ key, reason: "わざと", at: "2026-12-01T00:00:00Z", severity: before.severity, section: before.section, message: before.detail! }] };
    const after = buildDesignDocument(input);
    expect(after.issues.some((i) => i.detail === before.detail)).toBe(false);
    expect(after.suppression?.suppressed.map((x) => x.issue.detail)).toContain(before.detail);
    // 人向けの文が違っても、印は同じ (印は機械向けの文から)
    expect(issueKey({ ...before, message: "別の言い方" })).toBe(key);
  });

  it("直し方の案内は機械向けの文から引く (人向けの文では引けないものも、指摘からは引ける)", () => {
    let withHint = 0;
    for (const i of doc().issues) {
      expect(issueHint(i), i.detail).toBe(issueHint({ message: i.detail! }));
      if (issueHint(i)) withHint++;
    }
    expect(withHint).toBeGreaterThan(15);
    const col = doc().issues.find((i) => i.detail?.includes("zzColGone」"))!;
    expect(issueHint({ message: col.message })).toBeNull(); // 人向けの文だけでは引けない (だから機械向けの文を残す)
    expect(issueHint(col)).toMatch(/binding\.ref\.columnId/);
  });

  it("飛び先の表は、位置の欄の道で引く (人向けの文に欄の道が無くても)", () => {
    const col = doc().issues.find((i) => i.detail?.includes("zzColGone」"))!;
    expect(col.location?.field).toBe("binding.ref.columnId");
    expect(issueFieldKey(col)).toBe("binding.ref.columnId");
    expect(screenItemFieldTarget(issueFieldKey(col)).tab).toBe("data");
    const ev = doc().issues.find((i) => i.detail?.includes("「no-such-flow」"))!;
    expect(ev.location?.field).toBe("events[0].handlerFlowId");
    expect(ev.location?.ids).toMatchObject({ itemId: "zzItemMail" });
    expect(screenItemFieldTarget(issueFieldKey(ev)).tab).toBe("behavior");
  });
});

describe("雛形 (issueText) の部品", () => {
  it("1 つの雛形から、機械向けの文と人向けの文と位置を、同じ値で作る", () => {
    const it0 = { id: "zzItemPhone", label: "電話番号" };
    const t = issueText`${itemPart(it0, 0)}の結びつき先の${missingRef("column", "zzColGone", "カラム", "列")}が、テーブル「顧客」にありません${field("binding.ref.columnId")}`;
    expect(t.detail).toBe("項目「zzItemPhone」の結びつき先のカラム「zzColGone」が、テーブル「顧客」にありません (binding.ref.columnId)");
    expect(t.message).toBe("項目「電話番号」の結びつき先の列が、テーブル「顧客」にありません");
    expect(t.location).toEqual({ field: "binding.ref.columnId", ids: { itemId: "zzItemPhone", columnId: "zzColGone" } });
    // 同じ種類の ID が 2 つあれば、2 つ目に番号
    expect(issueText`${both("a", "", { ids: { itemId: "x" } })}${both("b", "", { ids: { itemId: "y" } })}`.location.ids).toEqual({ itemId: "x", itemId2: "y" });
  });

  it("名前の無い項目は、何番目かで書く", () => {
    expect(itemPart({ id: "zzItemNoName" }, 2).human).toBe("名前の無い項目 (3 番目)");
    expect(itemPart({ id: "zzItemNoName" }, 2).machine).toBe("項目「zzItemNoName」");
  });

  it("工程の番号は、処理記述表と同じ (分岐の道・入れ子)", () => {
    const steps = [{ id: "a", kind: "compute" }, { id: "b", kind: "branch", branches: [{ code: "A", steps: [{ id: "c", kind: "return" }] }], elseBranch: { code: "Z", steps: [{ id: "d", kind: "return" }] } }, { id: "e", kind: "transactionScope", steps: [{ id: "f", kind: "compute" }], onCommit: [{ id: "g", kind: "compute" }] }];
    const nos = stepNumbers(steps as never);
    const at = (id: string) => nos.get(([] as Array<Record<string, unknown>>).concat(steps as never, ...(steps as Array<Record<string, any>>).flatMap((s) => [...(s.branches?.flatMap((b: { steps: unknown[] }) => b.steps) ?? []), ...(s.elseBranch?.steps ?? []), ...(s.steps ?? []), ...(s.onCommit ?? [])])).find((s) => s.id === id)!);
    expect([at("a"), at("b"), at("c"), at("d"), at("e"), at("f"), at("g")]).toEqual(["1", "2", "2-A-1", "2-Z-1", "3", "3-1", "3-C-1"]);
    const place = new FlowPlace([{ id: "x", steps }]);
    expect(place.step({ id: "x", steps } as never, steps[0]).human).toMatch(/^工程 1「/);
  });

  it("雛形を使っていない指摘は、機械向けの文 = いまの文、人向けの文 = 欄の道の括弧を外した文、位置 = 文の頭の位置と終わりの欄", () => {
    const i: DocIssue = { severity: "warning", section: "画面 x", message: "/items/0/foo: 何かがありません (foo.barBaz)" };
    finalizeIssue(i);
    expect(i.detail).toBe("/items/0/foo: 何かがありません (foo.barBaz)");
    expect(i.location).toEqual({ path: "/items/0/foo", field: "foo.barBaz" });
    // 当たる設計の ID も位置に入る (CRUD のように、設計の名前だけで書く指摘も 1 つに決まる)
    const crud: DocIssue = { severity: "info", section: "CRUD 顧客", message: "登録 (C) する処理フローがありません", ref: { kind: "table", id: "customers" } };
    finalizeIssue(crud);
    expect(crud.location).toEqual({ ids: { tableId: "customers" } });
    expect(stripFieldPaths("引数 (params) に書くか、画面 (screenRef) がありません (tableId)")).toBe("引数に書くか、画面がありません");
  });
});

describe("要確認の「直す」の飛び先 (#1767)", () => {
  it("この設計の全部の指摘で、飛び先は位置から引け、選ぶものの ID は設計の中にある。開く画面の無い指摘は、ワークスペース全体の指摘 (権限の表) だけ", () => {
    const all = doc().issues;
    const json = JSON.stringify(fixture());
    const none: string[] = [];
    for (const i of all) {
      const j = issueJump(i, fixture());
      if (!j) { none.push(i.section); continue; }
      expect(j.path.startsWith("/"), i.detail).toBe(true);
      if (j.select) expect(json.includes(`"${j.select.id}"`), `${j.select.kind}=${j.select.id}: ${i.detail}`).toBe(true);
      if (j.reach !== "field") expect(j.note, i.detail).toBeTruthy();
    }
    expect(none.every((s) => s.startsWith("権限 ")), none.join("、")).toBe(true);
  });

  it("種類ごとに、決めたところまで届く (画面項目の欄・テーブルの制約・処理フローの工程・業務フローの工程・帳票の項目・状態遷移・カンバン)", () => {
    const by = (pred: (i: DocIssue) => boolean) => doc().issues.filter(pred).map((i) => issueJump(i)!);
    expect(by((i) => i.location?.field === "placeholder")[0]).toMatchObject({ select: { kind: "item" }, reach: "field" });
    expect(by((i) => i.location?.field === "referencedTableId")[0]).toMatchObject({ select: { kind: "constraint", id: "zzFk1" }, reach: "field" });
    expect(by((i) => i.location?.field === "tableId" && i.ref?.kind === "processFlow")[0]).toMatchObject({ select: { kind: "step", id: "zzStep1", within: "zzAct1" }, reach: "field" });
    expect(by((i) => i.ref?.kind === "businessFlow" && i.location?.ids?.laneId === "zzLaneGone")[0]).toMatchObject({ select: { kind: "step", id: "zzBfStep1", field: "lane" }, reach: "field" });
    expect(by((i) => i.ref?.kind === "report" && !!i.location?.ids?.fieldId)[0]).toMatchObject({ select: { kind: "item", id: "zzFld1", within: "zzSec1" } });
    expect(by((i) => i.section.startsWith("状態遷移 "))[0]).toMatchObject({ path: "/generic-definition/state-machine/OrderStatus" });
    expect(by((i) => i.section.startsWith("ビュー定義 "))[0].path).toMatch(/^\/view-definition\/edit\//);
  });
});

