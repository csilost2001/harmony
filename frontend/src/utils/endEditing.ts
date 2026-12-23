/**
 * 「編集を終える」(#1764): 保存していない変更が無ければ、確認の窓を出さずに閲覧へ戻り、知らせを出す。
 * 変更があれば (保存を押してから応答までの間に打った変更も含む)、今までどおり確認の窓を出す。
 *
 * 判断は、押した瞬間の状態 (hasUnsavedChanges) で行う。描き直しを待つ表示の印 (dirty) では行わない
 * (入力欄から離れたときに確定する変更が、同じ押す操作の中で入ってくるため)。
 * 保存の最中は終えない (保存の結果が出るまで、何が保存済みか分からないため。確認の窓を出す)。
 */
import { showToast } from "./toast";

export const ENDED_EDITING_MESSAGE = "閲覧に戻りました (保存した内容は残っています)";

export interface EndEditingOptions {
  /** いま保存していない変更があるか (押した瞬間に読む) */
  hasUnsavedChanges: () => boolean;
  /** 保存の最中か */
  isSaving?: () => boolean;
  /** 確認なしに編集を終えて、閲覧へ戻る (編集セッションを閉じて、原本を読み直す) */
  end: () => Promise<void> | void;
  /** 確認の窓を出す */
  confirm: () => void;
}

/** 戻り値: 確認なしに終えたら "ended"、確認の窓を出したら "confirm" */
export async function endEditingOrConfirm(opts: EndEditingOptions): Promise<"ended" | "confirm"> {
  if (opts.hasUnsavedChanges() || opts.isSaving?.() === true) {
    opts.confirm();
    return "confirm";
  }
  await opts.end();
  showToast(ENDED_EDITING_MESSAGE);
  return "ended";
}
