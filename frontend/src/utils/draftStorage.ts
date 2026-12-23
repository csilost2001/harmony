export function saveDraft<T>(kind: string, id: string, data: T): void {
  try {
    localStorage.setItem(`draft-${kind}-${id}`, JSON.stringify(data));
  } catch { /* ignore */ }
}

export function loadDraft<T>(kind: string, id: string): T | null {
  try {
    const raw = localStorage.getItem(`draft-${kind}-${id}`);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch { return null; }
}

export function clearDraft(kind: string, id: string): void {
  try {
    localStorage.removeItem(`draft-${kind}-${id}`);
    localStorage.removeItem(ownerKey(kind, id));
  } catch { /* ignore */ }
}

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
      const firstDash = rest.indexOf("-");
      if (firstDash < 0) continue;
      const kind = rest.slice(0, firstDash);
      const id = rest.slice(firstDash + 1);
      const value = localStorage.getItem(key) ?? "";
      out.push({ kind, id, key, size: value.length });
    }
  } catch { /* ignore */ }
  return out;
}

/** 指定 kind/id にドラフトが存在するか */
export function hasDraft(kind: string, id: string): boolean {
  try {
    return localStorage.getItem(`draft-${kind}-${id}`) !== null;
  } catch {
    return false;
  }
}

// ── タブごとの下書き (#1764) ─────────────────────────────────────────────────────────────
// 下書きの欄 (`draft-<kind>-<id>`) は、同じブラウザのタブで共有される。以前は、タブ B の保存・リセット・編集を終える・
// 打つ が、タブ A の編集中の下書きを消したり上書きしたりしていた。そこで、共有の欄に書いたタブ (参加者の ID) を覚え、
// - 共有の欄は、書いたタブ (持ち主) だけが書き換え・消す。持ち主が無い (この決まりの前の下書き) 欄は、だれのものでもあるとみなす
// - 持ち主でないタブは、自分の欄 (`harmony.tabDraft:<タブ>:<kind>:<id>`) に書く (一覧の「●」は共有の欄だけを見る)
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
    try { if (tab) localStorage.setItem(ownerKey(kind, id), tab); } catch { /* ignore */ }
    return;
  }
  try { localStorage.setItem(tabKey(kind, id, tab), JSON.stringify(data)); } catch { /* ignore */ }
}

/** このタブの下書き (共有の欄が別のタブのものなら、このタブの欄)。無ければ null */
export function loadTabDraft<T>(kind: string, id: string, tab: string): T | null {
  if (sharedDraftIsMine(kind, id, tab)) return loadDraft<T>(kind, id);
  try {
    const raw = localStorage.getItem(tabKey(kind, id, tab));
    return raw ? (JSON.parse(raw) as T) : null;
  } catch { return null; }
}

export function hasTabDraft(kind: string, id: string, tab: string): boolean {
  return loadTabDraft(kind, id, tab) !== null;
}

/** このタブの下書きを消す。共有の欄が別のタブのものなら、その欄は消さない (このタブの欄だけ) */
export function clearTabDraft(kind: string, id: string, tab: string): void {
  try { localStorage.removeItem(tabKey(kind, id, tab)); } catch { /* ignore */ }
  if (sharedDraftIsMine(kind, id, tab)) clearDraft(kind, id);
}

/** 共有の欄を、このタブが引き継ぐ (持ち主のタブが閉じたあとの続きを「続ける」とき) */
export function adoptSharedDraft(kind: string, id: string, tab: string): void {
  try { if (tab) localStorage.setItem(ownerKey(kind, id), tab); localStorage.removeItem(tabKey(kind, id, tab)); } catch { /* ignore */ }
}
