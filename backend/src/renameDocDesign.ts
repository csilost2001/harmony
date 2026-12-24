/**
 * 業務フロー・帳票・汎用定義の ID (汎用定義は名前) の改名 (#1804)。designer__rename_entity の種類を広げる。
 *
 * 画面・テーブルなど 7 種の改名 (renameEntity.ts) と同じ流れ: 予行 (何も書かない) → 実行 (書き換える前の版を残し、途中で失敗したら元に戻す。
 * 複数のファイルの操作の記録 operationJournal で、途中で止まっても次の起動で戻る) → 取り消し (5 分以内、あいだに編集されていなければ)。
 *
 * - 業務フロー・帳票: ファイル (business-flows/<id>.json・reports/<id>.json) と中の id を変える。ほかの設計からの参照は無い
 *   (スキーマに、業務フロー・帳票を ID で指す欄が無い)
 * - 汎用定義: ファイル (generic-definitions/<種類>/<名前>.json) と中の name を変え、ワークスペースの設計のファイルの中の
 *   式の参照 `@<頭>.<名前>` (例: `@const.OrderConstants`) と道の参照 `generic-definitions/<種類>/<名前>` を付け替える (genericDefinitionRefs.ts)。
 *   名前と同じ文字列が、式でも道でもない欄にそのまま入っている所は、別の意味のことがあるので書き換えず、予行の unconfirmedRefs に出す。
 *   includeExactMatches: true なら、それも替える
 * - db-function (DB の関数) は、SQL の中の呼び出しの名前と同じなので、改名しない (SQL を書き換えると、別の関数・列を壊しうる)
 * - 編集中の人 (編集の役の参加者がいる編集セッション) がいる設計は、改名しない
 *
 * 仕様: docs/spec/mcp-design-access.md「ID の変更 (業務フロー・帳票・汎用定義)」
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { backupBeforeOverwrite } from "./fileBackup.js";
import { guardedFileWrite, unlinkLocked } from "./writeExpectations.js";
import { openJournal, planFromAbsolute } from "./operationJournal.js";
import { acquireWorkspaceLock } from "./renameLock.js";
import { readFileContentOrNull } from "./renameCommon.js";
import { writeFileContent } from "./renameEntityHelpers.js";
import { businessFlowsDir, genericDefinitionsDir, harmonyFile, reportsDir, resolveDataRoot } from "./storageCore.js";
import { formatDesignJson } from "./designFileFormat.js";
import { hasEditingParticipant } from "./mcpReplaceGuard.js";
import { exactValueMatches, rewriteGenericRefsInText, rewriteStringsDeep } from "./genericDefinitionRefs.js";
import type { DraftResourceType } from "./editSessionStore.js";

export type DocRenameKind = "businessFlow" | "report" | "genericDefinition";
export const DOC_RENAME_KINDS: readonly DocRenameKind[] = ["businessFlow", "report", "genericDefinition"];

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const LABEL: Record<DocRenameKind, string> = { businessFlow: "業務フロー", report: "帳票", genericDefinition: "汎用定義" };

export interface DocRenameTarget {
  kind: DocRenameKind;
  /** 汎用定義の種類 */
  definitionKind?: string;
  oldId: string;
  newId: string;
}

export interface DocRenamePreview {
  entityType: DocRenameKind;
  definitionKind?: string;
  oldId: string;
  newId: string;
  oldExists: boolean;
  uniqueOk: boolean;
  editing: boolean;
  fileRenames: Array<{ from: string; to: string }>;
  /** 付け替わる参照 (ファイルごと。汎用定義だけ) */
  refUpdates: Array<{ filePath: string; count: number; places: string[] }>;
  totalRefs: number;
  /** 名前と同じ文字列が、式でも道でもない欄にある所 (書き換えない。includeExactMatches: true なら替える) */
  unconfirmedRefs: Array<{ filePath: string; places: string[]; count: number }>;
  blockers: string[];
  warnings: string[];
}

const UNDO_TTL_MS = 5 * 60 * 1000;
interface UndoEntry { operationId: string; root: string; ts: number; target: DocRenameTarget; files: Array<{ abs: string; before: string | null; after: string | null }> }
const undoStore = new Map<string, UndoEntry>();
const sweep = () => { const now = Date.now(); for (const [k, v] of undoStore) if (now - v.ts > UNDO_TTL_MS) undoStore.delete(k); };
export function _clearDocRenameUndoForTest(): void { undoStore.clear(); }
/** この取り消しの記録がこちらの改名のものか (designer__undo_rename が振り分ける) */
export function isDocRenameOperation(operationId: string): boolean { sweep(); return undoStore.has(operationId); }

const toRel = (abs: string, base: string): string => path.relative(base, abs).split(path.sep).join("/");

async function mainFile(root: string, kind: DocRenameKind, id: string, dk?: string): Promise<string> {
  const dataRoot = await resolveDataRoot(root);
  if (kind === "businessFlow") return path.join(businessFlowsDir(dataRoot), `${id}.json`);
  if (kind === "report") return path.join(reportsDir(dataRoot), `${id}.json`);
  return path.join(genericDefinitionsDir(dataRoot, dk ?? ""), `${id}.json`);
}

function sessionOf(t: DocRenameTarget): { resourceType: DraftResourceType; resourceId: string } {
  if (t.kind === "businessFlow") return { resourceType: "business-flow", resourceId: t.oldId };
  if (t.kind === "report") return { resourceType: "report", resourceId: t.oldId };
  return { resourceType: "generic-definition", resourceId: `${t.definitionKind}__${t.oldId}` };
}

/** 参照を探すファイル: 設計のフォルダの中の .json すべて (点で始まるフォルダ・版・下書きは除く) と harmony.json */
async function designJsonFiles(root: string): Promise<string[]> {
  const dataRoot = await resolveDataRoot(root);
  const out: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 6) return;
    let ents: Array<import("node:fs").Dirent>;
    try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (e.name.startsWith(".")) continue;
      const abs = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== "node_modules") await walk(abs, depth + 1); }
      else if (e.isFile() && e.name.endsWith(".json")) out.push(abs);
    }
  };
  await walk(dataRoot, 0);
  const hj = harmonyFile(root);
  if (!out.includes(hj)) out.push(hj);
  return out;
}

interface Plan {
  preview: DocRenamePreview;
  /** 書くもの (before が null = 新しく作る、after が null = 消す) */
  writes: Array<{ abs: string; before: string | null; after: string | null }>;
}

async function plan(t: DocRenameTarget, root: string, includeExact: boolean): Promise<Plan> {
  const dataRoot = await resolveDataRoot(root);
  const oldAbs = await mainFile(root, t.kind, t.oldId, t.definitionKind);
  const newAbs = await mainFile(root, t.kind, t.newId, t.definitionKind);
  const oldText = await readFileContentOrNull(oldAbs);
  const newExists = (await readFileContentOrNull(newAbs)) !== null;
  const editing = hasEditingParticipant(root, { file: oldAbs, label: "", session: sessionOf(t) });
  const blockers: string[] = [];
  const warnings: string[] = [];
  if (oldText === null) blockers.push(`${LABEL[t.kind]}「${t.oldId}」が見つかりません`);
  if (newExists) blockers.push(`「${t.newId}」はすでに使われています`);
  if (t.oldId === t.newId) blockers.push("新しい ID が、いまの ID と同じです");
  if (editing) blockers.push("ほかの人・AI がこの設計を編集中です (編集を確定・破棄してから改名します)");
  const writes: Plan["writes"] = [];
  const refUpdates: DocRenamePreview["refUpdates"] = [];
  const unconfirmedRefs: DocRenamePreview["unconfirmedRefs"] = [];
  let doc: unknown = null;
  if (oldText !== null) {
    try { doc = JSON.parse(oldText); } catch { blockers.push(`${toRel(oldAbs, dataRoot)} を JSON として読めません (designer__check_design で確かめてください)`); }
  }
  if (isRecord(doc)) {
    const next = structuredClone(doc);
    if (t.kind === "genericDefinition") next.name = t.newId; else next.id = t.newId;
    let selfNext: unknown = next;
    if (t.kind === "genericDefinition") {
      // 自分の中の、自分への参照も替える
      const r = rewriteStringsDeep(next, (s) => rewriteGenericRefsInText(s, t.definitionKind!, t.oldId, t.newId));
      selfNext = r.value;
      if (r.total) refUpdates.push({ filePath: toRel(newAbs, dataRoot), count: r.total, places: r.places.slice(0, 10).map((p) => p.at) });
    }
    writes.push({ abs: oldAbs, before: oldText, after: null });
    writes.push({ abs: newAbs, before: null, after: formatDesignJson(newAbs, selfNext, doc) });
  }
  if (t.kind === "genericDefinition" && oldText !== null) {
    for (const abs of await designJsonFiles(root)) {
      if (abs === oldAbs || abs === newAbs) continue;
      const before = await readFileContentOrNull(abs);
      if (before === null) continue;
      const needle = [`generic-definitions/${t.definitionKind}/${t.oldId}`, `.${t.oldId}`, `"${t.oldId}"`];
      if (!needle.some((n) => before.includes(n))) continue;
      let parsed: unknown;
      try { parsed = JSON.parse(before); } catch { continue; }
      const r = rewriteStringsDeep(parsed, (s) => rewriteGenericRefsInText(s, t.definitionKind!, t.oldId, t.newId));
      let value = r.value;
      let count = r.total;
      const places = r.places.map((p) => p.at);
      const exact = exactValueMatches(value, t.oldId, 200);
      if (exact.length) {
        if (includeExact) {
          const e = rewriteStringsDeep(value, (s) => (s === t.oldId ? { text: t.newId, count: 1 } : { text: s, count: 0 }));
          value = e.value; count += e.total; places.push(...e.places.map((p) => p.at));
        } else { unconfirmedRefs.push({ filePath: toRel(abs, dataRoot), places: exact.slice(0, 5), count: exact.length }); }
      }
      if (count === 0) continue;
      refUpdates.push({ filePath: toRel(abs, dataRoot), count, places: places.slice(0, 10) });
      writes.push({ abs, before, after: formatDesignJson(abs, value, parsed) });
    }
  }
  if (t.kind !== "genericDefinition") warnings.push(`${LABEL[t.kind]}は、ほかの設計から ID で参照されません (ファイルと中の id だけが変わります)。レビューのコメント・変更の記録は、前の ID のまま残ります`);
  if (unconfirmedRefs.length) warnings.push(`名前「${t.oldId}」と同じ文字列が、式 (@…) でも道 (generic-definitions/…) でもない欄にあります (unconfirmedRefs)。別の意味のことがあるので書き換えません。参照なら includeExactMatches: true で一緒に替えます`);
  const preview: DocRenamePreview = {
    entityType: t.kind, ...(t.definitionKind ? { definitionKind: t.definitionKind } : {}), oldId: t.oldId, newId: t.newId,
    oldExists: oldText !== null, uniqueOk: !newExists, editing,
    fileRenames: [{ from: toRel(oldAbs, dataRoot), to: toRel(newAbs, dataRoot) }],
    refUpdates, totalRefs: refUpdates.reduce((s, r) => s + r.count, 0), unconfirmedRefs, blockers, warnings,
  };
  return { preview, writes };
}

export async function previewDocRename(t: DocRenameTarget, root: string, opts: { includeExactMatches?: boolean } = {}): Promise<DocRenamePreview> {
  return (await plan(t, root, opts.includeExactMatches === true)).preview;
}

export interface DocRenameResult { operationId: string; undoTtlMs: number; changed: string[] }

/** 実行: 改名する。止める理由があれば例外 */
export async function applyDocRename(t: DocRenameTarget, root: string, opts: { includeExactMatches?: boolean } = {}): Promise<DocRenameResult> {
  const release = await acquireWorkspaceLock(root);
  try {
    const { preview, writes } = await plan(t, root, opts.includeExactMatches === true);
    if (preview.blockers.length) throw new Error(`改名できません: ${preview.blockers.join(" / ")}`);
    const journal = await openJournal(root, planFromAbsolute(
      root, `rename ${t.kind} ${t.oldId} -> ${t.newId}`,
      writes.filter((w) => w.before !== null).map((w) => ({ absPath: w.abs, content: w.before as string })),
      writes.filter((w) => w.before === null).map((w) => w.abs),
    ));
    const done: typeof writes = [];
    try {
      // 先に新しいファイルと参照元を書き、最後に古いファイルを消す (消す前に版を残す)
      for (const w of [...writes.filter((x) => x.after !== null), ...writes.filter((x) => x.after === null)]) {
        if (w.after === null) await unlinkLocked(w.abs);
        else {
          if (w.before !== null) await backupBeforeOverwrite(w.abs, w.after);
          await writeFileContent(w.abs, w.after);
        }
        done.push(w);
      }
    } catch (err) {
      let complete = true;
      for (const w of done.reverse()) {
        try {
          if (w.before === null) await fs.rm(w.abs, { force: true });
          else await writeFileContent(w.abs, w.before);
        } catch { complete = false; }
      }
      if (complete) await journal().catch(() => undefined);
      throw err;
    }
    await journal().catch(() => undefined);
    const entries: UndoEntry["files"] = [];
    for (const w of writes) entries.push({ abs: w.abs, before: w.before, after: w.after === null ? null : (await readFileContentOrNull(w.abs)) ?? w.after });
    sweep();
    const operationId = `rename-${t.kind}-${crypto.randomUUID()}`;
    undoStore.set(operationId, { operationId, root, ts: Date.now(), target: t, files: entries });
    const dataRoot = await resolveDataRoot(root);
    return { operationId, undoTtlMs: UNDO_TTL_MS, changed: writes.map((w) => toRel(w.abs, dataRoot)) };
  } finally {
    release();
  }
}

/** 取り消し: 改名の前へ戻す。改名のあとに、関わったファイルが変えられていたら、戻さない */
export async function undoDocRename(operationId: string, root: string): Promise<{ restored: string[]; target: DocRenameTarget }> {
  sweep();
  const op = undoStore.get(operationId);
  if (!op || op.root !== root) throw new Error("取り消せる改名が見つかりません (5 分を過ぎたか、すでに取り消しました)");
  const release = await acquireWorkspaceLock(root);
  try {
    const dataRoot = await resolveDataRoot(root);
    for (const f of op.files) {
      const now = await readFileContentOrNull(f.abs);
      if (now !== f.after) throw new Error(`${toRel(f.abs, dataRoot)} が、改名のあとに変更されているため、取り消せません`);
    }
    // 消したファイルを先に戻し、作ったファイルを最後に消す
    for (const f of op.files.filter((x) => x.before !== null)) {
      await guardedFileWrite(f.abs, f.before as string, async () => {
        if (f.after !== null) await backupBeforeOverwrite(f.abs, f.before as string);
        await fs.mkdir(path.dirname(f.abs), { recursive: true });
        await fs.writeFile(f.abs, f.before as string, "utf-8");
      });
    }
    for (const f of op.files.filter((x) => x.before === null)) await unlinkLocked(f.abs);
    undoStore.delete(operationId);
    return { restored: op.files.map((f) => toRel(f.abs, dataRoot)), target: op.target };
  } finally {
    release();
  }
}
