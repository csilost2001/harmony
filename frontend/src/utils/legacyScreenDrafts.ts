/**
 * 直す前の版 (画面デザイナと項目定義が別の画面だったころ) の、画面の編集の続きを数える (#1768。仕様 docs/spec/screen-unified-editor.md 4.4)。
 * ブラウザなしの純粋な関数だけを置く (localStorage・サーバには触らない。呼び出し側が集めて渡す)。
 *
 * 続きの中身は、ブラウザに最大 2 つ (`draft-screen-layout-<ID>`・`draft-screen-items-<ID>`)、サーバに自分のセッションが
 * 最大 2 つ (作ったページの印 `screen-layout` / `screen-items`。ほかに印の分からないもの) 残りうる。中身 1 つずつを「候補」とし、
 * - 中身が原本と同じものは数えない (片づけてよいものとして返す)
 * - 中身が同じ候補どうし (同じページのブラウザの分とサーバの分・デザインと項目定義) は 1 つにまとめる
 * - 比べられないもの (中身が読めない・原本が無い) は、ほかと同じとはみなさず、原本と違うとみなす (黙って消さない)
 *
 * どちらの前の版のページも、文書全体 (items・layout・読み直しの間隔・流し) を下書きにしていたので、どの候補の中身も、
 * そのまま 1 つの編集の文書として続けられる。
 */
import { deepEqual } from "./jsonDiff";
import { EDIT_SESSION_TTL_DAYS } from "@harmony/shared";

/** 前の版のページ */
export type LegacyScreenPage = "layout" | "items" | "unknown";

/** 1 つの中身の出どころ */
export type LegacySource =
  /** このブラウザの下書き。tab があれば、別のブラウザのタブが書いた欄 (そのタブの参加者の ID) */
  | { kind: "local"; page: Exclude<LegacyScreenPage, "unknown">; tab?: string }
  | { kind: "session"; page: LegacyScreenPage; sessionId: string; lastActivityAt: string | null; expiresAt: string | null };

/** まとめた候補 (中身が同じ出どころは 1 つ) */
export interface LegacyCandidate {
  /** 候補を見分ける名前 (並べる順に関わらず同じ中身なら同じ) */
  key: string;
  sources: LegacySource[];
  /** 続けるときに使う中身 (比べられない候補は null のこともある) */
  payload: unknown | null;
  /** 最後の操作 (サーバの分の lastActivityAt の新しい方。ブラウザの分だけなら null = 分からない) */
  lastActivityAt: string | null;
  /** 保存してある内容と比べて変わった所 (比べられなければ null) */
  changes: LegacyChanges | null;
  /** 画面に出す名前 (例: 「項目定義の続き (サーバの分)」) */
  label: string;
}

export interface LegacyChanges {
  /** 変えた (足した・消した・直した) 画面項目の ID */
  items: string[];
  /** 変えた部品の ID */
  nodes: string[];
  /** 画面の設定 (読み直しの間隔・流し) を変えた */
  settings: boolean;
}

export interface LegacyInputSession {
  id: string;
  /** 作ったページの印 (このタブが覚えているもの)。分からなければ undefined */
  origin: string | undefined;
  payload: unknown;
  lastActivityAt?: string | null;
  /** 編集する人 (Edit) の参加者がいるか (いなければ、期限で片づけられる) */
  hasEditor: boolean;
}

export interface LegacyInput {
  original: unknown | null;
  /** このブラウザの前の版の下書き (無ければ null) */
  localLayout: unknown | null;
  localItems: unknown | null;
  /** 別のブラウザのタブが書いた、前の版の下書き (まとめる前の 2 つのタブの、どちらの変更も失わないため) */
  localOthers?: ReadonlyArray<{ page: "layout" | "items"; tab: string; payload: unknown }>;
  /** 引き継ぎ済みの中身 (印。legacyContentHash)。この中身の候補は出さない (下書きは、新しい画面で保存するまで消さずに残す) */
  adopted?: ReadonlySet<string>;
  /** 自分の (見ているだけでない) Active な、前の版のセッション */
  sessions: ReadonlyArray<LegacyInputSession>;
}

export interface LegacyResult {
  candidates: LegacyCandidate[];
  /** 中身が原本と同じで、片づけてよい出どころ */
  sameAsOriginal: LegacySource[];
}

/** 前の版のページの印 → ページ */
export function legacyPageOfOrigin(origin: string | undefined): LegacyScreenPage {
  if (origin === "screen-layout") return "layout";
  if (origin === "screen-items") return "items";
  return "unknown";
}

/** 前の版のセッションか (新しい形の印 `screen` でない) */
export function isLegacyScreenOrigin(origin: string | undefined): boolean {
  return origin !== "screen";
}

const PAGE_NAME: Record<LegacyScreenPage, string> = { layout: "デザイン", items: "項目定義", unknown: "どのページか分からない" };

/** ページの画面の名前 (『デザイン』『項目定義』) */
export function legacyPageName(page: LegacyScreenPage): string {
  return PAGE_NAME[page];
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === "object" && !Array.isArray(v);

function byId(list: unknown): Map<string, unknown> {
  const m = new Map<string, unknown>();
  if (!Array.isArray(list)) return m;
  for (const x of list) if (isRec(x) && typeof x.id === "string") m.set(x.id, x);
  return m;
}

function walkNodes(nodes: unknown, out: Map<string, unknown>): void {
  if (!Array.isArray(nodes)) return;
  for (const n of nodes) {
    if (!isRec(n) || typeof n.id !== "string") continue;
    // 子は別に数える (親の中身の比べからは外す)
    const { children, ...self } = n;
    out.set(n.id, self);
    walkNodes(children, out);
  }
}

function nodesById(layout: unknown): Map<string, unknown> {
  const m = new Map<string, unknown>();
  if (isRec(layout)) walkNodes(layout.nodes, m);
  return m;
}

function diffMaps(a: Map<string, unknown>, b: Map<string, unknown>): string[] {
  const out: string[] = [];
  for (const [id, v] of b) if (!a.has(id) || !deepEqual(a.get(id), v)) out.push(id);
  for (const id of a.keys()) if (!b.has(id)) out.push(id);
  return out;
}

function nodeOrder(layout: unknown): string {
  const ids: string[] = [];
  const walk = (ns: unknown, depth: number) => {
    if (!Array.isArray(ns)) return;
    for (const n of ns) { if (isRec(n) && typeof n.id === "string") { ids.push(`${depth}:${n.id}`); walk(n.children, depth + 1); } }
  };
  if (isRec(layout)) walk(layout.nodes, 0);
  return ids.join(",");
}

/**
 * 保存してある内容 `original` と比べて、変わった項目・部品・画面の設定。比べられなければ null。
 * 部品の並べ替え・入れ子の替え (中身は同じ) は、動いた部品を数えずに「部品の並び」1 つとして部品に入れる
 */
export function legacyChanges(original: unknown, payload: unknown): LegacyChanges | null {
  if (!isRec(original) || !isRec(payload)) return null;
  try {
    const items = diffMaps(byId(original.items), byId(payload.items));
    const itemOrderChanged = items.length === 0 && JSON.stringify([...byId(original.items).keys()]) !== JSON.stringify([...byId(payload.items).keys()]);
    const nodes = diffMaps(nodesById(original.layout), nodesById(payload.layout));
    const orderChanged = nodes.length === 0 && nodeOrder(original.layout) !== nodeOrder(payload.layout);
    const settings = !deepEqual(original.refreshIntervalSeconds ?? null, payload.refreshIntervalSeconds ?? null)
      || !deepEqual(original.stream ?? null, payload.stream ?? null)
      || (!!original.layout !== !!payload.layout && nodes.length === 0);
    return {
      items: itemOrderChanged ? ["(項目の並び)"] : items,
      nodes: orderChanged ? ["(部品の並び)"] : nodes,
      settings,
    };
  } catch {
    return null;
  }
}

/** 変えた所の件数 (比べられなければ null) */
export function legacyChangeCount(c: LegacyChanges | null): number | null {
  if (!c) return null;
  return c.items.length + c.nodes.length + (c.settings ? 1 : 0);
}

/** 変えた所の文 (例: 「変えた所 5 件 (部品 3・項目 2)」) */
export function legacyChangeText(c: LegacyChanges | null): string {
  if (!c) return "変えた所 (比べられません)";
  const parts: string[] = [];
  if (c.nodes.length) parts.push(`部品 ${c.nodes.length}`);
  if (c.items.length) parts.push(`項目 ${c.items.length}`);
  if (c.settings) parts.push("画面の設定 1");
  return `変えた所 ${legacyChangeCount(c)} 件${parts.length ? ` (${parts.join("・")})` : ""}`;
}

/** 中身が原本と同じか (比べられなければ false = 違うとみなす) */
function sameAsOriginal(original: unknown | null, payload: unknown): boolean {
  if (original == null || payload == null) return false;
  try { return deepEqual(original, payload); } catch { return false; }
}

/**
 * サーバのセッションが期限で片づけられる時刻 (編集する人がいないとき: 最後の操作 + 期限の日数)。片づけられないなら null。
 * 日数は shared の値から出す (画面に固定の日数を書かない)
 */
export function legacySessionExpiresAt(lastActivityAt: string | null | undefined, hasEditor: boolean, ttlDays: number = EDIT_SESSION_TTL_DAYS): string | null {
  if (hasEditor || !lastActivityAt) return null;
  const t = Date.parse(lastActivityAt);
  if (Number.isNaN(t)) return null;
  return new Date(t + ttlDays * 24 * 60 * 60 * 1000).toISOString();
}

function sourceLabel(s: LegacySource): string {
  if (s.kind === "local") return s.tab ? "別のタブの分" : "このブラウザの分";
  return "サーバの分";
}

/** 中身の印 (引き継ぎ済みを覚えるため)。JSON の文字列の FNV-1a (32 bit) と長さ。中身が読めなければ空の文字 */
export function legacyContentHash(payload: unknown): string {
  let json: string;
  try { json = JSON.stringify(payload) ?? ""; } catch { return ""; }
  let h = 0x811c9dc5;
  for (let i = 0; i < json.length; i++) { h ^= json.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return `${h.toString(16)}:${json.length}`;
}

/**
 * 続きを作ったあとに、保存してある内容 (原本) が変わったか。前の版の下書きは、開いたときの原本の更新日時 (`updatedAt`) を
 * 持っているので、今の原本の更新日時と比べる。分からなければ null (知らせない)。変わっていれば、続ける前に知らせる
 */
export function legacyBaseChanged(original: unknown, payload: unknown): { draftBase: string; current: string } | null {
  if (!isRec(original) || !isRec(payload)) return null;
  const a = payload.updatedAt, b = original.updatedAt;
  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return null;
  return a === b ? null : { draftBase: a, current: b };
}

function candidateLabel(sources: ReadonlyArray<LegacySource>): string {
  const pages = [...new Set(sources.map((s) => s.page))];
  const base = pages.length > 1 && pages.every((p) => p !== "unknown")
    ? "デザインと項目定義の続き"
    : pages[0] === "unknown" ? "どのページか分からない続き" : `${legacyPageName(pages[0])}の続き`;
  // 同じページの 2 つの中身が違うときだけ、どちらの分かを書く (呼び出し側で、同じページの候補が 2 つ以上あるときに付ける)
  return base;
}

/**
 * 前の版の続きを数える (仕様 4.4 の「続きの数え方」)。並びは、最後の操作の新しい順・時刻の分からない候補は最後
 * (その中は変えた所の多い順)
 */
export function collectLegacyCandidates(input: LegacyInput): LegacyResult {
  const { original } = input;
  const raw: Array<{ source: LegacySource; payload: unknown }> = [];
  if (input.localLayout != null) raw.push({ source: { kind: "local", page: "layout" }, payload: input.localLayout });
  if (input.localItems != null) raw.push({ source: { kind: "local", page: "items" }, payload: input.localItems });
  for (const o of input.localOthers ?? []) if (o.payload != null) raw.push({ source: { kind: "local", page: o.page, tab: o.tab }, payload: o.payload });
  for (const s of input.sessions) {
    raw.push({
      source: { kind: "session", page: legacyPageOfOrigin(s.origin), sessionId: s.id, lastActivityAt: s.lastActivityAt ?? null, expiresAt: legacySessionExpiresAt(s.lastActivityAt, s.hasEditor) },
      payload: s.payload,
    });
  }
  const sameAsOrig: LegacySource[] = [];
  const groups: Array<{ sources: LegacySource[]; payload: unknown | null; comparable: boolean }> = [];
  for (const r of raw) {
    // サーバのセッションに中身が届いていなければ、比べられない (違うとみなす)
    const comparable = r.payload != null && original != null;
    if (comparable && sameAsOriginal(original, r.payload)) { sameAsOrig.push(r.source); continue; }
    // 引き継ぎ済みの中身は出さない (前の版へ戻したときのために、新しい画面で保存するまで下書きは消さずに残す)
    if (r.payload != null && input.adopted?.has(legacyContentHash(r.payload))) continue;
    const g = comparable ? groups.find((x) => x.comparable && (() => { try { return deepEqual(x.payload, r.payload); } catch { return false; } })()) : undefined;
    if (g) g.sources.push(r.source);
    else groups.push({ sources: [r.source], payload: r.payload ?? null, comparable });
  }
  const candidates: LegacyCandidate[] = groups.map((g, i) => {
    const times = g.sources.flatMap((s) => (s.kind === "session" && s.lastActivityAt ? [s.lastActivityAt] : []));
    const last = times.length ? times.sort().at(-1)! : null;
    return {
      key: `c${i}:${g.sources.map((s) => (s.kind === "local" ? `local-${s.page}${s.tab ? `-${s.tab}` : ""}` : `session-${s.sessionId}`)).join("+")}`,
      sources: g.sources,
      payload: g.payload,
      lastActivityAt: last,
      changes: g.comparable ? legacyChanges(original, g.payload) : null,
      label: candidateLabel(g.sources),
    };
  });
  // 同じ名前の候補が 2 つ以上あれば、どちらの分かを書く
  const baseLabels = candidates.map((c) => c.label);
  for (const c of candidates) {
    if (baseLabels.filter((l) => l === c.label).length > 1) {
      const kinds = [...new Set(c.sources.map(sourceLabel))];
      c.label = `${c.label} (${kinds.join("・")})`;
    }
  }
  candidates.sort((a, b) => {
    if (a.lastActivityAt && b.lastActivityAt) return a.lastActivityAt < b.lastActivityAt ? 1 : a.lastActivityAt > b.lastActivityAt ? -1 : 0;
    if (a.lastActivityAt) return -1;
    if (b.lastActivityAt) return 1;
    return (legacyChangeCount(b.changes) ?? -1) - (legacyChangeCount(a.changes) ?? -1);
  });
  return { candidates, sameAsOriginal: sameAsOrig };
}

/** 2 つ以上の候補で同じ項目・部品を変えているもの (窓に「同じ所を 2 つの続きで変えています」と出す) */
export function overlappingChanges(candidates: ReadonlyArray<LegacyCandidate>, itemLabel: (id: string) => string = (id) => id): string[] {
  const seenItems = new Map<string, number>();
  const seenNodes = new Map<string, number>();
  for (const c of candidates) {
    for (const id of new Set(c.changes?.items ?? [])) if (!id.startsWith("(")) seenItems.set(id, (seenItems.get(id) ?? 0) + 1);
    for (const id of new Set(c.changes?.nodes ?? [])) if (!id.startsWith("(")) seenNodes.set(id, (seenNodes.get(id) ?? 0) + 1);
  }
  return [
    ...[...seenItems].filter(([, n]) => n > 1).map(([id]) => `項目『${itemLabel(id)}』`),
    ...[...seenNodes].filter(([, n]) => n > 1).map(([id]) => `部品『${id}』`),
  ];
}

/**
 * 選ばなかった候補のうち、中身がサーバのセッションにだけあるものを、このブラウザの古い下書きの名前に写すか (仕様 4.4 の「消える前に守る道」)。
 * 写す先 (ページ) を返す。写さない (ブラウザの分を持つ・同じ名前の別の中身がある) ときは null。
 * `localByPage` は、このブラウザの古い下書きの今の中身 (無ければ null)
 */
export function copyTargetForUnchosen(c: LegacyCandidate, localByPage: { layout: unknown | null; items: unknown | null }): "layout" | "items" | null {
  if (c.payload == null || c.sources.some((s) => s.kind === "local")) return null;
  const known = c.sources.map((s) => s.page).filter((p): p is "layout" | "items" => p !== "unknown");
  // どのページか分からない続きは、空いている方の名前に写す (デザイン → 項目定義の順)
  const pages: Array<"layout" | "items"> = known.length ? known : ["layout", "items"];
  for (const p of pages) {
    const cur = localByPage[p];
    if (cur == null) return p;
    try { if (deepEqual(cur, c.payload)) return null; } catch { /* 比べられない: 写さない */ }
  }
  return null;
}
