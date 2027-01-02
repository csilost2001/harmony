/**
 * Claude (Messages API)。公式の TypeScript SDK で呼ぶ。
 * - SDK の再送は 0 回 (再送は client.ts の 1 か所)。SDK のログは切る
 * - 鍵はコードで渡す (渡さないと SDK が環境変数や手元のログインを探しに行く)
 * - temperature / topP / topK は送らない (いまのモデルは 400 で断る)。warnings に残す
 */
import Anthropic from "@anthropic-ai/sdk";
import { jsonSchemaOutputFormat } from "@anthropic-ai/sdk/helpers/json-schema";
import { aiError, isAiError, type AiError } from "../errors";
import { normalizeResponseSchema } from "../schema";
import type { AiContentBlock, AiFinishReason, AiProvider, AiProviderReply, AiProviderRequest, AiUsage, ModelEndpoint } from "../types";
import { clip, codeForStatus, connectionError, JSON_ONLY_INSTRUCTION, markNoRetry, retryAfterMsOf, splitSystem } from "./common";

export const ANTHROPIC_DEFAULT_ENDPOINT = "https://api.anthropic.com";

/** 提供元の上限・支払いに当たったときの error_code */
const SPEND_LIMIT_CODES = new Set([
  "enforced_spend_limit_reached",
  "contract_spend_limit_reached",
  "linked_organization_spend_limit_reached",
]);

const LONG_TIMEOUT_MS = 24 * 60 * 60 * 1000;

function makeClient(apiKey: string, endpoint: string | undefined): Anthropic {
  return new Anthropic({
    apiKey,
    authToken: null,
    baseURL: (endpoint ?? ANTHROPIC_DEFAULT_ENDPOINT).replace(/\/+$/, ""),
    maxRetries: 0,
    logLevel: "off",
    openTelemetry: false,
    // 時間切れは client.ts の signal で決める (ここでは長くしておく)
    timeout: LONG_TIMEOUT_MS,
    // 転送は受けない (鍵が別の所へ行かないように)
    fetchOptions: { redirect: "manual" },
  });
}

type ClaudeContent = string | Array<Anthropic.TextBlockParam | Anthropic.ImageBlockParam>;

function toClaudeContent(content: string | AiContentBlock[]): ClaudeContent {
  if (typeof content === "string") return content;
  return content.map((b): Anthropic.TextBlockParam | Anthropic.ImageBlockParam => {
    if (b.type === "text") return { type: "text", text: b.text };
    const s = b.source;
    return s.kind === "url"
      ? { type: "image", source: { type: "url", url: s.url } }
      : { type: "image", source: { type: "base64", data: s.data, media_type: s.mediaType } };
  });
}

function usageOf(u: Anthropic.Usage | null | undefined): AiUsage | null {
  if (!u) return null;
  return {
    inputTokens: u.input_tokens ?? 0,
    outputTokens: u.output_tokens ?? 0,
    cacheReadTokens: u.cache_read_input_tokens ?? 0,
    cacheWriteTokens: u.cache_creation_input_tokens ?? 0,
    reasoningTokens: u.output_tokens_details?.thinking_tokens ?? null,
  };
}

function finishOf(stop: string | null | undefined): AiFinishReason {
  if (stop === "end_turn") return "end_turn";
  if (stop === "stop_sequence") return "stop_sequence";
  if (stop === "max_tokens" || stop === "model_context_window_exceeded") return "max_tokens";
  return "other";
}

/** SDK の失敗を AiError に直す。鍵・渡した文は入れない */
function fromSdkError(e: unknown, endpoint: ModelEndpoint): AiError {
  const base = { provider: endpoint.provider, model: endpoint.model };
  if (isAiError(e)) return e;
  if (e instanceof Anthropic.APIUserAbortError) return aiError("aborted", base);
  if (e instanceof Anthropic.APIConnectionTimeoutError) return aiError("timeout", base);
  if (e instanceof Anthropic.APIConnectionError) return connectionError(endpoint.provider, endpoint.model, (e as { cause?: unknown }).cause ?? e);
  if (e instanceof Anthropic.APIError) {
    const status = typeof e.status === "number" ? e.status : null;
    const headers = e.headers ?? null;
    const errorCode = e.errorCode ?? null;
    const type = e.type ?? null;
    const details = {
      ...base,
      status,
      providerCode: errorCode ?? type,
      providerMessage: clip(e.apiMessage ?? null),
      requestId: e.requestID ?? null,
      retryAfterMs: retryAfterMsOf(headers),
    };
    let err: AiError;
    if (status === 402 || (errorCode && SPEND_LIMIT_CODES.has(errorCode))) {
      err = aiError("limit_reached", { ...details, limitSource: "provider" });
    } else if (type === "timeout_error") {
      err = aiError("timeout", details);
    } else if (status !== null && status >= 300 && status < 400) {
      err = aiError("rejected", { ...details, providerMessage: "転送 (redirect) は受けません。endpoint を確かめてください。" });
    } else {
      err = aiError(status === null ? "provider_error" : codeForStatus(status), details);
    }
    return markNoRetry(err, headers);
  }
  return aiError("provider_error", { ...base, providerMessage: e instanceof Error ? clip(e.message) : null });
}

export function createAnthropicProvider(apiKey: string): AiProvider {
  return {
    async send(request: AiProviderRequest, signal: AbortSignal): Promise<AiProviderReply> {
      const { modelEndpoint: ep, parameters: p, responseFormat } = request;
      const warnings: string[] = [];
      for (const k of ["temperature", "topP", "topK"] as const) {
        if (p[k] !== undefined) warnings.push(`${k} は Claude には送りません (いまのモデルは受けません)。`);
      }
      const { system, rest } = splitSystem(request.messages);
      if (responseFormat.kind === "json") system.push(JSON_ONLY_INSTRUCTION);
      const outputConfig: Anthropic.OutputConfig = {};
      if (p.effort) outputConfig.effort = p.effort;
      if (responseFormat.kind === "structuredObject") {
        try {
          const fmt = jsonSchemaOutputFormat(normalizeResponseSchema(responseFormat.schema) as { type: "object" });
          outputConfig.format = { type: "json_schema", schema: fmt.schema as Record<string, unknown> };
        } catch (e) {
          // 送る前の失敗 (再送しない)
          throw aiError("invalid_request", {
            provider: ep.provider,
            model: ep.model,
            issues: [{ path: "responseFormat.schema", message: `Claude に送る形に直せません: ${e instanceof Error ? e.message : String(e)}` }],
          });
        }
      }
      const body: Anthropic.MessageCreateParamsNonStreaming = {
        model: ep.model,
        max_tokens: p.maxTokens,
        messages: rest.map((m) => ({ role: m.role as "user" | "assistant", content: toClaudeContent(m.content) })),
        ...(system.length > 0 ? { system: system.join("\n\n") } : {}),
        ...(p.stopSequences && p.stopSequences.length > 0 ? { stop_sequences: p.stopSequences } : {}),
        ...(Object.keys(outputConfig).length > 0 ? { output_config: outputConfig } : {}),
      };
      let message: Anthropic.Message;
      let requestId: string | null = null;
      try {
        const { data, request_id } = await makeClient(apiKey, ep.endpoint)
          .messages.create(body, { signal, timeout: LONG_TIMEOUT_MS })
          .withResponse();
        message = data;
        requestId = request_id ?? null;
      } catch (e) {
        throw fromSdkError(e, ep);
      }
      const usage = usageOf(message.usage);
      const stop = message.stop_reason as string | null;
      const meta = { provider: ep.provider, model: ep.model, requestId, usage };
      if (stop === "refusal") {
        const details = (message as { stop_details?: { category?: string | null } | null }).stop_details;
        throw aiError("refused", { ...meta, refusalCategory: details?.category ?? null });
      }
      if (stop === "schema_enforcement_failed") {
        throw aiError("invalid_output", { ...meta, providerCode: "schema_enforcement_failed" });
      }
      const texts = (message.content ?? []).filter((b): b is Anthropic.TextBlock => b.type === "text");
      return {
        text: texts.length > 0 ? texts[texts.length - 1].text : "",
        finishReason: finishOf(stop),
        model: message.model ?? ep.model,
        usage,
        requestId,
        warnings,
      };
    },

    async verify(ep: ModelEndpoint, signal: AbortSignal): Promise<{ modelFound: boolean }> {
      try {
        await makeClient(apiKey, ep.endpoint).models.retrieve(ep.model, null, { signal, timeout: LONG_TIMEOUT_MS });
        return { modelFound: true };
      } catch (e) {
        if (e instanceof Anthropic.NotFoundError) return { modelFound: false };
        throw fromSdkError(e, ep);
      }
    },
  };
}
