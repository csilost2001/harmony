/**
 * MCP の「設計を丸ごと置き換える道具」の版の確かめ (#1797)。
 *
 * - 読む道具の返りに、中身の版を出す (原本をそのまま返す道具は `_version`。`withVersionField`。包んで返す道具は `version`)
 * - 置き換える道具は `baseVersion` を受ける。既にある設計で、いまの版と違う・渡していないときは、書かずに
 *   「ほかの変更があります。読み直してください」と、いまの版と、読み直す道具を返す。上書きすると決めたときだけ `overwrite: true`
 * - 新しく作るつもりの呼び出し (`create: true`) は、同じ id があれば断る。置き換えたときは返りに `replaced: true`
 * - 確かめてから書くまでの間に、ほかの書き込みが入らない (writeExpectations.ts。書く直前にも、同じ鍵の中でもう一度確かめる)
 * - 書いたあと: 新しい版・この書き込みで増えたスキーマ違反と id の重なり・編集中の人がいるかを返す
 *
 * どの道具が丸ごと置き換えか: `REPLACE_TOOLS`。ほかの書く道具の分け方は `WRITE_TOOL_CLASSES` (mcpReplaceGuard.test.ts が、
 * 道具の一覧と突き合わせる。新しい書く道具を足して分け忘れると落ちる)。仕様: docs/spec/mcp-design-access.md「丸ごと置き換える道具の版の確かめ」
 */
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import fs from "node:fs/promises";
import type { ErrorObject } from "ajv";
import { READ_META_KEYS, readFileVersion, withWriteExpectations, WriteVersionConflictError, type VersionPick } from "./writeExpectations.js";
import { codeTag } from "./mcpGuard.js";
import { describeAjvError } from "./ajvMessages.js";
import { wsBridge } from "./wsBridge.js";
import type { DraftResourceType } from "./editSessionStore.js";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export { REPLACE_TOOLS, WRITE_TOOL_CLASSES, replaceArgsSchema, type ReplaceToolName, type WriteToolClass } from "./mcpReplaceTools.js";
import { REPLACE_TOOLS, type ReplaceToolName } from "./mcpReplaceTools.js";

/** 読む道具が原本の JSON に足す、設計の中身でない欄 (書く道具は取り除いてから書く) */
export { READ_META_KEYS } from "./writeExpectations.js";

/** 原本をそのまま返す読む道具の返り: 先頭に _version を足す (返りの欄は 1 つのまま。つないで JSON として読む使い方を壊さない) */
export function withVersionField(obj: unknown, version: string | null): Record<string, unknown> {
  return isRecord(obj) ? { _version: version, ...obj } : { _version: version, value: obj };
}

/** 書く道具に渡された設計から、読む道具が足した欄を取り除く (そのまま書くとスキーマにない項目になる) */
export function stripReadMeta<T>(design: T): T {
  if (!isRecord(design)) return design;
  for (const k of READ_META_KEYS) delete design[k];
  return design;
}

export interface ReplaceTarget {
  /** 原本のファイル (絶対パス) */
  file: string;
  /** ファイルの一部だけが 1 件のとき、その部分 */
  pick?: VersionPick;
  /** 「テーブル orders」のような、人と AI が読む名前 */
  label: string;
  /** 編集中の人を調べる編集セッションの種類と id (無ければ調べない) */
  session?: { resourceType: DraftResourceType; resourceId: string };
  /** 版の欄の名前を、この 1 件に合わせて言うとき (独自部品の versions["<id>"] など。省略は道具の既定) */
  versionField?: string;
  /** 読み直す道具に渡す引数の例 (案内に出す) */
  readArgs?: Record<string, unknown>;
  /**
   * 1 つのファイルでない設計 (1 件 1 ファイルに分けた規約。#1830) の、版と、いまの中身を読む関数。渡すと、file の版の代わりに使う。
   * 書き込みの直前の確かめ (withWriteExpectations) はしないので、呼ぶ側が、同じ設計を書く手続きを 1 本ずつにする鍵の中で呼ぶ
   */
  versionOf?: () => Promise<string | null>;
  readCurrent?: () => Promise<unknown | null>;
}

type Refusal = { isError: true; content: Array<{ type: "text"; text: string }> };
export interface ReplaceDone<T> {
  ok: true;
  result: T;
  /** 書いたあとの版 */
  version: string | null;
  /** 既にあった設計を置き換えた */
  replaced: boolean;
  /** 返りに足す欄 (version・replaced・created・editing) */
  fields: Record<string, unknown>;
}

function argsOf(tool: ReplaceToolName, a: Record<string, unknown>): { baseVersion?: string; overwrite: boolean; create: boolean } {
  if (a.baseVersion !== undefined && (typeof a.baseVersion !== "string" || !a.baseVersion)) throw new McpError(ErrorCode.InvalidParams, "baseVersion は、読む道具の返りの version (文字列) で指定してください");
  if (a.overwrite !== undefined && typeof a.overwrite !== "boolean") throw new McpError(ErrorCode.InvalidParams, "overwrite は true / false で指定してください");
  if (a.create !== undefined && typeof a.create !== "boolean") throw new McpError(ErrorCode.InvalidParams, "create は true / false で指定してください");
  const create = a.create === true;
  if (create && !REPLACE_TOOLS[tool].create) throw new McpError(ErrorCode.InvalidParams, `${tool} は既にある設計を直す道具なので、create は使えません`);
  if (create && (a.baseVersion !== undefined || a.overwrite === true)) throw new McpError(ErrorCode.InvalidParams, "create: true (新しく作る) は、baseVersion・overwrite と一緒に使えません。作るなら create だけ、直すなら baseVersion だけを付けてください");
  return { baseVersion: a.baseVersion as string | undefined, overwrite: a.overwrite === true, create };
}

const readHint = (tool: ReplaceToolName, t: ReplaceTarget): string => {
  const { readTool } = REPLACE_TOOLS[tool];
  return t.readArgs ? `${readTool} (${JSON.stringify(t.readArgs)})` : readTool;
};

/** 断りの返り。1 つ目は人と AI が読む文 (末尾に code の印)、2 つ目は機械が読む欄 */
function refusal(tool: ReplaceToolName, reason: "version-required" | "version-mismatch" | "exists" | "deleted" | "changed-while-writing", t: ReplaceTarget, currentVersion: string | null, baseVersion?: string): Refusal {
  const read = readHint(tool, t);
  const field = t.versionField ?? REPLACE_TOOLS[tool].versionField; // 道具ごとの版の欄の名前 (_version / version / versions[<部品の id>])
  const now = currentVersion ? `いまの版: ${currentVersion}` : "いまはありません";
  const reread = `${read} で中身を読み直してから、直したい所をいまの中身に当て直し、その返りの ${field} を baseVersion に付けて呼び直してください (${now})。一覧・検索・一部だけ読む道具の返りには版がありません。版だけを書き写さず、必ず中身を読み直してから使ってください。ほかの変更を消してよいと決めたときだけ、overwrite: true を付けます`;
  const text = {
    "version-required": `ほかの変更があります。読み直してください。${t.label} は既にあるので、書く前に版を確かめます。baseVersion が渡されていないので、読んだあとにほかの人・AI が変えたかどうかを確かめられません。何も書いていません。${reread}`,
    "version-mismatch": `ほかの変更があります。読み直してください。${t.label} は、渡した版 (baseVersion: ${baseVersion}) を読んだあとに、ほかの人・AI に変えられています。何も書いていません。${reread}`,
    "changed-while-writing": `ほかの変更があります。読み直してください。${t.label} は、確かめてから書くまでの間に、ほかの書き込みで変わりました。何も書いていません。${reread}`,
    "deleted": `ほかの変更があります。読み直してください。${t.label} は、渡した版 (baseVersion: ${baseVersion}) を読んだあとに消されています。何も書いていません。作り直すと決めたときは、baseVersion を外して create: true を付けて呼び直してください`,
    "exists": `${t.label} は既にあります。create: true (新しく作る) なので、置き換えずに断りました。何も書いていません。別の id で作るか、置き換えるなら ${read} で中身を読み直してから、create を外し、その返りの ${field} を baseVersion に付けて呼び直してください (${now})`,
  }[reason];
  return {
    isError: true,
    content: [
      { type: "text", text: `${text}${codeTag("CONFLICT", tool)}` },
      { type: "text", text: JSON.stringify({ refused: true, reason, currentVersion, ...(baseVersion ? { baseVersion } : {}), readWith: REPLACE_TOOLS[tool].readTool, versionField: field, ...(t.readArgs ? { readArgs: t.readArgs } : {}), written: false }) },
    ],
  };
}

/** その設計に、編集中の人 (編集の役の参加者がいる編集セッション) がいるか */
export function hasEditingParticipant(root: string, t: ReplaceTarget): boolean {
  if (!t.session) return false;
  try {
    return wsBridge.editSessionListByResource(root, t.session.resourceType, t.session.resourceId)
      .some((s) => s.state === "Active" && [...s.participants.values()].some((p) => p.role === "Edit"));
  } catch { return false; }
}

export const EDITING_NOTE = "編集中の人がいます (保存のときに確認が出ます)";

/**
 * 版を確かめて書く。write は、既にあった中身 (部分。無ければ null) を受けて、書く。
 * 断るときは Refusal (そのまま道具の返りにする)。引数の誤りは McpError
 */
export async function guardReplace<T>(
  tool: ReplaceToolName, root: string, target: ReplaceTarget, a: Record<string, unknown>,
  write: (existing: unknown | null) => Promise<T>,
): Promise<ReplaceDone<T> | Refusal> {
  const { baseVersion, overwrite, create } = argsOf(tool, a);
  const current = target.versionOf ? await target.versionOf() : await readFileVersion(target.file, target.pick);
  const exists = current !== null;
  if (create && exists) return refusal(tool, "exists", target, current);
  if (exists && !overwrite) {
    if (baseVersion === undefined) return refusal(tool, "version-required", target, current);
    if (baseVersion !== current) return refusal(tool, "version-mismatch", target, current, baseVersion);
  }
  if (!exists && baseVersion !== undefined && !overwrite) return refusal(tool, "deleted", target, null, baseVersion);
  const existing = exists ? (target.readCurrent ? await target.readCurrent() : await readPart(target)) : null;
  const expect = { version: current, pick: target.pick };
  let result: T;
  try {
    result = target.versionOf ? await write(existing) : await withWriteExpectations(new Map([[target.file, expect]]), () => write(existing));
  } catch (e) {
    if (e instanceof WriteVersionConflictError) return refusal(tool, "changed-while-writing", target, e.current);
    throw e;
  }
  // 書いたあとの版 (書き込みが期待の版を進める。書かなかったときは、読み直す)
  const version = target.versionOf ? await target.versionOf() : expect.version !== current ? expect.version : await readFileVersion(target.file, target.pick);
  const editing = hasEditingParticipant(root, target);
  return {
    ok: true, result, version, replaced: exists,
    fields: { version, replaced: exists, created: !exists, ...(editing ? { editing: EDITING_NOTE } : {}) },
  };
}

async function readPart(t: ReplaceTarget): Promise<unknown | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(t.file, "utf-8"));
    const part = t.pick ? t.pick(parsed) : parsed;
    return part === undefined ? null : part;
  } catch { return null; }
}

/** 断りか */
export const isRefusal = (r: unknown): r is Refusal => isRecord(r) && r.isError === true;

/** 引数の id と中身の id が違えば断る (どちらかが無ければ確かめない) */
export function assertSameId(argName: string, argId: unknown, bodyName: string, bodyId: unknown): void {
  if (typeof argId === "string" && typeof bodyId === "string" && argId !== bodyId) {
    throw new McpError(ErrorCode.InvalidParams, `${argName}「${argId}」と ${bodyName}「${bodyId}」が違います。何も書いていません。id を変えるときは designer__rename_entity を使い、ここでは両方を同じ値にしてください`);
  }
}

/**
 * 既にあった設計の作成日時と uuid を引き継ぐ (渡されなくても消えない)。holder = その欄を持つ所 (処理フローは meta)。
 * 作成日時・uuid は変えられない値なので、違う値が渡されたときも元の値にする
 */
export function inheritIdentity(existing: unknown, incoming: Record<string, unknown>, holderKey?: "meta"): void {
  const from = isRecord(existing) ? (holderKey ? existing[holderKey] : existing) : null;
  if (!isRecord(from)) return;
  let to: Record<string, unknown>;
  if (holderKey) {
    if (!isRecord(incoming[holderKey])) incoming[holderKey] = {};
    to = incoming[holderKey] as Record<string, unknown>;
  } else to = incoming;
  for (const k of ["createdAt", "uuid"] as const) if (typeof from[k] === "string" && from[k]) to[k] = from[k];
}

// ── この書き込みで増えた問題 ─────────────────────────────────────────

const errorKey = (e: ErrorObject): string => `${e.instancePath.replace(/\/\d+(?=\/|$)/g, "/#")}|${e.keyword}|${JSON.stringify(e.params ?? {})}`;

/** スキーマ違反のうち、書く前に無かったもの (配列の番号はそろえて比べる: 並べ替えただけで「増えた」に見えないように) */
export function addedSchemaErrors(before: ErrorObject[], after: ErrorObject[], limit = 20): Array<{ path: string; message: string }> {
  const known = new Set(before.map(errorKey));
  const out: Array<{ path: string; message: string }> = [];
  const seen = new Set<string>();
  for (const e of after) {
    const k = errorKey(e);
    if (known.has(k) || seen.has(k)) continue;
    seen.add(k);
    out.push({ path: e.instancePath || "(最上位)", message: describeAjvError(e) });
  }
  return out.slice(0, limit);
}

/**
 * 同じ id の重なり。同じ形の場所 (配列の番号を # にした道) の、`id` を持つ物の中で、同じ id が 2 度以上あるもの。
 * extraGroups: 種類ごとの、場所をまたいで重ならない id (処理フローの工程の id など)
 */
export function duplicateIds(doc: unknown, extraGroups: Record<string, string[]> = {}): Map<string, Set<string>> {
  const groups = new Map<string, string[]>();
  const walk = (v: unknown, pattern: string) => {
    if (Array.isArray(v)) {
      for (const x of v) {
        if (isRecord(x) && typeof x.id === "string") {
          const g = groups.get(pattern) ?? [];
          g.push(x.id);
          groups.set(pattern, g);
        }
        walk(x, `${pattern}/#`);
      }
    } else if (isRecord(v)) {
      for (const [k, x] of Object.entries(v)) walk(x, `${pattern}/${k}`);
    }
  };
  walk(doc, "");
  for (const [k, ids] of Object.entries(extraGroups)) groups.set(k, ids);
  const out = new Map<string, Set<string>>();
  for (const [where, ids] of groups) {
    const dup = new Set(ids.filter((id, i) => ids.indexOf(id) !== i));
    if (dup.size) out.set(where, dup);
  }
  return out;
}

/** 書く前に無かった id の重なり */
export function addedDuplicateIds(before: unknown, after: unknown, extra?: (doc: unknown) => Record<string, string[]>, limit = 20): Array<{ where: string; id: string }> {
  const b = duplicateIds(before, extra ? extra(before) : {});
  const a = duplicateIds(after, extra ? extra(after) : {});
  const out: Array<{ where: string; id: string }> = [];
  for (const [where, ids] of a) for (const id of ids) if (!b.get(where)?.has(id)) out.push({ where: where || "(最上位)", id });
  return out.slice(0, limit);
}

/** 書いたあとの返りに足す、この書き込みで増えた問題 (無ければ空の配列) */
export async function writeIssues(
  before: unknown | null, after: unknown, validate: ((doc: unknown) => Promise<ErrorObject[]>) | null,
  extraIds?: (doc: unknown) => Record<string, string[]>,
): Promise<{ addedSchemaErrors: Array<{ path: string; message: string }>; addedDuplicateIds: Array<{ where: string; id: string }> }> {
  let schema: Array<{ path: string; message: string }> = [];
  if (validate) {
    try {
      schema = addedSchemaErrors(before ? await validate(before) : [], await validate(after));
    } catch { schema = []; }
  }
  return { addedSchemaErrors: schema, addedDuplicateIds: addedDuplicateIds(before ?? {}, after, extraIds) };
}

// ── 返りの形 ─────────────────────────────────────────

type Issues = { addedSchemaErrors: Array<{ path: string; message: string }>; addedDuplicateIds: Array<{ where: string; id: string }> };

/** 増えた問題と編集中の人の、短い文 (返りの文の末尾に足す) */
function issuesSentence(fields: Record<string, unknown>, issues?: Issues): string {
  const parts: string[] = [];
  if (issues?.addedSchemaErrors.length) parts.push(`この書き込みで増えたスキーマ違反が ${issues.addedSchemaErrors.length} 件あります (addedSchemaErrors)`);
  if (issues?.addedDuplicateIds.length) parts.push(`この書き込みで増えた id の重なりが ${issues.addedDuplicateIds.length} 件あります (addedDuplicateIds)`);
  if (typeof fields.editing === "string") parts.push(fields.editing);
  return parts.length ? ` ${parts.join("。")}。` : "";
}

/** 文で返していた道具の返り: 1 つ目は今までの文 (+ 増えた問題)、2 つ目に欄 */
export function textDone(text: string, fields: Record<string, unknown>, issues?: Issues): { content: Array<{ type: "text"; text: string }> } {
  return { content: [{ type: "text", text: `${text}${issuesSentence(fields, issues)}` }, { type: "text", text: JSON.stringify({ ...fields, ...(issues ?? {}) }) }] };
}

/** JSON で返していた道具の返り: 欄を足す */
export function jsonDone(obj: Record<string, unknown>, fields: Record<string, unknown>, issues?: Issues): { content: Array<{ type: "text"; text: string }> } {
  const note = issuesSentence(fields, issues).trim();
  return { content: [{ type: "text", text: JSON.stringify({ ...obj, ...fields, ...(issues ?? {}), ...(note ? { attention: note } : {}) }, null, 2) }] };
}
