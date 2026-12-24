/**
 * 一覧から外した MCP の道具と、代わりの道具 (#1804)。tools.ts・mcpServer.ts が読むので、ほかを import しない軽いファイルにした。
 * 外した道具の名前で呼ばれたら、「未知のツール」ではなく、外した理由と代わりの道具を返して断る (code: UNKNOWN_TOOL)。
 * 断りの文だけを読めば、呼び方を直せるようにする (MCP を使っている別のプロジェクトの AI のため)。
 * 仕様: docs/spec/mcp-design-access.md「一覧から外した道具」
 */

/** 編集セッションの道具を外した理由 (共通) */
const EDIT_SESSION_REASON =
  "編集セッションの道具 (作る・直す・保存する) は、MCP では使えないため、一覧から外しました (MCP の接続は要求ごとに切れるので、作った参加者が次の要求では別人になり、直す・保存が必ず断られていました)";

/** 代わりの道具の案内 (共通) */
const EDIT_SESSION_USE =
  "設計を直すときは、編集セッションを作らずに、designer__get_design_part で直す所を読み、designer__patch_design で直します (返りの version を baseVersion に。既定は予行、apply: true で保存)。" +
  "全体を置き換えるときは、その種類の置き換えの道具 (designer__update_table・designer__set_screen_layout など) に、読む道具の返りの版を baseVersion で渡します。" +
  "人が編集中かは、書く道具の返りの editing と editSession__list で分かります (人の作業コピーの中身は editSession__fetch_payload で読めます)";

export const REMOVED_TOOLS: Readonly<Record<string, { since: string; reason: string; use: string }>> = Object.fromEntries(
  ["create", "attach_as_view", "detach", "set_role", "transfer_edit", "update", "save", "discard"].map((n) => [
    `editSession__${n}`, { since: "#1804", reason: EDIT_SESSION_REASON, use: EDIT_SESSION_USE },
  ]),
);

/** 外した道具なら、断りの文 (外した理由と代わりの道具)。そうでなければ null */
export function removedToolRefusal(name: string): string | null {
  const r = REMOVED_TOOLS[name];
  return r ? `${name} は使えません。${r.reason}。何もしていません。${r.use}` : null;
}
