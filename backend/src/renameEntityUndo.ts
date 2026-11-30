/**
 * rename の取り消し記録 (in-memory undo store。workspace root ごとに最大 5 件 LRU・5 分 TTL)。
 * renameEntity.ts から #1611 で分けた (動きは変えていない。公開の export は renameEntity.ts から出し直す)。
 */
import type { RenameEntityType, RenameOperation } from "./renameTypes.js";

// ── In-memory undo store (workspace root → 最大 N 件 LRU、5 分 TTL) ───────────

export const UNDO_TTL_MS = 5 * 60 * 1000;
/**
 * Phase I round 3+4 Should-fix SF-7 (Opus round 4): 旧実装は workspace root に対し 1 件のみ
 * 保持していたため、multi-tab で連続 rename すると先の operation の undo capability が
 * silent に上書きされていた (Tab A の "元に戻す" click で「operationId が見つかりません」
 * error 発生)。本 phase で per-workspace に最大 N 件 (LRU) を保持する Map に変更。
 *
 * 5 分 TTL は各 operation ごとに維持。LRU は Map の insertion-order 性質を利用 (新規 push
 * 時に既に存在する場合は delete + set で末尾に移動、size 超過時は先頭を削除)。
 */
const UNDO_MAX_PER_WORKSPACE = 5;
/** key = workspace root path, value = Map<operationId, RenameOperation> (LRU、insertion order) */
export const _undoStore = new Map<string, Map<string, RenameOperation>>();

export interface RecentUndoOperation {
  operationId: string;
  entityType: RenameEntityType;
  oldId: string;
  newId: string;
  remainingTtlMs: number;
}

export function pushUndo(root: string, op: RenameOperation): void {
  let perWorkspace = _undoStore.get(root);
  if (!perWorkspace) {
    perWorkspace = new Map<string, RenameOperation>();
    _undoStore.set(root, perWorkspace);
  }
  // 既存 operation を新しい op で上書き (新規 push 時に同 id の場合)
  if (perWorkspace.has(op.operationId)) perWorkspace.delete(op.operationId);
  perWorkspace.set(op.operationId, op);
  // LRU 上限超過時は先頭 (最古) を削除
  while (perWorkspace.size > UNDO_MAX_PER_WORKSPACE) {
    const firstKey = perWorkspace.keys().next().value;
    if (firstKey === undefined) break;
    perWorkspace.delete(firstKey);
  }
}

export function popUndo(root: string, operationId: string): RenameOperation | null {
  const perWorkspace = _undoStore.get(root);
  if (!perWorkspace) return null;
  const op = perWorkspace.get(operationId);
  if (!op) return null;
  if (Date.now() - op.ts > UNDO_TTL_MS) {
    perWorkspace.delete(operationId);
    return null;
  }
  perWorkspace.delete(operationId);
  return op;
}

/** RPC handler 用: operationId の所有 workspace は server store のみから解決する。 */
export function findUndoOperationWorkspaceRoot(operationId: string): string | null {
  for (const [root, operations] of _undoStore.entries()) {
    if (operations.has(operationId)) return root;
  }
  return null;
}

/** frontend reload 後の undo toast 復元用: current workspace の TTL 内 metadata のみ返す。 */
export function listRecentUndoOperations(root: string): RecentUndoOperation[] {
  const operations = _undoStore.get(root);
  if (!operations) return [];
  const now = Date.now();
  const recent: RecentUndoOperation[] = [];
  for (const [operationId, op] of operations) {
    const remainingTtlMs = op.ttlExpiresAt - now;
    if (remainingTtlMs <= 0) {
      operations.delete(operationId);
      continue;
    }
    recent.push({
      operationId,
      entityType: op.entityType,
      oldId: op.oldId,
      newId: op.newId,
      remainingTtlMs,
    });
  }
  return recent;
}
