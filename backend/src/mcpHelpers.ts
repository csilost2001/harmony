/**
 * MCP tool handler 群で共有する helper (#302 以降のリファクタで切り出し)。
 *
 * backend のツール実装がファイルに分散した時 (handlers/*.ts) にも
 * 同じロジックを呼べるよう、クロスカッティングな補助関数をここに集約。
 *
 * #700 R-2: root (per-session active path) と sessionId を引数に追加。
 * LEGACY_CLIENT_ID / no-arg wrapper は削除済み。
 */
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { wsBridge } from "./wsBridge.js";
import { writeProcessFlow } from "./projectStorage.js";
import { assertEntityId, assertLocalId } from "./security/idValidator.js";
import type { ProcessFlowDoc } from "./processFlowEdits.js";

/**
 * MCP handler 用の `assertEntityId` ラッパ — validator が投げる Error を
 * `McpError(InvalidParams)` に rethrow する。各 handler の try/catch boilerplate を
 * 1 行化するために導入 (#1294 I-2 review Nit #1)。
 *
 * 用途は handler 入口の id 検証のみ。WebSocket handler 等 McpError を返したくない
 * 経路では従来通り `assertEntityId` を直接使う。
 *
 * I-7 (#1299) で `assertEntityIdOrUuidMcp` → `assertEntityIdMcp` にリネーム
 * (compat shim 撤廃により EntityId のみ accept)。
 */
/** id の一覧の引数: 配列でも、id 1 つの文字でも受ける (文字 1 つは [その文字] として扱う)。どちらでもなければ undefined (= 指定なし) */
export function stringList(v: unknown): string[] | undefined {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
  return typeof v === "string" ? [v] : undefined;
}

export function assertEntityIdMcp(value: unknown, label: string): asserts value is string {
  try {
    assertEntityId(value, label);
  } catch (e) {
    throw new McpError(ErrorCode.InvalidParams, (e as Error).message);
  }
}

/**
 * MCP handler 用の `assertLocalId` ラッパ (#1332 Codex 9 巡目 M3)。
 *
 * 用途: action/step 系 handler 入口 (`designer__add_step.actionId` /
 * `designer__update_step.stepId` 等) で schema 規範の LocalId を強制する。
 * schema (`schemas/v3/common.v3.schema.json#LocalId`) は kebab-case を要求しているが、
 * 8 巡目までは handler 側が `assertUuid` で UUID v4 を要求しており、tool description
 * (LocalId 案内) と整合していなかった。本 helper で schema 規範に揃える。
 */
export function assertLocalIdMcp(value: unknown, label: string): asserts value is string {
  try {
    assertLocalId(value, label);
  } catch (e) {
    throw new McpError(ErrorCode.InvalidParams, (e as Error).message);
  }
}

/** ProcessFlow を保存してブラウザに変更通知 (#700 R-2: root 必須, #703 R-5: wsId=root で scope) */
export async function saveAndBroadcast(agId: string, ag: ProcessFlowDoc, root: string): Promise<void> {
  // 更新日時は meta.updatedAt (スキーマの置き場所)。トップレベルの updatedAt は、スキーマにない項目なので書かない (あれば取り除く)
  const now = new Date().toISOString();
  const meta = (ag as unknown as { meta?: Record<string, unknown> }).meta;
  if (meta && typeof meta === "object" && !Array.isArray(meta)) { meta.updatedAt = now; delete ag.updatedAt; } else ag.updatedAt = now;
  await writeProcessFlow(agId, ag, root);
  // root が wsId = per-workspace scoping (#703 R-5 A-1)
  wsBridge.broadcast({ wsId: root, event: "processFlowChanged", data: { processFlowId: agId } });
}

/**
 * Tool call の戻り値の共通形。MCP SDK の実際の型は複雑なため、
 * dispatcher との接続を容易にする loose な定義にする。
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type ToolResult = any;

/**
 * 各 handler モジュールの共通 signature: 該当しなければ null を返して dispatcher に次を試させる。
 * #700 R-2: root (per-session active path) と sessionId を追加。
 */
export type ToolHandler = (
  name: string,
  args: Record<string, unknown>,
  root: string,
  sessionId: string,
) => Promise<ToolResult | null>;
