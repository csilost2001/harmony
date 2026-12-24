/**
 * 画面の設計 (#1768 仕様 docs/spec/screen-unified-editor.md 2.1・4.2)。1 つの画面に 1 つのタブ・1 つの編集。
 *
 * 頁の見出しに「デザイン | 表で見る」の切り替えを置き、今の 2 つの画面 (画面デザイナ・項目定義の表) を、同じ 1 つの編集
 * (useScreenEditorHost) に載せて描き分ける。切り替えは編集ではない (元に戻すの履歴に積まない)。切り替えの前に、打ちかけの欄を
 * 確定させる (欄を離れたのと同じ。X-13)。窓と帯 (続き・破棄・強制解除・保存の衝突・サーバの変更) は、ここで 1 つだけ出す。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { urlIsForScreen, useScreenEditorHost, type ScreenEditorHost } from "./useScreenEditorHost";
import { ScreenLayoutDesigner } from "../screen-layout/ScreenLayoutDesigner";
import { ScreenItemsView, type ItemsAction } from "../screen-items/ScreenItemsView";
import { ServerChangeBanner } from "../common/ServerChangeBanner";
import { ResumeDraftBanner } from "../editing/ResumeDraftBanner";
import { DiscardConfirmDialog, ForceReleaseConfirmDialog, ForcedOutChoiceDialog, AfterForceUnlockChoiceDialog } from "../editing/ConfirmDialogs";
import { SaveConflictDialog } from "../editing/SaveConflictDialog";
import { EditSessionDropdown } from "../editing/EditSessionDropdown";
import { EditModeToolbar } from "../editing/EditModeToolbar";
import { NEW_DRAFT_EXISTS_REASON } from "./useLegacyScreenDrafts";
import { LegacyBaseChangedDialog, LegacyChooserDialog, LegacyContentDialog, LegacyDraftsBanner } from "./LegacyDrafts";
import { reportFailure, runReporting } from "../../utils/failureToast";
import { useSaveShortcut } from "../../hooks/useSaveShortcut";
import { setTabView, type ScreenEditorView } from "../../store/tabStore";
import type { ScreenItem } from "../../types/v3";
import { swapViewPath } from "./screenEditorView";
import { showToast } from "../../utils/toast";
import type { DetailTab } from "../screen-layout/inspector/inspectorModel";
import "../../styles/screenEditor.css";

export type { ScreenEditorView };

export interface ScreenEditorProps {
  screenId: string;
  screenName?: string;
  isActive?: boolean;
  /** 開いている表示 (タブが覚えている。URL の道で決まる) */
  view?: ScreenEditorView;
}

export function ScreenEditor({ screenId, screenName, isActive = true, view = "design" }: ScreenEditorProps) {
  const host = useScreenEditorHost({ screenId, isActive });
  const navigate = useNavigate();
  // 表で見るで選んだ項目 ⇔ デザインで選んだ部品の項目 (切り替えても選びを保つ。仕様 2.1)
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null);
  // 右の詳細で開いているタブ (見た目 / データ / 動き / チェック)。表示を切り替えても保つ (仕様 2.1)
  const [detailTab, setDetailTab] = useState<DetailTab>("look");
  // 表で見るの「デザインに置く」: デザインに移って、その項目を置く (仕様 2.4)。デザインの頭の項目 ID: 表で見るの ID の欄へ移る (仕様 2.6)
  const [placeRequest, setPlaceRequest] = useState<{ itemId: string; seq: number } | null>(null);
  const [editItemIdRequest, setEditItemIdRequest] = useState<{ itemId: string; seq: number } | null>(null);
  const [itemsActionRequest, setItemsActionRequest] = useState<{ action: ItemsAction; seq: number } | null>(null);

  // 描いている表示。開いている表示 (view。URL とタブで決まる) から 1 つ遅らせて持つ: 切り替え (ボタン・戻る / 進む・Ctrl+K で同じ画面の
  // ほかの表示を開く) のときは、打ちかけの欄を確定させ、欄を離れたときの処理 (項目 ID の改名の参照の確かめ) が済んで描き終わってから
  // 描き替える。先に外すと、改名の確認の窓が外れた表示に向かい、部品と処理フローの参照を古い ID のまま置き去りにする (X-10)
  const [renderedView, setRenderedView] = useState<ScreenEditorView>(view);
  const switchView = useCallback((to: ScreenEditorView) => {
    if (to === view) return;
    setTabView(screenId, to);
    const { pathname, search, hash } = window.location;
    if (/\/screen\/(?:design|items)\//.test(pathname)) navigate(swapViewPath(pathname, search, hash, to), { replace: true });
  }, [view, screenId, navigate]);

  useSaveShortcut(() => { runReporting(host.save, "画面の保存"); }, isActive && host.editable);

  const viewSwitch = <ScreenViewSwitch view={renderedView} onSwitch={switchView} />;
  const placeInDesign = useCallback((itemId: string) => {
    setPlaceRequest((r) => ({ itemId, seq: (r?.seq ?? 0) + 1 }));
    setSelectedItemId(itemId);
    switchView("design");
  }, [switchView]);
  const itemsAction = useCallback((action: ItemsAction) => {
    setItemsActionRequest((r) => ({ action, seq: (r?.seq ?? 0) + 1 }));
    switchView("items");
  }, [switchView]);
  const editItemId = useCallback((itemId: string) => {
    setEditItemIdRequest((r) => ({ itemId, seq: (r?.seq ?? 0) + 1 }));
    setSelectedItemId(itemId);
    switchView("items");
  }, [switchView]);
  const editMode = <ScreenEditorEditMode host={host} />;

  const itemLabel = useMemo(() => {
    const items = (host.baseline?.items ?? []) as ScreenItem[];
    return (id: string) => items.find((i) => i.id === id)?.label || id;
  }, [host.baseline]);
  // 前の版の続きの [続ける] を押せない理由: 編集中 / 新しい画面の「前回の編集の続き」(保存していない変更) がある (上書きして消さない。仕様 4.4)
  const continueDisabledReason = host.mode.kind !== "readonly"
    ? "今の編集を保存して「編集を終える」を押してから続けられます"
    : host.resume.leftover && !host.resume.leftover.heldOnly ? NEW_DRAFT_EXISTS_REASON : null;
  const legacy = host.legacy;
  const viewing = legacy.viewing;
  const copyItem = useCallback((itemId: string) => {
    const from = (viewing?.payload as { items?: ScreenItem[] } | null)?.items ?? [];
    const src = from.find((i) => i.id === itemId);
    host.updateWithDraft((d) => {
      const at = d.items.findIndex((i) => i.id === itemId);
      if (!src) { if (at >= 0) d.items.splice(at, 1); return; }
      if (at >= 0) d.items[at] = structuredClone(src);
      else d.items.push(structuredClone(src));
    });
  }, [viewing, host]);

  // 表で見るは、見えているタブでだけ描く (いつも開いておく画面のタブの中で、表が 2 つ以上にならないように。前の版の項目定義と同じ)。
  // 見えなくなる (別のアプリのタブへ移る・戻るボタン) ときも、切り替えと同じく、欄を離れたときの処理が済んでから外す。
  // 改名の確認に答えていない (止める理由がある) あいだは外さずに残し、戻ったときに窓が見える。
  // 文書・元に戻すの履歴・セッションは host が持つので、外しても残る
  const rootRef = useRef<HTMLDivElement>(null);
  const [itemsMounted, setItemsMounted] = useState(isActive);
  if (isActive && !itemsMounted) setItemsMounted(true);
  const { settleCommits } = host;
  useEffect(() => {
    const needSwap = view !== renderedView;
    const needHide = !isActive && itemsMounted && renderedView === "items";
    if (!needSwap && !needHide) return;
    let alive = true;
    (async () => {
      const blocked = await settleCommits(rootRef.current);
      if (!alive) return;
      if (blocked) {
        if (needSwap) {
          // 切り替えずに、今の表示に留める (タブの表示と URL も戻す) 。見えているときは理由を知らせる
          setTabView(screenId, renderedView);
          const { pathname, search, hash } = window.location;
          if (urlIsForScreen(pathname, screenId)) navigate(swapViewPath(pathname, search, hash, renderedView), { replace: true });
          if (isActive) showToast(blocked, "info");
        }
        return;
      }
      if (needSwap) setRenderedView(view);
      if (!isActive) setItemsMounted(false);
    })().catch((err) => reportFailure(err, "画面の表示の切り替え"));
    return () => { alive = false; };
  }, [view, renderedView, isActive, itemsMounted, settleCommits, screenId, navigate]);

  return (
    <div className="screen-editor" data-testid="screen-editor" data-view={renderedView} ref={rootRef}>
      {/* 窓と帯は、見えているタブでだけ出す (見えないタブの知らせを重ねない。中身は host が覚えていて、戻ると出る) */}
      {isActive && (
        <>
        <ScreenEditorChrome host={host} />
        <LegacyDraftsBanner legacy={legacy} continueDisabledReason={continueDisabledReason} />
        {legacy.choosing && legacy.candidates.length > 0 && (
          <LegacyChooserDialog legacy={legacy} continueDisabledReason={continueDisabledReason} itemLabel={itemLabel} />
        )}
        <LegacyBaseChangedDialog legacy={legacy} />
        {viewing && (
          <LegacyContentDialog candidate={viewing} onClose={() => legacy.setViewing(null)} itemLabel={itemLabel}
            onCopyItem={host.editable ? copyItem : undefined} />
        )}
        </>
      )}
      {renderedView === "items" ? (itemsMounted &&
        <ScreenItemsView host={host} screenId={screenId} isActive={isActive} viewSwitch={viewSwitch} editMode={editMode}
          selectedItemId={selectedItemId} onSelectItem={setSelectedItemId} detailTab={detailTab} onDetailTabChange={setDetailTab}
          onPlaceInDesign={placeInDesign} editItemIdRequest={editItemIdRequest} itemsActionRequest={itemsActionRequest} />
      ) : (
        <ScreenLayoutDesigner host={host} screenId={screenId} screenName={screenName} isActive={isActive} viewSwitch={viewSwitch} editMode={editMode}
          selectedItemId={selectedItemId} onSelectItem={setSelectedItemId} onSwitchView={switchView} detailTab={detailTab} onDetailTabChange={setDetailTab}
          placeRequest={placeRequest} onEditItemId={editItemId} onItemsAction={itemsAction} />
      )}
    </div>
  );
}

/** 「デザイン | 表で見る」の切り替え (頁の見出しに置く) */
export function ScreenViewSwitch({ view, onSwitch }: { view: ScreenEditorView; onSwitch: (v: ScreenEditorView) => void }) {
  return (
    <div className="screen-view-switch" role="group" aria-label="表示の切り替え" data-testid="screen-view-switch">
      <button type="button" aria-pressed={view === "design"} className={view === "design" ? "active" : ""} onClick={() => onSwitch("design")} data-testid="screen-view-design">
        <i className="bi bi-layout-text-window" aria-hidden="true" /> デザイン
      </button>
      <button type="button" aria-pressed={view === "items"} className={view === "items" ? "active" : ""} onClick={() => onSwitch("items")} data-testid="screen-view-items" title="画面項目を表で一覧・編集 (項目定義)">
        <i className="bi bi-list-columns" aria-hidden="true" /> 表で見る
      </button>
    </div>
  );
}

/** 頁の見出しの編集の操作 (編集セッションの一覧・編集開始・保存・編集を終える・強制解除)。どちらの表示でも同じもの */
export function ScreenEditorEditMode({ host }: { host: ScreenEditorHost }) {
  const lockedByOther = host.mode.kind === "locked-by-other" ? host.mode : null;
  return (
    <>
      <EditSessionDropdown
        resourceType="screen-item"
        resourceId={host.screenId}
        currentMode={host.mode}
        currentSessionId={host.sessionId}
        onStartEditing={() => { void host.actions.startEditing(); }}
        onViewerAttached={host.syncSessionToUrl}
        onAttachAsView={host.attach}
        onTakeOver={host.takeOver}
      />
      <EditModeToolbar
        inline
        mode={host.mode}
        onStartEditing={host.actions.startEditing}
        onSave={() => { runReporting(host.save, "画面の保存"); }}
        onDiscardClick={host.requestEndEditing}
        onForceReleaseClick={() => host.setShowForceRelease(true)}
        saving={host.isSaving}
        dirty={host.isDirty}
        ownerLabel={lockedByOther?.ownerSessionId}
      />
    </>
  );
}

/** 窓と帯 (1 つの編集に 1 つずつ) */
function ScreenEditorChrome({ host }: { host: ScreenEditorHost }) {
  const { mode, actions } = host;
  const lockedByOther = mode.kind === "locked-by-other" ? mode : null;
  return (
    <>
      {host.serverChanged && <ServerChangeBanner onReload={host.handleReset} onDismiss={host.dismissServerBanner} />}
      {mode.kind === "force-released-pending" && <ForcedOutChoiceDialog previousDraftExists={mode.previousDraftExists} onChoice={(c) => actions.handleForcedOut(c)} />}
      {mode.kind === "after-force-unlock" && <AfterForceUnlockChoiceDialog previousOwner={mode.previousOwner} onChoice={(c) => actions.handleAfterForceUnlock(c)} />}
      {host.resume.leftover && <ResumeDraftBanner leftover={host.resume.leftover} onContinue={host.resume.onContinue} onDiscard={host.resume.onDiscard} />}
      {host.showDiscard && <DiscardConfirmDialog onConfirm={() => { void host.endEditing(); }} onCancel={() => host.setShowDiscard(false)} />}
      {host.showForceRelease && lockedByOther && (
        <ForceReleaseConfirmDialog ownerSessionId={lockedByOther.ownerSessionId}
          onConfirm={async () => { host.setShowForceRelease(false); await actions.forceReleaseOther(); }}
          onCancel={() => host.setShowForceRelease(false)} />
      )}
      {host.saveConflict && (
        <SaveConflictDialog
          conflict={host.saveConflict}
          onOverwrite={async () => {
            // 上書きできたときだけ、下書きと変更ありの印を消す。書けなかったら残す (理由は通知に出る #1775)
            try {
              await host.onSaveConflictOverwrite();
              await host.postSave();
              await host.legacy.onSaved();
            } catch (e) {
              console.error("[ScreenEditor] 上書きの保存に失敗:", e);
            }
          }}
          onCancel={host.onSaveConflictCancel}
        />
      )}
    </>
  );
}
