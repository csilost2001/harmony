# 見本: 外部システムの呼び出しと、イベントの発行・購読 (TypeScript NestJS)

retail の処理フロー `shipment-dispatch` から作った生成の見本 (#1630)。写し方は [`templates/backend/typescript-nestjs/EXTERNAL_SYSTEM.md`](../../templates/backend/typescript-nestjs/EXTERNAL_SYSTEM.md)。

| 設計 | 生成したもの |
|---|---|
| 外部システムの目録 `carrierApi` + act-001 step-05 (`externalSystem`: httpCall・idempotencyKey・timeoutMs・circuitBreaker・successCriteria) | `src/external/carrier-api.client.ts` (土台は `src/external/external-call.ts`) |
| act-001 (step-05 の結果の分かれ → step-06 の分岐 → step-08 の `eventPublish`) | `src/shipment-dispatch/shipment-dispatch.service.ts` |
| act-002 (最初の工程が `eventSubscribe` = 出来事の受け手) | `src/shipment-dispatch/shipment-notified.listener.ts` |
| クライアントの登録 (目録 1 件 = 1 つ) | `src/shipment-dispatch/shipment-dispatch.module.ts` |

DB の工程 (step-02・step-07) は SERVICE.md の写し方 (Prisma) で書く所だが、この見本の焦点ではないので `ShipmentOrderStore` にまとめて短くした。

## 試験

| 試験 | 確かめること | 流し方 |
|---|---|---|
| `test/carrier-api.client.test.ts` (10 件) | 偽のキャリア API (試験の中の HTTP サーバ) に向けて: 成功 (201)・成功の判定に合わない 2xx・4xx (再試行しない)・5xx のあと成功 (再試行)・5xx が続く・冪等キーが無い POST は再試行しない・時間切れ・つながらない・回路の遮断 (開く・呼ばない・半開きで試して閉じる)・4xx は遮断に数えない | リポジトリの根で `npx tsx --test ai-skills/generate-code/golden-examples/retail-external-nestjs/test/carrier-api.client.test.ts` |
| `test/shipment-dispatch.nest.test.ts` (1 件) | NestJS で起動し、配送指示 → 出来事の発行 → 受け手 (act-002) までつながる。キャリアの失敗で 502 になり、注文の状態を変えない | NestJS の依存 (`@nestjs/common@11` `@nestjs/core@11` `@nestjs/event-emitter@3` `reflect-metadata` `rxjs`) がある所で、`tsc` で JavaScript にしてから `node --test` (tsx は decorator の型の情報を出さないので、NestJS の DI が動かない) |

2026-12-10 に、どちらも通ることを確かめた。クライアントの試験は、土台をわざと 4 通り壊す (冪等キーが無くても再試行する・4xx も遮断に数える・時間切れを失敗にする・undefined の項目も送る) と、4 通りとも不合格になった。
