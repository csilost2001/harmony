/**
 * conventionsStorage.ts — 規約の 2 つの保存の形 (catalog.json 1 つ / 1 件 1 ファイル) の読み書きと、移す命令 (#1830)。
 *
 * - 読む: readConventionsStore (形・まとめた全体・指摘)。決まりは shared の mergeConventionsSources (scripts/lib/load-workspace.mjs も同じ)
 * - 書く: writeConventions (全体を受けて、読んだときの全体 base から変えた所だけを書く。新しい形では、変わった規約のファイルだけ)
 * - 鍵: withConventionsLock。規約を読んで・直して・書く手続きは、この鍵の中で 1 本ずつ。鍵を取る前に、保存の形を移す命令を待つ
 * - 移す: migrateConventionsStorage (storageMigration.ts の種類 `conventions`)。既定は予行
 * 仕様: docs/spec/conventions-storage.md
 */
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  CONVENTIONS_CATALOG_FILE, CONVENTIONS_DIR, CONVENTIONS_SPLIT, CONVENTION_EXTENSION_KEY, assignLayoutComponentOrders, catalogEntries, catalogHasEntries,
  caseCollisions, conventionEntryOfFile, conventionNameProblem, conventionsRestOf, encodeConventionName, isBuiltInConventionCategory, isConventionsSplit,
  makeConventionEntryFile, mergeConventionsChange, mergeConventionsSources, planConventionsFiles, stableJson,
  type ConventionEntrySource, type MergedConventions,
} from "@harmony/shared";
import {
  conventionsDir, conventionsFile, conventionsLockContext, ensureDataDirFromRoot, harmonyFile, readJSON, resolveDataRoot, runStorageMigration,
  waitForStorageMigration, withFileLock, withProjectLock, writeJSON, writeJsonText,
} from "./storageCore.js";
import { formatDesignJson, orderForFile, stableSchemaRef } from "./designFileFormat.js";
import { jsonMemberValueText, jsonMemberValueTexts, removeJsonMemberText, setJsonMemberText } from "./jsonTextEdit.js";
import { readFileVersion, unlinkIfExists } from "./writeExpectations.js";
import { harmonyVersion } from "./workspaceFormatGuard.js";
import { BACKUP_DIR } from "./fileBackup.js";
import { REVALIDATE_MS, isWatchedWorkspace, onDesignFileChanged } from "./registrySummaries.js";

type Rec = Record<string, unknown>;
const isRecord = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const same = (a: unknown, b: unknown): boolean => stableJson(a) === stableJson(b);
/** 欄の並びまで同じか (戻すと 1 文字も違わないかの確かめ) */
const sameOrdered = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export const CONVENTIONS_BOTH_FORMS_MARK = "規約が、前の形 (catalog.json の区分) と 1 件 1 ファイルの形の両方にあります";
export class ConventionsBothFormsError extends Error {
  readonly code = "CONVENTIONS_BOTH_FORMS";
  constructor() {
    super(`${CONVENTIONS_BOTH_FORMS_MARK}。どちらに書いても食い違いが増えるため、規約の保存を断りました (読むのは続けられます。何も書いていません)。`
      + "designer__migrate_storage を only: [\"conventions\"]、to: \"split\" (新しい形に片付ける) か to: \"single\" (前の形に戻す)、apply: true で流してから、もう一度保存してください"
      + " (npm run migrate:storage -- <ワークスペース> --only conventions でも同じ。予行で何が起きるかを先に見られます。決まり: docs/spec/conventions-storage.md)");
    this.name = "ConventionsBothFormsError";
  }
}

// ── 印 ─────────────────────────────────────────────────────────────────────

/** harmony.json の状態 (大きさ + 更新時刻) → 規約を分けた形か。状態が変わらないあいだ読み直さない */
const markCache = new Map<string, { sig: string; split: boolean }>();
async function splitMarked(root: string): Promise<boolean> {
  const file = harmonyFile(root);
  let sig: string;
  try { const st = await fs.stat(file); sig = `${st.size}:${st.mtimeMs}:${st.ino}`; } catch { return false; }
  const hit = markCache.get(file);
  if (hit && hit.sig === sig) return hit.split;
  const split = isConventionsSplit(await readJSON<unknown>(file));
  markCache.set(file, { sig, split });
  return split;
}

// ── 読む ───────────────────────────────────────────────────────────────────

/** 1 件のファイルの道 (区分・キーはファイル名にできること。呼ぶ側が conventionNameProblem で確かめる) */
export function conventionEntryFile(dataRoot: string, category: string, key: string): string {
  return path.join(conventionsDir(dataRoot), encodeConventionName(category), `${encodeConventionName(key)}.json`);
}

/** ファイルの状態 → 読んだ中身 (変わったファイルだけ読み直す) */
const fileCache = new Map<string, { sig: string; doc?: unknown; error?: string; text?: string }>();
async function readCached(abs: string): Promise<{ doc?: unknown; error?: string; text?: string } | null> {
  let st;
  try { st = await fs.stat(abs); } catch { fileCache.delete(abs); return null; }
  if (!st.isFile()) return null;
  const sig = `${st.size}:${st.mtimeMs}:${st.ino}`;
  const hit = fileCache.get(abs);
  if (hit && hit.sig === sig) return hit;
  let text: string;
  try { text = await fs.readFile(abs, "utf-8"); } catch (e) { return { error: (e as Error).message }; }
  let out: { doc?: unknown; error?: string; text?: string };
  try { out = { doc: JSON.parse(text), text }; } catch (e) { out = { error: e instanceof Error ? e.message : String(e), text }; }
  fileCache.set(abs, { sig, ...out });
  if (fileCache.size > 20000) fileCache.clear();
  return out;
}

/** 新しい形のフォルダ (conventions/<区分>/) の中の `.json` を読む (隠しファイル・隠しフォルダは読まない) */
async function readEntrySources(dataRoot: string): Promise<ConventionEntrySource[]> {
  const dir = conventionsDir(dataRoot);
  const out: ConventionEntrySource[] = [];
  let dirs: import("node:fs").Dirent[] = [];
  try { dirs = await fs.readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const d of dirs) {
    if (!d.isDirectory() || d.name.startsWith(".")) continue;
    let names: string[] = [];
    try { names = await fs.readdir(path.join(dir, d.name)); } catch { continue; }
    for (const name of names) {
      if (!name.endsWith(".json") || name.startsWith(".")) continue;
      const r = await readCached(path.join(dir, d.name, name));
      if (r) out.push({ dir: d.name, name, ...(r.error !== undefined ? { error: r.error } : { doc: r.doc }) });
    }
  }
  return out;
}

export interface ConventionsStore extends MergedConventions { dataRoot: string }

/**
 * まとめた結果の写し (データフォルダ → 結果)。1 件ずつのファイルが数千あると、全部の状態を見るだけで時間がかかる (#1830 の 8 章)。
 * 規約のフォルダと区分のフォルダの更新時刻 (ファイルを足す・消す・置き換えると変わる) が同じなら、
 * - ファイルの監視が動いているワークスペース: 監視の知らせ・Harmony の書き込みがあるまで使う
 * - 動いていないワークスペース: 5 秒以内なら使う (その場で書き換えるエディタの直しは、5 秒たつと読み直す。一覧の要約の写しと同じ決まり)
 */
interface StoreCache {
  store: ConventionsStore; sig: string; checkedAt: number; version?: string | null;
  /** まとめる前の読んだもの (ファイルの道 → 読んだもの)。Harmony の書き込み・監視の知らせのあったファイルだけを読み直す */
  sources: Map<string, ConventionEntrySource>;
  /** 変わったかもしれないファイル (読み直す) */
  dirty: Set<string>;
  split: boolean;
}
const storeCache = new Map<string, StoreCache>();
/** まとめ直した回数 (中身が変わるたびに増える。点検の写しの鍵 dataSignature が、1 件ずつのファイルを全部調べずに使う) */
let generation = 0;
const storeGeneration = new WeakMap<ConventionsStore, number>();
onDesignFileChanged((abs) => {
  for (const [k, c] of storeCache) if (abs.startsWith(path.join(k, CONVENTIONS_DIR) + path.sep)) c.dirty.add(abs);
});
/** 書いた・消したファイルを読み直す印 (写しは捨てない) */
const markStoreDirty = (dataRoot: string, abs: string): void => { storeCache.get(dataRoot)?.dirty.add(path.resolve(abs)); };
const forgetStore = (dataRoot: string): void => { storeCache.delete(dataRoot); };

/** 規約のフォルダ・catalog.json・区分のフォルダの状態 (ファイルの足す・消す・置き換えで変わる) */
async function folderSignature(dataRoot: string): Promise<string> {
  const dir = conventionsDir(dataRoot);
  const parts: string[] = [];
  const sigOf = async (p: string) => { try { const st = await fs.stat(p); return `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { return "-"; } };
  parts.push(await sigOf(dir), await sigOf(conventionsFile(dataRoot)));
  let dirs: import("node:fs").Dirent[] = [];
  try { dirs = await fs.readdir(dir, { withFileTypes: true }); } catch { /* 無い */ }
  for (const d of dirs) if (d.isDirectory() && !d.name.startsWith(".")) parts.push(`${d.name}=${await sigOf(path.join(dir, d.name))}`);
  return parts.join("|");
}

/** 規約を、いまの保存の形で読んでまとめる (書き込まない。返りは写しの中身なので、直さないこと) */
export async function readConventionsStore(root: string): Promise<ConventionsStore> {
  const dataRoot = await resolveDataRoot(root);
  const split = await splitMarked(root);
  const sig = `${split}|${await folderSignature(dataRoot)}`;
  const hit = storeCache.get(dataRoot);
  const fresh = !!hit && hit.split === split && (isWatchedWorkspace(root) || Date.now() - hit.checkedAt < REVALIDATE_MS);
  if (hit && fresh && hit.sig === sig && hit.dirty.size === 0) return hit.store;
  const catFile = conventionsFile(dataRoot);
  let sources: Map<string, ConventionEntrySource>;
  // 知らせのあったファイルだけを読み直すのは、フォルダの状態が、覚えている状態 (自分が書いたあとの状態) と同じときだけ
  if (hit && fresh && hit.dirty.size > 0 && hit.sig === sig) {
    // 知らせのあったファイルだけを読み直す (Harmony の書き込み・監視の知らせ)。フォルダの更新時刻の違いは、その書き込みのもの
    sources = new Map(hit.sources);
    for (const abs of hit.dirty) {
      if (abs === path.resolve(catFile)) continue;
      const rel = path.relative(conventionsDir(dataRoot), abs).split(path.sep);
      if (rel.length !== 2 || !rel[1].endsWith(".json") || rel.some((x) => x.startsWith("."))) continue;
      const r = await readCached(abs);
      if (r) sources.set(abs, { dir: rel[0], name: rel[1], ...(r.error !== undefined ? { error: r.error } : { doc: r.doc }) });
      else sources.delete(abs);
    }
  } else {
    sources = new Map((await readEntrySources(dataRoot)).map((x) => [path.join(conventionsDir(dataRoot), x.dir, x.name), x]));
  }
  const cat = await readCached(catFile);
  const store = { ...mergeConventionsSources({ split, catalog: cat ? (cat.error !== undefined ? { error: cat.error } : { doc: cat.doc }) : null, files: [...sources.values()] }), dataRoot };
  // 中身が同じか (欄の並びも・指摘も)。並びだけを外で直したとき・指摘が入れ替わったときも、代を進める
  const issuesKey = (x: ConventionsStore) => JSON.stringify(x.issues.map((i) => [i.code, i.file, i.message]));
  const same = hit && JSON.stringify(hit.store.catalog) === JSON.stringify(store.catalog) && hit.store.mode === store.mode && issuesKey(hit.store) === issuesKey(store);
  storeGeneration.set(store, same ? storeGeneration.get(hit!.store)! : ++generation);
  storeCache.set(dataRoot, { store, sig, checkedAt: hit && fresh && hit.dirty.size > 0 && hit.sig === sig ? hit.checkedAt : Date.now(), sources, dirty: new Set(), split });
  return store;
}

/**
 * 点検・設計書の入力の写しの鍵 (dataSignature) に入れる、規約のフォルダの署名。1 件ずつのファイルを全部調べず、まとめた結果の写しの代 (中身が変わると変わる) を返す。
 * 前の形・規約のフォルダが無いときは null (ふつうに 1 件ずつ調べる)
 */
export async function conventionsFolderToken(root: string): Promise<string | null> {
  if (!(await splitMarked(root))) return null;
  const store = await readConventionsStore(root);
  return `conventions#${storeGeneration.get(store) ?? 0}`;
}

/**
 * 規約の全体 (catalog.json の形)。前の形は catalog.json、新しい形は catalog.json と 1 件ずつのファイルをまとめたもの。無ければ null。
 * 前の形では、1 件ずつのフォルダは読まない (今までどおり catalog.json を読むだけ)
 */
export async function readConventionsMerged(root: string): Promise<unknown | null> {
  if (!(await splitMarked(root))) {
    const dataRoot = await resolveDataRoot(root);
    return readJSON<unknown>(conventionsFile(dataRoot));
  }
  const c = (await readConventionsStore(root)).catalog;
  return c === null ? null : structuredClone(c); // 読み出しの写しの中身を、呼ぶ側が直しても写しが変わらないように
}

const sha = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/**
 * 規約の全体の版 (MCP の get_conventions の _version・save_conventions の baseVersion・編集の画面の上書きの確かめ)。
 * 前の形は catalog.json の版 (今までどおり)。新しい形は、まとめた全体の JSON の SHA-256 (どの 1 件のファイルが変わっても変わる)
 */
export async function readConventionsVersion(root: string): Promise<string | null> {
  if (!(await splitMarked(root))) return readFileVersion(conventionsFile(await resolveDataRoot(root)));
  const store = await readConventionsStore(root);
  const hit = storeCache.get(store.dataRoot);
  if (hit && hit.store === store && hit.version !== undefined) return hit.version;
  const v = store.catalog === null ? null : sha(JSON.stringify(store.catalog));
  if (hit && hit.store === store) hit.version = v;
  return v;
}

/** いまが新しい形 (1 件 1 ファイル) か */
export async function isConventionsSplitAt(root: string): Promise<boolean> { return splitMarked(root); }

// ── 鍵 ─────────────────────────────────────────────────────────────────────

/**
 * 規約を読んで・直して・書く手続きを 1 本ずつにする鍵 (形にかかわらず catalog.json の道を鍵にする)。
 * 鍵を取る前に、保存の形を移す命令を待つ (移す命令もこの鍵を取ってから書く。鍵を持ったまま待つと待ち合いになる)。
 * 鍵の中でもう一度呼んでも、取り直さない (同じワークスペースなら、そのまま動かす)
 */
export async function withConventionsLock<T>(root: string, run: () => Promise<T>): Promise<T> {
  const dataRoot = await ensureDataDirFromRoot(root);
  const file = conventionsFile(dataRoot);
  if (conventionsLockContext.getStore() === file) return run();
  await waitForStorageMigration(root);
  return withFileLock(file, () => conventionsLockContext.run(file, run));
}

// ── 書く ───────────────────────────────────────────────────────────────────

/** 1 件のファイルの $schema (いまのファイルが同じスキーマを指していればそのまま、無ければワークスペースの書き方に合わせる) */
function entrySchemaRef(abs: string, incoming?: unknown): string {
  return stableSchemaRef("convention-entry.v3.schema.json", incoming, abs);
}

/** 規約 1 件の値の欄の並びを、規約のスキーマの並びにそろえる (組み込みの区分だけ。拡張の区分は自由な形なのでそのまま) */
function canonicalValue(dataRoot: string, category: string, key: string, value: unknown): unknown {
  if (!isBuiltInConventionCategory(category) || !isRecord(value)) return value;
  const ordered = orderForFile(conventionsFile(dataRoot), { [category]: { [key]: value } }) as Rec;
  return isRecord(ordered[category]) ? (ordered[category] as Rec)[key] : value;
}

export interface ConventionsWriteResult { written: string[]; removed: string[]; form: "single" | "split" }

/**
 * 規約の全体を書く。opts.base は、書く側が読んだときの全体 (画面・道具が読んだ値)。base があれば、base から変えた所だけを書く
 * (ほかの所は、いまの値を残す)。base が無ければ、渡した全体で置き換える (今までどおり)。
 * - 前の形: catalog.json を書く (中身が同じなら書かない)
 * - 新しい形: 変わった規約のファイルだけを書き、無くなった規約のファイルを消す。catalog.json は区分の外の欄が変わったときだけ
 * - 両方の形: 書かずに ConventionsBothFormsError
 */
export async function writeConventions(data: unknown, root: string, opts: { base?: unknown } = {}): Promise<ConventionsWriteResult> {
  return withConventionsLock(root, async () => {
    const dataRoot = await ensureDataDirFromRoot(root);
    const split = await splitMarked(root);
    if (!split) {
      const current = opts.base !== undefined ? await readJSON<unknown>(conventionsFile(dataRoot)) : null;
      const want = mergeConventionsChange(current, opts.base, data);
      const wrote = await writeJSON(conventionsFile(dataRoot), want);
      return { written: wrote ? [`${CONVENTIONS_DIR}/${CONVENTIONS_CATALOG_FILE}`] : [], removed: [], form: "single" };
    }
    const store = await readConventionsStore(root);
    if (store.mode === "both") throw new ConventionsBothFormsError();
    const want = mergeConventionsChange(store.catalog, opts.base, data);
    const plan = planConventionsFiles(store, want);
    if (plan.problems.length) throw new Error(`規約を 1 件 1 ファイルの形で書けません (何も書いていません): ${plan.problems.slice(0, 5).join(" / ")}${plan.problems.length > 5 ? ` ほか ${plan.problems.length - 5} 件` : ""}`);
    const written: string[] = [], removed: string[] = [];
    for (const w of plan.writes) {
      const abs = conventionEntryFile(dataRoot, w.category, w.key);
      const prev = await readJSON<unknown>(abs);
      const doc = makeConventionEntryFile(canonicalValue(dataRoot, w.category, w.key, w.value), w.order, entrySchemaRef(abs, isRecord(prev) ? prev.$schema : undefined));
      if (await writeJSON(abs, doc)) written.push(path.relative(dataRoot, abs).split(path.sep).join("/"));
      // 手で決まりと違う名前で置いたファイル (例: `a b.json`) は、決まりの名前 (`a%20b.json`) で書いたので、前のファイルを消す (同じ規約が 2 つにならない)
      const had = store.fileOf[w.category]?.[w.key];
      if (had && path.join(dataRoot, ...had.split("/")) !== abs) {
        const oldAbs = path.join(dataRoot, ...had.split("/"));
        if (await unlinkIfExists(oldAbs)) removed.push(had);
        markStoreDirty(dataRoot, oldAbs);
      }
    }
    for (const r of plan.removes) {
      const rel = store.fileOf[r.category]?.[r.key];
      if (!rel) continue;
      const abs = path.join(dataRoot, ...rel.split("/"));
      if (await unlinkIfExists(abs)) removed.push(rel);
      markStoreDirty(dataRoot, abs);
      await fs.rmdir(path.dirname(abs)).catch(() => undefined); // 区分のフォルダが空になったら消す (中にファイルがあれば消えない)
    }
    if (plan.rest) {
      if (await writeJSON(conventionsFile(dataRoot), plan.rest)) written.push(`${CONVENTIONS_DIR}/${CONVENTIONS_CATALOG_FILE}`);
    }
    // 書いたあとのフォルダの状態を、自分の書き込みのものとして覚える (次に読むときは、書いたファイルだけを読み直す。
    // ほかで状態が変わっていれば、全部を読み直す)
    const c = storeCache.get(dataRoot);
    if (c) c.sig = `true|${await folderSignature(dataRoot)}`;
    return { written, removed, form: "split" };
  });
}

// ── 移す命令 ───────────────────────────────────────────────────────────────

export type ConventionsStorageTarget = "split" | "single";

/** 前の形と新しい形で違った値 */
export interface ConventionDifference {
  category: string;
  key: string;
  /** catalog.json の値 (無ければ undefined) */
  catalogValue: unknown;
  /** 1 件のファイルの値 (無ければ undefined) */
  fileValue: unknown;
  /** 移したあとに残る値の側 */
  used: "catalog" | "file";
}

export interface ConventionsMigrationReport {
  kind: typeof CONVENTIONS_SPLIT;
  dryRun: boolean;
  to: ConventionsStorageTarget;
  /** いまの形 (single = 前の形 / split = 新しい形 / both = 両方) */
  from: "single" | "split" | "both";
  /** もう望みの形 (何も書かない) */
  noop: boolean;
  /** 書く (書いた) ファイル (データフォルダからの道。harmony.json はワークスペースの根) */
  write: string[];
  /** 消す (消した) ファイル */
  remove: string[];
  /** 両方の形で違った値・片付け忘れのファイルの値 (全部。used の側を残し、もう片方は版の控えに残る) */
  differences: ConventionDifference[];
  /** 実行したとき、使わなかった側を残した保存前の版の場所 */
  backups: Array<{ file: string; place: string }>;
  /** 規約の数 (区分の数・件数) */
  counts: { categories: number; entries: number };
  /** 移せない理由 (あれば、何も書かない) */
  blockers: string[];
}

const backupPlace = (root: string, rel: string): string => `${path.join(root, BACKUP_DIR)} (${rel} の版。designer__list_versions で一覧・restore_version で戻せる)`;

/** 文字列の行の頭の字下げ (空白) を、2 行目から n 文字ずらす (n < 0 は外す。外せない行があれば null) */
function shiftIndent(text: string, n: number): string | null {
  if (n === 0) return text;
  const lines = text.split("\n");
  for (let i = 1; i < lines.length; i++) {
    if (n > 0) lines[i] = " ".repeat(n) + lines[i];
    else {
      if (!lines[i].startsWith(" ".repeat(-n))) return null;
      lines[i] = lines[i].slice(-n);
    }
  }
  return lines.join("\n");
}

/** ファイルのいちばん外の欄の字下げ (見つからなければ 2) */
function unitIndentOf(text: string): number {
  const m = /^\{\s*?\n([ ]+)"/.exec(text);
  return m ? m[1].length : 2;
}

/** 1 件のファイルの文字列。値は catalog.json の中の文字のまま (字下げだけをずらす)。ずらせないときは、ふつうの書き方 */
function entryFileText(schemaRef: string, order: number, value: unknown, valueText: string | null, catalogKeyIndent: number): string {
  const shifted = valueText === null ? null : shiftIndent(valueText, 2 - catalogKeyIndent);
  const body = shifted ?? (shiftIndent(JSON.stringify(value, null, 2), 2) as string);
  return `{\n  "$schema": ${JSON.stringify(schemaRef)},\n  "order": ${JSON.stringify(order)},\n  "value": ${body}\n}\n`;
}

/** harmony.json の印を書く (印の欄だけを差し替える。ほかの欄の文字は変えない) */
async function writeStorageFormat(root: string, mutate: (split: string[]) => string[]): Promise<void> {
  const file = harmonyFile(root);
  const text = await fs.readFile(file, "utf-8");
  const cur = JSON.parse(text) as Rec;
  const sf = isRecord(cur.storageFormat) ? cur.storageFormat : null;
  const names = mutate(sf && Array.isArray(sf.split) ? (sf.split as string[]).filter((x) => typeof x === "string") : []);
  const next: Rec = { ...cur };
  // writtenBy は、印を新しく付けるときだけ今の版にする (ほかの種類がもう分けてあれば、その印の値を残す: 規約を足して外すと 1 文字も違わない)
  const hadSplit = !!sf && Array.isArray(sf.split) && (sf.split as unknown[]).length > 0;
  const writtenBy = hadSplit ? sf!.writtenBy : (harmonyVersion() || undefined);
  if (names.length) next.storageFormat = { ...(sf ?? {}), version: typeof sf?.version === "number" ? sf.version : 1, split: names, ...(writtenBy !== undefined ? { writtenBy } : {}) };
  else delete next.storageFormat;
  let t: string | null;
  if (next.storageFormat === undefined) t = removeJsonMemberText(text, [], "storageFormat");
  else {
    const canon = formatDesignJson(file, next, cur);
    t = setJsonMemberText(text, [], "storageFormat", null, ["schemaVersion", "$schema"], jsonMemberValueText(canon, [], "storageFormat") ?? undefined);
  }
  let ok = false;
  if (t !== null) { try { ok = sameOrdered(JSON.parse(t).storageFormat, next.storageFormat) && same(JSON.parse(t), next); } catch { ok = false; } }
  if (ok && t !== null) await writeJsonText(file, t);
  else await writeJSON(file, next);
  markCache.delete(file);
}

/** 1 件のファイルの中身を、いまのファイルから読み直す (区分 → キー → { value, order, text }) */
async function readFilesFresh(dataRoot: string): Promise<Map<string, Map<string, { value: unknown; order?: number; text?: string }>>> {
  const out = new Map<string, Map<string, { value: unknown; order?: number; text?: string }>>();
  const store = mergeConventionsSources({ split: true, catalog: null, files: await readEntrySources(dataRoot) });
  for (const [c, m] of Object.entries(store.fileValueOf)) {
    const per = new Map<string, { value: unknown; order?: number; text?: string }>();
    for (const [k, v] of Object.entries(m)) {
      const rel = store.fileOf[c][k];
      const r = await readCached(path.join(dataRoot, ...rel.split("/")));
      per.set(k, { value: v, order: store.orderOf[c]?.[k], text: r?.text });
    }
    out.set(c, per);
  }
  return out;
}

/** 移せない理由 (読めないファイル・ファイル名にできない名前・大文字と小文字だけ違う名前・組み込みの区分と同じ名前の拡張の区分) */
function blockersOf(store: MergedConventions, whole: Rec | null): string[] {
  const out: string[] = [];
  for (const i of store.issues) if (i.severity === "error") out.push(`${i.message} (直すか消してから移してください)`);
  if (!whole) return out;
  const ext = whole[CONVENTION_EXTENSION_KEY];
  if (isRecord(ext)) for (const c of Object.keys(ext)) if (isBuiltInConventionCategory(c)) out.push(`拡張の区分「${c}」は、組み込みの区分と同じ名前です (同じフォルダになるので移せません。拡張の区分の名前を変えてください)`);
  const byCat = new Map<string, string[]>();
  for (const e of catalogEntries(whole)) {
    const p = conventionNameProblem(e.category) ?? conventionNameProblem(e.key);
    if (p) out.push(`規約「${e.category}.${e.key}」: ${p}`);
    byCat.set(e.category, [...(byCat.get(e.category) ?? []), encodeConventionName(e.key)]);
  }
  for (const [c, names] of byCat) for (const [a, b] of caseCollisions(names)) out.push(`区分「${c}」のキーのファイル名「${a}」と「${b}」は、大文字と小文字だけが違います (Windows・Mac では同じファイルになるので移せません)`);
  for (const [a, b] of caseCollisions([...byCat.keys()].map(encodeConventionName))) out.push(`区分のフォルダ名「${a}」と「${b}」は、大文字と小文字だけが違います (移せません)`);
  return [...new Set(out)];
}

/**
 * catalog.json の文字列 (区分の外の欄だけの形) に、区分を足して戻す (足す所のほかの文字は変えない)。
 * 区分の並びは want の並び。足せない形 (1 行に詰めた JSON・空のオブジェクトなど) なら null
 */
function restoreCatalogText(restText: string, want: Rec, files: Map<string, Map<string, { text?: string; value: unknown }>>): string | null {
  const unit = unitIndentOf(restText);
  const entryText = (category: string, key: string, value: unknown, depth: number): string => {
    const t = files.get(category)?.get(key)?.text;
    const raw = t ? jsonMemberValueText(t, [], "value") : null;
    const shifted = raw !== null ? shiftIndent(raw, unit * depth - 2) : null;
    return shifted ?? (shiftIndent(JSON.stringify(value, null, unit), unit * depth) as string);
  };
  const boxText = (category: string, box: Rec, depth: number): string => {
    const keys = Object.keys(box);
    if (!keys.length) return "{}";
    const pad = " ".repeat(unit * (depth + 1));
    return `{\n${keys.map((k) => `${pad}${JSON.stringify(k)}: ${entryText(category, k, box[k], depth + 1)}`).join(",\n")}\n${" ".repeat(unit * depth)}}`;
  };
  let text: string | null = restText;
  let rest: Rec;
  try { rest = JSON.parse(restText) as Rec; } catch { return null; }
  const keys = Object.keys(want);
  for (let i = 0; i < keys.length && text !== null; i++) {
    const k = keys[i];
    const v = want[k];
    const prevKeys = keys.slice(0, i).reverse();
    if (k === CONVENTION_EXTENSION_KEY && isRecord(v)) {
      if (!isRecord(rest[k])) {
        const pad = " ".repeat(unit * 2);
        const cats = Object.keys(v);
        const inner = cats.length ? `{\n${cats.map((c) => `${pad}${JSON.stringify(c)}: ${boxText(c, v[c] as Rec, 2)}`).join(",\n")}\n${" ".repeat(unit)}}` : "{}";
        text = setJsonMemberText(text, [], k, null, prevKeys, inner);
      } else {
        const restExt = rest[k] as Rec;
        const cats = Object.keys(v);
        for (let j = 0; j < cats.length && text !== null; j++) {
          const c = cats[j];
          if (isRecord(restExt[c]) && Object.keys(restExt[c] as Rec).length) continue;
          if (isRecord(restExt[c]) && !Object.keys(v[c] as Rec).length) continue;
          text = setJsonMemberText(text, [k], c, null, cats.slice(0, j).reverse(), boxText(c, v[c] as Rec, 2));
        }
      }
      continue;
    }
    if (!isBuiltInConventionCategory(k) || !isRecord(v)) continue;
    if (isRecord(rest[k]) && Object.keys(rest[k] as Rec).length) continue;
    if (isRecord(rest[k]) && !Object.keys(v).length) continue;
    text = setJsonMemberText(text, [], k, null, prevKeys, boxText(k, v, 1));
  }
  return text;
}

/** 全体の規約を、区分とキーで引ける表にする (移す命令の確かめで、件数の 2 乗の探し方をしない) */
function entryIndex(doc: unknown): Map<string, unknown> {
  return new Map(catalogEntries(doc).map((e) => [`${e.category}\u0000${e.key}`, e.value]));
}
const ek = (c: string, k: string): string => `${c}\u0000${k}`;

/** 規約の保存の形の移し替え (to: split = 1 件 1 ファイル / single = catalog.json)。既定は予行 */
export async function migrateConventionsStorage(root: string, to: ConventionsStorageTarget, opts: { apply?: boolean } = {}): Promise<ConventionsMigrationReport> {
  if (to !== "split" && to !== "single") throw new Error(`to は "split" (1 件 1 ファイル) か "single" (catalog.json) です (got ${JSON.stringify(to)})`);
  const apply = opts.apply === true;
  const plan = async (): Promise<{ report: ConventionsMigrationReport; run: () => Promise<void> }> => {
    const dataRoot = await resolveDataRoot(root);
    markCache.delete(harmonyFile(root));
    const split = await splitMarked(root);
    const catalogRel = `${CONVENTIONS_DIR}/${CONVENTIONS_CATALOG_FILE}`;
    const catFile = conventionsFile(dataRoot);
    const catRaw = await fs.readFile(catFile, "utf-8").catch(() => null);
    let catDoc: unknown = null;
    let catError: string | undefined;
    if (catRaw !== null) { try { catDoc = JSON.parse(catRaw); } catch (e) { catError = (e as Error).message; } }
    const sources = await readEntrySources(dataRoot);
    const store = mergeConventionsSources({ split, catalog: catRaw === null ? null : catError !== undefined ? { error: catError } : { doc: catDoc }, files: sources });
    const from = store.mode;
    const report: ConventionsMigrationReport = { kind: CONVENTIONS_SPLIT, dryRun: !apply, to, from, noop: false, write: [], remove: [], differences: [], backups: [], counts: { categories: 0, entries: 0 }, blockers: [] };
    const fileRelOf = (c: string, k: string): string => path.relative(dataRoot, conventionEntryFile(dataRoot, c, k)).split(path.sep).join("/");

    // 移したあとの全体 (前の形: catalog.json。片付け忘れのファイルは捨てる / 新しい形・両方: まとめた全体 (同じ規約はファイルの値))
    const whole: Rec | null = from === "single" ? (isRecord(catDoc) ? catDoc : null) : (store.catalog as Rec | null);
    const wholeIdx = entryIndex(whole), catIdx = entryIndex(catDoc);
    if (from === "single") {
      // 片付け忘れのファイル (前の形へ戻す途中で止まった): catalog.json の値を残す。違う値・catalog.json に無い規約は知らせる
      const leftovers = mergeConventionsSources({ split: true, catalog: null, files: sources });
      for (const i of leftovers.issues) if (i.severity === "error") report.blockers.push(`${i.message} (直すか消してから移してください)`);
      for (const [c, m] of Object.entries(leftovers.fileValueOf)) for (const [k, v] of Object.entries(m)) {
        const has = wholeIdx.has(ek(c, k)), inCat = wholeIdx.get(ek(c, k));
        if (!has || !same(inCat, v)) report.differences.push({ category: c, key: k, catalogValue: inCat, fileValue: v, used: "catalog" });
      }
    } else if (from === "both") {
      for (const i of store.issues.filter((x) => x.code === "both-forms-differ")) {
        const c = i.category!, k = i.key!;
        report.differences.push({ category: c, key: k, catalogValue: catIdx.get(ek(c, k)), fileValue: store.fileValueOf[c]?.[k], used: "file" });
      }
    }
    if (catError !== undefined) report.blockers.push(`${catalogRel} を読めません (${catError})。直してから移してください`);
    report.blockers.push(...blockersOf(store, to === "split" ? whole : null).filter((b) => !report.blockers.includes(b)));
    if (to === "single") for (const i of store.issues) if (i.severity === "error" && !report.blockers.some((b) => b.startsWith(i.message))) report.blockers.push(`${i.message} (直すか消してから移してください)`);
    const entries = catalogEntries(whole);
    report.counts = { categories: new Set(entries.map((e) => e.category)).size, entries: entries.length };

    if (to === "split") {
      if (from === "split") { report.noop = true; return { report, run: async () => undefined }; }
      // 並び: catalog.json の並び (区分の並び → 区分の中の並び) の全体を 1 つの列にして、いまの order をできるだけ残して振る
      const seq = entries.map((e) => `${e.category}\u0000${e.key}`);
      const cur: Record<string, number | undefined> = {};
      if (from === "both") for (const e of entries) cur[`${e.category}\u0000${e.key}`] = store.orderOf[e.category]?.[e.key];
      const orders = assignLayoutComponentOrders(seq, cur);
      const fresh = from === "both" ? await readFilesFresh(dataRoot) : new Map();
      const writes: Array<{ abs: string; rel: string; text: string; value: unknown; order: number; category: string; key: string }> = [];
      const keyIndent = unitIndentOf(catRaw ?? "");
      // 区分ごとに、catalog.json の中の値の文字を 1 回で引く (1 件ずつ探すと、件数 × ファイルの長さになる)
      const textsByCat = new Map<string, Map<string, string>>();
      const valueTextsOf = (ext: boolean, category: string): Map<string, string> => {
        const k = `${ext ? 1 : 0}\u0000${category}`;
        let m = textsByCat.get(k);
        if (!m) { m = (catRaw !== null ? jsonMemberValueTexts(catRaw, ext ? [CONVENTION_EXTENSION_KEY, category] : [category]) : null) ?? new Map(); textsByCat.set(k, m); }
        return m;
      };
      for (const e of entries) {
        const abs = conventionEntryFile(dataRoot, e.category, e.key);
        const rel = fileRelOf(e.category, e.key);
        const order = orders[`${e.category}\u0000${e.key}`];
        const had = fresh.get(e.category)?.get(e.key);
        // もう同じ値・同じ並びで、決まりの名前のファイルにある規約は書かない (決まりと違う名前のファイルは、決まりの名前で書き直して、前のファイルを消す)
        if (had && same(had.value, e.value) && had.order === order && store.fileOf[e.category]?.[e.key] === rel) continue;
        // 値の文字: catalog.json にあればその文字 (ファイルにしか無ければファイルの文字)。字下げだけをずらす
        const fromCatalog = catRaw !== null && catIdx.has(ek(e.category, e.key)) && same(catIdx.get(ek(e.category, e.key)), e.value)
          ? (valueTextsOf(e.ext, e.category).get(e.key) ?? null) : null;
        const fromFile = had?.text ? jsonMemberValueText(had.text, [], "value") : null;
        const text = fromCatalog !== null
          ? entryFileText(entrySchemaRef(abs), order, e.value, fromCatalog, keyIndent * (e.ext ? 3 : 2))
          : entryFileText(entrySchemaRef(abs), order, e.value, fromFile, 2);
        writes.push({ abs, rel, text, value: e.value, order, category: e.category, key: e.key });
        report.write.push(rel);
      }
      // 片付け忘れ・全体に無いファイルは消す
      const removes: string[] = [];
      const wantRels = new Set(entries.map((e) => fileRelOf(e.category, e.key)));
      for (const s of sources) {
        const rel = `${CONVENTIONS_DIR}/${s.dir}/${s.name}`;
        if (!wantRels.has(rel)) removes.push(rel);
      }
      report.remove.push(...removes);
      report.write.push("harmony.json");
      const restDoc = conventionsRestOf(whole);
      if (whole && catalogHasEntries(catDoc)) report.write.push(catalogRel);
      const run = async () => {
        // (1) 1 件ずつのファイルを書く (catalog.json はまだ前の形のまま。ここで止まっても前の形として読める)
        for (const w of writes) {
          await fs.mkdir(path.dirname(w.abs), { recursive: true });
          let ok = false;
          try { const d = JSON.parse(w.text) as Rec; ok = sameOrdered(d.value, w.value) && d.order === w.order; } catch { ok = false; }
          if (ok) await writeJsonText(w.abs, w.text);
          else await writeJSON(w.abs, makeConventionEntryFile(w.value, w.order, entrySchemaRef(w.abs)));
        }
        for (const rel of removes) {
          const abs = path.join(dataRoot, ...rel.split("/"));
          await unlinkIfExists(abs);
          await fs.rmdir(path.dirname(abs)).catch(() => undefined);
        }
        // (2) 読み直して、ファイルの規約が全体と同じ (値・区分の中の並び) かを確かめる
        const after = await readFilesFresh(dataRoot);
        for (const e of entries) {
          const got = after.get(e.category)?.get(e.key);
          if (!got || !sameOrdered(got.value, e.value)) throw new Error(`規約「${e.category}.${e.key}」をファイルに書いたあと、読み直した値が違いました (ほかの書き込みが入ったかもしれません)。catalog.json はまだ前の形のままです。もう一度流してください`);
        }
        const check = mergeConventionsSources({ split: true, catalog: { doc: restDoc }, files: await readEntrySources(dataRoot) });
        if (!same(check.catalog ?? {}, whole ?? {})) {
          throw new Error("規約を 1 件 1 ファイルに書いたあと、まとめ直した全体が前の全体と違いました。catalog.json はまだ前の形のままです。もう一度流してください");
        }
        // (3) 印に conventions を足す (ここで止まると両方の形: 読めて、もう一度流すと片付く)
        await writeStorageFormat(root, (names) => [...names.filter((x) => x !== CONVENTIONS_SPLIT), CONVENTIONS_SPLIT]);
        // (4) catalog.json から中身のある区分を外す (外す欄のほかの文字は変えない)
        if (catRaw !== null && catalogHasEntries(catDoc)) {
          const nowText = await fs.readFile(catFile, "utf-8");
          const nowDoc = JSON.parse(nowText) as Rec;
          const restNow = conventionsRestOf(nowDoc);
          let t: string | null = nowText;
          for (const [k, v] of Object.entries(nowDoc)) {
            if (t === null) break;
            if (isBuiltInConventionCategory(k) && isRecord(v) && Object.keys(v).length) t = removeJsonMemberText(t, [], k);
            else if (k === CONVENTION_EXTENSION_KEY && isRecord(v)) {
              if (!(k in restNow)) t = removeJsonMemberText(t, [], k);
              else for (const [c, box] of Object.entries(v)) if (t !== null && isRecord(box) && Object.keys(box).length) t = removeJsonMemberText(t, [k], c);
            }
          }
          let ok = false;
          if (t !== null) { try { ok = sameOrdered(JSON.parse(t), restNow); } catch { ok = false; } }
          if (ok && t !== null) await writeJsonText(catFile, t);
          else await writeJSON(catFile, restNow);
          if (report.differences.some((d) => d.used === "file")) report.backups.push({ file: catalogRel, place: backupPlace(root, `${path.basename(dataRoot)}/${catalogRel}`) });
        }
        if (report.differences.some((d) => d.used === "catalog")) report.backups.push({ file: `${CONVENTIONS_DIR}/`, place: backupPlace(root, `${path.basename(dataRoot)}/${CONVENTIONS_DIR}/<区分>/<キー>.json`) });
      };
      return { report, run };
    }

    // to === "single"
    if (from === "single" && !store.hasFiles) { report.noop = true; return { report, run: async () => undefined }; }
    if (from !== "single") {
      // 規約が 1 件も無く catalog.json も無いワークスペースでは、catalog.json を作らない (印を外すだけ)
      if (whole !== null) report.write.push(catalogRel);
      report.write.push("harmony.json");
    }
    for (const s of sources) report.remove.push(`${CONVENTIONS_DIR}/${s.dir}/${s.name}`);
    const run = async () => {
      if (from !== "single") {
        // (1) まとめた全体を catalog.json に書く (区分を足す所のほかの文字は変えない)。ここで止まると両方の形 (読める)
        if (whole !== null) {
          const files = await readFilesFresh(dataRoot);
          const nowText = await fs.readFile(catFile, "utf-8").catch(() => null);
          const want = whole;
          let t: string | null = null;
          if (nowText !== null && !catalogHasEntries(JSON.parse(nowText))) t = restoreCatalogText(nowText, want, files);
          let ok = false;
          if (t !== null) { try { ok = sameOrdered(JSON.parse(t), want); } catch { ok = false; } }
          if (ok && t !== null) await writeJsonText(catFile, t);
          else await writeJSON(catFile, want);
        }
        // (2) 印から conventions を外す
        await writeStorageFormat(root, (names) => names.filter((x) => x !== CONVENTIONS_SPLIT));
      }
      // (3) 1 件ずつのファイルと区分のフォルダを消す (消す直前の内容は版に残る)
      const back = entryIndex(await readJSON<unknown>(catFile));
      if (from !== "single") {
        for (const e of entries) {
          const got = back.get(ek(e.category, e.key));
          if (!back.has(ek(e.category, e.key)) || !same(got, e.value)) throw new Error(`規約「${e.category}.${e.key}」を catalog.json に書いたあと、読み直した値が違いました。1 件ずつのファイルは消していません。もう一度流してください`);
        }
      }
      for (const s of sources) {
        const abs = path.join(conventionsDir(dataRoot), s.dir, s.name);
        await unlinkIfExists(abs);
      }
      for (const d of new Set(sources.map((s) => s.dir))) await fs.rmdir(path.join(conventionsDir(dataRoot), d)).catch(() => undefined);
      if (report.differences.some((d) => d.used === "file")) report.backups.push({ file: catalogRel, place: backupPlace(root, `${path.basename(dataRoot)}/${catalogRel}`) });
    };
    return { report, run };
  };

  const first = await plan();
  if (first.report.noop || first.report.blockers.length || !apply) return first.report;
  // 実行: 一覧の鍵 → ほかの書き込みを待たせる印 → 規約の鍵 の順に取り、もう一度計画して (待つあいだの変化を入れる) 書く
  return withProjectLock(root, () => runStorageMigration(root, async () => {
    const dataRoot = await ensureDataDirFromRoot(root);
    const file = conventionsFile(dataRoot);
    return withFileLock(file, () => conventionsLockContext.run(file, async () => {
      const p = await plan();
      if (p.report.noop || p.report.blockers.length) return { ...p.report, dryRun: false };
      try { await p.run(); } finally { markCache.delete(harmonyFile(root)); forgetStore(dataRoot); }
      return { ...p.report, dryRun: false };
    }));
  }));
}

/** 1 件の規約の値 (区分・キー)。全体から取り出す。無ければ undefined */
export function conventionEntryValue(doc: unknown, category: string, key: string): unknown {
  return catalogEntries(doc).find((e) => e.category === category && e.key === key)?.value;
}

/** 試験用: 読み出しの写しを忘れる */
export function clearConventionsCache(): void { fileCache.clear(); markCache.clear(); storeCache.clear(); }

export { conventionEntryOfFile };
