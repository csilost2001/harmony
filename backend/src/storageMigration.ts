/**
 * storageMigration.ts — 保存の形を、種類を選んでまとめて移す命令 (#1829)。既定は予行。
 *
 * 種類:
 * - `entity-lists`: 設計の一覧 (7 種類) を harmony.json に持たず、各設計のファイルから作る形 (この課題。仕様 docs/spec/entity-lists-from-files.md 4 章)
 * - `layout-components`: 独自部品の 1 件 1 ファイル (#1801。projectStorageLayoutComponents.ts の migrateLayoutComponentsStorage)
 * - `conventions`: 規約の 1 件 1 ファイル (#1830。conventionsStorage.ts の migrateConventionsStorage。仕様 docs/spec/conventions-storage.md)
 * - `screen-transitions`・`screen-flow-positions`・`er-layout`: 画面の遷移・画面フローの配置・ER 図の配置の 1 件 1 ファイル
 *   (#1831。collectionStorage.ts の migrateCollectionStorage。仕様 docs/spec/diagram-layout-storage.md)
 * - `approvals`・`review-comments`・`generation` (運用の記録)・`design-check` (点検の設定)・`extension-*` 5 つ (拡張) の 1 件 1 ファイル
 *   (#1832。同じ migrateCollectionStorage。仕様 docs/spec/records-storage.md)。まとめの名前 ops-records・extensions でも選べる
 * 後の課題は、ここに種類を足す。
 *
 * 一覧の移し方 (どこで止まっても失わない):
 * - → 新しい形: (1) 各設計のファイルに前の一覧の並びを保つ order を書く (一覧にだけある画面は画面のファイルを作る。画面の一覧でしか直せない欄は一覧の値を書く)
 *   (2) 読み直して、作った一覧が前の一覧と同じかを確かめる (3) harmony.json から一覧を外し、印に entity-lists を足す (1 回の置き換え)
 * - → 前の形: (1) 設計のファイルから作った一覧を harmony.json に書き、印から entity-lists を外す (2) 設計のファイルから order を外す
 * 移すあいだ、同じワークスペースへのほかの書き込みは、移し終わるまで待つ (60 秒を越えたら断る。storageCore の runStorageMigration)。
 */
import fs from "node:fs/promises";
import path from "node:path";
import {
  ENTITY_LISTS_SPLIT, ENTITY_LIST_DEFS, ENTITY_DERIVED_FIELDS, assembleEntityList, sameEntityField, assignLayoutComponentOrders, caseCollisions, hasLegacyEntityLists, holderOf,
  isEntityListsSplit, withoutEntityLists, type EntityFileEntry, type EntityListDef,
} from "@harmony/shared";
import { harmonyFile, readJSON, resolveDataRoot, runStorageMigration, withProjectLock, writeJSON, writeJsonText } from "./storageCore.js";
import { jsonMemberValueText, removeJsonMemberText, setJsonMemberText } from "./jsonTextEdit.js";
import { formatDesignJson } from "./designFileFormat.js";
import { entityFileEntries } from "./registrySummaries.js";
import { harmonyVersion } from "./workspaceFormatGuard.js";
import { BACKUP_DIR } from "./fileBackup.js";
import { migrateLayoutComponentsStorage, type LayoutComponentsMigrationReport } from "./projectStorageLayoutComponents.js";
import { isValidSafeName } from "./security/idValidator.js";
import { migrateConventionsStorage, type ConventionsMigrationReport } from "./conventionsStorage.js";
import { migrateCollectionStorage, type CollectionMigrationReport } from "./collectionStorage.js";
import { COLLECTION_SPLIT_GROUPS, collectionSplitDef } from "@harmony/shared";

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** 移す命令が知っている種類 (この順に移す) */
export const STORAGE_KINDS = [
  "layout-components", ENTITY_LISTS_SPLIT, "conventions", "screen-transitions", "screen-flow-positions", "er-layout",
  "approvals", "review-comments", "generation", "design-check",
  "extension-steps", "extension-field-types", "extension-triggers", "extension-db-operations", "extension-response-types",
] as const;
/** 移す命令で、まとめて選べる名前 (only に書ける。→ 種類。shared の COLLECTION_SPLIT_GROUPS) */
export const STORAGE_KIND_GROUPS: Readonly<Record<string, readonly StorageKind[]>> = COLLECTION_SPLIT_GROUPS as Readonly<Record<string, readonly StorageKind[]>>;
export type StorageKind = (typeof STORAGE_KINDS)[number];
export type StorageTarget = "split" | "single";

/** 一覧とファイルで違った値 (使った側・使わなかった側) */
export interface EntityListDifference {
  /** 一覧の種類 (screens など) */
  listKey: string;
  id: string;
  field: string;
  listValue: unknown;
  fileValue: unknown;
  /** 移したあとに残る値の側 */
  used: "list" | "file";
}

export interface EntityListsMigrationReport {
  kind: typeof ENTITY_LISTS_SPLIT;
  dryRun: boolean;
  to: StorageTarget;
  /** いまの形 (single = 前の形 / split = 新しい形 / both = 両方) */
  from: "single" | "split" | "both";
  /** もう望みの形 (何も書かない) */
  noop: boolean;
  /** 書く (書いた) 設計のファイル (データフォルダからの道) と harmony.json */
  write: string[];
  /** 作る (作った) 設計のファイル (一覧にだけあった画面) */
  create: string[];
  /** 一覧とファイルで違った値 (全部。used の側を残し、もう片方は版の控えに残る) */
  differences: EntityListDifference[];
  /** 実行したとき、使わなかった側を残した保存前の版の場所 (.harmony-backups。designer__list_versions / restore_version で戻せる) */
  backups: Array<{ file: string; place: string }>;
  /** 設計の数 (種類 → 件数) */
  counts: Record<string, number>;
  /**
   * 移すと番号 (No) が変わる設計の数 (種類 → 件数。変わらない種類は入らない)。並びは同じで、前の形の一覧の番号に欠番・重なりがあると、
   * 新しい形では並びの順に 1..N と数え直すので、その後ろの番号が詰まる (設計書・画面の No が変わって見える)
   */
  renumbered: Record<string, number>;
  /** 移せない理由 (あれば、何も書かない) */
  blockers: string[];
}

export interface StorageMigrationReport {
  dryRun: boolean;
  to: StorageTarget;
  kinds: StorageKind[];
  results: Array<(EntityListsMigrationReport | ConventionsMigrationReport | CollectionMigrationReport | (LayoutComponentsMigrationReport & { kind: "layout-components" })) & MigrationFileCounts>;
  /** どれか 1 つでも移せない理由があれば true (何も書いていない) */
  blocked: boolean;
  /** ファイルの名前の一覧を、先頭の数件だけにしたか (listFiles: true で全部) */
  filesTruncated?: boolean;
  /** 移す前に人が確かめること (設計のファイルを直に読むアプリ・道具)。新しい形へ移すものがあるときだけ */
  notices: string[];
}

/** 種類ごとの、分けられて中身が動くファイル (直に読むアプリ・道具が、移すと黙って空を読むことがある) */
const SPLIT_SOURCE_FILES: Record<StorageKind, string> = {
  [ENTITY_LISTS_SPLIT]: "harmony.json の entities (画面・テーブルなど 7 種類の一覧)",
  "layout-components": "layout-components.json",
  conventions: "conventions/catalog.json の区分",
  // 画面の遷移は、業務のアプリが画面の移り先として直に読むことがある (読み方の見本は手引きの 0 章。#1831)
  "screen-transitions": "harmony.json の entities.screenTransitions (画面の遷移)",
  "screen-flow-positions": "screen-flow-positions.json の positions・transitions (画面フローの配置)",
  "er-layout": "er-layout.json の positions・logicalRelations (ER 図の配置)",
  // 生成の記録は、作り直しの判断の道具が直に読むことがある (読み方の見本は手引きの 0 章。#1832)
  approvals: "approvals.json の items (承認)",
  "review-comments": "review-comments.json の threads (レビューのコメント)",
  generation: "generation.json の outputs (生成の記録)",
  "design-check": "design-check.json の suppressions・rules (点検の抑制・独自ルール)",
  "extension-steps": "extensions/steps.json の steps (拡張の工程の種類)",
  "extension-field-types": "extensions/field-types.json の fieldTypes (拡張の項目の型)",
  "extension-triggers": "extensions/triggers.json の triggers (拡張のきっかけ)",
  "extension-db-operations": "extensions/db-operations.json の dbOperations (拡張の DB 操作)",
  "extension-response-types": "extensions/response-types.json の responseTypes (拡張の応答の型)",
};
function directReaderNotices(to: StorageTarget, results: StorageMigrationReport["results"]): string[] {
  const files = to === "split" ? results.filter((r) => !r.noop).map((r) => SPLIT_SOURCE_FILES[r.kind]) : [];
  return files.length
    ? [`${files.join("・")} を直に読むアプリや道具があれば、移す前に、新しい形も読めるように直してください。直さないと、エラーにならずに空を読むことがあります。探し方と読み方の見本: docs/user-guide/storage-migration.md 0 章 (MCP の道具・Harmony の書き出しの命令は、どちらの形も読めます)`]
    : [];
}

/** 書く・作る・消すファイルの数 (名前の一覧を先頭の数件にしたときも、全部の数) */
export interface MigrationFileCounts { fileCounts?: { write: number; create?: number; remove?: number } }

/** 返りの既定で並べるファイルの名前の数 (種類ごと・一覧ごと)。全部は listFiles: true */
export const MIGRATION_FILES_SHOWN = 5;

/** 画面の一覧で直す欄 (画面フロー・画面の一覧の改名・種別・URL・まとまり・ページレイアウト・用途。名前は画面の設計の保存でファイルから写るが、あとから画面フローで改名すると一覧にだけ入る)。移すときは一覧の値を残す */
const SCREEN_LIST_WINS = new Set(["name", "kind", "path", "groupId", "pageLayoutId", "purpose"]);

const backupPlace = (root: string, rel: string): string => `${path.join(root, BACKUP_DIR)} (${rel} の版。designer__list_versions で一覧・restore_version で戻せる)`;

/**
 * harmony.json を、印 (storageFormat) と 7 種類の一覧だけを差し替えて書く (ほかの欄の文字は変えない。古い書き方のファイルでも、差分は移した所だけ)。
 * 差し替えた文字列が、書きたい中身と同じ意味にならないとき (形の違うファイル) は、ふつうの書き方で書く
 */
async function writeHarmonyMinimal(root: string, next: Rec): Promise<void> {
  const file = harmonyFile(root);
  const text = await fs.readFile(file, "utf-8");
  const canon = formatDesignJson(file, next, JSON.parse(text));
  let t: string | null = text;
  const step = (f: (x: string) => string | null): void => { if (t !== null) t = f(t); };
  if (next.storageFormat === undefined) step((x) => removeJsonMemberText(x, [], "storageFormat"));
  else step((x) => setJsonMemberText(x, [], "storageFormat", null, ["schemaVersion", "$schema"], jsonMemberValueText(canon, [], "storageFormat") ?? undefined));
  const nextEntities = isRecord(next.entities) ? next.entities : null;
  const order = ["screens", "tables", "processFlows", "views", "viewDefinitions", "sequences", "screenGroups", "screenTransitions", "pageLayouts"];
  if (nextEntities && t !== null && jsonMemberValueText(t, [], "entities") === null) {
    step((x) => setJsonMemberText(x, [], "entities", null, ["extensionsApplied", "meta", "dataDir"], jsonMemberValueText(canon, [], "entities") ?? undefined));
  } else {
    for (const key of ENTITY_LIST_DEFS.map((d) => d.listKey)) {
      if (!nextEntities || nextEntities[key] === undefined) step((x) => removeJsonMemberText(x, ["entities"], key));
      else {
        const before = order.slice(0, order.indexOf(key)).reverse();
        step((x) => setJsonMemberText(x, ["entities"], key, null, before, jsonMemberValueText(canon, ["entities"], key) ?? undefined));
      }
    }
    if (!nextEntities) step((x) => removeJsonMemberText(x, [], "entities"));
  }
  let same = false;
  if (t !== null) { try { same = formatDesignJson(file, JSON.parse(t)) === formatDesignJson(file, next); } catch { same = false; } }
  if (t !== null && same) await writeJsonText(file, t);
  else await writeJSON(file, next);
}

async function freshEntries(root: string, dataRoot: string): Promise<Record<string, EntityFileEntry[]>> {
  return entityFileEntries(root, dataRoot);
}

/** process-flows/ と actions/ の両方にある処理フロー (同じ id のファイルが 2 つ) */
async function duplicateFlowFiles(dataRoot: string): Promise<string[]> {
  const names = async (d: string) => new Set((await fs.readdir(path.join(dataRoot, d)).catch(() => [] as string[])).filter((n) => n.endsWith(".json") && !n.startsWith(".")));
  const a = await names("process-flows"), b = await names("actions");
  return [...a].filter((n) => b.has(n)).map((n) => n.slice(0, -5));
}

/** 一覧を持たない形の移し替え (to: split / single)。既定は予行 */
export async function migrateEntityListsStorage(root: string, to: StorageTarget, opts: { apply?: boolean } = {}): Promise<EntityListsMigrationReport> {
  if (to !== "split" && to !== "single") throw new Error(`to は "split" (一覧を持たない形) か "single" (前の形) です (got ${JSON.stringify(to)})`);
  const apply = opts.apply === true;
  const dataRoot = await resolveDataRoot(root);
  const plan = async (): Promise<{ report: EntityListsMigrationReport; run: () => Promise<void> }> => {
    const raw = await readJSON<Rec>(harmonyFile(root));
    if (!isRecord(raw)) throw new Error(`harmony.json が読めません: ${harmonyFile(root)}`);
    const split = isEntityListsSplit(raw);
    const legacy = hasLegacyEntityLists(raw);
    const from = split ? (legacy ? "both" : "split") : "single";
    const files = await freshEntries(root, dataRoot);
    const report: EntityListsMigrationReport = { kind: ENTITY_LISTS_SPLIT, dryRun: !apply, to, from, noop: false, write: [], create: [], differences: [], backups: [], counts: {}, renumbered: {}, blockers: [] };
    const anyOrder = ENTITY_LIST_DEFS.some((d) => (files[d.listKey] ?? []).some((f) => f.order !== undefined));
    // 移せないもの
    for (const def of ENTITY_LIST_DEFS) {
      const fes = files[def.listKey] ?? [];
      for (const f of fes) if (f.error) report.blockers.push(`設計のファイル ${f.file} が読めません (${f.error})。直すか消してから移してください`);
      for (const f of fes) if (!isValidSafeName(f.id)) report.blockers.push(`設計のファイル ${f.file} の名前は、id にできません`);
      for (const [a, b] of caseCollisions(fes.map((f) => f.id))) report.blockers.push(`${def.listKey} の「${a}」と「${b}」は、大文字と小文字だけが違います (Windows・Mac で同じファイルになる)`);
    }
    for (const id of await duplicateFlowFiles(dataRoot)) report.blockers.push(`処理フロー「${id}」のファイルが process-flows/ と actions/ の 2 つにあります。片方を消してから移してください`);

    const entities = isRecord(raw.entities) ? raw.entities : {};
    if (to === "split") {
      if (split && !legacy && ENTITY_LIST_DEFS.every((d) => (files[d.listKey] ?? []).every((f) => f.order !== undefined))) report.noop = true;
      // 各種類の並び (前の一覧を土台に、一覧に無いファイルを order の順で後ろへ) と、ファイルへ書く欄
      const writes = new Map<string, { def: EntityListDef; fields: Rec; order: number }>();
      const creates: Rec[] = [];
      for (const def of ENTITY_LIST_DEFS) {
        const fes = files[def.listKey] ?? [];
        const legacyList = Array.isArray(entities[def.listKey]) ? (entities[def.listKey] as unknown[]) : [];
        const { list } = assembleEntityList(def, fes, legacyList);
        report.counts[def.listKey] = list.length;
        // 番号が変わる設計 (前の一覧の no と、新しい形で数える 1..N が違う)
        const noOf = new Map(legacyList.filter(isRecord).map((r) => [r.id as string, r.no]));
        const renumbered = list.filter((r, i) => typeof noOf.get(r.id as string) === "number" && noOf.get(r.id as string) !== i + 1).length;
        if (renumbered) report.renumbered[def.listKey] = renumbered;
        const byFile = new Map(fes.map((f) => [f.id, f]));
        const legacyById = new Map(legacyList.filter(isRecord).map((r) => [r.id as string, r]));
        const ids = list.map((r) => r.id as string);
        for (const id of ids) {
          if (byFile.has(id)) continue;
          if (def.listKey === "screens") creates.push(legacyById.get(id) ?? { id });
          else report.blockers.push(`${def.listKey} の一覧の行「${id}」には設計のファイルがありません (一覧の修理 designer__repair_registry で外すか、設計を保存してから移してください)`);
        }
        const orders = assignLayoutComponentOrders(ids, Object.fromEntries(ids.map((id) => [id, byFile.get(id)?.order])));
        for (const id of ids) {
          const f = byFile.get(id);
          if (!f || !f.entry) continue;
          const row = legacyById.get(id);
          const fields: Rec = {};
          if (row) {
            for (const k of def.editable) {
              if (ENTITY_DERIVED_FIELDS[def.listKey].includes(k) || !(k in row)) continue; // 一覧に無い欄は違いとみなさない
              const lv = row[k], fv = f.entry[k];
              // 既定の値 (画面の用途 page) とファイルに欄が無いのは同じ (既定の値をファイルに書き足さない)
              if (sameEntityField(def.listKey, k, lv, fv)) continue;
              // 画面の一覧でしか直せなかった欄は一覧の値。ほかはファイルの値 (原本はファイル。一覧の修理と同じ決まり)。
              // 両方の形から移し直すとき (from: both) は、画面もファイルの値: 新しい形のあとは画面フローの直しもファイルに書かれるので、
              // 取り込みで戻った前の枝の一覧の値は古い
              const used = from === "single" && def.listKey === "screens" && SCREEN_LIST_WINS.has(k) ? "list" : "file";
              report.differences.push({ listKey: def.listKey, id, field: k, listValue: lv, fileValue: fv, used });
              if (used === "list") fields[k] = lv;
            }
          }
          if (Object.keys(fields).length || orders[id] !== f.order) writes.set(`${def.listKey}/${id}`, { def, fields, order: orders[id] });
          if (Object.keys(fields).length || orders[id] !== f.order) report.write.push(f.file);
        }
      }
      for (const c of creates) report.create.push(`screens/${String(c.id)}.json`);
      if (!report.noop && (!split || legacy)) report.write.push("harmony.json");
      const run = async () => {
        // (1) 一覧にだけある画面のファイルを作り、各設計のファイルに order (と画面の一覧の値) を書く
        const { createScreenFromListRow } = await import("./projectStorage.js");
        for (const c of creates) await createScreenFromListRow(root, c);
        const after1 = await freshEntries(root, dataRoot);
        for (const def of ENTITY_LIST_DEFS) {
          const fes = after1[def.listKey] ?? [];
          const legacyList = Array.isArray(entities[def.listKey]) ? (entities[def.listKey] as unknown[]) : [];
          const ids = assembleEntityList(def, fes, legacyList).list.map((r) => r.id as string);
          const byFile = new Map(fes.map((f) => [f.id, f]));
          const orders = assignLayoutComponentOrders(ids, Object.fromEntries(ids.map((id) => [id, byFile.get(id)?.order])));
          for (const id of ids) {
            const f = byFile.get(id);
            if (!f) continue;
            const w = writes.get(`${def.listKey}/${id}`);
            const order = orders[id];
            if (!w && order === f.order) continue;
            const abs = path.join(dataRoot, f.file);
            const text = await fs.readFile(abs, "utf-8").catch(() => null);
            const doc = text === null ? null : (JSON.parse(text) as unknown);
            const holder = holderOf(def, doc);
            if (!isRecord(doc) || !holder || text === null) throw new Error(`設計のファイル ${f.file} を読み直せませんでした。harmony.json はまだ前の形のままです`);
            // 並びだけなら、order の 1 行だけを足す (ほかの文字は変えない。古い書き方のファイルでも差分が 1 行)
            const edited = w && Object.keys(w.fields).length ? null : setJsonMemberText(text, def.holder === "meta" ? ["meta"] : [], "order", order, ["name", "id"]);
            if (edited !== null) await writeJsonText(abs, edited);
            else {
              if (w) for (const [k, v] of Object.entries(w.fields)) { if (v === undefined) delete holder[k]; else holder[k] = v; }
              holder.order = order;
              await writeJSON(abs, doc);
            }
            if (w && Object.keys(w.fields).length) report.backups.push({ file: f.file, place: backupPlace(root, `${path.basename(dataRoot)}/${f.file}`) });
          }
        }
        // (2) 読み直して、作った一覧が前の一覧と同じ (id・並び・一覧の値) かを確かめる
        const after = await freshEntries(root, dataRoot);
        for (const def of ENTITY_LIST_DEFS) {
          const legacyList = Array.isArray(entities[def.listKey]) ? (entities[def.listKey] as unknown[]) : [];
          const want = assembleEntityList(def, after[def.listKey] ?? [], legacyList).list.map((r) => r.id);
          const got = assembleEntityList(def, after[def.listKey] ?? [], null).list.map((r) => r.id);
          if (!same(want, got)) throw new Error(`${def.listKey} の並びを設計のファイルに書いたあと、読み直した並びが前の一覧と違いました (ほかの書き込みが入ったかもしれません)。harmony.json はまだ前の形のままです。もう一度流してください`);
        }
        // (3) harmony.json から一覧を外し、印に entity-lists を足す
        const cur = await readJSON<Rec>(harmonyFile(root));
        if (!isRecord(cur)) throw new Error("harmony.json を読み直せませんでした");
        const next = withoutEntityLists(cur) as Rec;
        const sf = isRecord(cur.storageFormat) ? cur.storageFormat : { version: 1 };
        const splitNames = Array.isArray(sf.split) ? (sf.split as string[]).filter((x) => x !== ENTITY_LISTS_SPLIT) : [];
        next.storageFormat = { ...sf, version: typeof sf.version === "number" ? sf.version : 1, split: [...splitNames, ENTITY_LISTS_SPLIT], ...(harmonyVersion() ? { writtenBy: harmonyVersion() } : {}) };
        await writeHarmonyMinimal(root, next);
        if (report.differences.some((d) => d.used === "file")) report.backups.push({ file: "harmony.json", place: backupPlace(root, "harmony.json") });
      };
      return { report, run };
    }

    // to === "single"
    if (!split && !anyOrder) report.noop = true;
    const lists: Record<string, Rec[]> = {};
    for (const def of ENTITY_LIST_DEFS) {
      const fes = files[def.listKey] ?? [];
      const legacyList = legacy && Array.isArray(entities[def.listKey]) ? (entities[def.listKey] as unknown[]) : (!split && Array.isArray(entities[def.listKey]) ? (entities[def.listKey] as unknown[]) : null);
      lists[def.listKey] = assembleEntityList(def, fes, legacyList).list;
      report.counts[def.listKey] = lists[def.listKey].length;
      for (const f of fes) if (f.order !== undefined) report.write.push(f.file);
    }
    if (split) report.write.unshift("harmony.json");
    const run = async () => {
      // (1) 一覧を harmony.json に書き、印から entity-lists を外す (前の形のときは一覧はそのまま)
      if (split) {
        const cur = await readJSON<Rec>(harmonyFile(root));
        if (!isRecord(cur)) throw new Error("harmony.json を読み直せませんでした");
        const next: Rec = { ...cur, entities: { ...(isRecord(cur.entities) ? cur.entities : {}), ...lists } };
        const sf = isRecord(cur.storageFormat) ? cur.storageFormat : null;
        const rest = sf && Array.isArray(sf.split) ? (sf.split as string[]).filter((x) => x !== ENTITY_LISTS_SPLIT) : [];
        if (sf && rest.length) next.storageFormat = { ...sf, split: rest };
        else delete next.storageFormat;
        await writeHarmonyMinimal(root, next);
      }
      // (2) 設計のファイルから order を外す
      const after = await freshEntries(root, dataRoot);
      for (const def of ENTITY_LIST_DEFS) {
        for (const f of after[def.listKey] ?? []) {
          if (f.order === undefined) continue;
          const abs = path.join(dataRoot, f.file);
          const text = await fs.readFile(abs, "utf-8").catch(() => null);
          if (text === null) continue;
          // order の 1 行だけを消す (ほかの文字は変えない)
          const edited = removeJsonMemberText(text, def.holder === "meta" ? ["meta"] : [], "order");
          if (edited !== null) { await writeJsonText(abs, edited); continue; }
          const doc = JSON.parse(text) as unknown;
          const holder = holderOf(def, doc);
          if (!isRecord(doc) || !holder) continue;
          delete holder.order;
          await writeJSON(abs, doc);
        }
      }
    };
    return { report, run };
  };

  const first = await plan();
  if (first.report.noop || first.report.blockers.length || !apply) return first.report;
  // 実行: 一覧を書く手続きの鍵を取ってから、ほかの書き込みを待たせる印を立て (鍵を持ったまま待つ書き込みが無いように、この順)、
  // もう一度計画して (鍵を待つあいだの変化を入れる) 書く
  return withProjectLock(root, () => runStorageMigration(root, async () => {
    const p = await plan();
    if (p.report.noop || p.report.blockers.length) return p.report;
    await p.run();
    return p.report;
  }));
}

/** 種類を選んで保存の形を移す (既定は全部の種類・予行)。どれか 1 つでも移せない理由があれば、どれも書かない。
 * 返りのファイルの名前の一覧 (write・create・remove) は、既定では種類ごとに先頭の MIGRATION_FILES_SHOWN 件だけ (数は fileCounts)。全部は opts.listFiles */
export async function migrateStorage(root: string, to: StorageTarget, opts: { apply?: boolean; only?: readonly string[]; listFiles?: boolean } = {}): Promise<StorageMigrationReport> {
  if (to !== "split" && to !== "single") throw new Error(`to は "split" か "single" です (got ${JSON.stringify(to)})`);
  // まとめの名前 (ops-records・extensions) は、その種類に開く
  const only = opts.only && opts.only.length ? opts.only.flatMap((k) => STORAGE_KIND_GROUPS[k] ?? [k]) : STORAGE_KINDS;
  const unknown = only.filter((k) => !(STORAGE_KINDS as readonly string[]).includes(k));
  if (unknown.length) throw new Error(`知らない種類です: ${unknown.join(", ")} (使える種類: ${STORAGE_KINDS.join(", ")}。まとめの名前: ${Object.entries(STORAGE_KIND_GROUPS).map(([g, ks]) => `${g} (= ${ks.join("・")})`).join("、")})`);
  const kinds = STORAGE_KINDS.filter((k) => only.includes(k));
  const apply = opts.apply === true;
  const one = async (k: StorageKind, doApply: boolean): Promise<StorageMigrationReport["results"][number]> => {
    if (k === "layout-components") return { ...(await migrateLayoutComponentsStorage(root, to, { apply: doApply })), kind: "layout-components" };
    if (k === "conventions") return migrateConventionsStorage(root, to, { apply: doApply });
    if (k === ENTITY_LISTS_SPLIT) return migrateEntityListsStorage(root, to, { apply: doApply });
    return migrateCollectionStorage(collectionSplitDef(k)!, root, to, { apply: doApply });
  };
  const finish = (r: StorageMigrationReport): StorageMigrationReport => (opts.listFiles ? r : trimFileLists(r));
  // まず全部を予行し、どれかに移せない理由があれば、どれも書かない
  const dry: StorageMigrationReport["results"] = [];
  for (const k of kinds) dry.push(await one(k, false));
  const blocked = dry.some((r) => r.blockers.length > 0);
  const notices = directReaderNotices(to, dry);
  if (!apply || blocked) return finish({ dryRun: true, to, kinds, results: dry, blocked, notices });
  const results: StorageMigrationReport["results"] = [];
  for (const k of kinds) results.push(await one(k, true));
  return finish({ dryRun: false, to, kinds, results, blocked: results.some((r) => r.blockers.length > 0), notices });
}

/** 返りのファイルの名前の一覧を、種類ごとに先頭の数件だけにする (数は fileCounts に残す)。件数・番号が変わる数・違う値・移せない理由はそのまま */
function trimFileLists(r: StorageMigrationReport): StorageMigrationReport {
  let truncated = false;
  const results = r.results.map((x) => {
    const y = { ...x } as Rec & typeof x;
    const counts: { write: number; create?: number; remove?: number } = { write: x.write.length };
    for (const key of ["write", "create", "remove"] as const) {
      const list = (x as unknown as Record<string, unknown>)[key];
      if (!Array.isArray(list)) continue;
      if (key !== "write") counts[key] = list.length;
      if (list.length > MIGRATION_FILES_SHOWN) {
        (y as Rec)[key] = [...list.slice(0, MIGRATION_FILES_SHOWN), `… ほか ${list.length - MIGRATION_FILES_SHOWN} ファイル (全部は MCP の listFiles: true・コマンドの --list-files)`];
        truncated = true;
      }
    }
    return { ...y, fileCounts: counts };
  });
  return { ...r, results, ...(truncated ? { filesTruncated: true } : {}) };
}
