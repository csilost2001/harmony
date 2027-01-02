/**
 * 1 回の呼び出しの流れ (docs/spec/ai-client.md 3.1):
 *   1. 設定と schema を確かめる → 2. 鍵を聞く → 3. usageStore.check
 *   4. 送る (混雑・通信の失敗は残り時間の中で再送) → 5. 止まった理由を見て、答えを読み、schema で確かめる (違えば聞き直す)
 *   6. usageStore.record に 1 回書き、答えを返すか AiError を投げる
 * 1〜3 で止まったときは AI に何も送らず、record も呼ばない。
 */
import { randomUUID } from "node:crypto";
import { AI_ERROR_CODES, AiError, aiError, isAiError, NO_RETRY, withDetails } from "./errors";
import { DEFAULT_MAX_PRICE_AGE_DAYS, estimateCost } from "./prices";
import { createAnthropicProvider } from "./providers/anthropic";
import { createOpenAiCompatibleProvider } from "./providers/openaiCompatible";
import { checkResponseSchema, compileIssues, validateAgainstSchema } from "./schema";
import type {
  AiCallRequest,
  AiCallResult,
  AiClient,
  AiClientOptions,
  AiCost,
  AiEffort,
  AiInferenceParameters,
  AiIssue,
  AiMessage,
  AiPlannedCall,
  AiProvider,
  AiProviderReply,
  AiProviderRequest,
  AiResponseFormat,
  AiStatus,
  AiUsage,
  AiUsageEntry,
  ModelEndpoint,
} from "./types";

export const DEFAULT_MAX_TOKENS = 16000;
const DEFAULT_TIMEOUT_MS = 60_000;
/** setTimeout が扱える上限 (これを超えると、すぐに発火する) */
const MAX_TIMEOUT_MS = 2_147_483_647;
const DEFAULT_MAX_RETRIES = 2;
const DEFAULT_INVALID_OUTPUT_RETRIES = 1;
const BUILTIN_PROVIDERS = new Set(["anthropic", "openai", "ollama"]);
const EFFORTS = new Set<AiEffort>(["low", "medium", "high", "xhigh", "max"]);
const NETWORK_RETRY_CODES = new Set(["overloaded", "provider_error", "connection"]);
const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const SECRET_REF = /^@secret\.([A-Za-z0-9_.-]+)$/;

type Details = ConstructorParameters<typeof AiError>[2];

function invalid(issues: AiIssue[], details?: Details): AiError {
  const first = issues[0];
  const message = first ? `AI を呼ぶ設定が正しくありません (${first.path || "/"}: ${first.message})` : undefined;
  return aiError("invalid_request", { ...details, issues }, message);
}

function isPlainObjectLike(v: unknown): boolean {
  return typeof v === "object" && v !== null;
}

/** undefined の欄を除く ({ effort: undefined } で defaults を消さないため) */
function defined<T extends object>(o: T | undefined): Partial<T> {
  if (!o) return {};
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** modelEndpoint の設定を確かめる (通信しない) */
function endpointIssues(ep: unknown, overridden: boolean): AiIssue[] {
  const issues: AiIssue[] = [];
  if (!isPlainObject(ep)) return [{ path: "modelEndpoint", message: "modelEndpoint がありません。" }];
  if (typeof ep.provider !== "string" || ep.provider === "") issues.push({ path: "modelEndpoint.provider", message: "provider がありません。" });
  else if (!overridden && !BUILTIN_PROVIDERS.has(ep.provider)) {
    issues.push({
      path: "modelEndpoint.provider",
      message: `provider「${ep.provider}」は部品では動かせません (動かせるのは anthropic / openai / ollama)。AiClientOptions.providers で足してください。`,
    });
  }
  if (typeof ep.model !== "string" || ep.model.trim() === "") issues.push({ path: "modelEndpoint.model", message: "model がありません。" });
  if (ep.endpoint !== undefined) {
    if (typeof ep.endpoint !== "string") issues.push({ path: "modelEndpoint.endpoint", message: "endpoint は URL の文字で書いてください。" });
    else {
      try {
        const u = new URL(ep.endpoint);
        if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("protocol");
      } catch {
        issues.push({ path: "modelEndpoint.endpoint", message: "endpoint は http:// か https:// で始まる URL にしてください。" });
      }
    }
  }
  if (!overridden) {
    const auth = ep.auth;
    if (auth !== undefined && !isPlainObject(auth)) issues.push({ path: "modelEndpoint.auth", message: "auth の書き方が違います。" });
    else {
      const kind = auth?.kind ?? (ep.provider === "ollama" ? "none" : undefined);
      if (kind === undefined) {
        issues.push({ path: "modelEndpoint.auth", message: "鍵の参照 (auth: { kind: \"bearer\", tokenRef: \"@secret.<key>\" }) がありません。" });
      } else if (kind !== "bearer" && kind !== "apiKey" && kind !== "none") {
        issues.push({ path: "modelEndpoint.auth.kind", message: `auth.kind「${String(kind)}」は使えません (bearer / apiKey / none だけ)。` });
      } else if (kind === "none" && ep.provider === "anthropic") {
        issues.push({ path: "modelEndpoint.auth.kind", message: "Claude は鍵が要ります (auth.kind: none は使えません)。" });
      } else if (kind !== "none" && (typeof auth?.tokenRef !== "string" || !SECRET_REF.test(auth.tokenRef))) {
        issues.push({ path: "modelEndpoint.auth.tokenRef", message: "tokenRef は \"@secret.<key>\" の形で書いてください。" });
      }
    }
  }
  issues.push(...parameterIssues(ep.defaults, "modelEndpoint.defaults"));
  return issues;
}

function parameterIssues(p: unknown, path: string): AiIssue[] {
  if (p === undefined) return [];
  if (!isPlainObject(p)) return [{ path, message: "推論の指定は object で書いてください。" }];
  const issues: AiIssue[] = [];
  if (p.maxTokens !== undefined && !(Number.isInteger(p.maxTokens) && (p.maxTokens as number) >= 1)) {
    issues.push({ path: `${path}.maxTokens`, message: "maxTokens は 1 以上の整数にしてください。" });
  }
  if (p.effort !== undefined && !EFFORTS.has(p.effort as AiEffort)) {
    issues.push({ path: `${path}.effort`, message: "effort は low / medium / high / xhigh / max のどれかにしてください。" });
  }
  if (p.stopSequences !== undefined && !(Array.isArray(p.stopSequences) && p.stopSequences.every((s) => typeof s === "string"))) {
    issues.push({ path: `${path}.stopSequences`, message: "stopSequences は文字の配列にしてください。" });
  }
  for (const k of ["temperature", "topP", "topK"]) {
    if (p[k] !== undefined && typeof p[k] !== "number") issues.push({ path: `${path}.${k}`, message: `${k} は数にしてください。` });
  }
  return issues;
}

function messageIssues(messages: unknown): AiIssue[] {
  if (!Array.isArray(messages) || messages.length === 0) return [{ path: "messages", message: "messages が空です。" }];
  const issues: AiIssue[] = [];
  let seenNonSystem = false;
  messages.forEach((m: unknown, i) => {
    const path = `messages[${i}]`;
    if (!isPlainObject(m)) return issues.push({ path, message: "message の書き方が違います。" });
    if (m.role !== "system" && m.role !== "user" && m.role !== "assistant") {
      issues.push({ path: `${path}.role`, message: "role は system / user / assistant のどれかにしてください。" });
    }
    if (m.role === "system") {
      if (seenNonSystem) issues.push({ path: `${path}.role`, message: "system は messages の先頭にだけ置けます。" });
    } else seenNonSystem = true;
    const c = m.content;
    if (typeof c === "string") return;
    if (!Array.isArray(c)) return issues.push({ path: `${path}.content`, message: "content は文字か、塊の配列にしてください。" });
    c.forEach((b: unknown, j) => {
      const bp = `${path}.content[${j}]`;
      if (!isPlainObject(b)) return issues.push({ path: bp, message: "塊の書き方が違います。" });
      if (b.type === "text") {
        if (typeof b.text !== "string") issues.push({ path: `${bp}.text`, message: "text がありません。" });
      } else if (b.type === "image") {
        if (m.role === "system") issues.push({ path: bp, message: "system に画像は置けません。" });
        const s = b.source;
        if (!isPlainObject(s)) issues.push({ path: `${bp}.source`, message: "画像の source がありません。" });
        else if (s.kind === "url") {
          if (typeof s.url !== "string" || !/^https?:\/\//.test(s.url)) issues.push({ path: `${bp}.source.url`, message: "画像の url は http(s) の URL にしてください。" });
        } else if (s.kind === "base64") {
          if (typeof s.data !== "string" || s.data === "") issues.push({ path: `${bp}.source.data`, message: "画像の data がありません。" });
          if (!IMAGE_TYPES.has(s.mediaType as string)) issues.push({ path: `${bp}.source.mediaType`, message: "mediaType は image/jpeg / png / webp / gif のどれかにしてください。" });
        } else issues.push({ path: `${bp}.source.kind`, message: "画像の source.kind は url か base64 にしてください。" });
      } else issues.push({ path: `${bp}.type`, message: "塊の type は text か image にしてください。" });
    });
  });
  if (!seenNonSystem) issues.push({ path: "messages", message: "system のほかに、user の message が要ります。" });
  return issues;
}

function formatIssues(f: unknown): AiIssue[] {
  if (!isPlainObject(f)) return [{ path: "responseFormat", message: "responseFormat の書き方が違います。" }];
  if (f.kind === "text" || f.kind === "streaming" || f.kind === "json") return [];
  if (f.kind !== "structuredObject") return [{ path: "responseFormat.kind", message: "responseFormat.kind は text / streaming / json / structuredObject のどれかにしてください。" }];
  if (!isPlainObject(f.schema)) return [{ path: "responseFormat.schema", message: "structuredObject には schema が要ります。" }];
  if (f.name !== undefined && (typeof f.name !== "string" || !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(f.name))) {
    return [{ path: "responseFormat.name", message: "name は英字で始まる 64 文字までの英数字・_・- にしてください。" }];
  }
  const rules = checkResponseSchema(f.schema).map((i) => ({ path: `responseFormat.schema${i.path}`, message: i.message }));
  return rules.length > 0 ? rules : compileIssues(f.schema);
}

/** 多めの見積もり: ASCII は 2 文字で 1、ほかの文字は 1 文字で 1.5。画像は 1 枚 1600 */
function estimateInputTokens(messages: AiMessage[], format: AiResponseFormat): number {
  let n = 0;
  const addText = (t: string): void => {
    for (const ch of t) n += ch.charCodeAt(0) < 128 ? 0.5 : 1.5;
  };
  for (const m of messages) {
    n += 8;
    if (typeof m.content === "string") addText(m.content);
    else for (const b of m.content) if (b.type === "text") addText(b.text); else n += 1600;
  }
  if (format.kind === "structuredObject") addText(JSON.stringify(format.schema));
  return Math.ceil(n) + 50;
}

function addUsage(total: AiUsage | null, u: AiUsage | null | undefined): AiUsage | null {
  if (!u) return total;
  if (!total) return { ...u };
  return {
    inputTokens: total.inputTokens + u.inputTokens,
    outputTokens: total.outputTokens + u.outputTokens,
    cacheReadTokens: total.cacheReadTokens + u.cacheReadTokens,
    cacheWriteTokens: total.cacheWriteTokens + u.cacheWriteTokens,
    reasoningTokens: total.reasoningTokens === null || u.reasoningTokens === null ? (total.reasoningTokens ?? u.reasoningTokens) : total.reasoningTokens + u.reasoningTokens,
  };
}

/** ```json … ``` で囲まれた答えも読む */
function parseJsonText(text: string): { ok: true; value: unknown } | { ok: false } {
  const t = text.trim();
  const fenced = /^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i.exec(t);
  try {
    return { ok: true, value: JSON.parse(fenced ? fenced[1] : t) };
  } catch {
    return { ok: false };
  }
}

function backoffMs(retry: number): number {
  const base = Math.min(8000, 500 * 2 ** retry);
  return Math.round(base / 2 + Math.random() * (base / 2));
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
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

/** 鍵を、失敗の文・原文・違っている所から消す */
function scrub(error: AiError, secret: string | null): AiError {
  if (!secret || secret.length < 4) return error;
  const clean = (s: string | null): string | null => (s == null ? s : s.split(secret).join("***"));
  const hit = [error.message, error.providerMessage, error.providerCode, ...error.issues.map((i) => i.message)].some((s) => s?.includes(secret));
  if (!hit) return error;
  const e = new AiError(error.code, clean(error.message) ?? "", {
    ...pickDetails(error),
    providerMessage: clean(error.providerMessage),
    providerCode: clean(error.providerCode),
    issues: error.issues.map((i) => ({ path: i.path, message: clean(i.message) ?? "" })),
  });
  if (NO_RETRY.has(error)) NO_RETRY.add(e);
  return e;
}

function pickDetails(e: AiError): NonNullable<Details> {
  return {
    retryable: e.retryable, callId: e.callId, provider: e.provider, model: e.model, status: e.status,
    providerCode: e.providerCode, providerMessage: e.providerMessage, requestId: e.requestId,
    retryAfterMs: e.retryAfterMs, limitSource: e.limitSource, resetsAt: e.resetsAt,
    refusalCategory: e.refusalCategory, issues: e.issues, usage: e.usage, cost: e.cost,
  };
}

/** 差し替えた provider が AiError でないものを投げたとき */
function toAiError(e: unknown, ep: ModelEndpoint): AiError {
  if (isAiError(e)) return e;
  if (isPlainObject(e) && typeof e.code === "string" && (AI_ERROR_CODES as string[]).includes(e.code)) {
    return aiError(e.code as AiError["code"], { provider: ep.provider, model: ep.model });
  }
  return aiError("provider_error", { provider: ep.provider, model: ep.model, providerMessage: e instanceof Error ? e.message.slice(0, 2000) : null });
}

export function createAiClient(options: AiClientOptions): AiClient {
  if (!options || typeof options.getSecret !== "function") {
    throw new TypeError("createAiClient: getSecret が要ります (鍵を使わない試験でも () => null を渡してください)");
  }
  const now = options.now ?? (() => new Date());
  const maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
  const invalidOutputRetries = Math.max(0, options.invalidOutputRetries ?? DEFAULT_INVALID_OUTPUT_RETRIES);
  const maxPriceAgeDays = options.maxPriceAgeDays ?? DEFAULT_MAX_PRICE_AGE_DAYS;
  /** 単価の表や now() が壊れていても、費用は unknown にして流れを止めない (record を取りこぼさない) */
  const costOf = (provider: string, model: string, usage: AiUsage | null): AiCost => {
    try {
      return estimateCost({ provider, model, usage }, { prices: options.prices, maxPriceAgeDays, now: now() });
    } catch {
      return { status: "unknown", usd: null, price: null };
    }
  };

  const overrideFor = (provider: unknown): AiProvider | null => {
    if (typeof provider !== "string") return options.providers?.["*"] ?? null;
    return options.providers?.[provider] ?? options.providers?.["*"] ?? null;
  };

  /** 鍵を聞き、動かす provider を決める。差し替えた provider では鍵を聞かない */
  async function resolveProvider(ep: ModelEndpoint): Promise<{ provider: AiProvider; secret: string | null }> {
    const override = overrideFor(ep.provider);
    if (override) return { provider: override, secret: null };
    const kind = ep.auth?.kind ?? (ep.provider === "ollama" ? "none" : undefined);
    let secret: string | null = null;
    if (kind !== "none") {
      const key = SECRET_REF.exec(ep.auth?.tokenRef ?? "")?.[1] ?? "";
      let value: string | null | undefined;
      try {
        value = await options.getSecret(key);
      } catch {
        value = null;
      }
      if (typeof value !== "string" || value.trim() === "") {
        throw aiError("missing_key", { provider: ep.provider, model: ep.model });
      }
      secret = value.trim();
      // HTTP のヘッダーに入らない文字 (全角など) は、送る前に鍵の誤りとする (通信の失敗にしない)
      if (!/^[\x21-\x7e]+$/.test(secret)) throw aiError("invalid_key", { provider: ep.provider, model: ep.model }, "AI の鍵に使えない文字が入っています。貼り直してください。");
    }
    const provider = ep.provider === "anthropic" ? createAnthropicProvider(secret ?? "") : createOpenAiCompatibleProvider(secret);
    return { provider, secret };
  }

  async function call(request: AiCallRequest): Promise<AiCallResult> {
    let startedAt: Date;
    try {
      startedAt = now();
      if (!(startedAt instanceof Date) || Number.isNaN(startedAt.getTime())) startedAt = new Date();
    } catch {
      startedAt = new Date();
    }
    const t0 = Date.now();
    const callId = randomUUID();
    const ep = request?.modelEndpoint;
    const providerName = isPlainObject(ep) && typeof ep.provider === "string" ? ep.provider : null;
    const modelName = isPlainObject(ep) && typeof ep.model === "string" ? ep.model : null;
    const base = { callId, provider: providerName, model: modelName };

    // 1. 設定と schema
    const format: AiResponseFormat = request?.responseFormat ?? { kind: "text" };
    const issues = [
      ...endpointIssues(ep, overrideFor(providerName) !== null),
      ...messageIssues(request?.messages),
      ...formatIssues(format),
      ...parameterIssues(request?.parameters, "parameters"),
    ];
    const effectiveTimeout = request?.timeoutMs ?? options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!(typeof effectiveTimeout === "number" && Number.isFinite(effectiveTimeout) && effectiveTimeout > 0 && effectiveTimeout <= MAX_TIMEOUT_MS)) {
      issues.push({ path: request?.timeoutMs !== undefined ? "timeoutMs" : "options.timeoutMs", message: `timeoutMs は 1 から ${MAX_TIMEOUT_MS} までの数 (ms) にしてください。` });
    }
    const sig = request?.signal as unknown;
    if (sig !== undefined && !(isPlainObjectLike(sig) && typeof (sig as AbortSignal).addEventListener === "function" && typeof (sig as AbortSignal).aborted === "boolean")) {
      issues.push({ path: "signal", message: "signal は AbortSignal にしてください。" });
    }
    let clonedEndpoint: ModelEndpoint | null = null;
    if (issues.length === 0) {
      try {
        clonedEndpoint = structuredClone(ep);
      } catch {
        issues.push({ path: "modelEndpoint", message: "modelEndpoint は JSON で表せる値だけにしてください。" });
      }
    }
    if (issues.length > 0) throw invalid(issues, base);
    const parameters: AiInferenceParameters & { maxTokens: number } = {
      ...defined(ep.defaults),
      ...defined(request.parameters),
      maxTokens: request.parameters?.maxTokens ?? ep.defaults?.maxTokens ?? DEFAULT_MAX_TOKENS,
    };
    const providerRequest: AiProviderRequest = {
      modelEndpoint: clonedEndpoint as ModelEndpoint,
      messages: request.messages,
      responseFormat: format,
      parameters,
    };

    // 時間切れと中止は、ここから数える (鍵の読み出し・上限の確かめも「全体の時間」に入る。待ち続けない)
    const timeoutMs = effectiveTimeout;
    const deadline = Date.now() + timeoutMs;
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort(new Error("timeout"));
    }, timeoutMs);
    const onUserAbort = (): void => ctrl.abort(new Error("aborted"));
    if (request.signal?.aborted) onUserAbort();
    else request.signal?.addEventListener("abort", onUserAbort, { once: true });
    const stopped = (): AiError => aiError(timedOut ? "timeout" : "aborted", base);
    const abortPromise = new Promise<never>((_, reject) => {
      const fire = (): void => reject(stopped());
      if (ctrl.signal.aborted) fire();
      else ctrl.signal.addEventListener("abort", fire, { once: true });
    });
    abortPromise.catch(() => undefined);

    // 2〜3 は、時間切れ・中止と競わせる。止まったときは送っていないので record は呼ばない
    const prepare = async (): Promise<{ provider: AiProvider; secret: string | null; planned: AiPlannedCall }> => {
      // 2. 鍵
      let resolved: { provider: AiProvider; secret: string | null };
      try {
        resolved = await resolveProvider(ep);
      } catch (e) {
        throw withDetails(toAiError(e, ep), base);
      }

      // 3. 上限
      const estimatedInputTokens = estimateInputTokens(request.messages, format);
      const sends = 1 + (format.kind === "json" || format.kind === "structuredObject" ? invalidOutputRetries : 0);
      const planned: AiPlannedCall = {
        callId,
        at: startedAt.toISOString(),
        purpose: request.purpose ?? null,
        provider: ep.provider,
        model: ep.model,
        estimatedInputTokens,
        maxOutputTokens: parameters.maxTokens,
        estimatedMaxCost: costOf(ep.provider, ep.model, {
          inputTokens: estimatedInputTokens * sends,
          outputTokens: parameters.maxTokens * sends,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          reasoningTokens: null,
        }),
      };
      const store = options.usageStore;
      if (store) {
        let decision;
        try {
          decision = await store.check(structuredClone(planned));
        } catch (e) {
          throw aiError("usage_store_failed", { ...base, providerMessage: e instanceof Error ? e.message.slice(0, 2000) : null });
        }
        if (!decision || decision.allowed !== true) {
          const d = (decision ?? {}) as { message?: string; resetsAt?: string };
          throw aiError("limit_reached", { ...base, limitSource: "app", resetsAt: d.resetsAt ?? null }, d.message || undefined);
        }
      }
      return { provider: resolved.provider, secret: resolved.secret, planned };
    };
    let prepared: { provider: AiProvider; secret: string | null; planned: AiPlannedCall };
    let preparing: Promise<{ provider: AiProvider; secret: string | null; planned: AiPlannedCall }> | null = null;
    try {
      if (ctrl.signal.aborted) throw stopped();
      preparing = prepare();
      preparing.catch(() => undefined); // 時間切れで先に抜けたあとの失敗を、拾われない失敗にしない
      prepared = await Promise.race([preparing, abortPromise]);
    } catch (e) {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", onUserAbort);
      const err = toAiError(e, ep);
      const store = options.usageStore;
      if (store && preparing && ctrl.signal.aborted && (err.code === "timeout" || err.code === "aborted")) {
        // 時間切れ・中止で先に抜けたあと、遅れて check が allowed を返したら、record を 1 回だけ呼ぶ
        // (3 章: allowed を返した呼び出しごとに必ず 1 回。check で仮に足した額を外せるように)。送っていないので attempts 0・usage null
        const outcome = err.code;
        preparing.then(
          async ({ planned: p }) => {
            const entry: AiUsageEntry = { ...p, outcome, servedModel: null, usage: null, cost: costOf(ep.provider, ep.model, null), attempts: 0, durationMs: Date.now() - t0, requestId: null };
            try {
              await store.record(entry);
            } catch {
              // 記録の失敗は、もう返した失敗に足せない
            }
          },
          () => undefined, // check が断った・投げた・鍵が無いときは、今のまま呼ばない
        );
      }
      throw err;
    }
    const { provider, secret, planned } = prepared;
    const store = options.usageStore;

    let attempts = 0;
    let netRetries = 0;
    let outputRetries = 0;
    let usage: AiUsage | null = null;
    const warnings = new Set<string>();
    let lastReply: AiProviderReply | null = null;

    const finish = async (outcome: AiUsageEntry["outcome"], servedModel: string | null, requestId: string | null): Promise<{ recorded: boolean; cost: AiCost; durationMs: number }> => {
      const cost = costOf(ep.provider, ep.model, usage);
      const durationMs = Date.now() - t0;
      let recorded = false;
      if (store) {
        const entry: AiUsageEntry = { ...planned, outcome, servedModel, usage: usage ? { ...usage } : null, cost, attempts, durationMs, requestId };
        try {
          await store.record(entry);
          recorded = true;
        } catch {
          recorded = false;
        }
      }
      return { recorded, cost, durationMs };
    };

    try {
      for (;;) {
        if (ctrl.signal.aborted) throw stopped();
        attempts++;
        let reply: AiProviderReply;
        try {
          reply = await Promise.race([provider.send(providerRequest, ctrl.signal), abortPromise]);
        } catch (raw) {
          let e = toAiError(raw, ep);
          if (ctrl.signal.aborted && (e.code === "aborted" || e.code === "timeout" || e.code === "connection")) e = stopped();
          usage = addUsage(usage, e.usage);
          lastReply = null;
          if (e.code === "invalid_output" && outputRetries < invalidOutputRetries) {
            outputRetries++;
            continue;
          }
          if (NETWORK_RETRY_CODES.has(e.code) && netRetries < maxRetries && !NO_RETRY.has(e)) {
            const wait = e.retryAfterMs ?? backoffMs(netRetries);
            if (Date.now() + wait >= deadline) throw withDetails(e, { retryAfterMs: wait });
            netRetries++;
            try {
              await sleep(wait, ctrl.signal);
            } catch {
              throw stopped();
            }
            continue;
          }
          throw e;
        }
        lastReply = reply;
        usage = addUsage(usage, reply.usage);
        for (const w of reply.warnings ?? []) warnings.add(w);
        const meta = { provider: ep.provider, model: reply.model || ep.model, requestId: reply.requestId ?? null };

        if (format.kind === "text" || format.kind === "streaming") {
          const { recorded, cost, durationMs } = await finish("ok", meta.model, meta.requestId);
          return {
            kind: "text",
            text: reply.text,
            callId,
            provider: ep.provider,
            requestedModel: ep.model,
            model: meta.model,
            finishReason: reply.finishReason,
            usage,
            cost,
            durationMs,
            attempts,
            requestId: meta.requestId,
            usageRecorded: recorded,
            warnings: [...warnings],
          };
        }
        // 形のある答え: 止まった理由を先に見る
        if (reply.finishReason === "max_tokens") {
          throw aiError("truncated", { ...base, model: meta.model, requestId: meta.requestId });
        }
        const parsed = parseJsonText(reply.text);
        const outputIssues: AiIssue[] = !parsed.ok
          ? [{ path: "", message: "答えが JSON として読めません。" }]
          : format.kind === "structuredObject"
            ? validateAgainstSchema(format.schema, parsed.value)
            : [];
        if (outputIssues.length > 0) {
          if (outputRetries < invalidOutputRetries) {
            outputRetries++;
            continue;
          }
          throw aiError("invalid_output", { ...base, model: meta.model, requestId: meta.requestId, issues: outputIssues });
        }
        const { recorded, cost, durationMs } = await finish("ok", meta.model, meta.requestId);
        return {
          kind: "object",
          object: (parsed as { ok: true; value: unknown }).value,
          raw: reply.text,
          callId,
          provider: ep.provider,
          requestedModel: ep.model,
          model: meta.model,
          finishReason: reply.finishReason,
          usage,
          cost,
          durationMs,
          attempts,
          requestId: meta.requestId,
          usageRecorded: recorded,
          warnings: [...warnings],
        };
      }
    } catch (raw) {
      const e = toAiError(raw, ep);
      const servedModel = lastReply?.model ?? null;
      const { cost } = await finish(e.code, servedModel, e.requestId ?? lastReply?.requestId ?? null);
      throw scrub(withDetails(e, { callId, provider: ep.provider, model: e.model ?? ep.model, usage, cost }), secret);
    } finally {
      clearTimeout(timer);
      request.signal?.removeEventListener("abort", onUserAbort);
    }
  }

  async function status(ep: ModelEndpoint): Promise<AiStatus> {
    const issues = endpointIssues(ep, overrideFor(isPlainObject(ep) ? ep.provider : undefined) !== null);
    if (issues.length > 0) return { ready: false, code: "invalid_request", message: invalid(issues).message };
    try {
      await resolveProvider(ep);
      return { ready: true };
    } catch (e) {
      const err = toAiError(e, ep);
      return { ready: false, code: err.code === "missing_key" ? "missing_key" : "invalid_request", message: err.message };
    }
  }

  async function verify(ep: ModelEndpoint, opts?: { timeoutMs?: number; signal?: AbortSignal }): Promise<{ modelFound: boolean }> {
    const issues = endpointIssues(ep, overrideFor(isPlainObject(ep) ? ep.provider : undefined) !== null);
    if (issues.length > 0) throw invalid(issues, { provider: ep?.provider ?? null, model: ep?.model ?? null });
    const { provider, secret } = await resolveProvider(ep);
    if (!provider.verify) throw aiError("invalid_request", { provider: ep.provider, model: ep.model }, "この provider は鍵の確かめができません。");
    const timeoutMs = opts?.timeoutMs ?? options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!(typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0 && timeoutMs <= MAX_TIMEOUT_MS)) {
      throw invalid([{ path: "timeoutMs", message: `timeoutMs は 1 から ${MAX_TIMEOUT_MS} までの数 (ms) にしてください。` }], { provider: ep.provider, model: ep.model });
    }
    const ctrl = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      ctrl.abort(new Error("timeout"));
    }, timeoutMs);
    const onUserAbort = (): void => ctrl.abort(new Error("aborted"));
    if (opts?.signal?.aborted) onUserAbort();
    else opts?.signal?.addEventListener("abort", onUserAbort, { once: true });
    try {
      const abortPromise = new Promise<never>((_, reject) => {
        const fire = (): void => reject(aiError(timedOut ? "timeout" : "aborted", { provider: ep.provider, model: ep.model }));
        if (ctrl.signal.aborted) fire();
        else ctrl.signal.addEventListener("abort", fire, { once: true });
      });
      abortPromise.catch(() => undefined);
      return await Promise.race([provider.verify(ep, ctrl.signal), abortPromise]);
    } catch (raw) {
      let e = toAiError(raw, ep);
      if (ctrl.signal.aborted && (e.code === "aborted" || e.code === "connection")) e = aiError(timedOut ? "timeout" : "aborted", { provider: ep.provider, model: ep.model });
      throw scrub(e, secret);
    } finally {
      clearTimeout(timer);
      opts?.signal?.removeEventListener("abort", onUserAbort);
    }
  }

  return { call: call as AiClient["call"], status, verify };
}

/** flow の定義が project の定義より優先。無ければ AiError("invalid_request") */
export function resolveModelEndpoint(
  modelRef: string,
  projectCatalog: { modelEndpoints?: Record<string, ModelEndpoint> } | null | undefined,
  flowCatalog?: { modelEndpoints?: Record<string, ModelEndpoint> } | null,
): ModelEndpoint {
  const own = (c: { modelEndpoints?: Record<string, ModelEndpoint> } | null | undefined): ModelEndpoint | undefined => {
    const m = c?.modelEndpoints;
    return m && Object.prototype.hasOwnProperty.call(m, modelRef) ? m[modelRef] : undefined;
  };
  const hit = own(flowCatalog) ?? own(projectCatalog);
  if (!hit) {
    throw aiError(
      "invalid_request",
      { issues: [{ path: `modelEndpoints.${modelRef}`, message: `modelEndpoints に「${modelRef}」がありません。` }] },
      `AI のモデルの設定「${modelRef}」がありません。`,
    );
  }
  return hit;
}
