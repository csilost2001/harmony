/**
 * registryFiles.ts — 設計の一覧 (7 種類) を、各設計のファイルから作る・一覧の保存を設計のファイルへの直しにする (#1829)。
 *
 * - 読む: 一覧を持たない形 (印の split に entity-lists) の harmony.json を読むとき、7 種類の一覧を設計のファイルから作って入れる
 *   (synthesizeEntityLists。readProject が呼ぶ)。読んだときの写しを印 (ENTITY_LISTS_BASE) で付ける
 * - 書く: harmony.json を書くとき (writeJSON)、一覧の直しのうち「読んだときから変えた欄・並び」を設計のファイルへ書く
 *   (prepareHarmonyWrite)。新しい形では harmony.json に一覧を書かない。前の形でも、変えた欄は設計のファイルにも書く
 *   (画面フロー・画面の一覧での改名などが、画面の保存で戻らないように)
 * - 設計のファイルを書くとき (writeJSON)、新しい形では order を残す・振る (prepareEntityFileWrite)
 *
 * storageCore.ts の writeJSON から動的に読み込む (循環させない)。決まりの純関数は shared の entityLists.ts。
 * 仕様: docs/spec/entity-lists-from-files.md
 */
import fs from "node:fs/promises";
import path from "node:path";
import {
  ENTITY_LIST_DEFS, assembleEntityList, assignLayoutComponentOrders, attachEntityListsBase, entityListsBaseOf, hasLegacyEntityLists, holderOf,
  isEntityListsSplit, nextEntityOrder, planEntityListWrite, snapshotEntityLists, withoutEntityLists,
  type EntityFileEntry, type EntityListDef, type EntityListIssue, type EntityListsBase,
} from "@harmony/shared";
import { entityFileEntries } from "./registrySummaries.js";
import { findWorkspaceRoot, workspaceStorageStateAt } from "./workspaceFormatGuard.js";
import { logWarn } from "./serverLog.js";

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);

/** 両方の形があるときの断り (文に必ず入る言葉。画面・AI が見分ける) */
export const ENTITY_LISTS_BOTH_FORMS_MARK = "設計の一覧が harmony.json と各設計のファイルの両方にあります";
export class EntityListsBothFormsError extends Error {
  readonly code = "ENTITY_LISTS_BOTH_FORMS";
  constructor(where: string) {
    super(`${ENTITY_LISTS_BOTH_FORMS_MARK} (${where})。どちらに書いても食い違いが増えるため、保存・削除を断りました (読むのは続けられます)。`
      + "designer__migrate_storage を to: \"split\" (新しい形に片付ける) か to: \"single\" (前の形に戻す) と apply: true で流してから、もう一度保存してください"
      + " (npm run migrate:storage でも同じ。予行で何が起きるかを先に見られます。決まり: docs/spec/entity-lists-from-files.md 2.1)");
    this.name = "EntityListsBothFormsError";
  }
}

// ── 移す命令の最中 ─────────────────────────────────────────────────────────────

/** 移す命令が動いているワークスペース (root → 移す命令の印と、終わりを待つ約束)。そのあいだ、ほかの書き込みは終わるまで待つ */
const migrating = new Map<string, { token: symbol; done: Promise<void>; finish: () => void }>();
export function migrationTokenOf(root: string): symbol | undefined { return migrating.get(path.resolve(root))?.token; }
export function beginMigration(root: string): symbol {
  const key = path.resolve(root);
  if (migrating.has(key)) throw new Error(`このワークスペース (${root}) は、いま保存の形を移している最中です。終わってから、もう一度流してください`);
  const token = Symbol("migration");
  let finish = (): void => undefined;
  const done = new Promise<void>((r) => { finish = r; });
  migrating.set(key, { token, done, finish });
  return token;
}
export function endMigration(root: string, token: symbol): void {
  const key = path.resolve(root);
  const m = migrating.get(key);
  if (m?.token === token) { migrating.delete(key); m.finish(); }
}
/**
 * 書き込みの前 (ファイルの鍵を取る前) に呼ぶ: そのファイルのワークスペースで保存の形を移している最中なら、終わるまで待つ。
 * harmony.json と、7 種類の設計のフォルダのファイルだけを見る (呼ぶ側が道で先に見分ける)
 */
export async function waitForMigrationBeforeWrite(filePath: string, inMigration: boolean): Promise<void> {
  if (inMigration || migrating.size === 0) return;
  const root = path.basename(filePath) === "harmony.json" ? path.dirname(filePath) : await findWorkspaceRoot(filePath);
  if (root) await waitIfMigrating(root, inMigration);
}

/** 移す命令の最中のほかの書き込みが、終わるまで待つ長さ。越えたら断る (書かない) */
export const MIGRATION_WAIT_MS = 60_000;
export const MIGRATING_MARK = "保存の形を移している最中です";

// ── 読む ───────────────────────────────────────────────────────────────────────

/** 読めないファイルの更新時刻 (一覧の項目の必須の欄 updatedAt に入れる) */
type FileEntryWithMtime = EntityFileEntry & { mtime?: string };

/**
 * 一覧を持たない形の harmony.json に、7 種類の一覧を設計のファイルから作って入れた写しを返す (書き込まない)。
 * 前の形のときは、そのまま返す。両方の形があるときは、前の形の一覧を土台にする (shared の assembleEntityList)
 */
export async function synthesizeEntityLists(project: unknown, root: string, dataRoot: string): Promise<{ project: unknown; issues: EntityListIssue[] }> {
  if (!isRecord(project) || !isEntityListsSplit(project)) return { project, issues: [] };
  const files = await entityFileEntries(root, dataRoot);
  const legacy = hasLegacyEntityLists(project);
  const entities: Rec = isRecord(project.entities) ? { ...project.entities } : {};
  const issues: EntityListIssue[] = [];
  for (const def of ENTITY_LIST_DEFS) {
    const fes = (files[def.listKey] ?? []) as FileEntryWithMtime[];
    const legacyList = legacy && Array.isArray(entities[def.listKey]) ? (entities[def.listKey] as unknown[]) : null;
    const r = assembleEntityList(def, fes, legacyList);
    // 読めないファイルの行には、ファイルの更新時刻を入れる (一覧の項目の必須の欄)
    const mtimeOf = new Map(fes.filter((f) => f.mtime).map((f) => [f.id, f.mtime!]));
    entities[def.listKey] = r.list.map((row) => (row.unreadable && !row.updatedAt && mtimeOf.has(row.id as string) ? { ...row, updatedAt: mtimeOf.get(row.id as string) } : row));
    issues.push(...r.issues);
  }
  if (legacy) {
    issues.push({
      severity: "warning", code: "both-forms", listKey: "screens", file: "harmony.json",
      message: `${ENTITY_LISTS_BOTH_FORMS_MARK}。読むのは続けますが、一覧の保存と、画面・テーブル・処理フローなどの保存・削除を断ります。designer__migrate_storage (to と apply: true) を流すと片付きます`,
    });
  }
  const out: Rec = { ...project, entities };
  attachEntityListsBase(out, snapshotEntityLists(out));
  return { project: out, issues };
}

// ── 書く: harmony.json ─────────────────────────────────────────────────────────

/** 書かずに捨てた違いと、知らせ (ログ・返り) */
export interface EntityListsWriteReport { written: string[]; created: string[]; warnings: string[] }

const now = (): string => new Date().toISOString();

async function readJsonFile(abs: string): Promise<unknown> {
  try { return JSON.parse(await fs.readFile(abs, "utf-8")); } catch { return null; }
}

/** 一覧の行から、画面のファイルを作る (前の形の「画面の実体が無いときの既定の画面」と同じ中身。projectStorage の buildDefaultScreenEntity) */
type ScreenFactory = (row: Rec) => Promise<void>;

/**
 * 一覧の直しを、設計のファイルへ書く。split = 新しい形 (欄・並び・一覧にだけある画面のファイルを作る) / single = 前の形 (欄だけ)。
 * 読んだときの写し (base) と比べて、変えた欄・並びだけを書く。写しが無い道は書かず、違いを warnings に返す
 */
export async function writeEntityListsThrough(
  root: string, dataRoot: string, project: Rec, base: EntityListsBase | null, mode: "split" | "single",
  writeJSON: (file: string, data: unknown) => Promise<boolean>, makeScreen: ScreenFactory | null,
): Promise<EntityListsWriteReport> {
  const report: EntityListsWriteReport = { written: [], created: [], warnings: [] };
  if (!isRecord(project.entities)) return report;
  if (mode === "single" && !base) return report; // 前の形で、読んだときの写しが無い道は、今までどおり一覧だけを書く
  let files = await entityFileEntries(root, dataRoot);
  // 新しい形: この保存で足した画面の行 (ファイルが無い) の画面のファイルを先に作る。作ったあとで並びを決める (足した位置に並ぶ)
  if (mode === "split" && makeScreen && Array.isArray(project.entities.screens)) {
    const def = ENTITY_LIST_DEFS.find((d) => d.listKey === "screens")!;
    const plan = planEntityListWrite(def, project.entities.screens, files.screens ?? [], assignLayoutComponentOrders, base ? (base.screens ?? []) : null);
    for (const row of plan.created) { await makeScreen(row); report.created.push(`screens/${String(row.id)}.json`); }
    if (plan.created.length) files = await entityFileEntries(root, dataRoot);
  }
  for (const def of ENTITY_LIST_DEFS) {
    const incoming = project.entities[def.listKey];
    if (!Array.isArray(incoming)) continue;
    const cur = files[def.listKey] ?? [];
    const plan = planEntityListWrite(def, incoming, cur, assignLayoutComponentOrders, base ? (base[def.listKey] ?? []) : null);
    for (const p of plan.patches) {
      const order = mode === "split" ? p.order : undefined;
      if (!Object.keys(p.fields).length && order === undefined) continue;
      const abs = path.join(dataRoot, p.file);
      const doc = await readJsonFile(abs);
      const holder = holderOf(def, doc);
      if (!isRecord(doc) || !holder) continue;
      for (const [k, v] of Object.entries(p.fields)) { if (v === undefined || v === null) delete holder[k]; else holder[k] = v; }
      if (order !== undefined) holder.order = order;
      // 一覧で直した欄は設計の直し (更新日時を進める)。並びだけの直しは進めない
      if (Object.keys(p.fields).length) holder.updatedAt = now();
      if (await writeJSON(abs, doc)) report.written.push(p.file);
    }
    if (mode === "split") {
      for (const row of plan.created) {
        report.warnings.push(`${def.listKey} の行「${String(row.id)}」は設計のファイルが無いため、一覧に載せられません (設計を保存すると一覧に出ます)`);
      }
      for (const id of plan.vanished) report.warnings.push(`${def.listKey} の「${id}」は、読んだあとでほかの所で消されたため、作り直しません`);
    }
    if (plan.ignored.length) {
      report.warnings.push(`${def.listKey}: 読んだときの一覧が分からないため、設計のファイルの値を正として、次の違いを書きませんでした: `
        + plan.ignored.slice(0, 10).map((x) => `${x.id}.${x.field} (一覧 ${JSON.stringify(x.listValue)} / ファイル ${JSON.stringify(x.fileValue)})`).join("、")
        + (plan.ignored.length > 10 ? ` ほか ${plan.ignored.length - 10} 件` : ""));
    }
    if (plan.orderIgnored && mode === "split") report.warnings.push(`${def.listKey}: 読んだときの一覧が分からないため、並びの違いを書きませんでした (設計のファイルの order のまま)`);
  }
  if (report.warnings.length) logWarn("storage", `一覧の保存 (${root}): ${report.warnings.join(" / ")}`);
  return report;
}

/**
 * 移す命令の最中のほかの書き込み (harmony.json と 7 種類の設計のファイル) は、移し終わるまで待つ (移したあとの形で書く)。
 * MIGRATION_WAIT_MS を越えたら断る (書かない)。移す命令は、一覧を書く手続きの鍵を取ってから印を立て、印を下ろしてから鍵を放すので、
 * 鍵を持ったまま待つ書き込みは無い (待ち合いにならない)
 */
async function waitIfMigrating(root: string, inMigration: boolean, insideFileLock = false): Promise<void> {
  if (inMigration) return;
  const m = migrating.get(path.resolve(root));
  if (!m) return;
  // ファイルの鍵の中 (writeJSON の中) で、鍵を取ったあとに移し始めたとき: 待つと、移す命令がこのファイルの鍵を待つので、待たずに断る
  if (insideFileLock) throw new Error(`${MIGRATING_MARK} (${root})。保存を断りました (いまの内容は書いていません)。もう一度保存してください`);
  let timer: NodeJS.Timeout | undefined;
  const timedOut = await Promise.race([
    m.done.then(() => false),
    new Promise<boolean>((r) => { timer = setTimeout(() => r(true), MIGRATION_WAIT_MS); }),
  ]);
  if (timer) clearTimeout(timer);
  if (timedOut) throw new Error(`${MIGRATING_MARK} (${root})。${MIGRATION_WAIT_MS / 1000} 秒待っても終わらないため、保存を断りました (いまの内容は書いていません)。終わってから、もう一度保存してください`);
}

/** 最後の一覧の保存の知らせ (返りに載せる)。harmony.json の道 → 知らせ */
const lastReports = new Map<string, EntityListsWriteReport>();
export function takeEntityListsWriteReport(root: string): EntityListsWriteReport | null {
  const file = path.resolve(root, "harmony.json");
  const r = lastReports.get(file) ?? null;
  lastReports.delete(file);
  return r;
}

/**
 * harmony.json を書く直前 (writeJSON の鍵の中) に呼ぶ。
 * - 印 (storageFormat) は、移す命令のほかは、いまのファイルの値を残す (渡された印は使わない)
 * - 両方の形がディスクにあれば断る (移す命令のほか)
 * - 一覧の直しを設計のファイルへ書き、新しい形なら一覧を外した中身を返す
 */
export async function prepareHarmonyWrite(
  filePath: string, next: unknown, prev: unknown, original: unknown, inMigration: boolean,
  writeJSON: (file: string, data: unknown) => Promise<boolean>, makeScreen: ScreenFactory | null,
): Promise<unknown> {
  const root = path.dirname(filePath);
  await waitIfMigrating(root, inMigration, true); // writeJSON の鍵の中 (待つのは鍵の前の waitForMigrationBeforeWrite)
  if (!isRecord(next)) return next;
  let out: Rec = next;
  if (!inMigration && isRecord(prev)) {
    if (JSON.stringify(prev.storageFormat) !== JSON.stringify(out.storageFormat)) {
      out = { ...out };
      if (prev.storageFormat === undefined) delete out.storageFormat; else out.storageFormat = prev.storageFormat;
    }
    if (isEntityListsSplit(prev) && hasLegacyEntityLists(prev)) throw new EntityListsBothFormsError(filePath);
  }
  if (inMigration) return out; // 移す命令は、自分で設計のファイルを書いてから harmony.json を書く
  const split = isEntityListsSplit(out);
  const base = entityListsBaseOf(original) ?? entityListsBaseOf(next);
  // 前の形で、読んだときから一覧で直せる欄が 1 つも変わっていなければ、設計のファイルは見ない (並べ替え・足す・消すだけの保存を軽くする)
  const needed = split || (base !== null && hasEditableChanges(out, base));
  if (isRecord(out.entities) && needed && typeof out.dataDir === "string" && out.dataDir) {
    const dataRoot = path.join(root, out.dataDir);
    const report = await writeEntityListsThrough(root, dataRoot, out, base, split ? "split" : "single", writeJSON, makeScreen);
    lastReports.set(path.resolve(filePath), report);
    // 前の形: 一覧の行も 3 方向で決める。読んだときから変えていない欄は、いまの一覧 (ディスク) の値を残す (古い一覧で、ほかの人の直しを戻さない)
    if (!split && base && isRecord(prev)) out = keepUnchangedListFields(out, prev, base);
  }
  return split ? withoutEntityLists(out) : out;
}

/** 一覧の行の、一覧で直せる欄のうち、読んだときの値から変わったものがあるか (読んだときに無かった行は数えない) */
function hasEditableChanges(next: Rec, base: EntityListsBase): boolean {
  if (!isRecord(next.entities)) return false;
  for (const def of ENTITY_LIST_DEFS) {
    const list = next.entities[def.listKey];
    const baseList = base[def.listKey];
    if (!Array.isArray(list) || !Array.isArray(baseList)) continue;
    const byId = new Map(baseList.filter(isRecord).map((r) => [r.id, r]));
    for (const row of list) {
      if (!isRecord(row)) continue;
      const b = byId.get(row.id);
      if (b && def.editable.some((k) => JSON.stringify(row[k]) !== JSON.stringify(b[k]))) return true;
    }
  }
  return false;
}

/** 前の形の一覧の保存: 行の一覧で直せる欄のうち、読んだときの値と同じもの (この保存で変えていない欄) は、いまの一覧の値にする */
function keepUnchangedListFields(next: Rec, prev: Rec, base: EntityListsBase): Rec {
  if (!isRecord(next.entities) || !isRecord(prev.entities)) return next;
  let entities: Rec | null = null;
  for (const def of ENTITY_LIST_DEFS) {
    const list = next.entities[def.listKey];
    const prevList = prev.entities[def.listKey];
    const baseList = base[def.listKey];
    if (!Array.isArray(list) || !Array.isArray(prevList) || !Array.isArray(baseList)) continue;
    const prevById = new Map(prevList.filter(isRecord).map((r) => [r.id, r]));
    const baseById = new Map(baseList.filter(isRecord).map((r) => [r.id, r]));
    let changed = false;
    const out = list.map((row) => {
      if (!isRecord(row)) return row;
      const p = prevById.get(row.id), b = baseById.get(row.id);
      if (!p || !b) return row;
      let copy: Rec | null = null;
      for (const k of def.editable) {
        if (JSON.stringify(row[k]) !== JSON.stringify(b[k])) continue; // この保存で変えた欄は、渡された値
        if (JSON.stringify(row[k]) === JSON.stringify(p[k])) continue;
        copy ??= { ...row };
        if (p[k] === undefined) delete copy[k]; else copy[k] = p[k];
      }
      if (copy) { changed = true; return copy; }
      return row;
    });
    if (changed) { entities ??= { ...next.entities }; entities[def.listKey] = out; }
  }
  return entities ? { ...next, entities } : next;
}

// ── 書く: 設計のファイル ───────────────────────────────────────────────────────

/** 道が 7 種類の設計のファイル (`<データフォルダ>/<種類のフォルダ>/<id>.json`) なら、その種類と id */
export function entityFileOf(dataRoot: string, filePath: string): { def: EntityListDef; id: string } | null {
  const rel = path.relative(dataRoot, filePath);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  const parts = rel.split(path.sep);
  if (parts.length !== 2) return null;
  const [dir, name] = parts;
  if (!name.endsWith(".json") || name.startsWith(".") || name.endsWith(".design.json")) return null;
  const def = ENTITY_LIST_DEFS.find((d) => d.dirs.includes(dir));
  return def ? { def, id: name.slice(0, -5) } : null;
}

/** ワークスペースの、7 種類の設計のファイルを消す・書く前の守り (両方の形・移す命令の最中) */
export async function assertEntityFileWritable(filePath: string, inMigration: boolean, insideFileLock = false): Promise<{ root: string; dataRoot: string; def: EntityListDef; id: string; split: boolean } | null> {
  const root = await findWorkspaceRoot(filePath);
  if (!root) return null;
  const state = await workspaceStorageStateAt(root);
  if (!state?.dataDir) return null;
  const dataRoot = path.join(root, state.dataDir);
  const hit = entityFileOf(dataRoot, path.resolve(filePath));
  if (!hit) return null;
  await waitIfMigrating(root, inMigration, insideFileLock);
  if (!inMigration && state.entityListsSplit && state.legacyEntityLists) throw new EntityListsBothFormsError(path.join(root, "harmony.json"));
  return { root, dataRoot, ...hit, split: state.entityListsSplit };
}

/**
 * 設計のファイルを書く直前 (writeJSON の鍵の中) に呼ぶ。新しい形のワークスペースの 7 種類の設計で、中身に order が無ければ、
 * いまのファイルの order を残す (無ければ、その種類のいまの最大の次の 10 の倍数を振る)。返りは書く中身
 */
export async function prepareEntityFileWrite(filePath: string, next: unknown, prev: unknown, inMigration: boolean): Promise<unknown> {
  const t = await assertEntityFileWritable(filePath, inMigration, true);
  if (!t || !t.split || inMigration) return next;
  const h = holderOf(t.def, next);
  if (!h || (typeof h.order === "number" && Number.isFinite(h.order))) return next;
  const prevOrder = holderOf(t.def, prev)?.order;
  let order: number;
  if (typeof prevOrder === "number" && Number.isFinite(prevOrder)) order = prevOrder;
  else {
    const files = await entityFileEntries(t.root, t.dataRoot);
    order = nextEntityOrder((files[t.def.listKey] ?? []).filter((f) => f.id !== t.id).map((f) => f.order));
  }
  const copy = JSON.parse(JSON.stringify(next)) as Rec;
  const ch = holderOf(t.def, copy)!;
  // order は名前の隣 (欄の並びはスキーマの並びで書き方がそろえる)
  ch.order = order;
  return copy;
}

