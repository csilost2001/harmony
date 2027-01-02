#!/usr/bin/env node
/**
 * 本物の AI を相手にした確かめ (鍵があるときだけ・手元のサーバーがあるときだけ流す)。npm run build のあとに使う。
 *   Claude:        ANTHROPIC_API_KEY=… npm run live -- --claude [--model claude-sonnet-5-6]
 *   OpenAI 互換:   npm run live -- --openai-compatible http://127.0.0.1:11434/v1 --model llama3.1
 * 鍵は表に出さない。送った文と答え・使用量・費用を出す。
 */
import { createRequire } from "node:module";
const { createAiClient, isAiError } = createRequire(import.meta.url)("../dist");

const args = process.argv.slice(2);
const get = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const endpoints = [];
if (args.includes("--claude")) {
  endpoints.push({ provider: "anthropic", model: get("--model") ?? "claude-haiku-5-5", auth: { kind: "bearer", tokenRef: "@secret.anthropicApiKey" } });
}
const oa = get("--openai-compatible");
if (oa) {
  endpoints.push({ provider: "openai", model: get("--model") ?? "llama3.1", endpoint: oa, auth: process.env.OPENAI_API_KEY ? { kind: "bearer", tokenRef: "@secret.openaiApiKey" } : { kind: "none" } });
}
if (endpoints.length === 0) {
  console.error("使い方: npm run live -- --claude | --openai-compatible <URL> [--model <ID>]");
  process.exit(2);
}
const secrets = { anthropicApiKey: process.env.ANTHROPIC_API_KEY, openaiApiKey: process.env.OPENAI_API_KEY };
const ai = createAiClient({ getSecret: (k) => secrets[k] ?? null, timeoutMs: 120_000 });
const schema = {
  type: "object",
  properties: { tags: { type: "array", maxItems: 3, items: { type: "object", properties: { name: { type: "string" } }, required: ["name"] } } },
  required: ["tags"],
};

let failed = 0;
for (const modelEndpoint of endpoints) {
  console.log(`\n== ${modelEndpoint.provider} ${modelEndpoint.model} ${modelEndpoint.endpoint ?? ""}`);
  console.log("status:", JSON.stringify(await ai.status(modelEndpoint)));
  try {
    console.log("verify:", JSON.stringify(await ai.verify(modelEndpoint)));
    const text = await ai.call({ modelEndpoint, messages: [{ role: "user", content: "「こんにちは」とだけ返してください。" }], parameters: { effort: "low", maxTokens: 2000 } });
    console.log("text:", JSON.stringify({ text: text.text, finishReason: text.finishReason, model: text.model, usage: text.usage, cost: text.cost.status === "unknown" ? "unknown" : text.cost.usd, warnings: text.warnings }));
    const obj = await ai.call({
      modelEndpoint,
      messages: [
        { role: "system", content: "日記の本文に合うタグを 1〜3 個、日本語で提案する。" },
        { role: "user", content: "週末に家族で京都へ行き、紅葉を見て湯豆腐を食べた。" },
      ],
      responseFormat: { kind: "structuredObject", name: "TagSuggestResult", schema },
      parameters: { effort: "low", maxTokens: 2000 },
      purpose: "live-check",
    });
    console.log("object:", JSON.stringify({ object: obj.object, finishReason: obj.finishReason, attempts: obj.attempts, model: obj.model, usage: obj.usage, warnings: obj.warnings }));
  } catch (e) {
    failed++;
    console.log("失敗:", isAiError(e) ? JSON.stringify({ code: e.code, message: e.message, status: e.status, providerCode: e.providerCode, providerMessage: e.providerMessage }) : String(e));
  }
}
process.exit(failed > 0 ? 1 : 0);
