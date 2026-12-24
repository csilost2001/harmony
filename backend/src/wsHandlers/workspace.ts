/**
 * Workspace 系 RPC handler (#1144 Phase-2 — #671/#672/#673)。
 *
 * 旧 wsBridge.ts `_handleBrowserRequest` switch から以下 8 RPC method を分離:
 * - workspace.list / workspace.status / workspace.inspect / workspace.hostInfo
 * - workspace.browseFs / workspace.open / workspace.close / workspace.remove
 * - workspace.roots / workspace.root.add / workspace.root.remove / workspace.root.discover
 *
 * 機能不変 — case body は一字一句変更なし。
 *
 * 注意: workspace.open はワークスペース状態 (active path) を per-session に書き換える。
 * また EditSessionStore の cleanup (close 時) は wsBridge に内部実装が残るため、
 * `bridge.deleteEditSessionStoreForWorkspace(path)` 経由で呼び出す。
 */
import {
  isLockdown as isWorkspaceLockdown,
  getLockdownPath as getWorkspaceLockdownPath,
  LockdownError as WorkspaceLockdownError,
  LOCKDOWN_WORKSPACE_ID,
  workspaceContextManager,
  getGlobalDefaultPath,
} from "../workspaceState.js";
import {
  listDisplayWorkspaces as listWorkspacesEntries,
  upsertWorkspace as upsertWorkspaceEntry,
  findById as findWorkspaceById,
  findByPath as findWorkspaceByPath,
  listWorkspaceRoots,
  upsertWorkspaceRoot,
  removeWorkspaceRoot,
} from "../recentStore.js";
import {
  discoverWorkspaceCandidates,
  inspectWorkspacePath,
  initializeWorkspace as initializeWorkspaceFolder,
  markLastActive,
  clearLastActiveIfSame,
  removeRecentWorkspace,
} from "../workspaceInit.js";
import { getHostInfo } from "../hostInfo.js";
import { workspaceFormatProblemAt } from "../workspaceFormatGuard.js";
import { browseFs, BrowseFsError } from "../fsBrowse.js";
import { readProject } from "../projectStorage.js";
import type { RpcContext, RpcHandlerMap } from "./types.js";
import { PermissionError, requireRole } from "../ops/policy.js";
import {
  baseDirProblem,
  copySample,
  createNamedWorkspace,
  displayLocation,
  findPreviousCopy,
  listSamples,
  NO_SAMPLES_REASON,
  previewCreate,
  resolveWorkspacesBaseDir,
} from "../workspaceStarter.js";

export const workspaceHandlers: RpcHandlerMap = {
  "workspace.list": async ({ clientId, respond }) => {
    const lockdown = isWorkspaceLockdown();
    const { workspaces, lastActiveId } = lockdown
      ? { workspaces: [], lastActiveId: null }
      : await listWorkspacesEntries();
    const activePath = workspaceContextManager.getActivePath(clientId);
    const activeEntry = activePath && !lockdown ? await findWorkspaceByPath(activePath) : null;
    respond({
      workspaces,
      lastActiveId,
      active: activePath
        ? { id: lockdown ? LOCKDOWN_WORKSPACE_ID : activeEntry?.id ?? null, path: activePath, name: activeEntry?.name ?? null }
        : null,
      lockdown,
      lockdownPath: getWorkspaceLockdownPath(),
    });
  },

  "workspace.status": async ({ clientId, respond }) => {
    const lockdown = isWorkspaceLockdown();
    const activePath = workspaceContextManager.getActivePath(clientId);
    let activeName: string | null = null;
    if (activePath && !lockdown) {
      const entry = await findWorkspaceByPath(activePath);
      activeName = entry?.name ?? null;
    }
    respond({
      active: activePath ? { path: activePath, name: activeName } : null,
      lockdown,
      lockdownPath: getWorkspaceLockdownPath(),
    });
  },

  "workspace.inspect": async ({ params, respond, respondError }) => {
    const { path: targetPath } = (params ?? {}) as { path?: string };
    if (typeof targetPath !== "string") {
      respondError("path は必須です");
      return;
    }
    const r = await inspectWorkspacePath(targetPath);
    respond(r);
  },

  "workspace.hostInfo": async ({ respond }) => {
    const info = await getHostInfo();
    respond(info);
  },

  "workspace.browseFs": async ({ params, respond, respondError }) => {
    const { path: targetPath } = (params ?? {}) as { path?: string };
    try {
      const result = await browseFs(typeof targetPath === "string" ? targetPath : undefined);
      respond(result);
    } catch (e) {
      if (e instanceof BrowseFsError) {
        respondError(e.message);
      } else {
        throw e;
      }
    }
  },

  "workspace.roots": async ({ respond }) => {
    if (isWorkspaceLockdown()) {
      respond({ roots: [] });
      return;
    }
    respond({ roots: await listWorkspaceRoots() });
  },

  "workspace.root.add": async ({ params, respond, respondError }) => {
    if (isWorkspaceLockdown()) { respondError("ワークスペースが固定されている (lockdown) ため、ワークスペースを探す場所を足せません"); return; }
    const { path: rootPath, label } = (params ?? {}) as { path?: string; label?: string };
    if (typeof rootPath !== "string" || rootPath.trim().length === 0) {
      respondError("path は必須です");
      return;
    }
    const inspect = await inspectWorkspacePath(rootPath);
    if (inspect.status === "notFound") {
      respondError(`フォルダが見つかりません: ${rootPath}`);
      return;
    }
    const root = await upsertWorkspaceRoot(rootPath, label);
    respond({ root });
  },

  "workspace.root.remove": async ({ params, respond, respondError }) => {
    if (isWorkspaceLockdown()) { respondError("ワークスペースが固定されている (lockdown) ため、ワークスペースを探す場所を外せません"); return; }
    const { id } = (params ?? {}) as { id?: string };
    if (typeof id !== "string") { respondError("id は必須です"); return; }
    respond({ removed: await removeWorkspaceRoot(id) });
  },

  "workspace.root.discover": async ({ params, respond, respondError }) => {
    if (isWorkspaceLockdown()) {
      respondError("ワークスペースが固定されている (lockdown) ため、ワークスペースを探す場所から探せません");
      return;
    }
    const { path: rootPath, rootId, maxDepth, limit } = (params ?? {}) as {
      path?: string; rootId?: string; maxDepth?: number; limit?: number
    };
    let resolved = typeof rootPath === "string" ? rootPath : null;
    if (!resolved && typeof rootId === "string") {
      const roots = await listWorkspaceRoots();
      const root = roots.find((r) => r.id === rootId);
      if (!root) { respondError(`ワークスペースを探す場所 (id ${rootId}) が見つかりません`); return; }
      resolved = root.path;
    }
    if (!resolved) { respondError("path または rootId のいずれかが必要です"); return; }
    const inspect = await inspectWorkspacePath(resolved);
    if (inspect.status === "notFound") {
      respondError(`フォルダが見つかりません: ${resolved}`);
      return;
    }
    const result = await discoverWorkspaceCandidates(resolved, {
      maxDepth: typeof maxDepth === "number" ? maxDepth : undefined,
      limit: typeof limit === "number" ? limit : undefined,
    });
    respond(result);
  },

  "workspace.open": async ({ params, clientId, respond, respondError, bridge }) => {
    if (isWorkspaceLockdown()) {
      respondError("DESIGNER_DATA_DIR で固定モード中のため、ワークスペースを切り替えできません");
      return;
    }
    const { path: targetPath, id, init, dataDir: initDataDir, restore } = (params ?? {}) as {
      path?: string; id?: string; init?: boolean; dataDir?: string; restore?: boolean
    };
    // restore: 画面の再読込・再接続・URL の同期で、いま見ているワークスペースへ接続の作業先をそろえるだけの open。
    // 利用者が選んだ・AI が開いたのではないので、最後に開いたワークスペース (= 新しい接続の既定 = AI の作業先) は変えない。
    // (既定が空のときだけは埋める)
    const restoreOnly = restore === true;
    if (typeof targetPath !== "string" && typeof id !== "string") {
      respondError("path または id のいずれかが必要です");
      return;
    }
    const initFlag = init === true;
    if (initFlag && typeof targetPath !== "string") {
      respondError("init=true の場合は path が必須です");
      return;
    }
    let resolved = typeof targetPath === "string" ? targetPath : null;
    if (!resolved && typeof id === "string") {
      const entry = await findWorkspaceById(id);
      if (!entry) { respondError(`id ${id} のワークスペースが見つかりません`); return; }
      resolved = entry.path;
    }
    if (!resolved) { respondError("path 解決に失敗しました"); return; }
    let initName: string | null = null;
    if (initFlag) {
      try {
        const initOpts = typeof initDataDir === "string" ? { dataDir: initDataDir } : undefined;
        const initRes = await initializeWorkspaceFolder(resolved, initOpts);
        initName = initRes.name;
        resolved = initRes.path;
      } catch (e) {
        respondError(`ワークスペース初期化失敗: ${e instanceof Error ? e.message : String(e)}`);
        return;
      }
    } else {
      const inspect = await inspectWorkspacePath(resolved);
      // 旧形式の項目だけが原因の harmony.json は、開いてダッシュボードの修復で直せるようにする (#1568)
      if (inspect.status !== "ready" && !(inspect.status === "invalid" && inspect.repairable)) {
        respondError(
          inspect.status === "notFound"
            ? `フォルダが見つかりません: ${resolved}`
            : inspect.status === "invalid"
              ? (inspect.unsupportedFormat ? inspect.reason : `ワークスペースの harmony.json が不正です: ${(inspect as { reason?: string }).reason ?? ""}`)
              : `ワークスペースが初期化されていません (harmony.json が見つかりません): ${resolved}。init=true で初期化してください。`,
        );
        return;
      }
    }
    await activateWorkspace({ clientId, respond, respondError, bridge }, resolved, initName, restoreOnly);
  },

  // ── 最初の画面の「サンプルを開く」「名前で新しく作る」(#1782) ─────────────────────
  // 画面から受け取るのは、サンプルの名前とワークスペースの名前だけ (フォルダの道は受け取らない)。守りは workspaceStarter.ts

  "workspace.starters": async ({ respond }) => {
    const lockdown = isWorkspaceLockdown();
    const baseDir = resolveWorkspacesBaseDir();
    const samples = lockdown ? [] : await listSamples();
    const withPrevious = await Promise.all(samples.map(async (s) => {
      const prev = await findPreviousCopy(s.id).catch(() => null);
      return prev ? { ...s, previous: { folder: prev.folder, location: displayLocation(prev.path), createdAt: prev.createdAt } } : s;
    }));
    respond({
      lockdown,
      samples: withPrevious,
      samplesUnavailable: lockdown ? "固定モード中のため使えません" : samples.length === 0 ? NO_SAMPLES_REASON : null,
      // 既定のフォルダに作れない理由 (ワークスペースか git のリポジトリの根)。null なら作れる。「続きから開く」は、これに関わらず使える
      createUnavailable: lockdown ? "固定モード中のため使えません" : await baseDirProblem(baseDir),
      // どこに作られるか (作りはしない)。ホームの中は ~ で出す
      location: displayLocation(baseDir),
    });
  },

  "workspace.createPreview": async ({ params, respond, respondError }) => {
    const p = starterParams(params, ["name"], respondError);
    if (!p) return;
    respond(await previewCreate(p.name));
  },

  "workspace.create": async (ctx) => {
    const p = await starterGuard(ctx, ["name"], "ワークスペースを新しく作ること");
    if (!p) return;
    let created;
    try {
      created = await createNamedWorkspace(p.name);
    } catch (e) {
      ctx.respondError(e instanceof Error ? e.message : String(e));
      return;
    }
    await activateWorkspace(ctx, created.path, created.name, false);
  },

  "workspace.openSample": async (ctx) => {
    const p = await starterGuard(ctx, ["sampleId", "mode"], "サンプルを複製すること");
    if (!p) return;
    const mode = p.mode === "continue" ? "continue" : p.mode === "new" ? "new" : null;
    if (!mode) { ctx.respondError("mode は continue か new です"); return; }
    if (typeof p.sampleId !== "string") { ctx.respondError("sampleId は必須です"); return; }
    if (mode === "continue") {
      // 前に作った複製を開く (中身は変えない)。道は記録から引く (画面からは受け取らない)
      const samples = await listSamples();
      if (!samples.some((s) => s.id === p.sampleId)) { ctx.respondError("そのサンプルはありません。一覧から選んでください"); return; }
      const prev = await findPreviousCopy(p.sampleId);
      if (!prev) { ctx.respondError("前に作ったこのサンプルの複製が見つかりません。「新しく複製する」を使ってください"); return; }
      await activateWorkspace(ctx, prev.path, null, false);
      return;
    }
    let created;
    try {
      created = await copySample(p.sampleId);
    } catch (e) {
      ctx.respondError(e instanceof Error ? e.message : String(e));
      return;
    }
    await activateWorkspace(ctx, created.path, created.name, false);
  },

  "workspace.close": async ({ clientId, respond, respondError, bridge }) => {
    const closingPath = workspaceContextManager.getActivePath(clientId);
    try {
      workspaceContextManager.clearActive(clientId);
    } catch (e) {
      if (e instanceof WorkspaceLockdownError) { respondError(e.message); return; }
      throw e;
    }
    // 最後に開いたワークスペース (既定) を外すのは、閉じるのがそれと同じときだけ。別のタブが別のワークスペースを開いているなら、既定はそのまま
    await clearLastActiveIfSame(closingPath);
    if (closingPath) {
      bridge.deleteEditSessionStoreForWorkspace(closingPath);
    }
    respond({ success: true });
    bridge.broadcast({ wsId: closingPath, event: "workspace.changed", data: {
      activeId: null, path: null, name: null, lockdown: isWorkspaceLockdown(),
    }, excludeClientId: clientId });
  },

  "workspace.remove": async ({ params, respond, respondError }) => {
    if (isWorkspaceLockdown()) { respondError("lockdown モード中はワークスペースを除外できません"); return; }
    const { id } = (params ?? {}) as { id?: string };
    if (typeof id !== "string") { respondError("id は必須です"); return; }
    const removed = await removeRecentWorkspace(id);
    respond({ removed });
  },
};

/** 受け取る引数を決めた名前だけに絞る。フォルダの道 (path など) を渡されたら断る */
function starterParams(params: unknown, allowed: string[], respondError: (m: string) => void): Record<string, unknown> | null {
  const p = (params ?? {}) as Record<string, unknown>;
  if (typeof p !== "object" || Array.isArray(p)) { respondError("引数の形が正しくありません"); return null; }
  const extra = Object.keys(p).filter((k) => !allowed.includes(k));
  if (extra.length > 0) {
    respondError(`受け取れない引数があります: ${extra.join(", ")} (フォルダの道は受け取りません。場所を選ぶなら「場所を選んで開く」を使ってください)`);
    return null;
  }
  return p;
}

/** 作る・複製する操作の共通の守り: 固定モード・引数・権限 */
async function starterGuard(ctx: RpcContext, allowed: string[], what: string): Promise<Record<string, unknown> | null> {
  if (isWorkspaceLockdown()) {
    ctx.respondError("DESIGNER_DATA_DIR で固定モード中のため、ワークスペースを作れません");
    return null;
  }
  const p = starterParams(ctx.params, allowed, ctx.respondError);
  if (!p) return null;
  // いま開いているワークスペースに利用者と権限の設定があれば、「編集」以上を求める (設定が無ければ、今までどおり制限しない)
  const activePath = workspaceContextManager.getActivePath(ctx.clientId);
  if (activePath) {
    try {
      await requireRole(activePath, ctx.actor?.() ?? "", "editor", what);
    } catch (e) {
      if (e instanceof PermissionError) { ctx.respondError(e.message); return null; }
      throw e;
    }
  }
  return p;
}

/** 開いたワークスペースを、この接続の作業先にし、最近使った一覧に載せて、ほかの画面へ知らせる */
async function activateWorkspace(
  ctx: Pick<RpcContext, "clientId" | "respond" | "respondError" | "bridge">,
  resolved: string,
  initName: string | null,
  restoreOnly: boolean,
): Promise<void> {
  const { clientId, respond, respondError, bridge } = ctx;
  // この版が知らない保存の形のワークスペースは、作業先にしない (サンプルの「続きから開く」など、inspect を通らない道も。#1828)
  const formatProblem = await workspaceFormatProblemAt(resolved);
  if (formatProblem) { respondError(formatProblem.message); return; }
  try {
    workspaceContextManager.setActivePath(clientId, resolved);
  } catch (e) {
    if (e instanceof WorkspaceLockdownError) { respondError(e.message); return; }
    throw e;
  }
  let name = initName ?? resolved.split(/[\\/]/).pop() ?? "";
  try {
    const proj = await readProject(resolved);
    if (proj && typeof proj === "object" && proj !== null) {
      const meta = (proj as Record<string, unknown>).meta;
      if (meta && typeof meta === "object" && meta !== null) {
        const n = (meta as Record<string, unknown>).name;
        if (typeof n === "string" && n.trim().length > 0) name = n;
      }
    }
  } catch { /* fallback */ }
  const entry = await upsertWorkspaceEntry(resolved, name);
  // 復元の open は既定を動かさない。ただし既定がまだ空のときは、取り違える相手がいないので埋める
  // (画面で見ているワークスペースがあるのに、AI の作業先が無い状態を避ける)
  if (!restoreOnly || getGlobalDefaultPath() === null) await markLastActive(entry);
  respond({ active: { id: entry.id, path: entry.path, name: entry.name } });
  bridge.broadcast({ wsId: entry.path, event: "workspace.changed", data: {
    activeId: entry.id,
    path: entry.path,
    name: entry.name,
    lockdown: isWorkspaceLockdown(),
  }, excludeClientId: clientId });
}
