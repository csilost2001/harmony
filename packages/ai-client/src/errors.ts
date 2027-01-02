import type { AiCost, AiIssue, AiUsage } from "./types";

export type AiErrorCode =
  | "missing_key" | "invalid_key" | "timeout" | "aborted" | "overloaded" | "limit_reached"
  | "invalid_output" | "truncated" | "refused" | "connection" | "rejected" | "provider_error"
  | "invalid_request" | "usage_store_failed";

/** 同じ内容で、あとでもう一度押す意味があるか (設計 3.2 の表) */
const RETRYABLE: Record<AiErrorCode, boolean> = {
  missing_key: false,
  invalid_key: false,
  timeout: true,
  aborted: true,
  overloaded: true,
  limit_reached: false,
  invalid_output: true,
  truncated: false,
  refused: false,
  connection: true,
  rejected: false,
  provider_error: true,
  invalid_request: false,
  usage_store_failed: true,
};

/** そのまま画面に出せる短い文。AI の側の原文・鍵・渡した文は入れない */
export const DEFAULT_MESSAGES: Record<AiErrorCode, string> = {
  missing_key: "AI の鍵が設定されていません。",
  invalid_key: "AI の鍵が正しくないか、取り消されています。",
  timeout: "AI の答えが時間内に返りませんでした。",
  aborted: "AI の呼び出しを中止しました。",
  overloaded: "AI が混み合っています。少し待ってからもう一度お試しください。",
  limit_reached: "AI の利用の上限に達しました。",
  invalid_output: "AI の答えが決めた形になりませんでした。もう一度お試しください。",
  truncated: "AI の答えが長すぎて、途中で切れました。",
  refused: "AI が答えを断りました。",
  connection: "AI につながりませんでした。",
  rejected: "AI に断られました。モデル名・残高・利用額の上限を確かめてください。",
  provider_error: "AI の側で問題が起きました。少し待ってからもう一度お試しください。",
  invalid_request: "AI を呼ぶ設定が正しくありません。",
  usage_store_failed: "AI の使用量を確かめられませんでした。",
};

export const AI_ERROR_CODES = Object.keys(RETRYABLE) as AiErrorCode[];

const BRAND = Symbol.for("@harmony/ai-client.AiError");
const UNKNOWN_COST: AiCost = { status: "unknown", usd: null, price: null };

export class AiError extends Error {
  readonly code: AiErrorCode;
  /** 同じ内容で、あとでもう一度押す意味があるか */
  readonly retryable: boolean;
  readonly callId: string | null;
  readonly provider: string | null;
  readonly model: string | null;
  readonly status: number | null;
  readonly providerCode: string | null;
  /** AI の側の原文。管理する人の画面とログ用 */
  readonly providerMessage: string | null;
  readonly requestId: string | null;
  readonly retryAfterMs: number | null;
  /** limit_reached のとき: アプリの上限か、AI の提供元の上限か */
  readonly limitSource: "app" | "provider" | null;
  readonly resetsAt: string | null;
  readonly refusalCategory: string | null;
  /** invalid_output / invalid_request の、違っている所 */
  readonly issues: AiIssue[];
  /** 失敗しても料金はかかることがある */
  readonly usage: AiUsage | null;
  readonly cost: AiCost;

  constructor(
    code: AiErrorCode,
    message: string,
    details?: Partial<Omit<AiError, "code" | "message" | "name" | "stack" | "cause">> & { cause?: unknown },
  ) {
    super(message, details && "cause" in details && details.cause !== undefined ? { cause: details.cause } : undefined);
    this.name = "AiError";
    this.code = code;
    this.retryable = details?.retryable ?? RETRYABLE[code] ?? false;
    this.callId = details?.callId ?? null;
    this.provider = details?.provider ?? null;
    this.model = details?.model ?? null;
    this.status = details?.status ?? null;
    this.providerCode = details?.providerCode ?? null;
    this.providerMessage = details?.providerMessage ?? null;
    this.requestId = details?.requestId ?? null;
    this.retryAfterMs = details?.retryAfterMs ?? null;
    this.limitSource = details?.limitSource ?? null;
    this.resetsAt = details?.resetsAt ?? null;
    this.refusalCategory = details?.refusalCategory ?? null;
    this.issues = details?.issues ? [...details.issues] : [];
    this.usage = details?.usage ?? null;
    this.cost = details?.cost ?? UNKNOWN_COST;
    Object.defineProperty(this, BRAND, { value: true, enumerable: false });
  }
}

/** instanceof の代わり。部品が 2 つ入っていても見分けられる */
export function isAiError(error: unknown): error is AiError {
  return typeof error === "object" && error !== null && (error as Record<symbol, unknown>)[BRAND] === true;
}

/** code の既定の文で AiError を作る */
export function aiError(
  code: AiErrorCode,
  details?: ConstructorParameters<typeof AiError>[2],
  message?: string,
): AiError {
  return new AiError(code, message ?? DEFAULT_MESSAGES[code], details);
}

/** 既にある AiError に、呼び出しの情報を足した写しを作る (読み取り専用の欄なので作り直す) */
export function withDetails(error: AiError, details: ConstructorParameters<typeof AiError>[2]): AiError {
  const merged = new AiError(error.code, error.message, {
    retryable: error.retryable,
    callId: error.callId,
    provider: error.provider,
    model: error.model,
    status: error.status,
    providerCode: error.providerCode,
    providerMessage: error.providerMessage,
    requestId: error.requestId,
    retryAfterMs: error.retryAfterMs,
    limitSource: error.limitSource,
    resetsAt: error.resetsAt,
    refusalCategory: error.refusalCategory,
    issues: error.issues,
    usage: error.usage,
    cost: error.cost,
    ...details,
  });
  if (error.stack) merged.stack = error.stack.replace(/^[^\n]*/, `AiError: ${merged.message}`);
  if (NO_RETRY.has(error)) NO_RETRY.add(merged);
  return merged;
}

/** x-should-retry: false のように、再送してはいけない失敗の印 (部品の中だけで使う) */
export const NO_RETRY = new WeakSet<AiError>();
