/**
 * 設計を消す MCP の道具の一覧と、道具の定義に足す引数・説明 (#1798)。tools.ts が読むので、ほかを import しない軽いファイルにした。
 * 確かめの本体は mcpDeleteGuard.ts。仕様: docs/spec/mcp-design-access.md「設計を消す道具と戻す道具」
 *
 * 設計を消す道具は、どれも同じ形で動く:
 * - 既定は予行 (消さない)。消す対象・参照元の一覧 (種類・名前・場所)・編集中の人・戻し方を返す
 * - apply: true で消す。参照元があれば force: true が無い限り断る。編集中の人がいれば断る
 * - 消す前に、いまの内容を保存前の版に残す (残せなかったら消さない)。返りに戻し方 (designer__restore_version と版) を出す
 */

/** 消す道具 → 消す設計の種類 (designer__list_versions / restore_version の resourceType)。delete_design は引数の kind で決まる */
export const DELETE_TOOLS = {
  designer__remove_screen: { resourceTypes: ["screen"] },
  designer__remove_table: { resourceTypes: ["table"] },
  designer__delete_process_flow: { resourceTypes: ["process-flow"] },
  designer__delete_report: { resourceTypes: ["report"] },
  designer__delete_business_flow: { resourceTypes: ["business-flow"] },
  designer__remove_page_layout: { resourceTypes: ["page-layout"] },
  designer__delete_design: { resourceTypes: ["sequence", "view", "view-definition", "generic-definition"] },
  designer__remove_extension: { resourceTypes: ["extension"] },
  designer__delete_response_type_extension: { resourceTypes: ["extension"] },
  designer__delete_layout_component: { resourceTypes: ["layout-component"] },
} as const satisfies Record<string, { resourceTypes: readonly string[] }>;
export type DeleteToolName = keyof typeof DELETE_TOOLS;

/**
 * 名前に delete / remove が付くが、設計 (1 件の設計・拡張・独自部品) を消す道具ではないもの (設計の中の一部を直す道具)。
 * mcpDeleteGuard.test.ts が、道具の一覧と DELETE_TOOLS・ここを突き合わせる (消す道具を足して、どちらにも入れ忘れると落ちる)
 */
export const PART_REMOVAL_TOOLS: Record<string, string> = {
  designer__remove_step: "処理フローの中の工程 1 つ (処理フローの版に残る)",
  designer__remove_action: "処理フローの中のアクション 1 つ (処理フローの版に残る)",
  designer__remove_edge: "画面フローの遷移 1 本 (harmony.json の版に残る)",
  designer__remove_marker: "設計に付けたマーカー 1 つ",
  designer__remove_catalog_entry: "処理フロー・共通のカタログの 1 件 (そのファイルの版に残る)",
};

export function isDeleteTool(name: string): name is DeleteToolName {
  return Object.hasOwn(DELETE_TOOLS, name);
}

/** 消す道具の inputSchema に足す引数 */
export function deleteArgsSchema(): Record<string, unknown> {
  return {
    apply: { type: "boolean", description: "true で消す。既定は予行 (消さずに、参照元・編集中の人・戻し方を返す)" },
    force: { type: "boolean", description: "true で、参照元があっても消す (参照している設計は参照切れになる。参照元を直してから消すのが先)" },
  };
}

/** 消す道具の説明に足す文 */
export const DELETE_DESCRIPTION =
  " 既定は予行で、消さずに、消す対象・参照元の一覧 (種類・名前・場所)・編集中の人・戻し方を返す。apply: true で消す。参照元があると force: true が無い限り消さない。ほかの人・AI が編集中なら消さない。" +
  "消す前に、いまの内容を保存前の版に残す (残せなかったら消さない)。消したあとの返りの restore に、戻す道具 (designer__restore_version) と版 (versionId) が出る。";

/** 道具の定義に、予行・force の引数と説明を足す (tools.ts が一覧を作るときに使う) */
export function withDeleteArgs<T extends { name: string; description?: string; inputSchema: { properties?: Record<string, unknown> } }>(list: T[]): T[] {
  return list.map((t) => {
    if (!isDeleteTool(t.name)) return t;
    const props = { ...(t.inputSchema.properties ?? {}) };
    for (const [k, v] of Object.entries(deleteArgsSchema())) if (!(k in props)) props[k] = v;
    return { ...t, description: `${t.description ?? ""}${DELETE_DESCRIPTION}`, inputSchema: { ...t.inputSchema, properties: props } };
  });
}
