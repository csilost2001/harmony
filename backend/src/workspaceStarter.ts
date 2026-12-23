/**
 * 最初の画面の「サンプルを開く」「名前で新しく作る」(#1782)。
 *
 * サーバの守り (docs/spec/server-security.md の「ワークスペースを作る・サンプルを複製する」):
 * - 画面から受け取るのは、同梱のサンプルの名前 (一覧にある名前と完全一致) と、ワークスペースの名前だけ。フォルダの道は受け取らない
 * - 作る場所は、既定のフォルダ (HARMONY_WORKSPACES_DIR、無ければホームの harmony-workspaces) の直下だけ
 * - すでにあるフォルダを上書きしない (大文字と小文字だけが違う名前も、同じ名前とみなす)。作るのは mkdir (再帰なし) の 1 回で、同じ名前の同時の作成は片方だけが通る
 * - フォルダは押したときにだけ作る (起動しただけ・一覧を見ただけでは作らない)。途中で失敗したら、いま作ったものだけを片付ける
 * - サンプルの原本は読むだけ。シンボリックリンクは辿らず、写さない
 */
import fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";
import os from "node:os";
import { inspectWorkspacePath, initializeWorkspace } from "./workspaceInit.js";

// ── 既定のフォルダ ──────────────────────────────────────────────────────────

/**
 * 新しく作る・サンプルを複製する先の、既定のフォルダ (絶対パス)。作りはしない。
 * 優先: HARMONY_NEW_WORKSPACES_DIR (作る場所だけ) → HARMONY_WORKSPACES_DIR (画面でフォルダを選ぶときに最初に見せる場所も兼ねる) → ホームの harmony-workspaces。
 * 業務アプリと同居する構成 (サイドカー) では、最初に見せる場所が業務アプリのリポジトリの根なので、作る場所を HARMONY_NEW_WORKSPACES_DIR で分ける
 */
export function resolveWorkspacesBaseDir(env: NodeJS.ProcessEnv = process.env): string {
  const v = env.HARMONY_NEW_WORKSPACES_DIR?.trim() || env.HARMONY_WORKSPACES_DIR?.trim();
  if (v) return path.resolve(v);
  return path.join(os.homedir(), "harmony-workspaces");
}

/**
 * 既定のフォルダに作ってよいか。作る場所そのものが、ワークスペース (harmony.json がある) か git のリポジトリの根 (.git がある) なら作らない
 * (業務アプリのリポジトリの中に、サンプル一式やワークスペースを作って、業務アプリの git に載せないため)。何も作らない
 */
export async function baseDirProblem(baseDir: string): Promise<string | null> {
  const has = (name: string) => fs.lstat(path.join(baseDir, name)).then(() => true, () => false);
  const where = displayLocation(path.resolve(baseDir));
  const fix = "作る場所を別にするには、サーバの設定 HARMONY_NEW_WORKSPACES_DIR を使ってください。いまは「場所を選んで開く」から、別の場所に作れます";
  if (await has("harmony.json")) return `作る場所 (${where}) は、それ自体がワークスペースです (中にワークスペースを作らないため、使えません)。${fix}`;
  if (await has(".git")) return `作る場所 (${where}) は、git のリポジトリの根です (ほかのリポジトリにワークスペースやサンプルを作らないため、使えません)。${fix}`;
  return null;
}

/** 画面に出す場所の書き方。ホームの中は ~ に置き換える (道をそのまま見せすぎない) */
export function displayLocation(abs: string): string {
  const home = os.homedir().replace(/[\\/]+$/, "");
  if (home && (abs === home || abs.startsWith(home + path.sep))) return "~" + abs.slice(home.length);
  return abs;
}

/** 同梱のサンプルのフォルダ (リポジトリ・配布の image の examples/)。src からも dist からも 2 つ上がリポジトリの根 */
export const DEFAULT_EXAMPLES_DIR = path.resolve(import.meta.dirname, "../../examples");

// ── 名前 → フォルダ名 ────────────────────────────────────────────────────────

export const MAX_NAME_CHARS = 64;
export const MAX_FOLDER_BYTES = 200;
const FORBIDDEN_CHARS = /[/\\:*?"<>|]/;
// eslint-disable-next-line no-control-regex -- 名前に入った制御文字 (改行・タブなど) を見つけて断るための正規表現
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

export type FolderNameResult =
  | { ok: true; folder: string; displayName: string }
  | { ok: false; reason: string };

/**
 * ワークスペースの名前から、フォルダ名を決める (仮の決め: 日本語はそのまま使う)。
 * - NFC にそろえ、前後の空白を除く。空白の並び (全角の空白を含む) は「-」1 つにする
 * - 使えない文字 (/ \ : * ? " < > |・制御文字) があれば、置き換えずに断る (何が作られるかを利用者が読めるように)
 * - 先頭・末尾の「.」、Windows の予約名 (CON・NUL・COM1 など) は断る
 * - 64 文字・フォルダ名で 200 バイト (UTF-8) まで
 */
export function workspaceFolderName(input: unknown): FolderNameResult {
  if (typeof input !== "string") return { ok: false, reason: "名前を入れてください" };
  const displayName = input.normalize("NFC").trim();
  if (!displayName) return { ok: false, reason: "名前を入れてください" };
  if ([...displayName].length > MAX_NAME_CHARS) return { ok: false, reason: `名前は ${MAX_NAME_CHARS} 文字までにしてください` };
  if (CONTROL_CHARS.test(displayName)) return { ok: false, reason: "名前に、改行やタブなどの制御文字は使えません" };
  if (FORBIDDEN_CHARS.test(displayName)) return { ok: false, reason: "名前に / \\ : * ? \" < > | は使えません (フォルダ名にできないため)" };
  const folder = displayName.replace(/[\s　]+/g, "-");
  if (folder.startsWith(".")) return { ok: false, reason: "名前の先頭に「.」は使えません (隠しフォルダになるため)" };
  if (folder.endsWith(".")) return { ok: false, reason: "名前の末尾に「.」は使えません (Windows で扱えないため)" };
  if (WINDOWS_RESERVED.test(folder)) return { ok: false, reason: `「${folder}」は Windows で予約された名前のため使えません` };
  if (Buffer.byteLength(folder, "utf8") > MAX_FOLDER_BYTES) return { ok: false, reason: "名前が長すぎます (フォルダ名にできる長さを超えます)。短くしてください" };
  return { ok: true, folder, displayName };
}

/** 大文字と小文字・Unicode の書き方の違いを除いた比べ方 (Windows・macOS では同じフォルダになるため) */
const foldKey = (name: string): string => name.normalize("NFC").toLowerCase();

async function readNames(dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw e;
  }
}

/** 同じ名前 (大文字と小文字だけが違うものも) が、すでにあるか */
async function nameTaken(baseDir: string, folder: string): Promise<boolean> {
  const key = foldKey(folder);
  return (await readNames(baseDir)).some((n) => foldKey(n) === key);
}

// ── 失敗の文 ────────────────────────────────────────────────────────────────

export class StarterError extends Error {
  constructor(message: string, public readonly code: "invalid" | "exists" | "unwritable" | "badBase" | "noSamples" | "tooLarge" | "io") {
    super(message);
    this.name = "StarterError";
  }
}

const WRITE_CAUSES: Record<string, string> = {
  EACCES: "書き込む権限がありません",
  EPERM: "書き込みが許可されていません",
  EROFS: "読み取り専用の場所です",
  ENOSPC: "ディスクの空き容量が足りません",
  EDQUOT: "ディスクの利用上限に達しています",
  ENAMETOOLONG: "名前が長すぎます",
  ENOTDIR: "途中にフォルダでないものがあります",
};

function explainCreateError(err: unknown, where: string): StarterError {
  if (err instanceof StarterError) return err;
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  const cause = code ? WRITE_CAUSES[code] : undefined;
  if (cause) {
    return new StarterError(`${displayLocation(where)} に作れませんでした: ${cause} (${code})。別の場所に作るなら「場所を選んで開く」を使ってください`, "unwritable");
  }
  return new StarterError(`${displayLocation(where)} に作れませんでした: ${err instanceof Error ? err.message : String(err)}`, "io");
}

// ── 既定のフォルダの用意と、作りかけの片付け ──────────────────────────────

/** 作ったフォルダ。dev / ino は作った直後に覚えた実体の印 (片付けの前に、今も自分が作ったものかを見比べる) */
type Created = { baseDir: string; target: string; createdAncestors: string[]; dev: number; ino: number };

/** 同じサーバの中で、同じ名前 (大文字と小文字を区別しない) を同時に作らない */
const pendingNames = new Set<string>();

/**
 * 既定のフォルダの直下に、新しいフォルダを 1 つ作る (再帰なしの mkdir。すでにあれば EEXIST)。
 * 既定のフォルダが無ければ作り、作った段を覚える (失敗したときに、自分が作った空の段だけを消すため)。
 */
async function makeTargetDir(baseDirInput: string, folder: string): Promise<Created> {
  const baseAbs = path.resolve(baseDirInput);
  let firstCreated: string | undefined;
  try {
    firstCreated = await fs.mkdir(baseAbs, { recursive: true });
  } catch (e) {
    throw explainCreateError(e, baseAbs);
  }
  const createdAncestors: string[] = [];
  if (firstCreated) {
    // firstCreated から baseAbs までの段が、いま作ったもの (深い順に並べる)
    let p = baseAbs;
    while (true) {
      createdAncestors.push(p);
      if (p === firstCreated) break;
      const parent = path.dirname(p);
      if (parent === p) break;
      p = parent;
    }
  }
  const cleanupAncestors = async () => {
    for (const d of createdAncestors) {
      try { await fs.rmdir(d); } catch { break; } // 空でなければ、ほかの誰かが使っている。そこで止める
    }
  };
  let baseReal: string;
  try {
    baseReal = await fs.realpath(baseAbs);
    if (!(await fs.stat(baseReal)).isDirectory()) throw new StarterError(`${displayLocation(baseAbs)} はフォルダではありません`, "unwritable");
  } catch (e) {
    await cleanupAncestors();
    throw explainCreateError(e, baseAbs);
  }
  const target = path.join(baseReal, folder);
  // 念のため: 名前の検査を通ったものだけが来るが、直下から出る道は作らない
  if (path.dirname(target) !== baseReal || path.basename(target) !== folder) {
    await cleanupAncestors();
    throw new StarterError("この名前のフォルダは作れません", "invalid");
  }
  try {
    await fs.mkdir(target); // 再帰なし: すでにあれば (シンボリックリンクを含む) EEXIST で断る。上書きしない
  } catch (e) {
    await cleanupAncestors();
    if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new StarterError(`同じ名前のフォルダ「${folder}」がすでにあります。別の名前にしてください`, "exists");
    throw explainCreateError(e, baseAbs);
  }
  // 作った直後に、実体がそこにあることを確かめる (途中の段の差し替えで、別の場所へ書かない)
  let st: import("node:fs").Stats;
  try {
    st = await fs.lstat(target);
    if (!st.isDirectory() || st.isSymbolicLink() || (await fs.realpath(target)) !== target) {
      throw new StarterError("作ったフォルダの場所が変わっています。作成をやめました", "io");
    }
  } catch (e) {
    // 合わないのは、途中の段がすり替わったとき。その道は、自分が作ったものではない (中身のある) フォルダを指しうるので、
    // 再帰では消さない。空のフォルダだけを消す rmdir にする (自分が作った直後のものなら空)。消せなければ残し、理由に書く
    const removed = await fs.rmdir(target).then(() => true, () => false);
    await cleanupAncestors();
    const err = explainCreateError(e, baseAbs);
    if (!removed) err.message += ` (${displayLocation(target)} は、空でないか自分のものでないため、消さずに残しました)`;
    throw err;
  }
  return { baseDir: baseReal, target, createdAncestors, dev: st.dev, ino: st.ino };
}

/**
 * 途中で失敗したとき: いま作ったフォルダと、いま作った (空の) 既定のフォルダの段だけを消す。
 * 消す前に、その道が今も自分の作ったフォルダか (作った直後に覚えた dev と ino が同じ・リンクでない・実体の道が同じ) を確かめ、違えば消さない
 */
async function discardCreated(c: Created): Promise<void> {
  const st = await fs.lstat(c.target).catch(() => null);
  if (!st) return; // もう無い
  const mine = st.isDirectory() && !st.isSymbolicLink() && st.dev === c.dev && st.ino === c.ino
    && (await fs.realpath(c.target).catch(() => null)) === c.target;
  if (!mine) return; // すり替わっている: ほかのフォルダの中身を消さない
  await fs.rm(c.target, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 }).catch(() => undefined);
  for (const d of c.createdAncestors) {
    try { await fs.rmdir(d); } catch { break; }
  }
}

// ── 名前で新しく作る ─────────────────────────────────────────────────────────

export type CreatePreview =
  | { ok: true; folder: string; displayName: string; location: string }
  | { ok: false; reason: string; location: string; exists?: true };

/** 作る前の確かめ (何も作らない)。どこに作られるかと、作れない理由 */
export async function previewCreate(name: unknown, opts: { baseDir?: string } = {}): Promise<CreatePreview> {
  const baseDir = path.resolve(opts.baseDir ?? resolveWorkspacesBaseDir());
  const bad = await baseDirProblem(baseDir);
  if (bad) return { ok: false, reason: bad, location: displayLocation(baseDir) };
  const r = workspaceFolderName(name);
  if (!r.ok) return { ok: false, reason: r.reason, location: displayLocation(baseDir) };
  const location = displayLocation(path.join(baseDir, r.folder));
  let taken = false;
  try { taken = await nameTaken(baseDir, r.folder); } catch { /* 読めないときは、作るときに分かる */ }
  if (taken) return { ok: false, reason: `同じ名前のフォルダ「${r.folder}」がすでにあります。別の名前にしてください`, location, exists: true };
  return { ok: true, folder: r.folder, displayName: r.displayName, location };
}

export type CreatedWorkspace = { path: string; name: string };

/** 名前で新しいワークスペースを作る (既定のフォルダの直下)。同じ名前があれば断る */
export async function createNamedWorkspace(name: unknown, opts: { baseDir?: string } = {}): Promise<CreatedWorkspace> {
  const r = workspaceFolderName(name);
  if (!r.ok) throw new StarterError(r.reason, "invalid");
  const baseDir = opts.baseDir ?? resolveWorkspacesBaseDir();
  const bad = await baseDirProblem(baseDir);
  if (bad) throw new StarterError(bad, "badBase");
  const key = foldKey(path.resolve(baseDir) + path.sep + r.folder);
  if (pendingNames.has(key)) throw new StarterError(`同じ名前のフォルダ「${r.folder}」を、いま作っています。別の名前にしてください`, "exists");
  pendingNames.add(key);
  try {
    if (await nameTaken(path.resolve(baseDir), r.folder).catch(() => false)) {
      throw new StarterError(`同じ名前のフォルダ「${r.folder}」がすでにあります。別の名前にしてください`, "exists");
    }
    const created = await makeTargetDir(baseDir, r.folder);
    try {
      await initializeWorkspace(created.target, { name: r.displayName });
    } catch (e) {
      await discardCreated(created);
      throw explainCreateError(e, created.target);
    }
    return { path: created.target, name: r.displayName };
  } finally {
    pendingNames.delete(key);
  }
}

// ── 同梱のサンプル ───────────────────────────────────────────────────────────

const SAMPLE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
/** 最初に勧めるサンプル (いちばん揃っている) */
export const RECOMMENDED_SAMPLE = "retail";

export type SampleInfo = { id: string; name: string; recommended: boolean };

/** 同梱のサンプルの一覧。harmony.json があって読めるフォルダだけ (シンボリックリンクは載せない) */
export async function listSamples(examplesDir: string = DEFAULT_EXAMPLES_DIR): Promise<SampleInfo[]> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(examplesDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: SampleInfo[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || !SAMPLE_ID.test(e.name)) continue; // Dirent はリンクを辿らない (リンクは isDirectory() が false)
    const r = await inspectWorkspacePath(path.join(examplesDir, e.name)).catch(() => null);
    if (r?.status !== "ready") continue;
    out.push({ id: e.name, name: r.name ?? e.name, recommended: e.name === RECOMMENDED_SAMPLE });
  }
  out.sort((a, b) => (a.recommended === b.recommended ? a.id.localeCompare(b.id) : a.recommended ? -1 : 1));
  return out;
}

export const NO_SAMPLES_REASON = "このサーバには、同梱のサンプル (examples/) がありません。サンプルを含む配布の image か、リポジトリから起動すると開けます";

/** 写さないもの (サンプルの .gitignore に合わせる): 隠しファイル・下書き・作った物 */
function skipEntry(name: string): boolean {
  return name.startsWith(".") || name === "node_modules" || name === "target" || /\.bak\./.test(name) || /\.(jar|log)$/i.test(name);
}

export const COPY_LIMITS = { files: 5000, bytes: 100 * 1024 * 1024, depth: 20 };

async function copyTree(src: string, dst: string, budget: { files: number; bytes: number }, depth: number): Promise<void> {
  if (depth > COPY_LIMITS.depth) throw new StarterError("サンプルのフォルダが深すぎます", "tooLarge");
  const entries = await fs.readdir(src, { withFileTypes: true });
  for (const e of entries) {
    if (skipEntry(e.name)) continue;
    const from = path.join(src, e.name);
    const to = path.join(dst, e.name);
    if (e.isSymbolicLink()) continue; // 辿らない・写さない
    if (e.isDirectory()) {
      await fs.mkdir(to);
      await copyTree(from, to, budget, depth + 1);
    } else if (e.isFile()) {
      const st = await fs.lstat(from);
      if (!st.isFile()) continue;
      budget.files += 1;
      budget.bytes += st.size;
      if (budget.files > COPY_LIMITS.files || budget.bytes > COPY_LIMITS.bytes) throw new StarterError("サンプルが大きすぎるため、複製をやめました", "tooLarge");
      await fs.copyFile(from, to, fsConstants.COPYFILE_EXCL); // 写し先にあれば上書きしない
    }
    // それ以外 (FIFO・デバイスなど) は写さない
  }
}

// ── 前に作ったサンプルの複製の記録 (サーバの状態のフォルダ。最近使った一覧と同じ場所) ───

type CopyRecord = { sampleId: string; path: string; createdAt: string };
type CopyFile = { version: 1; copies: CopyRecord[] };

function stateDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.DESIGNER_RECENT_FILE?.trim();
  if (override) return path.dirname(path.resolve(override));
  const home = env.HARMONY_HOME?.trim();
  return home ? path.resolve(home) : path.join(os.homedir(), ".harmony");
}
const copiesFile = () => path.join(stateDir(), "sample-copies.json");

async function readCopies(): Promise<CopyFile> {
  try {
    const raw = JSON.parse(await fs.readFile(copiesFile(), "utf-8")) as Partial<CopyFile>;
    const copies = Array.isArray(raw.copies)
      ? raw.copies.filter((c): c is CopyRecord => !!c && typeof c.sampleId === "string" && typeof c.path === "string" && typeof c.createdAt === "string")
      : [];
    return { version: 1, copies };
  } catch {
    return { version: 1, copies: [] };
  }
}

let copiesLock: Promise<unknown> = Promise.resolve();
async function recordCopy(rec: CopyRecord): Promise<void> {
  const run = copiesLock.then(async () => {
    const f = await readCopies();
    f.copies = [...f.copies.filter((c) => c.path !== rec.path), rec].slice(-200);
    const file = copiesFile();
    await fs.mkdir(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmp, JSON.stringify(f, null, 2), "utf-8");
    await fs.rename(tmp, file);
  });
  copiesLock = run.catch(() => undefined);
  await run;
}

export type PreviousCopy = { path: string; folder: string; createdAt: string };

/** そのサンプルの、前に作った複製 (いちばん新しく、いまも開けるもの)。中身は読むだけ */
export async function findPreviousCopy(sampleId: string): Promise<PreviousCopy | null> {
  const { copies } = await readCopies();
  const mine = copies.filter((c) => c.sampleId === sampleId).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  for (const c of mine) {
    const r = await inspectWorkspacePath(c.path).catch(() => null);
    if (r?.status === "ready") return { path: r.path, folder: path.basename(r.path), createdAt: c.createdAt };
  }
  return null;
}

/** サンプルを、既定のフォルダの直下に複製する (<id>、あれば <id>-2 …)。原本は読むだけ */
export async function copySample(sampleId: unknown, opts: { baseDir?: string; examplesDir?: string } = {}): Promise<CreatedWorkspace> {
  const examplesDir = opts.examplesDir ?? DEFAULT_EXAMPLES_DIR;
  const samples = await listSamples(examplesDir);
  if (samples.length === 0) throw new StarterError(NO_SAMPLES_REASON, "noSamples");
  const sample = typeof sampleId === "string" ? samples.find((s) => s.id === sampleId) : undefined;
  if (!sample) throw new StarterError("そのサンプルはありません。一覧から選んでください", "invalid");
  // 原本の場所: 一覧の名前から作る (受け取った文字列を道に使わない)。実体が examples の直下にあることを確かめる
  const examplesReal = await fs.realpath(examplesDir);
  const src = path.join(examplesReal, sample.id);
  const srcStat = await fs.lstat(src);
  if (!srcStat.isDirectory() || srcStat.isSymbolicLink() || path.dirname(await fs.realpath(src)) !== examplesReal) {
    throw new StarterError("そのサンプルは開けません", "invalid");
  }
  const baseDir = path.resolve(opts.baseDir ?? resolveWorkspacesBaseDir());
  const bad = await baseDirProblem(baseDir);
  if (bad) throw new StarterError(bad, "badBase");
  let created: Created | null = null;
  for (let n = 1; n <= 99 && !created; n++) {
    const folder = n === 1 ? sample.id : `${sample.id}-${n}`;
    const key = foldKey(baseDir + path.sep + folder);
    if (pendingNames.has(key)) continue;
    if (await nameTaken(baseDir, folder).catch(() => false)) continue;
    pendingNames.add(key);
    try {
      created = await makeTargetDir(baseDir, folder);
    } catch (e) {
      if (e instanceof StarterError && e.code === "exists") continue; // 同時に作られた: 次の番号へ
      throw e;
    } finally {
      pendingNames.delete(key);
    }
  }
  if (!created) throw new StarterError(`${displayLocation(baseDir)} に「${sample.id}」の複製が多すぎます。使わない複製を片付けてください`, "exists");
  try {
    await copyTree(src, created.target, { files: 0, bytes: 0 }, 0);
    const r = await inspectWorkspacePath(created.target);
    if (r.status !== "ready") throw new StarterError("複製したサンプルを開けませんでした (harmony.json を確かめられません)", "io");
    // 記録できなくても、複製は使える (次に「続きから開く」が出ないだけ)
    await recordCopy({ sampleId: sample.id, path: created.target, createdAt: new Date().toISOString() }).catch(() => undefined);
    return { path: created.target, name: r.name ?? sample.name };
  } catch (e) {
    await discardCreated(created);
    throw explainCreateError(e, created.target);
  }
}

/** test-only */
export const _internals = { stateDir, copiesFile, pendingNames, foldKey };
