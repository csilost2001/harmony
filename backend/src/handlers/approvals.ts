/**
 * 承認の状態を読む・承認を頼む MCP の道具 (#1857)。
 *
 * - designer__get_approval_status: 承認の状態 (読み取りだけ)
 * - designer__request_approval: 理由をつけて承認を頼む (「承認待ち」にするだけ)
 *
 * 承認と差し戻しは人だけの操作。AI の道具には作らない (ここにも、ほかの道具にも無い。試験 approvalsMcp.test.ts が見張る)。
 * 仕様: docs/spec/mcp-design-access.md・docs/spec/integration-ops.md
 */
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { OPS_ENTITY_KINDS, lastApprovedEvent, lastApprovedHash, STATUS_LABELS, type OpsEntityKind } from "@harmony/shared";
import type { ToolHandler } from "../mcpHelpers.js";
import { findApprovedContent, listApprovals, requestApprovalByAi } from "../ops/service.js";
import { entityFile } from "../ops/entityHash.js";
import { wsBridge } from "../wsBridge.js";

const json = (v: unknown) => ({ content: [{ type: "text" as const, text: JSON.stringify(v, null, 2) }] });
const bad = (m: string) => new McpError(ErrorCode.InvalidParams, m);
const TOOLS = new Set(["designer__get_approval_status", "designer__request_approval"]);
const kindError = (k: unknown) => `kind が正しくありません: ${String(k)} (選べる値: ${OPS_ENTITY_KINDS.join(" / ")})`;

export const handleApprovalTool: ToolHandler = async (name, args, root) => {
  if (!TOOLS.has(name)) return null;
  const a = args ?? {};
  if (a.kind !== undefined && !OPS_ENTITY_KINDS.includes(a.kind as OpsEntityKind)) throw bad(kindError(a.kind));

  if (name === "designer__get_approval_status") {
    if ((a.kind === undefined) !== (a.id === undefined)) throw bad("kind と id は、両方を指定するか、両方を省きます");
    const { rows, problems } = await listApprovals(root);
    const pick = a.kind ? rows.filter((r) => r.kind === a.kind && r.id === a.id) : rows;
    if (a.kind && pick.length === 0) {
      if (!(await entityFile(root, a.kind as OpsEntityKind, String(a.id)).catch(() => null))) throw bad(`設計が見つかりません: ${String(a.kind)} ${String(a.id)}`);
      return json({ items: [{ kind: a.kind, id: a.id, status: "none", statusLabel: STATUS_LABELS.none, hasSnapshot: false, last: null }], problems, note: "承認と差し戻しは人だけの操作です。AI は designer__request_approval で頼めます" });
    }
    const items = [];
    for (const r of pick) {
      const last = r.history.at(-1) ?? null;
      const hash = lastApprovedHash(r);
      const ev = lastApprovedEvent(r);
      const rejected = [...r.history].reverse().find((h) => h.state === "rejected");
      const found = hash ? await findApprovedContent(root, r.kind, r.id, hash).catch(() => null) : null;
      items.push({
        kind: r.kind, id: r.id, name: r.name, status: r.status, statusLabel: STATUS_LABELS[r.status],
        last: last ? { state: last.state, by: last.by, at: last.at, ...(last.note ? { note: last.note } : {}), ...(last.ai ? { ai: true } : {}) } : null,
        approved: ev ? { by: ev.by, at: ev.at } : null,
        ...(r.state === "rejected" && rejected?.note ? { rejectedReason: rejected.note } : {}),
        hasSnapshot: !!found,
      });
    }
    return json({ items, problems, note: "承認と差し戻しは人だけの操作です。AI は designer__request_approval で頼めます" });
  }

  // designer__request_approval
  if (typeof a.id !== "string" || !a.id) throw bad("id (設計の id) を指定してください");
  if (a.kind === undefined) throw bad(kindError(undefined));
  try {
    const row = await requestApprovalByAi(root, { kind: a.kind, id: a.id, reason: a.reason });
    // 人の画面 (ホームの今日やること・連携と運用) に、読み直しを促す
    wsBridge.broadcast({ wsId: root, event: "opsChanged", data: { scope: "approvals" } });
    return json({ ok: true, kind: row.kind, id: row.id, name: row.name, status: row.status, statusLabel: STATUS_LABELS[row.status], reason: row.history.at(-1)?.note, note: "人のホームの「今日やること」に、理由つきで出ました。承認か差し戻しは人が行います" });
  } catch (e) {
    throw bad(e instanceof Error ? e.message : String(e));
  }
};
