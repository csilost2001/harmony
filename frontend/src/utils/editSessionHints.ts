/**
 * 編集セッションの一覧 (editSession.list) から、「前回の編集の続き (未保存の下書き)」を出すかを決める (ISSUE #1528)。
 * 出すのは、自分の Active なセッションに、**保存していない変更が残っているとき**だけ。
 * 保存したまま (編集中のまま) 残っている、同じ人の別のページのセッションは、続きではないので、出さない
 * (出すと、保存済みなのに「未保存の下書き」と出て、初めての人が迷う)。
 */
export interface SessionLike {
  state?: string;
  participants?: Record<string, unknown>;
  /** 変更のたびに増える番号 */
  sequence?: number;
  /** 保存の記録 (最後の保存の時点の sequence を持つ) */
  saveHistory?: Array<{ sequence?: number }>;
}

/** 保存していない変更があるか。番号が分からなければ、あるものとみなす (従来どおり確認を出す) */
export function hasUnsavedChanges(s: SessionLike): boolean {
  if (typeof s.sequence !== "number") return true;
  const last = s.saveHistory && s.saveHistory.length > 0 ? s.saveHistory[s.saveHistory.length - 1].sequence : 0;
  return s.sequence > (typeof last === "number" ? last : 0);
}

/**
 * 「前回の編集の続き」になる、自分のセッション (#1762)。11 の編集画面の窓を出す判断と、窓の「破棄して本体を読み込む」が
 * 同じものを見るように、ここにまとめる。
 * - Active で、自分が参加者として入っている
 * - 自分が**見ているだけ (role: View) ではない**。見ているだけのセッションは、ほかの人の編集なので、続きでもなく、捨てない
 * - origin を渡すページ (同じ資源を 2 つのページで別々に編集する、画面デザインと画面項目) では、そのページで作ったセッションだけ。
 *   どのページで作ったか分からないセッションは、もう片方のページの編集かもしれないので、選ばない (知らせなしに捨てない)
 */
export function ownEditSessions<T extends SessionLike & { id?: string }>(sessions: ReadonlyArray<T>, mySessionId: string, origin?: string): T[] {
  return sessions.filter((s) => {
    if (s.state !== "Active") return false;
    const me = s.participants?.[mySessionId];
    if (!me) return false;
    if ((me as { role?: string }).role === "View") return false;
    if (origin !== undefined && (typeof s.id !== "string" || editSessionOrigin(s.id) !== origin)) return false;
    return true;
  });
}

/** 自分の (見ているだけでない) Active なセッションのうち、保存していない変更が残っているものがあるか */
export function hasUnsavedOwnSession(sessions: ReadonlyArray<SessionLike & { id?: string }>, mySessionId: string, origin?: string): boolean {
  return ownEditSessions(sessions, mySessionId, origin).some(hasUnsavedChanges);
}

/**
 * 「前回の編集の続き」の窓を出すか、出すなら「破棄」を出してよいか (#1762)。
 * - このページのセッション (origin を渡さないページでは、自分の編集セッションすべて) に保存していない変更 → 窓を出し、破棄も出す
 * - どのページで作ったか分からないセッション (この直しの前に作った・sessionStorage が使えない) に保存していない変更 →
 *   黙って出さないのではなく、窓を出して「続ける」だけにする (もう片方のページの編集かもしれないので、ここでは捨てない)。
 *   編集セッションの一覧には「あなた が編集中」の行と「破棄」しか無く、続きを開く道が無いため
 * - もう片方のページで作ったと分かっているセッションは、そのページの窓に任せる (ここでは出さない)
 */
export function resumeChoice(sessions: ReadonlyArray<SessionLike & { id?: string }>, mySessionId: string, origin?: string): { show: boolean; canDiscard: boolean } {
  if (hasUnsavedOwnSession(sessions, mySessionId, origin)) return { show: true, canDiscard: true };
  if (origin === undefined) return { show: false, canDiscard: false };
  const unknown = ownEditSessions(sessions, mySessionId).some((s) => (typeof s.id !== "string" || editSessionOrigin(s.id) === undefined) && hasUnsavedChanges(s));
  return unknown ? { show: true, canDiscard: false } : { show: false, canDiscard: false };
}

// ── どのページで作ったセッションか (このタブだけで覚える) ─────────────────────────
// 自分のセッション ID (参加者の key) はタブごと (sessionStorage) なので、覚えるのも sessionStorage にする。読み込み直しても残る

const ORIGIN_KEY = "harmony.editSessionOrigins";
const ORIGIN_MAX = 200;

function readOrigins(): Array<[string, string]> {
  try {
    const raw = sessionStorage.getItem(ORIGIN_KEY);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((e): e is [string, string] => Array.isArray(e) && typeof e[0] === "string" && typeof e[1] === "string") : [];
  } catch { return []; }
}

/** セッションを作ったページを覚える (新しいものから ORIGIN_MAX 件) */
export function rememberEditSessionOrigin(editSessionId: string, origin: string): void {
  try {
    const next = [[editSessionId, origin] as [string, string], ...readOrigins().filter(([id]) => id !== editSessionId)].slice(0, ORIGIN_MAX);
    sessionStorage.setItem(ORIGIN_KEY, JSON.stringify(next));
  } catch { /* sessionStorage が使えない: 覚えない (origin を渡すページでは、どのセッションも選ばれず、捨てない側に倒れる) */ }
}

/** セッションを作ったページ。覚えていなければ undefined */
export function editSessionOrigin(editSessionId: string): string | undefined {
  return readOrigins().find(([id]) => id === editSessionId)?.[1];
}
