/**
 * createFakeAi(): 鍵も通信も無しで、成功と失敗の全部の種類を作れること。
 * checkResponseSchema(): 4.3 の決まりに合わない書き方を見つけること。
 */
import { describe, expect, it } from "vitest";
import { AiError, checkResponseSchema, createAiClient, createFakeAi, isAiError, type AiErrorCode } from "../src";

const ALL_CODES: AiErrorCode[] = [
  "missing_key", "invalid_key", "timeout", "aborted", "overloaded", "limit_reached",
  "invalid_output", "truncated", "refused", "connection", "rejected", "provider_error",
  "invalid_request", "usage_store_failed",
];
const ep = { provider: "anthropic", model: "claude-opus-5-6" };

describe("createFakeAi", () => {
  it("設計の使う例のとおり: 順に返し、使い切ったら最後をくり返す", async () => {
    const fake = createFakeAi([{ object: { tags: [{ name: "旅行" }] } }, { error: "overloaded" }]);
    let secretAsked = false;
    const ai = createAiClient({ getSecret: () => { secretAsked = true; return null; }, providers: { "*": fake }, maxRetries: 0 });
    const r = await ai.call<{ tags: { name: string }[] }>({
      modelEndpoint: ep,
      messages: [{ role: "user", content: "x" }],
      responseFormat: { kind: "structuredObject", schema: { type: "object", properties: { tags: { type: "array", items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } } }, required: ["tags"] } },
    });
    expect(r.object.tags[0].name).toBe("旅行");
    await expect(ai.call({ modelEndpoint: ep, messages: [{ role: "user", content: "x" }] })).rejects.toMatchObject({ code: "overloaded" });
    await expect(ai.call({ modelEndpoint: ep, messages: [{ role: "user", content: "x" }] })).rejects.toMatchObject({ code: "overloaded" });
    expect(fake.calls).toHaveLength(3);
    expect(fake.calls[0].parameters.maxTokens).toBe(16000);
    expect(secretAsked).toBe(false); // 差し替えた provider では鍵を聞かない
  });

  it.each(ALL_CODES)("失敗 %s を作れる", async (code) => {
    const ai = createAiClient({ getSecret: () => null, providers: { "*": createFakeAi({ error: code }) }, maxRetries: 0, invalidOutputRetries: 0 });
    const e = await ai.call({ modelEndpoint: ep, messages: [{ role: "user", content: "x" }] }).catch((x) => x);
    expect(isAiError(e)).toBe(true);
    expect(e.code).toBe(code);
    expect(typeof e.message).toBe("string");
    expect(e.callId).toBeTruthy();
  });

  it("AiError をそのまま渡せる。関数で返事を決められる。delayMs で時間切れを作れる", async () => {
    const custom = new AiError("limit_reached", "提供元の上限", { limitSource: "provider", resetsAt: "2027-02-01T00:00:00Z" });
    const ai = createAiClient({ getSecret: () => null, providers: { anthropic: createFakeAi(() => ({ error: custom })) } });
    await expect(ai.call({ modelEndpoint: ep, messages: [{ role: "user", content: "x" }] })).rejects.toMatchObject({ code: "limit_reached", resetsAt: "2027-02-01T00:00:00Z", limitSource: "provider" });

    const slow = createAiClient({ getSecret: () => null, providers: { "*": createFakeAi({ text: "late", delayMs: 500 }) } });
    await expect(slow.call({ modelEndpoint: ep, messages: [{ role: "user", content: "x" }], timeoutMs: 50 })).rejects.toMatchObject({ code: "timeout" });

    const byRequest = createFakeAi((req, i) => ({ text: `${i}:${req.messages.at(-1)!.content}` }));
    const ai2 = createAiClient({ getSecret: () => null, providers: { "*": byRequest } });
    expect((await ai2.call({ modelEndpoint: ep, messages: [{ role: "user", content: "やあ" }] })).text).toBe("0:やあ");
  });

  it("isAiError は、別に読み込んだ部品の AiError も見分ける", () => {
    const e = new AiError("timeout", "x");
    const copy = Object.create(Object.getPrototypeOf(e));
    Object.defineProperty(copy, Symbol.for("@harmony/ai-client.AiError"), { value: true });
    expect(isAiError(e)).toBe(true);
    expect(isAiError(copy)).toBe(true);
    expect(isAiError(new Error("x"))).toBe(false);
    expect(isAiError({ code: "timeout" })).toBe(false);
    expect(e.retryable).toBe(true);
    expect(new AiError("rejected", "x").retryable).toBe(false);
  });
});

describe("checkResponseSchema", () => {
  const ok = {
    type: "object",
    properties: {
      tags: { type: "array", maxItems: 5, items: { type: "object", properties: { name: { type: "string" }, note: { type: ["string", "null"] } }, required: ["name", "note"], additionalProperties: false } },
      kind: { type: "string", enum: ["a", "b"] },
      either: { anyOf: [{ type: "string" }, { type: "null" }] },
      ref: { $ref: "#/$defs/Item" },
    },
    required: ["tags", "kind", "either", "ref"],
    $defs: { Item: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  };

  it("決まりに合う schema は指摘 0 件", () => {
    expect(checkResponseSchema(ok)).toEqual([]);
  });

  it.each([
    ["外が object でない", { type: "array", items: { type: "string" } }, ""],
    ["required に無い項目", { type: "object", properties: { a: { type: "string" } } }, "/properties/a"],
    ["additionalProperties: true", { type: "object", properties: {}, additionalProperties: true }, "/additionalProperties"],
    ["キーが決まらない object", { type: "object", properties: { m: { type: "object" } }, required: ["m"] }, "/properties/m"],
    ["oneOf", { type: "object", properties: { a: { oneOf: [{ type: "string" }] } }, required: ["a"] }, "/properties/a/oneOf"],
    ["allOf", { type: "object", properties: { a: { allOf: [{ type: "string" }] } }, required: ["a"] }, "/properties/a/allOf"],
    ["not", { type: "object", properties: { a: { not: { type: "string" } } }, required: ["a"] }, "/properties/a/not"],
    ["if", { type: "object", properties: { a: { type: "string", if: {}, then: {} } }, required: ["a"] }, "/properties/a/if"],
    ["nullable", { type: "object", properties: { a: { type: "string", nullable: true } }, required: ["a"] }, "/properties/a/nullable"],
    ["外の $ref", { type: "object", properties: { a: { $ref: "https://example.com/s.json" } }, required: ["a"] }, "/properties/a/$ref"],
    ["自分を指す $ref", { type: "object", properties: { n: { $ref: "#/$defs/Node" } }, required: ["n"], $defs: { Node: { type: "object", properties: { kids: { type: "array", items: { $ref: "#/$defs/Node" } } }, required: ["kids"] } } }, "/$defs/Node"],
  ])("%s を見つける", (_n, schema, path) => {
    const issues = checkResponseSchema(schema as Record<string, unknown>);
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.map((i) => i.path)).toContain(path);
    for (const i of issues) expect(i.message).toMatch(/[ぁ-ん]/);
  });

  it("合わない schema は call が送る前に invalid_request にする", async () => {
    const fake = createFakeAi({ object: {} });
    const ai = createAiClient({ getSecret: () => null, providers: { "*": fake } });
    const e = await ai
      .call({ modelEndpoint: ep, messages: [{ role: "user", content: "x" }], responseFormat: { kind: "structuredObject", schema: { type: "object", properties: { a: { type: "string", nullable: true } }, required: ["a"] } } })
      .catch((x) => x);
    expect(e.code).toBe("invalid_request");
    expect(e.issues[0].path).toBe("responseFormat.schema/properties/a/nullable");
    expect(fake.calls).toHaveLength(0);
  });
});
