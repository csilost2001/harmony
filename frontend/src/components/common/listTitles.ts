/**
 * 一覧の画面の見出し (#1763)。どの一覧も「○○一覧」にそろえる (タブ・メニューの名前と同じ言葉)。
 * 一覧の画面は、見出しをここから読む (試験 listTitles.test.ts が、そろっていることと、各一覧がここを使うことを見張る)。
 */
export const LIST_TITLES = {
  screen: "画面一覧",
  gadget: "ガジェット一覧",
  pageLayout: "ページレイアウト一覧",
  table: "テーブル一覧",
  processFlow: "処理フロー一覧",
  businessFlow: "業務フロー一覧",
  report: "帳票一覧",
  sequence: "シーケンス一覧",
  view: "DB のビュー一覧",
  viewDefinition: "ビュー定義一覧",
  workspace: "ワークスペース一覧",
} as const;
