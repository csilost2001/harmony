/**
 * MCP サーバーの組み立て (tool / resource / prompt のハンドラ)。index.ts の起動処理から分けてあり、試験が実際のプロトコルで接続できる。
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  ReadResourceRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  ErrorCode,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import path from "node:path";
import { wsBridge } from "./wsBridge.js";
import { logInfo } from "./serverLog.js";
import { ensureRecovered } from "./operationJournal.js";
import { assertWorkspaceFormatAt, UnsupportedWorkspaceFormatError } from "./workspaceFormatGuard.js";
import { assertToolAllowed, filterTools, isReadOnlyTool } from "./security/mcpAccess.js";
import { filterToolsByProfile, isInProfile, profileRefusal } from "./security/mcpProfiles.js";
import { briefTool, toolAnnotations, withHint, type DetailMode } from "./mcpToolMeta.js";
import { SERVER_INSTRUCTIONS, getPrompt, listPrompts, listResources, listResourceTemplates, readResource } from "./mcpKnowledge.js";
import { recordAudit } from "./ops/audit.js";
import { describeAiTool, isAiDryRun, isAiNoWrite } from "./ops/auditMap.js";
import { scheduleIssueCheck } from "./ops/issuesWatch.js";
import { tools } from "./tools.js";
import { collectLayoutOnlyChanges, withLayoutOnlyNotice } from "./layoutOnlyChanges.js";
import { ToolTimeoutError, capResponse, classifyError, codeTag, deprecatedDescription, hasCodeTag, maxResponseChars, toolTimeoutMs, validateArgs, withDeprecationNotice, withTimeout, type ErrorCodeName, type GuardTool } from "./mcpGuard.js";
import {
  WorkspacePinError,
  WorkspaceUnsetError,
  workspaceContextManager,
} from "./workspaceState.js";
import { EXPECT_WORKSPACE_ARG, checkExpectWorkspace, describeWorkspace, isWriteTool, samePath, stripWorkspaceMarker, withWorkspaceInResult, workspaceResultLine } from "./mcpWorkspace.js";

/** 並びの知らせ (#1847) を付けない道具: 並び・書き方をそろえる道具と、保存の形を移す道具 (並びが変わるのが目的) */
const LAYOUT_NOTICE_EXCLUDED = /^designer__(format_design_files|migrate_schema|migrate_storage|migrate_layout_components|fix_order_overlaps)$/;

/** ログに残す失敗の要約 (先頭 120 文字。接頭辞・id や数字の違いで別の失敗にならないよう、集計側で正規化する) */
function errorSummary(v: unknown): string {
  return String(v ?? "").replace(/^MCP error -?\d+: /, "").replace(/^エラー: /, "").replace(/\s+/g, " ").slice(0, 120);
}

// 機能領域別 MCP tool handler (#1144 Phase-1: index.ts 1830 → ~200 LOC に分離)。
// 各 handler は ToolHandler signature (name/args/root/sessionId) を実装し、該当 tool は処理し、
// それ以外は null を返して dispatcher に次の handler を試させる。
import { handleMarkerTool } from "./handlers/marker.js";
import { handleProcessFlowTool } from "./handlers/processFlow.js";
import { handleScreenTool } from "./handlers/screen.js";
import { handleEdgeTool } from "./handlers/edge.js";
import { handleTableTool } from "./handlers/table.js";
import { handlePageLayoutTool } from "./handlers/pageLayout.js";
import { handleExportTool } from "./handlers/export.js";
import { handleTabTool } from "./handlers/tab.js";
import { handleScreenItemTool } from "./handlers/screenItem.js";
import { handleLayoutTool } from "./handlers/layout.js";
import { handleBusinessFlowTool } from "./handlers/businessFlow.js";
import { handleDesignTool } from "./handlers/design.js";
import { handleDesignKindsTool } from "./handlers/designKinds.js";
import { handleDesignPartTool } from "./handlers/designPart.js";
import { handleDesignCopyTool } from "./handlers/designCopy.js";
import { handleDesignOpsTool } from "./handlers/designOps.js";
import { handleApprovalTool } from "./handlers/approvals.js";
import { handleDesignInsightTool, toolGuide } from "./handlers/designInsight.js";
import { handleFlowBatchTool } from "./handlers/flowBatch.js";
import { handleFlowEditTool } from "./handlers/flowEdit.js";
import { handleReportTool } from "./handlers/report.js";
import { handleWorkspaceTool } from "./handlers/workspace.js";
import { checkForUpdateCached } from "./ops/versionInfo.js";
import { handleEditSessionTool } from "./handlers/editSession.js";
import { guardDelete } from "./mcpDeleteGuard.js";
import { removedToolRefusal } from "./mcpRemovedTools.js";
import { withDryRunNotice } from "./mcpDryRunNotice.js";


// MCPサーバーのファクトリ (#302, #700 R-2): HTTP リクエスト毎に fresh な Server インスタンスを
// 作成することで、複数クライアントが同時接続しても互いの initialize 状態と干渉しない
// (Server.connect(transport) は 1:1 関係、1 Server を複数 transport に share はできないため)
// sessionId を受け取り、workspaceContextManager に connect して per-session active を解決する。
export interface McpServerOptions {
  /** 環境変数に関わらず、読み取り専用にする (`/mcp-readonly` の入口。顧客のレビュー用など、書き込みが絶対にできない接続) */
  forceReadonly?: boolean;
}

export function createMcpServer(sessionId: string, profiles: readonly string[] = [], detail: DetailMode = "full", options: McpServerOptions = {}): Server {
  // 読み取り専用の入口は、環境変数が full でも、読み取り専用として振る舞う (プロファイルや環境変数で緩められない)
  // 加えて、ワークスペースの切り替え (workspace_open / workspace_close) も使わせない: 設計は変えないが、最近開いた一覧・ほかの画面への通知という共有の状態を変えるため。
  // 作業するワークスペースは、接続の側 (固定モード DESIGNER_DATA_DIR か、画面で開いているもの) で決まる
  const mcpEnv: NodeJS.ProcessEnv = options.forceReadonly
    ? { ...process.env, HARMONY_MCP_MODE: "readonly", HARMONY_MCP_DENY: [process.env.HARMONY_MCP_DENY, "workspace_open", "workspace_close"].filter(Boolean).join(",") }
    : process.env;
  const server = new Server(
    { name: "harmony-mcp", version: "0.1.0" },
    { capabilities: { tools: {}, resources: {}, prompts: {} }, instructions: SERVER_INSTRUCTIONS }
  );

  // ツール一覧 (権限で使えないもの・選んだプロファイルに入らないものは出さない)
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    // 注釈 (読み取り専用・破壊的・冪等) を付ける。brief のときは説明を短くする (詳細は designer__get_tool_guide)
    // 廃止予定の tool は、説明の先頭に印を付ける (deprecated の欄そのものは、一覧に出さない)
    const visible = filterToolsByProfile(filterTools(tools, mcpEnv), profiles).map((t) => {
      const { deprecated, ...rest } = t as GuardTool;
      return { ...rest, ...(deprecated ? { description: deprecatedDescription(t as GuardTool) } : {}), annotations: toolAnnotations(t.name) };
    });
    return { tools: detail === "brief" ? visible.map(briefTool) : visible };
  });

  // 資料 (Resources) と手順 (Prompts): 読み取り専用。仕様: docs/spec/server-security.md
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: listResources() }));
  server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({ resourceTemplates: listResourceTemplates() }));
  server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
    let root: string | null = null;
    try { root = workspaceContextManager.requireActivePath(sessionId); } catch (e) {
      // 接続の URL の作業先を開けない (#1799): 設計の資料 (harmony://project/…) は、別の作業先へ落とさずに断る
      if (e instanceof WorkspacePinError && request.params.uri.startsWith("harmony://project/")) {
        throw new McpError(ErrorCode.InvalidParams, `${e.message}${codeTag("WORKSPACE_UNAVAILABLE", "resources/read")}`);
      }
      /* ワークスペース未選択。project/context だけが使う */
    }
    // 設計全体の要約は tool (designer__get_project_context) と同じ内容なので、tool と同じ権限・プロファイルで守る
    if (request.params.uri === "harmony://project/context") {
      assertToolAllowed("designer__get_project_context", mcpEnv);
      if (!isInProfile("designer__get_project_context", profiles)) throw new McpError(ErrorCode.InvalidRequest, "この接続のプロファイルでは、設計全体の要約は読めません");
    }
    // 設計書の章も、tool (designer__get_design_document) と同じ権限・プロファイルで守る
    if (request.params.uri.startsWith("harmony://project/document/")) {
      assertToolAllowed("designer__get_design_document", mcpEnv);
      if (!isInProfile("designer__get_design_document", profiles)) throw new McpError(ErrorCode.InvalidRequest, "この接続のプロファイルでは、設計書の章は読めません");
    }
    // この版が知らない保存の形のワークスペースの設計は読まない (#1828)
    if (root && request.params.uri.startsWith("harmony://project/")) {
      try { await assertWorkspaceFormatAt(root); } catch (e) {
        if (e instanceof UnsupportedWorkspaceFormatError) throw new McpError(ErrorCode.InvalidParams, `${e.message}${codeTag("WORKSPACE_FORMAT_UNSUPPORTED", "resources/read")}`);
        throw e;
      }
    }
    return readResource(request.params.uri, root, undefined, maxResponseChars(mcpEnv));
  });
  server.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts: listPrompts() }));
  server.setRequestHandler(GetPromptRequestSchema, async (request) => getPrompt(request.params.name, request.params.arguments));

  // ツール呼び出し (#1144 Phase-1: ハンドラ群を機能領域別に handlers/*.ts へ分離。
  // index.ts はディスパッチャと共通エラーハンドリングのみを担う)。
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params;
    const startedAt = Date.now();
    let argRecord = (args ?? {}) as Record<string, unknown>;
    // 接続の URL (?workspace=) で作業先を決めた接続か (#1799)
    const pin = workspaceContextManager.getPin(sessionId);
    // MCP tool 内で resolveRoot を呼ぶために sessionId を使う (#700 R-2)
    const mcpRoot = (): string => workspaceContextManager.requireActivePath(sessionId);
    const toolDef = tools.find((t) => t.name === name) as GuardTool | undefined;
    // 失敗の文の末尾に、安定した code を付ける (文面が変わっても、AI が code で分岐できる)
    const tagged = (text: string, code: ErrorCodeName): string => (hasCodeTag(text) ? text : `${text}${codeTag(code, name)}`);
    const tagResult = <T,>(res: T): T => {
      const r = res as { isError?: boolean; content?: Array<{ type?: string; text?: unknown }> };
      if (!r?.isError || !Array.isArray(r.content) || typeof r.content[0]?.text !== "string") return res;
      const first = r.content[0].text;
      return { ...r, content: [{ ...r.content[0], text: tagged(first, classifyError(first)) }, ...r.content.slice(1)] } as T;
    };

    // 接続の設定 (権限・プロファイル) で断ったかどうか。断った場所でしか分からないので、ここで覚える (code は NOT_ALLOWED)
    let checkingAccess = true;
    // 一覧から外した道具 (#1804): 「未知のツール」でなく、外した理由と代わりの道具を返す (断りの文だけで呼び方を直せるように)
    const removed = removedToolRefusal(name, argRecord, typeof argRecord.editSessionId === "string" ? wsBridge.describeEditSession(sessionId, argRecord.editSessionId) : undefined);
    if (removed) {
      logInfo("mcp", "tool", { tool: name.slice(0, 80), ok: false, ms: Date.now() - startedAt, error: errorSummary(removed) });
      return { content: [{ type: "text" as const, text: tagged(`エラー: ${removed}`, "UNKNOWN_TOOL") }], isError: true };
    }
    try {
      // 読み取り専用・拒否リストの設定 (HARMONY_MCP_MODE / HARMONY_MCP_DENY) で使えない tool は、ここで拒否する (断った呼び出しも、集計に残る)
      assertToolAllowed(name, mcpEnv, argRecord);
      const refusal = profileRefusal(name, argRecord, profiles);
      if (refusal) throw new McpError(ErrorCode.InvalidRequest, refusal);
      if (!isInProfile(name, profiles)) {
        throw new McpError(ErrorCode.InvalidRequest, `${name} は、この接続のプロファイル (${profiles.join(", ")}) では使えません。全部使うには、接続の URL の ?profile= を外してください`);
      }
      // tool の詳細は、この接続で使える tool (拒否・読み取り専用の入口で使えないものを除く) だけを出す。ワークスペースがなくても使える
      checkingAccess = false;
      // 引数の「無い・型が違う」は、どの tool でも同じ形の文で断る (handler に渡す前)。知らない tool は、下の「未知のツール」に任せる
      if (toolDef) {
        const problem = validateArgs(toolDef, argRecord);
        if (problem) throw new McpError(ErrorCode.InvalidParams, problem);
      }
      if (name === "designer__get_tool_guide") {
        const res = toolGuide(argRecord, mcpEnv);
        logInfo("mcp", "tool", { tool: name, ok: true, ms: Date.now() - startedAt });
        return res;
      }
      // この Harmony 自身の更新の確認 (GitHub への読み取りの問い合わせ)。ワークスペースがなくても使える
      if (name === "designer__check_harmony_update") {
        const res = { content: [{ type: "text" as const, text: JSON.stringify(await checkForUpdateCached(), null, 2) }] };
        logInfo("mcp", "tool", { tool: name, ok: true, ms: Date.now() - startedAt });
        return res;
      }
      // ワークスペースの管理 tool (一覧・状態・開く・調べる・閉じる・外す) は、ワークスペースが選ばれていなくても使える
      // (未選択の状態から開くための tool なので、下の「ワークスペースのパスを先に求める」処理の前で返す)
      if (name.startsWith("designer__workspace_")) {
        // 接続の URL で作業先を決めた接続は、作業先を切り替えない (#1799)。ほかの接続の作業先・最後に開いた作業先も変えない
        const pinned = pinnedWorkspaceTool(name, argRecord, pin, workspaceContextManager.getActivePath(sessionId));
        if (pinned) {
          logInfo("mcp", "tool", { tool: name.slice(0, 80), ok: !pinned.isError, ms: Date.now() - startedAt });
          return pinned;
        }
        const res = withPinInfo(name, await handleWorkspaceTool(name, argRecord, "", sessionId), pin);
        if (res !== null && res !== undefined) {
          // 開いたワークスペースで、前回、複数ファイルの操作の途中で止まっていれば元へ戻す (下の通常の経路と同じ)
          if (name === "designer__workspace_open" && !(res as { isError?: boolean }).isError) {
            const opened = workspaceContextManager.getActivePath(sessionId);
            if (opened) await ensureRecovered(opened);
          }
          // 監査の記録と opsChanged は、ここでは出さない: ワークスペースの切り替え・一覧・状態は設計の変更ではなく、
          // 下の経路の記録は「作業先のワークスペースの設計への書き込み」を残すためのもの (切り替え前の作業先に記録されてしまう)。
          // 切り替え自体は workspace.changed の broadcast で画面へ知らせる。
          const failed = !!(res as { isError?: boolean }).isError;
          logInfo("mcp", "tool", { tool: name.slice(0, 80), ok: !failed, ms: Date.now() - startedAt, ...(failed ? { error: errorSummary((res as { content?: Array<{ text?: unknown }> }).content?.[0]?.text) } : {}) });
          return tagResult(res);
        }
      }
      // 各 handler は該当しなければ null を返し、次の handler に委譲される。
      // 並び順は元 index.ts の switch 文と一致 (機能領域順、editSession は最後)。
      // #700 R-2: root と sessionId を pass-through する。
      // root は eager に解決される (workspace 未選択時は WorkspaceUnsetError、
      // 下の catch で McpError に変換)。
      const root = mcpRoot();
      // この版が知らない保存の形のワークスペースは、読みも書きもしない (開いているあいだに外で印が変わったときも、次の呼び出しで知らせる。#1828)
      await assertWorkspaceFormatAt(root);
      // 書く道具: 作業先 (名前と道) を返りに必ず出す。expectWorkspace (任意) が今の作業先と違えば、書かずに断る (#1799)
      const writeTool = isWriteTool(name);
      const workspace = writeTool ? await describeWorkspace(root) : null;
      if (workspace) {
        const mismatch = await checkExpectWorkspace(argRecord[EXPECT_WORKSPACE_ARG], workspace, !!pin);
        if (mismatch) {
          logInfo("mcp", "tool", { tool: name.slice(0, 80), ok: false, ms: Date.now() - startedAt, error: errorSummary(mismatch) });
          return { content: [{ type: "text" as const, text: tagged(`エラー: ${mismatch} (${workspaceResultLine(workspace, !!pin)})`, "WORKSPACE_MISMATCH") }], isError: true };
        }
        // 確かめ終えた引数と、返りの JSON の作業先の印 (_workspace) は、handler に渡さない (handler が引数をそのまま設計へ書く道具でも、設計に混ざらない)
        if (Object.hasOwn(argRecord, EXPECT_WORKSPACE_ARG)) {
          const { [EXPECT_WORKSPACE_ARG]: _checked, ...rest } = argRecord;
          argRecord = rest;
        }
        argRecord = stripWorkspaceMarker(argRecord);
      }
      await ensureRecovered(root); // 前回、複数ファイルの操作の途中で止まっていれば、元へ戻す
      const dispatchers = [
        handleMarkerTool,
        handleProcessFlowTool,
        handleScreenTool,
        handleEdgeTool,
        handleTableTool,
        handlePageLayoutTool,
        handleExportTool,
        handleTabTool,
        handleScreenItemTool,
        handleLayoutTool,
        handleBusinessFlowTool,
        handleDesignTool,
        handleDesignKindsTool,
        handleDesignPartTool,
        handleDesignCopyTool,
        handleDesignOpsTool,
        handleApprovalTool,
        handleDesignInsightTool,
        handleFlowBatchTool,
        handleFlowEditTool,
        handleReportTool,
        handleWorkspaceTool,
        handleEditSessionTool,
      ];
      // 編集セッションの tool は、引数が編集セッションの id だけ。実行の前に (保存で閉じる前に)、どの設計の編集かを引いておく
      const sessionTarget = /^editSession__/.test(name) && typeof argRecord.editSessionId === "string" ? wsBridge.describeEditSession(sessionId, argRecord.editSessionId) : undefined;
      // 作業先 (root) は、呼び出しの最初に決めたものを最後まで使う。実行中に画面でワークスペースを切り替えても、この呼び出しの読み書きは、始めたときのワークスペースのまま
      const timeoutMs = toolTimeoutMs(mcpEnv);
      // AI の書き込みの tool は、監査ログに残す (失敗した呼び出しは、残さない。isError の結果も除く)
      const hasApply = "apply" in ((toolDef?.inputSchema as { properties?: Record<string, unknown> } | undefined)?.properties ?? {});
      const dryRun = isAiDryRun(argRecord, hasApply);
      const recordWrite = (result: unknown): void => {
        if (isReadOnlyTool(name) || (result as { isError?: boolean }).isError || /^(editSession__(list|fetch)|designer__(list|get|find|check|export|generate|analyze)_|designer__report_confusion$)/.test(name)) return;
        const resultText = (result as { content?: Array<{ text?: unknown }> }).content?.map((x) => (typeof x.text === "string" ? x.text : "")).join("\n") ?? "";
        if (dryRun || isAiNoWrite(name, argRecord, resultText)) return;
        const d = describeAiTool(name, argRecord, resultText, sessionTarget);
        void recordAudit(root, { actor: "AI", action: `AI が ${name.replace(/^designer__/, "")} を実行した`, ...d, via: "ai" });
        scheduleIssueCheck(root);
        wsBridge.broadcast({ wsId: root, event: "opsChanged", data: { scope: "ai" } });
      };
      // 設計を消す道具: 既定は予行。参照元・編集中の人を確かめ、消す前に、いまの内容を保存前の版に残す (#1798。mcpDeleteGuard.ts)
      const deleteGuard = await guardDelete(name, argRecord, root);
      if (deleteGuard?.kind === "return") {
        const res = withDryRunNotice(withWorkspaceInResult(tagResult(deleteGuard.result), workspace, !!pin), dryRun) as typeof deleteGuard.result;
        // 予行・断り・消すものが無い、のどれか (書いていない)。監査ログには残さない
        logInfo("mcp", "tool", { tool: name.slice(0, 80), ok: !deleteGuard.result.isError, ms: Date.now() - startedAt, ...(deleteGuard.result.isError ? { error: errorSummary(deleteGuard.result.content[0]?.text) } : {}) });
        return res;
      }
      for (const handler of dispatchers) {
        // 中身を直す書き込みが、直していない所の欄の並びもそろえたら、返りで知らせる (#1847)。並びをそろえる・形を移す道具そのものは除く
        const layoutNotice = !LAYOUT_NOTICE_EXCLUDED.test(name);
        const pending = (layoutNotice
          ? collectLayoutOnlyChanges(() => handler(name, argRecord, root, sessionId)).then(({ value, changes }) => (value === null || value === undefined ? value : withLayoutOnlyNotice(value, changes, root)))
          : Promise.resolve(handler(name, argRecord, root, sessionId)))
          .then((r) => (deleteGuard?.kind === "proceed" && r !== null && r !== undefined ? deleteGuard.after(r) as typeof r : r));
        let raw: Awaited<typeof pending>;
        try {
          raw = await withTimeout(pending, timeoutMs, name);
        } catch (e) {
          // 時間切れで待つのをやめても、handler は裏で続く。あとで書き込みが済んだら、監査ログと画面への知らせは残す (変更の記録から漏らさない)
          if (e instanceof ToolTimeoutError) {
            void pending.then((late) => {
              if (late === null || late === undefined) return;
              recordWrite(late);
              logInfo("mcp", "tool-late", { tool: name.slice(0, 80), ok: !(late as { isError?: boolean }).isError, ms: Date.now() - startedAt });
            }).catch((lateErr: unknown) => { logInfo("mcp", "tool-late", { tool: name.slice(0, 80), ok: false, ms: Date.now() - startedAt, error: errorSummary(lateErr instanceof Error ? lateErr.message : lateErr) }); });
          }
          throw e;
        }
        if (raw !== null && raw !== undefined) {
          const result = withDryRunNotice(withWorkspaceInResult(tagResult(withDeprecationNotice(toolDef, capResponse(toolDef, name, raw, maxResponseChars(mcpEnv)))), workspace, !!pin), dryRun) as typeof raw;
          recordWrite(raw);
          // どの tool がよく失敗するか・遅いかを後で集計できるよう、呼び出しを 1 行残す (引数・結果は残さない。npm run mcp:report)
          const failed = !!(result as { isError?: boolean }).isError;
          logInfo("mcp", "tool", { tool: name.slice(0, 80), ok: !failed, ms: Date.now() - startedAt, ...(failed ? { error: errorSummary((result as { content?: Array<{ text?: unknown }> }).content?.[0]?.text) } : {}) });
          return result;
        }
      }
      throw new McpError(ErrorCode.MethodNotFound, `未知のツール: ${name}`);
    } catch (err) {
      logInfo("mcp", "tool", { tool: name.slice(0, 80), ok: false, ms: Date.now() - startedAt, error: errorSummary(err instanceof Error ? err.message : err) });
      // 接続の URL の作業先を開けない (#1799): 別の作業先へ落とさずに断る。直し方は文に入っている
      if (err instanceof WorkspacePinError) {
        const unavailable = new McpError(ErrorCode.InvalidParams, "", { code: "WORKSPACE_UNAVAILABLE", tool: name });
        unavailable.message = tagged(err.message, "WORKSPACE_UNAVAILABLE");
        throw unavailable;
      }
      if (err instanceof UnsupportedWorkspaceFormatError) {
        return { content: [{ type: "text", text: tagged(`エラー: ${err.message}`, "WORKSPACE_FORMAT_UNSUPPORTED") }], isError: true };
      }
      if (err instanceof WorkspaceUnsetError) {
        const unset = new McpError(ErrorCode.InvalidParams, "", { code: "WORKSPACE_UNSET", tool: name });
        unset.message = tagged(`${err.message} (designer__workspace_list で探し、designer__workspace_open で開いてください)`, "WORKSPACE_UNSET");
        throw unset;
      }
      if (err instanceof ToolTimeoutError) {
        return { content: [{ type: "text", text: tagged(`エラー: ${err.message}`, "TIMEOUT") }], isError: true };
      }
      if (err instanceof McpError) {
        // 「直し方」と code を添えて投げ直す (McpError の文には "MCP error -32602: " が付くので、外してから)
        const plain = err.message.replace(/^MCP error -?\d+: /, "");
        const code: ErrorCodeName = checkingAccess ? "NOT_ALLOWED" : classifyError(plain, err.code);
        // 同じ McpError の文を書き換えて投げ直す。接頭辞 ("MCP error -32602: ") は付けない: 文はそのまま AI のクライアントへ送られ、クライアントの側が接頭辞を付けるので、ここで付けると二重になる
        err.message = tagged(withHint(plain), code);
        (err as { data?: unknown }).data = { ...(err.data && typeof err.data === "object" ? err.data : {}), code, tool: name };
        throw err;
      }
      const message = err instanceof Error ? err.message : String(err);
      return {
        content: [{ type: "text", text: tagged(`エラー: ${withHint(message)}`, classifyError(message)) }],
        isError: true,
      };
    }
  });

  return server;
}

type TextResult = { content?: Array<{ type?: string; text?: unknown }>; isError?: boolean; [k: string]: unknown };
type Pin = ReturnType<typeof workspaceContextManager.getPin>;

/**
 * 接続の URL で作業先を決めた接続の、作業先の切り替え (#1799)。
 * - workspace_open: 同じ作業先なら、何もせずに成功を返す (最近開いた一覧・最後に開いた作業先は変えない)。違えば断る
 * - workspace_close: 断る (閉じると、最後に開いた作業先 = ほかの接続の既定を外すことがあるため)
 * 作業先を開けない接続 (pin.error) は、open / close とも断る。そのほかの道具 (一覧・状態・調べる・外す) は handler に任せる (null)
 */
function pinnedWorkspaceTool(name: string, args: Record<string, unknown>, pin: Pin, activePath: string | null): TextResult | null {
  if (!pin || (name !== "designer__workspace_open" && name !== "designer__workspace_close")) return null;
  const refuse = (text: string, code: ErrorCodeName): TextResult => ({ content: [{ type: "text", text: `エラー: ${text}${codeTag(code, name)}` }], isError: true });
  if (pin.error) return refuse(pin.error, "WORKSPACE_UNAVAILABLE");
  const how = "別の作業先で作業するには、接続の設定 (.mcp.json などの url) の ?workspace= を変えるか、別の url (?workspace= 違い) の接続を足してください。?workspace= を外すと、今までどおり workspace_open で切り替える使い方になります";
  if (name === "designer__workspace_close") {
    return refuse(`この接続の作業先は、接続の URL の ?workspace=${pin.value} で決まっているので、閉じられません (ほかの接続の作業先も変えていません)。${how}`, "WORKSPACE_PINNED");
  }
  const target = typeof args.path === "string" ? args.path : null;
  if (activePath && target && path.isAbsolute(target) && samePath(target, activePath) && args.init !== true) {
    return { content: [{ type: "text", text: `この接続の作業先は、接続の URL で「${activePath}」に決まっています。開き直しはしていません (最近開いた一覧・ほかの接続の作業先は変えていません)` }] };
  }
  return refuse(`この接続の作業先は、接続の URL の ?workspace=${pin.value} で「${activePath ?? "?"}」に決まっているので、ほかのワークスペースは開けません (ほかの接続の作業先も変えていません)。${how}`, "WORKSPACE_PINNED");
}

/** workspace_status / workspace_list の返りに、接続の URL で決めた作業先を足す (#1799) */
function withPinInfo<T>(name: string, res: T, pin: Pin): T {
  if (!pin || (name !== "designer__workspace_status" && name !== "designer__workspace_list")) return res;
  const r = res as TextResult;
  const first = r?.content?.[0];
  if (!first || typeof first.text !== "string" || r.isError) return res;
  try {
    const payload = JSON.parse(first.text) as Record<string, unknown>;
    payload.connection = { workspaceFromUrl: pin.value, ...(pin.error ? { error: pin.error } : {}), note: "この接続の作業先は、接続の URL の ?workspace= で決まっています。workspace_open / workspace_close では変わりません" };
    return { ...r, content: [{ ...first, text: JSON.stringify(payload, null, 2) }, ...(r.content ?? []).slice(1)] } as T;
  } catch {
    return res;
  }
}

