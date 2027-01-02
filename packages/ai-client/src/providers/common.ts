import { aiError, NO_RETRY, type AiError } from "../errors";
import type { AiContentBlock, AiMessage } from "../types";

export const JSON_ONLY_INSTRUCTION = "答えは JSON だけを返してください。前後に説明や ``` を付けないでください。";

/** 先頭から続く system を 1 つの文にまとめ、残りを返す。途中の system は送らない (invalid_request) */
export function splitSystem(messages: AiMessage[]): { system: string[]; rest: AiMessage[] } {
  const system: string[] = [];
  let i = 0;
  for (; i < messages.length && messages[i].role === "system"; i++) system.push(textOf(messages[i].content));
  return { system, rest: messages.slice(i) };
}

export function textOf(content: string | AiContentBlock[]): string {
  if (typeof content === "string") return content;
  return content.map((b) => (b.type === "text" ? b.text : "")).join("");
}

/** retry-after (秒 または 日時) と retry-after-ms を ms に直す */
export function retryAfterMsOf(headers: { get(name: string): string | null } | null | undefined, now = Date.now()): number | null {
  if (!headers) return null;
  const ms = headers.get("retry-after-ms");
  if (ms && /^\d+(\.\d+)?$/.test(ms.trim())) return Math.max(0, Math.round(Number(ms)));
  const ra = headers.get("retry-after");
  if (!ra) return null;
  if (/^\d+(\.\d+)?$/.test(ra.trim())) return Math.max(0, Math.round(Number(ra) * 1000));
  const at = Date.parse(ra);
  return Number.isNaN(at) ? null : Math.max(0, at - now);
}

export function markNoRetry(error: AiError, headers: { get(name: string): string | null } | null | undefined): AiError {
  if (headers?.get("x-should-retry")?.trim().toLowerCase() === "false") NO_RETRY.add(error);
  return error;
}

/** 状態の番号から、設計 3.2 の code を決める (両方の AI で共通の所) */
export function codeForStatus(status: number): AiError["code"] {
  if (status === 401) return "invalid_key";
  if (status === 408 || status === 504) return "timeout";
  if (status === 429 || status === 503 || status === 529) return "overloaded";
  if (status >= 500) return "provider_error";
  return "rejected";
}

/** 通信の失敗 (fetch の TypeError など) */
export function connectionError(provider: string, model: string, cause: unknown): AiError {
  const detail = describeCause(cause);
  return aiError("connection", { provider, model, providerMessage: detail });
}

function describeCause(cause: unknown): string | null {
  if (!(cause instanceof Error)) return cause == null ? null : String(cause);
  const inner = (cause as { cause?: unknown }).cause;
  const innerCode = inner && typeof inner === "object" ? (inner as { code?: unknown }).code : undefined;
  const innerMsg = inner instanceof Error ? inner.message : null;
  return [cause.message, typeof innerCode === "string" ? innerCode : null, innerMsg].filter(Boolean).join(": ") || null;
}

/** 長すぎる原文は切る (ログ向け) */
export function clip(text: string | null | undefined, max = 2000): string | null {
  if (text == null) return null;
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
