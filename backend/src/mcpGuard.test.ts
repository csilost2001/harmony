/**
 * MCP の tool 呼び出しの共通の守り (mcpGuard.ts): 引数の検査・時間切れ・応答の上限・エラーの code・廃止予定。
 * 単体と、MCP サーバを通した呼び出しの両方で確かめる。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createMcpServer } from "./mcpServer.js";
import { tools } from "./tools.js";
import { ERROR_CODES, ToolTimeoutError, capResponse, classifyError, codeTag, deprecatedDescription, hasCodeTag, maxResponseChars, toolTimeoutMs, validateArgs, withDeprecationNotice, withTimeout } from "./mcpGuard.js";
import { connect as wsConnect, disconnect as wsDisconnect, setActivePath } from "./workspaceState.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SESSION = `mcp-guard-${process.pid}`;
const WS = path.join(os.tmpdir(), `mcp-guard-ws-${process.pid}-${Date.now()}`);

async function open(session = SESSION) {
  const server = createMcpServer(session);
  const client = new Client({ name: "t", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  return { client, close: async () => { await client.close(); await server.close(); } };
}
/** 呼び出しの結果を、成功・失敗 (isError)・例外 (McpError) のどれでも、文で返す */
const callText = async (client: Client, name: string, args: Record<string, unknown> = {}): Promise<{ text: string; failed: boolean }> => {
  try {
    const r = await client.callTool({ name, arguments: args });
    return { text: (r.content as Array<{ text: string }>).map((x) => x.text).join("\n"), failed: !!r.isError };
  } catch (e) { return { text: (e as Error).message, failed: true }; }
};

let c: Client; let closeC: () => Promise<void>;
beforeAll(async () => {
  await fs.mkdir(WS, { recursive: true });
  await fs.copyFile(path.join(REPO, "examples/retail/harmony.json"), path.join(WS, "harmony.json"));
  await fs.cp(path.join(REPO, "examples/retail/harmony"), path.join(WS, "harmony"), { recursive: true });
  wsConnect(SESSION); setActivePath(SESSION, WS);
  const o = await open(); c = o.client; closeC = o.close;
});
afterAll(async () => { await closeC(); wsDisconnect(SESSION); await fs.rm(WS, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); });

const TOOL = { name: "designer__x", inputSchema: { type: "object", properties: { id: { type: "string" }, limit: { type: "number" }, apply: { type: "boolean" }, data: { type: "object" }, ids: { type: "array" }, any: {}, multi: { type: ["string", "number"] } }, required: ["id"] } };

describe("validateArgs (引数の「無い・型が違う」)", () => {
  it("合っていれば null。宣言にない引数・型の宣言がない引数は断らない", () => {
    expect(validateArgs(TOOL, { id: "a", limit: 3, apply: true, data: {}, ids: [], any: 5, multi: 1, extra: "x" })).toBeNull();
    expect(validateArgs({ name: "designer__none" }, {})).toBeNull();
  });
  it("必須の引数が無い: tool 名・必須・使える引数を書く。null は「渡した」として handler に任せる", () => {
    expect(validateArgs(TOOL, { id: null })).toBeNull();
    const m = validateArgs(TOOL, {})!;
    expect(m).toContain("designer__x: 必須の引数がありません: id");
    expect(m).toContain("必須: id");
    expect(m).toContain("使える引数: id、limit、apply、data、ids、any、multi");
  });
  it("型が違う: 引数の名前・求める型・渡された型を書く。まとめて 1 つの文にする", () => {
    const m = validateArgs(TOOL, { id: 5, limit: "abc", apply: "yes", data: [], ids: {}, multi: true })!;
    expect(m).toContain("引数「id」は 文字列 で指定してください (渡されたのは 数値)");
    expect(m).toContain("引数「limit」は 数値 で指定してください (渡されたのは 文字列)");
    expect(m).toContain("引数「apply」は 真偽値 (true / false) で指定してください");
    expect(m).toContain("引数「data」は オブジェクト で指定してください (渡されたのは 配列)");
    expect(m).toContain("引数「ids」は 配列 で指定してください (渡されたのは オブジェクト)");
    expect(m).toContain("引数「multi」は 文字列 か 数値 で指定してください");
  });
  it("NaN・Infinity は数値として通さない", () => {
    expect(validateArgs(TOOL, { id: "a", limit: Number.NaN })).toContain("引数「limit」");
  });
  it("数値・真偽値を文字列で渡す呼び出し (\"5\"・\"true\") は断らない (これまで通っていた。handler が既定の値で動く)", () => {
    expect(validateArgs(TOOL, { id: "a", limit: "5", apply: "true" })).toBeNull();
    expect(validateArgs(TOOL, { id: "a", limit: " 2.5 ", apply: "false" })).toBeNull();
    expect(validateArgs(TOOL, { id: "a", limit: "" })).toContain("引数「limit」");
  });
});

describe("時間切れ・応答の上限・code・廃止予定 (単体)", () => {
  it("withTimeout: 間に合えば結果、間に合わなければ ToolTimeoutError。0 は無効", async () => {
    await expect(withTimeout(Promise.resolve(1), 50, "t")).resolves.toBe(1);
    await expect(withTimeout(new Promise((r) => setTimeout(() => r(2), 200)), 20, "designer__slow")).rejects.toBeInstanceOf(ToolTimeoutError);
    await expect(withTimeout(new Promise((r) => setTimeout(() => r(3), 30)), 0, "t")).resolves.toBe(3);
    expect(new ToolTimeoutError("designer__slow", 120_000).message).toContain("designer__slow が 120 秒たっても終わらない");
  });
  it("環境変数: 既定・変更・0 で無効・不正な値は既定", () => {
    expect(toolTimeoutMs({})).toBe(120_000);
    expect(toolTimeoutMs({ HARMONY_MCP_TOOL_TIMEOUT_MS: "5000" })).toBe(5000);
    expect(toolTimeoutMs({ HARMONY_MCP_TOOL_TIMEOUT_MS: "0" })).toBe(0);
    expect(toolTimeoutMs({ HARMONY_MCP_TOOL_TIMEOUT_MS: "abc" })).toBe(120_000);
    expect(maxResponseChars({})).toBe(2_000_000);
    expect(maxResponseChars({ HARMONY_MCP_MAX_RESPONSE_CHARS: "0" })).toBe(0);
    expect(maxResponseChars({ HARMONY_MCP_MAX_RESPONSE_CHARS: "-1" })).toBe(2_000_000);
  });
  it("capResponse: 読み取りの tool だけ差し替える。書き込みの tool・上限以内はそのまま", () => {
    const big = { content: [{ type: "text", text: "x".repeat(5000) }] };
    const read = tools.find((t) => t.name === "designer__search_design")!;
    const capped = capResponse(read, read.name, big, 1000) as { isError: boolean; content: Array<{ text: string }> };
    expect(capped.isError).toBe(true);
    expect(capped.content[0].text).toContain("応答が大きすぎます (5,000 文字。上限 1,000 文字)");
    expect(capped.content[0].text).toContain("[code: RESPONSE_TOO_LARGE, tool: designer__search_design]");
    expect(capped.content[0].text).not.toContain("xxxxx");
    expect(capResponse(read, read.name, big, 5000)).toBe(big);
    expect(capResponse(read, read.name, big, 0)).toBe(big);
    expect(capResponse(undefined, "designer__update_table", big, 1000)).toBe(big);
    // 絞り込みの案内: 1 つを指す id は出さず、章・複数の id・件数を出す
    const doc = tools.find((t) => t.name === "designer__get_design_document")!;
    expect((capResponse(doc, doc.name, big, 1000) as { content: Array<{ text: string }> }).content[0].text).toMatch(/絞り込みに使える引数: [^)]*chapter/);
    const flow = tools.find((t) => t.name === "designer__get_process_flow")!;
    const flowText = (capResponse(flow, flow.name, big, 1000) as { content: Array<{ text: string }> }).content[0].text;
    expect(flowText).not.toContain("processFlowId");
  });
  it("classifyError と code の印", () => {
    expect(classifyError("未知のツール: x", -32601)).toBe("UNKNOWN_TOOL");
    expect(classifyError("tableId は必須です", -32602)).toBe("INVALID_ARGS");
    expect(classifyError("テーブル「x」が見つかりません", -32602)).toBe("NOT_FOUND");
    // -32600 は、接続の設定と関係のない失敗にも使われる。NOT_ALLOWED は、断った場所 (mcpServer) が決める
    expect(classifyError("harmony.json を読めません (EACCES)。", -32600)).toBe("INTERNAL");
    expect(classifyError("cart は編集中のセッションがあるため、書き戻せません", -32600)).toBe("CONFLICT");
    expect(classifyError("この操作をする権限がありません")).toBe("INTERNAL");
    expect(classifyError("ENOSPC: no space left")).toBe("INTERNAL");
    const t = `エラー${codeTag("INTERNAL", "designer__x")}`;
    expect(hasCodeTag(t)).toBe(true);
    expect(hasCodeTag("エラー")).toBe(false);
  });
  it("廃止予定: 説明の先頭に印、応答の末尾に案内。廃止予定でなければ何も足さない", () => {
    const old = { name: "designer__old", description: "古い tool。", deprecated: { since: "2026-12", use: "designer__new", removeAfter: "2027-03" } };
    expect(deprecatedDescription(old)).toBe("[廃止予定 (2026-12 から)。代わりに designer__new] 古い tool。");
    const res = withDeprecationNotice(old, { content: [{ type: "text", text: "ok" }] }) as { content: Array<{ text: string }> };
    expect(res.content).toHaveLength(2);
    expect(res.content[1].text).toContain("designer__old は 2026-12 から廃止予定です。代わりに designer__new を使ってください。2027-03 より後の版で無くなります。");
    const same = { content: [{ type: "text", text: "ok" }] };
    expect(withDeprecationNotice({ name: "designer__cur" }, same)).toBe(same);
    expect(deprecatedDescription({ name: "designer__cur", description: "いまの tool" })).toBe("いまの tool");
  });
});

describe("MCP サーバを通した呼び出し", () => {
  it("必須の引数が無い: どの tool でも同じ形の文と code", async () => {
    for (const name of ["designer__get_table", "designer__get_process_flow", "designer__find_references"]) {
      const def = tools.find((t) => t.name === name)!;
      const required = (def.inputSchema as { required?: string[] }).required ?? [];
      if (required.length === 0) continue;
      const r = await callText(c, name, {});
      expect(r.failed, name).toBe(true);
      expect(r.text, name).toContain(`${name}: 必須の引数がありません: ${required.join("、")}`);
      expect(r.text, name).toContain(`[code: INVALID_ARGS, tool: ${name}]`);
    }
  });
  it("型が違う引数・未知の tool・エラーの接頭辞は 1 つだけ", async () => {
    const r = await callText(c, "designer__get_table", { tableId: 123 });
    expect(r.text).toContain("引数「tableId」は 文字列 で指定してください");
    expect(r.text.match(/MCP error/g) ?? []).toHaveLength(1);
    const u = await callText(c, "designer__no_such_tool", {});
    expect(u.text).toContain("[code: UNKNOWN_TOOL, tool: designer__no_such_tool]");
  });
  it("handler が返す失敗 (見つからない) にも code が付く。成功の応答には付かない", async () => {
    const nf = await callText(c, "designer__get_table", { tableId: "no-such-table" });
    expect(nf.failed).toBe(true);
    expect(nf.text).toMatch(/\[code: (NOT_FOUND|INVALID_ARGS), tool: designer__get_table\]$/);
    const ok = await callText(c, "designer__list_tables", {});
    expect(ok.failed).toBe(false);
    expect(ok.text).not.toContain("[code:");
  });
  it("宣言より handler が緩かった呼び出しを、引数の検査が断らない (レビューで見つかった 3 つの回帰)", async () => {
    // add_step: description は省略できる
    const added = await callText(c, "designer__add_step", { processFlowId: "cart-add", actionId: "act-001", kind: "other" });
    expect(added.failed, added.text).toBe(false);
    // 名前空間を読まない種類の拡張は、namespace なしで消せる
    const ext = await callText(c, "designer__add_trigger_extension", { namespace: "rv", value: "rvtrig", label: "RV" });
    expect(ext.failed, ext.text).toBe(false);
    const removed = await callText(c, "designer__remove_extension", { type: "triggers", value: "rvtrig" });
    expect(removed.failed, removed.text).toBe(false);
    // id の一覧は、文字列 1 つでも受ける
    const vp = await callText(c, "designer__get_test_viewpoints", { screenIds: "cart-confirm" });
    expect(vp.failed, vp.text).toBe(false);
    const td = await callText(c, "designer__generate_test_data", { tableIds: "cart-item" });
    expect(td.failed, td.text).toBe(false);
    // 数値を文字列で渡しても断らない
    expect((await callText(c, "designer__list_designs", { kind: "view", limit: "5" })).failed).toBe(false);
  });

  it("接続の設定で断ったときだけ NOT_ALLOWED (読み取り専用の入口で、書き込みの tool)", async () => {
    const server = createMcpServer(SESSION, [], "full", { forceReadonly: true });
    const client = new Client({ name: "t", version: "0" });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(a), client.connect(b)]);
    try {
      const r = await callText(client, "designer__add_table", { physicalName: "x", name: "x" });
      expect(r.failed).toBe(true);
      expect(r.text).toContain("[code: NOT_ALLOWED, tool: designer__add_table]");
    } finally { await client.close(); await server.close(); }
  });

  it("時間切れ: 待つのをやめて TIMEOUT を返す (処理は裏で終わり、あとの呼び出しは通る)", async () => {
    const prev = process.env.HARMONY_MCP_TOOL_TIMEOUT_MS;
    process.env.HARMONY_MCP_TOOL_TIMEOUT_MS = "1";
    try {
      const r = await callText(c, "designer__get_project_context", {});
      expect(r.failed).toBe(true);
      expect(r.text).toContain("秒たっても終わらないので、待つのをやめました");
      expect(r.text).toContain("[code: TIMEOUT, tool: designer__get_project_context]");
    } finally { if (prev === undefined) delete process.env.HARMONY_MCP_TOOL_TIMEOUT_MS; else process.env.HARMONY_MCP_TOOL_TIMEOUT_MS = prev; }
    expect((await callText(c, "designer__get_project_context", {})).failed).toBe(false);
  });

  it("ワークスペースが選ばれていない接続: WORKSPACE_UNSET", async () => {
    const session = `${SESSION}-unset`;
    wsConnect(session);
    const o = await open(session);
    try {
      const r = await callText(o.client, "designer__list_tables", {});
      expect(r.failed).toBe(true);
      expect(r.text).toContain("[code: WORKSPACE_UNSET, tool: designer__list_tables]");
    } finally { await o.close(); wsDisconnect(session); }
  });
  it("応答の上限 (環境変数) を超える読み取りは、絞り込み方の案内になる", async () => {
    const prev = process.env.HARMONY_MCP_MAX_RESPONSE_CHARS;
    process.env.HARMONY_MCP_MAX_RESPONSE_CHARS = "1000";
    try {
      const r = await callText(c, "designer__get_process_flow", { processFlowId: "cart-add" });
      expect(r.failed).toBe(true);
      expect(r.text).toContain("[code: RESPONSE_TOO_LARGE, tool: designer__get_process_flow]");
    } finally { if (prev === undefined) delete process.env.HARMONY_MCP_MAX_RESPONSE_CHARS; else process.env.HARMONY_MCP_MAX_RESPONSE_CHARS = prev; }
    expect((await callText(c, "designer__get_process_flow", { processFlowId: "cart-add" })).failed).toBe(false);
  });
  it("実行中にワークスペースを切り替えても、その呼び出しは始めたときのワークスペースを読む", async () => {
    const other = path.join(os.tmpdir(), `mcp-guard-other-${process.pid}-${Date.now()}`);
    await fs.mkdir(other, { recursive: true });
    await fs.copyFile(path.join(REPO, "examples/realestate/harmony.json"), path.join(other, "harmony.json"));
    await fs.cp(path.join(REPO, "examples/realestate/harmony"), path.join(other, "harmony"), { recursive: true });
    try {
      const pending = callText(c, "designer__get_project_context", {});
      await new Promise((r) => setTimeout(r, 20)); // handler が動き始めるのを待ってから (動いている間に) 切り替える
      setActivePath(SESSION, other);
      const first = JSON.parse((await pending).text);
      expect(path.resolve(first.workspace.path)).toBe(path.resolve(WS));
      // 次の呼び出しからは、切り替えたあとのワークスペース
      const second = JSON.parse((await callText(c, "designer__get_project_context", {})).text);
      expect(path.resolve(second.workspace.path)).toBe(path.resolve(other));
    } finally { setActivePath(SESSION, WS); await fs.rm(other, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); }
  });
  it("tools/list に deprecated の欄そのものは出ない。いま廃止予定の tool は、代わりの tool が実在する", async () => {
    const listed = (await c.listTools()).tools as Array<Record<string, unknown>>;
    expect(listed.some((t) => "deprecated" in t)).toBe(false);
    const names = new Set(tools.map((t) => t.name));
    for (const t of tools as Array<{ name: string; deprecated?: { use?: string } }>) {
      if (!t.deprecated?.use) continue;
      for (const m of t.deprecated.use.matchAll(/(?:designer|editSession)__[a-z_A-Z]+/g)) expect(names.has(m[0]), `${t.name} → ${m[0]}`).toBe(true);
    }
  });
});

describe("資料との一致", () => {
  it("エラーの code の一覧が、仕様書 (mcp-design-access.md) の表と一致する", () => {
    const doc = fsSync.readFileSync(path.join(REPO, "docs/spec/mcp-design-access.md"), "utf-8");
    const section = doc.slice(doc.indexOf("## 呼び出しの共通の決まり"), doc.indexOf("## 一覧の件数制限"));
    const inDoc = [...section.matchAll(/^\s*\| `([A-Z_]+)` \|/gm)].map((m) => m[1]);
    // 両方向: コードにあるものは表にあり、表にあるものはコードにある
    expect([...inDoc].sort()).toEqual(Object.keys(ERROR_CODES).sort());
  });
});
