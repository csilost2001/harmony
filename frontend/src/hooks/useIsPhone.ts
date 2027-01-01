/** スマホの幅 (768px 未満) か。スマホだけ見た目を変える画面 (承認の確認・画面の設計の図。#1858) が使う。PC・タブレットの幅では false */
import { useEffect, useState } from "react";

export const PHONE_QUERY = "(max-width: 767.98px)";

export function useIsPhone(): boolean {
  const [m, setM] = useState(() => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(PHONE_QUERY).matches);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia(PHONE_QUERY);
    const on = () => setM(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return m;
}
