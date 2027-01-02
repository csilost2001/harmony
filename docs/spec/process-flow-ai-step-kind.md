---
description: "AI step kind (aiCall / aiAgent) と modelEndpoints catalog — provider 抽象 / tool use / structured output / vision input (業界標準形式準拠)"
status: current
category: process-flow
---

# ProcessFlow AI Step Kind (#935)

**初版: 2026-05-08**

## 目的

業務アプリにおける LLM / AI agent 呼び出しを ProcessFlow の **一級概念** として表現する。Anthropic / OpenAI / Google / AWS Bedrock / Ollama / Azure OpenAI の現代的 AI provider を、step 側に provider 直書きせず catalog 経由で抽象化する。tool use / structured output / vision input / agent loop を業界標準形式で扱う。

## 背景

ProcessFlow には従来 AI 呼び出し専用の step kind が無く、各 sample がアドホックに表現していた:

| sample | 表現方法 | 限界 |
|---|---|---|
| `examples/diary` | `externalSystem` step + `catalogs.externalSystems.claudeApi` (Anthropic 固有) | provider 直書き、provider 切替は catalog 全体の書換必要、tool use / structured output が semantic に表現できない |
| `examples/english-learning` | `english-learning:LlmDialog` namespace 拡張 stepKind (extensions/english-learning.v3.json) | namespace ごとに同じ概念を再発明、core 標準化されておらず、業界共通の tool / response_format 構造を持てない |

N=2 で表現方法が分裂しており、放置すると後続 sample (CRM / EC / 製造業 etc.) が独自表現を作り、移行コストが指数的に増える。リリース前のため breaking change / migration コストが発生しないタイミングで core 標準化する (#935 設計者承認 2026-05-08)。

## 業界共通パターン (採用根拠)

公式 doc 調査結果 (Azure AI Foundry Prompt Flow / Dify Workflow / LangChain LCEL / OpenAI Responses / Anthropic Messages / AWS Bedrock Agents / Camunda BPMN AI Connectors) より:

1. **modality 別分割は少数派** — ほぼ全プラットフォームが「LLM 呼び出し」を 1 概念で扱い、画像/音声は messages 内 content block か別 endpoint
2. **single-shot vs agent loop の 2 分は普遍** — Camunda (Task vs Sub-process) / OpenAI (Responses vs Conversations) / LangGraph
3. **provider 切替は connection / endpoint catalog 型** — 個別 step に provider 直書きせず参照キーで間接化
4. **tool は array of `{name, description, parameters: JSON Schema}`** が事実上の標準
5. **structured output は JSON Schema で response_format / schema として宣言**

→ 上記 5 パターンに準拠した設計を採用する。

## 採用設計

### Step kinds (2 種類)

| kind | 用途 | 業界対応 |
|---|---|---|
| `aiCall` | single-shot LLM 呼び出し (text + vision multimodal + tool use + structured output) | OpenAI Responses / Anthropic Messages / Camunda AI Agent Task |
| `aiAgent` | multi-step agent loop (`maxIterations` 制御、tool call 連鎖) | LangGraph / Camunda AI Agent Sub-process / OpenAI Conversations |

`aiCall` は tool 結果を後続 step (compute / dbAccess) で評価する用途、`aiAgent` は LLM 自身が tool 結果を見て次の tool を選ぶ自律 loop。tool が無い単発呼び出しは `aiCall` を使う。

### catalog の階層 (project level + flow level、#939 提案 C、2026-05-08)

外部 catalog (modelEndpoints / secrets / envVars / events / functions / externalSystems) は 2 階層で管理する:

| 階層 | 配置 | 用途 |
|---|---|---|
| **project level** | `harmony/catalogs/external.json` (schema: `external-catalogs.v3.schema.json`) | 1 sample (project) 全体で共有。複数 flow が同じ provider / secret / endpoint を使う場合、本ファイルに集約 |
| **flow level** | `<flow>.json` の `context.catalogs.*` | 個別 flow に閉じる定義 / project level の override |

**merge 規則**: 同じカテゴリ + 同じキーが両階層に存在する場合、**flow level が project level を override** する。typing 用途では merge 後の view を共通インターフェース (`ProjectCatalogs`) として扱う。

例: 4 つの AI flow がすべて同じ Anthropic API を使う diary project では、project level に集約することで定義を 4 重複から 1 つに削減できる。

```jsonc
// examples/diary/harmony/catalogs/external.json (project level)
{
  "$schema": "../../../../schemas/v3/external-catalogs.v3.schema.json",
  "version": "1.0.0",
  "modelEndpoints": {
    "summarizeModel": { "provider": "anthropic", ... },
    "tagSuggestModel": { "provider": "anthropic", ... },
    "altTextModel": { ... },
    "proofreadModel": { ... }
  },
  "secrets": {
    "anthropicApiKey": { "source": "env", "name": "ANTHROPIC_API_KEY" }
  }
}
```

各 flow は `context.catalogs` を持たずに直接 `modelRef: "summarizeModel"` で project level catalog のキーを参照する。

### catalog: `context.catalogs.modelEndpoints` (flow level)

```json
"modelEndpoints": {
  "summarizeModel": {
    "provider": "anthropic",
    "model": "claude-opus-5-6",
    "endpoint": "https://api.anthropic.com",
    "auth": { "kind": "bearer", "tokenRef": "@secret.anthropicApiKey" },
    "defaults": { "maxTokens": 16000, "effort": "low" },
    "fallback": "summarizeModelFallback"
  }
}
```

- **provider** (enum): `anthropic` / `openai` / `google` / `aws-bedrock` / `ollama` / `azure-openai` または拡張 `namespace:provider` 形式。`openai` は OpenAI だけでなく、**OpenAI 互換の口すべて** (`endpoint` で先を決める。llama.cpp・vLLM・LM Studio など) を指す
- **model**: provider 固有のモデル ID
- **endpoint**: API base URL (省略時は provider のデフォルト、Ollama / 自前 BYO endpoint で必須)
- **auth**: `ExternalAuth` (kind: bearer / basic / apiKey / oauth2 / iamRole / azureAd / none、tokenRef は `@secret.<key>` 参照)
- **defaults**: デフォルト推論パラメータ `AiInferenceParameters` (step 側 parameters で override。下の「推論パラメータ」)
- **fallback**: プライマリ失敗時の fallback endpoint key (推奨: 別 provider)。**共通の部品 `@harmony/ai-client` は読まない** (知らないうちに、渡した文が別の提供元へ行くため。切り替えるなら、アプリが失敗の種類を見て別の `modelRef` で呼び直す。[ai-client.md](ai-client.md) 6 章)

### 推論パラメータ (`AiInferenceParameters`)

`modelEndpoints.<key>.defaults` と `aiCall.parameters` / `aiAgent.parameters` の両方で使う。同じキーは step 側が優先。

| 欄 | 型 | Claude | OpenAI 互換 | 説明 |
|---|---|---|---|---|
| `maxTokens` | integer (1 以上) | `max_tokens` | `max_completion_tokens` (api.openai.com) / `max_tokens` (ほか) | 答えの上限。**考える分も含む。** 省くと 16000。上限であって、使った分だけ料金がかかる |
| `effort` | `low` / `medium` / `high` / `xhigh` / `max` | `output_config.effort` | `reasoning_effort` (`max` は `xhigh` で送る。考えないモデルに断られたら外して送り直す。[ai-client.md](ai-client.md) 4.2) | どれだけ考えるか。省くとモデルの既定。分類・抜き出し・短い要約は `low` で、費用と待ち時間が減る |
| `stopSequences` | string[] | `stop_sequences` | `stop` | |
| `temperature` | number (0〜2) | **送らない** | 送る | いまの Claude は、値によらず 400 で断る。部品は送らずに `warnings` に残す |
| `topP` | number (0〜1) | **送らない** | 送る | 同上 |
| `topK` | integer | **送らない** | 送らない | どちらにも送らない (`warnings` に残す) |

`temperature` などを schema から消さないのは、受ける AI (OpenAI 互換) があり、いまの設計が読めなくなるため。`effort` を足したのは、いまの Claude で、考える量 (費用と待ち時間) を決める調整がほかに無いため。
設計の点検は、Claude (`provider: "anthropic"`) を呼ぶ AI の工程に `temperature` / `topP` / `topK` があると、警告する (種類 `ai-claude-unsent-params`。[design-check.md](design-check.md))。

### 作るコードが動かすもの・動かさないもの

生成するアプリ (NestJS) は、AI を呼ぶ中身を共通の部品 [`@harmony/ai-client`](ai-client.md) に任せる (ひな形 `ai-skills/generate-code/templates/backend/typescript-nestjs/AI_SERVICE.md`)。

| 設計 | 作るコード |
|---|---|
| `provider`: `anthropic` / `openai` (互換の口すべて) / `ollama` | 動く |
| `provider`: `google` / `aws-bedrock` / `azure-openai` / `namespace:custom` | 動かない (部品の `providers` に差し替えを足す形。足さなければ 502 `AI_API_ERROR`) |
| `responseFormat`: `text` / `json` / `structuredObject` | 動く (`structuredObject` は部品が schema で確かめ、違えば 1 回聞き直す) |
| `responseFormat`: `streaming` | 終わってから全文を返す (途中は流さない) |
| 画像 (`url` / `base64`) | 動く。`fileRef` は業務 Service が base64 に直して渡す |
| `tools`・`aiAgent`・`AiMessageSpread` の `tool` の役 | 動かさない (501 `AI_FEATURE_NOT_SUPPORTED` をはっきり返す) |
| `fallback` | 読まない |

Java Spring Boot のひな形は、動く実装ではなく形の例 (部品は作らない)。

### `AiCallStep` の field

| field | 型 | 必須 | 説明 |
|---|---|---|---|
| `kind` | `"aiCall"` | ✓ | const |
| `modelRef` | Identifier | ✓ | `modelEndpoints` のキー参照 |
| `messages` | `AiMessageItem[]` (minItems=1、AiMessage \| AiMessageSpread の oneOf) | ✓ | system / user / assistant の role 別。spread item で動的会話履歴展開も許容 (#939 提案 A) |
| `tools` | `AiToolRef[]` | | LLM に提供する tool 群 |
| `toolChoice` | `auto` / `any` / `none` / `{name}` | | tool 選択戦略 |
| `responseFormat` | `AiResponseFormat` | | text / json / structuredObject (JSON Schema) / streaming |
| `parameters` | `AiInferenceParameters` | | modelEndpoint.defaults を override |
| `outputBinding` | from `StepBaseProps` | | LLM 応答全体を変数に bind |
| `outcomes` | `ExternalCallOutcomes` | | 失敗 / timeout 時の挙動 (既存パターン流用) |

### `AiAgentStep` の field

`AiCallStep` の上位互換。差分のみ:
- `tools` が **必須** (`minItems=1`、tool なしなら `aiCall` を使う)
- `maxIterations` (integer, default 10) で tool call ループ上限を指定

### `outputBinding` の値構造 (provider 中立な正規化形式)

`aiCall` / `aiAgent` の outputBinding は、provider 固有応答 (Anthropic `content[].text` / OpenAI `choices[].message.content` / Bedrock `output.message.content` 等) をランタイムが以下の正規化形式に変換した値を受け取る。後続 step (`compute` / `dbAccess` / `return`) はこの形式を前提に式参照する。

| `responseFormat.kind` | outputBinding の値構造 | 後続 step での参照 |
|---|---|---|
| `text` (デフォルト、未指定) | `{ text: string, finishReason?: string, usage?: TokenUsage }` | `@<binding>.text` |
| `json` | `{ object: any, raw: string, finishReason?: string, usage?: TokenUsage }` | `@<binding>.object` (parse 済み) / `@<binding>.raw` (生 JSON 文字列) |
| `structuredObject` | `{ object: <responseFormat.schema 準拠オブジェクト>, raw: string, finishReason?: string, usage?: TokenUsage }` | `@<binding>.object.<field>` (型安全、JSON Schema 適合確認済み) |
| `streaming` | `{ text: string, finishReason?: string, usage?: TokenUsage }` (完了後) | `@<binding>.text` (本フローでは partial を扱わない、SSE / WebSocket は実装層) |

`tools` を伴う `aiCall` / `aiAgent` で tool call が発生した場合は、上記に加え:

```ts
{
  toolCalls?: Array<{ id: string, name: string, arguments: any }>
}
```

`aiAgent` は agent loop 完了後の最終 assistant メッセージを上記形式で受け取り、途中の tool 呼び出しはランタイムが自動処理する (個別 step として現れない)。

`outcomes.failure.action = "abort"` で失敗時は HTTP 5xx 応答 (`responses[]` から responseId 一致を選択) を返し、outputBinding には何も入らない (`runIf` でガードされる後続 step は skip)。

### `messages[]` の AiMessageItem (#939 提案 A、2026-05-08)

messages[] の各要素は **AiMessage** (通常メッセージ) または **AiMessageSpread** (動的展開ディレクティブ) のいずれか。`AiMessageItem` の oneOf で表現する。

#### AiMessage (通常メッセージ)

`role` (system / user / assistant) + `content` (string または content blocks 配列)。Anthropic / OpenAI と整合。

```json
{ "role": "user", "content": "本文を要約してください: @inputs.body" }
```

```json
{ "role": "user", "content": [
  { "type": "text", "text": "この画像の alt を生成してください。" },
  { "type": "image", "source": { "kind": "fileRef", "ref": "@inputs.photo" } }
]}
```

#### AiMessageSpread (動的配列展開)

```json
{ "kind": "spread", "ref": "@turnContext", "description": "過去会話履歴を展開" }
```

ランタイムが `ref` の指す変数 (AiMessage 互換配列、典型例: 会話履歴 `DialogTurn[]`) を本位置に inline 展開する。multi-turn 会話で過去 turns を **role 別に構造的に LLM へ伝える** ことができる。

例: english-learning S-2 progress-turn flow

```json
"messages": [
  { "role": "system", "content": "あなたは英会話パートナーです..." },
  { "kind": "spread", "ref": "@turnContext" },
  { "role": "user", "content": "@userInput" }
]
```

ランタイムは `@turnContext` (DialogTurn[]) を `[{role:"user", content:"..."}, {role:"assistant", content:"..."}, ...]` の AiMessage 列として展開し、結果として LLM に送信される messages[] は `[system, user(履歴1), assistant(履歴1), user(履歴2), assistant(履歴2), ..., user(最新)]` となる。

### `AiMessage.content`

`string` (シンプルテキスト、式補間 `@<var>` 含む) または content blocks 配列 (text / image)。

`image.source` は 3 形式:
- `fileRef`: ScreenItem (type=file) / step output 等の式参照 (ローカルファイル / アップロードハンドル)
- `url`: HTTP(S) URL。**literal な http(s) URI** または **`@`-prefix expression (ランタイム変数参照)** のいずれか (#939 提案 B、2026-05-08 で expression 対応)。例: `{ "kind": "url", "url": "@photoRow.url" }`
- `base64`: base64-encoded データ (test fixture / 小規模アイコン等に限定)

### `AiToolRef`

```json
{ "kind": "functionRef", "ref": "lookupGlossary" }
```

または

```json
{ "kind": "inline", "name": "suggestTag", "description": "...", "parameters": { ... JSON Schema ... } }
```

`functionRef` は `context.catalogs.functions` の既存 entry を再利用 (DRY)。`inline` はアドホック使用。

### `AiResponseFormat`

| kind | 追加 field | 説明 |
|---|---|---|
| `text` | (なし) | デフォルト、自由テキスト。`kind` 以外の field は不可 (`additionalProperties: false`) |
| `json` | `description?` | free-form JSON、parse のみ (schema 制約なし) |
| `structuredObject` | `schema` (必須) + `name?` | JSON Schema 準拠の構造化出力 (Anthropic / OpenAI / Dify 共通)。どちらの AI でも動く書き方は下の「structuredObject の schema の書き方」 |
| `streaming` | `description?` | SSE / WebSocket、partial response |

各 variant は schema で `additionalProperties: false`。`text` は `kind` のみ、他 variant も列挙された field 以外は不可。

#### structuredObject の schema の書き方 (どちらの AI でも動く形)

部品の `checkResponseSchema()` が送る前に確かめ、合わないものは `invalid_request` にする ([ai-client.md](ai-client.md) 4.3 が正本)。

- いちばん外は `type: "object"`。**すべての項目を `required` に入れる。** 無いことがある項目は `null` を許す (`"type": ["string", "null"]`)
- `additionalProperties` は `false` か省く (省くと部品が `false` を足す)。キーが決まらないものは `{ key, value }` の配列にする
- `oneOf` / `not` / `if`・`then`・`else` / `allOf` / `nullable` / `patternProperties` / `dependentSchemas` / `dependentRequired` / `unevaluatedProperties`・くり返し自分を指す `$ref`・外の `$ref` は使わない (`anyOf` は使える)
- `minimum` / `maxLength` / `maxItems` / `pattern` などは書いてよい (AI の側が守るとは限らず、部品が最後に確かめる)。外れやすい条件は、聞き直しで料金が増えるので少なめにする
- schema の中に個人の情報を入れない

見本 (`examples/`) の structuredObject の schema は、すべてこの確かめで指摘 0 件 (`packages/ai-client/test/examples-schema.test.ts`)。

## 使用例

### 1. シンプル要約 (text)

```json
{
  "id": "step-summarize",
  "kind": "aiCall",
  "description": "本文を 3-5 文で要約する",
  "modelRef": "summarizeModel",
  "messages": [
    { "role": "system", "content": "あなたは日本語要約の専門家です。" },
    { "role": "user", "content": "@inputs.body" }
  ],
  "outputBinding": { "name": "summaryResponse" }
}
```

### 2. structured output (タグ提案)

```json
{
  "id": "step-suggest",
  "kind": "aiCall",
  "description": "本文からタグ候補を構造化出力する",
  "modelRef": "tagSuggestModel",
  "messages": [{ "role": "user", "content": "@inputs.body" }],
  "responseFormat": {
    "kind": "structuredObject",
    "name": "TagSuggestResult",
    "schema": {
      "type": "object",
      "properties": {
        "tags": {
          "type": "array",
          "items": {
            "type": "object",
            "properties": {
              "name": { "type": "string" },
              "confidence": { "type": "number", "minimum": 0, "maximum": 1 }
            },
            "required": ["name", "confidence"]
          }
        }
      },
      "required": ["tags"]
    }
  },
  "outputBinding": { "name": "tagsResponse" }
}
```

### 3. vision input (画像 alt 生成)

```json
{
  "id": "step-alt",
  "kind": "aiCall",
  "description": "写真の alt text を生成する",
  "modelRef": "altTextModel",
  "messages": [
    { "role": "user", "content": [
      { "type": "text", "text": "この画像の alt テキストを 40-100 字で生成してください。" },
      { "type": "image", "source": { "kind": "fileRef", "ref": "@inputs.photo" } }
    ] }
  ],
  "outputBinding": { "name": "altResponse" }
}
```

### 4. agent loop (顧客サポート)

```json
{
  "id": "step-agent",
  "kind": "aiAgent",
  "description": "顧客問い合わせを agent loop で解決する",
  "modelRef": "supportAgent",
  "messages": [
    { "role": "system", "content": "あなたはサポートエージェントです。" },
    { "role": "user", "content": "@inputs.query" }
  ],
  "tools": [
    { "kind": "functionRef", "ref": "searchKnowledgeBase" },
    { "kind": "functionRef", "ref": "createTicket" },
    { "kind": "functionRef", "ref": "escalateToHuman" }
  ],
  "maxIterations": 5,
  "outputBinding": { "name": "agentResult" }
}
```

## provider 切替の運用

`modelEndpoints` catalog で `provider` / `model` / `endpoint` / `auth` を **1 か所に集約** することで、provider 切替は catalog の編集だけで完結する。step 側は `modelRef` のキー参照のみで provider 非依存。

env 切替の典型:

```json
"modelEndpoints": {
  "summarizeModel": {
    "provider": "anthropic",
    "model": "claude-opus-5-6",
    "auth": { "kind": "bearer", "tokenRef": "@secret.anthropicApiKey" }
  }
}
```

別環境では同 endpoint key を別 provider で再定義 (例: ローカル開発で Ollama に切替):

```json
"modelEndpoints": {
  "summarizeModel": {
    "provider": "ollama",
    "model": "llama3.1:70b",
    "endpoint": "http://localhost:11434/v1",
    "auth": { "kind": "none" }
  }
}
```

## ドメイン固有 AI 機能 (TTS / STT / Embedding / ImageGen) との関係

本 spec は **LLM 呼び出し (text + vision + tool use)** の core 標準化に絞る。TTS (Text-to-Speech) / STT (Speech-to-Text) / Embedding / ImageGen は別 endpoint で別概念のため、当面は以下のいずれかで対応:

1. **namespace 拡張 stepKind**: `examples/english-learning` の `english-learning:TtsGenerate` / `:SttEvaluate` のように、業界別の namespace 拡張で表現
2. **将来 core 化**: 業務アプリ横断の汎用ニーズが見えた時点 (N=3+ で複数 sample が同じ概念を再発明している状況) で `aiTts` / `aiStt` / `aiEmbedding` / `aiImageGen` を core に追加する候補

英語学習 sample の domain 固有 fieldType (`cefrLevel` / `ipa` / `audioUrl` / `pronunciationScore` / `dialogTurn`) は業務ドメイン固有のため namespace 拡張に残す (core 化対象外)。

## 関連 schema 拡張 (#939、2026-05-08)

Phase 2-A の dogfood で発見された 3 つの schema 制約を解消した拡張 (本仕様書の「採用設計」セクション全体に統合済み):

- **提案 A (messages spread item)**: `aiCall.messages[]` / `aiAgent.messages[]` の各要素を `AiMessage | AiMessageSpread` に拡張。動的会話履歴展開を schema レベルで表現可能に (上記「messages[] の AiMessageItem」節参照)
- **提案 B (image url ExpressionString)**: `AiImageSource.url` variant の url field をリテラル http(s) URI または `@`-prefix expression の oneOf に拡張。ランタイム変数 URL を schema 上正しく表現可能に (上記「AiMessage.content」節参照)
- **提案 C (project level catalogs)**: `harmony/catalogs/external.json` で project 全体の modelEndpoints / secrets / envVars / events / functions / externalSystems を共有定義。flow level (`context.catalogs.*`) は override 機構として機能 (上記「catalog の階層」節参照)

## 既存表現からの移行 (Phase 2)

本 spec を含む PR (Phase 1) は schema 改変 + spec + test fixture のみ。既存 sample の書き換えと skill 拡張は Phase 2 で段階的に実施する。

### Phase 2-A — 既存 sample 移行 (完了 2026-05-08、#865)

- `examples/diary` の AI 4 flow (要約/タグ提案/画像 alt/校正) を `aiCall` + `catalogs.modelEndpoints.<key>` に移行 (claudeApi externalSystem 廃止)
- `examples/english-learning` の `english-learning:LlmDialog` step を **`aiCall`** (spec 準拠、tools 無しの単発呼び出しは `aiCall` を使う原則) に移行 — 元指示は "aiAgent (multi-turn)" だったが、当該 step は tool 無しの multi-turn 会話のため schema 上 `aiAgent` (tools minItems=1 必須) 不可。"multi-turn" は会話履歴を messages に並べることで表現する
- `examples/english-learning/harmony/extensions/english-learning.v3.json` から `LlmDialog` stepKind 定義を削除 (`TtsGenerate` / `SttEvaluate` は当面残す)
- `examples/english-learning-tailwind/` (Bootstrap 版と同一スコープの Tailwind 版) も同 PR で同期移行
- `examples/diary/harmony/conventions/catalog.json` の `extensionCategories.ai` (provider/model 重複定義) を削除し modelEndpoints catalog に一本化
- 暫定形だった「user content に `@turnContext` (DialogTurn[] JSON 文字列) を埋め込む」表現は #939 提案 A (AiMessageSpread) で正規形に解消済 (PR #940、2026-05-08)

### Phase 2-B — `/generate-tests` skill 拡張 (完了、本 PR)

- `ai-skills/generate-tests/SKILL.md` の AI flow 検出ロジックを `kind=externalSystem` + `systemRef=claudeApi` から **`kind ∈ {aiCall, aiAgent}`** に更新
- responseFormat 別 (`text` / `json` / `structuredObject` / `streaming`) の mock 戦略を P5-3 に整理
  - mock helper は provider 中立 (`mocks/ai-runtime.ts` の `mockAiText` / `mockAiStructured` / `mockAiJson` / `mockAiStreaming` / `mockAiFailure` / `mockAiFormatViolation` / `mockAiWithToolCalls`)
  - 戻り値は spec §「outputBinding の値構造」の正規化形式 (`{ text?, object?, raw?, finishReason?, usage?, toolCalls? }`)
- AI-3 観点を responseFormat-aware に再設計 (text / streaming は skip、json / structuredObject は schema 違反 → 502)
- AI-4 観点を outcomes.failure 駆動に再設計 (failure responseId → status 自動解決)
- AiMessageSpread (`{kind:"spread", ref}`) の検出と fixture 化を P5-4 に追加
- AiImageSource variant (`fileRef` / `url(literal)` / `url(@-expression)` / `base64`) 別の fixture 戦略を P5-5 に追加
- modelEndpoints catalog 解決を project + flow merge に対応 (`harmony/catalogs/external.json` ⊕ `<flow>.context.catalogs.modelEndpoints`)
- 旧 `mocks/claude-api.ts` (Anthropic 形式 HTTP mock) は廃止 → `mocks/ai-runtime.ts` (provider 中立) に置換
- mock target (`AI_RUNTIME_SERVICE_TYPE` / `_METHOD` / `_IMPORT_PATH`) は Phase 2-C で確定する PLACEHOLDER として記録
- smoke 確認: diary 4 flow (f7a8b9c0 / a9b0c1d2 / b0c1d2e3 / c1d2e3f4) + english-learning(+tailwind) 96118ae1 で skill 経由の生成パスを mental trace で検証済 (validate:samples 27/27 pass、regression なし)

### Phase 2-C — `/generate-code` skill テンプレート拡張 (完了 2027-01、共通の部品)

- NestJS のひな形 (`templates/backend/typescript-nestjs/AI_SERVICE.md`) の `AiRuntimeService.invoke()` は、名前・引数・戻り値を変えずに、共通の部品 `@harmony/ai-client` を呼ぶだけにした (provider ごとの中身の無いコメントを廃止。コメントを埋めなくても動く)。部品は GitHub Release の tgz を業務アプリの `vendor/` に置いて入れる ([ai-client.md](ai-client.md) 2 章)
- 失敗は、部品の種類から HTTP に直す: `missing_key` → 503 `AI_CREDENTIAL_MISSING` / `invalid_output` → 502 `AI_RESPONSE_FORMAT_VIOLATION` / `limit_reached` → 429 `AI_LIMIT_REACHED` / そのほか → 502 `AI_API_ERROR` (body の `aiErrorCode` に部品の種類)。tools・`aiAgent` は 501 `AI_FEATURE_NOT_SUPPORTED`
- Java Spring Boot のひな形は「動く実装ではなく形の例」とし、`temperature` を消した
- 見本 (diary・english-learning・english-learning-tailwind) のモデルを `claude-opus-5-6`・`maxTokens` 16000 にし、`temperature` を消した (短い仕事は `effort: "low"`)

## 関連

- 起票元 ISSUE: #935 (本 spec)
- supersede: #865 (examples/diary AI provider 抽象化、本 spec が正規解決策)
- 連動: #867 (Codex App Server BYOS、Harmony 本体側 AI 統合 — 別レイヤー)
- supersede memory: `project_phase2_modelEndpoint_rfc_2026_05_07.md` (RFC 起票方針 → 即実施に変更)
- 上位 memory: `project_ai_step_kind_core_2026_05_08.md`
