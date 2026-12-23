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

  const { mode, loading: sessionLoading, isDirtyForTab, actions, attach, takeOver, saveConflict, onSaveConflictOverwrite, onSaveConflictCancel } = useEditSession({
    resourceType: "extension",
    resourceId: active,
    sessionId,
  });

  const isReadonly = mode.kind !== "editing";

  /**
   * P1 派生 fix (#911): handleSave は kind / content を引数で受けるため、
   * SaveConflictDialog の onOverwrite が body 書き込みを再実行できるよう、最後の save 試行時の引数を保持する。
   * conflict ダイアログ表示中は新たな save が起きないため ref で 1 件だけ保持すれば十分。
   */
  const lastSaveArgsRef = useRef<{ kind: ExtensionKind; content: unknown } | null>(null);

  const load = useCallback(async (forceReload = false) => {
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
      const { conflicted, failed } = await actions.save();
      if (conflicted || failed) return;
      await mcpBridge.request("saveExtensionPackage", { type: kind, content });
      setMessage("保存しました。");
      await load(true);
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  }, [isReadonly, actions, load]);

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

  const tabProps: ExtensionTabProps = { bundle, saving, onSave: handleSave, isReadonly };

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
              await onSaveConflictOverwrite();
              if (args) {
                await mcpBridge.request("saveExtensionPackage", { type: args.kind, content: args.content });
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

      <EditModeToolbar
        mode={mode}
        onStartEditing={() => { void actions.startEditing(); }}
        onSave={() => {/* extensions save is per-tab */}}
        onDiscardClick={() => setShowDiscardDialog(true)}
        onForceReleaseClick={() => setShowForceReleaseDialog(true)}
        saving={saving}
        ownerLabel={lockedByOther?.ownerSessionId}
      />

      {/* #994: collab UX 整合 — Viewer attach / take-over / 新規 draft / 履歴 */}
      <div className="extensions-session-row">
        <EditSessionDropdown
          resourceType="extension"
          resourceId={active}
          currentMode={mode}
          currentSessionId={sessionId}
          onStartEditing={() => { void actions.startEditing(); }}
          onAttachAsView={attach}
          onTakeOver={takeOver}
        />
      </div>

      <div className="extensions-header">
        <div>
          <h1 className="extensions-title">
            <i className="bi bi-puzzle" aria-hidden="true" />
            拡張管理
          </h1>
          <div className="extensions-description">
            data/extensions のステップ型・フィールド型・トリガー・DB 操作・レスポンス型を管理します。
          </div>
        </div>
        <button type="button" className="btn btn-outline-secondary btn-sm" onClick={() => void load(true)} disabled={loading || saving}>
          <i className="bi bi-arrow-clockwise me-1" />
          再読み込み
        </button>
      </div>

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
