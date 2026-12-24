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

// ── 版ごとの中身の控え (#1800) ─────────────────────────────────────
// 一部だけを直す道具 (designer__patch_design) は、AI が読んだ版 (baseVersion) が、いまの版と違っても、
// 直す場所がその間に変わっていなければ、いまの中身に当てて、ほかの変更と両方を残す。そのために、読んだときの中身を、
// 設計 1 件ごと (ファイルの絶対の道 = 作業先・種類・ID。1 つのファイルの一部が 1 件のものは、その部分の名前) に、版をいくつか覚えておく。
// メモリだけ。合計の大きさ (バイト) と、1 件あたりの版の数に上限があり、超えたら古いものから忘れる。忘れた版は「読み直してください」で断る
// (版がいまの版と同じなら、覚えていなくても書ける)

const SNAPSHOT_MAX_BYTES = 64 * 1024 * 1024;
const SNAPSHOT_ONE_MAX_BYTES = 8 * 1024 * 1024;
const SNAPSHOT_VERSIONS_PER_DESIGN = 8;
/** 設計 1 件 → (版 → 中身)。Map の並びが、使った順 (古いものが先) */
const snapshots = new Map<string, Map<string, { text: string; bytes: number }>>();
let snapshotBytes = 0;

/** 部分を取り出す関数に付ける、その部分の名前 (同じファイルの中の別の 1 件の版を、別々に覚えるため) */
export type NamedPick = VersionPick & { snapshotGroup?: string };
/** 部分を取り出す関数に、覚えるときの名前を付ける */
export function namedPick(name: string, pick: VersionPick): NamedPick {
  return Object.assign(pick, { snapshotGroup: name });
}
const groupOf = (file: string, pick?: VersionPick): string => {
  const abs = path.resolve(file);
  if (!pick) return abs;
  return `${abs}#${(pick as NamedPick).snapshotGroup ?? "part"}`;
};

/** 版の中身を覚える (text は、ファイル全体の文字列か、部分の JSON の文字列。版はこの文字列の SHA-256) */
function rememberSnapshot(group: string, version: string | null, text: string): void {
  if (!version) return;
  const bytes = Buffer.byteLength(text, "utf-8");
  if (bytes > SNAPSHOT_ONE_MAX_BYTES) return;
  let per = snapshots.get(group);
  if (per) {
    const had = per.get(version);
    if (had) { per.delete(version); snapshotBytes -= had.bytes; }
    snapshots.delete(group); // 使った順の最後へ
  } else per = new Map();
  per.set(version, { text, bytes });
  snapshots.set(group, per);
  snapshotBytes += bytes;
  while (per.size > SNAPSHOT_VERSIONS_PER_DESIGN) {
    const [v, e] = per.entries().next().value as [string, { bytes: number }];
    per.delete(v); snapshotBytes -= e.bytes;
  }
  while (snapshotBytes > SNAPSHOT_MAX_BYTES) {
    const first = snapshots.entries().next();
    if (first.done) break;
    const [g, m] = first.value;
    const oldest = m.entries().next();
    if (oldest.done) { snapshots.delete(g); continue; }
    m.delete(oldest.value[0]); snapshotBytes -= oldest.value[1].bytes;
    if (m.size === 0) snapshots.delete(g);
  }
}

/** 覚えている版の中身 (JSON を読んだもの)。忘れた・知らない版は undefined */
export function snapshotOfVersion(file: string, version: string, pick?: VersionPick): unknown {
  const e = snapshots.get(groupOf(file, pick))?.get(version);
  if (e === undefined) return undefined;
  try { return JSON.parse(e.text); } catch { return undefined; }
}

/** 試験用: 覚えている量 */
export function versionSnapshotStats(): { designs: number; versions: number; bytes: number } {
  let versions = 0;
  for (const m of snapshots.values()) versions += m.size;
  return { designs: snapshots.size, versions, bytes: snapshotBytes };
}

/** 試験用: 覚えた中身を忘れる */
export function clearVersionSnapshots(): void { snapshots.clear(); snapshotBytes = 0; }

/** ファイルの版。ファイルが無い (部分が無い) ときは null */
export async function readFileVersion(file: string, pick?: VersionPick): Promise<string | null> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf-8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw e;
  }
  if (!pick) { const v = sha(raw); rememberSnapshot(groupOf(file), v, raw); return v; }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return sha(raw); }
  const part = pick(parsed);
  if (part === undefined) return null;
  const text = JSON.stringify(part);
  const v = sha(text);
  rememberSnapshot(groupOf(file, pick), v, text);
  return v;
}

/** 1 回の読み出しから、版と中身 (部分) を返す (版と中身が食い違わない)。ファイル・部分が無ければ null。JSON として読めなければ例外 */
export async function readVersioned(file: string, pick?: VersionPick): Promise<{ version: string; value: unknown } | null> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf-8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw e;
  }
  const parsed: unknown = JSON.parse(raw);
  if (!pick) { const v = sha(raw); rememberSnapshot(groupOf(file), v, raw); return { version: v, value: parsed }; }
  const part = pick(parsed);
  if (part === undefined) return null;
  const text = JSON.stringify(part);
  const v = sha(text);
  rememberSnapshot(groupOf(file, pick), v, text);
  return { version: v, value: part };
}

/** 書いたばかりの中身の版 (書いた文字列から。読むときと同じ計算)。中身も覚える (続けて一部だけ直すときの、元の版になる) */
function versionOfWritten(file: string, text: string, pick?: VersionPick): string | null {
  if (!pick) { const v = sha(text); rememberSnapshot(groupOf(file), v, text); return v; }
  try {
    const part = pick(JSON.parse(text));
    if (part === undefined) return null;
    const partText = JSON.stringify(part);
    const v = sha(partText);
    rememberSnapshot(groupOf(file, pick), v, partText);
    return v;
  } catch { return sha(text); }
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
    if (exp) exp.version = versionOfWritten(file, text, exp.pick);
  });
}
