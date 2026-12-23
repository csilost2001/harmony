/**
 * 見出しのドロップダウン (表示・アクション #1765) の開け閉め: 外を押す・Esc で閉じ、Esc のときは開いたボタンへフォーカスを戻す。
 */
import { useCallback, useEffect, useRef, useState } from "react";

export function usePopover<T extends HTMLElement = HTMLDivElement>() {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<T>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = useCallback((refocus = false) => {
    setOpen(false);
    if (refocus) setTimeout(() => triggerRef.current?.focus(), 0);
  }, []);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const root = rootRef.current;
      if (!root || root.contains(e.target as Node)) return;
      // 打ちかけの欄 (名前の変更など) は、フォーカスが外れたときに決める。先に閉じると欄ごと消えて、打った文字が失われるので、
      // 閉じる前にフォーカスを外す (ブラウザがフォーカスを移すのは、この mousedown のあと)
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && root.contains(focused)) focused.blur();
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      // 中の欄 (名前の変更など) が自分で Esc を使うときは、閉じない
      if (e.key === "Escape" && !(e.target as HTMLElement | null)?.closest?.("[data-keep-esc]")) { e.preventDefault(); e.stopPropagation(); close(true); }
    };
    window.addEventListener("mousedown", onDown, { capture: true });
    window.addEventListener("keydown", onKey, { capture: true });
    return () => {
      window.removeEventListener("mousedown", onDown, { capture: true });
      window.removeEventListener("keydown", onKey, { capture: true });
    };
  }, [open, close]);
  return { open, setOpen, close, rootRef, triggerRef };
}
