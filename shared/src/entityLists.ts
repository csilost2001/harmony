/**
 * 設計の一覧 (画面・テーブル・処理フロー・ビュー・ビュー定義・シーケンス・ページレイアウトの 7 種類) を、各設計のファイルから作る決まり (#1829)。
 *
 * 保存の形は 2 つ:
 * - 前の形: `harmony.json` の `entities.<種類>[]` に一覧を持つ (並びは配列の順・番号 `no`)
 * - 新しい形 (保存の形の印 `storageFormat.split` に `entity-lists`): `harmony.json` は一覧を持たない。一覧は、各設計のファイルを読むときに作る。
 *   並びは各設計のファイルの `order` (名前の隣。処理フローは `meta.order`)。同じ `order` は id の文字コードの順。番号 `no` は並びの順に 1..N を数える (保存しない)
 *
 * 両方あるとき (移しかけ・枝の取り込みで前の形の一覧が戻った) の決まり:
 * - 設計は両方の和 (一覧の行とファイル)。同じ id は、一覧で直せる欄もファイルから作る欄も、ファイルの値 (取り込みで戻った前の枝の古い一覧の値を見せない)
 * - 並びは前の形の一覧の並びを土台にし、一覧に無いファイルを、その後ろに order の順で並べる
 * - 書き込み (一覧の保存・7 種類の設計の保存・削除) は断る。移す命令をもう一度流すと片付く
 *
 * 読むだけの純関数。ファイルの読み書きは backend (registryFiles.ts) と scripts/lib/load-workspace.mjs が行う。
 * 仕様: docs/spec/entity-lists-from-files.md
 */
import { compareCodeUnits } from "./layoutComponentStorage.js";
import { findOrderOverlaps, orderOverlapMessage } from "./orderOverlaps.js";

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);

/** 保存の形の印 (`storageFormat.split`) に書く、この分け方の名前 */
export const ENTITY_LISTS_SPLIT = "entity-lists";

export type EntityListKey = "screens" | "tables" | "processFlows" | "views" | "viewDefinitions" | "sequences" | "pageLayouts";
export type EntityListKind = "screen" | "table" | "processFlow" | "view" | "viewDefinition" | "sequence" | "pageLayout";

export interface EntityListDef {
  listKey: EntityListKey;
  kind: EntityListKind;
  /** データフォルダの中のフォルダ (前にあるものを優先。処理フローは古い置き場所 actions/ も読む) */
  dirs: string[];
  /** 名前・並びなどの欄を持つ所 (処理フローは meta、ほかはいちばん外) */
  holder: "root" | "meta";
  /** 一覧で直せる欄 (一覧の項目と設計のファイルで同じ名前)。一覧の保存は、この欄だけを設計のファイルへ書く */
  editable: string[];
}

/** 7 種類 (一覧の並びも、この順) */
export const ENTITY_LIST_DEFS: readonly EntityListDef[] = [
  { listKey: "screens", kind: "screen", dirs: ["screens"], holder: "root", editable: ["name", "maturity", "kind", "purpose", "path", "pageLayoutId", "groupId"] },
  { listKey: "tables", kind: "table", dirs: ["tables"], holder: "root", editable: ["name", "maturity", "physicalName", "category"] },
  { listKey: "processFlows", kind: "processFlow", dirs: ["process-flows", "actions"], holder: "meta", editable: ["name", "maturity", "flowType"] },
  { listKey: "views", kind: "view", dirs: ["views"], holder: "root", editable: ["name", "maturity", "physicalName"] },
  { listKey: "viewDefinitions", kind: "viewDefinition", dirs: ["view-definitions"], holder: "root", editable: ["name", "maturity", "kind", "sourceTableId"] },
  { listKey: "sequences", kind: "sequence", dirs: ["sequences"], holder: "root", editable: ["name", "maturity", "physicalName", "conventionRef"] },
  { listKey: "pageLayouts", kind: "pageLayout", dirs: ["page-layouts"], holder: "root", editable: ["name", "maturity"] },
];

/** 一覧の呼び名 (文に出す) */
export const ENTITY_LIST_LABELS: Record<EntityListKey, string> = { screens: "画面", tables: "テーブル", processFlows: "処理フロー", views: "ビュー", viewDefinitions: "ビュー定義", sequences: "シーケンス", pageLayouts: "ページレイアウト" };

export const ENTITY_LIST_KEYS: readonly EntityListKey[] = ENTITY_LIST_DEFS.map((d) => d.listKey);
export const entityListDef = (listKey: string): EntityListDef | undefined => ENTITY_LIST_DEFS.find((d) => d.listKey === listKey);
export const entityListDefOfKind = (kind: string): EntityListDef | undefined => ENTITY_LIST_DEFS.find((d) => d.kind === kind);

/** order を振るときの間隔 (独自部品と同じ) */
export const ENTITY_ORDER_STEP = 10;

/** 保存の形の印に、一覧を持たない形 (entity-lists) が入っているか */
export function isEntityListsSplit(project: unknown): boolean {
  if (!isRecord(project) || !isRecord(project.storageFormat)) return false;
  const split = project.storageFormat.split;
  return Array.isArray(split) && split.includes(ENTITY_LISTS_SPLIT);
}

/** harmony.json に、7 種類の一覧 (前の形) が 1 つでもあるか (空の配列は無いのと同じ) */
export function hasLegacyEntityLists(project: unknown): boolean {
  if (!isRecord(project) || !isRecord(project.entities)) return false;
  const e = project.entities;
  return ENTITY_LIST_KEYS.some((k) => Array.isArray(e[k]) && (e[k] as unknown[]).length > 0);
}

/** 7 種類の一覧を除いた harmony.json の写し (entities が空になれば entities ごと除く。もとの値は変えない) */
export function withoutEntityLists<T>(project: T): T {
  if (!isRecord(project) || !isRecord(project.entities)) return project;
  const rest: Rec = {};
  for (const [k, v] of Object.entries(project.entities)) if (!(ENTITY_LIST_KEYS as readonly string[]).includes(k)) rest[k] = v;
  const out: Rec = { ...project };
  if (Object.keys(rest).length) out.entities = rest; else delete out.entities;
  return out as T;
}

/** 名前などの欄を持つ所 (処理フローは meta) */
export function holderOf(def: EntityListDef, doc: unknown): Rec | null {
  if (!isRecord(doc)) return null;
  if (def.holder === "root") return doc;
  return isRecord(doc.meta) ? doc.meta : null;
}

/** 設計のファイルの order (無い・数でなければ undefined) */
export function orderOfDoc(def: EntityListDef, doc: unknown): number | undefined {
  const h = holderOf(def, doc);
  const o = h?.order;
  return typeof o === "number" && Number.isFinite(o) ? o : undefined;
}

/** 新しく足す設計の order (いまある最大の次の間隔。無ければ 0)。ほかの設計の order は変えない */
export function nextEntityOrder(orders: Iterable<number | undefined>): number {
  let max: number | null = null;
  for (const o of orders) if (o !== undefined && Number.isFinite(o) && (max === null || o > max)) max = o;
  return max === null ? 0 : Math.floor(max / ENTITY_ORDER_STEP) * ENTITY_ORDER_STEP + ENTITY_ORDER_STEP;
}

// ── 一覧の項目の要約 (backend の一覧の要約と同じ。registrySummaries.ts がここを使う) ──────────

const take = (src: Rec, keys: string[]): Rec => Object.fromEntries(keys.map((k) => [k, src[k]]));
const lengthOf = (v: unknown): number => (Array.isArray(v) ? v.length : 0);
const keyCount = (v: unknown): number => (isRecord(v) ? Object.keys(v).length : 0);

/** 画面に部品を置いたか (見出しだけのときは置いていない) */
export function layoutHasContent(layout: unknown): boolean {
  const nodes = isRecord(layout) && Array.isArray(layout.nodes) ? layout.nodes : [];
  return nodes.length > 1 || nodes.some((n) => isRecord(n) && n.type !== "heading");
}

/** 処理フローの注記の数 (フロー全体 + 工程。入れ子の工程も数える)。画面の processFlowStore の countGroupNotes と同じ数え方 */
export function countProcessFlowNotes(d: Rec): number {
  let count = isRecord(d.authoring) ? lengthOf(d.authoring.notes) : 0;
  const visit = (steps: unknown): void => {
    if (!Array.isArray(steps)) return;
    for (const s of steps) {
      if (!isRecord(s)) continue;
      count += lengthOf(s.notes);
      visit(s.subSteps);
      if (s.kind === "branch") {
        if (Array.isArray(s.branches)) for (const b of s.branches) if (isRecord(b)) visit(b.steps);
        if (isRecord(s.elseBranch)) visit(s.elseBranch.steps);
      }
      if (s.kind === "loop") visit(s.steps);
      if (s.kind === "transactionScope") { visit(s.steps); visit(s.onCommit); visit(s.onRollback); }
    }
  };
  if (Array.isArray(d.actions)) for (const a of d.actions) if (isRecord(a)) visit(a.steps);
  return count;
}

/**
 * 設計のファイルの中身から作る、一覧の項目の要約 (名前なども含む全部)。画面・MCP の保存と同じ項目。一覧に載らない種類は null
 */
export function summaryOfData(listKey: string, d: Rec): Rec | null {
  switch (listKey) {
    case "screens": return { ...take(d, ["name", "updatedAt"]), ...(isRecord(d.layout) ? { hasDesign: layoutHasContent(d.layout) } : {}) };
    case "tables": return { ...take(d, ["name", "physicalName", "category", "maturity", "updatedAt"]), columnCount: lengthOf(d.columns) };
    case "processFlows": {
      const m = isRecord(d.meta) ? d.meta : {};
      return { ...take(m, ["name", "flowType", "screenId", "maturity", "updatedAt"]), actionCount: lengthOf(d.actions), notesCount: countProcessFlowNotes(d) };
    }
    case "views": return take(d, ["name", "physicalName", "maturity", "updatedAt"]);
    case "viewDefinitions": return { ...take(d, ["name", "kind", "sourceTableId", "maturity", "updatedAt"]), columnCount: lengthOf(d.columns) };
    case "sequences": return take(d, ["name", "physicalName", "conventionRef", "maturity", "updatedAt"]);
    // hasDesign は region に gadget を 1 つでも割り当てたか (pageLayoutStore・handlers/pageLayout と同じ判定)
    case "pageLayouts": return { ...take(d, ["name", "maturity", "updatedAt"]), regionCount: lengthOf(d.regions), assignmentCount: keyCount(d.assignments), hasProcessFlow: !!d.processFlowId, hasDesign: keyCount(d.assignments) > 0 };
    default: return null;
  }
}

/** 値の無い欄を落とす */
const compact = (r: Rec): Rec => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined));

/**
 * 設計のファイル 1 つから作る一覧の項目 (no は入らない。並べてから数える)。
 * 一覧で直せる欄 (editable) と、ファイルから作る要約 (更新日時・数など) を持つ。名前が無ければ id
 */
export function entryOfDoc(def: EntityListDef, id: string, doc: Rec): Rec {
  const h = holderOf(def, doc) ?? {};
  const summary = summaryOfData(def.listKey, doc) ?? {};
  return compact({ id, ...take(h, def.editable), ...summary, name: typeof h.name === "string" && h.name ? h.name : id });
}

/** 読んだ設計のファイル 1 つ (backend は覚えた要約を、scripts は読んだ中身を渡す) */
export interface EntityFileEntry {
  id: string;
  /** データフォルダからの相対の道 (例 `screens/cart.json`) */
  file: string;
  /** 読めたときの一覧の項目 (entryOfDoc の返り) */
  entry?: Rec;
  /** 並び (ファイルの order。無ければ undefined) */
  order?: number;
  /** 読めないとき (JSON でない・オブジェクトでない) の理由 */
  error?: string;
}

export type EntityListIssueCode = "file-unreadable" | "both-forms" | "list-only" | "order-overlap";

export interface EntityListIssue {
  severity: "error" | "warning" | "info";
  code: EntityListIssueCode;
  listKey: EntityListKey;
  message: string;
  /** データフォルダからの相対の道 (harmony.json のときは "harmony.json") */
  file: string;
  id?: string;
}

/** 一覧の保存の形の指摘を、点検 (要確認) の指摘の形にする。区分は「設計の一覧の保存」 */
export function entityListStorageDocIssues(issues: readonly EntityListIssue[]): Array<{ severity: "error" | "warning" | "info"; section: string; message: string; detail: string; location: { path: string } }> {
  return issues.map((i) => ({ severity: i.severity, section: "設計の一覧の保存", message: i.message, detail: `[${i.code}] ${i.message}`, location: { path: i.file } }));
}

/** 一覧の項目のうち、読めないファイルの印 (画面が「読めない」と出す。保存の時は無視する) */
export const UNREADABLE_MARK = "unreadable";

/**
 * 1 種類の一覧を、設計のファイル (と、あれば前の形の一覧) から作る。
 * - 並び: 前の形の一覧があればそれを土台に (一覧の順)、一覧に無いファイルを後ろへ order の順 (同じ order・order の無いものは id の文字コードの順、order の無いものは最後)
 * - 読めないファイルは、id を名前にして `unreadable: true` を付けて並べる (ほかの設計は止めない)
 * - 前の形の一覧にだけある行 (ファイルが無い) は、一覧の行の値で残す (前の形の読み方と同じ)
 * - 番号 no は 1..N
 */
export function assembleEntityList(def: EntityListDef, files: readonly EntityFileEntry[], legacy?: readonly unknown[] | null): { list: Rec[]; issues: EntityListIssue[] } {
  const issues: EntityListIssue[] = [];
  const byId = new Map<string, EntityFileEntry>();
  for (const f of files) if (!byId.has(f.id)) byId.set(f.id, f);
  const rowOf = (f: EntityFileEntry): Rec => {
    if (f.entry) return { ...f.entry };
    issues.push({ severity: "error", code: "file-unreadable", listKey: def.listKey, file: f.file, id: f.id, message: `設計のファイル ${f.file} が読めません (${f.error ?? "形が違います"})。一覧には id で出し、ほかの設計は読み続けます` });
    return { id: f.id, name: f.id, [UNREADABLE_MARK]: true };
  };
  const out: Rec[] = [];
  const used = new Set<string>();
  if (legacy && legacy.length) {
    for (const row of legacy) {
      if (!isRecord(row) || typeof row.id !== "string" || used.has(row.id)) continue;
      used.add(row.id);
      const f = byId.get(row.id);
      if (f) {
        // 同じ id は、ファイルの値 (新しい形のあとはファイルが原本。前の枝の古い一覧の値を見せない)。読めないファイルは一覧の行に印を付ける
        out.push(f.entry ? { ...f.entry } : { ...stripNo(row), ...rowOf(f) });
      } else {
        out.push(stripNo(row));
      }
    }
  }
  const rest = files.filter((f) => !used.has(f.id) && byId.get(f.id) === f)
    .sort((a, b) => {
      if (a.order === undefined && b.order !== undefined) return 1;
      if (b.order === undefined && a.order !== undefined) return -1;
      if (a.order !== undefined && b.order !== undefined && a.order !== b.order) return a.order - b.order;
      return compareCodeUnits(a.id, b.id);
    });
  for (const f of rest) { used.add(f.id); out.push(rowOf(f)); }
  // 並びの番号の重なり (#1848。種類ごと。前の形の一覧があるときは一覧の並びで読むので、知らせない)
  if (!legacy || !legacy.length) {
    for (const o of findOrderOverlaps([...byId.values()].map((f) => ({ id: f.id, order: f.order, file: f.file })))) {
      issues.push({ severity: "warning", code: "order-overlap", listKey: def.listKey, file: o.files[1], id: o.ids[1], message: orderOverlapMessage(`設計の一覧 (${ENTITY_LIST_LABELS[def.listKey]})`, o) });
    }
  }
  return { list: out.map((r, i) => ({ ...r, no: i + 1 })), issues };
}

const stripNo = (r: Rec): Rec => { const { no: _no, ...rest } = r; void _no; return rest; };

/**
 * 一覧の行の欄の既定の値 (ファイルに欄が無いときと同じ意味)。画面の用途は、無ければ page。
 * 一覧とファイルを比べるとき、ファイルに無い欄と既定の値は同じとみなす (既定の値をファイルに書き足して差分を出さない)
 */
export const ENTITY_FIELD_DEFAULTS: Partial<Record<EntityListKey, Rec>> = { screens: { purpose: "page" } };

/** 一覧の行の欄の値と、ファイルの値が同じ意味か (既定の値と欄が無いのは同じ) */
export function sameEntityField(listKey: EntityListKey, field: string, a: unknown, b: unknown): boolean {
  const d = ENTITY_FIELD_DEFAULTS[listKey]?.[field];
  const norm = (v: unknown) => (v === undefined && d !== undefined ? d : v);
  return JSON.stringify(norm(a)) === JSON.stringify(norm(b));
}

/** 一覧の項目のうち、設計のファイルから作る欄 (更新日時・数など。backend の DERIVED_SUMMARY_FIELDS と同じ) */
export const ENTITY_DERIVED_FIELDS: Record<EntityListKey, string[]> = {
  screens: ["updatedAt", "hasDesign"],
  tables: ["updatedAt", "columnCount"],
  processFlows: ["updatedAt", "actionCount", "notesCount", "screenId"],
  views: ["updatedAt"],
  viewDefinitions: ["updatedAt", "columnCount"],
  sequences: ["updatedAt"],
  pageLayouts: ["updatedAt", "regionCount", "assignmentCount", "hasProcessFlow", "hasDesign"],
};


/**
 * 一覧を読んだときの写し (読んだときの値) を付ける印。readProject (backend)・loadRawProject (画面) が返す harmony.json の写しに付き、
 * 一覧の保存がこれと比べて「読んだときから変えた欄・並び」だけを設計のファイルへ書く (3 方向の比べ)。
 * Symbol なので JSON (ファイル・WebSocket) には出ない。オブジェクトの展開 (`{ ...project }`) では写る
 */
export const ENTITY_LISTS_BASE = Symbol.for("harmony.entityListsBase");

/**
 * 読んだときの写し (種類 → 行の配列)。行は一覧の項目の写し。
 * 画面の遷移 (screenTransitions) も入れる: harmony.json の保存で、読んだときから変えた遷移だけを書く (#1831。collectionFiles.ts)
 */
export type EntityListsBase = Partial<Record<EntityListKey | "screenTransitions", Rec[]>>;

/** 一覧の写しを取る (読んだときの値として、あとで比べる) */
export function snapshotEntityLists(project: unknown): EntityListsBase {
  const out: EntityListsBase = {};
  if (!isRecord(project) || !isRecord(project.entities)) return out;
  for (const k of ENTITY_LIST_KEYS) {
    const v = project.entities[k];
    // 行は平らな値の集まり (名前・数・印) なので、行ごとの浅い写しで足りる (大きなワークスペースでも読むたびに安い)
    if (Array.isArray(v)) out[k] = v.filter(isRecord).map((r) => ({ ...r }));
  }
  const t = project.entities.screenTransitions;
  if (Array.isArray(t)) out.screenTransitions = t.filter(isRecord).map((r) => ({ ...r }));
  return out;
}

/** harmony.json の写しに付いた、読んだときの写し (無ければ null) */
export function entityListsBaseOf(project: unknown): EntityListsBase | null {
  if (!project || typeof project !== "object") return null;
  const b = (project as Record<symbol, unknown>)[ENTITY_LISTS_BASE];
  return isRecord(b) ? (b as EntityListsBase) : null;
}

/** harmony.json の写しに、読んだときの写しを付ける (同じオブジェクトを返す) */
export function attachEntityListsBase<T>(project: T, base: EntityListsBase | null | undefined): T {
  if (project && typeof project === "object" && base) (project as Record<symbol, unknown>)[ENTITY_LISTS_BASE] = base;
  return project;
}

const sortRows = (rows: readonly unknown[]): Rec[] => rows.filter((r): r is Rec => isRecord(r) && typeof r.id === "string")
  .map((r, i) => ({ r, i }))
  .sort((a, b) => {
    const na = typeof a.r.no === "number" ? a.r.no : Infinity, nb = typeof b.r.no === "number" ? b.r.no : Infinity;
    return na !== nb ? na - nb : a.i - b.i;
  })
  .map((x) => x.r);

const byOrderThenId = (a: EntityFileEntry, b: EntityFileEntry): number => {
  if (a.order === undefined && b.order !== undefined) return 1;
  if (b.order === undefined && a.order !== undefined) return -1;
  if (a.order !== undefined && b.order !== undefined && a.order !== b.order) return a.order - b.order;
  return compareCodeUnits(a.id, b.id);
};

/** 一覧の保存を、設計のファイルへの直しにしたもの */
export interface EntityListWritePlan {
  /** 直す設計のファイルごとの「holder に書く欄」(undefined は消す) と order */
  patches: Array<{ id: string; file: string; fields: Rec; order?: number }>;
  /** 読んだときに無く、この保存で足した行で、ファイルが無いもの (作るかは呼ぶ側が決める) */
  created: Rec[];
  /** 読んだときにはあったのに、ファイルが無くなった行 (ほかの所で消された。作り直さない) */
  vanished: string[];
  /** 読んだときの写しが無いため書かなかった違い (ファイルの値を正とした。知らせる) */
  ignored: Array<{ id: string; field: string; listValue: unknown; fileValue: unknown }>;
  /** 並びを書かなかった (読んだときの写しが無い) */
  orderIgnored: boolean;
}

/**
 * 1 種類の一覧の保存 (前の形の画面・道具が一覧を書く) を、設計のファイルへの直しにする (#1829)。
 * 読んだときの値 (base)・書く値 (incoming)・いまのファイルの値 (current) の 3 つを比べる:
 * - 一覧で直せる欄 (editable) のうち、読んだときの値から変えた欄だけを書く (いまのファイルと同じなら書かない)。
 *   読んだときに無かった行 (この保存で足した行) は、ファイルと違う欄を書く
 * - ファイルから作る欄 (更新日時・数など) は書かない
 * - 並びは、読んだときの並びから変えたときだけ、一覧の順を保つ order を、いまの order をできるだけ残して振る (動いた行だけ)
 * - 読んだときの写しが無い (base が null) ときは、ファイルの値を正として欄も並びも書かず、違いを ignored に返す
 * - 一覧から消えた行は、ファイルを消さない。読めないファイル (entry が無い) の行には書かない
 */
export function planEntityListWrite(
  def: EntityListDef,
  incoming: readonly unknown[],
  current: readonly EntityFileEntry[],
  assignOrders: (ids: readonly string[], cur: Readonly<Record<string, number | undefined>>) => Record<string, number>,
  base: readonly unknown[] | null,
): EntityListWritePlan {
  const cur = new Map(current.map((f) => [f.id, f]));
  const seen = new Set<string>();
  const ordered: Rec[] = [];
  for (const r of sortRows(incoming)) if (!seen.has(r.id as string)) { seen.add(r.id as string); ordered.push(r); }
  const baseRows = base ? sortRows(base) : null;
  const baseById = new Map((baseRows ?? []).map((r) => [r.id as string, r]));
  const missing = ordered.filter((r) => !cur.has(r.id as string));
  // 読んだときにあった行のファイルが無い = ほかの所で消された (古い一覧の保存で作り直さない)。読んだときの写しが無い道は作らない
  const created = baseRows ? missing.filter((r) => !baseById.has(r.id as string)) : [];
  const vanished = missing.filter((r) => !created.includes(r)).map((r) => r.id as string);
  const present = ordered.filter((r) => cur.get(r.id as string)?.entry);
  const sortedCurrent = [...current].filter((f) => f.entry).sort(byOrderThenId);
  const derived = new Set(ENTITY_DERIVED_FIELDS[def.listKey]);
  const ignored: EntityListWritePlan["ignored"] = [];

  // 並び
  const presentIds = present.map((r) => r.id as string);
  let orders: Record<string, number> = {};
  let orderIgnored = false;
  const curSeq = sortedCurrent.map((f) => f.id).filter((id) => seen.has(id));
  const changedFromCurrent = !(curSeq.length === presentIds.length && curSeq.every((id, i) => id === presentIds[i]));
  if (changedFromCurrent) {
    let intended = true;
    if (!baseRows) { intended = false; orderIgnored = true; }
    else {
      // 読んだときの並びと、書く並びを、両方にある行で比べる (足した行・消えた行は比べない)
      const common = presentIds.filter((id) => baseById.has(id));
      const baseSeq = baseRows.map((r) => r.id as string).filter((id) => seen.has(id) && cur.get(id)?.entry);
      intended = !(baseSeq.length === common.length && baseSeq.every((id, i) => id === common[i]))
        || presentIds.some((id) => !baseById.has(id));
    }
    if (intended) {
      const merged: string[] = [];
      const inList = new Set(presentIds);
      let k = 0;
      for (const f of sortedCurrent) {
        if (inList.has(f.id)) { if (k < presentIds.length) merged.push(presentIds[k++]); }
        else merged.push(f.id);
      }
      while (k < presentIds.length) merged.push(presentIds[k++]);
      orders = assignOrders(merged, Object.fromEntries(sortedCurrent.map((f) => [f.id, f.order])));
    }
  }

  const presentById = new Map(present.map((r) => [r.id as string, r]));
  const patches: EntityListWritePlan["patches"] = [];
  for (const f of sortedCurrent) {
    const r = presentById.get(f.id);
    const fields: Rec = {};
    if (r) {
      const e = f.entry!;
      const b = baseById.get(f.id);
      for (const k of def.editable) {
        if (derived.has(k)) continue;
        const inc = r[k];
        if (k === "name" && (inc === undefined || inc === "")) continue;
        if (sameEntityField(def.listKey, k, inc, e[k])) continue;
        // 行に無い欄は違いとみなさない (ファイルの欄を消さない)。消すのは、読んだときにあった値を、この保存で消したときだけ
        if (inc === undefined && (!b || b[k] === undefined)) continue;
        if (!baseRows) { ignored.push({ id: f.id, field: k, listValue: inc, fileValue: e[k] }); continue; }
        // 読んだときから変えていない欄は書かない (いまのファイルが、ほかの人・git の取り込みで変わっていても戻さない)
        if (b && sameEntityField(def.listKey, k, inc, b[k])) continue;
        fields[k] = inc;
      }
    }
    const o = orders[f.id];
    const order = o !== undefined && o !== f.order ? o : undefined;
    if (Object.keys(fields).length || order !== undefined) patches.push({ id: f.id, file: f.file, fields, ...(order !== undefined ? { order } : {}) });
  }
  return { patches, created, vanished, ignored, orderIgnored };
}
