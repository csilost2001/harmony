/**
 * workspaceState.ts (#671 + #700)
 *
 * 現在 active なワークスペース (= harmony.json を含むフォルダ) の絶対パスを保持する。
 *
 * - #671 (v1): global singleton state でサーバ全体の 1 active workspace を管理
 * - #700 (v2 R-2): per-session active state に移行。`WorkspaceContextManager` を導入し、
 *   `Map<clientId, ConnectionContext>` で session ごとの active workspace を管理する。
 *
 * ### lockdown モード
 * 環境変数 DESIGNER_DATA_DIR が指定されている場合、起動時に lockdown が有効化され、
 * 全 session の active は env 値に固定される。
 * `setActivePath()` / `clearActive()` は全 session で LockdownError を throw する。
 * `recent-workspaces.json` も読み書きしない (recentStore 側で別途判定)。
 */
import path from "path";
import fs from "node:fs";
import { workspaceFormatProblemAtSync } from "./workspaceFormatGuard.js";
import { logError } from "./serverLog.js";

export class LockdownError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LockdownError";
  }
}

export class WorkspaceUnsetError extends Error {
  constructor() {
    super("ワークスペースが選択されていません");
    this.name = "WorkspaceUnsetError";
  }
}

/**
 * 接続の URL (`/mcp?workspace=<絶対の道>`) で決めた作業先を、開けなかった (#1799)。
 * 別の作業先 (最後に開いたもの) へは落とさない: この接続の読み書きは、すべてこの文で断る。
 */
export class WorkspacePinError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WorkspacePinError";
  }
}

let _lockdown = false;
let _lockdownPath: string | null = null;
let _initialized = false;
let _globalDefaultPath: string | null = null;

export const LOCKDOWN_WORKSPACE_ID = "lockdown";

export function setGlobalDefaultPath(absPath: string | null): void {
  _globalDefaultPath = absPath ? path.resolve(absPath) : null;
}

export function getGlobalDefaultPath(): string | null {
  return _globalDefaultPath;
}

/**
 * env DESIGNER_DATA_DIR を読み、lockdown 状態を確定する。
 * idempotent — 複数回呼んでも初回判定が固定される。
 */
export function initWorkspaceState(): void {
  if (_initialized) return;
  _initialized = true;
  const envPath = process.env.DESIGNER_DATA_DIR;
  if (envPath && envPath.trim().length > 0) {
    const resolved = path.resolve(envPath.trim());
    // S-011: DESIGNER_DATA_DIR の存在検証 — harmony.json が無い場合は起動を失敗させる (CWE-22)
    // テスト環境 (VITEST / NODE_ENV=test) は検証をスキップ (テスト用パスが実在しないため)
    const isTestEnv = process.env.VITEST === "true" || process.env.NODE_ENV === "test";
    if (!isTestEnv) {
      const harmonyJson = path.join(resolved, "harmony.json");
      if (!fs.existsSync(harmonyJson)) {
        console.error(
          `[workspaceState] DESIGNER_DATA_DIR "${resolved}" に harmony.json が存在しません。` +
          `有効なワークスペースパスを指定してください。`,
        );
        process.exit(1);
      }
    }
    // この版が知らない保存の形のワークスペースは、固定の作業先にしない (読み違えないよう、起動しない。#1828)
    const formatProblem = workspaceFormatProblemAtSync(resolved);
    if (formatProblem) {
      logError("workspace", `DESIGNER_DATA_DIR "${resolved}": ${formatProblem.message}`, { code: formatProblem.code });
      process.exit(1);
    }
    _lockdown = true;
    _lockdownPath = resolved;
  }
}

export function isLockdown(): boolean {
  return _lockdown;
}

export function getLockdownPath(): string | null {
  return _lockdownPath;
}

// ── ConnectionContext / WorkspaceContextManager (#700 R-2) ──────────────────

/** 接続の URL で決めた作業先 (#1799)。value は URL に書かれた値、error は開けなかった理由 (開けたときは無い) */
export type WorkspacePin = {
  value: string;
  error?: string;
};

export type ConnectionContext = {
  clientId: string;
  activePath: string | null;
  lockdown: boolean;
  /** 接続の URL で作業先を決めた接続だけにある。この接続の作業先は動かない (workspace_open / close を断る) */
  pin?: WorkspacePin;
};

export class WorkspaceContextManager {
  private _contexts = new Map<string, ConnectionContext>();

  /**
   * pin: 接続の URL で決めた作業先 (#1799)。initialPath に開けた道を渡す。開けなかった (pin.error がある) ときは、
   * 作業先を空にする (最後に開いたもの・固定モードの道へ落とさない。requireActivePath が pin.error で断る)
   */
  connect(clientId: string, initialPath?: string | null, pin?: WorkspacePin): ConnectionContext {
    if (this._contexts.has(clientId)) {
      return this._contexts.get(clientId)!;
    }
    const activePath = pin?.error
      ? null
      : _lockdown
        ? (_lockdownPath ?? null)
        : (initialPath !== undefined ? (initialPath ? path.resolve(initialPath) : initialPath) : _globalDefaultPath);
    const ctx: ConnectionContext = {
      clientId,
      activePath,
      lockdown: _lockdown,
      ...(pin ? { pin } : {}),
    };
    this._contexts.set(clientId, ctx);
    return ctx;
  }

  disconnect(clientId: string): void {
    this._contexts.delete(clientId);
  }

  getActivePath(clientId: string): string | null {
    const ctx = this._contexts.get(clientId);
    if (!ctx) return null;
    return ctx.activePath;
  }

  requireActivePath(clientId: string): string {
    const ctx = this._contexts.get(clientId);
    if (ctx?.pin?.error) throw new WorkspacePinError(ctx.pin.error);
    if (!ctx || !ctx.activePath) throw new WorkspaceUnsetError();
    return ctx.activePath;
  }

  /** 接続の URL で決めた作業先 (無ければ undefined) */
  getPin(clientId: string): WorkspacePin | undefined {
    return this._contexts.get(clientId)?.pin;
  }

  setActivePath(clientId: string, absPath: string): void {
    if (_lockdown) {
      throw new LockdownError(
        "DESIGNER_DATA_DIR で固定モード中のため、ワークスペースを切り替えできません",
      );
    }
    let ctx = this._contexts.get(clientId);
    if (!ctx) {
      ctx = { clientId, activePath: null, lockdown: false };
      this._contexts.set(clientId, ctx);
    }
    ctx.activePath = path.resolve(absPath);
  }

  clearActive(clientId: string): void {
    if (_lockdown) {
      throw new LockdownError(
        "DESIGNER_DATA_DIR で固定モード中のため、ワークスペースを閉じる操作はできません",
      );
    }
    const ctx = this._contexts.get(clientId);
    if (ctx) {
      ctx.activePath = null;
    }
  }

  listClientIds(): string[] {
    return Array.from(this._contexts.keys());
  }

  getClientIdsByPath(absPath: string): string[] {
    const resolved = path.resolve(absPath);
    const result: string[] = [];
    for (const [id, ctx] of this._contexts) {
      if (ctx.activePath === resolved) result.push(id);
    }
    return result;
  }

  getAllContexts(): ConnectionContext[] {
    return Array.from(this._contexts.values());
  }

  _resetForTest(): void {
    this._contexts.clear();
  }
}

export const workspaceContextManager = new WorkspaceContextManager();

export function getActivePath(clientId: string): string | null {
  return workspaceContextManager.getActivePath(clientId);
}

export function requireActivePath(clientId: string): string {
  return workspaceContextManager.requireActivePath(clientId);
}

export function setActivePath(clientId: string, absPath: string): void {
  workspaceContextManager.setActivePath(clientId, absPath);
}

export function clearActive(clientId: string): void {
  workspaceContextManager.clearActive(clientId);
}

export function connect(clientId: string, initialPath?: string | null, pin?: WorkspacePin): void {
  workspaceContextManager.connect(clientId, initialPath, pin);
}

export function disconnect(clientId: string): void {
  workspaceContextManager.disconnect(clientId);
}

export function _resetForTest(): void {
  _lockdown = false;
  _lockdownPath = null;
  _initialized = false;
  _globalDefaultPath = null;
  workspaceContextManager._resetForTest();
}
