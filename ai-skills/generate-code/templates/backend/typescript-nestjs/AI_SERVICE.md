# TypeScript NestJS — AI Runtime Service テンプレート

ProcessFlow に `kind ∈ {aiCall, aiAgent}` の step が含まれる場合、生成 backend には
`AiRuntimeService` クラスを 1 ファイル追加する。各業務 Service は本クラスを DI 注入して
`invoke()` 1 メソッドだけを呼ぶ。AI を呼ぶ中身 (Claude / OpenAI 互換への送り方・再送・答えの形の確かめ・失敗の分類・費用) は、
共通の部品 **`@harmony/ai-client`** が持つ ([docs/spec/ai-client.md](../../../../../docs/spec/ai-client.md))。本クラスは、設計の catalog と鍵の読み方をつなぎ、
部品の失敗を HTTP の応答に直すだけにする。**コメントを埋めなくても、そのまま動く。**

> **設計原則**:
> - 業務 Service は **provider 中立** (`modelRef` だけを参照、SDK 名は出てこない)
> - provider / model / auth は `context.catalogs.modelEndpoints` で解決 (catalog 編集だけで切替)
> - 戻り値は spec `docs/spec/process-flow-ai-step-kind.md` §「outputBinding の値構造」に従う **正規化形式**
> - `/generate-tests` の mock helper (`mocks/ai-runtime.ts`) と method 名 / interface が一致 (`invoke` の名前・引数・戻り値は変えない)
> - 部品が動かすのは `anthropic` / `openai` (OpenAI 互換の口すべて) / `ollama`。tools と `aiAgent` は、この版では動かさず `AI_FEATURE_NOT_SUPPORTED` をはっきり返す

## 部品の入れ方 (生成時に 1 回)

部品は npm などに登録していない。GitHub Release の tgz を、生成するアプリの `vendor/` に置き、`file:` で依存に入れる
(手順の全文: [packages/ai-client/README.md](../../../../../packages/ai-client/README.md))。

```bash
mkdir -p vendor
curl -fsSLo vendor/harmony-ai-client-0.1.0.tgz \
  https://github.com/csilost2001/harmony/releases/download/ai-client-v0.1.0/harmony-ai-client-0.1.0.tgz
npm install ./vendor/harmony-ai-client-0.1.0.tgz   # package.json に "file:vendor/harmony-ai-client-0.1.0.tgz"
```

- `vendor/*.tgz` は業務アプリの git に入れる (`.gitignore` に入れない)
- 本番の `Dockerfile` は、`npm ci` をする**すべての段**で、その前に `COPY vendor ./vendor` が要る (忘れると image の組み立てだけが落ちる)
- `ajv` や、各 provider の SDK (`@anthropic-ai/sdk`・`openai` など) を業務アプリに足さない (部品が持つ)

## 出力ファイル

```
<出力先>/src/ai/
  ai-runtime.service.ts   — provider 中立 service (1 ファイル、本テンプレート)
  ai.module.ts            — @Module 定義 + AiRuntimeService export
  ai-catalog.service.ts   — catalog と鍵の読み方 (下の「ai.module.ts」)
```

`<projectName>Module` の `imports` に `AiModule` を追加し、業務 Service の constructor で
`private readonly aiRuntime: AiRuntimeService` を受け取る。provider ごとのファイル (`providers/<provider>.ts`) は作らない。

## AiRuntimeService (固定契約)

`/generate-tests` の `mocks/ai-runtime.ts` がこの interface を mock するため、
**method 名 / 引数構造 / 戻り値構造は変更不可**。

```typescript
// src/ai/ai-runtime.service.ts
import { HttpException, Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  createAiClient,
  isAiError,
  type AiClient,
  type AiContentBlock as PartContentBlock,
  type AiEffort,
  type AiMessage as PartMessage,
  type AiResponseFormat as PartResponseFormat,
  type AiUsageStore,
  type ModelEndpoint,
} from '@harmony/ai-client';

/**
 * spec docs/spec/process-flow-ai-step-kind.md §「outputBinding の値構造」に対応する
 * provider 中立の正規化レスポンス。responseFormat.kind 別に使用フィールドが変わる:
 *   text             → text のみ
 *   json             → object + raw
 *   structuredObject → object (schema 準拠) + raw
 *   streaming        → text (終わってからの全文。途中は流さない)
 *   tools 使用 / aiAgent → toolCalls (この版では動かさない)
 */
export interface AiInvocationResult {
  text?: string;
  object?: unknown;
  raw?: string;
  finishReason?: string;
  usage?: { inputTokens?: number; outputTokens?: number };
  toolCalls?: Array<{ id: string; name: string; arguments: unknown }>;
}

/**
 * runtime 用の正規化 message。ProcessFlow JSON 上の schema (`AiMessage.role`) は
 * `system | user | assistant` の 3 値のみ。`'tool'` は aiAgent ループ用の runtime 拡張で、この版では受けない。
 */
export interface AiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | AiContentBlock[];
  toolCallId?: string;
  name?: string;
}

export interface AiContentBlock {
  type: 'text' | 'image' | 'tool_use' | 'tool_result';
  text?: string;
  source?: AiImageSource;
  toolUse?: { id: string; name: string; arguments: unknown };
  toolResult?: { toolCallId: string; result: unknown; isError?: boolean };
}

/**
 * spec の `AiImageSource` (oneOf 3 形式)。fileRef は、業務 Service が読み込んで base64 に直してから渡す。
 */
export type AiImageSource =
  | { kind: 'fileRef'; ref: string }
  | { kind: 'url'; url: string }
  | { kind: 'base64'; data: string; mediaType: string };

export interface AiResponseFormat {
  kind: 'text' | 'json' | 'structuredObject' | 'streaming';
  schema?: object; // structuredObject のとき必須 (JSON Schema。どちらの AI でも動く書き方は ai-client.md 4.3)
  name?: string;   // structuredObject の名前 (step.responseFormat.name)
}

export type AiToolRef =
  | { kind: 'functionRef'; ref: string }
  | { kind: 'inline'; name: string; description: string; parameters: Record<string, unknown> };

export interface AiToolChoice {
  mode: 'auto' | 'any' | 'none' | 'tool';
  toolName?: string;
}

export interface AiInferenceParameters {
  maxTokens?: number;      // 考える分も含む。省くと 16000
  effort?: AiEffort;       // 'low' | 'medium' | 'high' | 'xhigh' | 'max'。短い仕事は 'low'
  stopSequences?: string[];
  temperature?: number;    // Claude には送られない (OpenAI 互換には送る)
  topP?: number;           // 同上
  topK?: number;           // どちらにも送られない
}

export interface AiInvocationRequest {
  modelRef: string;
  messages: AiMessage[];
  responseFormat?: AiResponseFormat; // 省略時 {kind:'text'}
  tools?: AiToolRef[];
  toolChoice?: AiToolChoice;
  inferenceParameters?: AiInferenceParameters;
  agent?: { maxIterations: number; toolRunner?: AgentToolRunner };
  /** 使用量の記録に残る短い名前 (例: 'tag-suggest')。個人の情報を入れない */
  purpose?: string;
  /** 再送も含めた全体の時間 (ms)。省くと 60000 */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export type AgentToolRunner = (call: { id: string; name: string; arguments: unknown }) => Promise<unknown>;

/** 設計の modelEndpoints の 1 件 (そのまま部品に渡す) */
export type ModelEndpointEntry = ModelEndpoint;

export interface SecretEntry {
  source: 'env' | 'vault' | string;
  name: string; // env source: process.env のキー名
}

/**
 * project + flow level catalog の merge 結果。実装は harmony の catalog を読む AiCatalogService (下)。
 */
export interface AiCatalogProvider {
  resolveModelEndpoint(modelRef: string): ModelEndpointEntry | undefined;
  resolveSecret(secretKey: string): SecretEntry | undefined;
}

export const AI_CATALOG_PROVIDER = 'AiCatalogProvider';
/** 使用量を残す場所と上限 (任意)。入れなければ記録も上限も無し。中身は ai-client の README「上限の例」 */
export const AI_USAGE_STORE = 'AiUsageStore';

@Injectable()
export class AiRuntimeService {
  private readonly logger = new Logger(AiRuntimeService.name);
  private readonly client: AiClient;
  private readonly warnedSources = new Set<string>();

  constructor(
    @Inject(AI_CATALOG_PROVIDER) private readonly catalogs: AiCatalogProvider,
    @Optional() @Inject(AI_USAGE_STORE) usageStore?: AiUsageStore,
  ) {
    this.client = createAiClient({
      // 鍵は呼ぶたびに読む (貼り直した鍵がすぐ効く。image の組み立てのときには読まない)
      getSecret: (key) => {
        const secret = this.catalogs.resolveSecret(key);
        if (!secret) return undefined;
        if (secret.source === 'env') return process.env[secret.name];
        // env 以外 (vault など) は、このひな形では読まない。読むならここに足す (足さなければ 503 AI_CREDENTIAL_MISSING)
        if (!this.warnedSources.has(key)) {
          this.warnedSources.add(key); // 鍵を読むたびに出さない
          this.logger.warn(`secrets.${key} の source "${secret.source}" は読めません (env だけ)`);
        }
        return undefined;
      },
      usageStore,
    });
  }

  async invoke(request: AiInvocationRequest): Promise<AiInvocationResult> {
    const endpoint = this.catalogs.resolveModelEndpoint(request.modelRef);
    if (!endpoint) {
      throw new HttpException(
        { code: 'UNKNOWN_MODEL_REF', message: `modelRef="${request.modelRef}" が catalog に存在しません` },
        500,
      );
    }
    // tools と aiAgent は、この版の部品では動かさない (黙って無視しない)
    if (request.agent || (request.tools && request.tools.length > 0) || request.messages.some((m) => m.role === 'tool')) {
      throw new HttpException(
        { code: 'AI_FEATURE_NOT_SUPPORTED', message: 'tools と aiAgent は、まだ動かせません (docs/spec/ai-client.md 6 章)' },
        501,
      );
    }

    try {
      const result = await this.client.call({
        modelEndpoint: endpoint,
        messages: request.messages.map(toPartMessage),
        responseFormat: toPartFormat(request.responseFormat),
        parameters: request.inferenceParameters,
        purpose: request.purpose ?? request.modelRef,
        timeoutMs: request.timeoutMs,
        signal: request.signal,
      });
      for (const w of result.warnings) this.logger.debug(`${request.modelRef}: ${w}`);
      const usage = result.usage ? { inputTokens: result.usage.inputTokens, outputTokens: result.usage.outputTokens } : undefined;
      return result.kind === 'object'
        ? { object: result.object, raw: result.raw, finishReason: result.finishReason, usage }
        : { text: result.text, finishReason: result.finishReason, usage };
    } catch (err) {
      if (err instanceof HttpException) throw err;
      if (!isAiError(err)) throw err;
      // 画面にはそのまま出せる err.message を返す。AI の側の原文 (providerMessage) はログにだけ残す
      this.logger.warn(
        `AI の呼び出しに失敗 (modelRef=${request.modelRef} code=${err.code} status=${err.status ?? '-'} requestId=${err.requestId ?? '-'}): ${err.providerMessage ?? ''}`,
      );
      switch (err.code) {
        case 'missing_key':
          throw new HttpException({ code: 'AI_CREDENTIAL_MISSING', aiErrorCode: err.code, message: err.message }, 503);
        case 'invalid_output':
          throw new HttpException(
            { code: 'AI_RESPONSE_FORMAT_VIOLATION', aiErrorCode: err.code, message: err.message, issues: err.issues },
            502,
          );
        case 'limit_reached':
          throw new HttpException(
            { code: 'AI_LIMIT_REACHED', aiErrorCode: err.code, message: err.message, resetsAt: err.resetsAt },
            429,
          );
        default:
          throw new HttpException(
            { code: 'AI_API_ERROR', aiErrorCode: err.code, message: err.message, retryable: err.retryable },
            502,
          );
      }
    }
  }
}

function toPartMessage(m: AiMessage): PartMessage {
  const role = m.role as PartMessage['role'];
  if (typeof m.content === 'string') return { role, content: m.content };
  return { role, content: m.content.map(toPartBlock) };
}

type PartImageType = 'image/jpeg' | 'image/png' | 'image/webp' | 'image/gif';
const IMAGE_TYPES: readonly PartImageType[] = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

function toPartBlock(b: AiContentBlock): PartContentBlock {
  if (b.type === 'text') return { type: 'text', text: b.text ?? '' };
  if (b.type === 'image' && b.source) {
    const s = b.source;
    if (s.kind === 'url') return { type: 'image', source: { kind: 'url', url: s.url } };
    if (s.kind === 'base64') {
      if (!IMAGE_TYPES.includes(s.mediaType as PartImageType)) {
        throw new HttpException({ code: 'AI_INVALID_IMAGE_TYPE', message: `画像の種類 ${s.mediaType} は送れません (jpeg / png / webp / gif)` }, 400);
      }
      return { type: 'image', source: { kind: 'base64', data: s.data, mediaType: s.mediaType as PartImageType } };
    }
    throw new HttpException(
      { code: 'AI_FEATURE_NOT_SUPPORTED', message: 'fileRef の画像は、業務 Service で base64 に直してから渡してください' },
      501,
    );
  }
  throw new HttpException({ code: 'AI_FEATURE_NOT_SUPPORTED', message: `content block "${b.type}" は、まだ動かせません` }, 501);
}

function toPartFormat(f: AiResponseFormat | undefined): PartResponseFormat {
  if (!f || f.kind === 'text') return { kind: 'text' };
  if (f.kind === 'streaming') return { kind: 'streaming' };
  if (f.kind === 'json') return { kind: 'json' };
  return { kind: 'structuredObject', schema: (f.schema ?? {}) as Record<string, unknown>, ...(f.name ? { name: f.name } : {}) };
}
```

失敗の返し方 (業務 Service と `/generate-tests` が前提にする形):

| 部品の `code` | HTTP | body の `code` |
|---|---|---|
| `missing_key` | 503 | `AI_CREDENTIAL_MISSING` |
| `invalid_output` (聞き直しても形が違う) | 502 | `AI_RESPONSE_FORMAT_VIOLATION` (`issues` 付き) |
| `limit_reached` (アプリの上限・提供元の上限) | 429 | `AI_LIMIT_REACHED` (`resetsAt` 付き) |
| そのほか (`timeout`・`overloaded`・`rejected`・`truncated`・`refused` など) | 502 | `AI_API_ERROR` (`aiErrorCode` と `retryable` 付き) |
| (catalog に無い `modelRef`) | 500 | `UNKNOWN_MODEL_REF` |
| (tools・`aiAgent`・fileRef の画像) | 501 | `AI_FEATURE_NOT_SUPPORTED` |
| (base64 の画像が jpeg / png / webp / gif でない。利用者の入力の誤り) | 400 | `AI_INVALID_IMAGE_TYPE` |

部品の失敗 (上の 4 行) の body には `aiErrorCode` (部品の `code`) が入る。`message` は画面にそのまま出せる日本語の短い文で、鍵・AI の側の原文は入らない。

## ai.module.ts と ai-catalog.service.ts

```typescript
// src/ai/ai.module.ts
import { Module } from '@nestjs/common';
import { AiRuntimeService, AI_CATALOG_PROVIDER } from './ai-runtime.service';
import { AiCatalogService } from './ai-catalog.service';

@Module({
  providers: [
    AiRuntimeService,
    { provide: AI_CATALOG_PROVIDER, useClass: AiCatalogService },
    // 使用量と上限を持つなら: { provide: AI_USAGE_STORE, useClass: AiUsageStoreService },
  ],
  exports: [AiRuntimeService],
})
export class AiModule {}
```

```typescript
// src/ai/ai-catalog.service.ts
import { Injectable } from '@nestjs/common';
// import で読む (tsc が dist/ に写す。readFileSync で読むと build の出力に入らず、起動で落ちる)。tsconfig に "resolveJsonModule": true が要る
import * as catalogsJson from '../ai-catalogs.json';
import type { AiCatalogProvider, ModelEndpointEntry, SecretEntry } from './ai-runtime.service';

/** 生成時に catalog を merge して書いた ai-catalogs.json (flow level が project level より優先) */
@Injectable()
export class AiCatalogService implements AiCatalogProvider {
  private readonly data = catalogsJson as unknown as {
    modelEndpoints: Record<string, ModelEndpointEntry>;
    secrets: Record<string, SecretEntry>;
  };
  resolveModelEndpoint(modelRef: string): ModelEndpointEntry | undefined {
    return Object.prototype.hasOwnProperty.call(this.data.modelEndpoints, modelRef) ? this.data.modelEndpoints[modelRef] : undefined;
  }
  resolveSecret(secretKey: string): SecretEntry | undefined {
    return Object.prototype.hasOwnProperty.call(this.data.secrets, secretKey) ? this.data.secrets[secretKey] : undefined;
  }
}
```

`ai-catalogs.json` は、生成時に `<workspace>/harmony/catalogs/external.json` (project level) と
全 ProcessFlow の `context.catalogs.modelEndpoints` (flow level) を merge して `src/ai-catalogs.json` に書く
(鍵そのものは入れない。`secrets` は env の名前だけ)。`ai-catalog.service.ts` が **import で読む**ので、tsc が build の出力 (`dist/src/ai-catalogs.json`) に写す。
そのため生成する `tsconfig.json` の `compilerOptions` に `"resolveJsonModule": true` を入れる (無いと型検査で落ちる)。`readFileSync` で読む形にしない (出力に写らず、起動で落ちる)。

## NestJS を使わないアプリ

部品は枠組みに依存しない。Service の形を使わないアプリは、部品を直に呼ぶ。

```typescript
import { createAiClient, isAiError, resolveModelEndpoint, type ModelEndpoint } from '@harmony/ai-client';
import * as catalogsJson from './ai-catalogs.json'; // tsconfig に "resolveJsonModule": true

// JSON の import は "low" などを string に広げるので、型を付け直す
const catalogs = catalogsJson as unknown as { modelEndpoints: Record<string, ModelEndpoint> };
// 設計の工程の responseFormat.schema をそのまま写した定数 (diary の ai-tag-suggest)
const TAG_SUGGEST_SCHEMA = {
  type: 'object',
  required: ['tags'],
  properties: {
    tags: {
      type: 'array',
      items: {
        type: 'object',
        required: ['slug', 'name', 'confidence'],
        properties: { slug: { type: 'string', pattern: '^[a-z0-9]+(-[a-z0-9]+)*$' }, name: { type: 'string' }, confidence: { type: 'number', minimum: 0, maximum: 1 } },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};

const ai = createAiClient({ getSecret: (key) => (key === 'anthropicApiKey' ? process.env.ANTHROPIC_API_KEY : undefined) });

export async function suggestTags(title: string, body: string) {
  try {
    const r = await ai.call<{ tags: { slug: string; name: string; confidence: number }[] }>({
      modelEndpoint: resolveModelEndpoint('tagSuggestModel', catalogs),
      messages: [
        { role: 'system', content: 'あなたは日本語ブログ記事のタグ付け専門家です。…' },
        { role: 'user', content: `# タイトル\n${title}\n\n# 本文\n${body}` },
      ],
      responseFormat: { kind: 'structuredObject', name: 'TagSuggestResult', schema: TAG_SUGGEST_SCHEMA },
      purpose: 'tag-suggest',
    });
    return { ok: true as const, tags: r.object.tags };
  } catch (e) {
    if (isAiError(e)) return { ok: false as const, code: e.code, message: e.message };
    throw e;
  }
}
```

## ProcessFlow step → 業務 Service のコード生成

業務 Service の constructor に `private readonly aiRuntime: AiRuntimeService` を追加し、
`step.kind=aiCall|aiAgent` を以下のパターンで展開する。

### aiCall (single-shot)

```typescript
// ProcessFlow step:
//   { id: "step-03", kind: "aiCall", modelRef: "tagSuggestModel",
//     messages: [
//       { role: "system", content: "あなたはタグを提案する..." },
//       { role: "user",   content: "@inputs.title\n\n@inputs.body" }
//     ],
//     responseFormat: { kind: "structuredObject", schema: { ... } },
//     outputBinding: { name: "aiResponse" } }
//
// 生成パターン:
const aiResponse = await this.aiRuntime.invoke({
  modelRef: 'tagSuggestModel',
  messages: [
    { role: 'system', content: 'あなたはタグを提案する...' },
    { role: 'user', content: `${dto.title}\n\n${dto.body}` },
  ],
  responseFormat: {
    kind: 'structuredObject',
    schema: { /* responseFormat.schema をそのまま埋め込み */ },
  },
});

// 後続 compute step は @aiResponse.object.tags を直接参照:
const candidates = (aiResponse.object as { tags: TagCandidate[] }).tags
  .filter(t => t.confidence >= TAG_SUGGEST_THRESHOLD)
  .map(t => ({ ...t, isNew: !existingSlugs.includes(t.slug) }));
```

### aiAgent (tool use loop) — この版では動かさない

部品の最初の版は、tools と `aiAgent` のくり返しを動かさない (docs/spec/ai-client.md 6 章)。生成するコードの形は下のとおりにしておき、
呼ぶと `AiRuntimeService.invoke()` が 501 `AI_FEATURE_NOT_SUPPORTED` を返す。部品が対応したら、`AiRuntimeService` の中だけを直す。

```typescript
// ProcessFlow step (schema: AiAgentStep):
//   { id: "step-05", kind: "aiAgent", modelRef: "researchAgent",
//     messages: [...],
//     tools: [
//       { name: "searchWeb", schema: {...} },
//       { name: "fetchUrl",  schema: {...} },
//     ],
//     toolChoice: "auto",        // schema: oneOf [string enum, {name}]、本例は string 形式
//     maxIterations: 8,          // schema: AiAgentStep 直下の integer (default 10)
//     outputBinding: { name: "agentResult" } }
//
// 生成パターン: tool 実行関数を toolRunner として渡す
// runtime invocation 側 (内部 type): step.maxIterations を agent.maxIterations に詰め直し、
// step.toolChoice (schema oneOf) を runtime 用の {mode, toolName?} に正規化して渡す
const agentResult = await this.aiRuntime.invoke({
  modelRef: 'researchAgent',
  messages: [...],
  tools: [
    { name: 'searchWeb', schema: { /* ... */ } },
    { name: 'fetchUrl',  schema: { /* ... */ } },
  ],
  toolChoice: { mode: 'auto' },   // step.toolChoice="auto" を runtime 表現に変換
  agent: {
    maxIterations: 8,             // step.maxIterations から渡す (step 直下、schema 準拠)
    toolRunner: async (call) => {
      switch (call.name) {
        case 'searchWeb': return this.searchWebTool.run(call.arguments);
        case 'fetchUrl':  return this.fetchUrlTool.run(call.arguments);
        default: throw new Error(`Unknown tool: ${call.name}`);
      }
    },
  },
});
// agentResult.text — 最終 assistant text
// agentResult.toolCalls — 最後の turn で発行された tool call (履歴ではない)
```

### responseFormat 別の後続 step 参照

| responseFormat.kind | outputBinding 参照例 | 説明 |
|---|---|---|
| `text` (default) | `aiResponse.text` | 文字列としてそのまま |
| `json` | `aiResponse.object` / `aiResponse.raw` | runtime が JSON parse 済 |
| `structuredObject` | `aiResponse.object.<field>` | schema 準拠で型注釈推論可 |
| `streaming` | `aiResponse.text` (assembled) | partial chunks は本層で扱わない |

### AiMessageSpread (英会話 96118ae1 等)

```typescript
// step.messages:
//   [
//     { role: "system", content: "..." },
//     { kind: "spread", ref: "@turnContext", description: "過去 N turns" },
//     { role: "user", content: "@inputs.userInput" }
//   ]
//
// 生成パターン: ref 解決後にフラット化
const turnContext = JSON.parse(dto.turnContext) as AiMessage[]; // または DB 由来
const messages: AiMessage[] = [
  { role: 'system', content: '...' },
  ...turnContext,
  { role: 'user', content: dto.userInput },
];
const aiResponse = await this.aiRuntime.invoke({ modelRef: 'dialogModel', messages });
```

### AiImageSource (vision、diary b0c1d2e3 等)

```typescript
// step.messages[1].content[0] = { type: "image", source: { kind: "url", url: "@targetImageUrl" } }
const imageUrl = photoRow?.url ?? dto.imageUrl; // step-04 (compute) で算出した変数
const aiResponse = await this.aiRuntime.invoke({
  modelRef: 'altTextModel',
  messages: [
    { role: 'user', content: [
      { type: 'text', text: 'この画像の alt テキストを日本語で生成してください。' },
      { type: 'image', source: { kind: 'url', url: imageUrl } },
    ]},
  ],
});
```

`source.kind` 別の生成パターン:

- `url` (literal) → `source: { kind: 'url', url: 'https://...' }` (リテラル埋め込み)
- `url` (expression `@<var>`) → 上記のように変数参照
- `fileRef` → multipart upload 等で受けた Buffer を `source: { kind: 'base64', data, mediaType }` に変換
- `base64` → `source: { kind: 'base64', data: dto.imageBase64, mediaType: 'image/jpeg' }`

## outcomes.failure の Service 側ハンドリング

`AiRuntimeService.invoke()` は失敗を `HttpException` で throw する (上の「失敗の返し方」: 503 鍵が無い / 502 形の違い・提供元の失敗 / 429 上限 / 501 動かせない機能 / 500 catalog に無い / 400 送れない画像の種類)。
業務 Service は **何も catch しなければ outcomes.failure.action="abort" の挙動になる** (NestJS が exception filter で
その status のままレスポンス化)。`continue` / `compensate` で吸収するときは、status を 1 つに決め打ちせず、AI の失敗の全部 (503・502・429) を見る。
設計の誤り (500 `UNKNOWN_MODEL_REF`・501 `AI_FEATURE_NOT_SUPPORTED`) と入力の誤り (400 `AI_INVALID_IMAGE_TYPE`) は吸収しない。

`outcomes.failure.action` 別の追加パターン (schema enum: `continue` / `abort` / `compensate`):

| action | 業務 Service 側の処理 |
|---|---|
| `abort` (default) | 何もしない (`invoke()` の status がそのまま伝搬) |
| `continue` | `try { ... } catch (e) { ... }` で吸収 + alternative path の step を実行 |
| `compensate` | catch + 補償 step (`sideEffects[]`) を実行。TX 内なら DB rollback を併用 |

`jumpTo` は `action` の値ではなく **補助フィールド** (LocalId、任意文字列)。`continue` / `compensate` と
**併用** して「失敗時にこの step に goto」を表現する。LocalId は連番でないため命名規約推測は不可 —
codegen は **`Map<LocalId, generatedMethodName>`** を保持して dispatch する。生成パターン:

```typescript
// クラスの外 (ファイルの上) に置く。AI の呼び出しの失敗 (鍵が無い 503・形の違い / 提供元の失敗 502・上限 429)。設計・入力の誤り (500 / 501 / 400) は含めない
const AI_FAILURE_STATUSES = [502, 503, 429];

// codegen が以下のような dispatch table を生成 (各 step に対し 1 method)
private async dispatchStep(stepId: string, ctx: StepCtx): Promise<unknown> {
  switch (stepId) {
    case 'step-09': return this.runStepStep09(ctx);   // step.id → method 名は codegen 内 Map で解決
    case 'tx-recover': return this.runStepTxRecover(ctx);
    // ...
    default: throw new Error(`Unknown step id: ${stepId}`);
  }
}

try {
  const aiResponse = await this.aiRuntime.invoke({ ... });
} catch (e) {
  if (e instanceof HttpException && AI_FAILURE_STATUSES.includes(e.getStatus())) {
    // outcomes.failure: { action: 'continue', jumpTo: 'step-09' }
    return await this.dispatchStep('step-09', ctx);
  }
  throw e;
}
```

`catalog.errors[<code>].responseId` → `action.responses[responseId].status` で別 status を返す場合:

```typescript
try {
  const aiResponse = await this.aiRuntime.invoke({ ... });
} catch (e) {
  if (e instanceof HttpException && AI_FAILURE_STATUSES.includes(e.getStatus())) {
    // step.outcomes.failure → catalog.errors.AI_API_ERROR.responseId="502-ai-error"
    //   → responses["502-ai-error"].status=502, body={code:"AI_API_ERROR", ...}
    throw new HttpException({ code: 'AI_API_ERROR', message: '...' }, 502);
  }
  throw e;
}
```

## smoke 検証 (ProcessFlow 側ヒント)

生成 backend の AI flow に対する手動 smoke は `/generate-tests` Phase 2-B で生成された
`<flowName>.e2e-spec.ts` を実行する (mock mode は AI key 不要、live mode は
`RUN_AI_INTEGRATION=1 <ENV>=<key> npx jest ...`)。部品の偽の AI (`createFakeAi`) を `createAiClient({ providers: { '*': fake } })` に
入れると、鍵も通信も無しで、失敗の全部の種類を作れる。

## 制約

- `AiRuntimeService.invoke()` の **method 名 / 引数 / 戻り値 interface は変更不可** (`/generate-tests` mock helper が前提)
- AI を呼ぶ中身を本クラスに書き足さない (provider ごとの SDK・自前の形の確かめ・再送)。部品の新しい版を入れて直す
- 単一 method 設計: aiCall / aiAgent は `request.agent` field の有無で分岐 (method 分離禁止)
- provider 切替は **catalog 編集だけで完結** (業務 Service コードは変更しない)
- secrets はビルド時には読まず、ランタイムで `process.env` から都度参照 (image build 時に key を漏らさない)
