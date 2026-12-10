/**
 * 画面デザイナのリンクの引数 (props.params / rowLink.params) の欄の補完 (#1650)。
 * 画面側の値の書き方 (screen-layout.md §6.3 (d)・§6.4) の `@item.<画面項目>` と、行を選べる一覧の `@item.<一覧>.selectedRow`。
 */
import type { CompletionContext, CompletionState, Resolver } from "./types";
import { looseMatch } from "../textMatch";

export const screenParamItemResolver: Resolver = {
  id: "screenParamItem",

  match(value: string, cursorPos: number, ctx: CompletionContext): CompletionState | null {
    const before = value.slice(0, cursorPos);
    const items = ctx.currentScreenItems ?? [];
    const mRow = before.match(/@item\.([\w-]+)\.(\w*)$/);
    if (mRow) {
      const list = items.find((i) => i.id === mRow[1]);
      const candidates = list?.selectable && looseMatch("selectedRow", mRow[2]) ? [{ value: "selectedRow", label: "一覧で選んだ行", trailing: "." }] : [];
      return { phase: "active", resolverId: "screenParamItem", prefix: mRow[2], candidates, replaceLen: mRow[2].length };
    }
    const mItem = before.match(/@item\.([\w-]*)$/);
    if (!mItem) return null;
    const candidates = items.filter((i) => looseMatch(i.id, mItem[1])).map((i) => ({ value: i.id, label: i.label ?? i.id }));
    return { phase: "active", resolverId: "screenParamItem", prefix: mItem[1], candidates, replaceLen: mItem[1].length };
  },
};
