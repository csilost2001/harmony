/**
 * 見た目の決めごと (汎用定義 design-tokens。#1859) の入力欄。
 * 色の役割 (明・暗)・字・余白・角・押せる大きさ・押した反応。全部省ける (空欄 = 書かない)。
 * 書いた値は、画面デザイナの紙面 (見本) と、作ったコードの CSS の変数 (npm run export:design-tokens) が読む。
 * 仕様: docs/spec/generic-definition-layer.md §4.2.3
 */
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import {
  COLOR_ROLE_LABELS, PRESSED_EFFECTS, PRESSED_EFFECT_LABELS, RADIUS_STEPS, RADIUS_STEP_LABELS, SPACE_STEPS, SPACE_STEP_LABELS,
  DEFAULT_DESIGN_TOKENS, STANDARD_COLOR_ROLES, TYPE_STEPS, TYPE_STEP_LABELS, colorVar, contrastRatio, designTokensPreviewVars, isHexColor, resolveDesignTokens,
  type PreviewColorScheme,
} from "@harmony/shared";
import type { GenericDefinition, GenericDesignTokenColor } from "../../types/v3/generic-definition";

const input: CSSProperties = { width: "100%", border: "1px solid var(--hm-border-strong)", borderRadius: "4px", padding: "4px 8px", fontSize: "0.88rem" };
const th: CSSProperties = { textAlign: "left", fontSize: "0.8rem", color: "var(--hm-fg-muted)", padding: "4px 6px", fontWeight: 600 };
const td: CSSProperties = { padding: "3px 4px", verticalAlign: "middle" };
const h3: CSSProperties = { fontSize: "1rem", marginBottom: "4px" };
const hint: CSSProperties = { fontSize: "0.8rem", color: "var(--hm-fg-muted)", fontWeight: "normal", marginLeft: "8px" };

type Update = (fn: (d: GenericDefinition) => GenericDefinition) => void;
interface Props { def: GenericDefinition; updateDef: Update; renderIssues: (paths: string[]) => ReactNode }

function Section({ title, hintText, children }: { title: string; hintText?: string; children: ReactNode }) {
  return <section style={{ marginBottom: "24px" }}><h3 style={h3}>{title}{hintText && <span style={hint}>{hintText}</span>}</h3>{children}</section>;
}

/** 欄を消す (空のオブジェクトも残さない) */
function without<K extends keyof GenericDefinition>(d: GenericDefinition, key: K): GenericDefinition {
  const { [key]: _x, ...rest } = d; void _x; return rest as GenericDefinition;
}

/** 色を選ぶ欄に渡せる 7 文字の形 (#abc → #aabbcc) */
const hex6 = (v: string): string => (v.length === 4 ? `#${v.slice(1).split("").map((x) => x + x).join("")}` : v);

/** 色 1 つの欄: 色を選ぶ + #rrggbb を打つ。空は「書かない」 */
function ColorInput({ value, fallback, label, onChange }: { value: string | undefined; fallback: string; label: string; onChange: (v: string | undefined) => void }) {
  const [text, setText] = useState(value ?? "");
  const [lastValue, setLastValue] = useState(value);
  // 外から値が変わったとき (取り消しなど) は、打っている途中の文字を捨てて合わせる
  if (value !== lastValue) { setLastValue(value); setText(value ?? ""); }
  const bad = text !== "" && !isHexColor(text);
  return (
    <span style={{ display: "inline-flex", gap: "4px", alignItems: "center", width: "100%" }}>
      <input type="color" aria-label={`${label} (色を選ぶ)`} value={hex6(isHexColor(value) ? value : fallback)} onChange={(e) => { setText(e.target.value); onChange(e.target.value); }} style={{ width: "32px", height: "28px", padding: 0, border: "1px solid var(--hm-border-strong)", borderRadius: "4px", opacity: value ? 1 : 0.35 }} />
      <input
        aria-label={label}
        value={text}
        placeholder="#rrggbb (空 = 書かない)"
        onChange={(e) => { const v = e.target.value.trim(); setText(v); if (v === "") onChange(undefined); else if (isHexColor(v)) onChange(v); }}
        aria-invalid={bad || undefined}
        style={{ ...input, fontFamily: "monospace", borderColor: bad ? "var(--hm-danger)" : undefined }}
      />
    </span>
  );
}

/** px の数の欄。空 = 書かない (入力例に、書かないときの既定の値を薄く出す) */
function PxInput({ value, label, min, max, fallback, onChange }: { value: number | undefined; label: string; min: number; max: number; fallback: number; onChange: (v: number | undefined) => void }) {
  return (
    <input type="number" aria-label={label} value={value ?? ""} min={min} max={max} placeholder={`既定: ${fallback}`}
      onChange={(e) => { const v = e.target.value === "" ? undefined : Number(e.target.value); onChange(v === undefined || Number.isNaN(v) ? undefined : v); }}
      style={{ ...input, width: "90px" }} />
  );
}

/** 小さな見本 (明・暗): 地の上の文字・控えめな文字・主のボタン・危ないボタン */
function MiniPreview({ def, scheme }: { def: GenericDefinition; scheme: PreviewColorScheme }) {
  const vars = designTokensPreviewVars(def, scheme) as CSSProperties;
  const t = resolveDesignTokens(def);
  const c = (role: string) => t.colors[role]?.[scheme];
  return (
    <div data-testid={`gd-tokens-preview-${scheme}`} data-theme-audit-skip style={{ ...vars, background: c("background"), color: c("text"), border: `1px solid ${c("border")}`, borderRadius: `${t.radius.large}px`, padding: `${t.spacing.md}px`, fontFamily: t.fontFamily, fontSize: `${t.typeScale.body}px`, minWidth: "220px", flex: "1 1 220px" }}>
      <div style={{ fontSize: `${t.typeScale.h2}px`, fontWeight: 700, marginBottom: `${t.spacing.sm}px` }}>{scheme === "dark" ? "暗い配色" : "明るい配色"}</div>
      <div style={{ background: c("surface"), border: `1px solid ${c("border")}`, borderRadius: `${t.radius.medium}px`, padding: `${t.spacing.sm}px` }}>
        <div>本文の文字</div>
        <div style={{ color: c("textMuted"), fontSize: `${t.typeScale.small}px` }}>控えめな文字 (補足)</div>
        <div style={{ display: "flex", gap: `${t.spacing.sm}px`, marginTop: `${t.spacing.sm}px`, flexWrap: "wrap" }}>
          <span style={{ background: c("primary"), color: c("onPrimary"), borderRadius: `${t.radius.medium}px`, padding: "0 14px", minHeight: `${t.touchTarget.minSize}px`, display: "inline-flex", alignItems: "center", fontWeight: 600 }}>主の操作</span>
          <span style={{ background: c("danger"), color: c("onDanger"), borderRadius: `${t.radius.medium}px`, padding: "0 14px", minHeight: `${t.touchTarget.minSize}px`, display: "inline-flex", alignItems: "center", fontWeight: 600 }}>危ない操作</span>
        </div>
      </div>
    </div>
  );
}

export function DesignTokensSection({ def, updateDef, renderIssues }: Props) {
  const colors = useMemo(() => def.colors ?? {}, [def.colors]);
  const [newRole, setNewRole] = useState("");
  const extraRoles = useMemo(() => Object.keys(colors).filter((r) => !(STANDARD_COLOR_ROLES as readonly string[]).includes(r)).sort(), [colors]);
  const resolved = resolveDesignTokens(def);

  const setColor = (role: string, which: "light" | "dark", v: string | undefined) => updateDef((p) => {
    const cur: Record<string, GenericDesignTokenColor> = { ...(p.colors ?? {}) };
    const c: Partial<GenericDesignTokenColor> = { ...(cur[role] ?? {}) };
    if (v === undefined) delete c[which]; else c[which] = v;
    // 明るい色は必須。暗い色を先に入れたら、明るい色を既定の値 (標準の役割) か同じ色で埋める (schema に合う形だけを保存する)
    if (!c.light && which === "dark" && c.dark) c.light = (DEFAULT_DESIGN_TOKENS.colors as Record<string, { light: string } | undefined>)[role]?.light ?? c.dark;
    if (!c.light) delete cur[role];
    else cur[role] = c as GenericDesignTokenColor;
    return Object.keys(cur).length ? { ...p, colors: cur } : without(p, "colors");
  });
  const removeRole = (role: string) => updateDef((p) => {
    const cur = { ...(p.colors ?? {}) }; delete cur[role];
    return Object.keys(cur).length ? { ...p, colors: cur } : without(p, "colors");
  });
  const setStep = <K extends "typeScale" | "spacing" | "radius">(key: K, step: string, v: number | undefined) => updateDef((p) => {
    const cur: Record<string, number> = { ...((p[key] as Record<string, number> | undefined) ?? {}) };
    if (v === undefined) delete cur[step]; else cur[step] = v;
    return Object.keys(cur).length ? { ...p, [key]: cur } : without(p, key);
  });
  const contrastOf = (fg: string, bg: string, scheme: "light" | "dark") => {
    if (!colors[fg] && !colors[bg]) return null;
    return contrastRatio(resolved.colors[fg][scheme], resolved.colors[bg][scheme]);
  };
  const roleRow = (role: string, custom: boolean) => {
    const c = colors[role];
    const pair = role === "text" ? "background" : role === "textMuted" ? "surface" : role === "onPrimary" ? "primary" : role === "onDanger" ? "danger" : null;
    const lr = pair ? contrastOf(role, pair, "light") : null;
    const dr = pair && c?.dark ? contrastOf(role, pair, "dark") : null;
    return (
      <tr key={role} data-testid={`gd-tokens-color-${role}`}>
        <td style={td}>
          <code>{role}</code>
          <div style={{ fontSize: "0.78rem", color: "var(--hm-fg-muted)" }}>{custom ? "独自の役割" : COLOR_ROLE_LABELS[role as keyof typeof COLOR_ROLE_LABELS]}</div>
        </td>
        <td style={td}><ColorInput value={c?.light} fallback={resolved.colors[role]?.light ?? resolved.colors.text.light} label={`${role} の明るい色`} onChange={(v) => setColor(role, "light", v)} /></td>
        <td style={td}><ColorInput value={c?.dark} fallback={resolved.colors[role]?.dark ?? resolved.colors.text.dark} label={`${role} の暗い色`} onChange={(v) => setColor(role, "dark", v)} /></td>
        <td style={{ ...td, fontSize: "0.78rem", whiteSpace: "nowrap", color: "var(--hm-fg-muted)" }}>
          <code>var({colorVar(role)})</code>
          {lr !== null && <div style={{ color: lr < 4.5 ? "var(--hm-danger)" : undefined }}>明 {lr.toFixed(1)}:1{lr < 4.5 ? " (4.5 未満)" : ""}</div>}
          {dr !== null && <div style={{ color: dr < 4.5 ? "var(--hm-danger)" : undefined }}>暗 {dr.toFixed(1)}:1{dr < 4.5 ? " (4.5 未満)" : ""}</div>}
        </td>
        <td style={td}>{custom && <button type="button" className="btn btn-outline-secondary btn-sm" aria-label={`役割 ${role} を削除`} onClick={() => removeRole(role)}>削除</button>}</td>
      </tr>
    );
  };
  const roleOk = /^[a-z][A-Za-z0-9]*$/.test(newRole) && !(newRole in colors) && !(STANDARD_COLOR_ROLES as readonly string[]).includes(newRole);

  return (
    <>
      <p data-testid="gd-tokens-note" style={{ margin: "0 0 16px", color: "var(--hm-fg-muted)", maxWidth: "820px", fontSize: "0.85rem" }}>
        ワークスペースに 1 つ置く、画面の見た目の決めごとです。画面の部品は意味だけを持ち、色や大きさはここで決めます。
        空欄は「書かない」で、画面デザイナの見本は今までの見た目のまま、作ったコードは既定の値になります。
        作ったコードは CSS の変数 (<code>var(--color-primary)</code> など) で受けます。書き出しは <code>npm run export:design-tokens</code>。
      </p>
      <Section title="見本" hintText="書いた値で描いた、明るい配色と暗い配色">
        <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", maxWidth: "820px" }}>
          <MiniPreview def={def} scheme="light" />
          <MiniPreview def={def} scheme="dark" />
        </div>
      </Section>
      <Section title="色の役割" hintText="明るい色を書くと役割が入る。暗い色を省くと、暗い配色でも明るい色のまま。暗い色を先に入れると、明るい色は既定の値で埋まる">
        {renderIssues(["colors"])}
        <table style={{ width: "100%", maxWidth: "980px", borderCollapse: "collapse" }} data-testid="gd-tokens-colors">
          <thead><tr><th style={th}>役割</th><th style={th}>明るい配色 (light)</th><th style={th}>暗い配色 (dark)</th><th style={th}>変数・明るさの比</th><th style={th} /></tr></thead>
          <tbody>
            {STANDARD_COLOR_ROLES.map((r) => roleRow(r, false))}
            {extraRoles.map((r) => roleRow(r, true))}
          </tbody>
        </table>
        <div style={{ display: "flex", gap: "6px", alignItems: "center", marginTop: "6px" }}>
          <input aria-label="足す役割の名前" value={newRole} onChange={(e) => setNewRole(e.target.value.trim())} placeholder="例: accentSoft" style={{ ...input, width: "200px" }} />
          <button type="button" className="btn btn-outline-primary btn-sm" data-testid="gd-tokens-add-role" disabled={!roleOk}
            onClick={() => { setColor(newRole, "light", resolved.colors.primary.light); setNewRole(""); }}>+ 独自の役割を足す</button>
          <span style={{ fontSize: "0.78rem", color: "var(--hm-fg-muted)" }}>英小文字で始まる英数字。紙面の見本には使われず、作ったコードの変数だけになります</span>
        </div>
      </Section>
      <Section title="字の形と大きさ" hintText="大きさは px">
        {renderIssues(["fontFamily", "typeScale"])}
        <label style={{ display: "block", maxWidth: "820px", marginBottom: "8px" }}>字の並び (font-family)
          <input aria-label="字の並び" value={def.fontFamily ?? ""} onChange={(e) => updateDef((p) => (e.target.value ? { ...p, fontFamily: e.target.value } : without(p, "fontFamily")))} placeholder={`例: "Noto Sans JP", sans-serif`} style={input} />
        </label>
        <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
          {TYPE_STEPS.map((s) => <label key={s} style={{ fontSize: "0.85rem" }}>{TYPE_STEP_LABELS[s]} <code>{s}</code><br /><PxInput value={def.typeScale?.[s]} label={`字の大きさ ${s}`} fallback={DEFAULT_DESIGN_TOKENS.typeScale[s]} min={8} max={96} onChange={(v) => setStep("typeScale", s, v)} /></label>)}
        </div>
      </Section>
      <Section title="余白と角の丸み" hintText="px">
        {renderIssues(["spacing", "radius"])}
        <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", marginBottom: "8px" }}>
          {SPACE_STEPS.map((s) => <label key={s} style={{ fontSize: "0.85rem" }}>{SPACE_STEP_LABELS[s]} <code>{s}</code><br /><PxInput value={def.spacing?.[s]} label={`余白 ${s}`} fallback={DEFAULT_DESIGN_TOKENS.spacing[s]} min={0} max={128} onChange={(v) => setStep("spacing", s, v)} /></label>)}
        </div>
        <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
          {RADIUS_STEPS.map((s) => <label key={s} style={{ fontSize: "0.85rem" }}>{RADIUS_STEP_LABELS[s]} <code>{s}</code><br /><PxInput value={def.radius?.[s]} label={`角の丸み ${s}`} fallback={DEFAULT_DESIGN_TOKENS.radius[s]} min={0} max={64} onChange={(v) => setStep("radius", s, v)} /></label>)}
        </div>
      </Section>
      <Section title="押せる大きさと押した反応" hintText="スマホで使う画面は 44px 以上を勧めます">
        {renderIssues(["touchTarget", "pressed"])}
        <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", alignItems: "flex-end" }}>
          <label style={{ fontSize: "0.85rem" }}>最小の大きさ (px)<br />
            <PxInput value={def.touchTarget?.minSize} label="押せる部品の最小の大きさ" fallback={DEFAULT_DESIGN_TOKENS.touchTarget.minSize} min={16} max={96} onChange={(v) => updateDef((p) => (v === undefined ? without(p, "touchTarget") : { ...p, touchTarget: { minSize: v } }))} />
          </label>
          <label style={{ fontSize: "0.85rem" }}>押したときの反応<br />
            <select aria-label="押したときの反応" value={def.pressed?.effect ?? ""} style={{ ...input, width: "160px" }}
              onChange={(e) => updateDef((p) => {
                const next = { ...(p.pressed ?? {}) } as NonNullable<GenericDefinition["pressed"]>;
                if (e.target.value) next.effect = e.target.value as NonNullable<typeof next.effect>; else delete next.effect;
                return Object.keys(next).length ? { ...p, pressed: next } : without(p, "pressed");
              })}>
              <option value="">（書かない = 暗くする）</option>
              {PRESSED_EFFECTS.map((x) => <option key={x} value={x}>{PRESSED_EFFECT_LABELS[x]}</option>)}
            </select>
          </label>
          <label style={{ fontSize: "0.85rem" }}>反応の時間 (ミリ秒)<br />
            <PxInput value={def.pressed?.durationMs} label="押した反応の時間" fallback={DEFAULT_DESIGN_TOKENS.pressed.durationMs} min={0} max={1000} onChange={(v) => updateDef((p) => {
              const next = { ...(p.pressed ?? {}) } as NonNullable<GenericDefinition["pressed"]>;
              if (v === undefined) delete next.durationMs; else next.durationMs = Math.round(v);
              return Object.keys(next).length ? { ...p, pressed: next } : without(p, "pressed");
            })} />
          </label>
        </div>
      </Section>
    </>
  );
}
