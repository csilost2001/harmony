/**
 * projectStorageLayoutComponents.ts
 * プロジェクト独自部品の読み書き・使用箇所の検索・削除・保存の形の移し替え。
 * #1611 で projectStorage.ts から分けた (外から見える export は projectStorage.ts が再 export する)。
 *
 * 保存の形は 2 つ (#1801。決まりの本体は shared の layoutComponentStorage.ts):
 * - 前の形: `<データフォルダ>/layout-components.json` に全部
 * - 新しい形: `<データフォルダ>/layout-components/<部品の id>.json` に 1 件ずつ (並びは order)
 * どちらで書くかは、ワークスペースにある形で決まる (前の形のファイルだけがあれば前の形。それ以外 = フォルダがある・どちらも無い は新しい形)。
 * 前の形のワークスペースを勝手に移さない (移すのは移す命令だけ)。
 * 両方あるとき (移しかけ) は、読めるが、保存・削除は断る。
 * 仕様: docs/spec/layout-components.md「保存の形」
 */
import fs from "fs/promises";
import path from "path";
import {
  LAYOUT_COMPONENTS_DIR, LAYOUT_COMPONENTS_FILE, assignLayoutComponentOrders, caseCollisions, componentOfFile, layoutComponentFileName, layoutComponentsStorageMode, makeLayoutComponentFile,
  mergeLayoutComponentSources, nextLayoutComponentOrder, stableJson,
  type LayoutComponentStorageIssue, type LayoutComponentsSources, type LayoutComponentsStorageMode, type MergedLayoutComponents,
} from "@harmony/shared";
import { BACKUP_DIR, backupBeforeRemove } from "./fileBackup.js";
import { ensureDataDirFromRoot, layoutComponentsDir, layoutComponentsFile, readJSON, resolveDataRoot, screensDir, withFileLock, writeJSON } from "./storageCore.js";
import { stableSchemaRef } from "./designFileFormat.js";
import { unlinkLocked } from "./writeExpectations.js";
import { isValidSafeName } from "./security/idValidator.js";


// ── プロジェクト独自部品 (docs/spec/layout-components.md) ──────

interface LayoutComponentRecord { id: string; [key: string]: unknown }
interface LayoutComponentsDoc { $schema?: string; version: 1; components: LayoutComponentRecord[] }

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 置き場所の深さ・Harmony を入れた場所で変わらない $schema (いまのファイルが同じスキーマを指していればそのまま、無ければ $id。#1803) */
function layoutComponentsSchemaRef(dataRoot: string, incoming?: unknown): string {
  return stableSchemaRef("layout-components.v3.schema.json", incoming, layoutComponentsFile(dataRoot));
}
/** 1 件 1 ファイルの形 (layout-components/<id>.json) の $schema。決め方は前の形と同じ共通の関数 (#1803・#1801) */
function layoutComponentFileSchemaRef(dataRoot: string, id: string, incoming?: unknown): string {
  return stableSchemaRef("layout-component.v3.schema.json", incoming, layoutComponentFile(dataRoot, id));
}

/** 新しい形の 1 件のファイル (id は安全な名前であること) */
export function layoutComponentFile(dataRoot: string, id: string): string {
  if (!isValidSafeName(id)) throw new Error(`独自部品の id「${id}」はファイル名にできません (英数字・-・_ の 64 文字まで)`);
  return path.join(layoutComponentsDir(dataRoot), layoutComponentFileName(id));
}

/** 独自部品の読み書きを 1 本ずつにする鍵 (形にかかわらず、前の形のファイルの道を鍵にする) */
function withComponentsLock<T>(dataRoot: string, run: () => Promise<T>): Promise<T> {
  return withFileLock(layoutComponentsFile(dataRoot), run);
}

/** 版の控えの場所 (ワークスペースからの相対) */
const backupPlace = (v: { relPath: string; versionId: string }): string => `${BACKUP_DIR}/${v.relPath}/${v.versionId}.json`;

async function exists(p: string): Promise<boolean> { return fs.access(p).then(() => true, () => false); }

/** 前の形のファイルを、そのまま読む (壊れた行・id の無い行も落とさずに書き戻すため)。無い・読めないときは空 */
async function readSingleRaw(dataRoot: string): Promise<LayoutComponentsDoc> {
  const doc = await readJSON<Partial<LayoutComponentsDoc>>(layoutComponentsFile(dataRoot));
  return { version: 1, components: Array.isArray(doc?.components) ? doc!.components : [] };
}

/** 新しい形のフォルダに目印 (.gitkeep) を置く。部品が 0 件でもフォルダが git に残り、形が前の形に戻らない (隠しファイルなので部品としては読まない) */
async function ensureGitkeep(dataRoot: string): Promise<void> {
  await fs.mkdir(layoutComponentsDir(dataRoot), { recursive: true });
  await fs.writeFile(path.join(layoutComponentsDir(dataRoot), ".gitkeep"), "", { flag: "a" });
}

/** 2 つの形のファイルを読む (読めないものは error に理由を入れる。書かない) */
export async function readLayoutComponentSources(dataRoot: string): Promise<LayoutComponentsSources> {
  const readOne = async (file: string): Promise<{ doc?: unknown; error?: string }> => {
    try { return { doc: JSON.parse(await fs.readFile(file, "utf-8")) }; } catch (e) { return { error: e instanceof Error ? e.message : String(e) }; }
  };
  const singleFile = layoutComponentsFile(dataRoot);
  const single = await exists(singleFile) ? await readOne(singleFile) : null;
  let files: LayoutComponentsSources["files"] = null;
  const dir = layoutComponentsDir(dataRoot);
  try {
    const st = await fs.stat(dir);
    if (st.isDirectory()) {
      files = [];
      for (const name of (await fs.readdir(dir)).filter((n) => n.endsWith(".json") && !n.startsWith(".")).sort()) {
        files.push({ name, ...await readOne(path.join(dir, name)) });
      }
    }
  } catch { /* フォルダが無い */ }
  return { single, files };
}

/** 2 つの形をまとめて読む (読むだけ。書かない) */
export async function readLayoutComponentsStore(root: string): Promise<MergedLayoutComponents & { dataRoot: string }> {
  const dataRoot = await resolveDataRoot(root);
  return { ...mergeLayoutComponentSources(await readLayoutComponentSources(dataRoot)), dataRoot };
}

/** 独自部品の一覧 (2 つの形をまとめたもの)。無ければ空の定義集合 */
export async function readLayoutComponents(root: string): Promise<LayoutComponentsDoc> {
  const { components } = await readLayoutComponentsStore(root);
  return { version: 1, components: components as unknown as LayoutComponentRecord[] };
}

/** いまの保存の形 */
export async function layoutComponentsStorageModeOf(dataRoot: string): Promise<LayoutComponentsStorageMode> {
  const dir = layoutComponentsDir(dataRoot);
  const hasFolder = await fs.stat(dir).then((s) => s.isDirectory(), () => false);
  return layoutComponentsStorageMode(await exists(layoutComponentsFile(dataRoot)), hasFolder);
}

/** 両方の形があるときの断りの文 */
export const BOTH_FORMS_REFUSAL = `独自部品が、前の形 (${LAYOUT_COMPONENTS_FILE}) と新しい形 (${LAYOUT_COMPONENTS_DIR}/) の両方にあるため、保存・削除をしていません (移しかけ・枝の取り込みで両方が入ったときに、食い違いを増やさないため)。` +
  `designer__migrate_layout_components を、残したい形 (to: "split" か "single") と apply: true で流して片付けてから、もう一度呼んでください (予行で、何が起きるかを先に見られます)`;

export class LayoutComponentsBothFormsError extends Error {
  constructor() { super(BOTH_FORMS_REFUSAL); this.name = "LayoutComponentsBothFormsError"; }
}

/**
 * 独自部品 1 件の、版の確かめ・一部だけ直す道具が見るファイルと取り出し方 (#1797・#1800)。
 * 新しい形 (どちらも無いときも) ならその部品のファイルの component、前の形なら layout-components.json の中の 1 件。
 */
export async function layoutComponentTarget(root: string, id: string): Promise<{ mode: LayoutComponentsStorageMode; file: string; pick: (doc: unknown) => unknown }> {
  const dataRoot = await resolveDataRoot(root);
  const mode = await layoutComponentsStorageModeOf(dataRoot);
  if (mode !== "single") {
    return { mode, file: layoutComponentFile(dataRoot, id), pick: (d) => componentOfFile(d) };
  }
  return {
    mode, file: layoutComponentsFile(dataRoot),
    pick: (d) => (isRecord(d) && Array.isArray(d.components) ? d.components.find((x) => isRecord(x) && x.id === id) : undefined),
  };
}

/** 独自部品を 1 件追加 / 置き換える (id で照合)。他の部品には触れない。両方の形があるときは断る (LayoutComponentsBothFormsError) */
export async function upsertLayoutComponent(component: LayoutComponentRecord, root: string): Promise<LayoutComponentsDoc> {
  const dataRoot = await ensureDataDirFromRoot(root);
  return withComponentsLock(dataRoot, async () => {
    const mode = await layoutComponentsStorageModeOf(dataRoot);
    if (mode === "both") throw new LayoutComponentsBothFormsError();
    if (mode !== "single") {
      const file = layoutComponentFile(dataRoot, component.id);
      const store = mergeLayoutComponentSources(await readLayoutComponentSources(dataRoot));
      // 大文字と小文字だけが違う id は、Windows・Mac で同じファイルになり、ほかの部品を上書きする。断る
      const clash = store.components.find((c) => c.id !== component.id && c.id.toLowerCase() === component.id.toLowerCase());
      if (clash) throw new Error(`独自部品の id「${component.id}」は、いまある「${clash.id}」と大文字と小文字だけが違います。Windows・Mac では同じファイルになるので保存していません。別の id にしてください`);
      // 置き換えは並び (order) を保つ: 鍵の中で、いまのファイルの order を読み直して残す (版に order は入らないので、ほかの人が並べ替えた直後でも古い order で上書きしない)。新しい部品は最後に足す
      const prev = await readJSON<unknown>(file);
      const order = isRecord(prev) && typeof prev.order === "number" && Number.isFinite(prev.order) ? prev.order : nextLayoutComponentOrder(Object.values(store.orderOf));
      await writeJSON(file, makeLayoutComponentFile(component, order, layoutComponentFileSchemaRef(dataRoot, component.id, isRecord(prev) ? prev.$schema : undefined)));
      await ensureGitkeep(dataRoot);
      return readLayoutComponents(root);
    }
    const file = layoutComponentsFile(dataRoot);
    const doc = await readSingleRaw(dataRoot);
    const at = doc.components.findIndex((c) => c.id === component.id);
    if (at >= 0) doc.components[at] = component; else doc.components.push(component);
    await writeJSON(file, { $schema: layoutComponentsSchemaRef(dataRoot), version: 1, components: doc.components });
    return doc;
  });
}

/** 独自部品を使っている画面の id 一覧 (画面の部品の木と、他の独自部品の定義の中の参照を辿る) */
export async function findLayoutComponentUsages(componentId: string, root: string): Promise<{ screens: string[]; components: string[] }> {
  const dataRoot = await resolveDataRoot(root);
  type Node = { type?: unknown; componentRef?: unknown; children?: unknown } | null | undefined;
  const refers = (nodes: unknown): boolean => Array.isArray(nodes) && (nodes as Node[]).some((n) =>
    (n?.type === "component" && n?.componentRef === componentId) || refers(n?.children));
  const screens: string[] = [];
  let files: string[] = [];
  try { files = await fs.readdir(screensDir(dataRoot)); } catch { /* 画面が無い */ }
  for (const f of files.filter((n) => n.endsWith(".json") && !n.includes(".design.") && !n.includes("puck-data"))) {
    const sc = await readJSON<{ layout?: { nodes?: unknown } }>(path.join(screensDir(dataRoot), f));
    if (refers(sc?.layout?.nodes)) screens.push(f.replace(/\.json$/, ""));
  }
  const doc = await readLayoutComponents(root);
  const components = doc.components.filter((c) => c.id !== componentId && refers(c.nodes)).map((c) => c.id);
  return { screens, components };
}

/** 独自部品を削除する。使われている場合は force でない限り削除せず、使用箇所を返す。両方の形があるときは断る */
export async function deleteLayoutComponent(componentId: string, root: string, force = false): Promise<{ deleted: boolean; usages: { screens: string[]; components: string[] } }> {
  const usages = await findLayoutComponentUsages(componentId, root);
  if (!force && (usages.screens.length || usages.components.length)) return { deleted: false, usages };
  const dataRoot = await ensureDataDirFromRoot(root);
  let removed = false;
  await withComponentsLock(dataRoot, async () => {
    const mode = await layoutComponentsStorageModeOf(dataRoot);
    if (mode === "both") throw new LayoutComponentsBothFormsError();
    if (mode !== "single") {
      const file = layoutComponentFile(dataRoot, componentId);
      if (!await exists(file)) return;
      // 消す前に、いまの内容を版に残す (残せなかったら投げる = 消さない。#1798)
      await unlinkLocked(file);
      await ensureGitkeep(dataRoot); // 最後の 1 件を消しても、新しい形のフォルダが git に残るように
      removed = true;
      return;
    }
    const file = layoutComponentsFile(dataRoot);
    const doc = await readSingleRaw(dataRoot);
    if (!doc.components.some((c) => c.id === componentId)) return;
    // ファイルの一部を書き直して消すので、消す共通の関数 (unlinkLocked) を通らない。消す前に、いまの内容を版に残す。
    // 残せなかったら投げる (消さない)。画面 (RPC deleteLayoutComponent) と MCP (delete_layout_component) の両方の道 (#1798)
    await backupBeforeRemove(file);
    await writeJSON(file, { $schema: layoutComponentsSchemaRef(dataRoot), version: 1, components: doc.components.filter((c) => c.id !== componentId) });
    removed = true;
  });
  return { deleted: removed, usages };
}

// ── 保存の形の移し替え (#1801) ──────────────────────────────────────

export type LayoutComponentsStorageTarget = "split" | "single";

export interface LayoutComponentsMigrationReport {
  /** 予行か */
  dryRun: boolean;
  from: LayoutComponentsStorageMode;
  to: LayoutComponentsStorageTarget;
  /** もう望みの形で、することが無い */
  noop: boolean;
  /** 書く (書いた) ファイル (データフォルダからの相対) */
  write: string[];
  /** 消す (消した) ファイル (データフォルダからの相対。消す直前の内容は保存前の版に残る) */
  remove: string[];
  /** 両方の形があって中身が違い、新しい形の中身を残す (残した) 部品 */
  keptNewer: string[];
  /** 両方の形にあって中身が違う部品と、違う欄 (いちばん外の欄)。使う側 = 新しい形、使わない側 = 前の形 (layout-components.json) */
  differences: Array<{ id: string; fields: string[]; used: string; unused: string }>;
  /** 実行したとき、使わなかった側 (前の形のファイル) の中身を残した保存前の版 (.harmony-backups。designer__list_versions / restore_version で戻せる) */
  backups: Array<{ relPath: string; versionId: string; place: string }>;
  /** 部品の数 (移したあと) */
  components: number;
  /** 移せない理由 (あれば、何も書かない) */
  blockers: string[];
  /** 保存の形の指摘 (読み出しのまとめで見つかったもの) */
  issues: LayoutComponentStorageIssue[];
}

/**
 * 独自部品の保存の形を移す (既定は予行。apply で書く)。
 * - to "split": layout-components.json の部品を 1 件ずつ layout-components/<id>.json に書き (order = 前の並び)、全部書けたら layout-components.json を消す
 * - to "single": 2 つの形をまとめた並びで layout-components.json を書き、書けたら layout-components/ の中を消す
 * 書く順は「先に新しい方を全部書き、最後に古い方を消す」。途中で止まっても、両方の形が残るだけで、部品は失わない (両方あるときの読み出しの決まり)。
 * 消すファイルは、消す直前の内容を保存前の版 (.harmony-backups) に残す。
 */
export async function migrateLayoutComponentsStorage(root: string, to: LayoutComponentsStorageTarget, opts: { apply?: boolean } = {}): Promise<LayoutComponentsMigrationReport> {
  if (to !== "split" && to !== "single") throw new Error(`to は "split" (1 件 1 ファイル) か "single" (1 つのファイル) です (got ${JSON.stringify(to)})`);
  const apply = opts.apply === true;
  const dataRoot = apply ? await ensureDataDirFromRoot(root) : await resolveDataRoot(root);
  const run = async (): Promise<LayoutComponentsMigrationReport> => {
    const sources = await readLayoutComponentSources(dataRoot);
    const merged = mergeLayoutComponentSources(sources);
    const report: LayoutComponentsMigrationReport = {
      dryRun: !apply, from: merged.mode, to, noop: false, write: [], remove: [], keptNewer: [], differences: [], backups: [], components: merged.components.length, blockers: [], issues: merged.issues,
    };
    // 両方の形にあって中身が違う部品: 黙って片方を捨てない。違う欄を挙げ、実行のときは使わない側 (前の形) の中身を版に残す
    if (merged.mode === "both" && sources.single && isRecord(sources.single.doc) && Array.isArray(sources.single.doc.components)) {
      for (const old of sources.single.doc.components as unknown[]) {
        if (!isRecord(old) || typeof old.id !== "string") continue;
        const used = merged.components.find((c) => c.id === old.id) as unknown as Record<string, unknown> | undefined;
        const usedFile = merged.sourceOf[old.id];
        if (!used || usedFile === LAYOUT_COMPONENTS_FILE || stableJson(used) === stableJson(old)) continue;
        if (report.differences.some((d) => d.id === old.id)) continue;
        const keys = [...new Set([...Object.keys(old), ...Object.keys(used)])].filter((k) => stableJson(old[k]) !== stableJson(used[k])).sort();
        report.differences.push({ id: old.id, fields: keys, used: usedFile, unused: LAYOUT_COMPONENTS_FILE });
      }
    }
    // 読めないファイル・形の違うファイルがあると、その中の部品を移せずに失う。先に直してもらう
    for (const i of merged.issues) {
      if (i.code === "single-unreadable" || i.code === "single-shape" || i.code === "file-unreadable" || i.code === "file-shape" || i.code === "duplicate-in-folder") report.blockers.push(i.message);
    }
    const ids = merged.components.map((c) => c.id);
    const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
    if (dup.length) report.blockers.push(`同じ id の独自部品が 2 つ以上あります (${[...new Set(dup)].join(", ")})。どちらかの id を変えてから移してください`);
    const singleRaw = sources.single && isRecord(sources.single.doc) && Array.isArray(sources.single.doc.components) ? (sources.single.doc.components as unknown[]) : [];
    if (singleRaw.length > merged.components.length && merged.mode !== "both") {
      report.blockers.push(`${LAYOUT_COMPONENTS_FILE} に、id の無い・形の違う部品があります。直してから移してください`);
    }
    if (to === "split") {
      const bad = ids.filter((id) => !isValidSafeName(id));
      if (bad.length) report.blockers.push(`ファイル名にできない id の独自部品があります (${bad.join(", ")})。id を英数字・-・_ (64 文字まで) にしてから移してください`);
      const clash = caseCollisions(ids);
      if (clash.length) report.blockers.push(`大文字と小文字だけが違う id の独自部品があります (${clash.map(([x, y]) => `${x} と ${y}`).join(", ")})。Windows・Mac では同じファイルになるので、どちらかの id を変えてから移してください`);
      for (const i of merged.issues) if (i.code === "file-name-mismatch") report.blockers.push(`${i.message}。ファイル名を直してから移してください`);
    }
    for (const i of merged.issues) if (i.code === "both-forms-differ" && i.componentId) report.keptNewer.push(i.componentId);

    if (to === "split") {
      if (merged.mode === "split") { report.noop = true; return report; }
      // 並び: いまの並び (両方あるときの読み出しの並び) を保つ order。新しい形にもうある部品は、できるだけその order のまま残し、
      // 書くファイルを、前の形にだけある部品と、並びを保つために order を変える部品だけにする (間を空けて振る)
      const orders = assignLayoutComponentOrders(ids, merged.orderOf);
      // 書く中身 ($schema の道) は、書くときに作る (予行では、ファイル名にできない id があっても理由を返せるように)
      const plan = merged.components.map((c) => {
        const inFolder = merged.sourceOf[c.id] !== LAYOUT_COMPONENTS_FILE;
        return { c, rel: `${LAYOUT_COMPONENTS_DIR}/${layoutComponentFileName(c.id)}`, write: !(inFolder && merged.orderOf[c.id] === orders[c.id]) };
      });
      for (const p of plan) if (p.write) report.write.push(p.rel);
      if (sources.single !== null) report.remove.push(LAYOUT_COMPONENTS_FILE);
      if (merged.mode === "none") { report.noop = true; return report; } // 部品もファイルも無い。何も作らない (1 件目の保存は、もともと新しい形で書く)
      if (report.blockers.length || !apply) return report;
      await ensureGitkeep(dataRoot);
      for (const p of plan) if (p.write) await writeJSON(layoutComponentFile(dataRoot, p.c.id), makeLayoutComponentFile(p.c, orders[p.c.id], layoutComponentFileSchemaRef(dataRoot, p.c.id)));
      // 全部書けたことを確かめてから、前の形を消す
      const after = mergeLayoutComponentSources(await readLayoutComponentSources(dataRoot));
      const lost = merged.components.filter((c) => !after.components.some((x) => x.id === c.id && stableJson(x) === stableJson(c)));
      if (lost.length) throw new Error(`新しい形に書いた独自部品を読み直せませんでした (${lost.map((c) => c.id).join(", ")})。${LAYOUT_COMPONENTS_FILE} は消していません`);
      if (sources.single !== null) {
        const kept = await unlinkLocked(layoutComponentsFile(dataRoot)); // 消す直前の内容を版に残す (残せなければ投げる = 消さない)
        if (kept && report.differences.length) report.backups.push({ ...kept, place: backupPlace(kept) });
      }
      return report;
    }

    // to === "single"
    if (merged.mode === "single" || merged.mode === "none") { report.noop = true; return report; }
    // 部品が 1 件も無く、前の形のファイルも無い (新しい形の空のフォルダだけ): 中身の無いファイルを作らず、フォルダの目印だけ片付ける
    if (!merged.components.length && sources.single === null && !report.blockers.length) {
      report.noop = true;
      if (apply) {
        await fs.rm(path.join(layoutComponentsDir(dataRoot), ".gitkeep"), { force: true });
        await fs.rmdir(layoutComponentsDir(dataRoot)).catch(() => undefined);
      }
      return report;
    }
    report.write.push(LAYOUT_COMPONENTS_FILE);
    for (const f of sources.files ?? []) report.remove.push(`${LAYOUT_COMPONENTS_DIR}/${f.name}`);
    if (report.blockers.length || !apply) return report;
    // 中身の違う部品があれば、使わない側 (いまの前の形のファイル) を、書き換える前に版に残し、その場所を返す
    if (report.differences.length) {
      const kept = await backupBeforeRemove(layoutComponentsFile(dataRoot));
      if (kept) report.backups.push({ ...kept, place: backupPlace(kept) });
    }
    await writeJSON(layoutComponentsFile(dataRoot), { $schema: layoutComponentsSchemaRef(dataRoot), version: 1, components: merged.components });
    const back = await readJSON<{ components?: unknown[] }>(layoutComponentsFile(dataRoot));
    if (!back || !Array.isArray(back.components) || stableJson(back.components) !== stableJson(merged.components)) {
      throw new Error(`${LAYOUT_COMPONENTS_FILE} を書いたあとに読み直せませんでした。${LAYOUT_COMPONENTS_DIR}/ は消していません`);
    }
    for (const f of sources.files ?? []) await unlinkLocked(path.join(layoutComponentsDir(dataRoot), f.name));
    await fs.rm(path.join(layoutComponentsDir(dataRoot), ".gitkeep"), { force: true });
    // フォルダに部品でないファイルが残っていれば、フォルダは消さない (前の形と両方ある扱いになり、点検で分かる)
    await fs.rmdir(layoutComponentsDir(dataRoot)).catch(() => undefined);
    return report;
  };
  return apply ? withComponentsLock(dataRoot, run) : run();
}
