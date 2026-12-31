/**
 * 中身を直す保存が、直していない所の欄の並び・書き方も一緒にそろえたことを知らせる (#1847)。
 *
 * 書く道は 1 つ (writeJSON) で、書くときに欄の並びをスキーマの並びにそろえる (docs/spec/design-file-format.md 2 章)。
 * スキーマと違う並びのファイル (手で書いた・別の道具で作った) は、はじめて中身を変える保存で、ファイル全体の並びが変わる。
 * そのとき、書いた道 (MCP の書く道具の返り・画面の保存の知らせ) に「並びだけの変更も含まれる (N か所)」と、先にそろえる道具の案内を返す。
 * 数え方: いまのファイルを、中身を変えずに今の書き方で書き直したときに、欄の並びが変わる入れ物 (オブジェクト) の数。並びは同じで字下げ・改行だけが違うときは 1 か所。
 */
import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";
import { formatDesignJson } from "./designFileFormat.js";

export interface LayoutOnlyChange { file: string; places: number }

const store = new AsyncLocalStorage<LayoutOnlyChange[]>();

/** run の中で書いたファイルのうち、並びだけの変更も含んだものを集める */
export async function collectLayoutOnlyChanges<T>(run: () => T | Promise<T>): Promise<{ value: T; changes: LayoutOnlyChange[] }> {
  const changes: LayoutOnlyChange[] = [];
  const value = await store.run(changes, async () => run());
  return { value, changes };
}

/** 知らせを集めている呼び出しの中か (外なら、数える手間をかけない) */
export const layoutNoticeWanted = (): boolean => store.getStore() !== undefined;

/** 集めている間なら、覚える (同じファイルは 1 つにまとめる) */
export function noteLayoutOnlyChange(c: LayoutOnlyChange): void {
  const list = store.getStore();
  if (!list) return;
  const hit = list.find((x) => x.file === c.file);
  if (hit) hit.places = Math.max(hit.places, c.places);
  else list.push(c);
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 2 つの値 (中身は同じ) で、欄の並びが違う入れ物の数 */
function keyOrderDiffs(a: unknown, b: unknown): number {
  if (Array.isArray(a) && Array.isArray(b)) return a.reduce((n: number, x, i) => n + keyOrderDiffs(x, b[i]), 0);
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a), kb = Object.keys(b);
    const here = ka.length === kb.length && ka.every((k, i) => k === kb[i]) ? 0 : 1;
    return here + ka.reduce((n, k) => n + (k in b ? keyOrderDiffs(a[k], b[k]) : 0), 0);
  }
  return 0;
}

/**
 * いまのファイル (prevText・読んだ中身 prev) を、中身を変えずに今の書き方で書き直したときに変わる所の数。変わらなければ 0。
 * 数えられないとき (書き方の計算に失敗) も 0 (知らせないだけで、保存は止めない)
 */
export function countLayoutOnlyPlaces(filePath: string, prev: unknown, prevText: string): number {
  try {
    const formatted = formatDesignJson(filePath, prev, prev);
    if (formatted === prevText) return 0;
    const n = keyOrderDiffs(prev, JSON.parse(formatted));
    return n > 0 ? n : 1;
  } catch { return 0; }
}

/** 知らせの文 (root があれば、ワークスペースからの道で書く) */
export function layoutOnlyNotice(changes: readonly LayoutOnlyChange[], root?: string): string {
  const shown = changes.slice(0, 5).map((c) => `${root ? path.relative(root, c.file).split(path.sep).join("/") : c.file} (${c.places} か所)`).join("・");
  const more = changes.length > 5 ? ` ほか ${changes.length - 5} ファイル` : "";
  return `並びだけの変更も含まれます: ${shown}${more}。書いたファイルは、直していない所の欄の並び・書き方も、いまの書き方 (スキーマの並び) にそろいました。` +
    "中身の差分と並びの差分を分けてコミットするには、直す前に designer__format_design_files (コマンドは npm run format:design) で並びだけをそろえてコミットしておきます (いまの変更は、git で並びの差分も一緒に入っています)";
}

/** MCP の結果に、知らせを足す (JSON のオブジェクトなら layoutOnlyChanges の欄、文なら最後の行) */
export function withLayoutOnlyNotice<T>(res: T, changes: readonly LayoutOnlyChange[], root?: string): T {
  const r = res as { isError?: boolean; content?: Array<{ type?: string; text?: unknown }> };
  if (!changes.length || !r || typeof r !== "object" || r.isError || !Array.isArray(r.content)) return res;
  const i = r.content.findIndex((c) => c?.type === "text" && typeof c.text === "string");
  if (i < 0) return res;
  const text = r.content[i].text as string;
  const notice = layoutOnlyNotice(changes, root);
  const files = changes.map((c) => ({ file: root ? path.relative(root, c.file).split(path.sep).join("/") : c.file, places: c.places }));
  let value: unknown;
  try { value = JSON.parse(text); } catch { value = undefined; }
  let next: string;
  if (isObj(value)) next = JSON.stringify({ ...value, layoutOnlyChanges: { notice, files } }, null, text.includes("\n") ? 2 : undefined);
  else if (value !== undefined) return { ...r, content: [...r.content, { type: "text", text: notice }] } as T; // 配列など。形を変えず、知らせは別の欄に
  else next = `${text}\n\n${notice}`;
  const content = [...r.content];
  content[i] = { ...content[i], text: next };
  return { ...r, content } as T;
}
