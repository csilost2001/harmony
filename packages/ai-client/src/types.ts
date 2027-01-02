/**
 * 公開する型 (使う側のアプリとの約束)。docs/spec/ai-client.md の 3 章と同じ。
 * ここを変えると使う側のアプリが壊れるので、変えるときは版の真ん中の数を上げ、CHANGELOG に「使う側で直すこと」を書く。
 */
import type { AiError, AiErrorCode } from "./errors";

// ---- 設計の言葉 (modelEndpoints / aiCall) と同じ形 ----

export type AiEffort = "low" | "medium" | "high" | "xhigh" | "max";

export interface AiInferenceParameters {
  /** 答えの上限。考える分も含む。省くと 16000 */
  maxTokens?: number;
  /** どれだけ考えるか。省くと、モデルの既定 */
  effort?: AiEffort;
  stopSequences?: string[];
  /** 次の 3 つは Claude には送らない (warnings に残す)。topK は OpenAI 互換にも送らない */
  temperature?: number;
  topP?: number;
  topK?: number;
}

/** 設計の modelEndpoints の 1 件。JSON をそのまま渡せる */
export interface ModelEndpoint {
  /** 部品が動かすのは "anthropic" | "openai" | "ollama"。ほかは AiClientOptions.providers で足す */
  provider: string;
  model: string;
  endpoint?: string;
  /** kind は bearer / apiKey / none だけ。tokenRef は "@secret.<key>" */
  auth?: { kind: string; tokenRef?: string };
  defaults?: AiInferenceParameters;
  /** 部品は読まない */
  fallback?: string;
  description?: string;
}

/** fileRef は、アプリが base64 に直してから渡す */
export type AiImageSource =
  | { kind: "url"; url: string }
  | { kind: "base64"; data: string; mediaType: "image/jpeg" | "image/png" | "image/webp" | "image/gif" };

export type AiContentBlock =
  | { type: "text"; text: string }
  | { type: "image"; source: AiImageSource };

/** 式 (@…) と spread は、アプリが解いてから渡す */
export interface AiMessage {
  role: "system" | "user" | "assistant";
  content: string | AiContentBlock[];
}

/** streaming は、終わってからの全文を返す (途中は流さない) */
export type AiTextFormat = { kind: "text" } | { kind: "streaming"; description?: string };
export type AiObjectFormat =
  | { kind: "json"; description?: string }
  | { kind: "structuredObject"; schema: Record<string, unknown>; name?: string };
export type AiResponseFormat = AiTextFormat | AiObjectFormat;

// ---- 呼ぶ ----

export interface AiCallRequest {
  modelEndpoint: ModelEndpoint;
  messages: AiMessage[];
  /** 省くと { kind: "text" } */
  responseFormat?: AiResponseFormat;
  /** modelEndpoint.defaults より優先 */
  parameters?: AiInferenceParameters;
  /** 再送も含めた全体の時間。省くと AiClientOptions.timeoutMs */
  timeoutMs?: number;
  /** 中止の合図 */
  signal?: AbortSignal;
  /** 何のための呼び出しか。使用量の記録に残る短い名前。個人の情報を入れない */
  purpose?: string;
}

/** inputTokens は、キャッシュの分を含まない */
export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** outputTokens のうち、考えた分。分からなければ null */
  reasoningTokens: number | null;
}

export type AiFinishReason = "end_turn" | "stop_sequence" | "max_tokens" | "other";

export interface AiResultMeta {
  callId: string;
  provider: string;
  requestedModel: string;
  /** 実際に答えたモデル (AI の返事に書かれた名前) */
  model: string;
  finishReason: AiFinishReason;
  /** 再送の分も足した量。サーバーが返さなければ null */
  usage: AiUsage | null;
  cost: AiCost;
  durationMs: number;
  attempts: number;
  requestId: string | null;
  /** false なら、使用量の記録に失敗した (答えは正しい) */
  usageRecorded: boolean;
  /** 送らなかった指定など。画面でなくログ向け */
  warnings: string[];
}
export interface AiTextResult extends AiResultMeta { kind: "text"; text: string }
export interface AiObjectResult<T = unknown> extends AiResultMeta { kind: "object"; object: T; raw: string }
export type AiCallResult = AiTextResult | AiObjectResult;

export interface AiClient {
  /** 失敗はすべて AiError で投げる */
  call<T = unknown>(request: AiCallRequest & { responseFormat: AiObjectFormat }): Promise<AiObjectResult<T>>;
  call(request: AiCallRequest & { responseFormat?: AiTextFormat }): Promise<AiTextResult>;
  call(request: AiCallRequest): Promise<AiCallResult>;
  /** 通信しない。鍵があるか・設定が正しいかだけを見る。AI の欄を出すかどうかに使う */
  status(modelEndpoint: ModelEndpoint): Promise<AiStatus>;
  /** 鍵を貼った直後の確かめ。モデルの一覧を読むだけで、料金はかからない。残高があるかは分からない */
  verify(modelEndpoint: ModelEndpoint, options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<{ modelFound: boolean }>;
}
export type AiStatus =
  | { ready: true }
  | { ready: false; code: "missing_key" | "invalid_request"; message: string };

export interface AiClientOptions {
  /** "@secret.anthropicApiKey" なら key は "anthropicApiKey"。呼ぶたびに聞くので、貼った鍵はすぐ効く */
  getSecret(key: string): string | null | undefined | Promise<string | null | undefined>;
  /** 省くと、記録も上限も無し */
  usageStore?: AiUsageStore;
  /** 部品の単価の表より優先 */
  prices?: ModelPrice[];
  /** 単価を「古い」とする日数。既定 90 */
  maxPriceAgeDays?: number;
  /** 既定 60000 */
  timeoutMs?: number;
  /** 混雑・通信の失敗のときの再送の回数。既定 2 */
  maxRetries?: number;
  /** 答えの形が違ったときの聞き直しの回数。既定 1 */
  invalidOutputRetries?: number;
  /** 差し替え。キーは provider の名前。"*" はすべて */
  providers?: Record<string, AiProvider>;
  now?: () => Date;
}

// ---- 失敗 ----

export interface AiIssue { path: string; message: string }

// ---- 使用量と上限 (中身はアプリが書く) ----

export interface AiUsageStore {
  /** 送る前に 1 回。投げたら usage_store_failed で、送らない */
  check(call: AiPlannedCall): AiLimitDecision | Promise<AiLimitDecision>;
  /** check が allowed を返した呼び出しごとに、成功でも失敗でも、必ず 1 回 */
  record(entry: AiUsageEntry): void | Promise<void>;
}
export interface AiPlannedCall {
  callId: string;
  /** 始めた時刻 (ISO 8601) */
  at: string;
  purpose: string | null;
  provider: string;
  model: string;
  /** 多めの見積もり */
  estimatedInputTokens: number;
  maxOutputTokens: number;
  /** 聞き直しの分も入れた、いちばん高い場合 */
  estimatedMaxCost: AiCost;
}
export type AiLimitDecision =
  | { allowed: true }
  | { allowed: false; message?: string; resetsAt?: string };
/** 渡した文や答えは入らない */
export interface AiUsageEntry extends AiPlannedCall {
  outcome: "ok" | AiErrorCode;
  servedModel: string | null;
  /** 時間切れ・中止・切断では null。料金はかかったかもしれない */
  usage: AiUsage | null;
  cost: AiCost;
  attempts: number;
  durationMs: number;
  requestId: string | null;
}

// ---- 費用 (100 万トークンあたりの米ドル) ----

export interface ModelPrice {
  provider: string;
  model: string;
  inputPerMTok: number;
  outputPerMTok: number;
  cacheReadPerMTok?: number;
  cacheWritePerMTok?: number;
  /** 入力 (キャッシュも含む) がこの数を超えたら、その呼び出し全部がこの単価 */
  longPrompt?: {
    overInputTokens: number;
    inputPerMTok: number;
    outputPerMTok: number;
    cacheReadPerMTok?: number;
    cacheWritePerMTok?: number;
  };
  /** 公式の価格表で確かめた日 (YYYY-MM-DD) */
  checkedOn: string;
  sourceUrl?: string;
}
export type AiCost =
  | { status: "known" | "stale"; usd: number; price: ModelPrice }
  | { status: "unknown"; usd: null; price: null };

// ---- 差し替え口と、試験用の偽の AI ----

export interface AiProvider {
  /** 失敗は AiError で投げる。再送・形の確かめ・記録は、呼ぶ側がする */
  send(request: AiProviderRequest, signal: AbortSignal): Promise<AiProviderReply>;
  verify?(modelEndpoint: ModelEndpoint, signal: AbortSignal): Promise<{ modelFound: boolean }>;
}
/** 鍵は入らない */
export interface AiProviderRequest {
  modelEndpoint: ModelEndpoint;
  messages: AiMessage[];
  responseFormat: AiResponseFormat;
  parameters: AiInferenceParameters & { maxTokens: number };
}
export interface AiProviderReply {
  text: string;
  finishReason: AiFinishReason;
  model: string;
  usage: AiUsage | null;
  requestId?: string | null;
  warnings?: string[];
}
export type FakeAiReply =
  | { text: string; usage?: AiUsage | null; delayMs?: number }
  | { object: unknown; usage?: AiUsage | null; delayMs?: number }
  | { error: AiError | AiErrorCode; delayMs?: number };
export interface FakeAi extends AiProvider { readonly calls: readonly AiProviderRequest[] }
