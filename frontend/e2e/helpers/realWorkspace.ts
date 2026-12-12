/**
 * realWorkspace ヘルパー — e2e テストを実 backend (port 5179) 経由で動かすためのユーティリティ。
 *
 * #923 シリーズで localStorage fallback が削除されたため、ストアは backend が無いと throw する。
 * そのため e2e テストは「`addInitScript` で localStorage に seed」方式から「ファイルシステム + WS open」
 * 方式に移行する必要がある (#926)。
 *
 * #964 α: helper を v3 typed only に改修。LegacyProjectInput / legacyToHarmony 削除済み。
 * 各フィールドは v3 schema 由来の TypeScript 型 (Harmony / Table / ProcessFlow 等) を受け取る。
 *
 * 主な API:
 *   - copyExampleWorkspace(exampleName, key): examples/<name>/ をコピー
 *   - setupTestWorkspace({ key, project, tables, processFlows, ... }): 任意 seed データから
 *     最小ワークスペースを作って backend に open し、wsId を返す
 *   - cleanupRealWorkspaces(keys): .tmp/e2e-workspaces/w<workerIndex>-<key>/ を削除
 *   - isMcpRunning(): port 5179 LISTEN チェック (test.skip 用)
 *   - sendBrowserRequest(method, params): wsBridge への RPC (workspace.open 等の操作)
 */
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as net from "net";
import WebSocketImpl from "ws";
import type {
  Conventions,
  ProcessFlow,
  Harmony,
  Screen,
  ScreenFlowPositions,
  Sequence,
  Table,
  View,
  ViewDefinition,
} from "../../src/types/v3/index.ts";

export interface RealWorkspaceFixture {
  key: string;
  sourcePath: string;
  workspacePath: string;
}

export interface OpenedWorkspace {
  key: string;
  workspacePath: string;
  wsId: string;
  name: string;
  /** `/w/<wsId><subPath>` を返す。subPath は "/" 始まりでも省略でも OK */
  path(subPath: string): string;
  /**
   * page.goto + ブラウザ側で `mcpBridge.request("workspace.open", { id })` を呼んで
   * per-session active を本ワークスペースに固定する。
   *
   * `setupTestWorkspace` では helper の short-lived WS 経由でしか workspace.open
   * していないため、ブラウザ側 WS は backend の起動時 default workspace で接続される。
   * `page.goto` 後に `__mcpBridge` 経由で workspace.open することで、loadProject 等が
   * 本 workspace を読み込むようにする。
   */
  gotoActive(page: PageLike, subPath: string): Promise<void>;
  /**
   * backend in-memory state (editSession + activePath) をリセットする。
   * spec 内の test.afterEach から呼び出すことでテスト間 isolation を強化できる。
   *
   * setupTestWorkspace の resetEachTest: true を有効にするために、
   * spec の describe ブロック内で以下のように呼び出す:
   *
   * ```ts
   * test.afterEach(async () => { await ws.resetRuntimeState(); });
   * ```
   *
   * Note: Playwright の制約上、test.afterEach は async 関数 (beforeAll 等) 内から
   * 登録できないため、自動登録の代わりに このメソッドを expose している。
   */
  resetRuntimeState(page?: PageLike): Promise<void>;
}

/** Playwright `Page` から必要な機能のみ抜き出した interface (依存軽減) */
export interface PageLike {
  goto(url: string): Promise<unknown>;
  waitForFunction(fn: string | ((arg: string) => boolean | Promise<boolean>), arg?: string, options?: { timeout?: number }): Promise<unknown>;
  evaluate<R, A>(pageFunction: (arg: A) => R | Promise<R>, arg: A): Promise<R>;
  /** Playwright Page の waitForURL (SPA 遷移後の URL 確認に使用) */
  waitForURL?(predicate: (url: URL) => boolean, options?: { timeout?: number }): Promise<void>;
  /** Playwright Page の addInitScript (localStorage seed に使用) */
  addInitScript?: (script: unknown, arg?: unknown) => Promise<void>;
  /** Playwright Page の locator (DOM marker 待ちに使用) */
  locator?: (selector: string) => {
    waitFor(opts: { state: string; timeout: number }): Promise<void>;
    isVisible(opts?: { timeout?: number }): Promise<boolean>;
  };
}

/**
 * setupTestWorkspace の引数。各フィールドは省略可。
 * 渡したフィールドは harmony.json + 個別ファイルとして書き出される。
 *
 * #964 α: 全フィールドを v3 schema 由来 TypeScript 型 (Harmony / Table / ProcessFlow 等) に統一。
 * 旧 LegacyProjectInput は削除済み。v1 形式のデータは β/γ で builder 経由で v3 に変換する。
 */
export interface SetupTestWorkspaceOptions {
  /**
   * 一意キー (`.tmp/e2e-workspaces/w<workerIndex>-<key>/` に展開される)。
   * #1356: Playwright `TEST_WORKER_INDEX` env を path に embed することで workers > 1 でも storage 衝突しない。
   */
  key: string;
  /**
   * 予約フラグ (現在未使用)。
   * 将来的に Playwright fixture 経由の afterEach 自動 hook に使う予定。
   * 現在は `ws.resetRuntimeState()` を test.afterEach から手動で呼ぶことで同等効果が得られる。
   */
  resetEachTest?: boolean;
  /** v3 Harmony — harmony.json として書き出される */
  project?: Harmony;
  /** v3 Table[] — 各 entry は harmony/tables/<meta.id>.json に書き出し */
  tables?: Table[];
  /** v3 ProcessFlow[] — harmony/process-flows/<meta.id>.json */
  processFlows?: ProcessFlow[];
  /** v3 Sequence[] — harmony/sequences/<meta.id>.json */
  sequences?: Sequence[];
  /** v3 View[] — harmony/views/<meta.id>.json */
  views?: View[];
  /** v3 ViewDefinition[] — harmony/view-definitions/<meta.id>.json */
  viewDefinitions?: ViewDefinition[];
  /** v3 Conventions — harmony/conventions/catalog.json */
  conventions?: Conventions;
  /** v3 Screen[] — harmony/screens/<meta.id>.json */
  screenEntities?: Screen[];
  /** Screen design (puck data 等) — `harmony/screens/<id>.design.json` */
  screenDesigns?: ScreenDesignInput[];
  /** ER レイアウト (`harmony/er-layout.json`) */
  erLayout?: unknown;
  /** v3 ScreenFlowPositions — screen-flow-positions.json (画面フロー用座標) */
  screenFlowPositions?: ScreenFlowPositions;
  /** 既存 examples/<name> をベースにコピーしてから追加 seed する場合 */
  fromExample?: string;
}

export interface ScreenDesignInput {
  id: string;
  data: unknown;
}

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(THIS_DIR, "../../..");
const TMP_ROOT = path.join(REPO_ROOT, ".tmp", "e2e-workspaces");
// worktree 隔離実行では HARMONY_E2E_BACKEND_PORT で backend port を override する。
const _rawPort = Number(process.env.HARMONY_E2E_BACKEND_PORT ?? 5179);
const BACKEND_PORT =
  Number.isInteger(_rawPort) && _rawPort >= 1 && _rawPort <= 65535 ? _rawPort : 5179;

/**
 * Playwright worker index — workers > 1 で同 key を別 directory に隔離するための prefix。
 * Playwright は worker process ごとに `TEST_WORKER_INDEX` env を設定する。これは 0 始まり
 * の **unique sequential index** で、retry 等で worker が再起動するたびに incremental に
 * 増えるため、`workers` 数の上限を超える値も取り得る (実値範囲はおおよそ `0..2*workers-1`、
 * 公式 docs: https://playwright.dev/docs/test-parallel#worker-index-and-parallel-index)。
 * 完全な 0..workers-1 範囲が欲しい場合は別 env の `TEST_PARALLEL_INDEX` を使うが、本 helper では
 * directory 衝突回避のみが目的のため unique index で十分。
 *
 * Vitest 等 Playwright 外からこのモジュールが import された場合、env は未設定だが prefix の
 * 仕組み自体は適用される (常に `w${index}-` 形式の prefix が付く、env 未設定時は `w0-` 固定)。
 * 単一 process 環境では `w0-` 固定 prefix で全 path が解決され、衝突は起こらない。
 *
 * **注**: env は `tempWorkspacePath` 呼び出し時に都度 read する (module load 時に
 * const へキャプチャしない)。これにより test 中で `delete process.env.TEST_WORKER_INDEX`
 * 等の動的変更も挙動に反映され、testability が向上する (#1355 Codex Must-fix 対応)。
 *
 * #1356: 旧来 `.tmp/e2e-workspaces/<key>/` 直下に書き出していたため Playwright workers > 1
 * で同一 key を複数 worker が同時に書き込むと storage 競合が発生していた。本 prefix で
 * 完全隔離した結果、`buildMinimalProject` の Harmony.meta.id は固定値のまま (storage が
 * worker 別 directory に分かれているため EntityId 重複は別 namespace 上の同名扱いとなり問題なし)。
 *
 * #1359: 本 export を `workspaceFixture.ts` 経由で `workspace-folder-picker.spec.ts` 等の
 * 本 helper 非経由 spec にも提供し、同種の prefix を任意 e2e fixture path に適用できるよう
 * にした (workers > 1 で並列実行可能な範囲を拡大)。
 */
export function currentWorkerIndex(): string {
  return process.env.TEST_WORKER_INDEX ?? "0";
}

export function repoPath(...segments: string[]): string {
  return path.join(REPO_ROOT, ...segments);
}

export function tempWorkspacePath(key: string): string {
  return path.join(TMP_ROOT, `w${currentWorkerIndex()}-${key}`);
}

/** examples/<exampleName>/ を .tmp/e2e-workspaces/w<workerIndex>-<key>/ にコピー */
export async function copyExampleWorkspace(
  exampleName: string,
  key: string,
): Promise<RealWorkspaceFixture> {
  const sourcePath = repoPath("examples", exampleName);
  const workspacePath = tempWorkspacePath(key);
  // backend が、まだ中に書いていることがある (保存前の版・編集の履歴)。消している途中で増えると ENOTEMPTY になるので、少し待ってやり直す (#1611。全体の実行で時々落ちた)
  await fs.rm(workspacePath, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  await fs.mkdir(path.dirname(workspacePath), { recursive: true });
  await fs.cp(sourcePath, workspacePath, { recursive: true });
  return { key, sourcePath, workspacePath };
}

export async function cleanupRealWorkspaces(keys: string[]): Promise<void> {
  await Promise.all(
    // 保存の直後は backend が (下書きの後始末などで) まだ書いていることがあり、ENOTEMPTY になる。少し待って再試行する
    keys.map((key) => fs.rm(tempWorkspacePath(key), { recursive: true, force: true, maxRetries: 8, retryDelay: 250 })),
  );
}

/** backend サーバが起動しているか */
export async function isMcpRunning(): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(500);
    socket.connect(BACKEND_PORT, "127.0.0.1", () => { socket.destroy(); resolve(true); });
    socket.on("error", () => resolve(false));
    socket.on("timeout", () => resolve(false));
  });
}

/**
 * backend WS に register → request → response を送る RPC ヘルパー。
 * `workspace.open` 等を呼び出し結果を取得するのに使う。10 秒タイムアウト。
 */
export function sendBrowserRequest(method: string, params: unknown = {}): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocketImpl(`ws://localhost:${BACKEND_PORT}`);
    const clientId = `e2e-real-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const reqId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const timeout = setTimeout(() => {
      ws.close();
      reject(new Error(`Timeout waiting for response to ${method}`));
    }, 10000);
    ws.on("open", () => {
      ws.send(JSON.stringify({ type: "register", clientId }));
      ws.send(JSON.stringify({ type: "request", id: reqId, method, params }));
    });
    ws.on("message", (data) => {
      try {
        const msg = JSON.parse(data.toString()) as { type?: string; id?: string; error?: string; result?: unknown };
        if (msg.type === "response" && msg.id === reqId) {
          clearTimeout(timeout);
          ws.close();
          if (msg.error) reject(new Error(msg.error));
          else resolve(msg.result);
        }
      } catch { /* ignore other messages */ }
    });
    ws.on("error", (err) => reject(new Error(`WebSocket error: ${err.message}`)));
  });
}

/**
 * 複数 RPC を同一 WS connection (= 同一 clientId / 同一 per-session activePath) で実行する。
 * `workspace.open` で activePath を設定後、続けて `editSession.list / discard` 等を発火するのに使う。
 */
export async function withBrowserSession<T>(
  fn: (call: (method: string, params?: unknown) => Promise<unknown>) => Promise<T>,
): Promise<T> {
  return new Promise<T>((resolveOuter, rejectOuter) => {
    const ws = new WebSocketImpl(`ws://localhost:${BACKEND_PORT}`);
    const clientId = `e2e-session-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
    let registered = false;
    const queue: Array<() => void> = [];
    const flushQueue = () => {
      while (queue.length > 0) queue.shift()?.();
    };
    ws.on("open", () => {
      ws.send(JSON.stringify({ type: "register", clientId }));
      registered = true;
      flushQueue();
    });
    ws.on("message", (data) => {
      try {
        const msg = JSON.parse(data.toString()) as { type?: string; id?: string; error?: string; result?: unknown };
        if (msg.type === "response" && typeof msg.id === "string") {
          const handler = pending.get(msg.id);
          if (handler) {
            clearTimeout(handler.timer);
            pending.delete(msg.id);
            if (msg.error) handler.reject(new Error(msg.error));
            else handler.resolve(msg.result);
          }
        }
      } catch { /* ignore */ }
    });
    ws.on("error", (err) => rejectOuter(new Error(`WebSocket error: ${err.message}`)));

    const call = (method: string, params: unknown = {}): Promise<unknown> => new Promise((resolveCall, rejectCall) => {
      const reqId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const timer = setTimeout(() => {
        pending.delete(reqId);
        rejectCall(new Error(`Timeout waiting for response to ${method}`));
      }, 10000);
      pending.set(reqId, { resolve: resolveCall, reject: rejectCall, timer });
      const send = () => ws.send(JSON.stringify({ type: "request", id: reqId, method, params }));
      if (registered) send();
      else queue.push(send);
    });

    fn(call).then(
      (value) => { try { ws.close(); } catch { /* ignore */ } resolveOuter(value); },
      (err) => { try { ws.close(); } catch { /* ignore */ } rejectOuter(err); },
    );
  });
}

/**
 * backend in-memory の workspace runtime state をリセットするヘルパー。
 *
 * spec 横断 leak の根因:
 *   1. editSessionStore が backend プロセス生存期間中に sessions を保持 → ResumeOrDiscardDialog 再表示
 *   2. per-session activePath が前 spec の wsId を引き継ぐ
 *
 * 本関数は以下を順に実行してクリーンな状態に戻す:
 *   1. editSession.list で全 session を取得して discard
 *   2. 使い捨ての接続を閉じる。接続を閉じれば、その接続の active は消える (workspacePath が指定された場合は、最初に workspace.open で自分のワークスペースを開いてから 1 を行う)
 *
 * setupTestWorkspace から test.afterEach で自動呼び出しされる (resetEachTest: true の場合)。
 * page が渡された場合は harmony-prefixed localStorage も clear する。
 */
export async function resetWorkspaceRuntimeState(
  page?: PageLike,
  workspacePath?: string,
): Promise<void> {
  await withBrowserSession(async (call) => {
    // 0. workspacePath が渡されたら、まず自分のワークスペースを開く。
    //    新しい接続の既定は「最後にどこかの worker が開いたワークスペース」なので、開かずに list / discard すると
    //    workers > 1 のとき別 worker の編集セッション (dirty-mark-resume の下書きなど) まで破棄してしまう (#1575)。
    if (workspacePath) {
      await call("workspace.open", { path: workspacePath });
    }
    // 1. editSession 全 discard
    try {
      const result = await call("editSession.list", {}) as
        | { sessions?: Array<{ id: string; state?: string }> }
        | null;
      for (const s of result?.sessions ?? []) {
        // 破棄済み (試験の中で「編集を破棄」したもの) は飛ばす。もう一度破棄すると backend が
        // 「Active 状態ではありません (current: Discarded)」をログに残し、本物の誤りと見分けにくくなる (#1701)
        if (s.state && s.state !== "Active") continue;
        await call("editSession.discard", { editSessionId: s.id }).catch(() => undefined);
      }
    } catch { /* best-effort */ }
    // (旧 2. workspace.clearActive は backend に無い要求で、毎回「未知のリクエストメソッド」をログに残していたので消した (#1701)。
    //  この接続は使い捨てで、閉じればその接続の activePath も消える。workspace.close には置き換えない:
    //  最後に開いたワークスペースの記録まで外れて、ほかの試験の既定が変わることがあるため)
  });
  // 3. ブラウザ side の harmony-prefixed localStorage を全 clear
  if (page) {
    try {
      await page.evaluate(
        (_unused: null) => {
          for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k && k.startsWith("harmony-")) localStorage.removeItem(k);
          }
        },
        null,
      );
    } catch { /* best-effort */ }
  }
}

/**
 * harmony-open-tabs / harmony-active-tab を workspaceId ベースの wsPath 形式で seed する helper。
 *
 * addInitScript 呼出の代替。wsId が変わっても URL を正しく構築できる。
 *
 * @param page         Playwright の Page
 * @param wsId         setupTestWorkspace が返した wsId (将来の wsPath 構築用に受け取る)
 * @param tabs         seed するタブの配列 (type / resourceId / label 等)
 * @param activeTabId  harmony-active-tab に設定するタブ id
 */
export async function seedTabsForWorkspace(
  page: PageLike,
  wsId: string,
  tabs: Array<{ id: string; type: string; resourceId: string; label: string; isDirty?: boolean; isPinned?: boolean }>,
  activeTabId?: string,
): Promise<void> {
  // wsId は将来の wsPath 構築に備えて受け取る
  void wsId;
  // localStorage.setItem は addInitScript 内でないと初期化前に走らないため、
  // addInitScript 経由で実行する
  if (page.addInitScript) {
    await page.addInitScript(
      ({ tabs: t, activeTabId: active }: { tabs: typeof tabs; activeTabId: string | undefined }) => {
        localStorage.setItem("harmony-open-tabs", JSON.stringify(t));
        if (active) localStorage.setItem("harmony-active-tab", active);
        // 前回テストの harmony-prefixed キー残留をまとめてクリア (tabs/active 以外)
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const k = localStorage.key(i);
          if (k && k.startsWith("harmony-") && k !== "harmony-open-tabs" && k !== "harmony-active-tab") {
            localStorage.removeItem(k);
          }
        }
      },
      { tabs, activeTabId },
    );
  }
  // addInitScript 非対応 or フォールバック不要 (初期化前でないと意味が無いため evaluate は使わない)
}

// ── 内部: UUID ヘルパー ─────────────────────────────────────────────────────

function nowIso(): string {
  return new Date().toISOString();
}

function uuid(): string {
  // crypto.randomUUID は Node 18+ で利用可能
  return (globalThis.crypto as { randomUUID?: () => string }).randomUUID?.()
    ?? `${Math.random().toString(36).slice(2)}-${Date.now()}`;
}

const ENTITY_ID_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/**
 * 任意 id を kebab-case EntityId 形式に正規化する (RFC #1284 / Round 6 Phase A)。
 *
 * I-7 Phase A (#1299) で top-level entity の id 体系が UUID から kebab-case EntityId に
 * 変更された (`schemas/v3/common.v3.schema.json:14` の EntityId pattern + UUID-like 排除)。
 * 旧 normalizeId は UUID v4 を生成していたが、strict validator で reject されるため
 * 「kebab-case ならそのまま、UUID 等それ以外は kebab-case 化」する実装に書き換えた。
 *
 * 既存テストコードが UUID v4 hardcode (`SCREEN_ID = "aaaaaaaa-..."`) を normalizeId 経由で
 * URL / fixture に渡しても、本関数が自動的に kebab-case (例: `aaaaaaaa-0001-4000-...`) 形式へ
 * 変換 (lowercase 維持 + `-` 整理) するため、caller 側の変更は不要 (interface 維持)。
 *
 * 同じ入力からは常に同じ kebab-case が出る決定論的変換。
 */
export function normalizeId(input: string): string {
  if (ENTITY_ID_RE.test(input) && !UUID_V4_RE.test(input)) return input;
  // UUID v4 等の任意 string を kebab-case に変換 (projectBuilder.normalizeToKebabId と同等)。
  // lowercase、非英数を `-`、連続 / 末尾の `-` を整理。
  const slug = input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (ENTITY_ID_RE.test(slug) && !UUID_V4_RE.test(slug)) return slug;
  // 数字始まりや EntityId pattern 不一致は prefix を付ける。
  return `id-${slug || "auto"}`;
}

/**
 * 任意 string から決定論的な UUID v4 を生成する (RFC #1284: EntityMeta.uuid 用)。
 *
 * Round 6 Phase A までは normalizeId が UUID 生成も兼ねていたが、I-7 で id 体系が
 * kebab-case に変わったため normalizeId は kebab-case 変換に責務移譲。
 * `uuid` field (UUID v4 必須、kebab-case ではない) を fixture 内で決定論的に発番する
 * 用途では本関数を使う (例: projectBuilder.buildProject `meta.uuid` 派生)。
 *
 * 同じ入力 → 同じ UUID (cross-ref / re-run 比較の安定性確保)。
 */
export function deterministicUuid(input: string): string {
  if (UUID_V4_RE.test(input)) return input;
  // FNV-1a 32bit を 4 回チェインして 128 bit を作る (Round 6 までの旧 normalizeId と同ロジック)。
  let h0 = 0x811c9dc5, h1 = 0xdeadbeef, h2 = 0xcafebabe, h3 = 0x12345678;
  for (let i = 0; i < input.length; i++) {
    const c = input.charCodeAt(i);
    h0 = ((h0 ^ c) >>> 0); h0 = Math.imul(h0, 0x01000193) >>> 0;
    h1 = ((h1 ^ c) >>> 0); h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = ((h2 ^ c) >>> 0); h2 = Math.imul(h2, 0x01000193) >>> 0;
    h3 = ((h3 ^ c) >>> 0); h3 = Math.imul(h3, 0x01000193) >>> 0;
  }
  const hex = (n: number, len: number) => n.toString(16).padStart(8, "0").slice(-len);
  // UUID v4: xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx (y in 8/9/a/b)
  const part1 = hex(h0, 8);
  const part2 = hex(h1 >>> 16, 4);
  const part3 = "4" + hex(h1, 3);
  const yRaw = (h2 >>> 24) & 0x3;
  const y = (8 + yRaw).toString(16);
  const part4 = y + hex(h2, 3);
  const part5 = hex(h2 >>> 8, 4) + hex(h3, 8);
  return `${part1}-${part2}-${part3}-${part4}-${part5}`;
}

/**
 * project が省略されたとき用の最小 v3 Harmony を生成する。
 * #964 α: legacyToHarmony を削除し、v3 typed input をそのまま書き出す方針に変更。
 * branded type (Uuid / Timestamp 等) は実行時は plain string なので `as unknown as T` でキャスト。
 */
function buildMinimalProject(): Harmony {
  const ts = nowIso() as unknown as Harmony["meta"]["createdAt"];
  // RFC #1284 / I-7-1: id は kebab-case EntityId、uuid は UUID v4 (required)。
  // setupTestWorkspace が project 省略時に呼ぶ最小 fixture なので、
  // 決定論的ではなく毎回ユニークな値で OK (workspace key と独立)。
  return {
    $schema: "../schemas/v3/harmony.v3.schema.json",
    schemaVersion: "v3",
    dataDir: "harmony",
    meta: {
      // #1356: workspace path 自体に worker index を embed する (tempWorkspacePath) ことで
      // workers > 1 でも storage 衝突しないため、Harmony.meta.id は固定 EntityId のまま運用可能。
      id: "e2e-test-project" as unknown as Harmony["meta"]["id"],
      uuid: uuid() as unknown as Harmony["meta"]["uuid"],
      name: "E2E テストプロジェクト",
      maturity: "draft",
      createdAt: ts,
      updatedAt: ts,
      mode: "upstream",
    },
    extensionsApplied: [],
    entities: {},
  };
}

async function writeJson(filePath: string, data: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(data, null, 2), "utf-8");
}

/**
 * 任意の seed データから最小ワークスペースを作成し、backend に workspace.open する。
 *
 * 戻り値の wsId を `/w/<wsId>/...` に使うことで、URL 経路を本物の MCP/WS 経路で動かせる。
 *
 * 呼び出し前に `await isMcpRunning()` で backend 起動を確認すること。
 */
export async function setupTestWorkspace(opts: SetupTestWorkspaceOptions): Promise<OpenedWorkspace> {
  const { key } = opts;
  const workspacePath = tempWorkspacePath(key);

  // 既存を消して fresh start
  // backend が、まだ中に書いていることがある (保存前の版・編集の履歴)。消している途中で増えると ENOTEMPTY になるので、少し待ってやり直す (#1611。全体の実行で時々落ちた)
  await fs.rm(workspacePath, { recursive: true, force: true, maxRetries: 8, retryDelay: 250 });
  await fs.mkdir(workspacePath, { recursive: true });

  if (opts.fromExample) {
    const sourcePath = repoPath("examples", opts.fromExample);
    await fs.cp(sourcePath, workspacePath, { recursive: true });
  }

  const dataDir = path.join(workspacePath, "harmony");
  await fs.mkdir(dataDir, { recursive: true });
  // 必要なサブディレクトリは ensureDataDir 相当を生成 (空でも作っておく)
  for (const sub of ["screens", "tables", "process-flows", "actions", "conventions", "sequences", "views", "view-definitions", "extensions"]) {
    await fs.mkdir(path.join(dataDir, sub), { recursive: true });
  }

  // harmony.json: project が無くても最小 shape を書く
  // #964 α: v3 typed input をそのまま JSON として書き出す (v1→v3 変換なし)
  if (opts.project || !opts.fromExample) {
    await writeJson(path.join(workspacePath, "harmony.json"), opts.project ?? buildMinimalProject());
  }

  // 個別 entity ファイル — v3 typed input をそのまま書き出す
  // meta.id が entity の識別子 (v3 schema 準拠の UUID)
  for (const t of opts.tables ?? []) {
    const id = t.id;
    await writeJson(path.join(dataDir, "tables", `${id}.json`), t);
  }
  for (const f of opts.processFlows ?? []) {
    const id = f.meta.id;
    await writeJson(path.join(dataDir, "process-flows", `${id}.json`), f);
  }
  for (const s of opts.sequences ?? []) {
    const id = s.id;
    await writeJson(path.join(dataDir, "sequences", `${id}.json`), s);
  }
  for (const v of opts.views ?? []) {
    const id = v.id;
    await writeJson(path.join(dataDir, "views", `${id}.json`), v);
  }
  for (const v of opts.viewDefinitions ?? []) {
    const id = v.id;
    await writeJson(path.join(dataDir, "view-definitions", `${id}.json`), v);
  }
  for (const s of opts.screenEntities ?? []) {
    const id = s.id;
    await writeJson(path.join(dataDir, "screens", `${id}.json`), s);
  }
  for (const d of opts.screenDesigns ?? []) {
    const id = d.id;
    await writeJson(path.join(dataDir, "screens", `${id}.design.json`), d.data);
  }
  if (opts.conventions !== undefined) {
    await writeJson(path.join(dataDir, "conventions", "catalog.json"), opts.conventions);
  }
  if (opts.erLayout !== undefined) {
    await writeJson(path.join(dataDir, "er-layout.json"), opts.erLayout);
  }
  if (opts.screenFlowPositions !== undefined) {
    await writeJson(path.join(dataDir, "screen-flow-positions.json"), opts.screenFlowPositions);
  }

  // backend に open + 過去 test 由来の in-memory editSession を全件 discard を SAME WS で実行する。
  // editSessionStore は backend プロセス生存期間中ずっと sessions を保持するため、
  // 同 wsId を再利用する e2e では前回の draft が ResumeOrDiscardDialog として再表示される。
  // workspace.open で activePath を立てた直後に editSession.list/discard を同 clientId で
  // 呼ぶ必要がある (clientId が異なると `_resolveActiveWsId` で別 ws に解決される)。
  const result = await withBrowserSession<{
    active: { id: string; path: string; name: string };
  }>(async (call) => {
    const opened = await call("workspace.open", { path: workspacePath }) as {
      active: { id: string; path: string; name: string };
    };
    try {
      const sessions = await call("editSession.list", {}) as { sessions?: Array<{ id: string }> } | null;
      for (const s of sessions?.sessions ?? []) {
        await call("editSession.discard", { editSessionId: s.id }).catch(() => undefined);
      }
    } catch { /* best-effort */ }
    return opened;
  });
  if (!result?.active?.id) {
    throw new Error(`workspace.open did not return active.id for ${workspacePath}`);
  }
  const wsId = result.active.id;
  const name = result.active.name;
  const buildPath = (subPath: string): string => {
    const p = subPath.startsWith("/") ? subPath : `/${subPath}`;
    return `/w/${wsId}${p === "/" ? "/" : p}`;
  };

  return {
    key,
    workspacePath,
    wsId,
    name,
    path: buildPath,
    async gotoActive(page, subPath) {
      // 既存の addInitScript-based test は localStorage に flow-project 等を seed してから
      // page.goto(target) する 1 段階方式だった。これを backend 経由に置き換えるにあたり、
      // 単純に page.goto(/w/<wsId>/) しただけだと:
      //   1. 新 WS connection の per-session activePath = backend 起動時の global default
      //      (= autoActivateOnStartup が拾った前回 lastActive、e2e 文脈では他テストの残骸)
      //      で初期化される。
      //   2. AppShell が URL wsId != active.id を検知して workspace.open(id) を発行するが、
      //      非同期完了前に panels (FunctionCountsPanel 等) が loadProject を発火 → 旧 ws の
      //      データを読んで初回 mount のまま再 fetch しないため stale 表示になる。
      // 解決: SPA 内ナビゲーションで bridge connection を維持しつつ activePath だけ書き換える。
      //   1) /workspace/select に goto (AppShellInner 配下ではないので panels 起動しない)
      //   2) 同 page で openWorkspace(id) → backend per-session activePath 切替 + local store 更新
      //   3) history.pushState + popstate で React Router 経由 SPA 遷移 → bridge は再利用
      //   4) AppShellInner が初回 mount し panels も初回 mount → 正しい activePath で読み込み
      await page.goto("/workspace/select");
      await page.waitForFunction(
        () => Boolean(
          (window as unknown as { __mcpBridge?: { request?: unknown; status?: string } }).__mcpBridge?.request
            && (window as unknown as { __mcpBridge?: { status?: string } }).__mcpBridge?.status === "connected",
        ),
        undefined,
        { timeout: 10000 },
      );
      const targetPath = buildPath(subPath);
      await page.evaluate(async ({ id, target }: { id: string; target: string }) => {
        // @ts-expect-error - Vite browser URL import (page.evaluate context, not resolvable by tsc)
        const mod = await import("/src/store/workspaceStore.ts") as {
          openWorkspace: (idOrPath: string, useId?: boolean) => Promise<string>;
        };
        await mod.openWorkspace(id, true);
        // SPA 遷移: bridge connection を維持したまま React Router を target に飛ばす。
        // pushState だけだと popstate が発火しないので明示的に dispatch する。
        window.history.pushState({}, "", target);
        window.dispatchEvent(new PopStateEvent("popstate"));
      }, { id: wsId, target: targetPath });

      // 変更 3: gotoActive 終了 guard 強化
      // 1. waitForURL — catch を外して timeout は throw に (5s → 15s)
      if (page.waitForURL) {
        await page.waitForURL((url) => url.pathname === targetPath, { timeout: 15000 });
      }

      // 2. bridge connected 確認 (navigation 後も)
      await page.waitForFunction(
        () => (window as unknown as { __mcpBridge?: { status?: string } }).__mcpBridge?.status === "connected",
        undefined,
        { timeout: 15000 },
      );

      // 3. route 別 marker visible 待ち
      // subPath から route を抽出して対応する DOM marker を待つ
      const routeMarkerMap: Record<string, string> = {
        "/screen/list": ".screen-list-page",
        "screen/list": ".screen-list-page",
        "/table/list": ".table-list-page",
        "table/list": ".table-list-page",
        "/process-flow/list": ".process-flow-page",
        "process-flow/list": ".process-flow-page",
        "/view-definition/list": ".table-list-page",
        "view-definition/list": ".table-list-page",
        "/extensions": ".extensions-panel",
        "extensions": ".extensions-panel",
        "/conventions/catalog": ".conventions-catalog-view",
        "conventions/catalog": ".conventions-catalog-view",
        "/": ".dashboard-view",
        "": ".dashboard-view",
        "/dashboard": ".dashboard-view",
        "dashboard": ".dashboard-view",
      };
      // 個別エディタ route (/<resource>/edit/<id>) の marker prefix 対応 (#945)
      // pushState 後に editor の初期 render が始まるが、フル run で前 spec の workspace
      // switch race と重なると個別 editor の DOM 確定前に gotoActive が return してしまい、
      // setup helper 側 .table-editor-page 5s timeout で fail する flake を引き起こす。
      // 各 editor の root class:
      // - TableEditor / ViewEditor / ViewDefinitionEditor / SequenceEditor: .table-editor-page (legacy class 共有)
      // - ProcessFlowEditor: .process-flow-page (line 743 of ProcessFlowEditor.tsx)
      // - Designer: backend (grapesjs / puck) 切替で root が動的、marker は spec 側で扱う
      const editorPrefixMarkerMap: Array<[string, string]> = [
        ["/table/edit/", ".table-editor-page"],
        ["/view/edit/", ".table-editor-page"],
        ["/view-definition/edit/", ".table-editor-page"],
        ["/sequence/edit/", ".table-editor-page"],
        ["/process-flow/edit/", ".process-flow-page"],
      ];
      const normalizedSub = subPath.startsWith("/") ? subPath : `/${subPath}`;
      let marker = routeMarkerMap[normalizedSub];
      if (!marker) {
        for (const [prefix, m] of editorPrefixMarkerMap) {
          if (normalizedSub.startsWith(prefix)) { marker = m; break; }
        }
      }
      if (marker && page.locator) {
        await page.locator(marker).waitFor({ state: "visible", timeout: 15000 }).catch(() => undefined);
      }
    },
    async resetRuntimeState(page?: PageLike) {
      await resetWorkspaceRuntimeState(page, workspacePath).catch(() => undefined);
    },
  };
}
