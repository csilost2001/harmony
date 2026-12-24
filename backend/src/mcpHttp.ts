/**
 * MCP の HTTP の入口 (`/mcp` と `/mcp-readonly`)。index.ts の起動処理から分けてあり、試験が本物の HTTP で繋げる。
 *
 * MCP は stateless (sessionIdGenerator: undefined): HTTP の要求 1 つを 1 つの接続として扱い、要求ごとに新しい Server と
 * 一時的な接続の id を作る。接続の作業先は、
 *  - 接続の URL に `?workspace=<id か道>` があれば、その作業先 (#1799)。開けなければ、別の作業先へ落とさず、道具・資料の呼び出しを断る
 *  - 無ければ、今までどおり「新しい接続の既定」(最後に明示的に開いたワークスペース。固定モードでは DESIGNER_DATA_DIR)
 * 接続トークン・Host・Origin の検査は、この手前 (wsBridge の HTTP の受け口) で済んでいる。
 */
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { profilesFromRequest } from "./security/mcpProfiles.js";
import { createMcpServer } from "./mcpServer.js";
import { detailFromRequest } from "./mcpToolMeta.js";
import { resolveWorkspacePin } from "./mcpWorkspace.js";
import { connect as wsConnect, disconnect as wsDisconnect } from "./workspaceState.js";

export function createMcpHttpHandler(forceReadonly: boolean) {
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    // 接続の URL の ?profile= (または HARMONY_MCP_PROFILE) で、AI に見せる tool を絞る
    const prof = profilesFromRequest(req.url);
    if (prof.unknown.length) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(`未知のプロファイルです: ${prof.unknown.join(", ")}`);
      return;
    }
    const det = detailFromRequest(req.url);
    if (det.unknown) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(`未知の detail です: ${det.unknown} (full / brief)`);
      return;
    }
    // 接続の URL の ?workspace= (#1799)。要求ごとに読み直す (stateless のまま。ワークスペースをあとで作っても、次の要求から通る)
    let pinned: Awaited<ReturnType<typeof resolveWorkspacePin>>;
    try {
      pinned = await resolveWorkspacePin(req.url);
    } catch (e) {
      pinned = { pin: { value: "?", error: `接続の URL の作業先を調べられませんでした: ${e instanceof Error ? e.message : String(e)}` }, path: null };
    }
    const sessionId = randomUUID();
    // URL の作業先が無ければ、新しい接続の既定 (最後に明示的に開いたワークスペース。固定モードでは DESIGNER_DATA_DIR) で接続する
    if (pinned) wsConnect(sessionId, pinned.path, pinned.pin);
    else wsConnect(sessionId);
    const server = createMcpServer(sessionId, prof.names, det.mode, { forceReadonly });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless
    });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch (e) {
      console.error("[MCP/HTTP] handler error:", e);
      if (!res.writableEnded) {
        res.writeHead(500, { "Content-Type": "text/plain" });
        res.end(`Internal error: ${e instanceof Error ? e.message : String(e)}`);
      }
    } finally {
      try { await transport.close(); } catch { /* ignore */ }
      try { await server.close(); } catch { /* ignore */ }
      wsDisconnect(sessionId); // 接続の終わりに context を消す
    }
  };
}
