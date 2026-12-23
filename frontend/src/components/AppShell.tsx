import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { Routes, Route, useLocation, useNavigate, matchPath, useParams, Outlet } from "react-router-dom";
import { TabBar } from "./TabBar";
import { CommonHeader } from "./CommonHeader";
import { mcpBridge } from "../mcp/mcpBridge";
import { loadProject } from "../store/flowStore";
import { loadTable } from "../store/tableStore";
import { loadProcessFlow } from "../store/processFlowStore";
import { loadSequence } from "../store/sequenceStore";
import { loadBusinessFlow } from "../store/businessFlowStore";
import { loadReport } from "../store/reportStore";
import { loadView } from "../store/viewStore";
import { loadViewDefinition } from "../store/viewDefinitionStore";
import { loadPageLayout } from "../store/pageLayoutStore";
import { loadGenericDefinition } from "../store/genericDefinitionStore";
import { GENERIC_DEFINITION_KINDS, GENERIC_DEFINITION_KIND_LABELS, type GenericDefinitionKind } from "../types/v3";
import {
  getTabs,
  getActiveTabId,
  subscribe,
  openTab,
  setActiveTab,
  closeTab,
  makeTabId,
  clearPersistedTabs,
  type TabItem,
  type TabType,
} from "../store/tabStore";
import {
  getState as getWorkspaceState,
  subscribe as subscribeWorkspace,
  loadWorkspaces,
  subscribeWorkspaceChanges,
} from "../store/workspaceStore";
import { useTabKeyboard } from "../hooks/useTabKeyboard";
import { PageBreadcrumb } from "./shell/PageBreadcrumb";
import { ownsPageHeader } from "./shell/pageHeaderOwners";
import { BREADCRUMB_HEIGHT, breadcrumbFor } from "../utils/breadcrumb";
import { ErrorBoundary } from "./common/ErrorBoundary";
import { TabErrorFallback } from "./common/ErrorFallback";
import { ResourceLoading, ViewLoading } from "./common/ResourceLoading";
import { useErrorDialog } from "./common/ErrorDialogProvider";
import { recordError } from "../utils/errorLog";
import { isValidUuid } from "../utils/entityIdValidation";
import { checkRedirect, subscribeRedirectGuardTrip, isRedirectGuardTripped } from "../utils/redirectGuard";
import { uiInfo, uiWarn, setupServerLogFlush } from "../utils/uiLog";
import { evaluateRoutingGuard, isWorkspaceChildRouteReady } from "../routing/workspaceRouting";
import { reportFailure } from "../utils/failureToast";
import { installExternalChangeNotice } from "../utils/externalChangeNotice";
import {
  DashboardView,
  FlowEditor,
  ScreenListView,
  TableListView,
  TableEditor,
  ErDiagram,
  ProcessFlowListView,
  ProcessFlowEditor,
  ExtensionsPanel,
  ConventionsCatalogView,
  DesignDocumentView,
  DesignAnalysisView,
  OperationsView,
  MarkersView,
  ScreenItemsView,
  SequenceListView,
  SequenceEditor,
  BusinessFlowListView,
  BusinessFlowEditor,
  ReportListView,
  ReportEditor,
  ViewListView,
  ViewEditor,
  ViewDefinitionListView,
  ViewDefinitionEditor,
  PageLayoutListView,
  PageLayoutEditor,
  GadgetListView,
  GenericDefinitionCatalogView,
  GenericDefinitionListView,
  GenericDefinitionEditor,
  WorkspaceListView,
  WorkspaceSelectView,
  TechStackView,
  CodexSettingsView,
  DesignerTabHost,
} from "../routing/lazyViews";
import { PageLayoutDesignRedirect } from "./shell/PageLayoutDesignRedirect";
import { RedirectGuardBanner } from "./shell/RedirectGuardBanner";
import { StaleBuildBanner } from "./shell/StaleBuildBanner";
import { useStaleBuild } from "../utils/buildVersion";
import { ConnectionFailedView } from "./shell/ConnectionFailedView";
import { tabPath } from "../routing/tabPaths";
import { SplitPane } from "./shell/SplitPane";
import { isPaneMode, postToParent } from "../utils/paneMode";
import { ToastHost } from "./common/ToastHost";
import { FileDropImport } from "./shell/FileDropImport";
import { FocusModeControl } from "./shell/FocusModeControl";
import { PageIssueNav } from "./shell/PageIssueNav";
import { DeepLinkControl } from "./shell/DeepLinkControl";
import { ScrollMemory } from "./shell/ScrollMemory";
import { SkipLinks } from "./shell/SkipLinks";
import { PageHeading } from "./shell/PageHeading";
import { SectionTabs, SECTION_TABS_HEIGHT } from "./shell/SectionTabs";
import { AiSettingsWorkspaceRedirect, OutsideWorkspaceTabBar } from "./shell/OutsideWorkspaceTabBar";
import { pathWithoutWorkspace, sectionForPath } from "./menuItems";
import { useFieldNormalizer } from "../hooks/useFieldNormalizer";
import { setSplit, useSplit } from "../store/splitStore";

function useTabs() {
  const [tabs, setTabs] = useState<readonly TabItem[]>(getTabs);
  const [activeTabId, setActiveTabIdState] = useState(getActiveTabId);
  useEffect(() => {
    return subscribe(() => {
      setTabs(getTabs());
      setActiveTabIdState(getActiveTabId());
    });
  }, []);
  return { tabs, activeTabId };
}

// ─── WorkspaceScopedShell ─────────────────────────────────────────────────────
// /w/:wsId 配下の親レイアウト。React Router v7 の **nested Routes**
// (子要素を親 Route の children として宣言する形式) で使う。
// 子 Route の element はここで <Outlet /> によりレンダされる。
//
// 履歴: 以前は AppShellInner 内部で descendant <Routes> を使っていたが、
// React Router v7 では descendant <Routes> + <Route index> + 同階層の
// relative-path siblings の組合せで index 側が常に勝つ挙動を踏み、
// `/w/<id>/screen/flow` でも DashboardView が出続けるバグになっていた
// (2026-05-04 dogfood 検証で発覚)。Outlet パターンに統一して解消。
function WorkspaceScopedShell() {
  const { wsId } = useParams<{ wsId: string }>();
  return <AppShellInner wsId={wsId} />;
}

// ルートレベルの AppShell: /workspace/* と /w/:wsId/* に分岐
const CONNECTION_TIMEOUT_MS = 5000; // backend 接続失敗エラー UI 表示までの待機時間 (#795-C)

// ─── module-level guards (#1299 I-7 Phase D) ─────────────────────────────────
// AppShellInner は workspaceState.loading=true で外側 AppShell が splash 描画する間
// アンマウントされる。component-local な useRef は remount で初期化されるため、
// initial-restore / recovery-pending の二重発行ガードが効かず無限ループになる。
//
// 対策: 2 つのガード状態を module-level に持ち、remount 越しでも持続させる。
// mcpBridge disconnect 時にクリアして backend per-session 再構築の契約は維持する。
//
// - `__initialRestoreDoneWsIds`: 「どの wsId に対し initial-restore を実施済みか」
// - `__recoveryPendingWsId`: 「現在 workspace.open RPC を発行中の wsId」(並行発行ガード)
const __initialRestoreDoneWsIds = new Set<string>();
let __recoveryPendingWsId: string | null = null;
let __statusClearSubscribed = false;
function __subscribeStatusClearOnce(): void {
  if (__statusClearSubscribed) return;
  __statusClearSubscribed = true;
  (mcpBridge as { onStatusChange: (cb: (s: string) => void) => () => void })
    .onStatusChange((s: string) => {
      if (s === "disconnected" || s === "failed") {
        __initialRestoreDoneWsIds.clear();
        __recoveryPendingWsId = null;
      }
    });
}

export function AppShell() {
  const location = useLocation();
  const navigate = useNavigate();
  const [workspaceState, setWorkspaceState] = useState(getWorkspaceState());
  const [guardTripped, setGuardTripped] = useState<readonly string[] | null>(
    isRedirectGuardTripped() ? [] : null,
  );
  // 画面がサーバより古い (配布 image の版が上がった) ときの知らせ (#1572)
  const staleBuild = useStaleBuild();
  // backend 接続失敗の可視化 (#795-C): N 秒以内に "connected" が来ない場合 true
  const [connectionFailed, setConnectionFailed] = useState(false);
  // 一度でも connected になったかを保持 (timer 内 closure 用)
  const everConnectedRef = useRef(false);
  // timeout timer の制御用 ref (retry 時に reset するため)
  const failTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return subscribeWorkspace(() => setWorkspaceState(getWorkspaceState()));
  }, []);
  useEffect(() => {
    return subscribeRedirectGuardTrip((summary) => setGuardTripped(summary));
  }, []);

  // 接続失敗 timer 起動 (mount 時 + retry 時)。タイムアウト時は mcpBridge.markFailed() を呼んで
  // status="failed" に遷移 → onStatusChange で connectionFailed=true を立てる (#795-C)
  const startConnectionTimeout = useCallback(() => {
    if (failTimerRef.current !== null) clearTimeout(failTimerRef.current);
    failTimerRef.current = setTimeout(() => {
      if (!everConnectedRef.current) {
        uiWarn("workspace", "connection-timeout", { ms: CONNECTION_TIMEOUT_MS });
        (mcpBridge as { markFailed: () => void }).markFailed();
      }
    }, CONNECTION_TIMEOUT_MS);
  }, []);

  // MCP 接続のライフサイクル単一所有 (元は AppShellInner にあったが、初期 / URL アクセス時には
  // AppShellInner がマウントされず splash で停滞するため外側 AppShell に移動。outer AppShell は
  // root component なので app の生存期間中マウントされ続ける):
  //  - mount 時に startWithoutEditor() を 1 度呼んで能動起動
  //  - "connected" 受信で loadWorkspaces して active state を最新化 (loading=true → false)
  //  - "failed" 受信でエラー UI に切替 (タイムアウト経路) (#795-C)
  //  - "disconnected" は mcpBridge 自身が retry timer を回すので AppShell は何もしない
  //  - サーバ側物理ログへの定期 flush もここで設定 (#750 follow-up)
  useEffect(() => {
    const unsubBroadcast = subscribeWorkspaceChanges();
    const bridge = mcpBridge as unknown as {
      onStatusChange: (cb: (s: string) => void) => () => void;
      startWithoutEditor: () => void;
      request: (method: string, params?: unknown) => Promise<unknown>;
    };
    const unsubStatus = bridge.onStatusChange((s) => {
      if (s === "connected") {
        everConnectedRef.current = true;
        setConnectionFailed(false);
        if (failTimerRef.current !== null) {
          clearTimeout(failTimerRef.current);
          failTimerRef.current = null;
        }
        loadWorkspaces().catch((err) => reportFailure(err, "ワークスペース一覧の読み込み"));
      } else if (s === "failed") {
        setConnectionFailed(true);
      }
    });
    bridge.startWithoutEditor();
    startConnectionTimeout();
    const unsubFlush = setupServerLogFlush((entries) =>
      bridge.request("client.log.flush", { entries }),
    );
    return () => {
      if (failTimerRef.current !== null) clearTimeout(failTimerRef.current);
      unsubBroadcast();
      unsubStatus();
      unsubFlush();
    };
  }, [startConnectionTimeout]);

  // 接続失敗時の手動 retry (#795-C エラー UI ボタン)
  const handleRetryConnection = useCallback(() => {
    uiInfo("workspace", "connection-retry-clicked");
    everConnectedRef.current = false;
    setConnectionFailed(false);
    startConnectionTimeout();
    (mcpBridge as { startWithoutEditor: () => void }).startWithoutEditor();
  }, [startConnectionTimeout]);

  // workspace が loading 完了後に URL を判定してリダイレクト
  useEffect(() => {
    if (workspaceState.loading) return;
    // /workspace/select や /workspace/list は常に許可
    if (location.pathname.startsWith("/workspace/")) return;
    // AI 設定もワークスペースの外の画面 (/w/<id>/ai-settings には画面が無く、読み込み中のまま止まっていた。#1771 で見つけた)
    if (location.pathname === "/ai-settings") return;
    // /w/:wsId/* 配下は WorkspaceScopedShell が処理
    if (location.pathname.startsWith("/w/")) return;
    // それ以外 (/, /screen/flow 等の旧 URL) は active があれば /w/<id>/<元パス> に、なければ /workspace/select に
    let target: string | null = null;
    if (workspaceState.active?.id) {
      target = `/w/${workspaceState.active.id}${location.pathname === "/" ? "/" : location.pathname}`;
    } else if (!workspaceState.lockdown) {
      target = "/workspace/select";
    }
    if (target) {
      const guard = checkRedirect(target);
      if (guard.allow) navigate(target, { replace: true });
    }
  }, [workspaceState.loading, workspaceState.active?.id, workspaceState.lockdown, location.pathname, navigate]);

  // loading 中はスプラッシュ表示 (WorkspaceScopedShell に合わせて一貫性確保)
  // ただし接続失敗 timeout 超過時はエラー UI に切替 (#795-C)
  if (workspaceState.loading) {
    if (connectionFailed) {
      return <ConnectionFailedView onRetry={handleRetryConnection} />;
    }
    return (
      <>
        {staleBuild && <StaleBuildBanner />}
        <div style={{
          display: "flex", alignItems: "center", justifyContent: "center",
          height: "100vh", flexDirection: "column", gap: "8px",
          color: "var(--muted-text, #888)",
        }}>
          <i className="bi bi-hourglass-split" style={{ fontSize: "1.5rem" }} />
          <p style={{ margin: 0 }}>ワークスペース情報を読み込み中...</p>
        </div>
      </>
    );
  }

  return (
    <>
      {guardTripped !== null && <RedirectGuardBanner summary={guardTripped} />}
      {/* 遷移の停止の知らせ (同じ位置・再読み込みを案内) が出ている間は、重ねて出さない */}
      {staleBuild && guardTripped === null && <StaleBuildBanner />}
    <Suspense fallback={<ViewLoading />}>
    <Routes>
      {/* /w/:wsId 配下の全ルートを **nested Routes** で宣言。
          React Router v7 ではこの書き方で初めて
            - <Route index> は parent path に exactly match した時のみ発火
            - 子 path は parent pathnameBase 配下で相対解決
          が正しく動く。以前の descendant <Routes> + <Route path="/w/:wsId/*">
          + <Route index> の組合せだと index 側が常に勝つバグがあった。
          AppShellInner では <Outlet /> で子 element をレンダする。 */}
      <Route path="/w/:wsId" element={<WorkspaceScopedShell />}>
        <Route index element={<DashboardView />} />
        <Route path="screen/flow" element={<FlowEditor />} />
        <Route path="screen/list" element={<ScreenListView />} />
        {/* design は designTabs 経由で別レンダーされるが、
             URL→タブ同期 effect の解決中に一瞬こちらのブランチが描画される。
             以前は element={null} で真っ白だったのを ResourceLoading に置換 (#124) */}
        <Route path="screen/design/:screenId" element={<ResourceLoading kind="screen" />} />
        <Route path="table/list" element={<TableListView />} />
        <Route path="table/edit/:tableId" element={<TableEditor />} />
        <Route path="table/er" element={<ErDiagram />} />
        <Route path="process-flow/list" element={<ProcessFlowListView />} />
        <Route path="process-flow/edit/:processFlowId" element={<ProcessFlowEditor />} />
        <Route path="extensions" element={<ExtensionsPanel />} />
        <Route path="conventions/catalog" element={<ConventionsCatalogView />} />
        <Route path="document" element={<DesignDocumentView />} />
        <Route path="analysis" element={<DesignAnalysisView />} />
        <Route path="operations" element={<OperationsView />} />
        <Route path="markers" element={<MarkersView />} />
        <Route path="screen/items/:screenId" element={<ScreenItemsView />} />
        <Route path="sequence/list" element={<SequenceListView />} />
        <Route path="sequence/edit/:sequenceId" element={<SequenceEditor />} />
        <Route path="business-flow/list" element={<BusinessFlowListView />} />
        <Route path="business-flow/edit/:businessFlowId" element={<BusinessFlowEditor />} />
        <Route path="report/list" element={<ReportListView />} />
        <Route path="report/edit/:reportId" element={<ReportEditor />} />
        <Route path="view/list" element={<ViewListView />} />
        <Route path="view/edit/:viewId" element={<ViewEditor />} />
        <Route path="view-definition/list" element={<ViewDefinitionListView />} />
        <Route path="view-definition/edit/:viewDefinitionId" element={<ViewDefinitionEditor />} />
        <Route path="page-layout/list" element={<PageLayoutListView />} />
        <Route path="page-layout/edit/:pageLayoutId" element={<PageLayoutEditor />} />
        <Route path="page-layout/design/:pageLayoutId" element={<PageLayoutDesignRedirect />} />
        <Route path="gadget/list" element={<GadgetListView />} />
        <Route path="generic-definition" element={<GenericDefinitionCatalogView />} />
        <Route path="generic-definition/:kind" element={<GenericDefinitionListView />} />
        <Route path="generic-definition/:kind/:name" element={<GenericDefinitionEditor />} />
        <Route path="project/tech-stack" element={<TechStackView />} />
      </Route>
      <Route path="/workspace/list" element={<WorkspaceListView />} />
      <Route path="/workspace/select" element={<WorkspaceSelectView />} />
      {/* AI 設定にもアプリのタブの帯を出し、押すと元のワークスペースのそのタブの画面へ戻る (#1771) */}
      <Route path="/ai-settings" element={<><CommonHeader /><OutsideWorkspaceTabBar /><CodexSettingsView /></>} />
      {/* AI 設定はワークスペースの外。前に移し替えられて覚えた /w/<id>/ai-settings (ブックマーク・最近使ったもの) からも、止まらずに開く (#1771) */}
      <Route path="/w/:wsId/ai-settings" element={<AiSettingsWorkspaceRedirect />} />
      {/* 旧 URL (/, /screen/flow 等) にもスプラッシュで対応
          useEffect の redirect が動くまでの僅かな間のレンダー用 */}
      <Route path="*" element={
        <div style={{
          display: "flex", alignItems: "center", justifyContent: "center",
          height: "100vh", flexDirection: "column", gap: "8px",
          color: "var(--muted-text, #888)",
        }}>
          <i className="bi bi-hourglass-split" style={{ fontSize: "1.5rem" }} />
          <p style={{ margin: 0 }}>ページを読み込み中...</p>
        </div>
      } />
    </Routes>
    </Suspense>
    </>
  );
}

function AppShellInner({ wsId }: { wsId: string | undefined }) {
  const { tabs, activeTabId } = useTabs();
  const location = useLocation();
  const navigate = useNavigate();
  const { showError } = useErrorDialog();
  useTabKeyboard();
  useFieldNormalizer(); // ID・物理名の欄の、全角・空白の正規化
  // 設計ファイルが外部で書き換えられたときの全体の知らせ (1 回だけ登録する)
  useEffect(() => { installExternalChangeNotice(); }, []);

  // ワークスペース状態管理
  const [workspaceState, setWorkspaceState] = useState(getWorkspaceState());
  useEffect(() => {
    return subscribeWorkspace(() => setWorkspaceState(getWorkspaceState()));
  }, []);

  // MCP 接続のライフサイクルは外側 AppShell が単一所有する (#676 review)。
  // 初期 / URL アクセス時に AppShellInner はマウントされない (splash で外側が停滞するため)
  // 経路で deadlock した regression 修正 — 外側 AppShell の useEffect に移動済。

  // workspace state 変化を log 化 (ループ追跡用)
  //
  // #1299 I-7 Phase E: msg を state summary 込みの一意 key にすることで、
  // workspace 切替時の正当な連鎖 (loading=true → active 更新 → loading=false 等、
  // 1 秒に 5 件以上の state-change 発火) が flood detector の同一 (category, msg)
  // 集計に集約されて「loop 疑い」誤検出するのを回避。`uiLog.detectFlooding` は
  // msg をそのまま dedupe key として使うため、loading / activeId / lockdown / error
  // を含めることで「同じ意味の state-change」のみ集計される。
  useEffect(() => {
    const summary = `state-change loading=${workspaceState.loading} active=${workspaceState.active?.id ?? "null"} lockdown=${workspaceState.lockdown} error=${workspaceState.error ?? "null"}`;
    uiInfo("workspace", summary, {
      loading: workspaceState.loading,
      activeId: workspaceState.active?.id ?? null,
      lockdown: workspaceState.lockdown,
      error: workspaceState.error,
    });
  }, [workspaceState.loading, workspaceState.active?.id, workspaceState.lockdown, workspaceState.error]);

  // workspace.changed → ストア / 描画中 view を完全に破棄するためページ再読込。
  // per-resource タブを閉じるだけでは singleton stores (flowStore, tableStore 等) と
  // 現在マウント中の singleton view (DashboardView, ScreenListView 等) が旧 workspace の
  // データを保持し、その状態から保存すると新 workspace に旧データが混入するため。
  //
  // 重要: 初回 hydration (起動時の自動 active 設定: store の初期 null → 復元された id) は
  // 「切替」ではないのでリロードしない。リロード対象は prev が non-null だった場合のみ。
  // null → non-null をリロードすると、リロード後また初期 null に戻り再 hydration → 再リロードで
  // 無限ループになる。
  const prevActiveWorkspaceIdRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const currentId = workspaceState.active?.id ?? null;
    if (prevActiveWorkspaceIdRef.current === undefined) {
      // 1 回目の effect 実行: 記録のみ
      prevActiveWorkspaceIdRef.current = currentId;
      return;
    }
    if (prevActiveWorkspaceIdRef.current === currentId) return;
    if (prevActiveWorkspaceIdRef.current === null) {
      // null → non-null: 初回 hydration (backend の auto-restore など)。
      // 既存 store / view は new workspace のデータでまだ何も染まっていないのでリロード不要。
      prevActiveWorkspaceIdRef.current = currentId;
      return;
    }
    // non-null → 別の non-null / null: ユーザー操作による workspace 切替 / 閉じる
    prevActiveWorkspaceIdRef.current = currentId;
    const perResourceTypes: TabType[] = ["design", "table", "process-flow", "sequence", "view", "view-definition", "screen-items", "page-layout", "business-flow", "report", "generic-definition"];
    const dirtyLabels = getTabs()
      .filter((t) => t.isDirty && perResourceTypes.includes(t.type))
      .map((t) => t.label);
    if (dirtyLabels.length > 0) {
      console.warn(`[workspace] 未保存タブを強制破棄: ${dirtyLabels.join(", ")}`);
    }
    // localStorage に永続化された旧 workspace のタブや画面のキャッシュを破棄してから reload。
    // これを怠ると、reload 後にタブ復元 → URL sync で旧 resource ID へ navigate → 切替先 workspace に
    // 同 ID があれば stale 表示・誤保存、無ければ dashboard fallback、というバグになる。
    clearPersistedTabs();
    try {
      for (let i = localStorage.length - 1; i >= 0; i--) {
        const k = localStorage.key(i);
        if (k && k.startsWith("gjs-")) localStorage.removeItem(k);
      }
    } catch { /* private browsing / quota error は無視 */ }
    // workspace 切替: navigate で URL を /w/<新wsId>/ に更新してから reload。
    // store のリセットは reload が担う (store.resetForWorkspaceSwitch 未実装のため reload 方式を維持)。
    const targetPath = currentId ? `/w/${currentId}/` : "/workspace/select";
    uiInfo("workspace", "switch-reload", { from: prevActiveWorkspaceIdRef.current, to: currentId, targetPath });
    // 万一 workspace.changed broadcast が暴走した場合の保険: redirectGuard を通す
    const guard = checkRedirect(targetPath);
    if (!guard.allow) {
      uiWarn("guard", "workspace switch reload を redirectGuard で抑止 (暴走防止)", { targetPath });
      return;
    }
    // location.href を直接書き換えることで URL 変更 + 完全リロードを一発で実現
    window.location.href = targetPath;
  }, [workspaceState.active?.id]);

  // ルーティングガード: wsId が active と異なる、または active===null の場合の処理
  // 並行発行ガード (#963): 同一 wsId に対する workspace.open の二重発行を抑止する。
  // useEffect は workspaceState 更新等で何度も再実行されるため、未完了 RPC があれば
  // 同 wsId の再発行を skip する。RPC 完了 (success or fail) でクリア。
  //
  // backend offline 時の localStorage fallback は #923 シリーズで廃止 (spec D-8)。
  // 接続失敗は AppShell 上位の `connectionFailed` (`markFailed()` 経由) が
  // `ConnectionFailedView` で UI を切り替える。本ガードは正常接続時の URL 同期に専念する。
  //
  // 判定ロジックは pure 関数 `evaluateRoutingGuard` (routing/workspaceRouting.ts) に抽出 (#1145 Phase-7)。
  // 副作用 (並行発行ガード / mcpBridge.request / redirectGuard / navigate / loadWorkspaces) は
  // 本 useEffect 内で適用する。
  //
  // backend reconnect 時の per-session restore (#1145 Phase-2 #1165 wsBridge 分割で顕在化):
  // - backend WebSocket disconnect で workspaceContextManager の per-session が消去される
  // - reconnect 後、frontend は workspaceState.active.id === wsId で「active あり」と判定し
  //   workspace.open を再発行しない (routing guard で "none" になる)
  // - backend の per-session は空のまま → 各 RPC で「ワークスペースが選択されていません」reject
  // - 解決策: 初回 mount 時、active.id === wsId であっても 1 回 workspace.open を呼んで per-session を確立する
  //
  // 重要 (#1299 I-7 Phase D): 上記 2 種のガード状態は AppShellInner ローカルの useRef では NG。
  //   AppShellInner は workspaceState.loading=true で外側 AppShell が splash 描画する間
  //   アンマウントされ、後続の `.then(() => loadWorkspaces())` が `_setState({loading:true})`
  //   を立てた瞬間に component が消える。再 mount 時 useRef は初期値に戻り、ガードが効かず
  //   無限ループになる。よって module-level (__initialRestoreDoneWsIds / __recoveryPendingWsId)
  //   に持ち、mcpBridge disconnect 時にクリアして backend per-session 再構築の契約は維持する。
  __subscribeStatusClearOnce();

  // 画面が古いとき (#1572): 古い画面から workspace.open を送ると、新しいサーバの作業先を古い画面の都合で書き換えてしまう。
  // 再読み込みで新しい画面になるまで、routing 見張りの workspace.open を発行しない。
  const staleBuild = useStaleBuild();

  useEffect(() => {
    // e2e テスト用 bypass (workspace-e2e-bypass=true) のみ guard スキップ。
    // それ以外の error 状態は明示的に redirect / エラー画面へ誘導する。
    if (workspaceState.error === "e2e bypass") return;

    const action = evaluateRoutingGuard(workspaceState, wsId);

    // 初回 mount 時の per-session restore (上記コメント参照):
    // routing guard が "none" でも、active workspace あり + URL の wsId と一致するなら
    // 1 回だけ workspace.open を呼んで backend per-session を確立する。
    if (
      action.type === "none" &&
      wsId !== undefined &&
      !__initialRestoreDoneWsIds.has(wsId) &&
      !workspaceState.loading &&
      !workspaceState.lockdown &&
      workspaceState.active !== null &&
      wsId === workspaceState.active.id &&
      __recoveryPendingWsId === null &&
      !staleBuild
    ) {
      const activeId = workspaceState.active.id;
      __recoveryPendingWsId = activeId;
      mcpBridge.request("workspace.open", { id: activeId, restore: true })
        .then(() => {
          __initialRestoreDoneWsIds.add(wsId);
          return loadWorkspaces();
        })
        .catch((err) => {
          console.error("[workspace] initial per-session restore failed:", err);
          const guard = checkRedirect("/workspace/select");
          if (guard.allow) navigate("/workspace/select", { replace: true });
        })
        .finally(() => {
          if (__recoveryPendingWsId === activeId) __recoveryPendingWsId = null;
        });
      return;
    }

    if (action.type === "none") return;

    if (action.type === "openWorkspace") {
      if (staleBuild) return; // 古い画面は workspace.open を出さない (#1572)
      // 並行発行ガード (#963): 同 wsId に対する未完了 workspace.open RPC があれば skip
      if (__recoveryPendingWsId === action.id) {
        return;
      }
      __recoveryPendingWsId = action.id;
      mcpBridge.request("workspace.open", { id: action.id, restore: true })
        // backend の workspace.changed broadcast は requester を除外する (wsBridge.ts excludeClientId)。
        // 自セッション側は broadcast を受けないため、明示的に loadWorkspaces で state.active を更新する。
        // (#956 reload 復元 race の真因対応)
        .then(() => {
          __initialRestoreDoneWsIds.add(action.id);
          return loadWorkspaces();
        })
        .catch((err) => {
          console.error("[workspace] workspace.open from routing guard failed:", err);
          const guard = checkRedirect("/workspace/select");
          if (guard.allow) navigate("/workspace/select", { replace: true });
        })
        .finally(() => {
          if (__recoveryPendingWsId === action.id) __recoveryPendingWsId = null;
        });
      return;
    }

    // action.type === "navigate"
    const guard = checkRedirect(action.path);
    if (guard.allow) navigate(action.path, { replace: true });
  }, [workspaceState, wsId, location.pathname, navigate, staleBuild]);

  // CSS variables でヘッダー・タブバーの高さを各コンポーネントに伝える
  // 並べて表示の右ペインの中では、ヘッダー・タブバーを出さないので、どちらも 0
  const pane = isPaneMode();
  useEffect(() => {
    document.documentElement.style.setProperty("--common-header-h", pane ? "0px" : "40px");
  }, [pane]);

  // パンくずの 1 行 (開いているタブによって出る / 出ない) も、タブバーの高さに足す
  // 編集画面は、パンくずを自分の頁の見出しに出すので、この行を出さない (#1765)
  const crumbTab = tabs.find((t) => t.id === activeTabId);
  const hasCrumb = !pane && !ownsPageHeader(crumbTab?.type) && breadcrumbFor(crumbTab) !== null;
  // まとめた画面 (データ・プロジェクトの決まり・画面の部品) の区分のタブの 1 行 (#1771) も足す
  const activeIsDesignTab = tabs.some((t) => t.id === activeTabId && t.type === "design");
  const hasSectionTabs = !pane && !activeIsDesignTab && sectionForPath(pathWithoutWorkspace(location.pathname)) !== null;
  useEffect(() => {
    const bar = tabs.length > 0 && !pane ? 32 + (hasCrumb ? BREADCRUMB_HEIGHT : 0) : 0;
    const h = bar + (hasSectionTabs ? SECTION_TABS_HEIGHT : 0);
    document.documentElement.style.setProperty("--tabbar-h", `${h}px`);
  }, [tabs.length, pane, hasCrumb, hasSectionTabs]);

  // 右ペインの中: いま開いている画面のパスを、左のアプリへ知らせる (左で開く・入れ替えが、いまの画面を使えるように)
  useEffect(() => {
    if (pane) postToParent({ type: "harmony-pane-nav", path: location.pathname });
  }, [pane, location.pathname]);

  // 並べて表示: 右ペインに出している設計を、左のタブとして開いたら、右ペインは閉じる (同じ設計を左右で開かない)
  const split = useSplit(wsId);
  useEffect(() => {
    if (!pane && split?.tabId && split.tabId === activeTabId) setSplit(wsId, null);
  }, [pane, split, activeTabId, wsId]);
  const openSplitInMain = useCallback((path: string) => {
    setSplit(wsId, null);
    navigate(`/w/${wsId}${path}`);
  }, [wsId, navigate]);
  const swapSplit = useCallback((path: string) => {
    const at = getTabs().find((t) => t.id === getActiveTabId());
    const mainPath = at ? tabPath("", at) : null;
    if (at && mainPath && at.type !== "workspace-list") setSplit(wsId, { path: mainPath, label: at.label, tabId: at.id });
    else setSplit(wsId, null);
    navigate(`/w/${wsId}${path}`);
  }, [wsId, navigate]);

  // リソース詳細 URL で対象が見つからなかったときにダッシュボードへ戻す共通処理。
  // ブラウザが握っている URL を「存在しないリソース」のまま放置すると次回リロードで
  // また袋小路に入るため、URL 自体も / に書き換える。
  // RFC #1284 (#1296 I-4): options.reason="uuid-url" の場合は旧 UUID 形式 URL 検出として
  // 明示エラーメッセージを表示する (loadXxx を待たずに即 fallback)。
  const fallbackToDashboard = useCallback((kind: string, id: string, options?: { reason?: "uuid-url" }) => {
    const isUuidUrl = options?.reason === "uuid-url";
    const msg = isUuidUrl
      ? `URL に旧 UUID 形式の ${kind} id が含まれています (${id})。ダッシュボードへフォールバック。`
      : `URL が指すリソース (${kind}: ${id}) が見つかりません。ダッシュボードへフォールバック。`;
    uiWarn("urlsync", isUuidUrl ? "uuid url detected → fallback" : "resource not found → fallback", {
      kind, id, pathname: location.pathname, reason: options?.reason,
    });
    recordError({
      source: "manual",
      message: msg,
      context: { kind, id, pathname: location.pathname, reason: options?.reason },
    });
    showError({
      title: isUuidUrl ? `${kind}の URL 形式が古いです` : `${kind}が見つかりません`,
      message: isUuidUrl
        ? `古い形式のリンクです (${id})。ダッシュボードに戻ります。一覧から開き直してください。`
        : `指定された${kind} (${id}) は存在しないか削除されています。ダッシュボードに戻ります。`,
      context: { kind, id, pathname: location.pathname, reason: options?.reason },
      skipLogRecord: true, // 直前に recordError 済み
    });
    const dashPath = wsId ? `/w/${wsId}/` : "/";
    const guard = checkRedirect(dashPath);
    if (guard.allow) navigate(dashPath, { replace: true });
  }, [location.pathname, navigate, showError, wsId]);

  // URL → タブ同期（ブラウザの直接ナビゲーション / mcpBridge.navigateScreen）
  // /w/:wsId/* 配下で使用するため、全 matchPath を /w/:wsId/... 規約に更新
  useEffect(() => {
    // RFC #1021 pl-6 (Codex B-1): URL → タブ同期で発生する 2 段階の race condition を防ぐ:
    //   (a) workspace.open 未完了で active=null → loadXxx() 全 reject (resource not found ループ)
    //   (b) wsId が URL と active で異なる (workspace 切替直後) → 旧 active workspace に対して load が走る
    // 上記いずれの場合も effect を待機させる。workspace state が「URL と一致」するまで no-op。
    if (workspaceState.loading) return;
    // RFC #1021 pl-6 (Codex 2nd review): e2e bypass 以外の error 状態 (offline / error 表示中) でも
    // workspace が active になっていない可能性があるため待機する
    if (workspaceState.error && workspaceState.error !== "e2e bypass") return;
    if (workspaceState.error === "e2e bypass") return;
    if (!workspaceState.lockdown) {
      if (workspaceState.active === null) return;
      // wsId が解決された URL を期待: /w/:wsId/... のとき active.id と一致するまで待つ
      if (wsId && workspaceState.active.id !== wsId) return;
    }
    // リロード直後は backend 側の per-session workspace が未確立 (他タブ / 他接続が最後に
    // 開いた workspace が既定になる)。描画と同じく restore 完了まで待たないと、
    // 別 workspace に対して loadTable 等が走り「見つかりません」でダッシュボードへ戻される。
    if (!isWorkspaceChildRouteReady(workspaceState, wsId, __initialRestoreDoneWsIds, __recoveryPendingWsId)) return;

    uiInfo("urlsync", "pathname change", { pathname: location.pathname });

    // RFC #1284 (#1296 I-4): URL param が旧 UUID 形式なら load を待たずに明示エラー fallback。
    // 各 entity block で 1 行で呼び、true なら caller で return する。
    const rejectIfUuidUrl = (id: string, kind: string): boolean => {
      if (!isValidUuid(id)) return false;
      fallbackToDashboard(kind, id, { reason: "uuid-url" });
      return true;
    };

    const designMatch = matchPath("/w/:wsId/screen/design/:screenId", location.pathname);
    if (designMatch?.params.screenId) {
      const screenId = designMatch.params.screenId;
      if (rejectIfUuidUrl(screenId, "画面")) return;
      const tabId = makeTabId("design", screenId);
      const existing = getTabs().find((t) => t.id === tabId);
      if (existing) {
        setActiveTab(tabId);
      } else {
        loadProject().then((project) => {
          const screen = project.screens.find((s) => s.id === screenId);
          if (screen) {
            openTab({ id: tabId, type: "design", resourceId: screenId, label: screen.name });
          } else {
            fallbackToDashboard("画面", screenId);
          }
        }).catch((e) => {
          recordError({ source: "manual", message: "loadProject 失敗", stack: e instanceof Error ? e.stack : undefined });
          fallbackToDashboard("画面", screenId);
        });
      }
      return;
    }

    const tableMatch = matchPath("/w/:wsId/table/edit/:tableId", location.pathname);
    if (tableMatch?.params.tableId) {
      const tableId = tableMatch.params.tableId;
      if (rejectIfUuidUrl(tableId, "テーブル")) return;
      const tabId = makeTabId("table", tableId);
      const existing = getTabs().find((t) => t.id === tabId);
      if (existing) {
        setActiveTab(tabId);
      } else {
        loadTable(tableId).then((table) => {
          if (table) {
            openTab({ id: tabId, type: "table", resourceId: tableId, label: table.name ?? table.physicalName });
          } else {
            fallbackToDashboard("テーブル", tableId);
          }
        }).catch((e) => {
          recordError({ source: "manual", message: "loadTable 失敗", stack: e instanceof Error ? e.stack : undefined });
          fallbackToDashboard("テーブル", tableId);
        });
      }
      return;
    }

    const actionMatch = matchPath("/w/:wsId/process-flow/edit/:processFlowId", location.pathname);
    if (actionMatch?.params.processFlowId) {
      const processFlowId = actionMatch.params.processFlowId;
      if (rejectIfUuidUrl(processFlowId, "処理フロー")) return;
      const tabId = makeTabId("process-flow", processFlowId);
      const existing = getTabs().find((t) => t.id === tabId);
      if (existing) {
        setActiveTab(tabId);
      } else {
        loadProcessFlow(processFlowId).then((ag) => {
          if (ag) {
            // #1186 Phase 2-C: v3 ProcessFlow は name を meta.name に持つ (旧 AnyRecord 時代の .name は undefined)
            openTab({ id: tabId, type: "process-flow", resourceId: processFlowId, label: ag.meta.name });
          } else {
            fallbackToDashboard("処理フロー", processFlowId);
          }
        }).catch((e) => {
          recordError({ source: "manual", message: "loadProcessFlow 失敗", stack: e instanceof Error ? e.stack : undefined });
          fallbackToDashboard("処理フロー", processFlowId);
        });
      }
      return;
    }

    const sequenceMatch = matchPath("/w/:wsId/sequence/edit/:sequenceId", location.pathname);
    if (sequenceMatch?.params.sequenceId) {
      const sequenceId = sequenceMatch.params.sequenceId;
      if (rejectIfUuidUrl(sequenceId, "シーケンス")) return;
      const tabId = makeTabId("sequence", sequenceId);
      const existing = getTabs().find((t) => t.id === tabId);
      if (existing) {
        setActiveTab(tabId);
      } else {
        loadSequence(sequenceId).then((seq) => {
          if (seq) {
            openTab({ id: tabId, type: "sequence", resourceId: sequenceId, label: seq.id });
          } else {
            fallbackToDashboard("シーケンス", sequenceId);
          }
        }).catch((e) => {
          recordError({ source: "manual", message: "loadSequence 失敗", stack: e instanceof Error ? e.stack : undefined });
          fallbackToDashboard("シーケンス", sequenceId);
        });
      }
      return;
    }

    const businessFlowMatch = matchPath("/w/:wsId/business-flow/edit/:businessFlowId", location.pathname);
    if (businessFlowMatch?.params.businessFlowId) {
      const businessFlowId = businessFlowMatch.params.businessFlowId;
      if (rejectIfUuidUrl(businessFlowId, "業務フロー")) return;
      const tabId = makeTabId("business-flow", businessFlowId);
      const existing = getTabs().find((t) => t.id === tabId);
      if (existing) {
        setActiveTab(tabId);
      } else {
        loadBusinessFlow(businessFlowId).then((flow) => {
          if (flow) {
            openTab({ id: tabId, type: "business-flow", resourceId: businessFlowId, label: flow.name });
          } else {
            fallbackToDashboard("業務フロー", businessFlowId);
          }
        }).catch((e) => {
          recordError({ source: "manual", message: "loadBusinessFlow 失敗", stack: e instanceof Error ? e.stack : undefined });
          fallbackToDashboard("業務フロー", businessFlowId);
        });
      }
      return;
    }

    const reportMatch = matchPath("/w/:wsId/report/edit/:reportId", location.pathname);
    if (reportMatch?.params.reportId) {
      const reportId = reportMatch.params.reportId;
      if (rejectIfUuidUrl(reportId, "帳票")) return;
      const tabId = makeTabId("report", reportId);
      const existing = getTabs().find((t) => t.id === tabId);
      if (existing) {
        setActiveTab(tabId);
      } else {
        loadReport(reportId).then((report) => {
          if (report) {
            openTab({ id: tabId, type: "report", resourceId: reportId, label: report.name });
          } else {
            fallbackToDashboard("帳票", reportId);
          }
        }).catch((e) => {
          recordError({ source: "manual", message: "loadReport 失敗", stack: e instanceof Error ? e.stack : undefined });
          fallbackToDashboard("帳票", reportId);
        });
      }
      return;
    }

    const viewMatch = matchPath("/w/:wsId/view/edit/:viewId", location.pathname);
    if (viewMatch?.params.viewId) {
      const viewId = viewMatch.params.viewId;
      if (rejectIfUuidUrl(viewId, "ビュー")) return;
      const tabId = makeTabId("view", viewId);
      const existing = getTabs().find((t) => t.id === tabId);
      if (existing) {
        setActiveTab(tabId);
      } else {
        loadView(viewId).then((v) => {
          if (v) {
            openTab({ id: tabId, type: "view", resourceId: viewId, label: v.id });
          } else {
            fallbackToDashboard("ビュー", viewId);
          }
        }).catch((e) => {
          recordError({ source: "manual", message: "loadView 失敗", stack: e instanceof Error ? e.stack : undefined });
          fallbackToDashboard("ビュー", viewId);
        });
      }
      return;
    }

    const viewDefinitionMatch = matchPath("/w/:wsId/view-definition/edit/:viewDefinitionId", location.pathname);
    if (viewDefinitionMatch?.params.viewDefinitionId) {
      const viewDefinitionId = decodeURIComponent(viewDefinitionMatch.params.viewDefinitionId);
      if (rejectIfUuidUrl(viewDefinitionId, "ビュー定義")) return;
      const tabId = makeTabId("view-definition", viewDefinitionId);
      const existing = getTabs().find((t) => t.id === tabId);
      if (existing) {
        setActiveTab(tabId);
      } else {
        loadViewDefinition(viewDefinitionId).then((vd) => {
          if (vd) {
            openTab({ id: tabId, type: "view-definition", resourceId: viewDefinitionId, label: vd.name });
          } else {
            fallbackToDashboard("ビュー定義", viewDefinitionId);
          }
        }).catch((e) => {
          recordError({ source: "manual", message: "loadViewDefinition 失敗", stack: e instanceof Error ? e.stack : undefined });
          fallbackToDashboard("ビュー定義", viewDefinitionId);
        });
      }
      return;
    }

    const pageLayoutEditMatch = matchPath("/w/:wsId/page-layout/edit/:pageLayoutId", location.pathname);
    const pageLayoutDesignMatch = matchPath("/w/:wsId/page-layout/design/:pageLayoutId", location.pathname);
    const pageLayoutMatch = pageLayoutEditMatch ?? pageLayoutDesignMatch;
    if (pageLayoutMatch?.params.pageLayoutId) {
      const pageLayoutId = decodeURIComponent(pageLayoutMatch.params.pageLayoutId);
      if (rejectIfUuidUrl(pageLayoutId, "ページレイアウト")) return;
      const tabId = makeTabId("page-layout", pageLayoutId);
      const existing = getTabs().find((t) => t.id === tabId);
      if (existing) {
        setActiveTab(tabId);
      } else {
        loadPageLayout(pageLayoutId).then((pl) => {
          if (pl) {
            openTab({ id: tabId, type: "page-layout", resourceId: pageLayoutId, label: pl.name });
          } else {
            fallbackToDashboard("ページレイアウト", pageLayoutId);
          }
        }).catch((e) => {
          recordError({ source: "manual", message: "loadPageLayout 失敗", stack: e instanceof Error ? e.stack : undefined });
          fallbackToDashboard("ページレイアウト", pageLayoutId);
        });
      }
      return;
    }

    // RFC #1284 (#1296 I-4) では generic-definition (`kind:name` 形式、本 RFC 範囲外) を
    // UUID URL 検出対象に含めない。tabStore の RESOURCE_TAB_TYPES にも generic-definition は含まれない。
    const genericDefEditorMatch = matchPath("/w/:wsId/generic-definition/:kind/:name", location.pathname);
    if (genericDefEditorMatch?.params.kind && genericDefEditorMatch?.params.name) {
      const kind = decodeURIComponent(genericDefEditorMatch.params.kind);
      const name = decodeURIComponent(genericDefEditorMatch.params.name);
      if ((GENERIC_DEFINITION_KINDS as string[]).includes(kind)) {
        const resourceId = `${kind}:${name}`;
        const tabId = makeTabId("generic-definition", resourceId);
        const existing = getTabs().find((t) => t.id === tabId);
        if (existing) {
          setActiveTab(tabId);
        } else {
          loadGenericDefinition(kind as GenericDefinitionKind, name).then((gd) => {
            if (gd) {
              openTab({ id: tabId, type: "generic-definition", resourceId, label: gd.name });
            } else {
              fallbackToDashboard("汎用定義", name);
            }
          }).catch((e) => {
            recordError({ source: "manual", message: "loadGenericDefinition 失敗", stack: e instanceof Error ? e.stack : undefined });
            fallbackToDashboard("汎用定義", name);
          });
        }
        return;
      }
    }

    const genericDefListMatch = matchPath("/w/:wsId/generic-definition/:kind", location.pathname);
    if (genericDefListMatch?.params.kind) {
      const kind = decodeURIComponent(genericDefListMatch.params.kind);
      if ((GENERIC_DEFINITION_KINDS as string[]).includes(kind)) {
        const tabId = makeTabId("generic-definition-list", kind);
        const existing = getTabs().find((t) => t.id === tabId);
        const kindLabel = kind as GenericDefinitionKind;
        if (existing) {
          setActiveTab(tabId);
        } else {
          openTab({ id: tabId, type: "generic-definition-list", resourceId: kind, label: `${GENERIC_DEFINITION_KIND_LABELS[kindLabel]}一覧` });
        }
        return;
      }
    }

    const screenItemsMatch = matchPath("/w/:wsId/screen/items/:screenId", location.pathname);
    if (screenItemsMatch?.params.screenId) {
      const screenId = screenItemsMatch.params.screenId;
      if (rejectIfUuidUrl(screenId, "画面")) return;
      const tabId = makeTabId("screen-items", screenId);
      const existing = getTabs().find((t) => t.id === tabId);
      if (existing) {
        setActiveTab(tabId);
      } else {
        loadProject().then((project) => {
          const screen = project.screens.find((s) => s.id === screenId);
          if (screen) {
            openTab({ id: tabId, type: "screen-items", resourceId: screenId, label: `${screen.name} (項目定義)` });
          } else {
            fallbackToDashboard("画面", screenId);
          }
        }).catch((e) => {
          recordError({ source: "manual", message: "loadProject 失敗 (screen-items)", stack: e instanceof Error ? e.stack : undefined });
          fallbackToDashboard("画面", screenId);
        });
      }
      return;
    }

    // /workspace/select はタブ対象外 (フルスクリーン選択画面)
    if (location.pathname === "/workspace/select") return;

    // シングルトンタブ: list / workspace 系は resourceId="main" で 1 インスタンスのみ
    // /w/:wsId/* 規約のパスと /workspace/list (wsId なし) を含む
    const wsPrefix = wsId ? `/w/${wsId}` : "";
    const singletonRoutes: ReadonlyArray<{ path: string; type: TabType; label: string }> = [
      { path: `${wsPrefix}/`,                   type: "dashboard",          label: "ダッシュボード" },
      { path: `${wsPrefix}/screen/flow`,        type: "screen-flow",        label: "画面フロー" },
      { path: `${wsPrefix}/screen/list`,        type: "screen-list",        label: "画面一覧" },
      { path: `${wsPrefix}/table/list`,         type: "table-list",         label: "テーブル一覧" },
      { path: `${wsPrefix}/table/er`,           type: "er",                 label: "ER図" },
      { path: `${wsPrefix}/process-flow/list`,  type: "process-flow-list",  label: "処理フロー一覧" },
      { path: `${wsPrefix}/extensions`,         type: "extensions",         label: "拡張管理" },
      { path: `${wsPrefix}/conventions/catalog`, type: "conventions-catalog", label: "規約カタログ" },
      { path: `${wsPrefix}/document`,           type: "design-document",    label: "設計書" },
      { path: `${wsPrefix}/analysis`,           type: "design-analysis",    label: "設計の分析" },
      { path: `${wsPrefix}/operations`,         type: "operations",         label: "連携と運用" },
      { path: `${wsPrefix}/markers`,            type: "markers",            label: "マーカー" },
      { path: `${wsPrefix}/sequence/list`,      type: "sequence-list",      label: "シーケンス一覧" },
      { path: `${wsPrefix}/business-flow/list`, type: "business-flow-list", label: "業務フロー" },
      { path: `${wsPrefix}/report/list`,        type: "report-list",        label: "帳票" },
      { path: `${wsPrefix}/view/list`,          type: "view-list",           label: "DB のビュー一覧" },
      { path: `${wsPrefix}/view-definition/list`, type: "view-definition-list", label: "ビュー定義一覧" },
      { path: `${wsPrefix}/page-layout/list`,    type: "page-layout-list",    label: "ページレイアウト一覧" },
      { path: `${wsPrefix}/gadget/list`,          type: "gadget-list",          label: "ガジェット一覧" },
      { path: `${wsPrefix}/generic-definition`,    type: "generic-definition-catalog", label: "汎用定義カタログ" },
      { path: "/workspace/list",                       type: "workspace-list", label: "ワークスペース" },
      { path: `${wsPrefix}/project/tech-stack`,         type: "tech-stack",     label: "技術スタック" },
    ];
    for (const { path, type, label } of singletonRoutes) {
      if (location.pathname === path) {
        const tabId = makeTabId(type, "main");
        const existing = getTabs().find((t) => t.id === tabId);
        if (existing) setActiveTab(tabId);
        else openTab({ id: tabId, type, resourceId: "main", label });
        return;
      }
    }
  }, [location.pathname, fallbackToDashboard, wsId, workspaceState]);

  // アクティブタブ → URL 同期
  // workspace が完全未選択 (active=null + wsId 無し) や /workspace/select 表示中は同期を停止する。
  // localStorage に残った activeTabId が design:xxx 等を指していると、guard が
  // /workspace/select に redirect → 直後に本 effect が /screen/design/xxx へ navigate
  // を上書き → guard が再度 redirect、というループ / flicker を起こすため。
  //
  // ただし URL に wsId がある場合 (= /w/:wsId/* 経由) は recovery 中でも navigate 許可 (#957)。
  // tab → URL は activeTab.resourceId だけで決まり workspace state race の影響は無く、
  // recovery 完了後に Designer mount のフローを保てる。
  // workspace-list タブだけは select 画面からの誘導でも進入可能なので例外扱い。
  const activeTab = tabs.find((t) => t.id === activeTabId);
  // 前回 sync 済 activeTabId を ref で保持。本当に activeTabId が変化した時だけ navigate する
  // (StrictMode の二重 effect 実行 + workspaceState/ wsId などの spurious dep 変化に依る race を抑止)
  const lastSyncedActiveTabIdRef = useRef<string>(activeTabId);
  useEffect(() => {
    if (!activeTab) return;
    if (location.pathname === "/workspace/select") return;
    // workspace 未確立でも URL に wsId がある場合は navigate 許可 (#957)。
    // tab → URL は activeTab.resourceId だけで決まるため、 workspace state の race は影響しない。
    // recovery 中 (active=null + wsId 有) でもタブクリックで URL を切替えて、
    // recovery 完了後に Designer mount のフローを保つ。
    if (workspaceState.active === null && !workspaceState.lockdown && !wsId && activeTab.type !== "workspace-list") {
      return;
    }
    // activeTabId が前回 sync 済の値と同じなら何もしない
    if (lastSyncedActiveTabIdRef.current === activeTabId) {
      return;
    }
    lastSyncedActiveTabIdRef.current = activeTabId;
    // /w/:wsId/* 規約のパスを生成。workspace-list は wsId なし
    const wp = wsId ? `/w/${wsId}` : "";
    const expectedPath = tabPath(wp, activeTab);
    if (expectedPath && location.pathname !== expectedPath) {
      uiInfo("tabsync", "active-tab → URL", { from: location.pathname, to: expectedPath, tabType: activeTab.type, tabId: activeTab.id });
      const guard = checkRedirect(expectedPath);
      if (guard.allow) navigate(expectedPath, { replace: true });
    }
  // 意図的に deps を [activeTabId] のみに絞っている。activeTab / workspaceState
  // / location.pathname / wsId / navigate を deps に含めると、URL→tab effect と
  // 競合してリダイレクトループを起こす (本 effect の役割は「activeTab 変更を URL に
  // 追随させる」だけで、それ以外の変化は URL→tab 側で吸収する設計)。
  // 将来 deps 追加が必要になったら、必ず lastSyncedActiveTabIdRef による
  // 「実際に activeTabId が変化した時だけ navigate」の不変条件を維持すること。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTabId]);

  const designTabs = tabs.filter((t) => t.type === "design");
  const activeIsDesign = activeTab?.type === "design";

  const handleCloseCrashedTab = (tabId: string) => {
    closeTab(tabId, true);
  };

  // 初回ハイドレーション中はルートを描画しない (#676 review):
  // workspaceState.loading=true の間に dashboard / 一覧系を描画すると、singleton stores
  // (flowStore / tableStore 等) が WS 未接続のうちに localStorage fallback で初期化されて
  // 旧 workspace のデータをキャッシュしてしまう。そのキャッシュは hydration 後も残り続け、
  // その状態から保存すると active workspace に旧データが上書きされる。
  // loading=false (= 初回 load 成功 or 失敗 or lockdown 確定) になるまで splash で遅延させる。
  if (workspaceState.loading) {
    return (
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "center",
        height: "100vh", flexDirection: "column", gap: "8px",
        color: "var(--muted-text, #888)",
      }}>
        <i className="bi bi-hourglass-split" style={{ fontSize: "1.5rem" }} />
        <p style={{ margin: 0 }}>ワークスペース情報を読み込み中...</p>
      </div>
    );
  }

  // routing guard の workspace.open / per-session restore は effect で走るため、
  // その完了前に子 Route を描画すると loadProject / editSession.list 等が
  // workspace 未選択の backend session に向けて発火する。URL の wsId と
  // active workspace が一致し、必要な restore が完了するまで child mount を遅延する。
  if (!isWorkspaceChildRouteReady(workspaceState, wsId, __initialRestoreDoneWsIds, __recoveryPendingWsId)) {
    return (
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "center",
        height: "100vh", flexDirection: "column", gap: "8px",
        color: "var(--muted-text, #888)",
      }}>
        <i className="bi bi-hourglass-split" style={{ fontSize: "1.5rem" }} />
        <p style={{ margin: 0 }}>ワークスペースを開いています...</p>
      </div>
    );
  }

  return (
    <>
      {!pane && <SkipLinks />}
      {!pane && <CommonHeader />}
      {!pane && <TabBar />}
      {!pane && tabs.length > 0 && <PageBreadcrumb />}
      {hasSectionTabs && <SectionTabs />}
      {!pane && <FileDropImport />}
      {!pane && <FocusModeControl />}
      {!pane && <PageIssueNav />}
      <DeepLinkControl />
      <ScrollMemory />
      {pane && <ToastHost />}
      <main id="app-main" className={split && !pane ? "split-root" : undefined} style={split && !pane ? { height: "calc(100vh - var(--common-header-h, 0px) - var(--tabbar-h, 0px))" } : undefined} data-testid={split && !pane ? "split-root" : undefined}>
        <div className={split && !pane ? "split-left" : undefined}>
      <PageHeading />
      {/* デザインタブ: 全て常時マウント、非アクティブは display:none */}
      {designTabs.map((tab) => (
        <div
          key={tab.id}
          style={{ display: activeTabId === tab.id ? "block" : "none", height: "calc(100vh - var(--common-header-h, 0px) - var(--tabbar-h, 0px))" }}
        >
          <ErrorBoundary
            context={{ tabId: tab.id, type: tab.type, resourceId: tab.resourceId }}
            fallback={(error, reset) => (
              <TabErrorFallback
                error={error}
                tabLabel={tab.label}
                tabType={tab.type}
                resourceId={tab.resourceId}
                onRetry={reset}
                onClose={() => handleCloseCrashedTab(tab.id)}
              />
            )}
          >
            {/* RFC #1021 pl-6 (Codex C-1): DesignerTabHost で pageLayout + gadget の design HTML を
                pre-load して composition preview modal を有効化 */}
            <Suspense fallback={<ViewLoading />}>
              <DesignerTabHost
                screenId={tab.resourceId}
                screenName={tab.label}
                isActive={activeTabId === tab.id}
              />
            </Suspense>
          </ErrorBoundary>
        </div>
      ))}

      {/* 非デザインコンテンツ: 子 Route の element を <Outlet /> でレンダ。
          子 Route は外側 AppShell の <Route path="/w/:wsId"> の children として
          宣言されている。 */}
      {!activeIsDesign && (
        <div
          style={{
            height: "calc(100vh - var(--common-header-h, 0px) - var(--tabbar-h, 0px))",
            minHeight: 0,
            overflow: "hidden",
          }}
        >
          <ErrorBoundary
            resetKey={activeTabId}
            context={{ tabId: activeTabId, type: activeTab?.type, pathname: location.pathname }}
            fallback={(error, reset) => (
              <TabErrorFallback
                error={error}
                tabLabel={activeTab?.label ?? "コンテンツ"}
                tabType={activeTab?.type}
                resourceId={activeTab?.resourceId}
                onRetry={reset}
                onClose={() => {
                  if (activeTabId) handleCloseCrashedTab(activeTabId);
                }}
              />
            )}
          >
            <Suspense fallback={<ViewLoading />}>
              <Outlet />
            </Suspense>
          </ErrorBoundary>
        </div>
      )}
        </div>
        {split && !pane && wsId && <SplitPane wsId={wsId} target={split} onOpenInMain={openSplitInMain} onSwap={swapSplit} />}
      </main>
    </>
  );
}
