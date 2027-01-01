/**
 * 見た目の決めごと (汎用定義 design-tokens。#1859): 読み取り・既定の値・CSS と Tailwind の書き出し・紙面の変数・点検。
 * 課題の最初の試し (前の版で開いたとき) の結果から: 決めごとが無いときは紙面の変数を 1 つも足さない (= 今までの見た目)。
 */
import { describe, expect, it } from "vitest";
import {
  DEFAULT_DESIGN_TOKENS, STANDARD_COLOR_ROLES, colorVar, contrastRatio, designTokensPreviewVars, designTokensPressedEffect, designTokensProblems,
  designTokensToCss, designTokensToTailwind, designTokensToTailwindModule, hasDarkColors, pickDesignTokens, previewIsDark, readDesignTokens, resolveDesignTokens,
} from "./designTokens.js";

const def = (extra: Record<string, unknown> = {}) => ({ kind: "design-tokens", name: "AppStyle", ...extra });

describe("見た目の決めごと: 読み取りと既定の値", () => {
  it("決めごとが無いときは既定の値 (標準の役割が全部そろう)", () => {
    const t = resolveDesignTokens(undefined);
    for (const r of STANDARD_COLOR_ROLES) expect(t.colors[r]).toEqual(DEFAULT_DESIGN_TOKENS.colors[r]);
    expect(t.touchTarget.minSize).toBe(44);
  });
  it("明るい色だけの役割は、暗い配色でも明るい色のまま", () => {
    const t = resolveDesignTokens(def({ colors: { primary: { light: "#123456" } } }));
    expect(t.colors.primary).toEqual({ light: "#123456", dark: "#123456" });
  });
  it("形の誤った色・役割の名前・字の形は読まない (書き出しに入れない)", () => {
    const w = readDesignTokens(def({ colors: { primary: { light: "blue" }, "bad-name": { light: "#000000" }, ok: { light: "#ABCDEF", dark: "nope" } }, fontFamily: "x; } body { color: red" }));
    expect(w.colors?.primary).toBeUndefined();
    expect(w.colors?.["bad-name"]).toBeUndefined();
    expect(w.colors?.ok).toEqual({ light: "#ABCDEF" });
    expect(w.fontFamily).toBeUndefined();
  });
  it("複数あるときは名前の順の最初を使う", () => {
    const { def: d, others } = pickDesignTokens([{ kind: "design-tokens", name: "B" }, { kind: "message", name: "A" }, { kind: "design-tokens", name: "A" }]);
    expect(d?.name).toBe("A");
    expect(others.map((o) => o.name)).toEqual(["B"]);
  });
});

describe("見た目の決めごと: 書き出し", () => {
  it("CSS: 変数・暗い配色 (OS の設定と data-theme)・押せる部品の class", () => {
    const css = designTokensToCss(def({ colors: { primary: { light: "#111111", dark: "#eeeeee" }, dangerSoft: { light: "#fdecef" } }, pressed: { effect: "scale", durationMs: 150 } }), { sourceName: "AppStyle" });
    expect(css).toContain(`${colorVar("primary")}: #111111;`);
    expect(css).toContain("--color-danger-soft: #fdecef;");
    expect(css).toMatch(/@media \(prefers-color-scheme: dark\)[\s\S]*--color-primary: #eeeeee;/);
    expect(css).toContain(':root[data-theme="dark"]');
    expect(css).toContain(':root:not([data-theme="light"])');
    expect(css).toContain(".touch-target { min-height: var(--touch-min);");
    expect(css).toContain("transform: scale(");
    expect(css).toContain("--pressed-duration: 150ms;");
    expect(css).toContain("prefers-reduced-motion");
  });
  it("Tailwind: 値は全部 CSS の変数 (色を直書きしない)", () => {
    const th = designTokensToTailwind(def({ colors: { textMuted: { light: "#555555" } } }));
    expect(th.colors["text-muted"]).toBe("var(--color-text-muted)");
    for (const v of Object.values(th.colors)) expect(v).toMatch(/^var\(--color-[a-z-]+\)$/);
    expect(th.spacing.md).toBe("var(--space-md)");
    expect(th.minHeight.touch).toBe("var(--touch-min)");
    expect(designTokensToTailwindModule(undefined)).toContain("export const designTokensTheme");
  });
});

describe("見た目の決めごと: 書き出すファイルに値が紛れ込まない", () => {
  it("名前が注記を閉じる形なら、注記に名前を書かない", () => {
    const bad = "X */ require('child_process').execSync('x'); /*";
    const ts = designTokensToTailwindModule(def({}), { sourceName: bad });
    const css = designTokensToCss(def({}), { sourceName: bad });
    expect(ts).not.toContain("*/ require");
    expect(css).not.toContain("*/ require");
    expect(designTokensToCss(def({}), { sourceName: "AppStyle" })).toContain("design-tokens/AppStyle");
  });
  it("字の並びの注記の始まり・閉じていない引用符は読まない", () => {
    for (const f of ["Noto /* x", "\"Noto", "a */ b", "'Noto"]) expect(readDesignTokens(def({ fontFamily: f })).fontFamily).toBeUndefined();
    expect(readDesignTokens(def({ fontFamily: "\"Noto Sans JP\", sans-serif" })).fontFamily).toBe("\"Noto Sans JP\", sans-serif");
  });
});

describe("見た目の決めごと: 画面デザイナの紙面", () => {
  it("決めごとが無いときは、紙面の変数を 1 つも足さない (今までの見た目のまま)", () => {
    expect(designTokensPreviewVars(undefined, "light", "standard")).toEqual({});
    expect(designTokensPreviewVars(undefined, "dark", "compact")).toEqual({});
    expect(previewIsDark(undefined, "dark")).toBe(false);
  });
  it("決めごとの色が紙面の変数になる。暗いは暗い色を書いたときだけ", () => {
    const d = def({ colors: { primary: { light: "#111111", dark: "#eeeeee" }, background: { light: "#fafafa", dark: "#101010" } } });
    expect(designTokensPreviewVars(d, "light", "standard")["--pv-accent"]).toBe("#111111");
    expect(designTokensPreviewVars(d, "dark", "standard")["--pv-accent"]).toBe("#eeeeee");
    expect(previewIsDark(d, "dark")).toBe(true);
    const lightOnly = def({ colors: { primary: { light: "#111111" } } });
    expect(hasDarkColors(lightOnly)).toBe(false);
    expect(previewIsDark(lightOnly, "dark")).toBe(false);
  });
  it("暗い配色では、書いていない標準の役割も作るコードと同じ既定の暗い色で描く (地だけ暗く文字は暗いまま、にしない)", () => {
    const d = def({ colors: { background: { light: "#fafafa", dark: "#101010" } } });
    const v = designTokensPreviewVars(d, "dark", "standard");
    expect(v["--pv-page"]).toBe("#101010");
    expect(v["--pv-fg"]).toBe(DEFAULT_DESIGN_TOKENS.colors.text.dark);
    expect(v["--pv-bg"]).toBe(DEFAULT_DESIGN_TOKENS.colors.surface.dark);
    // 明るい配色は、書いた役割だけ (今までの見た目を保つ)
    expect(designTokensPreviewVars(d, "light", "standard")["--pv-fg"]).toBeUndefined();
  });
  it("詰めるの密度では余白が狭くなる", () => {
    const d = def({ spacing: { md: 20 } });
    const std = parseFloat(String(designTokensPreviewVars(d, "light", "standard")["--pv-gap"]));
    const cmp = parseFloat(String(designTokensPreviewVars(d, "light", "compact")["--pv-gap"]));
    expect(cmp).toBeLessThan(std);
  });
  it("押した反応は、決めごとの effect", () => {
    expect(designTokensPressedEffect(def({ pressed: { effect: "opacity" } }))).toBe("opacity");
    expect(designTokensPressedEffect(def())).toBe(DEFAULT_DESIGN_TOKENS.pressed.effect);
    expect(designTokensPressedEffect(undefined)).toBeUndefined();
  });
});

describe("見た目の決めごと: 点検", () => {
  it("既定の値だけの決めごとは、何も言わない", () => {
    expect(designTokensProblems(def(), [])).toEqual([]);
  });
  it("明るさの比が 4.5 未満の組を知らせる (書いた役割だけ)", () => {
    const ps = designTokensProblems(def({ colors: { text: { light: "#bbbbbb" } } }), []);
    expect(ps.some((p) => p.severity === "warning" && p.message.includes("明るさの比"))).toBe(true);
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 0);
  });
  it("暗い色を一部の役割だけに書いた・複数の決めごと・押せる大きさ・色の形", () => {
    const ps = designTokensProblems(def({ colors: { primary: { light: "#111111", dark: "#eeeeee" }, text: { light: "#000000" }, surface: { light: "red" } }, touchTarget: { minSize: 20 } }), ["Other"]);
    const text = ps.map((p) => p.message).join("\n");
    expect(text).toContain("暗い配色 (dark) を書いていない");
    expect(text).toContain("見た目の決めごとが複数あります");
    expect(text).toContain("24px 以上");
    expect(text).toContain("#rrggbb の形ではありません");
  });
  it("44px 未満と標準にない役割は情報", () => {
    const ps = designTokensProblems(def({ touchTarget: { minSize: 32 }, colors: { dangerSoft: { light: "#fdecef" } } }), []);
    expect(ps.every((p) => p.severity === "info")).toBe(true);
    expect(ps).toHaveLength(2);
  });
});
