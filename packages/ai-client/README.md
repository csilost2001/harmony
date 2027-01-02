# @harmony/ai-client

設計の `aiCall` / `modelEndpoints` を、生成したアプリ (使う側のアプリ) で本当に動かすための、AI を呼ぶ共通の部品です。枠組み (NestJS など) に依存しない TypeScript の関数で、入口は `createAiClient()` の 1 つです。

- 呼べる AI: **Claude** (Messages API・公式の SDK) と **OpenAI 互換** (Chat Completions・`fetch`)。`provider: "ollama"` は OpenAI 互換の別名です
- 部品が持つもの: 呼ぶ・差し替え・決めた形の確かめ・失敗の分類・再送・使用量と費用の計算・試験用の偽の AI
- アプリが持つもの: 鍵・使用量を残す場所・上限の額・AI に何を渡すか・画面

設計の全文 (約束の関数と型・失敗の種類・送り方) は [docs/spec/ai-client.md](../../docs/spec/ai-client.md) にあります。

> **本物の Claude では未確認です。** 鍵が無いため、手元の HTTP サーバーで送る中身と失敗の扱いだけを確かめました。鍵があれば `ANTHROPIC_API_KEY=… npm run live -- --claude` で確かめられます。

## 使い方

```ts
import { createAiClient, resolveModelEndpoint, isAiError } from "@harmony/ai-client";

const ai = createAiClient({
  // "@secret.anthropicApiKey" なら key は "anthropicApiKey"。呼ぶたびに聞くので、貼り直した鍵はすぐ効く
  getSecret: (key) => settings.readSecret(key),
  usageStore, // 省くと、記録も上限も無し (下の「上限の例」)
});

try {
  const r = await ai.call<{ tags: { name: string }[] }>({
    modelEndpoint: resolveModelEndpoint("tagSuggestModel", projectCatalog, flowCatalog),
    messages: [
      { role: "system", content: "日記の本文に合うタグを提案する" },
      { role: "user", content: body },
    ],
    responseFormat: { kind: "structuredObject", name: "TagSuggestResult", schema },
    timeoutMs: 20_000,
    signal,
    purpose: "tag-suggest",
  });
  return r.object.tags;
} catch (e) {
  if (isAiError(e)) return { unavailable: e.code, message: e.message }; // message は画面にそのまま出せる
  throw e;
}
```

`modelEndpoint` は設計の `modelEndpoints` の 1 件をそのまま渡せます。Claude と OpenAI 互換は、`modelEndpoint` を替えるだけで切り替わります。

```json
{
  "tagSuggestModel": {
    "provider": "anthropic",
    "model": "claude-opus-5-6",
    "auth": { "kind": "bearer", "tokenRef": "@secret.anthropicApiKey" },
    "defaults": { "maxTokens": 16000, "effort": "low" }
  },
  "localModel": {
    "provider": "ollama",
    "model": "llama3.1",
    "endpoint": "http://host.docker.internal:11434",
    "auth": { "kind": "none" }
  }
}
```

- `maxTokens` は考える分も含みます。省くと 16000 (上限であって、使った分だけ料金がかかります)
- 短い仕事は `effort: "low"` にすると、費用と待ち時間が減ります。OpenAI 互換には `reasoning_effort` として送ります。`max` は受けないので `xhigh` で送ります。考えないモデル (gpt-4.1・Ollama の llama3.1 など) が `reasoning_effort` を断ったときは、外して 1 回だけ送り直します (どちらも `warnings` に残ります)
- `temperature` / `topP` / `topK` は **Claude には送りません** (いまのモデルは 400 で断ります)。送らなかったことは結果の `warnings` に残ります。OpenAI 互換には `temperature` と `topP` を送ります
- 答えの schema は、どちらの AI でも動く書き方にします (すべての項目を `required` に入れ、無いことがある項目は `null` を許す・`oneOf` などを使わない)。`checkResponseSchema(schema)` が指摘 0 件なら合っています。アプリの試験で確かめてください

## 鍵の渡し方

- 鍵は `getSecret` で渡します。部品は鍵を持たず、記録・失敗・差し替えの口 (`AiProviderRequest`) にも入れません。AI の側の原文に鍵が入っていても、`***` に置き換えます
- 部品は、環境変数 (`ANTHROPIC_API_KEY` など) や手元のログインを読みません。アプリの設定から渡してください。ただし Claude の公式 SDK は、環境変数 `ANTHROPIC_CUSTOM_HEADERS` があると、その中身を送るヘッダーに足します。本番の環境には置かないでください
- `status(modelEndpoint)` は通信せずに、鍵があるか・設定が正しいかを返します (AI の欄を出すかどうかに使う)。`verify(modelEndpoint)` は鍵を貼った直後の確かめで、モデルの一覧を読むだけです (料金はかかりません。残高があるかは分かりません)

## 上限の例

部品は上限の額を持ちません (保存する場所を持たないため)。アプリが `usageStore` を書きます。

```ts
const usageStore: AiUsageStore = {
  async check(call) {
    const spent = await db.sumUsdThisMonth(); // 記録した cost.usd の合計 (usage が null の行は estimatedMaxCost)
    const max = call.estimatedMaxCost.usd ?? 0.05; // 額が分からないモデルは、回数かトークンでも止める
    if (spent + max > 10) return { allowed: false, message: "今月の AI の上限 (10 ドル) に達しました。", resetsAt: nextMonth() };
    return { allowed: true };
  },
  async record(entry) {
    // 渡した文や答えは入っていない。成功でも失敗でも、送ったら 1 回だけ来る
    await db.insertUsage(entry);
  },
};
```

- 同時に呼ぶアプリで厳しく守るなら、`check` で `estimatedMaxCost` を `callId` で仮に足し、`record` で本当の額に置き換えます
- `cost.status` が `stale` (単価を確かめた日から 90 日過ぎ) のときは、画面に額を出さず、トークンの数と「単価を確かめ直していません」を出します。`unknown` (表に無いモデル) は額で止められません
- 単価はアプリの `prices` が部品の表に勝ちます。手元の AI は 0 円で渡せます。本当の請求は、提供元の管理画面で見てください

## 試験 (偽の AI)

```ts
import { createAiClient, createFakeAi } from "@harmony/ai-client";

const fake = createFakeAi([{ object: { tags: [{ name: "旅行" }] } }, { error: "overloaded" }]);
const ai = createAiClient({ getSecret: () => null, providers: { "*": fake } });
// 1 回目は答え、2 回目からは overloaded。fake.calls で送った中身を見られる
```

鍵も通信も要りません。失敗は 14 種類の `code` (`AiErrorCode`) のどれでも作れます。`delayMs` で時間切れも作れます。

## 注意

- **渡した文の中の、AI への命令は防げません。** 答えは提案として扱い、人が決めてから使ってください
- 部品は形だけを確かめます。選べる値は `enum` で渡し、ID が本当にあるかはアプリが確かめてください
- コンテナの中の `localhost` は手元の AI を指しません。`endpoint` に `http://host.docker.internal:11434` のように書きます
- ストリーミング (途中を流す)・tools・`aiAgent`・`fallback` での自動の切り替えは入っていません。`fallback` は部品が読みません。別の AI で呼び直すときは、アプリが `AiError` を見て、別の `modelEndpoint` で呼びます

## 確かめた相手

| 相手 | 日 | 結果 |
|---|---|---|
| 手元の HTTP サーバー (Claude の形・OpenAI 互換の形) | 2027-01-03 | 失敗の表の全部の行・送る中身・再送・記録 (`npm test`) |
| OpenAI 互換: llama.cpp `llama-server` (b13918) + Qwen2.5-0.5B-Instruct | 2027-01-03 | 文と、schema どおりの答え (`npm run live -- --openai-compatible …`) |
| Claude (本物) | — | **未確認** (鍵が無い) |

## 開発

```bash
cd packages/ai-client
npm ci
npm run typecheck && npm test
npm run build        # dist/ (CommonJS と型の宣言)
```

このフォルダはリポジトリ直下の `workspaces` に入れず、自分の lock を持ちます (Harmony 本体の配布 image に SDK を入れないため)。`npm run check` が中で `npm ci`・型検査・試験を流します。
