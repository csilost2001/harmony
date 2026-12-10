// 外部システムの呼び出しの土台 (プロジェクトに 1 つ。設計の値は持たない)。
// 生成元: ai-skills/generate-code/templates/backend/typescript-nestjs/EXTERNAL_SYSTEM.md (#1630)
//
// 1 回の呼び出しの結果を、設計の outcomes と同じ 3 つ (success / failure / timeout) に分けて返す。
// 例外にはしない (abort にするかどうかは、呼ぶ側の Service が outcomes に従って決める)。
// フレームワークに依存しない (Node 18 以降の fetch と AbortController だけ)。試験で偽の相手に向けられる。

export type Outcome<T> =
  | { kind: 'success'; status: number; body: T }
  | { kind: 'failure'; reason: 'status' | 'network' | 'criteria' | 'circuitOpen' | 'auth'; status?: number; body?: unknown; error?: string }
  | { kind: 'timeout'; timeoutMs: number };

/** 目録の retryPolicy (外部システムの目録か工程の errorHandling.retryPolicy) */
export interface RetryPolicy {
  maxAttempts: number;
  backoff?: 'fixed' | 'exponential';
  initialDelayMs?: number;
}

/** 目録・工程の circuitBreaker。failureThreshold 回続けて失敗したら開き、timeout ミリ秒は呼ばずに失敗にする */
export interface CircuitBreakerConfig {
  failureThreshold: number;
  timeout: number;
  halfOpenMaxCalls?: number;
}

export interface CallSpec {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** joinUrl(baseUrl, path) で作る */
  url: string;
  headers?: Record<string, string>;
  /**
   * undefined の項目は送らない (runtime-conventions §2.3)。null は送る。
   * 既定は JSON。ヘッダーの Content-Type (大文字・小文字は問わない) が application/x-www-form-urlencoded なら、§2.2 の形 (parent[child]・parent[]) で送る
   */
  body?: unknown;
  timeoutMs: number;
  retry?: RetryPolicy;
  /** 書き込み (POST / PATCH) は、これがあるときだけ再試行する。ヘッダー Idempotency-Key で送る */
  idempotencyKey?: string;
  /**
   * 応答の伏せ字 (工程の responseRedaction を redact.ts の makeRedactor で写したもの。#1653)。
   * 応答を読んだ直後、成功の判定 (isSuccess) と結果を返す前に当てる (失敗の body も伏せる)
   */
  redact?: (body: unknown) => unknown;
  /** successCriteria を写した判定。無ければ 2xx を成功とする */
  isSuccess?: (status: number, body: unknown) => boolean;
  /**
   * 呼ぶたびに付ける認証のヘッダー (鍵を取ってから呼ぶ client credentials など。#1631)。
   * headers() が投げたら、呼ばずに failure (auth)。相手が 401 を返したら onUnauthorized(その回に送ったヘッダー) のあと、1 度だけ取り直して呼び直す。
   * onUnauthorized は、送った鍵がいまの鍵と同じときだけ捨てる (並んだ呼び出しの 401 が、新しい鍵を捨てないように)
   */
  auth?: { headers: () => Promise<Record<string, string>>; onUnauthorized?: (sent: Record<string, string>) => void };
}

/** 回路の遮断。外部システムごとに 1 つ (目録の 1 件 = 1 つの部品が持つ) */
export class CircuitBreaker {
  private failures = 0;
  private openedAt: number | null = null;
  private halfOpenCalls = 0;

  constructor(private readonly config: CircuitBreakerConfig, private readonly now: () => number = Date.now) {}

  /** 呼んでよいか。開いていて、まだ timeout が過ぎていなければ false */
  allow(): boolean {
    if (this.openedAt === null) return true;
    if (this.now() - this.openedAt < this.config.timeout) return false;
    // 半開き: 決まった回数だけ試しに通す (0 や省略は 1。0 だと二度と閉じないため)
    const max = Math.max(1, this.config.halfOpenMaxCalls ?? 1);
    if (this.halfOpenCalls >= max) return false;
    this.halfOpenCalls++;
    return true;
  }

  success(): void {
    this.failures = 0;
    this.openedAt = null;
    this.halfOpenCalls = 0;
  }

  failure(): void {
    if (this.openedAt !== null) {
      // 半開きで失敗したら、もう一度開く
      this.openedAt = this.now();
      this.halfOpenCalls = 0;
      return;
    }
    this.failures++;
    if (this.failures >= this.config.failureThreshold) this.openedAt = this.now();
  }

  get state(): 'closed' | 'open' | 'halfOpen' {
    if (this.openedAt === null) return 'closed';
    return this.now() - this.openedAt < this.config.timeout ? 'open' : 'halfOpen';
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 再試行してよい結果か: 時間切れ・通信の失敗・5xx・429。4xx と成功の判定に合わない応答は再試行しない */
function retryable(o: Outcome<unknown>): boolean {
  if (o.kind === 'timeout') return true;
  if (o.kind !== 'failure') return false;
  if (o.reason === 'network') return true;
  return o.reason === 'status' && o.status !== undefined && (o.status >= 500 || o.status === 429);
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

/** undefined の項目を除く。組み直すのは素のオブジェクトと配列だけ (Date などは JSON.stringify の toJSON に任せる) */
function withoutUndefined(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(withoutUndefined);
  if (isPlainObject(v)) {
    return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => [k, withoutUndefined(x)]));
  }
  return v;
}

/** runtime-conventions §2.2 の form の形: ネストは parent[child]、配列は parent[]。undefined は送らず、null は空の文字 */
export function formEncode(v: unknown): string {
  const out = new URLSearchParams();
  const put = (key: string, x: unknown): void => {
    if (x === undefined) return;
    if (Array.isArray(x)) { for (const i of x) put(`${key}[]`, i); return; }
    if (isPlainObject(x)) { for (const [k, y] of Object.entries(x)) put(key ? `${key}[${k}]` : k, y); return; }
    out.append(key, x === null ? '' : x instanceof Date ? x.toISOString() : String(x));
  };
  put('', v);
  return out.toString();
}

/** baseUrl (パスを含んでよい。例: https://api.example.com/v3) と path (/v1/x) をつなぐ。new URL(path, base) は base のパスを捨てるので使わない */
export function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

async function once<T>(spec: CallSpec, authHeaders: Record<string, string> = {}): Promise<Outcome<T>> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), spec.timeoutMs);
  try {
    // ヘッダーの名前は大文字・小文字を区別しないので、小文字にそろえてから足す (同じヘッダーが 2 つ送られないように)
    const headers: Record<string, string> = { accept: 'application/json' };
    for (const [k, v] of Object.entries({ ...spec.headers, ...authHeaders })) headers[k.toLowerCase()] = v;
    let body: string | undefined;
    if (spec.body !== undefined && spec.method !== 'GET') {
      headers['content-type'] ??= 'application/json';
      body = /^application\/x-www-form-urlencoded\b/i.test(headers['content-type']) ? formEncode(spec.body) : JSON.stringify(withoutUndefined(spec.body));
    }
    if (spec.idempotencyKey) headers['idempotency-key'] = spec.idempotencyKey;
    // 転送 (3xx) は追わない (別の相手に鍵のヘッダーを送らない・POST が GET に変わらないように)。3xx は failure (status)
    const res = await fetch(spec.url, { method: spec.method, headers, body, signal: ac.signal, redirect: 'manual' });
    const text = await res.text();
    let parsed: unknown = text;
    try { parsed = text ? JSON.parse(text) : null; } catch { /* JSON でなければ文字のまま */ }
    if (spec.redact) parsed = spec.redact(parsed);
    const ok = spec.isSuccess ? spec.isSuccess(res.status, parsed) : res.status >= 200 && res.status < 300;
    if (ok) return { kind: 'success', status: res.status, body: parsed as T };
    const reason = res.status >= 200 && res.status < 300 ? 'criteria' : 'status';
    return { kind: 'failure', reason, status: res.status, body: parsed };
  } catch (e) {
    if (ac.signal.aborted) return { kind: 'timeout', timeoutMs: spec.timeoutMs };
    return { kind: 'failure', reason: 'network', error: e instanceof Error ? e.message : String(e) };
  } finally {
    clearTimeout(timer);
  }
}

/** 認証のヘッダーを付けて 1 回呼ぶ。401 なら鍵を捨てて 1 度だけ取り直す (再試行の回数には数えない) */
async function authorizedOnce<T>(spec: CallSpec): Promise<Outcome<T>> {
  if (!spec.auth) return once<T>(spec);
  let sent: Record<string, string> = {};
  const call = async (): Promise<Outcome<T>> => {
    try { sent = await spec.auth!.headers(); }
    catch (e) { return { kind: 'failure', reason: 'auth', error: e instanceof Error ? e.message : String(e) }; }
    return once<T>(spec, sent);
  };
  const first = await call();
  if (first.kind === 'failure' && first.reason === 'status' && first.status === 401 && spec.auth.onUnauthorized) {
    spec.auth.onUnauthorized(sent);
    return call();
  }
  return first;
}

/**
 * 1 回の呼び出し (再試行と回路の遮断を含む)。結果は success / failure / timeout のどれか。
 * 書き込み (POST / PATCH) は idempotencyKey が無ければ再試行しない (同じ依頼を 2 度出さないため)。
 */
export async function callExternal<T>(spec: CallSpec, breaker?: CircuitBreaker): Promise<Outcome<T>> {
  const canRetry = !(spec.method === 'POST' || spec.method === 'PATCH') || !!spec.idempotencyKey;
  const max = canRetry ? Math.max(1, spec.retry?.maxAttempts ?? 1) : 1;
  let last: Outcome<T> = { kind: 'failure', reason: 'network', error: 'not called' };
  for (let attempt = 1; attempt <= max; attempt++) {
    // 回路が開いていれば呼ばない。再試行の途中で開いたときは、前の回の結果 (timeout など) をそのまま返す
    if (breaker && !breaker.allow()) return attempt === 1 ? { kind: 'failure', reason: 'circuitOpen' } : last;
    last = await authorizedOnce<T>(spec);
    if (last.kind === 'failure' && last.reason === 'auth') return last; // 鍵を取れない: 相手は呼んでいないので、遮断にも再試行にも数えない
    if (last.kind === 'success') { breaker?.success(); return last; }
    // 回路の遮断に数えるのは、相手が動いていないと見られる失敗 (時間切れ・通信・5xx・429) だけ。4xx は相手が答えている
    if (retryable(last)) breaker?.failure(); else breaker?.success();
    if (!retryable(last) || attempt === max) return last;
    const base = spec.retry?.initialDelayMs ?? 0;
    await sleep(spec.retry?.backoff === 'exponential' ? base * 2 ** (attempt - 1) : base);
  }
  return last;
}
