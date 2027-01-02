/**
 * 独立レビューで見つかった取りこぼしの試験:
 * 同じ $id の schema をくり返し渡す・timeoutMs の範囲・undefined の指定・AbortSignal でない signal・
 * ヘッダーに入らない鍵・単価の表が壊れていても record は 1 回。
 */
import { describe, expect, it } from "vitest";
import { createAiClient, createFakeAi, type AiUsageEntry } from "../src";

const ep = { provider: "anthropic", model: "claude-opus-5-6" };
const msg = [{ role: "user" as const, content: "x" }];
const schemaWithId = () => ({
  $id: "https://example.com/tag-result.json",
  type: "object",
  properties: { tags: { type: "array", items: { type: "string" } } },
  required: ["tags"],
});

describe("くり返しと、おかしな指定", () => {
  it("同じ $id の schema を、別の object で何度渡しても通る", async () => {
    const ai = createAiClient({ getSecret: () => null, providers: { "*": createFakeAi({ object: { tags: ["a"] } }) } });
    for (let i = 0; i < 3; i++) {
      const r = await ai.call({ modelEndpoint: ep, messages: msg, responseFormat: { kind: "structuredObject", schema: schemaWithId() } });
      expect(r.object).toEqual({ tags: ["a"] });
    }
    const noId = () => ({ type: "object", properties: { n: { type: "number" } }, required: ["n"] });
    const ai2 = createAiClient({ getSecret: () => null, providers: { "*": createFakeAi({ object: { n: 1 } }) } });
    for (let i = 0; i < 3; i++) await ai2.call({ modelEndpoint: ep, messages: msg, responseFormat: { kind: "structuredObject", schema: noId() } });
  });

  it.each([Infinity, 0, -1, 2 ** 31, Number.NaN])("timeoutMs %s は invalid_request で、送らない", async (timeoutMs) => {
    const fake = createFakeAi({ text: "ok" });
    const ai = createAiClient({ getSecret: () => null, providers: { "*": fake } });
    await expect(ai.call({ modelEndpoint: ep, messages: msg, timeoutMs })).rejects.toMatchObject({ code: "invalid_request" });
    const ai2 = createAiClient({ getSecret: () => null, providers: { "*": fake }, timeoutMs });
    await expect(ai2.call({ modelEndpoint: ep, messages: msg })).rejects.toMatchObject({ code: "invalid_request" });
    expect(fake.calls).toHaveLength(0);
    await expect(ai.verify(ep, { timeoutMs })).rejects.toMatchObject({ code: "invalid_request" });
  });

  it("parameters の undefined は defaults を消さない", async () => {
    const fake = createFakeAi({ text: "ok" });
    const ai = createAiClient({ getSecret: () => null, providers: { "*": fake } });
    await ai.call({ modelEndpoint: { ...ep, defaults: { effort: "low", maxTokens: 900 } }, messages: msg, parameters: { effort: undefined, maxTokens: undefined } });
    expect(fake.calls[0].parameters).toMatchObject({ effort: "low", maxTokens: 900 });
  });

  it("AbortSignal でない signal・JSON で表せない modelEndpoint は invalid_request", async () => {
    const ai = createAiClient({ getSecret: () => null, providers: { "*": createFakeAi({ text: "ok" }) } });
    await expect(ai.call({ modelEndpoint: ep, messages: msg, signal: {} as AbortSignal })).rejects.toMatchObject({ code: "invalid_request" });
    await expect(ai.call({ modelEndpoint: { ...ep, description: (() => "x") as unknown as string }, messages: msg })).rejects.toMatchObject({ code: "invalid_request" });
  });

  it("ヘッダーに入らない文字の鍵は、送る前に invalid_key", async () => {
    const ai = createAiClient({ getSecret: () => "ｓｋ－全角の鍵" });
    await expect(
      ai.call({ modelEndpoint: { provider: "openai", model: "m", endpoint: "http://127.0.0.1:9/v1", auth: { kind: "bearer", tokenRef: "@secret.k" } }, messages: msg }),
    ).rejects.toMatchObject({ code: "invalid_key" });
  });

  it("単価の表や now() が壊れていても、答えは返り、record は 1 回", async () => {
    const entries: AiUsageEntry[] = [];
    let n = 0;
    const ai = createAiClient({
      getSecret: () => null,
      providers: { "*": createFakeAi({ text: "ok" }) },
      prices: [{ provider: "anthropic", model: "claude-opus-5-6", checkedOn: 123 } as never],
      now: () => {
        if (n++ > 0) throw new Error("clock broken");
        return new Date();
      },
      usageStore: { check: () => ({ allowed: true }), record: (e) => void entries.push(e) },
    });
    const r = await ai.call({ modelEndpoint: ep, messages: msg });
    expect(r.text).toBe("ok");
    expect(r.cost.status).toBe("unknown");
    expect(entries).toHaveLength(1);
  });
});
