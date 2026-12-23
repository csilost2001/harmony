/**
 * ダイアログの中でキーボードのフォーカスを閉じ込める。開いたら中の最初の操作できる要素へ、
 * Tab / Shift+Tab は中で循環し、閉じたら開く前にフォーカスしていた要素へ戻す。
 * onEscape を渡すと、Esc でも閉じられる (ダイアログが重なっているときは、いちばん上のものだけ。日本語の変換中は閉じない)。
 *
 * 戻り先: 窓の中の入力欄が autoFocus で先にフォーカスを取ると、閉じ込めが動き出す時点のフォーカスは窓の中にある。
 * そのため、フォーカスの移り変わりを覚えておき、窓の外で最後にフォーカスしていた要素 (窓を開いたボタン) へ戻す (#1763)。
 */
import { useEffect, useRef, type RefObject } from "react";
import { isImeComposing } from "../utils/imeKeys";

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function focusableIn(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => {
    const st = getComputedStyle(el);
    return st.display !== "none" && st.visibility !== "hidden" && !el.closest("[hidden]");
  });
}

/** いちばん上のダイアログか (重なったダイアログで、Esc が全部に届いて、まとめて閉じないように) */
function isTopmostDialog(root: HTMLElement): boolean {
  const modals = document.querySelectorAll<HTMLElement>('[aria-modal="true"]');
  const top = modals[modals.length - 1];
  return !top || top === root || top.contains(root);
}

/** 最近フォーカスした要素 (新しいものが後ろ)。窓の中の欄が先にフォーカスを取っても、開く前の要素が分かるように */
const recentFocus: HTMLElement[] = [];
const RECENT_MAX = 8;
if (typeof document !== "undefined") {
  document.addEventListener("focusin", (e) => {
    const t = e.target;
    if (!(t instanceof HTMLElement)) return;
    const i = recentFocus.indexOf(t);
    if (i >= 0) recentFocus.splice(i, 1);
    recentFocus.push(t);
    if (recentFocus.length > RECENT_MAX) recentFocus.shift();
  }, true);
}

/** 窓 (root) の外で最後にフォーカスしていた、まだ画面にある要素 */
export function lastFocusedOutside(root: HTMLElement): HTMLElement | null {
  for (let i = recentFocus.length - 1; i >= 0; i--) {
    const el = recentFocus[i];
    if (el.isConnected && !root.contains(el) && el !== document.body) return el;
  }
  return null;
}

export function useFocusTrap(ref: RefObject<HTMLElement | null>, active = true, onEscape?: () => void): void {
  const escapeRef = useRef(onEscape);
  useEffect(() => { escapeRef.current = onEscape; });
  useEffect(() => {
    const root = ref.current;
    if (!active || !root) return;
    const active0 = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // 開く前のフォーカス。いまのフォーカスが窓の中 (autoFocus の欄) なら、窓の外で最後にフォーカスしていた要素
    const previous = active0 && !root.contains(active0) && active0 !== document.body ? active0 : lastFocusedOutside(root);
    // すでに中 (autoFocus した欄など) にフォーカスがあれば動かさない
    if (!root.contains(document.activeElement)) focusableIn(root)[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && escapeRef.current && !e.defaultPrevented && !isImeComposing(e) && isTopmostDialog(root)) {
        e.preventDefault();
        escapeRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      // 重なったダイアログでは、いちばん上のものだけが、Tab を閉じ込める (下のものが、上のダイアログの中の Tab を奪わない)
      if (!isTopmostDialog(root)) return;
      const items = focusableIn(root);
      if (items.length === 0) { e.preventDefault(); return; }
      const first = items[0], last = items[items.length - 1];
      const cur = document.activeElement;
      if (e.shiftKey && (cur === first || !root.contains(cur))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (cur === last || !root.contains(cur))) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      previous?.focus?.();
    };
  }, [ref, active]);
}
