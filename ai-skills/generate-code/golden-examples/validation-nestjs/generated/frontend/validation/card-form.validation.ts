// このファイルは `npm run export:validation` が作る。手で直さず、設計 (inputs・validation の rules・画面項目) を直して作り直す。
import { checkInput, type InputCheck } from "./input-check";

/** 「起票する」の click → card-save act-001 */
export const saveClickChecks: InputCheck[] = [
  { item: "title", type: "string", required: "題を入力してください", maxLength: [200, "題は 200 文字まで"] },
  { item: "kind", type: "string", required: "種類は必須です", values: [["work", "research", "bug"], "種類は work / research / bug のどれかにしてください"] },
  { item: "priority", type: "integer", min: [1, "優先度は 1 から 5 まで"], max: [5, "優先度は 1 から 5 まで"], typeMessage: "優先度は整数で入力してください" },
  { item: "branch", type: "string", patterns: [["^[a-z0-9._/-]+$", "", "ブランチの形式が正しくありません"]] },
];
export const checkSaveClick = (values: Record<string, unknown>): Record<string, string> => checkInput(saveClickChecks, values);

/** 処理に渡す対応 (argumentMapping) の無い入力項目 (画面項目の制約だけ) */
export const itemsChecks: InputCheck[] = [
  { item: "memo", type: "string", maxLength: [10, "控えは 10 文字までです"] },
];
export const checkItems = (values: Record<string, unknown>): Record<string, string> => checkInput(itemsChecks, values);
