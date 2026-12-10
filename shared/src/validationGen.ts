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
  /** 空文字も未指定と見なす (rules の condition が「空でないとき」) */
  skipEmpty?: boolean;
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

export interface ActionConstraints {
  fields: FieldConstraint[];
  manual: ManualCheck[];
  /** 検証の NG のときの応答の status (400 以外が指定されているときに知らせる) */
  ngStatuses: number[];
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

function messageText(message: string | undefined, ctx: Ctx): string | undefined {
  if (!message) return undefined;
  const k = convKey(message, "msg");
  return (k && ctx.messages?.[k]?.template) || message;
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

/** rules 1 件を欄の制約に足す。足せなければ理由を返す */
function applyRule(c: FieldConstraint, rule: ValidationRuleLike, ctx: Ctx): string | null {
  const type = rule.type ?? "";
  if (type === "custom") return "custom の式 (真なら違反)";
  if ((rule.severity ?? "error") !== "error") return `severity が ${rule.severity} (処理を止めない)`;
  if (!APPLICABLE[type]) return `DTO にできない種類 (${type})`;
  if (!APPLICABLE[type](c.kind)) return `欄の型に当てられない (${type})`;
  if (rule.condition) {
    const guard = guardOf(rule.condition, c.name);
    if (!guard) return "条件 (condition) つき";
    if (guard === "nonEmpty") c.skipEmpty = true;
  }
  const msg = (fallback: string): string => messageText(rule.message, ctx) ?? fallback;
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
      const values = numeric ? rule.values.map(Number) : [...rule.values];
      if (values.some((v) => typeof v === "number" && !Number.isFinite(v))) return "数値の欄の values に、数値でない値がある";
      c.values = { values, message: msg(`${l}は ${rule.values.join(" / ")} のどれかにしてください`) };
      return null;
    }
    default:
      return `DTO にできない種類 (${type})`;
  }
}

/**
 * アクションの入力の制約。無条件に通る工程 (最上位・runIf なし) の検証だけを DTO にする。
 * `labels` は、文を指定していない rules の既定の文に使う名前 (入力の名前 → 表示名。画面の確かめが項目の表示名を渡す)
 */
export function actionConstraints(action: Action, ctx: Ctx = {}, labels: Record<string, string> = {}): ActionConstraints {
  const fields: FieldConstraint[] = [];
  for (const i of action.inputs ?? []) {
    // 名前は生成するコードの識別子になる
    if (!isRecord(i) || typeof i.name !== "string" || !IDENTIFIER.test(i.name)) continue;
    const given = (i as unknown as { label?: unknown }).label;
    const label = labels[i.name] ?? (typeof given === "string" && given ? given : i.name);
    const c: FieldConstraint = { name: i.name, label, ...typeOf(i.type), patterns: [] };
    if (i.required) c.required = { message: `${label}は必須です` };
    fields.push(c);
  }
  const byName = new Map(fields.map((f) => [f.name, f] as const));
  const manual: ManualCheck[] = [];
  const ngStatuses = new Set<number>();

  const take = (step: Record<string, unknown>, conditional: boolean): void => {
    if (step.kind !== "validation") return;
    const ng = (step.inlineBranch as { ngResponseId?: string } | undefined)?.ngResponseId;
    const status = action.responses?.find((r) => r.id === ng)?.status;
    if (status !== undefined) ngStatuses.add(status);
    for (const rule of (Array.isArray(step.rules) ? step.rules : []) as ValidationRuleLike[]) {
      if (!rule || typeof rule !== "object") continue;
      const field = String(rule.field ?? "").replace(/^@?inputs\./, "");
      const c = byName.get(field);
      const reason: string | null = conditional ? "条件のある道の検証 (分岐・繰り返し・runIf の中か、先に成功で返る道がある)"
        : !c ? (/[.[]/.test(field) ? "入れ子の欄" : "入力 (inputs) に無い欄")
        : applyRule(c, rule, ctx);
      if (reason) {
        manual.push({ field, type: String(rule.type ?? ""), severity: rule.severity ?? "error", reason, ...(rule.condition ? { condition: rule.condition } : {}), ...(rule.message ? { message: messageText(rule.message, ctx) } : {}) });
      }
    }
  };
  /** その工程の中に、成功で返る道があるか (あとの検証を通らずに処理が終わる道) */
  const returnsEarly = (s: FlowStep): boolean => {
    const x = s as Record<string, unknown>;
    if (x.kind === "return") {
      const status = action.responses?.find((r) => r.id === x.responseId)?.status;
      return status === undefined || status < 400;
    }
    return stepChildLists(s).some((g) => (g.steps as FlowStep[]).some((c) => isRecord(c) && returnsEarly(c as FlowStep)));
  };
  const walk = (steps: readonly FlowStep[] | undefined, inherited: boolean): void => {
    let conditional = inherited;
    for (const s of steps ?? []) {
      if (!isRecord(s)) continue;
      const own = conditional || !!s.runIf;
      take(s as Record<string, unknown>, own);
      // 工程の中の道は、通るとは限らないので、条件つきとして扱う
      for (const g of stepChildLists(s as FlowStep)) walk(g.steps, true);
      if (returnsEarly(s as FlowStep)) conditional = true;
    }
  };
  walk(action.steps as FlowStep[] | undefined, false);
  return { fields, manual, ngStatuses: [...ngStatuses] };
}

// ───────────────────────── サーバ: class-validator の DTO ─────────────────────────

const q = (s: unknown): string => JSON.stringify(s).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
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

  // クエリ・パスの値は文字列で届くので、型を直してから確かめる
  if (fromString) {
    const one = c.kind === "array" ? c.itemKind : c.kind;
    const conv = one === "integer" || one === "number" ? "toNumber" : one === "boolean" ? "toBoolean" : null;
    if (conv) helpers.add(conv);
    if (c.kind === "array") {
      transformers.add("Transform");
      out.push(`  @Transform(({ value }) => (value === undefined ? undefined : [value].flat()${conv ? `.map(${conv})` : ""}))`);
    } else if (conv) {
      transformers.add("Transform");
      out.push(`  @Transform(({ value }) => ${conv}(value))`);
    }
  }
  if (c.required) {
    if (c.kind === "string") dec("IsNotEmpty", [opt(c.required.message)]);
    else dec("IsDefined", [opt(c.required.message)]);
  } else if (c.skipEmpty) {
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

function dtoFile(flow: DocFlow, action: Action, className: string, con: ActionConstraints): string {
  const method = action.httpRoute?.method?.toUpperCase();
  const params = new Set([...(action.httpRoute?.path ?? "").matchAll(/:([A-Za-z_]\w*)/g)].map((m) => m[1]));
  const used = new Set<string>();
  const helpers = new Set<string>();
  const transformers = new Set<string>();
  const body = con.fields.map((c) => dtoProperty(c, method === "GET" || method === "DELETE" || params.has(c.name), used, helpers, transformers).join("\n")).join("\n\n");
  const imports = [
    ...(transformers.size ? [`import { ${[...transformers].sort().join(", ")} } from "class-transformer";`] : []),
    `import { ${[...used].sort().join(", ")} } from "class-validator";`,
    ...(helpers.size ? [`import { ${[...helpers].sort().join(", ")} } from "../../common/validation-pipe";`] : []),
  ];
  const doc = [
    "/**",
    ` * ${commentLine(`${flow.meta.id} / ${action.id ?? "?"}${(action as { name?: string }).name ? ` ${(action as { name?: string }).name}` : ""}`)}`,
    ...(action.httpRoute?.path ? [` * ${commentLine(`${method ?? ""} ${action.httpRoute.path}`)}`] : []),
    ...(con.fields.some((c) => params.has(c.name)) ? [" * パスの値も入力なので、Controller は `@RequestInput() dto: " + className + "` で受ける (common/validation-pipe)"] : []),
    ...(con.manual.length ? [" *", " * ここで確かめないもの (Service に書く):", ...con.manual.map((m) => ` * ${manualLine(m)}`)] : []),
    " */",
  ];
  return [HEADER, ...imports, "", ...doc, `export class ${className} {`, body, "}", ""].join("\n");
}

const PIPE_FILE = `${HEADER}
import { createParamDecorator, HttpException, ValidationPipe, type ExecutionContext, type ValidationError } from "@nestjs/common";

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

/** main.ts の app.useGlobalPipes(createValidationPipe()) で使う。誤りは { code: "VALIDATION", fieldErrors } で返る */
export function createValidationPipe(status = 400, validateCustomDecorators = false): ValidationPipe {
  return new ValidationPipe({
    transform: true,
    validateCustomDecorators,
    // 入力の項目が無い DTO を 400 にしない
    forbidUnknownValues: false,
    exceptionFactory: (errors) => new HttpException({ code: "VALIDATION", fieldErrors: toFieldErrors(errors) }, status),
  });
}

const RequestValues = createParamDecorator((_: unknown, context: ExecutionContext) => {
  const request = context.switchToHttp().getRequest<{ method: string; query?: object; body?: object; params?: object }>();
  const sent = request.method === "GET" || request.method === "DELETE" ? request.query : request.body;
  return { ...sent, ...request.params };
});

/** パスの値 (:id など) も入力のときに使う: \`@RequestInput() dto: XxxRequestDto\`。パスの値と本文 (GET / DELETE はクエリ) を合わせて確かめる */
export const RequestInput = (status = 400): ParameterDecorator => RequestValues(createValidationPipe(status, true));

/** クエリ・パスの値の型を直す。空は未指定。直せない値はそのまま返して、型の確かめで落とす */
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
}

function lengthOf(s: string): number {
  const selectors = s.match(/[^\\uFE0F\\uFE0E][\\uFE0F\\uFE0E]/g)?.length ?? 0;
  const pairs = s.match(/[\\uD800-\\uDBFF][\\uDC00-\\uDFFF]/g)?.length ?? 0;
  return s.length - selectors - pairs;
}

function checkOne(c: InputCheck, raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === "") return c.required;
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
function screenCheck(item: TestItemLike, field: FieldConstraint | undefined, ctx: Ctx): string | null {
  const { item: it } = resolveItem(item, ctx as Parameters<typeof resolveItem>[1]);
  const kind = field?.kind ?? scalarKind(it.type);
  if (kind !== "string" && kind !== "integer" && kind !== "number") return null;
  const label = it.label || it.id;
  const own = (key: string, fallback: string | undefined): string => it.errorMessages?.[key] ?? fallback ?? "";
  const bound = (a: number | undefined, key: string, text: string, b: Bound | undefined, pick: "min" | "max"): Bound | undefined => {
    const mine = typeof a !== "number" ? undefined : { value: a, message: own(key, text) };
    if (!b) return mine;
    const theirs = { value: b.value, message: own(key, b.message) };
    return mine ? strictest(mine, theirs, pick) : theirs;
  };
  const props: string[] = [`item: ${q(it.id)}`, `type: ${q(kind)}`];
  if (it.required || field?.required) props.push(`required: ${q(own("required", field?.required?.message ?? `${label}は必須です`))}`);
  const put = (name: string, b: Bound | undefined): void => { if (b) props.push(`${name}: [${b.value}, ${q(b.message)}]`); };
  if (kind === "string") {
    put("minLength", bound(it.minLength, "minLength", `${label}は ${it.minLength} 文字以上にしてください`, field?.minLength, "max"));
    put("maxLength", bound(it.maxLength, "maxLength", `${label}は ${it.maxLength} 文字までです`, field?.maxLength, "min"));
    const patterns = (field?.patterns ?? []).map((p) => ({ ...p, message: own("invalidFormat", p.message) }));
    const mine = it.pattern ? patternOf({ pattern: it.pattern }, ctx) : undefined;
    if (mine && !patterns.some((p) => p.source === mine.source)) patterns.push({ ...mine, message: own("invalidFormat", `${label}の形式が正しくありません`) });
    if (patterns.length) props.push(`patterns: [${patterns.map((p) => `[${q(p.source)}, ${q(p.flags)}, ${q(p.message)}]`).join(", ")}]`);
  } else {
    put("min", bound(it.min, "outOfRange", `${label}は ${it.min} 以上にしてください`, field?.min, "max"));
    put("max", bound(it.max, "outOfRange", `${label}は ${it.max} 以下にしてください`, field?.max, "min"));
    props.push(`typeMessage: ${q(own("invalidFormat", `${label}は${kind === "integer" ? "整数" : "数値"}で入力してください`))}`);
  }
  const values = field?.values?.values.map(String) ?? it.options?.map((o) => o.value);
  if (values?.length) props.push(`values: [[${values.map(q).join(", ")}], ${q(field?.values?.message ?? `${label}は選択肢から選んでください`)}]`);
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
        const line = screenCheck(item, fields.get(input), ctx);
        if (line) checks.push(line);
      }
      let name = `${pascal(owner.id)}${pascal(e.id ?? "event")}`;
      while (names.has(name)) name = `${name}_`;
      names.add(name);
      block(name, `「${owner.label || owner.id}」の ${e.id ?? "操作"} → ${flow!.meta.id} ${action.id ?? ""}`, checks);
    }
  }
  const rest = [...inputs.values()].filter((i) => !covered.has(i.id)).map((i) => screenCheck(i, undefined, ctx)).filter((x): x is string => !!x);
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
      const http = !!a.httpRoute?.path;
      const lines: string[] = [];
      if (http) {
        const name = pascal(`${id}${suffix}`);
        const className = `${/^[0-9]/.test(name) ? "Flow" : ""}${name}RequestDto`;
        const path = `backend/${id}/dto/${id}${suffix}-request.dto.ts`;
        files.push({ path, content: dtoFile(flow, a, className, con) });
        dtos++;
        lines.push(`- DTO: \`${path}\` (\`${className}\`)`);
        const other = con.ngStatuses.filter((s) => s !== 400);
        if (other.length) lines.push(`- 検証の NG の応答は ${other.join(" / ")}。createValidationPipe(status) の既定は 400 なので、Controller でそろえる`);
      } else {
        // HTTP の入口が無いアクションは ValidationPipe を通らないので、rules はすべて Service が確かめる
        const rules = con.fields.flatMap((f) => [f.required && "required", f.minLength && "minLength", f.maxLength && "maxLength", (f.min || f.max) && "range", f.patterns.length && "regex", f.values && "enum"].filter(Boolean).map((t) => `${f.name} (${t as string})`));
        if (!rules.length && !con.manual.length) continue;
        lines.push("- HTTP の入口が無い (ジョブ・出来事の受け手など)。DTO は作らない。次を Service で確かめる", ...rules.map((r) => `- ${r}`));
      }
      manual += con.manual.length;
      if (con.manual.length) lines.push("- Service に書く確かめ:", ...con.manual.map((m) => `  ${manualLine(m)}`));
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

  files.push({ path: "validation-report.md", content: [`# 入力の検証の生成: ${commentLine(input.project.name)}`, "", `DTO ${dtos} 件・画面 ${screens} 件・Service に書く確かめ ${manual} 件`, "", ...report, ...(problems.length ? ["## 知らせ", "", ...problems.map((p) => `- ${commentLine(p)}`), ""] : [])].join("\n") });
  return { files, dtos, screens, manual, problems };
}
