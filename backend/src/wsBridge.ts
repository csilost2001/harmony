import { WebSocketServer, WebSocket } from "ws";
import { EventEmitter } from "events";
import { randomUUID } from "crypto";
import { CodexBroadcastBridge } from "./codex/broadcastBridge.js";
import {
  unregisterAllForSession as presenceUnregisterAllForSession,
  list as presenceList,
  startCleanupInterval as presenceStartCleanupInterval,
  stopCleanupInterval as presenceStopCleanupInterval,
} from "./presenceManager.js";
import { createServer, type IncomingMessage, type ServerResponse, type Server as HttpServer } from "node:http";
import { workspaceContextManager } from "./workspaceState.js";
import { killStaleProcessOnPort } from "./wsBridge/killStalePort.js";
import { EditSessionService, type EditSessionSaveResult } from "./wsBridge/editSessionService.js";
import {
  type DraftResourceType as EditSessionResourceType,
  type EditSessionMigrationResult,
  type ParticipantInfo as EditSessionParticipantInfo,
} from "./editSessionStore.js";
import { resolveDataRoot, resolveRoot } from "./projectStorage.js";
import { markDesignFilesChanged, setWatchProbe } from "./registrySummaries.js";
import nodePath from "node:path";
import { rpcHandlerMap, type RpcContext } from "./wsHandlers/index.js";
import { cleanActor } from "@harmony/shared";
import { recordAudit } from "./ops/audit.js";
import { describeRpc } from "./ops/auditMap.js";
import { isEditRpc, requireRole } from "./ops/policy.js";
import { collectLayoutOnlyChanges, layoutOnlyNotice } from "./layoutOnlyChanges.js";
import { scheduleIssueCheck } from "./ops/issuesWatch.js";
import { logInfo, logWarn, logError } from "./serverLog.js";
import { checkRequestOrigin } from "./security/originCheck.js";
import { ExternalChangeWatcher } from "./externalChanges.js";
import { authFailureDelayMs, checkAuthToken, configuredToken } from "./security/authToken.js";
import { ensureRecovered } from "./operationJournal.js";
import { browserRequiredMessage } from "./uiUrl.js";
import { schedulePrewarm } from "./prewarm.js";
import { RateLimiter, checkContentLength, maxWsPayloadBytes, maxWsRequestsPer10s } from "./security/requestLimits.js";
import { getServerBuildId } from "./buildId.js";
import { formatListenAddress, listenHostWarnings, parseListenHosts } from "./security/listenHost.js";

type Command = { id: string; method: string; params?: unknown };
type Response = { id: string; result?: unknown; error?: string };
type BrowserRequest = { type: "request"; id: string; method: string; params?: unknown; actor?: string };

// Port は env var で上書き可能 (テスト用に任意 port を使う想定)。未指定なら 5179 (#302)
const WS_PORT = parseInt(process.env.DESIGNER_MCP_PORT ?? "5179", 10);
const TIMEOUT_MS = 10000;
/**
 * 使っていない HTTP の接続を開いたままにする時間。Node の既定 (5 秒) では、AI (MCP) が少し考えてから次の道具を呼ぶ間に
 * サーバが接続を閉じ、ちょうど重なった呼び出しが「fetch failed」で失敗する (書いたかどうかも分からなくなる)
 */
export const HTTP_KEEP_ALIVE_MS = 120_000;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 1 つの宛先で待ち受ける。失敗 (EADDRINUSE など) は reject */
function listenOne(server: HttpServer, port: number, host: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => { server.off("listening", onListening); reject(err); };
    const onListening = () => { server.off("error", onError); resolve(); };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(port, host);
  });
}

function isEpipe(err: unknown): boolean {
  return err instanceof Error && (err as NodeJS.ErrnoException).code === "EPIPE";
}

/** HTTP request handler (index.ts が MCP endpoint 等を register するために使用) */
type HttpRequestHandler = (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;

export class WsBridge extends EventEmitter {
  private wss: WebSocketServer | null = null;
  /** 待ち受けの server (宛先ごとに 1 つ。既定は 1 つ) */
  private httpServers: HttpServer[] = [];
  /** 実際に待ち受けている宛先 (`127.0.0.1:5179` など)。/health に出す */
  private listenAddresses: string[] = [];
  private httpRoutes: Array<{ pathPrefix: string; handler: HttpRequestHandler }> = [];
  private httpFallbackHandler: HttpRequestHandler | null = null;
  /** clientId → WebSocket（登録済みクライアント） */
  private clients = new Map<string, WebSocket>();
  /** 接続順（最後が最新）。MCP コマンドの送信先選択に使用 */
  private clientOrder: string[] = [];
  /** MCP コマンドの応答待ちハンドラ */
  private pending = new Map<
    string,
    { resolve: (r: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }
  >();
  /** 最後に WebSocket メッセージを受信した時刻 (ms)。half-dead 検知用 (#795-A) */
  private lastMessageAt: number | null = null;
  /** プロセス起動時刻 (ms) */
  private readonly startedAt: number = Date.now();
  /** 1 接続あたりの要求の頻度の上限 (HARMONY_MAX_WS_REQUESTS_PER_10S) */
  private readonly rateLimiter = new RateLimiter(maxWsRequestsPer10s(), 10_000);
  /** 設計ファイルが backend の外で書き換えられたことを検知して、画面へ知らせる (docs/spec/external-change-detection.md) */
  private readonly externalWatcher = new ExternalChangeWatcher((root, evs, paths) => {
    // 一覧の読み出し・規約の読み出しが覚えている写しを、外で変わったファイルだけ読み直す (#1803・#1830)。
    // 印を付けてから画面へ知らせる (知らせを受けた画面がすぐ読み直しても、古い写しを返さない)
    const announce = (): void => {
      for (const ev of evs) this.broadcast({ wsId: root, event: ev.event, data: { ...ev.data, external: true } });
      this.broadcast({ wsId: root, event: "externalFilesChanged", data: { paths } });
    };
    void resolveDataRoot(root).then((dr) => markDesignFilesChanged(paths.filter((p) => !p.includes("#")).map((p) => nodePath.join(dr, ...p.split("/"))))).catch(() => undefined).finally(announce);
  }, (root, problem) => {
    // 開いているあいだに、外 (git の取り込みなど) で保存の形の印が、この版の知らないものに変わった。次の保存は断る (storageCore の書く前の検査)。画面へ知らせる (#1828)
    this.broadcast({ wsId: root, event: "workspaceFormatUnsupported", data: { message: problem.message, code: problem.code } });
  });
  // 一覧の要約の写しは、監視が動いているワークスペースでは知らせのあったファイルだけを読み直す。動いていなければ、読み出しの前に全部を確かめる (#1803)
  private readonly watchProbeRegistered = (setWatchProbe((r) => this.externalWatcher.isWatching(r) || this.externalWatcher.isWatching(nodePath.resolve(r))), true);
  // ── EditSession service (#906 / #1144 Phase-2) ───────────────────────────
  // 内部実装は wsBridge/editSessionService.ts に分離。wsBridge は broadcast 関数を inject し、
  // editSession.* RPC handler は ctx.bridge.editSession* (adapter) 経由で呼ぶ。
  // MCP tool (handlers/editSession.ts) も同じ adapter を使う (契約共有 = #906)。
  private readonly editSessionService: EditSessionService = new EditSessionService(
    (opts) => this.broadcast(opts),
  );

  // ── Codex App Server integration (#867 / #1144 Phase-2) ──────────────────
  // 内部実装は codex/broadcastBridge.ts に分離。wsBridge は broadcast 関数を inject し、
  // codex.* RPC handler は ctx.bridge.codex 経由で本インスタンスにアクセスする。
  /** Codex broadcast bridge — public (handler 側からの adapter access 用) */
  public readonly codex: CodexBroadcastBridge = new CodexBroadcastBridge(
    (event, data) => this.broadcast({ wsId: null, event, data }),
  );

  get isConnected(): boolean {
    return this.clients.size > 0;
  }

  /** 指定 sessionId が接続中かつ OPEN 状態かを返す (AI 委任の owner 検証用) */
  isActiveSession(sessionId: string): boolean {
    const ws = this.clients.get(sessionId);
    return ws !== undefined && ws.readyState === WebSocket.OPEN;
  }

  /**
   * サーバ生存情報を返す (#795-A: half-dead 検知 + /health endpoint 用)。
   * - lastWsMessageAt: 最後に WebSocket メッセージを受信したエポック ms (null = まだ受信なし)
   * - wsConnections: 現在の接続ブラウザ数
   * - uptimeMs: プロセス起動からの経過 ms
   */
  /** 起動にかかった時間と、起動時の診断で問題のあった数 (index.ts が、起動の最後に入れる)。/health に出す */
  private startupInfo: { startupMs: number; diagnosticsFailed: number } | null = null;
  setStartupInfo(info: { startupMs: number; diagnosticsFailed: number }): void { this.startupInfo = info; }

  getHealth(): { lastWsMessageAt: number | null; wsConnections: number; uptimeMs: number; startupMs?: number; diagnosticsFailed?: number } {
    return {
      ...(this.startupInfo ?? {}),
      lastWsMessageAt: this.lastMessageAt,
      wsConnections: this.clients.size,
      uptimeMs: Date.now() - this.startedAt,
    };
  }

  /** 編集セッションの「種類 id」 (監査ログの対象)。見つからなければ undefined */
  describeEditSession(sessionId: string, editSessionId: string): string | undefined {
    return this.editSessionService.describeSession(sessionId, editSessionId);
  }

  // ── EditSession adapter (#906, MCP tool + WS handler 共有 — 実装は wsBridge/editSessionService.ts) ──
  // sessionId は workspace 解決 + actor (participant.sessionId) として使われる。
  // WS 経由は WebSocket clientId、MCP 経由は MCP sessionId をそのまま渡す
  // (workspaceContextManager は両 namespace を統一管理する、#700 R-2)。
  // 全 method を service への delegation として薄く保つ (#1144 Phase-2)。

  /**
   * workspace close 時に当該 wsId の EditSessionStore を破棄する (#899 Phase 2)。
   * #1144 Phase-2: wsHandlers/workspace.ts から呼ばれる公開 API。
   * 存在しない場合は no-op。
   */
  deleteEditSessionStoreForWorkspace(wsId: string): void {
    this.editSessionService.deleteStoreForWorkspace(wsId);
  }

  /**
   * 指定 resource の EditSession 一覧を返す (#1298 I-6 refactor 用)。
   * 自 wsId に対応する EditSessionStore が無ければ空配列 (= lock なし扱い)。
   *
   * 既存の `editSessionList` は sessionId 必須 (workspace 解決のため) だが、
   * refactor handler は wsId を直接持っているため別 helper を提供する。
   */
  editSessionListByResource(
    wsId: string,
    resourceType: EditSessionResourceType,
    resourceId: string,
  ): Array<{
    state: "Active" | "Discarded";
    participants: Map<string, { sessionId: string; role: "Edit" | "View" }>;
  }> {
    return this.editSessionService.listByResourceRaw(wsId, resourceType, resourceId);
  }

  /**
   * Phase J Must-fix C (#1298 round 5 Codex M-3): live store + persisted file の
   * resourceId / resourceType を移行する (rename module 専用 API)。
   *
   * 戻り値: 実際に更新した session の id 配列 (undo / audit 用)。
   */
  async editSessionMigrateResourceId(
    wsId: string,
    oldResourceType: EditSessionResourceType,
    oldResourceId: string,
    newResourceType: EditSessionResourceType,
    newResourceId: string,
    targetEditSessionIds?: readonly string[],
  ): Promise<EditSessionMigrationResult> {
    return this.editSessionService.migrateResourceIdRaw(
      wsId, oldResourceType, oldResourceId, newResourceType, newResourceId, targetEditSessionIds,
    );
  }

  /** spec §5 step 1: 新規 EditSession を作成し initial Edit participant として登録 + broadcast */
  editSessionCreate(
    sessionId: string,
    resourceType: EditSessionResourceType,
    resourceId: string,
    displayLabel?: string,
    parentHumanSessionId?: string,
  ): { editSession: unknown } {
    return this.editSessionService.create(sessionId, resourceType, resourceId, displayLabel, parentHumanSessionId);
  }

  /** spec §5 step 2: View role で attach + initial payload fetch + broadcast */
  editSessionAttachAsView(
    sessionId: string,
    editSessionId: string,
    displayLabel?: string,
    parentHumanSessionId?: string,
  ): { participant: EditSessionParticipantInfo; payload: unknown; sequence: number } {
    return this.editSessionService.attachAsView(sessionId, editSessionId, displayLabel, parentHumanSessionId);
  }

  /** participant detach + broadcast (Edit role は事前に View 降格必要) */
  editSessionDetach(sessionId: string, editSessionId: string): { detached: true } {
    return this.editSessionService.detach(sessionId, editSessionId);
  }

  /** participant role 変更 + broadcast (通常は transferEdit を使う) */
  editSessionSetRole(
    sessionId: string,
    editSessionId: string,
    newRole: "Edit" | "View",
  ): { participant: EditSessionParticipantInfo } {
    return this.editSessionService.setRole(sessionId, editSessionId, newRole);
  }

  /** spec §7: take-over (caller = new Edit holder)。fromSessionId は participants から自動検索 */
  editSessionTransferEdit(
    sessionId: string,
    editSessionId: string,
  ): { from: EditSessionParticipantInfo; to: EditSessionParticipantInfo } {
    return this.editSessionService.transferEdit(sessionId, editSessionId);
  }

  /** spec §13.2 update: payload を更新 + broadcast (FS write なし、Forward-Compat 原則 ④) */
  editSessionUpdate(
    sessionId: string,
    editSessionId: string,
    payload: unknown,
  ): { sequence: number } {
    return this.editSessionService.update(sessionId, editSessionId, payload);
  }

  /**
   * spec §5 step 5 / §8: 確定保存。stage パラメータで 2 段階保存をサポート (#912)。
   * 衝突時は { ok: false, conflict } を return value で signal (throw しない)。
   */
  async editSessionSave(
    sessionId: string,
    editSessionId: string,
    opts?: { force?: boolean; stage?: "checkOnly" | "commit" },
  ): Promise<EditSessionSaveResult> {
    return this.editSessionService.save(sessionId, editSessionId, opts);
  }

  /** 画面が原本を読み直したことを知らせ、セッションの元の版を覚え直す (#1775) */
  async editSessionRebase(sessionId: string, editSessionId: string, opts?: { forget?: boolean }): Promise<{ ok: true }> {
    return this.editSessionService.rebase(sessionId, editSessionId, opts);
  }

  /** spec §5 step 6a: Active → Discarded + broadcast */
  async editSessionDiscard(sessionId: string, editSessionId: string): Promise<{ discarded: true }> {
    return this.editSessionService.discard(sessionId, editSessionId);
  }

  /** EditSession 一覧を返す (filter なしで全件、resourceType+resourceId 指定で絞り込み) */
  editSessionList(
    sessionId: string,
    filter?: { resourceType?: EditSessionResourceType; resourceId?: string },
  ): { sessions: unknown[] } {
    return this.editSessionService.list(sessionId, filter);
  }

  /** spec §13.3: 現在の payload + sequence を取得 (broadcast 待ちなし) */
  async editSessionFetchPayload(
    sessionId: string,
    editSessionId: string,
  ): Promise<{ payload: unknown; sequence: number }> {
    return this.editSessionService.fetchPayload(sessionId, editSessionId);
  }

  /** #893: DraftHistory 一覧を返す */
  async editSessionListHistory(
    sessionId: string,
    resourceType: string,
    resourceId: string,
  ): Promise<{ history: unknown[] }> {
    return this.editSessionService.listHistory(sessionId, resourceType, resourceId);
  }

  /**
   * #893: 履歴から新規 EditSession を作成して返す。
   * DraftHistoryStore からスナップショットを読み込み、新規 EditSession を作成して
   * スナップショットを初期 payload として設定する。
   */
  async editSessionRestoreFromHistory(
    sessionId: string,
    historyId: string,
    displayLabel?: string,
  ): Promise<{ editSession: unknown }> {
    return this.editSessionService.restoreFromHistory(sessionId, historyId, displayLabel);
  }

  /** MCP コマンドを送る先: 最後に接続した有効なクライアント */
  private get activeClient(): WebSocket | null {
    for (let i = this.clientOrder.length - 1; i >= 0; i--) {
      const ws = this.clients.get(this.clientOrder[i]);
      if (ws && ws.readyState === WebSocket.OPEN) return ws;
    }
    return null;
  }

  async start(): Promise<void> {
    // 待ち受けの宛先 (HARMONY_LISTEN_HOST)。不正な値では起動しない (既定へ戻すと広い方で待つため)。
    // 古いプロセスを止めるより先に確かめる (起動できないのに、動いている backend を止めないように)
    const listen = parseListenHosts();
    if (!listen.ok) {
      logError("ws-bridge", "待ち受けの宛先の設定が不正なため、起動しません", { error: listen.error });
      throw new Error(listen.error);
    }
    for (const w of listenHostWarnings(listen.hosts)) logWarn("ws-bridge", w, { host: listen.hosts.join(",") });
    // workspace 切替モード対応 (#671): startup 時点で workspace 未選択のことがあるため、
    // ensureDataDir() は呼ばない。各 read/write 関数が必要時に ensureDataDir() を呼ぶ。
    if (killStaleProcessOnPort(WS_PORT)) {
      await delay(500);
    }
    await this._bind(listen.hosts, listen.optional);
    const token = configuredToken();
    if (token && token.length < 32) logWarn("ws-bridge", "HARMONY_AUTH_TOKEN が短すぎます。推測できない長さ (32 文字以上の乱数) にしてください", { length: token.length });

    // Phase 7 (#885): abandoned entry の定期 cleanup を開始
    presenceStartCleanupInterval((wsId, resourceType, resourceId, entries) => {
      this.broadcast({
        wsId,
        event: "presence:update",
        data: { resourceType, resourceId, entries },
      });
    });

    // spec §12.4 / §18.3: EditSession の 1h 周期 cleanupExpired を開始
    // (実装は editSessionService、wsBridge は起動 / 停止のみ trigger)
    this.editSessionService.startCleanupInterval();
  }

  /** spec §12.4: cleanupExpired タイマーを停止する。shutdown / テスト用。 */
  stopEditSessionCleanup(): void {
    this.editSessionService.stopCleanupInterval();
  }

  /** Phase 7 (#885): cleanup タイマーを停止する。shutdown hook 用。 */
  stopPresenceCleanup(): void {
    presenceStopCleanupInterval();
  }

  /**
   * HTTP + WebSocket サーバを停止し全接続を切断する。shutdown hook 用。
   *
   * #1400: async 化して Codex 子プロセス / WebSocket / HTTP server の close を
   * すべて await する。fire-and-forget だった旧実装では codex app-server (孫)
   * の SIGTERM/SIGKILL タイマーが発火する前に親 Node が process.exit() で
   * 死ぬため孫が orphan 化し、Ctrl+C 後も socket が解放されない事象があった。
   */
  async stop(): Promise<void> {
    presenceStopCleanupInterval();
    this.stopEditSessionCleanup();
    this.externalWatcher.closeAll();
    // Close Codex connection if it was opened (#867)
    // 孫プロセス (codex app-server) の終了を必ず待つ (#1400)。
    // shutdown context では graceful 5s/10s を待たず、短縮 timer で確実に kill する
    // (親 safeguard 3 秒 + tsx watch 5 秒 force-kill より早く Codex 孫が確定的に死ぬよう、
    // SIGTERM 500ms → SIGKILL 1500ms の積極的な timeline を渡す)。
    try {
      await this.codex.close({ sigtermDelayMs: 500, sigkillDelayMs: 1500 });
    } catch { /* ignore close errors */ }
    if (this.wss) {
      for (const client of this.wss.clients) {
        client.terminate();
      }
      const wss = this.wss;
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      this.wss = null;
    }
    if (this.httpServers.length > 0) {
      const servers = this.httpServers;
      this.httpServers = [];
      await Promise.all(servers.map((httpServer) => {
        httpServer.closeAllConnections?.();
        return new Promise<void>((resolve) => httpServer.close(() => resolve()));
      }));
    }
  }

  private async _bind(wanted: readonly string[], optional: readonly string[] = [], retries = 3): Promise<void> {
    let hosts = [...wanted];
    // HTTP サーバに WS をアタッチ (同一 port で HTTP + WS を提供 — #302)。
    // 宛先が 1 つ (既定) のときは今までと同じ 1 つの server。複数 (HARMONY_LISTEN_HOST=loopback など) のときは
    // 宛先ごとに server を作り、2 つめ以降の upgrade も同じ wss に入れる (接続の数え方・上限・検査は 1 か所のまま)
    let servers = hosts.map(() => createServer({ keepAliveTimeout: HTTP_KEEP_ALIVE_MS }, (req, res) => this._handleHttp(req, res)));
    const wss = new WebSocketServer({ server: servers[0], maxPayload: maxWsPayloadBytes() });
    // ws は server の error を wss へ転送する。受け手が無いと EADDRINUSE が例外で飛ぶので、ここで受ける
    // (待ち受けの失敗の扱いは listenOne の reject。ここはログだけ)
    wss.on("error", (e: Error) => logWarn("ws-bridge", "server error", { error: e.message }));
    for (const extra of servers.slice(1)) {
      // 1 つめは ws が error を wss へ転送する (上の受け手)。2 つめ以降は ws が付かないので、ここで受ける (ログだけ。待ち受けの失敗は listenOne)
      extra.on("error", (e: Error) => logWarn("ws-bridge", "server error", { error: e.message }));
      extra.on("upgrade", (req: IncomingMessage, socket, head) => {
        wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
      });
    }
    const opened: HttpServer[] = [];
    try {
      for (let i = 0; i < servers.length; i++) {
        try {
          await listenOne(servers[i], WS_PORT, hosts[i]);
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          // `loopback` の ::1 は、IPv6 の無い機器では待てない。そこだけ飛ばして続ける (i > 0 なので wss の server は残る)
          if (i > 0 && optional.includes(hosts[i]) && (code === "EADDRNOTAVAIL" || code === "EAFNOSUPPORT")) {
            logWarn("ws-bridge", "IPv6 の loopback (::1) で待ち受けられないため、127.0.0.1 だけで待ちます", { host: hosts[i], code });
            continue;
          }
          throw e;
        }
        opened.push(servers[i]);
      }
      hosts = hosts.filter((_, i) => opened.includes(servers[i]));
      servers = opened.slice();
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await Promise.all(opened.map((s) => new Promise<void>((resolve) => s.close(() => resolve()))));
      if (err.code === "EADDRINUSE" && retries > 0) {
        logWarn("ws-bridge", "Port busy, retrying", { port: WS_PORT, retries });
        killStaleProcessOnPort(WS_PORT);
        await delay(500);
        return this._bind(wanted, optional, retries - 1);
      }
      logError("ws-bridge", "Failed to bind", { error: err.message, code: err.code, port: WS_PORT, host: hosts.join(",") });
      throw err;
    }
    this.httpServers = servers;
    this.wss = wss;
    this.listenAddresses = hosts.map((h) => formatListenAddress(h, WS_PORT));
    logInfo("ws-bridge", "HTTP + WebSocket listening", { host: hosts.join(","), port: WS_PORT, listen: this.listenAddresses });
    this._attachHandlers();
  }

  /**
   * index.ts 側が特定 path prefix 用の HTTP ハンドラを登録する (#302: MCP HTTP transport)。
   * 登録順にマッチ判定、先にマッチしたものが処理。
   */
  registerHttpHandler(pathPrefix: string, handler: HttpRequestHandler): void {
    this.httpRoutes.push({ pathPrefix, handler });
  }

  /**
   * 通常 route にマッチしなかった HTTP request を処理する fallback。
   * L2 配布 image では frontend/dist の SPA static serving に使う。
   */
  registerHttpFallbackHandler(handler: HttpRequestHandler): void {
    this.httpFallbackHandler = handler;
  }

  private async _handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = req.url ?? "/";

    for (const route of this.httpRoutes) {
      if (url === route.pathPrefix || url.startsWith(route.pathPrefix + "/") || url.startsWith(route.pathPrefix + "?")) {
        const originError = checkRequestOrigin(req);
        if (originError) {
          logWarn("ws-bridge", "HTTP request rejected: origin check failed", { url, reason: originError });
          res.writeHead(403, { "Content-Type": "text/plain" });
          res.end("Forbidden");
          return;
        }
        const authError = checkAuthToken(req);
        if (authError) {
          logWarn("ws-bridge", "HTTP request rejected: auth failed", { url: url.split("?")[0], reason: authError });
          await delay(authFailureDelayMs(req)); // 違うトークンが続く送信元への失敗の応答を、だんだん遅くする (総当たり対策)
          res.writeHead(401, { "Content-Type": "text/plain", "WWW-Authenticate": "Bearer" });
          res.end("Unauthorized");
          return;
        }
        const sizeError = checkContentLength(req);
        if (sizeError) {
          logWarn("ws-bridge", "HTTP request rejected: too large", { url: url.split("?")[0], reason: sizeError });
          res.writeHead(413, { "Content-Type": "text/plain" });
          res.end("Payload Too Large");
          return;
        }
        try {
          await route.handler(req, res);
        } catch (e) {
          logError("ws-bridge", "HTTP handler error", {
            pathPrefix: route.pathPrefix,
            error: e instanceof Error ? e.message : String(e),
            stack: e instanceof Error ? e.stack : undefined,
          });
          if (!res.writableEnded) {
            // S-013: 内部エラーメッセージを外部に露出しない (CWE-209)
            res.writeHead(500, { "Content-Type": "text/plain" });
            res.end("Internal Server Error");
          }
        }
        return;
      }
    }
    // Health check endpoint (#795-A): half-dead 検知情報を含む
    if (url === "/health" || (url === "/" && !this.httpFallbackHandler)) {
      // S-014: 詳細な稼働状況は loopback (127.0.0.1/::1) のみに公開する (CWE-200)
      const remoteAddr = (req.socket?.remoteAddress ?? "").replace(/^::ffff:/, "");
      const isLoopback = remoteAddr === "127.0.0.1" || remoteAddr === "::1" || remoteAddr === "localhost";
      if (!isLoopback) {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ status: "ok" }));
        return;
      }
      const health = this.getHealth();
      const buildId = getServerBuildId();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        status: "ok",
        service: "harmony-mcp",
        port: WS_PORT,
        listen: this.listenAddresses,
        lastWsMessageAt: health.lastWsMessageAt,
        wsConnections: health.wsConnections,
        uptimeMs: health.uptimeMs,
        // 起動にかかった時間 (ms) と、起動時の診断で問題のあった数 (中身はログの lifecycle / startup)
        ...(health.startupMs !== undefined ? { startupMs: health.startupMs, diagnosticsFailed: health.diagnosticsFailed } : {}),
        ...(buildId ? { buildId } : {}),
      }));
      return;
    }
    if (this.httpFallbackHandler) {
      try {
        await this.httpFallbackHandler(req, res);
      } catch (e) {
        logError("ws-bridge", "HTTP fallback handler error", {
          error: e instanceof Error ? e.message : String(e),
          stack: e instanceof Error ? e.stack : undefined,
        });
        if (!res.writableEnded) {
          res.writeHead(500, { "Content-Type": "text/plain" });
          res.end("Internal Server Error");
        }
      }
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("Not Found");
  }

  private _attachHandlers(): void {
    if (!this.wss) return;

    this.wss.on("connection", (ws: WebSocket, req: IncomingMessage) => {
      // S-001: Origin / loopback 検証
      const originError = checkRequestOrigin(req);
      if (originError) {
        logWarn("ws-bridge", "WebSocket connection rejected: origin check failed", { reason: originError });
        ws.close(1008, "Forbidden");
        return;
      }
      // 接続トークン (HARMONY_AUTH_TOKEN を設定したときだけ)
      const authError = checkAuthToken(req, process.env, true);
      if (authError) {
        logWarn("ws-bridge", "WebSocket connection rejected: auth failed", { reason: authError });
        const wait = authFailureDelayMs(req);
        if (wait > 0) setTimeout(() => ws.close(1008, "Unauthorized"), wait); else ws.close(1008, "Unauthorized");
        return;
      }

      // 登録前は一時 ID で管理
      let clientId = `temp-${randomUUID()}`;
      this.clients.set(clientId, ws);
      this.clientOrder.push(clientId);
      // per-session context を作成 (#700 R-2)
      workspaceContextManager.connect(clientId);
      logInfo("ws-bridge", "New connection", { clientId: clientId.substring(0, 12), total: this.clients.size });
      if (this.clients.size === 1) this.emit("connected");

      ws.on("message", (data: Buffer) => {
        this.lastMessageAt = Date.now();
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(data.toString()) as Record<string, unknown>;
        } catch (e) {
          logWarn("ws-bridge", "Failed to parse message", {
            error: e instanceof Error ? e.message : String(e),
          });
          return;
        }

        // ── register: ブラウザが接続直後に送る登録メッセージ ──
        if (msg.type === "register") {
          const newId = msg.clientId as string;

          // 同じ clientId が既に存在する場合（再接続）は古い接続を閉じる
          const existingWs = this.clients.get(newId);
          if (existingWs && existingWs !== ws) {
            try { existingWs.close(); } catch { /* ignore */ }
            this.clients.delete(newId);
            const eIdx = this.clientOrder.indexOf(newId);
            if (eIdx >= 0) this.clientOrder.splice(eIdx, 1);
            // 再接続: 古い context は削除せず reconnect 扱い (activePath 維持)
          }

          // 一時 ID → 実 ID に置き換え: context も付け替え (#700 R-2)
          const prevCtxActivePath = workspaceContextManager.getActivePath(clientId);
          workspaceContextManager.disconnect(clientId);
          this.clients.delete(clientId);
          const tIdx = this.clientOrder.indexOf(clientId);
          if (tIdx >= 0) this.clientOrder[tIdx] = newId;
          clientId = newId;
          this.clients.set(clientId, ws);
          // 実 ID で context を登録 (既存なら reconnect で activePath 維持)
          workspaceContextManager.connect(clientId, prevCtxActivePath);
          logInfo("ws-bridge", "Client registered", { clientId: clientId.substring(0, 8), total: this.clients.size });
          // 画面が自分の版とこのサーバの版を比べられるように返す (#1572)。以後のどの応答より先に届く
          try {
            const buildId = getServerBuildId();
            ws.send(JSON.stringify(buildId ? { type: "registered", buildId } : { type: "registered" }));
          } catch { /* 送れない接続は close で片づく */ }
          return;
        }

        // ── request: ブラウザからのファイル操作リクエスト ──
        if (msg.type === "request") {
          const req = msg as unknown as BrowserRequest;
          this._handleBrowserRequest(ws, clientId, req).catch((e) => {
            logWarn("ws-bridge", "Browser request error", {
              error: e instanceof Error ? e.message : String(e),
            });
            try {
              ws.send(JSON.stringify({ type: "response", id: req.id, error: String(e) }));
            } catch { /* ignore */ }
          });
          return;
        }

        // ── それ以外: MCP コマンドへの応答 ──
        const response = msg as unknown as Response;
        const handler = this.pending.get(response.id);
        if (handler) {
          clearTimeout(handler.timer);
          this.pending.delete(response.id);
          if (response.error) {
            handler.reject(new Error(response.error));
          } else {
            handler.resolve(response.result);
          }
        }
      });

      ws.on("close", () => {
        this.rateLimiter.forget(clientId);
        if (this.clients.get(clientId) === ws) {
          this.clients.delete(clientId);
          const idx = this.clientOrder.indexOf(clientId);
          if (idx >= 0) this.clientOrder.splice(idx, 1);
          // #980-A: presence 切断時 cleanup — clientId に紐づく全エントリを削除して
          // presence:update を broadcast する。これがないと cleanupAbandoned (idleThresholdSec
          // 経過 + 定期実行) まで SessionBadge が残り続ける。
          const removedPresence = presenceUnregisterAllForSession(clientId);
          for (const { wsId: rWsId, resourceType: rType, resourceId: rId } of removedPresence) {
            const entries = presenceList(rWsId, rType, rId);
            this.broadcast({
              wsId: rWsId,
              event: "presence:update",
              data: { resourceType: rType, resourceId: rId, entries },
            });
          }
          // per-session context を削除 (#700 R-2)
          workspaceContextManager.disconnect(clientId);
          this.pruneExternalWatcher();
          logInfo("ws-bridge", "Client disconnected", { clientId: clientId.substring(0, 8), remaining: this.clients.size });
          if (this.clients.size === 0) {
            this.emit("disconnected");
            this._clearPending(new Error("デザイナーが切断されました"));
          }
        }
      });

      ws.on("error", (err: NodeJS.ErrnoException) => {
        if (err.code === "EPIPE") return;
        logWarn("ws-bridge", "WebSocket error", { error: err.message, code: err.code });
      });
    });

    this.wss.on("error", (err: NodeJS.ErrnoException) => {
      logError("ws-bridge", "Server runtime error", { error: err.message, code: err.code });
    });
  }

  /** どの画面も開いていないワークスペースの、外部更新の監視を止める */
  private pruneExternalWatcher(): void {
    this.externalWatcher.prune((root) => workspaceContextManager.getClientIdsByPath(root).length > 0);
  }

  /** 特定クライアントへイベントを送信 */
  sendToClient(clientId: string, event: string, data: unknown): void {
    const ws = this.clients.get(clientId);
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify({ type: "broadcast", event, data }), (err) => {
        if (!err || isEpipe(err)) return;
        const sendErr = err as NodeJS.ErrnoException;
        logWarn("ws-bridge", "sendToClient failed", {
          clientId,
          event,
          error: sendErr.message,
          code: sendErr.code,
        });
      });
    } catch (e) {
      if (isEpipe(e)) return;
      logWarn("ws-bridge", "sendToClient failed", {
        clientId,
        event,
        error: e instanceof Error ? e.message : String(e),
        code: e instanceof Error ? (e as NodeJS.ErrnoException).code : undefined,
      });
    }
  }

  /**
   * ブロードキャスト (#700 R-2 D-4 — 旧シグネチャ完全削除)
   *
   * 新シグネチャ: `broadcast({ wsId, event, data, excludeClientId? })`
   * - wsId が指定された場合: 該当 wsId の active workspace を持つ session のみに配信
   * - wsId が null の場合: 全 session に配信 (MCP tool からの一斉通知)
   *
   * LEGACY の文字列直渡し `broadcast(event, data)` は #700 R-2 で完全削除。
   */
  broadcast(opts: { wsId: string | null; event: string; data: unknown; excludeClientId?: string }): void {
    const { event, data, excludeClientId, wsId } = opts;
    const msg = JSON.stringify({ type: "broadcast", event, data });

    // wsId が指定された場合: 同 path の active session のみに配信 (#703 R-5 A-3)
    let targetClientIds: Iterable<string>;
    if (wsId === null) {
      // null = 全 session に配信 (extensions.changed 等ワークスペース横断の通知)
      targetClientIds = this.clients.keys();
    } else {
      // wsId(path) 指定 = 同 path を active として持つ session のみ
      targetClientIds = workspaceContextManager.getClientIdsByPath(wsId);
    }

    for (const id of targetClientIds) {
      if (id === excludeClientId) continue;
      const ws = this.clients.get(id);
      if (!ws || ws.readyState !== WebSocket.OPEN) continue;
      try {
        ws.send(msg, (err) => {
          if (!err || isEpipe(err)) return;
          const sendErr = err as NodeJS.ErrnoException;
          logWarn("ws-bridge", "broadcast failed", {
            clientId: id,
            event,
            error: sendErr.message,
            code: sendErr.code,
          });
        });
      } catch (e) {
        if (isEpipe(e)) continue;
        logWarn("ws-bridge", "broadcast failed", {
          clientId: id,
          event,
          error: e instanceof Error ? e.message : String(e),
          code: e instanceof Error ? (e as NodeJS.ErrnoException).code : undefined,
        });
      }
    }
  }

  /**
   * ブラウザからのファイル操作リクエストを処理。
   *
   * #1144 Phase-2: 64 RPC method の機能領域別 case body は `wsHandlers/*.ts` に分離済。
   * 本メソッドは Map<method, handler> lookup と共通エラーハンドリングのみを担う。
   */
  private async _handleBrowserRequest(
    ws: WebSocket,
    clientId: string,
    req: BrowserRequest,
  ): Promise<void> {
    const { id, method, params } = req;

    // 短時間に大量の要求を出す接続は、backend (単一スレッド) を占有しないよう断る
    if (!this.rateLimiter.allow(clientId)) {
      logWarn("ws-bridge", "Browser request rejected: rate limit", { method, clientId: clientId.substring(0, 8) });
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "response", id, error: "要求が多すぎます。少し待ってから、もう一度操作してください" }));
      }
      return;
    }

    let responded: { result: unknown } | null = null;
    const respond = (result: unknown): void => {
      responded = { result };
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "response", id, result }));
      }
    };
    const respondError = (error: string): void => {
      logWarn("ws-bridge", "Browser request returned error", {
        method,
        clientId: clientId.substring(0, 8),
        error,
      });
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: "response", id, error }));
      }
    };

    // per-session root の lazy getter (#700 R-2)
    // workspace 操作系メソッド (workspace.open 等) は root 不要なので早期解決しない。
    // storage 関数を呼ぶ箇所でのみ root() を呼ぶ。WorkspaceUnsetError は最外層 catch でハンドル。
    const root = (): string => resolveRoot(clientId);
    // per-session broadcast wsId getter (#703 R-5 A-1)
    // 各 broadcast は actor の active path を wsId として渡す (同 workspace の session のみ受信)。
    // workspace 操作中に active が変わる可能性を避けるため lazy 評価する。
    const wsId = (): string | null => workspaceContextManager.getActivePath(clientId);

    const activePath = workspaceContextManager.getActivePath(clientId);
    if (activePath) {
      void this.externalWatcher.ensure(activePath);
      this.pruneExternalWatcher();
      schedulePrewarm(activePath); // 設計書・検査・検索の最初の計算を、あいたところで済ませておく
    }
    // 1 つの接続の要求は、届いた順に処理を始める (役割の検査などの待ちで、あとの要求が先に始まらないように)。始まったあとは、並行に動く
    const prevStart = this.startChain.get(clientId) ?? Promise.resolve();
    let released = false;
    let releaseStart: () => void = () => undefined;
    const myStart = new Promise<void>((r) => { releaseStart = () => { released = true; r(); }; });
    const chained = prevStart.then(() => myStart);
    this.startChain.set(clientId, chained);
    void chained.then(() => { if (this.startChain.get(clientId) === chained) this.startChain.delete(clientId); });
    try {
      await prevStart;
      // 前回、複数ファイルの操作の途中で止まっていれば、最初の要求のときに元へ戻す
      if (activePath) await ensureRecovered(activePath);
      const handler = rpcHandlerMap.get(method);
      if (handler) {
        const actor = cleanActor(req.actor);
        // 役割の設定があるとき、編集の操作は「編集」以上の役割が要る (画面からの要求。AI の権限は別の設定)
        if (activePath && isEditRpc(method)) await requireRole(activePath, actor, "editor", "設計を変えること");
        const sessionTarget = activePath && method === "editSession.save" ? this.editSessionService.describeSession(clientId, String((params as { editSessionId?: unknown } | undefined)?.editSessionId ?? "")) : undefined;
        const ctx: RpcContext = {
          params,
          clientId,
          root,
          wsId,
          actor: () => actor,
          respond,
          respondError,
          bridge: this,
        };
        // 中身を直す保存が、直していない所の欄の並びもそろえたら、その画面に知らせる (#1847)
        const running = collectLayoutOnlyChanges(() => handler(ctx));
        releaseStart(); // 処理が始まった (同期の部分は済んだ)。次の要求も、始めてよい
        const { changes: layoutChanges } = await running;
        if (layoutChanges.length && activePath) {
          this.sendToClient(clientId, "layoutOnlyChanges", { notice: layoutOnlyNotice(layoutChanges, activePath), files: layoutChanges.map((c) => ({ file: nodePath.relative(activePath, c.file).split(nodePath.sep).join("/"), places: c.places })) });
        }
        // 成功した変更の操作を、監査ログに残す (残せなくても、操作は止めない)
        if (activePath && responded) {
          const d = describeRpc(method, params, (responded as { result: unknown }).result, sessionTarget);
          if (d) { void recordAudit(activePath, { actor: actor || "(名前なし)", ...d, via: "ui" }); scheduleIssueCheck(activePath); }
        }
        return;
      }
      // 動的に登録されたハンドラ (#750 follow-up: client.log.flush 等)
      const dynHandler = this._browserHandlers.get(method);
      if (dynHandler) {
        const pending = Promise.resolve(dynHandler(params, { clientId }));
        releaseStart();
        respond(await pending);
        return;
      }
      respondError(`未知のリクエストメソッド: ${method}`);
    } catch (e) {
      respondError(e instanceof Error ? e.message : String(e));
    } finally {
      if (!released) releaseStart();
    }
  }

  /** 接続ごとの、要求の処理の開始の順序 (_handleBrowserRequest) */
  private startChain = new Map<string, Promise<void>>();

  /** 動的にブラウザリクエストハンドラを登録する (#750 follow-up: client.log.flush 等)。 */
  private _browserHandlers = new Map<
    string,
    (params: unknown, ctx: { clientId: string }) => Promise<unknown> | unknown
  >();
  registerBrowserHandler(
    method: string,
    handler: (params: unknown, ctx: { clientId: string }) => Promise<unknown> | unknown,
  ): void {
    this._browserHandlers.set(method, handler);
  }

  /**
   * sendCommand のラッパー。ブラウザ未接続・エラー時は null を返す (browser-first fallback 用)。
   */
  async tryCommand(method: string, params?: unknown): Promise<unknown | null> {
    try {
      return await this.sendCommand(method, params);
    } catch (e) {
      if (process.env.NODE_ENV !== "production") {
        logWarn("ws-bridge", "tryCommand failed, falling back to file", {
          method,
          error: e instanceof Error ? e.message : String(e),
        });
      }
      return null;
    }
  }

  /** コマンドを受けられるブラウザが接続しているか (ブラウザが無いとき、ファイルへ直接書く tool の分岐に使う) */
  hasActiveBrowser(): boolean {
    return this.activeClient !== null;
  }

  /** MCP コマンドをアクティブクライアントへ送信。browserReason = ブラウザが無いときのエラーに添える、ブラウザを要する理由 */
  async sendCommand(method: string, params?: unknown, browserReason?: string): Promise<unknown> {
    const ws = this.activeClient;
    if (!ws) {
      // 案内の URL は、いま動いている Harmony の画面 (配布 image / sidecar は backend のポート、開発は Vite) (#1591)
      throw new Error(browserRequiredMessage(browserReason));
    }

    const id = randomUUID();
    const command: Command = { id, method, params };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new Error(`タイムアウト: ${method} が ${TIMEOUT_MS}ms 以内に応答しませんでした`),
        );
      }, TIMEOUT_MS);

      this.pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify(command));
    });
  }

  private _clearPending(err: Error): void {
    for (const [id, handler] of this.pending.entries()) {
      clearTimeout(handler.timer);
      handler.reject(err);
      this.pending.delete(id);
    }
  }
}

export const wsBridge = new WsBridge();
