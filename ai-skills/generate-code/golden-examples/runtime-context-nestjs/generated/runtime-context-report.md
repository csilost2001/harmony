# 式の名前空間の読み替え (npm run export:runtime-context)

| 名前空間 | 式に出る | 生成したもの |
|---|---|---|
| `@identity.*` | はい | `src/common/caller-context.ts` (CallerContext・callerFrom・systemContext・claimValue) |
| `@request.*` | はい (tokenSha256) | `src/common/caller-context.ts` (RequestHead・requestHeadFrom・NO_REQUEST) |
| `@setting.*` | はい (3 個の名前) | `src/common/settings.service.ts` (目録 5 キー) |
| `@fn.*` | はい (5 個の関数) | `src/common/fn.ts` (標準 9・手書き 2)・`src/common/fn.handwritten.ts` の雛形 (無いときだけ) |

`@template.*` は Harmony の名前空間ではありません (雛形は、SQL の工程で読むか `@fn` の関数にする)。

## 設定 (`@setting.<名前>`)

| キー | 式 | 既定値 | 式で使う処理フロー |
|---|---|---|---|
| `retry.max` | `@setting.retryMax` | `2` | カードを作る |
| `agent.propose.perCard` | `@setting.agentProposePerCard` | `3` | カードを作る |
| `review.mode` | `@setting.reviewMode` | `"human"` | カードを作る |
| `usage.temporaryOpenUntil` | `@setting.usageTemporaryOpenUntil` | `null` | - |
| `notice.text` | `@setting.noticeText` | `"そのままの文"` | - |

## 関数 (`@fn.<名前>`)

| 関数 | 実装 | 目録の signature |
|---|---|---|
| `fill` | 標準 (生成) | `fill(template: string, values: object): string` |
| `hashPassword` | 手書き (`fn.handwritten.ts`) | `hashPassword(text: string): Promise<string>` |
| `isJson` | 標準 (生成) | `isJson(value: string): boolean` |
| `jsonEnum` | 標準 (生成) | `jsonEnum(value: string, values: string): boolean` |
| `jsonInt` | 標準 (生成) | `jsonInt(text: string, min: integer, max: integer): boolean` |
| `jsonNull` | 標準 (生成) | `jsonNull(value: string): boolean` |
| `jsonText` | 標準 (生成) | `jsonText(value: any): string` |
| `randomDigits` | 標準 (生成) | `randomDigits(n: integer): string` |
| `roleAtLeast` | 手書き (`fn.handwritten.ts`) | `roleAtLeast(identity: object, min: string): boolean` |
| `slug` | 標準 (生成) | `slug(text: string, max: integer, fallback: string): string` |
| `uuid` | 標準 (生成) | `uuid(): string` |

## 知らせ

- なし
