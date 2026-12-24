// #1374: editSession__create / editSession__list の resourceType enum を、
// editSessionStore.ts の source of truth (DRAFT_RESOURCE_TYPES) から導出する。
// 旧来 inline 列挙していた enum 配列が drift しやすく、実際 editSession__list 側に
// `page-layout` / `er-layout` / `generic-definition` が漏れて MCP enum と allowlist の
// 範囲が不一致になっていた。本配列 1 箇所の更新で型 / Set / MCP enum が同期する。
import { DRAFT_RESOURCE_TYPES } from "./editSessionStore.js";

// 編集セッションの MCP tool の定義。tools.ts が大きいので分けた (#1611)。tools.ts が `...editSessionTools,` で展開する
export const editSessionTools = [
  // ── 編集セッションを読む MCP tool (#906・#1804) ──────────────────────────────────
  // 作る・直す・保存する道具 (create / update / save など 8 つ) は、#1804 で一覧から外した (mcpRemovedTools.ts)。
  // MCP の接続は要求ごとに切れる (stateless) ため、作った参加者が次の要求で別人になり、直す・保存が必ず断られていた。
  // AI が設計を直すときは、版の確かめつきの道具 (designer__patch_design・置き換えの道具の baseVersion) を使う。
  // 編集中の人がいるかは、書く道具の返りの editing と、この一覧で分かる
  {
    name: "editSession__list",
    description:
      "編集セッション (人が画面で設計を編集している作業コピー) の一覧を返します。resourceType と resourceId で、1 つの設計に絞れます。" +
      "参加者 (participants) の role が Edit の人がいれば、その設計は編集中です (AI が書くと、その人の保存のときに確認が出ます)。AI が設計を直すときは、編集セッションを作らずに designer__patch_design などで直します。",
    inputSchema: {
      type: "object" as const,
      properties: {
        resourceType: {
          type: "string",
          // #1374: editSessionStore.ts の DRAFT_RESOURCE_TYPES (source of truth) を共有。
          // 旧 inline 列挙は editSession__create 側と drift しており、`page-layout` /
          // `er-layout` / `generic-definition` の 3 type が漏れて MCP `editSession__list`
          // から filter できなくなっていた。
          enum: [...DRAFT_RESOURCE_TYPES],
          description: "絞り込み: 設計の種類",
        },
        resourceId: { type: "string", description: "絞り込み: 設計の id (resourceType と一緒に指定)" },
      },
      required: [],
    },
  },
  {
    name: "editSession__fetch_payload",
    description:
      "編集セッションの、いまの作業コピーの中身 (payload) と、何回目の変更か (sequence) を返します。人がまだ保存していない編集の中身を見るときに使います (書き換えはしません)。",
    inputSchema: {
      type: "object" as const,
      properties: {
        editSessionId: { type: "string", description: "編集セッションの id (editSession__list の返りの sessions[].id)" },
      },
      required: ["editSessionId"],
    },
  },
];
