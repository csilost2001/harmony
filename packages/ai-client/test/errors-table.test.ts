/**
 * 設計 3.2 の失敗の表の各行 (送らないものを除く) が、決めた code になること。
 * 手元の HTTP サーバーを、Claude の形と OpenAI 互換の形の両方で相手にする。
 * あわせて、どの失敗を文字にしても鍵が出ないこと、record が 1 回だけ来ることを確かめる。
 */
import { inspect } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAiClient, isAiError, type AiError, type AiUsageEntry, type ModelEndpoint } from "../src";
import { claudeError, claudeMessage, oaCompletion, oaError, startServer, type MockServer, type Reply } from "./helpers/server";

const SECRET = "sk-test-SECRET-0123456789abcdef";
const schema = {
  type: "object",
  properties: { tags: { type: "array", items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } } },
  required: ["tags"],
};

let server: MockServer;
beforeAll(async () => {
  server = await startServer(() => ({ body: {} }));
});
afterAll(async () => {
  await server.close();
});

const claudeEp = (): ModelEndpoint => ({
  provider: "anthropic",
  model: "claude-opus-5-6",
  endpoint: server.url,
  auth: { kind: "bearer", tokenRef: "@secret.anthropicApiKey" },
});
const oaEp = (): ModelEndpoint => ({
  provider: "openai",
  model: "gpt-test",
  endpoint: `${server.url}/v1`,
  auth: { kind: "bearer", tokenRef: "@secret.openaiApiKey" },
});

interface Row {
  name: string;
  reply?: Reply;
  expected: AiError["code"];
  object?: boolean;
  timeoutMs?: number;
  abortAfterMs?: number;
  closedPort?: boolean;
  check?: (e: AiError) => void;
}

/** 失敗を文字にする (ログや画面に出しうる、すべての形) */
function stringsOf(e: unknown): string[] {
  return [String(e), JSON.stringify(e), JSON.stringify({ ...(e as object) }), inspect(e, { depth: null, showHidden: true }), (e as Error).stack ?? ""];
}

async function runRow(row: Row, ep: ModelEndpoint): Promise<{ error: AiError; records: AiUsageEntry[]; sent: number }> {
  const records: AiUsageEntry[] = [];
  const before = server.received.length;
  server.setHandler(() => row.reply ?? { body: {} });
  const client = createAiClient({
    getSecret: () => SECRET,
    maxRetries: 0,
    invalidOutputRetries: 1,
    usageStore: { check: () => ({ allowed: true }), record: (e) => void records.push(e) },
  });
  const ctrl = new AbortController();
  if (row.abortAfterMs !== undefined) setTimeout(() => ctrl.abort(), row.abortAfterMs);
  const endpoint = row.closedPort ? { ...ep, endpoint: ep.provider === "anthropic" ? "http://127.0.0.1:9" : "http://127.0.0.1:9/v1" } : ep;
  try {
    await client.call({
      modelEndpoint: endpoint,
      messages: [{ role: "user", content: "こんにちは" }],
      ...(row.object ? { responseFormat: { kind: "structuredObject" as const, name: "TagResult", schema } } : {}),
      timeoutMs: row.timeoutMs ?? 5000,
      signal: ctrl.signal,
    });
  } catch (e) {
    expect(isAiError(e)).toBe(true);
    return { error: e as AiError, records, sent: server.received.length - before };
  }
  throw new Error("失敗するはずが成功した");
}

const claudeRows: Row[] = [
  { name: "401", reply: { status: 401, body: claudeError("authentication_error", `invalid x-api-key ${SECRET}`) }, expected: "invalid_key" },
  { name: "504", reply: { status: 504, body: claudeError("api_error", "gateway timeout") }, expected: "timeout" },
  { name: "timeout_error", reply: { status: 500, body: claudeError("timeout_error", "Request timed out") }, expected: "timeout" },
  { name: "自分の時間切れ", reply: { hangMs: 2000, body: claudeMessage("x") }, timeoutMs: 200, expected: "timeout" },
  { name: "signal で中止", reply: { hangMs: 2000, body: claudeMessage("x") }, abortAfterMs: 100, expected: "aborted" },
  { name: "429 (上限でない)", reply: { status: 429, body: claudeError("rate_limit_error", "rate limited") }, expected: "overloaded" },
  { name: "503", reply: { status: 503, body: claudeError("api_error", "unavailable") }, expected: "overloaded" },
  { name: "529", reply: { status: 529, body: claudeError("overloaded_error", "Overloaded") }, expected: "overloaded" },
  { name: "402", reply: { status: 402, body: claudeError("billing_error", "payment required") }, expected: "limit_reached", check: (e) => expect(e.limitSource).toBe("provider") },
  { name: "enforced_spend_limit_reached", reply: { status: 400, body: claudeError("invalid_request_error", "limit", "enforced_spend_limit_reached") }, expected: "limit_reached" },
  { name: "contract_spend_limit_reached", reply: { status: 429, body: claudeError("rate_limit_error", "limit", "contract_spend_limit_reached") }, expected: "limit_reached" },
  { name: "linked_organization_spend_limit_reached", reply: { status: 400, body: claudeError("invalid_request_error", "limit", "linked_organization_spend_limit_reached") }, expected: "limit_reached" },
  { name: "schema_enforcement_failed", reply: { body: claudeMessage("{", { stop: "schema_enforcement_failed" }) }, object: true, expected: "invalid_output", check: (e) => expect(e.usage?.inputTokens).toBe(200) },
  { name: "JSON でない", reply: { body: claudeMessage("タグは旅行です") }, object: true, expected: "invalid_output" },
  { name: "schema に合わない", reply: { body: claudeMessage('{"tags":[{"label":"旅行"}]}') }, object: true, expected: "invalid_output", check: (e) => expect(e.issues.length).toBeGreaterThan(0) },
  { name: "max_tokens", reply: { body: claudeMessage('{"tags":[', { stop: "max_tokens" }) }, object: true, expected: "truncated" },
  { name: "model_context_window_exceeded", reply: { body: claudeMessage('{"tags":[', { stop: "model_context_window_exceeded" }) }, object: true, expected: "truncated" },
  { name: "refusal", reply: { body: claudeMessage("", { stop: "refusal", stopDetails: { type: "refusal", category: "cyber", explanation: null } }) }, expected: "refused", check: (e) => expect(e.refusalCategory).toBe("cyber") },
  { name: "接続を切る", reply: { destroy: true }, expected: "connection" },
  { name: "つながらない口", closedPort: true, expected: "connection" },
  ...[400, 403, 404, 413, 422].map((status): Row => ({ name: String(status), reply: { status, body: claudeError("invalid_request_error", `bad ${SECRET}`) }, expected: "rejected", check: (e) => expect(e.status).toBe(status) })),
  { name: "500", reply: { status: 500, body: claudeError("api_error", "internal") }, expected: "provider_error" },
  { name: "502", reply: { status: 502, body: "<html>bad gateway</html>" }, expected: "provider_error" },
];

const oaRows: Row[] = [
  { name: "401", reply: { status: 401, body: oaError(`Incorrect API key provided: ${SECRET}`, "invalid_api_key") }, expected: "invalid_key" },
  { name: "408", reply: { status: 408, body: oaError("timeout") }, expected: "timeout" },
  { name: "504", reply: { status: 504, body: oaError("timeout") }, expected: "timeout" },
  { name: "自分の時間切れ", reply: { hangMs: 2000, body: oaCompletion("x") }, timeoutMs: 200, expected: "timeout" },
  { name: "signal で中止", reply: { hangMs: 2000, body: oaCompletion("x") }, abortAfterMs: 100, expected: "aborted" },
  { name: "429 (残高でない)", reply: { status: 429, body: oaError("Rate limit reached", "rate_limit_exceeded") }, expected: "overloaded" },
  { name: "503", reply: { status: 503, body: oaError("unavailable") }, expected: "overloaded" },
  { name: "insufficient_quota", reply: { status: 429, body: oaError("You exceeded your current quota", "insufficient_quota") }, expected: "limit_reached", check: (e) => expect(e.limitSource).toBe("provider") },
  { name: "JSON でない", reply: { body: oaCompletion("旅行") }, object: true, expected: "invalid_output" },
  { name: "schema に合わない", reply: { body: oaCompletion('{"tags":"旅行"}') }, object: true, expected: "invalid_output" },
  { name: "finish_reason: length", reply: { body: oaCompletion('{"tags":[', { finish: "length" }) }, object: true, expected: "truncated" },
  { name: "message.refusal", reply: { body: oaCompletion(null, { refusal: "I can't help with that." }) }, expected: "refused" },
  { name: "content_filter", reply: { body: oaCompletion("", { finish: "content_filter" }) }, expected: "refused" },
  { name: "接続を切る", reply: { destroy: true }, expected: "connection" },
  { name: "つながらない口", closedPort: true, expected: "connection" },
  ...[400, 403, 404, 413, 422].map((status): Row => ({ name: String(status), reply: { status, body: oaError(`bad ${SECRET}`) }, expected: "rejected" })),
  { name: "500", reply: { status: 500, body: oaError("internal", null, "server_error") }, expected: "provider_error" },
  { name: "502", reply: { status: 502, body: "bad gateway" }, expected: "provider_error" },
];

describe.each([
  ["Claude", claudeRows, claudeEp],
  ["OpenAI 互換", oaRows, oaEp],
] as const)("%s の失敗の表", (_label, rows, ep) => {
  it.each(rows.map((r) => [r.name, r] as const))("%s", async (_n, row) => {
    const { error, records, sent } = await runRow(row, ep());
    expect(error.code).toBe(row.expected);
    expect(error.callId).toMatch(/[0-9a-f-]{36}/);
    expect(error.provider).toBe(ep().provider);
    row.check?.(error);
    // 画面に出せる文 (AI の原文・鍵を入れない)
    expect(error.message).not.toMatch(/sk-|api[_ ]key|x-api-key/i);
    for (const s of stringsOf(error)) expect(s).not.toContain(SECRET);
    // 送ったあとは、成功でも失敗でも record が 1 回だけ
    expect(records).toHaveLength(1);
    expect(records[0].outcome).toBe(row.expected);
    for (const s of [JSON.stringify(records[0])]) expect(s).not.toContain(SECRET);
    if (!row.closedPort) expect(sent).toBeGreaterThanOrEqual(1);
    if (row.expected === "invalid_output") expect(records[0].attempts).toBe(2); // 聞き直しは既定 1 回
  });
});

describe("送らない失敗", () => {
  it("鍵が無いと missing_key で、1 回も送らない", async () => {
    const before = server.received.length;
    const client = createAiClient({ getSecret: () => null });
    for (const ep of [claudeEp(), oaEp()]) {
      const e = await client.call({ modelEndpoint: ep, messages: [{ role: "user", content: "x" }] }).catch((x) => x);
      expect(e.code).toBe("missing_key");
      expect(e.retryable).toBe(false);
    }
    expect(server.received.length).toBe(before);
  });

  it("auth.kind: none の OpenAI 互換は鍵が要らない", async () => {
    server.setHandler(() => ({ body: oaCompletion("はい") }));
    const client = createAiClient({ getSecret: () => null });
    const r = await client.call({ modelEndpoint: { ...oaEp(), auth: { kind: "none" } }, messages: [{ role: "user", content: "x" }] });
    expect(r.text).toBe("はい");
    expect(server.received.at(-1)!.headers.authorization).toBeUndefined();
  });

  it("設定や schema の書き方が違うと invalid_request で、送らない", async () => {
    const before = server.received.length;
    const client = createAiClient({ getSecret: () => SECRET });
    const cases = [
      { modelEndpoint: { ...claudeEp(), provider: "google" }, messages: [{ role: "user" as const, content: "x" }] },
      { modelEndpoint: { ...claudeEp(), model: "" }, messages: [{ role: "user" as const, content: "x" }] },
      { modelEndpoint: claudeEp(), messages: [] },
      { modelEndpoint: claudeEp(), messages: [{ role: "user" as const, content: "x" }, { role: "system" as const, content: "途中の system" }] },
      { modelEndpoint: { ...claudeEp(), auth: { kind: "oauth2" } }, messages: [{ role: "user" as const, content: "x" }] },
      { modelEndpoint: claudeEp(), messages: [{ role: "user" as const, content: "x" }], responseFormat: { kind: "structuredObject" as const, schema: { type: "object", properties: { a: { type: "string" } } } } },
      { modelEndpoint: claudeEp(), messages: [{ role: "user" as const, content: "x" }], parameters: { effort: "huge" as never } },
    ];
    for (const req of cases) {
      const e = await client.call(req).catch((x) => x);
      expect(e.code, JSON.stringify(req)).toBe("invalid_request");
      expect(e.issues.length).toBeGreaterThan(0);
    }
    expect(server.received.length).toBe(before);
  });

  it("check が投げると usage_store_failed で、送らない・record しない", async () => {
    const before = server.received.length;
    let recorded = 0;
    const client = createAiClient({
      getSecret: () => SECRET,
      usageStore: { check: () => { throw new Error("db down"); }, record: () => void recorded++ },
    });
    const e = await client.call({ modelEndpoint: claudeEp(), messages: [{ role: "user", content: "x" }] }).catch((x) => x);
    expect(e.code).toBe("usage_store_failed");
    expect(e.retryable).toBe(true);
    expect(server.received.length).toBe(before);
    expect(recorded).toBe(0);
  });
});
