# 変更の記録 (@harmony/ai-client)

版は semver。`0.x` の間は、約束 (docs/spec/ai-client.md の 3 章) が壊れる変更は真ん中の数、足すだけ・直すだけは最後の数を上げる。各版に「使う側で直すこと」を必ず書く (無ければ「無し」)。出した版の tgz は差し替えない。

## 0.1.0 (2027-01-03)

- 最初の版。`createAiClient()` で Claude (Messages API) と OpenAI 互換 (Chat Completions) を同じ `call()` で呼ぶ
- 失敗は `AiError` の 14 種類の `code`。再送・聞き直し・全体の時間切れ・`usageStore` の check / record・費用の見積もり (`BUILTIN_PRICES` は Claude の 3 モデル、2027-01-03 に確かめた単価)
- 試験用の `createFakeAi()`、schema の決まりの確かめ `checkResponseSchema()`
- 本物の Claude では未確認

**使う側で直すこと:** 無し (最初の版)
