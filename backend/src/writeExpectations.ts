/**
 * 設計のファイルの「版」と、書き込みの直前の版の確かめ (#1797)。
 *
 * - 版 (version) は、原本のファイルの中身 (バイト列) の SHA-256 の先頭 16 桁。中身で決まるので、同じ中身なら同じ版になる。
 *   1 つのファイルの一部だけを 1 件として扱うもの (harmony.json の技術スタック・独自部品の 1 件) は、その部分の JSON の SHA-256。
 * - 書き込み (storageCore の writeJSON) は、同じファイルへの書き込みを 1 本ずつ行い、その中で「この呼び出しが見た版のままか」を確かめる。
 *   見た版は、MCP の置き換えの道具が `withWriteExpectations` で渡す (呼び出しの流れに付いて回る。引数で渡さない)。
 *   違っていれば、何も書かずに `WriteVersionConflictError` を投げる。確かめてから書くまでの間に、ほかの書き込みは入らない。
 * - 期待を渡さない書き込み (画面の保存・編集セッションの保存など) は、今までどおり書く (動きは変えない)。
 *
 * 仕様: docs/spec/mcp-design-access.md「丸ごと置き換える道具の版の確かめ」
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { backupBeforeRemove, type RemovedVersion } from "./fileBackup.js";
// 消す直前の控え (一覧の登録・画面の遷移) を、版と一緒に残す仕組みを登録する (#1798。消す所 unlinkLocked はこのファイル)
import "./removalContext.js";

/**
 * MCP の読む道具が、原本の JSON のいちばん外に足す、設計の中身でない欄。原本のファイルには 1 度も書かない
 * (書く道具が取り除き、書き込みの共通の関数 writeJSON も、いちばん外にあれば取り除く。中の欄は触らない)
 */
export const READ_META_KEYS = ["_version", "_mcpSource", "_workspace"] as const;

/** いちばん外の READ_META_KEYS を除いた写し (無ければそのまま返す。中の欄・順番は変えない) */
export function omitReadMeta<T>(data: T): T {
  if (!data || typeof data !== "object" || Array.isArray(data)) return data;
  const rec = data as Record<string, unknown>;
  if (!READ_META_KEYS.some((k) => Object.prototype.hasOwnProperty.call(rec, k))) return data;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rec)) if (!(READ_META_KEYS as readonly string[]).includes(k)) out[k] = v;
  return out as T;
}

/** ファイルの中から、版を計算する部分を取り出す (省略 = ファイル全体) */
export type VersionPick = (parsed: unknown) => unknown;

const VERSION_LENGTH = 16;
const sha = (text: string): string => createHash("sha256").update(text).digest("hex").slice(0, VERSION_LENGTH);

/** 部分の版 (JSON の文字列から)。部分が無ければ null */
export function versionOfValue(value: unknown): string | null {
  return value === undefined ? null : sha(JSON.stringify(value));
}

/** ファイルの版。ファイルが無い (部分が無い) ときは null */
export async function readFileVersion(file: string, pick?: VersionPick): Promise<string | null> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf-8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw e;
  }
  if (!pick) return sha(raw);
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return sha(raw); }
  return versionOfValue(pick(parsed));
}

/** 書いたばかりの中身の版 (書いた文字列から。読むときと同じ計算) */
function versionOfWritten(text: string, pick?: VersionPick): string | null {
  if (!pick) return sha(text);
  try { return versionOfValue(pick(JSON.parse(text))); } catch { return sha(text); }
}

/** 書く直前に、見た版から変わっていた (何も書いていない) */
export class WriteVersionConflictError extends Error {
  readonly code = "WRITE_VERSION_CONFLICT";
  constructor(readonly file: string, readonly expected: string | null, readonly current: string | null) {
    super(`書く直前に、ほかの書き込みで中身が変わっていました (見た版: ${expected ?? "なし"}、いまの版: ${current ?? "なし"})。何も書いていません`);
  }
}

export interface WriteExpectation {
  /** この呼び出しが見た版 (null = ファイルが無かった)。書いたあとは、書いた中身の版に進む (同じ呼び出しの中で 2 度書けるように) */
  version: string | null;
  pick?: VersionPick;
}

const store = new AsyncLocalStorage<Map<string, WriteExpectation>>();
const keyOf = (file: string): string => path.resolve(file);

/** run の中の書き込みで、ファイルごとの版を確かめる (外の期待も引き継ぐ) */
export function withWriteExpectations<T>(expect: Map<string, WriteExpectation>, run: () => Promise<T>): Promise<T> {
  const merged = new Map(store.getStore() ?? []);
  for (const [file, e] of expect) merged.set(keyOf(file), e);
  return store.run(merged, run);
}

/** いまの呼び出しの流れで、このファイルに渡された期待 (無ければ undefined) */
export function expectationFor(file: string): WriteExpectation | undefined {
  return store.getStore()?.get(keyOf(file));
}

/** 同じファイルへの書き込みを 1 本ずつ (版の確かめ → 書く の間に、ほかの書き込みを入れない)。ほかの鍵は中で取らない */
const writeLocks = new Map<string, Promise<unknown>>();
function withWriteLock<T>(file: string, run: () => Promise<T>): Promise<T> {
  const key = keyOf(file);
  const prev = writeLocks.get(key) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(run);
  writeLocks.set(key, next);
  return next.finally(() => { if (writeLocks.get(key) === next) writeLocks.delete(key); });
}

/**
 * 消す・動かす (unlink / rename) を、書き込みと同じファイルの鍵の中で行う (#1797)。
 * 置き換えの道具が版を確かめてから書くまでの間に、改名・削除の消しが割り込まない (割り込むと、消したはずのファイルが書き戻され、
 * 同じ uuid のファイルが 2 つ残る・消した設計がよみがえる)。鍵の中では、渡された消す処理だけをする
 */
export function guardedFileRemove<T>(file: string, remove: () => Promise<T>): Promise<T> {
  return withWriteLock(file, remove);
}

/**
 * 消す前の版の残し方 (#1798)。
 * - required (既定): いまの内容を保存前の版に残してから消す。残せなかったら消さない (BackupBeforeRemoveError)
 * - best-effort: 残せなくても消す (操作の巻き戻しで、その操作が作ったばかりのファイルを消すとき。消せないと巻き戻しが止まる)
 */
export type RemoveBackupMode = "required" | "best-effort";

/**
 * 鍵の中で消す (無いときの扱いは fs.unlink と同じ: 例外を投げる)。消す前に、いまの内容を保存前の版に残す (#1798。画面・MCP・改名・取り込みの、どの道で消しても同じ)。
 * 返りは残した版 (版の対象外のファイルは null)
 */
export function unlinkLocked(file: string, opts: { backup?: RemoveBackupMode } = {}): Promise<RemovedVersion | null> {
  return guardedFileRemove(file, async () => {
    let kept: RemovedVersion | null = null;
    try { kept = await backupBeforeRemove(file); } catch (e) { if (opts.backup !== "best-effort") throw e; }
    await fs.unlink(file);
    return kept;
  });
}

/** 鍵の中で消す。無ければ何もしない (null)。ほかの失敗 (版を残せない・権限など) は投げる */
export async function unlinkIfExists(file: string, opts: { backup?: RemoveBackupMode } = {}): Promise<RemovedVersion | null> {
  try { return await unlinkLocked(file, opts); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/**
 * 書き込みの本体 (write) を、ファイルの鍵の中で行う。期待があれば、書く直前に版を確かめ、書いたあとに期待の版を進める。
 * text は write が書く文字列 (書いたあとの版の計算に使う)。鍵の中では、ファイルの読み書きだけをする (ほかの鍵を取らない・人やブラウザを待たない)。
 * write が失敗しても鍵は外れる (次の書き込みは待たされない)
 */
export function guardedFileWrite(file: string, text: string, write: () => Promise<void>): Promise<void> {
  return guardedFileWriteWith(file, async () => { await write(); return text; });
}

/**
 * guardedFileWrite と同じ (鍵の中で、期待の版を確かめてから書く)。write は、書いたあとにファイルが持つ文字列を返す
 * (中身が変わらず書かなかったときは、いまのファイルの文字列。#1803)。期待の版は、その文字列の版に進む
 */
export function guardedFileWriteWith(file: string, write: () => Promise<string>): Promise<void> {
  return withWriteLock(file, async () => {
    const exp = expectationFor(file);
    if (exp) {
      const current = await readFileVersion(file, exp.pick);
      if (current !== exp.version) throw new WriteVersionConflictError(file, exp.version, current);
    }
    const text = await write();
    if (exp) exp.version = versionOfWritten(text, exp.pick);
  });
}
