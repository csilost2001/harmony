/**
 * OpenAI 互換 (Chat Completions)。標準の fetch で POST <endpoint>/chat/completions を呼ぶ。
 * provider "ollama" は、この口の別名 (既定の endpoint だけが違う)。
 */
import { aiError, isAiError, type AiError } from "../errors";
import { normalizeResponseSchema } from "../schema";
import type { AiContentBlock, AiFinishReason, AiProvider, AiProviderReply, AiProviderRequest, AiUsage, ModelEndpoint } from "../types";
import { clip, codeForStatus, connectionError, JSON_ONLY_INSTRUCTION, markNoRetry, retryAfterMsOf, splitSystem } from "./common";

export const OPENAI_DEFAULT_ENDPOINT = "https://api.openai.com/v1";
export const OLLAMA_DEFAULT_ENDPOINT = "http://localhost:11434/v1";

/** <endpoint> を決める。ollama で道が無ければ /v1 を足す */
export function baseUrlOf(ep: ModelEndpoint): string {
  if (!ep.endpoint) return ep.provider === "ollama" ? OLLAMA_DEFAULT_ENDPOINT : OPENAI_DEFAULT_ENDPOINT;
  let base = ep.endpoint.replace(/\/+$/, "");
  if (ep.provider === "ollama") {
    try {
      const u = new URL(base);
      if (u.pathname === "" || u.pathname === "/") base = `${base}/v1`;
    } catch {
      // URL として読めないものは、そのまま (送るときに connection になる)
    }
  }
  return base;
}

function isOpenAiHost(base: string): boolean {
  try {
    return new URL(base).hostname === "api.openai.com";
  } catch {
    return false;
  }
}

type OaContent = string | Array<{ type: "text"; text: string } | { type: "image_url"; image_url: { url: string } }>;

function toOaContent(content: string | AiContentBlock[]): OaContent {
  if (typeof content === "string") return content;
  return content.map((b) => {
    if (b.type === "text") return { type: "text" as const, text: b.text };
    const s = b.source;
    const url = s.kind === "url" ? s.url : `data:${s.mediaType};base64,${s.data}`;
    return { type: "image_url" as const, image_url: { url } };
  });
}

interface OaUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
  completion_tokens_details?: { reasoning_tokens?: number } | null;
}

function usageOf(u: OaUsage | null | undefined): AiUsage | null {
  if (!u || typeof u.prompt_tokens !== "number") return null;
  const cached = u.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    inputTokens: Math.max(0, u.prompt_tokens - cached),
    outputTokens: u.completion_tokens ?? 0,
    cacheReadTokens: cached,
    cacheWriteTokens: 0,
    reasoningTokens: u.completion_tokens_details?.reasoning_tokens ?? null,
  };
}

function finishOf(reason: string | null | undefined): AiFinishReason {
  if (reason === "stop") return "end_turn";
  if (reason === "length") return "max_tokens";
  return "other";
}

async function readJson(res: Response): Promise<{ json: unknown; text: string }> {
  const text = await res.text();
  try {
    return { json: JSON.parse(text), text };
  } catch {
    return { json: null, text };
  }
}

/** 400 の原文が reasoning_effort (考える量) を受けない、という断りか */
export function rejectsReasoningEffort(json: unknown, text: string): boolean {
  const err = json && typeof json === "object" ? (json as { error?: unknown }).error : null;
  const param = err && typeof err === "object" ? (err as { param?: unknown }).param : null;
  if (param === "reasoning_effort") return true;
  const message = err && typeof err === "object" && typeof (err as { message?: unknown }).message === "string" ? (err as { message: string }).message : typeof err === "string" ? err : text;
  return /reasoning[_ ]effort|does not support thinking|thinking is not supported|not a reasoning model/i.test(message ?? "");
}

function errorFromResponse(res: Response, json: unknown, text: string, ep: ModelEndpoint): AiError {
  const body = (json && typeof json === "object" ? (json as { error?: unknown }).error : null) as
    | { message?: unknown; code?: unknown; type?: unknown }
    | string
    | null
    | undefined;
  const code = body && typeof body === "object" ? (typeof body.code === "string" ? body.code : typeof body.type === "string" ? body.type : null) : null;
  const message =
    body && typeof body === "object" && typeof body.message === "string" ? body.message : typeof body === "string" ? body : text;
  const details = {
    provider: ep.provider,
    model: ep.model,
    status: res.status,
    providerCode: code,
    providerMessage: clip(message || null),
    requestId: res.headers.get("x-request-id"),
    retryAfterMs: retryAfterMsOf(res.headers),
  };
  let err: AiError;
  if (code === "insufficient_quota") err = aiError("limit_reached", { ...details, limitSource: "provider" });
  else if (res.status >= 300 && res.status < 400)
    err = aiError("rejected", { ...details, providerMessage: "転送 (redirect) は受けません。endpoint を確かめてください。" });
  else err = aiError(codeForStatus(res.status), details);
  return markNoRetry(err, res.headers);
}

async function doFetch(url: string, init: RequestInit, ep: ModelEndpoint, signal: AbortSignal): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal, redirect: "manual" });
  } catch (e) {
    if (signal.aborted) throw aiError("aborted", { provider: ep.provider, model: ep.model });
    throw connectionError(ep.provider, ep.model, e);
  }
}

export function createOpenAiCompatibleProvider(apiKey: string | null): AiProvider {
  const headers = (): Record<string, string> => ({
    "content-type": "application/json",
    accept: "application/json",
    ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
  });
  return {
    async send(request: AiProviderRequest, signal: AbortSignal): Promise<AiProviderReply> {
      const { modelEndpoint: ep, parameters: p, responseFormat } = request;
      const base = baseUrlOf(ep);
      const warnings: string[] = [];
      if (p.topK !== undefined) warnings.push("topK は OpenAI 互換の口には送りません。");
      const { system, rest } = splitSystem(request.messages);
      if (responseFormat.kind === "json") system.push(JSON_ONLY_INSTRUCTION);
      const messages = [
        ...(system.length > 0 ? [{ role: "system", content: system.join("\n\n") }] : []),
        ...rest.map((m) => ({ role: m.role, content: toOaContent(m.content) })),
      ];
      const body: Record<string, unknown> = {
        model: ep.model,
        messages,
        [isOpenAiHost(base) ? "max_completion_tokens" : "max_tokens"]: p.maxTokens,
      };
      if (p.temperature !== undefined) body.temperature = p.temperature;
      if (p.topP !== undefined) body.top_p = p.topP;
      if (p.stopSequences && p.stopSequences.length > 0) body.stop = p.stopSequences;
      if (p.effort) {
        // OpenAI 互換の口の reasoning_effort は max を受けない (受けるのは … low / medium / high / xhigh)
        body.reasoning_effort = p.effort === "max" ? "xhigh" : p.effort;
        if (p.effort === "max") warnings.push("OpenAI 互換の口は effort の max を受けないので、xhigh で送りました。");
      }
      if (responseFormat.kind === "structuredObject") {
        body.response_format = {
          type: "json_schema",
          json_schema: { name: responseFormat.name ?? "response", schema: normalizeResponseSchema(responseFormat.schema), strict: true },
        };
      } else if (responseFormat.kind === "json") {
        body.response_format = { type: "json_object" };
      }

      const post = async (): Promise<{ res: Response; parsed: { json: unknown; text: string } }> => {
        const res = await doFetch(`${base}/chat/completions`, { method: "POST", headers: headers(), body: JSON.stringify(body) }, ep, signal);
        try {
          return { res, parsed: await readJson(res) };
        } catch (e) {
          if (isAiError(e)) throw e;
          if (signal.aborted) throw aiError("aborted", { provider: ep.provider, model: ep.model });
          throw connectionError(ep.provider, ep.model, e);
        }
      };
      let { res, parsed } = await post();
      // 考えないモデル (gpt-4.1・Ollama の llama3.1 など) は reasoning_effort そのものを 400 で断る。
      // effort は「できれば」の調整なので、外して 1 回だけ送り直す (warnings に残す。ほかの 400 は送り直さない)
      if (res.status === 400 && body.reasoning_effort !== undefined && rejectsReasoningEffort(parsed.json, parsed.text)) {
        delete body.reasoning_effort;
        warnings.push("このモデルは effort (reasoning_effort) を受けないので、外して送り直しました。");
        ({ res, parsed } = await post());
      }
      if (!res.ok) throw errorFromResponse(res, parsed.json, parsed.text, ep);
      const requestId = res.headers.get("x-request-id");
      const data = parsed.json as {
        model?: string;
        usage?: OaUsage;
        choices?: Array<{ finish_reason?: string | null; message?: { content?: unknown; refusal?: unknown } }>;
      } | null;
      const choice = data?.choices?.[0];
      if (!data || !choice) {
        throw aiError("provider_error", {
          provider: ep.provider,
          model: ep.model,
          status: res.status,
          requestId,
          providerMessage: "答えに choices がありません。",
        });
      }
      const usage = usageOf(data.usage);
      const meta = { provider: ep.provider, model: ep.model, requestId, usage };
      const refusal = choice.message?.refusal;
      if ((typeof refusal === "string" && refusal.length > 0) || choice.finish_reason === "content_filter") {
        throw aiError("refused", {
          ...meta,
          providerCode: choice.finish_reason ?? null,
          providerMessage: typeof refusal === "string" ? clip(refusal) : null,
        });
      }
      const content = choice.message?.content;
      const text = typeof content === "string" ? content : Array.isArray(content) ? content.map((c) => (c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string" ? (c as { text: string }).text : "")).join("") : "";
      return {
        text,
        finishReason: finishOf(choice.finish_reason),
        model: typeof data.model === "string" && data.model ? data.model : ep.model,
        usage,
        requestId,
        warnings,
      };
    },

    async verify(ep: ModelEndpoint, signal: AbortSignal): Promise<{ modelFound: boolean }> {
      const res = await doFetch(`${baseUrlOf(ep)}/models`, { method: "GET", headers: headers() }, ep, signal);
      const { json, text } = await readJson(res);
      if (!res.ok) throw errorFromResponse(res, json, text, ep);
      const list = (json as { data?: Array<{ id?: unknown }> } | null)?.data ?? [];
      return { modelFound: list.some((m) => m && m.id === ep.model) };
    },
  };
}
