import { useEffect, useRef, type RefObject } from "react";

/** いつも最新の値を指す ref (描き直しのあとに更新する)。非同期の処理の終わりで「今の値」を読むために使う */
export function useLatestRef<T>(value: T): RefObject<T> {
  const ref = useRef(value);
  useEffect(() => { ref.current = value; }, [value]);
  return ref;
}
