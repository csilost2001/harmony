/**
 * collectionFiles.ts — 画面の遷移・画面フローの配置・ER 図の配置を、1 件 1 ファイルで保存する形の決まり (#1831)。
 *
 * 種類 (印の名前):
 * - `screen-transitions`: 画面の遷移 (harmony.json の `entities.screenTransitions[]`) → `screen-transitions/<遷移の id>.json`
 * - `screen-flow-positions`: 画面フローの配置 (screen-flow-positions.json の `positions` と `transitions`)
 *   → `screen-flow-positions/positions/<画面・グループの id>.json`・`screen-flow-positions/transitions/<遷移の id>.json`
 * - `er-layout`: ER 図の配置 (er-layout.json の `positions` と `logicalRelations[]`)
 *   → `er-layout/positions/<テーブルの id>.json`・`er-layout/logical-relations/<関連の id>.json`
 * - 運用の記録 (#1832): `approvals` (approvals.json の items → `approvals/<種類>.<id>.json`)・`review-comments` (threads → `review-comments/<id>.json`)・
 *   `generation` (outputs → `generation/<道の後ろ>--<印>.json`。generationEntryName)
 * - 点検の設定 (#1832): `design-check` (design-check.json の suppressions → `design-check/suppressions/<印>.json`・rules → `design-check/rules/<id>.json`)
 * - 拡張 (#1832): `extension-steps` など 5 つ (extensions/<種類>.json の 1 件ずつ → `extension-entries/<種類>/<名前>.json`)
 *
 * 1 件のファイルの中身は `{ $schema, order, value }`。value は前の形の 1 件の値そのまま (配列の 1 件は id も含む)。
 * id (表の欄の名前) はファイル名に持つ (規約と同じ書き方。ファイル名にできない文字は %XX)。配列の 1 件は、ファイル名と value.id が同じこと。
 * 前の形のファイルの、1 件ずつの集まりの外の欄 ($schema・updatedAt など) は、前の形のファイルに残る (新しい形では updatedAt を進めない)。
 * 集まりの欄は、中身の無い {} / [] にして残す (欄の場所が残るので、前の形へ戻すと 1 文字も違わない。中身が無いので 2 つの枝でぶつからない)。
 * 印は harmony.json の `storageFormat.split` (workspaceFormat.ts)。印を書くのは移す命令だけ。
 *
 * 並び: 集まりごとに、各ファイルの order の小さい順 (同じ order は id の文字コードの順)。移すときは、前の形の並びの順に 0 から 10 おきに振る
 * (戻すと 1 文字も違わない)。
 *
 * 両方の形があるとき (印は新しい形なのに、前の形のファイルに中身のある集まりがある: 移す途中で止まった・移す前の枝を取り込んだ):
 * - 両方の和。同じ id はファイル (新しい形) の値を使う (違えば点検で知らせる)
 * - 並びは前の形の並びを土台にし、ファイルにしか無いものを、その後ろに order の順で並べる
 * - 書き込みは断る。移す命令をもう一度流すと片付く
 *
 * 読むだけ・決めるだけの純関数。ファイルの読み書きは backend (collectionStorage.ts) と scripts/lib/load-workspace.mjs が行う。
 * 仕様: docs/spec/diagram-layout-storage.md・docs/spec/records-storage.md (#1832)
 */
import { assignLayoutComponentOrders, caseCollisions, compareCodeUnits, stableJson } from "./layoutComponentStorage.js";
import { findOrderOverlaps, orderOverlapMessage } from "./orderOverlaps.js";
import { conventionNameProblem, decodeConventionName, encodeConventionName } from "./conventionStorage.js";

type Doc = Record<string, unknown>;
const isRecord = (v: unknown): v is Doc => !!v && typeof v === "object" && !Array.isArray(v);
const hasOwn = (o: Doc, k: string): boolean => Object.prototype.hasOwnProperty.call(o, k);
/** 中身が同じか (欄の並びは問わない)。並びまで同じものは、並べ替えずに比べて済ませる (記録の多いワークスペースで、保存のたびに数千件を並べ替えない) */
const sameValue = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b) || stableJson(a) === stableJson(b);

// ── 種類の定義 ────────────────────────────────────────────────────────────

export type CollectionSplitName =
  | "screen-transitions" | "screen-flow-positions" | "er-layout"
  | "approvals" | "review-comments" | "generation" | "design-check"
  | "extension-steps" | "extension-field-types" | "extension-triggers" | "extension-db-operations" | "extension-response-types";

/** 1 件 1 ファイルにする集まり 1 つ */
export interface CollectionPartDef {
  /** 前の形のファイルの中の道 (いちばん外からの欄の名前) */
  path: readonly string[];
  /** map = id → 値のオブジェクト / array = id を持つ 1 件の配列 */
  kind: "map" | "array";
  /** 1 件のファイルを置くフォルダ (データフォルダから) */
  dir: string;
  /** 1 件の呼び名 (文に出す) */
  label: string;
  /**
   * 配列の 1 件の id (ファイル名にする値) の作り方。無ければ 1 件の `id` の欄 (#1832。承認は「種類.id」、生成の記録は生成物の道、
   * 抑制は印 `key`、項目の型は `kind`、きっかけ・DB 操作は `value`)。id にできない 1 件は undefined
   */
  keyOf?: (item: Doc) => string | undefined;
  /** keyOf の元の欄の呼び名 (文に出す。無ければ id) */
  keyLabel?: string;
}

export interface CollectionSplitDef {
  split: CollectionSplitName;
  /** 種類の呼び名 (文に出す) */
  label: string;
  /** 前の形のファイル。harmony.json はワークスペースの根、ほかはデータフォルダから */
  file: string;
  /** 前の形のファイルがワークスペースの根 (harmony.json) か */
  atRoot: boolean;
  /** 1 件のファイルのスキーマ (schemas/v3/ の名前)。無ければ $schema を書かない (運用の記録・点検の設定は schemas/v3 に載せず shared で検証する。前の形のファイルにも $schema は無い) */
  schema?: string;
  parts: readonly CollectionPartDef[];
  /** 1 件 1 ファイルの形のいちばん上のフォルダ (データフォルダから)。無ければ parts[0].dir の頭の 1 段 */
  topDir?: string;
  /** 点検 (要確認) の区分。無ければ「画面の遷移・図の配置の保存」 */
  section?: string;
}

export const SCREEN_TRANSITIONS_SPLIT = "screen-transitions";
export const SCREEN_FLOW_POSITIONS_SPLIT = "screen-flow-positions";
export const ER_LAYOUT_SPLIT = "er-layout";

export const SCREEN_TRANSITIONS_DEF: CollectionSplitDef = {
  split: SCREEN_TRANSITIONS_SPLIT, label: "画面の遷移", file: "harmony.json", atRoot: true, schema: "screen-transition-entry.v3.schema.json",
  parts: [{ path: ["entities", "screenTransitions"], kind: "array", dir: "screen-transitions", label: "遷移" }],
};
export const SCREEN_FLOW_POSITIONS_DEF: CollectionSplitDef = {
  split: SCREEN_FLOW_POSITIONS_SPLIT, label: "画面フローの配置", file: "screen-flow-positions.json", atRoot: false, schema: "screen-flow-position-entry.v3.schema.json",
  parts: [
    { path: ["positions"], kind: "map", dir: "screen-flow-positions/positions", label: "画面・グループの位置" },
    { path: ["transitions"], kind: "map", dir: "screen-flow-positions/transitions", label: "遷移の線の付け所" },
  ],
};
export const ER_LAYOUT_DEF: CollectionSplitDef = {
  split: ER_LAYOUT_SPLIT, label: "ER 図の配置", file: "er-layout.json", atRoot: false, schema: "er-layout-entry.v3.schema.json",
  parts: [
    { path: ["positions"], kind: "map", dir: "er-layout/positions", label: "テーブルの位置" },
    { path: ["logicalRelations"], kind: "array", dir: "er-layout/logical-relations", label: "外部キーの無い関連" },
  ],
};

// ── 運用の記録・点検の設定・拡張 (#1832) ─────────────────────────────────────

/** 64 bit の FNV-1a を 2 本 (要確認の印 issueKey と同じ作り方)。16 桁の 16 進 */
function shortHash(text: string): string {
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
    h2 = (h2 ^ (h2 >>> 13)) >>> 0;
  }
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}
/** 生成の記録のファイル名の、人が読む部分の上限 (バイト。ファイル名にしたあと) */
export const GENERATION_NAME_READABLE_MAX_BYTES = 80;
const utf8Len = (t: string): number => new TextEncoder().encode(t).length;

/**
 * 生成の記録 1 件のファイル名 (拡張子の前)。「生成物の道の後ろの部分 + `--` + 道全体 (基準つき) から作る 16 桁の印」。
 * 道をそのまま名前にすると、長い道・日本語の道でファイル名の上限 (255 バイト) を越え、大文字と小文字だけ違う道が Windows・Mac で
 * 同じファイルになる。印は道全体 (大文字と小文字を区別) から作るので、そういう 2 件も別の名前になる。元の道はファイルの中 (value.path) に持つ。
 * 人が読む部分は、道の / を _ にしてファイル名の書き方 (%XX) にしたもので、80 バイトを越えるときは後ろ (ファイル名の側) を残す
 */
const generationNameCache = new WeakMap<object, string | undefined>();
export function generationEntryName(item: Doc): string | undefined {
  if (generationNameCache.has(item)) return generationNameCache.get(item);
  const name = computeGenerationEntryName(item);
  generationNameCache.set(item, name);
  return name;
}
function computeGenerationEntryName(item: Doc): string | undefined {
  if (typeof item.path !== "string" || !item.path) return undefined;
  const base = typeof item.base === "string" && item.base && item.base !== "workspace" ? item.base : "";
  // 名前 (id) は、ファイル名にする前の文字。ファイル名にしたとき (%XX にしたあと) 80 バイトに収まるだけ、後ろを残す
  const whole = `${base ? `${base}_` : ""}${item.path.split("/").join("_")}`.normalize("NFC");
  // ふつうの長さの道は、そのまま (1 回だけ書き方を確かめる)
  if (utf8Len(encodeConventionName(whole)) <= GENERATION_NAME_READABLE_MAX_BYTES) return `${whole}--${shortHash(`${base}\u0000${item.path}`)}`;
  const chars = [...whole];
  let start = chars.length, bytes = 0;
  while (start > 0) {
    const b = utf8Len(encodeConventionName(chars[start - 1]));
    if (bytes + b > GENERATION_NAME_READABLE_MAX_BYTES) break;
    bytes += b; start--;
  }
  let readable = chars.slice(start).join("");
  // 頭が「.」などでファイル名の書き方が長くなったときは、収まるまで頭を落とす
  while (readable && utf8Len(encodeConventionName(readable)) > GENERATION_NAME_READABLE_MAX_BYTES) readable = [...readable].slice(1).join("");
  return `${readable}--${shortHash(`${base}\u0000${item.path}`)}`;
}

export const APPROVALS_DEF: CollectionSplitDef = {
  split: "approvals", label: "承認", file: "approvals.json", atRoot: false, section: "運用の記録の保存",
  parts: [{ path: ["items"], kind: "array", dir: "approvals", label: "承認", keyLabel: "種類.id",
    keyOf: (x) => (typeof x.kind === "string" && x.kind && typeof x.id === "string" && x.id ? `${x.kind}.${x.id}` : undefined) }],
};
export const REVIEW_COMMENTS_DEF: CollectionSplitDef = {
  split: "review-comments", label: "レビューのコメント", file: "review-comments.json", atRoot: false, section: "運用の記録の保存",
  parts: [{ path: ["threads"], kind: "array", dir: "review-comments", label: "スレッド" }],
};
export const GENERATION_DEF: CollectionSplitDef = {
  split: "generation", label: "生成の記録", file: "generation.json", atRoot: false, section: "運用の記録の保存",
  parts: [{ path: ["outputs"], kind: "array", dir: "generation", label: "生成の記録", keyLabel: "生成物の道から作る名前", keyOf: generationEntryName }],
};
export const DESIGN_CHECK_DEF: CollectionSplitDef = {
  split: "design-check", label: "点検の設定", file: "design-check.json", atRoot: false, section: "点検の設定の保存",
  parts: [
    { path: ["suppressions"], kind: "array", dir: "design-check/suppressions", label: "抑制", keyLabel: "印 (key)", keyOf: (x) => (typeof x.key === "string" && x.key ? x.key : undefined) },
    { path: ["rules"], kind: "array", dir: "design-check/rules", label: "独自ルール" },
  ],
};
/** 拡張の 1 件のファイルのいちばん上のフォルダ。extensions/ の中に置かない (名前空間のフォルダ extensions/<名前空間>/ や統合の形 extensions/<名前空間>.v3.json とぶつけない) */
export const EXTENSION_ENTRIES_DIR = "extension-entries";
const extensionDef = (split: CollectionSplitName, file: string, field: string, kind: "map" | "array", label: string, keyField?: string): CollectionSplitDef => {
  const dir = `${EXTENSION_ENTRIES_DIR}/${file.replace(/\.json$/, "")}`;
  return {
    split, label: `拡張 (${label})`, file: `extensions/${file}`, atRoot: false, schema: "extension-entry.v3.schema.json", section: "拡張の保存", topDir: dir,
    parts: [{ path: [field], kind, dir, label, ...(keyField ? { keyLabel: keyField, keyOf: (x: Doc) => (typeof x[keyField] === "string" && x[keyField] ? x[keyField] as string : undefined) } : {}) }],
  };
};
export const EXTENSION_STEPS_DEF = extensionDef("extension-steps", "steps.json", "steps", "map", "工程の種類");
export const EXTENSION_FIELD_TYPES_DEF = extensionDef("extension-field-types", "field-types.json", "fieldTypes", "array", "項目の型", "kind");
export const EXTENSION_TRIGGERS_DEF = extensionDef("extension-triggers", "triggers.json", "triggers", "array", "きっかけ", "value");
export const EXTENSION_DB_OPERATIONS_DEF = extensionDef("extension-db-operations", "db-operations.json", "dbOperations", "array", "DB 操作", "value");
export const EXTENSION_RESPONSE_TYPES_DEF = extensionDef("extension-response-types", "response-types.json", "responseTypes", "map", "応答の型");

/** 運用の記録 (承認・レビューのコメント・生成の記録) */
export const OPS_RECORD_DEFS: readonly CollectionSplitDef[] = [APPROVALS_DEF, REVIEW_COMMENTS_DEF, GENERATION_DEF];
/** 拡張 (5 つの種類のファイル) */
export const EXTENSION_DEFS: readonly CollectionSplitDef[] = [EXTENSION_STEPS_DEF, EXTENSION_FIELD_TYPES_DEF, EXTENSION_TRIGGERS_DEF, EXTENSION_DB_OPERATIONS_DEF, EXTENSION_RESPONSE_TYPES_DEF];
/** 移す命令で、まとめて選べる名前 (→ 印の名前) */
export const COLLECTION_SPLIT_GROUPS: Readonly<Record<string, readonly CollectionSplitName[]>> = {
  "ops-records": OPS_RECORD_DEFS.map((d) => d.split),
  extensions: EXTENSION_DEFS.map((d) => d.split),
};

export const COLLECTION_SPLIT_DEFS: readonly CollectionSplitDef[] = [SCREEN_TRANSITIONS_DEF, SCREEN_FLOW_POSITIONS_DEF, ER_LAYOUT_DEF, ...OPS_RECORD_DEFS, DESIGN_CHECK_DEF, ...EXTENSION_DEFS];
/** 1 件 1 ファイルの形のいちばん上のフォルダ (データフォルダから) */
export const collectionTopDir = (def: CollectionSplitDef): string => def.topDir ?? def.parts[0].dir.split("/")[0];
export const collectionSplitDef = (split: string): CollectionSplitDef | undefined => COLLECTION_SPLIT_DEFS.find((d) => d.split === split);

/** harmony.json の印 (storageFormat.split) に、この種類があるか */
export function isCollectionSplit(def: CollectionSplitDef, project: unknown): boolean {
  if (!isRecord(project) || !isRecord(project.storageFormat)) return false;
  const s = project.storageFormat.split;
  return Array.isArray(s) && s.includes(def.split);
}

// ── ファイル名 ────────────────────────────────────────────────────────────

/** 1 件の id をファイル名 (拡張子の前) にする (規約と同じ書き方。英数字・_・-・. と日本語などはそのまま、ほかは %XX) */
export const encodeCollectionId = encodeConventionName;
export const decodeCollectionId = decodeConventionName;
export const collectionIdProblem = conventionNameProblem;
/** 1 件のファイルの、データフォルダからの相対の道 */
export const collectionEntryRelPath = (part: CollectionPartDef, id: string): string => `${part.dir}/${encodeCollectionId(id)}.json`;

// ── 1 件のファイルの中身 ──────────────────────────────────────────────────

export interface CollectionEntryFileDoc { $schema?: string; order: number; value: unknown }

export function makeCollectionEntryFile(value: unknown, order: number, schemaRef?: string): CollectionEntryFileDoc {
  return { ...(schemaRef ? { $schema: schemaRef } : {}), order, value };
}

/** ファイルの中身から、値と並びを取り出す (形が違えば undefined) */
export function collectionEntryOfFile(doc: unknown): { value: unknown; order?: number } | undefined {
  if (!isRecord(doc) || !hasOwn(doc, "value") || doc.value === undefined) return undefined;
  const order = typeof doc.order === "number" && Number.isFinite(doc.order) ? doc.order : undefined;
  return { value: doc.value, ...(order !== undefined ? { order } : {}) };
}

// ── 前の形のファイルの中の集まり ──────────────────────────────────────────

/** 道の値 (無ければ undefined) */
export function partValueAt(doc: unknown, p: readonly string[]): unknown {
  let cur: unknown = doc;
  for (const k of p) { if (!isRecord(cur) || !hasOwn(cur, k)) return undefined; cur = cur[k]; }
  return cur;
}

/** 道に値を入れた写しを返す (道の途中のオブジェクトは写す。value が undefined なら外す) */
export function withPartValue<T>(doc: T, p: readonly string[], value: unknown): T {
  if (!isRecord(doc)) return doc;
  const out: Doc = { ...doc };
  if (p.length === 1) {
    if (value === undefined) delete out[p[0]]; else out[p[0]] = value;
    return out as T;
  }
  const head = p[0];
  const child = isRecord(out[head]) ? out[head] : (value === undefined ? undefined : {});
  if (child === undefined) return out as T;
  out[head] = withPartValue(child, p.slice(1), value);
  return out as T;
}

/** 集まりに中身があるか (中身の無い {} / [] は無いのと同じ) */
const hasItems = (kind: "map" | "array", v: unknown): boolean => (kind === "map" ? isRecord(v) && Object.keys(v).length > 0 : Array.isArray(v) && v.length > 0);

/** 前の形のファイルに、中身のある集まりがあるか (新しい形の印があるのにあれば、両方の形) */
export function hasLegacyCollection(def: CollectionSplitDef, doc: unknown): boolean {
  return def.parts.some((p) => hasItems(p.kind, partValueAt(doc, p.path)));
}

/** 前の形のファイルから、中身のある集まりを外したもの (中身を空にした {} / [] にする。欄の場所を残す。もとから中身の無いものはそのまま) */
export function collectionRestOf<T>(def: CollectionSplitDef, doc: T): T {
  let out = doc;
  for (const p of def.parts) if (hasItems(p.kind, partValueAt(out, p.path))) out = withPartValue(out, p.path, p.kind === "map" ? {} : []);
  return out;
}

/** 配列の 1 件の id (keyOf が無ければ `id` の欄。id にできなければ undefined) */
export function collectionItemKey(part: { keyOf?: (item: Doc) => string | undefined } | undefined, item: unknown): string | undefined {
  if (!isRecord(item)) return undefined;
  if (part?.keyOf) { const k = part.keyOf(item); return typeof k === "string" && k.length > 0 ? k : undefined; }
  return typeof item.id === "string" && item.id.length > 0 ? item.id : undefined;
}
type PartLike = "map" | "array" | Pick<CollectionPartDef, "kind" | "keyOf">;
const kindOfPart = (p: PartLike): "map" | "array" => (typeof p === "string" ? p : p.kind);
const keyPartOf = (p: PartLike): Pick<CollectionPartDef, "keyOf"> | undefined => (typeof p === "string" ? undefined : p);

/** 集まりの 1 件ずつ (並びのまま)。配列は id の無い 1 件を飛ばす (id は文字。part を渡すと、その keyOf で id を作る) */
export function partItems(part: PartLike, v: unknown): Array<{ id: string; value: unknown }> {
  if (kindOfPart(part) === "map") return isRecord(v) ? Object.entries(v).map(([id, value]) => ({ id, value })) : [];
  const kp = keyPartOf(part);
  if (!Array.isArray(v)) return [];
  const out: Array<{ id: string; value: unknown }> = [];
  for (const x of v) { const id = collectionItemKey(kp, x); if (id !== undefined) out.push({ id, value: x }); }
  return out;
}
/** 配列に id の無い 1 件があるか */
const hasKeyless = (part: PartLike, v: unknown): boolean => kindOfPart(part) === "array" && Array.isArray(v) && v.some((x) => collectionItemKey(keyPartOf(part), x) === undefined);

/** 1 件ずつから、集まりの値を作る */
export function partFromItems(kind: "map" | "array", items: ReadonlyArray<{ id: string; value: unknown }>): unknown {
  if (kind === "map") return Object.fromEntries(items.map((i) => [i.id, i.value]));
  return items.map((i) => i.value);
}

// ── 読み出しのまとめ ──────────────────────────────────────────────────────

/** 新しい形のフォルダの中で読んだファイル 1 つ (part は def.parts の番号。name は `.json` を含むファイル名) */
export interface CollectionEntrySource { part: number; name: string; doc?: unknown; error?: string }

export interface CollectionSources {
  /** harmony.json の印が新しい形か */
  split: boolean;
  /** 前の形のファイル (無ければ null) */
  single: { doc?: unknown; error?: string } | null;
  files: CollectionEntrySource[];
}

export type CollectionStorageMode = "single" | "split" | "both";

export type CollectionStorageIssueCode =
  | "single-unreadable" | "file-unreadable" | "file-shape" | "file-name" | "file-id" | "file-order" | "order-overlap" | "duplicate-id" | "case-collision"
  | "both-forms" | "both-forms-differ" | "leftover-files";

export interface CollectionStorageIssue {
  severity: "error" | "warning" | "info";
  code: CollectionStorageIssueCode;
  message: string;
  /** データフォルダからの相対の道 (harmony.json はそのまま) */
  file: string;
  split: CollectionSplitName;
  id?: string;
}

/** 集まり 1 つのまとめ */
export interface MergedCollectionPart {
  /** まとめた集まり (map: オブジェクト / array: 配列)。前の形にも新しい形にも無ければ undefined */
  value: unknown;
  /** 新しい形のファイルの id (order の順) */
  ids: string[];
  orderOf: Record<string, number>;
  /** id → データフォルダからの相対の道 */
  fileOf: Record<string, string>;
  /** id → ファイルの値 */
  valueOf: Record<string, unknown>;
}

export interface MergedCollection {
  mode: CollectionStorageMode;
  /** 前の形のファイルの中身 (読めない・無ければ null) */
  single: Doc | null;
  parts: MergedCollectionPart[];
  /** 新しい形のファイルが 1 つでもあるか (前の形のときは、片付け忘れ) */
  hasFiles: boolean;
  issues: CollectionStorageIssue[];
}

interface FileItem { id: string; value: unknown; order: number; file: string }

const byOrder = (a: FileItem, b: FileItem): number => (a.order === b.order ? 0 : a.order < b.order ? -1 : 1) || compareCodeUnits(a.id, b.id);

function readPartFiles(def: CollectionSplitDef, files: readonly CollectionEntrySource[], issues: CollectionStorageIssue[]): FileItem[][] {
  const out: FileItem[][] = def.parts.map(() => []);
  const seen = def.parts.map(() => new Map<string, string>());
  const names = def.parts.map(() => [] as string[]);
  for (const f of [...files].sort((a, b) => (a.part - b.part) || compareCodeUnits(a.name, b.name))) {
    const part = def.parts[f.part];
    if (!part) continue;
    const rel = `${part.dir}/${f.name}`;
    const id = f.name.endsWith(".json") ? decodeCollectionId(f.name.slice(0, -5)) : null;
    if (id === null) {
      issues.push({ severity: "error", code: "file-name", file: rel, split: def.split, message: `${rel} の名前から、${part.label}の id に戻せません (名前の % の形が違います)。この${part.label}は使えません` });
      continue;
    }
    if (f.error !== undefined) {
      issues.push({ severity: "error", code: "file-unreadable", file: rel, split: def.split, id, message: `${def.label}のファイル ${rel} を読めません (${f.error})。この${part.label}は使えません` });
      continue;
    }
    const entry = collectionEntryOfFile(f.doc);
    if (!entry || (part.kind === "array" && !isRecord(entry.value))) {
      issues.push({ severity: "error", code: "file-shape", file: rel, split: def.split, id, message: `${def.label}のファイル ${rel} は 1 件の形 ({ order, value }) になっていません。この${part.label}は使えません` });
      continue;
    }
    if (part.kind === "array" && collectionItemKey(part, entry.value) !== id) {
      const got = collectionItemKey(part, entry.value);
      issues.push({ severity: "error", code: "file-id", file: rel, split: def.split, id, message: `${def.label}のファイル ${rel} の中の ${part.keyLabel ?? "id"} (${JSON.stringify(got ?? null)}) が、ファイル名の id「${id}」と違います。この${part.label}は使えません (どちらかを直してください)` });
      continue;
    }
    if (seen[f.part].has(id)) {
      issues.push({ severity: "error", code: "duplicate-id", file: rel, split: def.split, id, message: `${part.label}「${id}」が ${seen[f.part].get(id)} と ${rel} の 2 つにあります。${seen[f.part].get(id)} を使います` });
      continue;
    }
    seen[f.part].set(id, rel);
    if (entry.order === undefined) issues.push({ severity: "warning", code: "file-order", file: rel, split: def.split, id, message: `${def.label}のファイル ${rel} に並び (order の数) がありません。最後に並べます` });
    out[f.part].push({ id, value: entry.value, order: entry.order ?? Number.POSITIVE_INFINITY, file: rel });
    names[f.part].push(f.name.slice(0, -5));
  }
  def.parts.forEach((part, i) => {
    for (const [a, b] of caseCollisions(names[i])) {
      issues.push({ severity: "error", code: "case-collision", file: `${part.dir}/${b}.json`, split: def.split, message: `${def.label}のファイル ${part.dir}/${a}.json と ${b}.json は、大文字と小文字だけが違います。Windows・Mac では同じファイルになるので、どちらかの id を変えてください` });
    }
    out[i].sort(byOrder);
    // 並びの番号の重なり (#1848)
    for (const o of findOrderOverlaps(out[i].map((x) => ({ id: x.id, order: Number.isFinite(x.order) ? x.order : undefined, file: x.file })))) {
      issues.push({ severity: "warning", code: "order-overlap", file: o.files[1], split: def.split, id: o.ids[1], message: orderOverlapMessage(part.label === def.label || def.parts.length === 1 ? def.label : `${def.label}の${part.label}`, o) });
    }
  });
  return out;
}

const SINGLE_REL = (def: CollectionSplitDef): string => def.file;

/** 2 つの形から読んだものを、決まりどおりにまとめる (書き込まない) */
export function mergeCollectionSources(def: CollectionSplitDef, src: CollectionSources): MergedCollection {
  const issues: CollectionStorageIssue[] = [];
  const rel = SINGLE_REL(def);
  let single: Doc | null = null;
  if (src.single) {
    if (src.single.error !== undefined) issues.push({ severity: "error", code: "single-unreadable", file: rel, split: def.split, message: `${rel} を読めません (${src.single.error})。中の${def.label}は使えません` });
    else if (!isRecord(src.single.doc)) issues.push({ severity: "error", code: "single-unreadable", file: rel, split: def.split, message: `${rel} が JSON のオブジェクトではありません。中の${def.label}は使えません` });
    else single = src.single.doc;
  }
  const emptyPart = (value: unknown): MergedCollectionPart => ({ value, ids: [], orderOf: {}, fileOf: {}, valueOf: {} });
  const how = `designer__migrate_storage (only: ["${def.split}"]、to は残したい形、apply: true) を流すと片付きます`;
  if (!src.split) {
    if (src.files.length) {
      issues.push({
        severity: "warning", code: "leftover-files", file: collectionTopDir(def), split: def.split,
        message: `${def.label}が前の形 (${rel}) なのに、1 件 1 ファイルのファイル (${def.parts.map((p) => `${p.dir}/<id>.json`).join("・")}) が ${src.files.length} 件あります (前の形へ戻す途中で止まったなど)。読むのは ${rel} だけです。${how}`,
      });
    }
    return { mode: "single", single, parts: def.parts.map((p) => emptyPart(partValueAt(single, p.path))), hasFiles: src.files.length > 0, issues };
  }
  const fileParts = readPartFiles(def, src.files, issues);
  const both = hasLegacyCollection(def, single);
  let differ = 0;
  const parts = def.parts.map((p, i): MergedCollectionPart => {
    const files = fileParts[i];
    const base = partValueAt(single, p.path);
    const m: MergedCollectionPart = { value: undefined, ids: files.map((f) => f.id), orderOf: {}, fileOf: {}, valueOf: {} };
    for (const f of files) { if (Number.isFinite(f.order)) m.orderOf[f.id] = f.order; m.fileOf[f.id] = f.file; m.valueOf[f.id] = f.value; }
    const baseItems = partItems(p, base);
    if (!files.length && base === undefined) return m;
    const byId = new Map(files.map((f) => [f.id, f]));
    const items: Array<{ id: string; value: unknown }> = [];
    const used = new Set<string>();
    for (const b of baseItems) {
      const f = byId.get(b.id);
      if (f) {
        if (!sameValue(f.value, b.value)) {
          differ++;
          issues.push({ severity: "warning", code: "both-forms-differ", file: f.file, split: def.split, id: b.id, message: `${p.label}「${b.id}」の値が、${rel} と ${f.file} で違います。${f.file} (新しい形) の値を使います` });
        }
        items.push({ id: b.id, value: f.value });
        used.add(b.id);
      } else items.push(b);
    }
    for (const f of files) if (!used.has(f.id)) items.push({ id: f.id, value: f.value });
    m.value = partFromItems(p.kind, items);
    return m;
  });
  if (both) {
    const onlyOld = def.parts.reduce((n, p, i) => n + partItems(p, partValueAt(single, p.path)).filter((x) => !parts[i].fileOf[x.id]).length, 0);
    issues.unshift({
      severity: "warning", code: "both-forms", file: rel, split: def.split,
      message: `${def.label}が、前の形 (${rel}) と新しい形 (${def.parts.map((p) => `${p.dir}/<id>.json`).join("・")}) の両方にあります (前の形にだけあるもの ${onlyOld} 件・値の違うもの ${differ} 件)。読むときは両方を合わせ、同じ id は新しい形を使います。片付くまで${def.label}の保存はできません。${how}`,
    });
  }
  return { mode: both ? "both" : "split", single, parts, hasFiles: src.files.length > 0, issues };
}

/** まとめた集まりを、前の形のファイルの形の中身に入れた写しを返す (前の形のファイルも 1 件のファイルも無ければ null) */
export function assembleCollectionDoc(def: CollectionSplitDef, merged: MergedCollection): Doc | null {
  if (merged.mode === "single") return merged.single;
  if (!merged.single && merged.parts.every((p) => p.value === undefined)) return null;
  let out: Doc = merged.single ? { ...merged.single } : {};
  def.parts.forEach((p, i) => { if (merged.parts[i].value !== undefined) out = withPartValue(out, p.path, merged.parts[i].value); });
  return out;
}

/** 保存の形の指摘を、点検 (要確認) の指摘の形にする。区分は種類の section (無ければ「画面の遷移・図の配置の保存」) */
export function collectionStorageDocIssues(issues: readonly CollectionStorageIssue[]): Array<{ severity: "error" | "warning" | "info"; section: string; message: string; detail: string; location: { path: string; ids?: Record<string, string> } }> {
  return issues.map((i) => ({
    severity: i.severity, section: collectionSplitDef(i.split)?.section ?? "画面の遷移・図の配置の保存", message: i.message,
    detail: `[${i.code}] ${i.message}`,
    location: { path: i.file, ids: { storage: i.split, ...(i.id ? { id: i.id } : {}) } },
  }));
}

// ── 書き込み (3 方向) ─────────────────────────────────────────────────────

/** 並び base に、order にだけある id を、order での直前の id の後ろに差し込む (直前の id が無ければ先頭) */
export function withInsertedIds(base: readonly string[], order: readonly string[]): string[] {
  const seq = [...base];
  const inSeq = new Set(seq);
  for (let i = 0; i < order.length; i++) {
    const k = order[i];
    if (inSeq.has(k)) continue;
    let at = -1;
    for (let j = i - 1; j >= 0; j--) { if (inSeq.has(order[j])) { at = seq.indexOf(order[j]); break; } }
    seq.splice(at + 1, 0, k);
    inSeq.add(k);
  }
  return seq;
}

/**
 * 集まり 1 つの 3 方向。current = いま、base = 書く側が読んだとき、next = 書く側が書きたいもの。
 * 書くのは「読んだときの値から変えた 1 件」だけ。読んだときのままの 1 件は、いまの値 (ほかで消されていれば無いまま)。
 * 並びは、いまの並び (保存の並びでは並べ替えない)。足した 1 件は、書くものでの直前の 1 件の後ろ。
 * next が undefined (書く側が集まりを持っていない) なら、いまのまま。base が undefined (読んだときが分からない) なら、next で置き換える
 */
export function mergeCollectionPartChange(part: PartLike, current: unknown, base: unknown, next: unknown): unknown {
  if (next === undefined) return current;
  if (base === undefined) return next;
  const kind = kindOfPart(part);
  if (hasKeyless(part, next)) return next; // id の無い 1 件があれば、置き換え
  const cur = partItems(part, current), bas = partItems(part, base), nxt = partItems(part, next);
  const curById = new Map(cur.map((x) => [x.id, x.value]));
  const baseById = new Map(bas.map((x) => [x.id, x.value]));
  const nextById = new Map(nxt.map((x) => [x.id, x.value]));
  const value = (id: string): unknown => {
    if (baseById.has(id) && !nextById.has(id)) return undefined; // 消した
    if (nextById.has(id) && !(baseById.has(id) && sameValue(baseById.get(id), nextById.get(id)))) return nextById.get(id); // 足した・直した
    return curById.get(id); // 読んだときのまま: いまの値
  };
  const seq = withInsertedIds(cur.map((x) => x.id), nxt.map((x) => x.id));
  const items: Array<{ id: string; value: unknown }> = [];
  for (const id of seq) { const v = value(id); if (v !== undefined) items.push({ id, value: v }); }
  if (current === undefined && !items.length && next !== undefined) return next;
  return partFromItems(kind, items);
}

/**
 * 前の形のファイルの形の全体 (画面フローの配置・ER 図の配置) の 3 方向。集まりは 1 件ずつ、集まりの外の欄は欄ごと
 * (読んだときから変えた欄だけ書く値。ほかはいまの値)。base か current が無ければ next で置き換える
 */
export function mergeCollectionDocChange(def: CollectionSplitDef, current: unknown, base: unknown, next: unknown): Doc {
  if (!isRecord(next)) throw new Error(`${def.label}の全体は JSON のオブジェクトで渡してください`);
  if (!isRecord(base) || !isRecord(current)) return structuredClone(next);
  const partKeys = new Set(def.parts.map((p) => p.path[0]));
  const out: Doc = {};
  const keys = [...Object.keys(current), ...Object.keys(next).filter((k) => !hasOwn(current, k))];
  for (const k of keys) {
    if (partKeys.has(k)) {
      const p = def.parts.find((x) => x.path[0] === k)!;
      const v = mergeCollectionPartChange(p, current[k], base[k], hasOwn(next, k) ? next[k] : (hasOwn(base, k) ? (p.kind === "map" ? {} : []) : undefined));
      if (v !== undefined) out[k] = structuredClone(v);
      continue;
    }
    const v = !sameValue(base[k], next[k]) ? next[k] : current[k];
    if (v !== undefined) out[k] = structuredClone(v);
  }
  return out;
}

/** 新しい形へ書くときの、ファイルの直し */
export interface CollectionFilePlan {
  writes: Array<{ part: number; id: string; value: unknown; order: number }>;
  removes: Array<{ part: number; id: string }>;
  /** 書けない理由 (あれば何も書かない) */
  problems: string[];
}

/**
 * 新しい形のワークスペースで、集まり (want。def.parts の順。undefined はその集まりを変えない) を書くための、ファイルの直しを決める。
 * - 1 件ごと: いまのファイルと値か order が違うものだけ書く。want に無いファイルは消す
 * - 並び: いまのファイルの並び (order の順) を土台にし、新しい 1 件を want での直前の 1 件の後ろに。いまの order をできるだけ残して振る。
 *   opts.reorder (全体の置き換え) は、配列 (遷移・関連) だけ want の並びのまま (いまの order をできるだけ残して振る)
 */
export function planCollectionFiles(def: CollectionSplitDef, merged: MergedCollection, want: readonly unknown[], opts: { reorder?: boolean } = {}): CollectionFilePlan {
  const problems: string[] = [];
  const writes: CollectionFilePlan["writes"] = [];
  const removes: CollectionFilePlan["removes"] = [];
  def.parts.forEach((p, i) => {
    const w = want[i];
    if (w === undefined) return;
    const m = merged.parts[i];
    if (hasKeyless(p, w)) {
      problems.push(`${p.label}に ${p.keyLabel ?? "id"} の無いものがあります (1 件 1 ファイルの形では、${p.keyLabel ?? "id"} をファイル名にするので書けません)`);
      return;
    }
    const items = partItems(p, w);
    const ids = items.map((x) => x.id);
    const dup = ids.filter((id, k) => ids.indexOf(id) !== k);
    if (dup.length) { problems.push(`${p.label}の id「${dup[0]}」が 2 つあります (1 件 1 ファイルの形では書けません)`); return; }
    for (const id of ids) { const pr = collectionIdProblem(id); if (pr) problems.push(`${p.label}「${id}」: ${pr}`); }
    for (const [a, b] of caseCollisions(ids.map(encodeCollectionId))) problems.push(`${p.label}のファイル名「${a}」と「${b}」は、大文字と小文字だけが違います (Windows・Mac では同じファイルになる)`);
    const wantIds = new Set(ids);
    // 並び: いまのファイルの並びを残し、足した 1 件だけ差し込む。全体の置き換え (reorder) は、渡した並びで書く (前の形の全体の置き換えと同じ)
    // (id → 値の表 (位置) の並びには意味が無いので、全体の置き換えでも並べ替えない。前の形の書き込みも、表の欄の並びはいまのファイルのまま)
    const seq = opts.reorder && p.kind === "array" ? ids : withInsertedIds(m.ids.filter((id) => wantIds.has(id)), ids);
    const orders = assignLayoutComponentOrders(seq, m.orderOf);
    const byId = new Map(items.map((x) => [x.id, x.value]));
    for (const id of seq) {
      const had = hasOwn(m.valueOf, id);
      if (had && sameValue(m.valueOf[id], byId.get(id)) && m.orderOf[id] === orders[id]) continue;
      writes.push({ part: i, id, value: byId.get(id), order: orders[id] });
    }
    for (const id of m.ids) if (!wantIds.has(id)) removes.push({ part: i, id });
  });
  return { writes, removes, problems };
}

/** 新しい形の前の形のファイルに書く中身: 集まりの外の欄 (中身の無い集まりは、いまあるものだけ残す)。updatedAt はいまの値 (進めない) */
export function collectionRestToWrite(def: CollectionSplitDef, currentSingle: Doc | null, want: Doc): Doc {
  let rest: Doc = { ...want };
  for (const p of def.parts) {
    const curHas = partValueAt(currentSingle, p.path) !== undefined;
    rest = withPartValue(rest, p.path, curHas ? (p.kind === "map" ? {} : []) : undefined);
  }
  // 更新日時は進めない・書き足さない (いまのファイルに無ければ書かない。2 つの枝で別々の日時を書くと、その 1 行でぶつかる)
  if (currentSingle && hasOwn(currentSingle, "updatedAt")) rest.updatedAt = currentSingle.updatedAt; else delete rest.updatedAt;
  return rest;
}
