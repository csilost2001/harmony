/**
 * MCP の「設計を消す道具」の確かめ (#1798)。道具の一覧は mcpDeleteTools.ts の DELETE_TOOLS。
 *
 * mcpServer.ts が、消す道具の handler を呼ぶ前に guardDelete を通す:
 * 1. 消す対象を決める (引数の検査。無ければ断る)
 * 2. 参照元を集める (種類・id・名前・場所)。編集中の人を調べる
 * 3. apply: true が無ければ予行 (消さずに、上の結果と戻し方を返す)
 * 4. 編集中の人がいれば断る。参照元があれば force: true が無い限り断る
 * 5. いまの内容を保存前の版に残す (残せなかったら消さない)。そのあとで handler が消す
 * 6. handler の返りに、残した版と戻し方 (designer__restore_version の引数) を足す
 *
 * 仕様: docs/spec/mcp-design-access.md「設計を消す道具と戻す道具」
 */
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import fs from "node:fs/promises";
import path from "node:path";
import { buildDesignGraph, NODE_KIND_LABELS, type NodeKind } from "@harmony/shared";
import { assertEntityIdMcp } from "./mcpHelpers.js";
import { codeTag } from "./mcpGuard.js";
import { findReferences, type Referrer } from "./references.js";
import { loadDesignInputFull } from "./designInput.js";
import {
  actionsDir, businessFlowsDir, extensionsDir, genericDefinitionsDir, pageLayoutsDir,
  reportsDir, resolveDataRoot, screensDir, screenItemsDir, sequencesDir, tablesDir, viewDefsDir, viewsDir, processFlowsDir, layoutComponentsFile,
} from "./storageCore.js";
import { findLayoutComponentUsages, readExtensionsBundle, readLayoutComponents, readProject } from "./projectStorage.js";
import { EXTENSION_FILE_NAMES, type ExtensionFileKind } from "./projectStorageSchema.js";
import { backupBeforeRemove, type RemovedVersion } from "./fileBackup.js";
import { RESOURCE_TYPE_LABELS } from "./fileVersions.js";
import { assertKind, assertSafeName } from "./security/idValidator.js";
import { wsBridge } from "./wsBridge.js";
import type { DraftResourceType } from "./editSessionStore.js";
import { DELETE_TOOLS, isDeleteTool, type DeleteToolName } from "./mcpDeleteTools.js";
import type { RenameEntityType } from "./renameEntity.js";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);
const exists = (f: string): Promise<boolean> => fs.access(f).then(() => true, () => false);
const bad = (msg: string): McpError => new McpError(ErrorCode.InvalidParams, msg);
/** 消す対象が無い (断りではなく、deleted: false で返す。前からの返りと同じ) */
class DeleteTargetMissing extends Error {}
const missing = (msg: string): DeleteTargetMissing => new DeleteTargetMissing(msg);

/** 消す対象 */
export interface DeleteTarget {
  tool: DeleteToolName;
  /** designer__list_versions / restore_version の resourceType */
  resourceType: string;
  /** designer__list_versions / restore_version の id */
  id: string;
  /** 「テーブル orders (注文)」のような名前 */
  label: string;
  /** 版に残すファイル (先頭が、戻すときの版のファイル) */
  files: string[];
  /** ファイルの一部だけを消す (拡張の 1 件・独自部品の 1 件)。ファイル自体は残る */
  partial: boolean;
  /** 編集中の人を調べる編集セッションの種類と id */
  session?: { resourceType: DraftResourceType; resourceId: string };
  /** 参照元の探し方 */
  refs: { by: "rename"; entityType: RenameEntityType; id: string } | { by: "graph"; key: string } | { by: "layoutComponent"; id: string } | { by: "text"; values: string[] };
}

/** 参照元 1 件 (種類・id・名前・場所) */
export interface DeleteReferrer {
  kind: string;
  /** 種類の名前 (画面・処理フローなど) */
  kindLabel: string;
  id: string;
  name?: string;
  /** 参照している場所 (JSON Pointer・つながりの説明など。最初のいくつか) */
  where: string[];
  count: number;
}

const REFERRER_LABELS: Record<string, string> = {
  ...NODE_KIND_LABELS, sequence: "シーケンス", view: "DB ビュー", pageLayout: "ページレイアウト", screenFlow: "画面フロー (遷移)", layoutComponent: "独自部品", extension: "拡張",
};

async function nameInRegistry(root: string, key: string, id: string): Promise<string | undefined> {
  const project = await readProject(root).catch(() => null);
  const list = isRec(project) && isRec(project.entities) && Array.isArray(project.entities[key]) ? project.entities[key] as unknown[] : [];
  const e = list.find((x) => isRec(x) && x.id === id);
  return isRec(e) && typeof e.name === "string" ? e.name : undefined;
}
async function nameInFile(file: string, pick: (d: Rec) => unknown = (d) => d.name): Promise<string | undefined> {
  try { const d = JSON.parse(await fs.readFile(file, "utf-8")) as unknown; const n = isRec(d) ? pick(d) : undefined; return typeof n === "string" ? n : undefined; } catch { return undefined; }
}
const labelOf = (resourceType: string, id: string, name?: string): string => `${RESOURCE_TYPE_LABELS[resourceType] ?? resourceType} ${id}${name && name !== id ? ` (${name})` : ""}`;

/** 引数から消す対象を決める。対象が無ければ断る */
export async function resolveDeleteTarget(tool: DeleteToolName, a: Rec, root: string): Promise<DeleteTarget> {
  const dataRoot = await resolveDataRoot(root);
  const one = async (resourceType: string, idArg: string, dir: string, refs: DeleteTarget["refs"], session: DraftResourceType | null, registryKey: string | null, extraFiles: string[] = []): Promise<DeleteTarget> => {
    const id = a[idArg];
    assertEntityIdMcp(id, idArg);
    const file = path.join(dir, `${id}.json`);
    const found = (await exists(file)) || (await Promise.all(extraFiles.map((f) => exists(f)))).some(Boolean) || (registryKey !== null && await registryHas(root, registryKey, id));
    if (!found) throw missing(`${RESOURCE_TYPE_LABELS[resourceType]} ${id} が見つかりません (消すものがありません)`);
    const name = (registryKey ? await nameInRegistry(root, registryKey, id) : undefined) ?? await nameInFile(file, (d) => (resourceType === "process-flow" && isRec(d.meta) ? d.meta.name : d.name));
    return {
      tool, resourceType, id, label: labelOf(resourceType, id, name), files: [file, ...extraFiles], partial: false,
      ...(session ? { session: { resourceType: session, resourceId: id } } : {}),
      refs,
    };
  };
  switch (tool) {
    case "designer__remove_screen":
      return one("screen", "screenId", screensDir(dataRoot), { by: "rename", entityType: "screen", id: String(a.screenId) }, "screen-item", "screens",
        [path.join(screensDir(dataRoot), `${a.screenId}.design.json`), path.join(screenItemsDir(dataRoot), `${a.screenId}.json`)]);
    case "designer__remove_table":
      return one("table", "tableId", tablesDir(dataRoot), { by: "rename", entityType: "table", id: String(a.tableId) }, "table", "tables");
    case "designer__delete_process_flow":
      return one("process-flow", "processFlowId", processFlowsDir(dataRoot), { by: "rename", entityType: "processFlow", id: String(a.processFlowId) }, "process-flow", "processFlows",
        [path.join(actionsDir(dataRoot), `${a.processFlowId}.json`)]);
    case "designer__delete_report":
      return one("report", "reportId", reportsDir(dataRoot), { by: "graph", key: `report:${a.reportId}` }, "report", null);
    case "designer__delete_business_flow":
      return one("business-flow", "flowId", businessFlowsDir(dataRoot), { by: "graph", key: `businessFlow:${a.flowId}` }, "business-flow", null);
    case "designer__remove_page_layout":
      return one("page-layout", "pageLayoutId", pageLayoutsDir(dataRoot), { by: "rename", entityType: "pageLayout", id: String(a.pageLayoutId) }, "page-layout", "pageLayouts",
        [path.join(pageLayoutsDir(dataRoot), `${a.pageLayoutId}.design.json`)]);
    case "designer__delete_design": {
      const kind = a.kind;
      if (kind === "sequence") return one("sequence", "id", sequencesDir(dataRoot), { by: "rename", entityType: "sequence", id: String(a.id) }, "sequence", "sequences");
      if (kind === "view") return one("view", "id", viewsDir(dataRoot), { by: "rename", entityType: "view", id: String(a.id) }, "view", "views");
      if (kind === "viewDefinition") return one("view-definition", "id", viewDefsDir(dataRoot), { by: "rename", entityType: "viewDefinition", id: String(a.id) }, "view-definition", "viewDefinitions");
      if (kind === "genericDefinition") {
        let dk: string; let name: string;
        try { dk = assertKind(a.definitionKind, "definitionKind"); name = assertSafeName(a.name, "name"); } catch (e) { throw bad((e as Error).message); }
        const file = path.join(genericDefinitionsDir(dataRoot, dk), `${name}.json`);
        if (!(await exists(file))) throw missing(`汎用定義 ${dk}/${name} が見つかりません (消すものがありません)`);
        return {
          tool, resourceType: "generic-definition", id: `${dk}/${name}`, label: `汎用定義 ${dk}/${name}`, files: [file], partial: false,
          session: { resourceType: "generic-definition", resourceId: `${dk}__${name}` }, refs: { by: "graph", key: `genericDefinition:${dk}/${name}` },
        };
      }
      throw bad("kind は sequence / view / viewDefinition / genericDefinition のどれかです");
    }
    case "designer__remove_extension":
    case "designer__delete_response_type_extension": {
      const type = (tool === "designer__delete_response_type_extension" ? "responseTypes" : a.type) as ExtensionFileKind;
      if (typeof type !== "string" || !(type in EXTENSION_FILE_NAMES)) throw bad(`type は ${Object.keys(EXTENSION_FILE_NAMES).join(" / ")} のどれかです`);
      const bundle = await readExtensionsBundle(root);
      const content = bundle[type];
      if (!isRec(content)) throw missing(`拡張 ${type} が見つかりません (消すものがありません)`);
      const ns = typeof a.namespace === "string" ? a.namespace : "";
      const fileNs = typeof content.namespace === "string" ? content.namespace : "";
      let entry: string; let present: boolean; const values: string[] = [];
      if (type === "steps" || type === "responseTypes") {
        if (typeof a.key !== "string" || !a.key) throw bad(`${type} を消すには key が要ります`);
        // キーは名前だけ (extensions.v3)。古い形 (名前空間:名前) のキーも受ける。処理フローからは「名前空間:名前」で参照する
        const map = isRec(content[type]) ? content[type] as Rec : {};
        const legacy = ns ? `${ns}:${a.key}` : a.key;
        entry = Object.hasOwn(map, a.key) ? a.key : legacy;
        present = Object.hasOwn(map, entry);
        const name = entry.includes(":") ? entry.slice(entry.indexOf(":") + 1) : entry;
        for (const v of [entry, name, fileNs ? `${fileNs}:${name}` : "", ns ? `${ns}:${name}` : ""]) if (v && !values.includes(v)) values.push(v);
      } else {
        if (typeof a.value !== "string" || !a.value) throw bad(`${type} を消すには value が要ります`);
        entry = a.value;
        const field = type === "fieldTypes" ? "kind" : "value";
        present = Array.isArray(content[type]) && (content[type] as unknown[]).some((x) => isRec(x) && x[field] === entry);
        values.push(entry);
        if (!entry.includes(":") && fileNs) values.push(`${fileNs}:${entry}`);
      }
      if (!present) throw missing(`拡張 ${type} の ${entry} が見つかりません (消すものがありません)`);
      return {
        tool, resourceType: "extension", id: type, label: `拡張 ${type} の ${entry}`, files: [path.join(extensionsDir(dataRoot), EXTENSION_FILE_NAMES[type])], partial: true,
        session: { resourceType: "extension", resourceId: type }, refs: { by: "text", values },
      };
    }
    case "designer__delete_layout_component": {
      assertEntityIdMcp(a.componentId, "componentId");
      const id = a.componentId;
      const doc = await readLayoutComponents(root);
      const c = doc.components.find((x) => x.id === id);
      if (!c) throw missing(`独自部品 ${id} が見つかりません (消すものがありません)`);
      return {
        tool, resourceType: "layout-component", id, label: labelOf("layout-component", id, typeof c.label === "string" ? c.label : undefined),
        files: [layoutComponentsFile(dataRoot)], partial: true, refs: { by: "layoutComponent", id },
      };
    }
  }
}

async function registryHas(root: string, key: string, id: string): Promise<boolean> {
  const project = await readProject(root).catch(() => null);
  const list = isRec(project) && isRec(project.entities) && Array.isArray(project.entities[key]) ? project.entities[key] as unknown[] : [];
  return list.some((x) => isRec(x) && x.id === id);
}

/** 文字の値として、その値を持つ所を探す (拡張の参照。拡張のファイル自身・隠しフォルダは見ない) */
async function scanTextReferences(root: string, values: string[]): Promise<DeleteReferrer[]> {
  const dataRoot = await resolveDataRoot(root);
  const extDir = extensionsDir(dataRoot);
  const wanted = new Set(values);
  const out: DeleteReferrer[] = [];
  let files = 0;
  const walk = async (dir: string): Promise<void> => {
    let ents: import("node:fs").Dirent[];
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith(".") || files > 5000) continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (p !== extDir) await walk(p); continue; }
      if (!e.name.endsWith(".json")) continue;
      files++;
      let doc: unknown;
      try { const st = await fs.stat(p); if (st.size > 8 * 1024 * 1024) continue; doc = JSON.parse(await fs.readFile(p, "utf-8")); } catch { continue; }
      const where: string[] = [];
      let count = 0;
      const visit = (v: unknown, ptr: string): void => {
        if (typeof v === "string") { if (wanted.has(v)) { count++; if (where.length < 5) where.push(ptr || "/"); } return; }
        if (Array.isArray(v)) { v.forEach((x, i) => visit(x, `${ptr}/${i}`)); return; }
        if (isRec(v)) for (const [k, x] of Object.entries(v)) visit(x, `${ptr}/${k.replace(/~/g, "~0").replace(/\//g, "~1")}`);
      };
      visit(doc, "");
      if (count) {
        const rel = path.relative(dataRoot, p).split(path.sep).join("/");
        const kindDir = rel.split("/")[0];
        const kind = ({ screens: "screen", tables: "table", "process-flows": "processFlow", actions: "processFlow", sequences: "sequence", views: "view", "view-definitions": "viewDefinition", "page-layouts": "pageLayout", "business-flows": "businessFlow", reports: "report", "generic-definitions": "genericDefinition" } as Record<string, string>)[kindDir] ?? "file";
        const id = kind === "file" ? rel : rel.split("/").slice(1).join("/").replace(/\.json$/, "");
        out.push({ kind, kindLabel: REFERRER_LABELS[kind] ?? "ファイル", id, where: where.map((w) => `${rel}#${w}`), count });
      }
    }
  };
  await walk(dataRoot);
  return out;
}

/** 消す対象を参照している設計 */
export async function findDeleteReferences(target: DeleteTarget, root: string): Promise<DeleteReferrer[]> {
  const r = target.refs;
  switch (r.by) {
    case "rename": {
      const res = await findReferences(r.entityType, r.id, root);
      // 業務フロー・帳票の参照は場所 (JSON Pointer) が取れないので、どの欄かを言葉で添える
      const fallback: Record<string, string> = { businessFlow: "業務フローの工程 (screenRef / processFlowRef)", report: "帳票の参照 (画面・処理フロー・テーブル)" };
      return res.referrers.map((x: Referrer) => ({ kind: x.kind, kindLabel: REFERRER_LABELS[x.kind] ?? x.kind, id: x.id, ...(x.name ? { name: x.name } : {}), where: x.locations?.length ? x.locations : fallback[x.kind] ? [fallback[x.kind]] : [], count: x.count }));
    }
    case "graph": {
      const { input } = await loadDesignInputFull(root);
      const graph = buildDesignGraph(input);
      const byFrom = new Map<string, DeleteReferrer>();
      for (const e of graph.dependents.get(r.key) ?? []) {
        if (e.from === r.key) continue;
        const node = graph.nodes.get(e.from);
        const [kind, ...rest] = e.from.split(":");
        const id = node?.id ?? rest.join(":");
        const cur = byFrom.get(e.from) ?? { kind, kindLabel: REFERRER_LABELS[kind as NodeKind] ?? kind, id, ...(node?.name && node.name !== id ? { name: node.name } : {}), where: [], count: 0 };
        cur.count++;
        if (cur.where.length < 5 && e.label) cur.where.push(e.label);
        byFrom.set(e.from, cur);
      }
      return [...byFrom.values()];
    }
    case "layoutComponent": {
      const u = await findLayoutComponentUsages(r.id, root);
      return [
        ...u.screens.map((id) => ({ kind: "screen", kindLabel: "画面", id, where: ["部品の木 (layout.nodes) の componentRef"], count: 1 })),
        ...u.components.map((id) => ({ kind: "layoutComponent", kindLabel: "独自部品", id, where: ["部品の定義 (nodes) の componentRef"], count: 1 })),
      ];
    }
    case "text": return scanTextReferences(root, r.values);
  }
}

/** 編集中の人 (編集セッション) がいるか */
function editingSessions(target: DeleteTarget, root: string): number {
  if (!target.session) return 0;
  try {
    return wsBridge.editSessionListByResource(root, target.session.resourceType, target.session.resourceId).filter((s) => s.state === "Active").length;
  } catch { return 0; }
}

/** 戻し方 (designer__restore_version の引数) */
function restoreOf(target: DeleteTarget, kept: RemovedVersion | null): Rec | null {
  if (!kept) return null;
  return {
    tool: "designer__restore_version",
    args: { resourceType: target.resourceType, id: target.id, versionId: kept.versionId, ...(target.partial && target.resourceType !== "layout-component" ? { overwrite: true } : {}) },
    note: target.resourceType === "extension"
      ? "拡張のファイル全体を、消す直前の内容に戻します (消したあとに直した、ほかの拡張の変更も戻ります。いまの内容も版に残ります)"
      : target.resourceType === "screen"
        ? "画面の項目・部品の木と、一覧の登録・並び・遷移・フロー図の位置を戻します。版の一覧は designer__list_versions"
        : "消す直前の内容に戻します。一覧に載る設計は、一覧の登録と並びも戻します。版の一覧は designer__list_versions",
  };
}

const text = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });

/** handler を呼ぶ前の確かめの結果: 返りをそのまま返す (予行・断り) か、消してよい (handler の返りを after で包む) */
export type DeleteGuardOutcome =
  | { kind: "return"; result: { content: Array<{ type: "text"; text: string }>; isError?: true } }
  | { kind: "proceed"; after: (res: unknown) => unknown };

export async function guardDelete(name: string, a: Rec, root: string): Promise<DeleteGuardOutcome | null> {
  if (!isDeleteTool(name)) return null;
  let target: DeleteTarget;
  try { target = await resolveDeleteTarget(name, a, root); } catch (e) {
    if (!(e instanceof DeleteTargetMissing)) throw e;
    return { kind: "return", result: text({ deleted: false, exists: false, ...(a.apply === true ? {} : { dryRun: true }), note: e.message }) };
  }
  const references = await findDeleteReferences(target, root);
  const editing = editingSessions(target, root);
  const summary = {
    target: { label: target.label, resourceType: target.resourceType, id: target.id },
    references, referenceCount: references.length, editing,
  };
  if (a.apply !== true) {
    const blockers = [
      ...(editing ? [`ほかの人・AI が編集中 (${editing} 件) です。編集を保存または破棄してもらってから消してください`] : []),
      ...(references.length ? [`参照元が ${references.length} 件あります。参照元を直してから消すか、参照切れになってよいときだけ force: true を付けます`] : []),
    ];
    return {
      kind: "return",
      result: text({
        dryRun: true, ...summary, canDelete: blockers.length === 0, blockers,
        afterDelete: "消すと、消す直前の内容が保存前の版に残り、designer__restore_version で戻せます",
        note: "予行です (消していません)。消すには apply: true を付けて、もう一度呼んでください",
      }),
    };
  }
  if (editing) {
    return { kind: "return", result: { isError: true, content: [{ type: "text", text: `エラー: ${target.label} は、ほかの人・AI が編集中 (${editing} 件) のため、消していません。編集を保存または破棄してもらってから、もう一度呼んでください。${JSON.stringify(summary)}` }] } };
  }
  if (references.length && a.force !== true) {
    const list = references.slice(0, 10).map((r) => `${r.kindLabel} ${r.id}${r.name ? ` (${r.name})` : ""}${r.where.length ? ` [${r.where.slice(0, 2).join(", ")}]` : ""}`).join(" / ");
    return { kind: "return", result: { isError: true, content: [{ type: "text", text: `エラー: ${target.label} は、${references.length} 件の設計から参照されているため、消していません (${list}${references.length > 10 ? " ほか" : ""})。参照元を直してから消すか、参照切れになってよいときだけ force: true を付けてください。${JSON.stringify(summary)}${codeTag("CONFLICT", name)}` }] } };
  }
  // 消す前に、いまの内容を保存前の版に残す。残せなかったら消さない (#1798)
  let kept: RemovedVersion | null = null;
  try {
    for (const [i, f] of target.files.entries()) {
      const k = await backupBeforeRemove(f);
      if (i === 0) kept = k;
    }
  } catch (e) {
    return { kind: "return", result: { isError: true, content: [{ type: "text", text: `エラー: ${e instanceof Error ? e.message : String(e)}` }] } };
  }
  const restore = restoreOf(target, kept);
  return {
    kind: "proceed",
    after: (res: unknown) => {
      const r = res as { isError?: boolean; content?: Array<{ type?: string; text?: unknown }> };
      if (!r || r.isError || !Array.isArray(r.content)) return res;
      const first = typeof r.content[0]?.text === "string" ? r.content[0].text : "";
      let body: Rec;
      try { const parsed = JSON.parse(first) as unknown; body = isRec(parsed) ? parsed : { message: first }; } catch { body = { message: first }; }
      if (body.deleted === false) return res; // handler が消さなかった (使用中など)
      return text({ ...body, deleted: true, target: summary.target, ...(references.length ? { referencesBroken: references } : {}), restore, versionKept: kept });
    },
  };
}
