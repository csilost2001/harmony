/**
 * 設計全体の点検・派生の MCP tool handler。
 *
 * - designer__check_design         設計の要確認事項 (設計書ビューと同じ検査) を返す。AI が設計を直したあとの確認用
 * - designer__get_test_viewpoints  テスト観点表 (画面入力の境界値・処理の分岐、ID つき)。テストコードを書く入力にする
 *
 * 仕様: docs/spec/design-document.md / docs/spec/test-viewpoints.md
 */
import {
  attachIssueKind, issueKey, skippedIssues, analyzeImpact, analyzeMessages, deriveSqlCatalog, findDuplicateSql, sqlCatalogToCsv, applySuppressions, buildDesignDocument, buildDesignGraph, buildOpenApi, localDate, checkExternalContracts, columnMapToCsv, deriveColumnMap, deriveJobs,
  deriveOperationMatrix, deriveSla, deriveTestViewpointSheet, deriveTraceability, findTermInconsistencies, findUnused, generateTestData, operationMatrixToCsv, overallTrend,
  scaffoldTests, slaToCsv, summarizeProgress, testDataTableToCsv, testDataToInsertSql, testViewpointSheetToCsv, traceabilityToCsv, usesPermissionModel,
  type NodeKind, type SqlQuote, type TestFramework,
} from "@harmony/shared";
import { loadDesignInputFromRoot, loadDesignInputFull } from "../designInput.js";
import { buildProjectContext } from "../projectContext.js";
import { buildCheckDesignReply } from "../checkDesignReply.js";
import { changedFilesSince } from "./designInsight.js";
import { readProgressHistory } from "../progressStore.js";
import { findReferences } from "../references.js";
import { collectExtraIssues } from "../schemaIssues.js";
import { listEntityVersions, readCurrentVersioned, restoreEntityVersionToFile, RestoreTargetExistsError, splitGenericDefinitionId, type RestoreResult } from "../fileVersions.js";
import { persistDerivedUuids, repairRegistry } from "../workspaceHealth.js";
import { migrateWorkspace } from "../schemaMigration.js";
import { normalizeDesignFiles } from "../designFileNormalize.js";
import { fixOrderOverlaps } from "../orderOverlapsRepair.js";
import { migrateStorage } from "../storageMigration.js";
import { assertEntityIdMcp, stringList } from "../mcpHelpers.js";
import { codeTag } from "../mcpGuard.js";
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import type { RenameEntityType } from "../renameEntity.js";
import { applyDocRename, DOC_RENAME_KINDS, isDocRenameOperation, previewDocRename, undoDocRename, type DocRenameKind } from "../renameDocDesign.js";
import { GENERIC_DEFINITION_KINDS } from "../designSearch.js";
import { assertSafeName } from "../security/idValidator.js";
import type { DraftResourceType } from "../editSessionStore.js";
import { runEntityRename, runEntityRenamePreview, runEntityUndo, runReplace, runReplacePreview, runReplaceUndo } from "../wsHandlers/refactor.js";
import { wsBridge } from "../wsBridge.js";
import { addComment, emitNotify, generationStatus, recordGeneration, regenerationDiff } from "../ops/service.js";
import { commentsStore } from "../ops/stores.js";
import { getScaffoldUpdate, recordScaffold } from "../ops/scaffold.js";
import { OPS_ENTITY_KINDS } from "@harmony/shared";
import { workspaceContextManager } from "../workspaceState.js";
import type { ToolHandler } from "../mcpHelpers.js";

const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });
const asIds = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : typeof v === "string" ? [v] : []);

const RENAMEABLE: RenameEntityType[] = ["screen", "table", "processFlow", "sequence", "view", "viewDefinition", "pageLayout"];

/** 業務フロー・帳票・汎用定義の改名を、画面へ知らせる (古い ID は消えた、新しい ID ができた) */
function broadcastDocRename(root: string, kind: DocRenameKind, oldId: string, newId: string, definitionKind?: string): void {
  if (kind === "businessFlow") {
    wsBridge.broadcast({ wsId: root, event: "businessFlowChanged", data: { flowId: oldId, deleted: true } });
    wsBridge.broadcast({ wsId: root, event: "businessFlowChanged", data: { flowId: newId } });
  } else if (kind === "report") {
    wsBridge.broadcast({ wsId: root, event: "reportChanged", data: { reportId: oldId, deleted: true } });
    wsBridge.broadcast({ wsId: root, event: "reportChanged", data: { reportId: newId } });
  } else {
    wsBridge.broadcast({ wsId: root, event: "genericDefinitionChanged", data: { kind: definitionKind, name: oldId, deleted: true } });
    wsBridge.broadcast({ wsId: root, event: "genericDefinitionChanged", data: { kind: definitionKind, name: newId } });
    // 式の参照を付け替えた設計 (処理フロー・画面など) も読み直してもらう
    wsBridge.broadcast({ wsId: root, event: "projectChanged", data: { reason: "rename" } });
  }
}

/** 業務フロー・帳票・汎用定義の改名 (#1804)。返りの形は、ほかの種類の改名と同じ (予行 → apply: true → operation.operationId で取り消し) */
async function renameDocTool(a: Record<string, unknown>, root: string) {
  const kind = a.entityType as DocRenameKind;
  let oldId = a.oldId, newId = a.newId;
  let definitionKind = typeof a.definitionKind === "string" ? a.definitionKind : undefined;
  if (kind === "genericDefinition") {
    // oldId は名前 (definitionKind と一緒に) か「種類/名前」
    if (typeof oldId === "string" && oldId.includes("/")) {
      let sp: { kind: string; name: string };
      try { sp = splitGenericDefinitionId(oldId); } catch (e) { throw new McpError(ErrorCode.InvalidParams, (e as Error).message); }
      if (definitionKind && definitionKind !== sp.kind) throw new McpError(ErrorCode.InvalidParams, `oldId の種類 (${sp.kind}) と definitionKind (${definitionKind}) が違います`);
      definitionKind = sp.kind; oldId = sp.name;
      if (typeof newId === "string" && newId.includes("/")) {
        const np = (() => { try { return splitGenericDefinitionId(newId); } catch (e) { throw new McpError(ErrorCode.InvalidParams, (e as Error).message); } })();
        if (np.kind !== sp.kind) throw new McpError(ErrorCode.InvalidParams, "汎用定義の種類は、改名では変えられません (newId は同じ種類の名前)");
        newId = np.name;
      }
    }
    if (!definitionKind || !(GENERIC_DEFINITION_KINDS as readonly string[]).includes(definitionKind)) {
      throw new McpError(ErrorCode.InvalidParams, `汎用定義の改名は、definitionKind (${GENERIC_DEFINITION_KINDS.join(" / ")}) と名前 (oldId・newId)、または oldId を「種類/名前」(例: constants/OrderConstants) で指定してください`);
    }
    if (definitionKind === "db-function") {
      throw new McpError(ErrorCode.InvalidParams, "DB の関数 (db-function) の名前は、SQL の中の呼び出しの名前と同じなので、この道具では変えません (SQL を書き換えると、別の関数や列を壊しうるため)。新しい名前で写し (designer__copy_design)、呼び出している SQL を直してから、古いものを消してください");
    }
    for (const [label, v] of [["oldId", oldId], ["newId", newId]] as const) {
      try { assertSafeName(v, label); } catch (e) { throw new McpError(ErrorCode.InvalidParams, `${(e as Error).message} (汎用定義の ${label} は名前)`); }
    }
  } else {
    assertEntityIdMcp(oldId, "oldId");
    assertEntityIdMcp(newId, "newId");
  }
  const target = { kind, ...(definitionKind ? { definitionKind } : {}), oldId: oldId as string, newId: newId as string };
  const includeExactMatches = a.includeExactMatches === true;
  const preview = await previewDocRename(target, root, { includeExactMatches });
  const summary = {
    entityType: kind, ...(definitionKind ? { definitionKind } : {}), oldId, newId,
    fileRenames: preview.fileRenames, totalRefs: preview.totalRefs, refUpdates: preview.refUpdates,
    // 名前とそのまま同じだけの値 (書き換えない) は、場所つきで、多いときは件数と先頭 10 ファイル (各 5 か所) だけ (返りを重くしない)
    ...(preview.unconfirmedRefs.length ? {
      unconfirmedRefs: preview.unconfirmedRefs.slice(0, 10),
      unconfirmedCount: { places: preview.unconfirmedRefs.reduce((n, r) => n + r.count, 0), files: preview.unconfirmedRefs.length, ...(preview.unconfirmedRefs.length > 10 ? { shownFiles: 10 } : {}) },
    } : {}),
    warnings: preview.warnings, blockers: preview.blockers,
  };
  if (a.apply !== true) return json({ applied: false, ...summary, note: "予行です。実行するには apply: true を付けて、もう一度呼んでください" });
  if (preview.blockers.length) return json({ applied: false, ...summary, note: "止める理由があるため実行しませんでした" });
  let result: Awaited<ReturnType<typeof applyDocRename>>;
  try { result = await applyDocRename(target, root, { includeExactMatches }); } catch (e) { throw new McpError(ErrorCode.InvalidParams, (e as Error).message); }
  broadcastDocRename(root, kind, target.oldId, target.newId, definitionKind);
  return json({
    applied: true, ...summary, changed: result.changed,
    operation: { operationId: result.operationId, undoTtlMs: result.undoTtlMs },
    undo: "戻す場合は designer__undo_rename に operation.operationId を渡す (5 分以内。改名のあとに関わったファイルが変えられていたら戻せません)",
  });
}

export const handleDesignTool: ToolHandler = async (name, args, root, sessionId) => {
  const a = args ?? {};
  switch (name) {
    case "designer__check_design": {
      const { input, skipped, counts } = await loadDesignInputFromRoot(root);
      const { issues, suppression } = buildDesignDocument({ ...input, extraIssues: await collectExtraIssues(root) });
      const all = [
        ...skippedIssues(skipped).map((i) => attachIssueKind({ ...i, key: issueKey(i) })), // 画面 (設計の分析・ダッシュボード・設計書) と同じ数え方・同じ文 (#1785)
        ...issues,
      ];
      // 頭に合計と絞り方、種類ごとのまとめ、絞ったときだけ 1 件ずつ (#1805。組み立ては checkDesignReply.ts)。
      // 指摘ごとに message (人向けの文)・detail (機械向けの文。ID と欄の道を含む)・location (位置) を必ず入れる (#1785)。hint は直し方の案内
      return json(buildCheckDesignReply(all, a, {
        project: input.project.name,
        counts,
        // 理由つきで抑制している要確認の数 (抑制は設計の分析の画面か design-check.json で行う。AI が黙らせるための tool は無い)
        suppressed: suppression?.suppressed.length ?? 0,
      }));
    }

    case "designer__get_project_context": return json(await buildProjectContext(root, { limit: typeof a.limit === "number" ? a.limit : undefined }));

    case "designer__get_test_viewpoints": {
      const { input } = await loadDesignInputFromRoot(root);
      let onlyScreens = asIds(a.screenIds), onlyFlows = asIds(a.flowIds);
      // since: ある時刻より後に変わった画面・処理フローだけに絞る (変更の影響を受けるテスト観点だけを作り直すため)
      if (a.since !== undefined) {
        const ms = typeof a.since === "string" ? Date.parse(a.since) : NaN;
        if (!Number.isFinite(ms)) throw new McpError(ErrorCode.InvalidParams, "since は ISO の日時で指定してください (例: 2026-10-24T09:00:00+09:00)");
        const changed = await changedFilesSince(root, ms);
        const cs = new Set(changed.filter((c) => c.kind === "screen" || c.kind === "screenItems").map((c) => c.id.replace(/\.design$/, "")));
        const cf = new Set(changed.filter((c) => c.kind === "processFlow").map((c) => c.id));
        // 指定と変更の積。空になったら「該当なし」(空の配列は、下流で『絞らない』になるので、存在しない id を入れる)
        const none = ["\u0000none"];
        const inter = (given: string[], changedSet: Set<string>) => { const r = given.length ? given.filter((x) => changedSet.has(x)) : [...changedSet]; return r.length ? r : none; };
        onlyScreens = inter(onlyScreens, cs);
        onlyFlows = inter(onlyFlows, cf);
      }
      const pick = <T,>(items: T[], ids: string[], idOf: (x: T) => string) => (ids.length ? items.filter((x) => ids.includes(idOf(x))) : items);
      const sheet = deriveTestViewpointSheet({
        limits: input.limits, regex: input.regex, messages: input.messages,
        screens: pick(input.screens.filter((s) => s.purpose !== "gadget"), onlyScreens, (s) => s.id),
        flows: pick(input.flows, onlyFlows, (f) => f.meta.id),
      });
      if (a.format === "csv") return { content: [{ type: "text" as const, text: testViewpointSheetToCsv(sheet) }] };
      if (typeof a.scaffold === "string") {
        if (!["vitest", "jest", "playwright"].includes(a.scaffold)) throw new McpError(ErrorCode.InvalidParams, "scaffold は vitest / jest / playwright のどれかです");
        return json({ files: scaffoldTests(sheet, a.scaffold as TestFramework) });
      }
      return json(sheet);
    }

    case "designer__record_generation": return json(await recordGeneration(root, { outputs: Array.isArray(a.outputs) ? (a.outputs as never) : [] }));

    case "designer__check_generation_drift": {
      const { rows, problems } = await generationStatus(root);
      const stale = rows.filter((r) => r.state !== "current");
      return json({ ok: stale.length === 0 && problems.length === 0, total: rows.length, needsAttention: stale.length, problems, rows });
    }

    case "designer__record_scaffold": {
      try { return json(await recordScaffold(root, { combo: a.combo, outDir: a.outDir, skipped: a.skipped })); } catch (e) { throw new McpError(ErrorCode.InvalidParams, e instanceof Error ? e.message : String(e)); }
    }

    case "designer__get_scaffold_update": return json(await getScaffoldUpdate(root));

    case "designer__get_regeneration_diff": return json({ diffs: await regenerationDiff(root, typeof a.path === "string" ? a.path : undefined) });

    case "designer__add_review_findings": {
      const list = Array.isArray(a.findings) ? (a.findings as Array<Record<string, unknown>>) : [];
      if (!list.length) throw new McpError(ErrorCode.InvalidParams, "findings (指摘の一覧) を指定してください");
      if (list.length > 50) throw new McpError(ErrorCode.InvalidParams, "一度に残せる指摘は 50 件までです");
      const existing = (await commentsStore.read(root)).value.threads.filter((t) => t.status === "open");
      const added: string[] = [], skipped: string[] = [];
      for (const f of list) {
        if (typeof f.message !== "string" || !f.message.trim()) throw new McpError(ErrorCode.InvalidParams, "指摘の message を書いてください");
        if (!OPS_ENTITY_KINDS.includes(f.kind as never) || typeof f.id !== "string") throw new McpError(ErrorCode.InvalidParams, `指摘の対象が正しくありません (kind: ${OPS_ENTITY_KINDS.join(" / ")})`);
        const path = typeof f.path === "string" ? f.path.trim() : "";
        // 同じ箇所に同じ内容の未解決の指摘があれば、重ねない
        if (existing.some((t) => t.target.kind === f.kind && t.target.id === f.id && (t.target.path ?? "") === path && t.messages[0]?.text === f.message)) { skipped.push(`${String(f.kind)} ${f.id}`); continue; }
        const r = await addComment(root, "AI", { target: { kind: f.kind, id: f.id, ...(path ? { path } : {}) }, text: f.message, ai: true, source: "ai-review", severity: f.severity, notify: false });
        added.push(r.threadId);
      }
      // 通知は、指摘ごとではなく、件数だけの 1 通 (登録済みの「コメント」の通知先へ。コメントの文は送らない)
      if (added.length) emitNotify(root, { event: "comment", title: `AI レビューの指摘が ${added.length} 件ありました`, lines: ["「連携と運用」の「レビューと承認」で確認してください"] });
      return json({ added: added.length, skippedDuplicates: skipped.length, threadIds: added });
    }

    case "designer__list_review_comments": {
      const status = a.status === "resolved" || a.status === "all" ? a.status : "open";
      const threads = (await commentsStore.read(root)).value.threads.filter((t) => (status === "all" || t.status === status) && (typeof a.kind !== "string" || t.target.kind === a.kind) && (typeof a.id !== "string" || t.target.id === a.id));
      return json({ total: threads.length, threads });
    }

    case "designer__analyze_design": return analyzeDesign(a, root);

    case "designer__export_openapi": {
      const { input } = await loadDesignInputFromRoot(root);
      return json(buildOpenApi(input, { ...(typeof a.title === "string" ? { title: a.title } : {}), ...(typeof a.version === "string" ? { version: a.version } : {}) }));
    }

    case "designer__generate_test_data": {
      const { input } = await loadDesignInputFromRoot(root);
      const tableIds = asIds(a.tableIds);
      const unknown = tableIds.filter((id) => !input.tables.some((t) => t.id === id));
      if (unknown.length) throw new McpError(ErrorCode.InvalidParams, `見つからないテーブル: ${unknown.join(", ")}`);
      const res = generateTestData(input, {
        ...(tableIds.length ? { tableIds } : {}), ...(typeof a.rowsPerTable === "number" ? { rowsPerTable: a.rowsPerTable } : {}),
        ...(typeof a.seed === "number" ? { seed: a.seed } : {}), nulls: a.nulls === true,
      });
      if (a.format === "sql") return { content: [{ type: "text" as const, text: testDataToInsertSql(res, (["mysql", "sqlserver"].includes(String(a.dialect)) ? a.dialect : "standard") as SqlQuote) }] };
      if (a.format === "csv") {
        if (res.tables.length !== 1) throw new McpError(ErrorCode.InvalidParams, "csv は tableIds でテーブルを 1 つに絞ってください");
        return { content: [{ type: "text" as const, text: testDataTableToCsv(res.tables[0]) }] };
      }
      return json(res);
    }

    case "designer__find_references": {
      const types: RenameEntityType[] = ["screen", "table", "processFlow", "sequence", "view", "viewDefinition", "pageLayout"];
      if (!types.includes(a.entityType as RenameEntityType)) {
        throw new McpError(ErrorCode.InvalidParams, `entityType は ${types.join(" / ")} のどれかです`);
      }
      assertEntityIdMcp(a.id, "id");
      return json(await findReferences(a.entityType as RenameEntityType, a.id as string, root));
    }

    case "designer__rename_entity": {
      // 業務フロー・帳票・汎用定義 (#1804): ファイルと中の id (汎用定義は name)、汎用定義は式・道の参照も付け替える (renameDocDesign.ts)
      if ((DOC_RENAME_KINDS as readonly string[]).includes(String(a.entityType))) return renameDocTool(a, root);
      const et = a.entityType as RenameEntityType;
      if (!RENAMEABLE.includes(et)) throw new McpError(ErrorCode.InvalidParams, `entityType は ${[...RENAMEABLE, ...DOC_RENAME_KINDS].join(" / ")} のどれかです`);
      assertEntityIdMcp(a.oldId, "oldId");
      assertEntityIdMcp(a.newId, "newId");
      const wsId = workspaceContextManager.getActivePath(sessionId);
      const preview = await runEntityRenamePreview(wsBridge, wsId, et, a.oldId as string, a.newId as string, root, sessionId);
      const blockers = [
        ...(!preview.oldExists ? [`${a.oldId} が見つかりません`] : []),
        ...(!preview.uniqueOk ? [`${a.newId} は既に使われています`] : []),
        ...(preview.lockedByOther ? ["ほかの人・AI がこの設計を編集中です"] : []),
        ...(preview.concurrentEditRefs.length ? [`参照している設計を編集中のセッションがあります: ${preview.concurrentEditRefs.map((c) => `${c.entityKind}:${c.entityId}`).join(", ")}`] : []),
        ...(preview.ambiguousDependencies.length ? ["同名の別の設計が参照されていて、どちらを指すか決められません"] : []),
        ...(preview.positionsCollisions.length ? [`図の座標に旧 ID と新 ID が両方あります: ${preview.positionsCollisions.join(", ")}`] : []),
      ];
      const summary = {
        entityType: et, oldId: a.oldId, newId: a.newId,
        fileRenames: preview.fileRenames, totalRefs: preview.totalRefs,
        // 参照している設計 (業務フロー・帳票・画面フローを含む)
        references: (await findReferences(et, a.oldId as string, root)).referrers.map((r) => `${r.kind}:${r.id}`),
        warnings: preview.warnings, blockers,
      };
      if (a.apply !== true) return json({ applied: false, ...summary, note: "予行です。実行するには apply: true を付けて、もう一度呼んでください" });
      if (blockers.length) return json({ applied: false, ...summary, note: "止める理由があるため実行しませんでした" });
      const { result, broadcastReload } = await runEntityRename(wsBridge, wsId, et, a.oldId as string, a.newId as string, root, sessionId);
      broadcastReload();
      return json({
        applied: true, ...summary,
        operation: { operationId: result.operation.operationId, undoTtlMs: result.operation.undoTtlMs },
        undo: "戻す場合は designer__undo_rename に operation.operationId を渡す (一定時間のみ)",
      });
    }

    case "designer__replace_references": {
      const et = a.entityType as RenameEntityType;
      if (!RENAMEABLE.includes(et)) throw new McpError(ErrorCode.InvalidParams, `entityType は ${RENAMEABLE.join(" / ")} のどれかです`);
      assertEntityIdMcp(a.fromId, "fromId");
      assertEntityIdMcp(a.toId, "toId");
      const only = stringList(a.referrers);
      if (only && only.some((p) => p.includes("..") || p.startsWith("/"))) throw new McpError(ErrorCode.InvalidParams, "referrers は、dataRoot からの相対パスで指定してください");
      const wsId = workspaceContextManager.getActivePath(sessionId);
      const preview = await runReplacePreview(wsBridge, wsId, et, a.fromId as string, a.toId as string, root, sessionId, only);
      const blockers = [
        ...(!preview.fromExists ? [`${a.fromId} が見つかりません`] : []),
        ...(!preview.toExists ? [`付け替え先の ${a.toId} が見つかりません`] : []),
        ...(a.fromId === a.toId ? ["付け替え元と付け替え先が同じです"] : []),
        ...(preview.concurrentEditRefs.length ? [`参照元を編集中のセッションがあります: ${preview.concurrentEditRefs.map((c) => `${c.entityKind}:${c.entityId}`).join(", ")}`] : []),
        ...(preview.files.length === 0 ? ["付け替える参照が見つかりません"] : []),
      ];
      const summary = { entityType: et, fromId: a.fromId, toId: a.toId, files: preview.files, totalRefs: preview.totalRefs, warnings: preview.warnings, blockers };
      if (a.apply !== true) return json({ applied: false, ...summary, note: "予行です。実行するには、referrers で参照元を選び、apply: true を付けて、もう一度呼んでください" });
      if (!only || only.length === 0) return json({ applied: false, ...summary, note: "apply: true のときは、付け替える参照元を referrers で選んでください" });
      if (blockers.length) return json({ applied: false, ...summary, note: "止める理由があるため実行しませんでした" });
      const { result, broadcastReload } = await runReplace(wsBridge, wsId, et, a.fromId as string, a.toId as string, root, sessionId, only);
      broadcastReload();
      return json({ applied: true, ...summary, operationId: result.operationId, undoTtlMs: result.undoTtlMs, undo: "戻す場合は designer__undo_replace_references に operationId を渡す (5 分以内)" });
    }

    case "designer__undo_replace_references": {
      if (typeof a.operationId !== "string" || !a.operationId) throw new McpError(ErrorCode.InvalidParams, "operationId を指定してください");
      const wsId = workspaceContextManager.getActivePath(sessionId);
      const { result, broadcastReload } = await runReplaceUndo(wsBridge, wsId, a.operationId, root);
      broadcastReload();
      return json({ undone: true, ...result });
    }

    case "designer__undo_rename": {
      if (typeof a.operationId !== "string" || !a.operationId) throw new McpError(ErrorCode.InvalidParams, "operationId を指定してください");
      if (isDocRenameOperation(a.operationId)) {
        let undone: Awaited<ReturnType<typeof undoDocRename>>;
        try { undone = await undoDocRename(a.operationId, root); } catch (e) { throw new McpError(ErrorCode.InvalidParams, (e as Error).message); }
        broadcastDocRename(root, undone.target.kind, undone.target.newId, undone.target.oldId, undone.target.definitionKind);
        return json({ undone: true, restored: undone.restored, entityType: undone.target.kind, id: undone.target.oldId });
      }
      const { result, broadcastReload } = await runEntityUndo(wsBridge, a.operationId, root, sessionId);
      broadcastReload();
      return json({ undone: true, ...result });
    }

    case "designer__list_versions": {
      const rt = String(a.resourceType);
      const id = versionIdArg(rt, a.id);
      const versions = await userError(() => listEntityVersions(root, rt, id));
      const current = await userError(() => readCurrentVersioned(root, rt, id));
      return json({
        resourceType: rt, id, exists: current !== undefined, versions,
        note: versions.length === 0
          ? "版はありません (作ってから 1 度も上書き・削除していない設計には、版が残りません)"
          : `designer__restore_version に versionId を渡して戻します。deleted: true の版は、消す直前に残したものです${current !== undefined ? "。いまもある設計へ戻すときは overwrite: true が要ります" : ""}`,
      });
    }

    case "designer__restore_version": {
      const rt = String(a.resourceType);
      const id = versionIdArg(rt, a.id);
      if (typeof a.versionId !== "string" || !a.versionId) throw new McpError(ErrorCode.InvalidParams, "versionId を指定してください");
      const wsId = workspaceContextManager.getActivePath(sessionId);
      // ほかの人・AI が編集中の設計に書き戻すと、その人の保存で巻き戻される。編集セッションがあるあいだは書き戻さない
      const session = restoreSessionOf(rt, id);
      if (wsId && session) {
        const sessions = wsBridge.editSessionListByResource(wsId, session.resourceType, session.resourceId);
        if (sessions.some((s) => s.state === "Active")) {
          throw new McpError(ErrorCode.InvalidRequest, `${id} は編集中のセッションがあるため、書き戻せません。編集を保存または破棄してからにしてください`);
        }
      }
      let res: RestoreResult;
      try {
        if (a.entry !== undefined && (typeof a.entry !== "string" || !a.entry)) throw new McpError(ErrorCode.InvalidParams, "entry は、拡張の 1 件の名前 (工程・応答の型はキー、項目の型は kind、きっかけ・DB 操作は value) で指定してください");
        res = await restoreEntityVersionToFile(root, rt, id, a.versionId, { requireOverwrite: true, overwrite: a.overwrite === true, ...(typeof a.entry === "string" ? { entry: a.entry } : {}) });
      } catch (e) {
        if (e instanceof RestoreTargetExistsError) throw new McpError(ErrorCode.InvalidRequest, `${e.message}${codeTag("CONFLICT", "designer__restore_version")}`);
        // 版の中身が戻し先と合わない・種類が対応していない は、利用者の指定の誤り (#1805)
        if (e instanceof Error && !(e instanceof McpError) && /対応していません|で指定してください|がありません|と違います|設計の形ではありません|JSON として読めない/.test(e.message)) throw new McpError(ErrorCode.InvalidParams, e.message);
        throw e;
      }
      broadcastRestored(wsBridge, wsId ?? null, rt, id, res);
      return json({
        restored: true, resourceType: rt, id, ...res,
        note: `${res.replaced ? "書き戻す前の内容も版として残しています (designer__list_versions)。" : ""}参照の食い違いは designer__check_design で確かめてください`,
      });
    }

    case "designer__repair_registry": {
      const plan = await repairRegistry(root, a.apply === true);
      if (plan.applied) wsBridge.broadcast({ wsId: workspaceContextManager.getActivePath(sessionId), event: "projectChanged", data: { reload: true } });
      return json({ ...plan, note: plan.applied ? "一覧を直しました" : "予行です。実行するには apply: true を付けて、もう一度呼んでください" });
    }

    case "designer__migrate_schema": {
      const apply = a.apply === true;
      if (apply) {
        // 移行は複数の設計を書き換える。編集中の画面が古い内容で上書き保存して、移行を巻き戻さないようにする
        const active = (wsBridge.editSessionList(sessionId).sessions as Array<{ state?: string }>).filter((s) => s.state === "Active");
        if (active.length) throw new McpError(ErrorCode.InvalidRequest, `編集中のセッションが ${active.length} 件あるため、移行を実行できません。編集を保存または破棄してからにしてください`);
      }
      const report = await migrateWorkspace(root, { apply });
      if (report.applied) wsBridge.broadcast({ wsId: workspaceContextManager.getActivePath(sessionId), event: "projectChanged", data: { reload: true } });
      return json({ ...report, note: report.migrations.length === 0 ? "移行は不要です (スキーマの版は最新です)" : report.applied ? "移行しました" : "予行です。実行するには apply: true を付けて、もう一度呼んでください" });
    }

    case "designer__format_design_files": {
      const apply = a.apply === true;
      if (apply) {
        // 編集中の画面が、あとで古い並びのまま保存しても中身は変わらないが、そろえた差分と編集の差分が混ざらないよう、編集中は書かない
        const active = (wsBridge.editSessionList(sessionId).sessions as Array<{ state?: string }>).filter((s) => s.state === "Active");
        if (active.length) throw new McpError(ErrorCode.InvalidRequest, `編集中のセッションが ${active.length} 件あるため、そろえる書き込みはできません。編集を保存または破棄してから apply: true で呼んでください (予行は今でもできます)`);
      }
      const report = await normalizeDesignFiles(root, { apply });
      if (report.applied && report.changed.length) wsBridge.broadcast({ wsId: workspaceContextManager.getActivePath(sessionId), event: "projectChanged", data: { reload: true } });
      return json({ ...report, note: report.applied ? `${report.changed.length} ファイルをそろえました` : report.changed.length ? `予行です。${report.changed.length} ファイルがそろいます。書くには apply: true を付けて、もう一度呼んでください` : "そろえるファイルはありません" });
    }

    case "designer__fix_order_overlaps": {
      const apply = a.apply === true;
      if (apply) {
        const active = (wsBridge.editSessionList(sessionId).sessions as Array<{ state?: string }>).filter((s) => s.state === "Active");
        if (active.length) throw new McpError(ErrorCode.InvalidRequest, `編集中のセッションが ${active.length} 件あるため、並びの重なりを直す書き込みはできません。編集を保存または破棄してから apply: true で呼んでください (予行は今でもできます)`);
      }
      const report = await fixOrderOverlaps(root, { apply });
      if (report.applied && report.fixes.length) wsBridge.broadcast({ wsId: workspaceContextManager.getActivePath(sessionId), event: "projectChanged", data: { reload: true } });
      return json({ ...report, note: !report.fixes.length ? "並びの番号の重なりはありません" : (report.applied ? `${report.fixes.length} 件の並びの番号を直しました` : `予行です。${report.fixes.length} 件の並びの番号を直します。書くには apply: true を付けて、もう一度呼んでください`) + (report.fixes.some((f) => f.shifted) ? `。前後に空きが無いので、重なっていない ${report.fixes.filter((f) => f.shifted).length} 件も後ろへずらします (shifted: true の件)` : "") });
    }

    case "designer__migrate_storage": {
      const to = a.to;
      if (to !== "split" && to !== "single") throw new McpError(ErrorCode.InvalidParams, `to は "split" (新しい形) か "single" (前の形) で指定してください (got ${JSON.stringify(to)})`);
      if (a.only !== undefined && !(Array.isArray(a.only) && a.only.every((x: unknown) => typeof x === "string"))) throw new McpError(ErrorCode.InvalidParams, "only は種類の名前の配列です (entity-lists・layout-components・conventions・screen-transitions・screen-flow-positions・er-layout)");
      const apply = a.apply === true;
      if (apply) {
        // 編集中の画面が、移す前の内容で上書き保存して、移した形を崩さないように (移行の道具と同じ)
        const active = (wsBridge.editSessionList(sessionId).sessions as Array<{ state?: string }>).filter((s) => s.state === "Active");
        if (active.length) throw new McpError(ErrorCode.InvalidRequest, `編集中のセッションが ${active.length} 件あるため、保存の形を移せません。編集を保存または破棄してから apply: true で呼んでください (予行は今でもできます)`);
      }
      let report: Awaited<ReturnType<typeof migrateStorage>>;
      try { report = await migrateStorage(root, to, { apply, only: a.only as string[] | undefined, listFiles: a.listFiles === true }); }
      catch (e) { if (e instanceof Error && /^知らない種類です/.test(e.message)) throw new McpError(ErrorCode.InvalidParams, e.message); throw e; }
      if (report.blocked) {
        const lines = report.results.flatMap((r) => r.blockers.map((b) => `- [${r.kind}] ${b}`));
        return { content: [{ type: "text", text: `エラー: 保存の形を移せません (何も書いていません)。\n${lines.join("\n")}\n${JSON.stringify(report)}` }], isError: true };
      }
      const changed = report.results.some((r) => !r.noop);
      if (!report.dryRun && changed) wsBridge.broadcast({ wsId: workspaceContextManager.getActivePath(sessionId), event: "projectChanged", data: { reload: true } });
      const label = to === "split" ? "新しい形" : "前の形";
      return json({ ...report, note: !changed ? `もう${label}です。することはありません` : report.dryRun ? `予行です (書いていません)。${label}へ移すには apply: true を付けて、もう一度呼んでください` : `${label}へ移しました (使わなかった側の値は backups の版に残っています)` });
    }

    case "designer__persist_uuids": {
      const res = await persistDerivedUuids(root, a.apply === true);
      if (res.applied) wsBridge.broadcast({ wsId: workspaceContextManager.getActivePath(sessionId), event: "projectChanged", data: { reload: true } });
      return json({ ...res, note: res.applied ? "uuid を固定しました" : "予行です。実行するには apply: true を付けて、もう一度呼んでください" });
    }

    default:
      return null;
  }
};

/** 版の id の引数: 種類ごとの形を確かめる (汎用定義は「種類/名前」・1 つしかない設計は省ける・拡張は拡張の種別) */
/** 版の道具の、利用者の誤り (対応していない種類・id の形) を INVALID_ARGS で返す (INTERNAL にしない。#1805)。見つからないものは NOT_FOUND に分かれる */
async function userError<T>(f: () => Promise<T>): Promise<T> {
  try { return await f(); } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (/対応していません|で指定してください|ファイルの場所を引けません/.test(m)) throw new McpError(ErrorCode.InvalidParams, m);
    throw e;
  }
}

function versionIdArg(resourceType: string, id: unknown): string {
  if (["convention", "tech-stack", "screen-flow", "er-layout"].includes(resourceType)) return typeof id === "string" && id ? id : resourceType;
  if (resourceType === "generic-definition") {
    if (typeof id !== "string") throw new McpError(ErrorCode.InvalidParams, "id は「種類/名前」(例: message/stock-shortage) で指定してください");
    try { const { kind, name } = splitGenericDefinitionId(id); return `${kind}/${name}`; } catch (e) { throw new McpError(ErrorCode.InvalidParams, (e as Error).message); }
  }
  if (resourceType === "extension") {
    if (typeof id !== "string" || !["steps", "fieldTypes", "triggers", "dbOperations", "responseTypes"].includes(id)) throw new McpError(ErrorCode.InvalidParams, "拡張の id は、拡張の種別 (steps / fieldTypes / triggers / dbOperations / responseTypes) で指定してください");
    return id;
  }
  assertEntityIdMcp(id, "id");
  return id;
}

/** 書き戻す設計の編集セッション (編集中なら書き戻さない) */
function restoreSessionOf(resourceType: string, id: string): { resourceType: DraftResourceType; resourceId: string } | null {
  switch (resourceType) {
    case "screen": return { resourceType: "screen-item", resourceId: id };
    case "generic-definition": return { resourceType: "generic-definition", resourceId: id.replace("/", "__") };
    case "convention": return { resourceType: "convention", resourceId: "singleton" };
    case "screen-flow": return { resourceType: "flow", resourceId: "singleton" };
    case "er-layout": return { resourceType: "er-layout", resourceId: "singleton" };
    case "tech-stack": case "layout-component": return null;
    default: return { resourceType: resourceType as DraftResourceType, resourceId: id };
  }
}

/** 書き戻したことを画面へ知らせる */
function broadcastRestored(bridge: typeof wsBridge, wsId: string | null, resourceType: string, id: string, res: RestoreResult): void {
  const ev = ({ "table": ["tableChanged", "tableId"], "process-flow": ["processFlowChanged", "processFlowId"], "view": ["viewChanged", "viewId"], "view-definition": ["viewDefinitionChanged", "viewDefinitionId"], "sequence": ["sequenceChanged", "sequenceId"], "business-flow": ["businessFlowChanged", "flowId"], "report": ["reportChanged", "reportId"], "page-layout": ["pageLayoutChanged", "pageLayoutId"], "screen": ["screenChanged", "screenId"], "layout-component": ["layoutComponentsChanged", "componentId"] } as Record<string, [string, string]>)[resourceType];
  if (ev) bridge.broadcast({ wsId, event: ev[0], data: { [ev[1]]: id } });
  if (resourceType === "screen") bridge.broadcast({ wsId, event: "screenEntityChanged", data: { screenId: id } });
  if (resourceType === "generic-definition") { const [kind, name] = id.split("/"); bridge.broadcast({ wsId, event: "genericDefinitionChanged", data: { kind, name } }); }
  if (resourceType === "extension") bridge.broadcast({ wsId, event: "extensionsChanged", data: { type: id } });
  if (resourceType === "convention") bridge.broadcast({ wsId, event: "conventionsChanged", data: { reload: true } });
  if (resourceType === "er-layout") bridge.broadcast({ wsId, event: "erLayoutChanged", data: {} });
  if (resourceType === "tech-stack" || resourceType === "screen-flow" || res.registry === "restored" || res.transitionsRestored?.length) bridge.broadcast({ wsId, event: "projectChanged", data: { reload: true } });
}

const NODE_KINDS = ["screen", "processFlow", "table", "businessFlow", "report", "component", "message", "regex", "limit", "genericDefinition"];

/** 設計の分析 (読み取りのみ)。画面と同じ shared の関数で計算する */
async function analyzeDesign(a: Record<string, unknown>, root: string) {
  const { input } = await loadDesignInputFull(root);
  const csv = a.format === "csv";
  const text = (t: string) => ({ content: [{ type: "text" as const, text: t }] });
  switch (a.kind) {
    case "impact": {
      if (!NODE_KINDS.includes(String(a.entityType))) throw new McpError(ErrorCode.InvalidParams, `entityType は ${NODE_KINDS.join(" / ")} のどれかです`);
      // 設計 (画面・テーブルなど) は kebab-case の ID。メッセージ・正規表現・上限値の鍵と、汎用定義 (種類/名前) は、安全な文字だけ
      if (["screen", "processFlow", "table", "businessFlow", "report", "component"].includes(String(a.entityType))) assertEntityIdMcp(a.id, "id");
      else if (typeof a.id !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,127}$/.test(a.id) || a.id.includes("..")) throw new McpError(ErrorCode.InvalidParams, "id は、英数字・_ . - / だけの 128 文字までで指定してください");
      return json(analyzeImpact(input, a.entityType as NodeKind, a.id as string, typeof a.column === "string" ? { column: a.column } : {}));
    }
    case "traceability": { const r = deriveTraceability(input); return csv ? text(traceabilityToCsv(r)) : json(r); }
    case "unused": return json({ items: findUnused(input) });
    case "terms": return json({ issues: findTermInconsistencies(input) });
    case "column-map": { const r = deriveColumnMap(input); return csv ? text(columnMapToCsv(r)) : json(r); }
    case "messages": return json(analyzeMessages(input));
    case "sql": { const entries = deriveSqlCatalog(input); return csv ? text(sqlCatalogToCsv(entries)) : json({ entries, duplicates: findDuplicateSql(entries).map((d) => ({ sql: d.sql, count: d.entries.length, crossFlow: d.crossFlow, at: d.entries.map((e) => ({ flow: e.flow.id, action: e.action.id, stepId: e.stepId })) })) }); }
    case "operations": {
      const m = deriveOperationMatrix(input);
      return csv ? text(operationMatrixToCsv(m, (id) => input.roles?.[id]?.name ?? id)) : json({ ...m, permissionModel: usesPermissionModel(input) });
    }
    case "sla": { const rows = deriveSla(input); return csv ? text(slaToCsv(rows)) : json({ rows }); }
    case "jobs": return json({ jobs: deriveJobs(input) });
    case "external": return json({ systems: checkExternalContracts(input) });
    case "progress": {
      const summary = summarizeProgress(input);
      const history = await readProgressHistory(root); // 読み取りでは記録しない (記録は画面を開いたとき)
      return json({ summary, history, trend: overallTrend(history) });
    }
    case "suppressions": {
      const { issues } = buildDesignDocument({ ...input, extraIssues: await collectExtraIssues(root), checkSettings: { version: 1, rules: input.checkSettings?.rules ?? [], suppressions: [] } });
      const { status } = applySuppressions(issues, input.checkSettings?.suppressions ?? [], localDate());
      return json(status);
    }
    default: throw new McpError(ErrorCode.InvalidParams, "kind が正しくありません");
  }
}
