/**
 * 画面の設計 (デザイン | 表で見る) の 1 つの編集 (#1768 仕様 docs/spec/screen-unified-editor.md 4.2)。
 *
 * 1 つの画面のタブに、文書 1 つ・サーバの編集セッション 1 つ (作ったページの印 `screen`)・ブラウザの下書き 1 つ
 * (`draft-screenEditor-<ID>`)・元に戻すの履歴 1 つ。デザインと表で見るは、この 1 つを受け取って描くだけで、
 * 自分ではセッションも文書も持たない。表示を切り替えてもセッションを作り直さないので、行き来で続き・上書きの窓は出ない。
 *
 * ここに置くもの: 編集セッション・文書・下書きの送り (300 ms 遅らせ、保存の直前に送り切る)・保存・編集を終える・
 * 前回の編集の続き (新しい形)・前の版の続きの引き継ぎ (4.4)・`?session=` の行き先 (2.7.1)・作成の窓から来たときの編集の開始・
 * 接続が戻ったときの下書きの送り直し・タブの変更ありの印。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
import { useResourceEditor } from "../../hooks/useResourceEditor";
import { useEditSession, type EditMode } from "../../hooks/useEditSession";
import { useSessionUrlSync } from "../../hooks/useSessionUrlSync";
import { useLeftoverDraft } from "../../hooks/useLeftoverDraft";
import { useResyncDraftOnReconnect } from "../../hooks/useResyncDraftOnReconnect";
import { mcpBridge } from "../../mcp/mcpBridge";
import { sendDraftUpdate } from "../../utils/draftUpdate";
import { loadScreenItems, saveScreenItems, type ScreenItemsDocument } from "../../store/screenItemsStore";
import { setDirty as setTabDirty, makeTabId } from "../../store/tabStore";
import { reportFailure } from "../../utils/failureToast";
import { showToast } from "../../utils/toast";
import { endEditingOrConfirm } from "../../utils/endEditing";
import { commitActiveField } from "./screenEditorView";
import { SCREEN_EDITOR_DRAFT_KIND, SCREEN_EDITOR_ORIGIN, isOwnLegacySession, useLegacyScreenDrafts } from "./useLegacyScreenDrafts";

export type ScreenEditorHost = ReturnType<typeof useScreenEditorHost>;

/** URL の道が、この画面の設計の道か (`/screen/design/<ID>` か `/screen/items/<ID>`) */
export function urlIsForScreen(pathname: string, screenId: string): boolean {
  const m = pathname.match(/\/screen\/(?:design|items)\/([^/?#]+)/);
  return !!m && decodeURIComponent(m[1]) === screenId;
}

/**
 * `?session=` の行き先 (仕様 2.7.1)。ブラウザなしで確かめられるよう、判断だけを分ける。
 * - 見つからない・終わったセッション: 開かずに知らせ、`?session=` を外す
 * - 自分の前の版のセッション (保存していない変更がありうる): 見る人としては入らず、前の版の続きの引き継ぎに任せる
 * - それ以外の Active なセッション: 見る人として入る (今と同じ)
 */
export function resolveSessionParam(
  sessionId: string,
  sessions: ReadonlyArray<{ id?: string; state?: string; participants?: Record<string, unknown> }>,
  me: string,
): { attach: true } | { attach: false; reason: "ended" | "own-legacy" } {
  const s = sessions.find((x) => x.id === sessionId);
  if (!s || s.state !== "Active") return { attach: false, reason: "ended" };
  if (isOwnLegacySession(s, me)) return { attach: false, reason: "own-legacy" };
  return { attach: true };
}

export interface UseScreenEditorHostOptions {
  screenId: string;
  isActive: boolean;
}

export function useScreenEditorHost({ screenId, isActive }: UseScreenEditorHostOptions) {
  const navigate = useNavigate();
  const { wsPath } = useWorkspacePath();
  const sessionId = mcpBridge.getSessionId();

  // ── ?session= の行き先 (仕様 2.7.1) ────────────────────────────────────
  const { syncSessionToUrl, initialEditSessionId, clearSessionFromUrl } = useSessionUrlSync({ resourceType: "screen-item", resourceId: screenId });
  // いつも開いておくデザインのタブのうち、URL が指す画面のタブだけが ?session= を使う (ほかの画面のタブは使わない)
  const urlSessionId = initialEditSessionId && urlIsForScreen(window.location.pathname, screenId) ? initialEditSessionId : undefined;
  const [attachSessionId, setAttachSessionId] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!urlSessionId) return;
    let alive = true;
    (async () => {
      const res = await mcpBridge.request("editSession.list", { resourceType: "screen-item", resourceId: screenId }) as { sessions?: Array<{ id?: string; state?: string; participants?: Record<string, unknown> }> } | null;
      if (!alive) return;
      const r = resolveSessionParam(urlSessionId, res?.sessions ?? [], mcpBridge.getSessionId());
      if (r.attach) { setAttachSessionId(urlSessionId); return; }
      clearSessionFromUrl();
      if (r.reason === "ended") showToast("この URL の編集セッションは終わっているか、別の画面のものです。保存してある内容を開きました", "info");
    })().catch((err) => reportFailure(err, "編集セッションの URL の確認"));
    return () => { alive = false; };
  }, [urlSessionId, screenId, clearSessionFromUrl]);

  const session = useEditSession({
    resourceType: "screen-item",
    resourceId: screenId,
    sessionId,
    editSessionId: attachSessionId,
    origin: SCREEN_EDITOR_ORIGIN,
  });
  const { editSession, mode, loading: sessionLoading, actions, attach, takeOver, saveConflict, onSaveConflictOverwrite, onSaveConflictCancel } = session;

  const editor = useResourceEditor<ScreenItemsDocument>({
    tabType: "design",
    mtimeKind: "screenEntity",
    draftKind: SCREEN_EDITOR_DRAFT_KIND,
    id: screenId,
    load: loadScreenItems,
    save: saveScreenItems,
    broadcastName: "screenItemsChanged",
    broadcastIdField: "screenId",
    enableUndoKeyboard: isActive,
    onNotFound: () => navigate(wsPath("/screen/list"), { replace: true }),
    viewerMode: mode.kind as "viewer" | "editing" | "readonly",
    viewerResourceType: "screen-item",
    viewerEditSessionId: editSession?.id,
    // 見る人として入ったら、編集中の人の途中の中身を出す (X-06。入ったあとの変更は知らせで届く)
    viewerPayload: mode.kind === "viewer" ? session.payload : undefined,
  });
  const { state: doc, baseline, isDirty, isSaving, beginSave, postSave, hasUnsavedChanges, handleReset, reload, update, updateSilent } = editor;

  const editable = mode.kind === "editing";
  const docRef = useRef<ScreenItemsDocument | null>(null);
  useEffect(() => { docRef.current = doc ?? null; }, [doc]);

  // ── 下書きの送り (どちらの表示の変更も、同じ 1 つの送り) ──────────────────
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const editSessionIdRef = useRef<string | undefined>(undefined);
  useEffect(() => { editSessionIdRef.current = editSession?.id; }, [editSession?.id]);
  const syncDraft = useCallback(() => {
    if (draftTimer.current) clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => {
      draftTimer.current = null;
      const id = editSessionIdRef.current;
      if (id && docRef.current) sendDraftUpdate(id, docRef.current).catch((err) => reportFailure(err, "下書きの保存"));
    }, 300);
  }, []);
  /** 遅らせている下書きの送りを取りやめる (呼び出し側が、すぐに送るとき) */
  const cancelDraftSync = useCallback(() => {
    if (draftTimer.current) { clearTimeout(draftTimer.current); draftTimer.current = null; }
  }, []);
  useEffect(() => () => { if (draftTimer.current) clearTimeout(draftTimer.current); }, []);

  // 接続が切れて戻ったとき、編集中の内容を下書きへ送り直す
  useResyncDraftOnReconnect(editable && !!editSession?.id, isDirty, () => {
    if (editSession?.id && docRef.current) sendDraftUpdate(editSession.id, docRef.current).catch((err) => reportFailure(err, "下書きの保存"));
  });

  /** 構造の変更 (元に戻すの履歴に 1 つ積む)。閲覧中は何もしない */
  const updateWithDraft = useCallback((fn: (d: ScreenItemsDocument) => void) => {
    if (!editable) return;
    update(fn);
    syncDraft();
  }, [editable, update, syncDraft]);
  /** 打っている間の変更 (欄を離れたときに commit で 1 つ積む) */
  const updateSilentWithDraft = useCallback((fn: (d: ScreenItemsDocument) => void) => {
    if (!editable) return;
    updateSilent(fn);
    syncDraft();
  }, [editable, updateSilent, syncDraft]);

  // ── 保存 / 編集を終える ─────────────────────────────────────────────────
  // 欄から出たときの処理のうち、終わるのを待つもの (項目 ID の改名は、参照を調べてから付け替える)。保存はこれを待つ
  const pendingCommits = useRef(new Set<Promise<unknown>>());
  const trackCommit = useCallback(<T,>(p: Promise<T>): Promise<T> => {
    pendingCommits.current.add(p);
    const done = () => { pendingCommits.current.delete(p); };
    p.then(done, done);
    return p;
  }, []);
  // 画面の更新が描き終わり、効果 (useEffect) まで済んだら解ける約束。編集の中身の控え (useResourceEditor の stateRef) は
  // 効果で更新されるので、欄から出たときの更新を保存の中身に含めるには、時間でなく、この描き終わりを待つ (timer だと、たまに間に合わない)
  const commitWaiters = useRef<Array<() => void>>([]);
  const [commitSeq, setCommitSeq] = useState(0);
  useEffect(() => {
    const waiters = commitWaiters.current;
    commitWaiters.current = [];
    for (const w of waiters) w();
  }, [commitSeq]);
  const waitForCommit = useCallback(() => new Promise<void>((resolve) => {
    commitWaiters.current.push(resolve);
    setCommitSeq((n) => n + 1);
  }), []);
  // 保存を止める理由 (改名の確認に答えていない など)。null なら止めない
  const saveBlockRef = useRef<string | null>(null);
  const blockSave = useCallback((reason: string | null) => { saveBlockRef.current = reason; }, []);

  /**
   * 欄から出たときの処理を、すべて済ませる (保存・表示の切り替え・表示を外す前に呼ぶ): 打ちかけの欄を確定させ (within の中に
   * フォーカスがあるときだけ。省略時はどこでも)、待つ処理 (項目 ID の改名の参照の確かめ) が済み、その更新が描き終わるまで待つ。
   * 済んだあと、止める理由 (改名の確認に答えていない など) があれば、その理由を返す (無ければ null)
   */
  const settleCommits = useCallback(async (within?: HTMLElement | null): Promise<string | null> => {
    const el = document.activeElement as HTMLElement | null;
    const blurred = !within || (el != null && within.contains(el)) ? commitActiveField() : false;
    if (blurred) await waitForCommit();
    if (pendingCommits.current.size > 0) {
      while (pendingCommits.current.size > 0) await Promise.allSettled([...pendingCommits.current]);
      await waitForCommit();
    }
    return saveBlockRef.current;
  }, [waitForCommit]);
  /** 止める理由 (改名の確認に答えていない など)。無ければ null */
  const blockReason = useCallback((): string | null => saveBlockRef.current, []);
  /** 待つ処理が残っているか */
  const hasPendingCommits = useCallback((): boolean => pendingCommits.current.size > 0, []);

  /** 引き継いだ編集を保存せずに捨てたときの後始末 (前の版の下書きを候補に戻す。下の legacy が入れる) */
  const onDiscardedRef = useRef<() => void>(() => undefined);
  /** 新しい画面で保存が済んだときの後始末 (引き継ぎ済みの前の版の下書きを片づける。下の legacy が入れる) */
  const onSavedRef = useRef<() => Promise<void>>(async () => undefined);
  /** 保存。応答までの間に打った変更は、保存済みと扱わない (#1764)。書けなかったら下書きと変更ありの印を残す (#1775) */
  const save = useCallback(async () => {
    if (!editable || isSaving) return;
    // 打ちかけの欄を確定させる (欄を離れたのと同じ。仕様 4.3)。確定の更新が描き終わるのを待ってから、保存する中身を覚える
    // (欄から出したとき・待つ処理があるときだけ待つ。打ちかけの欄が無ければ、すぐに保存する)
    const blocked = await settleCommits();
    if (blocked) { showToast(blocked, "info"); return; }
    if (draftTimer.current) { clearTimeout(draftTimer.current); draftTimer.current = null; }
    beginSave();
    if (editSession?.id && docRef.current) await sendDraftUpdate(editSession.id, docRef.current);
    const { conflicted, failed } = await actions.save();
    if (conflicted || failed) return;
    await postSave();
    await onSavedRef.current().catch((e) => console.warn("[useScreenEditorHost] 前の版の下書きの片づけに失敗 (中身は保存済み)", e));
  }, [editable, isSaving, editSession, actions, postSave, beginSave, settleCommits]);

  const [showDiscard, setShowDiscard] = useState(false);
  const [showForceRelease, setShowForceRelease] = useState(false);
  /** 編集を終える (破棄): セッションを閉じ、原本を読み直す */
  const endEditing = useCallback(async () => {
    setShowDiscard(false);
    // 遅らせている下書きの送りは止めない (破棄の後に走れば、破棄したセッションへは送らずに終える。utils/draftUpdate.ts #1701)
    await actions.discard();
    await reload();
    // 前の版の続きを引き継いだ編集を、保存せずに捨てたなら、引き継ぎ済みの印を外し、前の版の下書きを候補に戻す (仕様 4.4)
    onDiscardedRef.current();
  }, [actions, reload]);
  const requestEndEditing = useCallback(() => {
    void endEditingOrConfirm({ hasUnsavedChanges, isSaving: () => isSaving, end: endEditing, confirm: () => setShowDiscard(true) });
  }, [hasUnsavedChanges, isSaving, endEditing]);

  useEffect(() => {
    setTabDirty(makeTabId("design", screenId), isDirty);
  }, [screenId, isDirty]);

  // 一覧の作成の窓 (「作成して開く」) から来たときは、編集を始めた状態で開く (#1763。合図は sessionStorage)
  const autoEditRef = useRef<string | null>(null);
  useEffect(() => {
    if (sessionLoading || mode.kind !== "readonly" || autoEditRef.current === screenId) return;
    const key = `harmony-auto-edit:screen-layout:${screenId}`;
    let flagged = false;
    try { flagged = sessionStorage.getItem(key) === "1"; if (flagged) sessionStorage.removeItem(key); } catch { /* 使えなければ合図なし */ }
    if (!flagged) return;
    autoEditRef.current = screenId;
    actions.startEditing().catch((err) => reportFailure(err, "画面の編集開始"));
  }, [sessionLoading, mode.kind, screenId, actions]);

  // 前回の編集の続き (新しい形): 中身が原本と同じなら何も出さず、違えば帯 (#1764)。前の版のセッションは見ない (下の引き継ぎ)
  const resume = useLeftoverDraft({
    resourceType: "screen-item",
    resourceId: screenId,
    origin: SCREEN_EDITOR_ORIGIN,
    enabled: !!doc && !sessionLoading && mode.kind === "readonly",
    skip: () => autoEditRef.current === screenId,
    draftKind: SCREEN_EDITOR_DRAFT_KIND,
    filterSessions: (s) => !isOwnLegacySession(s, mcpBridge.getSessionId()),
    getOriginal: () => baseline,
    startEditing: actions.startEditing,
    attach,
    reset: handleReset,
  });

  // 前の版 (デザインと項目定義が別の画面だったころ) の続きの引き継ぎ (仕様 4.4)
  const legacy = useLegacyScreenDrafts({
    screenId,
    enabled: !!doc && !!baseline && !sessionLoading && mode.kind === "readonly",
    readonly: mode.kind === "readonly",
    getOriginal: () => baseline,
    startEditing: actions.startEditing,
    attach,
    reset: handleReset,
  });

  useEffect(() => { onSavedRef.current = legacy.onSaved; }, [legacy.onSaved]);
  useEffect(() => { onDiscardedRef.current = legacy.onDiscarded; }, [legacy.onDiscarded]);
  // 新しい形の「前回の編集の続き」を捨てたときも、前の版の下書きを候補に戻す
  const legacyOnDiscarded = legacy.onDiscarded;
  const resumeWithLegacy = useMemo(() => ({
    ...resume,
    onDiscard: async () => { await resume.onDiscard(); legacyOnDiscarded(); },
  }), [resume, legacyOnDiscarded]);

  return {
    screenId,
    sessionId,
    // 編集セッション
    editSession, mode: mode as EditMode, sessionLoading, actions, attach, takeOver,
    saveConflict, onSaveConflictOverwrite, onSaveConflictCancel, syncSessionToUrl,
    // 文書
    doc, baseline, docRef, editable,
    isDirty, isSaving, serverChanged: editor.serverChanged,
    update, updateSilent, commit: editor.commit,
    updateWithDraft, updateSilentWithDraft, syncDraft, cancelDraftSync, trackCommit, blockSave, settleCommits, blockReason, hasPendingCommits,
    undo: editor.undo, redo: editor.redo, canUndo: editor.canUndo, canRedo: editor.canRedo, history: editor.history, jumpTo: editor.jumpTo,
    beginSave, postSave, hasUnsavedChanges, handleReset, dismissServerBanner: editor.dismissServerBanner, reload,
    // 保存・編集を終える
    save, endEditing, requestEndEditing,
    showDiscard, setShowDiscard, showForceRelease, setShowForceRelease,
    // 続き
    resume: resumeWithLegacy, legacy,
  };
}
