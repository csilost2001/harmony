/** 画面デザイナのリンクの引数の欄の補完: @item.<画面項目> と @item.<一覧>.selectedRow (#1650) */
import { describe, expect, it } from "vitest";
import { screenParamItemResolver } from "./screenParamItemResolver";
import type { CompletionContext } from "./types";

const ctx: CompletionContext = { currentScreenItems: [{ id: "sessions", label: "セッション", selectable: true }, { id: "name", label: "名前" }] };
const values = (v: string) => { const r = screenParamItemResolver.match(v, v.length, ctx); return r?.phase === "active" ? r.candidates.map((c) => c.value) : null; };

describe("screenParamItemResolver", () => {
  it("@item. の後ろに画面項目を出す", () => { expect(values("@item.")).toEqual(["sessions", "name"]); });
  it("行を選べる一覧の後ろに selectedRow を出す", () => { expect(values("@item.sessions.sel")).toEqual(["selectedRow"]); });
  it("行を選べない項目の後ろには出さない・@item でない値には反応しない", () => {
    expect(values("@item.name.")).toEqual([]);
    expect(values("@route.id")).toBeNull();
  });
});
