/**
 * 運用の記録の操作 (承認・レビューコメント・生成の記録・通知)。RPC (画面) と MCP tool (AI) の両方が使う。
 * 書き込みは、役割の検査・監査ログ・通知を伴う。
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import {
  allowedTransitions, cleanActor, historyCarryingApprovedHash, lastApprovedEvent, lastApprovedHash, computeDrift, withoutAuthoringMarkers, effectiveStatus, isOpsEntityKind, isSafeRelPath, jsonDiff, MAX_APPROVAL_HISTORY, MAX_COMMENT_CHARS, MAX_GEN_SOURCES, MAX_MESSAGES_PER_THREAD, MAX_THREADS,
  OPS_ENTITY_LABELS, STATUS_LABELS, transitionNeeds, GEN_BASES,
  type Approval, type ApprovalState, type ApprovalStatus, type CommentTarget, type DriftRow, type GenBase, type GenOutput, type GenSource, type JsonChange, type NotifyMessage, type OpsEntityKind,
} from "@harmony/shared";
import { sameJsonValue } from "../designFileFormat.js";
import { contentHash, contentHashCandidates, entityHash, entityHashCandidates, legacyContentHash, readEntityJson, sha256 } from "./entityHash.js";
import { recordAudit } from "./audit.js";
import { dispatchNotify } from "./notifySend.js";
import { ensureHiddenDir, opsDirOf } from "./opsFiles.js";
import { PermissionError, requireRole } from "./policy.js";
import { accessStore, approvalsStore, commentsStore, generationStore, notifyStore } from "./stores.js";

const rid = (p: string): string => `${p}-${crypto.randomBytes(5).toString("hex")}`;

async function projectName(root: string): Promise<string | undefined> {
  try { const j = JSON.parse(await fs.readFile(path.join(root, "harmony.json"), "utf-8")) as { meta?: { name?: unknown } }; return typeof j.meta?.name === "string" ? j.meta.name : undefined; } catch { return undefined; }
}

/** 通知 (失敗しても、元の操作は止めない。待たない) */
export function emitNotify(root: string, message: Omit<NotifyMessage, "projectName">): void {
  void (async () => {
    const { value } = await notifyStore.read(root);
    if (!value.webhooks.some((w) => w.enabled && w.events.includes(message.event))) return;
    await dispatchNotify(value.webhooks, { ...message, projectName: await projectName(root) });
  })().catch(() => undefined);
}

const nameOfEntity = async (root: string, kind: OpsEntityKind, id: string): Promise<string> => {
  const j = (await readEntityJson(root, kind, id).catch(() => null)) as { name?: unknown; meta?: { name?: unknown } } | null;
  const n = j && (typeof j.name === "string" ? j.name : typeof j.meta?.name === "string" ? j.meta.name : "");
  return n || id;
};

// ── 承認 ─────────────────────────────────────────────────────────────────

export interface ApprovalRow extends Approval { status: ApprovalStatus; name: string; nextStates: Array<{ to: ApprovalState; needs: string }> }

export async function listApprovals(root: string): Promise<{ rows: ApprovalRow[]; problems: string[] }> {
  const { value, problems } = await approvalsStore.read(root);
  const rows: ApprovalRow[] = [];
  for (const a of value.items) {
    const h = await entityHashCandidates(root, a.kind, a.id).catch(() => null);
    const status = effectiveStatus(a, h);
    rows.push({ ...a, status, name: await nameOfEntity(root, a.kind, a.id), nextStates: allowedTransitions(a.state, { stale: status === "stale" }).map((t) => ({ to: t.to, needs: t.needs })) });
  }
  return { rows, problems };
}

// ── 承認の控え (#1856) ─────────────────────────────────────────────────────
// 承認したときの内容の写し。生成の記録の写し (snapFile) と同じ形 (`<種類>-<id>-<印の先頭 16 桁>.json`)。承認の記録 (approvals.json) は変えず、
// 印 (承認の履歴の hash) から写しのファイルを引く。写しは運用の記録の隠しフォルダに置き、業務アプリの git に載らない

const approvalSnapDir = (root: string): string => path.join(opsDirOf(root), "approval-snapshots");
const approvalSnapFile = (root: string, kind: OpsEntityKind, id: string, hash: string): string => path.join(approvalSnapDir(root), `${kind}-${id}-${hash.slice(0, 16)}.json`);

async function writeApprovalSnapshot(root: string, kind: OpsEntityKind, id: string, hash: string, content: unknown): Promise<void> {
  await fs.mkdir(approvalSnapDir(root), { recursive: true });
  await ensureHiddenDir(root);
  // 写しにはマーカーを入れない (承認の印にも入らない。AI とのやりとりで、設計の中身ではない)
  await fs.writeFile(approvalSnapFile(root, kind, id, hash), JSON.stringify(withoutAuthoringMarkers(content)), { flag: "w", encoding: "utf-8" });
}

/** 設計の種類 → 保存前の版の種類 (fileVersions の resourceType) */
const VERSION_TYPE: Record<OpsEntityKind, string> = {
  screen: "screen", table: "table", processFlow: "process-flow", businessFlow: "business-flow", report: "report", sequence: "sequence", view: "view", viewDefinition: "view-definition",
};

/**
 * 前に承認した版の中身を探す。1) 承認の控え (写し) 2) 控えが無い古い承認は、保存前の版 (.harmony-backups。新しい順に最大 20 世代) から印の合うもの。
 * 見つからなければ null。読むだけで、何も書かない (開いただけで記録を書き換えない)
 */
export async function findApprovedContent(root: string, kind: OpsEntityKind, id: string, hash: string): Promise<{ content: unknown; basis: "snapshot" | "backup" } | null> {
  try { return { content: JSON.parse(await fs.readFile(approvalSnapFile(root, kind, id, hash), "utf-8")), basis: "snapshot" }; } catch { /* 控えが無い */ }
  const { listEntityVersions, readEntityVersion } = await import("../fileVersions.js");
  const versions = await listEntityVersions(root, VERSION_TYPE[kind], id).catch(() => []);
  for (const v of versions.slice(0, 20)) {
    const content = await readEntityVersion(root, VERSION_TYPE[kind], id, v.id).catch(() => null);
    if (content !== null && contentHashCandidates(content).includes(hash)) return { content, basis: "backup" };
  }
  return null;
}

export interface ApprovalDiffResult {
  kind: OpsEntityKind; id: string; name: string; status: ApprovalStatus; state: ApprovalState | null;
  /** 前に承認した人と時刻 (無ければ null) */
  approved: { by: string; at: string } | null;
  /** 前の版の出どころ。none: 承認が無い・前の版の控えが無い */
  basis: "snapshot" | "backup" | "none";
  /** basis が none のときの理由 (人が読む文) */
  message?: string;
  /** いまの版の印。承認・差し戻しのときに expectHash として返すと、見ている間に変わっていれば断る */
  currentHash: string;
  /** 前の版 (前に承認した内容) といまの版。マーカーは外してある */
  before: unknown | null;
  after: unknown | null;
  /** 承認の依頼の理由 (最後の「承認待ち」の note) と、頼んだのが AI か */
  request: { by: string; at: string; note?: string; ai?: boolean } | null;
  nextStates: Array<{ to: ApprovalState; needs: string }>;
}

/** 前に承認した版と、いまの版 (変わった所の一覧は、画面が shared の summarizeApprovalChanges で作る) */
export async function approvalDiff(root: string, kindRaw: unknown, idRaw: unknown): Promise<ApprovalDiffResult> {
  if (!isOpsEntityKind(kindRaw) || typeof idRaw !== "string") throw new Error("設計の種類と id を指定してください");
  const kind = kindRaw, id = idRaw;
  const now = await readEntityJson(root, kind, id);
  if (now === null) throw new Error(`${OPS_ENTITY_LABELS[kind]}「${id}」が見つかりません`);
  const { value } = await approvalsStore.read(root);
  const a = value.items.find((x) => x.kind === kind && x.id === id);
  const status = effectiveStatus(a, contentHashCandidates(now));
  const hash = lastApprovedHash(a);
  const ev = lastApprovedEvent(a);
  const reqEv = a ? [...a.history].reverse().find((h) => h.state === "review") : undefined;
  const base = {
    kind, id, name: await nameOfEntity(root, kind, id), status, state: a?.state ?? null, currentHash: contentHash(now),
    approved: ev ? { by: ev.by, at: ev.at } : null,
    after: withoutAuthoringMarkers(now),
    request: a?.state === "review" && reqEv ? { by: reqEv.by, at: reqEv.at, ...(reqEv.note ? { note: reqEv.note } : {}), ...(reqEv.ai ? { ai: true } : {}) } : null,
    nextStates: allowedTransitions(a?.state ?? "draft", { stale: status === "stale" }).map((t) => ({ to: t.to, needs: t.needs })),
  };
  if (!hash) return { ...base, basis: "none", before: null, message: ev ? "前の版は控えがありません (この承認は、控えを残す前の記録です)" : "まだ承認されていません (比べる前の版がありません)" };
  const found = await findApprovedContent(root, kind, id, hash);
  if (!found) return { ...base, basis: "none", before: null, message: "前の版は控えがありません" };
  return { ...base, basis: found.basis, before: withoutAuthoringMarkers(found.content) };
}

export async function transitionApproval(root: string, actorRaw: unknown, p: { kind: unknown; id: unknown; to: unknown; note?: unknown; expectHash?: unknown }): Promise<ApprovalRow> {
  const actor = cleanActor(actorRaw);
  if (!isOpsEntityKind(p.kind) || typeof p.id !== "string") throw new Error("設計の種類と id を指定してください");
  const to = p.to as ApprovalState;
  if (!["draft", "review", "approved", "rejected"].includes(to)) throw new Error("状態が正しくありません");
  const note = typeof p.note === "string" ? p.note.trim().slice(0, 1000) : "";
  const content = await readEntityJson(root, p.kind, p.id);
  const hash = content === null ? null : contentHash(content);
  if (!hash) throw new Error(`${OPS_ENTITY_LABELS[p.kind]}「${p.id}」が見つかりません`);
  const kind = p.kind, id = p.id;
  // 見た版と、いま承認する版が同じか (承認の確認を見ている間に AI などが直していれば断る。画面は読み直して差を出し直す。#1856)
  if (typeof p.expectHash === "string" && p.expectHash && p.expectHash !== hash) {
    throw new Error("見ている間に、この設計が変わりました。読み直して、変わった所を確かめてください");
  }
  const candidates = contentHashCandidates(content);
  let result: Approval | undefined;
  await approvalsStore.update(root, async (f) => {
    const cur = f.items.find((a) => a.kind === kind && a.id === id);
    const from: ApprovalState = cur?.state ?? "draft";
    const stale = effectiveStatus(cur, candidates) === "stale";
    const needs = transitionNeeds(from, to, { stale });
    if (!needs) throw new Error(`「${STATUS_LABELS[stale ? "stale" : from]}」から「${STATUS_LABELS[to]}」へは、変えられません`);
    await requireRole(root, actor, needs, `「${STATUS_LABELS[to]}」にすること`);
    if (to === "rejected" && !note) throw new Error("差し戻しには、理由を書いてください");
    // 承認するときは、その内容の写し (承認の控え) を残す。あとで変わったときに、変わった所を見せるため (#1856)
    if (to === "approved") await writeApprovalSnapshot(root, kind, id, hash, content);
    const event = { state: to, by: actor || "(名前なし)", at: new Date().toISOString(), ...(note ? { note } : {}), ...(to === "approved" ? { hash } : {}) };
    const next: Approval = { kind, id, state: to, ...(to === "approved" ? { hash } : {}), history: [...historyCarryingApprovedHash(cur), event].slice(-MAX_APPROVAL_HISTORY) };
    f.items = cur ? f.items.map((a) => (a === cur ? next : a)) : [...f.items, next];
    result = next;
    return f;
  });
  const name = await nameOfEntity(root, kind, id);
  void recordAudit(root, { actor, action: `承認の状態を「${STATUS_LABELS[to]}」にした`, target: `${OPS_ENTITY_LABELS[kind]} ${name} (${id})`, ...(note ? { detail: note } : {}), via: "ui" });
  emitNotify(root, { event: "approval", title: `${OPS_ENTITY_LABELS[kind]}「${name}」が「${STATUS_LABELS[to]}」になりました`, lines: [`操作した人: ${actor || "(名前なし)"}`, ...(note ? [`メモ: ${note}`] : [])] });
  return { ...result!, status: to, name, nextStates: allowedTransitions(to).map((t) => ({ to: t.to, needs: t.needs })) };
}

/**
 * AI (MCP) が、理由をつけて承認を頼む (#1857)。できるのは「承認待ち」にすることだけ。承認・差し戻しは人だけの操作で、AI の道はここにも無い。
 * 下書き・差し戻し・承認後に変更 (承認済みで内容が変わった) から頼める。承認済みで変わっていないもの・すでに承認待ちのものは、断る
 */
export async function requestApprovalByAi(root: string, p: { kind: unknown; id: unknown; reason: unknown }): Promise<ApprovalRow> {
  if (!isOpsEntityKind(p.kind) || typeof p.id !== "string") throw new Error("kind (設計の種類) と id を指定してください");
  const reason = typeof p.reason === "string" ? p.reason.trim().slice(0, 1000) : "";
  if (!reason) throw new Error("reason (なぜ承認を頼むか。何を変えたか) を書いてください");
  const content = await readEntityJson(root, p.kind, p.id);
  if (content === null) throw new Error(`${OPS_ENTITY_LABELS[p.kind]}「${p.id}」が見つかりません`);
  const kind = p.kind, id = p.id;
  const candidates = contentHashCandidates(content);
  let result: Approval | undefined;
  await approvalsStore.update(root, async (f) => {
    const cur = f.items.find((a) => a.kind === kind && a.id === id);
    const status = effectiveStatus(cur, candidates);
    if (status === "review") throw new Error("すでに承認待ちです (人の承認か差し戻しを待っています)");
    if (status === "approved") throw new Error("承認済みで、承認のあとに内容は変わっていません (頼むことはありません)");
    const at = new Date().toISOString();
    // 承認後に変更のときは、下書きに戻してから頼む (人の操作の「下書きに戻す → 承認を依頼」と同じ並び)。前の承認の印は履歴に残り、差の基準になる
    const events = [...(status === "stale" ? [{ state: "draft" as const, by: "AI", at, note: "承認のあとの変更を確かめてもらうため", ai: true as const }] : []), { state: "review" as const, by: "AI", at, note: reason, ai: true as const }];
    const next: Approval = { kind, id, state: "review", history: [...historyCarryingApprovedHash(cur), ...events].slice(-MAX_APPROVAL_HISTORY) };
    f.items = cur ? f.items.map((a) => (a === cur ? next : a)) : [...f.items, next];
    result = next;
    return f;
  });
  const name = await nameOfEntity(root, kind, id);
  void recordAudit(root, { actor: "AI", action: "承認を頼んだ", target: `${OPS_ENTITY_LABELS[kind]} ${name} (${id})`, detail: reason, via: "ai" });
  emitNotify(root, { event: "approval", title: `${OPS_ENTITY_LABELS[kind]}「${name}」の承認を AI が頼みました`, lines: [`理由: ${reason}`] });
  return { ...result!, status: "review", name, nextStates: allowedTransitions("review").map((t) => ({ to: t.to, needs: t.needs })) };
}

// ── レビューコメント ───────────────────────────────────────────────────────

export async function addComment(root: string, actorRaw: unknown, p: { target?: unknown; text?: unknown; threadId?: unknown; ai?: boolean; severity?: unknown; source?: "human" | "ai-review"; /** false で、通知を出さない (まとめて 1 通にするとき) */ notify?: boolean }): Promise<{ threadId: string }> {
  const actor = cleanActor(actorRaw);
  const text = typeof p.text === "string" ? p.text.trim() : "";
  if (!text) throw new Error("コメントを書いてください");
  if (text.length > MAX_COMMENT_CHARS) throw new Error(`コメントが長すぎます (${MAX_COMMENT_CHARS} 文字まで)`);
  if (!p.ai) await requireRole(root, actor, "viewer", "コメントすること");
  let threadId = typeof p.threadId === "string" ? p.threadId : "";
  let target: CommentTarget | undefined;
  if (!threadId) {
    const t = p.target as Partial<CommentTarget> | undefined;
    if (!t || !isOpsEntityKind(t.kind) || typeof t.id !== "string") throw new Error("コメントの対象 (設計の種類と id) を指定してください");
    if (!(await entityHash(root, t.kind, t.id))) throw new Error(`${OPS_ENTITY_LABELS[t.kind]}「${t.id}」が見つかりません`);
    target = { kind: t.kind, id: t.id, ...(typeof t.path === "string" && t.path.trim() ? { path: t.path.trim().slice(0, 300) } : {}) };
    threadId = rid("t");
  }
  const by = p.ai ? "AI レビュー" : actor || "(名前なし)";
  await commentsStore.update(root, (f) => {
    const msg = { id: rid("m"), by, at: new Date().toISOString(), text, ...(p.ai ? { ai: true as const } : {}) };
    const th = f.threads.find((x) => x.id === threadId);
    if (th) {
      if (th.messages.length >= MAX_MESSAGES_PER_THREAD) throw new Error(`このスレッドのコメントが多すぎます (${MAX_MESSAGES_PER_THREAD} 件まで)`);
      th.messages.push(msg);
      if (th.status === "resolved") { th.status = "open"; delete th.resolvedBy; delete th.resolvedAt; }
    } else {
      if (!target) throw new Error("スレッドが見つかりません");
      if (f.threads.length >= MAX_THREADS) throw new Error(`スレッドが多すぎます (${MAX_THREADS} 件まで)。解決済みのものを整理してください`);
      f.threads.push({ id: threadId, target, status: "open", ...(p.source === "ai-review" ? { source: "ai-review" as const } : {}), ...(p.severity === "error" || p.severity === "warning" || p.severity === "info" ? { severity: p.severity } : {}), messages: [msg] });
    }
    return f;
  });
  const tgt = target ?? (await commentsStore.read(root)).value.threads.find((t) => t.id === threadId)?.target;
  const label = tgt ? `${OPS_ENTITY_LABELS[tgt.kind]} ${await nameOfEntity(root, tgt.kind, tgt.id)}${tgt.path ? ` / ${tgt.path}` : ""}` : "";
  void recordAudit(root, { actor: by, action: p.threadId ? "コメントに返信した" : "コメントを書いた", target: label, detail: text.slice(0, 120), via: p.ai ? "ai" : "ui" });
  if (p.notify !== false) emitNotify(root, { event: "comment", title: `${label} にコメントがありました`, lines: [`${by}: ${text.slice(0, 200)}`] });
  return { threadId };
}

export async function resolveThread(root: string, actorRaw: unknown, threadId: unknown, resolved: boolean, opts: { /** AI (MCP) から: 利用者の権限は見ない (コメントを書く addComment の ai と同じ)。記録は「AI」 */ ai?: boolean } = {}): Promise<void> {
  const actor = opts.ai ? "AI" : cleanActor(actorRaw);
  if (!opts.ai) await requireRole(root, actor, "editor", resolved ? "コメントを解決済みにすること" : "コメントを開き直すこと");
  if (typeof threadId !== "string") throw new Error("スレッドを指定してください");
  await commentsStore.update(root, (f) => {
    const th = f.threads.find((t) => t.id === threadId);
    if (!th) throw new Error("スレッドが見つかりません");
    if (resolved) { th.status = "resolved"; th.resolvedBy = actor || "(名前なし)"; th.resolvedAt = new Date().toISOString(); } else { th.status = "open"; delete th.resolvedBy; delete th.resolvedAt; }
    return f;
  });
  void recordAudit(root, { actor, action: resolved ? "コメントを解決済みにした" : "コメントを開き直した", target: threadId, via: opts.ai ? "ai" : "ui" });
}

// ── 生成の記録 ───────────────────────────────────────────────────────────

const MAX_OUTPUT_BYTES = 50 * 1024 * 1024;
const snapDir = (root: string): string => path.join(opsDirOf(root), "gen-snapshots");
const snapFile = (root: string, s: GenSource): string => path.join(snapDir(root), `${s.kind}-${s.id}-${s.hash.slice(0, 16)}.json`);

/** `/generate-code` の既定の出力先 (本体の `.tmp/generated-code/`)。試験・特別な配置では、環境変数 HARMONY_GENERATED_CODE_DIR で変える */
export const generatedCodeRoot = (): string => path.resolve(process.env.HARMONY_GENERATED_CODE_DIR || path.join(import.meta.dirname, "../../../.tmp/generated-code"));
const baseDir = (root: string, base: GenBase | undefined): string => (base === "generated-code" ? generatedCodeRoot() : root);

async function outputHash(root: string, rel: string, genBase?: GenBase): Promise<string | null> {
  const top = baseDir(root, genBase);
  const abs = path.resolve(top, rel);
  if (abs !== top && !abs.startsWith(path.resolve(top) + path.sep)) return null;
  try {
    // シンボリックリンクの先が基準の外なら、読まない
    const real = await fs.realpath(abs);
    const base = await fs.realpath(top);
    if (real !== base && !real.startsWith(base + path.sep)) return null;
    const st = await fs.stat(real);
    if (!st.isFile() || st.size > MAX_OUTPUT_BYTES) return null;
    return sha256(await fs.readFile(real));
  } catch { return null; }
}

/**
 * 記録された生成物 1 つの本文を読む (読み取り専用)。outputHash と同じ守り: 基準 (ワークスペースか .tmp/generated-code) の外・シンボリックリンクの先が外・
 * 通常のファイルでない・大きすぎるものは、読まない (null)。
 */
export async function readGeneratedText(root: string, rel: string, genBase?: GenBase, maxBytes = 2 * 1024 * 1024): Promise<string | null> {
  const top = baseDir(root, genBase);
  const abs = path.resolve(top, rel);
  if (abs !== top && !abs.startsWith(path.resolve(top) + path.sep)) return null;
  try {
    const real = await fs.realpath(abs);
    const base = await fs.realpath(top);
    if (real !== base && !real.startsWith(base + path.sep)) return null;
    const st = await fs.stat(real);
    if (!st.isFile() || st.size > maxBytes) return null;
    return await fs.readFile(real, "utf8");
  } catch { return null; }
}

export interface RecordGenerationInput { outputs: Array<{ path: unknown; base?: unknown; sources?: unknown; generator?: unknown; note?: unknown }> }

/** 生成の記録の 1 行が、記録した時刻 (at) のほかは同じか */
function sameGenerationRecord(a: GenOutput, b: GenOutput): boolean {
  const strip = ({ at: _at, ...rest }: GenOutput) => { void _at; return rest; };
  return sameJsonValue(strip(a), strip(b));
}

export async function recordGeneration(root: string, input: RecordGenerationInput, actor = "AI"): Promise<{ recorded: number; warnings: string[] }> {
  if (!Array.isArray(input.outputs) || !input.outputs.length) throw new Error("outputs (生成したファイルの一覧) を指定してください");
  if (input.outputs.length > 500) throw new Error("一度に記録できるのは 500 ファイルまでです");
  const warnings: string[] = [];
  const entries: GenOutput[] = [];
  for (const o of input.outputs) {
    if (!isSafeRelPath(o.path)) throw new Error(`ファイルの場所が正しくありません (ワークスペースからの相対パスで書いてください): ${String(o.path)}`);
    const rawSources = Array.isArray(o.sources) ? o.sources : [];
    if (!rawSources.length) throw new Error(`${o.path}: sources (元にした設計) を指定してください`);
    if (rawSources.length > MAX_GEN_SOURCES) throw new Error(`${o.path}: 元にした設計が多すぎます (${MAX_GEN_SOURCES} 件まで)`);
    const sources: GenSource[] = [];
    for (const s of rawSources as Array<{ kind?: unknown; id?: unknown }>) {
      if (!isOpsEntityKind(s.kind) || typeof s.id !== "string") throw new Error(`${o.path}: 元にした設計の指定が正しくありません`);
      const content = await readEntityJson(root, s.kind, s.id);
      if (content === null) throw new Error(`${o.path}: ${OPS_ENTITY_LABELS[s.kind]}「${s.id}」が見つかりません`);
      const src: GenSource = { kind: s.kind, id: s.id, hash: (await entityHash(root, s.kind, s.id))! };
      await fs.mkdir(snapDir(root), { recursive: true });
      await ensureHiddenDir(root);
      await fs.writeFile(snapFile(root, src), JSON.stringify(content), { flag: "w", encoding: "utf-8" });
      sources.push(src);
    }
    if (o.base !== undefined && !(GEN_BASES as readonly string[]).includes(o.base as string)) throw new Error(`${o.path}: base は ${GEN_BASES.join(" / ")} のどちらかです`);
    const genBase = o.base === "generated-code" ? ("generated-code" as const) : undefined;
    const oh = await outputHash(root, o.path, genBase);
    if (oh === null) warnings.push(`${o.path}: ファイルが見つからないか、${genBase ? ".tmp/generated-code/" : "ワークスペース"}の外にあります (生成物の書き換えは検出しません)`);
    entries.push({ path: o.path, ...(genBase ? { base: genBase } : {}), sources, at: new Date().toISOString(), ...(oh ? { outputHash: oh } : {}), ...(typeof o.generator === "string" && o.generator ? { generator: o.generator.slice(0, 100) } : {}), ...(typeof o.note === "string" && o.note ? { note: o.note.slice(0, 500) } : {}) });
  }
  await generationStore.update(root, (f) => {
    // 同じ生成物の行は、その場で置き換える (末尾へ動かさない)。中身 (元にした設計とその版・生成物の版・道具・注記) が同じなら、前の行 (記録した時刻) のまま (#1827)
    for (const e of entries) {
      const i = f.outputs.findIndex((x) => x.path === e.path && (x.base ?? "workspace") === (e.base ?? "workspace"));
      if (i < 0) { f.outputs.push(e); continue; }
      if (!sameGenerationRecord(f.outputs[i], e)) f.outputs[i] = e;
    }
    return f;
  });
  void recordAudit(root, { actor, action: "生成の記録を残した", detail: `${entries.length} ファイル`, via: "ai" });
  return { recorded: entries.length, warnings };
}

export async function generationStatus(root: string): Promise<{ rows: DriftRow[]; problems: string[] }> {
  const { value, problems } = await generationStore.read(root);
  // 設計ごとの「変わっていない」とみなす印 (いまの計算・前の計算と、生成のときの写しがマーカーのほかは同じ記録の印) (#1845)
  const current = new Map<string, string[]>();
  const nowContent = new Map<string, string>();
  const need = new Set(value.outputs.flatMap((o) => o.sources.map((s) => `${s.kind}:${s.id}`)));
  for (const key of need) {
    const [kind, ...rest] = key.split(":");
    const j = await readEntityJson(root, kind as OpsEntityKind, rest.join(":")).catch(() => null);
    if (j === null) continue;
    current.set(key, contentHashCandidates(j));
    nowContent.set(key, contentHash(j));
  }
  for (const o of value.outputs) {
    for (const s of o.sources) {
      const key = `${s.kind}:${s.id}`;
      const accepted = current.get(key);
      if (!accepted || accepted.includes(s.hash)) continue;
      // 前の計算 (マーカーを含む) で残した記録: 生成のときの写しと、いまの設計が、マーカーのほかは同じなら、変わっていない
      let snap: unknown = null;
      try { snap = JSON.parse(await fs.readFile(snapFile(root, s), "utf-8")); } catch { continue; }
      if (legacyContentHash(snap) === s.hash && contentHash(snap) === nowContent.get(key)) accepted.push(s.hash);
    }
  }
  const outHashes = new Map<string, string | null>();
  const keyOf = (o: { path: string; base?: GenBase }) => `${o.base ?? "workspace"}:${o.path}`;
  for (const o of value.outputs) outHashes.set(keyOf(o), await outputHash(root, o.path, o.base));
  return { rows: computeDrift(value, current, (o) => outHashes.get(keyOf(o)) ?? null), problems };
}

export interface RegenDiff { path: string; sources: Array<{ kind: OpsEntityKind; id: string; state: "changed" | "deleted" | "no-snapshot"; changes: JsonChange[]; truncated: boolean }> }

/** 生成のときの設計と、いまの設計の差 (どこが変わったか)。再生成の範囲を絞る材料 */
export async function regenerationDiff(root: string, filePath?: string): Promise<RegenDiff[]> {
  const { rows } = await generationStatus(root);
  const gen = (await generationStore.read(root)).value;
  const out: RegenDiff[] = [];
  for (const row of rows) {
    if (filePath && row.path !== filePath) continue;
    if (!row.changedSources.length) continue;
    const rec = gen.outputs.find((o) => o.path === row.path)!;
    const sources: RegenDiff["sources"] = [];
    for (const cs of row.changedSources) {
      const recorded = rec.sources.find((s) => s.kind === cs.kind && s.id === cs.id)!;
      let before: unknown = null;
      try { before = JSON.parse(await fs.readFile(snapFile(root, recorded), "utf-8")); } catch { /* 写しが無い */ }
      if (cs.state === "deleted") { sources.push({ kind: cs.kind, id: cs.id, state: "deleted", changes: [], truncated: false }); continue; }
      if (before === null) { sources.push({ kind: cs.kind, id: cs.id, state: "no-snapshot", changes: [], truncated: false }); continue; }
      const now = await readEntityJson(root, cs.kind, cs.id);
      // マーカーは印に入れないので、差にも出さない (#1845)
      const d = jsonDiff(withoutAuthoringMarkers(before), withoutAuthoringMarkers(now));
      sources.push({ kind: cs.kind, id: cs.id, state: "changed", ...d });
    }
    out.push({ path: row.path, sources });
  }
  return out;
}

export { accessStore, PermissionError };


// ── 設計の id の改名への追従 ─────────────────────────────────────────────

const RENAME_KIND: Record<string, OpsEntityKind> = { screen: "screen", table: "table", processFlow: "processFlow", sequence: "sequence", view: "view", viewDefinition: "viewDefinition" };

/**
 * 設計の id の改名 (と、その取り消し) に、運用の記録 (承認・レビューコメント・生成の記録と、生成のときの設計の写し) の id を追従させる。
 * 改名は、設計の内容 (id) を変えるので、承認は「承認後に変更」、生成は「設計が変わった」と示される (確かめ直す合図)。記録の付け替えに失敗しても、改名は止めない。
 */
export async function renameOpsRecords(root: string, entityType: string, from: string, to: string): Promise<void> {
  const kind = RENAME_KIND[entityType];
  if (!kind || from === to) return;
  const swap = <T extends { kind: string; id: string }>(x: T): T => (x.kind === kind && x.id === from ? { ...x, id: to } : x);
  try {
    await approvalsStore.update(root, (f) => { f.items = f.items.map(swap); return f; });
    await commentsStore.update(root, (f) => { f.threads = f.threads.map((t) => (t.target.kind === kind && t.target.id === from ? { ...t, target: { ...t.target, id: to } } : t)); return f; });
    await generationStore.update(root, (f) => { f.outputs = f.outputs.map((o) => ({ ...o, sources: o.sources.map(swap) })); return f; });
    for (const dir of [snapDir(root), approvalSnapDir(root)]) {
      for (const name of await fs.readdir(dir).catch(() => [] as string[])) {
        const prefix = `${kind}-${from}-`;
        // 残りが「ハッシュ 16 桁 + .json」のものだけ (id にはハイフンが入るので、`cart` の接頭辞が `cart-item` の写しにも当たる)
        if (name.startsWith(prefix) && /^[0-9a-f]{16}\.json$/.test(name.slice(prefix.length))) await fs.rename(path.join(dir, name), path.join(dir, `${kind}-${to}-${name.slice(prefix.length)}`)).catch(() => undefined);
      }
    }
  } catch { /* 記録が壊れている (読めない項目がある) ときは、そのまま。点検が知らせる */ }
}
