export function saveDraft<T>(kind: string, id: string, data: T): void {
  try {
    localStorage.setItem(`draft-${kind}-${id}`, JSON.stringify(data));
    if (TIMED_KINDS.has(kind)) rememberDraftSavedAt(kind, id);
  } catch { /* ignore */ }
}

// ── 下書きの時刻 (画面の設計を 1 つにまとめた画面の下書き。#1768 仕様 4.2) ─────────────────────
// 下書きの中身は時刻を持たないので、書くたびに時刻を別の名前に「種類/ID → 時刻」で残す (`draft-` で始めないので、一覧には数えない)。
// 前の版の続きを選ぶ窓が、最後の操作の順に並べるのに使う

const SAVED_AT_KEY = "harmony.draftSavedAt";
const SAVED_AT_MAX = 200;
/** 時刻を残す下書きの種類 */
const TIMED_KINDS: ReadonlySet<string> = new Set(["screenEditor"]);

function readSavedAt(): Record<string, string> {
  try {
    const v = JSON.parse(localStorage.getItem(SAVED_AT_KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, string> : {};
  } catch { return {}; }
}

function rememberDraftSavedAt(kind: string, id: string, at: string = new Date().toISOString()): void {
  try {
    const cur = readSavedAt();
    delete cur[`${kind}/${id}`];
    const entries = [[`${kind}/${id}`, at] as [string, string], ...Object.entries(cur)].slice(0, SAVED_AT_MAX);
    localStorage.setItem(SAVED_AT_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch { /* 記録できなくても、下書きは書けている */ }
}

/** 下書きを最後に書いた時刻 (残していなければ null) */
export function draftSavedAt(kind: string, id: string): string | null {
  return readSavedAt()[`${kind}/${id}`] ?? null;
}

export function loadDraft<T>(kind: string, id: string): T | null {
  try {
    const raw = localStorage.getItem(`draft-${kind}-${id}`);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch { return null; }
}

/**
 * この設計の下書きを、すべて捨てる (共有の欄と、どのタブの欄も)。利用者が「この下書きを破棄」を選んだとき
 * (ダッシュボードの保存していない下書き)。編集画面の中からは使わない (別のタブの編集中の下書きまで消すため。
 * clearSharedDraft / clearTabDraft を使う)
 */
export function clearDraft(kind: string, id: string): void {
  try {
    clearSharedDraft(kind, id);
    for (const k of listTabDraftKeys(kind, id)) localStorage.removeItem(k);
  } catch { /* ignore */ }
}

/** 共有の欄 (と持ち主) だけを捨てる。タブごとの欄は残す */
export function clearSharedDraft(kind: string, id: string): void {
  try {
    localStorage.removeItem(`draft-${kind}-${id}`);
    localStorage.removeItem(ownerKey(kind, id));
  } catch { /* ignore */ }
}

/** 種類にハイフンを含む、直す前の版の下書きの種類 (一覧で読み分ける。新しい種類にはハイフンを入れない) */
export const LEGACY_HYPHEN_KINDS: readonly string[] = ["screen-layout", "screen-items"];

export interface DraftMeta {
  kind: string;
  id: string;
  key: string;
  size: number;
}

/** localStorage 内の全ドラフトを列挙（Issue D ダッシュボードの未永続化ドラフトパネル等で使用） */
export function listAllDrafts(): DraftMeta[] {
  const out: DraftMeta[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith("draft-")) continue;
      // "draft-<kind>-<id>" の kind は単一セグメント (screen / table / processFlow 等、ハイフンなし)、
      // id 部分は EntityId (kebab-case でハイフン含む、RFC #1284 / #1332) または historical UUID のため、最初のハイフンで split
      const rest = key.slice("draft-".length);
      // 直す前の版の画面の 2 つの下書き (種類にハイフンがある `screen-layout` / `screen-items`) は、先に見分ける (#1768 仕様 4.2)。
      // 最初のハイフンで分けると、種類 `screen`・ID `layout-<ID>` と読み違える
      const legacy = LEGACY_HYPHEN_KINDS.find((k) => rest.startsWith(`${k}-`));
      const firstDash = legacy ? legacy.length : rest.indexOf("-");
      if (firstDash < 0) continue;
      const kind = rest.slice(0, firstDash);
      const id = rest.slice(firstDash + 1);
      const value = localStorage.getItem(key) ?? "";
      out.push({ kind, id, key, size: value.length });
    }
    // タブごとの欄の下書き (持ち主でないタブが書いたもの #1764) も数える。同じ設計の共有の欄があれば、1 件にまとめる
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      const parsed = key ? parseTabKey(key) : null;
      if (!key || !parsed) continue;
      const size = (localStorage.getItem(key) ?? "").length;
      const same = out.find((d) => d.key === `draft-${parsed.kind}-${parsed.id}` || (d.kind === parsed.kind && d.id === parsed.id));
      if (same) same.size += size;
      else out.push({ kind: parsed.kind, id: parsed.id, key, size });
    }
  } catch { /* ignore */ }
  return out;
}

/** 指定 kind/id にドラフトが存在するか (共有の欄か、どれかのタブの欄 #1764。エラーの画面が使う。一覧の「●」は、これでなくサーバの編集セッション useDraftRegistry を見る) */
export function hasDraft(kind: string, id: string): boolean {
  try {
    if (localStorage.getItem(`draft-${kind}-${id}`) !== null) return true;
    return listTabDraftKeys(kind, id).length > 0;
  } catch {
    return false;
  }
}

// ── タブごとの下書き (#1764) ─────────────────────────────────────────────────────────────
// 下書きの欄 (`draft-<kind>-<id>`) は、同じブラウザのタブで共有される。以前は、タブ B の保存・リセット・編集を終える・
// 打つ が、タブ A の編集中の下書きを消したり上書きしたりしていた。そこで、共有の欄に書いたタブ (参加者の ID) を覚え、
// - 共有の欄は、書いたタブ (持ち主) だけが書き換え・消す。持ち主が無い (この決まりの前の下書き) 欄は、だれのものでもあるとみなす
// - 持ち主でないタブは、自分の欄 (`harmony.tabDraft:<タブ>:<kind>:<id>`) に書く (ダッシュボードの「保存していない下書き」は、どちらの欄も数える)
// 持ち主のタブが閉じたあとの共有の欄は「前回の編集の続き」で扱い、「続ける」で持ち主を引き継ぐ (adoptSharedDraft)。
// 「捨てる」(確認つき) と、ダッシュボードの下書きの片づけ (clearDraft) は、持ち主に関係なく消す (利用者が選んだもの)

const OWNER_PREFIX = "harmony.draftOwner:";
const TAB_PREFIX = "harmony.tabDraft:";
function ownerKey(kind: string, id: string): string { return `${OWNER_PREFIX}${kind}:${id}`; }
function tabKey(kind: string, id: string, tab: string): string { return `${TAB_PREFIX}${tab}:${kind}:${id}`; }

/** 共有の下書きの欄の持ち主 (書いたタブの参加者の ID)。無ければ null */
export function draftOwner(kind: string, id: string): string | null {
  try { return localStorage.getItem(ownerKey(kind, id)); } catch { return null; }
}

/** 共有の欄を、このタブが使ってよいか (持ち主がこのタブか、持ち主が無い) */
export function sharedDraftIsMine(kind: string, id: string, tab: string): boolean {
  const owner = draftOwner(kind, id);
  return owner == null || owner === tab;
}

/** このタブの下書きを書く。共有の欄が別のタブのものなら、このタブの欄に書く */
export function saveTabDraft<T>(kind: string, id: string, tab: string, data: T): void {
  if (sharedDraftIsMine(kind, id, tab)) {
    saveDraft(kind, id, data);
    try {
      if (tab) localStorage.setItem(ownerKey(kind, id), tab);
      // 共有の欄に書いたら、このタブが前に書いたタブの欄 (古い中身) は消す。残すと、閉じたあとに古い中身が続きとして出る
      if (tab) localStorage.removeItem(tabKey(kind, id, tab));
    } catch { /* ignore */ }
    return;
  }
  try { localStorage.setItem(tabKey(kind, id, tab), JSON.stringify(data)); } catch { /* ignore */ }
}

/**
 * このタブの下書き。無ければ null。
 * このタブの欄があればそれ (このタブが最後に書いた中身。共有の欄に書くときは、この欄を消すので、残っていれば新しい方)。
 * 無ければ、共有の欄がこのタブのもの (持ち主がこのタブか、持ち主が無い) ならその欄
 */
export function loadTabDraft<T>(kind: string, id: string, tab: string): T | null {
  try {
    const raw = tab ? localStorage.getItem(tabKey(kind, id, tab)) : null;
    if (raw) return JSON.parse(raw) as T;
  } catch { /* 読めなければ共有の欄を見る */ }
  return sharedDraftIsMine(kind, id, tab) ? loadDraft<T>(kind, id) : null;
}

export function hasTabDraft(kind: string, id: string, tab: string): boolean {
  return loadTabDraft(kind, id, tab) !== null;
}

/** このタブの下書きを消す。共有の欄が別のタブのものなら、その欄は消さない (このタブの欄だけ) */
export function clearTabDraft(kind: string, id: string, tab: string): void {
  try { localStorage.removeItem(tabKey(kind, id, tab)); } catch { /* ignore */ }
  if (sharedDraftIsMine(kind, id, tab)) clearSharedDraft(kind, id);
}

/** 共有の欄を、このタブが引き継ぐ (持ち主のタブが閉じたあとの続きを「続ける」とき) */
export function adoptSharedDraft(kind: string, id: string, tab: string): void {
  try { if (tab) localStorage.setItem(ownerKey(kind, id), tab); localStorage.removeItem(tabKey(kind, id, tab)); } catch { /* ignore */ }
}

function parseTabKey(key: string): { tab: string; kind: string; id: string } | null {
  if (!key.startsWith(TAB_PREFIX)) return null;
  const rest = key.slice(TAB_PREFIX.length);
  const a = rest.indexOf(":");
  const b = a < 0 ? -1 : rest.indexOf(":", a + 1);
  if (a <= 0 || b < 0) return null;
  return { tab: rest.slice(0, a), kind: rest.slice(a + 1, b), id: rest.slice(b + 1) };
}

function listTabDraftKeys(kind: string, id: string): string[] {
  const out: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      const p = key ? parseTabKey(key) : null;
      if (key && p && p.kind === kind && p.id === id) out.push(key);
    }
  } catch { /* ignore */ }
  return out;
}

/** 別のタブが書いた下書き (共有の欄は持ち主が別のタブのとき・タブごとの欄は別のタブのもの)。書いたタブの ID つき */
export type OtherTabDraftSource = { type: "shared"; tab: string } | { type: "tab"; tab: string };
export function listOtherTabDrafts(kind: string, id: string, me: string): Array<{ source: OtherTabDraftSource; content: unknown }> {
  const out: Array<{ source: OtherTabDraftSource; content: unknown }> = [];
  const owner = draftOwner(kind, id);
  if (owner && owner !== me) {
    const shared = loadDraft<unknown>(kind, id);
    if (shared != null) out.push({ source: { type: "shared", tab: owner }, content: shared });
  }
  for (const key of listTabDraftKeys(kind, id)) {
    const p = parseTabKey(key)!;
    if (p.tab === me) continue;
    try {
      const raw = localStorage.getItem(key);
      if (raw) out.push({ source: { type: "tab", tab: p.tab }, content: JSON.parse(raw) });
    } catch { /* 読めない欄は飛ばす */ }
  }
  return out;
}

/** 別のタブの下書きを、このタブが引き継ぐ (閉じたタブの続きを「続ける」とき) */
export function adoptOtherTabDraft(kind: string, id: string, me: string, source: OtherTabDraftSource): void {
  if (source.type === "shared") { adoptSharedDraft(kind, id, me); return; }
  try {
    const raw = localStorage.getItem(tabKey(kind, id, source.tab));
    if (raw == null) return;
    saveTabDraft(kind, id, me, JSON.parse(raw));
    localStorage.removeItem(tabKey(kind, id, source.tab));
  } catch { /* ignore */ }
}

/** 別のタブの下書きを捨てる (閉じたタブの続きを、利用者が「捨てる」と選んだとき) */
export function clearOtherTabDraft(kind: string, id: string, source: OtherTabDraftSource): void {
  if (source.type === "shared") { clearSharedDraft(kind, id); return; }
  try { localStorage.removeItem(tabKey(kind, id, source.tab)); } catch { /* ignore */ }
}
