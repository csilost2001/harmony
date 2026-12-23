/**
 * しばらく出して自動で元に戻る表示 (「コピーしました」「保存しました」など)。
 * - 続けて出したときは、前のタイマーを止めて数え直す (2 回目の表示が早く消えない)
 * - 画面を閉じたらタイマーを止める (閉じたあとに state を書かない)
 * 使い方: const [copied, showCopied] = useTransientState<boolean>(false, 2000); showCopied(true) で出し、2 秒後に false へ戻る。
 * showCopied(false) (最初の値) は、すぐ消す。
 */
import { useCallback, useEffect, useRef, useState } from "react";

export function useTransientState<T extends string | number | boolean | null>(initial: T, durationMs: number): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(initial);
  const initialRef = useRef(initial);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mountedRef = useRef(true);
  const stop = () => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
  };
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; stop(); };
  }, []);
  const show = useCallback((next: T) => {
    stop();
    // コピーや保存を待つ間に閉じられたとき
    if (!mountedRef.current) return;
    setValue(next);
    if (next !== initialRef.current) {
      timerRef.current = setTimeout(() => { timerRef.current = null; setValue(initialRef.current); }, durationMs);
    }
  }, [durationMs]);
  return [value, show];
}
