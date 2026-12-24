/**
 * 設計を写す MCP の道具 designer__copy_design (#1804)。
 *
 * - 種類・元の ID・新しい ID で、設計 1 件を写す (画面・テーブル・処理フロー・業務フロー・帳票・DB のビュー・ビュー定義・シーケンス・
 *   ページレイアウト・汎用定義・独自部品。技術スタックは 1 つしかないので写さない)
 * - 写した設計の uuid は、入れ子の中までふり直す (同じ uuid の設計が 2 つにならないように)。名前は「<元の名前> のコピー」(name で変えられる)
 * - 中の参照 (ほかの設計を指すもの) は、元のまま残す (参照先の設計は写さない)。元の設計自身を指す参照 (自己参照) は、
 *   selfReferences で選ぶ: "copy" (既定。写した設計を指すように替える) / "original" (元の設計を指したまま)。
 *   既定を copy にしたのは、写した画面の「検索して自分に戻る」のような参照が元の設計を指すと、写した画面から元の画面へ飛び、気づきにくいため
 * - 写さないもの: 保存前の版・承認・変更の記録 (履歴)・レビューのコメント (どれも設計の外に、元の ID で残る)・マーカー (authoring.markers。
 *   元の設計への指示・質問なので)・画面フローの遷移 (画面のとき)。返りの notCopied に書く
 * - 既定は予行 (何も書かない)。apply: true で書く。書き込みは、その種類の「丸ごと置き換える道具」に create: true で渡す
 *   (同じ ID があれば断る・登録簿・画面への知らせ・書く直前の版の確かめ #1797・作業先の表示 #1799 が、ほかの道具と同じに効く)。
 *   画面だけは、作る道具 (add_screen と同じ書き込み) で、実体・一覧の登録・フロー図の位置をまとめて書く
 * - 返りは、ほかの書く道具と同じ形 (version・created・この書き込みで増えたスキーマ違反 addedSchemaErrors・id の重なり addedDuplicateIds)
 *
 * 仕様: docs/spec/mcp-design-access.md「設計を写す」
 */
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { randomUUID } from "node:crypto";
import type { ToolHandler, ToolResult } from "../mcpHelpers.js";
import { assertEntityIdMcp } from "../mcpHelpers.js";
import { assertSafeName } from "../security/idValidator.js";
import { omitReadMeta, readFileVersion } from "../writeExpectations.js";
import { writeIssues } from "../mcpReplaceGuard.js";
import { locateEntityFile } from "../fileVersions.js";
import { readProject, listExistingEntityIds, readTable } from "../projectStorage.js";
import { BOTH_FORMS_REFUSAL, layoutComponentsStorageModeOf, readLayoutComponents } from "../projectStorageLayoutComponents.js";
import { resolveDataRoot } from "../storageCore.js";
import { addScreenToFiles } from "../screenFlowFiles.js";
import { wsBridge } from "../wsBridge.js";
import { SCALAR_REF_FIELDS, ARRAY_REF_FIELDS, MAP_VALUE_REF_FIELDS, COMPOSITE_REF_FIELDS } from "../renameEntityConsts.js";
import type { RenameEntityType } from "../renameTypes.js";
import { rewriteGenericRefsInText, rewriteStringsDeep } from "../genericDefinitionRefs.js";
import { readTarget, specOf, targetOf, type PartKind } from "./designPart.js";
import { handleLayoutTool, layoutNodeIdGroups } from "./layout.js";
import { handleTableTool } from "./table.js";
import { handleProcessFlowTool } from "./processFlow.js";
import { handleBusinessFlowTool } from "./businessFlow.js";
import { handleReportTool } from "./report.js";
import { handlePageLayoutTool } from "./pageLayout.js";
import { handleDesignKindsTool } from "./designKinds.js";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const bad = (m: string) => new McpError(ErrorCode.InvalidParams, m);
const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });

export const COPY_KINDS = [
  "screen", "table", "processFlow", "businessFlow", "report", "view", "viewDefinition", "sequence", "pageLayout", "genericDefinition", "layoutComponent",
] as const;
type CopyKind = (typeof COPY_KINDS)[number];

const RENAME_KINDS = new Set<string>(["screen", "table", "processFlow", "sequence", "view", "viewDefinition", "pageLayout"]);

/** 新しい ID がもう使われているか (同じ種類の中で) */
async function idTaken(root: string, kind: CopyKind, id: string, definitionKind?: string): Promise<boolean> {
  if (RENAME_KINDS.has(kind)) {
    if ((await listExistingEntityIds(kind as RenameEntityType, root).catch(() => [] as string[])).includes(id)) return true;
    const project = await readProject(root).catch(() => null);
    const reg = ({ screen: "screens", table: "tables", processFlow: "processFlows", sequence: "sequences", view: "views", viewDefinition: "viewDefinitions", pageLayout: "pageLayouts" } as Record<string, string>)[kind];
    const list = isRecord(project) && isRecord(project.entities) ? project.entities[reg] : undefined;
    return Array.isArray(list) && list.some((e) => isRecord(e) && e.id === id);
  }
  if (kind === "layoutComponent") return (await readLayoutComponents(root)).components.some((c) => isRecord(c) && c.id === id);
  if (kind === "genericDefinition") {
    const t = await targetOf(root, { kind, definitionKind, id });
    return (await readFileVersion(t.file)) !== null;
  }
  const t = await targetOf(root, { kind, id });
  return (await readFileVersion(t.file, t.pick)) !== null;
}

/** 入れ子の中までの uuid をふり直す。元の uuid の文字列が、ほかの欄の値にそのまま入っていれば、それも新しい uuid に替える */
function renewUuids(doc: unknown): { doc: unknown; count: number } {
  const map = new Map<string, string>();
  const collect = (v: unknown): void => {
    if (Array.isArray(v)) v.forEach(collect);
    else if (isRecord(v)) {
      if (typeof v.uuid === "string" && !map.has(v.uuid)) map.set(v.uuid, randomUUID());
      Object.values(v).forEach(collect);
    }
  };
  collect(doc);
  if (map.size === 0) return { doc, count: 0 };
  const { value } = rewriteStringsDeep(doc, (s) => (map.has(s) ? { text: map.get(s)!, count: 1 } : { text: s, count: 0 }));
  return { doc: value, count: map.size };
}

/** 元の設計自身を指す参照の場所 (ID 改名と同じ欄の表で見る)。replaceWith を渡すと、その値に替える */
function selfRefs(kind: CopyKind, doc: unknown, oldId: string, replaceWith?: string, definitionKind?: string): string[] {
  const places: string[] = [];
  if (kind === "genericDefinition") {
    const r = rewriteStringsDeep(doc, (s) => rewriteGenericRefsInText(s, definitionKind ?? "", oldId, replaceWith ?? oldId));
    if (replaceWith !== undefined && isRecord(doc) && isRecord(r.value)) { for (const k of Object.keys(doc)) delete doc[k]; Object.assign(doc, r.value); }
    return r.places.map((p) => p.at);
  }
  if (!RENAME_KINDS.has(kind)) return places;
  const k = kind as RenameEntityType;
  const scalar = new Set(SCALAR_REF_FIELDS[k]);
  const arrays = new Set(ARRAY_REF_FIELDS[k]);
  const maps = new Set(MAP_VALUE_REF_FIELDS[k]);
  const composite = COMPOSITE_REF_FIELDS[k];
  const esc = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");
  const walk = (v: unknown, at: string): void => {
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${at}/${i}`)); return; }
    if (!isRecord(v)) return;
    for (const [key, x] of Object.entries(v)) {
      const here = `${at}/${esc(key)}`;
      if (scalar.has(key) && x === oldId) { places.push(here); if (replaceWith !== undefined) v[key] = replaceWith; continue; }
      if (arrays.has(key) && Array.isArray(x)) {
        x.forEach((e, i) => { if (e === oldId) { places.push(`${here}/${i}`); if (replaceWith !== undefined) x[i] = replaceWith; } });
        continue;
      }
      if (maps.has(key) && isRecord(x)) {
        for (const [mk, mv] of Object.entries(x)) if (mv === oldId) { places.push(`${here}/${esc(mk)}`); if (replaceWith !== undefined) x[mk] = replaceWith; }
        continue;
      }
      const comp = composite.find((c) => c.parent === key);
      if (comp && isRecord(x) && x[comp.sub] === oldId) { places.push(`${here}/${comp.sub}`); if (replaceWith !== undefined) x[comp.sub] = replaceWith; }
      if (x && typeof x === "object") walk(x, here);
    }
  };
  walk(doc, "");
  return places;
}

/** すべての種類の参照の欄 (改名と同じ表) をまとめたもの */
const ALL_REF_KEYS = (() => {
  const scalar = new Set<string>(), arrays = new Set<string>(), maps = new Set<string>(), composite: Array<{ parent: string; sub: string }> = [];
  for (const k of RENAME_KINDS as Set<string>) {
    const t = k as RenameEntityType;
    SCALAR_REF_FIELDS[t].forEach((f) => scalar.add(f)); ARRAY_REF_FIELDS[t].forEach((f) => arrays.add(f)); MAP_VALUE_REF_FIELDS[t].forEach((f) => maps.add(f)); composite.push(...COMPOSITE_REF_FIELDS[t]);
  }
  return { scalar, arrays, maps, composite };
})();

/** ほかの設計への参照 (元の設計自身を除く) の数と、先頭の場所 (元のまま残す。返りで知らせるだけ) */
function otherRefs(doc: unknown, selfId: string, limit = 10): { count: number; places: string[] } {
  const { scalar, arrays, maps, composite } = ALL_REF_KEYS;
  const places: string[] = [];
  let count = 0;
  const hit = (at: string) => { count++; if (places.length < limit) places.push(at); };
  const esc = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");
  const walk = (v: unknown, at: string): void => {
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${at}/${i}`)); return; }
    if (!isRecord(v)) {
      if (typeof v === "string" && /generic-definitions\/[a-z][a-z0-9-]*\//.test(v)) hit(at);
      return;
    }
    for (const [key, x] of Object.entries(v)) {
      const here = `${at}/${esc(key)}`;
      if (scalar.has(key) && typeof x === "string" && x && x !== selfId && !x.startsWith("@")) { hit(here); continue; }
      if (arrays.has(key) && Array.isArray(x)) { x.forEach((e, i) => { if (typeof e === "string" && e !== selfId) hit(`${here}/${i}`); }); continue; }
      if (maps.has(key) && isRecord(x)) { for (const [mk, mv] of Object.entries(x)) if (typeof mv === "string" && mv !== selfId) hit(`${here}/${esc(mk)}`); continue; }
      const comp = composite.find((c) => c.parent === key);
      if (comp && isRecord(x) && typeof x[comp.sub] === "string" && x[comp.sub] !== selfId) hit(`${here}/${comp.sub}`);
      walk(x, here);
    }
  };
  walk(doc, "");
  return { count, places };
}

/** 写した設計の名前の欄 (処理フローは meta.name。汎用定義は名前が ID なので無し) */
function nameHolder(kind: CopyKind, doc: Record<string, unknown>): Record<string, unknown> | null {
  if (kind === "genericDefinition") return null;
  if (kind === "processFlow") return isRecord(doc.meta) ? doc.meta : null;
  return doc;
}

/** テーブルの物理名: 渡されなければ「元の物理名_copy」(使われていれば _copy2, _copy3 …) */
async function physicalNameFor(root: string, base: string, wanted: unknown): Promise<string> {
  const ids = await listExistingEntityIds("table", root).catch(() => [] as string[]);
  const used = new Set<string>();
  for (const id of ids) { const t = await readTable(id, root).catch(() => null); if (isRecord(t) && typeof t.physicalName === "string") used.add(t.physicalName); }
  if (wanted !== undefined) {
    if (typeof wanted !== "string" || !/^[a-z][a-z0-9_]*$/.test(wanted) || wanted.length > 63) throw bad(`physicalName は英小文字で始まる snake_case (英小文字・数字・_、63 文字まで) で指定してください: ${String(wanted)}`);
    if (used.has(wanted)) throw bad(`物理名「${wanted}」のテーブルがすでにあります。別の physicalName を指定してください。何も作っていません`);
    return wanted;
  }
  const stem = `${base}_copy`.slice(0, 58);
  if (!used.has(stem)) return stem;
  for (let n = 2; ; n++) if (!used.has(`${stem}${n}`)) return `${stem}${n}`;
}

/** 中の作る道具を呼ぶ (create: true) */
async function writeCopy(kind: CopyKind, newId: string, doc: Record<string, unknown>, root: string, sessionId: string, definitionKind?: string): Promise<ToolResult> {
  const create = { create: true };
  switch (kind) {
    case "table": return handleTableTool("designer__update_table", { tableId: newId, definition: doc, ...create }, root, sessionId);
    case "processFlow": return handleProcessFlowTool("designer__update_process_flow", { processFlowId: newId, definition: doc, ...create }, root, sessionId);
    case "businessFlow": return handleBusinessFlowTool("designer__save_business_flow", { flowId: newId, flow: doc, ...create }, root, sessionId);
    case "report": return handleReportTool("designer__save_report", { reportId: newId, report: doc, ...create }, root, sessionId);
    case "pageLayout": return handlePageLayoutTool("designer__save_page_layout", { pageLayoutId: newId, data: doc, ...create }, root, sessionId);
    case "view": case "viewDefinition": case "sequence":
      return handleDesignKindsTool("designer__save_design", { kind, id: newId, design: doc, ...create }, root, sessionId);
    case "genericDefinition":
      return handleDesignKindsTool("designer__save_design", { kind, definitionKind, name: newId, design: doc, ...create }, root, sessionId);
    case "layoutComponent": return handleLayoutTool("designer__save_layout_component", { component: doc, ...create }, root, sessionId);
    case "screen": throw new Error("screen は writeScreenCopy で書く");
  }
}

/** 画面を写す: 実体・一覧の登録・フロー図の位置を、作る道具と同じ書き込みでまとめて書く */
async function writeScreenCopy(root: string, sourceId: string, newId: string, doc: Record<string, unknown>, name: string): Promise<{ version: string | null; issues: Awaited<ReturnType<typeof writeIssues>> }> {
  const project = await readProject(root);
  const entities = isRecord(project) && isRecord(project.entities) ? project.entities : {};
  const entry = (Array.isArray(entities.screens) ? entities.screens : []).find((s) => isRecord(s) && s.id === sourceId) as Record<string, unknown> | undefined;
  const purpose = entry?.purpose === "gadget" ? "gadget" : "page";
  await addScreenToFiles(root, {
    id: newId, name, kind: typeof doc.kind === "string" ? doc.kind : typeof entry?.kind === "string" ? entry.kind : undefined,
    path: typeof doc.path === "string" ? doc.path : typeof entry?.path === "string" ? entry.path : undefined,
    purpose, entity: doc, entryExtra: entry,
  });
  wsBridge.broadcast({ wsId: root, event: "projectChanged", data: { screenId: newId } });
  wsBridge.broadcast({ wsId: root, event: "screenChanged", data: { screenId: newId } });
  const version = await readFileVersion((await locateEntityFile(root, "screen", newId)).absPath);
  return { version, issues: await writeIssues(null, doc, specOf("screen").validate, layoutNodeIdGroups) };
}

/** 中の道具の返り (文と JSON の欄) から、JSON の欄をまとめて取り出す */
function fieldsOf(res: ToolResult): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const c of (res as { content?: Array<{ text?: unknown }> })?.content ?? []) {
    if (typeof c.text !== "string") continue;
    try { const v = JSON.parse(c.text); if (isRecord(v)) Object.assign(out, v); } catch { /* 文 */ }
  }
  return out;
}

export const handleDesignCopyTool: ToolHandler = async (name, args, root, sessionId) => {
  if (name !== "designer__copy_design") return null;
  const a = args ?? {};
  const kind = a.kind as CopyKind;
  if (!(COPY_KINDS as readonly string[]).includes(kind)) throw bad(`kind は ${COPY_KINDS.join(" / ")} のどれかです (技術スタックは 1 つしかないので写せません)`);
  const definitionKind = typeof a.definitionKind === "string" ? a.definitionKind : undefined;
  if (kind === "genericDefinition") { try { assertSafeName(a.newId, "newId"); } catch (e) { throw bad(`${(e as Error).message} (汎用定義の newId は、新しい名前)`); } }
  else assertEntityIdMcp(a.newId, "newId");
  const newId = a.newId as string;
  if (a.id === newId) throw bad("newId が元の id と同じです。別の ID を指定してください");
  if (a.selfReferences !== undefined && a.selfReferences !== "original" && a.selfReferences !== "copy") throw bad("selfReferences は copy (写した設計を指すように替える。既定) / original (元の設計を指したまま) のどちらかです");
  if (a.name !== undefined && (typeof a.name !== "string" || !a.name.trim())) throw bad("name は、写した設計の名前 (空でない文字列) です。省略すると「<元の名前> のコピー」");
  if (a.physicalName !== undefined && kind !== "table") throw bad("physicalName は、テーブルを写すときだけ指定します");
  const retarget = a.selfReferences !== "original";
  const apply = a.apply === true || a.apply === "true";

  // 独自部品は、前の形 (layout-components.json) と新しい形 (1 件 1 ファイル) の両方があるときは、予行でも断る (保存の共通の関数と同じ #1801)
  if (kind === "layoutComponent" && (await layoutComponentsStorageModeOf(await resolveDataRoot(root))) === "both") throw bad(BOTH_FORMS_REFUSAL);
  // 元を読む (一部だけ読む道具と同じ探し方。無ければ、その文で断る)
  const source = await targetOf(root, { kind, id: a.id, definitionKind });
  const { version: sourceVersion, doc: raw } = await readTarget(source);
  if (!isRecord(raw)) throw bad(`${source.label} の中身が設計の形 (オブジェクト) ではないため、写せません`);
  const sourceId = source.id as string;
  if (await idTaken(root, kind, newId, definitionKind)) {
    throw bad(`${specOf(kind as PartKind, definitionKind).label}の ID「${newId}」はすでにあります。何も作っていません。別の newId を指定してください`);
  }

  // 写しを作る
  let doc = structuredClone(omitReadMeta(raw)) as Record<string, unknown>;
  const renewed = renewUuids(doc);
  doc = renewed.doc as Record<string, unknown>;
  const now = new Date().toISOString();
  // ID と名前
  if (kind === "processFlow") {
    const meta = isRecord(doc.meta) ? doc.meta : (doc.meta = {}) as Record<string, unknown>;
    meta.id = newId; meta.createdAt = now; meta.updatedAt = now;
  } else if (kind === "genericDefinition") {
    doc.name = newId;
  } else {
    doc.id = newId;
    if ("createdAt" in doc) doc.createdAt = now;
    if ("updatedAt" in doc) doc.updatedAt = now;
  }
  const holder = nameHolder(kind, doc);
  const oldName = holder && typeof holder.name === "string" ? holder.name : (kind === "layoutComponent" && typeof doc.label === "string" ? doc.label : undefined);
  const newName = typeof a.name === "string" ? a.name.trim() : oldName ? `${oldName} のコピー` : undefined;
  if (holder && newName !== undefined) holder.name = newName;
  if (kind === "layoutComponent" && newName !== undefined) doc.label = newName;
  let physicalName: string | undefined;
  if (kind === "table") {
    physicalName = await physicalNameFor(root, typeof doc.physicalName === "string" ? doc.physicalName : newId.replace(/-/g, "_"), a.physicalName);
    doc.physicalName = physicalName;
  }
  // マーカーは写さない (元の設計への指示・質問)
  const notCopied: string[] = [];
  if (isRecord(doc.authoring) && Array.isArray(doc.authoring.markers) && doc.authoring.markers.length) {
    notCopied.push(`マーカー ${doc.authoring.markers.length} 件 (元の設計への指示・質問。元の設計に残る)`);
    doc.authoring = { ...doc.authoring, markers: [] };
  }
  notCopied.push("保存前の版・承認・変更の記録・レビューのコメント (設計の外に、元の ID で残る)");
  if (kind === "screen") notCopied.push("画面フローの遷移 (必要なら designer__add_edge で足す)");
  // ほかの設計への参照 (元のまま残す) の数と、自己参照
  const others = otherRefs(doc, sourceId);
  const selfPlaces = selfRefs(kind, doc, sourceId, retarget ? newId : undefined, definitionKind);

  const summary = {
    kind, from: { id: sourceId, ...(definitionKind ? { definitionKind } : {}), version: sourceVersion }, to: { id: newId, ...(newName ? { name: newName } : {}), ...(physicalName ? { physicalName } : {}) },
    uuidsRenewed: renewed.count,
    selfReferences: { mode: retarget ? "copy" : "original", count: selfPlaces.length, places: selfPlaces.slice(0, 20), ...(selfPlaces.length > 20 ? { more: selfPlaces.length - 20 } : {}), note: retarget ? "元の設計自身を指す参照を、写した設計を指すように替えます" : "元の設計自身を指す参照を、元のまま残します" },
    otherReferences: { count: others.count, places: others.places, note: "ほかの設計への参照は、元のまま残します (参照先の設計は写しません)" },
    notCopied,
  };
  if (!apply) {
    const issues = await writeIssues(null, doc, specOf(kind as PartKind, definitionKind).validate, specOf(kind as PartKind, definitionKind).extraIds);
    const applyWith = { kind, id: sourceId, ...(definitionKind ? { definitionKind } : {}), newId, ...(a.name !== undefined ? { name: a.name } : {}), ...(physicalName ? { physicalName } : {}), selfReferences: retarget ? "copy" : "original", apply: true };
    return json({
      applied: false, ...summary, ...issues, applyWith,
      note: `予行です (何も書いていません)。写すには applyWith をそのまま designer__copy_design に渡します${selfPlaces.length && !retarget ? "。元の設計自身を指す参照が、元の設計を指したまま残ります (selfReferences.places)。写した設計を指すようにするなら selfReferences を省く (既定の copy)" : ""}`,
    });
  }

  if (kind === "screen") {
    const r = await writeScreenCopy(root, sourceId, newId, doc, newName ?? newId);
    return json({ applied: true, ...summary, version: r.version, created: true, replaced: false, ...r.issues, note: "写しました。続けて直すときは、この version を baseVersion に渡します。設計の確認は designer__check_design で" });
  }
  const res = await writeCopy(kind, newId, doc, root, sessionId, definitionKind);
  const f = fieldsOf(res);
  const firstText = (res as { content?: Array<{ text?: unknown }> })?.content?.[0]?.text;
  if ((res as { isError?: boolean }).isError) {
    return { isError: true, content: [{ type: "text" as const, text: `${typeof firstText === "string" ? firstText : "写せませんでした"} (写しを、中で作る道具に渡して断られました。何も書いていません)` }] };
  }
  return json({
    applied: true, ...summary, version: f.version ?? null, created: f.created ?? true, replaced: false,
    addedSchemaErrors: f.addedSchemaErrors ?? [], addedDuplicateIds: f.addedDuplicateIds ?? [], ...(typeof f.editing === "string" ? { editing: f.editing } : {}),
    note: "写しました。続けて直すときは、この version を baseVersion に渡します。設計の確認は designer__check_design で",
  });
};
