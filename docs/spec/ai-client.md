---
description: "AI を呼ぶ共通の部品 @harmony/ai-client — 設計の aiCall / modelEndpoints を、生成したアプリで Claude と OpenAI 互換の両方で動かす (約束の関数と型・失敗の種類・再送・使用量と費用・配り方)"
status: current
category: process-flow
---

# AI を呼ぶ共通の部品 `@harmony/ai-client`

**初版: 2027-01-03** (#1866)。部品の置き場所は [`packages/ai-client/`](../../packages/ai-client/README.md)。設計の言葉 (`aiCall` / `modelEndpoints`) は [process-flow-ai-step-kind.md](process-flow-ai-step-kind.md)。

2027-01-03。対象は `docs/spec/process-flow-ai-step-kind.md` の `aiCall` / `modelEndpoints` を、生成したアプリや、設計を直に動かすアプリ (以下「使う側のアプリ」) で本当に動かすための部品。

## 0. いま困っていること

- `/generate-code` の AI のひな形 (`AI_SERVICE.md`) は、AI を呼ぶ所が全部コメントで、動かすと `AI_PROVIDER_NOT_IMPLEMENTED` になる。アプリごとに中身を書き写すことになり、直しも行き渡らない。
- ひな形と見本は `temperature` を Claude に送る。いまの Claude はこれを 400 で断る。モデルの ID も古い。見本の `maxTokens` (256〜512) は、考える分も含む今の数え方では足りず、答えが途中で切れる。
- ひな形は NestJS の形なので、NestJS の Service を使わないアプリでは使えない。

## 1. 決めたこと (まとめ)

| 項目 | 決めたこと |
|---|---|
| 形 | 枠組みに依存しない TypeScript の関数。入口は `createAiClient()` の 1 つ |
| 置き場所 | `packages/ai-client/`。名前は `@harmony/ai-client` (`private: true`) |
| 配り方 | GitHub Release に tgz を付ける。使う側は tgz を自分のリポジトリの `vendor/` に置き、`file:` で依存に入れる |
| 呼べる AI | Claude (Messages API) と、OpenAI 互換 (Chat Completions)。`provider: "ollama"` は後者の別名 |
| 設計の言葉 | いまの `modelEndpoints` / `aiCall` のまま。足す欄は `effort` の 1 つだけ |
| 最初の版に入れない | 途中を流すストリーミング・道具 (tools)・`aiAgent` のくり返し・別の AI への自動の切り替え |

**部品が持つもの:** 呼ぶ・差し替え・決めた形の確かめ・失敗の分類・再送・使用量と費用の計算・試験用の偽の AI。
**アプリが持つもの:** 鍵・使用量を残す場所・上限の額・AI に何を渡すか・画面。

## 2. 置き場所と配り方

### 2.1 置き場所

```
packages/ai-client/
  package.json  package-lock.json  tsconfig.json  README.md  CHANGELOG.md
  src/index.ts          公開するものだけを並べる
  src/types.ts          3 章の型
  src/client.ts         流れ (上限を聞く → 送る → 確かめる → 記録する)
  src/providers/anthropic.ts
  src/providers/openaiCompatible.ts
  src/errors.ts  src/schema.ts  src/prices.ts  src/fake.ts
  test/
```

- **リポジトリ直下の `workspaces` には入れない。** 入れると、公式の SDK (展開して約 35 MB) が Harmony 本体の配布 image に入り、Dockerfile の `npm ci` にも手が要る。自分の lock を持たせ、`npm run check` に「依存を入れる・型検査・試験」の工程を足す。「subdir で install しない」(AGENTS.md) の例外として、そこに 1 行書く。
- 依存は `@anthropic-ai/sdk` (`^1.25.0`) と `ajv` (`^8`) だけ。OpenAI 互換の側は標準の `fetch` で呼ぶ (口は `POST /chat/completions` の 1 つで、手元のサーバーには公式 SDK の前提が合わないものがあるため)。
- 出力は **CommonJS 1 本と型の宣言**。`import` からも `require` からも読め、古い解決の方法 (`module: commonjs`) の TypeScript でも型が見える。公開は `main` / `types` だけにし、`/testing` のような下の入口は作らない (古い解決の方法で見つからないため)。
- `engines.node` は `>=22`。

### 2.2 配り方と、その訳

GitHub Release `ai-client-v<版>` に、`npm pack` の tgz と sha256 を付ける。使う側は次のようにする。

```bash
mkdir -p vendor
curl -fsSLo vendor/harmony-ai-client-0.1.0.tgz \
  https://github.com/csilost2001/harmony/releases/download/ai-client-v0.1.0/harmony-ai-client-0.1.0.tgz
npm install ./vendor/harmony-ai-client-0.1.0.tgz   # package.json には "file:vendor/…" と入る
```

- **URL をそのまま依存に書く形は採らない。** npm 12 は、URL の依存を既定で断る (`allow-remote = none`)。npm 12.2.1 で試すと、`npm install` も `npm ci` も `EALLOWREMOTE` で止まった。`.npmrc` で許せば通るが、どの URL も許すことになる。`vendor/` の `file:` は既定のままで通り、`npm ci` でも入ることを確かめた。
- tgz は dist と文書だけで小さい。リポジトリに置くので、GitHub につながらないときも組み立てられ、lock の `integrity` で中身の入れ替わりも分かる。
- **使う側の Dockerfile は、`npm ci` の前に `COPY vendor ./vendor` が要る** (段が複数あれば、`npm ci` をするすべての段)。忘れると image の組み立てだけが落ちる。
- 新しい鍵も、npm などへの登録も要らない。Release は、リポジトリに書き込める人の `gh` のログインで作る。

### 2.3 版の付け方と、上げ方

- 版は semver。`0.x` の間は、**約束 (3 章) が壊れる変更は真ん中の数**、足すだけ・直すだけは最後の数。CHANGELOG に「使う側で直すこと」を必ず書く (無ければ「無し」)。
- 出した版の tgz は差し替えない。間違えたら次の版を出す。
- `scripts/release/ai-client.mjs` が、次を順にする: main で作業の変更が無いこと → 単価を確かめた日が 30 日以内 (5 章) → 型検査と試験 → `npm pack` → 空のフォルダに tgz を入れて `require` と `import` を試す → `gh release create`。`--dry-run` は最後の 1 つだけをしない。
- 使う側の上げ方: 新しい tgz を `vendor/` に置く → `npm install ./vendor/<新しい tgz>` → 古い tgz を消す → 自分の試験。**戻すときは、その commit を戻すだけ**。

## 3. 公開する関数と型 (使う側のアプリとの約束)

この宣言は、TypeScript 5.6・`module: commonjs`・`strict` で、使う例と合わせて型検査を通した。

```ts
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
  /** 部品は読まない (6 章) */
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
export declare function createAiClient(options: AiClientOptions): AiClient;

// ---- 失敗 ----

export type AiErrorCode =
  | "missing_key" | "invalid_key" | "timeout" | "aborted" | "overloaded" | "limit_reached"
  | "invalid_output" | "truncated" | "refused" | "connection" | "rejected" | "provider_error"
  | "invalid_request" | "usage_store_failed";

export interface AiIssue { path: string; message: string }

export declare class AiError extends Error {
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
  constructor(code: AiErrorCode, message: string, details?: Partial<Omit<AiError, "code" | "message" | "name" | "stack" | "cause">> & { cause?: unknown });
}
/** instanceof の代わり。部品が 2 つ入っていても見分けられる */
export declare function isAiError(error: unknown): error is AiError;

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
export declare const BUILTIN_PRICES: readonly ModelPrice[];
export declare function estimateCost(
  input: { provider: string; model: string; usage: AiUsage | null },
  options?: { prices?: readonly ModelPrice[]; maxPriceAgeDays?: number; now?: Date },
): AiCost;

// ---- 手伝い ----

/** flow の定義が project の定義より優先。無ければ AiError("invalid_request") */
export declare function resolveModelEndpoint(
  modelRef: string,
  projectCatalog: { modelEndpoints?: Record<string, ModelEndpoint> } | null | undefined,
  flowCatalog?: { modelEndpoints?: Record<string, ModelEndpoint> } | null,
): ModelEndpoint;
/** 4.3 の決まりに合わない所を返す。空なら合っている。アプリの試験で使う */
export declare function checkResponseSchema(schema: Record<string, unknown>): AiIssue[];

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
/** 配列は順に返し、使い切ったら最後をくり返す */
export declare function createFakeAi(
  replies: FakeAiReply | FakeAiReply[] | ((request: AiProviderRequest, index: number) => FakeAiReply | Promise<FakeAiReply>),
): FakeAi;
```

使う例:

```ts
const ai = createAiClient({ getSecret: (key) => settings.readSecret(key), usageStore });

try {
  const r = await ai.call<{ tags: { name: string }[] }>({
    modelEndpoint: resolveModelEndpoint("tagSuggestModel", projectCatalog),
    messages: [{ role: "system", content: "…" }, { role: "user", content: body }],
    responseFormat: { kind: "structuredObject", name: "TagSuggestResult", schema },
    timeoutMs: 20_000, signal, purpose: "tag-suggest",
  });
  return r.object.tags;
} catch (e) {
  if (isAiError(e)) return { unavailable: e.code, message: e.message };
  throw e;
}

// 試験
const fake = createFakeAi([{ object: { tags: [{ name: "旅行" }] } }, { error: "overloaded" }]);
createAiClient({ getSecret: () => null, providers: { "*": fake } });
```

### 3.1 1 回の呼び出しの流れ

1. 設定と schema を確かめる → 違えば `invalid_request`
2. 鍵を `getSecret` で聞く → 無ければ `missing_key` (差し替えた provider では聞かない)
3. `usageStore.check` → だめなら `limit_reached` (`limitSource: "app"`)
4. 送る。混雑・通信の失敗は、残り時間の中で再送する
5. 止まった理由を見てから、答えを読み、schema で確かめる。違えば聞き直す (既定 1 回)
6. `usageStore.record` に 1 回書き、答えを返すか `AiError` を投げる

1〜3 で止まったときは AI に何も送らず、`record` も呼ばない。

`timeoutMs` (再送も含めた全体の時間) と `signal` の中止は、1 のすぐあとから数える。2 の `getSecret` と 3 の `check` (アプリの DB など) が返らないときも、時間切れで `timeout`・中止で `aborted` になる (送っていない)。そのあと遅れて `check` が `allowed` を返したときは、`record` を 1 回だけ呼ぶ (`outcome` は `timeout` / `aborted`・`attempts` 0・`usage` null・`cost` は `unknown`。`check` で仮に足した額を外せるように)。`check` が返らない・断った・投げたときは `record` を呼ばない。

**同時に呼ぶとき:** `check` が見る合計には、まだ終わっていない呼び出しが入っていない。厳しく守りたいアプリは、`check` で `estimatedMaxCost` を `callId` で仮に足し、`record` で本当の額に置き換える。アプリが落ちて `record` が来なかった仮の額は、しばらくして外す。

**`usage` が null の記録:** 料金がかかったかもしれない。上限の計算では `estimatedMaxCost` を使う。

### 3.2 失敗の種類

`message` は、そのまま画面に出せる日本語の短い文。AI の側の原文・鍵・渡した文は入れない。

| code | いつ | retryable | Claude | OpenAI 互換 |
|---|---|---|---|---|
| `missing_key` | 鍵が無い | いいえ | 送らない | 送らない (`auth.kind: none` は鍵が要らない) |
| `invalid_key` | 鍵が違う・取り消された | いいえ | 401 | 401 |
| `timeout` | 時間切れ | はい | 自分の時間切れ・504・`timeout_error` | 自分の時間切れ・408・504 |
| `aborted` | `signal` で中止した | はい | | |
| `overloaded` | 混雑 | はい | 429 (上限でないもの)・503・529 | 429 (残高でないもの)・503 |
| `limit_reached` | アプリの上限か、AI の提供元の上限・支払い | いいえ | 402・`error_code` が `enforced_spend_limit_reached` / `contract_spend_limit_reached` / `linked_organization_spend_limit_reached` | `error.code` が `insufficient_quota` |
| `invalid_output` | 聞き直しても、答えの形が違う | はい | `schema_enforcement_failed`・JSON でない・schema に合わない | JSON でない・schema に合わない |
| `truncated` | 形のある答えが `maxTokens` で切れた | いいえ | `max_tokens`・`model_context_window_exceeded` | `finish_reason: length` |
| `refused` | AI が断った | いいえ | `stop_reason: refusal` | `message.refusal`・`content_filter` |
| `connection` | つながらない | はい | 通信の失敗 | 通信の失敗 |
| `rejected` | 送った内容を AI の側が断った | いいえ | 400・403・404・413・422 | 同じ |
| `provider_error` | AI の側の故障 | はい | そのほかの 5xx | そのほかの 5xx |
| `invalid_request` | 設定・schema の書き方が違う、動かせない provider | いいえ | 送らない | 送らない |
| `usage_store_failed` | `check` が投げた | はい | 送らない | 送らない |

- **残高不足は見分けきれない。** Claude の「残高が足りない」には、決まったコードが公式の説明に無い。自分で決めた利用額の上限に当たったときは 400 と書かれている。公式は、文で見分けないよう求めている。そこで `rejected` の `message` を「AI に断られました。モデル名・残高・利用額の上限を確かめてください」とし、原文は `providerMessage` に入れる。
- 自由な文の答えが `maxTokens` で切れたときは失敗にせず、`finishReason: "max_tokens"` で返す。
- 止まった理由を先に見る。Claude の拒否も形の失敗も、HTTP では 200 で返る。

### 3.3 再送

- 再送は部品の中の 1 か所でし、公式 SDK の再送は 0 回にする。両方の AI で同じ動きにし、回数と使用量を正しく数えるため。
- 対象は `overloaded`・`provider_error`・`connection`。間は 0.5 秒から倍々 (8 秒まで、ばらつきあり)。`retry-after` があればその時間。`x-should-retry: false` なら再送しない。
- 待つと残り時間を超えるときは、待たずにすぐ返す (`retryAfterMs` 付き)。

## 4. AI ごとの送り方

### 4.1 Claude (Messages API・公式の TypeScript SDK)

| 項目 | 送り方 |
|---|---|
| 鍵 | `apiKey` に渡す (`kind: bearer` も `apiKey` も同じ)。鍵が無ければ SDK を作らない。SDK は、渡さないと環境変数や手元のログインを探しに行くため |
| system | `messages` の先頭から続く system を `system` に移す。途中の system は `invalid_request` (OpenAI 互換でも同じにそろえる) |
| 決めた形 | `output_config.format` (`json_schema`)。SDK の `jsonSchemaOutputFormat()` で、API が受けない制約を説明に移してから送り、答えは**元の schema** で確かめる |
| `kind: json` | 形の指定なしで送り、「JSON だけを返す」と system に足して、読み取る |
| 考える量 | `thinking` は送らない (いまのモデルは、省くと自分で決めて考える)。`effort` があれば `output_config.effort` |
| `temperature` / `topP` / `topK` | **送らない。** `warnings` に残す。設定だけで AI を替えられるよう、失敗にはしない |
| 答えを読む所 | 最後の `text` の塊 |
| `endpoint` | 省くと `https://api.anthropic.com` を明示して渡す (環境変数に引かれないように) |
| ログ | SDK のログは切る |

### 4.2 OpenAI 互換 (Chat Completions・`fetch`)

| 項目 | 送り方 |
|---|---|
| URL | `<endpoint>/chat/completions`。`openai` の既定は `https://api.openai.com/v1`。`ollama` の既定は `http://localhost:11434/v1` で、`endpoint` に道が無ければ `/v1` を足す |
| 鍵 | `Authorization: Bearer`。`auth.kind: none` なら付けない |
| 決めた形 | `response_format: { type: "json_schema", json_schema: { name, schema, strict: true } }`。答えは部品でも確かめる (形を守らないサーバーがあるため) |
| `kind: json` | `response_format: { type: "json_object" }` と、system に「JSON だけを返す」 |
| 答えの上限 | `api.openai.com` には `max_completion_tokens`、ほかには `max_tokens` |
| 考える量 | `effort` があれば `reasoning_effort`。`max` は受けないので `xhigh` で送る (`warnings` に残す)。考えないモデル (gpt-4.1・Ollama の llama3.1 など) が `reasoning_effort` そのものを 400 で断ったとき (`param` が `reasoning_effort`、または原文が「does not support thinking」など) は、外して 1 回だけ送り直す (`warnings` に残す。`attempts` は増えない。ほかの 400 は送り直さない) |
| `temperature` / `topP` | あれば送る |
| 転送 | 受けない (鍵が別の所へ行かないように)。Claude も同じ |

Claude を OpenAI 互換の口で呼ぶことはしない。公式が「試して比べるためのもので、長く使う本番向けではない」と書いている。

### 4.3 schema の決まり (どちらの AI でも動く書き方)

`checkResponseSchema()` がこれを確かめ、合わないものは送る前に `invalid_request` にする。

- いちばん外は `type: "object"`。すべての項目を `required` に入れる。**無いことがある項目は `null` を許す** (`"type": ["string", "null"]`)
- `additionalProperties` は `false` か省く (省くと部品が `false` を足す)。キーが決まらないものは `{ key, value }` の配列にする
- `oneOf` / `not` / `if` / `allOf`・くり返し自分を指す `$ref`・外の `$ref`・`nullable` は使わない
- `minimum` / `maxLength` / `maxItems` / `pattern` などは書いてよい。AI の側が守るとは限らず、部品が最後に確かめる
- schema の中に個人の情報を入れない (Claude の側で最大 24 時間残る)
- 確かめは JSON Schema 2020-12 (`ajv/dist/2020`)。文字の長さなどで外れやすい条件は、聞き直しで料金が増えるので、少なめにする

### 4.4 いまの Claude の決まり (2027-01-03 に公式の説明で確かめた)

| モデル | ID | 入力 / 出力 (100 万トークン) | 既定の effort |
|---|---|---|---|
| Claude Opus 5.6 | `claude-opus-5-6` | $4 / $20 | medium |
| Claude Sonnet 5.6 | `claude-sonnet-5-6` | $2 / $10 | medium |
| Claude Haiku 5.5 | `claude-haiku-5-5` | $0.10 / $0.50 (入力が 10 万トークンを超えると $0.50 / $2.50) | medium |

- 公式は「迷ったら Opus 5.6」、Haiku 5.5 は「分類・抜き出しなど、数が多く速さが要る仕事向け」としている。
- 上の 3 つは `temperature` / `top_p` / `top_k` の既定でない値を受けない。API の版 `2026-10-21` (いまの SDK が送る版) では、**どのモデルでも、値によらず 400**。
- `thinking: { type: "enabled", budget_tokens }` は 3 つとも 400。Opus 5.6 と Sonnet 5.6 は、考えるのを止めることもできない。軽くしたいときは `effort: "low"`。
- 考えた分も `max_tokens` に入る。だから既定を 16000 にする (上限であって、使った分だけ料金がかかる)。
- Opus 5.6 と Sonnet 5.6 は、形が合わないまま終わると `stop_reason: "schema_enforcement_failed"` を返す。料金はかかり、送り直すと通ることがある。
- **Opus 5.6 は、入出力を 30 日残すことが条件** (Sonnet 5.6 には、この条件が無い)。モデルを選ぶときに、使う側のアプリが判断する。

モデルの ID は部品に書かない。例外は単価の表だけで、表に無いモデルも呼べる。

公式の説明: [モデル](https://platform.claude.com/docs/en/about-claude/models/overview) ・ [形のある答え](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) ・ [schema の決まり](https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules) ・ [エラー](https://platform.claude.com/docs/en/api/errors) ・ [API の版](https://platform.claude.com/docs/en/api/migration-2026-10-21) ・ [価格](https://platform.claude.com/docs/en/about-claude/pricing)

## 5. 費用の見積もり

単価は、`BUILTIN_PRICES` に上の 3 モデルだけを、キャッシュの単価と確かめた日 (`checkedOn`) 付きで入れる。OpenAI などの分は入れない。使う側が `prices` で渡す (手元の AI なら 0 円と渡す)。

古い額を出さない工夫:

1. **無いものは推測しない。** 表に無いモデルは `unknown`。似た名前の単価を当てない。
2. **確かめた日から 90 日を過ぎたら `stale`。** 画面には額を出さず、トークンの数と「単価を確かめ直していません」を出す。上限の計算には `usd` を使ってよい (数えないより安全)。
3. **記録に、そのとき使った単価も残す** (`cost.price`)。単価が変わっても、過去の額を計算し直さない。
4. **アプリの設定で直せる。** `prices` が部品の表に勝つので、部品の新しい版を待たない。
5. **Release の台本が止める。** `checkedOn` が 30 日より古いと、新しい版を出せない。

`unknown` のときは額で止められない。アプリは、回数かトークンの上限も持つ。額は目安で、本当の請求は Claude Console の Cost の画面で見る。

目安 (入力 1,500・考える分も含む出力 800 トークンと仮定): Opus 5.6 で約 $0.022、Sonnet 5.6 で約 $0.011、Haiku 5.5 で約 $0.0006。

## 6. 最初の版に入れないもの

| もの | 訳 | 入れるとき |
|---|---|---|
| 途中を流すストリーミング | 最初の使い方は、短い形のある答えで、途中を見せる意味が無い。形は全部そろわないと確かめられない | 長い文章を画面に出す使い手が出たら、`stream()` を足す (`call` は変えない) |
| `aiAgent` と tools | 使い手がまだいない。道具を実行する権限・くり返しの費用・途中の中止の決まりが別に要る | 使い手が出たら別の関数で足す。いま呼ばれたら、ひな形が `AI_FEATURE_NOT_SUPPORTED` を返す |
| `fallback` での自動の切り替え | 知らないうちに、渡した文が別の提供元へ行く。費用の見通しも崩れる | アプリが `AiError` を見て、別の `modelEndpoint` で呼び直す |
| Claude の側の、断られたときの代わりのモデル | 試しの機能で、選んだのと違うモデルが答える | 断られることが実際に困ったら |
| キャッシュ・まとめての依頼 (Batches) | 短い文では効かない。まとめての依頼は、結果がすぐ来ない | 同じ長い前置きを何度も送る使い手や、急がない大量の処理が出たら |
| Google・Bedrock・Azure | 確かめる相手がいない | `AiClientOptions.providers` に自分で足せる |

## 7. 仕様・ひな形・見本を直す範囲

**schema と型:** `AiInferenceParameters` と `ModelEndpointEntry.defaults` に `effort` (`low`〜`max`、省ける) を足す。`temperature` の代わりに、いまのモデルで効く唯一の調整で、既存の欄では表せない。`temperature` などは、受ける AI があるので残し、「Claude には送られない」と説明に書く。`model` の例の ID も今のものにする。frontend の型と、処理フローの画面の入力例 (`{"temperature": 0.2, …}`) もそろえる。

**仕様 (`process-flow-ai-step-kind.md`):** 例の ID と `temperature`・`effort` の説明・4.3 の schema の決まり・「部品が動かすもの / 動かさないもの」の表・`openai` が互換の口すべてを指すこと・`fallback` は部品が読まないこと。Phase 2-C の「未対応」の記述も直す。

**ひな形 (TypeScript の `AI_SERVICE.md`):** `AiRuntimeService.invoke()` の名前・引数・戻り値は変えない (`/generate-tests` の mock の約束のため)。中身を、部品を呼ぶだけにし、コメントだけの 6 つの provider と自前の形の確かめを消す。失敗の返し方は今のまま: `missing_key` は 503 `AI_CREDENTIAL_MISSING`、形の違いは 502 `AI_RESPONSE_FORMAT_VIOLATION`、ほかは 502 `AI_API_ERROR` (body に `aiErrorCode` を足す)。上限だけ 429 `AI_LIMIT_REACHED` を足す。NestJS を使わないアプリ向けに、部品を直に呼ぶ例を 1 つ載せる。

**`/generate-code` の SKILL.md:** 依存の表を、`@harmony/ai-client` の tgz を `vendor/` に置く手順に替える。作る Dockerfile に `COPY vendor` を入れる。

**見本 (diary・english-learning・english-learning-tailwind):** ID を `claude-opus-5-6` に、`temperature` を消し、`maxTokens` は 16000、短い仕事は `effort: "low"`。diary の README の費用の表も計算し直す。`/generate-tests` の文書と手本に出る ID も直す。

**Java:** 部品は作らない。使い手がいない。`AI_SERVICE.md` は、「動く実装ではなく、形の例」と初めに書き、`temperature` を消し、3.2 の失敗の種類に合わせ、Spring AI の既定が `temperature` を送らないかを確かめるよう注意を書く。動かして確かめることはしない。

## 8. 危ない所

| 危ない所 | 手当て |
|---|---|
| 鍵が記録や画面に出る | 鍵は `AiProviderRequest`・`AiError`・記録に入れない。試験で、失敗の全部の種類を文字にして、鍵が無いことを確かめる |
| 文が外の AI に渡る | 部品は、渡された文だけを送る。切る設定・何を渡すかはアプリ。部品は文をログにも記録にも残さない |
| 渡した文の中の、AI への命令 | 部品では防げない。答えは提案として扱い、人が決めてから使う。README に書く |
| 考える分で、費用と時間が読みにくい | 短い仕事は `effort: "low"`。全体の時間切れと、`estimatedMaxCost` での上限 |
| 形は合っているが、中身が間違い | 部品は形だけを確かめる。選べる値は `enum` で渡し、ID が本当にあるかはアプリが確かめる |
| OpenAI 互換のサーバーごとの違い | 部品の側でも必ず確かめる。README に、確かめた相手を書く |
| コンテナの中の `localhost` | 手元の AI を指さない。README に `endpoint` の書き方を載せる |
| SDK の大きさ (約 35 MB) | 受け入れる。4.1 の細かい決まりに、自分で追いつくより安い |
| 本物の Claude で未確認のまま出る | 鍵が無い間は、手元の HTTP サーバーで確かめる。鍵があるときだけ流す `npm run live` を置き、済んだら README に日付を書く |

## 9. 選ばなかった案

- **npm の登録所・GitHub Packages:** 登録や鍵が要る。GitHub Packages は、公開のものを読むだけでも認証が要る。
- **Git のリポジトリを直に依存にする:** npm 12 は既定で断る (`allow-git = none`)。Git の無い image では入らず、下のフォルダだけを指す書き方も無い。
- **ひな形を各アプリに写し続ける:** 直しが行き渡らない。今回の `temperature` がその例。
- **LangChain・Vercel AI SDK などを使う:** 新しいモデルの決まりに追いつくまで 400 になることがある。要るのは 2 つの口だけ。
- **`temperature` を Claude に渡されたら失敗にする:** 設定だけで AI を替える、という仕様の目的に合わない。
- **項目ごとに省ける schema を、部品が書き換えて送る:** `null` が混ざって元の schema と合わなくなる。書き方の決まりにするほうが、どちらの AI でも同じに動く。
- **上限の額を部品が持つ:** 部品は保存する場所を持たない。再起動で消える上限は、上限にならない。

## 10. 作ってみて決めたこと (仮の決め)

設計の 3 章の関数と型は変えていない。作る途中で、設計に書かれていない所を次のように決めた。どれも 3 章の約束の中で変えられ、使う側のアプリは直さなくてよい。

| 決めたこと | 選ばなかった案と、その訳 | 戻し方 |
|---|---|---|
| 形が違う答えの聞き直しは、同じ要求をそのまま送り直す | 前の答えと「ここが違う」を足して直させる: 送る量が増え、`estimatedMaxCost` の見積もりが読みにくくなる。最初の版は、送る前の schema の決まり (4.3) と、AI の側の形の指定で、外れることがもともと少ない | `src/client.ts` の聞き直しの所で、`messages` に前の答えと違う所を足して送る。見積もりの入力の量も合わせて増やす |
| キャッシュの単価は、入力の 0.1 倍 (読み)・1.25 倍 (5 分の書き) で入れる | キャッシュの単価を入れない (入力と同じ額で数える): 最初の版はキャッシュを使わないので差は出ないが、使い始めたときに多く数えすぎる | `src/prices.ts` の `cacheReadPerMTok` / `cacheWritePerMTok` を消すか直し、`checkedOn` を直した日にする。アプリは `prices` で先に直せる |
| 使った量が分からない (`usage` が null: 時間切れ・中止・切断) ときの費用は `unknown` | 0 円として `known` にする: 料金はかかったかもしれないので、0 円と出すと少なく見える。上限の計算は `estimatedMaxCost` を使う (3.1) | `src/prices.ts` の `estimateCost` で、`usage` が null のときに 0 を返す |
| `auth` を省いた `modelEndpoint` は、`ollama` なら鍵なし、`anthropic` / `openai` は `invalid_request`。`getSecret` が投げたときは `missing_key` | 省いたら `@secret.anthropicApiKey` のような決まった名前を探す: 設定に書いていない鍵を勝手に使うと、どの鍵で払ったかが読めない。`getSecret` の失敗を `usage_store_failed` のような別の code にする: 3.2 の表に無い | `src/client.ts` の `endpointIssues` と `resolveProvider` |
| OpenAI 互換の口の `effort`: `max` は `xhigh` に下げ、考えないモデルに断られたら外して 1 回だけ送り直す (4.2) | (1) `modelEndpoint.defaults` に書いた `effort` だけを送る: 工程の `parameters` に書いた `effort: low` が OpenAI 互換では効かなくなり、設定の置き場所で意味が変わる。(2) OpenAI 互換には送らずに `warnings`: 考えるモデル (o 系・gpt-5 系・vLLM の推論モデル) で、費用と待ち時間を下げられない。(3) 断られたら `rejected` のまま: `modelEndpoint` を替えるだけで動く、という約束に合わない | `src/providers/openaiCompatible.ts` の `reasoning_effort` の所と `rejectsReasoningEffort` を消す (そのまま送る形に戻る) |
| 時間切れと中止を、鍵の読み出しと上限の確かめより前から数える。先に抜けたあと遅れて `check` が `allowed` を返したら、`record` を 1 回呼ぶ (3.1) | 送るところから数える (前の形): アプリの `check` や `getSecret` が返らないと、`call` が待ち続ける。3 章の「再送も含めた全体の時間」に合わない | `src/client.ts` の `prepare` を、時間の監視の前に戻す (遅れて allowed が来たときの `record` も消す) |
| 本物の OpenAI 互換のサーバーの確かめは、llama.cpp の `llama-server` で行った (Ollama は手元に無かった) | Ollama を入れる: 配布が大きい (1.7 GB)。口は同じ Chat Completions | Ollama で `npm run live -- --openai-compatible http://127.0.0.1:11434/v1 --model <名前>` を流し、README の「確かめた相手」に足す |

### 10.1 確かめた相手

- OpenAI 互換: llama.cpp `llama-server` (b13918) と Qwen2.5-0.5B-Instruct (2027-01-03)。文と、schema どおりの答えが返った
- Claude: **本物では未確認**。鍵が無いので、手元の HTTP サーバーで送る中身と失敗の扱いだけを確かめた。いまの SDK (1.25.0) は、鍵を `x-api-key` でなく `Authorization: Bearer` で送る
