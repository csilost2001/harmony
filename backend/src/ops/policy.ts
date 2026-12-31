/**
 * 権限と承認の方針の実施。
 * - 役割 (access.json): 設定があるとき、編集の操作は「編集」以上、承認は「承認」以上、設定の変更は「管理」。AI (MCP) の操作は対象外 (AI の権限は HARMONY_MCP_MODE / HARMONY_MCP_DENY)
 * - 承認の方針 (access.json の policy.requireApprovalForCommitted): 確定 (maturity: committed) の保存には、承認済みで内容が変わっていないことが必要
 *   (保存を担う writeJSON の直前の検査として入れるので、画面・AI のどちらの書き込みにも効く)
 * 設定ファイルは、更新時刻が変わらないあいだ読み直さない。
 */
import fs from "node:fs/promises";
import path from "node:path";
import { can, cleanActor, emptyAccess, parseAccess, roleOf, ROLE_LABELS, type AccessFile, type ApprovalsFile, type OpsEntityKind, type Role, parseApprovals, emptyApprovals, APPROVALS_DEF } from "@harmony/shared";
import { readCollectionRecords } from "../collectionStorage.js";
import { contentHash, legacyContentHash } from "./entityHash.js";
import { approvalsStore } from "./stores.js";
import { findWorkspaceRoot } from "../fileBackup.js";
import { addPreWriteGuard, resolveDataRoot } from "../storageCore.js";

const cache = new Map<string, { sig: string; value: unknown }>();
async function readCached<T>(file: string, parse: (raw: unknown) => T, empty: T): Promise<T> {
  let sig: string;
  try { const st = await fs.stat(file); sig = `${st.size}:${st.mtimeMs}`; } catch { return empty; }
  const hit = cache.get(file);
  if (hit && hit.sig === sig) return hit.value as T;
  let value = empty;
  try { value = parse(JSON.parse(await fs.readFile(file, "utf-8"))); } catch { /* 読めなければ、制限しない (壊れた設定で、保存まで止めない。壊れていることは、点検が知らせる) */ }
  cache.set(file, { sig, value });
  return value;
}

export async function loadAccess(root: string): Promise<AccessFile> {
  const dataRoot = await resolveDataRoot(root).catch(() => null);
  if (!dataRoot) return emptyAccess();
  return readCached(path.join(dataRoot, "access.json"), (raw) => parseAccess(raw).value, emptyAccess());
}
export async function loadApprovals(root: string): Promise<ApprovalsFile> {
  const dataRoot = await resolveDataRoot(root).catch(() => null);
  if (!dataRoot) return emptyApprovals();
  // 1 件 1 ファイルの形 (#1832): 1 件ずつのファイルからまとめて読む (読み出しの写しを使う)。読めない 1 件は、前の形の壊れた行と同じく使わない
  const split = await readCollectionRecords(APPROVALS_DEF, root, { clone: false }).catch(() => null);
  if (split?.split) return split.doc === null ? emptyApprovals() : parseApprovals(split.doc).value;
  return readCached(path.join(dataRoot, "approvals.json"), (raw) => parseApprovals(raw).value, emptyApprovals());
}

export class PermissionError extends Error {}

/** その操作に必要な役割が無ければ、日本語の理由つきで拒否する */
export async function requireRole(root: string, actor: string, need: Role, what: string): Promise<void> {
  const access = await loadAccess(root);
  if (can(access, actor, need)) return;
  const mine = roleOf(access, actor);
  throw new PermissionError(`${what}には、「${ROLE_LABELS[need]}」以上の役割が必要です (${cleanActor(actor) ? `「${cleanActor(actor)}」は${mine ? `「${ROLE_LABELS[mine]}」` : "役割が登録されていません"}` : "利用者名が未設定です。設定してください"})`);
}

/** 書き込みの RPC (編集の操作)。これらは「編集」以上の役割が要る */
export const EDIT_RPC = /^(save[A-Z]|delete[A-Z]|rename[A-Z]|undoEntityRename|designReplace\.(apply|undo)|editSession\.(create|save)|workspace\.(persistUuids|repairRegistry))/;
export const isEditRpc = (method: string): boolean => EDIT_RPC.test(method) && method !== "saveErLayout" && method !== "saveScreenFlowPositions";

// ── 承認の方針 ─────────────────────────────────────────────────────────────

const DIR_KIND: Array<[string, OpsEntityKind]> = [["screens", "screen"], ["tables", "table"], ["process-flows", "processFlow"], ["actions", "processFlow"], ["business-flows", "businessFlow"], ["reports", "report"], ["sequences", "sequence"], ["views", "view"], ["view-definitions", "viewDefinition"]];

/** データフォルダの中の設計のファイルなら、その種類と id */
export function entityOfPath(dataRoot: string, filePath: string): { kind: OpsEntityKind; id: string } | null {
  const rel = path.relative(dataRoot, filePath).split(path.sep);
  if (rel.length !== 2 || !rel[1].endsWith(".json") || rel[1].endsWith(".design.json") || rel[1].startsWith(".")) return null;
  const hit = DIR_KIND.find(([d]) => d === rel[0]);
  return hit ? { kind: hit[1], id: rel[1].slice(0, -5) } : null;
}

const maturityOf = (data: unknown): unknown => {
  if (!data || typeof data !== "object") return undefined;
  const d = data as Record<string, unknown>;
  return d.maturity ?? (d.meta && typeof d.meta === "object" ? (d.meta as Record<string, unknown>).maturity : undefined);
};

/**
 * 承認の印が、これから保存する内容と合うか (#1845)。
 * - いまの計算 (マーカーを含まない) の印と一致: 合う
 * - 前の計算 (マーカーを含む) の印と一致: 合う (`upgrade` = 記録の印を、いまの計算に置き換えてよい)
 * - 前の計算の印で、保存の前のファイル (`previous`) と一致し、前とこれからがマーカーのほかは同じ: 合う (前の計算の承認のあと、マーカーだけを足した・解決した)
 */
export function approvalHashMatches(approvedHash: string, data: unknown, previous?: unknown): { ok: boolean; upgrade?: string } {
  const now = contentHash(data);
  if (approvedHash === now) return { ok: true };
  if (approvedHash === legacyContentHash(data)) return { ok: true, upgrade: now };
  if (previous !== undefined && previous !== null && approvedHash === legacyContentHash(previous) && contentHash(previous) === now) return { ok: true, upgrade: now };
  return { ok: false };
}

/** 承認が要るのに、承認されていない保存なら、理由を返す (null = 保存してよい)。`previous` は保存の前のファイルの内容 (あれば) */
export function violatesApprovalPolicy(access: AccessFile, approvals: ApprovalsFile, kind: OpsEntityKind, id: string, data: unknown, previous?: unknown): string | null {
  return checkApprovalPolicy(access, approvals, kind, id, data, previous).why;
}

function checkApprovalPolicy(access: AccessFile, approvals: ApprovalsFile, kind: OpsEntityKind, id: string, data: unknown, previous?: unknown): { why: string | null; upgrade?: string } {
  if (!access.policy.requireApprovalForCommitted || maturityOf(data) !== "committed") return { why: null };
  const a = approvals.items.find((x) => x.kind === kind && x.id === id);
  if (!a || a.state !== "approved" || !a.hash) return { why: "成熟度を「確定」にするには、承認が必要です。「連携と運用」の「レビューと承認」で、承認を受けてください" };
  const m = approvalHashMatches(a.hash, data, previous);
  if (!m.ok) return { why: "承認のあとに内容が変わっています。確定のままにするには、もう一度承認を受けてください (または、成熟度を下書き / 暫定に戻してください)" };
  return { why: null, ...(m.upgrade ? { upgrade: m.upgrade } : {}) };
}

/**
 * 前の計算の印で残した承認を、いまの計算の印に置き換える (承認の状態・履歴は変えない)。
 * 前の計算の印は、マーカーを含むので、マーカーを足した保存のあとは合わなくなる。合うと確かめた保存のときに置き換えて、一覧・点検でも「承認のまま」に見えるようにする
 */
async function upgradeApprovalHash(root: string, kind: OpsEntityKind, id: string, from: string, to: string): Promise<void> {
  await approvalsStore.update(root, (f) => {
    f.items = f.items.map((a) => (a.kind === kind && a.id === id && a.state === "approved" && a.hash === from ? { ...a, hash: to } : a));
    return f;
  }).catch(() => undefined);
}

let installed = false;
export function installApprovalGuard(): void {
  if (installed) return;
  installed = true;
  addPreWriteGuard(async (filePath, data) => {
    const ws = await findWorkspaceRoot(filePath);
    if (!ws) return;
    const dataRoot = await resolveDataRoot(ws).catch(() => null);
    if (!dataRoot) return;
    const ent = entityOfPath(dataRoot, path.resolve(filePath));
    if (!ent) return;
    const access = await loadAccess(ws);
    const approvals = await loadApprovals(ws);
    const approved = approvals.items.find((x) => x.kind === ent.kind && x.id === ent.id && x.state === "approved" && !!x.hash);
    // 承認済みの記録も、確定の方針も無ければ、何もしない (保存のたびに前のファイルを読まない)
    if (!approved && !access.policy.requireApprovalForCommitted) return;
    let previous: unknown;
    try { previous = JSON.parse(await fs.readFile(path.resolve(filePath), "utf-8")); } catch { previous = undefined; }
    const r = checkApprovalPolicy(access, approvals, ent.kind, ent.id, data, previous);
    if (r.why) throw new PermissionError(`${ent.id}: ${r.why}`);
    // 前の計算の印の承認は、方針・成熟度に関係なく、中身 (いまの計算) が変わらない保存のときに、いまの計算の印へ置き換える (#1845)。
    // 方針が切・暫定のままの設計でも、マーカーを足すだけで一覧が「承認後に変更」にならないように
    if (approved?.hash) {
      const m = approvalHashMatches(approved.hash, data, previous);
      if (m.ok && m.upgrade) await upgradeApprovalHash(ws, ent.kind, ent.id, approved.hash, m.upgrade);
    }
  });
}
