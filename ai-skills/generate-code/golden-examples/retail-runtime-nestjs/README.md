# ゴールデン: 常駐の部品 (ジョブ・状態遷移) — TypeScript NestJS (#1629)

`examples/retail` の汎用定義から、`/generate-code` が写すコードの見本。retail の techStack は Spring Boot だが、常駐の部品の写し方は NestJS (`templates/backend/typescript-nestjs/JOB.md` / `STATE_MACHINE.md`) をここで示す。Spring Boot は `templates/backend/java-spring-boot/JOB.md` / `STATE_MACHINE.md`。

| 設計 | 生成物 |
|---|---|
| `generic-definitions/job-definition/DashboardKpiNightly.json` (cron `0 6 * * *` Asia/Tokyo・3 回まで exponential 60 秒・処理フロー `dashboard-kpi-summary`) | `src/jobs/dashboard-kpi-nightly.job.ts` / `run-with-retry.ts` / `jobs.module.ts` |
| 流れを受けるジョブ (`schedule.kind = stream`。#1632) の土台。retail には流れを受けるジョブが無いので、土台と、その試験だけを置く | `src/jobs/sse-stream.ts` / `sse-stream.test.ts` |
| `generic-definitions/state-machine/OrderStatus.json` (状態 5・遷移 6・`stateColumn` = orders.status) | `src/state-machines/order-status.machine.ts` (表と判定) / `order-status.store.ts` (状態のカラムの唯一の更新) / `order-status.transitions.ts` (遷移の入口。`shipment-dispatch` を呼ぶ) / `order-status-store.module.ts` / `order-status.module.ts` |

テスト (`*.spec.ts`、jest): スケジュールが設計の cron・タイムゾーンで登録される / 再実行の回数と間隔 / 重ならない / 表の遷移はすべて通り、表に無い遷移・終わりの状態からの遷移は 409 / 状態のカラムは条件つきで更新し、行けない遷移では更新しない / 処理フローのある遷移はその処理フローを呼ぶ。

## 確かめ方

このフォルダだけでは動かない (処理フローの Service・Prisma の client は、生成物の別の部分)。確かめるときは、空のフォルダに `src/` を写し、次を足して `npx tsc --noEmit` と `npx jest` を流す (2026-12-10 に 27 件すべて通ることを確かめた。Module の組み立て — `JobsModule` と `OrderStatusModule` を一緒に compile して循環が無いこと — も含む):

- 依存: `@nestjs/common@11` `@nestjs/core@11` `@nestjs/schedule@6` `@nestjs/testing@11` `@nestjs/platform-express@11` `reflect-metadata` `rxjs` `@prisma/client@6`、開発: `prisma@6` `typescript@5` `jest@29` `ts-jest@29` `@types/jest@29` `@types/node`
- `prisma/schema.prisma` に `model Order { id BigInt @id; status String; updated_at DateTime; @@map("orders") }` → `npx prisma generate`
- 偽物: `dashboard-kpi-summary.service.ts` / `.module.ts` (`execute()`)、`shipment-dispatch.service.ts` (`OrderStatusStore` を受けて `transition(..., 'shipped')`) / `.module.ts` (`OrderStatusStoreModule` を import)、`dto/shipment-dispatch-request.dto.ts`、`src/prisma/prisma.service.ts`

## 流れを受ける土台の確かめ方 (#1632)

`src/jobs/sse-stream.test.ts` は依存が要らない (Node の `node:test` と `node:http`)。リポジトリの根で `npx tsx --test ai-skills/generate-code/golden-examples/retail-runtime-nestjs/src/jobs/sse-stream.test.ts` (2026-12-10 に 6 件すべて通ることを確かめた)。偽の SSE の相手に向けて、名前ごとの振り分けと既定の受け手・届いた順に 1 つずつ・相手が閉じたらつなぎ直して `Last-Event-ID` を送る・2xx 以外でもつなぎ直す・受け手の失敗で止まらない・`stop()` で切れる、を確かめる。土台をわざと 5 通り壊すと (`Last-Event-ID` を送らない・受け手を待たない・閉じたらつなぎ直さない・名前で振り分けない・受け手の失敗で止まる)、5 通りとも不合格になった。

JOB.md の「起動のとき」「流れを受ける」のジョブのクラスは、NestJS 11 で起動して、起動のときに処理フローを 1 度呼ぶこと・流れの出来事が名前ごとの処理フローに渡ること・`app.close()` で流れが切れることを確かめた (作業用のフォルダで。このフォルダには置いていない)。
