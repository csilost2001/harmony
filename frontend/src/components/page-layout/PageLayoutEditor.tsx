/**
 * PageLayoutEditor — ページレイアウト構造編集 (pl-3, #1024)
 *
 * SequenceEditor.tsx を踏襲。
 * 編集対象:
 *  - name / description / maturity
 *  - regions[] (追加 / 削除 / 並び替え)
 *  - assignments (region → gadget Screen の割り当て)
 *  - processFlowId (optional)
 */

import { maturityLabel } from "@harmony/shared";
import { useState, useEffect, useCallback, useRef } from "react";
import { useParams, useNavigate } from "react-router-dom";
import { useWorkspacePath } from "../../hooks/useWorkspacePath";
import DOMPurify from "dompurify";
import type { Maturity, ScreenId } from "../../types/v3";
import type { PageLayout, PageLayoutRegion } from "../../store/pageLayoutStore";
import { loadPageLayout, savePageLayout, listPageLayouts } from "../../store/pageLayoutStore";
import { RenameEntityDialog } from "../common/RenameEntityDialog";
import { ReferencesButton } from "../common/ReferencesButton";
import { RenameEntityUndoToast } from "../common/RenameEntityUndoToast";
import { useRenameEntityUndoToast } from "../common/useRenameEntityUndoToast";
import { handleRenameSuccess } from "../../utils/handleRenameSuccess";
import { mcpBridge } from "../../mcp/mcpBridge";
import { sendDraftUpdate } from "../../utils/draftUpdate";
import { useResourceEditor } from "../../hooks/useResourceEditor";
import { useEditSession } from "../../hooks/useEditSession";
import { useSaveShortcut } from "../../hooks/useSaveShortcut";
import { useSessionUrlSync } from "../../hooks/useSessionUrlSync";
import { EditorHeader, type EditorHeaderSaveReset } from "../common/EditorHeader";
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
import { ResumeDraftBanner } from "../editing/ResumeDraftBanner";
import { useLeftoverDraft } from "../../hooks/useLeftoverDraft";
import { endEditingOrConfirm } from "../../utils/endEditing";
import { setDirty as setTabDirty, makeTabId } from "../../store/tabStore";
import { MaturityBadge } from "../process-flow/MaturityBadge";
import { loadProject } from "../../store/flowStore";
import { DESIGN_DOC_CSS, layoutToHtml } from "@harmony/shared";
import { loadScreenEntity } from "../../store/screenStore";
import { loadLayoutComponents } from "../../store/layoutComponentStore";
import {
  PAGE_LAYOUT_PATTERNS,
  buildPatternRegions,
  getPatternById,
  getRegionRole,
  inferPageLayoutPattern,
  isContentSlotRegion,
} from "./layoutPatterns";
import "../../styles/table.css";
import "../../styles/editMode.css";
import "../../styles/pageLayoutManager.css";
import { reportFailure } from "../../utils/failureToast";
import { isImeComposing } from "../../utils/imeKeys";
import { showToast } from "../../utils/toast";
import { EntityMarkerSection } from "../common/EntityMarkerSection";
import { authoringWithMarkers } from "../../utils/markerDoc";
import { LoadingBlock } from "../common/LoadingBlock";
import { KeyName } from "../common/KeyName";
import { loadViewDefinitionsByIds, referencedViewDefinitionIds } from "../screen-layout/useReferencedViewDefinitions";

const MATURITY_OPTIONS: Maturity[] = ["draft", "provisional", "committed"];
// 成熟度の名前は、どの画面でも 下書き / 暫定 / 確定 (docs/spec/ui-terms.md 1.1)
const MATURITY_LABELS: Record<Maturity, string> = {
  draft: maturityLabel("draft"),
  provisional: maturityLabel("provisional"),
  committed: maturityLabel("committed"),
};

const RESERVED_REGION_NAMES = ["header", "sidebar", "footer", "main"];

interface GadgetScreenOption {
  id: string;
  name: string;
}

interface PageScreenOption {
  id: string;
  name: string;
}

export function PageLayoutEditor() {
  const { pageLayoutId: rawId } = useParams<{ pageLayoutId: string }>();
  const pageLayoutId = rawId ? decodeURIComponent(rawId) : rawId;
  const navigate = useNavigate();
  const { wsPath, wsId } = useWorkspacePath();

  const [gadgetScreens, setGadgetScreens] = useState<GadgetScreenOption[]>([]);
  const [pageScreens, setPageScreens] = useState<PageScreenOption[]>([]);
  const [samplePageId, setSamplePageId] = useState("");
  const [previewHtmlByScreenId, setPreviewHtmlByScreenId] = useState<Record<string, string>>({});
  const [previewLoading, setPreviewLoading] = useState(false);
  const [showDiscardDialog, setShowDiscardDialog] = useState(false);
  const [showForceReleaseDialog, setShowForceReleaseDialog] = useState(false);
  // #1298 I-6 (RFC #1284): id rename refactor 用 state
  const [showRenameDialog, setShowRenameDialog] = useState(false);
  // Phase M Codex SF-1 (#1298 round 8): wsId scoped key
  const [renameUndoToast, setRenameUndoToast] = useRenameEntityUndoToast("pageLayout", pageLayoutId, wsId);
  const [allPageLayoutIds, setAllPageLayoutIds] = useState<string[]>([]);
  useEffect(() => {
    (async () => {
      try {
        const list = await listPageLayouts();
        setAllPageLayoutIds(list.map((pl) => pl.id as unknown as string));
      } catch { /* backend 未接続時は空配列のまま */ }
    })();
  }, [pageLayoutId]);

  const [regionNameError, setRegionNameError] = useState<string>("");
  const [newRegionName, setNewRegionName] = useState("");
  const [newRegionDescription, setNewRegionDescription] = useState("");

  const handleNotFound = useCallback(
    () => navigate(wsPath("/page-layout/list"), { replace: true }),
    [navigate, wsPath],
  );

  const sessionId = mcpBridge.getSessionId();

  const { syncSessionToUrl, initialEditSessionId } = useSessionUrlSync({
    resourceType: "page-layout",
    resourceId: pageLayoutId ?? "",
  });

  const {
    editSession, mode, loading: sessionLoading,
    actions, attach, takeOver,
    saveConflict, onSaveConflictOverwrite, onSaveConflictCancel,
  } = useEditSession({
    resourceType: "page-layout",
    resourceId: pageLayoutId ?? "",
    sessionId,
    editSessionId: initialEditSessionId,
  });

  const {
    state: pl, baseline,
    isDirty, isSaving, serverChanged,
    update, beginSave, postSave, hasUnsavedChanges, handleReset, dismissServerBanner,
    reload,
  } = useResourceEditor<PageLayout>({
    tabType: "page-layout",
    mtimeKind: "pageLayout",
    draftKind: "page-layout",
    id: pageLayoutId,
    load: loadPageLayout,
    save: savePageLayout,
    broadcastName: "pageLayoutChanged",
    broadcastIdField: "pageLayoutId",
    onNotFound: handleNotFound,
    viewerMode: mode.kind as "viewer" | "editing" | "readonly",
    viewerResourceType: "page-layout",
    viewerEditSessionId: editSession?.id,
    // I-7 Round 3 G-5 (#1299 Codex S-R2-1): rename-in-progress 判定の wsId scoping
    wsId,
  });

  const isReadonly = mode.kind !== "editing";

  // auto-edit (「作成して編集」経由)
  const autoEditFiredRef = useRef(false);
  useEffect(() => {
    if (autoEditFiredRef.current) return;
    if (!pageLayoutId) return;
    if (mode.kind !== "readonly") return;
    if (sessionLoading) return;
    const key = `harmony-auto-edit:page-layout:${pageLayoutId}`;
    if (sessionStorage.getItem(key) !== "1") return;
    autoEditFiredRef.current = true;
    sessionStorage.removeItem(key);
    void actions.startEditing();
  }, [pageLayoutId, mode.kind, sessionLoading, actions]);

  const plRef = useRef<PageLayout | null>(null);
  useEffect(() => { plRef.current = pl ?? null; }, [pl]);

  const draftUpdateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const updateWithDraft = useCallback((fn: (s: PageLayout) => void) => {
    if (isReadonly) return;
    update(fn);
    if (draftUpdateTimer.current) clearTimeout(draftUpdateTimer.current);
    draftUpdateTimer.current = setTimeout(() => {
      if (!pageLayoutId || !plRef.current) return;
      if (editSession?.id) {
        sendDraftUpdate(editSession.id, plRef.current).catch((err) => reportFailure(err, "下書きの保存"));
      }
    }, 300);
  }, [isReadonly, update, pageLayoutId, editSession]);

  const handleSave = useCallback(async () => {
    if (isReadonly || isSaving) return;
    if (draftUpdateTimer.current) {
      clearTimeout(draftUpdateTimer.current);
      draftUpdateTimer.current = null;
    }
    // 保存する中身を覚える (応答までの間に打った変更を、保存済みと扱わない #1764)
    beginSave();
    if (plRef.current && editSession?.id) {
      await sendDraftUpdate(editSession.id, plRef.current);
    }
    const { conflicted, failed } = await actions.save();
    if (conflicted || failed) return;
    await postSave();
  }, [isReadonly, isSaving, actions, postSave, editSession, beginSave]);

  const handleDiscard = useCallback(async () => {
    setShowDiscardDialog(false);
    await actions.discard();
    await reload();
  }, [actions, reload]);

  const handleForceRelease = useCallback(async () => {
    setShowForceReleaseDialog(false);
    await actions.forceReleaseOther();
  }, [actions]);

  useSaveShortcut(() => {
    if (isDirty && !isSaving && !isReadonly) void handleSave();
  });

  useEffect(() => {
    if (!pageLayoutId) return;
    const tabId = makeTabId("page-layout", pageLayoutId);
    setTabDirty(tabId, isDirty);
  }, [pageLayoutId, isDirty]);

  // 前回の編集の続き: 中身が原本と同じなら何も出さず、違えば帯で出す (#1764)
  const resume = useLeftoverDraft({
    resourceType: "page-layout",
    resourceId: pageLayoutId,
    enabled: !!pl && !sessionLoading && mode.kind === "readonly",
    draftKind: "page-layout",
    getOriginal: () => baseline,
    startEditing: actions.startEditing,
    attach,
    reset: handleReset,
  });

  // gadget Screen 一覧をロード
  useEffect(() => {
    mcpBridge.startWithoutEditor();
    loadProject().then((project) => {
      const screens = project.screens ?? [];
      setGadgetScreens(screens
        .filter((s) => s.purpose === "gadget")
        .map((s) => ({ id: String(s.id), name: String(s.name) })));
      setPageScreens(screens
        .filter((s) => (s.purpose ?? "page") === "page")
        .map((s) => ({ id: String(s.id), name: String(s.name) })));
    }).catch((err) => reportFailure(err, "ページレイアウトの読み込み"));
  }, []);

  useEffect(() => {
    if (!pageLayoutId || sessionLoading) return;
    syncSessionToUrl(editSession?.id ?? "");
  }, [pageLayoutId, sessionLoading, editSession?.id, syncSessionToUrl]);

  useEffect(() => {
    if (!pl) return;
    const previewScreenIds = [
      ...Object.entries(pl.assignments ?? {})
        .filter(([regionName]) => !isContentSlotRegion(regionName))
        .map(([, screenId]) => String(screenId))
        .filter(Boolean),
      samplePageId,
    ].filter(Boolean);

    const uniqueIds = [...new Set(previewScreenIds)];
    if (uniqueIds.length === 0) {
      let cancelled = false;
      queueMicrotask(() => {
        if (cancelled) return;
        setPreviewHtmlByScreenId({});
        setPreviewLoading(false);
      });
      return () => { cancelled = true; };
    }

    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) setPreviewLoading(true);
    });
    // gadget / サンプル画面の業務部品レイアウトを、設計書と同じ描画で読み取り専用に合成する
    loadLayoutComponents().catch(() => []).then((defs) => Promise.all(uniqueIds.map(async (screenId) => {
      try {
        const screen = await loadScreenEntity(screenId);
        // 一覧表の列をビュー定義に任せている項目は、そのビュー定義の列で見本を描く (#1854)
        const viewDefs = screen.layout ? await loadViewDefinitionsByIds(referencedViewDefinitionIds((screen.items ?? []) as never)) : [];
        const html = screen.layout ? layoutToHtml(screen.layout, (screen.items ?? []) as never, defs, viewDefs) : "";
        return [screenId, html] as const;
      } catch {
        return [screenId, ""] as const;
      }
    }))).then((entries) => {
      if (cancelled) return;
      setPreviewHtmlByScreenId(Object.fromEntries(entries.filter(([, html]) => html)));
    }).finally(() => {
      if (!cancelled) setPreviewLoading(false);
    });

    return () => { cancelled = true; };
  }, [pl, samplePageId]);

  if (!pl || sessionLoading) {
    return <LoadingBlock what="ページレイアウト" onRetry={() => { void reload(); }} />;
  }

  const lockedByOther = mode.kind === "locked-by-other" ? mode : null;

  const regionNames = new Set((pl.regions ?? []).map((r) => r.name));

  const handleAddRegion = () => {
    const name = newRegionName.trim();
    if (!name) return;
    if (!/^[a-z][a-zA-Z0-9_-]*$/.test(name)) {
      setRegionNameError("領域の名前は英小文字で始まり、英数字・_ ・- のみ使用できます");
      return;
    }
    if (name === "content") {
      setRegionNameError("領域名 content は古い名前です。本文の領域には main を使ってください");
      return;
    }
    if (regionNames.has(name)) {
      setRegionNameError(`領域の名前 "${name}" は既に使われています`);
      return;
    }
    setRegionNameError("");
    updateWithDraft((s) => {
      s.regions = [...(s.regions ?? []), { name, description: newRegionDescription.trim() || undefined }];
    });
    setNewRegionName("");
    setNewRegionDescription("");
  };

  const handleRemoveRegion = (name: string) => {
    updateWithDraft((s) => {
      s.regions = (s.regions ?? []).filter((r) => r.name !== name);
      if (s.assignments) {
        delete s.assignments[name];
      }
    });
  };

  const handleMoveRegion = (idx: number, direction: "up" | "down") => {
    updateWithDraft((s) => {
      const regions = [...(s.regions ?? [])];
      const swapIdx = direction === "up" ? idx - 1 : idx + 1;
      if (swapIdx < 0 || swapIdx >= regions.length) return;
      [regions[idx], regions[swapIdx]] = [regions[swapIdx], regions[idx]];
      s.regions = regions;
    });
  };

  const handleUpdateRegionDescription = (idx: number, description: string) => {
    updateWithDraft((s) => {
      const regions = [...(s.regions ?? [])];
      regions[idx] = { ...regions[idx], description: description || undefined };
      s.regions = regions as PageLayoutRegion[];
    });
  };

  const handleAssignmentChange = (regionName: string, screenId: string) => {
    updateWithDraft((s) => {
      const assignments = { ...(s.assignments ?? {}) };
      if (screenId) {
        // Round 6 Phase C: assignments value は ScreenId brand 型 (canonical 統一)。
        // UI input は plain string で受け取り、entity-typed brand に narrowing する。
        assignments[regionName] = screenId as ScreenId;
      } else {
        delete assignments[regionName];
      }
      s.assignments = assignments;
    });
  };

  const currentPattern = inferPageLayoutPattern(pl.regions);
  const selectedSamplePage = pageScreens.find((screen) => screen.id === samplePageId) ?? null;
  const gadgetNameById = new Map(gadgetScreens.map((screen) => [screen.id, screen.name]));
  const orphanAssignments = Object.entries(pl.assignments ?? {})
    .filter(([regionName]) => !regionNames.has(regionName) || isContentSlotRegion(regionName));

  const handlePatternChange = (patternId: string) => {
    const pattern = getPatternById(patternId);
    if (pattern.id === "custom") return;
    updateWithDraft((s) => {
      const nextRegions = buildPatternRegions(pattern);
      const assignableRegionNames = new Set(nextRegions
        .filter((region) => !isContentSlotRegion(region.name))
        .map((region) => region.name));
      const nextAssignments: PageLayout["assignments"] = {};
      for (const [regionName, screenId] of Object.entries(s.assignments ?? {})) {
        if (assignableRegionNames.has(regionName)) {
          nextAssignments[regionName] = screenId;
        }
      }
      s.regions = nextRegions;
      s.assignments = nextAssignments;
    });
  };

  const saveReset: EditorHeaderSaveReset | undefined = isReadonly ? undefined : {
    isDirty,
    isSaving,
    onSave: handleSave,
    onReset: () => setShowDiscardDialog(true),
  };

  return (
    <div className="table-editor-page">
      {/* ─── Dialogs ──────────────────────────────────────────────────── */}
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

      {resume.leftover && (
        <ResumeDraftBanner leftover={resume.leftover} onContinue={resume.onContinue} onDiscard={resume.onDiscard} />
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
              console.error("[PageLayoutEditor] save overwrite failed:", e);
            }
          }}
          onCancel={onSaveConflictCancel}
        />
      )}


      {/* ─── Header ───────────────────────────────────────────────────── */}
      <EditorHeader
        crumbOf="page-layout"
        editMode={
          <>
            <EditSessionDropdown
              resourceType="page-layout"
              resourceId={pageLayoutId ?? ""}
              currentMode={mode}
              currentSessionId={sessionId}
              onStartEditing={() => { void actions.startEditing(); }}
              onViewerAttached={syncSessionToUrl}
              onAttachAsView={attach}
              onTakeOver={takeOver}
            />
            <EditModeToolbar
              inline
              mode={mode}
              onStartEditing={actions.startEditing}
              onSave={handleSave}
              onDiscardClick={() => { void endEditingOrConfirm({ hasUnsavedChanges, isSaving: () => isSaving, end: handleDiscard, confirm: () => setShowDiscardDialog(true) }); }}
              onForceReleaseClick={() => setShowForceReleaseDialog(true)}
              saving={isSaving}
              dirty={isDirty}
              ownerLabel={lockedByOther?.ownerSessionId}
            />
          </>
        }
        title={<><i className="bi bi-layout-wtf" /> レイアウトマネージャ: <code>{pl.name}</code></>}
        more={[{
          // #1298 I-6 (RFC #1284): id rename refactor
          key: "rename-id", testId: "rename-entity-open-btn-page-layout", label: "ID を変更 (参照している設計もまとめて書き換え)…", icon: "bi-tag",
          disabled: isReadonly || isDirty,
          disabledReason: isReadonly ? "編集モードに切り替えてから ID を変更できます" : "未保存の変更があります。保存または破棄してから ID を変更してください",
          onClick: () => setShowRenameDialog(true),
        }]}
        extraRight={
          <>
            {pageLayoutId && <ReferencesButton entityType="pageLayout" id={pageLayoutId} name={pl.name || ""} />}
          </>
        }
        saveReset={saveReset}
      />

      {serverChanged && (
        <ServerChangeBanner onDismiss={dismissServerBanner} onReload={() => { void reload(); }} />
      )}

      <div className="table-editor-content page-layout-editor-content">
        <EntityMarkerSection anchorDoc={pl} type="pageLayout" entity={{ id: String(pl.id), name: pl.name }} markers={pl.authoring?.markers} readOnly={isReadonly} sectionClassName="tbl-editor-section plm-compact-section"
          onChange={(next) => updateWithDraft((d) => { d.authoring = authoringWithMarkers(d.authoring, next); })} />
        {/* ─── 基本情報 ─────────────────────────────────────────────── */}
        <section className="tbl-editor-section plm-compact-section">
          <h3 className="tbl-editor-section-title">基本情報</h3>
          <div className="plm-basic-grid">
            <label className="tbl-field">
              <span>名前</span>
              <input
                type="text"
                value={pl.name}
                onChange={(e) => updateWithDraft((s) => { s.name = e.target.value as typeof s.name; })}
                disabled={isReadonly}
                className="tbl-input"
              />
            </label>
            <label className="tbl-field">
              <span>成熟度</span>
              <select
                value={pl.maturity ?? "draft"}
                onChange={(e) => updateWithDraft((s) => { s.maturity = e.target.value as Maturity; })}
                disabled={isReadonly}
                className="tbl-select"
              >
                {MATURITY_OPTIONS.map((m) => (
                  <option key={m} value={m}>{MATURITY_LABELS[m]}</option>
                ))}
              </select>
            </label>
          </div>
          <details className="plm-details">
            <summary>
              <i className="bi bi-sliders" /> 詳細設定
            </summary>
            <div className="plm-details-grid">
              <label className="tbl-field plm-details-wide">
                <span>説明</span>
                <textarea
                  value={pl.description ?? ""}
                  onChange={(e) => updateWithDraft((s) => { s.description = e.target.value || undefined; })}
                  disabled={isReadonly}
                  rows={2}
                  className="tbl-input"
                />
              </label>
              <label className="tbl-field plm-details-wide">
                <span>処理フロー<KeyName>processFlowId</KeyName> <small className="tbl-field-hint">(任意)</small></span>
                <input
                  type="text"
                  value={pl.processFlowId ?? ""}
                  onChange={(e) => updateWithDraft((s) => { s.processFlowId = (e.target.value || undefined) as typeof s.processFlowId; })}
                  disabled={isReadonly}
                  placeholder="例: order-entry-flow (処理フローの ID)"
                  className="tbl-input"
                />
              </label>
            </div>
          </details>
        </section>

        {/* ─── Layout Manager ───────────────────────────────────────── */}
        <section className="tbl-editor-section plm-compact-section">
          <h3 className="tbl-editor-section-title">
            レイアウトパターン <span className="tbl-editor-badge">{currentPattern.label}</span>
          </h3>
          <div className="plm-pattern-row">
            <label className="tbl-field plm-pattern-select">
              <span>パターン</span>
              <select
                value={currentPattern.id}
                onChange={(e) => handlePatternChange(e.target.value)}
                disabled={isReadonly}
                className="tbl-select"
                data-testid="page-layout-pattern-select"
              >
                {PAGE_LAYOUT_PATTERNS.map((pattern) => (
                  <option key={pattern.id} value={pattern.id}>{pattern.label}</option>
                ))}
                {currentPattern.id === "custom" && <option value="custom">カスタム</option>}
              </select>
            </label>
            <div className="plm-pattern-description">
              <span>{currentPattern.description}</span>
              <small>
                <code>main</code> は、各ページの本文が入る領域です。
              </small>
            </div>
          </div>
        </section>

        <section className="tbl-editor-section">
          <div className="plm-preview-header">
            <div>
              <h3 className="tbl-editor-section-title">合成プレビュー</h3>
              <p className="tbl-editor-section-desc">
                Gadget とサンプル画面を読み取り専用で合成します。ここでは Gadget や画面本文は編集しません。
              </p>
            </div>
            <label className="tbl-field plm-sample-select">
              <span>サンプル表示画面</span>
              <select
                value={samplePageId}
                onChange={(e) => setSamplePageId(e.target.value)}
                className="tbl-select"
                data-testid="page-layout-sample-page-select"
              >
                <option value="">未選択</option>
                {pageScreens.map((screen) => (
                  <option key={screen.id} value={screen.id}>{screen.name}</option>
                ))}
              </select>
            </label>
          </div>

          {orphanAssignments.length > 0 && (
            <div className="tbl-editor-hint warning" data-testid="page-layout-orphan-assignments">
              <i className="bi bi-exclamation-triangle" />
              {" "}無くなった領域、または本文の領域への割り当てがあります:
              {" "}{orphanAssignments.map(([regionName]) => regionName).join(", ")}
            </div>
          )}

          <style>{DESIGN_DOC_CSS}</style>
          <div
            className={`plm-preview ${currentPattern.previewClassName}`}
            data-testid="page-layout-composition-preview"
          >
            {previewLoading && (
              <div className="plm-preview-loading">
                <i className="bi bi-hourglass-split" /> プレビューを読み込み中...
              </div>
            )}
            {(pl.regions ?? []).map((region) => {
              const role = getRegionRole(region.name);
              const assignedId = (pl.assignments ?? {})[region.name];
              const assignedName = assignedId ? gadgetNameById.get(String(assignedId)) ?? String(assignedId) : "";
              const assignedHtml = assignedId ? previewHtmlByScreenId[String(assignedId)] : "";
              const samplePageHtml = samplePageId ? previewHtmlByScreenId[samplePageId] : "";
              return (
                <div
                  key={region.name}
                  className={`plm-region plm-region-${role}`}
                  data-region={region.name}
                  data-testid={`page-layout-slot-${region.name}`}
                >
                  <div className="plm-region-label">
                    <code>{region.name}</code>
                    {isContentSlotRegion(region.name) && <span>本文の領域</span>}
                  </div>
                  {isContentSlotRegion(region.name) ? (
                    <div className="plm-content-preview" data-testid="page-layout-content-slot-preview">
                      {samplePageHtml ? (
                        <>
                          <div className="plm-readonly-tag">page: {selectedSamplePage?.name ?? samplePageId}</div>
                          <div
                            className="plm-design-body hd-doc" data-theme-audit-skip
                            dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(samplePageHtml) }}
                          />
                        </>
                      ) : (
                        <>
                          <i className="bi bi-window" />
                          <strong>{selectedSamplePage?.name ?? "コンテンツがここに表示されます"}</strong>
                          {selectedSamplePage && <small>{selectedSamplePage.id}</small>}
                        </>
                      )}
                    </div>
                  ) : assignedId ? (
                    <div className="plm-gadget-preview" data-testid={`page-layout-gadget-preview-${region.name}`}>
                      {assignedHtml ? (
                        <>
                          <div className="plm-readonly-tag">gadget: {assignedName}</div>
                          <div
                            className="plm-design-body hd-doc" data-theme-audit-skip
                            dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(assignedHtml) }}
                          />
                        </>
                      ) : (
                        <>
                          <i className="bi bi-puzzle-fill" />
                          <strong>{assignedName}</strong>
                          <small>{String(assignedId)}</small>
                        </>
                      )}
                    </div>
                  ) : (
                    <div className="plm-empty-preview">
                      <i className="bi bi-plus-square-dotted" />
                      <span>Gadget 未割り当て</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        {/* ─── Regions ──────────────────────────────────────────────── */}
        <section className="tbl-editor-section">
          <h3 className="tbl-editor-section-title">
            領域 <KeyName>Regions</KeyName> <span className="tbl-editor-badge">{(pl.regions ?? []).length}</span>
          </h3>
          <p className="tbl-editor-section-desc">
            予約名: <code>header</code> / <code>sidebar</code> / <code>footer</code> / <code>main</code>。
            <code>main</code> / <code>content</code> は、ページの本文が入る領域です。
          </p>
          <table className="tbl-inline-table">
            <thead>
              <tr>
                <th style={{ width: "36px" }} />
                <th>領域の名前</th>
                <th>説明</th>
                <th style={{ width: "80px" }} />
              </tr>
            </thead>
            <tbody>
              {(pl.regions ?? []).map((region, idx) => (
                <tr
                  key={region.name}
                  className={RESERVED_REGION_NAMES.includes(region.name) ? "tbl-row-reserved" : undefined}
                  onKeyDown={(e) => {
                    // Alt+↑↓ = この region を上下へ、Alt+Delete = 削除 (表の入力欄の中でも使える。ほかの編集画面と同じ操作)
                    if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || isImeComposing(e)) return;
                    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
                      e.preventDefault();
                      handleMoveRegion(idx, e.key === "ArrowUp" ? "up" : "down");
                      // 動いたあと、同じ region の欄へフォーカスを戻す (並びが変わるので、描画のあとで)
                      const to = idx + (e.key === "ArrowUp" ? -1 : 1);
                      const tbody = e.currentTarget.parentElement;
                      setTimeout(() => tbody?.children[to]?.querySelector<HTMLInputElement>("input")?.focus(), 0);
                    } else if (e.key === "Delete") {
                      e.preventDefault();
                      // 削除ボタンと同じ: content slot (本文が嵌まる region) は削除できない
                      if (isContentSlotRegion(region.name)) { showToast("本文の領域は削除できません", "info"); return; }
                      handleRemoveRegion(region.name);
                    }
                  }}
                >
                  <td>
                    <div className="tbl-reorder-btns">
                      <button
                        className="tbl-icon-btn"
                        onClick={() => handleMoveRegion(idx, "up")}
                        disabled={isReadonly || idx === 0}
                        title="上へ"
                      >
                        <i className="bi bi-chevron-up" />
                      </button>
                      <button
                        className="tbl-icon-btn"
                        onClick={() => handleMoveRegion(idx, "down")}
                        disabled={isReadonly || idx === (pl.regions?.length ?? 0) - 1}
                        title="下へ"
                      >
                        <i className="bi bi-chevron-down" />
                      </button>
                    </div>
                  </td>
                  <td>
                    <code className="region-name-code">{region.name}</code>
                    {RESERVED_REGION_NAMES.includes(region.name) && (
                      <span className="tbl-reserved-badge" title="予約された領域の名前">予約</span>
                    )}
                  </td>
                  <td>
                    <input
                      type="text"
                      value={region.description ?? ""}
                      onChange={(e) => handleUpdateRegionDescription(idx, e.target.value)}
                      disabled={isReadonly}
                      placeholder="用途を記述..."
                      className="tbl-input tbl-input-sm"
                    />
                  </td>
                  <td>
                    <button
                      className="tbl-icon-btn danger"
                      onClick={() => handleRemoveRegion(region.name)}
                      disabled={isReadonly || isContentSlotRegion(region.name)}
                      title={isContentSlotRegion(region.name) ? "本文の領域は削除できません" : "削除"}
                    >
                      <i className="bi bi-trash" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {!isReadonly && (
            <div className="tbl-add-row">
              <div className="tbl-add-row-fields">
                <input
                  type="text"
                  value={newRegionName}
                  onChange={(e) => { setNewRegionName(e.target.value); setRegionNameError(""); }}
                  placeholder="領域の名前 (例: breadcrumb)"
                  className={`tbl-input tbl-input-sm${regionNameError ? " input-error" : ""}`}
                  onKeyDown={(e) => { if (e.key === "Enter" && !isImeComposing(e)) handleAddRegion(); }}
                />
                <input
                  type="text"
                  value={newRegionDescription}
                  onChange={(e) => setNewRegionDescription(e.target.value)}
                  placeholder="説明 (任意)"
                  className="tbl-input tbl-input-sm"
                />
                <button
                  className="tbl-btn tbl-btn-ghost"
                  onClick={handleAddRegion}
                  disabled={!newRegionName.trim()}
                >
                  <i className="bi bi-plus" /> 追加
                </button>
              </div>
              {regionNameError && (
                <div className="tbl-field-error">{regionNameError}</div>
              )}
            </div>
          )}
        </section>

        {/* ─── Assignments ──────────────────────────────────────────── */}
        <section className="tbl-editor-section">
          <h3 className="tbl-editor-section-title">
            割り当て <KeyName>Assignments</KeyName> <span className="tbl-editor-badge">{Object.keys(pl.assignments ?? {}).length}</span>
          </h3>
          <p className="tbl-editor-section-desc">
            各領域に置くガジェット (部品の画面) を選びます。
            本文の領域には、ページの本文が入るため、選べません。
          </p>
          {gadgetScreens.length === 0 && (
            <div className="tbl-editor-hint">
              <i className="bi bi-info-circle" />
              {" "}置けるガジェットがまだありません。
              「ガジェット一覧」でガジェットを作ってください。
            </div>
          )}
          <table className="tbl-inline-table">
            <thead>
              <tr>
                <th>領域</th>
                <th>置くガジェット</th>
              </tr>
            </thead>
            <tbody>
              {(pl.regions ?? [])
                .filter((r) => !isContentSlotRegion(r.name))
                .map((region) => (
                  <tr key={region.name}>
                    <td>
                      <code className="region-name-code">{region.name}</code>
                    </td>
                    <td>
                      <select
                        value={(pl.assignments ?? {})[region.name] ?? ""}
                        onChange={(e) => handleAssignmentChange(region.name, e.target.value)}
                        disabled={isReadonly}
                        className="tbl-select tbl-select-sm"
                      >
                        <option value="">— 未割り当て —</option>
                        {gadgetScreens.map((s) => (
                          <option key={s.id} value={s.id}>{s.name}</option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </section>

      </div>

      {/* ─── maturity badge (bottom corner) ──────────────────────────── */}
      <div style={{ position: "fixed", bottom: 16, right: 16 }}>
        <MaturityBadge maturity={pl.maturity} />
      </div>

      {/* #1298 I-6 (RFC #1284): id rename refactor dialog */}
      {showRenameDialog && pageLayoutId && (
        <RenameEntityDialog
          entityType="pageLayout"
          currentId={pageLayoutId}
          currentName={pl.name || ""}
          existingIds={allPageLayoutIds}
          // Phase J SF-α (#1298 round 5 Opus SF-1): dialog open 時の existingIds rehydration
          fetchExistingIds={async () => (await listPageLayouts()).map((p) => p.id)}
          onClose={() => setShowRenameDialog(false)}
          onSuccess={(newId, operationId, extra) => {
            setShowRenameDialog(false);
            handleRenameSuccess({
              entityType: "pageLayout",
              oldId: pageLayoutId,
              newId,
              label: pl.name || newId,
              navigate,
              wsPath,
              wsId,
            });
            setRenameUndoToast({
              operationId, oldId: pageLayoutId, newId,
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
          entityLabel="ページレイアウト"
          onUndo={() => {
            handleRenameSuccess({
              entityType: "pageLayout",
              oldId: renameUndoToast.newId,
              newId: renameUndoToast.oldId,
              label: pl.name || renameUndoToast.oldId,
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
