/**
 * 値の出所と保存先 (結び `binding`) の、同じ種類の中での選び直し (#1768)。
 *
 * テーブル・列・ビュー・ビューの列を選び直すときは、結びを作り直さず、`ref` のその欄だけを替える。
 * 結びのほかの欄 (書式の手がかり `formatHint`・出所のメモ `sourceNote`・この画面の知らない欄) と、`ref` のほかの欄は残す。
 * 種類が違う (または結びが無い) ときだけ、新しく作る (種類を替えるときの確認は、呼ぶ側が出す)。
 */
import type { ScreenItemBinding } from "../types/v3";

export function withBindingRef(current: ScreenItemBinding | undefined, kind: "tableColumn" | "viewColumn", refPatch: Record<string, string>): ScreenItemBinding {
  if (current && current.kind === kind) {
    const ref = { ...((current.ref ?? {}) as unknown as Record<string, unknown>), ...refPatch };
    return { ...current, ref } as unknown as ScreenItemBinding;
  }
  return { kind, ref: { ...refPatch } } as unknown as ScreenItemBinding;
}
