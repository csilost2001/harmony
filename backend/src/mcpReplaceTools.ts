/**
 * 丸ごと置き換える MCP の道具の一覧と、ほかの書く道具の分け方 (#1797)。tools.ts が読むので、ほかを import しない軽いファイルにした。
 * 確かめの本体は mcpReplaceGuard.ts。仕様: docs/spec/mcp-design-access.md「丸ごと置き換える道具の版の確かめ」
 */
/** 丸ごと置き換える道具と、その設計を 1 件ずつ読み直す道具・その返りの版の欄の名前 (断りの文と説明に出す) */
export const REPLACE_TOOLS = {
  designer__update_table: { versionField: "_version", readTool: "designer__get_table", create: true },
  designer__update_process_flow: { versionField: "_version", readTool: "designer__get_process_flow", create: true },
  designer__set_screen_layout: { versionField: "version", readTool: "designer__get_screen_layout", create: false },
  designer__save_layout_component: { versionField: "versions[<部品の id>]", readTool: "designer__list_layout_components", create: true },
  designer__save_design: { versionField: "_version", readTool: "designer__get_design", create: true },
  designer__save_conventions: { versionField: "_version", readTool: "designer__get_conventions", create: true },
  designer__save_tech_stack: { versionField: "_version", readTool: "designer__get_tech_stack", create: true },
  designer__save_business_flow: { versionField: "version", readTool: "designer__get_business_flow", create: true },
  designer__save_report: { versionField: "version", readTool: "designer__get_report", create: true },
  designer__update_page_layout: { versionField: "_version", readTool: "designer__get_page_layout", create: false },
  designer__save_page_layout: { versionField: "_version", readTool: "designer__get_page_layout", create: true },
  designer__save_er_layout: { versionField: "_version", readTool: "designer__get_er_layout", create: true },
} as const satisfies Record<string, { versionField: string; readTool: string; create: boolean }>;
export type ReplaceToolName = keyof typeof REPLACE_TOOLS;

/**
 * 丸ごと置き換え以外の書く道具の分け方 (版の確かめが要らない理由)。
 * - partial: 一部だけを読んで直して書く (渡すのは直す所だけで、ほかの所を古い中身で上書きしない)
 * - create: 新しく作るだけ (id はサーバが決める・同じ id は断る)
 * - explicit: 予行・overwrite・conflictResolution・取り消しの印などで、置き換えを人や AI が明示して決める
 * - session: 編集セッション (画面と同じ保存の確かめ #1775 を通る)
 * - other: 設計の原本でないもの (記録・タブ・ワークスペース・取り込みの印など)
 */
export type WriteToolClass = "partial" | "create" | "explicit" | "session" | "other";
export const WRITE_TOOL_CLASSES: Record<string, WriteToolClass> = {
  designer__add_screen: "create", designer__update_screen: "partial", designer__remove_screen: "explicit",
  designer__add_edge: "create", designer__remove_edge: "explicit",
  designer__delete_layout_component: "explicit", designer__migrate_layout_components: "explicit", designer__delete_design: "explicit",
  designer__update_convention_entries: "partial", designer__patch_design: "partial", designer__import_ddl: "explicit", designer__import_openapi: "explicit",
  designer__edit_steps: "partial", designer__report_confusion: "other", designer__record_generation: "other",
  designer__add_review_findings: "other", designer__request_approval: "other", designer__restore_version: "explicit", designer__repair_registry: "explicit",
  designer__persist_uuids: "explicit", designer__migrate_schema: "explicit", designer__format_design_files: "explicit", designer__fix_order_overlaps: "explicit", designer__migrate_storage: "explicit", designer__rename_entity: "explicit",
  designer__undo_rename: "explicit", designer__replace_references: "explicit", designer__undo_replace_references: "explicit",
  designer__delete_business_flow: "explicit", designer__delete_report: "explicit",
  designer__add_table: "create", designer__remove_table: "explicit",
  designer__add_page_layout: "create", designer__remove_page_layout: "explicit",
  designer__save_screen: "session", designer__save_all: "session",
  designer__add_process_flow: "create", designer__delete_process_flow: "explicit",
  designer__add_action: "partial", designer__add_step: "partial", designer__update_step: "partial", designer__remove_step: "partial",
  designer__nest_step: "partial", designer__move_step: "partial", designer__set_maturity: "partial", designer__add_step_note: "partial",
  designer__add_response_type_extension: "partial", designer__update_response_type_extension: "partial", designer__delete_response_type_extension: "explicit",
  designer__add_catalog_entry: "partial", designer__remove_catalog_entry: "partial",
  designer__add_marker: "partial", designer__resolve_marker: "partial", designer__remove_marker: "partial",
  designer__apply_rename_mapping: "partial", designer__rename_screen_item: "partial",
  designer__solution_pack: "other", designer__solution_unpack: "explicit",
  designer__add_step_extension: "partial", designer__add_field_type_extension: "partial", designer__add_trigger_extension: "partial",
  designer__add_db_operation_extension: "partial", designer__remove_extension: "explicit",
  designer__workspace_remove: "other", designer__record_scaffold: "other",
  designer__copy_design: "create", designer__update_edge: "partial", designer__move_action: "partial",
  designer__resolve_review_comments: "other", designer__export_design_document: "other",
  designer__update_action: "partial", designer__remove_action: "partial", designer__update_flow_meta: "partial", designer__renumber_step_ids: "partial",
};

/** 置き換える道具の inputSchema に足す引数 */
export function replaceArgsSchema(tool: ReplaceToolName): Record<string, unknown> {
  const { readTool, create, versionField } = REPLACE_TOOLS[tool];
  return {
    baseVersion: { type: "string", description: `読んだときの版 (${readTool} の返りの ${versionField})。既にある設計は、これが無い・いまの版と違うと書かずに断る (ほかの人・AI の変更を消さないため)` },
    overwrite: { type: "boolean", description: "true で、版を確かめずに上書きする (ほかの変更を消してよいと決めたときだけ)" },
    ...(create ? { create: { type: "boolean", description: "true で、新しく作るときだけ書く (同じ id が既にあれば断る)。baseVersion・overwrite とは一緒に使わない" } } : {}),
  };
}

/** 置き換える道具の説明に足す文 */
export function replaceDescription(tool: ReplaceToolName): string {
  const { readTool, create, versionField } = REPLACE_TOOLS[tool];
  return ` 既にある設計を置き換えるときは、${readTool} で読んだ返りの ${versionField} を baseVersion に渡す (無い・いまの版と違うと、書かずに「ほかの変更があります。読み直してください」といまの版を返す。ほかの変更を消してよいと決めたときだけ overwrite: true)。${create ? "新しく作るだけなら create: true (同じ id があれば断る)。" : ""}返りには、書いたあとの version・置き換えたか (replaced)・この書き込みで増えたスキーマ違反と id の重なり・編集中の人がいるか (editing) が出る。`;
}

/** 道具の定義に、版の確かめの引数と説明を足す (tools.ts が一覧を作るときに使う) */
export function withReplaceArgs<T extends { name: string; description?: string; inputSchema: { properties?: Record<string, unknown> } }>(list: T[]): T[] {
  return list.map((t) => {
    if (!(t.name in REPLACE_TOOLS)) return t;
    const name = t.name as ReplaceToolName;
    return { ...t, description: `${t.description ?? ""}${replaceDescription(name)}`, inputSchema: { ...t.inputSchema, properties: { ...(t.inputSchema.properties ?? {}), ...replaceArgsSchema(name) } } };
  });
}
