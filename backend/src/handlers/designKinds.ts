/**
 * 画面・処理フロー・テーブル・業務フロー・帳票・ページレイアウト以外の設計を、AI が読み書きする MCP tool handler。
 *
 * - designer__list_designs / get_design / save_design / delete_design   シーケンス・ビュー・ビュー定義・汎用定義 (メッセージ・ドメイン型・見た目の決めごと など 23 種)
 * - designer__get_conventions / save_conventions                       規約 (conventions.json。ロール・権限・上限値・正規表現・DB 規約など)。get は絞り込み・検索・区切りができる
 * - designer__update_convention_entries                                規約を 1 件ずつ追加・変更・削除する (まとめて渡せる。既定は予行。apply: true で書く) (#1624)
 * - designer__import_ddl / import_openapi                             DDL (CREATE TABLE) からテーブルを、OpenAPI から処理フローの雛形を作る (既定は予行。apply: true で保存)
 * - designer__get_tech_stack / save_tech_stack                         技術スタック (harmony.json の techStack。コード生成の指針)
 *
 * どれも画面と同じ原本を読み書きする。設計の途中でも保存でき (draft-state)、スキーマに合わない点は保存を妨げず、点検 (check_design) に出る。
 * 仕様: docs/spec/mcp-design-access.md
 */
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import {
  deleteGenericDefinition, deleteSequence, deleteView, deleteViewDefinition, listEntitiesReadOnly, listGenericDefinitionsReadOnly, readEntityReadOnly,
  readConventions, readGenericDefinition, readProject, readSequence, readView, readViewDefinition,
  writeConventions, writeGenericDefinition, writeProject, writeSequence, writeView, writeViewDefinition,
} from "../projectStorage.js";
import { randomUUID } from "node:crypto";
import { importOpenApi, parseDdl } from "@harmony/shared";
import { LIMITS, confusionStore, type ConfusionEntry } from "../ops/feedback.js";
import { GENERIC_DEFINITION_KINDS } from "../designSearch.js";
import { listExistingEntityIds, writeProcessFlow, writeTable } from "../projectStorage.js";
import { isValidEntityId } from "../security/idValidator.js";
import { assertEntityIdMcp, stringList, type ToolHandler } from "../mcpHelpers.js";
import { assertSafeName } from "../security/idValidator.js";
import { wsBridge } from "../wsBridge.js";
import { conventionsFile, ensureDataDirFromRoot, genericDefinitionsDir, harmonyFile, resolveDataRoot, withFileLock, withProjectLock } from "../storageCore.js";
import path from "node:path";
import { validateBySchemaFile, validateDocSchema, validateGenericDefinitionSchema } from "../projectStorageSchema.js";
import { locateEntityFile } from "../fileVersions.js";
import { namedPick, readFileVersion } from "../writeExpectations.js";
import { assertSameId, guardReplace, inheritIdentity, isRefusal, jsonDone, stripReadMeta, withVersionField, writeIssues } from "../mcpReplaceGuard.js";
import { isConventionsSplitAt, readConventionsVersion, withConventionsLock } from "../conventionsStorage.js";
import { listConventionEntries, planConventionUpdate, summarizeConventions, type UpdateOp } from "../conventionEntries.js";
import { workspaceContextManager } from "../workspaceState.js";

const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const bad = (m: string) => new McpError(ErrorCode.InvalidParams, m);

/** 取り込みの入力と、1 回に書く件数の上限 (大きな入力・大量の書き込みで止まらないように) */
const MAX_IMPORT_SQL_CHARS = 512 * 1024; // DDL の解析は列数の 2 乗に近い。512 KiB なら 1 秒未満
const MAX_IMPORT_WRITES = 500; // OpenAPI の取り込み上限 (500 operation) に合わせる
const PREVIEW_LIMIT = 100; // 予行の応答に載せる件数 (残りは「ほか N 件」)

/** 一覧の件数の制限 (limit 既定 200 / 最大 1000、offset 既定 0)。超えた分は hasMore で知らせる */
export function pageOf<T>(items: T[], a: Record<string, unknown>, defaultLimit = 200): { items: T[]; total: number; offset: number; limit: number; hasMore: boolean } {
  const limit = typeof a.limit === "number" && Number.isFinite(a.limit) ? Math.max(1, Math.min(1000, Math.floor(a.limit))) : defaultLimit;
  const offset = typeof a.offset === "number" && Number.isFinite(a.offset) ? Math.max(0, Math.floor(a.offset)) : 0;
  return { items: items.slice(offset, offset + limit), total: items.length, offset, limit, hasMore: offset + limit < items.length };
}

/** get_conventions で全体を返す上限 (文字数)。超えたら区分ごとの件数を返す (AI クライアントの結果の上限に収める) */
const CONVENTIONS_WHOLE_MAX_CHARS = 40_000;
/** update_convention_entries の 1 回の件数の上限 */
const MAX_CONVENTION_ENTRIES = 500;

const clip = <T,>(items: T[]): { items: T[]; more: number } => ({ items: items.slice(0, PREVIEW_LIMIT), more: Math.max(0, items.length - PREVIEW_LIMIT) });

/** 保存の前に、すべての id を検査する (途中で止まって一部だけ書かれないように) */
function invalidIds(ids: string[]): string[] { return ids.filter((id) => !isValidEntityId(id)); }

/** 上書きするとき、元の作成日時を引き継ぐ */
async function createdAtOf(kind: "table" | "processFlow", id: string, root: string): Promise<string | undefined> {
  const e = await readEntityReadOnly(kind, id, root).catch(() => null);
  const meta = isRecord(e) ? (kind === "processFlow" && isRecord(e.meta) ? e.meta : e) : null;
  return meta && typeof meta.createdAt === "string" ? meta.createdAt : undefined;
}

/** 読む道具の返りに、版の欄を足す (#1797) */
const withVersion = (obj: unknown, version: string | null) => json(withVersionField(obj, version));

/** harmony.json の中の技術スタック */
export const techStackPick = namedPick("techStack", (p: unknown): unknown => (isRecord(p) ? p.techStack : undefined));

/** シーケンス・ビュー・ビュー定義・汎用定義の原本のファイル */
async function designFile(root: string, kind: "sequence" | "view" | "viewDefinition" | "genericDefinition", idOrName: string, definitionKind?: string): Promise<string> {
  if (kind === "genericDefinition") return path.join(genericDefinitionsDir(await resolveDataRoot(root), definitionKind!), `${idOrName}.json`);
  return (await locateEntityFile(root, kind === "viewDefinition" ? "view-definition" : kind, idOrName)).absPath;
}

export const DESIGN_KINDS = ["sequence", "view", "viewDefinition", "genericDefinition"] as const;
type DesignKind = (typeof DESIGN_KINDS)[number];

function kindOf(a: Record<string, unknown>): DesignKind {
  if (!(DESIGN_KINDS as readonly string[]).includes(a.kind as string)) throw bad(`kind は ${DESIGN_KINDS.join(" / ")} のどれかです`);
  return a.kind as DesignKind;
}

/** 汎用定義の種類 (メッセージ・ドメイン型など)。genericDefinition のときだけ必要 */
function definitionKindOf(a: Record<string, unknown>): string {
  if (typeof a.definitionKind !== "string" || !(GENERIC_DEFINITION_KINDS as readonly string[]).includes(a.definitionKind)) {
    throw bad(`genericDefinition には definitionKind が必要です (${GENERIC_DEFINITION_KINDS.join(" / ")})`);
  }
  return a.definitionKind;
}

/** 一覧に出す要約 (中身は get_design で読む) */
function summary(kind: DesignKind, e: Record<string, unknown>, definitionKind?: string): Record<string, unknown> {
  if (kind === "genericDefinition") return { definitionKind, name: e.name, description: e.description, maturity: e.maturity };
  return { id: e.id, name: e.name, description: e.description, maturity: e.maturity };
}

export const handleDesignKindsTool: ToolHandler = async (name, args, root, sessionId) => {
  const a = args ?? {};
  const wsId = () => workspaceContextManager.getActivePath(sessionId) ?? root;

  switch (name) {
    case "designer__list_designs": {
      const kind = kindOf(a);
      if (kind === "genericDefinition") {
        const kinds = typeof a.definitionKind === "string" ? [definitionKindOf(a)] : [...GENERIC_DEFINITION_KINDS];
        const out: Array<Record<string, unknown>> = [];
        for (const dk of kinds) for (const e of await listGenericDefinitionsReadOnly(root, dk)) if (isRecord(e)) out.push(summary(kind, e, dk));
        const pg = pageOf(out, a);
        return json({ kind, count: pg.total, offset: pg.offset, hasMore: pg.hasMore, items: pg.items });
      }
      // 一覧は読むだけ (フォルダを作らない読み出しを使う。読み取り専用の環境でも呼べるように)
      const list = await listEntitiesReadOnly(kind, root);
      const pg = pageOf(list.filter(isRecord).map((e) => summary(kind, e)), a);
      return json({ kind, count: pg.total, offset: pg.offset, hasMore: pg.hasMore, items: pg.items });
    }

    case "designer__get_design": {
      const kind = kindOf(a);
      if (kind === "genericDefinition") {
        const dk = definitionKindOf(a);
        try { assertSafeName(a.name, "name"); } catch (e) { throw bad((e as Error).message); }
        // 版は中身より先に読む (間にほかの書き込みが入っても、版が古い側になり、書くときに安全に断られる。#1797)
        const gdVersion = await readFileVersion(await designFile(root, kind, a.name as string, dk));
        const found = await readGenericDefinition(a.name as string, dk, root);
        if (!found) throw bad(`${dk}「${a.name}」が見つかりません (designer__list_designs で一覧)`);
        return withVersion(found, gdVersion);
      }
      assertEntityIdMcp(a.id, "id");
      const read = kind === "sequence" ? readSequence : kind === "view" ? readView : readViewDefinition;
      const docVersion = await readFileVersion(await designFile(root, kind, a.id)); // 版は中身より先に読む (#1797)
      const found = await read(a.id, root);
      if (!found) throw bad(`${kind}「${a.id}」が見つかりません (designer__list_designs で一覧)`);
      return withVersion(found, docVersion);
    }

    case "designer__save_design": {
      const kind = kindOf(a);
      if (!isRecord(a.design)) throw bad("design は JSON のオブジェクトで指定してください");
      const design = stripReadMeta({ ...a.design });
      if (kind === "genericDefinition") {
        const dk = definitionKindOf(a);
        const nm = typeof a.name === "string" ? a.name : typeof design.name === "string" ? design.name : undefined;
        try { assertSafeName(nm, "name"); } catch (e) { throw bad((e as Error).message); }
        if (typeof a.name === "string" && typeof design.name === "string" && a.name !== design.name) throw bad(`name「${a.name}」と design.name「${design.name}」が違います。どちらかにそろえてください`);
        if (typeof design.kind === "string" && design.kind !== dk) throw bad(`design.kind「${design.kind}」が definitionKind「${dk}」と違います`);
        const doc: Record<string, unknown> = { ...design, kind: dk, name: nm };
        const out = await guardReplace("designer__save_design", root, {
          file: await designFile(root, kind, nm!, dk), label: `${dk}「${nm}」`,
          session: { resourceType: "generic-definition", resourceId: `${dk}__${nm}` }, readArgs: { kind, definitionKind: dk, name: nm },
        }, a, async (prev) => {
          inheritIdentity(prev, doc);
          await writeGenericDefinition(nm!, dk, doc, root);
          return writeIssues(prev, doc, async (d) => (await validateGenericDefinitionSchema(dk, d)) ?? []);
        });
        if (isRefusal(out)) return out;
        wsBridge.broadcast({ wsId: wsId(), event: "genericDefinitionChanged", data: { kind: dk, name: nm } });
        return jsonDone({ saved: true, kind, definitionKind: dk, name: nm }, out.fields, out.result);
      }
      assertEntityIdMcp(a.id, "id");
      // 引数の id と中身の id が違うときは断る (黙って引数の id で保存しない。#1797)
      assertSameId("id", a.id, "design.id", design.id);
      const id: string = a.id;
      const doc: Record<string, unknown> = { ...design, id };
      const docKind = kind === "sequence" ? "sequence" : kind === "view" ? "view" : "viewDefinition";
      const out = await guardReplace("designer__save_design", root, {
        file: await designFile(root, kind, id), label: `${kind}「${id}」`,
        session: { resourceType: kind === "viewDefinition" ? "view-definition" : kind, resourceId: id }, readArgs: { kind, id },
      }, a, async (prev) => {
        inheritIdentity(prev, doc);
        if (kind === "sequence") await writeSequence(id, doc, root);
        else if (kind === "view") await writeView(id, doc, root);
        else await writeViewDefinition(id, doc, root);
        return writeIssues(prev, doc, (d) => validateDocSchema(docKind, d));
      });
      if (isRefusal(out)) return out;
      if (kind === "sequence") wsBridge.broadcast({ wsId: wsId(), event: "sequenceChanged", data: { sequenceId: id } });
      else if (kind === "view") wsBridge.broadcast({ wsId: wsId(), event: "viewChanged", data: { viewId: id } });
      else wsBridge.broadcast({ wsId: wsId(), event: "viewDefinitionChanged", data: { viewDefinitionId: id } });
      return jsonDone({ saved: true, kind, id, note: "保存しました。参照の確認は designer__check_design で" }, out.fields, out.result);
    }

    case "designer__delete_design": {
      const kind = kindOf(a);
      if (kind === "genericDefinition") {
        const dk = definitionKindOf(a);
        try { assertSafeName(a.name, "name"); } catch (e) { throw bad((e as Error).message); }
        if (!(await readGenericDefinition(a.name as string, dk, root))) return json({ deleted: false, kind, definitionKind: dk, name: a.name, note: "ありませんでした" });
        await deleteGenericDefinition(a.name as string, dk, root);
        wsBridge.broadcast({ wsId: wsId(), event: "genericDefinitionChanged", data: { kind: dk, name: a.name, deleted: true } });
        return json({ deleted: true, kind, definitionKind: dk, name: a.name });
      }
      assertEntityIdMcp(a.id, "id");
      if (!(await readEntityReadOnly(kind, a.id, root))) return json({ deleted: false, kind, id: a.id, note: "ありませんでした" });
      if (kind === "sequence") { await deleteSequence(a.id, root); wsBridge.broadcast({ wsId: wsId(), event: "sequenceChanged", data: { sequenceId: a.id, deleted: true } }); }
      else if (kind === "view") { await deleteView(a.id, root); wsBridge.broadcast({ wsId: wsId(), event: "viewChanged", data: { viewId: a.id, deleted: true } }); }
      else { await deleteViewDefinition(a.id, root); wsBridge.broadcast({ wsId: wsId(), event: "viewDefinitionChanged", data: { viewDefinitionId: a.id, deleted: true } }); }
      return json({ deleted: true, kind, id: a.id, note: "参照している設計は designer__find_references で確かめてください" });
    }

    case "designer__get_conventions": {
      // 版は中身より先に読む (#1797)。版を返すのは全体を返すときだけ (一部だけの返りに版を付けると、中身を読まずに全体を置き換える使い方を誘う)
      const convVersion = await readConventionsVersion(root);
      const c = await readConventions(root);
      if (!isRecord(c)) return { content: [{ type: "text" as const, text: "規約 (conventions.json) はまだありません (未設定)。designer__update_convention_entries か designer__save_conventions で作れます" }] };
      const filtered = ["category", "keyPrefix", "query", "keysOnly", "limit", "offset"].some((k) => a[k] !== undefined);
      if (!filtered) {
        const whole = JSON.stringify(c, null, 2);
        if (whole.length <= CONVENTIONS_WHOLE_MAX_CHARS || a.full === true) return { content: [{ type: "text" as const, text: JSON.stringify(withVersionField(c, convVersion), null, 2) }] };
        return json({
          tooLarge: true, chars: whole.length, ...(await summarizeConventions(c)),
          note: `規約が大きい (${whole.length} 文字) ので、全体ではなく区分ごとの件数を返しました。category・keyPrefix・query・keysOnly・limit・offset で絞って読んでください (全体が要るときだけ full: true。全体の置き換え designer__save_conventions の baseVersion は、full: true の返りの _version)。1 件ずつの追加・変更・削除は designer__update_convention_entries`,
        });
      }
      for (const k of ["category", "keyPrefix", "query"] as const) if (a[k] !== undefined && typeof a[k] !== "string") throw bad(`${k} は文字列で指定してください`);
      let entries;
      try {
        entries = await listConventionEntries(c, { category: a.category as string | undefined, keyPrefix: a.keyPrefix as string | undefined, query: a.query as string | undefined, keysOnly: a.keysOnly === true });
      } catch (e) { throw bad((e as Error).message); }
      const page = pageOf(entries, a, a.keysOnly === true ? 500 : 100);
      return json({ total: page.total, offset: page.offset, limit: page.limit, hasMore: page.hasMore, entries: page.items });
    }

    case "designer__update_convention_entries": {
      if (!Array.isArray(a.entries) || a.entries.length === 0) throw bad("entries は 1 件以上の配列で指定してください ([{ op?: \"set\" | \"remove\", category, key, value? }])");
      if (a.entries.length > MAX_CONVENTION_ENTRIES) throw bad(`entries は 1 回に ${MAX_CONVENTION_ENTRIES} 件までです。分けて渡してください`);
      const ops: UpdateOp[] = a.entries.map((e, i) => {
        if (!isRecord(e)) throw bad(`entries[${i}] はオブジェクトで指定してください`);
        const op = e.op ?? "set";
        if (op !== "set" && op !== "remove") throw bad(`entries[${i}].op は set か remove です`);
        if (typeof e.category !== "string" || typeof e.key !== "string") throw bad(`entries[${i}] に category と key (文字列) が要ります`);
        return { op, category: e.category, key: e.key, value: e.value };
      });
      const apply = a.apply === true;
      // 規約の鍵の中で読んで・当てて・書く。書くのは当てた所だけ (読んだ全体を base にする。1 件 1 ファイルの形では、その規約のファイルだけ。#1830)
      const out = await withConventionsLock(root, async () => {
        const current = await readConventions(root);
        const created = !isRecord(current);
        const plan = await planConventionUpdate(created ? { version: "1.0.0" } : current, ops);
        const write = apply && plan.ok && plan.changed;
        if (write) await writeConventions(plan.next, root, created ? {} : { base: current });
        return { ...plan, created, write };
      });
      if (out.write) wsBridge.broadcast({ wsId: wsId(), event: "conventionsChanged", data: { reload: true } });
      const counts: Record<string, number> = {};
      for (const r of out.results) counts[r.result] = (counts[r.result] ?? 0) + 1;
      const shown = clip(out.results);
      return json({
        applied: out.write, dryRun: !apply, ok: out.ok, counts, results: shown.items, ...(shown.more ? { more: shown.more } : {}),
        note: !out.ok ? "形の違反 (invalid) か、消すものが無い (notFound) があるので、何も書いていません。直してから、もう一度渡してください"
          : !apply ? "予行です (何も書いていません)。よければ同じ entries に apply: true を付けて呼んでください"
          : !out.changed ? "変わる所が無いので、書いていません"
          : `規約に書きました${out.created ? " (規約が無かったので新しく作りました)" : ""}。参照する設計は designer__check_design で確かめてください`,
      });
    }

    case "designer__save_conventions": {
      if (!isRecord(a.conventions)) throw bad("conventions は JSON のオブジェクトで指定してください");
      const conventions = stripReadMeta({ ...a.conventions });
      const convFile = conventionsFile(await ensureDataDirFromRoot(root));
      // 1 件ずつの更新と重ならないように、同じ鍵の中で版を確かめて書く
      // 形は鍵の中で読む (鍵を待つあいだに、保存の形を移す命令が形を変えることがある)
      const out = await withConventionsLock(root, async () => { const split = await isConventionsSplitAt(root); return guardReplace("designer__save_conventions", root, {
        // 規約が大きいと、引数なしの get_conventions は件数のまとめ (版なし) を返すので、読み直しは full: true で全体を読む
        file: convFile, label: "規約 (conventions.json)", session: { resourceType: "convention", resourceId: "singleton" }, readArgs: { full: true },
        // 1 件 1 ファイルの形 (#1830) は、まとめた全体の版で確かめる (どの 1 件のファイルが変わっても版が変わる)
        ...(split ? { versionOf: () => readConventionsVersion(root), readCurrent: () => readConventions(root) } : {}),
      }, a, async (prev) => {
        // 全体の置き換え: いまの全体を base にして、渡された全体との違いを書く (1 件 1 ファイルの形では、変わった規約のファイルだけ)
        await writeConventions(conventions, root, split ? { base: prev ?? undefined } : {});
        return writeIssues(prev, conventions, async (d) => (await validateBySchemaFile("conventions.v3.schema.json", d)) ?? []);
      }); });
      if (isRefusal(out)) return out;
      wsBridge.broadcast({ wsId: wsId(), event: "conventionsChanged", data: { reload: true } });
      return jsonDone({ saved: true, note: "規約は全体を置き換えます。直した点は designer__check_design で確かめてください" }, out.fields, out.result);
    }

    case "designer__import_ddl": {
      if (typeof a.sql !== "string" || !a.sql.trim()) throw bad("sql は必須です (CREATE TABLE を含む DDL。pg_dump -s / mysqldump --no-data の出力でもよい)");
      if (a.sql.length > MAX_IMPORT_SQL_CHARS) throw bad(`sql が大きすぎます (${MAX_IMPORT_SQL_CHARS} 文字まで。テーブルごとに分けて渡してください)`);
      const result = parseDdl(a.sql);
      const list = stringList(a.ids);
      const only = list ? new Set(list) : null;
      const picked = only ? result.tables.filter((t) => only.has(t.id)) : result.tables;
      const existing = new Set(await listExistingEntityIds("table", root));
      const bads = invalidIds(picked.map((t) => t.id));
      const items = clip(picked.map((t) => ({ id: t.id, physicalName: t.physicalName, name: t.name, columns: t.columns.length, exists: existing.has(t.id), ...(bads.includes(t.id) ? { invalidId: true } : {}) })));
      const base = { total: picked.length, tables: items.items, ...(items.more ? { moreTables: items.more } : {}), warnings: clip(result.warnings).items, skipped: clip(result.skipped).items, ...(bads.length ? { invalidIds: bads } : {}) };
      if (a.apply !== true) {
        return json({ applied: false, ...base, note: `予行です。保存するには apply: true (同じ id がすでにあるものは overwrite: true のときだけ置き換える。置き換えは中身を丸ごと入れ替える)。一度に保存できるのは ${MAX_IMPORT_WRITES} 件まで${picked.length > MAX_IMPORT_WRITES ? ` — ${picked.length} 件あるので ids で絞ってください` : ""}` });
      }
      if (picked.length > MAX_IMPORT_WRITES) throw bad(`一度に保存できるのは ${MAX_IMPORT_WRITES} 件までです (${picked.length} 件)。ids で絞ってください`);
      if (bads.length) throw bad(`id が使えない形のテーブルがあります (何も保存していません): ${bads.slice(0, 5).join(", ")}。DDL のテーブル名を変えるか、ids でほかを選んでください`);
      const now = new Date().toISOString();
      const written: string[] = [], kept: string[] = [];
      for (const t of picked) {
        if (existing.has(t.id) && a.overwrite !== true) { kept.push(t.id); continue; }
        const createdAt = existing.has(t.id) ? (await createdAtOf("table", t.id, root)) ?? now : now;
        await writeTable(t.id, { ...t, createdAt, updatedAt: now }, root);
        written.push(t.id);
      }
      if (written.length) wsBridge.broadcast({ wsId: wsId(), event: "projectChanged", data: { reload: true } });
      return json({ applied: true, written, keptExisting: kept, ...base, note: "保存しました。設計の確認は designer__check_design で" });
    }

    case "designer__import_openapi": {
      if (!isRecord(a.spec)) throw bad("spec は OpenAPI 文書 (JSON のオブジェクト) で指定してください");
      const result = importOpenApi(a.spec);
      const list = stringList(a.ids);
      const only = list ? new Set(list) : null;
      const picked = only ? result.flows.filter((f) => only.has(f.id)) : result.flows;
      const existing = new Set(await listExistingEntityIds("processFlow", root));
      const bads = invalidIds(picked.map((f) => f.id));
      const items = clip(picked.map((f) => ({ id: f.id, name: f.name, method: f.method, path: f.path, exists: existing.has(f.id), ...(bads.includes(f.id) ? { invalidId: true } : {}) })));
      const base = { title: result.title, total: picked.length, flows: items.items, ...(items.more ? { moreFlows: items.more } : {}), warnings: clip(result.warnings).items, ...(bads.length ? { invalidIds: bads } : {}) };
      if (a.apply !== true) {
        return json({ applied: false, ...base, note: `予行です。保存するには apply: true。作られるのは、入出力・応答 (HTTP の約束) だけの雛形で、工程 (steps) は空です。同じ id は overwrite: true のときだけ丸ごと置き換える。一度に保存できるのは ${MAX_IMPORT_WRITES} 件まで` });
      }
      if (picked.length > MAX_IMPORT_WRITES) throw bad(`一度に保存できるのは ${MAX_IMPORT_WRITES} 件までです (${picked.length} 件)。ids で絞ってください`);
      if (bads.length) throw bad(`id が使えない形の操作があります (何も保存していません): ${bads.slice(0, 5).join(", ")}。operationId を短くするか、ids でほかを選んでください`);
      const now = new Date().toISOString();
      const written: string[] = [], kept: string[] = [];
      for (const f of picked) {
        if (existing.has(f.id) && a.overwrite !== true) { kept.push(f.id); continue; }
        const createdAt = existing.has(f.id) ? (await createdAtOf("processFlow", f.id, root)) ?? now : now;
        await writeProcessFlow(f.id, { ...f.flow, meta: { ...f.flow.meta, createdAt, updatedAt: now } }, root);
        written.push(f.id);
      }
      if (written.length) wsBridge.broadcast({ wsId: wsId(), event: "projectChanged", data: { reload: true } });
      return json({ applied: true, written, keptExisting: kept, ...base, note: "保存しました。工程は /create-flow か add_step で足してください" });
    }

    case "designer__report_confusion": {
      const text = (v: unknown, max: number, label: string, required = false): string | undefined => {
        if (v === undefined || v === null || v === "") { if (required) throw bad(`${label} は必須です`); return undefined; }
        if (typeof v !== "string") throw bad(`${label} は文字列で指定してください`);
        if (v.length > max) throw bad(`${label} は ${max} 文字までです (${v.length} 文字)`);
        const t = v.trim();
        if (!t && required) throw bad(`${label} は必須です (空白だけは使えません)`);
        return t || undefined;
      };
      const topic = text(a.topic, LIMITS.topic, "topic", true)!;
      const entry: ConfusionEntry = {
        id: `cf-${randomUUID().slice(0, 8)}`, at: new Date().toISOString(), topic,
        ...(text(a.detail, LIMITS.detail, "detail") ? { detail: text(a.detail, LIMITS.detail, "detail") } : {}),
        ...(text(a.tool, LIMITS.tool, "tool") ? { tool: text(a.tool, LIMITS.tool, "tool") } : {}),
        ...(text(a.doc, LIMITS.doc, "doc") ? { doc: text(a.doc, LIMITS.doc, "doc") } : {}),
        ...(text(a.expected, LIMITS.expected, "expected") ? { expected: text(a.expected, LIMITS.expected, "expected") } : {}),
      };
      let res;
      try { res = await confusionStore.update(root, (f) => ({ entries: [...f.entries, entry] }), { discardUnreadable: true }); }
      catch (e) { throw bad(`詰まった点を記録できませんでした (${(e as Error).message})。記録のファイル (.harmony-ops/ai-feedback.json) の問題で、作業には影響しません。利用者に知らせて、作業を続けてください`); }
      return json({ recorded: true, id: entry.id, total: res.value.entries.length, note: "記録しました (ワークスペースの .harmony-ops/ai-feedback.json。git には載りません)。利用者は npm run ai:feedback で集計して、資料・tool の説明の改善に使います" });
    }

    case "designer__get_tech_stack": {
      const tsVersion = await readFileVersion(harmonyFile(root), techStackPick); // 版は中身より先に読む (#1797)
      const project = await readProject(root);
      return isRecord(project) && project.techStack
        ? withVersion(project.techStack, tsVersion)
        : { content: [{ type: "text" as const, text: "技術スタック (harmony.json の techStack) は未設定です。designer__save_tech_stack で設定できます (create: true で作る)" }] };
    }

    case "designer__save_tech_stack": {
      if (!isRecord(a.techStack)) throw bad("techStack は JSON のオブジェクトで指定してください (designer / backend / database など)");
      const techStack = stripReadMeta({ ...a.techStack });
      const out = await withProjectLock(root, async () => {
        const project = await readProject(root);
        if (!isRecord(project)) throw bad("harmony.json を読めません (ワークスペースを確かめてください)");
        return guardReplace("designer__save_tech_stack", root, { file: harmonyFile(root), pick: techStackPick, label: "技術スタック (harmony.json の techStack)" }, a, async () => {
          await writeProject({ ...project, techStack }, root);
          return { addedSchemaErrors: [], addedDuplicateIds: [] };
        });
      });
      if (isRefusal(out)) return out;
      wsBridge.broadcast({ wsId: wsId(), event: "projectChanged", data: { reload: true } });
      return jsonDone({ saved: true, note: "技術スタックは全体を置き換えます" }, out.fields, out.result);
    }

    default:
      return null;
  }
};
