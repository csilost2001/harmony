// MCP の tool の定義の一覧。分野ごとのファイル (tools*.ts) を、tools/list に出す順に並べる (#1611 で分けた。以前は、このファイルに全部あった)。
// 新しい tool は、分野のファイルに足す。新しい分野は、tools<分野>.ts を作ってここに並べる (資料の検査 scripts/verify/docs-freshness.mjs・scripts/docs/generated.mjs は、tools*.ts をまとめて読む)
import { flowDiagramTools } from "./toolsFlowDiagram.js";
import { screenLayoutTools } from "./toolsScreenLayout.js";
import { designTools } from "./toolsDesign.js";
import { designPartTools } from "./toolsDesignPart.js";
import { designOpsTools } from "./toolsDesignOps.js";
import { reportTools } from "./toolsReport.js";
import { tableTools } from "./toolsTable.js";
import { erTools } from "./toolsEr.js";
import { tabTools } from "./toolsTab.js";
import { processFlowTools } from "./toolsProcessFlow.js";
import { screenItemTools } from "./toolsScreenItem.js";
import { extensionTools } from "./toolsExtension.js";
import { workspaceTools } from "./toolsWorkspace.js";
import { flowEditTools } from "./toolsFlowEdit.js";
import { editSessionTools } from "./toolsEditSession.js";
import { withExpectWorkspaceArg } from "./mcpWorkspace.js";
import { withReplaceArgs } from "./mcpReplaceTools.js";
import { withDeleteArgs } from "./mcpDeleteTools.js";

// 書く道具には、任意の引数 expectWorkspace (書く先の絶対の道。違えば書かずに断る) を、道具の定義から機械的に足す (#1799。mcpWorkspace.ts)。
// 丸ごと置き換える道具には、版の確かめの引数 (baseVersion・overwrite・create) と説明を足す (#1797。mcpReplaceTools.ts)
// 設計を消す道具には、予行・force の引数と説明を足す (#1798。mcpDeleteTools.ts)
export const tools = withExpectWorkspaceArg(withDeleteArgs(withReplaceArgs([
  ...flowDiagramTools,
  ...screenLayoutTools,
  ...designTools,
  // 設計の一部だけを読む・直す (#1800)
  ...designPartTools,
  // 写す・細かい直し・書き出し (#1804)
  ...designOpsTools,
  ...reportTools,
  ...tableTools,
  ...erTools,
  ...tabTools,
  ...processFlowTools,
  ...screenItemTools,
  ...extensionTools,
  // ── ワークスペース管理 (#671) ─────────────────────────────────────
  ...workspaceTools,
  ...flowEditTools,
  // draft__ / lock__ tools 削除済 (Phase 6 #903)
  // 旧 draft__read / draft__update / draft__commit / draft__discard / draft__has / draft__list /
  // lock__acquire / lock__release / lock__forceRelease / lock__get / lock__list は Phase 6 (#903) で削除。
  // 編集セッションは読む道具だけ (作る・直す・保存は #1804 で外した。mcpRemovedTools.ts)
  ...editSessionTools,
])));
