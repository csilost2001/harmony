/**
 * 見た目の決めごと (汎用定義 design-tokens/HouseholdStyle) の Tailwind の theme.extend。
 * npm run export:design-tokens -- --format tailwind が作る。値は CSS の変数 (design-tokens.css) で受ける。
 * tailwind.config.ts で `theme: { extend: designTokensTheme }` として読む。
 */
export const designTokensTheme = {
  "colors": {
    "background": "var(--color-background)",
    "surface": "var(--color-surface)",
    "text": "var(--color-text)",
    "text-muted": "var(--color-text-muted)",
    "border": "var(--color-border)",
    "primary": "var(--color-primary)",
    "on-primary": "var(--color-on-primary)",
    "danger": "var(--color-danger)",
    "on-danger": "var(--color-on-danger)",
    "warning": "var(--color-warning)",
    "success": "var(--color-success)",
    "focus": "var(--color-focus)",
    "danger-soft": "var(--color-danger-soft)",
    "primary-soft": "var(--color-primary-soft)",
    "success-soft": "var(--color-success-soft)"
  },
  "fontFamily": {
    "app": [
      "var(--font-family)"
    ]
  },
  "fontSize": {
    "small": "var(--font-size-small)",
    "body": "var(--font-size-body)",
    "h3": "var(--font-size-h3)",
    "h2": "var(--font-size-h2)",
    "h1": "var(--font-size-h1)"
  },
  "spacing": {
    "xs": "var(--space-xs)",
    "sm": "var(--space-sm)",
    "md": "var(--space-md)",
    "lg": "var(--space-lg)",
    "xl": "var(--space-xl)"
  },
  "borderRadius": {
    "small": "var(--radius-small)",
    "medium": "var(--radius-medium)",
    "large": "var(--radius-large)"
  },
  "minHeight": {
    "touch": "var(--touch-min)"
  },
  "minWidth": {
    "touch": "var(--touch-min)"
  }
};
