import { useCallback, useEffect, useRef, useState } from "react";
import { useUndoableState, type UndoHistoryView } from "./useUndoableState";
import { useUndoKeyboard } from "./useUndoKeyboard";
import { saveTabDraft, loadTabDraft, clearTabDraft, hasTabDraft } from "../utils/draftStorage";
import { onApplyVersion } from "../utils/applyVersionBus";
import { acknowledgeServerMtime, hasServerBeenUpdated, type MtimeKind } from "../utils/serverMtime";
import { setDirty as setTabDirty, makeTabId, type TabType } from "../store/tabStore";
import { mcpBridge } from "../mcp/mcpBridge";
import type { DraftResourceType } from "../types/draft";
import { isRenameInProgressByTabType } from "../utils/renameInProgress";
import { registerChangeSource } from "../utils/changeSource";
import { reportFailure } from "../utils/failureToast";

// 下書きは、このタブのもの (共有の欄が別のタブで編集中のものなら、書き換えず消さない #1764。utils/draftStorage.ts)
const tab = (): string => (mcpBridge as { getSessionId?: () => string }).getSessionId?.() ?? "";
const saveDraft = <V,>(k: string, i: string, v: V) => saveTabDraft(k, i, tab(), v);
const loadDraft = <V,>(k: string, i: string): V | null => loadTabDraft<V>(k, i, tab());
const clearDraft = (k: string, i: string) => clearTabDraft(k, i, tab());
const hasDraft = (k: string, i: string) => hasTabDraft(k, i, tab());

export interface UseResourceEditorOptions<T> {
  /** tabStore で使うタブ種別 */
  tabType: TabType;
  /** serverMtime の kind */
  mtimeKind: MtimeKind;
  /** draftStorage の kind（通常は tabType と同じ、違う場合のみ指定） */
  draftKind: string;
  /** リソース ID（undefined の間はロード等を行わない） */
  id: string | undefined;
  /** リソースをバックエンドから読み込む */
  load: (id: string) => Promise<T | null>;
  /** リソースを保存する */
  save: (data: T) => Promise<void>;
  /** 外部変更を通知する broadcast 名（例: "tableChanged"）*/
  broadcastName: string;
  /** broadcast payload のうち、自分のリソースか判定するフィールド名（デフォルト "id"）*/
  broadcastIdField?: string;
  /** load が null を返した時のハンドラ（例: リスト画面へリダイレクト）*/
  onNotFound?: () => void;
  /** ロード成功時のフック（副次データの fetch 等、初回・リセット両方で呼ばれる）*/
  onLoaded?: (data: T) => void;
  /** Ctrl+Z / Ctrl+Y のキーバインドを登録するか（デフォルト true）*/
  enableUndoKeyboard?: boolean;
  /** broadcast 受信時に dirty でなければ自動リロードするか（デフォルト true）*/
  autoReloadOnClean?: boolean;
  /**
   * #880 Phase 3: viewer mode で broadcast を受信して state を更新する。
   * "viewer" を指定すると read-only で editor の中間状態を追従する。
   * resourceType は draft-update / editSession.update フィルタに使用 (id と組み合わせて絞り込む)。
   *
   * #891 fix: EditMode の kind 文字列を直接受け入れるよう拡張。
   * "viewer" のみ broadcast 受信が有効、それ以外は early-return するため副作用なし。
   */
  viewerMode?: "viewer" | "editing" | "readonly";
  /** viewer mode の draft-update / editSession.update フィルタ用 resourceType */
  viewerResourceType?: DraftResourceType;
  /**
   * #900 Phase 3: editSession.update broadcast を受信する場合の EditSession ID。
   * この値が指定されている場合、editSession.update broadcast で editSessionId フィルタを行う。
   * 指定されない場合は旧 draft-update (resourceType/resourceId) でフィルタする。
   */
  viewerEditSessionId?: string;
  /**
   * 見る人として入ったときの、そのセッションの中身 (入ったときにサーバが返す。#1768 の X-06)。
   * 渡すと、見る人のあいだ、この中身を出す (入ったあとの変更は、これまでどおり editSession.update の知らせで)。
   * 渡さなければ、入ったあとの知らせが来るまで、読んだ原本を出す (これまでの形)
   */
  viewerPayload?: unknown;
  /**
   * I-7 Round 3 G-5 (#1299 Codex S-R2-1): rename-in-progress 判定の workspace scoping。
   * `useWorkspacePath().wsId` を渡すと、`isRenameInProgressByTabType` の key に wsId を
   * 含めて multi-workspace 跨ぎでの誤抑制を防ぐ。省略時は従来動作 (`_` placeholder)。
   */
  wsId?: string;
}

export interface UseResourceEditorResult<T> {
  state: T | null;
  /** 読み込んだ (または最後に保存した) 内容 */
  baseline: T | null;
  isDirty: boolean;
  isSaving: boolean;
  serverChanged: boolean;

  /** 構造変化（undo スタックに積む）。draft 保存 + isDirty 立てあり */
  update: (fn: (draft: T) => void) => void;
  /** テキスト編集中の一時更新（undo スタックに積まない）。draft 保存 + isDirty 立てあり */
  updateSilent: (fn: (draft: T) => void) => void;
  /** onBlur 時に呼ぶ: 現在の state を undo スタックに積む */
  commit: () => void;

  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** 積まれている操作 (変更履歴パネル用)。`jumpTo(n)` で、n 歩 (負 = 戻る、正 = やり直す) 一度に移る */
  history: UndoHistoryView<T | null>;
  jumpTo: (delta: number) => void;

  /** 保存実行（clean 化 + mtime ack）*/
  handleSave: () => Promise<void>;
  /**
   * 保存を始める直前 (下書きをサーバへ送る直前) に呼び、そのときの中身を「保存する中身」として覚えて返す (#1764)。
   * postSave は、この中身と今の中身が同じときだけ「保存済み」にする (保存を押してから応答までの間に打った変更を、
   * 保存済みと扱って下書きごと消さない)
   */
  beginSave: () => T | null;
  /**
   * P1-B fix (#908): conflict check 後の後処理のみ実行（ファイル書き込みなし）。
   * editSession.save がファイル書き込みを担う場合に使う。
   * 保存した中身 (省略時は beginSave で覚えた中身。どちらも無ければ今の中身) を元にし、今の中身が同じなら clean 化 (下書きを消す)、違えば変更ありのまま残す (#1764)。
   * acknowledgeServerMtime() + setServerChanged(false) + setIsSaving 管理も行う。
   * 呼び出し側は事前に beginSave()・editSession.update (debounce flush)・actions.save() (conflict check) を完了させること。
   */
  postSave: (saved?: T | null) => Promise<void>;
  /**
   * いま保存していない変更があるか (押した瞬間の判断用。state の描き直しを待たない #1764)。
   * 変更ありの印か、このブラウザの下書きがあれば true
   */
  hasUnsavedChanges: () => boolean;
  /** リセット実行（draft 破棄 + backend 再ロード + undo クリア）*/
  handleReset: () => Promise<void>;
  /** バナーのみ閉じる（state は変えない）*/
  dismissServerBanner: () => void;
  /** 再ロード（draft があれば優先、なければ backend）*/
  reload: () => Promise<void>;
}

/**
 * エディタ共通の保存・リセット・ロード・broadcast・dirty 追跡を集約するフック。
 *
 * 単一リソース（テーブル 1 件、処理フロー 1 件、画面 1 件）を編集する各エディタで
 * ほぼ同じパターンが 4 回コピペされていたロジックを 1 箇所に集約する。
 */
export function useResourceEditor<T>(opts: UseResourceEditorOptions<T>): UseResourceEditorResult<T> {
  const {
    tabType, mtimeKind, draftKind, id,
    load, save,
    broadcastName, broadcastIdField = "id",
    onNotFound, onLoaded,
    enableUndoKeyboard = true,
    autoReloadOnClean = true,
    viewerMode,
    viewerResourceType,
    viewerEditSessionId,
    viewerPayload,
    wsId,
  } = opts;

  const [isDirty, setIsDirty] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [serverChanged, setServerChanged] = useState(false);
  const isDirtyRef = useRef(false);

  // 編集中に原本を読み直したら、編集セッションの元の版を覚え直してもらう (#1775)。読み直したあとの、
  // 編集セッションを通らない書き込み (AI など) だけを、保存の前の上書き確認にするため。依存を増やさないよう ref で持つ
  const rebaseTargetRef = useRef<{ mode?: string; editSessionId?: string }>({});
  useEffect(() => { rebaseTargetRef.current = { mode: viewerMode, editSessionId: viewerEditSessionId }; }, [viewerMode, viewerEditSessionId]);
  /**
   * 原本を読む**前に**呼び、応答を待つ。サーバは今の版を元として覚えるので、知らせてから読むまでの間に書かれた変更は
   * 読んだことにならず、保存の前の上書き確認になる (読んだあとに知らせると、その間の変更を読んだことにしてしまう)。
   * 失敗しても読み直しは続ける (元が古いままなので、保存の前の確認が 1 回多く出うるだけ。通知にはしない)
   */
  const rebaseBeforeRead = useCallback(async (opts?: { forget?: boolean }): Promise<boolean> => {
    const { mode, editSessionId } = rebaseTargetRef.current;
    if (mode !== "editing" || !editSessionId) return false;
    try {
      await mcpBridge.request("editSession.rebase", { editSessionId, ...(opts?.forget ? { forget: true } : {}) });
      return true;
    } catch (e) {
      console.warn("[useResourceEditor] 読み直しの知らせに失敗", e);
      return false;
    }
  }, []);

  const onNotFoundRef = useRef(onNotFound);
  const onLoadedRef = useRef(onLoaded);
  useEffect(() => {
    onNotFoundRef.current = onNotFound;
    onLoadedRef.current = onLoaded;
  });

  const {
    state, update: updateRaw, updateAndCommit, commit,
    undo, redo, canUndo, canRedo, history, jumpTo, reset: resetState,
  } = useUndoableState<T | null>(null, { onSave: (present) => afterUndoMoveRef.current(present) });

  useUndoKeyboard(undo, redo, enableUndoKeyboard);

  // 「変更点」の表示用: 読み込んだ (または最後に保存した) 内容を持っておく
  const baselineRef = useRef<T | null>(null);
  // 画面の中で使えるように、同じ内容を state でも持つ (保存した内容と違う欄の印 = 変更した欄の強調に使う。UI 改善提案 第 5 弾 #84)
  const [baseline, setBaseline] = useState<T | null>(null);
  const stateRef = useRef<T | null>(null);
  useEffect(() => { stateRef.current = state; }, [state]);
  useEffect(() => {
    if (!id) return;
    return registerChangeSource(makeTabId(tabType, id), { getBefore: () => baselineRef.current, getAfter: () => stateRef.current });
  }, [id, tabType]);

  const markDirty = useCallback(() => {
    if (!id) return;
    setIsDirty(true);
    isDirtyRef.current = true;
    setTabDirty(makeTabId(tabType, id), true);
  }, [id, tabType]);

  // 元に戻す・やり直すのあと (#1775): 保存した内容と違えば、下書きに残して変更ありにする。以前は印を変えなかったので、
  // 保存したあとに元に戻すと「変更なし」のまま (保存できず、閉じると戻した内容を失った)。保存した内容と同じに戻ったら印を外す
  const afterUndoMoveRef = useRef<(present: T | null) => void>(() => undefined);
  useEffect(() => {
    afterUndoMoveRef.current = (present) => {
      if (!id || present == null) return;
      if (baselineRef.current != null && JSON.stringify(present) === JSON.stringify(baselineRef.current)) {
        clearDraft(draftKind, id);
        setIsDirty(false);
        isDirtyRef.current = false;
        setTabDirty(makeTabId(tabType, id), false);
        return;
      }
      saveDraft(draftKind, id, present);
      markDirty();
    };
  });

  /**
   * 保存できたあと (#1764): 保存した中身を元にする。今の中身が保存した中身と同じときだけ「保存済み」にして下書きを消す。
   * 違う (保存を押してから応答までの間に打った) ときは、保存済みと扱わず、今の中身を下書きに残して変更ありのままにする。
   * 下書きを消すのは、下書きが保存した中身と同じとき (または無いとき) だけ (同じブラウザの別のタブが、同じ下書きの欄に
   * 書いた別の変更を消さない)。saved が分からない (null) ときは、保存済みと扱わない
   */
  const markSaved = useCallback((saved: T | null) => {
    if (!id) return;
    const current = stateRef.current;
    if (saved == null) {
      if (current != null) saveDraft(draftKind, id, current);
      markDirty();
      return;
    }
    baselineRef.current = structuredClone(saved);
    setBaseline(baselineRef.current);
    const savedJson = JSON.stringify(saved);
    if (current != null && JSON.stringify(current) !== savedJson) {
      saveDraft(draftKind, id, current);
      markDirty();
      return;
    }
    const draft = loadDraft<T>(draftKind, id);
    if (draft == null || JSON.stringify(draft) === savedJson) clearDraft(draftKind, id);
    setIsDirty(false);
    isDirtyRef.current = false;
    setTabDirty(makeTabId(tabType, id), false);
  }, [id, draftKind, tabType, markDirty]);

  // beginSave で覚えた「保存する中身」
  const pendingSaveRef = useRef<{ value: T | null } | null>(null);
  const beginSave = useCallback((): T | null => {
    const snap = stateRef.current == null ? null : structuredClone(stateRef.current);
    pendingSaveRef.current = { value: snap };
    return snap;
  }, []);

  const hasUnsavedChanges = useCallback((): boolean => {
    if (!id) return false;
    return isDirtyRef.current || hasDraft(draftKind, id);
  }, [id, draftKind]);

  const update = useCallback((fn: (draft: T) => void) => {
    if (!id) return;
    updateAndCommit((prev) => {
      if (prev == null) return prev;
      const next = structuredClone(prev);
      fn(next);
      saveDraft(draftKind, id, next);
      return next;
    });
    markDirty();
  }, [id, updateAndCommit, draftKind, markDirty]);

  const updateSilent = useCallback((fn: (draft: T) => void) => {
    if (!id) return;
    updateRaw((prev) => {
      if (prev == null) return prev;
      const next = structuredClone(prev);
      fn(next);
      saveDraft(draftKind, id, next);
      return next;
    });
    markDirty();
  }, [id, updateRaw, draftKind, markDirty]);

  const reload = useCallback(async (): Promise<void> => {
    if (!id) return;
    // 読んだ原本をそのまま編集する (下書きが無い) ときだけ、読む前に元を覚え直す (下書きは前の原本から作ったものなので、覚え直さない)
    const rebased = !hasDraft(draftKind, id) && await rebaseBeforeRead();
    const loaded = await load(id);
    // 打った中身の元 (読み終わったときに画面が持っていた、最後に読んだ・保存した中身)
    const previous = baselineRef.current == null ? null : JSON.stringify(baselineRef.current);
    if (!loaded) {
      // I-7 Round 2 F-3 (#1299 Codex review M-4 / Opus review M-2):
      // rename / undo 完了直後の短窓 (3000ms) は、broadcast 受信→reload→load=null の
      // sequence で onNotFound を呼んで /<entityType>/list に redirect する race が
      // 発生する。handleRenameSuccess が markRenameInProgress で oldId/newId を
      // 登録しているため、現在の url id が in-flight 中なら redirect を skip する。
      // navigate は handleRenameSuccess 側で replace=true 実行済のため、ここで silent
      // skip しても新 url への遷移は別途確定する。
      if (isRenameInProgressByTabType(tabType, id, wsId)) {
        return;
      }
      onNotFoundRef.current?.();
      return;
    }
    baselineRef.current = structuredClone(loaded);
    setBaseline(baselineRef.current);
    const draft = loadDraft<T>(draftKind, id);
    // 読み始めたときは下書きが無く、読んでいる間に打った (編集を始めた直後など): 打った中身は前の原本から作ったもの。
    // 読んだ原本が前と違えば、サーバの元の版 (読む前に覚えた新しい方) では外の変更を見逃すので、元を忘れてもらい、
    // 次の保存を上書き確認にする (#1775)。同じなら何もしない (余計な確認を出さない)
    if (draft && rebased && previous !== JSON.stringify(loaded)) await rebaseBeforeRead({ forget: true });
    if (draft) {
      // 画面がもう下書きと同じ中身を持っている (読んでいる間に打った) なら、入れ直さない。入れ直すと、元に戻すの履歴が消える
      if (stateRef.current == null || JSON.stringify(stateRef.current) !== JSON.stringify(draft)) resetState(draft);
      setIsDirty(true);
      isDirtyRef.current = true;
      setTabDirty(makeTabId(tabType, id), true);
    } else {
      resetState(loaded);
      setIsDirty(false);
      isDirtyRef.current = false;
      setTabDirty(makeTabId(tabType, id), false);
      clearDraft(draftKind, id);
    }
    onLoadedRef.current?.(loaded);
  }, [id, load, draftKind, tabType, wsId, resetState, rebaseBeforeRead]);

  const handleSave = useCallback(async () => {
    if (!state || !id) return;
    setIsSaving(true);
    try {
      const saved = structuredClone(state);
      await save(state);
      markSaved(saved);
      await acknowledgeServerMtime(mtimeKind, id);
      setServerChanged(false);
    } finally {
      setIsSaving(false);
    }
  }, [state, id, save, markSaved, mtimeKind]);

  /**
   * P1-B fix (#908): ファイル書き込みなしで後処理のみ実行。
   * editSession.save (conflict check + backend 書き込み) の後に呼ぶ。
   * - markClean(): draft クリア + isDirty → false + tabDirty → false
   * - acknowledgeServerMtime(): mtime を記録
   * - setServerChanged(false): サーバ変更バナーを閉じる
   * - isSaving の管理: setIsSaving(true/false) でラップ
   */
  const postSave = useCallback(async (saved?: T | null) => {
    if (!id) return;
    setIsSaving(true);
    try {
      // 保存した中身: 渡されたもの → beginSave で覚えたもの → (どちらも無い呼び出し元は、従来どおり) 今の中身。
      // 保存の最中に打てる編集画面は、すべて beginSave を呼ぶ (#1764)
      const value = saved !== undefined ? saved
        : pendingSaveRef.current ? pendingSaveRef.current.value
        : stateRef.current;
      pendingSaveRef.current = null;
      markSaved(value);
      await acknowledgeServerMtime(mtimeKind, id);
      setServerChanged(false);
    } finally {
      setIsSaving(false);
    }
  }, [id, markSaved, mtimeKind]);

  const handleReset = useCallback(async () => {
    if (!id) return;
    clearDraft(draftKind, id);
    await rebaseBeforeRead();
    const loaded = await load(id);
    if (!loaded) {
      // I-7 Round 2 F-3 (#1299 Codex review M-4 / Opus review M-2): rename in-flight 中は
      // redirect skip (reload と同パターン)。Round 3 G-5: wsId scoping (multi-workspace 跨ぎ誤抑制回避)。
      if (isRenameInProgressByTabType(tabType, id, wsId)) {
        return;
      }
      onNotFoundRef.current?.();
      return;
    }
    baselineRef.current = structuredClone(loaded);
    setBaseline(baselineRef.current);
    resetState(loaded);
    setIsDirty(false);
    isDirtyRef.current = false;
    setTabDirty(makeTabId(tabType, id), false);
    setServerChanged(false);
    await acknowledgeServerMtime(mtimeKind, id);
    onLoadedRef.current?.(loaded);
  }, [id, draftKind, load, tabType, wsId, mtimeKind, resetState, rebaseBeforeRead]);

  // 編集を始めた (編集セッションに編集者として入った) とき (#1775):
  // - 保存していない変更が無ければ、読む前に元を覚えてから読み直す (元の版 = この画面が実際に読んだ中身の版)
  // - 変更がある (ブラウザの下書きを続ける) とき、原本がそのあと変わっていれば、どの版から作ったか分からないので
  //   元を忘れてもらい、保存の前に上書き確認を出す (確認を出す側に倒す)
  const editStartRef = useRef<string | null>(null);
  useEffect(() => {
    if (!id || viewerMode !== "editing" || !viewerEditSessionId) { editStartRef.current = null; return; }
    const key = `${id}\0${viewerEditSessionId}`;
    if (editStartRef.current === key) return;
    editStartRef.current = key;
    if (!isDirtyRef.current) {
      reload().catch((err) => reportFailure(err, "編集中の設計の読み込み"));
    } else {
      (async () => {
        if (await hasServerBeenUpdated(mtimeKind, id)) await rebaseBeforeRead({ forget: true });
      })().catch((e) => console.warn("[useResourceEditor] 編集の開始の知らせに失敗", e));
    }
  }, [id, viewerMode, viewerEditSessionId, reload, rebaseBeforeRead, mtimeKind]);

  const dismissServerBanner = useCallback(() => {
    setServerChanged(false);
  }, []);

  // 初回ロード + mtime 初期化
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    (async () => {
      await reload();
      if (cancelled) return;
      if (hasDraft(draftKind, id)) {
        if (await hasServerBeenUpdated(mtimeKind, id)) {
          if (!cancelled) setServerChanged(true);
        }
      } else {
        await acknowledgeServerMtime(mtimeKind, id);
      }
    })().catch((err) => reportFailure(err, "編集中の設計の読み込み"));
    return () => { cancelled = true; };
  }, [id, draftKind, mtimeKind, reload]);

  // 外部 broadcast 受信: dirty ならバナー、clean なら自動リロード
  //
  // Phase G S-1 (Codex round 2 / Opus 独立レビュー confirm): rename / undo の broadcast は
  // 参照側 entity 種別の reload event を `{ reload: true }` payload で発火するが、id field を
  // 持たないため従来の `d[broadcastIdField] !== id` filter で reject されていた。これにより
  // 別 tab で開いている参照側 editor (例: cart-add ProcessFlow が Table store-master を参照、
  // 両方 open) は backend で disk 更新後も stale cache を保持 → dirty 状態で保存すると rename
  // の ref 更新が overwrite されて silent data corruption する。
  //
  // 対策: `reload: true` を「全件 invalidation シグナル」として id filter より先に処理する。
  // dirty なら serverChanged バナー、clean なら自動 reload (通常 event と同じ分岐)。
  useEffect(() => {
    if (!id) return;
    return mcpBridge.onBroadcast(broadcastName, (data) => {
      const d = data as Record<string, unknown>;
      // Phase G S-1: rename/undo 由来の全件 invalidation signal を id filter より先に処理
      if (d.reload === true) {
        if (isDirtyRef.current || !autoReloadOnClean) {
          setServerChanged(true);
        } else {
          reload().catch((err) => reportFailure(err, "編集中の設計の読み込み"));
        }
        return;
      }
      if (d[broadcastIdField] !== id) return;
      if (isDirtyRef.current || !autoReloadOnClean) {
        setServerChanged(true);
      } else {
        reload().catch((err) => reportFailure(err, "編集中の設計の読み込み"));
      }
    });
  }, [id, broadcastName, broadcastIdField, autoReloadOnClean, reload]);

  // 保存前の版 (履歴の画面から) を、編集状態へ読み込む。編集中のときだけ受け取る (保存するまで原本は変わらない)。
  // 読み込んだ内容は、編集中の未保存の変更として扱う (保存・変更点の確認・破棄ができる)
  useEffect(() => {
    if (!id || !viewerResourceType || viewerMode !== "editing") return;
    return onApplyVersion((req) => {
      if (req.resourceType !== viewerResourceType || req.resourceId !== id) return false;
      // いまの編集状態と同じ内容なら、何もしない (変更なしのまま。保存後に編集セッションへ入り直したときなど)
      if (JSON.stringify(stateRef.current) === JSON.stringify(req.snapshot)) return true;
      resetState(structuredClone(req.snapshot) as T);
      saveDraft(draftKind, id, req.snapshot);
      markDirty();
      return true;
    });
  }, [id, viewerResourceType, viewerMode, draftKind, resetState, markDirty]);

  // MCP 接続復帰時の自動リロード（dirty でなければ）
  useEffect(() => {
    return mcpBridge.onStatusChange((s) => {
      if (s === "connected" && !isDirtyRef.current) reload().catch((err) => reportFailure(err, "編集中の設計の読み込み"));
    });
  }, [reload]);

  // #880 Phase 3 / #900 Phase 3: viewer mode — broadcast を受信して state を更新する (sequence reorder 破棄)
  // lastSeq は effect の再実行 (viewer attach) ごとに 0 リセットする。
  // これは viewer attach 時にサーバから最新 snapshot を再受信する想定のため、
  // 旧 sequence との連続性を保つ必要がなく、常に最初の update から受け入れる。
  useEffect(() => {
    if (viewerMode !== "viewer" || !id) return;
    let lastSeq = 0;

    // 新 API: editSession.update broadcast (viewerEditSessionId が指定されている場合)
    if (viewerEditSessionId) {
      return mcpBridge.onBroadcast("editSession.update", (data) => {
        const d = data as {
          editSessionId: string;
          sequence?: number;
          payload?: unknown;
          senderSessionId?: string;
        };
        if (d.editSessionId !== viewerEditSessionId) return;
        if (typeof d.sequence === "number" && d.sequence <= lastSeq) return; // reorder 破棄
        lastSeq = d.sequence ?? lastSeq;
        // read-only render: payload を完全置換 (opaque envelope)
        resetState(d.payload as T);
      });
    }

    // 旧 API: draft-update broadcast (viewerResourceType が指定されている場合)
    if (!viewerResourceType) return;
    return mcpBridge.onBroadcast("draft-update", (data) => {
      const d = data as {
        resourceType?: string;
        resourceId?: string;
        sequence?: number;
        payload?: unknown;
        senderSessionId?: string;
      };
      if (d.resourceType !== viewerResourceType || d.resourceId !== id) return;
      if (typeof d.sequence === "number" && d.sequence <= lastSeq) return; // reorder 破棄
      lastSeq = d.sequence ?? lastSeq;
      // read-only render: payload を完全置換
      resetState(d.payload as T);
    });
  }, [viewerMode, viewerResourceType, viewerEditSessionId, id, resetState]);

  // 見る人として入ったときの中身 (サーバが入ったときに返したもの) を出す。入ったあとの変更は、上の知らせで置き換わる
  useEffect(() => {
    if (viewerMode !== "viewer" || !id || viewerPayload == null) return;
    resetState(viewerPayload as T);
  }, [viewerMode, id, viewerPayload, resetState]);

  return {
    state,
    /** 読み込んだ (または最後に保存した) 内容。変更した欄の強調・欄ごとの取り消しの基準 */
    baseline,
    isDirty,
    isSaving,
    serverChanged,
    update,
    updateSilent,
    commit,
    undo,
    redo,
    canUndo,
    canRedo,
    history,
    jumpTo,
    handleSave,
    beginSave,
    postSave,
    hasUnsavedChanges,
    handleReset,
    dismissServerBanner,
    reload,
  };
}
