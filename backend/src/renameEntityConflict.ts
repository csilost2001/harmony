/**
 * rename の衝突の検出 (View 依存の曖昧さ・他の編集中の利用者との衝突)。
 * renameEntity.ts から #1611 で分けた (動きは変えていない。公開の export は renameEntity.ts から出し直す)。
 */
import { listExistingEntityIds, readView, renameBusinessFlowRefsInProject, renameReportRefsInProject } from "./projectStorage.js";
import type { AmbiguousDependencyRef, EditSessionLike, RenameEntityType, RenameOpts } from "./renameTypes.js";
import * as path from "node:path";
import { toRel } from "./renameEntityHelpers.js";
import type { RefScanResult } from "./renameEntityScan.js";

// ── Phase G M-1 (Codex round 2): cross-type ambiguous dependency 検出 ─────────

/**
 * `View.dependencies[]` (items=EntityId、Table or View どちらでも可) で oldId を参照している
 * View について、rename 対象 entityType (table | view) **とは別の** entityType に同名 entity
 * が存在するかを検査する。
 *
 * RFC #1284 は EntityId を entity type 内 unique と定義しているため、Table `sales` と
 * View `sales` の同名共存は valid。しかし `View.dependencies[]` は untyped EntityId 配列で
 * どちらの type を指しているか schema 上判別できないため、Table rename が View 依存を誤更新
 * する可能性がある (silent data corruption)。
 *
 * 本関数は ambiguous な参照を持つ View の一覧を返し、preview / execute で block する材料とする。
 */
export async function detectAmbiguousDependencies(
  entityType: RenameEntityType,
  oldId: string,
  root: string,
  dataRoot: string,
): Promise<AmbiguousDependencyRef[]> {
  // 対象は Table または View rename のみ (他 entity type は dependencies[] の対象でない)
  if (entityType !== "table" && entityType !== "view") return [];

  // 「別 entity type」に同名 entity が存在するか
  const otherType: RenameEntityType = entityType === "table" ? "view" : "table";
  const otherIds = await listExistingEntityIds(otherType, root);
  if (!otherIds.includes(oldId)) return []; // 同名 entity が他 type に無ければ ambiguous でない

  // 全 View を走査し、dependencies[] に oldId を含むものを探す
  //
  // Phase N SF-R9-1 (#1298 round 9): scanAllRefs と同根の draft-tolerance fix。
  // 旧実装 `listAllViews()` + `typeof v.id === "string"` filter は data.id baseline で
  // draft View (id 欠落) を silent skip するため、M-R9-1 修正後も ambiguous 検知から
  // 漏れる second-order risk が残っていた。filename baseline (`listExistingEntityIds("view")`)
  // + `readView(filenameId)` に揃え、draft View の dependencies[] も ambiguous 判定対象にする。
  const viewIds = await listExistingEntityIds("view", root);
  const results: AmbiguousDependencyRef[] = [];
  for (const vid of viewIds) {
    if (!vid) continue;
    const v = (await readView(vid, root)) as Record<string, unknown> | null;
    if (!v) continue;
    const deps = v.dependencies;
    if (!Array.isArray(deps)) continue;
    if (!deps.some((d) => typeof d === "string" && d === oldId)) continue;
    const absPath = path.join(dataRoot, "views", `${vid}.json`);
    results.push({
      viewId: vid,
      conflictingEntityType: otherType,
      filePath: toRel(absPath, dataRoot),
    });
  }
  return results;
}

// ── lock check ───────────────────────────────────────────────────────────────

export function detectLockedByOther(
  editSessions: ReadonlyArray<EditSessionLike> | undefined,
  selfSessionId: string | undefined,
): boolean {
  if (!editSessions || editSessions.length === 0) return false;
  for (const es of editSessions) {
    if (es.state !== "Active") continue;
    for (const [, participant] of es.participants) {
      if (participant.role !== "Edit") continue;
      if (selfSessionId && participant.sessionId === selfSessionId) continue;
      return true;
    }
  }
  return false;
}

/** entityType → editSessionStore で使う resourceType への mapping */
export function entityTypeToResourceType(entityType: RenameEntityType): string {
  switch (entityType) {
    // 画面は画面項目 + レイアウトの編集セッション (screen-item) が `screens/<id>.json` を書く
    case "screen":         return "screen-item";
    case "table":          return "table";
    case "processFlow":    return "process-flow";
    case "sequence":       return "sequence";
    case "view":           return "view";
    case "viewDefinition": return "view-definition";
    case "pageLayout":     return "page-layout";
  }
}

/**
 * Phase G M-4 (Codex round 2): 参照側 entity を編集中の active EditSession を検出する。
 *
 * refScan.perFileUpdate に列挙された各 file (entityKind, entityId) に対し、callback
 * (fetchEditSessionsForRef) を呼び、Edit role の session が 1 件でもあれば
 * concurrentEditRefs に積む。
 *
 * - 主 entity 自身 (rename 対象 entityType + oldId) は呼出元 lock check で別途検査済 → skip
 * - selfSessionId (rename 実行 session) は除外 (自セッションが Edit role でも問題なし)
 * - entityKind は本 module の internal 名 (例: "processFlow", "viewDefinition") をそのまま渡し、
 *   callback 側で kebab に変換する責務を持つ
 * - 副次 file (project / screenFlowPositions / erLayout) は EditSession 対象外なので skip
 */
export async function detectConcurrentEditRefs(
  refScan: RefScanResult,
  entityType: RenameEntityType,
  oldId: string,
  opts: RenameOpts | undefined,
  root: string,
): Promise<Array<{ entityKind: string; entityId: string; sessionId: string }>> {
  const fetcher = opts?.fetchEditSessionsForRef;
  if (!fetcher) return [];
  const selfSessionId = opts?.sessionId;
  const result: Array<{ entityKind: string; entityId: string; sessionId: string }> = [];

  // perFileUpdate の (entityKind, entityId) を一意化 (同一 file が複数 location を持つため)
  //
  // Phase I round 3+4 Must-fix B (3 AI 全員指摘): 旧実装は project / screenFlowPositions /
  // erLayout を「EditSession 非対象」として skip していたが、FlowEditor (project +
  // screenFlowPositions を 1 つの flow/singleton session で扱う) と ErDiagram
  // (er-layout/singleton session) が実際に singleton EditSession を持っており、
  // rename で書き換える file 群と 1:1 で紐付く。skip すると Flow/ER editor active 中の
  // Screen/Table rename が block されず、後続 save で巻き戻る orphan を生む。
  //
  // 本 phase で fetcher 側 (wsHandlers/refactor.ts: makeFetchEditSessionsForRef) が
  // (project / screenFlowPositions / erLayout) → flow/singleton or er-layout/singleton に
  // 変換するため、ここでは skip を解除して candidates に積む。
  const seenKeys = new Set<string>();
  const candidates: Array<{ entityKind: string; entityId: string }> = [];
  for (const loc of refScan.locations) {
    // 主 entity 自身は呼出元 lock check で別途検査済 → skip
    if (loc.entityKind === entityType && loc.entityId === oldId) continue;
    const key = `${loc.entityKind}:${loc.entityId}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    candidates.push({ entityKind: loc.entityKind, entityId: loc.entityId });
  }

  // 改名で参照が書き換わる業務フロー・帳票 (編集セッションを持つ) も対象にする
  if (entityType === "screen" || entityType === "processFlow") {
    for (const id of (await renameBusinessFlowRefsInProject(entityType, oldId, "", root, true)).changed) candidates.push({ entityKind: "businessFlow", entityId: id });
  }
  if (entityType === "screen" || entityType === "processFlow" || entityType === "table") {
    for (const id of (await renameReportRefsInProject(entityType, oldId, "", root, true)).changed) candidates.push({ entityKind: "report", entityId: id });
  }

  for (const c of candidates) {
    const sessions = fetcher(c.entityKind, c.entityId);
    for (const es of sessions) {
      if (es.state !== "Active") continue;
      for (const [, participant] of es.participants) {
        if (participant.role !== "Edit") continue;
        if (selfSessionId && participant.sessionId === selfSessionId) continue;
        result.push({
          entityKind: c.entityKind,
          entityId: c.entityId,
          sessionId: participant.sessionId,
        });
        break; // 同 (kind, id) で 1 件だけ報告
      }
    }
  }
  return result;
}
