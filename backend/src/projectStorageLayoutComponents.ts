/**
 * projectStorageLayoutComponents.ts
 * プロジェクト独自部品 (layout-components.json) の読み書き・使用箇所の検索・削除。
 * #1611 で projectStorage.ts から分けた (外から見える export は projectStorage.ts が再 export する)。
 */
import fs from "fs/promises";
import path from "path";
import { backupBeforeRemove } from "./fileBackup.js";
import { SCHEMAS_DIR, ensureDataDirFromRoot, layoutComponentsFile, readJSON, resolveDataRoot, screensDir, withFileLock, writeJSON } from "./storageCore.js";
import { stableSchemaRef } from "./designFileFormat.js";


// ── プロジェクト独自部品 (layout-components.json、docs/spec/layout-components.md) ──────

interface LayoutComponentRecord { id: string; [key: string]: unknown }
interface LayoutComponentsDoc { $schema?: string; version: 1; components: LayoutComponentRecord[] }

/** layout-components.json (dataDir 直下) から schemas/v3/layout-components.v3.schema.json への相対 path */
/** 置き場所の深さ・Harmony を入れた場所で変わらない $schema (いまのファイルが同じスキーマを指していればそのまま、無ければ $id。#1803) */
function layoutComponentsSchemaRef(dataRoot: string, incoming?: unknown): string {
  return stableSchemaRef("layout-components.v3.schema.json", incoming, layoutComponentsFile(dataRoot));
}


/** layout-components.json を読み込み。無ければ空の定義集合 */
export async function readLayoutComponents(root: string): Promise<LayoutComponentsDoc> {
  const dataRoot = await resolveDataRoot(root);
  const doc = await readJSON<Partial<LayoutComponentsDoc>>(layoutComponentsFile(dataRoot));
  return { version: 1, components: Array.isArray(doc?.components) ? doc!.components : [] };
}

/** 独自部品を 1 件追加 / 置き換える (id で照合)。他の部品には触れない */
export async function upsertLayoutComponent(component: LayoutComponentRecord, root: string): Promise<LayoutComponentsDoc> {
  const dataRoot = await ensureDataDirFromRoot(root);
  const file = layoutComponentsFile(dataRoot);
  return withFileLock(file, async () => {
    const doc = await readLayoutComponents(root);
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

/** 独自部品を削除する。使われている場合は force でない限り削除せず、使用箇所を返す */
export async function deleteLayoutComponent(componentId: string, root: string, force = false): Promise<{ deleted: boolean; usages: { screens: string[]; components: string[] } }> {
  const usages = await findLayoutComponentUsages(componentId, root);
  if (!force && (usages.screens.length || usages.components.length)) return { deleted: false, usages };
  const dataRoot = await ensureDataDirFromRoot(root);
  const file = layoutComponentsFile(dataRoot);
  let removed = false;
  await withFileLock(file, async () => {
    const doc = await readLayoutComponents(root);
    if (!doc.components.some((c) => c.id === componentId)) return;
    // ファイルの一部を書き直して消すので、消す共通の関数 (unlinkLocked) を通らない。消す前に、いまの内容を版に残す。
    // 残せなかったら投げる (消さない)。画面 (RPC deleteLayoutComponent) と MCP (delete_layout_component) の両方の道 (#1798)
    await backupBeforeRemove(file);
    await writeJSON(file, { $schema: layoutComponentsSchemaRef(dataRoot), version: 1, components: doc.components.filter((c) => c.id !== componentId) });
    removed = true;
  });
  return { deleted: removed, usages };
}
