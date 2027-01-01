/**
 * 承認 (`<データフォルダ>/approvals.json`)。設計 (画面・テーブル・処理フロー ほか) ごとの、確定までの状態と履歴。
 * 承認したときの内容の印 (hash) を残し、承認のあとに内容が変わったら「承認後に変更されました」と分かるようにする。
 */
import { cleanActor, ID_RE, isIsoDateTime, isOpsEntityKind, isRecord, OPS_ENTITY_LABELS, type OpsEntityKind, type Parsed } from "./common.js";
import type { Role } from "./access.js";

export const APPROVAL_STATES = ["draft", "review", "approved", "rejected"] as const;
export type ApprovalState = (typeof APPROVAL_STATES)[number];
export const APPROVAL_LABELS: Record<ApprovalState, string> = { draft: "下書き", review: "承認待ち", approved: "承認済み", rejected: "差し戻し" };

export interface ApprovalEvent {
  state: ApprovalState; by: string; at: string; note?: string;
  /** 承認したとき (state が approved) の内容の印。承認したときの写し (承認の控え) を引く鍵。これより前の記録には無い (#1856) */
  hash?: string;
  /** AI (MCP) が頼んだ承認の依頼 (#1857)。理由は note */
  ai?: true;
}
export interface Approval {
  kind: OpsEntityKind;
  id: string;
  state: ApprovalState;
  /** 承認したときの内容の印 (承認済みのときだけ) */
  hash?: string;
  history: ApprovalEvent[];
}
export interface ApprovalsFile { version: 1; items: Approval[] }
export const emptyApprovals = (): ApprovalsFile => ({ version: 1, items: [] });
export const MAX_APPROVAL_HISTORY = 50;
export const MAX_APPROVAL_ITEMS = 5000;

export function parseApprovals(raw: unknown): Parsed<ApprovalsFile> {
  const value = emptyApprovals();
  const problems: string[] = [];
  if (raw === undefined || raw === null) return { value, problems };
  if (!isRecord(raw) || !Array.isArray(raw.items)) return { value, problems: ["approvals.json の形が正しくありません"] };
  const seen = new Set<string>();
  raw.items.slice(0, MAX_APPROVAL_ITEMS).forEach((it, i) => {
    if (!isRecord(it) || !isOpsEntityKind(it.kind) || typeof it.id !== "string" || !ID_RE.test(it.id) || !(APPROVAL_STATES as readonly string[]).includes(it.state as string)) { problems.push(`承認の ${i + 1} 件目が読めません`); return; }
    const key = `${it.kind}:${it.id}`;
    if (seen.has(key)) { problems.push(`承認「${key}」が重複しています`); return; }
    seen.add(key);
    const history: ApprovalEvent[] = [];
    for (const h of Array.isArray(it.history) ? it.history.slice(-MAX_APPROVAL_HISTORY) : []) {
      if (isRecord(h) && (APPROVAL_STATES as readonly string[]).includes(h.state as string) && isIsoDateTime(h.at)) {
        history.push({
          state: h.state as ApprovalState, by: cleanActor(h.by) || "(不明)", at: h.at, ...(typeof h.note === "string" && h.note ? { note: h.note.slice(0, 1000) } : {}),
          ...(h.state === "approved" && typeof h.hash === "string" && /^[0-9a-f]{64}$/.test(h.hash) ? { hash: h.hash } : {}),
          ...(h.ai === true ? { ai: true as const } : {}),
        });
      }
    }
    value.items.push({ kind: it.kind, id: it.id, state: it.state as ApprovalState, ...(it.state === "approved" && typeof it.hash === "string" && /^[0-9a-f]{64}$/.test(it.hash) ? { hash: it.hash } : {}), history });
  });
  return { value, problems };
}

/**
 * 状態の遷移 (誰が行えるか)。承認・差し戻しは、承認の役割以上。
 * `stale` (承認のあとに内容が変わった) のときは、変わった所を見て、その場で承認し直す・差し戻すこともできる (#1856)
 */
export interface Transition { to: ApprovalState; needs: Role }
export function allowedTransitions(from: ApprovalState, opts: { stale?: boolean } = {}): Transition[] {
  switch (from) {
    case "draft": return [{ to: "review", needs: "editor" }];
    case "review": return [{ to: "approved", needs: "approver" }, { to: "rejected", needs: "approver" }, { to: "draft", needs: "editor" }];
    case "approved": return opts.stale ? [{ to: "approved", needs: "approver" }, { to: "rejected", needs: "approver" }, { to: "draft", needs: "editor" }] : [{ to: "draft", needs: "editor" }];
    case "rejected": return [{ to: "review", needs: "editor" }, { to: "draft", needs: "editor" }];
  }
}
export function transitionNeeds(from: ApprovalState, to: ApprovalState, opts: { stale?: boolean } = {}): Role | null {
  return allowedTransitions(from, opts).find((t) => t.to === to)?.needs ?? null;
}

/** 前に承認したときの内容の印 (いま承認済みならその印、そうでなければ、履歴の最後の承認の印)。無ければ null (#1856) */
export function lastApprovedHash(a: Approval | undefined): string | null {
  if (!a) return null;
  if (a.state === "approved" && a.hash) return a.hash;
  for (let i = a.history.length - 1; i >= 0; i--) { const h = a.history[i]; if (h.state === "approved" && h.hash) return h.hash; }
  return null;
}
/**
 * 承認済みから離れるときの履歴。控えを残す前の古い承認 (履歴の行に印が無い) は、いまの記録の最上位の印を、最後の承認の行に書き足す。
 * 書き足さないと、承認済みでなくなったあと (下書き・承認待ち・差し戻し)、前の版を探す手がかりが無くなる (#1856)
 */
export function historyCarryingApprovedHash(a: Approval | undefined): ApprovalEvent[] {
  const h = a?.history ?? [];
  if (!a || a.state !== "approved" || !a.hash) return [...h];
  for (let i = h.length - 1; i >= 0; i--) {
    if (h[i].state !== "approved") continue;
    if (h[i].hash) return [...h];
    return h.map((e, j) => (j === i ? { ...e, hash: a.hash } : e));
  }
  return [...h];
}
/** 前の承認の履歴 (誰がいつ)。無ければ null */
export function lastApprovedEvent(a: Approval | undefined): ApprovalEvent | null {
  if (!a) return null;
  for (let i = a.history.length - 1; i >= 0; i--) if (a.history[i].state === "approved") return a.history[i];
  return null;
}

export type ApprovalStatus = "none" | ApprovalState | "stale";

/** いまの内容の印と突き合わせた状態。承認済みなのに内容が変わっていれば stale */
export function effectiveStatus(a: Approval | undefined, currentHash: string | null | readonly string[]): ApprovalStatus {
  if (!a) return "none";
  // いまの印は、複数 (いまの計算と、前の計算) で渡せる。どれかと一致すれば、変わっていない (#1845)
  const now = currentHash === null ? [] : typeof currentHash === "string" ? [currentHash] : currentHash;
  if (a.state === "approved" && a.hash && now.length && !now.includes(a.hash)) return "stale";
  return a.state;
}
export const STATUS_LABELS: Record<ApprovalStatus, string> = { none: "未申請", ...APPROVAL_LABELS, stale: "承認後に変更" };

export const entityLabel = (kind: OpsEntityKind): string => OPS_ENTITY_LABELS[kind];

/**
 * 内容の印から外す項目 (承認の操作で変わる・保存のたびに変わるもの)。最上位とその meta だけ。
 * `order` は設計の一覧での並びの番号 (一覧を持たない形で、各設計のファイルが持つ)。一覧の並べ替え・並びの重なりの直し (#1848) は
 * 設計の中身を変えないので、承認を取り直したり、再生成が要ると出たりしないように外す
 */
const VOLATILE_KEYS = new Set(["maturity", "updatedAt", "order"]);

/**
 * 内容の印から外す、設計の最上位の `authoring` の中の項目 (#1845)。
 * マーカー (`authoring.markers`) は AI とのやりとり (指示・質問・TODO・チャット) で、設計の中身ではない。足す・解決する・消すたびに
 * 承認を取り直したり、再生成が要ると出たりしないように、印に入れない。
 * `authoring` のほかの項目 (決めごと `decisions`・用語 `glossary`・注記 `notes`・試験の筋書き `testScenarios`) は、生成 (試験のコード・実装の判断) の
 * 入力になるので、今までどおり印に入れる。マーカーを外したあと `authoring` が空になるときは、`authoring` が無いのと同じに扱う
 * (はじめてマーカーを足して `authoring: { markers: [...] }` ができても、印は変わらない)。
 */
export const HASH_EXCLUDED_AUTHORING_KEYS: readonly string[] = ["markers"];

/** 設計から、印に入れないマーカーを外した写し (最上位の `authoring.markers`。空になった `authoring` も外す)。差分の表示にも使う */
export function withoutAuthoringMarkers<T>(value: T): T {
  if (!isRecord(value) || !isRecord(value.authoring)) return value;
  const authoring: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value.authoring)) if (!HASH_EXCLUDED_AUTHORING_KEYS.includes(k)) authoring[k] = v;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (k !== "authoring") out[k] = v;
    else if (Object.keys(authoring).length) out[k] = authoring;
  }
  return out as T;
}

/**
 * 印を決めるための、安定した文字列 (キーを並べ替え、揮発する項目を除く。先頭の階層とその meta だけを対象にする)。
 * 既定はマーカーも除く (#1845)。`legacy: true` は、この直しの前の計算 (マーカーを含む)。前に残した承認・生成の記録の印と突き合わせるときに使う。
 */
export function canonicalForHash(value: unknown, opts: { legacy?: boolean } = {}): string {
  const walk = (v: unknown, depth: number, parentIsMeta: boolean): unknown => {
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1, false));
    if (isRecord(v)) {
      // 原型のない入れ物に組む (自前の `__proto__` キーも、内容として印に入る)
      const out: Record<string, unknown> = Object.create(null);
      for (const k of Object.keys(v).sort()) {
        if ((depth === 0 || parentIsMeta) && VOLATILE_KEYS.has(k) && !(opts.legacy && k === "order")) continue;
        out[k] = walk(v[k], depth + 1, depth === 0 && k === "meta");
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(walk(opts.legacy ? value : withoutAuthoringMarkers(value), 0, false));
}
