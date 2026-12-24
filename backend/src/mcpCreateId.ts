/**
 * MCP の「作る道具」の ID の扱いをそろえる (#1804)。
 *
 * - 作る道具 (add_screen / add_table / add_process_flow / add_page_layout) は、任意の `id` を受ける。
 *   形の誤り (kebab-case の EntityId でない) と、同じ種類の設計との重なり (一覧の登録と、登録に無い実体のファイルの両方) は、書かずに断る
 * - `id` を渡さないときは、仮の ID で作り、返りに「仮の ID で作ったこと」と、意味のある ID に変える道具 (designer__rename_entity) を出す
 * - 返りは、今までの 1 行の文 (「…を追加しました（ID: …）」) をそのままにして、2 つ目に欄 (id・version・temporaryId・renameWith) を足す
 *   (今の使い方を壊さない。続けて一部だけ直すとき、version をそのまま baseVersion に渡せる)
 *
 * 仕様: docs/spec/mcp-design-access.md「作る道具の ID」
 */
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { assertEntityIdMcp } from "./mcpHelpers.js";
import { listExistingEntityIds, readProject, type TopLevelEntityKind } from "./projectStorage.js";

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 作る道具の種類 → 人が読む名前・harmony.json の登録の欄 */
const KINDS = {
  screen: { label: "画面", registry: "screens" },
  table: { label: "テーブル", registry: "tables" },
  processFlow: { label: "処理フロー", registry: "processFlows" },
  pageLayout: { label: "ページレイアウト", registry: "pageLayouts" },
} as const satisfies Partial<Record<TopLevelEntityKind, { label: string; registry: string }>>;
export type CreateIdKind = keyof typeof KINDS;

/** 引数の id (渡されていなければ undefined)。空文字は「渡していない」とみなす (add_screen の今までの扱いと同じ) */
export function requestedId(a: Record<string, unknown>): string | undefined {
  const v = a.id;
  if (v === undefined || v === null || v === "") return undefined;
  if (typeof v !== "string") throw new McpError(ErrorCode.InvalidParams, "id は文字列 (kebab-case の英小文字・数字・-。例: order-list) で指定してください。省略すると仮の ID で作ります");
  assertEntityIdMcp(v, "id");
  return v;
}

/** 同じ種類に、その ID の設計がすでにあるか (登録と実体のファイルの両方を見る) */
export async function entityIdTaken(root: string, kind: CreateIdKind, id: string): Promise<boolean> {
  const project = await readProject(root).catch(() => null);
  const entities = isRecord(project) && isRecord(project.entities) ? project.entities : {};
  const list = entities[KINDS[kind].registry];
  if (Array.isArray(list) && list.some((e) => isRecord(e) && e.id === id)) return true;
  return (await listExistingEntityIds(kind, root).catch(() => [] as string[])).includes(id);
}

/** 重なりを断る (書く前に呼ぶ。鍵の中で呼べば、同じ ID の同時の 2 件も防げる) */
export async function assertEntityIdFree(root: string, kind: CreateIdKind, id: string): Promise<void> {
  if (await entityIdTaken(root, kind, id)) {
    throw new McpError(ErrorCode.InvalidParams, `${KINDS[kind].label}の ID「${id}」はすでにあります。何も作っていません。別の id にするか、id を省いて仮の ID で作ってください (いまある設計を直すときは、その種類の読む道具で読んでから直します)`);
  }
}

/** 作ったあとの返り: 1 つ目は今までの文 (+ 仮の ID の案内)、2 つ目は欄 */
export function createdResult(text: string, kind: CreateIdKind, id: string, temporary: boolean, extra: Record<string, unknown> = {}) {
  const renameWith = { tool: "designer__rename_entity", args: { entityType: kind, oldId: id, newId: "<意味のある ID>", apply: true } };
  const note = temporary
    ? ` id を渡さなかったので、仮の ID「${id}」で作りました。ファイル名・URL・参照に使われるので、意味のある ID (例: order-list) に変えるときは designer__rename_entity (entityType: "${kind}", oldId: "${id}", newId: "<新しい ID>"。既定は予行、apply: true で実行) を使います。次からは id を渡すと、その ID で作れます。`
    : "";
  return {
    content: [
      { type: "text" as const, text: `${text}${note}` },
      { type: "text" as const, text: JSON.stringify({ created: true, kind, id, temporaryId: temporary, ...extra, ...(temporary ? { renameWith } : {}) }) },
    ],
  };
}
