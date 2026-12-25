/**
 * designFileFormat.ts — 設計のファイルの書き方をそろえる (#1803)。
 *
 * 設計を git で管理すると、中身が同じなのに、書いた道 (画面・MCP・取り込み・改名・復元) によって欄の並びが違う・時刻だけが違う、
 * という差分が出ていた。書き込みの共通の所 (storageCore の writeJSON と、改名・参照の付け替えのように文字列で書く道) が、
 * ここの関数でファイルの文字列を作り、前の中身と比べる。
 *
 * - 書き方: 字下げは空白 2 つ、改行は LF、最後に改行を 1 つ (`formatDesignJson`)。
 * - 欄の並び: スキーマ (schemas/v3) の properties の並び。`$schema` は先頭。継承 ($ref / allOf) の欄が先、そのスキーマ自身の欄があと
 *   (同梱のサンプルの並び)。スキーマに無い欄 (拡張・名前が自由な表) は、もとの並びのまま、知っている欄のあとに置く。
 *   配列の並びは変えない (順番に意味がある)。
 * - 時刻: いちばん外の `updatedAt` と `meta.updatedAt` (設計の更新日時) は、それ以外が前と同じなら、前の値に戻す
 *   (`sameIgnoringTimestamps`)。中身が変わったときだけ、更新日時が進む。
 *
 * スキーマが分からないファイル (旧形式・設定) は、並びを変えない (書き方だけそろえる)。
 * 仕様: docs/spec/design-file-format.md
 */
import fsSync from "node:fs";
import path from "node:path";

const SCHEMAS_V3_DIR = path.resolve(import.meta.dirname, "../../schemas/v3");

// ── 書き方 ────────────────────────────────────────────────────────────────

/** 設計のファイルの文字列 (字下げ 2・LF・最後に改行)。欄の並びは orderBySchema で先にそろえておく */
export function stringifyDesignJson(data: unknown): string {
  return `${JSON.stringify(data, null, 2)}\n`;
}

/**
 * ファイルの場所と中身から、欄の並びをスキーマにそろえて、ファイルの文字列にする。
 * prev は、いまのファイルの中身 (あれば)。スキーマが名前を決めていない欄の並びを、前の並びに合わせる
 */
export function formatDesignJson(filePath: string, data: unknown, prev?: unknown): string {
  return stringifyDesignJson(orderForFile(filePath, data, prev));
}

// ── 時刻だけの違い ────────────────────────────────────────────────────────

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 設計の更新日時の欄 (いちばん外と meta の中) を除いた写し (比べる用) */
function withoutTimestamps(v: unknown): unknown {
  if (!isRecord(v)) return v;
  const { updatedAt: _u, ...rest } = v;
  void _u;
  if (isRecord(rest.meta)) {
    const { updatedAt: _m, ...meta } = rest.meta;
    void _m;
    rest.meta = meta;
  }
  return rest;
}

/** 欄の並びを問わずに、値が同じか (JSON として) */
export function sameJsonValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  // JSON に書くと形が変わる値 (Date などの toJSON・配列の中の undefined は null) は、書いた形で比べる
  if (a !== null && typeof a === "object" && typeof (a as { toJSON?: unknown }).toJSON === "function") return sameJsonValue(JSON.parse(JSON.stringify(a)), b);
  if (a === undefined && b === null) return true;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameJsonValue(a[i], b[i])) return false;
    return true;
  }
  if (isRecord(a)) {
    if (!isRecord(b)) return false;
    const ka = Object.keys(a).filter((k) => a[k] !== undefined);
    const kb = Object.keys(b).filter((k) => b[k] !== undefined);
    if (ka.length !== kb.length) return false;
    for (const k of ka) if (!Object.prototype.hasOwnProperty.call(b, k) || !sameJsonValue(a[k], b[k])) return false;
    return true;
  }
  // 数の -0 / NaN などは JSON の文字列で比べる (書けば同じになるもの)
  return typeof a === "number" && typeof b === "number" ? JSON.stringify(a) === JSON.stringify(b) : false;
}

/** 意味の同じ中身か (2 つの JSON の文字列。欄の並び・字下げ・改行の違いは同じとみなす)。大きいファイルは文字列の一致だけで見る (読み直しの時間をかけない) */
export const SAME_TEXT_PARSE_MAX = 512 * 1024;
export function sameDesignText(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length > SAME_TEXT_PARSE_MAX || b.length > SAME_TEXT_PARSE_MAX) return false;
  try { return sameJsonValue(JSON.parse(a), JSON.parse(b)); } catch { return false; }
}

/** 設計の更新日時のほかは、前の中身と同じか */
export function sameIgnoringTimestamps(next: unknown, prev: unknown): boolean {
  return sameJsonValue(withoutTimestamps(next ?? null), withoutTimestamps(prev));
}

/**
 * 前の中身の更新日時を、渡された中身 (呼び出し側の物) に写す。中身が変わらず書かなかったときに使い、
 * 呼び出し側が返す値・覚える値 (業務フローの「開いたときの更新日時」など) を、ファイルと食い違わせない
 */
export function adoptTimestamps(target: unknown, prev: unknown): void {
  if (!isRecord(target) || !isRecord(prev)) return;
  if (typeof prev.updatedAt === "string") target.updatedAt = prev.updatedAt;
  else if ("updatedAt" in target && !("updatedAt" in prev)) delete target.updatedAt;
  if (isRecord(target.meta) && isRecord(prev.meta)) {
    if (typeof prev.meta.updatedAt === "string") target.meta.updatedAt = prev.meta.updatedAt;
    else if ("updatedAt" in target.meta && !("updatedAt" in prev.meta)) delete target.meta.updatedAt;
  }
}

/**
 * ワークスペースのファイル (harmony.json) の `meta.updatedAt` は、「ワークスペースそのものを最後に直した時刻」(#1827)。
 * ワークスペースそのもの = 設計の一覧 (`entities`) の外の欄 (名前・説明・設定・技術スタック・拡張の適用など)。
 * 一覧だけが変わった書き込み (設計を足す・直す・消す・並べ替える・遷移を足す) では、前の値に戻す。
 * 設計の直しのたびにこの 1 行が進むと、別々の設計を直した 2 つの枝が、harmony.json のこの行でぶつかるため。
 * 前のファイルが無い・前の値が無いときは、渡された値のまま。戻したときは true を返す
 */
export function keepWorkspaceUpdatedAt(next: unknown, prev: unknown): { value: unknown; kept: boolean } {
  if (!isRecord(next) || !isRecord(prev) || !isRecord(next.meta) || !isRecord(prev.meta)) return { value: next, kept: false };
  const prevAt = prev.meta.updatedAt;
  if (typeof prevAt !== "string" || next.meta.updatedAt === prevAt) return { value: next, kept: false };
  const outside = (v: Record<string, unknown>) => { const { entities: _e, ...rest } = v; void _e; return withoutTimestamps(rest); };
  if (!sameJsonValue(outside(next), outside(prev))) return { value: next, kept: false };
  return { value: { ...next, meta: { ...next.meta, updatedAt: prevAt } }, kept: true };
}

/**
 * 画面フローの配置のファイル (screen-flow-positions.json) のいちばん外の `updatedAt` は、ファイルを作った時刻のまま進めない (#1827)。
 * 箱を動かすたびにこの 1 行が進むと、別々の箱を動かした 2 つの枝が、この行だけでぶつかるため。
 * この値を読む所は無い (画面フローの外の書き換えの検出は、ファイルの更新時刻で見る)。スキーマの必須の欄なので、欄は残す
 */
export function keepFileCreatedUpdatedAt(next: unknown, prev: unknown): unknown {
  if (!isRecord(next) || !isRecord(prev) || typeof prev.updatedAt !== "string" || next.updatedAt === prev.updatedAt) return next;
  return { ...next, updatedAt: prev.updatedAt };
}

/**
 * `$schema` (エディタがスキーマを見つけるための道。読む側は使わない) は、置き場所や Harmony の入れ場所で相対の道が変わる。
 * 前のファイルが同じ名前のスキーマを指していれば、前の書き方のまま残す (PC ごとの道の違いで差分を出さない)
 */
export function keepSchemaRef(next: unknown, prev: unknown): unknown {
  if (!isRecord(next) || !isRecord(prev) || typeof next.$schema !== "string" || typeof prev.$schema !== "string") return next;
  if (next.$schema === prev.$schema) return next;
  const name = (v: string) => path.basename(v.split("#")[0].replace(/\\/g, "/"));
  return name(next.$schema) === name(prev.$schema) ? { ...next, $schema: prev.$schema } : next;
}

/**
 * 設計のファイルに書く `$schema` の値 (#1803)。置き場所の深さ・Harmony を入れた場所 (作業フォルダ・配布の image の /app/schemas) で変わらない値にする。
 * 以前は、サーバの schemas/ への相対の道を計算していたので、作業フォルダや /app/schemas では道が深くなり、中身でない差分が出ていた。
 * 1. 渡された中身が、同じ名前のスキーマをすでに指していれば、その値のまま (版から戻した設計は、版の書き方のまま)
 * 2. 書く先のファイル (fileAbs) があれば、そのワークスペースの書き方に合わせる:
 *    同じフォルダのほかの設計の `$schema` → 無ければ、ワークスペースの harmony.json の `$schema` に、深さの分の `../` を足したもの
 *    (どちらも、ワークスペースの中の書き方から決まるので、Harmony を入れた場所には左右されない)
 * 3. どれも無ければ、スキーマの `$id` (どこからでも同じ URL。ネットにつながらない所では、エディタがスキーマを引けないだけで、Harmony の読み書きには使わない)
 * schemaFile は schemas/v3 の中のファイル名 (例: screen.v3.schema.json)
 */
export function stableSchemaRef(schemaFile: string, incoming?: unknown, fileAbs?: string): string {
  if (typeof incoming === "string" && path.basename(incoming.split("#")[0].replace(/\\/g, "/")) === path.basename(schemaFile)) return incoming;
  if (fileAbs) {
    const like = schemaRefLikeWorkspace(fileAbs, schemaFile);
    if (like) return like;
  }
  const doc = loadSchemaDoc(path.join(SCHEMAS_V3_DIR, schemaFile));
  if (isRecord(doc) && typeof doc.$id === "string") return doc.$id;
  return `https://raw.githubusercontent.com/csilost2001/harmony/main/schemas/v3/${schemaFile}`;
}

const SCHEMAS_SEGMENT = "schemas/v3/";
/** `$schema` の値の「schemas/v3/ まで」の前置き (相対の道か URL。読めない形なら null) */
function schemaPrefixOf(v: unknown): string | null {
  if (typeof v !== "string") return null;
  const s = v.split("#")[0].replace(/\\/g, "/");
  const i = s.lastIndexOf(SCHEMAS_SEGMENT);
  if (i < 0 || !/\.schema\.json$/.test(s)) return null;
  const prefix = s.slice(0, i);
  // 絶対の道 (/app/schemas など、入れた場所の道) はまねしない
  if (prefix.startsWith("/") || /^[A-Za-z]:/.test(prefix)) return null;
  return prefix;
}

function readJsonSync(file: string): unknown {
  try { return JSON.parse(fsSync.readFileSync(file, "utf-8")); } catch { return null; }
}

function schemaRefLikeWorkspace(fileAbs: string, schemaFile: string): string | null {
  const dir = path.dirname(fileAbs);
  const self = path.basename(fileAbs);
  // 同じフォルダのほかの設計 (同じ深さ)
  let names: string[] = [];
  try { names = fsSync.readdirSync(dir).filter((n) => n.endsWith(".json") && n !== self && !n.startsWith(".")).sort().slice(0, 20); } catch { names = []; }
  for (const n of names) {
    const d = readJsonSync(path.join(dir, n));
    const prefix = isRecord(d) ? schemaPrefixOf(d.$schema) : null;
    if (prefix !== null) return `${prefix}${SCHEMAS_SEGMENT}${schemaFile}`;
  }
  // ワークスペースの harmony.json (上へたどる。深さの分の ../ を足す)
  let cur = dir;
  for (let up = 0; up <= 6; up++) {
    const h = path.join(cur, "harmony.json");
    if (fsSync.existsSync(h)) {
      const d = readJsonSync(h);
      const prefix = isRecord(d) ? schemaPrefixOf(d.$schema) : null;
      if (prefix === null) return null;
      return prefix.includes("://") ? `${prefix}${SCHEMAS_SEGMENT}${schemaFile}` : `${"../".repeat(up)}${prefix}${SCHEMAS_SEGMENT}${schemaFile}`;
    }
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return null;
}

// ── 欄の並び (スキーマから) ─────────────────────────────────────────────────

interface SchemaRef { file: string; node: unknown }
interface ObjectInfo {
  /** 欄の名前 → その欄のスキーマ (並びはスキーマの順) */
  props: Map<string, SchemaRef[]>;
  /** 名前が自由な欄 (additionalProperties / patternProperties) の値のスキーマ */
  extra: SchemaRef[];
  /** 配列の要素のスキーマ */
  items: SchemaRef[];
}

const docCache = new Map<string, unknown>();
function loadSchemaDoc(file: string): unknown {
  if (docCache.has(file)) return docCache.get(file);
  let doc: unknown = null;
  try { doc = JSON.parse(fsSync.readFileSync(file, "utf-8")); } catch { doc = null; }
  docCache.set(file, doc);
  return doc;
}

function resolveRef(ref: string, fromFile: string): SchemaRef | null {
  const hash = ref.indexOf("#");
  let filePart = hash >= 0 ? ref.slice(0, hash) : ref;
  const frag = hash >= 0 ? ref.slice(hash + 1) : "";
  // 絶対 URL ($id) で書いた参照は、schemas/ の下のファイルに読み替える
  const m = /\/schemas\/v3\/(.+)$/.exec(filePart);
  if (m) filePart = path.join(SCHEMAS_V3_DIR, m[1]);
  const file = filePart ? path.resolve(path.dirname(fromFile), filePart) : fromFile;
  let node = loadSchemaDoc(file);
  for (const seg of frag.split("/").filter(Boolean)) {
    const key = decodeURIComponent(seg).replace(/~1/g, "/").replace(/~0/g, "~");
    node = isRecord(node) ? node[key] : undefined;
  }
  return node === undefined || node === null ? null : { file, node };
}

const infoCache = new WeakMap<object, ObjectInfo>();

/** 1 つのスキーマの、欄の並び・名前が自由な欄・配列の要素 ($ref と allOf / anyOf / oneOf / if-then-else をたどって合わせる) */
function infoOf(ref: SchemaRef): ObjectInfo {
  if (isRecord(ref.node)) {
    const hit = infoCache.get(ref.node);
    if (hit) return hit;
  }
  const info: ObjectInfo = { props: new Map(), extra: [], items: [] };
  const seen = new Set<unknown>();
  const visit = (r: SchemaRef): void => {
    const n = r.node;
    if (!isRecord(n) || seen.has(n)) return;
    seen.add(n);
    // 継承の欄が先 (EntityMeta の id・uuid・name… のあとに、その種類の欄)
    if (typeof n.$ref === "string") { const t = resolveRef(n.$ref, r.file); if (t) visit(t); }
    if (Array.isArray(n.allOf)) for (const s of n.allOf) visit({ file: r.file, node: s });
    if (isRecord(n.properties)) {
      for (const [name, sub] of Object.entries(n.properties)) {
        const list = info.props.get(name) ?? [];
        list.push({ file: r.file, node: sub });
        info.props.set(name, list);
      }
    }
    for (const k of ["anyOf", "oneOf"] as const) if (Array.isArray(n[k])) for (const s of n[k] as unknown[]) visit({ file: r.file, node: s });
    for (const k of ["if", "then", "else"] as const) if (isRecord(n[k])) visit({ file: r.file, node: n[k] });
    if (isRecord(n.additionalProperties)) info.extra.push({ file: r.file, node: n.additionalProperties });
    if (isRecord(n.patternProperties)) for (const s of Object.values(n.patternProperties)) info.extra.push({ file: r.file, node: s });
    if (isRecord(n.items)) info.items.push({ file: r.file, node: n.items });
    if (Array.isArray(n.prefixItems)) for (const s of n.prefixItems) info.items.push({ file: r.file, node: s });
  };
  visit(ref);
  if (isRecord(ref.node)) infoCache.set(ref.node, info);
  return info;
}

function mergeInfo(refs: SchemaRef[]): ObjectInfo {
  if (refs.length === 1) return infoOf(refs[0]);
  const out: ObjectInfo = { props: new Map(), extra: [], items: [] };
  for (const r of refs) {
    const i = infoOf(r);
    for (const [k, v] of i.props) out.props.set(k, [...(out.props.get(k) ?? []), ...v]);
    out.extra.push(...i.extra);
    out.items.push(...i.items);
  }
  return out;
}

function setOwn(obj: Record<string, unknown>, key: string, value: unknown): void {
  // JSON.parse は "__proto__" も自分の欄として作る。代入だと prototype が変わるので、その名前だけ欄として定義する (ほかは速い代入)
  if (key === "__proto__") Object.defineProperty(obj, key, { value, enumerable: true, writable: true, configurable: true });
  else obj[key] = value;
}

/** 欄の名前 → スキーマの並びの位置 (ObjectInfo ごとに 1 回だけ作る) */
const rankCache = new WeakMap<ObjectInfo, Map<string, number>>();
function rankOf(info: ObjectInfo): Map<string, number> {
  let r = rankCache.get(info);
  if (!r) { r = new Map([...info.props.keys()].map((k, i) => [k, i])); rankCache.set(info, r); }
  return r;
}

/** 前の配列の、id → 要素 (配列ごとに 1 回だけ作る。要素の数の 2 乗で探さない) */
const prevIndexCache = new WeakMap<unknown[], Map<string, unknown>>();
function prevItemOf(item: unknown, index: number, prev: unknown): unknown {
  if (!Array.isArray(prev)) return undefined;
  if (isRecord(item) && typeof item.id === "string") {
    let byId = prevIndexCache.get(prev);
    if (!byId) {
      byId = new Map();
      for (const p of prev) if (isRecord(p) && typeof p.id === "string" && !byId.has(p.id)) byId.set(p.id, p);
      prevIndexCache.set(prev, byId);
    }
    return byId.get(item.id);
  }
  return prev[index];
}

const EMPTY_INFO: ObjectInfo = { props: new Map(), extra: [], items: [] };

/**
 * 値の欄を、スキーマの並びにそろえた写し。スキーマが名前を決めていない欄 (名前が自由な表・スキーマに無い欄) は、
 * 前の中身 (prev) にあった欄を前の並びで、新しい欄をそのあとに渡された並びで置く (書いた道の組み立ての順で並びが変わらない)
 */
export function orderBySchema(value: unknown, refs: SchemaRef[], prev?: unknown): unknown {
  if (Array.isArray(value)) {
    const items = refs.length ? mergeInfo(refs).items : [];
    if (!items.length && prev === undefined) return value;
    return value.map((v, i) => orderBySchema(v, items, prevItemOf(v, i, prev)));
  }
  if (!isRecord(value)) return value;
  if (refs.length === 0 && !isRecord(prev)) return value;
  const info = refs.length ? mergeInfo(refs) : EMPTY_INFO;
  const rank = rankOf(info);
  const before = isRecord(prev) ? prev : undefined;
  const own = Object.prototype.hasOwnProperty;
  const keys = Object.keys(value);
  // スキーマが決めた欄 (スキーマの並び) → 前の中身にあった、ほかの欄 (前の並び) → 新しい、ほかの欄 (渡された並び)
  const known = keys.filter((k) => k !== "$schema" && rank.has(k)).sort((a, b) => rank.get(a)! - rank.get(b)!);
  const freeSet = new Set(keys.filter((k) => k !== "$schema" && !rank.has(k)));
  const free: string[] = [];
  if (before && freeSet.size) for (const k of Object.keys(before)) if (freeSet.has(k)) { free.push(k); freeSet.delete(k); }
  for (const k of keys) if (freeSet.has(k)) free.push(k);
  const out: Record<string, unknown> = {};
  if (own.call(value, "$schema")) setOwn(out, "$schema", value.$schema);
  for (const k of known) setOwn(out, k, orderBySchema(value[k], info.props.get(k)!, before && own.call(before, k) ? before[k] : undefined));
  for (const k of free) setOwn(out, k, orderBySchema(value[k], info.extra, before && own.call(before, k) ? before[k] : undefined));
  return out;
}

/** ファイルの置き場所 (フォルダの名前) → スキーマのファイル。`$schema` が無いファイルに使う */
const DIR_SCHEMAS: Record<string, string> = {
  "screens": "screen.v3.schema.json",
  "tables": "table.v3.schema.json",
  "process-flows": "process-flow.v3.schema.json",
  "actions": "process-flow.v3.schema.json",
  "sequences": "sequence.v3.schema.json",
  "views": "view.v3.schema.json",
  "view-definitions": "view-definition.v3.schema.json",
  "page-layouts": "page-layout.v3.schema.json",
  "business-flows": "business-flow.v3.schema.json",
  "reports": "report.v3.schema.json",
  "layout-components": "layout-component.v3.schema.json", // 独自部品の 1 件 1 ファイルの形 (#1801)
};
/** ファイルの名前 (データフォルダの直下など) → スキーマのファイル */
const FILE_SCHEMAS: Record<string, string> = {
  "harmony.json": "harmony.v3.schema.json",
  "layout-components.json": "layout-components.v3.schema.json",
  "er-layout.json": "er-layout.v3.schema.json",
  "screen-flow-positions.json": "screen-flow-positions.v3.schema.json",
};

function existing(file: string): string | null {
  try { return fsSync.statSync(file).isFile() ? file : null; } catch { return null; }
}

/**
 * このファイルの中身に当てるスキーマのファイル (無ければ null)。
 * 中身の `$schema` の名前が schemas/v3 にあればそれ、無ければ置き場所から決める
 */
export function schemaFileFor(filePath: string, data: unknown): string | null {
  const base = path.basename(filePath);
  if (!base.endsWith(".json") || base.endsWith(".design.json")) return null;
  if (isRecord(data) && typeof data.$schema === "string") {
    const name = path.basename(data.$schema.split("#")[0]);
    if (/\.schema\.json$/.test(name)) {
      const hit = existing(path.join(SCHEMAS_V3_DIR, name)) ?? existing(path.join(SCHEMAS_V3_DIR, "generic-definitions", name));
      if (hit) return hit;
    }
  }
  if (FILE_SCHEMAS[base]) return path.join(SCHEMAS_V3_DIR, FILE_SCHEMAS[base]);
  const dir = path.basename(path.dirname(filePath));
  const parent = path.basename(path.dirname(path.dirname(filePath)));
  if (parent === "generic-definitions") return existing(path.join(SCHEMAS_V3_DIR, "generic-definitions", `${dir}.v3.schema.json`));
  if (dir === "conventions" && base === "catalog.json") return path.join(SCHEMAS_V3_DIR, "conventions.v3.schema.json");
  // 規約 1 件のファイル (conventions/<区分>/<キー>.json。#1830)
  if (parent === "conventions") return path.join(SCHEMAS_V3_DIR, "convention-entry.v3.schema.json");
  if (dir === "catalogs" && base === "external.json") return path.join(SCHEMAS_V3_DIR, "external-catalogs.v3.schema.json");
  // 画面の遷移・画面フローの配置・ER 図の配置の 1 件のファイル (#1831)
  if (dir === "screen-transitions") return path.join(SCHEMAS_V3_DIR, "screen-transition-entry.v3.schema.json");
  if (parent === "screen-flow-positions" && (dir === "positions" || dir === "transitions")) return path.join(SCHEMAS_V3_DIR, "screen-flow-position-entry.v3.schema.json");
  if (parent === "er-layout" && (dir === "positions" || dir === "logical-relations")) return path.join(SCHEMAS_V3_DIR, "er-layout-entry.v3.schema.json");
  // 拡張の 1 件のファイル (extension-entries/<種類>/<名前>.json。#1832)。運用の記録・点検の設定の 1 件のファイルはスキーマに載せない (shared で検証する)
  if (parent === "extension-entries") return path.join(SCHEMAS_V3_DIR, "extension-entry.v3.schema.json");
  if (DIR_SCHEMAS[dir]) return path.join(SCHEMAS_V3_DIR, DIR_SCHEMAS[dir]);
  return null;
}

/** ファイルの中身の欄を、そのファイルのスキーマの並びにそろえる (スキーマが分からなければ、前の中身の並び。それも無ければ、そのまま) */
export function orderForFile(filePath: string, data: unknown, prev?: unknown): unknown {
  const file = schemaFileFor(filePath, data);
  const doc = file ? loadSchemaDoc(file) : null;
  // 汎用定義は、種類ごとのスキーマが共通の形 (generic-definition.v3) を $ref で継承する (infoOf がたどる)
  const refs: SchemaRef[] = file && isRecord(doc) ? [{ file, node: doc }] : [];
  return orderBySchema(data, refs, prev);
}

/**
 * スキーマが名前を決めていない欄 (名前が自由な表・スキーマに無い欄) の並びを、場所 (JSON Pointer) ごとに返す (試験・確かめ用)。
 * 書き方をそろえても、この並びと配列の並びは変わらない (画面が表として出す並びは、これらで決まる)
 */
export function freeKeyOrders(filePath: string, data: unknown): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const file = schemaFileFor(filePath, data);
  const doc = file ? loadSchemaDoc(file) : null;
  const walk = (v: unknown, refs: SchemaRef[], ptr: string): void => {
    if (Array.isArray(v)) {
      const items = refs.length ? mergeInfo(refs).items : [];
      v.forEach((x, i) => walk(x, items, `${ptr}/${i}`));
      return;
    }
    if (!isRecord(v)) return;
    const info = refs.length ? mergeInfo(refs) : null;
    const free = Object.keys(v).filter((k) => k !== "$schema" && !info?.props.has(k));
    if (free.length) out.set(ptr, free);
    for (const k of Object.keys(v)) walk(v[k], info?.props.get(k) ?? info?.extra ?? [], `${ptr}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`);
  };
  walk(data, file && isRecord(doc) ? [{ file, node: doc }] : [], "");
  return out;
}

// ── 読み書きで落ちるものの検査 ─────────────────────────────────────────────

export interface LossyFinding {
  kind: "duplicate-key" | "number-format";
  /** 見つけた場所 (行番号、1 から) */
  line: number;
  detail: string;
}

/**
 * JSON の文字列を読んで書き直すと落ちる・変わるものを探す (#1803)。
 * - 同じオブジェクトの中の重なった欄 (読むと、あとの値だけが残る)
 * - 書き直すと書き方が変わる数 (`1.0` → `1`、`1e3` → `1000`、桁の多い整数の丸め など)
 * 文字列の書き方 (`あ` と `あ` など) は、値が同じなので数えない
 */
export function findLossyJson(text: string): LossyFinding[] {
  const out: LossyFinding[] = [];
  const stack: Array<{ obj: boolean; keys: Set<string>; expectKey: boolean }> = [];
  let line = 1;
  let i = 0;
  const n = text.length;
  const readString = (): string => {
    const start = i;
    i++; // "
    while (i < n && text[i] !== '"') { if (text[i] === "\\") i++; i++; }
    i++;
    try { return JSON.parse(text.slice(start, i)) as string; } catch { return text.slice(start + 1, i - 1); }
  };
  while (i < n) {
    const c = text[i];
    if (c === "\n") { line++; i++; continue; }
    if (c === "{") { stack.push({ obj: true, keys: new Set(), expectKey: true }); i++; continue; }
    if (c === "[") { stack.push({ obj: false, keys: new Set(), expectKey: false }); i++; continue; }
    if (c === "}" || c === "]") { stack.pop(); i++; continue; }
    if (c === ",") { const top = stack[stack.length - 1]; if (top?.obj) top.expectKey = true; i++; continue; }
    if (c === ":") { const top = stack[stack.length - 1]; if (top) top.expectKey = false; i++; continue; }
    if (c === '"') {
      const top = stack[stack.length - 1];
      const s = readString();
      if (top?.obj && top.expectKey) {
        if (top.keys.has(s)) out.push({ kind: "duplicate-key", line, detail: `欄「${s}」が同じオブジェクトに 2 回あります (読むと、あとの値だけが残ります)` });
        top.keys.add(s);
      }
      continue;
    }
    if (c === "-" || (c >= "0" && c <= "9")) {
      const m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i, i + 400));
      const lit = m ? m[0] : c;
      if (JSON.stringify(Number(lit)) !== lit) out.push({ kind: "number-format", line, detail: `数 ${lit} は、書き直すと ${JSON.stringify(Number(lit))} になります` });
      i += lit.length;
      continue;
    }
    i++;
  }
  return out;
}
