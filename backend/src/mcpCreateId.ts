/**
 * MCP の「作る道具」の ID の扱いをそろえる (#1804)。
 *
 * - 作る道具 (add_screen / add_table / add_process_flow / add_page_layout) は、任意の `id` を受ける。
 *   形の誤り (kebab-case の EntityId でない) と、同じ種類の設計との重なり (一覧の登録と、登録に無い実体のファイルの両方) は、書かずに断る
 * - `id` を渡さないときは、仮の ID で作り、返りに「仮の ID で作ったこと」と、意味のある ID に変える道具 (designer__rename_entity) を出す
 * - 返りは、今までの 1 行の文 (「…を追加しました（ID: …）」) の後ろに、版 (続けて一部だけ直すときの baseVersion) と案内を足す。
 *   content は 1 つのまま (今の使い方を壊さない)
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

/**
 * 作ったあとの返り: 今までの 1 行の文に、版と (仮の ID のときは) 変える道具の案内を足す。
 * 返りの content は 1 つのまま (今までの使い方の「…（ID: …）」を読む AI・試験を壊さない)
 */
export function createdResult(text: string, kind: CreateIdKind, id: string, temporary: boolean, extra: { version?: string | null; readWith?: string } = {}) {
  const version = extra.version ? ` 版: ${extra.version} (続けて designer__patch_design などで直すときの baseVersion)。` : "";
  const note = temporary
    ? ` id を渡さなかったので、仮の ID「${id}」で作りました。ファイル名・URL・参照に使われるので、意味のある ID (例: order-list) に変えるときは designer__rename_entity (entityType: "${kind}", oldId: "${id}", newId: "<新しい ID>"。既定は予行、apply: true で実行) を使います。次からは id を渡すと、その ID で作れます。`
    : "";
  return { content: [{ type: "text" as const, text: `${text}${version}${note}` }] };
}
