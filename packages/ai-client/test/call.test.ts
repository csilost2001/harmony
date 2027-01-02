/**
 * 同じ call() が、modelEndpoint を替えるだけで、Claude の形と OpenAI 互換の形の両方で、文と schema どおりの答えを返すこと。
 * 送った中身 (Claude に temperature などを送らない・形の指定・鍵の渡し方) も確かめる。
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAiClient, resolveModelEndpoint, type ModelEndpoint } from "../src";
import { claudeError, claudeMessage, oaCompletion, startServer, type MockServer, type Reply } from "./helpers/server";

const SECRET = "sk-test-SECRET-call";
let server: MockServer;
beforeAll(async () => {
  server = await startServer((req): Reply => {
    if (req.path.startsWith("/v1/messages")) {
      const structured = req.body?.output_config?.format;
      return { body: claudeMessage(structured ? '{"tags":[{"name":"旅行"}]}' : "こんにちは。"), headers: { "request-id": "req_claude_1" } };
    }
    if (req.path.endsWith("/chat/completions")) {
      const structured = req.body?.response_format?.type === "json_schema";
      return { body: oaCompletion(structured ? '{"tags":[{"name":"旅行"}]}' : "こんにちは。"), headers: { "x-request-id": "req_oa_1" } };
    }
    if (req.path.startsWith("/v1/models/")) return { body: { id: req.path.split("/").pop(), type: "model" } };
    if (req.path.endsWith("/models")) return { body: { object: "list", data: [{ id: "gpt-test" }] } };
    return { status: 404, body: claudeError("not_found_error", "no route") };
  });
});
afterAll(async () => {
  await server.close();
});

const schema = {
  type: "object",
  properties: {
    tags: { type: "array", maxItems: 5, items: { type: "object", properties: { name: { type: "string", maxLength: 20 } }, required: ["name"] } },
  },
  required: ["tags"],
};
const endpoints = (): Record<string, ModelEndpoint> => ({
  claude: {
    provider: "anthropic",
    model: "claude-opus-5-6",
    endpoint: server.url,
    auth: { kind: "apiKey", tokenRef: "@secret.anthropicApiKey" },
    defaults: { maxTokens: 16000, temperature: 0.2, topP: 0.9, topK: 5, effort: "low" },
  },
  openai: {
    provider: "openai",
    model: "gpt-test",
    endpoint: `${server.url}/v1`,
    auth: { kind: "bearer", tokenRef: "@secret.openaiApiKey" },
    defaults: { temperature: 0.2, topP: 0.9, topK: 5, effort: "low" },
  },
  ollama: { provider: "ollama", model: "llama-test", endpoint: server.url, auth: { kind: "none" } },
});

const secrets: Record<string, string> = { anthropicApiKey: SECRET, openaiApiKey: SECRET };
const client = () => createAiClient({ getSecret: (k) => secrets[k] ?? null });

describe.each(["claude", "openai", "ollama"])("%s", (name) => {
  it("文を返す", async () => {
    const r = await client().call({
      modelEndpoint: endpoints()[name],
      messages: [
        { role: "system", content: "短く答える" },
        { role: "user", content: "あいさつして" },
      ],
    });
    expect(r.kind).toBe("text");
    expect(r.text).toBe("こんにちは。");
    expect(r.finishReason).toBe("end_turn");
    expect(r.attempts).toBe(1);
    expect(r.usage).not.toBeNull();
    expect(r.requestedModel).toBe(endpoints()[name].model);
    expect(r.model).toMatch(/served/);
  });

  it("schema どおりの答えを返す", async () => {
    const r = await client().call<{ tags: { name: string }[] }>({
      modelEndpoint: endpoints()[name],
      messages: [{ role: "user", content: "タグを付けて: 京都へ行った" }],
      responseFormat: { kind: "structuredObject", name: "TagSuggestResult", schema },
      purpose: "tag-suggest",
    });
    expect(r.kind).toBe("object");
    expect(r.object.tags[0].name).toBe("旅行");
    expect(r.raw).toBe('{"tags":[{"name":"旅行"}]}');
  });
});

describe("Claude に送る中身", () => {
  it("temperature / topP / topK を送らず warnings に残す。effort・system・形の指定・鍵を送る", async () => {
    const r = await client().call({
      modelEndpoint: endpoints().claude,
      messages: [
        { role: "system", content: "短く" },
        { role: "system", content: "丁寧に" },
        { role: "user", content: "タグ" },
      ],
      responseFormat: { kind: "structuredObject", name: "TagSuggestResult", schema },
    });
    const sent = server.received.at(-1)!;
    expect(sent.path).toBe("/v1/messages");
    // いまの SDK は鍵を Authorization: Bearer で送る (前は x-api-key)
    expect(sent.headers.authorization ?? `Bearer ${sent.headers["x-api-key"]}`).toBe(`Bearer ${SECRET}`);
    expect(sent.headers["anthropic-version"]).toBeTruthy();
    expect(sent.body).not.toHaveProperty("temperature");
    expect(sent.body).not.toHaveProperty("top_p");
    expect(sent.body).not.toHaveProperty("top_k");
    expect(sent.body).not.toHaveProperty("thinking");
    expect(sent.body.max_tokens).toBe(16000);
    expect(sent.body.system).toBe("短く\n\n丁寧に");
    expect(sent.body.messages).toEqual([{ role: "user", content: "タグ" }]);
    expect(sent.body.output_config.effort).toBe("low");
    expect(sent.body.output_config.format.type).toBe("json_schema");
    // API が受けない制約 (maxItems など) は説明に移して送る。additionalProperties: false を足す
    const sentSchema = sent.body.output_config.format.schema;
    expect(sentSchema.additionalProperties).toBe(false);
    expect(sentSchema.properties.tags.items.additionalProperties).toBe(false);
    expect(JSON.stringify(sentSchema)).not.toContain('"maxItems"');
    expect(r.warnings.join("\n")).toMatch(/temperature/);
    expect(r.warnings.join("\n")).toMatch(/topK/);
    expect(r.requestId).toBe("req_claude_1");
    expect(r.usage).toEqual({ inputTokens: 100, outputTokens: 50, cacheReadTokens: 10, cacheWriteTokens: 0, reasoningTokens: 20 });
  });

  it("kind: json は形の指定なしで送り、JSON だけを返すよう system に足す", async () => {
    server.setHandler(() => ({ body: claudeMessage('```json\n{"ok":true}\n```') }));
    const r = await client().call({ modelEndpoint: endpoints().claude, messages: [{ role: "user", content: "x" }], responseFormat: { kind: "json" } });
    const sent = server.received.at(-1)!;
    expect(sent.body.output_config?.format).toBeUndefined();
    expect(sent.body.system).toMatch(/JSON だけ/);
    expect(r.object).toEqual({ ok: true });
  });

  it("自由な文が max_tokens で切れたときは失敗にしない", async () => {
    server.setHandler(() => ({ body: claudeMessage("途中まで", { stop: "max_tokens" }) }));
    const r = await client().call({ modelEndpoint: endpoints().claude, messages: [{ role: "user", content: "x" }] });
    expect(r.finishReason).toBe("max_tokens");
    expect(r.text).toBe("途中まで");
  });

  it("画像を Claude の形で送る", async () => {
    server.setHandler(() => ({ body: claudeMessage("猫") }));
    await client().call({
      modelEndpoint: endpoints().claude,
      messages: [{ role: "user", content: [{ type: "text", text: "何?" }, { type: "image", source: { kind: "base64", data: "AAAA", mediaType: "image/png" } }] }],
    });
    expect(server.received.at(-1)!.body.messages[0].content[1]).toEqual({ type: "image", source: { type: "base64", data: "AAAA", media_type: "image/png" } });
  });
});

describe("OpenAI 互換に送る中身", () => {
  it("temperature / top_p / reasoning_effort / json_schema を送り、topK は送らない", async () => {
    server.setHandler(() => ({ body: oaCompletion('{"tags":[]}') }));
    const r = await client().call({
      modelEndpoint: endpoints().openai,
      messages: [{ role: "system", content: "短く" }, { role: "user", content: "タグ" }],
      responseFormat: { kind: "structuredObject", name: "TagSuggestResult", schema },
      parameters: { stopSequences: ["END"] },
    });
    const sent = server.received.at(-1)!;
    expect(sent.path).toBe("/v1/chat/completions");
    expect(sent.headers.authorization).toBe(`Bearer ${SECRET}`);
    expect(sent.body.temperature).toBe(0.2);
    expect(sent.body.top_p).toBe(0.9);
    expect(sent.body).not.toHaveProperty("top_k");
    expect(sent.body.reasoning_effort).toBe("low");
    expect(sent.body.max_tokens).toBe(16000); // api.openai.com 以外は max_tokens
    expect(sent.body.stop).toEqual(["END"]);
    expect(sent.body.messages[0]).toEqual({ role: "system", content: "短く" });
    expect(sent.body.response_format.type).toBe("json_schema");
    expect(sent.body.response_format.json_schema.name).toBe("TagSuggestResult");
    expect(sent.body.response_format.json_schema.strict).toBe(true);
    expect(sent.body.response_format.json_schema.schema.additionalProperties).toBe(false);
    expect(r.object).toEqual({ tags: [] });
    expect(r.usage).toEqual({ inputTokens: 100, outputTokens: 30, cacheReadTokens: 20, cacheWriteTokens: 0, reasoningTokens: 5 });
    expect(r.warnings.join()).toMatch(/topK/);
  });

  it("effort の max は xhigh で送り、warnings に残す", async () => {
    server.setHandler(() => ({ body: oaCompletion("ok") }));
    const r = await client().call({ modelEndpoint: endpoints().openai, messages: [{ role: "user", content: "x" }], parameters: { effort: "max" } });
    expect(server.received.at(-1)!.body.reasoning_effort).toBe("xhigh");
    expect(r.warnings.join()).toMatch(/xhigh/);
  });

  it.each([
    ["OpenAI の考えないモデル (param)", { error: { message: "Unsupported parameter: 'reasoning_effort' is not supported with this model.", type: "invalid_request_error", param: "reasoning_effort", code: "unsupported_parameter" } }],
    ["Ollama の考えないモデル (文)", { error: { message: '"llama3.1" does not support thinking', type: "api_error" } }],
  ])("%s が reasoning_effort を 400 で断ると、外して 1 回だけ送り直して答える", async (_, errBody) => {
    const sent: unknown[] = [];
    server.setHandler((req) => {
      sent.push(req.body);
      return req.body?.reasoning_effort !== undefined ? { status: 400, body: errBody } : { body: oaCompletion("こんにちは。") };
    });
    const r = await client().call({ modelEndpoint: endpoints().openai, messages: [{ role: "user", content: "x" }] });
    expect(r.text).toBe("こんにちは。");
    expect(sent).toHaveLength(2);
    expect(sent[0]).toHaveProperty("reasoning_effort", "low");
    expect(sent[1]).not.toHaveProperty("reasoning_effort");
    expect(r.attempts).toBe(1);
    expect(r.warnings.join()).toMatch(/effort \(reasoning_effort\) を受けない/);
  });

  it("reasoning_effort と関係の無い 400 は送り直さず rejected", async () => {
    let n = 0;
    server.setHandler(() => {
      n++;
      return { status: 400, body: { error: { message: "messages: too long", type: "invalid_request_error", param: "messages" } } };
    });
    const e = await client().call({ modelEndpoint: endpoints().openai, messages: [{ role: "user", content: "x" }] }).catch((x) => x);
    expect(e.code).toBe("rejected");
    expect(n).toBe(1);
  });

  it("kind: json は json_object で送る", async () => {
    server.setHandler(() => ({ body: oaCompletion('{"a":1}') }));
    const r = await client().call({ modelEndpoint: endpoints().openai, messages: [{ role: "user", content: "x" }], responseFormat: { kind: "json" } });
    expect(server.received.at(-1)!.body.response_format).toEqual({ type: "json_object" });
    expect(r.object).toEqual({ a: 1 });
  });

  it("ollama は endpoint に道が無ければ /v1 を足し、鍵を付けない", async () => {
    server.setHandler(() => ({ body: oaCompletion("はい") }));
    await client().call({ modelEndpoint: endpoints().ollama, messages: [{ role: "user", content: "x" }] });
    const sent = server.received.at(-1)!;
    expect(sent.path).toBe("/v1/chat/completions");
    expect(sent.headers.authorization).toBeUndefined();
  });

  it("転送 (redirect) は受けない", async () => {
    server.setHandler(() => ({ status: 307, headers: { location: "http://example.invalid/steal" }, body: "" }));
    const e = await client().call({ modelEndpoint: endpoints().openai, messages: [{ role: "user", content: "x" }] }).catch((x) => x);
    expect(e.code).toBe("rejected");
  });
});

describe("聞き直しと再送", () => {
  it("形が違う答えは 1 回聞き直し、2 回目が合えば返す", async () => {
    server.setHandler((_r, i) => ({ body: oaCompletion(i % 2 === 0 ? "だめ" : '{"tags":[]}') }));
    const before = server.received.length;
    const r = await client().call({
      modelEndpoint: endpoints().openai,
      messages: [{ role: "user", content: "x" }],
      responseFormat: { kind: "structuredObject", schema },
    });
    expect(r.attempts).toBe(2);
    expect(server.received.length - before).toBe(2);
    expect(r.usage?.outputTokens).toBe(60); // 再送の分も足す
  });

  it("混雑は retry-after を待って再送する", async () => {
    let n = 0;
    server.setHandler(() => (n++ === 0 ? { status: 529, headers: { "retry-after": "0" }, body: claudeError("overloaded_error", "busy") } : { body: claudeMessage("ok") }));
    const r = await client().call({ modelEndpoint: endpoints().claude, messages: [{ role: "user", content: "x" }] });
    expect(r.text).toBe("ok");
    expect(r.attempts).toBe(2);
  });

  it("x-should-retry: false なら再送しない", async () => {
    let n = 0;
    server.setHandler(() => {
      n++;
      return { status: 503, headers: { "x-should-retry": "false", "retry-after": "0" }, body: claudeError("api_error", "busy") };
    });
    const e = await client().call({ modelEndpoint: endpoints().claude, messages: [{ role: "user", content: "x" }] }).catch((x) => x);
    expect(e.code).toBe("overloaded");
    expect(n).toBe(1);
  });

  it("待つと残り時間を超えるときは、待たずに retryAfterMs 付きで返す", async () => {
    let n = 0;
    server.setHandler(() => {
      n++;
      return { status: 429, headers: { "retry-after": "30" }, body: claudeError("rate_limit_error", "slow down") };
    });
    const t0 = Date.now();
    const e = await client().call({ modelEndpoint: endpoints().claude, messages: [{ role: "user", content: "x" }], timeoutMs: 2000 }).catch((x) => x);
    expect(e.code).toBe("overloaded");
    expect(e.retryAfterMs).toBe(30000);
    expect(n).toBe(1);
    expect(Date.now() - t0).toBeLessThan(1500);
  });
});

describe("status と verify", () => {
  it("status は通信せずに鍵と設定を見る", async () => {
    const before = server.received.length;
    const c = createAiClient({ getSecret: (k) => (k === "anthropicApiKey" ? SECRET : null) });
    expect(await c.status(endpoints().claude)).toEqual({ ready: true });
    expect(await c.status(endpoints().openai)).toMatchObject({ ready: false, code: "missing_key" });
    expect(await c.status({ provider: "google", model: "g" })).toMatchObject({ ready: false, code: "invalid_request" });
    expect(await c.status(endpoints().ollama)).toEqual({ ready: true });
    expect(server.received.length).toBe(before);
  });

  it("verify はモデルの一覧を読む", async () => {
    server.setHandler((req) =>
      req.path.startsWith("/v1/models/")
        ? req.path.endsWith("missing-model")
          ? { status: 404, body: claudeError("not_found_error", "model not found") }
          : { body: { id: "claude-opus-5-6", type: "model" } }
        : { body: { object: "list", data: [{ id: "gpt-test" }] } },
    );
    const c = client();
    expect(await c.verify(endpoints().claude)).toEqual({ modelFound: true });
    expect(await c.verify({ ...endpoints().claude, model: "missing-model" })).toEqual({ modelFound: false });
    expect(await c.verify(endpoints().openai)).toEqual({ modelFound: true });
    expect(await c.verify({ ...endpoints().openai, model: "nope" })).toEqual({ modelFound: false });
    server.setHandler(() => ({ status: 401, body: claudeError("authentication_error", "bad key") }));
    await expect(c.verify(endpoints().claude)).rejects.toMatchObject({ code: "invalid_key" });
  });
});

describe("resolveModelEndpoint", () => {
  it("flow の定義が project の定義より優先。無ければ invalid_request", () => {
    const project = { modelEndpoints: { a: { provider: "anthropic", model: "p" }, b: { provider: "openai", model: "pb" } } };
    const flow = { modelEndpoints: { a: { provider: "anthropic", model: "f" } } };
    expect(resolveModelEndpoint("a", project, flow).model).toBe("f");
    expect(resolveModelEndpoint("b", project, flow).model).toBe("pb");
    expect(() => resolveModelEndpoint("zz", project, null)).toThrow(expect.objectContaining({ code: "invalid_request" }));
    expect(() => resolveModelEndpoint("toString", null)).toThrow(expect.objectContaining({ code: "invalid_request" }));
  });
});
