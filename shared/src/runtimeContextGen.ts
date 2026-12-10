/**
 * 式の名前空間の読み替えの生成 (#1648)。処理フローの式に出る
 * - `@identity.*` (呼び出し元) と `@request.*` (要求の頭) → `src/common/caller-context.ts`
 * - `@setting.*` (設定) → `src/common/settings.service.ts` (設定の目録 = 設定のテーブルの seed-data から)
 * - `@fn.*` (関数の目録 `context.catalogs.functions`) → `src/common/fn.ts` (標準の関数は中身まで。
 *   ほかは手書きのファイル `src/common/fn.handwritten.ts` から読み込む。無ければ型検査で落ちる)
 * を作る。対象は TypeScript の NestJS (Prisma)。同じ設計からは同じ出力になる (AI が書き写さない)。
 *
 * 純粋関数で、書き込まない。書き出しは scripts/export-runtime-context.mjs (npm run export:runtime-context)。
 * 仕様: docs/spec/code-generation.md 7.2.3 / process-flow-expression-language.md §4.5・§6.6・§6.7
 */
import type { DesignDocInput, DocTable } from "./designDocument.js";
import { settingExpressionName } from "./analysis/designLint.js";

export interface RuntimeContextFile {
  path: string;
  content: string;
  /** 手で書き足すファイルの雛形。既にあれば書き出さない (上書きしない) */
  writeOnce?: boolean;
}

export interface RuntimeContextResult {
  files: RuntimeContextFile[];
  /** 式に出た名前空間 */
  uses: { identity: boolean; request: boolean; setting: boolean; fn: boolean };
  /** 設定の目録のキーの数 */
  settings: number;
  /** 標準の関数として中身まで生成した関数 */
  standardFunctions: string[];
  /** 手書きのファイルから読み込む関数 */
  handwrittenFunctions: string[];
  /** 設計どおりに生成できなかった点 (報告に出す) */
  problems: string[];
}

// ---- 標準の関数 -----------------------------------------------------------------

interface StandardFunction {
  /** 引数の数の範囲 (目録の signature の引数の数がこの範囲なら、標準の関数として生成する) */
  params: [number, number];
  signature: string;
  description: string;
  /** node:crypto から使う名前 */
  crypto?: string[];
  /** 手書きの部品 (parseJson) を使う */
  json?: boolean;
  code: string;
}

/**
 * Harmony が意味を決める標準の関数 (process-flow-expression-language.md §4.6)。
 * 名前が同じで引数の数が範囲に入る目録の関数は、ここの中身で生成する (目録の description は読まない)。
 */
export const STANDARD_FUNCTIONS: Readonly<Record<string, StandardFunction>> = {
  uuid: {
    params: [0, 0], signature: "uuid(): string", description: "UUID (v4) の文字", crypto: ["randomUUID"],
    code: "export const uuid = (): string => randomUUID();",
  },
  now: {
    params: [0, 0], signature: "now(): string", description: "いまの日時 (ISO 8601・UTC)",
    code: "export const now = (): string => new Date().toISOString();",
  },
  randomDigits: {
    params: [1, 1], signature: "randomDigits(n: integer): string", description: "n 桁の数字の文字 (頭の 0 も残す。暗号に使える乱数)", crypto: ["randomInt"],
    code: `export function randomDigits(n: number): string {
  if (!Number.isInteger(n) || n < 0) throw new RangeError(\`randomDigits の桁数は 0 以上の整数: \${n}\`);
  return Array.from({ length: n }, () => String(randomInt(0, 10))).join('');
}`,
  },
  randomToken: {
    params: [1, 1], signature: "randomToken(bytes: integer): string", description: "bytes バイトの乱数を base64url にした文字", crypto: ["randomBytes"],
    code: `export function randomToken(bytes: number): string {
  if (!Number.isInteger(bytes) || bytes < 1) throw new RangeError(\`randomToken のバイト数は 1 以上の整数: \${bytes}\`);
  return randomBytes(bytes).toString('base64url');
}`,
  },
  slug: {
    params: [2, 3], signature: "slug(text: string, max: integer, fallback?: string): string", description: "小文字の英数字とハイフンだけにして max 文字までに切る。何も残らなければ fallback (省くと空文字)",
    code: `export function slug(text: unknown, max: number, fallback = ''): string {
  const s = String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');
  return s || fallback;
}`,
  },
  fill: {
    params: [2, 3], signature: "fill(template: string, values: object, max?: integer): string", description: "{{名前}} を values の値で埋める (無い名前は空)。max を越えたら例外",
    code: `export function fill(template: unknown, values: Record<string, unknown>, max?: number): string {
  const text = String(template ?? '').replace(/\\{\\{\\s*([^}\\s]+)\\s*\\}\\}/g, (_, k: string) => (values && Object.prototype.hasOwnProperty.call(values, k) ? String(values[k] ?? '') : ''));
  if (max !== undefined && text.length > max) throw new Error(\`穴埋めの結果が \${max} 文字を越えた\`);
  return text;
}`,
  },
  jsonText: {
    params: [1, 1], signature: "jsonText(value: any): string", description: "JSON の文字列の引用符の内側に入れる形 (null は空文字・物と配列は JSON の文字にしてから)",
    code: `export function jsonText(value: unknown): string {
  const text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return JSON.stringify(text).slice(1, -1);
}`,
  },
  isJson: {
    params: [1, 1], signature: "isJson(value: any): boolean", description: "JSON として読める文字か (文字でない値は false)", json: true,
    code: "export const isJson = (value: unknown): boolean => parseJson(value).ok;",
  },
  jsonInt: {
    params: [3, 3], signature: "jsonInt(value: string, min: integer, max: integer): boolean", description: "JSON の整数で、min 以上 max 以下か", json: true,
    code: `export function jsonInt(value: unknown, min: number, max: number): boolean {
  const p = parseJson(value);
  return p.ok && typeof p.value === 'number' && Number.isInteger(p.value) && p.value >= min && p.value <= max;
}`,
  },
  jsonBool: {
    params: [1, 1], signature: "jsonBool(value: string): boolean", description: "JSON の真偽 (true / false) か", json: true,
    code: "export const jsonBool = (value: unknown): boolean => { const p = parseJson(value); return p.ok && typeof p.value === 'boolean'; };",
  },
  jsonEnum: {
    params: [2, 2], signature: "jsonEnum(value: string, values: string): boolean", description: "JSON の文字で、values (| で区切る。空の候補は数えない) のどれかか", json: true,
    code: `export function jsonEnum(value: unknown, values: string): boolean {
  const p = parseJson(value);
  // 空の候補 ("a|" の後ろ) は選べる値にしない
  return p.ok && typeof p.value === 'string' && String(values).split('|').filter((v) => v !== '').includes(p.value);
}`,
  },
  jsonString: {
    params: [2, 2], signature: "jsonString(value: string, max: integer): boolean", description: "JSON の文字で、1〜max 文字か (数え方は UTF-16 の単位)", json: true,
    code: `export function jsonString(value: unknown, max: number): boolean {
  const p = parseJson(value);
  return p.ok && typeof p.value === 'string' && p.value.length >= 1 && p.value.length <= max;
}`,
  },
  jsonMatches: {
    params: [2, 2], signature: "jsonMatches(value: string, pattern: string): boolean", description: "JSON の文字で、pattern (正規表現) に合うか", json: true,
    code: `export function jsonMatches(value: unknown, pattern: string): boolean {
  const p = parseJson(value);
  return p.ok && typeof p.value === 'string' && new RegExp(pattern).test(p.value);
}`,
  },
  jsonNull: {
    params: [1, 1], signature: "jsonNull(value: string): boolean", description: "JSON の null か", json: true,
    code: "export const jsonNull = (value: unknown): boolean => { const p = parseJson(value); return p.ok && p.value === null; };",
  },
};

// ---- 目録の signature を読む ---------------------------------------------------------

export interface ParsedSignature {
  params: Array<{ name: string; type: string; optional: boolean }>;
  returnType: string;
}

/** `name(a: string, b?: integer): boolean` を読む。読めなければ null */
export function parseSignature(signature: string): ParsedSignature | null {
  const m = /^\s*[A-Za-z_$][\w$]*\s*\(([^()]*)\)\s*(?::\s*(.+?))?\s*$/.exec(signature);
  if (!m) return null;
  const body = m[1].trim();
  const params: ParsedSignature["params"] = [];
  if (body) {
    for (const part of splitTopLevel(body)) {
      const p = /^\s*([A-Za-z_$][\w$]*)\s*(\?)?\s*(?::\s*(.+?))?\s*$/.exec(part);
      if (!p) return null;
      params.push({ name: p[1], type: (p[3] ?? "any").trim(), optional: !!p[2] });
    }
  }
  // 返りの型が無い signature は空 (目録の returnType を使う)
  return { params, returnType: (m[2] ?? "").trim() };
}

/** 括弧・山括弧の外のカンマで分ける (`Record<string, number>` を割らない) */
function splitTopLevel(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of s) {
    if ("<[{(".includes(ch)) depth++;
    else if (">]})".includes(ch)) depth--;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  out.push(cur);
  return out;
}

/** 目録の型の名前 → TypeScript の型 (分からない型は unknown) */
export function tsTypeOf(type: string): string {
  const raw = type.trim();
  const t = raw.toLowerCase();
  // 中括弧の型 ({ width: integer, … }) は、中の型の名前だけを直してそのまま写す (Service が項目を読める)
  if (raw.startsWith("{") && raw.endsWith("}") && !/[`$\\]|\*\//.test(raw)) {
    return raw.replace(/(:\s*)(integer|int|decimal|datetime|date|bool|object|any)\b/g, (_, head: string, w: string) => head + ({ integer: "number", int: "number", decimal: "number", datetime: "string", date: "string", bool: "boolean", object: "Record<string, any>", any: "any" } as Record<string, string>)[w]);
  }
  // 写せない物 (object / any) は、Service が項目を読めるように any にする
  if (t === "object") return "Record<string, any>";
  if (t === "any") return "any";
  if (t === "string" || t === "date" || t === "datetime") return "string";
  if (t === "integer" || t === "number" || t === "int" || t === "decimal") return "number";
  if (t === "boolean" || t === "bool") return "boolean";
  if (t === "void") return "void";
  const promise = /^promise<(.+)>$/i.exec(type.trim());
  if (promise) return `Promise<${tsTypeOf(promise[1])}>`;
  if (t.endsWith("[]")) { const inner = tsTypeOf(raw.slice(0, -2)); return /^[\w.]+(<.*>)?$/.test(inner) ? `${inner}[]` : `Array<${inner}>`; }
  return "unknown";
}

// ---- 設定の目録 -----------------------------------------------------------------

/** Prisma の model 名 (PRISMA_SCHEMA.md「model 名の規則」: PascalCase + 最後の語を単数形) */
export function prismaModelName(physicalName: string): string {
  const words = physicalName.split(/_+/).filter(Boolean).map((w) => w.toLowerCase());
  if (!words.length) return physicalName;
  const exceptions: Record<string, string> = { statuses: "status", buses: "bus", aliases: "alias", analyses: "analysis", viruses: "virus", bonuses: "bonus", campuses: "campus", caches: "cache", menus: "menu", news: "news", series: "series", species: "species" };
  const last = words[words.length - 1];
  let single = last;
  if (Object.hasOwn(exceptions, last)) single = exceptions[last];
  else if (last.endsWith("ies")) single = `${last.slice(0, -3)}y`;
  else if (/(sses|xes|ches|shes)$/.test(last)) single = last.slice(0, -2);
  else if (/(ss|us|is)$/.test(last)) single = last;
  else if (last.endsWith("s")) single = last.slice(0, -1);
  words[words.length - 1] = single || last;
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("");
}

export interface SettingCatalog {
  table: string;
  model: string;
  keyColumn: string;
  valueColumn: string;
  /** 目録の行 (seed-data の順) */
  rows: Array<{ key: string; name: string; value: unknown; from: string }>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 設定の値の読み方 (§4.5): 文字なら JSON として読み、読めなければ文字のまま。ほかの値はそのまま */
export function decodeSettingValue(value: unknown): unknown {
  if (typeof value !== "string") return value === undefined ? null : value;
  try { return JSON.parse(value); } catch { return value; }
}

/** 設定のテーブル (物理名か id が setting / settings) の seed-data から、設定の目録を読む。無ければ null */
export function readSettingCatalog(input: DesignDocInput, problems: string[] = []): SettingCatalog | null {
  const tables = new Map<string, DocTable>(input.tables.map((t) => [t.id, t] as const));
  let catalog: SettingCatalog | null = null;
  const seen = new Map<string, string>();
  for (const g of input.genericDefinitions ?? []) {
    if (g.kind !== "seed-data" || typeof g.tableId !== "string" || !Array.isArray(g.rows)) continue;
    const t = tables.get(g.tableId);
    if (!/^settings?$/i.test(t?.physicalName ?? "") && !/^settings?$/i.test(g.tableId)) continue;
    const physical = t?.physicalName ?? g.tableId;
    const col = (name: string) => t?.columns?.find((c) => c.physicalName === name);
    const keyCol = col("key");
    const valueCol = col("value") ?? col("value_json");
    if (!t || !keyCol || !valueCol) {
      problems.push(`設定のテーブル「${physical}」に key と value (か value_json) のカラムがありません。設定を読む部品を生成しませんでした`);
      continue;
    }
    catalog ??= { table: physical, model: prismaModelName(physical), keyColumn: keyCol.physicalName, valueColumn: valueCol.physicalName, rows: [] };
    if (catalog.table !== physical) {
      problems.push(`設定のテーブルが 2 つあります (「${catalog.table}」と「${physical}」)。「${catalog.table}」だけを読みます`);
      continue;
    }
    const pick = (r: Record<string, unknown>, c: { id?: string; physicalName: string }) =>
      Object.hasOwn(r, c.physicalName) ? r[c.physicalName] : c.id && Object.hasOwn(r, c.id) ? r[c.id] : undefined;
    for (const r of g.rows as unknown[]) {
      if (!isRecord(r)) continue;
      const key = pick(r, keyCol);
      if (typeof key !== "string" || !key) continue;
      const name = settingExpressionName(key);
      const prev = seen.get(name);
      if (prev !== undefined) {
        problems.push(prev === key ? `設定のキー「${key}」が目録に 2 回あります (${String(g.name)})。先の行の値を既定にしました` : `設定のキー「${prev}」と「${key}」が、同じ式の名前 @setting.${name} になります。先のキーを既定にしました`);
        continue;
      }
      seen.set(name, key);
      if (!/^[A-Za-z_$][\w$]*$/.test(name)) problems.push(`設定のキー「${key}」から作った名前「${name}」は、式では 1 つの名前として読めません (- などは演算子になる)。キーを英数字と . だけにしてください`);
      const v = decodeSettingValue(pick(r, valueCol));
      if (typeof v === "number" && Number.isInteger(v) && !Number.isSafeInteger(v)) problems.push(`設定「${key}」の既定値 ${String(pick(r, valueCol))} は、数として読むと精度が落ちます (±2^53-1 の外)。文字の値 (引用符つき) にしてください`);
      catalog.rows.push({ key, name, value: decodeSettingValue(pick(r, valueCol)), from: String(g.name ?? "") });
    }
  }
  return catalog;
}

// ---- 式の参照を集める -------------------------------------------------------------

/** 式でない、人が読む文の欄 (ここに @request.headers と書いても知らせない) */
const PROSE_KEYS = new Set(["description", "purpose", "responsibilities", "notes", "note", "comment", "label", "name", "title"]);

/** JSON の中の文字列の値をすべて集める (context.catalogs と、人が読む文の欄は除く) */
function* expressionStrings(node: unknown, inCatalogs = false): Generator<string> {
  if (typeof node === "string") { if (!inCatalogs) yield node; return; }
  if (Array.isArray(node)) { for (const n of node) yield* expressionStrings(n, inCatalogs); return; }
  if (!isRecord(node)) return;
  for (const [k, v] of Object.entries(node)) yield* expressionStrings(v, inCatalogs || k === "catalogs" || PROSE_KEYS.has(k));
}

interface Refs {
  identity: boolean;
  request: Set<string>;
  setting: Map<string, string[]>;
  fn: Map<string, string[]>;
}

/** 処理フローで宣言した変数の名前 (ambientVariables・inputs・工程の結果の変数・繰り返しの変数) */
function declaredNames(flow: unknown): Set<string> {
  const out = new Set<string>();
  const visit = (node: unknown, key = ""): void => {
    if (Array.isArray(node)) { for (const n of node) visit(n, key); return; }
    if (!isRecord(node)) return;
    if ((key === "ambientVariables" || key === "inputs") && typeof node.name === "string") out.add(node.name);
    if (key === "outputBinding" && typeof node.name === "string") out.add(node.name);
    for (const k of ["collectionItemName", "collectionIndexName", "fieldErrorsVar", "errorVar"]) if (typeof node[k] === "string") out.add(node[k] as string);
    for (const [k, v] of Object.entries(node)) if (k !== "catalogs") visit(v, k);
  };
  visit(flow);
  return out;
}

function collectRefs(input: DesignDocInput): Refs {
  const refs: Refs = { identity: false, request: new Set(), setting: new Map(), fn: new Map() };
  const add = (m: Map<string, string[]>, k: string, flow: string) => { const l = m.get(k) ?? []; if (!l.includes(flow)) l.push(flow); m.set(k, l); };
  for (const f of input.flows) {
    const flowName = f.meta?.name ?? f.meta?.id ?? "";
    // 同じ名前の変数を宣言した処理フローでは、@request・@setting はその変数 (点検と同じ。式の仕様 §6.7)
    const declared = declaredNames(f);
    for (const s of expressionStrings(f)) {
      if (!s.includes("@")) continue;
      if (/@identity\b/.test(s)) refs.identity = true;
      if (!declared.has("request")) for (const m of s.matchAll(/@request\b(?:\??\.([A-Za-z_$][\w$]*))?/g)) refs.request.add(m[1] ?? "");
      if (!declared.has("setting")) for (const m of s.matchAll(/@setting\??\.([A-Za-z_$][\w$]*)/g)) add(refs.setting, m[1], flowName);
      for (const m of s.matchAll(/@fn\??\.([A-Za-z_$][\w$]*)/g)) add(refs.fn, m[1], flowName);
    }
  }
  return refs;
}

interface FunctionEntryLike { signature?: unknown; returnType?: unknown; description?: unknown }

/** 処理フローの目録の関数を集める (同じ名前は最初のものを使い、signature が違えば知らせる) */
function collectFunctions(input: DesignDocInput, problems: string[]): Map<string, { signature: string; returnType: string; description: string; flow: string }> {
  const out = new Map<string, { signature: string; returnType: string; description: string; flow: string }>();
  const flows = [...input.flows].sort((a, b) => String(a.meta?.id ?? "").localeCompare(String(b.meta?.id ?? "")));
  // プロジェクト共通の目録 (catalogs/external.json) を先に読む。処理フローの目録に同じ名前があれば、そちらが優先 (スキーマの決まり) だが、
  // 実装は 1 つなので、signature が違えば知らせる
  const sources: Array<{ name: string; catalog: unknown }> = [
    { name: "プロジェクト共通の目録", catalog: input.projectCatalogs?.functions },
    ...flows.map((f) => ({ name: f.meta?.name ?? f.meta?.id ?? "", catalog: (f as unknown as { context?: { catalogs?: { functions?: unknown } } }).context?.catalogs?.functions })),
  ];
  for (const { name: flowName, catalog } of sources) {
    if (!isRecord(catalog)) continue;
    for (const name of Object.keys(catalog).sort()) {
      const e = catalog[name] as FunctionEntryLike;
      if (!isRecord(e) || !/^[A-Za-z_$][\w$]*$/.test(name)) continue;
      const entry = { signature: String(e.signature ?? `${name}()`), returnType: String(e.returnType ?? "any"), description: String(e.description ?? ""), flow: flowName };
      const prev = out.get(name);
      if (!prev) { out.set(name, entry); continue; }
      if (normalizeSig(prev.signature) !== normalizeSig(entry.signature)) {
        problems.push(`関数 @fn.${name} の signature が処理フローで違います (「${prev.flow}」: ${prev.signature} / 「${entry.flow}」: ${entry.signature})。「${prev.flow}」のものを使いました`);
      }
    }
  }
  return out;
}

/** 引数の名前は比べない (型・省略できるか・返りの型だけ) */
const normalizeSig = (s: string): string => {
  const p = parseSignature(s);
  return p ? `${p.params.map((x) => `${x.optional ? "?" : ""}${x.type.toLowerCase()}`).join(",")}:${p.returnType.toLowerCase()}` : s.replace(/\s+/g, "");
};

// ---- 出力 -----------------------------------------------------------------------

const HEADER = (what: string) => `// 生成: npm run export:runtime-context (#1648)。手で直さない (設計を直して作り直す)。\n// ${what}\n`;

/** caller-context.ts (呼び出し元 @identity と要求の頭 @request)。見本 golden-examples/retail-runtime-nestjs と同じ中身 */
export const CALLER_CONTEXT_TS = `${HEADER("@identity.* (呼び出し元) と @request.* (要求の頭) の読み先。式の仕様 §6.6・§6.7")}import { createHash } from 'node:crypto';

/**
 * 処理フローを呼ぶ側の文脈 (\`@identity.*\` の読み先)。生成物に 1 つだけ置く (#1645)。
 * \`@identity\` は式の言語の組み込み (process-flow-expression-language.md §6.6)。名前はこの型の項目だけで、ほかの印の項目は claims。
 * \`@identity.*\` を読むアクションの Service は、最後の引数でこれを受ける。
 * HTTP の口は callerFrom(req.principal)、ジョブと出来事の受け手は systemContext('<名前>') を渡す。
 */
export interface CallerContext {
  /** human = 人 / app = アプリ / system = ジョブ・出来事の受け手 (要求が無い) / anonymous = 印の無い要求 */
  kind: 'human' | 'app' | 'system' | 'anonymous';
  sub: string | null;
  role: string | null;
  scopes: string[];
  /** 人の代わりに呼んだアプリ (無ければ null) */
  via: string | null;
  /** 印の生の項目 (\`@identity.claims.<名前>\`) */
  claims: Record<string, unknown>;
}

/** 認証の部品が確かめた相手 (signedHeader の Principal がこの形)。無ければ anonymous */
export function callerFrom(principal?: { kind: 'human' | 'app'; sub: string; role?: string; scopes?: string[]; via?: string; claims?: Record<string, unknown> }): CallerContext {
  if (!principal) return { kind: 'anonymous', sub: null, role: null, scopes: [], via: null, claims: {} };
  return { kind: principal.kind, sub: principal.sub, role: principal.role ?? null, scopes: principal.scopes ?? [], via: principal.via ?? null, claims: principal.claims ?? {} };
}

/** ジョブ・出来事の受け手の文脈。記録に誰の操作かを残せるように sub を持つ。役と権限は持たない */
export function systemContext(name: string): CallerContext {
  return { kind: 'system', sub: \`system:\${name}\`, role: null, scopes: [], via: null, claims: {} };
}

/** \`@identity.claims.<name>\` の値。無ければ null (継承した名前 (constructor など) は拾わない) */
export function claimValue(ctx: CallerContext, name: string): unknown {
  return Object.prototype.hasOwnProperty.call(ctx.claims, name) ? (ctx.claims[name] ?? null) : null;
}

/**
 * 要求の頭 (\`@request.<名前>\`。式の仕様 §6.7・#1648)。\`@request.*\` を読むアクションの Service は、
 * \`ctx\` のあとの引数でこれを受ける。HTTP の口は requestHeadFrom(req)、ジョブと出来事の受け手は NO_REQUEST を渡す。
 */
export interface RequestHead {
  /** \`Authorization: Bearer <トークン>\` のトークンの sha256 (16 進の小文字)。トークンそのものは持たない */
  tokenSha256: string | null;
  /** HTTP のメソッド (大文字) */
  method: string | null;
  /** 要求の道 (問い合わせの ? より前) */
  path: string | null;
}

/** 要求の無い呼び出し (ジョブ・出来事の受け手) の頭。どれも null */
export const NO_REQUEST: Readonly<RequestHead> = Object.freeze({ tokenSha256: null, method: null, path: null });

/** HTTP の要求 (express の Request の形) から、要求の頭を作る */
export function requestHeadFrom(req: { method?: string; path?: string; url?: string; headers?: Record<string, string | string[] | undefined> }): RequestHead {
  const auth = req.headers?.['authorization'];
  const m = typeof auth === 'string' ? /^Bearer\\s+(\\S+)\\s*$/i.exec(auth) : null;
  const path = req.path ?? (typeof req.url === 'string' ? req.url.split('?')[0] : undefined);
  return {
    tokenSha256: m ? createHash('sha256').update(m[1]).digest('hex') : null,
    method: req.method ? req.method.toUpperCase() : null,
    path: path ?? null,
  };
}
`;

const literal = (v: unknown): string => {
  const s = JSON.stringify(v ?? null);
  return s === undefined ? "null" : s;
};
/** 物の項目の名前 (\`__proto__\` は計算した名前にしないと、項目でなく親の物の指定になる) */
const prop = (name: string) => (name === "__proto__" ? `[${JSON.stringify(name)}]` : /^[A-Za-z_$][\w$]*$/.test(name) ? name : JSON.stringify(name));
/** 注釈の中に置く文字 (注釈を閉じない・改行で外へ出ない) */
const commentText = (s: string) => s.replace(/\*\//g, "* /").replace(/[\r\n]+/g, " ");

/** 設定の値の TypeScript の型 (目録の既定値から決める。null の既定は string | null、配列・物は unknown) */
export function settingTsType(value: unknown): string {
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "string" || value === null || value === undefined) return value === null || value === undefined ? "string | null" : "string";
  return "unknown";
}

function settingsServiceTs(c: SettingCatalog): string {
  const accessor = c.model.charAt(0).toLowerCase() + c.model.slice(1);
  const defaults = c.rows.map((r) => `  ${prop(r.name)}: ${literal(r.value)},`).join("\n");
  const keys = c.rows.map((r) => `  ${prop(r.name)}: ${JSON.stringify(r.key)},`).join("\n");
  const types = c.rows.map((r) => `  /** ${commentText(r.key)} */\n  ${prop(r.name)}: ${settingTsType(r.value)};`).join("\n");
  const sources = commentText([...new Set(c.rows.map((r) => r.from))].join("・"));
  return `${HEADER(`@setting.* (設定) の読み先。設定の目録: テーブル ${c.table} の seed-data (${sources || "なし"})`)}import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/** 設定のキー → 式の名前 (\`@setting.<名前>\`)。. で区切り、2 つ目からの先頭 1 字を大文字にしてつなぐ (式の仕様 §4.5。作り方はこれだけ) */
export function settingName(key: string): string {
  return key.split('.').filter(Boolean).map((p, i) => (i === 0 ? p : p.charAt(0).toUpperCase() + p.slice(1))).join('');
}

/** 設定の値の読み方: 文字なら JSON として読み、読めなければ文字のまま (式の仕様 §4.5) */
export function decodeSettingValue(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? null;
  try { return JSON.parse(value); } catch { return value; }
}

/** 式の名前 → 設定のキー (目録の ${c.rows.length} 件) */
export const SETTING_KEYS: Readonly<Record<string, string>> = Object.freeze({
${keys}
});

/**
 * 設定 (式の名前 → 値)。型は目録の既定値から決める (null の既定は string | null)。
 * DB の値の型は確かめないので、値を書き換える口 (設定の保存) で型と範囲を確かめる
 */
export interface Settings {
${types}
  /** 目録に無いキー (同じ決まりで名前を作る) */
  [name: string]: unknown;
}

/** 目録の既定値 (式の名前 → 値)。DB に行が無いキーは、この値で読む (null で読まない) */
export const SETTING_DEFAULTS: Readonly<Settings> = Object.freeze({
${defaults}
});

/** DB の行から、式の名前 → 値の表を作る。目録の既定値に、DB の値を重ねる (目録に無いキーも同じ決まりで名前を作る) */
export function settingsFromRows(rows: Array<{ ${c.keyColumn}: string; ${c.valueColumn}: unknown }>): Settings {
  const out: Settings = Object.assign(Object.create(null), SETTING_DEFAULTS);
  for (const r of rows) out[settingName(r.${c.keyColumn})] = decodeSettingValue(r.${c.valueColumn});
  return out;
}

@Injectable()
export class SettingsService {
  constructor(private readonly prisma: PrismaService) {}

  /** いまの設定 (式の名前 → 値)。\`@setting.*\` を読むアクションの最初に 1 回読み、\`setting.<名前>\` で引く */
  async all(): Promise<Settings> {
    const rows = await this.prisma.${accessor}.findMany({ select: { ${c.keyColumn}: true, ${c.valueColumn}: true } });
    return settingsFromRows(rows as Array<{ ${c.keyColumn}: string; ${c.valueColumn}: unknown }>);
  }
}
`;
}

function fnTs(standard: string[], handwritten: Array<{ name: string }>): string {
  const crypto = [...new Set(standard.flatMap((n) => STANDARD_FUNCTIONS[n].crypto ?? []))].sort();
  const json = standard.some((n) => STANDARD_FUNCTIONS[n].json);
  const lines: string[] = [HEADER("@fn.* (関数の目録 context.catalogs.functions) の実装。標準の関数は中身まで、ほかは fn.handwritten.ts から読み込む (式の仕様 §4.6)")];
  if (crypto.length) lines.push(`import { ${crypto.join(", ")} } from 'node:crypto';\n`);
  if (handwritten.length) {
    lines.push("// 標準に無い関数は、手書きのファイルに書く (無い関数・名前の違いは、ここの読み込みが型検査で落ちる)");
    lines.push(`export {\n${handwritten.map((h) => `  ${h.name},`).join("\n")}\n} from './fn.handwritten';\n`);
  }
  if (json) {
    lines.push(`const parseJson = (value: unknown): { ok: boolean; value?: unknown } => {
  // JSON として読める「文字」だけを読む (文字でない値は、JSON の文字でない)
  if (typeof value !== 'string') return { ok: false };
  try { return { ok: true, value: JSON.parse(value) }; } catch { return { ok: false }; }
};
`);
  }
  for (const n of standard) {
    const s = STANDARD_FUNCTIONS[n];
    lines.push(`/** ${s.signature}: ${s.description} */\n${s.code}\n`);
  }
  return lines.join("\n");
}

const RESERVED = new Set(["break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else", "enum", "export", "extends", "false", "finally", "for", "function", "if", "import", "in", "instanceof", "new", "null", "return", "super", "switch", "this", "throw", "true", "try", "typeof", "var", "void", "while", "with", "yield", "let", "static", "implements", "interface", "package", "private", "protected", "public", "await", "eval", "arguments"]);

function fnHandwrittenTs(fns: Array<{ name: string; signature: string; returnType: string; description: string }>): string {
  const lines: string[] = [
    "// 手で書く: 関数の目録 (@fn.*) のうち、Harmony の標準に無い関数 (#1648)。",
    "// npm run export:runtime-context は、このファイルが無いときだけ雛形を書く (あれば触らない)。",
    "// 目録に関数を足したら、ここにも足す (生成した fn.ts の読み込みが、無い関数を型検査で知らせる)。",
    "// 返りの型を変えない (同期の関数を async にしない。非同期にするときは、目録の返りの型を Promise<…> に直して作り直す)。",
    "",
  ];
  for (const f of fns) {
    const sig = parseSignature(f.signature);
    // 省略できる引数のあとの引数も省略できるものにする (TS1016)。予約語の名前は _ を付ける
    let optional = false;
    const names = sig ? sig.params.map((p) => (RESERVED.has(p.name) ? `_${p.name}` : p.name)) : [];
    const params = sig ? sig.params.map((p, i) => { optional ||= p.optional; return `${names[i]}${optional ? "?" : ""}: ${tsTypeOf(p.type)}`; }).join(", ") : "...args: unknown[]";
    const retType = sig?.returnType || f.returnType;
    const ret = tsTypeOf(retType);
    if (/\bPromise</i.test(retType)) lines.push("// 非同期の関数: Service は await を付けて呼ぶ (付けないと Promise のまま、条件では常に真になる)");
    lines.push(`/** ${commentText(f.signature)}${f.description ? `: ${commentText(f.description)}` : ""} */`);
    lines.push(`export function ${f.name}(${params}): ${ret} {`);
    if (sig) for (const n of names) lines.push(`  void ${n};`);
    else lines.push("  void args;");
    lines.push(`  throw new Error('TODO(手書き): @fn.${f.name}');`);
    lines.push("}", "");
  }
  return lines.join("\n");
}

function reportMd(r: Omit<RuntimeContextResult, "files">, catalog: SettingCatalog | null, refs: Refs, fns: Map<string, { signature: string; flow: string }>): string {
  const lines: string[] = ["# 式の名前空間の読み替え (npm run export:runtime-context)", ""];
  lines.push("| 名前空間 | 式に出る | 生成したもの |", "|---|---|---|");
  lines.push(`| \`@identity.*\` | ${r.uses.identity ? "はい" : "いいえ"} | ${r.uses.identity || r.uses.request ? "`src/common/caller-context.ts` (CallerContext・callerFrom・systemContext・claimValue)" : "-"} |`);
  lines.push(`| \`@request.*\` | ${r.uses.request ? `はい (${[...refs.request].filter(Boolean).sort().join("・") || "名前なし"})` : "いいえ"} | ${r.uses.request ? "`src/common/caller-context.ts` (RequestHead・requestHeadFrom・NO_REQUEST)" : "-"} |`);
  lines.push(`| \`@setting.*\` | ${r.uses.setting ? `はい (${refs.setting.size} 個の名前)` : "いいえ"} | ${catalog ? `\`src/common/settings.service.ts\` (目録 ${catalog.rows.length} キー)` : "-"} |`);
  lines.push(`| \`@fn.*\` | ${r.uses.fn ? `はい (${refs.fn.size} 個の関数)` : "いいえ"} | ${fns.size ? `\`src/common/fn.ts\` (標準 ${r.standardFunctions.length}・手書き ${r.handwrittenFunctions.length})${r.handwrittenFunctions.length ? "・`src/common/fn.handwritten.ts` の雛形 (無いときだけ)" : ""}` : "-"} |`);
  lines.push("", "`@template.*` は Harmony の名前空間ではありません (雛形は、SQL の工程で読むか `@fn` の関数にする)。", "");
  if (catalog) {
    lines.push("## 設定 (`@setting.<名前>`)", "", "| キー | 式 | 既定値 | 式で使う処理フロー |", "|---|---|---|---|");
    for (const row of catalog.rows) lines.push(`| \`${row.key}\` | \`@setting.${row.name}\` | \`${literal(row.value).replace(/\|/g, "\\|")}\` | ${(refs.setting.get(row.name) ?? []).join("・") || "-"} |`);
    lines.push("");
  }
  if (fns.size) {
    lines.push("## 関数 (`@fn.<名前>`)", "", "| 関数 | 実装 | 目録の signature |", "|---|---|---|");
    for (const [name, f] of [...fns].sort(([a], [b]) => a.localeCompare(b))) lines.push(`| \`${name}\` | ${r.standardFunctions.includes(name) ? "標準 (生成)" : "手書き (`fn.handwritten.ts`)"} | \`${f.signature.replace(/\|/g, "\\|")}\` |`);
    lines.push("");
  }
  lines.push("## 知らせ", "");
  if (r.problems.length) for (const p of r.problems) lines.push(`- ${p}`);
  else lines.push("- なし");
  lines.push("");
  return lines.join("\n");
}

/** 式の名前空間の読み替えを生成する */
export function generateRuntimeContext(input: DesignDocInput): RuntimeContextResult {
  const problems: string[] = [];
  const refs = collectRefs(input);
  const catalog = readSettingCatalog(input, problems);
  const fns = collectFunctions(input, problems);
  const uses = { identity: refs.identity, request: refs.request.size > 0, setting: refs.setting.size > 0, fn: refs.fn.size > 0 };
  const files: RuntimeContextFile[] = [];

  if (uses.identity || uses.request) files.push({ path: "src/common/caller-context.ts", content: CALLER_CONTEXT_TS });

  if (catalog) {
    files.push({ path: "src/common/settings.service.ts", content: settingsServiceTs(catalog) });
    const names = new Set(catalog.rows.map((r) => r.name));
    for (const [name, flows] of [...refs.setting].sort(([a], [b]) => a.localeCompare(b))) {
      if (!names.has(name)) problems.push(`@setting.${name} (${flows.join("・")}) は設定の目録のキーから作れません。実行のときは null になります (check:design の警告と同じ)`);
    }
  } else if (uses.setting) {
    problems.push(`式に @setting.* がありますが、設定の目録 (テーブル setting / settings の seed-data) がありません。設定を読む部品を生成しませんでした`);
  }

  const standard: string[] = [];
  const handwritten: Array<{ name: string; signature: string; returnType: string; description: string }> = [];
  for (const [name, f] of [...fns].sort(([a], [b]) => a.localeCompare(b))) {
    const std = Object.hasOwn(STANDARD_FUNCTIONS, name) ? STANDARD_FUNCTIONS[name] : undefined;
    const sig = parseSignature(f.signature);
    if (!sig) problems.push(`関数 @fn.${name} の signature「${f.signature}」が読めません。手書きの雛形の引数は ...args にしました`);
    if (std && sig && sig.params.length >= std.params[0] && sig.params.length <= std.params[1]) { standard.push(name); continue; }
    if (std) problems.push(`関数 @fn.${name} は標準の関数 (${std.signature}) と引数の数が違うので、手書きに回しました`);
    if (RESERVED.has(name)) { problems.push(`関数 @fn.${name} の名前は JavaScript の予約語なので、生成できません。目録の名前を変えてください`); continue; }
    handwritten.push({ name, ...f });
  }
  for (const [name, flows] of [...refs.fn].sort(([a], [b]) => a.localeCompare(b))) {
    if (!fns.has(name)) problems.push(`@fn.${name} (${flows.join("・")}) が、どの処理フローの関数の目録 (context.catalogs.functions) にもありません`);
  }
  for (const name of [...refs.request].sort()) {
    if (!["tokenSha256", "method", "path"].includes(name)) problems.push(`@request${name ? `.${name}` : ""} は読めません (名前は tokenSha256 / method / path)`);
  }
  if (fns.size) {
    files.push({ path: "src/common/fn.ts", content: fnTs(standard, handwritten) });
    if (handwritten.length) files.push({ path: "src/common/fn.handwritten.ts", content: fnHandwrittenTs(handwritten), writeOnce: true });
  }

  const result: Omit<RuntimeContextResult, "files"> = {
    uses,
    settings: catalog?.rows.length ?? 0,
    standardFunctions: standard,
    handwrittenFunctions: handwritten.map((h) => h.name),
    problems,
  };
  files.push({ path: "runtime-context-report.md", content: reportMd(result, catalog, refs, fns) });
  return { files, ...result };
}
