/**
 * 試験用の偽の AI。鍵も通信も要らない。AiClientOptions.providers に入れて使う。
 *   createAiClient({ getSecret: () => null, providers: { "*": createFakeAi({ object: { tags: [] } }) } })
 */
import { AiError, DEFAULT_MESSAGES, isAiError } from "./errors";
import type { AiProviderReply, AiProviderRequest, AiUsage, FakeAi, FakeAiReply } from "./types";

const FAKE_USAGE: AiUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: null };

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(t);
      reject(signal.reason);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** 配列は順に返し、使い切ったら最後をくり返す */
export function createFakeAi(
  replies: FakeAiReply | FakeAiReply[] | ((request: AiProviderRequest, index: number) => FakeAiReply | Promise<FakeAiReply>),
): FakeAi {
  const calls: AiProviderRequest[] = [];
  const pick = async (request: AiProviderRequest, index: number): Promise<FakeAiReply> => {
    if (typeof replies === "function") return replies(request, index);
    if (Array.isArray(replies)) {
      if (replies.length === 0) throw new Error("createFakeAi: 返事が 1 つもありません");
      return replies[Math.min(index, replies.length - 1)];
    }
    return replies;
  };
  return {
    calls,
    async send(request, signal): Promise<AiProviderReply> {
      const index = calls.length;
      calls.push(structuredClone(request));
      const reply = await pick(request, index);
      if (reply.delayMs && reply.delayMs > 0) await wait(reply.delayMs, signal);
      if ("error" in reply) {
        const e = reply.error;
        throw isAiError(e) ? e : new AiError(e, DEFAULT_MESSAGES[e] ?? "AI の呼び出しに失敗しました。", {
          provider: request.modelEndpoint.provider,
          model: request.modelEndpoint.model,
          ...(e === "limit_reached" ? { limitSource: "provider" as const } : {}),
        });
      }
      const text = "text" in reply ? reply.text : JSON.stringify(reply.object);
      return {
        text,
        finishReason: "end_turn",
        model: request.modelEndpoint.model,
        usage: reply.usage === undefined ? { ...FAKE_USAGE } : reply.usage,
        requestId: `fake-${index + 1}`,
      };
    },
    async verify() {
      return { modelFound: true };
    },
  };
}
