/**
 * 使用量と上限・費用:
 * - check が断ると 1 回も送らない (record も呼ばない)
 * - 送ったあとは、時間切れでも record が 1 回だけ
 * - 表に無いモデルは unknown、確かめた日から 90 日を過ぎたら stale
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BUILTIN_PRICES, createAiClient, createFakeAi, estimateCost, type AiPlannedCall, type AiUsageEntry, type ModelEndpoint } from "../src";
import { claudeMessage, startServer, type MockServer } from "./helpers/server";

let server: MockServer;
beforeAll(async () => {
  server = await startServer(() => ({ body: claudeMessage("ok") }));
});
afterAll(async () => {
  await server.close();
});
const ep = (): ModelEndpoint => ({
  provider: "anthropic",
  model: "claude-opus-5-6",
  endpoint: server.url,
  auth: { kind: "bearer", tokenRef: "@secret.k" },
});
const usage = { inputTokens: 1500, outputTokens: 800, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: null };

describe("上限 (usageStore)", () => {
  it("check が断ると 1 回も送らず、limit_reached (app)。record は呼ばない", async () => {
    const before = server.received.length;
    let records = 0;
    const planned: AiPlannedCall[] = [];
    const client = createAiClient({
      getSecret: () => "sk-x",
      usageStore: {
        check: (c) => {
          planned.push(c);
          return { allowed: false, message: "今月の上限に達しました。", resetsAt: "2027-02-01T00:00:00Z" };
        },
        record: () => void records++,
      },
    });
    const e = await client.call({ modelEndpoint: ep(), messages: [{ role: "user", content: "x" }], purpose: "tag-suggest" }).catch((x) => x);
    expect(e.code).toBe("limit_reached");
    expect(e.limitSource).toBe("app");
    expect(e.message).toBe("今月の上限に達しました。");
    expect(e.resetsAt).toBe("2027-02-01T00:00:00Z");
    expect(server.received.length).toBe(before);
    expect(records).toBe(0);
    expect(planned[0]).toMatchObject({ purpose: "tag-suggest", provider: "anthropic", model: "claude-opus-5-6", maxOutputTokens: 16000 });
    expect(planned[0].estimatedInputTokens).toBeGreaterThan(0);
    expect(planned[0].estimatedMaxCost.status).not.toBe("unknown");
  });

  it("check が返らないときも timeoutMs で timeout になり、送らず record も呼ばない", async () => {
    const before = server.received.length;
    let records = 0;
    const client = createAiClient({
      getSecret: () => "sk-x",
      usageStore: { check: () => new Promise(() => undefined), record: () => void records++ },
    });
    const t = Date.now();
    const e = await client.call({ modelEndpoint: ep(), messages: [{ role: "user", content: "x" }], timeoutMs: 150 }).catch((x) => x);
    expect(e.code).toBe("timeout");
    expect(Date.now() - t).toBeLessThan(2000);
    expect(server.received.length).toBe(before);
    expect(records).toBe(0);
  });

  it("時間切れのあとに check が遅れて allowed を返したら、record が 1 回だけ来る (送らない・attempts 0)", async () => {
    const before = server.received.length;
    const records: AiUsageEntry[] = [];
    const client = createAiClient({
      getSecret: () => "sk-x",
      usageStore: {
        check: () => new Promise((r) => setTimeout(() => r({ allowed: true }), 250)),
        record: (e) => void records.push(e),
      },
    });
    const e = await client.call({ modelEndpoint: ep(), messages: [{ role: "user", content: "x" }], timeoutMs: 80, purpose: "late" }).catch((x) => x);
    expect(e.code).toBe("timeout");
    expect(records).toHaveLength(0);
    await new Promise((r) => setTimeout(r, 400));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ outcome: "timeout", attempts: 0, usage: null, servedModel: null, purpose: "late", callId: e.callId });
    expect(records[0].cost.status).toBe("unknown");
    expect(server.received.length).toBe(before);
  });

  it("時間切れのあとに check が断ったときは、record を呼ばない", async () => {
    let records = 0;
    const client = createAiClient({
      getSecret: () => "sk-x",
      usageStore: { check: () => new Promise((r) => setTimeout(() => r({ allowed: false }), 150)), record: () => void records++ },
    });
    const e = await client.call({ modelEndpoint: ep(), messages: [{ role: "user", content: "x" }], timeoutMs: 50 }).catch((x) => x);
    expect(e.code).toBe("timeout");
    await new Promise((r) => setTimeout(r, 300));
    expect(records).toBe(0);
  });

  it("getSecret が返らないときも signal の中止で aborted になり、送らない", async () => {
    const before = server.received.length;
    const client = createAiClient({ getSecret: () => new Promise<string>(() => undefined) });
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    const e = await client.call({ modelEndpoint: ep(), messages: [{ role: "user", content: "x" }], signal: ac.signal }).catch((x) => x);
    expect(e.code).toBe("aborted");
    expect(server.received.length).toBe(before);
  });

  it("時間切れでも record が 1 回だけ来る (usage は null)", async () => {
    server.setHandler(() => ({ hangMs: 3000, body: claudeMessage("late") }));
    const records: AiUsageEntry[] = [];
    const client = createAiClient({
      getSecret: () => "sk-x",
      usageStore: { check: () => ({ allowed: true }), record: (e) => void records.push(e) },
    });
    const e = await client.call({ modelEndpoint: ep(), messages: [{ role: "user", content: "x" }], timeoutMs: 150 }).catch((x) => x);
    expect(e.code).toBe("timeout");
    await new Promise((r) => setTimeout(r, 50));
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ outcome: "timeout", usage: null, attempts: 1, servedModel: null });
    expect(records[0].cost.status).toBe("unknown");
    expect(e.callId).toBe(records[0].callId);
    // 渡した文や答えは記録に入らない
    expect(JSON.stringify(records[0])).not.toContain('"x"');
  });

  it("成功は record 1 回。record が投げても答えは返り、usageRecorded が false", async () => {
    server.setHandler(() => ({ body: claudeMessage("ok") }));
    const entries: AiUsageEntry[] = [];
    const okClient = createAiClient({ getSecret: () => "sk-x", usageStore: { check: () => ({ allowed: true }), record: (e) => void entries.push(e) } });
    const r = await okClient.call({ modelEndpoint: ep(), messages: [{ role: "user", content: "x" }] });
    expect(r.usageRecorded).toBe(true);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ outcome: "ok", servedModel: "claude-test-served", attempts: 1 });
    expect(entries[0].cost.status).toBe("known");
    expect(entries[0].cost.price?.model).toBe("claude-opus-5-6");

    const badClient = createAiClient({
      getSecret: () => "sk-x",
      usageStore: { check: () => ({ allowed: true }), record: () => { throw new Error("disk full"); } },
    });
    const r2 = await badClient.call({ modelEndpoint: ep(), messages: [{ role: "user", content: "x" }] });
    expect(r2.text).toBe("ok");
    expect(r2.usageRecorded).toBe(false);
  });

  it("再送・聞き直しがあっても record は 1 回", async () => {
    const entries: AiUsageEntry[] = [];
    const fake = createFakeAi([{ error: "overloaded" }, { text: "not json" }, { object: { a: 1 } }]);
    const client = createAiClient({
      getSecret: () => null,
      providers: { "*": fake },
      usageStore: { check: () => ({ allowed: true }), record: (e) => void entries.push(e) },
    });
    // overloaded の再送は 0.5 秒ほど待つ
    const r = await client.call({
      modelEndpoint: { provider: "anthropic", model: "claude-opus-5-6" },
      messages: [{ role: "user", content: "x" }],
      responseFormat: { kind: "json" },
    });
    expect(r.object).toEqual({ a: 1 });
    expect(r.attempts).toBe(3);
    expect(entries).toHaveLength(1);
    expect(entries[0].attempts).toBe(3);
  });
});

describe("費用", () => {
  const now = new Date("2027-01-10T00:00:00Z");

  it("表にあるモデルは known で、額を出す", () => {
    const c = estimateCost({ provider: "anthropic", model: "claude-opus-5-6", usage }, { now });
    expect(c.status).toBe("known");
    expect(c.usd).toBeCloseTo((1500 * 4 + 800 * 20) / 1e6, 8);
    const h = estimateCost({ provider: "anthropic", model: "claude-haiku-5-5", usage }, { now });
    expect(h.usd).toBeCloseTo((1500 * 0.1 + 800 * 0.5) / 1e6, 8);
  });

  it("表に無いモデルは unknown (似た名前を当てない)", () => {
    expect(estimateCost({ provider: "anthropic", model: "claude-opus-5-6-20270101", usage }, { now })).toEqual({ status: "unknown", usd: null, price: null });
    expect(estimateCost({ provider: "openai", model: "claude-opus-5-6", usage }, { now }).status).toBe("unknown");
  });

  it("確かめた日から 90 日を過ぎたら stale。maxPriceAgeDays で変えられる", () => {
    const checked = BUILTIN_PRICES[0].checkedOn;
    const day = (n: number) => new Date(Date.parse(`${checked}T00:00:00Z`) + n * 86400000);
    expect(estimateCost({ provider: "anthropic", model: "claude-opus-5-6", usage }, { now: day(90) }).status).toBe("known");
    const stale = estimateCost({ provider: "anthropic", model: "claude-opus-5-6", usage }, { now: day(91) });
    expect(stale.status).toBe("stale");
    expect(stale.usd).toBeGreaterThan(0);
    expect(estimateCost({ provider: "anthropic", model: "claude-opus-5-6", usage }, { now: day(31), maxPriceAgeDays: 30 }).status).toBe("stale");
  });

  it("アプリの prices が部品の表に勝つ。手元の AI は 0 円で渡せる", () => {
    const prices = [
      { provider: "anthropic", model: "claude-opus-5-6", inputPerMTok: 1, outputPerMTok: 1, checkedOn: "2027-01-09" },
      { provider: "ollama", model: "llama", inputPerMTok: 0, outputPerMTok: 0, checkedOn: "2027-01-09" },
    ];
    expect(estimateCost({ provider: "anthropic", model: "claude-opus-5-6", usage }, { now, prices }).usd).toBeCloseTo(2300 / 1e6, 8);
    expect(estimateCost({ provider: "ollama", model: "llama", usage }, { now, prices })).toMatchObject({ status: "known", usd: 0 });
  });

  it("入力が長いと、その呼び出し全部が longPrompt の単価", () => {
    const long = { inputTokens: 90_000, outputTokens: 1000, cacheReadTokens: 20_000, cacheWriteTokens: 0, reasoningTokens: null };
    const c = estimateCost({ provider: "anthropic", model: "claude-haiku-5-5", usage: long }, { now });
    expect(c.usd).toBeCloseTo((90_000 * 0.5 + 1000 * 2.5 + 20_000 * 0.05) / 1e6, 8);
  });

  it("使った量が分からなければ unknown", () => {
    expect(estimateCost({ provider: "anthropic", model: "claude-opus-5-6", usage: null }, { now }).status).toBe("unknown");
  });

  it("結果と記録に、そのとき使った単価が残る", async () => {
    const fake = createFakeAi({ text: "ok", usage });
    const client = createAiClient({ getSecret: () => null, providers: { "*": fake }, now: () => now });
    const r = await client.call({ modelEndpoint: { provider: "anthropic", model: "claude-sonnet-5-6" }, messages: [{ role: "user", content: "x" }] });
    expect(r.cost).toMatchObject({ status: "known", price: { model: "claude-sonnet-5-6", inputPerMTok: 2 } });
  });

  it("BUILTIN_PRICES は書き換えられない", () => {
    expect(Object.isFrozen(BUILTIN_PRICES)).toBe(true);
    expect(Object.isFrozen(BUILTIN_PRICES[0])).toBe(true);
  });
});
