/**
 * 入力の検証の生成 (#1647)。処理フローの inputs と validation の工程の rules、画面項目の制約から、
 * - サーバ: class-validator の DTO (TypeScript NestJS)
 * - 画面: 依存の無い、入力の確かめの関数
 * を作る。同じ設計からは同じ出力になる (AI が書き写さない)。
 *
 * DTO にできないもの (custom の式・条件つきの rules・入れ子の欄・条件つきの工程の中の検証) は捨てずに、
 * DTO の先頭の注釈と報告 (validation-report.md) に「Service に書くもの」として出す。
 *
 * 純粋関数で、書き込まない。書き出しは scripts/export-validation.mjs (npm run export:validation)。
 */
import type { DesignDocInput, DocFlow, DocScreen } from "./designDocument.js";
import type { FlowStep } from "./flowStructure.js";
import { stepChildLists } from "./flowWords.js";
import { isInputItem, resolveItem, type TestItemLike } from "./testViewpoints.js";

type Action = DocFlow["actions"][number];
type Ctx = Pick<DesignDocInput, "limits" | "regex" | "messages">;

export interface ValidationRuleLike {
  field?: string;
  type?: string;
  severity?: string;
  pattern?: string;
  patternRef?: string;
  length?: number;
  lengthRef?: string;
  min?: number;
  max?: number;
  minRef?: string;
  maxRef?: string;
  values?: string[];
  condition?: string;
  message?: string;
}

export type FieldKind = "string" | "integer" | "number" | "boolean" | "array" | "object" | "other";

interface Bound { value: number; message: string }

export interface FieldConstraint {
  name: string;
  label: string;
  kind: FieldKind;
  /** 配列の要素の型 */
  itemKind?: FieldKind;
  required?: { message: string };
  /** 任意の欄の空文字も確かめる (rules の condition が「null でないとき」だけ。ほかは、任意の欄の空文字は未指定と見なす) */
  checkEmpty?: boolean;
  minLength?: Bound;
  maxLength?: Bound;
  min?: Bound;
  max?: Bound;
  patterns: Array<{ source: string; flags: string; message: string }>;
  values?: { values: Array<string | number>; message: string };
}

/** DTO にできず、Service に書く確かめ */
export interface ManualCheck {
  field: string;
  type: string;
  severity: string;
  condition?: string;
  message?: string;
  reason: string;
}

/** 検証の NG のときの応答 (設計の NG の道から読む) */
export interface NgReply {
  status: number;
  /** 本文を作る TypeScript の式 (変数 fieldErrors を使える) */
  body: string;
  /** 設計のどこから読んだか */
  from: string;
  /** 設計どおりにできなかった点 (報告に出す) */
  notes: string[];
}

export interface ActionConstraints {
  fields: FieldConstraint[];
  manual: ManualCheck[];
  reply: NgReply;
  /** ファイルの入力があるので multipart で受ける (値は文字列で届く) */
  multipart: boolean;
  /** 知らせ (確かめられない入力・解けない参照) */
  problems: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const IDENTIFIER = /^[A-Za-z_$][\w$]*$/;

const scalarKind = (t: unknown): FieldKind => {
  if (t === "integer" || t === "number" || t === "boolean") return t;
  if (t === "string" || t === "date" || t === "datetime" || t === undefined) return "string";
  return "other";
};

function typeOf(t: unknown): { kind: FieldKind; itemKind?: FieldKind } {
  if (isRecord(t)) {
    if (t.kind === "array") return { kind: "array", itemKind: scalarKind(t.itemType) };
    if (t.kind === "object") return { kind: "object" };
    return { kind: "other" };
  }
  return { kind: scalarKind(t) };
}

/** 欄の型に、その rules を当てられるか */
const APPLICABLE: Record<string, (k: FieldKind) => boolean> = {
  required: () => true,
  minLength: (k) => k === "string" || k === "array",
  maxLength: (k) => k === "string" || k === "array",
  range: (k) => k === "integer" || k === "number",
  regex: (k) => k === "string",
  enum: (k) => k === "string" || k === "integer" || k === "number" || k === "array",
};

const convKey = (ref: string | undefined, kind: string): string | undefined => ref?.match(new RegExp(`^@conv\\.${kind}\\.([A-Za-z0-9_.\\-]+)$`))?.[1];

/** 文。解けない `@conv.msg.*` は、そのまま利用者に出さず、知らせて既定の文にする */
function messageText(message: string | undefined, ctx: Ctx, problems?: string[]): string | undefined {
  if (!message) return undefined;
  const k = convKey(message, "msg");
  if (!k) return message;
  const found = ctx.messages?.[k]?.template;
  if (!found) problems?.push(`メッセージ ${message} が規約カタログにありません。既定の文にします`);
  return found;
}

function numberOf(direct: number | undefined, ref: string | undefined, ctx: Ctx): number | undefined {
  if (typeof direct === "number") return direct;
  const k = convKey(ref, "limit");
  const v = k ? ctx.limits?.[k]?.value : undefined;
  return typeof v === "number" ? v : undefined;
}

function patternOf(rule: ValidationRuleLike, ctx: Ctx): { source: string; flags: string } | undefined {
  const raw = rule.pattern ?? rule.patternRef;
  if (!raw) return undefined;
  let source = raw;
  let flags = "";
  const k = convKey(raw, "regex");
  if (k) {
    const r = ctx.regex?.[k] as { pattern?: string; flags?: string } | undefined;
    if (!r?.pattern) return undefined;
    source = r.pattern;
    // g と y は、test のたびに位置が進むので外す
    flags = (r.flags ?? "").replace(/[gy]/g, "");
  } else if (raw.startsWith("@")) return undefined;
  try { new RegExp(source, flags); } catch { return undefined; }
  return { source, flags };
}

/**
 * custom 以外の rules の condition が「値があるときだけ確かめる」の形かを見る。
 * `present` = null でないとき (省略は IsOptional が扱う) / `nonEmpty` = 空文字も除く / null = それ以外の条件 (DTO にできない)
 */
export function guardOf(condition: string, field: string): "present" | "nonEmpty" | null {
  const f = field.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const ref = `@(?:inputs\\.)?${f}`;
  const parts = condition.split("&&").map((p) => p.trim());
  let nonEmpty = false;
  for (const p of parts) {
    if (new RegExp(`^${ref}\\s*!==?\\s*(?:null|undefined)$`).test(p)) continue;
    if (new RegExp(`^${ref}\\s*!==?\\s*(?:''|"")$`).test(p)) { nonEmpty = true; continue; }
    return null;
  }
  return nonEmpty ? "nonEmpty" : "present";
}

const strictest = (cur: Bound | undefined, next: Bound, pick: "min" | "max"): Bound =>
  !cur || (pick === "min" ? next.value < cur.value : next.value > cur.value) ? next : cur;

/** 空文字を通さない rules か */
function rejectsEmpty(rule: ValidationRuleLike, ctx: Ctx): boolean {
  if (rule.type === "minLength") return (numberOf(rule.length, rule.lengthRef, ctx) ?? 0) > 0;
  if (rule.type === "enum") return !!rule.values?.length && !rule.values.includes("");
  if (rule.type === "regex") { const p = patternOf(rule, ctx); return !!p && !new RegExp(p.source, p.flags).test(""); }
  return false;
}

/** 止める severity (noaccept は「値を受け付けない」)。msg は続けられる・default は既定値を入れる */
const BLOCKING = new Set(["error", "noaccept"]);

/** rules 1 件を欄の制約に足す。足せなければ理由を返す */
function applyRule(c: FieldConstraint, rule: ValidationRuleLike, ctx: Ctx, problems: string[]): string | null {
  const type = rule.type ?? "";
  if (type === "custom") return "custom の式 (真なら違反)";
  if (!BLOCKING.has(rule.severity ?? "error")) return rule.severity === "default" ? "severity が default (違反のとき既定値を入れる)" : `severity が ${rule.severity} (処理を止めない)`;
  if (!APPLICABLE[type]) return `DTO にできない種類 (${type})`;
  if (!APPLICABLE[type](c.kind)) return `欄の型に当てられない (${type})`;
  if (rule.condition && !guardOf(rule.condition, c.name)) return "条件 (condition) つき";
  const msg = (fallback: string): string => messageText(rule.message, ctx, problems) ?? fallback;
  const l = c.label;
  switch (type) {
    case "required":
      c.required = { message: msg(`${l}は必須です`) };
      return null;
    case "minLength":
    case "maxLength": {
      const n = numberOf(rule.length, rule.lengthRef, ctx);
      if (n === undefined) return "長さ (length / lengthRef) が決まらない";
      const unit = c.kind === "array" ? "件" : "文字";
      if (type === "minLength") c.minLength = strictest(c.minLength, { value: n, message: msg(`${l}は ${n} ${unit}以上にしてください`) }, "max");
      else c.maxLength = strictest(c.maxLength, { value: n, message: msg(`${l}は ${n} ${unit}までです`) }, "min");
      return null;
    }
    case "range": {
      const min = numberOf(rule.min, rule.minRef, ctx);
      const max = numberOf(rule.max, rule.maxRef, ctx);
      if (min === undefined && max === undefined) return "範囲 (min / max) が決まらない";
      if (min !== undefined) c.min = strictest(c.min, { value: min, message: msg(`${l}は ${min} 以上にしてください`) }, "max");
      if (max !== undefined) c.max = strictest(c.max, { value: max, message: msg(`${l}は ${max} 以下にしてください`) }, "min");
      return null;
    }
    case "regex": {
      const p = patternOf(rule, ctx);
      if (!p) return "正規表現 (pattern / patternRef) が決まらないか、誤っている";
      c.patterns.push({ ...p, message: msg(`${l}の形式が正しくありません`) });
      return null;
    }
    case "enum": {
      if (!rule.values?.length) return "選べる値 (values) がない";
      const numeric = c.kind === "integer" || c.kind === "number" || c.itemKind === "integer" || c.itemKind === "number";
      // Number("") は 0 になるので、空の値は数値として扱わない
      const values = numeric ? rule.values.map((v) => (String(v).trim() === "" ? Number.NaN : Number(v))) : [...rule.values];
      if (values.some((v) => typeof v === "number" && !Number.isFinite(v))) return "数値の欄の values に、数値でない値がある";
      c.values = { values, message: msg(`${l}は ${rule.values.join(" / ")} のどれかにしてください`) };
      return null;
    }
    default:
      return `DTO にできない種類 (${type})`;
  }
}

// ───────────────────────── 検証の NG の応答 ─────────────────────────

const q = (s: unknown): string => JSON.stringify(s).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

/**
 * 設計の本文の式 (`{ code: 'X', details: @fieldErrors }`) を TypeScript の式にする。
 * 読めるのは、物・配列・文字列・数・真偽・null・fieldErrors の変数・`@conv.msg.*` だけ。ほかの式があれば null
 */
export function bodyToTs(expression: string, fieldErrorsVar: string, ctx: Ctx = {}): string | null {
  let src = expression.trim().replace(/^=\s*/, "");
  const wrapped = /^\$\{([\s\S]*)\}$/.exec(src);
  if (wrapped) src = wrapped[1].trim();
  const tokens = src.match(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|@[\w.-]+|-?\d+(?:\.\d+)?|[A-Za-z_$][\w$]*|\S/g) ?? [];
  let at = 0;
  const fail = (): never => { throw new Error("unreadable"); };
  const next = (): string => tokens[at++] ?? fail();
  const text = (t: string): string => unescapeString(t.slice(1, -1));
  const message = (t: string): string => q((convKey(t, "msg") && ctx.messages?.[convKey(t, "msg")!]?.template) || (convKey(t, "msg") ? fail() : t));
  const list = (end: string, item: () => string): string[] => {
    const out: string[] = [];
    while (tokens[at] !== end) {
      out.push(item());
      if (tokens[at] === ",") at++;
      else if (tokens[at] !== end) fail();
    }
    at++;
    return out;
  };
  const value = (): string => {
    const t = next();
    if (t === "{") return `{ ${list("}", () => { const k = next(); const key = /^['"]/.test(k) ? text(k) : /^[A-Za-z_$]/.test(k) ? k : fail(); if (key === "__proto__") fail(); if (next() !== ":") fail(); return `${q(key)}: ${value()}`; }).join(", ")} }`;
    if (t === "[") return `[${list("]", value).join(", ")}]`;
    if (t === `@${fieldErrorsVar}`) return "fieldErrors";
    if (t.startsWith("@conv.msg.")) return message(t);
    if (/^['"]/.test(t) && t.length > 1) return message(text(t));
    if (/^-?\d/.test(t) || t === "true" || t === "false" || t === "null") return t;
    return fail();
  };
  try {
    const out = value();
    return at === tokens.length ? out : null;
  } catch {
    return null;
  }
}

const DEFAULT_BODY = "{ fieldErrors }";

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", v: "\v", "0": "\0" };
/** 文字列の中の逃がしの文字 (`\n`・`\u3042`・`\'` など) を戻す */
const unescapeString = (s: string): string =>
  s.replace(/\\(u\{[0-9a-fA-F]{1,6}\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|[\s\S])/g, (_, e: string) =>
    e.length > 1 ? String.fromCodePoint(Number.parseInt(e.replace(/[ux{}]/g, ""), 16)) : (ESCAPES[e] ?? e));

/**
 * 分岐の条件が、検証の誤り (`@<variable>`) が「ある」と「ない」のどちらを言うか。読めない条件は null。
 * `&&` でつないだ条件は、どれかが「ある」なら「ある」(その道には誤りがあるときだけ入る)
 */
export function errorsSide(condition: string, variable: string): "present" | "absent" | null {
  const v = `@${variable.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`;
  const size = `(?:${v}\\??\\.length|Object\\.(?:keys|values|entries)\\(\\s*${v}\\s*\\)\\.length)`;
  const test = (patterns: string[], part: string): boolean => patterns.some((p) => new RegExp(`^${p}$`).test(part));
  const side = (part: string): "present" | "absent" | null => {
    if (test([`(?:!!)?${v}`, `${v}\\s*!==?\\s*(?:null|undefined)`, `${size}(?:\\s*(?:>\\s*0|>=\\s*1|!==?\\s*0))?`], part)) return "present";
    if (test([`!\\s*${v}`, `${v}\\s*===?\\s*(?:null|undefined)`, `!\\s*${size}`, `${size}\\s*(?:===?\\s*0|<\\s*1|<=\\s*0)`], part)) return "absent";
    return null;
  };
  const expression = condition.trim();
  if (expression.includes("||")) return null;
  const parts = expression.split("&&").map((x) => x.trim());
  if (parts.length === 1) return side(parts[0]);
  // `x != null && x.length == 0` のような「ない」は、全部が「ない」か null の確かめのときだけ
  const sides = parts.map(side);
  if (sides.some((x) => x === "absent")) return sides.every((x, i) => x === "absent" || new RegExp(`^${v}\\s*!==?\\s*(?:null|undefined)$`).test(parts[i])) ? "absent" : null;
  return sides.includes("present") ? "present" : null;
}

/**
 * 直後の分岐のうち、検証の誤りがあるときに通る道の工程。道は上から順に調べるので、
 * 「誤りが無い」の道より後ろの道と「それ以外」は、誤りがあるときの道
 */
function errorSteps(next: Record<string, unknown>, variable: string): unknown[] {
  const out: unknown[] = [];
  let afterOk = false;
  for (const b of (Array.isArray(next.branches) ? next.branches : []) as Array<{ condition?: unknown; steps?: unknown[] }>) {
    const c = b.condition;
    const side = errorsSide(typeof c === "string" ? c : isRecord(c) && c.kind === "expression" ? String(c.expression ?? "") : "", variable);
    if (side === "absent") afterOk = true;
    else if (side === "present" || afterOk) out.push(...(b.steps ?? []));
  }
  if (afterOk) out.push(...((next.elseBranch as { steps?: unknown[] } | undefined)?.steps ?? []));
  return out;
}

/** 工程の中の、すべての return */
const returnsIn = (steps: readonly unknown[]): Array<Record<string, unknown>> =>
  steps.flatMap((s) => (!isRecord(s) ? [] : s.kind === "return" ? [s] : stepChildLists(s as unknown as FlowStep).flatMap((g) => returnsIn(g.steps as unknown[]))));

/**
 * 検証の工程の NG の応答。inlineBranch の ngResponseId / ngBodyExpression、NG の道の return、
 * それも無ければ直後の「@fieldErrors を見る分岐」の return の順に読む。
 * `blocked` は、DTO で弾くと設計の動きが落ちる (NG の道に return 以外の処理がある) ときの理由
 */
function ngOf(step: Record<string, unknown>, next: unknown, action: Action, ctx: Ctx): { reply: NgReply; blocked?: string } {
  const branch = (step.inlineBranch ?? {}) as { ng?: unknown[]; ngResponseId?: string; ngBodyExpression?: string; ngEventPublish?: unknown };
  const variable = String(step.fieldErrorsVar ?? "fieldErrors");
  let ng = Array.isArray(branch.ng) ? branch.ng : [];
  let from = `${String(step.id ?? "?")}`;
  const notes: string[] = [];
  const statusOf = (id: unknown): number | undefined => action.responses?.find((r) => r.id === id)?.status;
  let inferred = false;
  if (!ng.length && !branch.ngResponseId && isRecord(next) && next.kind === "branch" && JSON.stringify([next.branches, next.elseBranch]).includes(`@${variable}`)) {
    ng = errorSteps(next, variable);
    inferred = true;
    if (ng.length) from = `${String(next.id ?? "?")}`;
    else notes.push(`直後の分岐 ${String(next.id ?? "?")} から、@${variable} が空でないときの道を読み取れません`);
  }
  // 分岐から読むときは、成功の返し方 (400 未満) を NG の応答にしない
  const returns = returnsIn(ng).filter((r) => !inferred || (statusOf(r.responseId) ?? 400) >= 400);
  const ids = new Set(returns.map((r) => r.responseId));
  if (!branch.ngResponseId && ids.size > 1) notes.push("NG の道に返し方が複数あります。最初のものにしました");
  const responseId = branch.ngResponseId ?? (returns[0]?.responseId as string | undefined);
  const expression = branch.ngBodyExpression ?? (returns[0]?.bodyExpression as string | undefined);
  const status = statusOf(responseId);
  if (status === undefined) notes.push("設計に NG の応答がありません。pipe は 400 で返します");
  let body = DEFAULT_BODY;
  if (expression) {
    const ts = bodyToTs(expression, variable, ctx);
    // 文字列などの本文は、NestJS が { statusCode, message } に包むので、そのまま返せない
    if (ts && (ts === "fieldErrors" || ts.startsWith("{") || ts.startsWith("["))) body = ts;
    else notes.push(`設計の NG の本文は ${expression}、pipe は ${DEFAULT_BODY} です (${ts ? "物・配列でない本文は、NestJS がそのまま返せません" : "式を読み取れません"})`);
  } else notes.push(`設計に NG の本文がありません。pipe は ${DEFAULT_BODY} で返します`);
  const effects = branch.ngEventPublish || ng.some((s) => isRecord(s) && !["return", "log"].includes(String(s.kind)));
  return {
    reply: { status: status ?? 400, body, from: responseId ? `${from} → ${responseId}` : from, notes },
    ...(effects ? { blocked: "NG の道に返す以外の処理があるので、DTO で弾くとその処理が動かない" } : {}),
  };
}

/**
 * アクションの入力の制約。無条件に通る工程 (最上位・runIf なし) の検証だけを DTO にする。
 * `labels` は、文を指定していない rules の既定の文に使う名前 (入力の名前 → 表示名。画面の確かめが項目の表示名を渡す)
 */
export function actionConstraints(action: Action, ctx: Ctx = {}, labels: Record<string, string> = {}): ActionConstraints {
  const fields: FieldConstraint[] = [];
  const manual: ManualCheck[] = [];
  const problems: string[] = [];
  const files = new Set<string>();
  const isFile = (t: unknown): boolean => isRecord(t) && (t.kind === "file" || (t.kind === "array" && isFile(t.itemType)));
  for (const i of action.inputs ?? []) {
    if (!isRecord(i) || typeof i.name !== "string" || !i.name) continue;
    // 名前は生成するコードの識別子になる
    if (!IDENTIFIER.test(i.name)) { problems.push(`入力「${i.name}」は識別子にならない名前なので、確かめを生成しません`); continue; }
    const given = (i as unknown as { label?: unknown }).label;
    const label = labels[i.name] ?? (typeof given === "string" && given ? given : i.name);
    if (isFile(i.type)) {
      files.add(i.name);
      manual.push({ field: i.name, type: "file", severity: "error", reason: `ファイルは本文に無いので DTO に入れない。@UploadedFile() で受けて確かめる${i.required ? " (必須)" : ""}` });
      continue;
    }
    const c: FieldConstraint = { name: i.name, label, ...typeOf(i.type), patterns: [] };
    if (c.kind === "other" && i.type !== "json") problems.push(`入力「${i.name}」の型 (${isRecord(i.type) ? String(i.type.kind) : String(i.type)}) は確かめを生成できません。値の型と制約は Service で確かめてください`);
    if (i.required) c.required = { message: `${label}は必須です` };
    fields.push(c);
  }
  const byName = new Map(fields.map((f) => [f.name, f] as const));
  let reply: NgReply | undefined;

  const candidates: Array<{ c: FieldConstraint; rule: ValidationRuleLike }> = [];
  const toManual = (field: string, rule: ValidationRuleLike, reason: string): void => {
    manual.push({ field, type: String(rule.type ?? ""), severity: rule.severity ?? "error", reason, ...(rule.condition ? { condition: rule.condition } : {}), ...(rule.message ? { message: messageText(rule.message, ctx, problems) ?? rule.message } : {}) });
  };
  const take = (step: Record<string, unknown>, next: unknown, conditional: boolean): void => {
    if (step.kind !== "validation") return;
    let stepReason: string | undefined;
    if (!conditional) {
      const ng = ngOf(step, next, action, ctx);
      reply ??= ng.reply;
      stepReason = ng.blocked ?? (ng.reply.status !== reply.status || ng.reply.body !== reply.body ? `NG の応答が先の検証と違う (${ng.reply.status} ${ng.reply.body})` : undefined);
    }
    for (const rule of (Array.isArray(step.rules) ? step.rules : []) as ValidationRuleLike[]) {
      if (!rule || typeof rule !== "object") continue;
      const field = String(rule.field ?? "").replace(/^@?inputs\./, "");
      const c = byName.get(field);
      const reason = conditional ? "条件のある道の検証 (分岐・繰り返し・runIf の中か、先に成功で返る道がある)"
        : files.has(field.split(/[.[]/)[0]) ? "ファイルの確かめ"
        : stepReason ?? (!c ? (/[.[]/.test(field) ? "入れ子の欄" : "入力 (inputs) に無い欄") : null);
      if (reason || !c) toManual(field, rule, reason ?? "入力 (inputs) に無い欄");
      else candidates.push({ c, rule });
    }
  };
  /** その工程の中に、成功で返る道があるか (あとの検証を通らずに処理が終わる道) */
  const returnsEarly = (s: FlowStep): boolean =>
    returnsIn([s]).some((r) => {
      const status = action.responses?.find((x) => x.id === r.responseId)?.status;
      return status === undefined || status < 400;
    });
  const walk = (steps: readonly FlowStep[] | undefined, inherited: boolean): void => {
    let conditional = inherited;
    (steps ?? []).forEach((s, index) => {
      if (!isRecord(s)) return;
      const own = conditional || !!s.runIf;
      take(s as Record<string, unknown>, steps![index + 1], own);
      // 工程の中の道は、通るとは限らないので、条件つきとして扱う
      for (const g of stepChildLists(s as FlowStep)) walk(g.steps, true);
      if (returnsEarly(s as FlowStep)) conditional = true;
    });
  };
  walk(action.steps as FlowStep[] | undefined, false);

  // 任意の欄の空文字は未指定と見なす。condition が「null でないとき」だけの rules は空文字も確かめるので、
  // 同じ欄に両方があると 1 つの DTO にできない。そのときは「null でないとき」の方を Service に回す
  const strict = (r: ValidationRuleLike, c: FieldConstraint): boolean => !!r.condition && guardOf(r.condition, c.name) === "present";
  for (const { c, rule } of candidates) {
    const empties = candidates.filter((x) => x.c === c && !c.required && BLOCKING.has(x.rule.severity ?? "error") && rejectsEmpty(x.rule, ctx));
    const mine = empties.some((x) => x.rule === rule);
    if (mine && strict(rule, c) && empties.some((x) => !strict(x.rule, c))) { toManual(c.name, rule, "同じ欄の rules で、空文字の扱いが違う"); continue; }
    const reason = applyRule(c, rule, ctx, problems);
    if (reason) toManual(c.name, rule, reason);
    else if (mine && strict(rule, c)) c.checkEmpty = true;
  }
  const multipart = files.size > 0;
  return { fields, manual, multipart, problems: [...new Set(problems)], reply: reply ?? { status: 400, body: DEFAULT_BODY, from: "検証の工程なし", notes: [`設計に検証の工程が無いので、必須と型の誤りは 400 ${DEFAULT_BODY} で返します`] } };
}

// ───────────────────────── サーバ: class-validator の DTO ─────────────────────────

/** 注釈の 1 行 (改行と、注釈の終わりを消す) */
const commentLine = (s: string): string => s.replace(/[\r\n\u2028\u2029]+/g, " ").replace(/\*\//g, "* /");
const pascal = (s: string): string => s.split(/[^A-Za-z0-9]+/).filter(Boolean).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join("");
const SAFE_ID = /^[A-Za-z0-9_-]+$/;

const TS_TYPE: Record<FieldKind, string> = { string: "string", integer: "number", number: "number", boolean: "boolean", array: "unknown[]", object: "Record<string, unknown>", other: "unknown" };

const manualLine = (m: ManualCheck): string => commentLine(`- ${m.field} (${m.type}${m.severity !== "error" ? `, ${m.severity}` : ""}): ${m.reason}${m.condition ? ` — 条件: ${m.condition}` : ""}${m.message ? ` — メッセージ: ${m.message}` : ""}`);

function dtoProperty(c: FieldConstraint, fromString: boolean, used: Set<string>, helpers: Set<string>, transformers: Set<string>): string[] {
  const out: string[] = [];
  const dec = (name: string, args: string[] = []): void => { used.add(name); out.push(`  @${name}(${args.join(", ")})`); };
  const opt = (message: string, extra?: string): string => `{ message: ${q(message)}${extra ? `, ${extra}` : ""} }`;
  const each = c.kind === "array";
  const eachOpt = (message: string): string => opt(message, each ? "each: true" : undefined);

  // 空文字を通さない制約があるか (任意の欄の空文字は、未指定と見なして飛ばす)
  const rejects = (c.minLength?.value ?? 0) > 0 || c.patterns.some((p) => !new RegExp(p.source, p.flags).test("")) || (!!c.values && !c.values.values.includes(""));
  // クエリ・パス・multipart の値は文字列で届くので、型を直してから確かめる
  const one = c.kind === "array" ? c.itemKind : c.kind;
  const conv = !fromString ? null : one === "integer" || one === "number" ? "toNumber" : one === "boolean" ? "toBoolean" : null;
  if (conv) helpers.add(conv);
  if (fromString && c.kind === "array") {
    transformers.add("Transform");
    out.push(`  @Transform(({ value }) => (value === undefined || value === "" ? undefined : [value].flat()${conv ? `.map(${conv})` : ""}))`);
  } else if (conv) {
    transformers.add("Transform");
    out.push(`  @Transform(({ value }) => ${conv}(value))`);
  } else if (!c.required && c.kind !== "string" && c.kind !== "other") {
    // 画面は空欄を "" で送る。任意の欄 (文字列以外) の "" は、未指定にする
    transformers.add("Transform");
    helpers.add("emptyToUndefined");
    out.push("  @Transform(({ value }) => emptyToUndefined(value))");
  }
  if (c.required) {
    if (c.kind === "string") dec("IsNotEmpty", [opt(c.required.message)]);
    else dec("IsDefined", [opt(c.required.message)]);
  } else if (c.kind === "string" && rejects && !c.checkEmpty) {
    dec("ValidateIf", [`(o) => o.${c.name} !== undefined && o.${c.name} !== null && o.${c.name} !== ""`]);
  } else dec("IsOptional");

  const typeMessage = (what: string): string => `${c.label}は${what}で指定してください`;
  const scalar = (kind: FieldKind | undefined, opts: string): void => {
    if (kind === "string") dec("IsString", [opts]);
    else if (kind === "integer") dec("IsInt", [opts]);
    else if (kind === "number") dec("IsNumber", ["{}", opts]);
    else if (kind === "boolean") dec("IsBoolean", [opts]);
  };
  const names: Partial<Record<FieldKind, string>> = { string: "文字列", integer: "整数", number: "数値", boolean: "真偽値" };
  if (c.kind === "array") {
    dec("IsArray", [opt(typeMessage("配列"))]);
    if (c.itemKind && names[c.itemKind]) scalar(c.itemKind, eachOpt(typeMessage(`${names[c.itemKind]}の配列`)));
  } else if (c.kind === "object") dec("IsObject", [opt(typeMessage("オブジェクト"))]);
  else if (names[c.kind]) scalar(c.kind, opt(typeMessage(names[c.kind]!)));
  else if (!c.required) dec("Allow");

  if (c.minLength) dec(c.kind === "array" ? "ArrayMinSize" : "MinLength", [String(c.minLength.value), opt(c.minLength.message)]);
  if (c.maxLength) dec(c.kind === "array" ? "ArrayMaxSize" : "MaxLength", [String(c.maxLength.value), opt(c.maxLength.message)]);
  if (c.min) dec("Min", [String(c.min.value), opt(c.min.message)]);
  if (c.max) dec("Max", [String(c.max.value), opt(c.max.message)]);
  for (const p of c.patterns) dec("Matches", [`new RegExp(${q(p.source)}${p.flags ? `, ${q(p.flags)}` : ""})`, opt(p.message)]);
  if (c.values) dec("IsIn", [`[${c.values.values.map(q).join(", ")}]`, eachOpt(c.values.message)]);
  out.push(`  ${c.name}${c.required ? "!" : "?"}: ${c.kind === "array" && c.itemKind && names[c.itemKind] ? `${TS_TYPE[c.itemKind]}[]` : TS_TYPE[c.kind]};`);
  return out;
}

const HEADER = "// このファイルは `npm run export:validation` が作る。手で直さず、設計 (inputs・validation の rules・画面項目) を直して作り直す。";

const replyText = (r: NgReply): string => `${r.status} ${r.body}`;

function dtoFile(flow: DocFlow, action: Action, className: string, con: ActionConstraints): string {
  const method = action.httpRoute?.method?.toUpperCase();
  const params = new Set([...(action.httpRoute?.path ?? "").matchAll(/:([A-Za-z_]\w*)/g)].map((m) => m[1]));
  const used = new Set<string>();
  const helpers = new Set<string>();
  const transformers = new Set<string>();
  const fromString = (name: string): boolean => con.multipart || method === "GET" || method === "DELETE" || params.has(name);
  const body = con.fields.map((c) => dtoProperty(c, fromString(c.name), used, helpers, transformers).join("\n")).join("\n\n");
  const imports = [
    ...(transformers.size ? [`import { ${[...transformers].sort().join(", ")} } from "class-transformer";`] : []),
    `import { ${[...used].sort().join(", ")} } from "class-validator";`,
    `import { ${[...helpers].sort().map((h) => `${h}, `).join("")}type InvalidReply } from "../../common/validation-pipe";`,
  ];
  const doc = [
    "/**",
    ` * ${commentLine(`${flow.meta.id} / ${action.id ?? "?"}${(action as { name?: string }).name ? ` ${(action as { name?: string }).name}` : ""}`)}`,
    ...(action.httpRoute?.path ? [` * ${commentLine(`${method ?? ""} ${action.httpRoute.path}`)}`] : []),
    ...(con.fields.some((c) => params.has(c.name)) ? [" * パスの値も入力なので、Controller は `@RequestInput() dto: " + className + "` で受ける (common/validation-pipe)"] : []),
    ...(con.multipart ? [" * ファイルは @UploadedFile() で受ける (multipart。ほかの値は文字列で届くので、型を直す)"] : []),
    ...(con.manual.length ? [" *", " * ここで確かめないもの (Service に書く):", ...con.manual.map((m) => ` * ${manualLine(m)}`)] : []),
    " */",
  ];
  const reply = [
    `  /** ${commentLine(`検証の NG の応答 (設計の ${con.reply.from})`)} */`,
    `  static readonly invalidReply: InvalidReply = { status: ${con.reply.status}, body: (${con.reply.body.includes("fieldErrors") ? "fieldErrors" : ""}) => (${con.reply.body}) };`,
  ].join("\n");
  return [HEADER, ...imports, "", ...doc, `export class ${className} {`, reply, "", body, "}", ""].join("\n");
}

const PIPE_FILE = `${HEADER}
import { createParamDecorator, HttpException, ValidationPipe, type ArgumentMetadata, type ExecutionContext, type ValidationError } from "@nestjs/common";

// 1 つの欄に誤りが複数あるときは、「無い」「型が違う」を先に返す
const FIRST = ["isDefined", "isNotEmpty", "isString", "isInt", "isNumber", "isBoolean", "isArray", "isObject"];

export function toFieldErrors(errors: ValidationError[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of errors) {
    const found = e.constraints ?? {};
    const message = FIRST.map((k) => found[k]).find(Boolean) ?? Object.values(found)[0];
    if (message) out[e.property] = message;
  }
  return out;
}

/** 検証の NG のときの応答。DTO の static invalidReply (設計の NG の道から生成) */
export interface InvalidReply {
  status: number;
  body: (fieldErrors: Record<string, string>) => unknown;
}

class InvalidInput extends Error {
  constructor(readonly fieldErrors: Record<string, string>) {
    super("invalid input");
  }
}

/** 検証の誤りを、その DTO の設計どおりの status と本文で返す */
class DesignValidationPipe extends ValidationPipe {
  override async transform(value: unknown, metadata: ArgumentMetadata): Promise<unknown> {
    try {
      return await super.transform(value, metadata);
    } catch (e) {
      if (!(e instanceof InvalidInput)) throw e;
      const reply = (metadata.metatype as { invalidReply?: InvalidReply } | undefined)?.invalidReply ?? { status: 400, body: (fieldErrors) => ({ fieldErrors }) };
      throw new HttpException(reply.body(e.fieldErrors) as Record<string, unknown>, reply.status);
    }
  }
}

/** main.ts の app.useGlobalPipes(createValidationPipe()) で使う */
export function createValidationPipe(validateCustomDecorators = false): ValidationPipe {
  return new DesignValidationPipe({
    transform: true,
    validateCustomDecorators,
    // 入力の項目が無い DTO を 400 にしない
    forbidUnknownValues: false,
    exceptionFactory: (errors) => new InvalidInput(toFieldErrors(errors)),
  });
}

const RequestValues = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const request = context.switchToHttp().getRequest<{ method: string; query?: object; body?: object; params?: object }>();
  const sent = request.method === "GET" || request.method === "DELETE" ? request.query : request.body;
  return { ...sent, ...request.params };
});

/** パスの値 (:id など) も入力のときに使う: \`@RequestInput() dto: XxxRequestDto\`。パスの値と本文 (GET / DELETE はクエリ) を合わせて確かめる */
export const RequestInput = (): ParameterDecorator => RequestValues(createValidationPipe(true));

export function emptyToUndefined(value: unknown): unknown {
  return value === "" ? undefined : value;
}

/** クエリ・パス・multipart の値の型を直す。空は未指定。直せない値はそのまま返して、型の確かめで落とす */
export function toNumber(value: unknown): unknown {
  if (value === "" || value === null || value === undefined) return undefined;
  const n = Number(value);
  return Number.isNaN(n) ? value : n;
}

export function toBoolean(value: unknown): unknown {
  if (value === "" || value === undefined) return undefined;
  return value === "true" ? true : value === "false" ? false : value;
}
`;

// ───────────────────────── 画面: 依存の無い確かめ ─────────────────────────

/** 画面の確かめの実行部。長さの数え方は class-validator (サロゲートペア・異体字の選択子を 1 文字に含める) と同じ */
const INPUT_CHECK_FILE = `${HEADER}

export interface InputCheck {
  /** 画面項目の ID (values のキーと、返す誤りのキー) */
  item: string;
  type: "string" | "integer" | "number";
  required?: string;
  minLength?: [number, string];
  maxLength?: [number, string];
  min?: [number, string];
  max?: [number, string];
  patterns?: Array<[source: string, flags: string, message: string]>;
  values?: [string[], string];
  /** 型の誤りの文 */
  typeMessage?: string;
  /** 任意の欄の空文字も確かめる (サーバの DTO と同じ) */
  checkEmpty?: boolean;
}

function lengthOf(s: string): number {
  const selectors = s.match(/[^\\uFE0F\\uFE0E][\\uFE0F\\uFE0E]/g)?.length ?? 0;
  const pairs = s.match(/[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]/g)?.length ?? 0;
  return s.length - selectors - pairs;
}

function checkOne(c: InputCheck, raw: unknown): string | undefined {
  if (raw === undefined || raw === null || (raw === "" && !c.checkEmpty)) return c.required;
  if (raw === "" && c.required) return c.required;
  const text = String(raw);
  if (c.values && !c.values[0].includes(text)) return c.values[1];
  if (c.type !== "string") {
    const n = Number(text);
    if (!Number.isFinite(n) || text.trim() === "" || (c.type === "integer" && !Number.isInteger(n))) return c.typeMessage;
    if (c.min && n < c.min[0]) return c.min[1];
    if (c.max && n > c.max[0]) return c.max[1];
    return undefined;
  }
  if (c.minLength && lengthOf(text) < c.minLength[0]) return c.minLength[1];
  if (c.maxLength && lengthOf(text) > c.maxLength[0]) return c.maxLength[1];
  for (const [source, flags, message] of c.patterns ?? []) if (!new RegExp(source, flags).test(text)) return message;
  return undefined;
}

/** 誤りのある項目だけを { 項目の ID: 文 } で返す (空なら誤りなし) */
export function checkInput(checks: InputCheck[], values: Record<string, unknown>): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const c of checks) {
    const message = checkOne(c, values[c.item]);
    if (message) errors[c.item] = message;
  }
  return errors;
}
`;

interface ScreenEventLike { id?: string; handlerFlowId?: string; handlerActionId?: string; argumentMapping?: Record<string, string> }

/** 画面項目の制約と、呼ぶアクションの入力の制約を合わせる (厳しい方)。確かめることが無ければ null */
function screenCheck(item: TestItemLike, field: FieldConstraint | undefined, ctx: Ctx, problems: string[]): string | null {
  const { item: it } = resolveItem(item, ctx as Parameters<typeof resolveItem>[1]);
  const kind = field?.kind ?? scalarKind(it.type);
  if (kind !== "string" && kind !== "integer" && kind !== "number") return null;
  const label = it.label || it.id;
  /** 画面項目の errorMessages。解けない @conv.msg は使わない */
  const own = (key: string): string | undefined => {
    const m = it.errorMessages?.[key];
    if (!m?.startsWith("@conv.msg.")) return m;
    problems.push(`画面項目「${it.id}」のメッセージ ${m} が規約カタログにありません`);
    return undefined;
  };
  // 境界は厳しい方。画面の文は、画面の値が勝った (か同じ) ときだけ使う
  const bound = (a: number | undefined, key: string, text: string, b: Bound | undefined, pick: "min" | "max"): Bound | undefined => {
    if (typeof a !== "number") return b;
    if (b && (pick === "min" ? b.value < a : b.value > a)) return b;
    return { value: a, message: own(key) ?? (b && b.value === a ? b.message : text) };
  };
  const props: string[] = [`item: ${q(it.id)}`, `type: ${q(kind)}`];
  if (it.required) props.push(`required: ${q(own("required") ?? field?.required?.message ?? `${label}は必須です`)}`);
  else if (field?.required) props.push(`required: ${q(field.required.message)}`);
  const put = (name: string, b: Bound | undefined): void => { if (b) props.push(`${name}: [${b.value}, ${q(b.message)}]`); };
  if (kind === "string") {
    put("minLength", bound(it.minLength, "minLength", `${label}は ${it.minLength} 文字以上にしてください`, field?.minLength, "max"));
    put("maxLength", bound(it.maxLength, "maxLength", `${label}は ${it.maxLength} 文字までです`, field?.maxLength, "min"));
    const patterns = [...(field?.patterns ?? [])];
    const mine = it.pattern ? patternOf({ pattern: it.pattern }, ctx) : undefined;
    if (mine) {
      const same = patterns.findIndex((p) => p.source === mine.source);
      if (same < 0) patterns.push({ ...mine, message: own("invalidFormat") ?? `${label}の形式が正しくありません` });
      else patterns[same] = { ...patterns[same], message: own("invalidFormat") ?? patterns[same].message };
    }
    if (patterns.length) props.push(`patterns: [${patterns.map((p) => `[${q(p.source)}, ${q(p.flags)}, ${q(p.message)}]`).join(", ")}]`);
  } else {
    put("min", bound(it.min, "outOfRange", `${label}は ${it.min} 以上にしてください`, field?.min, "max"));
    put("max", bound(it.max, "outOfRange", `${label}は ${it.max} 以下にしてください`, field?.max, "min"));
    props.push(`typeMessage: ${q(own("invalidFormat") ?? `${label}は${kind === "integer" ? "整数" : "数値"}で入力してください`)}`);
  }
  const values = field?.values?.values.map(String) ?? it.options?.map((o) => o.value);
  if (values?.length) props.push(`values: [[${values.map(q).join(", ")}], ${q(field?.values?.message ?? `${label}は選択肢から選んでください`)}]`);
  if (field?.checkEmpty && kind === "string") props.push("checkEmpty: true");
  // 型だけ (必須も制約も無い) の文字列は、確かめることが無い
  if (kind === "string" && props.length === 2) return null;
  return `  { ${props.join(", ")} },`;
}

function screenFile(screen: DocScreen, flows: Map<string, DocFlow>, ctx: Ctx, problems: string[]): string | null {
  const items = (screen.items ?? []) as Array<TestItemLike & { events?: ScreenEventLike[] }>;
  const inputs = new Map(items.filter(isInputItem).map((i) => [i.id, i] as const));
  const blocks: string[] = [];
  const covered = new Set<string>();
  const names = new Set<string>(["Items"]);
  const block = (name: string, title: string, checks: string[]): void => {
    if (!checks.length) return;
    blocks.push([`/** ${commentLine(title)} */`, `export const ${name.charAt(0).toLowerCase() + name.slice(1)}Checks: InputCheck[] = [`, ...checks, "];", `export const check${name} = (values: Record<string, unknown>): Record<string, string> => checkInput(${name.charAt(0).toLowerCase() + name.slice(1)}Checks, values);`].join("\n"));
  };
  for (const owner of items) {
    for (const e of owner.events ?? []) {
      if (!e.handlerFlowId) continue;
      const flow = flows.get(e.handlerFlowId);
      const action = flow?.actions.find((a) => a.id === e.handlerActionId) ?? (e.handlerActionId ? undefined : flow?.actions[0]);
      if (!action) { problems.push(`画面 ${screen.id} の ${owner.id} が呼ぶアクションがありません (${e.handlerFlowId} ${e.handlerActionId ?? ""})`); continue; }
      const prefix = `@screen.${screen.id}.item.`;
      const sourceItem = (source: string): TestItemLike | undefined => {
        const itemId = source === "@self" ? owner.id : typeof source === "string" && source.startsWith(prefix) ? source.slice(prefix.length) : null;
        return itemId ? inputs.get(itemId) : undefined;
      };
      const mapping = Object.entries(e.argumentMapping ?? {}).flatMap(([input, source]) => { const item = sourceItem(source); return item ? [[input, item] as const] : []; });
      const labels = Object.fromEntries(mapping.flatMap(([input, item]) => (item.label ? [[input, item.label]] : [])));
      const fields = new Map(actionConstraints(action, ctx, labels).fields.map((f) => [f.name, f] as const));
      const checks: string[] = [];
      const seen = new Set<string>();
      for (const [input, item] of mapping) {
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        covered.add(item.id);
        const line = screenCheck(item, fields.get(input), ctx, problems);
        if (line) checks.push(line);
      }
      let name = `${pascal(owner.id)}${pascal(e.id ?? "event")}`;
      // 数字で始まる名前は、変数名にできない
      if (/^[0-9]/.test(name)) name = `Item${name}`;
      while (names.has(name)) name = `${name}_`;
      names.add(name);
      block(name, `「${owner.label || owner.id}」の ${e.id ?? "操作"} → ${flow!.meta.id} ${action.id ?? ""}`, checks);
    }
  }
  const rest = [...inputs.values()].filter((i) => !covered.has(i.id)).map((i) => screenCheck(i, undefined, ctx, problems)).filter((x): x is string => !!x);
  block("Items", "処理に渡す対応 (argumentMapping) の無い入力項目 (画面項目の制約だけ)", rest);
  if (!blocks.length) return null;
  return [HEADER, `import { checkInput, type InputCheck } from "./input-check";`, "", blocks.join("\n\n"), ""].join("\n");
}

// ───────────────────────── まとめ ─────────────────────────

export interface ValidationGenResult {
  files: Array<{ path: string; content: string }>;
  /** DTO にした数・Service に書くものの数 */
  dtos: number;
  screens: number;
  manual: number;
  problems: string[];
}

export function generateValidation(input: DesignDocInput): ValidationGenResult {
  const files: ValidationGenResult["files"] = [];
  const problems: string[] = [];
  const report: string[] = [];
  let dtos = 0;
  let manual = 0;
  const ctx: Ctx = { limits: input.limits, regex: input.regex, messages: input.messages };

  for (const flow of input.flows) {
    const id = flow.meta.id;
    if (!SAFE_ID.test(id)) { problems.push(`処理フローの ID がファイル名に使えないため、飛ばしました: ${id}`); continue; }
    const withInputs = (flow.actions ?? []).filter((a) => a.inputs?.length);
    for (const a of withInputs) {
      const actionId = a.id ?? `action${(flow.actions ?? []).indexOf(a) + 1}`;
      if (!SAFE_ID.test(actionId)) { problems.push(`アクションの ID がファイル名に使えないため、飛ばしました: ${id} ${actionId}`); continue; }
      const suffix = (flow.actions ?? []).length > 1 ? `-${actionId}` : "";
      const con = actionConstraints(a, ctx);
      problems.push(...con.problems.map((p) => `${id} / ${actionId}: ${p}`));
      const http = !!a.httpRoute?.path;
      const lines: string[] = [];
      if (http && con.fields.length) {
        const name = pascal(`${id}${suffix}`);
        const className = `${/^[0-9]/.test(name) ? "Flow" : ""}${name}RequestDto`;
        const path = `backend/${id}/dto/${id}${suffix}-request.dto.ts`;
        files.push({ path, content: dtoFile(flow, a, className, con) });
        dtos++;
        lines.push(`- DTO: \`${path}\` (\`${className}\`)`, `- 検証の NG の応答: \`${commentLine(replyText(con.reply))}\` (設計の ${commentLine(con.reply.from)})`, ...con.reply.notes.map((n) => `  - ${commentLine(n)}`));
        manual += con.manual.length;
        if (con.manual.length) lines.push("- Service に書く確かめ:", ...con.manual.map((m) => `  ${manualLine(m)}`));
      } else {
        // DTO が無いとき (HTTP の入口が無い・本文で受ける欄が無い) は、rules はすべて Service が確かめる
        const rules = con.fields.flatMap((f) => [f.required && "required", f.minLength && "minLength", f.maxLength && "maxLength", (f.min || f.max) && "range", f.patterns.length && "regex", f.values && "enum"].filter(Boolean).map((t) => `${f.name} (${t as string})`));
        if (!rules.length && !con.manual.length) continue;
        manual += rules.length + con.manual.length;
        lines.push(`- ${http ? "本文で受ける欄が無い" : "HTTP の入口が無い (ジョブ・出来事の受け手など)"}。DTO は作らない。次を Service で確かめる`, ...rules.map((r) => `- ${r}`), ...con.manual.map((m) => manualLine(m)));
      }
      report.push(`## ${id} / ${actionId}`, "", ...lines, "");
    }
  }
  if (dtos) files.push({ path: "backend/common/validation-pipe.ts", content: PIPE_FILE });

  const flows = new Map(input.flows.map((f) => [f.meta.id, f] as const));
  let screens = 0;
  for (const screen of input.screens) {
    if (!SAFE_ID.test(screen.id)) { problems.push(`画面の ID がファイル名に使えないため、飛ばしました: ${screen.id}`); continue; }
    const content = screenFile(screen, flows, ctx, problems);
    if (!content) continue;
    files.push({ path: `frontend/validation/${screen.id}.validation.ts`, content });
    screens++;
  }
  if (screens) files.push({ path: "frontend/validation/input-check.ts", content: INPUT_CHECK_FILE });

  const notices = [...new Set(problems)];
  files.push({ path: "validation-report.md", content: [`# 入力の検証の生成: ${commentLine(input.project.name)}`, "", `DTO ${dtos} 件・画面 ${screens} 件・Service に書く確かめ ${manual} 件`, "", ...report, ...(notices.length ? ["## 知らせ", "", ...notices.map((p) => `- ${commentLine(p)}`), ""] : [])].join("\n") });
  return { files, dtos, screens, manual, problems: notices };
}
