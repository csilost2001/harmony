/**
 * 直す前の版で作った画面の編集の続き (デザインと項目定義が別の画面だったころの下書き・セッション) を引き継ぐ (#1768 仕様 4.4)。
 *
 * - 開いたとき、このブラウザの古い 2 つの下書き (`draft-screen-layout-<ID>`・`draft-screen-items-<ID>`。このタブ・共有の欄と、
 *   別のブラウザのタブが書いた欄) と、自分の (見ているだけでない) Active な前の版のセッション (作ったページの印が `screen` でないもの)
 *   を集め、候補にまとめる (utils/legacyScreenDrafts.ts の collectLegacyCandidates)。まとめる前の 2 つのタブが別々に持っていた
 *   変更も、どちらも候補に出す (片方だけを自動で選ばない)
 * - 中身が原本と同じものだけ、黙って片づける (ほかは、新しい画面で保存が済むか、利用者が [捨てる] を押すまで消さない)
 * - 1 件: 続きの帯 [中身を見る] [続ける] [捨てる]。2 件以上: 自動では合わせず、どれを続けるかを選ぶ窓
 * - 続ける: その中身を新しい 1 つの編集の下書きに**写して** (古い下書きは消さない) 編集を始める。サーバの分があれば、そのセッションに
 *   入り直す。続けた中身には「引き継ぎ済み」の印を付け、次に開いたときに候補に出さない。前の版の画面へ戻しても、古い下書きは残る
 * - 続きを作ったあとに保存してある内容が変わっていたら、続ける前に知らせる (requestContinue)
 * - 新しい画面で保存が済んだら (onSaved)、引き継ぎ済みの中身の古い下書きと、同じ中身の前の版のセッションを片づける
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { mcpBridge } from "../../mcp/mcpBridge";
import { clearOtherTabDraft, clearTabDraft, listOtherTabDrafts, loadTabDraft, saveTabDraft } from "../../utils/draftStorage";
import { editSessionOrigin, ownEditSessions, rememberEditSessionOrigin, type LeftoverSession } from "../../utils/editSessionHints";
import {
  collectLegacyCandidates, copyTargetForUnchosen, isLegacyScreenOrigin, legacyBaseChanged, legacyContentHash,
  type LegacyCandidate, type LegacySource,
} from "../../utils/legacyScreenDrafts";
import { discardOne } from "../../hooks/useEditSession";
import { reportFailure } from "../../utils/failureToast";
import { showToast } from "../../utils/toast";

/** 1 つの編集の下書きの種類 (ハイフンの無い 1 語。仕様 4.2) */
export const SCREEN_EDITOR_DRAFT_KIND = "screenEditor";
/** 1 つの編集のセッションの、作ったページの印 */
export const SCREEN_EDITOR_ORIGIN = "screen";
/** 直す前の版の 2 つの下書きの種類 */
export const LEGACY_LAYOUT_DRAFT_KIND = "screen-layout";
export const LEGACY_ITEMS_DRAFT_KIND = "screen-items";

/** 新しい画面の保存していない変更があるときに、前の版の続きを続けられない理由 */
export const NEW_DRAFT_EXISTS_REASON = "この画面には、新しい画面で打った保存していない変更 (前回の編集の続き) があります。そちらを続けて保存するか、捨ててから、前の版の続きを続けられます (どちらも消さずに残しています)";

const kindOfPage = (page: "layout" | "items"): string => (page === "layout" ? LEGACY_LAYOUT_DRAFT_KIND : LEGACY_ITEMS_DRAFT_KIND);

type SessionRow = LeftoverSession & { id: string; lastActivityAt?: string };

/** 自分の (見ているだけでない) Active な、前の版のセッション */
export function legacyOwnSessions<T extends SessionRow>(sessions: ReadonlyArray<T>, me: string): T[] {
  return ownEditSessions(sessions, me).filter((s) => isLegacyScreenOrigin(editSessionOrigin(s.id)));
}

/** 続きの判断 (新しい形) から外すか: 自分の前の版のセッション (別に引き継ぐ) */
export function isOwnLegacySession(s: LeftoverSession, me: string): boolean {
  if (typeof s.id !== "string") return false;
  return legacyOwnSessions([s as SessionRow], me).length > 0;
}

function hasEditor(s: SessionRow): boolean {
  return Object.values(s.participants ?? {}).some((p) => (p as { role?: string }).role === "Edit");
}

// ── 引き継ぎ済みの印 (画面ごとの、中身の印の並び。新しい画面で保存が済んだら外す) ─────────────
const ADOPTED_KEY = "harmony.legacyScreenAdopted";

function readAdoptedAll(): Record<string, string[]> {
  try {
    const v = JSON.parse(localStorage.getItem(ADOPTED_KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, string[]> : {};
  } catch { return {}; }
}
function writeAdoptedAll(v: Record<string, string[]>): void {
  try { localStorage.setItem(ADOPTED_KEY, JSON.stringify(v)); } catch { /* 覚えられなければ、次に開いたときにまた候補に出る (消えはしない) */ }
}
/** この画面の、引き継ぎ済みの中身の印 */
export function adoptedLegacyHashes(screenId: string): Set<string> {
  return new Set(readAdoptedAll()[screenId] ?? []);
}
function addAdopted(screenId: string, hashes: string[]): void {
  const all = readAdoptedAll();
  all[screenId] = [...new Set([...(all[screenId] ?? []), ...hashes.filter(Boolean)])].slice(-20);
  writeAdoptedAll(all);
}
function clearAdopted(screenId: string): void {
  const all = readAdoptedAll();
  if (!(screenId in all)) return;
  delete all[screenId];
  writeAdoptedAll(all);
}

/** 別のブラウザのタブが書いた、前の版の下書き */
function otherLegacyDrafts(screenId: string, me: string): Array<{ page: "layout" | "items"; tab: string; payload: unknown }> {
  const out: Array<{ page: "layout" | "items"; tab: string; payload: unknown }> = [];
  for (const page of ["layout", "items"] as const) {
    // 共有の欄を別のタブが持っているときは `shared:<タブ>` で覚える (片づけるときに、共有の欄を消すため)
    for (const d of listOtherTabDrafts(kindOfPage(page), screenId, me)) out.push({ page, tab: d.source.type === "shared" ? `shared:${d.source.tab}` : d.source.tab, payload: d.content });
  }
  return out;
}

export interface UseLegacyScreenDraftsOptions {
  screenId: string;
  /** 原本の読み込みが済み、続きを数えてよいとき */
  enabled: boolean;
  /** 閲覧中か (続けるのは閲覧中だけ) */
  readonly: boolean;
  getOriginal: () => unknown | null;
  startEditing: () => Promise<void>;
  attach: (editSessionId: string) => Promise<void>;
  reset: () => Promise<void>;
}

export interface UseLegacyScreenDraftsResult {
  candidates: LegacyCandidate[];
  /** 選ぶ窓を出しているか */
  choosing: boolean;
  openChooser: () => void;
  closeChooser: () => void;
  /** 中身を見ている候補 */
  viewing: LegacyCandidate | null;
  setViewing: (c: LegacyCandidate | null) => void;
  /** 続ける (保存してある内容が、続きを作ったあとに変わっていれば、先に知らせる窓を出す) */
  requestContinue: (c: LegacyCandidate) => void;
  /** 知らせの窓に出している、続けようとした候補と、変わった原本の更新日時 */
  baseWarning: { candidate: LegacyCandidate; draftBase: string; current: string } | null;
  confirmBaseWarning: () => void;
  cancelBaseWarning: () => void;
  continueWith: (c: LegacyCandidate) => Promise<void>;
  discard: (c: LegacyCandidate) => Promise<void>;
  /** 新しい画面で保存が済んだ (引き継ぎ済みの古い下書きを片づける) */
  onSaved: () => Promise<void>;
  /**
   * 引き継いだ編集を、保存せずに捨てた (編集を終える・新しい形の続きを捨てる)。引き継ぎ済みの印を外し、前の版の下書きを
   * 候補に戻す (前の版の下書きは消していないので、もう一度続けるか捨てるかを選べる)
   */
  onDiscarded: () => void;
  /** 数え直す */
  refresh: () => void;
}

export function useLegacyScreenDrafts(opts: UseLegacyScreenDraftsOptions): UseLegacyScreenDraftsResult {
  const { screenId, enabled } = opts;
  const optsRef = useRef(opts);
  useEffect(() => { optsRef.current = opts; });
  const [candidates, setCandidates] = useState<LegacyCandidate[]>([]);
  const [choosing, setChoosing] = useState(false);
  const [viewing, setViewing] = useState<LegacyCandidate | null>(null);
  const [baseWarning, setBaseWarning] = useState<UseLegacyScreenDraftsResult["baseWarning"]>(null);
  const [tick, setTick] = useState(0);
  /** 選ぶ窓を自動で出したか (1 度だけ。[あとで決める] のあとは帯の [選ぶ] から) */
  const autoOpened = useRef(false);

  useEffect(() => {
    if (!enabled || !screenId) return;
    let cancelled = false;
    (async () => {
      for (let attempt = 0; attempt < 25 && !cancelled; attempt++) {
        try {
          const res = await mcpBridge.request("editSession.list", { resourceType: "screen-item", resourceId: screenId }) as { sessions?: SessionRow[] } | null;
          if (cancelled) return;
          const me = mcpBridge.getSessionId();
          const legacy = legacyOwnSessions(res?.sessions ?? [], me);
          const original = optsRef.current.getOriginal();
          const result = collectLegacyCandidates({
            original,
            localLayout: loadTabDraft<unknown>(LEGACY_LAYOUT_DRAFT_KIND, screenId, me),
            localItems: loadTabDraft<unknown>(LEGACY_ITEMS_DRAFT_KIND, screenId, me),
            localOthers: otherLegacyDrafts(screenId, me),
            adopted: adoptedLegacyHashes(screenId),
            sessions: legacy.map((s) => ({ id: s.id, origin: editSessionOrigin(s.id), payload: s.payload ?? null, lastActivityAt: s.lastActivityAt ?? null, hasEditor: hasEditor(s) })),
          });
          // 中身が原本と同じものは、片づける (中身が無いので知らせない。仕様 4.4 の 3・6)。別のタブの欄は、そのタブが開いているかもしれないので消さない
          for (const src of result.sameAsOriginal) {
            if (cancelled) return;
            if (src.kind === "local" && src.tab) continue;
            await removeSource(screenId, me, src).catch((e) => console.warn("[useLegacyScreenDrafts] 中身が同じ続きを片づけられませんでした", e));
          }
          if (cancelled) return;
          setCandidates(result.candidates);
          if (result.candidates.length >= 2 && optsRef.current.readonly && !autoOpened.current) {
            autoOpened.current = true;
            setChoosing(true);
          }
          return;
        } catch (err) {
          if (cancelled) return;
          const msg = String((err as Error)?.message ?? err);
          if (!msg.includes("WorkspaceUnset") && !msg.includes("workspace not")) {
            reportFailure(err, "前の版の編集の続きの確認");
            return;
          }
          await new Promise((r) => setTimeout(r, 200));
        }
      }
    })();
    return () => { cancelled = true; };
  }, [enabled, screenId, tick]);

  const refresh = useCallback(() => setTick((n) => n + 1), []);

  const continueWith = useCallback(async (c: LegacyCandidate) => {
    const o = optsRef.current;
    const me = mcpBridge.getSessionId();
    setChoosing(false);
    setViewing(null);
    setBaseWarning(null);
    if (c.payload == null) {
      showToast("この続きは中身を読めないため、続けられません (捨てずに残しています)", "error");
      return;
    }
    // 新しい画面の保存していない変更 (新しい形の下書き) があれば、上書きしない (黙って消さない。仕様 4.4)。
    // ふつうは [続ける] を押せない (ScreenEditor の continueDisabledReason) が、押せた道があっても、ここで止める
    const newDraft = loadTabDraft<unknown>(SCREEN_EDITOR_DRAFT_KIND, screenId, me);
    if (newDraft != null && legacyContentHash(newDraft) !== legacyContentHash(c.payload)) {
      showToast(NEW_DRAFT_EXISTS_REASON, "error");
      return;
    }
    // 1) 中身を新しい 1 つの編集の下書きに写す (編集を始めると読み込む。保存するまで原本は変わらない)。古い下書きは消さない
    saveTabDraft(SCREEN_EDITOR_DRAFT_KIND, screenId, me, c.payload);
    // 2) 中身がサーバにだけある候補 (選んだ方も、選ばなかった方も) は、このブラウザの古い下書きの名前に写す
    //    (期限で消えても、前の版の画面へ戻しても残る)。同じ名前に別の中身があれば写さない
    const others = candidates.filter((x) => x.key !== c.key);
    for (const x of [c, ...others]) {
      const target = copyTargetForUnchosen(x, {
        layout: loadTabDraft<unknown>(LEGACY_LAYOUT_DRAFT_KIND, screenId, me),
        items: loadTabDraft<unknown>(LEGACY_ITEMS_DRAFT_KIND, screenId, me),
      });
      if (target) saveTabDraft(kindOfPage(target), screenId, me, x.payload);
    }
    // 3) 続けた中身に「引き継ぎ済み」の印 (次に開いたときに候補に出さない。新しい画面で保存が済んだら古い下書きを片づける)
    addAdopted(screenId, [legacyContentHash(c.payload)]);
    // 4) サーバの分があれば、そのセッションに入り直す (新しい形の印を付ける)。同じ中身のほかのセッションは、保存が済むまで残す
    const keep = c.sources.find((s): s is Extract<LegacySource, { kind: "session" }> => s.kind === "session");
    try {
      if (keep) {
        rememberEditSessionOrigin(keep.sessionId, SCREEN_EDITOR_ORIGIN);
        await o.attach(keep.sessionId);
      } else {
        await o.startEditing();
      }
    } catch (e) {
      reportFailure(e, "前の版の編集の続き");
      return;
    }
    setCandidates(others);
    if (others.length > 0) showToast(`前の版の編集の続きを ${others.length} 個、消さずに残しています (帯の [選ぶ] から開けます)`, "info");
  }, [screenId, candidates]);

  const requestContinue = useCallback((c: LegacyCandidate) => {
    const changed = legacyBaseChanged(optsRef.current.getOriginal(), c.payload);
    if (changed) { setBaseWarning({ candidate: c, ...changed }); return; }
    void continueWith(c);
  }, [continueWith]);

  const discard = useCallback(async (c: LegacyCandidate) => {
    const me = mcpBridge.getSessionId();
    setChoosing(false);
    setViewing(null);
    try {
      for (const s of c.sources) await removeSource(screenId, me, s);
    } catch (e) {
      reportFailure(e, "前の版の編集の続きの破棄");
      return;
    }
    setCandidates((cs) => cs.filter((x) => x.key !== c.key));
    await optsRef.current.reset();
  }, [screenId]);

  const onSaved = useCallback(async () => {
    const adopted = adoptedLegacyHashes(screenId);
    if (adopted.size === 0) return;
    const me = mcpBridge.getSessionId();
    // 引き継いだ中身と同じ古い下書き (このタブ・共有の欄・別のタブの欄) を片づける。中身は保存で原本に入った
    for (const kind of [LEGACY_LAYOUT_DRAFT_KIND, LEGACY_ITEMS_DRAFT_KIND]) {
      const mine = loadTabDraft<unknown>(kind, screenId, me);
      if (mine != null && adopted.has(legacyContentHash(mine))) clearTabDraft(kind, screenId, me);
      for (const d of listOtherTabDrafts(kind, screenId, me)) if (adopted.has(legacyContentHash(d.content))) clearOtherTabDraft(kind, screenId, d.source);
    }
    // 同じ中身の、前の版の自分のセッションも閉じる
    try {
      const res = await mcpBridge.request("editSession.list", { resourceType: "screen-item", resourceId: screenId }) as { sessions?: SessionRow[] } | null;
      for (const s of legacyOwnSessions(res?.sessions ?? [], me)) {
        if (s.payload != null && adopted.has(legacyContentHash(s.payload))) await discardOne(s.id);
      }
    } catch (e) {
      console.warn("[useLegacyScreenDrafts] 引き継いだ前の版のセッションを閉じられませんでした (中身は保存済み)", e);
    }
    clearAdopted(screenId);
  }, [screenId]);

  const onDiscarded = useCallback(() => {
    if (adoptedLegacyHashes(screenId).size === 0) return;
    clearAdopted(screenId);
    setTick((n) => n + 1);
  }, [screenId]);

  return {
    candidates,
    choosing,
    openChooser: useCallback(() => setChoosing(true), []),
    closeChooser: useCallback(() => setChoosing(false), []),
    viewing,
    setViewing,
    requestContinue,
    baseWarning,
    confirmBaseWarning: useCallback(() => { if (baseWarning) void continueWith(baseWarning.candidate); }, [baseWarning, continueWith]),
    cancelBaseWarning: useCallback(() => setBaseWarning(null), []),
    continueWith,
    discard,
    onSaved,
    onDiscarded,
    refresh,
  };
}

async function removeSource(screenId: string, me: string, s: LegacySource): Promise<void> {
  if (s.kind === "local") {
    if (s.tab) clearOtherTabDraft(kindOfPage(s.page), screenId, s.tab.startsWith("shared:") ? { type: "shared", tab: s.tab.slice("shared:".length) } : { type: "tab", tab: s.tab });
    else clearTabDraft(kindOfPage(s.page), screenId, me);
  } else await discardOne(s.sessionId);
}
