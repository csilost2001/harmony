/**
 * 保存で上書きされる前の内容を、ワークスペース直下の `.harmony-backups/` に世代で残す。
 *
 * 編集セッションの履歴 (draftHistoryStore。保存した内容を 7 日だけ残す) とは別に、
 * AI (MCP) や一括操作が直接書き換えた場合も含めて、**ファイルが上書きされる直前の内容**を残す最小の安全網。
 * 保存の失敗にはしない (バックアップできなくても保存は通す)。
 *
 * 配置: <ワークスペース>/.harmony-backups/<ワークスペースからの相対パス>/<時刻>.json  (新しい順に最大 BACKUP_KEEP 件)
 * `.harmony-backups/.gitignore` (`*`) を置くので、利用者の git には載らない。
 * 仕様: docs/spec/file-backup.md
 */
import fs from "node:fs/promises";
import path from "node:path";
import { logWarn } from "./serverLog.js";
import { writeOwnGitignore } from "./workDirs.js";
import { sameDesignText } from "./designFileFormat.js";

export const BACKUP_DIR = ".harmony-backups";
/** 1 ファイルあたりに残す世代数 */
export const BACKUP_KEEP = 20;
/** バックアップする 1 ファイルの大きさの上限 (これを超える巨大なファイルは対象外) */
export const BACKUP_MAX_BYTES = 8 * 1024 * 1024;

export interface BackupVersion {
  /** 一覧・復元で使う ID (ファイル名から `.json` を除いたもの。時刻の昇順 = 辞書順) */
  id: string;
  /** 上書きされた時刻 (ISO) */
  savedAt: string;
  size: number;
  /** 消す直前に残した版 (消したときの一覧の登録・画面の遷移などの控えつき。#1798) */
  deleted?: true;
}

/** 消す直前に残した版 (backupBeforeRemove の返り) */
export interface RemovedVersion {
  /** 版の ID (designer__restore_version の versionId) */
  versionId: string;
  /** ワークスペースからの相対パス */
  relPath: string;
}

/** 消す前の版を残せなかった (消さない)。#1798 */
export class BackupBeforeRemoveError extends Error {
  constructor(file: string, cause: unknown) {
    super(`消す前に、いまの内容を保存前の版に残せなかったため、消していません (${path.basename(file)}: ${cause instanceof Error ? cause.message : String(cause)})。空き容量と、ワークスペースの .harmony-backups/ に書けるかを確かめてください`, { cause });
    this.name = "BackupBeforeRemoveError";
  }
}

/**
 * 消す直前の控え (一覧の登録の位置・画面の遷移と位置など) を作る関数。ファイルを消す前に呼ぶ (消したあとでは、一覧から外れていることがある)。
 * 循環 import を避けるため、上の層 (removalContext.ts) が登録する
 */
export type RemoveContextProvider = (wsRoot: string, relPath: string) => Promise<Record<string, unknown> | null>;
let removeContextProvider: RemoveContextProvider | null = null;
export function setRemoveContextProvider(p: RemoveContextProvider | null): void { removeContextProvider = p; }

const toPosix = (p: string): string => p.split(path.sep).join("/");

/** ファイルから上へたどって harmony.json のあるフォルダ (ワークスペース) を探す */
export async function findWorkspaceRoot(filePath: string): Promise<string | null> {
  let dir = path.dirname(path.resolve(filePath));
  for (let i = 0; i < 8; i++) {
    try { await fs.access(path.join(dir, "harmony.json")); return dir; } catch { /* 上へ */ }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

/** ワークスペースからの相対パス (posix)。隠しフォルダ・一時ファイル・退避ファイルは対象外 (null) */
export function backupRelPath(wsRoot: string, filePath: string): string | null {
  const rel = toPosix(path.relative(wsRoot, path.resolve(filePath)));
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  const segs = rel.split("/");
  if (segs.some((s) => s.startsWith("."))) return null;
  if (!rel.endsWith(".json")) return null;
  return rel;
}

const versionsDir = (wsRoot: string, rel: string): string => path.join(wsRoot, BACKUP_DIR, ...rel.split("/"));

let seq = 0;
const newVersionId = (): string => `${new Date().toISOString().replace(/:/g, "-")}-${String(seq++ % 1000).padStart(3, "0")}`;
/** ID (`2026-10-13T01-02-03.456Z-007`) から時刻 (ISO) へ */
export function versionIdToIso(id: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2}\.\d{3}Z)/.exec(id);
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}` : id;
}

/** 上書きの直前に呼ぶ。ファイルが無い・内容が同じ・対象外なら何もしない。失敗しても例外にしない */
export async function backupBeforeOverwrite(filePath: string, nextText: string): Promise<void> {
  try {
    const wsRoot = await findWorkspaceRoot(filePath);
    if (!wsRoot) return;
    const rel = backupRelPath(wsRoot, filePath);
    if (!rel) return;
    let prev: string;
    try {
      const st = await fs.stat(filePath);
      if (!st.isFile() || st.size > BACKUP_MAX_BYTES) return;
      prev = await fs.readFile(filePath, "utf-8");
    } catch { return; }
    if (prev === nextText) return;
    const dir = versionsDir(wsRoot, rel);
    const existing = await listVersionFiles(dir);
    if (existing.length) {
      const latest = await fs.readFile(path.join(dir, `${existing[existing.length - 1]}.json`), "utf-8").catch(() => null);
      // 直前の版と同じ中身なら残さない。書き方だけが違う (版から戻したファイルが共通の書き方にそろった) ときも同じとみる (#1803)
      if (latest !== null && sameDesignText(latest, prev)) return;
    }
    await fs.mkdir(dir, { recursive: true });
    await writeOwnGitignore(path.join(wsRoot, BACKUP_DIR));
    await fs.writeFile(path.join(dir, `${newVersionId()}.json`), prev, "utf-8");
    await pruneVersions(dir);
  } catch (e) {
    logWarn("backup", "backup.failed", { file: path.basename(filePath), error: e instanceof Error ? e.message : String(e) });
  }
}

/** 消す直前の版の控えのファイル (`<版の ID>.removed`。`.json` でないので版の一覧には出ない) */
const contextFile = (dir: string, id: string): string => path.join(dir, `${id}.removed`);

/** 消す直前の版の控え (消したときの一覧の登録・画面の遷移など)。無ければ null */
export async function readRemovedContext(wsRoot: string, relPath: string, versionId: string): Promise<Record<string, unknown> | null> {
  const rel = assertRelPath(relPath);
  if (!/^[0-9TZ.\-]+$/.test(versionId)) return null;
  try {
    const v = JSON.parse(await fs.readFile(contextFile(versionsDir(wsRoot, rel), versionId), "utf-8")) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;
  } catch { return null; }
}

/**
 * 消す直前に呼ぶ (#1798)。いまの内容を版に残し、消したときの控え (一覧の登録の位置など) を添える。
 * ファイルが無い・版の対象外 (ワークスペースの外・隠しフォルダ・.json 以外) なら null。
 * 残せなかったら BackupBeforeRemoveError を投げる (呼ぶ側は消さない)。上書きの版と違い、大きさの上限は無い (消すと戻せないため)。
 * 直前の版と同じ内容なら、版を増やさずにその版を返す。控えは、まだ無いとき・いま一覧に登録があるときに書き直す
 * (一覧からもう外れているときは、先に呼んだ控えのほうが、一覧から外す前で詳しいので、そのまま使う)
 */
export async function backupBeforeRemove(filePath: string): Promise<RemovedVersion | null> {
  const wsRoot = await findWorkspaceRoot(filePath);
  if (!wsRoot) return null;
  const rel = backupRelPath(wsRoot, filePath);
  if (!rel) return null;
  let prev: string;
  try {
    const st = await fs.stat(filePath);
    if (!st.isFile()) return null;
    prev = await fs.readFile(filePath, "utf-8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new BackupBeforeRemoveError(filePath, e);
  }
  try {
    const dir = versionsDir(wsRoot, rel);
    const existing = await listVersionFiles(dir);
    let id: string | null = null;
    if (existing.length) {
      const last = existing[existing.length - 1];
      const latest = await fs.readFile(path.join(dir, `${last}.json`), "utf-8").catch(() => null);
      if (latest !== null && sameDesignText(latest, prev)) id = last; // 並び・字下げだけが違う版も同じ中身とみる (#1803)
    }
    await fs.mkdir(dir, { recursive: true });
    await writeOwnGitignore(path.join(wsRoot, BACKUP_DIR));
    if (!id) {
      id = newVersionId();
      await fs.writeFile(path.join(dir, `${id}.json`), prev, "utf-8");
    }
    const ctxPath = contextFile(dir, id);
    const hasCtx = await fs.access(ctxPath).then(() => true, () => false);
    let extra: Record<string, unknown> | null = null;
    try { extra = removeContextProvider ? await removeContextProvider(wsRoot, rel) : null; } catch (e) {
      logWarn("backup", "backup.removeContextFailed", { file: path.basename(filePath), error: e instanceof Error ? e.message : String(e) });
    }
    // 控えを書く: まだ無いとき、または、いま一覧に登録がある (いまの登録・並び・遷移のほうが新しい) とき。
    // 一覧からもう外れている (消す道具が先に一覧を書き直した・同じ消しの 2 度目の呼び出し) ときだけ、前の控えをそのまま使う。
    // 同じ中身のファイルを、消す → 戻す → 遷移や並びだけ変える → もう一度消す、でも、あとの遷移・並びが残る (#1798)
    if (!hasCtx || (extra && "registry" in extra)) {
      await fs.writeFile(ctxPath, JSON.stringify({ removedAt: new Date().toISOString(), ...(extra ?? {}) }, null, 2), "utf-8");
    }
    await pruneVersions(dir);
    return { versionId: id, relPath: rel };
  } catch (e) {
    throw new BackupBeforeRemoveError(filePath, e);
  }
}

/** 古い版を消す (控えも一緒に) */
async function pruneVersions(dir: string): Promise<void> {
  const all = await listVersionFiles(dir);
  for (const id of all.slice(0, Math.max(0, all.length - BACKUP_KEEP))) {
    await fs.rm(path.join(dir, `${id}.json`), { force: true }).catch(() => undefined);
    await fs.rm(contextFile(dir, id), { force: true }).catch(() => undefined);
  }
}

async function listVersionFiles(dir: string): Promise<string[]> {
  try {
    return (await fs.readdir(dir)).filter((f) => f.endsWith(".json")).map((f) => f.slice(0, -5)).sort();
  } catch { return []; }
}

/** 世代の一覧 (新しい順)。relPath はワークスペースからの相対パス (例: `data/tables/orders.json`) */
export async function listBackupVersions(wsRoot: string, relPath: string): Promise<BackupVersion[]> {
  const rel = assertRelPath(relPath);
  const dir = versionsDir(wsRoot, rel);
  const ids = await listVersionFiles(dir);
  const out: BackupVersion[] = [];
  for (const id of ids.reverse()) {
    const st = await fs.stat(path.join(dir, `${id}.json`)).catch(() => null);
    if (!st) continue;
    const deleted = await fs.access(contextFile(dir, id)).then(() => true, () => false);
    out.push({ id, savedAt: versionIdToIso(id), size: st.size, ...(deleted ? { deleted: true as const } : {}) });
  }
  return out;
}

/** 世代の中身 (文字列)。無ければ null */
export async function readBackupVersion(wsRoot: string, relPath: string, versionId: string): Promise<string | null> {
  const rel = assertRelPath(relPath);
  if (!/^[0-9TZ.\-]+$/.test(versionId)) throw new Error("版の ID が不正です");
  try { return await fs.readFile(path.join(versionsDir(wsRoot, rel), `${versionId}.json`), "utf-8"); } catch { return null; }
}

/** 相対パスの検査 (外へ出ない・隠しフォルダでない・.json) */
export function assertRelPath(relPath: unknown): string {
  if (typeof relPath !== "string" || !relPath) throw new Error("ファイルの場所を指定してください");
  const rel = relPath.replace(/\\/g, "/");
  const segs = rel.split("/");
  if (path.isAbsolute(rel) || segs.some((s) => s === ".." || s === "." || s === "" || s.startsWith(".")) || !rel.endsWith(".json")) {
    throw new Error(`ファイルの場所が不正です: ${relPath}`);
  }
  return rel;
}
