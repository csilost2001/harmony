import { mcpBridge } from "../mcp/mcpBridge";
import { noteWorkspaceCreated } from "./featureLevelStore";

const LOCKDOWN_WORKSPACE_ID = "lockdown";

// ─── 型定義 ─────────────────────────────────────────────────────────────────

export interface WorkspaceEntry {
  id: string;
  path: string;
  name: string;
  lastOpenedAt: string | null;
}

export interface WorkspaceRootEntry {
  id: string;
  path: string;
  label: string;
  registeredAt: string;
}

export interface WorkspaceCandidate {
  path: string;
  name: string | null;
  status: "ready" | "invalid";
  reason?: string;
  alreadyRecent: boolean;
}

export interface WorkspaceActive {
  id?: string;
  path: string;
  name: string | null;
}

export interface WorkspaceState {
  workspaces: WorkspaceEntry[];
  active: WorkspaceActive | null;
  lockdown: boolean;
  lockdownPath: string | null;
  loading: boolean;
  error: string | null;
  /**
   * 別の接続 (AI など) の「ワークスペースを閉じる」の知らせで、いま閉じた状態か。
   * true の間は、URL に残っている ID で勝手に開き直さず、選択画面へ移る。
   * 利用者が開き直す (openWorkspace / initAndOpen) か、ワークスペースが有効になると false に戻る。
   */
  closedByBroadcast?: boolean;
}

export interface WorkspaceInspectResult {
  status: "ready" | "needsInit" | "notFound" | "invalid";
  path: string;
  name?: string;
  /** invalid ステータス時の理由メッセージ (#852 R-3) */
  reason?: string;
  /** needsInit のとき: フォルダが空か (空でなければ、いまあるファイルを残して初期化することを伝える) */
  empty?: boolean;
  /** invalid のうち、この版の知らない保存の形 (harmony.json の storageFormat) かスキーマの版のワークスペース。reason が見せる文 (#1828) */
  unsupportedFormat?: { code: string };
}

/** backend ホスト OS 情報 (#858: WSL2 環境で placeholder を切り替えるため) */
export interface HostInfo {
  platform: "linux" | "win32" | "darwin" | "other";
  isWSL: boolean;
  homeDir: string;
}

// ─── 内部ストア ───────────────────────────────────────────────────────────────

type Listener = () => void;

import { uiInfo, uiWarn } from "../utils/uiLog";

// loading は初期 true: WS 未接続のうちはガードを発動させない。
// 最初の loadWorkspaces() (成功 or 失敗) で false になる。WS が永続的に未接続でも
// loading=true のままなので /workspace/select への誤強制遷移を起こさない。
//
// テスト環境向け: "workspace-e2e-bypass" フラグが立っている場合 loading=false +
// error="e2e bypass" で起動。これにより MCP 未接続の e2e test が workspace guard を
// バイパスして dashboard, screen-design 等に直接アクセスできる (#703 R-5)。
// AppShell の workspace guard は `error !== null` で redirect を停止するため、
// bypass=true 時は error を立てておく必要がある (#704 multi-workspace 移行で URL pattern が
// /w/:wsId/* に変わった後、e2e test が /workspace/select に強制 redirect されていた regression
// を解消、#815 follow-up)。
//
// 設定方法 (playwright addInitScript 内):
//   localStorage.setItem("workspace-e2e-bypass", "true");
const _isE2eBypass = typeof localStorage !== "undefined"
  && localStorage.getItem("workspace-e2e-bypass") === "true";
const _initialLoading = !_isE2eBypass;

let _state: WorkspaceState = {
  workspaces: [],
  active: null,
  lockdown: false,
  lockdownPath: null,
  loading: _initialLoading,
  error: _isE2eBypass ? "e2e bypass" : null,
  closedByBroadcast: false,
};

const _listeners = new Set<Listener>();
let _broadcastUnsubscribe: (() => void) | null = null;

function _setState(partial: Partial<WorkspaceState>): void {
  _state = { ..._state, ...partial };
  _listeners.forEach((fn) => fn());
}

// ─── 公開 API ─────────────────────────────────────────────────────────────────

export function getState(): WorkspaceState {
  return _state;
}

export function subscribe(listener: Listener): () => void {
  _listeners.add(listener);
  return () => _listeners.delete(listener);
}

// 並行呼び出しを直列化するための Promise チェーン (A: loadWorkspaces 直列化)
let _loadChain: Promise<void> = Promise.resolve();

/** @internal テスト専用: _loadChain を初期状態にリセットする */
export function __resetLoadChainForTest(): void {
  _loadChain = Promise.resolve();
  _requestsInFlight = 0;
}

// 実行中のワークスペース要求 (一覧取得 / open / close / remove) の数。
// 0 でなければ、その要求の完了時に state が更新されるので、画面側で一覧を再取得する必要はない。
let _requestsInFlight = 0;

/** 一覧取得や open などのワークスペース要求が実行中か */
export function isWorkspaceRequestInFlight(): boolean {
  return _requestsInFlight > 0;
}

async function _tracked<T>(run: () => Promise<T>): Promise<T> {
  _requestsInFlight++;
  try {
    return await run();
  } finally {
    _requestsInFlight--;
  }
}

/** @internal テスト専用: _state を初期状態にリセットする (#703 R-5) */
export function __resetStateForTest(): void {
  _state = {
    workspaces: [],
    active: null,
    lockdown: false,
    lockdownPath: null,
    loading: true,
    error: null,
    closedByBroadcast: false,
  };
  _broadcastUnsubscribe = null;
  _listeners.clear();
}

export async function loadWorkspaces(): Promise<void> {
  _loadChain = _loadChain
    .catch(() => undefined) // 前回失敗でチェーンを切らない
    .then(() => _doLoadWorkspaces());
  const chain = _loadChain;
  return _tracked(() => chain);
}

async function _doLoadWorkspaces(): Promise<void> {
  uiInfo("workspace", "loadWorkspaces start");
  _setState({ loading: true, error: null });
  try {
    const result = (await mcpBridge.request("workspace.list")) as {
      workspaces: WorkspaceEntry[];
      lastActiveId: string | null;
      active: { id: string | null; path: string; name: string | null } | null;
      lockdown: boolean;
      lockdownPath: string | null;
    };
    uiInfo("workspace", "loadWorkspaces success", {
      count: result.workspaces?.length ?? 0,
      activePath: result.active?.path ?? null,
      lockdown: result.lockdown,
    });
    _setState({
      workspaces: result.workspaces ?? [],
      active: result.active
        ? {
            id: result.active.id ?? (result.lockdown ? LOCKDOWN_WORKSPACE_ID : undefined),
            path: result.active.path,
            name: result.active.name,
          }
        : null,
      lockdown: result.lockdown ?? false,
      lockdownPath: result.lockdownPath ?? null,
      loading: false,
      error: null,
      closedByBroadcast: result.active ? false : _state.closedByBroadcast,
    });
  } catch (e) {
    uiWarn("workspace", "loadWorkspaces failed", { error: e instanceof Error ? e.message : String(e) });
    _setState({
      loading: false,
      error: e instanceof Error ? e.message : String(e),
    });
  }
}

export async function inspectWorkspace(path: string): Promise<WorkspaceInspectResult> {
  const result = (await mcpBridge.request("workspace.inspect", { path })) as WorkspaceInspectResult;
  return result;
}

// ─── backend filesystem browser (#1056) ─────────────────────────────────────

export interface FsEntry {
  name: string;
  isDir: boolean;
  isWorkspace: boolean;
  mtime: string | null;
}

export interface BrowseFsResult {
  path: string;
  parent: string | null;
  entries: FsEntry[];
}

/**
 * backend の filesystem をブラウズ (#1056)。
 * container / remote 開発で「ブラウザ側 file picker が使えない」状況に対し、
 * backend が自身の fs をリストして frontend に渡す。
 *
 * @param path - 絶対 or 相対 path。省略時は backend 側の HARMONY_WORKSPACES_DIR →
 *               HARMONY_HOME の親 → os.homedir() の順で fallback
 */
export async function browseFs(path?: string): Promise<BrowseFsResult> {
  const params = path !== undefined ? { path } : {};
  const result = (await mcpBridge.request("workspace.browseFs", params)) as BrowseFsResult;
  return result;
}

export async function listWorkspaceRoots(): Promise<WorkspaceRootEntry[]> {
  const result = (await mcpBridge.request("workspace.roots")) as { roots: WorkspaceRootEntry[] };
  return result.roots ?? [];
}

export async function addWorkspaceRoot(path: string, label?: string): Promise<WorkspaceRootEntry> {
  const result = (await mcpBridge.request("workspace.root.add", { path, label })) as { root: WorkspaceRootEntry };
  return result.root;
}

export async function removeWorkspaceRoot(id: string): Promise<boolean> {
  const result = (await mcpBridge.request("workspace.root.remove", { id })) as { removed: boolean };
  return result.removed;
}

export async function discoverWorkspaceCandidates(params: {
  rootId?: string;
  path?: string;
  maxDepth?: number;
  limit?: number;
}): Promise<{ rootPath: string; candidates: WorkspaceCandidate[] }> {
  const result = (await mcpBridge.request("workspace.root.discover", params)) as {
    rootPath: string;
    candidates: WorkspaceCandidate[];
  };
  return { rootPath: result.rootPath, candidates: result.candidates ?? [] };
}

let _hostInfoCache: HostInfo | null = null;
let _hostInfoInflight: Promise<HostInfo> | null = null;

/**
 * backend のホスト OS 情報を取得 (セッション内 1 回キャッシュ、#858)。
 * WSL2 / macOS / Windows でパス入力欄の placeholder 文字列を切り替えるために使う。
 */
export async function getHostInfo(): Promise<HostInfo> {
  if (_hostInfoCache) return _hostInfoCache;
  if (_hostInfoInflight) return _hostInfoInflight;
  _hostInfoInflight = (async () => {
    try {
      const info = (await mcpBridge.request("workspace.hostInfo")) as HostInfo;
      _hostInfoCache = info;
      return info;
    } finally {
      _hostInfoInflight = null;
    }
  })();
  return _hostInfoInflight;
}

/** @internal テスト専用: hostInfo キャッシュをクリア */
export function __resetHostInfoCacheForTest(): void {
  _hostInfoCache = null;
  _hostInfoInflight = null;
}

export async function openWorkspace(pathOrId: string, useId = false): Promise<string> {
  return _tracked(async () => {
    _setState({ loading: true, error: null, closedByBroadcast: false });
    try {
      const params = useId ? { id: pathOrId } : { path: pathOrId };
      await mcpBridge.request("workspace.open", params);
      await loadWorkspaces();
      const wsId = _state.active?.id;
      if (!wsId) {
        throw new Error("active workspace id is missing after open");
      }
      return wsId;
    } catch (e) {
      _setState({
        loading: false,
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
  });
}

export async function initAndOpen(path: string): Promise<void> {
  return _tracked(async () => {
    _setState({ loading: true, error: null, closedByBroadcast: false });
    try {
      await mcpBridge.request("workspace.open", { path, init: true });
      // 新しいワークスペースを作った: 初めて使うブラウザなら「基本だけ」から始める (#1766)
      noteWorkspaceCreated();
      await loadWorkspaces();
    } catch (e) {
      _setState({
        loading: false,
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
  });
}

// ─── 最初の画面の「サンプルを開く」「名前で新しく作る」(#1782) ───────────────────
// 画面から渡すのは、サンプルの名前とワークスペースの名前だけ (フォルダの道は渡さない。サーバが既定のフォルダの直下に作る)

export interface StarterSample {
  id: string;
  name: string;
  recommended: boolean;
  /** 前に作った、このサンプルの複製 (あれば「続きから開く」を主にする) */
  previous?: { folder: string; location: string; createdAt: string };
}

export interface StartersInfo {
  lockdown: boolean;
  samples: StarterSample[];
  /** サンプルを開けない理由 (同梱のサンプルが無い・固定モード)。開けるなら null */
  samplesUnavailable: string | null;
  /** 既定のフォルダに作れない理由 (作る場所がワークスペースか git のリポジトリの根)。作れるなら null。前の複製を開くのには関わらない */
  createUnavailable: string | null;
  /** 新しく作る・複製する既定のフォルダ (ホームの中は ~ で書く) */
  location: string;
}

export type CreatePreview =
  | { ok: true; folder: string; displayName: string; location: string }
  | { ok: false; reason: string; location: string; exists?: true };

export async function getStarters(): Promise<StartersInfo> {
  return (await mcpBridge.request("workspace.starters")) as StartersInfo;
}

/** 名前で作るとき、どこに作られるか・作れない理由 (何も作らない) */
export async function previewCreateWorkspace(name: string): Promise<CreatePreview> {
  return (await mcpBridge.request("workspace.createPreview", { name })) as CreatePreview;
}

/**
 * 作る・複製するで開いたあと、一覧を読み直して、開いたワークスペースの ID を返す。
 * 失敗したときは、画面の状態 (loading / error) を変えずに投げる (入れた名前を消さず、その場で理由を出すため)
 */
async function _openByStarter(method: "workspace.create" | "workspace.openSample", params: Record<string, unknown>, onOpened?: () => void): Promise<string> {
  return _tracked(async () => {
    const res = (await mcpBridge.request(method, params)) as { active?: { id?: string } };
    // 一覧を読み直す (画面がワークスペースへ移る) 前に知らせる
    onOpened?.();
    _setState({ closedByBroadcast: false });
    await loadWorkspaces();
    const wsId = _state.active?.id ?? res.active?.id;
    if (!wsId) throw new Error("active workspace id is missing after open");
    return wsId;
  });
}

/** 名前で新しいワークスペースを作り、開く */
export async function createNamedWorkspace(name: string): Promise<string> {
  // 新しいワークスペースを作った: 初めて使うブラウザなら「基本だけ」から始める (#1766)。サンプルを開くときは変えない。
  // ワークスペースに入る (初めての印が外れる) 前に決める
  return _openByStarter("workspace.create", { name }, noteWorkspaceCreated);
}

/** サンプルを開く。continue = 前の複製を続きから (中身は変えない)・new = 新しく複製する */
export async function openSample(sampleId: string, mode: "continue" | "new"): Promise<string> {
  return _openByStarter("workspace.openSample", { sampleId, mode });
}

export async function closeWorkspace(): Promise<void> {
  return _tracked(async () => {
    _setState({ loading: true, error: null });
    try {
      await mcpBridge.request("workspace.close");
      await loadWorkspaces();
    } catch (e) {
      _setState({
        loading: false,
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
  });
}

export async function removeWorkspace(id: string): Promise<void> {
  return _tracked(async () => {
    _setState({ loading: true, error: null });
    try {
      await mcpBridge.request("workspace.remove", { id });
      await loadWorkspaces();
    } catch (e) {
      _setState({
        loading: false,
        error: e instanceof Error ? e.message : String(e),
      });
      throw e;
    }
  });
}

/** workspace.changed ブロードキャストをサブスクライブし、状態を自動更新する */
export function subscribeWorkspaceChanges(): () => void {
  if (_broadcastUnsubscribe) {
    _broadcastUnsubscribe();
    _broadcastUnsubscribe = null;
  }

  const unsub = mcpBridge.onBroadcast("workspace.changed", (data) => {
    const ev = data as {
      activeId: string | null;
      path: string | null;
      name: string | null;
      lockdown: boolean;
    };

    // Defense-in-depth: per-session フィルタ (#703 R-5 B)
    // backend は wsId scoping で既にフィルタしているが、WS マルチプレックス環境の念のため:
    // - 自分の active が null の場合 → hydration broadcast として受信 (初回 active 設定)
    // - 自分の active が非 null かつ ev.path が一致しない場合 → 別 workspace のブロードキャストを無視
    const currentActive = _state.active;
    uiInfo("ws-broadcast", "workspace.changed received", {
      currentActiveId: currentActive?.id ?? null,
      evActiveId: ev.activeId,
      evPath: ev.path,
      lockdown: ev.lockdown,
    });
    if (currentActive !== null && ev.path !== null && currentActive.path !== ev.path) {
      // 別 workspace の workspace.changed broadcast → ignore
      uiInfo("ws-broadcast", "ignored (path mismatch)", { current: currentActive.path, ev: ev.path });
      return;
    }

    // B: payload だけで state を完成させる。loadWorkspaces() は呼ばない。
    // recent list の更新は次の明示的 loadWorkspaces() (ListView mount 等) まで遅延 — 許容範囲。
    if (ev.activeId === null || ev.path === null) {
      // 開いていたワークスペースが別の接続で閉じられた場合は、ルーティングの見張りが
      // URL の ID で開き直さないよう印を付ける (開き直すと「最後に開いたもの」が戻ってしまう)。
      const closedWhileOpen = currentActive !== null && !(ev.lockdown ?? false);
      _setState({
        active: null,
        lockdown: ev.lockdown ?? false,
        closedByBroadcast: closedWhileOpen ? true : _state.closedByBroadcast,
      });
    } else {
      _setState({
        active: { id: ev.activeId, path: ev.path, name: ev.name },
        lockdown: ev.lockdown ?? false,
        closedByBroadcast: false,
      });
    }
  });

  _broadcastUnsubscribe = unsub;
  return unsub;
}
