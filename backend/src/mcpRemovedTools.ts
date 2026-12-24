/**
 * 一覧から外した MCP の道具と、代わりの道具 (#1804)。tools.ts・mcpServer.ts が読むので、ほかを import しない軽いファイルにした。
 * 外した道具の名前で呼ばれたら、「未知のツール」ではなく、外した理由と、次の 1 手 (道具の名前と渡す物) を返して断る (code: UNKNOWN_TOOL)。
 * 断りの文だけを読めば、呼び方を直せるようにする (MCP を使っている別のプロジェクトの AI のため)。渡された引数 (設計の種類と id) が分かれば、
 * それを埋めた引数の形で示す。
 * 仕様: docs/spec/mcp-design-access.md「編集セッションの道具 (一覧から外した)」
 */

/** 編集セッションの道具を外した理由 (共通) */
const EDIT_SESSION_REASON =
  "編集セッションの道具 (作る・直す・保存する) は、MCP では使えないため、一覧から外しました (MCP の接続は要求ごとに切れるので、作った参加者が次の要求では別人になり、直す・保存が必ず断られていました)";

export const REMOVED_TOOLS: Readonly<Record<string, { since: string; reason: string }>> = Object.fromEntries(
  ["create", "attach_as_view", "detach", "set_role", "transfer_edit", "update", "save", "discard"].map((n) => [
    `editSession__${n}`, { since: "#1804", reason: EDIT_SESSION_REASON },
  ]),
);

/** 編集セッションの種類 → 一部だけ直す道具 (designer__get_design_part / patch_design) の kind。無い種類は専用の道具の案内 */
const PART_KIND_OF: Record<string, string> = {
  "screen-item": "screen", screen: "screen", table: "table", "process-flow": "processFlow", "business-flow": "businessFlow", report: "report",
  view: "view", "view-definition": "viewDefinition", sequence: "sequence", "page-layout": "pageLayout", "generic-definition": "genericDefinition", "er-layout": "erLayout",
};
const OTHER_TOOL_OF: Record<string, string> = {
  convention: "規約は designer__get_conventions で読み、designer__update_convention_entries で 1 件ずつ直します (既定は予行、apply: true で保存)",
  flow: "画面フローは、遷移を designer__update_edge (edgeId と直す欄) / designer__add_edge / designer__remove_edge で直します",
  extension: "拡張は designer__get_extension_package で読み、designer__add_step_extension などの拡張の道具で直します",
};

const json = (v: unknown) => JSON.stringify(v);

/** 次の 1 手の文 (設計の種類と id が分かれば、引数を埋める) */
function nextStep(resourceType?: string, resourceId?: string): string {
  if (resourceType && OTHER_TOOL_OF[resourceType]) return `次の 1 手: ${OTHER_TOOL_OF[resourceType]}`;
  const kind = resourceType ? PART_KIND_OF[resourceType] : undefined;
  let target: Record<string, string> = { kind: kind ?? "<設計の種類: table / screen / processFlow など>", id: resourceId ?? "<設計の id>" };
  if (kind === "genericDefinition" && resourceId) {
    const at = resourceId.indexOf("__");
    target = at > 0 ? { kind, definitionKind: resourceId.slice(0, at), id: resourceId.slice(at + 2) } : { kind, definitionKind: "<種類>", id: resourceId };
  }
  if (kind === "erLayout") target = { kind };
  return `次の 1 手: designer__get_design_part ${json({ ...target, path: "<直す場所。例: /columns/[id=col-name]。省くと全体、outline: true で形だけ>" })} で読み、` +
    `返りの version を使って designer__patch_design ${json({ ...target, ops: [{ op: "replace", path: "<直す場所>", value: "<新しい値>" }], baseVersion: "<get_design_part の返りの version>" })} を呼びます (既定は予行。返りの applyWith をそのまま渡すと保存)。` +
    "全体を置き換えるときは、その種類の置き換えの道具 (designer__update_table・designer__set_screen_layout など) に、読む道具の返りの版を baseVersion で渡します。" +
    "人が編集中かは、書く道具の返りの editing と editSession__list で分かります (人の作業コピーの中身は editSession__fetch_payload で読めます)";
}

/**
 * 外した道具なら、断りの文 (外した理由と、次の 1 手)。そうでなければ null。
 * args は呼ばれたときの引数 (resourceType・resourceId があれば使う)。sessionTarget は、編集セッションの id から引いた「種類 id」(あれば)
 */
export function removedToolRefusal(name: string, args: Record<string, unknown> = {}, sessionTarget?: string): string | null {
  const r = REMOVED_TOOLS[name];
  if (!r) return null;
  let rt = typeof args.resourceType === "string" ? args.resourceType : undefined;
  let rid = typeof args.resourceId === "string" ? args.resourceId : undefined;
  if ((!rt || !rid) && sessionTarget) {
    const sp = sessionTarget.indexOf(" ");
    if (sp > 0) { rt = sessionTarget.slice(0, sp); rid = sessionTarget.slice(sp + 1); }
  }
  return `${name} は使えません。${r.reason}。何もしていません。${nextStep(rt, rid)}`;
}
