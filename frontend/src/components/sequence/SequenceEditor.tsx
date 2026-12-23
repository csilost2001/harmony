import { useState, useEffect, useCallback, useRef } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
import type { Sequence, TableColumnRef, TableId, LocalId, Maturity, SemVer } from "../../types/v3";
import { loadSequence, saveSequence } from "../../store/sequenceStore";
import { loadConventions } from "../../store/conventionsStore";
import { loadAllTables } from "../../store/tableStore";
import { mcpBridge } from "../../mcp/mcpBridge";
import { sendDraftUpdate } from "../../utils/draftUpdate";
import { useResourceEditor } from "../../hooks/useResourceEditor";
import { useEditSession } from "../../hooks/useEditSession";
import { useSaveShortcut } from "../../hooks/useSaveShortcut";
import { useSessionUrlSync } from "../../hooks/useSessionUrlSync";
import { EditorHeader, type EditorHeaderSaveReset, type EditorHeaderBackLink } from "../common/EditorHeader";
import { RenameEntityDialog } from "../common/RenameEntityDialog";
import { ReferencesButton } from "../common/ReferencesButton";
import { RenameEntityUndoToast } from "../common/RenameEntityUndoToast";
import { useRenameEntityUndoToast } from "../common/useRenameEntityUndoToast";
import { handleRenameSuccess } from "../../utils/handleRenameSuccess";
import { listSequences } from "../../store/sequenceStore";
import { ServerChangeBanner } from "../common/ServerChangeBanner";
import { EditModeToolbar } from "../editing/EditModeToolbar";
import { EditSessionDropdown } from "../editing/EditSessionDropdown";
import {
  DiscardConfirmDialog,
  ForceReleaseConfirmDialog,
  ForcedOutChoiceDialog,
  AfterForceUnlockChoiceDialog,
} from "../editing/ConfirmDialogs";
import { SaveConflictDialog } from "../editing/SaveConflictDialog";
import { ResumeOrDiscardDialog } from "../editing/ResumeOrDiscardDialog";
import { setDirty as setTabDirty, makeTabId } from "../../store/tabStore";
import { generateSequenceDdl } from "./generateSequenceDdl";
import type { NumberingEntry } from "../../types/v3";
import "../../styles/table.css";
import "../../styles/editMode.css";
import { reportFailure } from "../../utils/failureToast";
import { EntityMarkerSection } from "../common/EntityMarkerSection";
import { authoringWithMarkers } from "../../utils/markerDoc";
import { LoadingBlock } from "../common/LoadingBlock";
import { ownEditSessions } from "../../utils/editSessionHints";

interface TableColumnOption {
  tableId: string;
  tableName: string;
  /** カラム選択用。id (LocalId) を TableColumnRef.columnId として保存、name (DisplayName) は表示用。 */
  columns: Array<{ id: string; name: string }>;
}

export function SequenceEditor() {
  const { sequenceId: rawId } = useParams<{ sequenceId: string }>();
  const sequenceId = rawId ? decodeURIComponent(rawId) : rawId;
  const navigate = useNavigate();
  const { wsPath, wsId } = useWorkspacePath();

  const [ddlOpen, setDdlOpen] = useState(false);
  const [numberingKeys, setNumberingKeys] = useState<Array<{ key: string; entry: NumberingEntry }>>([]);
  const [tableOptions, setTableOptions] = useState<TableColumnOption[]>([]);
  const [addUsedByTableId, setAddUsedByTableId] = useState("");
  const [addUsedByColumnId, setAddUsedByColumnId] = useState("");
  const [addingUsedBy, setAddingUsedBy] = useState(false);
  const [showDiscardDialog, setShowDiscardDialog] = useState(false);
  const [showForceReleaseDialog, setShowForceReleaseDialog] = useState(false);
  const [showResumeDialog, setShowResumeDialog] = useState(false);
  // #1298 I-6 (RFC #1284): id rename refactor 用 state
  const [showRenameDialog, setShowRenameDialog] = useState(false);
  // Phase M Codex SF-1 (#1298 round 8): wsId scoped key
  const [renameUndoToast, setRenameUndoToast] = useRenameEntityUndoToast("sequence", sequenceId, wsId);
  const [allSequenceIds, setAllSequenceIds] = useState<string[]>([]);
  useEffect(() => {
    (async () => {
      try {
        const list = await listSequences();
        setAllSequenceIds(list.map((s) => s.id as unknown as string));
      } catch { /* backend 未接続時は空配列のまま */ }
    })();
  }, [sequenceId]);

  const handleNotFound = useCallback(() => navigate(wsPath("/sequence/list"), { replace: true }), [navigate, wsPath]);

  const sessionId = mcpBridge.getSessionId();

  // URL ?session= 同期 (spec §11.2) — initialEditSessionId を useEditSession に渡すため先に呼ぶ
  const { syncSessionToUrl, initialEditSessionId: initialSequenceSessionId } = useSessionUrlSync({
    resourceType: "sequence",
    resourceId: sequenceId ?? "",
  });

  // P2-2 fix (#907): URL ?session= から復元した initialEditSessionId を渡す (URL 招待 attach 復活)
  // #891 fix: useResourceEditor より前に呼び出し、viewerMode / viewerEditSessionId を渡せるようにする
  const { editSession, mode, loading: sessionLoading, actions, attach, takeOver, saveConflict, onSaveConflictOverwrite, onSaveConflictCancel } = useEditSession({
    resourceType: "sequence",
    resourceId: sequenceId ?? "",
    sessionId,
    editSessionId: initialSequenceSessionId,
  });

  const {
    state: seq,
    isDirty, isSaving, serverChanged,
    update, postSave, handleReset, dismissServerBanner,
    reload,
  } = useResourceEditor<Sequence>({
    tabType: "sequence",
    mtimeKind: "sequence",
    draftKind: "sequence",
    id: sequenceId,
    load: loadSequence,
    save: saveSequence,
    broadcastName: "sequenceChanged",
    broadcastIdField: "sequenceId",
    onNotFound: handleNotFound,
    // #891 fix: viewer mode で mid-edit broadcast を受信するため渡す
    // 新 API では "viewer" | "editing" | "readonly" の 3 値のみ返す (legacy 値は発生しない)
    viewerMode: mode.kind as "viewer" | "editing" | "readonly",
    viewerResourceType: "sequence",
    viewerEditSessionId: editSession?.id,
    // I-7 Round 3 G-5 (#1299 Codex S-R2-1): rename-in-progress 判定の wsId scoping
    wsId,
  });

  const isReadonly = mode.kind !== "editing";

  // #960: 「作成して編集」経由で sessionStorage に flag があれば auto-edit モードで開く。
  // ListView 側で setItem("harmony-auto-edit:sequence:<id>", "1") される。
  // Editor 側で 1 回読んで削除し、 startEditing を発火する。
  const autoEditFiredRef = useRef(false);
  useEffect(() => {
    if (autoEditFiredRef.current) return;
    if (!sequenceId) return;
    if (mode.kind !== "readonly") return;
    if (sessionLoading) return;
    const key = `harmony-auto-edit:sequence:${sequenceId}`;
    if (sessionStorage.getItem(key) !== "1") return;
    autoEditFiredRef.current = true;
    sessionStorage.removeItem(key);
    void actions.startEditing();
  }, [sequenceId, mode.kind, sessionLoading, actions]);

  const seqRef = useRef<Sequence | null>(null);
  useEffect(() => { seqRef.current = seq ?? null; }, [seq]);

  const draftUpdateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const updateWithDraft = useCallback((fn: (s: Sequence) => void) => {
    if (isReadonly) return;
    update(fn);
    if (draftUpdateTimer.current) clearTimeout(draftUpdateTimer.current);
    draftUpdateTimer.current = setTimeout(() => {
      if (!sequenceId || !seqRef.current) return;
      if (editSession?.id) {
        sendDraftUpdate(editSession.id, seqRef.current).catch((err) => reportFailure(err, "下書きの保存"));
      }
    }, 300);
  }, [isReadonly, update, sequenceId, editSession]);

  const handleSave = useCallback(async () => {
    if (isReadonly || isSaving) return;
    // P1 fix (#908 round-5): debounce 中の draft を flush して即送信、その後 conflict check
    if (draftUpdateTimer.current) {
      clearTimeout(draftUpdateTimer.current);
      draftUpdateTimer.current = null;
    }
    if (seqRef.current && editSession?.id) {
      await sendDraftUpdate(editSession.id, seqRef.current);
    }
    // P1 fix (#908): conflict 時は postSave をスキップして clean 化を防ぐ。
    const { conflicted, failed } = await actions.save();
    if (conflicted || failed) return;
    await postSave();
  }, [isReadonly, isSaving, actions, postSave, editSession]);

  const handleDiscard = useCallback(async () => {
    setShowDiscardDialog(false);
    await actions.discard();
    await reload();
  }, [actions, reload]);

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
    await reload();
  }, [actions, reload]);

  useSaveShortcut(() => {
    if (isDirty && !isSaving && !isReadonly) handleSave();
  });

  useEffect(() => {
    if (!sequenceId) return;
    const tabId = makeTabId("sequence", sequenceId);
    setTabDirty(tabId, isDirty);
  }, [sequenceId, isDirty]);

  useEffect(() => {
    if (!sequenceId || sessionLoading) return;
    if (mode.kind !== "readonly") return;
    let cancelled = false;
    (async () => {
      const res = await mcpBridge.request("editSession.list", { resourceType: "sequence", resourceId: sequenceId }) as { sessions: Array<{ state?: string; participants?: Record<string, unknown> }> } | null;
      if (cancelled) return;
      // #980-A: 自分が participant として参加していた Active session のみ対象。
      const mySessionId = mcpBridge.getSessionId();
      // 「前回の編集の続き」になる自分のセッション (見ているだけのものは除く。破棄と同じ判断 #1762)
      const hasMyActiveSession = ownEditSessions(res?.sessions ?? [], mySessionId).length > 0;
      if (hasMyActiveSession) setShowResumeDialog(true);
    })().catch((err) => reportFailure(err, "編集セッションの確認"));
    return () => { cancelled = true; };
  }, [sequenceId, sessionLoading, mode.kind]);

  useEffect(() => {
    mcpBridge.startWithoutEditor();
    (async () => {
      const catalog = await loadConventions();
      if (catalog?.numbering) {
        const entries = Object.entries(catalog.numbering).map(([k, v]) => ({
          key: `@conv.numbering.${k}`,
          entry: v,
        }));
        setNumberingKeys(entries);
      }

      const opts: TableColumnOption[] = [];
      for (const td of await loadAllTables()) { // 全テーブルを 1 回の問い合わせで
        opts.push({
          tableId: td.id,
          tableName: td.name || td.physicalName,
          columns: td.columns.map((c) => ({ id: c.id, name: c.name || c.physicalName })),
        });
      }
      setTableOptions(opts);
    })();
  }, [sequenceId]);

  if (!seq || sessionLoading) {
    return <LoadingBlock what="シーケンス" onRetry={() => { void reload(); }} />;
  }

  const selectedConvEntry = numberingKeys.find((k) => k.key === seq.conventionRef)?.entry ?? null;
  const ddl = generateSequenceDdl(seq);
  const lockedByOther = mode.kind === "locked-by-other" ? mode : null;

  const addUsedBy = () => {
    if (!addUsedByTableId || !addUsedByColumnId) return;
    const entry: TableColumnRef = {
      tableId: addUsedByTableId as TableId,
      columnId: addUsedByColumnId as LocalId,
    };
    updateWithDraft((prev) => {
      prev.usedBy = [...(prev.usedBy ?? []), entry];
    });
    setAddUsedByTableId("");
    setAddUsedByColumnId("");
    setAddingUsedBy(false);
  };

  const removeUsedBy = (idx: number) => {
    updateWithDraft((prev) => {
      prev.usedBy = (prev.usedBy ?? []).filter((_, i) => i !== idx);
    });
  };

  const selectedTable = tableOptions.find((t) => t.tableId === addUsedByTableId);
  const selectedTableColumns = selectedTable?.columns ?? [];

  const columnNameOf = (tableId: string, columnId: string): string => {
    const tbl = tableOptions.find((t) => t.tableId === tableId);
    return tbl?.columns.find((c) => c.id === columnId)?.name ?? columnId;
  };

  return (
    <div className={`table-editor-page${isReadonly ? " readonly-mode" : ""}`}>
      {serverChanged && (
        <ServerChangeBanner onReload={handleReset} onDismiss={dismissServerBanner} />
      )}

      <EditModeToolbar
        mode={mode}
        onStartEditing={actions.startEditing}
        onSave={handleSave}
        onDiscardClick={() => setShowDiscardDialog(true)}
        onForceReleaseClick={() => setShowForceReleaseDialog(true)}
        saving={isSaving}
        dirty={isDirty}
        ownerLabel={lockedByOther?.ownerSessionId}
      />

      {mode.kind === "force-released-pending" && (
        <ForcedOutChoiceDialog
          previousDraftExists={mode.previousDraftExists}
          onChoice={(choice) => actions.handleForcedOut(choice)}
        />
      )}

      {mode.kind === "after-force-unlock" && (
        <AfterForceUnlockChoiceDialog
          previousOwner={mode.previousOwner}
          onChoice={(choice) => actions.handleAfterForceUnlock(choice)}
        />
      )}

      {showResumeDialog && (
        <ResumeOrDiscardDialog
          onResume={handleResumeContinue}
          onDiscard={handleResumeDiscard}
          onCancel={() => setShowResumeDialog(false)}
        />
      )}

      {showDiscardDialog && (
        <DiscardConfirmDialog
          onConfirm={handleDiscard}
          onCancel={() => setShowDiscardDialog(false)}
        />
      )}

      {showForceReleaseDialog && lockedByOther && (
        <ForceReleaseConfirmDialog
          ownerSessionId={lockedByOther.ownerSessionId}
          onConfirm={handleForceRelease}
          onCancel={() => setShowForceReleaseDialog(false)}
        />
      )}

      {saveConflict && (
        <SaveConflictDialog
          conflict={saveConflict}
          onOverwrite={async () => {
            try {
              await onSaveConflictOverwrite();
              await postSave();
            } catch (e) {
              console.error("[SequenceEditor] save overwrite failed:", e);
            }
          }}
          onCancel={onSaveConflictCancel}
        />
      )}

      <EditorHeader
        title={<><i className="bi bi-arrow-repeat" /> シーケンス編集: <code>{seq.physicalName}</code></>}
        backLink={{
          label: "シーケンス一覧",
          onClick: () => navigate(wsPath("/sequence/list")),
        } satisfies EditorHeaderBackLink}
        extraRight={
          <>
            <EditSessionDropdown
              resourceType="sequence"
              resourceId={sequenceId ?? ""}
              currentMode={mode}
              currentSessionId={sessionId}
              onStartEditing={() => { void actions.startEditing(); }}
              onViewerAttached={syncSessionToUrl}
              onAttachAsView={attach}
              onTakeOver={takeOver}
            />
            {sequenceId && <ReferencesButton entityType="sequence" id={sequenceId} name={seq.physicalName || seq.name || ""} />}
            {/* #1298 I-6 (RFC #1284): id rename refactor */}
            <button
              type="button"
              className="btn btn-sm btn-outline-secondary"
              onClick={() => setShowRenameDialog(true)}
              disabled={isReadonly || isDirty}
              title={
                isReadonly
                  ? "編集モードに切り替えてから ID を変更できます"
                  : isDirty
                  ? "未保存の変更があります。保存または破棄してから ID を変更してください"
                  : "ID を変更 (参照している設計もまとめて書き換えます)"
              }
              data-testid="rename-entity-open-btn-sequence"
            >
              <i className="bi bi-tag" /> id 変更
            </button>
          </>
        }
        saveReset={isReadonly ? undefined : {
          isDirty,
          isSaving,
          onSave: handleSave,
          onReset: () => setShowDiscardDialog(true),
        } satisfies EditorHeaderSaveReset}
      />

      <div className="seq-editor-body">
        {/* 4K: 左カラム（基本設定・値設定・規約・使用先） */}
        <div className="seq-editor-left-col">
        <EntityMarkerSection anchorDoc={seq} type="sequence" entity={{ id: String(seq.id), name: seq.name }} markers={seq.authoring?.markers} readOnly={isReadonly} sectionClassName="seq-editor-section"
          onChange={(next) => updateWithDraft((d) => { d.authoring = authoringWithMarkers(d.authoring, next); })} />
        {/* 基本設定 */}
        <section className="seq-editor-section">
          <h3 className="seq-editor-section-title">基本設定</h3>
          <div className="seq-editor-grid">
            <label className="tbl-field">
              <span>物理名</span>
              <input
                type="text"
                value={seq.physicalName}
                readOnly
                className="seq-readonly"
                title="物理名は作成後変更できません"
              />
            </label>
            <label className="tbl-field">
              <span>表示名</span>
              <input
                type="text"
                value={seq.name}
                onChange={(e) => updateWithDraft((prev) => { prev.name = e.target.value; })}
                placeholder="例: 発注番号採番"
                disabled={isReadonly}
              />
            </label>
            <label className="tbl-field">
              <span>説明</span>
              <input
                type="text"
                value={seq.description ?? ""}
                onChange={(e) => updateWithDraft((prev) => { prev.description = e.target.value || undefined; })}
                placeholder="発注番号の採番 (ORD-YYYY-NNNN)"
                disabled={isReadonly}
              />
            </label>
            <label className="tbl-field">
              <span>成熟度</span>
              <select
                value={seq.maturity ?? ""}
                onChange={(e) =>
                  updateWithDraft((prev) => { prev.maturity = (e.target.value || undefined) as Maturity | undefined; })
                }
                disabled={isReadonly}
              >
                <option value="">（未指定）</option>
                <option value="draft">下書き</option>
                <option value="provisional">暫定</option>
                <option value="committed">確定</option>
              </select>
            </label>
            <label className="tbl-field">
              <span>バージョン</span>
              <input
                type="text"
                value={seq.version ?? ""}
                onChange={(e) =>
                  updateWithDraft((prev) => { prev.version = (e.target.value || undefined) as SemVer | undefined; })
                }
                placeholder="例: 1.0.0"
                pattern="^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$"
                disabled={isReadonly}
              />
            </label>
          </div>
        </section>

        {/* 値設定 */}
        <section className="seq-editor-section">
          <h3 className="seq-editor-section-title">値設定</h3>
          <div className="seq-editor-grid seq-editor-grid-4">
            <label className="tbl-field">
              <span>開始値</span>
              <input
                type="number"
                value={seq.startValue ?? 1}
                onChange={(e) => updateWithDraft((prev) => { prev.startValue = Number(e.target.value); })}
                disabled={isReadonly}
              />
            </label>
            <label className="tbl-field">
              <span>増分</span>
              <input
                type="number"
                value={seq.increment ?? 1}
                onChange={(e) => updateWithDraft((prev) => { prev.increment = Number(e.target.value); })}
                disabled={isReadonly}
              />
            </label>
            <label className="tbl-field">
              <span>最小値</span>
              <input
                type="number"
                value={seq.minValue ?? ""}
                placeholder="（省略可）"
                onChange={(e) => updateWithDraft((prev) => {
                  prev.minValue = e.target.value === "" ? undefined : Number(e.target.value);
                })}
                disabled={isReadonly}
              />
            </label>
            <label className="tbl-field">
              <span>最大値</span>
              <input
                type="number"
                value={seq.maxValue ?? ""}
                placeholder="（省略可）"
                onChange={(e) => updateWithDraft((prev) => {
                  prev.maxValue = e.target.value === "" ? undefined : Number(e.target.value);
                })}
                disabled={isReadonly}
              />
            </label>
            <label className="tbl-field">
              <span>キャッシュ</span>
              <input
                type="number"
                value={seq.cache ?? 1}
                min={1}
                onChange={(e) => updateWithDraft((prev) => { prev.cache = Number(e.target.value); })}
                disabled={isReadonly}
              />
            </label>
            <label className="tbl-field seq-field-checkbox">
              <span>CYCLE</span>
              <label className="seq-checkbox-label">
                <input
                  type="checkbox"
                  checked={seq.cycle ?? false}
                  onChange={(e) => updateWithDraft((prev) => { prev.cycle = e.target.checked; })}
                  disabled={isReadonly}
                />
                最大値到達後に最小値に戻る
              </label>
            </label>
          </div>
        </section>

        {/* 規約カタログ連携 */}
        <section className="seq-editor-section">
          <h3 className="seq-editor-section-title">規約カタログ連携</h3>
          <label className="tbl-field">
            <span>対応する規約</span>
            <input
              type="text"
              list="numbering-keys"
              value={seq.conventionRef ?? ""}
              onChange={(e) => updateWithDraft((prev) => { prev.conventionRef = e.target.value || undefined; })}
              placeholder="例: @conv.numbering.orderNumber"
              disabled={isReadonly}
            />
            <datalist id="numbering-keys">
              {numberingKeys.map((k) => (
                <option key={k.key} value={k.key}>{k.entry.description ?? k.entry.format}</option>
              ))}
            </datalist>
          </label>
          {selectedConvEntry && (
            <div className="seq-conv-preview">
              <div className="seq-conv-preview-key">{seq.conventionRef}</div>
              <div className="seq-conv-preview-format">
                <span className="seq-conv-preview-label">format:</span> {selectedConvEntry.format}
              </div>
              {selectedConvEntry.description && (
                <div className="seq-conv-preview-desc">{selectedConvEntry.description}</div>
              )}
              {selectedConvEntry.implementation && (
                <div className="seq-conv-preview-impl">
                  <span className="seq-conv-preview-label">implementation:</span> {selectedConvEntry.implementation}
                </div>
              )}
            </div>
          )}
        </section>

        {/* 使用先 */}
        <section className="seq-editor-section">
          <h3 className="seq-editor-section-title">使用先</h3>
          {(seq.usedBy ?? []).length > 0 && (
            <div className="seq-used-by-list">
              {(seq.usedBy ?? []).map((u, i) => {
                const tbl = tableOptions.find((t) => t.tableId === u.tableId);
                return (
                  <div key={`${u.tableId}.${u.columnId}`} className="seq-used-by-row">
                    <span className="seq-used-by-text">
                      <i className="bi bi-table" /> {tbl?.tableName ?? u.tableId}
                      <span className="seq-used-by-sep">.</span>
                      <code>{columnNameOf(u.tableId, u.columnId)}</code>
                    </span>
                    <button
                      className="seq-used-by-del"
                      onClick={() => removeUsedBy(i)}
                      title="削除"
                      disabled={isReadonly}
                    >
                      <i className="bi bi-x" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
          {addingUsedBy && !isReadonly ? (
            <div className="seq-used-by-add-form">
              <select
                value={addUsedByTableId}
                onChange={(e) => { setAddUsedByTableId(e.target.value); setAddUsedByColumnId(""); }}
              >
                <option value="">テーブルを選択...</option>
                {tableOptions.map((t) => (
                  <option key={t.tableId} value={t.tableId}>{t.tableName}</option>
                ))}
              </select>
              <select
                value={addUsedByColumnId}
                onChange={(e) => setAddUsedByColumnId(e.target.value)}
                disabled={!addUsedByTableId}
              >
                <option value="">列を選択...</option>
                {selectedTableColumns.map((c) => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
              <button
                className="tbl-btn tbl-btn-primary"
                onClick={addUsedBy}
                disabled={!addUsedByTableId || !addUsedByColumnId}
              >
                追加
              </button>
              <button
                className="tbl-btn tbl-btn-ghost"
                onClick={() => { setAddingUsedBy(false); setAddUsedByTableId(""); setAddUsedByColumnId(""); }}
              >
                キャンセル
              </button>
            </div>
          ) : (
            <button
              className="tbl-btn tbl-btn-ghost seq-add-used-by-btn"
              onClick={() => setAddingUsedBy(true)}
              disabled={isReadonly}
            >
              <i className="bi bi-plus-lg" /> 使用先を追加
            </button>
          )}
        </section>

        </div>{/* seq-editor-left-col */}

        {/* DDL プレビュー（4K: 右カラムに常時表示） */}
        <section className="seq-editor-section seq-editor-ddl-section">
          <button
            className="seq-ddl-toggle"
            onClick={() => setDdlOpen((v) => !v)}
          >
            <i className={`bi bi-chevron-${ddlOpen ? "down" : "right"}`} />
            DDL プレビュー (CREATE SEQUENCE)
          </button>
          {/* 常に描く。狭い画面は開閉で見せ、幅の広い画面は右カラムに常時出す (CSS) */}
          <pre className={`seq-ddl-preview${ddlOpen ? " open" : ""}`}>{ddl}</pre>
        </section>
      </div>

      {/* #1298 I-6 (RFC #1284): id rename refactor dialog */}
      {showRenameDialog && sequenceId && (
        <RenameEntityDialog
          entityType="sequence"
          currentId={sequenceId}
          currentName={seq.physicalName || seq.name || ""}
          existingIds={allSequenceIds}
          // Phase J SF-α (#1298 round 5 Opus SF-1): dialog open 時の existingIds rehydration
          fetchExistingIds={async () => (await listSequences()).map((s) => s.id)}
          onClose={() => setShowRenameDialog(false)}
          onSuccess={(newId, operationId, extra) => {
            setShowRenameDialog(false);
            handleRenameSuccess({
              entityType: "sequence",
              oldId: sequenceId,
              newId,
              label: seq.physicalName || seq.name || newId,
              navigate,
              wsPath,
              wsId,
            });
            setRenameUndoToast({
              operationId, oldId: sequenceId, newId,
              ttlMs: extra?.ttlMs,
            });
          }}
        />
      )}

      {renameUndoToast && (
        <RenameEntityUndoToast
          operationId={renameUndoToast.operationId}
          oldId={renameUndoToast.oldId}
          newId={renameUndoToast.newId}
          ttlMs={renameUndoToast.ttlMs}
          entityLabel="シーケンス"
          onUndo={() => {
            handleRenameSuccess({
              entityType: "sequence",
              oldId: renameUndoToast.newId,
              newId: renameUndoToast.oldId,
              label: seq.physicalName || seq.name || renameUndoToast.oldId,
              navigate,
              wsPath,
              wsId,
            });
            setRenameUndoToast(null);
          }}
          onDismiss={() => setRenameUndoToast(null)}
        />
      )}
    </div>
  );
}
