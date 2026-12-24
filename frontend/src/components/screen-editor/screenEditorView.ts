/**
 * 画面の設計の「デザイン | 表で見る」の切り替えの小さな関数 (#1768 仕様 2.1・2.7.1)。
 */
import type { ScreenEditorView } from "../../store/tabStore";

/** 表示の道 (`/screen/design/<ID>` ⇔ `/screen/items/<ID>`) を置き換えた URL。問い合わせ (`?session=` など) と `#` は残す */
export function swapViewPath(pathname: string, search: string, hash: string, view: ScreenEditorView): string {
  const next = pathname.replace(/\/screen\/(?:design|items)\//, view === "items" ? "/screen/items/" : "/screen/design/");
  return `${next}${search}${hash}`;
}

/** 打ちかけの欄を確定させる (欄を離れたのと同じ。表示を切り替える前・保存の前に呼ぶ)。欄から出したら true */
export function commitActiveField(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)) { el.blur(); return true; }
  return false;
}

