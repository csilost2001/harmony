import { deepEqual, diffJson } from "./jsonDiff";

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

// ── 「前回の編集の続き」を、中身で決める (#1764) ─────────────────────────────────────


/** 続きの判断に使うセッション (一覧の 1 行) */
export type LeftoverSession = SessionLike & { id?: string; payload?: unknown };

/** 続きの判断 */
export type LeftoverJudgement =
  /** 続きは無い */
  | { kind: "none" }
  /**
   * 中身が原本と同じ (保存して、編集を終えずに閉じた など)。窓も帯も出さない。
   * discardIds の自分のセッションは閉じてよく、このブラウザの下書き (localDraftSame) は捨ててよい
   */
  | { kind: "same"; discardIds: string[]; localDraftSame: boolean }
  /**
   * 原本と違う、または比べられない (違うとみなす)。帯で「保存していない変更が N 件」と [続ける] [捨てる] を出す。
   * count は分からなければ null。canDiscard が false のとき (どのページで作ったか分からないセッションだけ) は「続ける」だけ。
   * resumeSessionId は、このブラウザの下書きが無く、サーバの下書きだけが違うときの、そのセッション (続けるときに、その中身を読む)
   */
  | {
    kind: "different"; count: number | null; canDiscard: boolean; resumeSessionId?: string; sessionIds: string[];
    /**
     * このブラウザの下書きとサーバの下書き (このセッション) の両方があり、中身が違う (#1764 の条件)。
     * 「続ける」は、このブラウザの下書きを使い、そのことと、サーバの下書きを消さずに残していることを知らせる
     */
    otherDraftSessionId?: string;
  };

type Compare = { kind: "same" } | { kind: "different"; count: number } | { kind: "unknown" };

function compareWithOriginal(content: unknown, original: unknown | null): Compare {
  if (original == null) return { kind: "unknown" };
  try {
    if (deepEqual(content, original)) return { kind: "same" };
    return { kind: "different", count: Math.max(1, diffJson(original, content).length) };
  } catch {
    return { kind: "unknown" };
  }
}

function safeEqual(a: unknown, b: unknown): boolean {
  try { return deepEqual(a, b); } catch { return false; }
}

/** セッションの中身 (サーバの下書き) を原本と比べる。下書きを 1 度も送っていなければ、変更は無い */
function compareSession(s: LeftoverSession, original: unknown | null): Compare {
  if (s.payload == null) return hasUnsavedChanges(s) ? { kind: "unknown" } : { kind: "same" };
  return compareWithOriginal(s.payload, original);
}

/**
 * 開いたページに残っている「前回の編集の続き」を、中身で判断する (#1764)。
 * - 比べるのは、自分の (見ているだけでない) Active なセッションの中身 (サーバの下書き) と、このブラウザの下書き。どちらも原本と比べる
 * - すべて原本と同じなら "same" (窓も帯も出さない)。1 つでも違えば "different"。原本を読めていない・比べられないときは違うとみなす
 * - origin を渡すページ (画面デザイン / 画面項目) では、どのページで作ったか分からないセッションに違う中身があれば、
 *   「続ける」だけの "different" (ここでは捨てない)。そのセッションは "same" でも閉じない
 * - サーバの番号 (sequence) だけでは決めない (処理フローの右の欄など、変更が保存の直前まで届かない画面があるため)。
 *   中身が届いていない変更は、このブラウザの下書きで見る
 */
export function judgeLeftover(input: {
  sessions: ReadonlyArray<LeftoverSession>;
  mySessionId: string;
  origin?: string;
  /** 読み込んだ原本 (読めていなければ null) */
  original: unknown | null;
  /** このブラウザの下書き (無ければ null) */
  localDraft: unknown | null;
  /**
   * このページで、まだ編集中のまま開いているセッション (アプリのタブを閉じずに、ほかのタブへ移った など)。
   * まだサーバにもブラウザの下書きにも届いていない変更 (処理フローの右の欄など) が残りうるので、比べられないとみなす (#1764 の条件)
   */
  liveSessionIds?: ReadonlySet<string>;
}): LeftoverJudgement {
  const { sessions, mySessionId, origin, original, localDraft } = input;
  const live = input.liveSessionIds;
  const own = ownEditSessions(sessions, mySessionId, origin);
  const unknownOrigin = origin === undefined ? [] : ownEditSessions(sessions, mySessionId)
    .filter((s) => (typeof s.id !== "string" || editSessionOrigin(s.id) === undefined) && hasUnsavedChanges(s));
  if (own.length === 0 && localDraft == null && unknownOrigin.length === 0) return { kind: "none" };

  const local = localDraft == null ? null : compareWithOriginal(localDraft, original);
  const ownResults = own.map((s) => ({ s, r: typeof s.id === "string" && live?.has(s.id) ? ({ kind: "unknown" } as Compare) : compareSession(s, original) }));
  const unknownResults = unknownOrigin.map((s) => ({ s, r: compareSession(s, original) }));
  const differs = (r: Compare | null) => r != null && r.kind !== "same";
  const countOf = (r: Compare): number | null => (r.kind === "different" ? r.count : null);

  const ownDiffer = ownResults.filter(({ r }) => differs(r));
  if (!differs(local) && ownDiffer.length === 0) {
    const unknownDiffer = unknownResults.filter(({ r }) => differs(r));
    if (unknownDiffer.length === 0) {
      return { kind: "same", discardIds: own.map((s) => s.id).filter((id): id is string => typeof id === "string"), localDraftSame: local != null };
    }
    return { kind: "different", count: countOf(unknownDiffer[0].r), canDiscard: false, sessionIds: [] };
  }
  const sessionIds = own.map((s) => s.id).filter((id): id is string => typeof id === "string");
  if (local && differs(local)) {
    // サーバの下書きも別の中身で残っていれば、その印を付ける (続けるときに、黙って片方を選ばない)
    const other = ownResults.find(({ s, r }) => r.kind === "different" && s.payload != null && !safeEqual(s.payload, localDraft));
    return {
      kind: "different", count: countOf(local), canDiscard: true, sessionIds,
      ...(other && typeof other.s.id === "string" ? { otherDraftSessionId: other.s.id } : {}),
    };
  }
  const first = ownDiffer[0];
  return {
    kind: "different",
    count: countOf(first.r),
    canDiscard: true,
    sessionIds,
    ...(typeof first.s.id === "string" && first.s.payload != null ? { resumeSessionId: first.s.id } : {}),
  };
}

/** 続きの帯の文 (#1764)。件数が分からないときは、件数を書かない */
export function resumeBannerText(count: number | null): string {
  return count == null ? "保存していない変更があります" : `保存していない変更が ${count} 件あります`;
}

// ── このページで編集中のまま開いているセッション (#1764 の条件) ─────────────────────────────
// アプリのタブを閉じずにほかのタブへ移ると、編集画面は閉じるが、編集は終わっていない。右の欄などの、まだサーバにも
// ブラウザの下書きにも届いていない変更が残りうるので、戻ったときの続きの判断で「比べられない」とみなす。
// 読み込み直すと消える (メモリだけ) ので、開き直したとき・タブを閉じたあとは、中身で比べられる

const liveEditing = new Set<string>();

export function markLiveEditing(editSessionId: string): void { liveEditing.add(editSessionId); }
export function releaseLiveEditing(editSessionId: string): void { liveEditing.delete(editSessionId); }
export function liveEditingSessionIds(): ReadonlySet<string> { return new Set(liveEditing); }
