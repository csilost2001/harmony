/**
 * 要確認の行の「直す」の飛び先 (#1767)。指摘の対象 (`ref`) と位置 (`location` の欄の道・設計の中の位置・ID) から、
 * どの画面を開き、何を選び、どの欄に印を付けるかを決める。人向けの文・機械向けの文は読まない。
 *
 * - 画面項目の欄は、画面の設計の飛び先の表 (screenEditorTerms.ts の `screenItemFieldTarget`) で引く。この表を写さない
 * - この関数は、どこまで届くか (`reach`) と、欄まで届かないときの理由 (`note`) も返す。理由は画面の「直す」の説明と、
 *   仕様書 (docs/spec/design-check.md「要確認の飛び先」) の表に出す
 * - 開くだけ。編集は始めない。設計は変えない
 */
import type { DocIssue } from "../designDocument.js";
import { issueFieldKey, screenItemFieldTarget, type ScreenItemFieldTarget } from "../screenEditorTerms.js";

/** 選ぶものの種類 (画面の URL の `#<種類>=<ID>` と同じ名前) */
export type IssueJumpSelectKind = "item" | "node" | "column" | "constraint" | "step" | "action" | "lane" | "section";

export interface IssueJumpSelect {
  kind: IssueJumpSelectKind;
  id: string;
  /** 印を付ける欄 (原本の欄の道。例 `maxLength`・`binding.ref.columnId`・`tableId`) */
  field?: string;
  /** 選ぶものが入っている所 (処理フローの工程のアクション・帳票の項目の部) */
  within?: string;
}

export interface IssueJump {
  /** 開く画面の道 (ワークスペースの中。例 `/screen/items/order-entry`) */
  path: string;
  /** 開く設計の種類の名前 (「画面」「テーブル」など。ボタンの説明に出す) */
  designLabel: string;
  /** 選ぶもの (無ければ、画面を開くだけ) */
  select?: IssueJumpSelect;
  /** どこまで届くか: 欄に印 / 項目・列・工程などを選ぶ / 画面を開くだけ */
  reach: "field" | "element" | "design";
  /** 欄の名前 (欄に印を付けるとき) */
  fieldLabel?: string;
  /** 欄まで届かないときの理由 (画面に出す) */
  note?: string;
  /** 画面項目の欄の飛び先 (画面の設計の表から引いたもの) */
  screenField?: ScreenItemFieldTarget;
}

const enc = encodeURIComponent;

/** 飛び先を決めるときに見る設計 (今は使わない。前の弾の呼び出しの形を残す) */
export interface IssueJumpContext {
  screens?: ReadonlyArray<{ id: string; items?: ReadonlyArray<{ id?: string; direction?: string }> }>;
}

/** テーブルの列の欄 (列の詳細・表で編集の見出し) */
export const TABLE_COLUMN_FIELDS: Readonly<Record<string, string>> = {
  physicalName: "物理名", name: "表示名", dataType: "データ型", length: "長さ", scale: "スケール", defaultValue: "デフォルト値",
  notNull: "NOT NULL", primaryKey: "PRIMARY KEY", unique: "UNIQUE", autoIncrement: "AUTO INCREMENT", comment: "備考",
};

/** 業務フローの工程・レーンの欄 (右の設定) */
export const BUSINESS_FLOW_FIELDS: Readonly<Record<string, string>> = {
  id: "工程の ID", name: "名前", kind: "種類", lane: "レーン", screenRef: "実現する画面", processFlowRef: "実現する処理フロー", next: "次の工程", roleRef: "役割 (規約)",
};

/** 外部キーなどの制約の欄 (制約の一覧の行の要約に出る) */
const CONSTRAINT_FIELDS: Readonly<Record<string, string>> = {
  referencedTableId: "参照先のテーブル", referencedColumnIds: "参照先の列", columnIds: "列",
};

const ids = (issue: Pick<DocIssue, "location">): Record<string, string> => issue.location?.ids ?? {};

/** 設計の中の位置 (`/items/1/events/0/handlerFlowId`) → 項目の欄の道 (`events[0].handlerFlowId`)。項目の中の位置でなければ undefined */
export function itemFieldFromPointer(path: string | undefined): string | undefined {
  const m = /^\/items\/\d+\/(.+)$/.exec(path ?? "");
  if (!m) return undefined;
  const segs = m[1].split("/").map((x) => x.replace(/~1/g, "/").replace(/~0/g, "~"));
  return segs.map((x, k) => (/^\d+$/.test(x) ? `[${x}]` : `${k ? "." : ""}${x}`)).join("");
}

/**
 * 画面の指摘の飛び先 (screen-unified-editor.md 2.7.3)。画面の設計のデザインを開き、項目 (置いた部品) か部品を選んで、
 * 右の詳細の欄のあるタブを開き、その欄に印を付ける。欄は画面の設計の飛び先の表 (`screenItemFieldTarget`) で引く (指摘の種類ごとに書かない)。
 * 画面に置いていない項目は、開いた画面が「表で見る」に移して、その行を選ぶ (右の詳細はデザインの部品のため。行の欄にあれば印)
 */
function screenJump(id: string, issue: Pick<DocIssue, "location" | "detail" | "message">): IssueJump {
  const i = ids(issue);
  // 欄の道は、設計の中の位置 (どのイベントかまで分かる) → 位置の欄 → 機械向けの文の終わりの (欄の道) の順
  const fieldKey = itemFieldFromPointer(issue.location?.path) ?? issueFieldKey(issue as DocIssue);
  const path = `/screen/design/${enc(id)}`;
  const t = fieldKey ? screenItemFieldTarget(fieldKey) : undefined;
  // 画面の部品の配置の指摘 (部品の ID がある): 部品を選ぶ。欄の道が部品の欄 (行き先・見た目・画面項目の割り当て) なら、その欄まで
  if (i.nodeId) {
    const select: IssueJumpSelect = { kind: "node", id: i.nodeId, ...(t?.field && t.owner === "node" ? { field: fieldKey } : {}) };
    if (t?.field && t.owner === "node") return { path, designLabel: "画面", select, reach: "field", fieldLabel: t.fieldLabel, screenField: t };
    return { path, designLabel: "画面", select, reach: "element", note: "部品を選ぶまで (指摘は、右の詳細の「チェック」に出ます)" };
  }
  if (i.itemId) {
    const select: IssueJumpSelect = { kind: "item", id: i.itemId, ...(fieldKey ? { field: fieldKey } : {}) };
    const base = { path, designLabel: "画面", select, ...(t ? { screenField: t } : {}) };
    if (t?.field && t.readOnly) return { ...base, reach: "field", fieldLabel: t.fieldLabel, note: `「${t.fieldLabel}」は、今の画面では直せない欄です (右の詳細に読むだけで出します。直すのは AI か JSON)` };
    if (t?.field) return { ...base, reach: "field", fieldLabel: t.fieldLabel };
    return { ...base, reach: "element", note: "直す欄が決まらない指摘のため、項目を選ぶまで (指摘は、右の詳細の「チェック」に出ます)" };
  }
  return { path, designLabel: "画面", reach: "design", note: "画面全体の指摘のため、画面を開くまで" };
}

function tableJump(id: string, issue: Pick<DocIssue, "location" | "detail" | "message">): IssueJump {
  const i = ids(issue);
  const loc = issue.location ?? {};
  const path = `/table/edit/${enc(id)}`;
  const field = loc.field ?? issueFieldKey(issue as DocIssue);
  // 制約の指摘 (外部キーの参照先など)。列の ID は参照先のテーブルの列のことがあるので、制約を先に見る
  if (i.constraintId || /^\/constraints\//.test(loc.path ?? "")) {
    const cid = i.constraintId;
    if (!cid) return { path, designLabel: "テーブル", reach: "design", note: "制約の ID が分からないため、テーブルを開くまで" };
    const label = field ? CONSTRAINT_FIELDS[field] : undefined;
    return { path, designLabel: "テーブル", select: { kind: "constraint", id: cid, ...(field ? { field } : {}) }, reach: label ? "field" : "element", ...(label ? { fieldLabel: label } : { note: "制約を選ぶまで" }) };
  }
  if (i.columnId) {
    const label = field ? TABLE_COLUMN_FIELDS[field] : undefined;
    return { path, designLabel: "テーブル", select: { kind: "column", id: i.columnId, ...(field ? { field } : {}) }, reach: label ? "field" : "element", ...(label ? { fieldLabel: label } : { note: "直す欄が決まらない指摘のため、列を選ぶまで" }) };
  }
  return { path, designLabel: "テーブル", reach: "design", note: "テーブル全体の指摘 (使われ方・索引・名前など) のため、テーブルを開くまで" };
}

function processFlowJump(id: string, issue: Pick<DocIssue, "location" | "detail" | "message">): IssueJump {
  const i = ids(issue);
  const loc = issue.location ?? {};
  const path = `/process-flow/edit/${enc(id)}`;
  const field = loc.field;
  if (i.stepId) {
    return { path, designLabel: "処理フロー", select: { kind: "step", id: i.stepId, ...(field ? { field } : {}), ...(i.actionId ? { within: i.actionId } : {}) },
      reach: field ? "field" : "element",
      note: field ? "工程を選び、工程の中に欄が出ていれば印を付けます (出ていない表示では、工程を選ぶまで)" : "工程を選ぶまで" };
  }
  if (i.actionId && !/^\/authoring\//.test(loc.path ?? "")) {
    return { path, designLabel: "処理フロー", select: { kind: "action", id: i.actionId, ...(field ? { field } : {}) }, reach: "element", note: "アクションを選ぶまで" };
  }
  return { path, designLabel: "処理フロー", reach: "design", note: /^\/authoring\/testScenarios/.test(loc.path ?? "") ? "試験シナリオの指摘のため、処理フローを開くまで" : "処理フロー全体の指摘のため、処理フローを開くまで" };
}

function businessFlowJump(id: string, issue: Pick<DocIssue, "location">): IssueJump {
  const i = ids(issue);
  const field = issue.location?.field;
  const path = `/business-flow/edit/${enc(id)}`;
  const label = field ? BUSINESS_FLOW_FIELDS[field] : undefined;
  if (i.stepId) return { path, designLabel: "業務フロー", select: { kind: "step", id: i.stepId, ...(field ? { field } : {}) }, reach: label ? "field" : "element", ...(label ? { fieldLabel: label } : { note: "工程を選ぶまで" }) };
  if (i.laneId) return { path, designLabel: "業務フロー", select: { kind: "lane", id: i.laneId, ...(field ? { field } : {}) }, reach: label ? "field" : "element", ...(label ? { fieldLabel: label } : { note: "レーンを選ぶまで" }) };
  return { path, designLabel: "業務フロー", reach: "design", note: "業務フロー全体の指摘 (開始・終了の工程など) のため、業務フローを開くまで" };
}

function reportJump(id: string, issue: Pick<DocIssue, "location">): IssueJump {
  const i = ids(issue);
  const path = `/report/edit/${enc(id)}`;
  if (i.fieldId) return { path, designLabel: "帳票", select: { kind: "item", id: i.fieldId, ...(i.sectionId ? { within: i.sectionId } : {}) }, reach: "element", note: "見本の項目を選ぶまで (右の設定の欄の印は付けません)" };
  if (i.sectionId) return { path, designLabel: "帳票", select: { kind: "section", id: i.sectionId }, reach: "element", note: "部を選ぶまで" };
  return { path, designLabel: "帳票", reach: "design", note: "帳票全体の指摘のため、帳票を開くまで" };
}

/**
 * 指摘の「直す」の飛び先。開く画面が無い指摘 (権限の表・イベントのカタログ・独自部品・SQL の関数の定義の外など、ワークスペース全体の指摘) は null。
 */
export function issueJump(issue: Pick<DocIssue, "ref" | "location" | "detail" | "message">, _ctx?: IssueJumpContext): IssueJump | null {
  const r = issue.ref;
  if (r) {
    switch (r.kind) {
      case "screen": return screenJump(r.id, issue);
      case "table": return tableJump(r.id, issue);
      case "processFlow": return processFlowJump(r.id, issue);
      case "businessFlow": return businessFlowJump(r.id, issue);
      case "report": return reportJump(r.id, issue);
    }
  }
  const i = ids(issue);
  if (i.viewDefinitionId) return { path: `/view-definition/edit/${enc(i.viewDefinitionId)}`, designLabel: "ビュー定義", reach: "design", note: "ビュー定義を開くまで (欄の印は付けません)" };
  // 対象 (ref) の無い運用の指摘 (承認など) も、位置の ID で開く
  if (i.businessFlowId) return businessFlowJump(i.businessFlowId, issue);
  if (i.reportId) return reportJump(i.reportId, issue);
  if (i.sequenceId) return { path: `/sequence/edit/${enc(i.sequenceId)}`, designLabel: "シーケンス", reach: "design", note: "シーケンスを開くまで" };
  if (i.viewId) return { path: `/view/edit/${enc(i.viewId)}`, designLabel: "DB ビュー", reach: "design", note: "DB ビューを開くまで" };
  if (i.definitionKind && i.definitionName) return { path: `/generic-definition/${enc(i.definitionKind)}/${enc(i.definitionName)}`, designLabel: "汎用定義", reach: "design", note: "定義を開くまで (欄の印は付けません)" };
  return null;
}

/** 区分 (指摘の `section` の頭の言葉。点検が決めた分類で、人向けの文ではない) → 直す所 */
const FIX_PLACES: ReadonlyArray<[string, string]> = [
  ["権限", "規約カタログの「権限」(conventions)"],
  ["イベント", "規約カタログの「イベント」(conventions)"],
  ["独自部品", "独自部品の一覧 (layout-components.json か layout-components/<部品の id>.json)"],
  ["独自部品の保存", "独自部品のファイル (layout-components.json と layout-components/ の両方を見る)"],
  ["設計の一覧の保存", "設計のファイル (harmony.json の一覧と、各設計のフォルダの両方を見る)"],
  ["規約の保存", "規約のファイル (conventions/catalog.json と conventions/<区分>/<キー>.json の両方を見る)"],
  ["画面の遷移・図の配置の保存", "画面の遷移・図の配置のファイル (harmony.json・screen-flow-positions.json・er-layout.json と、screen-transitions/・screen-flow-positions/・er-layout/ の 1 件ずつのファイルの両方を見る)"],
  ["SQL の重複", "設計の分析の「整理」>「SQL」"],
];

/**
 * 「直す」が出ない指摘 (開く画面の無いもの) の、直す所の短い説明 (ファイル・設定の名前)。「直す」が出る指摘は undefined。
 * 読めなかったファイルは、そのファイルの名前 (位置の path)。分からないものは、対象の名前の設定・ファイル
 */
export function issueFixPlace(issue: Pick<DocIssue, "ref" | "location" | "detail" | "message" | "section">, ctx?: IssueJumpContext): string | undefined {
  if (issueJump(issue, ctx)) return undefined;
  if (issue.section === "読み込み") return issue.location?.path ? `ファイル ${issue.location.path} を直す` : "読めないファイルを直す (JSON の形)";
  const hit = FIX_PLACES.find(([head]) => issue.section === head || issue.section.startsWith(`${head} `));
  if (hit) return hit[1];
  return `「${issue.section}」の設定・ファイル`;
}

