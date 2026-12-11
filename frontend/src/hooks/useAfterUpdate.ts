import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * 更新関数 (useResourceEditor の `update(fn)`) の中で決まった値 (新しく足した行の ID など) を使う処理を、
 * 描画のあと (その更新が実際に済んだあと) に行う (#1627)。
 *
 * `update(fn)` の `fn` は React の state の更新関数で、ほかの更新 (下書きの往復など) が待っていると、描画のときまで遅れて呼ばれる。
 * そのため、
 * - 中で決めた ID を、`update` を呼んだ直後や `setTimeout(0)` で読むと、まだ空 (や古い値) のことがある
 * - 外で、描画した時点の一覧から ID を先に決めると、待っていた更新が同じ ID を使い、重なりを避けて別の ID が振られて、別の行を開く
 *
 * 使い方: 更新関数の中で、実際に決まった値を閉じ込めた処理を渡す。処理は、次の描画のあとに 1 回だけ呼ばれる。
 * ```ts
 * const afterUpdate = useAfterUpdate();
 * update((t) => { const id = addIndex(t).id; afterUpdate(() => setEditingId(id)); });
 * ```
 * 処理は useLayoutEffect で行う。中で state を変えると、その描画は同じ処理の中で (画面に出す前・次のキー入力より前に) 続けて行われる。
 * useEffect だと、「行は増えたが詳細はまだ前のカラム」の画面の間にキー入力が入り、打った文字が前のカラムへ入った
 * (Ctrl+Enter で足したカラムの物理名の 1 文字目が消えた。全件の E2E の table-keyboard で見つけた)。
 * 更新関数は (StrictMode などで) 2 回呼ばれることがあるので、予約は 1 つだけで、あとから渡した処理が前の処理を置き換える
 * (同じ描画で 2 つの操作が重なったときも、あとの操作の処理だけを行う)。
 */
export function useAfterUpdate(): (fn: () => void) => void {
  const pending = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    const fn = pending.current;
    if (!fn) return;
    pending.current = null;
    fn();
  });
  return useCallback((fn: () => void) => { pending.current = fn; }, []);
}
