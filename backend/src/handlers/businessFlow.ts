/**
 * 業務フロー (スイムレーン) の MCP tool handler。
 *
 * - designer__list_business_flows   一覧 (id / 名前 / レーン数 / 工程数 / 要確認の件数)
 * - designer__get_business_flow     1 件の原本 + 検証結果
 * - designer__save_business_flow    1 件の保存 (構造以外の問題は保存を妨げず、検証結果を返す)
 * - designer__delete_business_flow  1 件の削除
 *
 * 仕様: docs/spec/business-flow.md
 */
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { sanitizeBusinessFlow, validateBusinessFlow, type BusinessFlow } from "@harmony/shared";
import {
  readBusinessFlow, listBusinessFlowsDetailed, writeBusinessFlow, deleteBusinessFlow,
  listExistingEntityIds, readConventions,
} from "../projectStorage.js";
import { wsBridge } from "../wsBridge.js";
import { workspaceContextManager } from "../workspaceState.js";
import { assertEntityIdMcp, type ToolHandler } from "../mcpHelpers.js";
import { validateDocSchema } from "../projectStorageSchema.js";
import { locateEntityFile } from "../fileVersions.js";
import { readFileVersion } from "../writeExpectations.js";
import { assertSameId, guardReplace, inheritIdentity, isRefusal, jsonDone, writeIssues, stripReadMeta } from "../mcpReplaceGuard.js";

const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** 検証に使う参照先 (画面 / 処理フロー / 規約の役割)。読めないものは確認しない */
export async function businessFlowRefs(root: string) {
  const screens = await listExistingEntityIds("screen", root).then((ids) => new Set(ids)).catch(() => undefined);
  const flows = await listExistingEntityIds("processFlow", root).then((ids) => new Set(ids)).catch(() => undefined);
  const roles = await (async () => {
    try {
      const c = (await readConventions(root)) as { role?: Record<string, unknown> } | null;
      return c?.role ? new Set(Object.keys(c.role)) : undefined;
    } catch { return undefined; }
  })();
  return { screens, flows, roles };
}

export const handleBusinessFlowTool: ToolHandler = async (name, args, root, sessionId) => {
  const a = args ?? {};
  const wsId = () => workspaceContextManager.getActivePath(sessionId);

  switch (name) {
    case "designer__list_business_flows": {
      const refs = await businessFlowRefs(root);
      const listed = await listBusinessFlowsDetailed(root);
      const flows = listed.flows.map(sanitizeBusinessFlow) as unknown as BusinessFlow[];
      return json({
        unreadable: listed.unreadable,
        flows: flows.map((f) => ({
          id: f.id, name: f.name, maturity: f.maturity, lanes: f.lanes?.length ?? 0, steps: f.steps?.length ?? 0,
          issues: validateBusinessFlow(f, refs).filter((i) => i.severity !== "info").length,
        })),
      });
    }

    case "designer__get_business_flow": {
      assertEntityIdMcp(a.flowId, "flowId");
      // 版は中身より先に読む (間にほかの書き込みが入っても、版が古い側になり、書くときに安全に断られる。#1797)
      const version = await readFileVersion((await locateEntityFile(root, "business-flow", a.flowId)).absPath);
      const flow = await readBusinessFlow(a.flowId, root);
      if (!flow) throw new McpError(ErrorCode.InvalidParams, `業務フロー「${a.flowId}」が見つかりません`);
      return json({ version, flow, issues: validateBusinessFlow(flow as unknown as BusinessFlow, await businessFlowRefs(root)) });
    }

    case "designer__save_business_flow": {
      assertEntityIdMcp(a.flowId, "flowId");
      if (!isRecord(a.flow) || !Array.isArray(a.flow.lanes) || !Array.isArray(a.flow.steps) || typeof a.flow.name !== "string") {
        throw new McpError(ErrorCode.InvalidParams, "flow は { name, lanes: [], steps: [] } の形で指定してください");
      }
      assertSameId("flowId", a.flowId, "flow.id", a.flow.id);
      const docId: string = a.flowId;
      const incoming: Record<string, unknown> = stripReadMeta({ ...a.flow, id: docId });
      const out = await guardReplace("designer__save_business_flow", root, {
        file: (await locateEntityFile(root, "business-flow", docId)).absPath, label: `業務フロー「${docId}」`,
        session: { resourceType: "business-flow", resourceId: docId }, readArgs: { flowId: docId },
      }, a, async (prev) => {
        // 作成日時と uuid は、渡されなくても元のものを引き継ぐ (#1797)
        inheritIdentity(prev, incoming);
        const written = await writeBusinessFlow(docId, incoming, root);
        return { written, issues: await writeIssues(prev, written, (d) => validateDocSchema("businessFlow", d)) };
      });
      if (isRefusal(out)) return out;
      const saved = out.result.written;
      wsBridge.broadcast({ wsId: wsId(), event: "businessFlowChanged", data: { flowId: a.flowId } });
      const issues = validateBusinessFlow(saved as unknown as BusinessFlow, await businessFlowRefs(root));
      const counts = { error: 0, warning: 0, info: 0 };
      for (const i of issues) counts[i.severity]++;
      return jsonDone({ saved: true, flowId: a.flowId, counts, issues: issues.filter((i) => i.severity !== "info") }, out.fields, out.result.issues);
    }

    case "designer__delete_business_flow": {
      assertEntityIdMcp(a.flowId, "flowId");
      const deleted = await deleteBusinessFlow(a.flowId, root);
      if (deleted) wsBridge.broadcast({ wsId: wsId(), event: "businessFlowChanged", data: { flowId: a.flowId, deleted: true } });
      return json({ deleted });
    }

    default:
      return null;
  }
};
