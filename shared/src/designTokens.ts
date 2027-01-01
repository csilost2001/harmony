/**
 * 見た目の決めごと (汎用定義 design-tokens。#1859) の型と純関数。
 *
 * プロジェクトに 1 つ置き、色の役割 (明・暗)・字の段・余白の段・角・押せる大きさ・押した反応を決める。
 * 画面の部品は意味だけを持ち (色や px を持たない。screen-layout.md §2.2)、見本 (画面デザイナの紙面) と
 * 作ったコードは、ここから作る CSS の変数で色と寸法を受ける。
 *
 * - 紙面: `designTokensPreviewVars` が紙面の `--pv-*` を上書きする。決めごとが無ければ何も上書きしない (今までの見た目のまま)
 * - 作ったコード: `designTokensToCss` (`:root` の変数・暗い配色・押した反応の class) と `designTokensToTailwind` (theme.extend)。
 *   決めごとが無いときは `DEFAULT_DESIGN_TOKENS` の値で作る (変数で受ける形は同じ)。書き出しは npm run export:design-tokens
 * - 点検: `designTokensProblems` (複数の決めごと・暗い配色の抜け・文字と地の明るさの差・押せる大きさ)
 *
 * 副作用のない関数だけを置く。仕様: docs/spec/generic-definition-layer.md §4.2.3 / docs/spec/screen-layout.md §6.5
 */

/** 色 1 つ (明るい配色と暗い配色)。#rrggbb か #rgb */
export interface DesignTokenColor {
  light: string;
  dark?: string;
  description?: string;
}

export type DesignTypeStep = "small" | "body" | "h3" | "h2" | "h1";
export type DesignSpaceStep = "xs" | "sm" | "md" | "lg" | "xl";
export type DesignRadiusStep = "small" | "medium" | "large";
export type DesignPressedEffect = "darken" | "opacity" | "scale" | "none";

/** 見た目の決めごとの欄 (汎用定義の共通の欄 kind / name / purpose … は別。全部省ける) */
export interface DesignTokensFields {
  /** 色の役割 → 色。標準の役割 (STANDARD_COLOR_ROLES) のほか、独自の役割も書ける */
  colors?: Record<string, DesignTokenColor>;
  /** 字の並び (CSS の font-family の値) */
  fontFamily?: string;
  /** 字の大きさの段 (px) */
  typeScale?: Partial<Record<DesignTypeStep, number>>;
  /** 余白の段 (px) */
  spacing?: Partial<Record<DesignSpaceStep, number>>;
  /** 角の丸み (px) */
  radius?: Partial<Record<DesignRadiusStep, number>>;
  /** 押せる部品 (ボタン・入力欄・リンク) の最小の大きさ (px) */
  touchTarget?: { minSize?: number };
  /** 押したときの反応 */
  pressed?: { effect?: DesignPressedEffect; durationMs?: number };
}

/** 標準の色の役割。紙面と作ったコードはこの名前で受ける (順は画面の並び) */
export const STANDARD_COLOR_ROLES = [
  "background", "surface", "text", "textMuted", "border",
  "primary", "onPrimary", "danger", "onDanger", "warning", "success", "focus",
] as const;
export type StandardColorRole = (typeof STANDARD_COLOR_ROLES)[number];

export const COLOR_ROLE_LABELS: Record<StandardColorRole, string> = {
  background: "画面の地",
  surface: "面 (カード・入力欄・表) の地",
  text: "文字",
  textMuted: "控えめな文字 (補足・ラベル)",
  border: "線 (枠・区切り)",
  primary: "主の操作 (主のボタン・リンク)",
  onPrimary: "主の操作の上の文字",
  danger: "危ない操作・誤り",
  onDanger: "危ない操作の上の文字",
  warning: "注意",
  success: "済んだ・良い",
  focus: "キーボードで選んでいる所の輪",
};

export const TYPE_STEPS: readonly DesignTypeStep[] = ["small", "body", "h3", "h2", "h1"];
export const TYPE_STEP_LABELS: Record<DesignTypeStep, string> = { small: "小さい字 (補足)", body: "本文", h3: "小見出し", h2: "中見出し", h1: "画面の見出し" };
export const SPACE_STEPS: readonly DesignSpaceStep[] = ["xs", "sm", "md", "lg", "xl"];
export const SPACE_STEP_LABELS: Record<DesignSpaceStep, string> = { xs: "ごく狭い", sm: "狭い", md: "ふつう (部品の間)", lg: "広い (区画の内側)", xl: "ごく広い" };
export const RADIUS_STEPS: readonly DesignRadiusStep[] = ["small", "medium", "large"];
export const RADIUS_STEP_LABELS: Record<DesignRadiusStep, string> = { small: "小 (印・小さな札)", medium: "中 (ボタン・入力欄)", large: "大 (カード・区画)" };
export const PRESSED_EFFECTS: readonly DesignPressedEffect[] = ["darken", "opacity", "scale", "none"];
export const PRESSED_EFFECT_LABELS: Record<DesignPressedEffect, string> = { darken: "暗くする", opacity: "薄くする", scale: "少し縮める", none: "反応なし" };

export interface ResolvedDesignTokens {
  colors: Record<string, { light: string; dark: string }>;
  fontFamily: string;
  typeScale: Record<DesignTypeStep, number>;
  spacing: Record<DesignSpaceStep, number>;
  radius: Record<DesignRadiusStep, number>;
  touchTarget: { minSize: number };
  pressed: { effect: DesignPressedEffect; durationMs: number };
}

/**
 * 決めごとが無いときの値 (作ったコードの既定)。明るい配色は、画面デザイナの紙面の今までの色に近い。
 * 紙面には使わない (紙面は、決めごとが無ければ今までのまま)。
 */
export const DEFAULT_DESIGN_TOKENS: ResolvedDesignTokens = {
  colors: {
    background: { light: "#f6f7f9", dark: "#111418" },
    surface: { light: "#ffffff", dark: "#1b1f26" },
    text: { light: "#1f2633", dark: "#e6e9ef" },
    textMuted: { light: "#5b6475", dark: "#a3acbb" },
    border: { light: "#d9dee6", dark: "#3a414d" },
    primary: { light: "#2f5bd3", dark: "#8fb0ff" },
    onPrimary: { light: "#ffffff", dark: "#0b1020" },
    danger: { light: "#c73a3a", dark: "#ff8a8a" },
    onDanger: { light: "#ffffff", dark: "#1a0b0b" },
    warning: { light: "#8a5a00", dark: "#f2c15b" },
    success: { light: "#1e7a4a", dark: "#6fd8a0" },
    focus: { light: "#2f5bd3", dark: "#8fb0ff" },
  },
  fontFamily: 'system-ui, -apple-system, "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif',
  typeScale: { small: 12, body: 14, h3: 16, h2: 18, h1: 22 },
  spacing: { xs: 4, sm: 8, md: 16, lg: 24, xl: 32 },
  radius: { small: 4, medium: 6, large: 10 },
  touchTarget: { minSize: 44 },
  pressed: { effect: "darken", durationMs: 100 },
};

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
export const isHexColor = (v: unknown): v is string => typeof v === "string" && HEX.test(v);

/** lowerCamelCase → kebab-case (textMuted → text-muted) */
export const kebab = (s: string): string => s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();

/** 色の役割の CSS の変数の名前 (--color-text-muted) */
export const colorVar = (role: string): string => `--color-${kebab(role)}`;

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const ROLE_NAME = /^[a-z][A-Za-z0-9]*$/;
/**
 * font-family に入れてよい値。CSS を壊す ; { } < > \ と改行、注記の印になる / と *、閉じていない引用符を通さない
 * (schema の fontFamily の pattern と同じ形)
 */
const SAFE_FONT = /^(?:[^;{}<>\\/*"'\n\r]|"[^;{}<>\\/*"\n\r]*"|'[^;{}<>\\/*'\n\r]*')+$/;
/** 書き出すファイルの注記に入れてよい決めごとの名前 (注記を閉じる印などを通さない) */
const SAFE_SOURCE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,99}$/;
const sourceLabel = (name: string | undefined): string | undefined => (name && SAFE_SOURCE_NAME.test(name) ? name : undefined);

/**
 * 汎用定義の並びから、見た目の決めごとを選ぶ。プロジェクトに 1 つが決まりで、複数あれば名前の順の最初を使う
 * (ほかは `others` に返す。点検が知らせる)。
 */
export function pickDesignTokens<T extends { kind: string; name: string }>(defs: readonly T[] | undefined): { def: T | undefined; others: T[] } {
  const list = (defs ?? []).filter((g) => g.kind === "design-tokens").sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { def: list[0], others: list.slice(1) };
}

/** 決めごとの欄を、形の合うものだけにして読む (壊れた値は無いものとして扱う) */
export function readDesignTokens(def: unknown): DesignTokensFields {
  if (!isRecord(def)) return {};
  const out: DesignTokensFields = {};
  if (isRecord(def.colors)) {
    const colors: Record<string, DesignTokenColor> = {};
    for (const [role, c] of Object.entries(def.colors)) {
      if (!ROLE_NAME.test(role) || !isRecord(c) || !isHexColor(c.light)) continue;
      colors[role] = { light: c.light, ...(isHexColor(c.dark) ? { dark: c.dark } : {}), ...(typeof c.description === "string" ? { description: c.description } : {}) };
    }
    if (Object.keys(colors).length) out.colors = colors;
  }
  if (typeof def.fontFamily === "string" && def.fontFamily.trim() && SAFE_FONT.test(def.fontFamily)) out.fontFamily = def.fontFamily.trim();
  const steps = <K extends string>(v: unknown, keys: readonly K[]): Partial<Record<K, number>> | undefined => {
    if (!isRecord(v)) return undefined;
    const o: Partial<Record<K, number>> = {};
    for (const k of keys) { const n = num(v[k]); if (n !== undefined && n >= 0) o[k] = n; }
    return Object.keys(o).length ? o : undefined;
  };
  const ts = steps(def.typeScale, TYPE_STEPS); if (ts) out.typeScale = ts;
  const sp = steps(def.spacing, SPACE_STEPS); if (sp) out.spacing = sp;
  const rd = steps(def.radius, RADIUS_STEPS); if (rd) out.radius = rd;
  if (isRecord(def.touchTarget)) { const m = num(def.touchTarget.minSize); if (m !== undefined && m >= 0) out.touchTarget = { minSize: m }; }
  if (isRecord(def.pressed)) {
    const effect = PRESSED_EFFECTS.includes(def.pressed.effect as DesignPressedEffect) ? (def.pressed.effect as DesignPressedEffect) : undefined;
    const d = num(def.pressed.durationMs);
    const durationMs = d !== undefined && d >= 0 ? d : undefined;
    if (effect || durationMs !== undefined) out.pressed = { ...(effect ? { effect } : {}), ...(durationMs !== undefined ? { durationMs } : {}) };
  }
  return out;
}

/** 書いていない所を既定の値で埋めた決めごと (作ったコードの変数は、全部の役割・段がそろう) */
export function resolveDesignTokens(def: unknown): ResolvedDesignTokens {
  const t = readDesignTokens(def);
  const D = DEFAULT_DESIGN_TOKENS;
  const colors: Record<string, { light: string; dark: string }> = {};
  for (const [role, c] of Object.entries(D.colors)) colors[role] = { ...c };
  // 明るい色だけを書いた役割は、暗い配色でも同じ色 (既定の暗い色を混ぜると、書いた人の意図と離れる)
  for (const [role, c] of Object.entries(t.colors ?? {})) colors[role] = { light: c.light, dark: c.dark ?? c.light };
  return {
    colors,
    fontFamily: t.fontFamily ?? D.fontFamily,
    typeScale: { ...D.typeScale, ...t.typeScale },
    spacing: { ...D.spacing, ...t.spacing },
    radius: { ...D.radius, ...t.radius },
    touchTarget: { minSize: t.touchTarget?.minSize ?? D.touchTarget.minSize },
    pressed: { effect: t.pressed?.effect ?? D.pressed.effect, durationMs: t.pressed?.durationMs ?? D.pressed.durationMs },
  };
}

/** 暗い配色を 1 つでも書いたか (紙面の「暗い配色」を選べるか) */
export function hasDarkColors(def: unknown): boolean {
  return Object.values(readDesignTokens(def).colors ?? {}).some((c) => !!c.dark);
}

const PRESSED_RULES: Record<DesignPressedEffect, string> = {
  darken: "filter: brightness(0.88);",
  opacity: "opacity: 0.72;",
  scale: "transform: scale(0.97);",
  none: "",
};

/** 役割の並び (標準の役割を先に、独自の役割は名前の順) */
function roleOrder(colors: Record<string, unknown>): string[] {
  const std = STANDARD_COLOR_ROLES.filter((r) => r in colors);
  const extra = Object.keys(colors).filter((r) => !(STANDARD_COLOR_ROLES as readonly string[]).includes(r)).sort();
  return [...std, ...extra];
}

/**
 * 作ったコードが読む CSS (変数・暗い配色・押した反応と押せる大きさの class)。決めごとが無ければ既定の値で作る。
 * 暗い配色は、`<html data-theme="dark">` か、data-theme を書かずに端末の設定が暗いとき。`data-theme="light"` で明るいままにできる。
 */
export function designTokensToCss(def: unknown, opts: { sourceName?: string } = {}): string {
  const t = resolveDesignTokens(def);
  const roles = roleOrder(t.colors);
  const light = roles.map((r) => `  ${colorVar(r)}: ${t.colors[r].light};`);
  const dark = roles.map((r) => `  ${colorVar(r)}: ${t.colors[r].dark};`);
  const lines: string[] = [
    "/*",
    ` * 見た目の決めごと${sourceLabel(opts.sourceName) ? ` (汎用定義 design-tokens/${sourceLabel(opts.sourceName)})` : opts.sourceName ? " (汎用定義 design-tokens)" : " (決めごとが無いので既定の値)"} から作った CSS の変数。`,
    " * このファイルは npm run export:design-tokens が作る。手で直さず、設計の決めごとを直して作り直す。",
    " * 画面のコードは色・寸法を直書きせず、ここの変数 (var(--color-primary) など) で受ける。",
    " */",
    ":root {",
    "  color-scheme: light;",
    ...light,
    `  --font-family: ${t.fontFamily};`,
    ...TYPE_STEPS.map((s) => `  --font-size-${s}: ${t.typeScale[s]}px;`),
    ...SPACE_STEPS.map((s) => `  --space-${s}: ${t.spacing[s]}px;`),
    ...RADIUS_STEPS.map((s) => `  --radius-${s}: ${t.radius[s]}px;`),
    `  --touch-min: ${t.touchTarget.minSize}px;`,
    `  --pressed-duration: ${t.pressed.durationMs}ms;`,
    "}",
    "",
    "@media (prefers-color-scheme: dark) {",
    "  :root:not([data-theme=\"light\"]) {",
    "    color-scheme: dark;",
    ...dark.map((l) => `  ${l}`),
    "  }",
    "}",
    ":root[data-theme=\"dark\"] {",
    "  color-scheme: dark;",
    ...dark,
    "}",
    "",
    "/* 押せる部品: 最小の大きさと、押したときの反応 */",
    ".touch-target { min-height: var(--touch-min); min-width: var(--touch-min); }",
  ];
  const rule = PRESSED_RULES[t.pressed.effect];
  if (rule) {
    // 押した反応と色の変化 (hover) を、同じ時間で移ろわせる。Tailwind の transition-colors などを一緒に付けると、あとに読む
    // utilities が transition-property を上書きして押した反応が一瞬になるので、pressable には transition-* を付けない (手順書 Step 3-B の 5)
    lines.push(".pressable { transition: filter var(--pressed-duration) ease, opacity var(--pressed-duration) ease, transform var(--pressed-duration) ease, background-color var(--pressed-duration) ease, border-color var(--pressed-duration) ease, color var(--pressed-duration) ease; }");
    lines.push(`.pressable:active:not(:disabled) { ${rule} }`);
    lines.push("@media (prefers-reduced-motion: reduce) { .pressable { transition: none; } }");
  } else {
    lines.push("/* 押した反応: なし (決めごとの pressed.effect = none) */");
  }
  lines.push(":focus-visible { outline: 2px solid var(--color-focus); outline-offset: 2px; }");
  lines.push("");
  return lines.join("\n");
}

export interface DesignTokensTailwindTheme {
  colors: Record<string, string>;
  fontFamily: Record<string, string[]>;
  fontSize: Record<string, string>;
  spacing: Record<string, string>;
  borderRadius: Record<string, string>;
  minHeight: Record<string, string>;
  minWidth: Record<string, string>;
}

/** Tailwind の theme.extend (色は変数で受ける。bg-primary / text-text-muted / p-md / rounded-medium / text-body / min-h-touch) */
export function designTokensToTailwind(def: unknown): DesignTokensTailwindTheme {
  const t = resolveDesignTokens(def);
  const colors: Record<string, string> = {};
  for (const r of roleOrder(t.colors)) colors[kebab(r)] = `var(${colorVar(r)})`;
  return {
    colors,
    fontFamily: { app: ["var(--font-family)"] },
    fontSize: Object.fromEntries(TYPE_STEPS.map((s) => [s, `var(--font-size-${s})`])),
    spacing: Object.fromEntries(SPACE_STEPS.map((s) => [s, `var(--space-${s})`])),
    borderRadius: Object.fromEntries(RADIUS_STEPS.map((s) => [s, `var(--radius-${s})`])),
    minHeight: { touch: "var(--touch-min)" },
    minWidth: { touch: "var(--touch-min)" },
  };
}

/** Tailwind の設定に読み込む小さな TS のファイル (theme.extend) */
export function designTokensToTailwindModule(def: unknown, opts: { sourceName?: string } = {}): string {
  return [
    "/**",
    ` * 見た目の決めごと${sourceLabel(opts.sourceName) ? ` (汎用定義 design-tokens/${sourceLabel(opts.sourceName)})` : opts.sourceName ? " (汎用定義 design-tokens)" : " (既定の値)"} の Tailwind の theme.extend。`,
    " * npm run export:design-tokens -- --format tailwind が作る。値は CSS の変数 (design-tokens.css) で受ける。",
    " * tailwind.config.ts で `theme: { extend: designTokensTheme }` として読む。",
    " */",
    `export const designTokensTheme = ${JSON.stringify(designTokensToTailwind(def), null, 2)};`,
    "",
  ].join("\n");
}

// ── 紙面 (画面デザイナの見本) ─────────────────────────────────────────────

export type PreviewColorScheme = "light" | "dark";

/**
 * 紙面の変数 (`--pv-*`) の上書き。決めごとに書いた所だけを上書きし、書いていない所は紙面の今までの値のまま。
 * 決めごとが無ければ空 (見た目は変わらない)。暗い配色 (暗い色を 1 つでも書いたとき) は、全部の標準の役割を
 * 作るコードと同じ値 (書いていない役割は既定の暗い色) で描く。
 * 紙面の color-scheme は、呼び出し側が `previewIsDark` で決める (変数でないため)。
 */
export function designTokensPreviewVars(def: unknown, scheme: PreviewColorScheme = "light", density: "standard" | "compact" = "standard"): Record<string, string> {
  if (!def) return {};
  const t = readDesignTokens(def);
  const out: Record<string, string> = {};
  // 暗い配色は、作るコードと同じ値 (書いていない標準の役割は既定の暗い色) で描く。紙面の今までの明るい値を残すと、
  // 地だけ暗く文字は暗いまま、のように読めなくなるため。明るい配色は、書いた役割だけを上書きする (今までの見た目を保つ)
  const dark = scheme === "dark" && hasDarkColors(def) ? resolveDesignTokens(def).colors : undefined;
  const c = (role: string): string | undefined => {
    if (dark) return dark[role]?.dark;
    return t.colors?.[role]?.light;
  };
  const set = (name: string, v: string | undefined) => { if (v !== undefined) out[name] = v; };
  const bg = c("background"), surface = c("surface"), text = c("text"), muted = c("textMuted"), border = c("border");
  const primary = c("primary"), warning = c("warning");
  set("--pv-page", bg);
  set("--pv-bg", surface);
  set("--pv-fg", text);
  set("--pv-muted", muted);
  if (text && muted) out["--pv-fg-2"] = `color-mix(in srgb, ${text} 55%, ${muted})`;
  else set("--pv-fg-2", text ?? muted);
  set("--pv-line", border);
  if (border) out["--pv-line-strong"] = `color-mix(in srgb, ${border} 78%, ${text ?? "#000000"})`;
  if (surface || text) out["--pv-fill"] = `color-mix(in srgb, ${surface ?? "#ffffff"} 93%, ${text ?? "#000000"})`;
  set("--pv-accent", primary);
  if (primary) out["--pv-accent-soft"] = `color-mix(in srgb, ${primary} 12%, ${surface ?? "#ffffff"})`;
  set("--pv-on-accent", c("onPrimary"));
  set("--pv-danger", c("danger"));
  set("--pv-on-danger", c("onDanger"));
  set("--pv-warn", warning);
  if (warning) out["--pv-warn-soft"] = `color-mix(in srgb, ${warning} 14%, ${surface ?? "#ffffff"})`;
  set("--pv-success", c("success"));
  set("--pv-focus", c("focus"));
  // 字・余白・角・押せる大きさ (詰めた表示は、余白を 6 割・本文を 1px 小さく)
  const k = density === "compact" ? 0.6 : 1;
  if (t.fontFamily) out["--pv-font-family"] = t.fontFamily;
  const ts = t.typeScale ?? {};
  if (ts.body !== undefined) out["--pv-font"] = `${density === "compact" ? Math.max(ts.body - 1, 1) : ts.body}px`;
  if (ts.small !== undefined) out["--pv-small"] = `${ts.small}px`;
  if (ts.h1 !== undefined) out["--pv-h1"] = `${ts.h1}px`;
  if (ts.h2 !== undefined) out["--pv-h2"] = `${ts.h2}px`;
  if (ts.h3 !== undefined) out["--pv-h3"] = `${ts.h3}px`;
  const sp = t.spacing ?? {};
  if (sp.md !== undefined) out["--pv-gap"] = `${Math.round(sp.md * k)}px`;
  if (sp.lg !== undefined) out["--pv-pad"] = `${Math.round(sp.lg * k)}px`;
  const rd = t.radius ?? {};
  if (rd.small !== undefined) out["--pv-radius-sm"] = `${rd.small}px`;
  if (rd.medium !== undefined) out["--pv-radius"] = `${rd.medium}px`;
  if (rd.large !== undefined) out["--pv-radius-lg"] = `${rd.large}px`;
  if (t.touchTarget?.minSize !== undefined) out["--pv-touch"] = `${t.touchTarget.minSize}px`;
  if (t.pressed?.durationMs !== undefined) out["--pv-pressed-duration"] = `${t.pressed.durationMs}ms`;
  return out;
}

/** 紙面を暗い配色で描くか (暗い配色を選び、決めごとに暗い色があるとき) */
export function previewIsDark(def: unknown, scheme: PreviewColorScheme): boolean {
  return scheme === "dark" && !!def && hasDarkColors(def);
}

/** 紙面の押した反応 (data-pressed に入れる値。決めごとに書いていなければ undefined = 今までのまま) */
export function designTokensPressedEffect(def: unknown): DesignPressedEffect | undefined {
  // 決めごとがあれば、書き出しの CSS と同じ値 (書いていなければ既定)。決めごとが無ければ反応なし (今までの紙面)
  return isRecord(def) ? resolveDesignTokens(def).pressed.effect : undefined;
}

// ── 点検 ──────────────────────────────────────────────────────────────────

/** 相対輝度 (WCAG 2.x) */
function luminance(hex: string): number {
  let h = hex.slice(1);
  if (h.length === 3) h = h.split("").map((x) => x + x).join("");
  const ch = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}

/** 2 つの色の明るさの比 (1〜21) */
export function contrastRatio(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** 文字と地の組。どちらかを書いていなければ既定の色で比べる (どちらも書いていない組は見ない) */
const CONTRAST_PAIRS: ReadonlyArray<[StandardColorRole, StandardColorRole]> = [
  ["text", "background"], ["text", "surface"], ["textMuted", "surface"],
  ["onPrimary", "primary"], ["onDanger", "danger"],
];

export interface DesignTokensProblem {
  severity: "error" | "warning" | "info";
  message: string;
}

/**
 * 決めごと 1 つの点検。`others` は、同じプロジェクトのほかの決めごとの名前 (複数あるとき)。
 * - 複数の決めごと (warning。名前の順の最初だけを使う)
 * - 色の形の誤り (warning。スキーマも止めるが、壊れた値を黙って捨てないよう知らせる)
 * - 暗い配色を一部の役割にだけ書いた (warning。書いていない役割は、暗い配色でも明るい色のまま)
 * - 文字と地の明るさの比が 4.5 未満 (warning。WCAG 2.x の AA)
 * - 押せる大きさが 24px 未満 (warning。WCAG 2.2 の 2.5.8)・44px 未満 (info)
 * - 標準にない役割 (info。紙面は使わず、作ったコードの変数だけになる)
 */
export function designTokensProblems(def: unknown, others: readonly string[] = []): DesignTokensProblem[] {
  const out: DesignTokensProblem[] = [];
  if (others.length) out.push({ severity: "warning", message: `見た目の決めごとが複数あります (ほかに ${others.join("・")})。プロジェクトに 1 つにしてください。名前の順の最初だけを使い、ほかは紙面にも作ったコードにも使いません` });
  const raw = isRecord(def) && isRecord(def.colors) ? def.colors : {};
  for (const [role, c] of Object.entries(raw)) {
    if (!ROLE_NAME.test(role)) out.push({ severity: "warning", message: `色の役割の名前「${role}」は、英小文字で始まる英数字 (例: textMuted) にしてください。この役割は使われません` });
    else if (!isRecord(c) || !isHexColor(c.light)) out.push({ severity: "warning", message: `色の役割「${role}」の明るい色 (light) が #rrggbb の形ではありません。この役割は使われません` });
    else if (c.dark !== undefined && !isHexColor(c.dark)) out.push({ severity: "warning", message: `色の役割「${role}」の暗い色 (dark) が #rrggbb の形ではありません。暗い配色でも明るい色のままになります` });
  }
  const colors = readDesignTokens(def).colors ?? {};
  const withDark = Object.entries(colors).filter(([, c]) => c.dark).map(([r]) => r);
  const noDark = Object.entries(colors).filter(([, c]) => !c.dark).map(([r]) => r);
  if (withDark.length && noDark.length) out.push({ severity: "warning", message: `暗い配色 (dark) を書いていない色の役割があります (${noDark.join("・")})。暗い配色でも明るい色のままになり、読みにくくなることがあります` });
  const resolved = resolveDesignTokens(def);
  for (const scheme of ["light", "dark"] as const) {
    if (scheme === "dark" && !withDark.length) continue;
    for (const [fg, bg] of CONTRAST_PAIRS) {
      if (!colors[fg] && !colors[bg]) continue;
      const f = resolved.colors[fg][scheme];
      const b = resolved.colors[bg][scheme];
      const r = contrastRatio(f, b);
      if (r < 4.5) out.push({ severity: "warning", message: `${scheme === "dark" ? "暗い" : "明るい"}配色で、「${COLOR_ROLE_LABELS[fg]}」(${fg} ${f}) と「${COLOR_ROLE_LABELS[bg]}」(${bg} ${b}) の明るさの比が ${(Math.floor(r * 100) / 100).toFixed(2)} です。文字を読めるように 4.5 以上にしてください` });
    }
  }
  const min = readDesignTokens(def).touchTarget?.minSize;
  if (min !== undefined && min < 24) out.push({ severity: "warning", message: `押せる部品の最小の大きさ (touchTarget.minSize) が ${min}px です。指で押しにくいので 24px 以上 (できれば 44px 以上) にしてください` });
  else if (min !== undefined && min < 44) out.push({ severity: "info", message: `押せる部品の最小の大きさ (touchTarget.minSize) が ${min}px です。スマホで使う画面なら 44px 以上を勧めます` });
  const extra = Object.keys(colors).filter((r) => !(STANDARD_COLOR_ROLES as readonly string[]).includes(r));
  if (extra.length) out.push({ severity: "info", message: `標準にない色の役割 (${extra.join("・")}) は、紙面の見本には使われず、作ったコードの変数 (${extra.map(colorVar).join("・")}) だけになります` });
  return out;
}
