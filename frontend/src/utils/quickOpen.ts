/**
 * クイックオープン (Ctrl+K) の検索。画面・テーブル・処理フローなどを ID・名前・物理名・URL から
 * 1 つの検索ボックスで探して開くための、候補の組み立てと並べ替え (画面に依存しない純関数)。
 */

export type QuickOpenKind =
  | "screen" | "screen-items" | "table" | "process-flow" | "business-flow" | "report"
  | "sequence" | "view" | "view-definition" | "page-layout" | "gadget" | "generic-definition" | "page" | "create";

export const QUICK_OPEN_KIND_LABELS: Record<QuickOpenKind, string> = {
  "screen": "画面",
  "screen-items": "画面項目",
  "table": "テーブル",
  "process-flow": "処理フロー",
  "business-flow": "業務フロー",
  "report": "帳票",
  "sequence": "シーケンス",
  "view": "ビュー",
  "view-definition": "ビュー定義",
  "page-layout": "ページレイアウト",
  "gadget": "ガジェット",
  "generic-definition": "汎用定義",
  "page": "ページ",
  "create": "新規作成",
};

export const QUICK_OPEN_KIND_ICONS: Record<QuickOpenKind, string> = {
  "screen": "bi-window",
  "screen-items": "bi-ui-checks",
  "table": "bi-table",
  "process-flow": "bi-lightning",
  "business-flow": "bi-diagram-2",
  "report": "bi-file-earmark-text",
  "sequence": "bi-arrow-repeat",
  "view": "bi-eye",
  "view-definition": "bi-layout-text-window",
  "page-layout": "bi-layout-wtf",
  "gadget": "bi-puzzle",
  "generic-definition": "bi-collection",
  "page": "bi-compass",
  "create": "bi-plus-circle",
};

export interface QuickOpenEntry {
  /** 一意キー (kind:id) */
  key: string;
  kind: QuickOpenKind;
  id: string;
  /** 主な表示名 */
  label: string;
  /** 補足 (ID や物理名など。検索の対象にもなる) */
  hints: string[];
  /** ワークスペース配下の route (`/screen/design/x`) */
  route: string;
  /** 同点のときの並び (小さいほど先) */
  order: number;
}

export interface QuickOpenSources {
  screens?: { id: string; name: string; path?: string }[];
  tables?: { id: string; name: string; physicalName?: string }[];
  processFlows?: { id: string; name: string }[];
  businessFlows?: { id: string; name: string }[];
  reports?: { id: string; name: string }[];
  sequences?: { id: string; name: string; physicalName?: string }[];
  views?: { id: string; name: string; physicalName?: string }[];
  viewDefinitions?: { id: string; name: string }[];
  pageLayouts?: { id: string; name: string }[];
  gadgets?: { id: string; name: string }[];
  pages?: { id: string; label: string; route: string }[];
}

/**
 * 種類の絞り込みの接頭辞 (UI 改善提案 続編 第 6 弾 #115): `t:` で始めると、その種類だけを探す (例: `t:注文` = テーブルだけ)。
 * 接頭辞は 1 文字 + コロン (全角コロンも可)。表に無い 1 文字は、ふつうの検索語として扱う。
 */
export const QUICK_OPEN_PREFIXES: Array<{ prefix: string; label: string; kinds: QuickOpenKind[] }> = [
  { prefix: "s", label: "画面", kinds: ["screen"] },
  { prefix: "i", label: "画面項目", kinds: ["screen-items"] },
  { prefix: "t", label: "テーブル", kinds: ["table"] },
  { prefix: "f", label: "処理フロー", kinds: ["process-flow"] },
  { prefix: "b", label: "業務フロー", kinds: ["business-flow"] },
  { prefix: "r", label: "帳票", kinds: ["report"] },
  { prefix: "q", label: "シーケンス", kinds: ["sequence"] },
  { prefix: "v", label: "ビュー・ビュー定義", kinds: ["view", "view-definition"] },
  { prefix: "p", label: "ページレイアウト", kinds: ["page-layout"] },
  { prefix: "g", label: "ガジェット", kinds: ["gadget"] },
  { prefix: "d", label: "汎用定義", kinds: ["generic-definition"] },
];

/** 先頭の `x:` を、種類の絞り込みと残りの検索語に分ける。接頭辞が無ければ kinds は null */
export function parseKindPrefix(query: string): { kinds: QuickOpenKind[] | null; label: string | null; rest: string } {
  const m = /^\s*([A-Za-z])[:：]\s*(.*)$/s.exec(query);
  const hit = m ? QUICK_OPEN_PREFIXES.find((p) => p.prefix === m[1].toLowerCase()) : undefined;
  return hit ? { kinds: hit.kinds, label: hit.label, rest: m![2] } : { kinds: null, label: null, rest: query };
}

/** 比較用に正規化する (全角半角・大文字小文字・ひらがな/カタカナの差を無視) */
export function normalizeQuery(s: string): string {
  return s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[ァ-ヶ]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60));
}

/** 文字ごとに 1 対 1 で正規化する (位置がずれない)。1 文字が複数文字になる場合は、小文字にするだけにする */
function foldPerChar(text: string): string {
  let out = "";
  for (const ch of text) {
    const n = normalizeQuery(ch);
    out += n.length === ch.length ? n : ch.toLowerCase();
  }
  return out;
}

export interface HighlightSegment { text: string; hit: boolean }

/** 本文の一致の抜粋で、検索語に合う部分を目立たせるための区切り。全角半角・大文字小文字・ひらがな / カタカナの違いは無視する */
export function highlightSegments(text: string, query: string): HighlightSegment[] {
  const tokens = normalizeQuery(query).split(/\s+/).filter(Boolean);
  if (!text || tokens.length === 0) return [{ text, hit: false }];
  const folded = foldPerChar(text);
  if (folded.length !== text.length) return [{ text, hit: false }];
  const marks = new Array<boolean>(text.length).fill(false);
  for (const t of tokens) {
    for (let at = folded.indexOf(t); at >= 0; at = folded.indexOf(t, at + t.length)) for (let i = at; i < at + t.length; i++) marks[i] = true;
  }
  const out: HighlightSegment[] = [];
  for (let i = 0; i < text.length; i++) {
    const last = out[out.length - 1];
    if (last && last.hit === marks[i]) last.text += text[i]; else out.push({ text: text[i], hit: marks[i] });
  }
  return out;
}

/** 「新しく作る」: 一覧画面を開き、追加ダイアログを出す (id は useQuickCreate の kind) */
export const QUICK_CREATE_ACTIONS: Array<{ id: string; label: string; route: string }> = [
  { id: "screen", label: "画面", route: "/screen/list" },
  { id: "table", label: "テーブル", route: "/table/list" },
  { id: "process-flow", label: "処理フロー", route: "/process-flow/list" },
  { id: "business-flow", label: "業務フロー", route: "/business-flow/list" },
  { id: "report", label: "帳票", route: "/report/list" },
  { id: "sequence", label: "シーケンス", route: "/sequence/list" },
  { id: "view", label: "DB ビュー", route: "/view/list" },
  { id: "view-definition", label: "ビュー定義", route: "/view-definition/list" },
  { id: "page-layout", label: "ページレイアウト", route: "/page-layout/list" },
  { id: "gadget", label: "ガジェット", route: "/gadget/list" },
];

export function buildQuickOpenEntries(src: QuickOpenSources): QuickOpenEntry[] {
  const out: QuickOpenEntry[] = [];
  let order = 0;
  const add = (kind: QuickOpenKind, id: string, label: string, hints: (string | undefined)[], route: string) => {
    out.push({ key: `${kind}:${id}`, kind, id, label: label || id, hints: [id, ...hints].filter((h): h is string => !!h), route, order: order++ });
  };
  const enc = encodeURIComponent;
  for (const s of src.screens ?? []) {
    add("screen", s.id, s.name, [s.path], `/screen/design/${enc(s.id)}`);
  }
  for (const t of src.tables ?? []) add("table", t.id, t.name, [t.physicalName], `/table/edit/${enc(t.id)}`);
  for (const f of src.processFlows ?? []) add("process-flow", f.id, f.name, [], `/process-flow/edit/${enc(f.id)}`);
  for (const f of src.businessFlows ?? []) add("business-flow", f.id, f.name, [], `/business-flow/edit/${enc(f.id)}`);
  for (const r of src.reports ?? []) add("report", r.id, r.name, [], `/report/edit/${enc(r.id)}`);
  for (const s of src.sequences ?? []) add("sequence", s.id, s.name, [s.physicalName], `/sequence/edit/${enc(s.id)}`);
  for (const v of src.views ?? []) add("view", v.id, v.name, [v.physicalName], `/view/edit/${enc(v.id)}`);
  for (const v of src.viewDefinitions ?? []) add("view-definition", v.id, v.name, [], `/view-definition/edit/${enc(v.id)}`);
  for (const p of src.pageLayouts ?? []) add("page-layout", p.id, p.name, [], `/page-layout/edit/${enc(p.id)}`);
  for (const g of src.gadgets ?? []) add("gadget", g.id, g.name, [], `/screen/design/${enc(g.id)}`);
  // 画面項目は画面と対になるが、検索語がないときの一覧が画面で埋まらないよう後ろにまとめる
  for (const s of src.screens ?? []) add("screen-items", s.id, `${s.name} (表で見る)`, [s.name, "項目定義"], `/screen/items/${enc(s.id)}`);
  for (const p of src.pages ?? []) add("page", p.id, p.label, [], p.route);
  // 検索語がないときの一覧が埋まらないよう、いちばん後ろ。「新規」「作成」「追加」「new」で見つかる
  for (const c of QUICK_CREATE_ACTIONS) add("create", c.id, `${c.label}を新しく作る`, [c.label, "新規", "新規作成", "作成", "追加", "new", "create"], c.route);
  return out;
}

/** 1 語が 1 つの文字列にどれだけ合うか。0 = 合わない。大きいほどよく合う */
function scoreToken(token: string, text: string): number {
  if (!text) return 0;
  if (text === token) return 100;
  if (text.startsWith(token)) return 80;
  const at = text.indexOf(token);
  if (at >= 0) {
    // 単語の境界 (- _ . / 空白の直後) から始まるものを優先
    return /[-_./\s]/.test(text[at - 1] ?? "") ? 60 : 40;
  }
  return 0;
}

/** 文字が順番に含まれていれば合う (例: "ordcnf" → "order-confirm")。弱い一致 */
function isSubsequence(token: string, text: string): boolean {
  let i = 0;
  for (const ch of text) if (ch === token[i] && ++i === token.length) return true;
  return token.length === 0;
}

export interface QuickOpenHit { entry: QuickOpenEntry; score: number }

/**
 * 候補を検索語で絞り、よく合う順に返す。空白で区切った語はすべて合う必要がある (AND)。
 * 検索語が空なら、お気に入り (`favorites` = key) と最近開いたもの (`recent` = 新しい順の key) を先頭に、残りを並び順で limit 件返す。
 */
export function searchQuickOpen(entries: QuickOpenEntry[], query: string, limit = 50, recent: readonly string[] = [], favorites: readonly string[] = []): QuickOpenHit[] {
  const tokens = normalizeQuery(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    const byKey = new Map(entries.map((e) => [e.key, e]));
    // お気に入り (固定した順) → 最近開いた順。ガジェットと画面のどちらの印で固定していても、実在するほうを出す
    const head = [...favorites.map((k) => byKey.get(k) ?? byKey.get(equivalentKeysOf(k).find((x) => byKey.has(x)) ?? "")), ...recent.map((k) => byKey.get(k))]
      .filter((e, i, arr): e is QuickOpenEntry => !!e && arr.indexOf(e) === i);
    const seen = new Set(head.map((e) => e.key));
    return [...head, ...entries.filter((e) => !seen.has(e.key))].slice(0, limit).map((entry) => ({ entry, score: 0 }));
  }
  const hits: QuickOpenHit[] = [];
  for (const entry of entries) {
    const label = normalizeQuery(entry.label);
    const hints = entry.hints.map(normalizeQuery);
    const kindLabel = normalizeQuery(QUICK_OPEN_KIND_LABELS[entry.kind]);
    let total = 0;
    let ok = true;
    for (const token of tokens) {
      // 名前に合えば重み大、ID 等の補足は少し低く、種類名 ("テーブル" など) は絞り込みとして使う
      let best = Math.max(scoreToken(token, label) * 1.1, ...hints.map((h) => scoreToken(token, h)));
      if (best === 0) best = scoreToken(token, kindLabel) * 0.3;
      if (best === 0 && token.length >= 3 && hints.some((h) => isSubsequence(token, h))) best = 10;
      if (best === 0) { ok = false; break; }
      total += best;
    }
    if (ok) hits.push({ entry, score: total });
  }
  hits.sort((a, b) => b.score - a.score || a.entry.order - b.entry.order);
  return hits.slice(0, limit);
}

/** 本文検索 (backend の searchDesign) の 1 件 */
export interface ContentSearchHit {
  kind: "screen" | "table" | "process-flow" | "business-flow" | "report" | "sequence" | "view" | "view-definition" | "page-layout" | "generic-definition";
  /** 汎用定義は「種類/名前」 */
  id: string;
  name: string;
  matches: { where: string; text: string }[];
}

/** 本文の一致を表す候補 (一致した場所と文字列を `detail` に持つ) */
export interface QuickOpenContentEntry extends QuickOpenEntry {
  detail: string;
}

/** 設計の種類と ID から、開く画面の route (ワークスペースの下) */
export const CONTENT_ROUTES: Record<ContentSearchHit["kind"], (id: string) => string> = {
  "screen": (id) => `/screen/design/${encodeURIComponent(id)}`,
  "table": (id) => `/table/edit/${encodeURIComponent(id)}`,
  "process-flow": (id) => `/process-flow/edit/${encodeURIComponent(id)}`,
  "business-flow": (id) => `/business-flow/edit/${encodeURIComponent(id)}`,
  "report": (id) => `/report/edit/${encodeURIComponent(id)}`,
  "sequence": (id) => `/sequence/edit/${encodeURIComponent(id)}`,
  "view": (id) => `/view/edit/${encodeURIComponent(id)}`,
  "view-definition": (id) => `/view-definition/edit/${encodeURIComponent(id)}`,
  "page-layout": (id) => `/page-layout/edit/${encodeURIComponent(id)}`,
  "generic-definition": (id) => `/generic-definition/${id.split("/").map(encodeURIComponent).join("/")}`,
};

/**
 * 本文検索の結果を、候補の形にする。名前・ID の検索ですでに出ているもの (`exclude` の key) は除く。
 * key は名前検索の候補と同じ (kind:id) なので、「最近開いた」にも同じように載る。
 */
export function contentHitsToEntries(hits: readonly ContentSearchHit[], exclude: ReadonlySet<string> = new Set()): QuickOpenContentEntry[] {
  const out: QuickOpenContentEntry[] = [];
  hits.forEach((h, i) => {
    const key = `${h.kind}:${h.id}`;
    if (exclude.has(key) || h.matches.length === 0) return;
    const first = h.matches[0];
    const more = h.matches.length > 1 ? ` (ほか ${h.matches.length - 1} か所)` : "";
    out.push({ key, kind: h.kind, id: h.id, label: h.name, hints: [h.id], route: CONTENT_ROUTES[h.kind](h.id), order: 10000 + i, detail: `${first.where}: ${first.text}${more}` });
  });
  return out;
}

const RECENT_KEY = "harmony-quick-open-recent";
const RECENT_MAX = 10;

/** 最近開いたものの key (新しい順)。保存先が使えなくても動く */
export function loadRecentQuickOpen(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((k): k is string => typeof k === "string").slice(0, RECENT_MAX) : [];
  } catch { return []; }
}

/** お気に入りの key を、いまある候補に結びつける (固定した順)。候補が無いもの (削除・改名された) は entry が null */
export function resolveFavoriteEntries(entries: readonly QuickOpenEntry[], favorites: readonly string[]): Array<{ key: string; entry: QuickOpenEntry | null }> {
  const byKey = new Map(entries.map((e) => [e.key, e]));
  return favorites.map((key) => ({ key, entry: byKey.get(key) ?? byKey.get(equivalentKeysOf(key).find((k) => byKey.has(k)) ?? "") ?? null }));
}

/** 同じ設計を指す key (画面とガジェットは、同じタブで開く) */
function equivalentKeysOf(key: string): string[] {
  if (key.startsWith("screen:")) return [`gadget:${key.slice(7)}`];
  if (key.startsWith("gadget:")) return [`screen:${key.slice(7)}`];
  return [];
}

export function clearRecentQuickOpen(): void {
  try { localStorage.removeItem(RECENT_KEY); } catch { /* 消せなくても動作は妨げない */ }
}

/** コマンドパレットの操作 1 件 (実行の中身は components/quick-open/paletteCommands.ts) */
export interface SearchableCommand { id: string; label: string; keywords: string[] }

/** 検索語に合う操作を、よく合う順に返す。空白で区切った語はすべて合う必要がある。語が空なら、渡した順のまま */
export function searchCommands<T extends SearchableCommand>(commands: readonly T[], query: string, limit = 50): T[] {
  const tokens = normalizeQuery(query).split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return commands.slice(0, limit);
  const hits: Array<{ cmd: T; score: number; order: number }> = [];
  commands.forEach((cmd, order) => {
    const label = normalizeQuery(cmd.label);
    const keys = cmd.keywords.map(normalizeQuery);
    let total = 0;
    for (const token of tokens) {
      const best = Math.max(scoreToken(token, label) * 1.1, ...keys.map((k) => scoreToken(token, k)));
      if (best === 0) { total = 0; break; }
      total += best;
    }
    if (total > 0) hits.push({ cmd, score: total, order });
  });
  hits.sort((a, b) => b.score - a.score || a.order - b.order);
  return hits.slice(0, limit).map((h) => h.cmd);
}

export function rememberQuickOpen(key: string): void {
  try {
    const next = [key, ...loadRecentQuickOpen().filter((k) => k !== key)].slice(0, RECENT_MAX);
    localStorage.setItem(RECENT_KEY, JSON.stringify(next));
  } catch { /* 保存できなくても開く動作は妨げない */ }
}
