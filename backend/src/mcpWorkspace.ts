/**
 * MCP の接続ごとの作業先 (#1799)。
 *
 * - 接続の URL で作業先を決める (`/mcp?workspace=<絶対の道>`。最近開いた一覧の id も受ける。harmony.json の id は受けない): その接続の読み書き・点検・書き出し・履歴は、すべてその作業先に行く。
 *   ほかの接続の `workspace_open` の影響を受けない。開けないときは、別の作業先へ落とさずに断る (resolveWorkspacePin)
 * - 書く道具の返りに、作業先 (名前と道) を必ず出す (workspaceResultLine)
 * - 書く道具は、任意の `expectWorkspace` (絶対の道か、最近開いた一覧の id) を受け、今の作業先と違えば書かずに断る (checkExpectWorkspace)
 *
 * 書く道具の一覧は、道具の定義から機械的に決める (isWriteTool): 読み取りの許可リストに無く、ワークスペースの管理の道具でないもの。
 * どれも道具を呼ぶ手前の共通の所 (index.ts の接続・mcpServer.ts の振り分け) で使い、道具 1 つずつの handler の中は変えない。
 * 仕様: docs/spec/workspace-multi.md 5.5 / docs/spec/server-security.md「接続の URL で作業先を決める」
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { isReadOnlyTool } from "./security/mcpAccess.js";
import { findByPath, readRecent } from "./recentStore.js";
import { inspectWorkspacePath } from "./workspaceInit.js";
import { getGlobalDefaultPath, getLockdownPath, isLockdown, LOCKDOWN_WORKSPACE_ID, workspaceContextManager, type WorkspacePin } from "./workspaceState.js";

/** 書く道具の引数の名前 */
export const EXPECT_WORKSPACE_ARG = "expectWorkspace";

/** 接続の URL の引数の名前 */
export const WORKSPACE_QUERY = "workspace";

/**
 * 書く道具か (道具の定義から機械的に決める)。
 * 読み取りの許可リスト (READ_ONLY_TOOLS: 読み取り専用の接続でも通す道具) に無いものが書く道具。
 * ワークスペースの管理 (designer__workspace_*) は、作業先の上で動く道具ではないので除く (作業先を選ぶ前から使う)
 * 元はこの 1 つだけ (読み取りの許可リスト)。丸ごと置き換え (REPLACE_TOOLS) と理由つきの分け方 (WRITE_TOOL_CLASSES。mcpReplaceTools.ts) は、
 * この集合を分けたもので、足し忘れ・余りがあると mcpReplaceGuard.test.ts が落ちる
 */
export function isWriteTool(name: string): boolean {
  return !isReadOnlyTool(name) && !name.startsWith("designer__workspace_");
}

/**
 * expectWorkspace の詳しい説明。書く道具の全部 (100 個あまり) に同じ長い文を載せると、道具の一覧が大きくなる (#1805)。
 * 道具ごとの引数の説明は 1 行にし、詳しい説明は、接続したときの案内 (SERVER_INSTRUCTIONS) と designer__get_tool_guide に 1 回だけ書く
 */
export const EXPECT_WORKSPACE_GUIDE =
  "書く道具の任意の引数 expectWorkspace: 書く先のワークスペースの絶対の道 (designer__workspace_status の active.path) か、最近開いた一覧の id (designer__workspace_list の id。harmony.json の id は受けない)。今の作業先と違えば、書かずに断る (code: WORKSPACE_MISMATCH。断りの文に、今の作業先と、書く先の変え方が出る)。2 つの AI・作業フォルダが同じ backend を使うときの取り違えを防ぐ";

const EXPECT_WORKSPACE_SCHEMA = {
  type: "string",
  description: "任意。書く先のワークスペースの絶対の道か一覧の id。違えば書かずに断る",
} as const;

/** 書く道具の inputSchema に `expectWorkspace` を足した一覧を返す (元の定義は変えない) */
export function withExpectWorkspaceArg<T extends { name: string; inputSchema?: unknown }>(list: readonly T[]): T[] {
  return list.map((t) => {
    if (!isWriteTool(t.name)) return t;
    const schema = (t.inputSchema ?? { type: "object" }) as { properties?: Record<string, unknown> };
    if (schema.properties && Object.hasOwn(schema.properties, EXPECT_WORKSPACE_ARG)) return t;
    return { ...t, inputSchema: { ...schema, properties: { ...(schema.properties ?? {}), [EXPECT_WORKSPACE_ARG]: EXPECT_WORKSPACE_SCHEMA } } };
  });
}

/** 同じフォルダか (道の書き方の違い・シンボリックリンクを吸収する) */
export function samePath(a: string, b: string): boolean {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  if (ra === rb) return true;
  try {
    return fs.realpathSync(ra) === fs.realpathSync(rb);
  } catch {
    return false;
  }
}

/** 道として書かれた値か (id は区切りの文字を含まない) */
function looksLikePath(v: string): boolean {
  return v.includes("/") || v.includes("\\") || v.startsWith("~") || v === "." || v === "..";
}

/** harmony.json の meta.id (読めなければ null) */
async function projectIdOf(root: string): Promise<string | null> {
  try {
    const raw = JSON.parse(await fsp.readFile(path.join(root, "harmony.json"), "utf-8")) as { meta?: { id?: unknown } };
    return typeof raw?.meta?.id === "string" ? raw.meta.id : null;
  } catch {
    return null;
  }
}

/** id として受けないもの (harmony.json の meta.id) を書かれたときに挙げる、知っている作業先の道 (最近開いた一覧・いま繋がっている接続の作業先) */
async function knownWorkspacePaths(): Promise<string[]> {
  const out: string[] = [];
  const add = (p: string | null | undefined) => { if (p && !out.some((q) => samePath(q, p))) out.push(path.resolve(p)); };
  if (isLockdown()) {
    add(getLockdownPath());
    return out;
  }
  for (const w of (await readRecent()).workspaces) add(w.path);
  for (const c of workspaceContextManager.getAllContexts()) add(c.activePath);
  add(getGlobalDefaultPath());
  return out;
}

/**
 * id から作業先の道を引く。受ける id は、道ごとに一意なものだけ:
 *  - 最近開いた一覧の id (designer__workspace_list の id。道ごとに作る乱数なので、git の worktree でも重ならない)
 *  - 固定モードでは、固定の id「lockdown」だけ
 * harmony.json の meta.id は受けない: 同じ設計を git の worktree で 2 つの作業フォルダに分けると同じになり、
 * 最近開いた一覧に無い作業先 (URL の道で決めた接続は一覧に足さない) まで含めて見分ける手段が無いため。
 * meta.id を書かれたら、見つかった道を挙げて、道で書くよう断る (1 つしか見つからなくても断る)
 */
export async function resolveWorkspaceId(id: string): Promise<{ path: string } | { error: string }> {
  const metaMatches: string[] = [];
  for (const p of await knownWorkspacePaths()) if ((await projectIdOf(p)) === id) metaMatches.push(p);
  if (isLockdown()) {
    const locked = getLockdownPath();
    if (locked && id === LOCKDOWN_WORKSPACE_ID) return { path: locked };
    if (metaMatches.length) return { error: metaIdWhy(id, metaMatches) };
    return { error: `id「${id}」は、この backend の固定の作業先の id (${LOCKDOWN_WORKSPACE_ID}) ではありません。固定の作業先の絶対の道 (${locked ?? "?"}) か ${LOCKDOWN_WORKSPACE_ID} で書いてください` };
  }
  const entry = (await readRecent()).workspaces.find((w) => w.id === id);
  if (entry) return { path: path.resolve(entry.path) };
  if (metaMatches.length) return { error: metaIdWhy(id, metaMatches) };
  return { error: `id「${id}」は、最近開いた一覧の id (designer__workspace_list の id) にありません。一覧に無い作業フォルダは、絶対の道で書いてください` };
}

const metaIdWhy = (id: string, paths: string[]): string =>
  `「${id}」は harmony.json の id です。harmony.json の id では作業先を決めません (同じ設計を git の worktree などで 2 つの作業フォルダに分けると同じ id になり、取り違えるため)。見つかった作業先: ${paths.join("、")}。絶対の道で書いてください`;

const FIX_HINT = "接続の設定 (.mcp.json などの url) の ?workspace= を、開けるワークスペースの絶対の道に直すか、外してください";

/**
 * 接続の URL から、作業先の決め (pin) を読む。URL に workspace が無ければ undefined (今までどおり、最後に開いた作業先)。
 * 開けたときは path に道、開けないときは pin.error に理由と直し方 (別の作業先へは落とさない)
 */
export async function resolveWorkspacePin(url: string | undefined): Promise<{ pin: WorkspacePin; path: string | null } | undefined> {
  let values: string[];
  try {
    values = new URL(url ?? "/", "http://localhost").searchParams.getAll(WORKSPACE_QUERY);
  } catch {
    return undefined;
  }
  if (values.length === 0) return undefined;
  const fail = (value: string, why: string) => ({ pin: { value, error: `接続の URL の作業先 (?workspace=${value}) を開けません: ${why}。${FIX_HINT}` }, path: null });
  const distinct = [...new Set(values.map((v) => v.trim()))];
  if (distinct.length > 1) return fail(distinct.join(","), "workspace が 2 つ以上あります。1 つだけ書いてください");
  const value = distinct[0];
  if (!value) return fail(value, "値が空です");

  let target: string;
  if (looksLikePath(value)) {
    if (!path.isAbsolute(value)) return fail(value, "道は絶対の道で書いてください (相対の道は、backend の起動した場所によって変わるため)");
    target = path.resolve(value);
  } else {
    const found = await resolveWorkspaceId(value);
    if ("error" in found) return fail(value, found.error);
    target = found.path;
  }

  // 固定モード (DESIGNER_DATA_DIR) では、固定の道と同じものだけ (サーバの守りを弱めない)
  if (isLockdown()) {
    const locked = getLockdownPath();
    if (!locked || !samePath(locked, target)) return fail(value, "この backend は DESIGNER_DATA_DIR で作業先を固定しています。固定の作業先と違う作業先は選べません");
    return { pin: { value }, path: locked };
  }

  // workspace_open と同じ守り: harmony.json のある、準備のできたフォルダだけ (旧形式の項目だけが原因のものは、直せるように通す)
  const inspect = await inspectWorkspacePath(target);
  if (inspect.status === "notFound") return fail(value, `フォルダが見つかりません (${inspect.path})`);
  if (inspect.status === "needsInit") return fail(value, `ワークスペースではありません (harmony.json が無い: ${inspect.path})`);
  if (inspect.status === "invalid" && inspect.unsupportedFormat) return fail(value, inspect.reason);
  if (inspect.status === "invalid" && !inspect.repairable) return fail(value, `ワークスペースの harmony.json が不正です (${inspect.reason})`);
  if (inspect.status !== "ready" && inspect.status !== "invalid") return fail(value, "ワークスペースを開けません");
  return { pin: { value }, path: inspect.path };
}

export interface WorkspaceLabel {
  name: string;
  path: string;
  id: string | null;
}

/** 作業先の名前と id (最近開いた一覧 → harmony.json の名前 → フォルダ名の順) */
export async function describeWorkspace(root: string): Promise<WorkspaceLabel> {
  const abs = path.resolve(root);
  if (isLockdown()) {
    const inspect = await inspectWorkspacePath(abs).catch(() => null);
    return { name: (inspect?.status === "ready" ? inspect.name : null) ?? path.basename(abs), path: abs, id: LOCKDOWN_WORKSPACE_ID };
  }
  const entry = await findByPath(abs).catch(() => null);
  if (entry) return { name: entry.name, path: abs, id: entry.id };
  const inspect = await inspectWorkspacePath(abs).catch(() => null);
  return { name: (inspect?.status === "ready" ? inspect.name : null) ?? path.basename(abs), path: abs, id: null };
}

/** `expectWorkspace` が今の作業先と違えば、断りの文 (書かない)。一致すれば null */
export async function checkExpectWorkspace(expect: unknown, ws: WorkspaceLabel, pinned: boolean): Promise<string | null> {
  if (expect === undefined || expect === null) return null;
  if (typeof expect !== "string" || !expect.trim()) return `書いていません: 引数「${EXPECT_WORKSPACE_ARG}」は、ワークスペースの絶対の道 (文字) で指定してください`;
  const v = expect.trim();
  if (looksLikePath(v)) {
    if (!path.isAbsolute(v)) return `書いていません: ${EXPECT_WORKSPACE_ARG} の道は、絶対の道で書いてください (${v})`;
    if (samePath(v, ws.path)) return null;
  } else {
    const found = await resolveWorkspaceId(v);
    if ("error" in found) return `書いていません: ${EXPECT_WORKSPACE_ARG} の ${found.error}`;
    if (samePath(found.path, ws.path)) return null;
  }
  const how = pinned
    ? "この接続の作業先は、接続の URL の ?workspace= で決まっています。書く先を変えるには、その URL を直してください"
    : "書く先を変えるには designer__workspace_open で開き直すか、接続の URL に ?workspace=<絶対の道> を付けてください (ほかの AI・画面が別のワークスペースを開くと、作業先はそちらへ移ります)";
  return `書いていません: ${EXPECT_WORKSPACE_ARG} (${expect}) が、今の作業先「${ws.name}」(${ws.path}${ws.id ? `、id: ${ws.id}` : ""}) と違います。${how}`;
}

/** 返りの JSON に入れる作業先の印 (設計の中身ではない。_mcpSource と同じ扱い)。書く道具に渡されたら、取り除いて書く */
export const WORKSPACE_RESULT_KEY = "_workspace";

/** 書く道具の返りの JSON に入れる、作業先 */
export function workspaceResultValue(ws: WorkspaceLabel, pinned: boolean): Record<string, unknown> {
  return { name: ws.name, path: ws.path, ...(ws.id ? { id: ws.id } : {}), ...(pinned ? { fromUrl: true } : {}) };
}

/** 文だけを返す書く道具の、最後の行 */
export function workspaceResultLine(ws: WorkspaceLabel, pinned: boolean): string {
  return `作業先: 「${ws.name}」 (${ws.path}${ws.id ? `、id: ${ws.id}` : ""})${pinned ? " — 接続の URL で決めた作業先" : ""}`;
}

type ResultLike = { content?: Array<{ type?: string; text?: unknown }>; isError?: boolean; _meta?: Record<string, unknown>; [k: string]: unknown };

const parseJson = (text: string): { ok: true; value: unknown } | { ok: false } => {
  try { return { ok: true, value: JSON.parse(text) }; } catch { return { ok: false }; }
};

/**
 * 書く道具の返りに、作業先を出す (#1799)。content の数は変えず、どの content も読めるまま (JSON は JSON のまま) にする。content ごとに見る:
 *  - JSON のオブジェクトの content があれば、その最初のものの先頭に `_workspace` (名前・道・id) を入れる
 *    (返りが JSON 1 つの道具・1 つ目 = 文・2 つ目 = JSON (version など) の道具・断りの返りの JSON (reason・currentVersion) のどれも)
 *  - 無ければ、JSON でない最後の文の末尾に「作業先: …」の行を足す (断りの返り (isError) は、末尾の [code: …] を崩さないよう、足さない)
 *  - 複数の content をつないで 1 つの JSON になる返り・JSON の配列だけの返りは、文を変えない
 * どの形でも、結果の `_meta.workspace` にも入れる
 */
export function withWorkspaceInResult<T>(res: T, ws: WorkspaceLabel | null, pinned: boolean): T {
  if (!ws) return res;
  const r = res as ResultLike;
  if (!r || typeof r !== "object" || !Array.isArray(r.content)) return res;
  const value = workspaceResultValue(ws, pinned);
  const meta = { ...(r._meta ?? {}), workspace: value };
  const textIdx = r.content.map((c, i) => (c?.type === "text" && typeof c.text === "string" ? i : -1)).filter((i) => i >= 0);
  if (textIdx.length === 0) return { ...r, _meta: meta } as T;
  const textOf = (i: number): string => r.content![i].text as string;
  // 複数の content をつなぐと 1 つの JSON になる返り (1 つずつでは読めない): 文を変えない
  if (textIdx.length > 1 && textIdx.every((i) => !parseJson(textOf(i)).ok) && parseJson(textIdx.map(textOf).join("")).ok) return { ...r, _meta: meta } as T;
  const content = [...r.content];
  for (const i of textIdx) {
    const parsed = parseJson(textOf(i));
    if (parsed.ok && isPlainObject(parsed.value)) {
      const { [WORKSPACE_RESULT_KEY]: _old, ...rest } = parsed.value;
      const next = { [WORKSPACE_RESULT_KEY]: value, ...rest };
      // 元の書き方 (改行して字下げ / 1 行) をそのまま使う
      content[i] = { ...content[i], text: textOf(i).includes("\n") ? JSON.stringify(next, null, 2) : JSON.stringify(next) };
      return { ...r, content, _meta: meta } as T;
    }
  }
  if (r.isError) return { ...r, _meta: meta } as T;
  const plain = textIdx.filter((i) => !parseJson(textOf(i)).ok);
  if (plain.length === 0) return { ...r, _meta: meta } as T;
  const last = plain[plain.length - 1];
  content[last] = { ...content[last], text: `${textOf(last)}\n${workspaceResultLine(ws, pinned)}` };
  return { ...r, content, _meta: meta } as T;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * 書く道具の引数から、作業先の印 (`_workspace`) を取り除く (返りの JSON をそのまま渡し直されても、設計に混ざらない)。
 * 引数の最上位と、オブジェクトの引数 (definition・payload など) の最上位を見る。取り除くものが無ければ、同じものを返す
 */
export function stripWorkspaceMarker(args: Record<string, unknown>): Record<string, unknown> {
  let changed = false;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args)) {
    if (k === WORKSPACE_RESULT_KEY) { changed = true; continue; }
    if (isPlainObject(v) && Object.hasOwn(v, WORKSPACE_RESULT_KEY)) {
      const { [WORKSPACE_RESULT_KEY]: _drop, ...rest } = v;
      out[k] = rest;
      changed = true;
      continue;
    }
    out[k] = v;
  }
  return changed ? out : args;
}
