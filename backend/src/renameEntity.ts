/**
 * 7 top-level entity (Screen / Table / ProcessFlow / Sequence / View / ViewDefinition / PageLayout)
 * の id (kebab-case EntityId) を rename する公開 API (#1298 I-6, RFC #1284)。
 *
 * - preview: state を変更せず影響範囲 (file renames + ref update 件数) を返す
 * - rename: atomic に主ファイル rename + 参照側 update。失敗時は snapshot から完全 restore
 * - undo: 直近 1 件の rename を完全 revert (in-memory 5 分 TTL)
 *
 * uuid 不変保証: rename 後 read し直して meta.uuid (ProcessFlow) / root.uuid (その他) が
 * snapshot と一致することを assert する。
 *
 * 参考: backend/src/renameScreenItem.ts (#332) の countRefsInValue / renameRefsInValue を
 * generic 化。entity 種別ごとに ref field 名は entity-meta-driven で扱う。
 */
import { openJournal, planFromAbsolute } from "./operationJournal.js";
import { backupBeforeOverwrite } from "./fileBackup.js";
import { businessFlowsDir, reportsDir } from "./storageCore.js";
import { resolveDataRoot, listExistingEntityIds, writeScreenEntity, writeTable, writeProcessFlow, writeSequence, writeView, writeViewDefinition, writePageLayout, renameBusinessFlowRefsInProject, renameReportRefsInProject } from "./projectStorage.js";
import { logInfo, logWarn, logError } from "./serverLog.js";
import type { PreviewResult, RenameEntityType, RenameOperation, RenameOpts } from "./renameTypes.js";
import { acquireWorkspaceLock } from "./renameLock.js";
import { ENTITY_PRIMARY_DIR, readFileContentOrNull } from "./renameCommon.js";
import { loadComponentParamKinds, rewriteComponentScreenArgs } from "./renameRewriters.js";
import { migrateEditSessionsByBridge, migrateHistoryDirectory, revertEditSessionsMigration } from "./renameSessionMigration.js";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as crypto from "node:crypto";
import { UNDO_TTL_MS, pushUndo, popUndo } from "./renameEntityUndo.js";
import { unlinkLocked } from "./writeExpectations.js";
import { isContentEquivalent, writeFileContent, strictUnlink, escapeRegExp, toRel, readEntityRaw, withRewrittenId, rewriteSelfRefsInPrimary, extractIdentityForDriftCheck, extractUuid } from "./renameEntityHelpers.js";
import { planFileRenames } from "./renameEntityPlan.js";
import { scanAllRefs } from "./renameEntityScan.js";
import { detectAmbiguousDependencies, detectLockedByOther, entityTypeToResourceType, detectConcurrentEditRefs } from "./renameEntityConflict.js";

// 公開型は renameTypes.ts に分けた (ここから再 export する。利用側の import 先は変わらない)
export * from "./renameTypes.js";

export { findUndoOperationWorkspaceRoot, listRecentUndoOperations } from "./renameEntityUndo.js";
export type { RecentUndoOperation } from "./renameEntityUndo.js";
export { writeFileContent, _setStrictUnlinkOverrideForTest, toRel } from "./renameEntityHelpers.js";
export { _getReferencePreflightValidationCountForTest, _getReferencePreflightCacheSizeForTest, _sweepReferencePreflightCacheForTest, scanAllRefs, _clearUndoStoreForTest } from "./renameEntityScan.js";
export type { RefScanResult } from "./renameEntityScan.js";
export { entityTypeToResourceType, detectConcurrentEditRefs } from "./renameEntityConflict.js";

export { _clearWorkspaceLocksForTest } from "./renameLock.js";

// workspace mutex は renameLock.ts に分けた

// 履歴・編集セッションの対象 id の移行は renameSessionMigration.ts に分けた

// ── Public API ──────────────────────────────────────────────────────────────

/**
 * rename の影響範囲を返す (state 変更なし)。
 *
 * - oldId 不在 → oldExists=false
 * - newId 衝突 → uniqueOk=false
 * - 他 session 編集中 → lockedByOther=true
 * - 参照側 update 件数 + file rename 件数を返す
 */
export async function previewEntityRename(
  entityType: RenameEntityType,
  oldId: string,
  newId: string,
  root: string,
  opts?: RenameOpts,
): Promise<PreviewResult> {
  // Phase J Nit N-1 (#1298 round 5 Opus N-1): preview は read-only 操作のため workspace lock を
  // 取得しない。複数 tab から同時 preview しても直列化する必要なし。preview と rename 間の
  // direct conflict は rename 側 mutex + scan 直前 re-check (TOCTOU 受容範囲) でカバー。
  // 大規模 workspace (100+ entity) で preview 数百 ms かかるケースの UX 改善。
  try {
    return await _previewEntityRenameImpl(entityType, oldId, newId, root, opts);
  } catch (e) {
    try {
      logWarn("rename", "rename.preview.error", {
        entityType, oldId, newId,
        sessionId: opts?.sessionId,
        error: e instanceof Error ? e.message : String(e),
        workspaceRoot: root,
      });
    } catch { /* ignore */ }
    throw e;
  }
}

async function _previewEntityRenameImpl(
  entityType: RenameEntityType,
  oldId: string,
  newId: string,
  root: string,
  opts?: RenameOpts,
): Promise<PreviewResult> {
  if (oldId === newId) {
    return {
      entityType, oldId, newId,
      uniqueOk: true, oldExists: true, lockedByOther: false,
      fileRenames: [], refUpdates: [], totalRefs: 0,
      ambiguousDependencies: [], concurrentEditRefs: [], warnings: [],
      positionsCollisions: [],
    };
  }

  const dataRoot = await resolveDataRoot(root);
  const existingIds = await listExistingEntityIds(entityType, root);
  const oldExists = existingIds.includes(oldId);
  const uniqueOk = !existingIds.includes(newId);
  const lockedByOther = detectLockedByOther(opts?.editSessions, opts?.sessionId);

  // 主ファイル plan
  const filePlans = await planFileRenames(entityType, oldId, newId, dataRoot, root);
  const fileRenames = filePlans.map((p) => ({
    from: toRel(p.from, dataRoot),
    to: toRel(p.to, dataRoot),
  }));

  // ref 走査
  const refScan = await scanAllRefs(entityType, oldId, newId, root);

  // Phase G M-1 (Codex round 2): cross-type ambiguous dependency 検出
  const ambiguousDependencies = await detectAmbiguousDependencies(entityType, oldId, root, dataRoot);

  // Phase G M-4 (Codex round 2): 参照側 entity の active EditSession 検出
  const concurrentEditRefs = await detectConcurrentEditRefs(refScan, entityType, oldId, opts, root);

  return {
    entityType, oldId, newId,
    uniqueOk, oldExists, lockedByOther,
    fileRenames,
    refUpdates: refScan.locations,
    totalRefs: refScan.locations.length,
    ambiguousDependencies,
    concurrentEditRefs,
    warnings: refScan.warnings,
    positionsCollisions: refScan.positionsCollisions,
  };
}

/**
 * rename を実行する。atomic に主ファイル + 参照側 update。
 *
 * 失敗時は snapshot から完全 restore (元の file 内容に byte-identical 復元)。
 *
 * uuid 不変保証: rename 後 read し直して uuid 一致を assert (不一致なら restore + throw)。
 *
 * undo は in-memory 1 件 (5 分 TTL or 次 rename で上書き)。
 */
export async function renameEntityId(
  entityType: RenameEntityType,
  oldId: string,
  newId: string,
  root: string,
  opts?: RenameOpts,
): Promise<{ operation: RenameOperation; preview: PreviewResult }> {
  // Phase I round 3+4 Should-fix SF-3: workspace mutex で直列化
  const release = await acquireWorkspaceLock(root);
  try {
    return await _renameEntityIdImpl(entityType, oldId, newId, root, opts);
  } finally {
    release();
  }
}

async function _renameEntityIdImpl(
  entityType: RenameEntityType,
  oldId: string,
  newId: string,
  root: string,
  opts?: RenameOpts,
): Promise<{ operation: RenameOperation; preview: PreviewResult }> {
  if (oldId === newId) {
    throw new Error(`oldId と newId が同一です: "${oldId}"`);
  }

  const dataRoot = await resolveDataRoot(root);

  // pre-check
  const existingIds = await listExistingEntityIds(entityType, root);
  if (!existingIds.includes(oldId)) {
    throw new Error(`${entityType} id "${oldId}" が見つかりません`);
  }
  if (existingIds.includes(newId)) {
    throw new Error(`${entityType} id "${newId}" は既に同 workspace 内で使用されています (RFC #1284: entity type 内 unique)`);
  }
  if (detectLockedByOther(opts?.editSessions, opts?.sessionId)) {
    throw new Error(`${entityType} "${oldId}" は他 session が編集中です。lock 解放を待つか、編集を引き取ってください。`);
  }

  // Phase G M-1 (Codex round 2): cross-type ambiguous dependency が存在する場合は block
  // (`View.dependencies[]` が untyped EntityId 配列のため、同名 Table+View 共存時に他 entity
  // type の依存を誤更新する silent data corruption を防ぐ)
  const ambiguousDeps = await detectAmbiguousDependencies(entityType, oldId, root, dataRoot);
  if (ambiguousDeps.length > 0) {
    const viewIds = ambiguousDeps.map((d) => d.viewId).join(", ");
    const other = ambiguousDeps[0].conflictingEntityType;
    throw new Error(
      `${entityType} "${oldId}" の rename は ambiguous: 同名の ${other} "${oldId}" が存在し、` +
      `View [${viewIds}] が dependencies[] で参照しています。先に片方を rename / 削除してください。`,
    );
  }

  // 主 entity の snapshot + uuid 取得
  const primaryData = await readEntityRaw(entityType, oldId, root);
  if (!primaryData) {
    throw new Error(`${entityType} "${oldId}" の読み込みに失敗しました`);
  }
  const expectedUuid = extractUuid(entityType, primaryData);
  if (!expectedUuid) {
    throw new Error(`${entityType} "${oldId}" に uuid がありません。I-2 migration 完了後に再実行してください。`);
  }
  // Phase I round 3+4 Nit (Opus round 4 N-1): filename-id drift detection。
  // `readEntityRaw(oldId)` で読まれた data の identity field (data.id / meta.id) と filename
  // (oldId) が一致するかを assert する。drift 状態 (filename と data.id 不一致) で rename すると
  // walker が参照側で探す key (= oldId、filename baseline) と withRewrittenId が上書きする
  // identity (= data.id、別値) が乖離し、orphan ref を残す可能性。
  const dataIdentity = extractIdentityForDriftCheck(entityType, primaryData);
  if (dataIdentity !== null && dataIdentity !== oldId) {
    throw new Error(
      `Filename-id drift: file "${oldId}.json" の ${entityType === "processFlow" ? "meta.id" : "id"} ` +
      `は "${dataIdentity}" です (filename と不一致)。rename 前に手動で整合させてください。`,
    );
  }

  // 主ファイル plan + ref 走査
  const filePlans = await planFileRenames(entityType, oldId, newId, dataRoot, root);
  if (filePlans.length === 0) {
    throw new Error(`${entityType} "${oldId}" の物理ファイルが見つかりません`);
  }
  // Phase M Codex M-2 (#1298 round 8): execute path は cache を信用せず必ず strict re-parse する。
  // size+mtime fingerprint は外部 editor / restore で稀に collision するため、correctness boundary
  // である renameEntityId 経路は always fresh validation で safety を確保する。
  const refScan = await scanAllRefs(entityType, oldId, newId, root, { enforceFresh: true });

  // Phase I round 3+4 Must-fix D: positions oldId+newId 同時存在は blocker。
  // screen-flow-positions / er-layout の座標 entry を migrate せず stale 残しで rename
  // 成功させていた旧 silent skip 経路を、execute throw に格上げする。
  if (refScan.positionsCollisions.length > 0) {
    throw new Error(
      `${entityType} "${oldId}" の rename は positions key 衝突のため block されました:\n` +
      refScan.positionsCollisions.map((m) => `  - ${m}`).join("\n") + "\n" +
      `先に当該 positions entry を手動で除去してから rename を再実行してください。`,
    );
  }

  // Phase G M-4 (Codex round 2): 参照側 entity に active Edit session があれば block
  // (rename は committed file を直接 write するため、別 session の draft 保持 → 後続 save で
  // rename 済 ref を旧 id に巻き戻して orphan 再生成するリスクを回避)
  const concurrentEditRefs = await detectConcurrentEditRefs(refScan, entityType, oldId, opts, root);
  if (concurrentEditRefs.length > 0) {
    const refs = concurrentEditRefs
      .map((r) => `${r.entityKind}/${r.entityId} (session=${r.sessionId})`)
      .join(", ");
    throw new Error(
      `${entityType} "${oldId}" の rename は参照側 entity を編集中の他 session があるため block されました: [${refs}]。` +
      `先に当該 editor の編集を確定/破棄してください。`,
    );
  }

  // snapshot 構築 (失敗時 restore 用)。
  // Phase J Must-fix A: kind と newContent placeholder を含める (commit 後に newContent を埋める)
  const fileRenameSnapshots: Array<{
    from: string;
    to: string;
    originalContent: string;
    kind: "primary" | "companion" | "delete-only";
    newContent: string | null;
  }> = [];
  for (const plan of filePlans) {
    const content = await readFileContentOrNull(plan.from);
    if (content === null) {
      throw new Error(`rename 元ファイル ${toRel(plan.from, dataRoot)} の読み込みに失敗しました`);
    }
    fileRenameSnapshots.push({
      from: toRel(plan.from, dataRoot),
      to: toRel(plan.to, dataRoot),
      originalContent: content,
      kind: plan.kind,
      newContent: null, // commit 後に埋める
    });
  }
  const refUpdateSnapshots: Array<{ filePath: string; originalContent: string; newContent: string }> = [];
  for (const [absPath, entry] of refScan.perFileUpdate) {
    refUpdateSnapshots.push({
      filePath: toRel(absPath, dataRoot),
      originalContent: entry.original,
      newContent: entry.updated,
    });
  }

  // ── 実行 (失敗時 rollback) ────────────────────────────────
  const writtenFiles: string[] = []; // rollback 対象 (新規 write した path)
  const restoreActions: Array<{ absPath: string; originalContent: string }> = [];

  // 途中でプロセスが止まっても元に戻せるよう、書き換える前の内容を記録しておく (終わったら消す。operationJournal.ts)
  const journal = await openJournal(root, planFromAbsolute(
    root,
    `rename ${entityType} ${oldId} -> ${newId}`,
    [
      ...[...refScan.perFileUpdate].map(([absPath, entry]) => ({ absPath, content: entry.original })),
      ...fileRenameSnapshots.map((snap) => ({ absPath: path.join(dataRoot, snap.from), content: snap.originalContent })),
    ],
    // 作るファイル。delete-only (旧配置の重複の削除) は from === to で、元の内容へ戻す側なので、消す対象に入れない
    filePlans.filter((plan) => plan.to !== plan.from).map((plan) => plan.to),
  ));

  try {
    // (a) 参照側 update を全 file write
    for (const [absPath, entry] of refScan.perFileUpdate) {
      restoreActions.push({ absPath, originalContent: entry.original });
      await backupBeforeOverwrite(absPath, entry.updated); // 保存前の版 (docs/spec/file-backup.md)。改名の参照元の書き換えも残す
      await writeFileContent(absPath, entry.updated);
    }

    // (b) 主ファイル新規 path に write (oldId → newId に rewrite した copy で)
    //     uuid は preserve される必要があるが、preserveOrAssignUuid は新規ファイルなら supplied を採用するので OK
    //     ProcessFlow と通常 entity の write 関数を使い分け、`id` field を newId に書き換えた data を渡す
    //
    // Phase F M-4 (Codex 独立レビュー): identity 書換え (withRewrittenId) に加えて、自己参照
    // (例: Table self-FK の constraints[].referencedTableId、self-ref PF) も rewrite する。
    // scanAllRefs は既に主ファイルの自己 ref location を locations に含めている (M-4 skip 解除済)
    // ため、ここでは write する content の整合だけ取れば良い。
    const identityRewritten = withRewrittenId(entityType, primaryData, newId);
    const { rewritten: selfRewritten } = rewriteSelfRefsInPrimary(
      entityType, identityRewritten, oldId, newId,
    );
    // 自分自身を、独自部品の「画面」の差し込み口に入れている場合も追従する
    const rewrittenPrimary = entityType === "screen"
      ? rewriteComponentScreenArgs(selfRewritten, await loadComponentParamKinds(dataRoot), oldId, newId, () => undefined)
      : selfRewritten;

    // 主ファイル new write は writeX 関数経由で行う (uuid preserve + 保存時の整理 + path containment)
    await writeEntityById(entityType, newId, rewrittenPrimary, root);
    writtenFiles.push(path.join(dataRoot, ENTITY_PRIMARY_DIR[entityType], `${newId}.json`));

    // ProcessFlow 主ファイルが legacy actions/ 配下にあった場合は writeProcessFlow が legacy 側に
    // 新規 file を作る挙動 (新 id 不在のため current path に新規) を取るため、ファイル位置確認
    // → writeProcessFlow は両 candidate を見て不在なら current path に書く実装なので OK (新規 = current 側)

    // Phase J Should-fix SF-δ (#1298 round 4 Antigravity SF-3): companion file (design.json /
    // puck-data.json 等) は plan.kind === "companion" を iterate して generic に raw copy する。
    // 旧実装は `if (entityType === "screen") { ... raw copy 3 件 ... } else if (entityType === "pageLayout") { ... }`
    // の hardcode で、planFileRenames に新 companion を追加しても execute 側の追従漏れで silent
    // データロストする hazard だった。本 phase で plan iteration に統一する。
    for (const plan of filePlans) {
      if (plan.kind !== "companion") continue;
      const oldContent = await readFileContentOrNull(plan.from);
      if (oldContent !== null) {
        const content = plan.from.endsWith(".design.json")
          ? oldContent
            .replaceAll(`${oldId}.components.html`, `${newId}.components.html`)
            .replace(new RegExp(`${escapeRegExp(oldId)}\\.(\\d+)\\.components\\.html`, "g"), `${newId}.$1.components.html`)
          : oldContent;
        await writeFileContent(plan.to, content);
        writtenFiles.push(plan.to);
      }
    }

    // (c) uuid 不変 assert: 新 path から再 read して uuid を確認
    const reread = await readEntityRaw(entityType, newId, root);
    const newUuid = extractUuid(entityType, reread);
    if (newUuid !== expectedUuid) {
      throw new Error(
        `uuid immutability violation: rename 後の uuid (${newUuid}) が元の uuid (${expectedUuid}) と不一致。`,
      );
    }

    // (d) 旧ファイル削除 — ここまで成功なら旧ファイルは不要
    //
    // Phase F M-6 (Codex 独立レビュー): 旧 `tryUnlink` は全 error を握り潰し、permission/I/O 失敗で
    // 同一 uuid file が複数残る (= acceptance #5 atomic 違反) 状態でも rename 成功扱いだった。
    // 本 phase の delete 失敗は throw して上位 catch で rollback (新 file 削除 + 旧 file content 復元
    // + ref 側 rollback) を行う。
    for (const plan of filePlans) {
      await strictUnlink(plan.from);
    }
    // Phase I round 3+4 Must-fix F: Puck payload の親 directory が空ならまとめて掃除 (best effort)。
    // Phase J SF-δ: companion file の旧 unlink は上の loop で実施済 (kind ≠ "primary" 含めて全 from を削除)。
    if (entityType === "screen") {
      try {
        await fs.rmdir(path.join(dataRoot, "screens", oldId));
      } catch { /* directory が空でない、もしくは存在しない: ignore */ }
    }
  } catch (err) {
    // rollback: 新規 write した file を消す + 参照側を元に戻す
    // Phase F M-6: 加えて、commit phase の旧ファイル削除が部分的に成功している可能性があるため、
    // fileRenameSnapshots の from (旧 path) も snapshot content で書き戻す (byte-identical 復元)。
    let rollbackComplete = true; // 戻せないものがあれば、復旧用の記録を残す (次の復旧で、もう一度戻す)
    for (const abs of writtenFiles) {
      // 巻き戻し: この改名が書いたばかりのファイル。版を残せなくても消す (巻き戻しを止めない)
      try { await unlinkLocked(abs, { backup: "best-effort" }); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") rollbackComplete = false; }
    }
    for (const r of restoreActions) {
      try { await writeFileContent(r.absPath, r.originalContent); } catch { rollbackComplete = false; }
    }
    // 旧ファイル復元 (commit phase の strictUnlink で一部削除されたケースをカバー)
    for (const snap of fileRenameSnapshots) {
      try {
        await writeFileContent(path.join(dataRoot, snap.from), snap.originalContent);
      } catch { rollbackComplete = false; }
    }
    if (rollbackComplete) await journal().catch(() => undefined); // 元に戻し終えたので、記録は不要
    // Phase J SF-γ: rollback audit log
    try {
      logError("rename", "rename.execute.rollback", {
        entityType, oldId, newId,
        sessionId: opts?.sessionId,
        error: err instanceof Error ? err.message : String(err),
        workspaceRoot: root,
      });
    } catch { /* ignore */ }
    throw err;
  }
  // 成功: 復旧用の記録を消す (消せなくても、成功した改名は巻き戻さない。記録は、持ち主のプロセスが終われば次の起動で扱う)
  await journal().catch(() => undefined);

  // Phase J Must-fix A (#1298 round 5 Codex M-1): commit 直後の new path bytes を read-back
  // して snapshot に格納する。undo で post-update edit (rename 後の新 id 編集) を byte 比較で
  // 検出するための期待値 baseline。
  //
  // 注意: writeEntityById は保存時に過去の validator マーカーを取り除く等、渡した内容と異なる bytes を書く場合があるため、
  // 「snapshot 構築時の oldContent」ではなく **commit 後の new path から実読** した bytes を
  // expected として保持する。これにより以降の post-update detection は file system 上の真実と
  // 一致した baseline で比較できる。
  for (const snap of fileRenameSnapshots) {
    if (snap.kind === "delete-only") {
      // delete-only: 期待値なし (newContent null のまま)、undo 検査 skip
      continue;
    }
    const toAbs = path.join(dataRoot, snap.to);
    snap.newContent = await readFileContentOrNull(toAbs);
  }

  // Phase I round 3+4 Should-fix SF-4 / SF-5 / SF-6: rename 主処理成功後の post-commit
  // migration。失敗しても rename 自体は成功扱いとし、operation snapshot に書込状況を
  // 記録して undo で reversible に扱う。
  //
  // Phase J Should-fix SF-ε (#1298 round 5 Codex S-1): 編集履歴の dir も新 id へ移す
  // (旧エディタ廃止後、画面の編集セッション種別は screen-item のみ)。
  const kebabResourceType = entityTypeToResourceType(entityType);
  const historyResourceTypes = [kebabResourceType];
  const migrationWarnings: string[] = [];
  const historyMigrations: Array<{ resourceType: string; oldId: string; newId: string }> = [];
  for (const rt of historyResourceTypes) {
    try {
      const result = await migrateHistoryDirectory(root, rt, oldId, newId);
      if (result.migrated) {
        historyMigrations.push({ resourceType: rt, oldId, newId });
      }
      if (result.warning) {
        migrationWarnings.push(result.warning);
      }
    } catch (e) {
      // Phase J SF-ε / N-4: 失敗を silent skip しない。warning channel に乗せる。
      migrationWarnings.push(
        `history migration 失敗 (${rt}/${oldId} → ${newId}): ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  // Phase J Must-fix C (#1298 round 5 Codex M-3): live store + persisted file の resourceId
  // 移行を bridge API 経由で行う (旧 raw fs 操作を廃止)。
  const sessionResourceTypes = [kebabResourceType as string] as const;
  let editSessionMigrations: Array<{ editSessionId: string; oldResourceId: string; newResourceId: string; resourceType: string }> = [];
  for (const rt of sessionResourceTypes) {
    try {
      const result = await migrateEditSessionsByBridge(opts, rt, oldId, newId, root);
      migrationWarnings.push(...result.warnings);
      for (const e of result.migrated) {
        editSessionMigrations.push({ ...e, resourceType: rt });
      }
    } catch (e) {
      migrationWarnings.push(
        `edit-session migration 失敗 (${rt}/${oldId} → ${newId}): ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }

  // PreviewResult 再構築 (実行後の正常 case を返す)
  // Phase J SF-ε: migration warnings (history skip / fail 等) も refScan.warnings に合流
  const preview: PreviewResult = {
    entityType, oldId, newId,
    uniqueOk: true, oldExists: true, lockedByOther: false,
    fileRenames: fileRenameSnapshots.map((s) => ({ from: s.from, to: s.to })),
    refUpdates: refScan.locations,
    totalRefs: refScan.locations.length,
    // Phase G M-1/M-4: execute まで来た = ambiguous も concurrent もなかった
    ambiguousDependencies: [],
    concurrentEditRefs: [],
    // Phase H N-2 + Phase J SF-ε: scan warnings + migration warnings を UI に伝達
    warnings: [...refScan.warnings, ...migrationWarnings],
    // Phase I round 3+4 Must-fix D: 実行成功時は positions 衝突なし (throw されているはず)
    positionsCollisions: [],
  };

  // ── snapshot に design.json も含めて undo を完備 ──
  // filePlans は design.json 含むため fileRenameSnapshots と整合
  const ts = Date.now();
  const operation: RenameOperation = {
    operationId: crypto.randomUUID(),
    entityType, oldId, newId,
    uuid: expectedUuid,
    ts,
    // Server-side expiration/audit 用の絶対 timestamp。UI は undoTtlMs duration を使う。
    ttlExpiresAt: ts + UNDO_TTL_MS,
    undoTtlMs: UNDO_TTL_MS,
    fileRenames: fileRenameSnapshots,
    refUpdates: refUpdateSnapshots,
    // Phase J SF-ε: 配列形 (複数 resourceType 対応)。空なら field 自体を出さない
    ...(historyMigrations.length > 0 ? { historyMigrations } : {}),
    ...(editSessionMigrations.length > 0 ? { editSessionMigrations } : {}),
  };
  pushUndo(root, operation);

  // 業務フロー (business-flows/) の工程が持つ画面 / 処理フローの参照、帳票 (reports/) の出力契機・項目の出どころも追従させる
  // (docs/spec/business-flow.md §7 / docs/spec/report.md §7)。1 件の失敗で改名全体を失敗にせず、警告として返す
  // 書き換える前と後の中身を控え、取り消しで前の中身をそのまま書き戻す (#1804。更新日時・欄の並びを元に戻すため)
  const docDirs = await docRefDirs(root, entityType);
  const docBefore = await snapshotJsonFiles(docDirs);
  if (entityType === "screen" || entityType === "processFlow") {
    migrationWarnings.push(...(await renameBusinessFlowRefsInProject(entityType, oldId, newId, root)).warnings);
  }
  if (entityType === "screen" || entityType === "processFlow" || entityType === "table") {
    migrationWarnings.push(...(await renameReportRefsInProject(entityType, oldId, newId, root)).warnings);
  }
  if (docDirs.length) {
    const docAfter = await snapshotJsonFiles(docDirs);
    const snaps: NonNullable<RenameOperation["docRefSnapshots"]> = [];
    for (const [abs, before] of docBefore) {
      const after = docAfter.get(abs);
      if (after !== undefined && after !== before) snaps.push({ filePath: toRel(abs, dataRoot), originalContent: before, newContent: after });
    }
    operation.docRefSnapshots = snaps;
  }
  preview.warnings = [...refScan.warnings, ...migrationWarnings];

  // Phase J SF-γ (#1298 round 5 Opus SF-3): rename audit log (structured)。
  // incident 追跡 / compliance のため commit 成功時に必ず emit。
  try {
    logInfo("rename", "rename.execute.success", {
      operationId: operation.operationId,
      entityType, oldId, newId,
      sessionId: opts?.sessionId,
      refCount: refScan.locations.length,
      fileRenameCount: filePlans.length,
      historyMigrationCount: historyMigrations.length,
      editSessionMigrationCount: editSessionMigrations.length,
      warnings: migrationWarnings.length,
      workspaceRoot: root,
    });
  } catch { /* logger 失敗で rename を block しない */ }

  return { operation, preview };
}

/**
 * 直近の rename 1 件を完全 revert する (5 分 TTL 内 / operationId 一致時のみ)。
 *
 * - newId 側の主ファイル削除 → oldId 側の原 content を rewrite
 * - 参照側 entity を rename 前の content (snapshot) で上書き
 *
 * 戻り値: 復元した file 数 (主 + design + ref 側 合計)。
 */
export async function undoEntityRename(
  operationId: string, root: string, opts?: RenameOpts,
): Promise<{ restoredFiles: number; warnings: string[] }> {
  // Phase I round 3+4 Should-fix SF-3: workspace mutex で直列化
  const release = await acquireWorkspaceLock(root);
  try {
    return await _undoEntityRenameImpl(operationId, root, opts);
  } finally {
    release();
  }
}

async function _undoEntityRenameImpl(
  operationId: string, root: string, opts?: RenameOpts,
): Promise<{ restoredFiles: number; warnings: string[] }> {
  const op = popUndo(root, operationId);
  if (!op) {
    try {
      logWarn("rename", "rename.undo.notfound", { operationId, workspaceRoot: root });
    } catch { /* ignore */ }
    throw new Error(`Undo 対象が見つかりません (operationId=${operationId})。TTL 5 分を超えた / 他 rename で上書きされた可能性。`);
  }

  const dataRoot = await resolveDataRoot(root);
  let restored = 0;

  // Phase G M-3 (Codex round 2): undo 経路の atomic 化。
  //
  // 旧実装は (a) ref restore → (b) old path 書戻し → (c) new path tryUnlink の順で
  // 全 error を握り潰していたため、permission/I/O 失敗で同一 uuid file が old/new に
  // 並存 + operation 既消費 で再 undo 不可な状態になっていた。Phase F M-6 が rename 側で
  // 塞いだ atomic 違反と同型の問題が undo 側に残存していた。
  //
  // 対策: undo の new-path delete も strictUnlink 化、失敗時は本関数全体で
  //   - これまでに upload した restore (old path 書戻し + ref 書戻し) を再度 newContent で
  //     書き戻して「rename 完了状態」に戻し、
  //   - operation を再度 pushUndo して操作消費を取り消し (再 undo 可能に保つ)、
  //   - error を throw する。
  // これにより undo は「成功なら完全 revert、失敗なら byte-identical な rename 完了状態」の
  // 2 状態しか取りえない (atomic)。
  //
  // Phase I round 3+4 Must-fix C (3 AI 全員指摘): 旧実装は (1) rename 後に行われた正当な編集を
  // 無条件に破棄、(2) rollback も `op` の rename-time bytes (`r.newContent`) で復元するため
  // 直前まで存在していた事後編集を失う、という 2 つの atomic 違反があった。
  //
  // 対策:
  //   (a) undo 開始前に全対象 file の現在 content を read し、`op` snapshot の rename 直後 bytes
  //       (refUpdates の newContent / fileRenames の new path 期待値) と比較する。
  //   (b) 差分があれば「rename 後に編集されたファイルがあります — 手動 merge してください」と
  //       throw して undo を block (op を再 push して再 undo 可能に保つ)。
  //   (c) rollback には rename-time bytes ではなく **undo 開始時に snapshot した現在 bytes** を
  //       使う。これにより undo 失敗時にも事後編集を失わない。

  // (i) undo 開始時の現在 content snapshot (rollback 用、user の事後編集も保持される)
  const currentRefContents: Array<{ absPath: string; content: string | null }> = [];
  for (const r of op.refUpdates) {
    const absPath = path.join(dataRoot, r.filePath);
    currentRefContents.push({ absPath, content: await readFileContentOrNull(absPath) });
  }
  const currentNewPathContents: Array<{ absPath: string; content: string | null }> = [];
  const currentOldPathContents: Array<{ absPath: string; content: string | null }> = [];
  for (const f of op.fileRenames) {
    const toAbs = path.join(dataRoot, f.to);
    currentNewPathContents.push({ absPath: toAbs, content: await readFileContentOrNull(toAbs) });
    const fromAbs = path.join(dataRoot, f.from);
    currentOldPathContents.push({ absPath: fromAbs, content: await readFileContentOrNull(fromAbs) });
  }

  // (ii) 事後編集検出: rename-time bytes と current bytes を比較
  //
  // Phase J Nit N-3 (#1298 round 5 Opus N-3): byte-exact 比較で trailing newline / format on
  // save / BOM 等の cosmetic 変更を false positive で block しないよう、JSON parse 後の
  // deep-equal で fuzzy match を行う。両方とも JSON parse 可なら structural equality、
  // 片方でも parse 不可なら byte 比較に fallback。
  const editedFiles: string[] = [];
  // 業務フロー・帳票の参照の付け替えで書いたファイル (#1804): 改名のあとに編集されていれば止める
  const currentDocContents: Array<{ absPath: string; content: string | null }> = [];
  for (const d of op.docRefSnapshots ?? []) {
    const absPath = path.join(dataRoot, d.filePath);
    const content = await readFileContentOrNull(absPath);
    currentDocContents.push({ absPath, content });
    if (content === null || !isContentEquivalent(content, d.newContent)) editedFiles.push(d.filePath);
  }
  for (let i = 0; i < op.refUpdates.length; i++) {
    const expected = op.refUpdates[i].newContent;
    const actual = currentRefContents[i].content;
    if (actual === null) {
      editedFiles.push(op.refUpdates[i].filePath);
      continue;
    }
    if (!isContentEquivalent(actual, expected)) {
      editedFiles.push(op.refUpdates[i].filePath);
    }
  }
  // Phase J Must-fix A (#1298 round 5 Codex M-1): primary / companion の new path bytes も
  // byte (or JSON-equivalent) 比較。旧実装は「存在検査のみ」だったため、
  // 「rename → 新 ID 側 entity / design.json / puck-data.json を編集 → undo」シナリオで
  // 正当な新 ID 編集を silent 破棄していた (data corruption)。
  for (let i = 0; i < op.fileRenames.length; i++) {
    const fr = op.fileRenames[i];
    if (fr.kind === "delete-only") {
      // rename 時に削除した legacy path が再作成されていれば、restore で上書きしない。
      if (currentOldPathContents[i].content !== null) {
        editedFiles.push(`${fr.from} (旧 ID が再作成されています)`);
      }
      continue;
    }
    const actual = currentNewPathContents[i].content;
    if (actual === null) {
      editedFiles.push(`${fr.to} (存在しません)`);
      continue;
    }
    const expected = fr.newContent;
    if (expected === null) {
      // 旧 operation snapshot (Phase I 以前) は newContent を持たないため互換のため skip
      continue;
    }
    if (!isContentEquivalent(actual, expected)) {
      editedFiles.push(fr.to);
    }
    // rename 完了時は old path が存在しない。後から同 id が再利用されていれば
    // undo restore で新規 entity を破壊するため、存在だけで block する。
    if (fr.from !== fr.to && currentOldPathContents[i].content !== null) {
      editedFiles.push(`${fr.from} (旧 ID が再作成されています)`);
    }
  }
  if (editedFiles.length > 0) {
    // op を再 push して再試行可能に保ち、user 確認後の undo を許す
    pushUndo(root, op);
    try {
      logWarn("rename", "rename.undo.blocked", {
        operationId,
        entityType: op.entityType,
        oldId: op.oldId,
        newId: op.newId,
        editedFiles,
        workspaceRoot: root,
      });
    } catch { /* logger failure must not change block semantics */ }
    throw new Error(
      `Undo を block しました: rename 後に編集された (または削除された) file があります。\n` +
      editedFiles.map((f) => `  - ${f}`).join("\n") + "\n" +
      `先に当該 file の編集内容を確認し、必要なら手動で merge してから再度 undo してください。`,
    );
  }

  const restoredAbsRefPaths: string[] = []; // 既に書戻した ref 側 abs path
  const restoredOldFromPaths: string[] = []; // 既に restore した old from path

  try {
    // (a) ref 側 file を snapshot の original で完全上書き
    for (const r of op.refUpdates) {
      const absPath = path.join(dataRoot, r.filePath);
      await writeFileContent(absPath, r.originalContent);
      restoredAbsRefPaths.push(absPath);
      restored++;
    }

    // (b) 主ファイル + design ファイルを oldId 側に restore
    for (const f of op.fileRenames) {
      const fromAbs = path.join(dataRoot, f.from); // 元の path (oldId 側)
      const toAbs   = path.join(dataRoot, f.to);   // rename 後の path (newId 側)
      await writeFileContent(fromAbs, f.originalContent);
      restoredOldFromPaths.push(fromAbs);
      // Phase I round 3+4 Nit N-2: delete-only plan (from === to、legacy ProcessFlow 等) は
      // 「rename ではなく削除のみ」だったため、undo では from 復元のみで、to の strictUnlink
      // を skip する (= 二重 unlink で復元したばかりの file を消さない)。
      if (fromAbs !== toAbs) {
        // newId 側 file を strict 削除 (Phase G M-3): 失敗時は catch で rollback
        await strictUnlink(toAbs);
      }
      restored++;
    }
  } catch (err) {
    // undo rollback: rename 完了状態 (= undo 開始時の現在 bytes) に復元。
    //
    // Phase I round 3+4 Must-fix C: 旧実装は rename-time `r.newContent` で復元していたため
    // 「rename → user edit → undo (失敗)」シナリオで user edit が消失していた。
    // 本 phase で rollback も undo 開始時 snapshot (currentRefContents / currentNewPathContents)
    // を使うように修正。事後編集 detection を通過した時点で current = newContent のはずなので
    // 機能的には同じ bytes だが、検出を回避できる corner case (file 削除等) でも正しい。
    //
    // (1) 書戻した ref 側 を undo 開始時 bytes で再上書き
    for (let i = 0; i < op.refUpdates.length; i++) {
      const cur = currentRefContents[i];
      if (!restoredAbsRefPaths.includes(cur.absPath)) continue;
      if (cur.content === null) continue; // 元々不在ならそのまま (skip)
      try { await writeFileContent(cur.absPath, cur.content); } catch { /* best effort */ }
    }
    // (2) restore した old path を削除 (= 元の rename 完了時は不在)
    for (const absPath of restoredOldFromPaths) {
      try { await unlinkLocked(absPath, { backup: "best-effort" }); } catch { /* best effort */ }
    }
    // (3) new path content を undo 開始時 bytes で復元 (delete 前)
    for (const npc of currentNewPathContents) {
      if (npc.content === null) continue;
      try { await writeFileContent(npc.absPath, npc.content); } catch { /* best effort */ }
    }
    // (4) operation を再 push して再 undo を可能にする (popUndo の取り消し)
    pushUndo(root, op);
    throw err;
  }

  // Phase I round 3+4 Should-fix SF-4 / SF-5 / SF-6: post-undo migration revert
  // (rename 時の history dir 移行 / edit-sessions resourceId 書換えを逆方向に戻す)。
  // best effort: 失敗しても restored file 数には影響させない (undo 本体は成功)。
  //
  // Phase J SF-ε: historyMigrations (配列形) + 旧 historyMigration (single 形 backward compat)
  // 両方を revert。
  const migrationRevertWarnings: string[] = [];
  const historyToRevert: Array<{ resourceType: string; oldId: string; newId: string }> = [];
  if (op.historyMigration) historyToRevert.push(op.historyMigration);
  if (op.historyMigrations) historyToRevert.push(...op.historyMigrations);
  for (const hm of historyToRevert) {
    try {
      const result = await migrateHistoryDirectory(root, hm.resourceType, hm.newId, hm.oldId);
      if (result.warning) {
        migrationRevertWarnings.push(`undo: ${result.warning}`);
      }
    } catch (e) {
      migrationRevertWarnings.push(
        `undo: history revert 失敗 (${hm.resourceType}/${hm.newId} → ${hm.oldId}): ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  if (op.editSessionMigrations && op.editSessionMigrations.length > 0) {
    try {
      migrationRevertWarnings.push(...await revertEditSessionsMigration(root, opts, op.editSessionMigrations));
    } catch (e) {
      migrationRevertWarnings.push(
        `undo: edit-session revert 失敗: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }
  for (const warning of migrationRevertWarnings) {
    try {
      logWarn("rename", "rename.undo.migration.error", {
        operationId,
        entityType: op.entityType,
        oldId: op.oldId,
        newId: op.newId,
        warning,
        workspaceRoot: root,
      });
    } catch { /* logger failure must not alter undo semantics */ }
  }

  // 業務フローの工程・帳票の参照も元に戻す。書き換える前の中身を控えてあれば、そのまま書き戻す (#1804)
  const refRevertWarnings: string[] = [];
  if (op.docRefSnapshots) {
    for (const d of op.docRefSnapshots) {
      const absPath = path.join(dataRoot, d.filePath);
      try { await backupBeforeOverwrite(absPath, d.originalContent); await writeFileContent(absPath, d.originalContent); }
      catch (e) { refRevertWarnings.push(`${d.filePath} を元に戻せませんでした: ${e instanceof Error ? e.message : String(e)}`); }
    }
  } else if (op.entityType === "screen" || op.entityType === "processFlow") {
    refRevertWarnings.push(...(await renameBusinessFlowRefsInProject(op.entityType, op.newId, op.oldId, root)).warnings);
  }
  if (!op.docRefSnapshots && (op.entityType === "screen" || op.entityType === "processFlow" || op.entityType === "table")) {
    refRevertWarnings.push(...(await renameReportRefsInProject(op.entityType, op.newId, op.oldId, root)).warnings);
  }
  for (const w of refRevertWarnings) logWarn("rename", "rename.undo.refs", { operationId, warning: w, workspaceRoot: root });

  // Phase J SF-γ: undo audit log
  try {
    logInfo("rename", "rename.undo.success", {
      operationId,
      entityType: op.entityType, oldId: op.oldId, newId: op.newId,
      restoredFiles: restored,
      historyRevertCount: historyToRevert.length,
      editSessionRevertCount: op.editSessionMigrations?.length ?? 0,
      warnings: migrationRevertWarnings.length,
      workspaceRoot: root,
    });
  } catch { /* ignore */ }

  return { restoredFiles: restored, warnings: refRevertWarnings };
}

// ── internal: 業務フロー・帳票の参照の控え (#1804) ─────────────────────────

/** 改名で参照を付け替えうる、業務フロー・帳票のフォルダ */
async function docRefDirs(root: string, entityType: RenameEntityType): Promise<string[]> {
  const dataRoot = await resolveDataRoot(root);
  const dirs: string[] = [];
  if (entityType === "screen" || entityType === "processFlow") dirs.push(businessFlowsDir(dataRoot));
  if (entityType === "screen" || entityType === "processFlow" || entityType === "table") dirs.push(reportsDir(dataRoot));
  return dirs;
}

/** フォルダの中の .json の中身 (絶対の道 → 文字列) */
async function snapshotJsonFiles(dirs: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  for (const dir of dirs) {
    let names: string[] = [];
    try { names = await fs.readdir(dir); } catch { continue; }
    for (const n of names) {
      if (!n.endsWith(".json")) continue;
      const abs = path.join(dir, n);
      const text = await readFileContentOrNull(abs);
      if (text !== null) out.set(abs, text);
    }
  }
  return out;
}

// ── internal: entity 種別ごとの write ───────────────────────────────────────

/**
 * Phase I round 3+4 Nit (Opus round 3 N-2): writeEntityById は内部で各 writer
 * (writeScreenEntity / writeTable / writeProcessFlow 等) を call し、その先で
 * 保存時に過去の validator マーカー (authoring.markers の kind='validator') を取り除く処理が呼ばれる場合がある。
 *
 * 副作用: そのようなマーカーを持つ entity を write すると、書き出す file content は walker の純粋
 * output からマーカー分だけ減る (違反を新たに記録することはしない。違反は読み込み時に検査して示す)。
 *
 * これは draft-state policy (`docs/spec/draft-state-policy.md`) に沿った挙動 (schema
 * invalid 状態でも保存でき、機械の警告は原本に残さない) だが、test の byte-identity assertion を
 * 組む場合は当該副作用を考慮する必要がある。undo 時は raw snapshot (rename 前 content) を
 * そのまま書き戻すため byte-identical だが、「rename → 新 file → undo (= 旧 file 復元)」の
 * 往復で旧 file は元のまま、新 file は (あれば) マーカーが取り除かれた content となる点に留意。
 *
 * rename module 自身は ref 書換えのみで schema validity を変えない前提のため、ここでは
 * bypass option を導入しない (writer 側の保存時の整理に任せる)。
 */
async function writeEntityById(
  entityType: RenameEntityType, id: string, data: unknown, root: string,
): Promise<void> {
  switch (entityType) {
    case "screen":         return writeScreenEntity(id, data, root);
    case "table":          return writeTable(id, data, root);
    case "processFlow":    return writeProcessFlow(id, data, root);
    case "sequence":       return writeSequence(id, data, root);
    case "view":           return writeView(id, data, root);
    case "viewDefinition": return writeViewDefinition(id, data, root);
    case "pageLayout":     return writePageLayout(id, data, root);
  }
}

// Note: design.json (screen / pageLayout) と harmony.json / screen-flow-positions.json
// の rewrite は all (writeFileContent) の raw fs path 経由で行う。projectStorage の
// dedicated writer (writePageLayoutDesign / writeProject / writeScreenFlowPositions) は
// schema annotation や mtime mark 等の副作用を伴うため、byte-identical 保持 + rollback
// 完全性のために本 module 内では raw write/restore のみ用いる。
