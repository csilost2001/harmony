/**
 * 設計の一部だけを読む・直す MCP の道具 (#1800)。
 *
 * - designer__get_design_part: 種類・ID・場所 (designPointer.ts の書き方) で、設計の一部だけを返す (形だけ = outline も)
 * - designer__patch_design: 種類・ID と、操作 (入れる・替える・消す・動かす) の並びを受けて、全部できるか全部しないかで直す。
 *   既定は予行 (apply: true で保存)。返りは、変わった所と、この変更で増えたスキーマ違反・id の重なりだけ (全体を返さない)
 *
 * 書き込みは、その種類の「丸ごと置き換える道具」(update_table・save_report など) に、直したあとの全体と、いま読んだ版を渡して行う
 * (登録簿の名前の写し・画面への知らせ・作成日時と uuid の引き継ぎ・書く直前の版の確かめ #1797 が、置き換えの道具と同じに効く)。
 * 版の確かめ: baseVersion (読んだときの版) が要る。いまの版と違っても、操作が触る場所がその間に変わっていなければ、
 * いまの中身に当てる (直す場所に触らないほかの変更とは、両方が残る)。触る場所が変わっていれば、書かずに断る。
 * ID を変える操作は断り、参照もまとめて直す道具 (rename_entity・rename_screen_item) を案内する。
 * 仕様: docs/spec/mcp-design-access.md「設計の一部だけを読む・直す」
 */
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import path from "node:path";
import type { ErrorObject } from "ajv";
import type { ToolHandler, ToolResult } from "../mcpHelpers.js";
import { assertEntityIdMcp } from "../mcpHelpers.js";
import { assertSafeName } from "../security/idValidator.js";
import { locateEntityFile } from "../fileVersions.js";
import { erLayoutFile, genericDefinitionsDir, harmonyFile, resolveDataRoot } from "../storageCore.js";
import { readVersioned, snapshotOfVersion, type VersionPick } from "../writeExpectations.js";
import { validateDocSchema, validateEntitySchema, validateGenericDefinitionSchema } from "../projectStorageSchema.js";
import { writeIssues } from "../mcpReplaceGuard.js";
import { codeTag } from "../mcpGuard.js";
import { GENERIC_DEFINITION_KINDS } from "../designSearch.js";
import { loadDesignInputFromRoot, withEntityReplaced } from "../designInput.js";
import { buildDesignDocument } from "@harmony/shared";
import {
  addedLocalRefBreaks, applyOp, changedPlaces, compactValue, conflictOf, DesignPathError, deepEqual, outlineOf, pointerOf, readOps, resolvePath, valueAt,
  type OpResult, type PatchOp, type Token,
} from "../designPointer.js";
import { handleLayoutTool, componentTarget, layoutNodeIdGroups } from "./layout.js";
import { handleTableTool } from "./table.js";
import { handleProcessFlowTool } from "./processFlow.js";
import { handleBusinessFlowTool } from "./businessFlow.js";
import { handleReportTool } from "./report.js";
import { handlePageLayoutTool } from "./pageLayout.js";
import { handleDesignKindsTool, techStackPick } from "./designKinds.js";
import { allStepIdsOf } from "./flowBatch.js";
import { handleDesignOpsTool, validateErLayout } from "./designOps.js";
import { collectionVersionSnapshot, isCollectionSplitAt, readCollectionVersioned } from "../collectionStorage.js";
import { ER_LAYOUT_DEF } from "@harmony/shared";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const bad = (m: string) => new McpError(ErrorCode.InvalidParams, m);
const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });
const truthy = (v: unknown): boolean => v === true || v === "true";

export const PART_KINDS = [
  "screen", "table", "processFlow", "businessFlow", "report", "view", "viewDefinition", "sequence", "pageLayout", "genericDefinition", "techStack", "layoutComponent",
  // ER 図の配置 (テーブルの位置・論理リレーション。1 つしかないので id は要らない。#1804)
  "erLayout",
] as const;
export type PartKind = (typeof PART_KINDS)[number];

/** 一度に返す値の上限 (文字数)。超えたら形だけ (outline) を返す */
export const PART_VALUE_MAX_CHARS = 100_000;
/** 1 回の操作の上限 */
export const PATCH_OPS_MAX = 100;
/** 書く直前に、ほかの書き込みが入ったときの、読み直しの回数 */
const RETRIES = 5;

export interface Target {
  kind: PartKind;
  /** 返りに出す id (技術スタックは無し) */
  id?: string;
  definitionKind?: string;
  file: string;
  pick?: VersionPick;
  /** 人と AI が読む名前 */
  label: string;
  /** 読み直す道具に渡す引数 (案内に出す) */
  readArgs: Record<string, unknown>;
  /**
   * 1 つのファイルでない設計 (1 つ 1 ファイルに分けた ER 図の配置。#1831) の読み方: 版と中身・覚えている版の中身。渡すと file の代わりに使う
   */
  reader?: { read: () => Promise<{ version: string; value: unknown } | null>; snapshot: (version: string) => unknown };
}

export interface KindSpec {
  label: string;
  /** その設計自身の ID の場所 (変える操作を断る)。技術スタックは無し */
  entityIdPath: Token[] | null;
  /** designer__rename_entity の entityType (改名の道具がある種類だけ) */
  renameEntityType?: string;
  validate: ((d: unknown) => Promise<ErrorObject[]>) | null;
  extraIds?: (d: unknown) => Record<string, string[]>;
  /** 直せる最上位の欄 (省略はすべて) と、ほかの欄を直したいときの案内 */
  writable?: { keys: string[]; otherwise: string };
  /** 中で使う、丸ごと置き換える道具 */
  writeTool: string;
}

const flowStepIds = (d: unknown): Record<string, string[]> => ({ "工程 (アクションをまたぐ)": isRecord(d) ? allStepIdsOf(d as never) : [] });
const genericValidate = (dk: string) => async (d: unknown) => (await validateGenericDefinitionSchema(dk, d)) ?? [];

export function specOf(kind: PartKind, definitionKind?: string): KindSpec {
  switch (kind) {
    case "screen": return {
      label: "画面", entityIdPath: ["id"], renameEntityType: "screen", validate: (d) => validateEntitySchema("screen", d), extraIds: layoutNodeIdGroups,
      writable: { keys: ["items", "layout", "refreshIntervalSeconds", "stream"], otherwise: "画面の名前・説明・道などは designer__update_screen で直します" },
      writeTool: "designer__set_screen_layout",
    };
    case "table": return { label: "テーブル", entityIdPath: ["id"], renameEntityType: "table", validate: (d) => validateEntitySchema("table", d), writeTool: "designer__update_table" };
    case "processFlow": return { label: "処理フロー", entityIdPath: ["meta", "id"], renameEntityType: "processFlow", validate: (d) => validateEntitySchema("processFlow", d), extraIds: flowStepIds, writeTool: "designer__update_process_flow" };
    case "businessFlow": return { label: "業務フロー", entityIdPath: ["id"], validate: (d) => validateDocSchema("businessFlow", d), writeTool: "designer__save_business_flow" };
    case "report": return { label: "帳票", entityIdPath: ["id"], validate: (d) => validateDocSchema("report", d), writeTool: "designer__save_report" };
    case "view": return { label: "DB のビュー", entityIdPath: ["id"], renameEntityType: "view", validate: (d) => validateDocSchema("view", d), writeTool: "designer__save_design" };
    case "viewDefinition": return { label: "ビュー定義", entityIdPath: ["id"], renameEntityType: "viewDefinition", validate: (d) => validateDocSchema("viewDefinition", d), writeTool: "designer__save_design" };
    case "sequence": return { label: "シーケンス", entityIdPath: ["id"], renameEntityType: "sequence", validate: (d) => validateDocSchema("sequence", d), writeTool: "designer__save_design" };
    case "pageLayout": return { label: "ページレイアウト", entityIdPath: ["id"], renameEntityType: "pageLayout", validate: (d) => validateDocSchema("pageLayout", d), writeTool: "designer__update_page_layout" };
    case "genericDefinition": return { label: "汎用定義", entityIdPath: ["name"], validate: genericValidate(definitionKind ?? ""), writeTool: "designer__save_design" };
    case "techStack": return { label: "技術スタック", entityIdPath: null, validate: null, writeTool: "designer__save_tech_stack" };
    case "erLayout": return { label: "ER 図の配置", entityIdPath: null, validate: validateErLayout, writeTool: "designer__save_er_layout" };
    case "layoutComponent": return { label: "独自部品", entityIdPath: ["id"], validate: null, extraIds: layoutNodeIdGroups, writeTool: "designer__save_layout_component" };
  }
}

/** 引数から、対象の設計のファイルを決める */
export async function targetOf(root: string, a: Record<string, unknown>): Promise<Target> {
  const kind = a.kind as PartKind;
  if (!(PART_KINDS as readonly string[]).includes(kind)) throw bad(`kind は ${PART_KINDS.join(" / ")} のどれかです`);
  if (kind === "techStack") return { kind, file: harmonyFile(root), pick: techStackPick, label: "技術スタック (harmony.json の techStack)", readArgs: { kind } };
  if (kind === "erLayout") {
    const file = erLayoutFile(await resolveDataRoot(root));
    // 1 つ 1 ファイルの形 (#1831) は、まとめた全体を読む (版はまとめた全体の版。get_er_layout と同じ)
    if (await isCollectionSplitAt(ER_LAYOUT_DEF, root)) {
      return { kind, file, label: "ER 図の配置 (er-layout.json)", readArgs: { kind }, reader: { read: () => readCollectionVersioned(ER_LAYOUT_DEF, root), snapshot: (v) => collectionVersionSnapshot(ER_LAYOUT_DEF, v) } };
    }
    return { kind, file, label: "ER 図の配置 (er-layout.json)", readArgs: { kind } };
  }
  if (kind === "genericDefinition") {
    const dk = a.definitionKind;
    if (typeof dk !== "string" || !(GENERIC_DEFINITION_KINDS as readonly string[]).includes(dk)) throw bad(`genericDefinition には definitionKind が必要です (${GENERIC_DEFINITION_KINDS.join(" / ")})`);
    try { assertSafeName(a.id, "id"); } catch (e) { throw bad(`${(e as Error).message} (genericDefinition の id は、汎用定義の名前)`); }
    const file = path.join(genericDefinitionsDir(await resolveDataRoot(root), dk), `${a.id as string}.json`);
    return { kind, id: a.id as string, definitionKind: dk, file, label: `汎用定義 ${dk}「${a.id as string}」`, readArgs: { kind, definitionKind: dk, id: a.id } };
  }
  assertEntityIdMcp(a.id, "id");
  const id = a.id;
  if (kind === "layoutComponent") {
    const t = await componentTarget(root, id); // 保存の形 (1 つのファイル / 1 件 1 ファイル) にかかわらず、部品の中身 (#1801)
    return { kind, id, file: t.file, pick: t.pick, label: `独自部品 ${id}`, readArgs: { kind, id } };
  }
  const resourceType = ({
    screen: "screen", table: "table", processFlow: "process-flow", businessFlow: "business-flow", report: "report", view: "view",
    viewDefinition: "view-definition", sequence: "sequence", pageLayout: "page-layout",
  } as const)[kind];
  const file = (await locateEntityFile(root, resourceType, id)).absPath;
  return { kind, id, file, label: `${specOf(kind).label} ${id}`, readArgs: { kind, id } };
}

export async function readTarget(t: Target): Promise<{ version: string; doc: unknown }> {
  let got: Awaited<ReturnType<typeof readVersioned>>;
  try { got = t.reader ? await t.reader.read() : await readVersioned(t.file, t.pick); }
  catch (e) { throw bad(`${t.label} のファイルを JSON として読めません (${(e as Error).message})。designer__check_design で確かめてください`); }
  if (!got) throw bad(`${t.label} が見つかりません (一覧の道具で id を確かめてください。作るときは、その種類の作る道具を使います)`);
  return { version: got.version, doc: got.value };
}

// ── ID を変える操作を断る ─────────────────────────────────────────

function idRefusal(spec: KindSpec, t: Target, tokens: Token[], oldId: unknown, newId: unknown): string {
  const at = pointerOf(tokens);
  const head = `${at} の ID「${String(oldId)}」を${newId === undefined ? "消す" : `「${String(newId)}」に変える`}操作は、この道具では行いません (ID を変えると、ほかの設計からの参照が切れるため)。何も変えていません。`;
  const isEntity = !!spec.entityIdPath && deepEqual(tokens, spec.entityIdPath);
  if (tokens[tokens.length - 1] === "uuid") return `${head}uuid は変えられません (作ったときに決まる値です)`;
  if (isEntity) {
    if (spec.renameEntityType) return `${head}${spec.label}の ID を変えるときは designer__rename_entity (entityType: "${spec.renameEntityType}", oldId: "${String(oldId)}", newId: "<新しい ID>"。既定は予行、apply: true で実行) を使います。参照もまとめて直ります`;
    return `${head}${spec.label}の ID は、改名の道具がないため変えられません。新しい ID で作り、参照を designer__find_references で確かめて付け替え (designer__replace_references)、古いものを消します`;
  }
  if (t.kind === "screen" && tokens[0] === "items" && tokens.length <= 3) {
    return `${head}画面項目の ID を変えるときは designer__rename_screen_item (screenId: "${t.id}", oldId: "${String(oldId)}", newId: "<新しい ID>") を使います。画面のイベント・処理フローなどからの参照もまとめて直ります`;
  }
  return `${head}参照しているものは designer__find_references で確かめられます。どうしても別の ID にするときは、remove と insert で作り直し、参照を直してください`;
}

/**
 * ほかから指される ID か。uuid はどこでも。id は、配列の要素の id と、その設計自身の id の欄だけ
 * (配列の要素でない物の中の id は、工程の resource.id のような、式や値のことがあるため。@ で始まる式も除く)
 */
function isIdentity(spec: KindSpec, abs: readonly Token[], key: "id" | "uuid", value: string, holderInArray: boolean): boolean {
  if (key === "uuid") return true;
  if (value.trimStart().startsWith("@")) return false;
  return holderInArray || (!!spec.entityIdPath && deepEqual(abs, spec.entityIdPath));
}

/** 値の中の、ほかから指される ID (isIdentity) の場所 (値からの相対) と値。base は値の場所、inArray は値そのものが配列の要素か */
function idEntries(spec: KindSpec, v: unknown, base: Token[], inArray: boolean, at: Token[] = [], out: Array<{ at: Token[]; key: "id" | "uuid"; value: string }> = []): typeof out {
  if (Array.isArray(v)) v.forEach((x, i) => idEntries(spec, x, base, true, [...at, i], out));
  else if (isRecord(v)) {
    for (const k of ["id", "uuid"] as const) {
      const x = v[k];
      if (typeof x === "string" && isIdentity(spec, [...base, ...at, k], k, x, inArray)) out.push({ at: [...at, k], key: k, value: x });
    }
    for (const [k, x] of Object.entries(v)) if (x && typeof x === "object") idEntries(spec, x, base, false, [...at, k], out);
  }
  return out;
}

/** 値の中のすべての id・uuid の値 (替えたあとの値に、前の ID が残っているかを見る) */
function allIdValues(v: unknown, out = { id: new Set<string>(), uuid: new Set<string>() }): typeof out {
  if (Array.isArray(v)) for (const x of v) allIdValues(x, out);
  else if (isRecord(v)) {
    for (const k of ["id", "uuid"] as const) if (typeof v[k] === "string") out[k].add(v[k] as string);
    for (const x of Object.values(v)) if (x && typeof x === "object") allIdValues(x, out);
  }
  return out;
}

/** 操作を当てる前に、ID を変える・重ねる操作でないかを確かめる (doc は、前の操作までを当てた中身) */
function assertIdRules(spec: KindSpec, t: Target, doc: unknown, op: PatchOp, i: number): PatchOp {
  const fail = (m: string, code: DesignPathError["code"] = "ID_CHANGE"): never => { throw new DesignPathError(`ops[${i}]: ${m}`, code); };
  if (op.op === "replace" || op.op === "remove") {
    const r = resolvePath(doc, op.path);
    const last = r.tokens[r.tokens.length - 1];
    const parent = valueAt(doc, r.tokens.slice(0, -1));
    const holderInArray = Array.isArray(valueAt(doc, r.tokens.slice(0, -2))) && r.tokens.length >= 2;
    const old = valueAt(doc, r.tokens);
    // ID の欄そのものを替える・消す
    if (isRecord(parent) && (last === "id" || last === "uuid" || (spec.entityIdPath && deepEqual(r.tokens, spec.entityIdPath)))) {
      const key = last === "uuid" ? "uuid" : "id";
      if (typeof old === "string" && isIdentity(spec, r.tokens, key, old, holderInArray) && (op.op === "remove" || !deepEqual(old, op.value))) {
        fail(idRefusal(spec, t, r.tokens, old, op.op === "remove" ? undefined : op.value));
      }
    }
    if (op.op === "replace" && old && typeof old === "object") {
      // uuid を持つ物 1 つを替えるとき、uuid を省けば元の値を引き継ぐ
      if (isRecord(old) && typeof old.uuid === "string" && isRecord(op.value) && op.value.uuid === undefined) op = { ...op, value: { ...op.value, uuid: old.uuid } };
      // 物 1 つ・配列・部品の木を丸ごと替えるときも、中の ID を変えさせない (#1800 の指摘)。替える前の値の中にあった ID (isIdentity) が、
      // 替えたあとの値の中から消えていれば、変えた (か消した) とみなして断る。1 つを消すときは remove、新しく足すときは insert (どちらも ID は変えない)
      const inArray = Array.isArray(parent);
      const after = allIdValues(op.value);
      for (const e of idEntries(spec, old, r.tokens, inArray)) {
        if (after[e.key].has(e.value)) continue;
        if (e.at.length === 1 && e.key === "id" && isRecord(op.value) && op.value.id === undefined) {
          fail(`${pointerOf(r.tokens)} を替える値に id がありません。いまの id「${e.value}」をそのまま入れてください (省くと ID が消えます)。何も変えていません`);
        }
        const same = valueAt(op.value, e.at);
        const where = e.at.length === 1 ? "" : ` (丸ごと替える値の中で、この ${e.key} が無くなっています。1 つを消すときは op: "remove"、足すときは op: "insert" を使います)`;
        fail(`${idRefusal(spec, t, [...r.tokens, ...e.at], e.value, typeof same === "string" ? same : undefined)}${where}`);
      }
    }
  }
  if (op.op === "insert" && isRecord(op.value) && typeof op.value.id === "string") {
    let container: unknown;
    try {
      const r = resolvePath(doc, op.path, "insert");
      container = valueAt(doc, r.tokens.slice(0, -1));
    } catch { return op; } // 場所の誤りは、当てるときに出る
    if (Array.isArray(container) && container.some((x) => isRecord(x) && x.id === (op.value as Record<string, unknown>).id)) {
      fail(`同じ id「${op.value.id}」のものが、入れる先にもうあります。別の id にするか、いまあるものを直すときは op: "replace" を使ってください。何も変えていません`, "EXISTS");
    }
  }
  return op;
}

/** 直せない最上位の欄を触っていないか */
function assertWritable(spec: KindSpec, t: Target, doc: unknown, op: PatchOp, i: number): void {
  if (!spec.writable) return;
  for (const p of [op.path, ...(op.from ? [op.from] : [])]) {
    let first: Token | undefined;
    try { first = resolvePath(doc, p, "insert").tokens[0]; } catch { continue; }
    if (first !== undefined && !spec.writable.keys.includes(String(first))) {
      throw new DesignPathError(`ops[${i}]: ${t.label} の「${String(first)}」は、この道具では直せません (直せるのは ${spec.writable.keys.join("・")})。${spec.writable.otherwise}。何も変えていません`);
    }
  }
}

/** 操作の並びを、全部当てる (1 つでも当たらなければ、例外で、何も変えない) */
export function applyAll(spec: KindSpec, t: Target, doc: unknown, ops: readonly PatchOp[]): { next: unknown; changes: OpResult[] } {
  const next = structuredClone(doc);
  const changes: OpResult[] = [];
  ops.forEach((raw, i) => {
    try {
      assertWritable(spec, t, next, raw, i);
      const op = assertIdRules(spec, t, next, raw, i);
      changes.push(applyOp(next, op));
    } catch (e) {
      if (e instanceof DesignPathError) {
        let msg = e.message.startsWith(`ops[${i}]`) ? e.message : `ops[${i}] (${raw.op} ${raw.path}): ${e.message}`;
        // 替える場所の欄が無いとき: 新しく足すなら insert (まとめ役の指摘)
        if (raw.op === "replace" && e.code === "NOT_FOUND") {
          try { if (!resolvePath(next, raw.path, "insert").exists) msg += `。新しく足すときは op: "insert" を使います (replace は、いまある所を替えるだけ)`; } catch { /* 親も無い */ }
        }
        throw new DesignPathError(msg, e.code);
      }
      throw e;
    }
  });
  return { next, changes };
}

// ── 断りの返り ─────────────────────────────────────────

const PATCH_TOOL = "designer__patch_design";
const READ_TOOL = "designer__get_design_part";

function refusal(reason: "version-required" | "version-mismatch" | "version-unknown" | "conflict" | "changed-while-writing", t: Target, currentVersion: string, baseVersion?: string, detail?: string) {
  const read = `${READ_TOOL} (${JSON.stringify(t.readArgs)}, 直す場所の path)`;
  const reread = `${read} で直す場所を読み直してから、操作をいまの中身に当て直し、その返りの version を baseVersion に付けて呼び直してください (いまの版: ${currentVersion})。ほかの変更を消してよいと決めたときだけ overwrite: true を付けます`;
  const text = {
    "version-required": `${t.label} を直す前に、版を確かめます。baseVersion (読んだときの版) が渡されていないので、読んだあとにほかの人・AI が変えたかどうかを確かめられません。何も書いていません。${reread}`,
    "version-mismatch": `ほかの変更があります。読み直してください。${t.label} は、渡した版 (baseVersion: ${baseVersion}) を読んだあとに変えられています。何も書いていません。${reread}`,
    "version-unknown": `ほかの変更があります。読み直してください。${t.label} は、渡した版 (baseVersion: ${baseVersion}) を読んだあとに変えられていて、その版の中身をサーバが覚えていない (サーバの再起動・古い版) ため、直す場所が変わったかを確かめられません。何も書いていません。${reread}`,
    "conflict": `ほかの変更があります。読み直してください。${t.label} の、直す場所が、渡した版 (baseVersion: ${baseVersion}) を読んだあとに変えられています (${detail})。何も書いていません。${reread}`,
    "changed-while-writing": `ほかの変更があります。${t.label} は、確かめてから書くまでの間に、何度もほかの書き込みで変わりました (${RETRIES} 回やり直しました)。何も書いていません。読み直さずに、同じ引数のままもう一度呼んでください (直す場所が変わっていなければ、ほかの変更と合わせて書きます。多くはそれで通ります)。それでも断られるときは、${reread}`,
  }[reason];
  return {
    isError: true,
    content: [
      { type: "text" as const, text: `${text}${codeTag("CONFLICT", PATCH_TOOL)}` },
      { type: "text" as const, text: JSON.stringify({ refused: true, reason, currentVersion, ...(baseVersion ? { baseVersion } : {}), ...(detail ? { detail } : {}), readWith: READ_TOOL, readArgs: t.readArgs, written: false }) },
    ],
  };
}

// ── 中の置き換えの道具を呼ぶ ─────────────────────────────────────────

async function writeThrough(t: Target, spec: KindSpec, before: unknown, next: Record<string, unknown>, version: string, root: string, sessionId: string): Promise<ToolResult> {
  const base = { baseVersion: version };
  switch (t.kind) {
    case "screen": {
      const layout = next.layout;
      if (!isRecord(layout) || layout.version !== 1 || !Array.isArray(layout.nodes)) {
        throw bad(`${t.label} の layout が { version: 1, nodes: [...] } の形になっていません (部品の木がまだ無い画面は、先に designer__set_screen_layout で作ります)。何も書いていません`);
      }
      const had = isRecord(before) ? before : {};
      // 一部だけ直したので、消した欄 (読み直しの間隔・流し) は null (取り除く) で渡す。省くと原本の値が残る
      const optional = (k: "refreshIntervalSeconds" | "stream") => (next[k] !== undefined ? { [k]: next[k] } : had[k] !== undefined ? { [k]: null } : {});
      return handleLayoutTool(spec.writeTool, { screenId: t.id, layout, items: Array.isArray(next.items) ? next.items : [], ...optional("refreshIntervalSeconds"), ...optional("stream"), ...base }, root, sessionId);
    }
    case "table": return handleTableTool(spec.writeTool, { tableId: t.id, definition: next, ...base }, root, sessionId);
    case "processFlow": return handleProcessFlowTool(spec.writeTool, { processFlowId: t.id, definition: next, ...base }, root, sessionId);
    case "businessFlow": return handleBusinessFlowTool(spec.writeTool, { flowId: t.id, flow: next, ...base }, root, sessionId);
    case "report": return handleReportTool(spec.writeTool, { reportId: t.id, report: next, ...base }, root, sessionId);
    case "pageLayout": return handlePageLayoutTool(spec.writeTool, { pageLayoutId: t.id, definition: next, ...base }, root, sessionId);
    case "view": case "viewDefinition": case "sequence":
      return handleDesignKindsTool(spec.writeTool, { kind: t.kind, id: t.id, design: next, ...base }, root, sessionId);
    case "genericDefinition":
      return handleDesignKindsTool(spec.writeTool, { kind: "genericDefinition", definitionKind: t.definitionKind, name: t.id, design: next, ...base }, root, sessionId);
    case "techStack": return handleDesignKindsTool(spec.writeTool, { techStack: next, ...base }, root, sessionId);
    case "erLayout": return handleDesignOpsTool(spec.writeTool, { layout: next, ...base }, root, sessionId);
    case "layoutComponent": return handleLayoutTool(spec.writeTool, { component: next, ...base }, root, sessionId);
  }
}

/** 中の道具の返り (文と JSON の欄) から、JSON の欄をまとめて取り出す */
function fieldsOf(res: ToolResult): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const content = (res as { content?: Array<{ text?: unknown }> })?.content ?? [];
  for (const c of content) {
    if (typeof c.text !== "string") continue;
    try { const v = JSON.parse(c.text); if (isRecord(v)) Object.assign(out, v); } catch { /* 文の返り */ }
  }
  return out;
}

const firstText = (res: ToolResult): string => {
  const t = (res as { content?: Array<{ text?: unknown }> })?.content?.[0]?.text;
  return typeof t === "string" ? t : "";
};

/** 中の道具の長い文を、そのまま返さない */
const clip = (text: string, max = 1500): string => (text.length > max ? `${text.slice(0, max)}… (ほか ${text.length - max} 文字を省きました)` : text);

/**
 * この変更で増えた要確認 (参照切れ・同じ名前の重なりなど。設計の点検 designer__check_design と同じ点検)。
 * 直す前 (いまの中身) と後の中身で、その設計 1 件だけを差し替えて点検し、後にだけある指摘を返す。点検の入力に載らない種類は空
 */
async function addedCheckIssues(root: string, t: Target, before: unknown, after: unknown, base: unknown, limit = 20): Promise<Array<{ severity: string; message: string; detail?: string }>> {
  // 設計の中の参照切れ (インデックスが指す列・部品が指す項目など。ほかの人が消したものを、こちらの変更が指すとき)
  const local = addedLocalRefBreaks(base ?? before, before, after, limit).map((r) => ({
    severity: "warning", message: `${r.at} の ${r.key}「${r.value}」が指すものが、この設計の中にありません (読んだあとに消された・この変更で消した)`,
  }));
  if (t.id === undefined) return local;
  try {
    const { input } = await loadDesignInputFromRoot(root);
    const bi = withEntityReplaced(input, t.kind, t.id, before, t.definitionKind);
    const ai = withEntityReplaced(input, t.kind, t.id, after, t.definitionKind);
    if (!bi || !ai) return local;
    const key = (i: { severity: string; message: string; detail?: string }) => `${i.severity}|${i.message}|${i.detail ?? ""}`;
    const known = new Set(buildDesignDocument(bi).issues.map(key));
    const out: Array<{ severity: string; message: string; detail?: string }> = [...local];
    for (const i of buildDesignDocument(ai).issues) {
      if (i.severity === "info" || known.has(key(i))) continue;
      known.add(key(i));
      out.push({ severity: i.severity, message: i.message, ...(i.detail && i.detail !== i.message ? { detail: i.detail } : {}) });
      if (out.length >= limit) break;
    }
    return out.slice(0, limit);
  } catch { return local; } // 点検が落ちても、直す道具は止めない (点検は designer__check_design で)
}

// ── 道具 ─────────────────────────────────────────

const PART_TOOLS = new Set([READ_TOOL, PATCH_TOOL]);

export const handleDesignPartTool: ToolHandler = async (name, args, root, sessionId) => {
  if (!PART_TOOLS.has(name)) return null;
  const a = args ?? {};
  const t = await targetOf(root, a);
  const spec = specOf(t.kind, t.definitionKind);
  const ident = { kind: t.kind, ...(t.id !== undefined ? { id: t.id } : {}), ...(t.definitionKind ? { definitionKind: t.definitionKind } : {}) };

  if (name === READ_TOOL) {
    const { version, doc } = await readTarget(t);
    const p = a.path === undefined ? "" : a.path;
    let r;
    try { r = resolvePath(doc, p); } catch (e) { if (e instanceof DesignPathError) throw bad(e.message.replace(/何も変えていません/, "")); throw e; }
    const value = valueAt(doc, r.tokens);
    const size = JSON.stringify(value)?.length ?? 0;
    const wantOutline = truthy(a.outline);
    const tooLarge = !wantOutline && size > PART_VALUE_MAX_CHARS;
    return json({
      ...ident, path: p, at: pointerOf(r.tokens), version,
      ...(wantOutline || tooLarge ? { outline: outlineOf(value) } : { value }),
      ...(tooLarge ? { note: `値が大きい (${size} 文字) ので、形だけ (outline) を返しました。中の 1 つを path で指して読んでください (例: ${pointerOf(r.tokens) || ""}/[id=<id>])` } : {}),
      hint: "直すときは designer__patch_design に、この version を baseVersion として渡します",
    });
  }

  // ── designer__patch_design ──
  let ops: PatchOp[];
  try { ops = readOps(a.ops, PATCH_OPS_MAX); } catch (e) { throw bad((e as Error).message); }
  if (a.baseVersion !== undefined && (typeof a.baseVersion !== "string" || !a.baseVersion)) throw bad("baseVersion は、読む道具の返りの version (文字列) で指定してください");
  const apply = truthy(a.apply);
  const overwrite = truthy(a.overwrite);
  const baseVersion = a.baseVersion as string | undefined;

  for (let attempt = 0; ; attempt++) {
    const cur = await readTarget(t);
    let mergedInfo: Record<string, unknown> = {};
    let baseDoc: unknown = null;
    if (!overwrite && baseVersion !== undefined && baseVersion !== cur.version) {
      const base = t.reader ? t.reader.snapshot(baseVersion) : snapshotOfVersion(t.file, baseVersion, t.pick);
      if (base === undefined) return refusal("version-unknown", t, cur.version, baseVersion);
      const why = conflictOf(base, cur.doc, ops);
      if (why) return refusal("conflict", t, cur.version, baseVersion, why);
      baseDoc = base;
      const diff = changedPlaces(base, cur.doc);
      mergedInfo = {
        merged: true, baseVersion, changedSinceRead: diff.places, ...(diff.more ? { changedSinceReadMore: diff.more } : {}),
        mergedNote: "読んだあとに、ほかの人・AI が別の場所を変えていました (changedSinceRead)。直す場所と、場所を指す手がかりは変わっていなかったので、いまの中身に当てました (両方の変更が残ります)。両方を合わせた結果で増えた問題は addedSchemaErrors・addedCheckIssues・addedDuplicateIds に出ます",
      };
    }
    if (apply && !overwrite && baseVersion === undefined) return refusal("version-required", t, cur.version);

    let next: unknown;
    let changes: OpResult[];
    try { ({ next, changes } = applyAll(spec, t, cur.doc, ops)); }
    catch (e) { if (e instanceof DesignPathError) throw bad(e.message); throw e; }
    const summary = changes.map((c) => ({ ...c, ...(c.before !== undefined ? { before: compactValue(c.before) } : {}), ...(c.after !== undefined ? { after: compactValue(c.after) } : {}) }));
    const mergedNote = mergedInfo;

    if (deepEqual(next, cur.doc)) {
      return json({ applied: false, ...ident, version: cur.version, changed: summary, ...mergedNote, note: "当てても中身は変わりません (何も書いていません)" });
    }
    if (!apply) {
      const issues = await writeIssues(cur.doc, next, spec.validate, spec.extraIds);
      const checks = await addedCheckIssues(root, t, cur.doc, next, baseDoc);
      // 保存するときに、そのまま渡せる形: 同じ操作と、この予行で確かめた版 (このあとにほかの変更が入っても、保存のときに同じ決まりで確かめる)
      const applyWith = { ...ident, ops, baseVersion: cur.version, apply: true };
      return json({
        applied: false, ...ident, version: cur.version, changed: summary, ...issues, addedCheckIssues: checks, ...mergedNote, applyWith,
        note: "予行です (何も書いていません)。保存するには applyWith をそのまま designer__patch_design に渡します (予行のあとにほかの変更が入ったときは、直す場所が変わっていなければ両方を残し、変わっていれば断ります)",
      });
    }
    if (!isRecord(next)) throw bad(`${t.label} の全体が物 (オブジェクト) ではなくなるので、書けません。何も書いていません`);

    let res: ToolResult;
    try { res = await writeThrough(t, spec, cur.doc, next, cur.version, root, sessionId); }
    catch (e) {
      if (e instanceof McpError) throw bad(`${clip(e.message.replace(/^MCP error -?\d+: /, ""))} (一部だけ直した全体を、中で ${spec.writeTool} で保存しようとして断られました。何も書いていません)`);
      throw e;
    }
    const f = fieldsOf(res);
    if ((res as { isError?: boolean }).isError) {
      // 読んでから書くまでの間に、ほかの書き込みが入った: 読み直して当て直す (直す場所が変わっていれば、上で断る)
      if (f.refused === true && (f.reason === "version-mismatch" || f.reason === "changed-while-writing" || f.reason === "version-required")) {
        if (attempt + 1 < RETRIES) continue;
        return refusal("changed-while-writing", t, typeof f.currentVersion === "string" ? f.currentVersion : cur.version, baseVersion);
      }
      return { isError: true, content: [{ type: "text" as const, text: `${clip(firstText(res))} (一部だけ直した全体を、中で ${spec.writeTool} で保存しようとして断られました。何も書いていません)` }] };
    }
    // 中の置き換えの道具の返りの中身 (点検の指摘の一覧など) は、そのまま返さない。版・増えた問題・件数だけを取り出す
    return json({
      applied: true, ...ident, version: f.version ?? null, changed: summary,
      addedSchemaErrors: f.addedSchemaErrors ?? [], addedDuplicateIds: f.addedDuplicateIds ?? [], addedCheckIssues: await addedCheckIssues(root, t, cur.doc, next, baseDoc),
      ...(isRecord(f.counts) ? { counts: f.counts } : {}),
      ...(typeof f.editing === "string" ? { editing: f.editing } : {}),
      ...(Array.isArray(f.warnings) && f.warnings.length ? { warnings: f.warnings.slice(0, 10).map((w) => (typeof w === "string" ? clip(w, 300) : compactValue(w, 300))) } : {}),
      ...mergedNote,
      note: "保存しました。続けて直すときは、この version を baseVersion に渡します。設計の確認は designer__check_design で",
    });
  }
};
