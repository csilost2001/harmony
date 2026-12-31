/**
 * 規約 (conventions) の保存の形 (2 つ) と、読み出しのまとめ方・書き込みの決め方 (#1830)。
 *
 * - 前の形 (single): `<データフォルダ>/conventions/catalog.json` に全部 (区分 msg・regex… × キー)
 * - 新しい形 (split): 1 件 1 ファイル `<データフォルダ>/conventions/<区分>/<キー>.json` (`{ $schema, order, value }`)。
 *   区分の外の欄 (version・description・i18n など) と、中身の無い区分は catalog.json に残る。
 *   拡張の区分 (extensionCategories.<名前>) も、同じ `conventions/<名前>/<キー>.json` (区分の名前は組み込みの区分と同じ名前空間。#1221)
 *   印は harmony.json の `storageFormat.split` に `conventions` (workspaceFormat.ts)。印を書くのは移す命令だけ
 *
 * 並び: 各ファイルの order の小さい順 (同じ order はキーの文字コードの順)。移すときは、catalog.json の並び (区分の並び → 区分の中の並び) の順に
 * 0 から 10 おきに振るので、区分の並びも「区分の中でいちばん小さい order」の順で戻る (戻すと 1 文字も違わない)。
 *
 * 両方の形があるとき (印は新しい形なのに catalog.json に中身のある区分がある: 移す途中で止まった・移す前の枝を取り込んだ):
 * - 規約は両方の和。同じ区分・キーは新しい形 (ファイル) の値を使う (違えば点検で知らせる)
 * - 並びは catalog.json の並びを土台にし、ファイルにしか無い規約を、その後ろに order の順で並べる
 * - 書き込みは断る。移す命令をもう一度流すと片付く
 *
 * 読むだけ・決めるだけの純関数。ファイルの読み書きは backend (conventionsStorage.ts) と scripts/lib/load-workspace.mjs が行う。
 * 仕様: docs/spec/conventions-storage.md
 */
import { LAYOUT_COMPONENT_ORDER_STEP as LAYOUT_ORDER_STEP, assignLayoutComponentOrders, caseCollisions, compareCodeUnits, nextLayoutComponentOrder, stableJson } from "./layoutComponentStorage.js";
import { findOrderOverlaps, orderOverlapMessage } from "./orderOverlaps.js";

/** storageFormat.split に書く、規約を分けた形の名前 */
export const CONVENTIONS_SPLIT = "conventions";
/** 規約のフォルダ (データフォルダ直下) */
export const CONVENTIONS_DIR = "conventions";
/** 前の形のファイル (新しい形では区分の外の欄だけ) */
export const CONVENTIONS_CATALOG_FILE = "catalog.json";
/** 拡張の区分の入れ物の欄 */
export const CONVENTION_EXTENSION_KEY = "extensionCategories";

/**
 * 組み込みの区分 (schemas/v3/conventions.v3.schema.json の properties の順。区分でない欄 $schema・version・description・updatedAt・i18n・
 * extensionCategories を除く)。スキーマと同じであることは試験 (conventionStorage.test.ts) が確かめる
 */
export const CONVENTION_CATEGORIES = [
  "msg", "regex", "limit", "scope", "currency", "tax", "auth", "role", "permission", "db", "numbering", "tx", "externalOutcomeDefaults", "fieldKeys",
] as const;
/** 区分の外の、規約全体の欄 (新しい形でも catalog.json に残る) */
export const CONVENTION_META_KEYS = ["$schema", "version", "description", "updatedAt", "i18n"] as const;

type Doc = Record<string, unknown>;
const isRecord = (v: unknown): v is Doc => !!v && typeof v === "object" && !Array.isArray(v);
const hasOwn = (o: object, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
const sameValue = (a: unknown, b: unknown): boolean => stableJson(a) === stableJson(b);

export const isBuiltInConventionCategory = (c: string): boolean => (CONVENTION_CATEGORIES as readonly string[]).includes(c);

/** harmony.json の印が、規約を分けた形か */
export function isConventionsSplit(project: unknown): boolean {
  if (!isRecord(project) || !isRecord(project.storageFormat)) return false;
  const split = project.storageFormat.split;
  return Array.isArray(split) && split.includes(CONVENTIONS_SPLIT);
}

// ── ファイル名 ────────────────────────────────────────────────────────────

/** ファイル名にそのまま使う文字 (ほかは %XX。UTF-8)。日本語などの文字・数字もそのまま */
const isPlainChar = (ch: string): boolean => /^[A-Za-z0-9_.-]$/.test(ch) || (ch.charCodeAt(0) > 127 && /^[\p{L}\p{N}]$/u.test(ch));
const pct = (s: string): string => [...new TextEncoder().encode(s)].map((b) => `%${b.toString(16).toUpperCase().padStart(2, "0")}`).join("");
/** ファイル名 (拡張子の前) の長さの上限 (UTF-8 のバイト。多くのファイルシステムの 255 バイトに、余裕を残す) */
export const CONVENTION_NAME_MAX_BYTES = 180;

/**
 * 区分の名前・キーを、ファイル名 (フォルダ名) にする。英数字・`_`・`-`・`.` と、日本語などの文字・数字はそのまま、ほかは `%XX`
 * (例: `product:view` → `product%3Aview`)。先頭と末尾の `.`・Windows の予約の名前 (con・nul など) も `%XX` にする。
 * どの機械でも同じ名前になり、もとの名前に戻せる (decodeConventionName)
 */
export function encodeConventionName(name: string): string {
  let out = "";
  for (const ch of name.normalize("NFC")) out += isPlainChar(ch) ? ch : pct(ch);
  if (out.startsWith(".")) out = `%2E${out.slice(1)}`;
  if (out.endsWith(".")) out = `${out.slice(0, -1)}%2E`;
  if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(out)) out = `${pct(out[0])}${out.slice(1)}`;
  return out;
}

/** ファイル名 (拡張子なし) から、もとの名前。戻せない (`%` の形が違う・空) ときは null */
export function decodeConventionName(encoded: string): string | null {
  if (!encoded) return null;
  try { return decodeURIComponent(encoded).normalize("NFC"); } catch { return null; }
}

/** 名前がファイル名にできない理由 (できるなら null) */
export function conventionNameProblem(name: string): string | null {
  if (typeof name !== "string" || !name) return "空の名前はファイル名にできません";
  if (new TextEncoder().encode(encodeConventionName(name)).length > CONVENTION_NAME_MAX_BYTES) return `名前が長すぎてファイル名にできません (ファイル名にすると ${CONVENTION_NAME_MAX_BYTES} バイトを越えます)`;
  return null;
}

/** 1 件のファイルの、データフォルダからの相対の道 (`conventions/<区分>/<キー>.json`) */
export const conventionEntryRelPath = (category: string, key: string): string => `${CONVENTIONS_DIR}/${encodeConventionName(category)}/${encodeConventionName(key)}.json`;

// ── 1 件のファイルの中身 ──────────────────────────────────────────────────

/** 新しい形のファイル 1 つの中身 */
export interface ConventionEntryFileDoc {
  $schema?: string;
  /** 並び (小さい順)。同じ値はキーの順 */
  order: number;
  /** 規約 1 件の値 (catalog.json の `<区分>.<キー>` の値と同じ形) */
  value: unknown;
}

export function makeConventionEntryFile(value: unknown, order: number, schemaRef?: string): ConventionEntryFileDoc {
  return { ...(schemaRef ? { $schema: schemaRef } : {}), order, value };
}

/** ファイルの中身から、値と並びを取り出す (形が違えば undefined) */
export function conventionEntryOfFile(doc: unknown): { value: unknown; order?: number } | undefined {
  if (!isRecord(doc) || !hasOwn(doc, "value") || doc.value === undefined) return undefined;
  const order = typeof doc.order === "number" && Number.isFinite(doc.order) ? doc.order : undefined;
  return { value: doc.value, ...(order !== undefined ? { order } : {}) };
}

// ── catalog.json の中の規約 ───────────────────────────────────────────────

export interface ConventionEntry { category: string; key: string; value: unknown; ext: boolean }

/** 規約の全体から、1 件ずつ (catalog.json の並び: 欄の並び → 区分の中の並び。拡張の区分は extensionCategories の中の並び) */
export function catalogEntries(doc: unknown): ConventionEntry[] {
  const out: ConventionEntry[] = [];
  if (!isRecord(doc)) return out;
  for (const [k, v] of Object.entries(doc)) {
    if (isBuiltInConventionCategory(k) && isRecord(v)) for (const [key, value] of Object.entries(v)) out.push({ category: k, key, value, ext: false });
    else if (k === CONVENTION_EXTENSION_KEY && isRecord(v)) {
      for (const [cat, box] of Object.entries(v)) if (isRecord(box)) for (const [key, value] of Object.entries(box)) out.push({ category: cat, key, value, ext: true });
    }
  }
  return out;
}

/** catalog.json に、中身のある区分があるか (新しい形の印があるのにあれば、両方の形) */
export function catalogHasEntries(doc: unknown): boolean {
  return catalogEntries(doc).length > 0;
}

/**
 * 新しい形の catalog.json に残す中身: 中身のある区分を外したもの。中身の無い区分 (`"msg": {}`) と区分の外の欄は残す。
 * 拡張の区分は、中身のあるものを extensionCategories から外し、全部外れたら extensionCategories ごと外す (はじめから空なら残す)
 */
export function conventionsRestOf(doc: unknown): Doc {
  if (!isRecord(doc)) return {};
  const out: Doc = {};
  for (const [k, v] of Object.entries(doc)) {
    if (isBuiltInConventionCategory(k) && isRecord(v) && Object.keys(v).length > 0) continue;
    if (k === CONVENTION_EXTENSION_KEY && isRecord(v)) {
      const kept = Object.entries(v).filter(([, box]) => !(isRecord(box) && Object.keys(box).length > 0));
      if (Object.keys(v).length > 0 && kept.length === 0) continue;
      out[k] = Object.fromEntries(kept);
      continue;
    }
    out[k] = v;
  }
  return out;
}

/** 区分の入れ物 (無ければ undefined) */
function boxOf(doc: Doc, category: string): Doc | undefined {
  if (isBuiltInConventionCategory(category)) return isRecord(doc[category]) ? doc[category] as Doc : undefined;
  const ext = doc[CONVENTION_EXTENSION_KEY];
  return isRecord(ext) && isRecord(ext[category]) ? ext[category] as Doc : undefined;
}

/** 区分の名前の一覧 (組み込みは欄の並び、拡張は extensionCategories の中の並び) */
function categoriesOf(doc: Doc): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(doc)) {
    if (isBuiltInConventionCategory(k) && isRecord(v)) out.push(k);
    else if (k === CONVENTION_EXTENSION_KEY && isRecord(v)) for (const [c, box] of Object.entries(v)) if (isRecord(box)) out.push(c);
  }
  return out;
}

// ── 読み出しのまとめ ──────────────────────────────────────────────────────

/** 新しい形のフォルダの中で読んだファイル 1 つ (dir・name はファイルの名前のまま。name は `.json` を含む) */
export interface ConventionEntrySource { dir: string; name: string; doc?: unknown; error?: string }

export interface ConventionsSources {
  /** harmony.json の印が新しい形か */
  split: boolean;
  /** catalog.json (無ければ null) */
  catalog: { doc?: unknown; error?: string } | null;
  /** conventions/<区分>/ の中の `.json` (並びは問わない) */
  files: ConventionEntrySource[];
}

/** 保存の形。single = 前の形 / split = 新しい形 / both = 両方 (読めるが書けない) */
export type ConventionsStorageMode = "single" | "split" | "both";

export type ConventionsStorageIssueCode =
  | "catalog-unreadable" | "file-unreadable" | "file-shape" | "file-name" | "file-order" | "order-overlap" | "duplicate-file" | "case-collision"
  | "category-collision" | "both-forms" | "both-forms-differ" | "leftover-files";

export interface ConventionsStorageIssue {
  severity: "error" | "warning" | "info";
  code: ConventionsStorageIssueCode;
  message: string;
  /** データフォルダからの相対の道 */
  file: string;
  category?: string;
  key?: string;
}

export interface MergedConventions {
  mode: ConventionsStorageMode;
  /** まとめた規約の全体 (catalog.json の形)。どちらにも何も無ければ null */
  catalog: Doc | null;
  /** 新しい形のファイルの order (区分 → キー → order)。ファイルにある規約だけ */
  orderOf: Record<string, Record<string, number>>;
  /** 新しい形のファイル (区分 → キー → データフォルダからの相対の道) */
  fileOf: Record<string, Record<string, string>>;
  /** 新しい形のファイルの値 (区分 → キー → 値)。ファイルにある規約だけ */
  fileValueOf: Record<string, Record<string, unknown>>;
  /** 新しい形のファイルが 1 つでもあるか (前の形のときは、片付け忘れ) */
  hasFiles: boolean;
  /** 新しい形のときの catalog.json の中身 (区分の外の欄と中身の無い区分)。前の形・無いときは null */
  rest: Doc | null;
  issues: ConventionsStorageIssue[];
}

/** フォルダ名・ファイル名から読んだ 1 件 */
interface FileEntry { category: string; key: string; value: unknown; order: number; file: string }

const byOrder = (a: { order: number; key: string }, b: { order: number; key: string }): number =>
  (a.order === b.order ? 0 : a.order < b.order ? -1 : 1) || compareCodeUnits(a.key, b.key);

/** 新しい形のファイルを読んで、区分ごとの並び (order の順) にする。読めない・形の違うファイルは指摘にして飛ばす */
function readFileEntries(files: readonly ConventionEntrySource[], issues: ConventionsStorageIssue[]): Map<string, FileEntry[]> {
  const out = new Map<string, FileEntry[]>();
  const seen = new Map<string, string>();
  const namesByDir = new Map<string, string[]>();
  for (const f of [...files].sort((a, b) => compareCodeUnits(a.dir, b.dir) || compareCodeUnits(a.name, b.name))) {
    const rel = `${CONVENTIONS_DIR}/${f.dir}/${f.name}`;
    const category = decodeConventionName(f.dir);
    const key = f.name.endsWith(".json") ? decodeConventionName(f.name.slice(0, -5)) : null;
    if (category === null || key === null) {
      issues.push({ severity: "error", code: "file-name", file: rel, message: `${rel} の名前から、規約の区分とキーに戻せません (名前の % の形が違います)。この規約は使えません` });
      continue;
    }
    if (f.error !== undefined) {
      issues.push({ severity: "error", code: "file-unreadable", file: rel, category, key, message: `規約のファイル ${rel} を読めません (${f.error})。この規約は使えません` });
      continue;
    }
    const entry = conventionEntryOfFile(f.doc);
    if (!entry) {
      issues.push({ severity: "error", code: "file-shape", file: rel, category, key, message: `規約のファイル ${rel} は規約 1 件の形 ({ order, value }) になっていません。この規約は使えません` });
      continue;
    }
    const id = `${category}\u0000${key}`;
    if (seen.has(id)) {
      issues.push({ severity: "error", code: "duplicate-file", file: rel, category, key, message: `規約「${category}.${key}」が ${seen.get(id)} と ${rel} の 2 つにあります。${seen.get(id)} を使います` });
      continue;
    }
    seen.set(id, rel);
    if (entry.order === undefined) issues.push({ severity: "warning", code: "file-order", file: rel, category, key, message: `規約のファイル ${rel} に並び (order の数) がありません。区分の最後に並べます` });
    const list = out.get(category) ?? [];
    list.push({ category, key, value: entry.value, order: entry.order ?? Number.POSITIVE_INFINITY, file: rel });
    out.set(category, list);
    const names = namesByDir.get(f.dir) ?? [];
    names.push(f.name.slice(0, -5));
    namesByDir.set(f.dir, names);
  }
  // 大文字と小文字だけが違う名前 (Windows・Mac では同じファイルになり、片方が片方を上書きする)
  for (const [dir, names] of namesByDir) {
    for (const [a, b] of caseCollisions(names)) {
      issues.push({ severity: "error", code: "case-collision", file: `${CONVENTIONS_DIR}/${dir}/${b}.json`, message: `規約のファイル ${CONVENTIONS_DIR}/${dir}/${a}.json と ${b}.json は、大文字と小文字だけが違います。Windows・Mac では同じファイルになるので、どちらかのキーを変えてください` });
    }
  }
  for (const [a, b] of caseCollisions(namesByDir.keys())) {
    issues.push({ severity: "error", code: "case-collision", file: `${CONVENTIONS_DIR}/${b}`, message: `規約の区分のフォルダ ${CONVENTIONS_DIR}/${a}/ と ${b}/ は、大文字と小文字だけが違います。Windows・Mac では同じフォルダになるので、どちらかの区分の名前を変えてください` });
  }
  for (const [category, list] of out) {
    list.sort(byOrder);
    // 並びの番号の重なり (#1848。区分ごと)
    for (const o of findOrderOverlaps(list.map((x) => ({ id: x.key, order: Number.isFinite(x.order) ? x.order : undefined, file: x.file })))) {
      issues.push({ severity: "warning", code: "order-overlap", file: o.files[1], category, key: o.ids[1], message: orderOverlapMessage(`規約の区分「${category}」`, o) });
    }
  }
  return out;
}

/**
 * まとめた全体を作る。rest (catalog.json の中身) を土台にし、ファイルの区分を足す。
 * - 区分の外の欄 (version など) のあとに、ファイルの区分を「区分の中でいちばん小さい order」の順に置き、そのあとに rest の残りの欄
 * - rest にもう同じ区分 (中身の無い区分、両方の形では中身のある区分) があれば、その場所に入れる
 * - 区分の中は、rest のキーの並び (両方の形) のあとに、ファイルにしか無いキーを order の順で
 */
function assemble(rest: Doc, fileCats: Map<string, FileEntry[]>, onDiffer: (category: string, key: string, file: string) => void): Doc {
  const minOrder = (c: string): number => Math.min(...(fileCats.get(c) ?? []).map((e) => e.order));
  const fill = (box: Doc, entries: readonly FileEntry[]): Doc => {
    const next: Doc = { ...box };
    for (const e of entries) {
      if (hasOwn(next, e.key) && !sameValue(next[e.key], e.value)) onDiffer(e.category, e.key, e.file);
      next[e.key] = e.value;
    }
    return next;
  };
  const builtIn = [...fileCats.keys()].filter(isBuiltInConventionCategory);
  const ext = [...fileCats.keys()].filter((c) => !isBuiltInConventionCategory(c));
  // extensionCategories の中
  let extBox: Doc | undefined;
  if (ext.length || isRecord(rest[CONVENTION_EXTENSION_KEY])) {
    const base = isRecord(rest[CONVENTION_EXTENSION_KEY]) ? rest[CONVENTION_EXTENSION_KEY] as Doc : {};
    extBox = {};
    for (const [c, box] of Object.entries(base)) extBox[c] = fileCats.has(c) && isRecord(box) ? fill(box, fileCats.get(c)!) : box;
    for (const c of ext.filter((x) => !hasOwn(base, x)).sort((a, b) => (minOrder(a) - minOrder(b)) || compareCodeUnits(a, b))) extBox[c] = fill({}, fileCats.get(c)!);
  }
  const extMin = ext.length ? Math.min(...ext.map(minOrder)) : Number.POSITIVE_INFINITY;
  // ファイルの区分のうち、rest に無いもの (組み込みと、extensionCategories の 1 まとまり) を並べる
  const placed: Array<{ key: string; order: number }> = builtIn.filter((c) => !hasOwn(rest, c)).map((c) => ({ key: c, order: minOrder(c) }));
  if (extBox && !hasOwn(rest, CONVENTION_EXTENSION_KEY)) placed.push({ key: CONVENTION_EXTENSION_KEY, order: extMin });
  placed.sort(byOrder);
  const restKeys = Object.keys(rest);
  const lastMeta = restKeys.reduce((at, k, i) => ((CONVENTION_META_KEYS as readonly string[]).includes(k) ? i : at), -1);
  const value = (k: string): unknown => {
    if (k === CONVENTION_EXTENSION_KEY) return extBox;
    if (fileCats.has(k)) return fill(isRecord(rest[k]) ? rest[k] as Doc : {}, fileCats.get(k)!);
    return rest[k];
  };
  const out: Doc = {};
  for (const k of restKeys.slice(0, lastMeta + 1)) out[k] = value(k);
  for (const p of placed) out[p.key] = value(p.key);
  for (const k of restKeys.slice(lastMeta + 1)) out[k] = value(k);
  return out;
}

/** 2 つの形から読んだものを、決まりどおりにまとめる (書き込まない) */
export function mergeConventionsSources(src: ConventionsSources): MergedConventions {
  const issues: ConventionsStorageIssue[] = [];
  const catalogRel = `${CONVENTIONS_DIR}/${CONVENTIONS_CATALOG_FILE}`;
  let catalogDoc: Doc | null = null;
  if (src.catalog) {
    if (src.catalog.error !== undefined) issues.push({ severity: "error", code: "catalog-unreadable", file: catalogRel, message: `${catalogRel} を読めません (${src.catalog.error})。中の規約は使えません` });
    else if (!isRecord(src.catalog.doc)) issues.push({ severity: "error", code: "catalog-unreadable", file: catalogRel, message: `${catalogRel} が JSON のオブジェクトではありません。中の規約は使えません` });
    else catalogDoc = src.catalog.doc;
  }
  const empty = { orderOf: {}, fileOf: {}, fileValueOf: {} };
  if (!src.split) {
    if (src.files.length) {
      issues.push({
        severity: "warning", code: "leftover-files", file: CONVENTIONS_DIR,
        message: `規約が前の形 (${catalogRel}) なのに、1 件 1 ファイルの規約 (${CONVENTIONS_DIR}/<区分>/<キー>.json) が ${src.files.length} 件あります (前の形へ戻す途中で止まったなど)。読むのは ${catalogRel} だけです。designer__migrate_storage (only: ["conventions"]、to は残したい形、apply: true) を流すと片付きます`,
      });
    }
    return { mode: "single", catalog: catalogDoc, ...empty, hasFiles: src.files.length > 0, rest: null, issues };
  }
  const fileCats = readFileEntries(src.files, issues);
  const orderOf: Record<string, Record<string, number>> = {};
  const fileOf: Record<string, Record<string, string>> = {};
  const fileValueOf: Record<string, Record<string, unknown>> = {};
  for (const [c, list] of fileCats) {
    orderOf[c] = {}; fileOf[c] = {}; fileValueOf[c] = {};
    for (const e of list) { if (Number.isFinite(e.order)) orderOf[c][e.key] = e.order; fileOf[c][e.key] = e.file; fileValueOf[c][e.key] = e.value; }
    if (!isBuiltInConventionCategory(c) && ((CONVENTION_META_KEYS as readonly string[]).includes(c) || c === CONVENTION_EXTENSION_KEY)) {
      issues.push({ severity: "warning", code: "category-collision", file: `${CONVENTIONS_DIR}/${encodeConventionName(c)}`, category: c, message: `規約の区分のフォルダ「${c}」は、規約全体の欄と同じ名前です。拡張の区分として読みます (区分の名前を変えてください)` });
    }
  }
  const both = catalogHasEntries(catalogDoc);
  const rest = catalogDoc ?? {};
  let differ = 0;
  const catalog = fileCats.size === 0 && !catalogDoc ? null : assemble(rest, fileCats, (category, key, file) => {
    differ++;
    issues.push({ severity: "warning", code: "both-forms-differ", file, category, key, message: `規約「${category}.${key}」の値が、${catalogRel} と ${file} で違います。${file} (新しい形) の値を使います` });
  });
  if (both) {
    const onlyOld = catalogEntries(catalogDoc).filter((e) => !fileOf[e.category]?.[e.key]).length;
    issues.unshift({
      severity: "warning", code: "both-forms", file: CONVENTIONS_DIR,
      message: `規約が、前の形 (${catalogRel} の区分) と新しい形 (${CONVENTIONS_DIR}/<区分>/<キー>.json) の両方にあります (前の形にだけある規約 ${onlyOld} 件・値の違う規約 ${differ} 件)。読むときは両方を合わせ、同じ規約は新しい形を使います。片付くまで規約の保存はできません。designer__migrate_storage (only: ["conventions"]、to は残したい形、apply: true) をもう一度流してください`,
    });
  }
  return { mode: both ? "both" : "split", catalog, orderOf, fileOf, fileValueOf, hasFiles: src.files.length > 0, rest: catalogDoc ? (both ? conventionsRestOf(catalogDoc) : catalogDoc) : null, issues };
}

/** 保存の形の指摘を、点検 (要確認) の指摘の形にする。区分は「規約の保存」 */
export function conventionsStorageDocIssues(issues: readonly ConventionsStorageIssue[]): Array<{ severity: "error" | "warning" | "info"; section: string; message: string; detail: string; location: { path: string; ids?: Record<string, string> } }> {
  return issues.map((i) => ({
    severity: i.severity, section: "規約の保存", message: i.message,
    detail: `[${i.code}] ${i.message}`,
    location: { path: i.file, ...(i.category ? { ids: { category: i.category, ...(i.key ? { key: i.key } : {}) } } : {}) },
  }));
}

// ── 書き込み (3 方向) ─────────────────────────────────────────────────────

/**
 * 保存するときに書く全体を決める (3 方向)。current = いまの全体、base = 保存する側が読んだときの全体、next = 保存する側が書きたい全体。
 * 書くのは「読んだときの値から変えた所」だけ: 区分の外の欄・規約 1 件ずつ・区分の中の並び。読んだときのままの所は、いまの値を残す
 * (読んだあとに、ほかの人・AI・git の取り込みが直した規約を、古い全体の保存が戻さない)。
 * base が無い (null / undefined) ときは、next をそのまま書く (全体の置き換え。読んだときの値が分からない道は、今までどおり)
 */
export function mergeConventionsChange(current: unknown, base: unknown, next: unknown): Doc {
  if (!isRecord(next)) throw new Error("規約の全体は JSON のオブジェクトで渡してください");
  // 読んだときの全体が分からない・いまの全体が無い (規約がまだ無いワークスペースの 1 件目など) ときは、渡した全体で置き換える
  // (無い全体を土台にすると、読んだときのままの必須の欄 version などが落ちる)
  if (!isRecord(base) || !isRecord(current)) return structuredClone(next);
  const cur = current;
  const out: Doc = {};
  const changed = (k: string): boolean => !sameValue(base[k], next[k]);
  // いちばん外の欄 (区分と拡張の区分の入れ物はあとで)
  const keys = [...Object.keys(cur), ...Object.keys(next).filter((k) => !hasOwn(cur, k))];
  for (const k of keys) {
    if (isBuiltInConventionCategory(k) || k === CONVENTION_EXTENSION_KEY) { out[k] = undefined; continue; } // 場所だけ取る
    const v = changed(k) ? next[k] : cur[k];
    if (v !== undefined) out[k] = structuredClone(v);
  }
  // 区分 (組み込みと拡張)
  const cats = [...new Set([...categoriesOf(cur), ...categoriesOf(base), ...categoriesOf(next)])];
  const ext: Doc = {};
  for (const c of cats) {
    const cb = boxOf(cur, c), bb = boxOf(base, c), nb = boxOf(next, c);
    const box = mergeCategory(cb ?? {}, bb ?? {}, nb ?? {});
    // 区分ごと消した (読んだときはあって、書く全体に無い) → 中身が残っていなければ外す。中身の無い区分は、いま (か、書く全体が新しく) あれば残す
    const keep = Object.keys(box).length > 0 || (cb !== undefined && !(bb !== undefined && nb === undefined)) || (bb === undefined && nb !== undefined);
    if (!keep) continue;
    if (isBuiltInConventionCategory(c)) out[c] = box; else ext[c] = box;
  }
  const extAny = Object.keys(ext).length > 0 || (isRecord(cur[CONVENTION_EXTENSION_KEY]) && !(isRecord(base[CONVENTION_EXTENSION_KEY]) && next[CONVENTION_EXTENSION_KEY] === undefined))
    || (!isRecord(base[CONVENTION_EXTENSION_KEY]) && isRecord(next[CONVENTION_EXTENSION_KEY]));
  if (extAny) {
    // 拡張の区分の並び: いまの並び → 新しい区分
    const curExt = isRecord(cur[CONVENTION_EXTENSION_KEY]) ? Object.keys(cur[CONVENTION_EXTENSION_KEY] as Doc) : [];
    const ordered: Doc = {};
    for (const c of [...curExt, ...Object.keys(ext)]) if (hasOwn(ext, c) && !hasOwn(ordered, c)) ordered[c] = ext[c];
    out[CONVENTION_EXTENSION_KEY] = ordered;
  }
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}

/** 1 つの区分の 3 方向 (値と並び) */
function mergeCategory(cur: Doc, base: Doc, next: Doc): Doc {
  const curKeys = Object.keys(cur), baseKeys = Object.keys(base), nextKeys = Object.keys(next);
  const removed = new Set(baseKeys.filter((k) => !hasOwn(next, k)));
  const value = (k: string): unknown => {
    if (removed.has(k)) return undefined;
    if (hasOwn(next, k) && !(hasOwn(base, k) && sameValue(base[k], next[k]))) return next[k]; // 足した・直した
    return hasOwn(cur, k) ? cur[k] : undefined; // 読んだときのまま: いまの値 (ほかで消されていれば無い)
  };
  void baseKeys;
  // 並び: いまの並び (保存の並びでは並べ替えない。前の形の書き込みも、区分の中のキーの並びは、いまのファイルの並びに合わせる)。
  // 足したキーは、書く全体での直前のキーの後ろ
  const seq = withInserted(curKeys, nextKeys);
  const out: Doc = {};
  for (const k of seq) { const v = value(k); if (v !== undefined) out[k] = structuredClone(v); }
  return out;
}

/** 並び base に、order にだけあるキーを、order での直前のキーの後ろに差し込む (直前のキーが無ければ先頭) */
function withInserted(base: readonly string[], order: readonly string[]): string[] {
  const seq = [...base];
  for (let i = 0; i < order.length; i++) {
    const k = order[i];
    if (seq.includes(k)) continue;
    let at = -1;
    for (let j = i - 1; j >= 0; j--) { const p = seq.indexOf(order[j]); if (p >= 0) { at = p; break; } }
    seq.splice(at + 1, 0, k);
  }
  return seq;
}

/** 新しい形へ書くときの、ファイルの直し */
export interface ConventionsFilePlan {
  /** 書くファイル (区分・キー・値・order) */
  writes: Array<{ category: string; key: string; value: unknown; order: number }>;
  /** 消すファイル (区分・キー) */
  removes: Array<{ category: string; key: string }>;
  /** catalog.json に書く中身 (変えないときは null) */
  rest: Doc | null;
  /** 書けない理由 (あれば何も書かない) */
  problems: string[];
}

/**
 * 新しい形のワークスペースで、全体 (want。mergeConventionsChange の返り) を書くための、ファイルの直しを決める。
 * - 規約 1 件ごと: いまのファイルと値か order が違うものだけ書く。全体に無いファイルは消す
 * - 並び: 区分の中の並びを保つ order を、いまの order をできるだけ残して振る (独自部品・設計の一覧と同じ決め方)。
 *   いまファイルが 1 つも無い区分は、全部の規約のいちばん大きい order の後ろから振る (区分の並びが最後になる)
 * - catalog.json: 区分の外の欄だけ。いまの中身と違うときだけ書く。規約全体の更新日時 (updatedAt) は書き換えない
 *   (新しい形はファイルの更新日時を持たない: 2 人が別々の規約を足しても catalog.json がぶつからない)
 */
export function planConventionsFiles(merged: MergedConventions, want: Doc): ConventionsFilePlan {
  const problems: string[] = [];
  const writes: ConventionsFilePlan["writes"] = [];
  const removes: ConventionsFilePlan["removes"] = [];
  const ext = want[CONVENTION_EXTENSION_KEY];
  if (isRecord(ext)) {
    for (const c of Object.keys(ext)) {
      if (isBuiltInConventionCategory(c)) problems.push(`拡張の区分「${c}」は、組み込みの区分と同じ名前です。1 件 1 ファイルの形では、同じフォルダになるので書けません (拡張の区分の名前を変えてください)`);
    }
  }
  const allOrders = Object.values(merged.orderOf).flatMap((m) => Object.values(m));
  let tail = nextLayoutComponentOrder(allOrders);
  const wantEntries = new Map<string, Map<string, unknown>>();
  for (const e of catalogEntries(want)) {
    const m = wantEntries.get(e.category) ?? new Map<string, unknown>();
    m.set(e.key, e.value);
    wantEntries.set(e.category, m);
  }
  for (const [c, entries] of wantEntries) {
    const cp = conventionNameProblem(c);
    if (cp) { problems.push(`区分「${c}」: ${cp}`); continue; }
    // 並び: いまのファイルの並び (order の順) を土台にし、新しいキーを全体での直前のキーの後ろに (保存の並びでは並べ替えない)
    const curSeq = Object.keys(merged.fileOf[c] ?? {}).filter((k) => entries.has(k));
    const keys = withInserted(curSeq, [...entries.keys()]);
    for (const k of keys) { const kp = conventionNameProblem(k); if (kp) problems.push(`規約「${c}.${k}」: ${kp}`); }
    for (const [a, b] of caseCollisions(keys.map(encodeConventionName))) problems.push(`区分「${c}」のキーのファイル名「${a}」と「${b}」は、大文字と小文字だけが違います (Windows・Mac では同じファイルになる)`);
    const curOrders = merged.orderOf[c] ?? {};
    let orders = assignLayoutComponentOrders(keys, curOrders);
    if (!keys.some((k) => curOrders[k] !== undefined)) {
      const base = tail;
      orders = Object.fromEntries(keys.map((k) => [k, orders[k] + base]));
      tail = nextLayoutComponentOrder(Object.values(orders).concat(tail));
    }
    for (const k of keys) {
      const had = merged.fileValueOf[c] && hasOwn(merged.fileValueOf[c], k);
      if (had && sameValue(merged.fileValueOf[c][k], entries.get(k)) && curOrders[k] === orders[k]) continue;
      writes.push({ category: c, key: k, value: entries.get(k), order: orders[k] });
    }
  }
  for (const c of [...new Set([...categoriesOf(want), ...Object.keys(merged.fileOf)])].filter((x) => x !== CONVENTION_EXTENSION_KEY)) {
    for (const k of Object.keys(merged.fileOf[c] ?? {})) if (!wantEntries.get(c)?.has(k)) removes.push({ category: c, key: k });
  }
  // 区分の並び (区分の中でいちばん小さい order の順) が、いまの区分の並びのままか。区分の中の振り直し・先頭への差し込みで、
  // 区分のいちばん小さい order が前の区分のもの以下になったときは、全部の規約を全体の並びの順に 0 から 10 おきに振り直す (区分の並びを保つ)。
  // 区分の末尾に足して、次の区分の order と重なるのはかまわない (区分の並びは、いちばん小さい order だけで決まる)
  const finalOrder = (c: string, k: string): number | undefined => writes.find((w) => w.category === c && w.key === k)?.order ?? merged.orderOf[c]?.[k];
  // 区分の並びは、いまの並び (保存の並びでは並べ替えない) のあとに、新しい区分 (いちばん大きい order の後ろから振ったもの)
  const curCats = categoriesOf(isRecord(merged.catalog) ? merged.catalog : {}).filter((c) => wantEntries.has(c) && Object.keys(merged.orderOf[c] ?? {}).length > 0);
  const catSeq = [...curCats, ...[...wantEntries.keys()].filter((c) => !curCats.includes(c))];
  const ranges = catSeq.map((c) => {
    const os = [...wantEntries.get(c)!.keys()].map((k) => finalOrder(c, k)).filter((o): o is number => o !== undefined);
    return { c, min: Math.min(...os), max: Math.max(...os) };
  });
  const crossed = ranges.some((r, i) => i > 0 && !(ranges[i - 1].min < r.min));
  if (crossed && !problems.length) {
    writes.length = 0;
    let o = 0;
    for (const c of catSeq) {
      const entries = wantEntries.get(c)!;
      const curSeq = Object.keys(merged.fileOf[c] ?? {}).filter((k) => entries.has(k));
      for (const k of withInserted(curSeq, [...entries.keys()])) {
        const order = (o++) * LAYOUT_ORDER_STEP;
        const had = merged.fileValueOf[c] && hasOwn(merged.fileValueOf[c], k);
        if (had && sameValue(merged.fileValueOf[c][k], entries.get(k)) && merged.orderOf[c]?.[k] === order) continue;
        writes.push({ category: c, key: k, value: entries.get(k), order });
      }
    }
  }
  for (const [a, b] of caseCollisions(wantEntries.keys())) problems.push(`区分の名前「${a}」と「${b}」は、大文字と小文字だけが違います (Windows・Mac では同じフォルダになる)`);
  // catalog.json (区分の外の欄。中身の無い区分は、いま catalog.json にあるものだけ残す)
  const curRest = merged.rest ?? {};
  const wantRest = conventionsRestOf(want);
  for (const c of CONVENTION_CATEGORIES) if (hasOwn(wantRest, c) && !hasOwn(curRest, c)) delete wantRest[c];
  if (isRecord(wantRest[CONVENTION_EXTENSION_KEY])) {
    const curExt = isRecord(curRest[CONVENTION_EXTENSION_KEY]) ? curRest[CONVENTION_EXTENSION_KEY] as Doc : null;
    if (!curExt) delete wantRest[CONVENTION_EXTENSION_KEY];
    else wantRest[CONVENTION_EXTENSION_KEY] = Object.fromEntries(Object.entries(wantRest[CONVENTION_EXTENSION_KEY] as Doc).filter(([c]) => hasOwn(curExt, c)));
  }
  if (hasOwn(curRest, "updatedAt")) wantRest.updatedAt = curRest.updatedAt; else delete wantRest.updatedAt;
  const rest = merged.rest !== null && sameValue(wantRest, curRest) ? null : wantRest;
  return { writes, removes, rest: merged.rest === null && Object.keys(wantRest).length === 0 ? null : rest, problems };
}
