/**
 * スキーマの版を上げるときの、設計データ (JSON) の移行の枠組み。
 *
 * 次の版が決まったら、`MIGRATIONS` に「どの版からどの版へ・どの種類の設計に・どう書き換えるか」を足す。
 * 実行は予行 (書かずに、書き換わるファイルと変わる項目を返す) が既定で、apply を付けたときだけ書く。
 * 書き換える前の内容は、保存と同じ世代 (.harmony-backups) に残るので、戻せる。
 *
 * スキーマそのもの (`schemas/v3/*.json`) を変えるかどうかは、schema-governance.md の手順で決める (AI が決め、理由を PR と仕様書に残す)。
 * この枠組みは、決めた版の変更を既存データへ反映するための道具で、何を移行するかは決めない。仕様: docs/spec/schema-migration.md
 */
import {
  actionsDir, entityDirOf, readProject, resolveDataRoot, writeJsonFile, writeProject, type TopLevelEntityKind,
} from "./projectStorage.js";
import fs from "node:fs/promises";
import path from "node:path";
import { withProjectLock } from "./storageCore.js";
import { assertWorkspaceFormatOf, noteKnownSchemaVersion } from "./workspaceFormatGuard.js";
import { COLLECTION_SPLIT_DEFS, SUPPORTED_SCHEMA_VERSION } from "@harmony/shared";

/** この backend が書くスキーマの版 (harmony.json の schemaVersion の最新)。これより新しい版のワークスペースは断る (shared の SUPPORTED_SCHEMA_VERSION と同じ値。#1828) */
export const LATEST_SCHEMA_VERSION = SUPPORTED_SCHEMA_VERSION;

/**
 * 移行の対象。`project` は harmony.json。種類を持つ設計 (TopLevelEntityKind) のほか、業務フロー・帳票・画面項目・汎用定義・規約・独自部品の定義も含む。
 * 独自部品は 2 つの形 (#1801): `layoutComponents` = 1 つのファイル (layout-components.json)、`layoutComponent` = 1 件 1 ファイル (layout-components/<id>.json。中身は { version, order, component })
 */
export type MigrationTarget = TopLevelEntityKind | "project" | "businessFlow" | "report" | "screenItems" | "genericDefinition" | "conventions" | "conventionEntry" | "layoutComponents" | "layoutComponent" | "collectionEntry" | "other";

export interface SchemaMigration {
  /** 一意の名前 (例: `v3-to-v4/table-column-type`) */
  id: string;
  /** どの版のデータに当てるか / 当てたあとの版 */
  from: string;
  to: string;
  description: string;
  /** 対象の種類 (省略時はすべて。`project` は harmony.json) */
  targets?: MigrationTarget[];
  /** データを書き換えた新しい値を返す (渡された値は書き換えない)。変えないなら、同じ値をそのまま返してよい */
  migrate(data: Record<string, unknown>, ctx: { target: MigrationTarget; id: string }): Record<string, unknown>;
}

/** 登録された移行。次の版が決まるまでは空 (移行は不要) */
export const MIGRATIONS: SchemaMigration[] = [];

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** from の版から最新の版まで、順にたどる移行の列。たどれない (途中の版が欠けている) ときは例外 */
export function chainFrom(from: string, migrations: readonly SchemaMigration[] = MIGRATIONS, latest = LATEST_SCHEMA_VERSION): SchemaMigration[] {
  const chain: SchemaMigration[] = [];
  let cur = from;
  const seen = new Set<string>();
  while (cur !== latest) {
    if (seen.has(cur)) throw new Error(`移行が循環しています (${cur})`);
    seen.add(cur);
    const next = migrations.filter((m) => m.from === cur);
    if (next.length === 0) throw new Error(`スキーマの版 ${cur} から ${latest} への移行が登録されていません`);
    chain.push(...next);
    cur = next[0].to;
    if (next.some((m) => m.to !== cur)) throw new Error(`版 ${next[0].from} からの移行の行き先が揃っていません`);
  }
  return chain;
}

/** 変わったトップレベルの項目の名前 (予行で、何が変わるかを示す) */
export function changedKeys(before: Record<string, unknown>, after: Record<string, unknown>): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter((k) => JSON.stringify(before[k]) !== JSON.stringify(after[k])).sort();
}

export interface MigrationFileChange { file: string; target: MigrationTarget; id: string; changedKeys: string[] }
export interface MigrationReport {
  fromVersion: string;
  toVersion: string;
  /** 適用する (した) 移行の id */
  migrations: string[];
  files: MigrationFileChange[];
  applied: boolean;
  /** 読めずに飛ばしたファイル */
  skipped: string[];
}

const KINDS: TopLevelEntityKind[] = ["screen", "table", "processFlow", "sequence", "view", "viewDefinition", "pageLayout"];

/** ワークスペースの設計データに、移行を当てる。apply が true のときだけ書く (予行が既定) */
export function migrateWorkspace(root: string, opts: { apply?: boolean; migrations?: readonly SchemaMigration[]; latest?: string } = {}): Promise<MigrationReport> {
  // 読んで書く間、他の更新が harmony.json に入って消えないよう、鍵を取る (#1591)
  return withProjectLock(root, () => migrateWorkspaceUnlocked(root, opts));
}
async function migrateWorkspaceUnlocked(root: string, opts: { apply?: boolean; migrations?: readonly SchemaMigration[]; latest?: string }): Promise<MigrationReport> {
  const migrations = opts.migrations ?? MIGRATIONS;
  const latest = opts.latest ?? LATEST_SCHEMA_VERSION;
  // この移行の最新の版までは、この backend が知っている版 (移したワークスペースを、移した backend 自身が断らない)
  noteKnownSchemaVersion(latest);
  const project = await readProject(root);
  if (!isRecord(project)) throw new Error("harmony.json を読めません");
  // この版が知らない保存の形・スキーマの版は、移行の予行もしない (読み違えた予行を見せない。#1828)
  assertWorkspaceFormatOf(project, root);
  const fromVersion = typeof project.schemaVersion === "string" ? project.schemaVersion : latest;
  const chain = chainFrom(fromVersion, migrations, latest);
  const report: MigrationReport = { fromVersion, toVersion: latest, migrations: chain.map((m) => m.id), files: [], applied: false, skipped: [] };
  if (chain.length === 0) return report; // すでに最新

  const run = (data: Record<string, unknown>, target: MigrationTarget, id: string): Record<string, unknown> => {
    let cur = data;
    for (const m of chain) {
      if (m.targets && !m.targets.includes(target)) continue;
      cur = m.migrate(structuredClone(cur), { target, id });
    }
    return cur;
  };

  const writes: Array<{ file: string; abs: string; data: Record<string, unknown> }> = [];
  const dataRoot = await resolveDataRoot(root);

  /** 1 ファイルに移行を当てる。読めない・オブジェクトでないものは skipped */
  const seen = new Set<string>();
  const visit = async (abs: string, target: MigrationTarget, id: string): Promise<void> => {
    seen.add(abs);
    const rel = path.relative(dataRoot, abs).split(path.sep).join("/");
    let data: unknown;
    try { data = JSON.parse(await fs.readFile(abs, "utf-8")); } catch { report.skipped.push(rel); return; }
    if (!isRecord(data)) { report.skipped.push(rel); return; }
    const next = run(data, target, id);
    const keys = changedKeys(data, next);
    if (keys.length) {
      report.files.push({ file: rel, target, id, changedKeys: keys });
      writes.push({ file: rel, abs, data: next });
    }
  };
  const jsonFiles = async (dir: string, skipDesign = false): Promise<string[]> => {
    try { return (await fs.readdir(dir)).filter((f) => f.endsWith(".json") && !(skipDesign && f.endsWith(".design.json")) && !f.startsWith(".")).sort(); } catch { return []; }
  };
  const idOf = (f: string) => f.replace(/\.json$/, "");

  for (const kind of KINDS) {
    const dirs = kind === "processFlow" ? [actionsDir(dataRoot), entityDirOf(kind, dataRoot)] : [entityDirOf(kind, dataRoot)];
    for (const dir of dirs) for (const f of await jsonFiles(dir, true)) await visit(path.join(dir, f), kind, idOf(f));
  }
  // 設計の実体のほかのデータ (業務フロー・帳票・画面項目・汎用定義・規約・独自部品)。版が上がったのに、これらだけ旧版のまま残らないようにする
  for (const [dirName, target] of [["business-flows", "businessFlow"], ["reports", "report"], ["screen-items", "screenItems"]] as const) {
    for (const f of await jsonFiles(path.join(dataRoot, dirName))) await visit(path.join(dataRoot, dirName, f), target, idOf(f));
  }
  try {
    for (const k of (await fs.readdir(path.join(dataRoot, "generic-definitions"), { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort()) {
      for (const f of await jsonFiles(path.join(dataRoot, "generic-definitions", k))) await visit(path.join(dataRoot, "generic-definitions", k, f), "genericDefinition", `${k}/${idOf(f)}`);
    }
  } catch { /* 汎用定義が無い */ }
  for (const [rel, target] of [["conventions/catalog.json", "conventions"], ["layout-components.json", "layoutComponents"]] as const) {
    if (await fs.access(path.join(dataRoot, ...rel.split("/"))).then(() => true, () => false)) await visit(path.join(dataRoot, ...rel.split("/")), target, idOf(path.basename(rel)));
  }
  for (const f of await jsonFiles(path.join(dataRoot, "layout-components"))) await visit(path.join(dataRoot, "layout-components", f), "layoutComponent", idOf(f));
  // 規約 1 件のファイル (conventions/<区分>/<キー>.json。#1830)
  try {
    for (const c of (await fs.readdir(path.join(dataRoot, "conventions"), { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort()) {
      for (const f of await jsonFiles(path.join(dataRoot, "conventions", c))) await visit(path.join(dataRoot, "conventions", c, f), "conventionEntry", `${c}/${idOf(f)}`);
    }
  } catch { /* 規約のフォルダが無い */ }
  // 画面の遷移・画面フローの配置・ER 図の配置の 1 件のファイル (#1831。中身は { order, value })
  for (const def of COLLECTION_SPLIT_DEFS) for (const p of def.parts) {
    for (const f of await jsonFiles(path.join(dataRoot, ...p.dir.split("/")))) await visit(path.join(dataRoot, ...p.dir.split("/"), f), "collectionEntry", `${p.dir}/${idOf(f)}`);
  }
  // 上のどれにも当たらない JSON (画面フローの座標・ER 図の配置・拡張・カタログ・規約のほかのファイル・旧デザイン)。版が上がるのに、これらだけ旧版のまま残らないようにする
  const walk = async (dir: string): Promise<void> => {
    let entries: import("node:fs").Dirent[] = [];
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (e.name.startsWith(".")) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) await walk(abs);
      else if (e.name.endsWith(".json") && !seen.has(abs)) await visit(abs, "other", path.relative(dataRoot, abs).split(path.sep).join("/"));
    }
  };
  await walk(dataRoot);

  const projectNext = run(project, "project", "harmony");
  const projectKeys = changedKeys(project, projectNext);
  if (projectKeys.length) report.files.push({ file: "harmony.json", target: "project", id: "harmony", changedKeys: projectKeys });

  if (opts.apply) {
    // 読めずに飛ばしたファイルがあると、そのファイルだけ旧版のまま残り (版が上がるので、あとから移行されない)。先に直してもらう
    if (report.skipped.length) throw new Error(`読めないファイルがあるため、移行を実行しません (版を上げると、そのファイルは移行されないまま残ります): ${report.skipped.join(", ")}`);
    // 先に各設計を書き、最後に harmony.json (schemaVersion を上げる)。途中で止まっても、版が上がっていないので、もう一度実行できる (移行は冪等にする)
    for (const w of writes) await writeJsonFile(w.abs, w.data);
    await writeProject({ ...projectNext, schemaVersion: latest }, root);
    report.applied = true;
  }
  return report;
}
