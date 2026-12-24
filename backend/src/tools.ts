// MCP の tool の定義の一覧。分野ごとのファイル (tools*.ts) を、tools/list に出す順に並べる (#1611 で分けた。以前は、このファイルに全部あった)。
// 新しい tool は、分野のファイルに足す。新しい分野は、tools<分野>.ts を作ってここに並べる (資料の検査 scripts/verify/docs-freshness.mjs・scripts/docs/generated.mjs は、tools*.ts をまとめて読む)
import { flowDiagramTools } from "./toolsFlowDiagram.js";
import { screenLayoutTools } from "./toolsScreenLayout.js";
import { designTools } from "./toolsDesign.js";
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

// 書く道具には、任意の引数 expectWorkspace (書く先の id か道。違えば書かずに断る) を、道具の定義から機械的に足す (#1799。mcpWorkspace.ts)
export const tools = withExpectWorkspaceArg([
  ...flowDiagramTools,
  ...screenLayoutTools,
  ...designTools,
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
  // editSession.* API が正規経路。
  ...editSessionTools,
]);
