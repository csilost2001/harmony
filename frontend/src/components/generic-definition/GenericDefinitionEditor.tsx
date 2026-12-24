import { KeyName } from "../common/KeyName";
import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useTransientState } from "../../hooks/useTransientState";
import { KindSections } from "./KindSections";
import { useNavigate, useParams } from "react-router-dom";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
import {
  GENERIC_DEFINITION_KINDS,
  GENERIC_DEFINITION_KIND_LABELS,
  GENERIC_DEFINITION_TARGETS,
  GENERIC_DEFINITION_TARGET_LABELS,
  type GenericDefinitionKind,
  type GenericDefinitionTarget,
  type GenericDefinition,
  type GenericField,
  type GenericOperation,
  type GenericRelation,
  type GenericRelationKind,
} from "../../types/v3";
import {
  loadGenericDefinition,
  deleteGenericDefinition,
} from "../../store/genericDefinitionStore";
import {
  validateGenericDefinition,
} from "../../schemas/genericDefinitionValidator";
import { ValidationBadge } from "../common/ValidationBadge";
import { makeTabId, openTab, setDirty as setTabDirty } from "../../store/tabStore";
import { useSaveShortcut } from "../../hooks/useSaveShortcut";
import { registerChangeSource } from "../../utils/changeSource";
import { mcpBridge } from "../../mcp/mcpBridge";
import { SaveConflictDialog, type ConflictInfo } from "../editing/SaveConflictDialog";
import { EditorHeader } from "../common/EditorHeader";
import { EditModeToolbar } from "../editing/EditModeToolbar";
import { DiscardConfirmDialog } from "../editing/ConfirmDialogs";
import { runReporting } from "../../utils/failureToast";
import { useUndoableState } from "../../hooks/useUndoableState";
import { useUndoKeyboard } from "../../hooks/useUndoKeyboard";
import { UndoHistoryPanel } from "../common/UndoHistoryPanel";
import { LoadingBlock } from "../common/LoadingBlock";

function isValidKind(k: string): k is GenericDefinitionKind {
  return (GENERIC_DEFINITION_KINDS as string[]).includes(k);
}

const RELATION_KIND_OPTIONS: GenericRelationKind[] = [
  "extends", "implements", "uses", "transformsFrom", "transformsTo", "appliesTo",
];

const RELATION_KIND_LABELS: Record<GenericRelationKind, string> = {
  extends: "継承",
  implements: "実装",
  uses: "利用",
  transformsFrom: "変換元",
  transformsTo: "変換先",
  appliesTo: "適用対象",
};

/**
 * 定義ごとに作り直す (key)。別の汎用定義へ移る (例: Ctrl+K の本文検索) と、編集中・衝突ダイアログ・保存の通知などを持ち越さず、
 * 移った先は閲覧中から始まる (開いただけでは編集できない)。
 */
export function GenericDefinitionEditor() {
  const { kind = "", name = "" } = useParams<{ kind: string; name: string }>();
  return <GenericDefinitionEditorBody key={`${kind}/${name}`} />;
}

function GenericDefinitionEditorBody() {
  const { kind: kindParam = "", name: nameParam = "" } = useParams<{ kind: string; name: string }>();
  const navigate = useNavigate();
  const { wsPath } = useWorkspacePath();

  const kind = isValidKind(kindParam) ? kindParam : null;
  const decodedName = decodeURIComponent(nameParam);

  // 元に戻す・やり直し (UI 改善提案 第 5 弾 #85)。入力中の連続した変更は 1 回分にまとめる (入力が止まって 0.7 秒たつと、履歴に積む)
  const undoable = useUndoableState<GenericDefinition | null>(null);
  const def = undoable.state;
  const { reset: resetDef, update: updateDefRaw, commit: commitDef } = undoable; // どれも、描画をまたいで同じ関数
  const commitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flushHistory = useCallback(() => {
    if (commitTimer.current) { clearTimeout(commitTimer.current); commitTimer.current = null; }
    commitDef();
  }, [commitDef]);
  // 画面が外れたあとに、履歴を積む待ち (0.7 秒) が動かないようにする
  useEffect(() => () => { if (commitTimer.current) { clearTimeout(commitTimer.current); commitTimer.current = null; } }, []);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useTransientState<boolean>(false, 3000);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  // 他の画面と同じ「閲覧中 → 編集開始 → 編集中」。編集開始まで、入力欄は触れない (開いただけで原本を書き換えない)
  const [editing, setEditing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [showDiscard, setShowDiscard] = useState(false);
  // issues は def から純粋に派生する値のため useMemo で derive する
  // (React 19 `react-hooks/set-state-in-effect` 対応、宣言は L290 付近)。
  // #1368: 他 session が save した際の衝突情報 (spec §9.3 last-save-wins)。
  // null なら非表示。SaveConflictDialog が render される。
  const [saveConflict, setSaveConflict] = useState<ConflictInfo | null>(null);
  // Phase J Must-fix B (#1298 round 5 Codex M-2): rename / undo で backend が ref を書き換えた
  // 際に banner を出して user に再 load を促すフラグ。dirty (= 編集中) なら overwrite せず
  // banner 表示、clean なら自動 reload。
  const [reloadBanner, setReloadBanner] = useState(false);
  // dirty 検出用: loaded 直後の serialized snapshot を保持し、現 def との diff で判定
  const initialSnapshotRef = useRef<string | null>(null);
  // 同じ snapshot を、描画の中で使えるように state でも持つ (未保存の変更の判定・タブの ● 用)
  const [baseline, setBaseline] = useState<string | null>(null);

  // #1331: GenericDefinition EditSession 統合 (mcpBridge 直接呼出版)。
  // 編集 (= def 変更) があった時に lazily editSession.create し、他 session の rename を
  // detectConcurrentEditRefs 経由で block する。
  //
  // 設計理由 (Codex Round 1 Must-fix 2 解消):
  //   useEditSession hook 経由は startEditing() 解決前 unmount で race 発生 (cleanup 時点で
  //   editSession state が null のため discard skip → orphan session)。mcpBridge.request を
  //   直接呼ぶことで create response の editSessionId を即座に ref に保持し、unmount cleanup
  //   が pending Promise を await してから discard 可能になる。
  //
  // resourceId encoding:
  //   renameEntity location は entityId="<kind>/<name>" (例: "data-contract/Foo") を使うが、
  //   editSession.create の assertSafeName は `/` を許容しない。frontend では `/` → `__` に
  //   encode し、backend wsHandlers/refactor.ts の makeFetchEditSessionsForRef でも同じ
  //   encoding (`/` → `__`) を適用して stored resourceId と突合する。
  const editSessionRawId = kind && decodedName ? `${kind}/${decodedName}` : "";
  const editSessionSafeResourceId = editSessionRawId.replace(/\//g, "__");
  // active editSession の id (= 既に create が完了して紐付け済)
  const editSessionIdRef = useRef<string | null>(null);
  // どの resourceId に対して current editSessionIdRef が紐付くか追跡。
  const sessionResourceIdRef = useRef<string>("");
  // 進行中の create を resourceId + generation 付きで追跡 (Codex Round 5 Must-fix)。
  // generation は ensureEditSession 呼出ごとに +1 し、pending の drift check / discardEditSession
  // の同 resource 再編集 race を解消する。
  const startingRef = useRef<{
    resourceId: string;
    generation: number;
    promise: Promise<string | null>;
  } | null>(null);
  const generationRef = useRef(0);
  // currentResourceIdRef: 最新 editSessionSafeResourceId を保持。
  // create 中の Promise body は closure capture により stale な target を持つため、
  // drift check は ref 経由で最新値を参照する必要がある。
  // React 19 `react-hooks/refs` 対応: render 中の ref.current 代入は禁止のため
  // useEffect で commit 後に更新する。ensureEditSession は user 編集イベント起因で
  // 呼ばれるため、効果実行後 (= 次の interaction 時点) に最新値が反映されていれば十分。
  const currentResourceIdRef = useRef<string>("");
  useEffect(() => {
    currentResourceIdRef.current = editSessionSafeResourceId;
  }, [editSessionSafeResourceId]);

  // ensureEditSession: 現 resource に対する active session を返す。なければ create。
  // pending start の resourceId 一致時のみ再利用、不一致なら新規 create を並行起動
  // (古い pending は自身の generation drift check で created session を即 discard する)。
  const ensureEditSession = useCallback(async (): Promise<string | null> => {
    const target = currentResourceIdRef.current;
    if (!target) return null;
    // active session を再利用 (current target と一致時のみ)
    if (editSessionIdRef.current && sessionResourceIdRef.current === target) {
      return editSessionIdRef.current;
    }
    // pending start を再利用 (current target と一致時のみ)
    if (startingRef.current && startingRef.current.resourceId === target) {
      return startingRef.current.promise;
    }
    // 新規 create — generation を進める (古い pending を superseded 化)
    generationRef.current += 1;
    const myGen = generationRef.current;
    const promise = (async (): Promise<string | null> => {
      let createdId: string | null = null;
      try {
        const result = await mcpBridge.request("editSession.create", {
          resourceType: "generic-definition",
          resourceId: target,
        }) as { editSession?: { id?: string } } | null;
        createdId = result?.editSession?.id ?? null;
      } catch (e) {
        console.warn("[GenericDefinitionEditor] editSession.create failed:", e);
        return null;
      }
      if (!createdId) return null;
      // Drift / superseded check: generation が進んでいる、または target resource が変わっていれば
      // この create は捨てる (subsequent create / discard が先行)。
      if (generationRef.current !== myGen || currentResourceIdRef.current !== target) {
        mcpBridge.request("editSession.discard", { editSessionId: createdId }).catch((e) => {
          console.warn("[GenericDefinitionEditor] drift discard failed:", e);
        });
        return null;
      }
      editSessionIdRef.current = createdId;
      sessionResourceIdRef.current = target;
      return createdId;
    })();
    const slot = { resourceId: target, generation: myGen, promise };
    startingRef.current = slot;
    // Settle 後、slot がまだ自分なら clear (別 create が overwrite していなければ)
    void promise.finally(() => {
      if (startingRef.current === slot) {
        startingRef.current = null;
      }
    });
    return promise;
  }, []);

  // 破棄: target resource に紐付く active session を discard する。
  // Generation tracking で以下 race を防ぐ (Codex Round 4 / Round 5):
  //   - Round 4: save 後 discard の await 中に B へ遷移 → B session を誤 discard
  //   - Round 5-1: A → B → A 戻り時 古い P_A が active 採用され重複 session
  //   - Round 5-2: save 後 discard の await 中に同 resource 再編集 → P_A reuse + discard で
  //                user 編集が EditSession なしになる
  //
  // 戦略:
  //   1. pending start が target に一致するなら detach (startingRef.current = null) + generation +1。
  //      これで subsequent ensureEditSession は fresh な pending を起動する。
  //   2. detach 済 pending を await (drift check で自動 discard される)。
  //   3. await 後、generation が我々の myGen から動いていれば (= 別 create が起動済) skip。
  //   4. active session が target と一致する場合のみ discard + generation +1。
  const discardEditSession = useCallback(async (targetResourceId: string): Promise<void> => {
    if (!targetResourceId) return;
    let myGen: number;
    const pending = startingRef.current;
    if (pending && pending.resourceId === targetResourceId) {
      // detach + bump generation (pending の drift check で created session を自動 discard)
      startingRef.current = null;
      generationRef.current += 1;
      myGen = generationRef.current;
      try { await pending.promise; } catch { /* ignore */ }
    } else {
      myGen = generationRef.current;
    }
    // await 中に新 create が起動済なら skip (subsequent edit のセッションを誤って消さない)
    if (generationRef.current !== myGen) return;
    const id = editSessionIdRef.current;
    if (!id || sessionResourceIdRef.current !== targetResourceId) return;
    editSessionIdRef.current = null;
    sessionResourceIdRef.current = "";
    generationRef.current += 1; // discard 後に何らかの pending が残っていても superseded 化
    try {
      await mcpBridge.request("editSession.discard", { editSessionId: id });
    } catch (e) {
      console.warn("[GenericDefinitionEditor] editSession.discard failed:", e);
    }
  }, []);

  // Resource 変更時の cleanup:
  //   - 旧 resource の active session を discard
  //   - 旧 resource の pending start を slot detach + generation +1 (drift check で auto-cleanup)
  useEffect(() => {
    const target = editSessionSafeResourceId;
    if (editSessionIdRef.current && sessionResourceIdRef.current !== target) {
      const oldId = editSessionIdRef.current;
      editSessionIdRef.current = null;
      sessionResourceIdRef.current = "";
      mcpBridge.request("editSession.discard", { editSessionId: oldId }).catch((e) => {
        console.warn("[GenericDefinitionEditor] resource-change discard failed:", e);
      });
    }
    if (startingRef.current && startingRef.current.resourceId !== target) {
      startingRef.current = null;
      generationRef.current += 1; // 古い pending を superseded 化
    }
  }, [editSessionSafeResourceId]);

  useEffect(() => {
    if (!kind || !decodedName) return;
    const tabId = makeTabId("generic-definition", `${kind}:${decodedName}`);
    openTab({
      id: tabId,
      type: "generic-definition",
      resourceId: `${kind}:${decodedName}`,
      label: decodedName,
    });
  }, [kind, decodedName]);

  const defRef = useRef<GenericDefinition | null>(null);
  useEffect(() => { defRef.current = def; }, [def]);

  // 初回 + 強制 reload 用 loader
  // keepUnsaved: 自動の読み直し (保存のあと・外の変更の知らせ・編集の開始)。保存していない変更があれば、読んだ中身で置き換えない。
  // 利用者が破棄を選んだ読み直し (破棄・帯の「再読み込み」・読み込みの失敗のやり直し) は、渡さない (置き換える)
  const reload = useCallback((opts?: { silent?: boolean; keepUnsaved?: boolean }) => {
    if (!kind || !decodedName) return;
    if (!opts?.silent) setLoading(true);
    // 編集中に読み直すときは、読む**前に**編集セッションの元の版を覚え直してもらい、応答を待ってから読む (#1775)。
    // 知らせてから読むまでの間に書かれた変更は読んだことにならず、保存の前の上書き確認になる
    const sid = editSessionIdRef.current;
    const rebase = (forget?: boolean) => sid
      ? mcpBridge.request("editSession.rebase", { editSessionId: sid, ...(forget ? { forget: true } : {}) }).catch((e) => console.warn("[GenericDefinitionEditor] 読み直しの知らせに失敗", e))
      : Promise.resolve();
    // 読み始めたときの中身 (読んでいる間に打ったかを見分ける)
    const atStart = defRef.current ? JSON.stringify(defRef.current) : null;
    return rebase().then(() => loadGenericDefinition(kind, decodedName))
      .then(async (loaded) => {
        if (!loaded) {
          setError(`${decodedName} が見つかりません`);
        } else if (atStart !== null && defRef.current && (JSON.stringify(defRef.current) !== atStart
          || (opts?.keepUnsaved && initialSnapshotRef.current !== null && atStart !== initialSnapshotRef.current))) {
          // 読んでいる間に打った、または (自動の読み直しで) 読み始めに保存していない変更があった (保存のすぐあとに打ち続けた など):
          // 打った中身を残す (読んだ中身で消さない)。読んだ中身が、打ち始めた元 (最後に読んだ・保存した中身) と違えば、
          // 打った中身は前の版から作ったものなので、元を忘れてもらい、次の保存を上書き確認にする (#1775)
          if (JSON.stringify(loaded) !== initialSnapshotRef.current) await rebase(true);
        } else if (defRef.current && JSON.stringify(defRef.current) === JSON.stringify(loaded)) {
          // 中身が同じ: 置き換えない (元に戻すの履歴を消さない)
          initialSnapshotRef.current = JSON.stringify(loaded);
          setBaseline(initialSnapshotRef.current);
          setReloadBanner(false);
        } else {
          resetDef(loaded);
          initialSnapshotRef.current = JSON.stringify(loaded);
          setBaseline(initialSnapshotRef.current);
          setReloadBanner(false);
        }
      })
      .catch((e: unknown) => {
        setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => {
        if (!opts?.silent) setLoading(false);
      });
  }, [kind, decodedName, resetDef]);

  // kind / decodedName が valid な場合のみ reload を起動する。
  // 不正な場合は render 中の derived guard (kind null 早期 return + 下の `invalidParams` 分岐)
  // でエラー表示するため、effect 内の同期 setState は行わない (React 19 `react-hooks/set-state-in-effect`)。
  // reload は内部で setLoading(true) 等の同期 setState を行うため、microtask に defer して
  // effect body から synchronous setState chain を切り離す。
  useEffect(() => {
    if (!kind || !decodedName) return;
    let cancelled = false;
    void Promise.resolve().then(() => {
      if (cancelled) return;
      reload();
    });
    return () => { cancelled = true; };
  }, [kind, decodedName, reload]);

  // Phase J Must-fix B: backend からの genericDefinitionChanged broadcast を購読し、
  // rename / undo 等の外部要因による更新を検出。
  // - dirty (= initial snapshot から変化) なら banner 表示 + user 手動 reload
  // - clean なら silent reload で stale state を自動更新
  useEffect(() => {
    if (!kind || !decodedName) return;
    const unsub = mcpBridge.onBroadcast("genericDefinitionChanged", (data: unknown) => {
      // reload フラグなしの save 通知は無視 (自分以外の編集者の変更は workspace 規約上想定外)
      const d = data as { reload?: boolean } | null | undefined;
      if (!d?.reload) return;
      // dirty 判定
      const current = def ? JSON.stringify(def) : null;
      const dirty = initialSnapshotRef.current !== null && current !== initialSnapshotRef.current;
      if (dirty) {
        setReloadBanner(true);
      } else {
        reload({ silent: true, keepUnsaved: true });
      }
    });
    return unsub;
  }, [kind, decodedName, def, reload]);

  // def 変更時に AJV バリデーションを実行 — useMemo で derive (React 19 `react-hooks/set-state-in-effect` 対応)
  const issues = useMemo(
    () => (def ? validateGenericDefinition(def) : []),
    [def],
  );

  // 未保存の変更があるか (読み込んだ・最後に保存した内容との差)
  const dirty = useMemo(() => !!def && baseline !== null && JSON.stringify(def) !== baseline, [def, baseline]);
  const tabResourceId = kind && decodedName ? `${kind}:${decodedName}` : null;
  useEffect(() => {
    if (!tabResourceId) return;
    const tabId = makeTabId("generic-definition", tabResourceId);
    setTabDirty(tabId, dirty);
    return () => setTabDirty(tabId, false);
  }, [tabResourceId, dirty]);
  // 「変更点」の表示用 (読み込んだ内容といまの内容)
  useEffect(() => {
    if (!tabResourceId) return;
    return registerChangeSource(makeTabId("generic-definition", tabResourceId), {
      getBefore: () => (initialSnapshotRef.current ? JSON.parse(initialSnapshotRef.current) : null),
      getAfter: () => defRef.current,
    });
  }, [tabResourceId]);

  const updateDef = useCallback((updater: (prev: GenericDefinition) => GenericDefinition) => {
    updateDefRaw((prev) => prev ? updater(prev) : prev);
    if (commitTimer.current) clearTimeout(commitTimer.current);
    commitTimer.current = setTimeout(() => { commitTimer.current = null; commitDef(); }, 700);
    // #1331: 編集が発生したら EditSession を作成 (lazy)。重複 create は ensureEditSession 内で抑制。
    ensureEditSession().catch(() => { /* logged inside */ });
  }, [ensureEditSession, updateDefRaw, commitDef]);
  const undoEdit = useCallback(() => { flushHistory(); undoable.undo(); }, [flushHistory, undoable]);
  const redoEdit = useCallback(() => { flushHistory(); undoable.redo(); }, [flushHistory, undoable]);
  useUndoKeyboard(undoEdit, redoEdit, editing);

  // #1331: unmount 時に EditSession を discard (cleanup)。
  // discardEditSession に target を渡し、await 中の resource 切替で誤って新 session を
  // 消さないようにする (Codex Round 4 Must-fix)。currentResourceIdRef.current は最後の
  // render 時の resourceId を保持する。
  useEffect(() => {
    return () => {
      const targetAtUnmount = currentResourceIdRef.current;
      // fire-and-forget: target 一致 session のみ discard (pending start 含めて await)
      discardEditSession(targetAtUnmount).catch(() => { /* logged inside */ });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * #1368: save 成功後の共通後処理。
   * - saveSuccess banner 表示
   * - initial snapshot 更新 (自分の save 起因の broadcast による reloadBanner 誤発火防止)
   * - EditSession discard (他 session の rename block を解除)
   * - saveConflict / reloadBanner state clear
   */
  const postSaveSuccess = useCallback((savedDef: GenericDefinition) => {
    setSaveSuccess(true);
    initialSnapshotRef.current = JSON.stringify(savedDef);
    setBaseline(initialSnapshotRef.current);
    setReloadBanner(false);
    setSaveConflict(null);
    // #1331: save 成功後は EditSession を discard。target を snapshot して、await 中の
    // resource 切替で誤って新 session を消さないようにする (Codex Round 4 Must-fix)。
    const targetAtSave = currentResourceIdRef.current;
    // 編集中のままなので、保存で閉じたセッションを作り直す (帯の「編集中」と、サーバ側のセッションが食い違わないように)
    // 作り直したセッションの元の版は、作ったときの版。保存から作り直すまでの間に AI などが書いていても、それを読んだことに
    // しないよう、作り直したあとに、元を覚えてから読み直す (中身が同じなら置き換えない・読んでいる間に打ったら打った中身を残す #1775)
    discardEditSession(targetAtSave)
      .then(() => ensureEditSession())
      .then((sid) => (sid ? reload({ silent: true, keepUnsaved: true }) : undefined))
      .catch(() => { /* logged inside */ });
  }, [discardEditSession, ensureEditSession, reload, setSaveSuccess]);

  /** 編集開始: 編集セッションを作ってから、入力欄を使えるようにする (作れなければ閲覧のまま。ほかの人が編集中でも始められ、保存のときに衝突を検出する) */
  const startEditing = useCallback(async () => {
    if (editing || starting) return;
    setStarting(true);
    try {
      const id = await ensureEditSession();
      if (id) {
        // 変更が無ければ、元の版を覚えてから読み直す (元の版 = この画面が実際に読んだ中身の版 #1775)
        const clean = initialSnapshotRef.current === null || JSON.stringify(def) === initialSnapshotRef.current;
        if (clean) await reload({ silent: true, keepUnsaved: true });
        setEditing(true);
      }
      else setSaveError("編集を開始できませんでした。通信を確認して、もう一度「編集開始」を押してください");
    } finally {
      setStarting(false);
    }
  }, [editing, starting, ensureEditSession, def, reload]);

  /** 破棄: 編集中の内容を捨てて、最後に保存した内容に戻し、閲覧に戻る */
  const discardEditing = useCallback(async () => {
    setShowDiscard(false);
    await discardEditSession(currentResourceIdRef.current);
    setEditing(false);
    setSaveError("");
    setSaveConflict(null);
    setReloadBanner(false);
    reload({ silent: true });
  }, [discardEditSession, reload]);

  const handleSave = useCallback(async () => {
    if (!def) return;
    setSaveError("");
    if (reloadBanner) {
      setSaveError("外部更新を検出しました。再読み込みしてから保存してください");
      return;
    }
    if (!def.purpose.trim() || def.purpose.length > 200) {
      setSaveError("目的は 1〜200 文字で入力してください");
      return;
    }
    if (!def.responsibilities.some((r) => r.trim().length > 0)) {
      setSaveError("責務を 1 件以上入力してください");
      return;
    }
    if (def.targets.length === 0) {
      setSaveError("適用領域を 1 つ以上選択してください");
      return;
    }
    setSaving(true);
    try {
      // #1368: editSession.save 経路で conflict 検出付き save。直接 saveGenericDefinition RPC
      // を呼ぶ旧 path から切替 (他 8 editor — View / PageLayout / Sequence / Table /
      // ProcessFlow / Designer / Flow / ScreenItems — と整合)。conflict 時は
      // SaveConflictDialog 表示で last-save-wins 確認を user に求める (spec §9.3)。
      //
      // Flow:
      //   1. ensureEditSession: active session を取得 (lazy create)。未編集状態で
      //      save (例: open 直後の force-save) も EditSession を起こす必要があるため
      //      explicit に呼ぶ。
      //   2. editSession.update: 現 def を payload として server に push (server payload は
      //      lazy update 設計のため、save 直前に最新 def を流す必要がある)。
      //   3. editSession.save: server が in-memory payload を canonical file へ atomic write、
      //      他 session の save event と sequence 比較で衝突検出。
      //      - { ok: false, conflict: { other } } 返却時は SaveConflictDialog 表示。
      //      - 通常成功時は genericDefinitionChanged broadcast 発火 + saveHistory 記録。
      const sessionId = await ensureEditSession();
      if (!sessionId) {
        setSaveError("EditSession を開始できませんでした");
        return;
      }
      await mcpBridge.request("editSession.update", {
        editSessionId: sessionId,
        payload: def,
      });
      const res = await mcpBridge.request("editSession.save", {
        editSessionId: sessionId,
      }) as { ok?: boolean; conflict?: { other: ConflictInfo } } | undefined;
      if (res && res.ok === false && res.conflict) {
        setSaveConflict(res.conflict.other);
        return;
      }
      postSaveSuccess(def);
    } catch (e: unknown) {
      setSaveError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [def, reloadBanner, ensureEditSession, postSaveSuccess]);

  /**
   * #1368 SaveConflictDialog 「上書きする」 path。
   * editSession.save に force=true を渡して衝突無視 + 強制 commit (last-save-wins)。
   *
   * Codex Round 1 Should-fix: handleSave と同じく reloadBanner stale guard を入れる。
   * conflict dialog 表示中に rename/undo 由来の `genericDefinitionChanged { reload: true }`
   * が来ると、overwrite click が save-conflict だけでなく reload guard も迂回してしまう。
   * stale な def を「上書き save」してしまうと、rename 後の正規 state を巻き戻すため block。
   */
  const handleSaveOverwrite = useCallback(async () => {
    if (!def) return;
    setSaveError("");
    if (reloadBanner) {
      setSaveError("外部更新を検出しました。再読み込みしてから保存してください");
      // 衝突 dialog は閉じて user に reload UI へ誘導する
      setSaveConflict(null);
      return;
    }
    setSaving(true);
    try {
      const sessionId = await ensureEditSession();
      if (!sessionId) {
        setSaveError("EditSession を開始できませんでした");
        return;
      }
      await mcpBridge.request("editSession.update", {
        editSessionId: sessionId,
        payload: def,
      });
      await mcpBridge.request("editSession.save", {
        editSessionId: sessionId,
        force: true,
      });
      postSaveSuccess(def);
    } catch (e: unknown) {
      setSaveError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [def, reloadBanner, ensureEditSession, postSaveSuccess]);

  // Ctrl+S (入力欄の中でも効く)。変更がないときは何もしない
  useSaveShortcut(() => { if (dirty && editing) runReporting(handleSave, "汎用定義の保存"); }, !!def && editing);

  const handleDelete = useCallback(async () => {
    if (!kind || !decodedName) return;
    await deleteGenericDefinition(kind, decodedName);
    navigate(wsPath(`/generic-definition/${kind}`));
  }, [kind, decodedName, navigate, wsPath]);

  if (!kind) {
    return <div style={{ padding: "24px", color: "color-mix(in srgb, var(--hm-hue-red) 80%, var(--hm-fg))" }}>開けません: 汎用定義の種類が分かりません (URL を確かめてください)</div>;
  }

  if (!decodedName) {
    return <div style={{ padding: "24px", color: "color-mix(in srgb, var(--hm-hue-red) 80%, var(--hm-fg))" }}>開けません: 汎用定義の種類か名前が分かりません (URL を確かめてください)</div>;
  }

  if (loading) {
    return <div style={{ padding: "24px" }}><LoadingBlock what="汎用定義" onRetry={() => reload()} /></div>;
  }

  if (error) {
    return <div style={{ padding: "24px", color: "color-mix(in srgb, var(--hm-hue-red) 80%, var(--hm-fg))" }}>この汎用定義を開けませんでした: {String(error).replace(/。$/, "")}。一覧から開き直してください。</div>;
  }

  if (!def) return null;

  const fields = def.fields ?? [];
  const operations = def.operations ?? [];
  const relations = def.relations ?? [];
  const constraints = def.constraints ?? [];

  /**
   * section に紐付く issues を path prefix でフィルタして表示するヘルパー
   */
  function renderSectionIssues(pathPrefixes: string[]) {
    const sectionIssues = issues.filter((iss) =>
      pathPrefixes.some((prefix) => iss.path === prefix || iss.path.startsWith(prefix + "[") || iss.path.startsWith(prefix + ".")),
    );
    if (sectionIssues.length === 0) return null;
    return (
      <div style={{ marginBottom: "8px" }}>
        {sectionIssues.map((iss, idx) => (
          <div
            key={idx}
            style={{
              display: "flex",
              alignItems: "flex-start",
              gap: "6px",
              fontSize: "0.82rem",
              color: iss.severity === "error" ? "var(--hm-danger)" : "var(--hm-warning)",
              background: iss.severity === "error" ? "var(--danger-bg)" : "var(--warning-bg)",
              border: `1px solid ${iss.severity === "error" ? "color-mix(in srgb, var(--hm-danger) 35%, var(--hm-surface))" : "color-mix(in srgb, var(--hm-warning) 35%, var(--hm-surface))"}`,
              borderRadius: "4px",
              padding: "4px 8px",
              marginBottom: "4px",
            }}
          >
            <i
              className={`bi ${iss.severity === "error" ? "bi-x-circle-fill" : "bi-exclamation-triangle-fill"}`}
              style={{ flexShrink: 0, marginTop: "1px" }}
            />
            <span>
              <span style={{ fontFamily: "monospace", marginRight: "4px" }}>[{iss.path}]</span>
              {iss.message}
            </span>
          </div>
        ))}
      </div>
    );
  }

  return (
    <div style={{ height: "100%", display: "flex", flexDirection: "column" }}>
      {/*
        Phase J Must-fix B (#1298 round 5 Codex M-2): rename / undo で backend が
        generic-definition の path 形式 ref (例: `tables/<oldId>`) を書き換えた際の banner。
        編集中 (dirty) なら overwrite せず user に再 load を促し、stale save を回避する。
        EditSession 完全対応は別 ISSUE (#1298 follow-up) で実装。
      */}
      {reloadBanner && (
        <div
          data-testid="generic-definition-reload-banner"
          style={{
            padding: "8px 16px",
            background: "color-mix(in srgb, var(--hm-hue-amber) 9%, var(--hm-surface))",
            borderBottom: "1px solid color-mix(in srgb, var(--hm-hue-amber) 38%, var(--hm-surface))",
            color: "color-mix(in srgb, var(--hm-hue-orange) 80%, var(--hm-fg))",
            fontSize: "0.85rem",
            display: "flex",
            alignItems: "center",
            gap: "12px",
          }}
        >
          <i className="bi bi-exclamation-triangle-fill" />
          <span>
            別の操作 (rename / undo) で本定義の参照が更新された可能性があります。編集内容を確認後、
            「再読み込み」で最新化してください (現在の編集を破棄します)。
          </span>
          <button
            type="button"
            style={{ marginLeft: "auto" }}
            className="btn btn-sm btn-warning"
            onClick={() => reload()}
            data-testid="generic-definition-reload-btn"
          >
            <i className="bi bi-arrow-clockwise" /> 再読み込み
          </button>
        </div>
      )}
      <EditorHeader
        crumbOf="generic-definition"
        crumbList={{ label: `${GENERIC_DEFINITION_KIND_LABELS[kind]}一覧`, open: { type: "generic-definition-list", resourceId: kind, label: `${GENERIC_DEFINITION_KIND_LABELS[kind]}一覧` } }}
        title={<span className="gd-editor-title"><span className="gd-editor-kind">{GENERIC_DEFINITION_KIND_LABELS[kind]}編集</span> <code>{def.name}</code></span>}
        extraRight={
          <>
            {editing && (
              <>
                <button type="button" className="btn btn-outline-secondary btn-sm" onClick={undoEdit} disabled={!undoable.canUndo && !dirty} title="元に戻す (Ctrl+Z)" aria-label="元に戻す" data-testid="gd-undo"><i className="bi bi-arrow-counterclockwise" /></button>
                <button type="button" className="btn btn-outline-secondary btn-sm" onClick={redoEdit} disabled={!undoable.canRedo} title="やり直し (Ctrl+Y)" aria-label="やり直し" data-testid="gd-redo"><i className="bi bi-arrow-clockwise" /></button>
                <UndoHistoryPanel history={undoable.history} present={def} onJump={(d) => { flushHistory(); undoable.jumpTo(d); }} buttonClassName="btn btn-outline-secondary btn-sm" />
              </>
            )}
            {issues.length > 0 && (
              <span style={{ display: "inline-flex", gap: "4px", marginRight: "4px" }}>
                <ValidationBadge severity="error" count={issues.filter((i) => i.severity === "error").length} />
                <ValidationBadge severity="warning" count={issues.filter((i) => i.severity === "warning").length} />
              </span>
            )}
            <button
              className="btn btn-outline-danger btn-sm"
              onClick={() => setShowDeleteConfirm(true)}
              disabled={!editing}
              title={editing ? undefined : "削除は、「編集開始」を押してからできます"}
            >
              削除
            </button>
          </>
        }
        editMode={
          <EditModeToolbar
            inline
            mode={editing ? { kind: "editing" } : { kind: "readonly" }}
            onStartEditing={() => { void startEditing(); }}
            onSave={() => { void handleSave(); }}
            onDiscardClick={() => setShowDiscard(true)}
            onForceReleaseClick={() => undefined}
            saving={saving}
            // 外部の更新を受けたあと (上の帯の「再読み込み」まで) は、保存を止める
            dirty={dirty && !reloadBanner}
          />
        }
      />

      {saveError && (
        <div style={{ padding: "8px 24px", background: "var(--hm-surface-2)", color: "color-mix(in srgb, var(--hm-hue-red) 80%, var(--hm-fg))", fontSize: "0.88rem" }}>
          {saveError}
        </div>
      )}

      {saveSuccess && (
        <div style={{ padding: "8px 24px", background: "var(--hm-surface-2)", color: "color-mix(in srgb, var(--hm-hue-green) 80%, var(--hm-fg))", fontSize: "0.88rem" }}>
          保存しました
        </div>
      )}

      <fieldset disabled={!editing} data-testid="generic-definition-body" style={{ flex: 1, overflow: "auto", padding: "16px 24px", border: 0, margin: 0, minWidth: 0 }}>
        <section style={{ marginBottom: "24px" }}>
          <h3 style={{ fontSize: "1rem", marginBottom: "4px" }}>基本情報</h3>
          {renderSectionIssues(["purpose", "name", "kind"])}
          <div style={{ display: "grid", gridTemplateColumns: "120px 1fr", gap: "10px 16px", alignItems: "start", maxWidth: "700px" }}>
            <label style={labelStyle}>名前</label>
            <input
              type="text"
              value={def.name}
              readOnly
              style={{ ...inputStyle, background: "var(--hm-surface-2)", color: "var(--hm-fg-muted)", cursor: "not-allowed" }}
            />

            <label style={labelStyle}>種別</label>
            <span style={{ padding: "6px 0", fontSize: "0.88rem" }}>
              <span style={{ background: "var(--hm-surface-3)", color: "color-mix(in srgb, var(--hm-hue-blue) 80%, var(--hm-fg))", padding: "2px 8px", borderRadius: "4px", fontFamily: "monospace" }}>
                {def.kind}
              </span>
              <span style={{ marginLeft: "8px", color: "var(--hm-fg-2)" }}>{GENERIC_DEFINITION_KIND_LABELS[def.kind]}</span>
            </span>

            <label style={labelStyle}>
              目的
              <span style={{ color: "color-mix(in srgb, var(--hm-hue-red) 80%, var(--hm-fg))" }}> *</span>
            </label>
            <div>
              <textarea
                value={def.purpose}
                onChange={(e) => updateDef((p) => ({ ...p, purpose: e.target.value }))}
                rows={2}
                style={{ ...inputStyle, resize: "vertical" }}
                placeholder="この定義の目的を 1〜2 行で記述"
              />
              <div style={{ fontSize: "0.75rem", color: def.purpose.length > 200 ? "var(--hm-danger)" : "var(--hm-fg-muted)", textAlign: "right" }}>
                {def.purpose.length}/200
              </div>
            </div>
          </div>
        </section>

        <section style={{ marginBottom: "24px" }}>
          <h3 style={{ fontSize: "1rem", marginBottom: "4px" }}>
            責務
            <span style={{ color: "color-mix(in srgb, var(--hm-hue-red) 80%, var(--hm-fg))" }}> *</span>
            <span style={{ fontSize: "0.8rem", color: "var(--hm-fg-muted)", fontWeight: "normal", marginLeft: "8px" }}>最低 1 件</span>
          </h3>
          {renderSectionIssues(["responsibilities"])}
          {def.responsibilities.map((r, i) => (
            <div key={i} style={{ display: "flex", gap: "8px", marginBottom: "6px" }}>
              <textarea
                value={r}
                onChange={(e) => {
                  const next = [...def.responsibilities];
                  next[i] = e.target.value;
                  updateDef((p) => ({ ...p, responsibilities: next }));
                }}
                rows={1}
                style={{ ...inputStyle, flex: 1, resize: "vertical" }}
                placeholder={`責務 ${i + 1}`}
              />
              <button
                className="btn btn-outline-secondary btn-sm"
                onClick={() => updateDef((p) => ({ ...p, responsibilities: p.responsibilities.filter((_, j) => j !== i) }))}
                style={{ alignSelf: "flex-start" }}
              >
                削除
              </button>
            </div>
          ))}
          <button
            className="btn btn-outline-primary btn-sm"
            onClick={() => updateDef((p) => ({ ...p, responsibilities: [...p.responsibilities, ""] }))}
          >
            + 追加
          </button>
        </section>

        <section style={{ marginBottom: "24px" }}>
          <h3 style={{ fontSize: "1rem", marginBottom: "4px" }}>
            適用領域
            <span style={{ color: "color-mix(in srgb, var(--hm-hue-red) 80%, var(--hm-fg))" }}> *</span>
          </h3>
          {renderSectionIssues(["targets"])}
          <div style={{ display: "flex", gap: "16px" }}>
            {GENERIC_DEFINITION_TARGETS.map((t) => (
              <label key={t} style={{ display: "flex", alignItems: "center", gap: "4px", fontSize: "0.88rem", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={def.targets.includes(t)}
                  onChange={(e) => {
                    const next: GenericDefinitionTarget[] = e.target.checked
                      ? [...def.targets, t]
                      : def.targets.filter((x) => x !== t);
                    updateDef((p) => ({ ...p, targets: next }));
                  }}
                />
                {GENERIC_DEFINITION_TARGET_LABELS[t]}
              </label>
            ))}
          </div>
        </section>

        <section style={{ marginBottom: "24px" }}>
          <h3 style={{ fontSize: "1rem", marginBottom: "4px" }}>フィールド</h3>
          {renderSectionIssues(["fields"])}
          {fields.length > 0 && (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem", marginBottom: "8px" }}>
              <thead>
                <tr style={{ background: "var(--hm-surface-2)" }}>
                  <th style={thStyle}>名前</th>
                  <th style={thStyle}>型</th>
                  <th style={thStyle}>制約</th>
                  <th style={thStyle}>説明</th>
                  <th style={{ ...thStyle, width: "50px" }}></th>
                </tr>
              </thead>
              <tbody>
                {fields.map((f, i) => (
                  <tr key={i}>
                    <td style={tdStyle}>
                      <input
                        value={f.name}
                        onChange={(e) => {
                          const next = fields.map((x, j) => j === i ? { ...x, name: e.target.value } : x);
                          updateDef((p) => ({ ...p, fields: next }));
                        }}
                        style={inputStyle}
                        placeholder="例: fieldName"
                      />
                    </td>
                    <td style={tdStyle}>
                      <input
                        value={f.type}
                        onChange={(e) => {
                          const next = fields.map((x, j) => j === i ? { ...x, type: e.target.value } : x);
                          updateDef((p) => ({ ...p, fields: next }));
                        }}
                        style={inputStyle}
                        placeholder="例: string"
                      />
                    </td>
                    <td style={tdStyle}>
                      <textarea
                        value={(f.constraints ?? []).join("\n")}
                        onChange={(e) => {
                          const cs = e.target.value.split("\n");
                          const next = fields.map((x, j) => j === i ? { ...x, constraints: cs } : x);
                          updateDef((p) => ({ ...p, fields: next }));
                        }}
                        rows={2}
                        style={{ ...inputStyle, resize: "vertical" }}
                        placeholder={"必須\n最大 64 文字"}
                      />
                    </td>
                    <td style={tdStyle}>
                      <input
                        value={f.description ?? ""}
                        onChange={(e) => {
                          const next = fields.map((x, j) => j === i ? { ...x, description: e.target.value } : x);
                          updateDef((p) => ({ ...p, fields: next }));
                        }}
                        style={inputStyle}
                        placeholder="説明"
                      />
                    </td>
                    <td style={tdStyle}>
                      <button
                        className="btn btn-outline-secondary btn-sm"
                        onClick={() => updateDef((p) => ({ ...p, fields: (p.fields ?? []).filter((_, j) => j !== i) }))}
                      >
                        削除
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <button
            className="btn btn-outline-primary btn-sm"
            onClick={() => {
              const newField: GenericField = { name: "", type: "" };
              updateDef((p) => ({ ...p, fields: [...(p.fields ?? []), newField] }));
            }}
          >
            + 行追加
          </button>
        </section>

        <section style={{ marginBottom: "24px" }}>
          <h3 style={{ fontSize: "1rem", marginBottom: "4px" }}>オペレーション</h3>
          {renderSectionIssues(["operations"])}
          {operations.length > 0 && (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem", marginBottom: "8px" }}>
              <thead>
                <tr style={{ background: "var(--hm-surface-2)" }}>
                  <th style={thStyle}>名前</th>
                  <th style={thStyle}>説明</th>
                  <th style={{ ...thStyle, width: "50px" }}></th>
                </tr>
              </thead>
              <tbody>
                {operations.map((op, i) => (
                  <tr key={i}>
                    <td style={tdStyle}>
                      <input
                        value={op.name}
                        onChange={(e) => {
                          const next = operations.map((x, j) => j === i ? { ...x, name: e.target.value } : x);
                          updateDef((p) => ({ ...p, operations: next }));
                        }}
                        style={inputStyle}
                        placeholder="例: operationName"
                      />
                    </td>
                    <td style={tdStyle}>
                      <input
                        value={op.description ?? ""}
                        onChange={(e) => {
                          const next = operations.map((x, j) => j === i ? { ...x, description: e.target.value } : x);
                          updateDef((p) => ({ ...p, operations: next }));
                        }}
                        style={inputStyle}
                        placeholder="説明"
                      />
                    </td>
                    <td style={tdStyle}>
                      <button
                        className="btn btn-outline-secondary btn-sm"
                        onClick={() => updateDef((p) => ({ ...p, operations: (p.operations ?? []).filter((_, j) => j !== i) }))}
                      >
                        削除
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <button
            className="btn btn-outline-primary btn-sm"
            onClick={() => {
              const newOp: GenericOperation = { name: "" };
              updateDef((p) => ({ ...p, operations: [...(p.operations ?? []), newOp] }));
            }}
          >
            + 行追加
          </button>
        </section>

        <section style={{ marginBottom: "24px" }}>
          <h3 style={{ fontSize: "1rem", marginBottom: "4px" }}>リレーション</h3>
          {renderSectionIssues(["relations"])}
          {relations.length > 0 && (
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem", marginBottom: "8px" }}>
              <thead>
                <tr style={{ background: "var(--hm-surface-2)" }}>
                  <th style={thStyle}>種別</th>
                  <th style={thStyle}>参照先</th>
                  <th style={thStyle}>説明</th>
                  <th style={{ ...thStyle, width: "50px" }}></th>
                </tr>
              </thead>
              <tbody>
                {relations.map((rel, i) => (
                  <tr key={i}>
                    <td style={tdStyle}>
                      <select
                        value={rel.kind}
                        onChange={(e) => {
                          const next = relations.map((x, j) => j === i ? { ...x, kind: e.target.value as GenericRelationKind } : x);
                          updateDef((p) => ({ ...p, relations: next }));
                        }}
                        style={inputStyle}
                      >
                        {RELATION_KIND_OPTIONS.map((k) => (
                          <option key={k} value={k}>{RELATION_KIND_LABELS[k]}</option>
                        ))}
                      </select>
                    </td>
                    <td style={tdStyle}>
                      <input
                        value={rel.ref}
                        onChange={(e) => {
                          const next = relations.map((x, j) => j === i ? { ...x, ref: e.target.value } : x);
                          updateDef((p) => ({ ...p, relations: next }));
                        }}
                        style={inputStyle}
                        placeholder="例: generic-definitions/data-contract/OrderForm"
                      />
                    </td>
                    <td style={tdStyle}>
                      <input
                        value={rel.description ?? ""}
                        onChange={(e) => {
                          const next = relations.map((x, j) => j === i ? { ...x, description: e.target.value } : x);
                          updateDef((p) => ({ ...p, relations: next }));
                        }}
                        style={inputStyle}
                        placeholder="説明"
                      />
                    </td>
                    <td style={tdStyle}>
                      <button
                        className="btn btn-outline-secondary btn-sm"
                        onClick={() => updateDef((p) => ({ ...p, relations: (p.relations ?? []).filter((_, j) => j !== i) }))}
                      >
                        削除
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <button
            className="btn btn-outline-primary btn-sm"
            onClick={() => {
              const newRel: GenericRelation = { kind: "uses", ref: "" };
              updateDef((p) => ({ ...p, relations: [...(p.relations ?? []), newRel] }));
            }}
          >
            + 行追加
          </button>
        </section>

        <section style={{ marginBottom: "24px" }}>
          <h3 style={{ fontSize: "1rem", marginBottom: "4px" }}>制約</h3>
          {renderSectionIssues(["constraints"])}
          {constraints.map((c, i) => (
            <div key={i} style={{ display: "flex", gap: "8px", marginBottom: "6px" }}>
              <textarea
                value={c}
                onChange={(e) => {
                  const next = constraints.map((x, j) => j === i ? e.target.value : x);
                  updateDef((p) => ({ ...p, constraints: next }));
                }}
                rows={1}
                style={{ ...inputStyle, flex: 1, resize: "vertical" }}
                placeholder={`制約 ${i + 1}`}
              />
              <button
                className="btn btn-outline-secondary btn-sm"
                onClick={() => updateDef((p) => ({ ...p, constraints: (p.constraints ?? []).filter((_, j) => j !== i) }))}
                style={{ alignSelf: "flex-start" }}
              >
                削除
              </button>
            </div>
          ))}
          <button
            className="btn btn-outline-primary btn-sm"
            onClick={() => updateDef((p) => ({ ...p, constraints: [...(p.constraints ?? []), ""] }))}
          >
            + 追加
          </button>
        </section>

        <KindSections def={def} updateDef={updateDef} renderIssues={renderSectionIssues} />

        <section style={{ marginBottom: "24px" }}>
          <h3 style={{ fontSize: "1rem", marginBottom: "4px" }}>
            マッピングヒント<KeyName>mappingHints</KeyName>
            <span style={{ fontSize: "0.8rem", color: "var(--hm-fg-muted)", fontWeight: "normal", marginLeft: "8px" }}>
              JSON 形式。コード生成 AI 向けのヒント情報
            </span>
          </h3>
          {renderSectionIssues(["mappingHints"])}
          <textarea
            value={def.mappingHints ? JSON.stringify(def.mappingHints, null, 2) : ""}
            onChange={(e) => {
              const raw = e.target.value.trim();
              if (!raw) {
                updateDef((p) => {
                  const { mappingHints: _, ...rest } = p;
                  return rest as GenericDefinition;
                });
                return;
              }
              try {
                const parsed = JSON.parse(raw) as Record<string, unknown>;
                updateDef((p) => ({ ...p, mappingHints: parsed }));
              } catch {
                // 不正 JSON は state に保留、保存時は無視
              }
            }}
            rows={5}
            style={{ ...inputStyle, width: "100%", maxWidth: "600px", resize: "vertical", fontFamily: "monospace", fontSize: "0.82rem" }}
            placeholder={'例:\n{\n  "backend.spring": "...",\n  "frontend.next": "..."\n}'}
          />
        </section>
      </fieldset>

      {showDiscard && (
        <DiscardConfirmDialog onConfirm={() => { void discardEditing(); }} onCancel={() => setShowDiscard(false)} />
      )}

      {showDeleteConfirm && (
        <div style={{
          position: "fixed", inset: 0, background: "rgba(0,0,0,0.4)",
          display: "flex", alignItems: "center", justifyContent: "center", zIndex: 1000,
        }}>
          <div style={{ background: "var(--hm-surface)", borderRadius: "8px", padding: "24px", minWidth: "320px" }}>
            <h3 style={{ marginTop: 0, fontSize: "1rem" }}>削除確認</h3>
            <p style={{ fontSize: "0.9rem" }}>
              <strong>{def.name}</strong> を削除しますか？この操作は元に戻せません。
            </p>
            <div style={{ display: "flex", gap: "8px", justifyContent: "flex-end" }}>
              <button className="btn btn-outline-secondary btn-sm" onClick={() => setShowDeleteConfirm(false)}>
                キャンセル
              </button>
              <button className="btn btn-danger btn-sm" onClick={handleDelete}>
                削除
              </button>
            </div>
          </div>
        </div>
      )}

      {/* #1368: 他 session save との衝突検出ダイアログ (spec §9.3 last-save-wins) */}
      {saveConflict && (
        <SaveConflictDialog
          conflict={saveConflict}
          onOverwrite={() => { handleSaveOverwrite().catch((e) => console.error("[GenericDefinitionEditor] overwrite failed:", e)); }}
          onCancel={() => setSaveConflict(null)}
        />
      )}
    </div>
  );
}

const labelStyle: React.CSSProperties = {
  fontWeight: 600,
  fontSize: "0.88rem",
  paddingTop: "7px",
};

const inputStyle: React.CSSProperties = {
  width: "100%",
  border: "1px solid var(--hm-border-strong)",
  borderRadius: "4px",
  padding: "6px 10px",
  fontSize: "0.88rem",
};

const thStyle: React.CSSProperties = {
  padding: "6px 8px",
  textAlign: "left",
  fontSize: "0.82rem",
  color: "var(--hm-fg-2)",
  borderBottom: "1px solid var(--hm-border-strong)",
  fontWeight: 600,
};

const tdStyle: React.CSSProperties = {
  padding: "4px 8px",
  verticalAlign: "top",
  borderBottom: "1px solid var(--hm-border)",
};
