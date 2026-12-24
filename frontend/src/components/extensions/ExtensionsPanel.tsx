import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { mcpBridge } from "../../mcp/mcpBridge";
import { loadExtensionsFromBundle, type RawExtensionsBundle } from "../../schemas/loadExtensions";
import { StepsTab } from "./StepsTab";
import { FieldTypesTab } from "./FieldTypesTab";
import { TriggersTab } from "./TriggersTab";
import { DbOperationsTab } from "./DbOperationsTab";
import { ResponseTypesTab } from "./ResponseTypesTab";
import { useEditSession } from "../../hooks/useEditSession";
import { EditModeToolbar } from "../editing/EditModeToolbar";
import { EditorHeader } from "../common/EditorHeader";
import { EditSessionDropdown } from "../editing/EditSessionDropdown";
import {
  DiscardConfirmDialog,
  ForceReleaseConfirmDialog,
  ForcedOutChoiceDialog,
  AfterForceUnlockChoiceDialog,
} from "../editing/ConfirmDialogs";
import { ResumeOrDiscardDialog } from "../editing/ResumeOrDiscardDialog";
import { SaveConflictDialog } from "../editing/SaveConflictDialog";
import { setDirty as setTabDirty, makeTabId } from "../../store/tabStore";
import "../../styles/extensions.css";
import "../../styles/editMode.css";
import { reportFailure } from "../../utils/failureToast";
import { ownEditSessions } from "../../utils/editSessionHints";

export type ExtensionKind = "steps" | "fieldTypes" | "triggers" | "dbOperations" | "responseTypes";

export interface ExtensionTabProps {
  bundle: RawExtensionsBundle;
  saving: boolean;
  onSave: (kind: ExtensionKind, content: unknown) => Promise<void>;
  isReadonly?: boolean;
}

const TABS: Array<{ key: ExtensionKind; label: string; icon: string }> = [
  { key: "steps", label: "ステップ型", icon: "bi-diagram-2" },
  { key: "fieldTypes", label: "フィールド型", icon: "bi-input-cursor-text" },
  { key: "triggers", label: "トリガー", icon: "bi-lightning-charge" },
  { key: "dbOperations", label: "DB 操作", icon: "bi-database-gear" },
  { key: "responseTypes", label: "レスポンス型", icon: "bi-braces" },
];

function isTabKey(value: string | null): value is ExtensionKind {
  return TABS.some((tab) => tab.key === value);
}

export function ExtensionsPanel() {
  const [searchParams, setSearchParams] = useSearchParams();
  // active tab は URL ( ?tab=... ) を source of truth として render 中 derive する。
  // 旧実装は useState + useEffect で URL → local state を sync していたが、
  // react-hooks/set-state-in-effect (#1385) に従い render-derive へ移行。
  // 更新は常に setSearchParams 経由で行う (handleDiscard / setActiveTab)。
  const active = useMemo<ExtensionKind>(() => {
    const tab = searchParams.get("tab");
    return isTabKey(tab) ? tab : "steps";
  }, [searchParams]);
  const [bundle, setBundle] = useState<RawExtensionsBundle>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [showDiscardDialog, setShowDiscardDialog] = useState(false);
  const [showForceReleaseDialog, setShowForceReleaseDialog] = useState(false);
  const [showResumeDialog, setShowResumeDialog] = useState(false);
  // tab switching confirm: pending tab to switch to after confirm
  const [pendingTab, setPendingTab] = useState<ExtensionKind | null>(null);

  const sessionId = mcpBridge.getSessionId();

  const { editSession, mode, loading: sessionLoading, isDirtyForTab, actions, attach, takeOver, saveConflict, saveCheckConflict, saveCommit, onSaveConflictCancel } = useEditSession({
    resourceType: "extension",
    resourceId: active,
    sessionId,
  });

  const isReadonly = mode.kind !== "editing";
  // 編集中のセッション (読む前に元の版を覚え直してもらう相手 #1775)。依存を増やさないよう ref で持つ
  const editingSessionRef = useRef<string | null>(null);
  useEffect(() => { editingSessionRef.current = !isReadonly && editSession?.id ? editSession.id : null; }, [isReadonly, editSession?.id]);

  /**
   * P1 派生 fix (#911): handleSave は kind / content を引数で受けるため、
   * SaveConflictDialog の onOverwrite が body 書き込みを再実行できるよう、最後の save 試行時の引数を保持する。
   * conflict ダイアログ表示中は新たな save が起きないため ref で 1 件だけ保持すれば十分。
   */
  const lastSaveArgsRef = useRef<{ kind: ExtensionKind; content: unknown } | null>(null);

  const load = useCallback(async (forceReload = false, opts?: { rebase?: boolean }) => {
    // 編集中に読み直すときは、読む**前に**編集セッションの元の版を覚え直してもらい、応答を待ってから読む (#1775)
    const sid = editingSessionRef.current;
    if (opts?.rebase && sid) await mcpBridge.request("editSession.rebase", { editSessionId: sid }).catch((e) => console.warn("[ExtensionsPanel] 読み直しの知らせに失敗", e));
    setLoading(true);
    const next = await mcpBridge.getExtensions(forceReload);
    setBundle(next);
    setLoading(false);
  }, []);

  useEffect(() => {
    // async IIFE で await を挟んで effect body 内同期 setState を回避する
    // (react-hooks/set-state-in-effect #1385)。
    let cancelled = false;
    void (async () => {
      await load();
      if (cancelled) return;
    })();
    const unsub = mcpBridge.onExtensionsChanged(() => {
      // 編集中は読み直さない (読み直すと各タブが作り直され、打っている内容が黙って消えていた #1775)。
      // 知らせだけ出し、保存のときは上書き確認になる
      if (editingSessionRef.current) {
        setMessage("拡張が、ほかの所 (AI など) で更新されました。このまま保存すると上書き確認が出ます。読み直すには「再読み込み」を押してください (編集中の内容は消えます)");
        return;
      }
      void load(true);
    });
    return () => { cancelled = true; unsub(); };
  }, [load]);

  // タブ dirty マーク
  useEffect(() => {
    const tabId = makeTabId("extensions", "main");
    setTabDirty(tabId, isDirtyForTab);
  }, [isDirtyForTab]);

  // 復元ダイアログ (readonly + draft 存在時)
  useEffect(() => {
    if (sessionLoading) return;
    if (mode.kind !== "readonly") return;
    let cancelled = false;
    (async () => {
      const res = await mcpBridge.request("editSession.list", { resourceType: "extension", resourceId: active }) as { sessions: Array<{ state?: string; participants?: Record<string, unknown> }> } | null;
      if (cancelled) return;
      // #980-A: 自分が participant として参加していた Active session のみ対象。
      // 他人の session の場合は ResumeOrDiscardDialog を出さない。
      const mySessionId = mcpBridge.getSessionId();
      // 「前回の編集の続き」になる自分のセッション (見ているだけのものは除く。破棄と同じ判断 #1762)
      const hasMyActiveSession = ownEditSessions(res?.sessions ?? [], mySessionId).length > 0;
      if (hasMyActiveSession) setShowResumeDialog(true);
    })().catch((err) => reportFailure(err, "編集セッションの確認"));
    return () => { cancelled = true; };
  }, [active, sessionLoading, mode.kind]);

  const setActiveTab = (key: ExtensionKind) => {
    if (key === active) return;
    // タブ切替: 編集中なら確認
    if (isDirtyForTab) {
      setPendingTab(key);
      setShowDiscardDialog(true);
      return;
    }
    // active は searchParams から derive されるため、setSearchParams のみで切替完了
    setSearchParams({ tab: key });
  };

  // 編集を始めたとき、元の版を覚えてから読み直す (元の版 = この画面が実際に読んだ中身の版 #1775)。
  // 各タブは開いたときの中身を持ち続けるので、編集の前に最新を読む
  // 読み直しが済むまでは、欄を使えないままにする。各タブは読み直すと作り直されるので、その前に足した行・打った内容が黙って消えていた
  const editStartRef = useRef<string | null>(null);
  const [freshSessionId, setFreshSessionId] = useState<string | null>(null);
  useEffect(() => {
    const sid = !isReadonly && editSession?.id ? editSession.id : null;
    if (!sid) { editStartRef.current = null; return; }
    if (editStartRef.current === sid) return;
    editStartRef.current = sid;
    editingSessionRef.current = sid;
    void load(true, { rebase: true })
      .catch((err) => { setLoading(false); reportFailure(err, "拡張の読み直し"); })
      .finally(() => setFreshSessionId(sid));
  }, [isReadonly, editSession?.id, load]);

  const summary = useMemo(() => loadExtensionsFromBundle(bundle), [bundle]);

  const handleSave = useCallback(async (kind: ExtensionKind, content: unknown) => {
    if (isReadonly) return;
    // P1 派生 fix (#911): SaveConflictDialog の onOverwrite が再現できるよう引数を ref に保持。
    lastSaveArgsRef.current = { kind, content };
    setSaving(true);
    setMessage(null);
    try {
      // P1 fix (#908 Opus round-3): conflict check を本体書き込み前に実行
      // actions.save() は conflict 時 { conflicted: true } を返す (postSave / 本体書き込みをスキップして dialog 経由で対処)
      // 2 段の保存 (確かめ → 本体を書く → 保存の記録): 本体に書けなかったら、保存の記録も「保存しました」も残さない (#1775 の 4)
      const check = await saveCheckConflict();
      if (check.conflicted || check.failed) return;
      await mcpBridge.request("saveExtensionPackage", { type: kind, content });
      const commit = await saveCommit();
      if (commit.failed) { setMessage("本体は書きましたが、保存の記録を付けられませんでした。もう一度保存してください"); return; }
      setMessage("保存しました。");
      await load(true);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [isReadonly, saveCheckConflict, saveCommit, load]);

  const handleDiscard = useCallback(async () => {
    if (pendingTab) {
      // タブ切替確認で「破棄して切替」
      setShowDiscardDialog(false);
      await actions.discard();
      await load(true);
      // active は searchParams から derive されるため、setSearchParams のみで切替完了
      setSearchParams({ tab: pendingTab });
      setPendingTab(null);
    } else {
      setShowDiscardDialog(false);
      await actions.discard();
      await load(true);
    }
  }, [pendingTab, actions, load, setSearchParams]);

  const handleDiscardCancel = useCallback(() => {
    setShowDiscardDialog(false);
    setPendingTab(null);
  }, []);

  const handleForceRelease = useCallback(async () => {
    setShowForceReleaseDialog(false);
    await actions.forceReleaseOther();
  }, [actions]);

  const handleResumeContinue = useCallback(async () => {
    setShowResumeDialog(false);
    await actions.startEditing();
  }, [actions]);

  const handleResumeDiscard = useCallback(async () => {
    setShowResumeDialog(false);
    await actions.discard();
    await load(true);
  }, [actions, load]);

  const lockedByOther = mode.kind === "locked-by-other" ? mode : null;

  // 保存の間も使えないままにする (保存のあとも読み直してタブを作り直すので、その間に打った内容が消える)
  const fieldsLocked = isReadonly || saving || freshSessionId !== (editSession?.id ?? null);
  const tabProps: ExtensionTabProps = { bundle, saving, onSave: handleSave, isReadonly: fieldsLocked };

  return (
    <div className={`extensions-panel${isReadonly ? " readonly-mode" : ""}`}>
      {showDiscardDialog && (
        <DiscardConfirmDialog
          onConfirm={() => { void handleDiscard(); }}
          onCancel={handleDiscardCancel}
        />
      )}
      {showForceReleaseDialog && lockedByOther && (
        <ForceReleaseConfirmDialog
          ownerSessionId={lockedByOther.ownerSessionId}
          ownerLabel={lockedByOther.ownerLabel}
          onConfirm={() => { void handleForceRelease(); }}
          onCancel={() => setShowForceReleaseDialog(false)}
        />
      )}
      {mode.kind === "force-released-pending" && (
        <ForcedOutChoiceDialog
          previousDraftExists={mode.previousDraftExists}
          onChoice={(choice) => { void actions.handleForcedOut(choice); if (choice !== "continue") void load(true); }}
        />
      )}
      {mode.kind === "after-force-unlock" && (
        <AfterForceUnlockChoiceDialog
          previousOwner={mode.previousOwner}
          onChoice={(choice) => { void actions.handleAfterForceUnlock(choice); if (choice === "discard") void load(true); }}
        />
      )}
      {showResumeDialog && (
        <ResumeOrDiscardDialog
          onResume={() => { void handleResumeContinue(); }}
          onDiscard={() => { void handleResumeDiscard(); }}
          onCancel={() => setShowResumeDialog(false)}
        />
      )}

      {saveConflict && (
        <SaveConflictDialog
          conflict={saveConflict}
          onOverwrite={async () => {
            // P1 派生 fix (#911): backend force save 後に extension package 本体を書き込み + cleanup を実行する。
            // extension は backend editSession.save で write skip されるため、ここで saveExtensionPackage を呼ぶ。
            const args = lastSaveArgsRef.current;
            setSaving(true);
            try {
              // 上書き: 本体を書いてから保存の記録を付ける (書けなければ記録しない #1775 の 4)
              if (args) {
                await mcpBridge.request("saveExtensionPackage", { type: args.kind, content: args.content });
                const commit = await saveCommit();
                if (commit.failed) { setMessage("本体は書きましたが、保存の記録を付けられませんでした。もう一度保存してください"); return; }
                setMessage("保存しました。");
                await load(true);
              }
            } catch (e) {
              console.error("[ExtensionsPanel] save overwrite failed:", e);
              setMessage(e instanceof Error ? e.message : String(e));
            } finally {
              setSaving(false);
            }
          }}
          onCancel={onSaveConflictCancel}
        />
      )}

      {/* 頁の見出し: パンくず・説明・再読み込みと、編集の状態 (1 行 #1765) */}
      <EditorHeader
        crumbOf="extensions"
        title={<span className="extensions-description">data/extensions のステップ型・フィールド型・トリガー・DB 操作・レスポンス型を管理します。</span>}
        extraRight={
          <button type="button" className="btn btn-outline-secondary btn-sm" onClick={() => void load(true, { rebase: true })} disabled={loading || saving}>
            <i className="bi bi-arrow-clockwise me-1" />
            再読み込み
          </button>
        }
        editMode={
          <>
            {/* #994: collab UX 整合 — Viewer attach / take-over / 新規 draft / 履歴 */}
            <EditSessionDropdown
              resourceType="extension"
              resourceId={active}
              currentMode={mode}
              currentSessionId={sessionId}
              onStartEditing={() => { void actions.startEditing(); }}
              onAttachAsView={attach}
              onTakeOver={takeOver}
            />
            <EditModeToolbar
              inline
              mode={mode}
              onStartEditing={() => { void actions.startEditing(); }}
              onSave={() => {/* extensions save is per-tab */}}
              onDiscardClick={() => setShowDiscardDialog(true)}
              onForceReleaseClick={() => setShowForceReleaseDialog(true)}
              saving={saving}
              ownerLabel={lockedByOther?.ownerSessionId}
            />
          </>
        }
      />

      {message ? <div className="alert alert-info py-2">{message}</div> : null}
      {summary.errors.length > 0 ? (
        <div className="alert alert-warning py-2">
          {summary.errors.map((issue, index) => (
            <div key={index}>{issue.message}</div>
          ))}
        </div>
      ) : null}

      <ul className="extensions-tabs" role="tablist">
        {TABS.map((tab) => (
          <li className="extensions-tab-item" role="presentation" key={tab.key}>
            <button
              type="button"
              className={`extensions-tab${active === tab.key ? " active" : ""}`}
              role="tab"
              aria-selected={active === tab.key}
              onClick={() => setActiveTab(tab.key)}
            >
              <i className={`bi ${tab.icon} me-1`} />
              {tab.label}
            </button>
          </li>
        ))}
      </ul>

      <div className="extensions-content">
        {loading ? (
          <div className="text-muted">読み込み中...</div>
        ) : (
          <>
            {active === "steps" && <StepsTab {...tabProps} />}
            {active === "fieldTypes" && <FieldTypesTab {...tabProps} />}
            {active === "triggers" && <TriggersTab {...tabProps} />}
            {active === "dbOperations" && <DbOperationsTab {...tabProps} />}
            {active === "responseTypes" && <ResponseTypesTab {...tabProps} />}
          </>
        )}
      </div>
    </div>
  );
}
