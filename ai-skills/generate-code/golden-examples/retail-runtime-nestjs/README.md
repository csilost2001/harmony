# ゴールデン: 常駐の部品 (ジョブ・状態遷移) — TypeScript NestJS (#1629)

`examples/retail` の汎用定義から、`/generate-code` が写すコードの見本。retail の techStack は Spring Boot だが、常駐の部品の写し方は NestJS (`templates/backend/typescript-nestjs/JOB.md` / `STATE_MACHINE.md`) をここで示す。Spring Boot は `templates/backend/java-spring-boot/JOB.md` / `STATE_MACHINE.md`。

| 設計 | 生成物 |
|---|---|
| `generic-definitions/job-definition/DashboardKpiNightly.json` (cron `0 6 * * *` Asia/Tokyo・3 回まで exponential 60 秒・処理フロー `dashboard-kpi-summary`) | `src/jobs/dashboard-kpi-nightly.job.ts` / `job-lock.ts` / `run-with-retry.ts` / `jobs.module.ts` |
| ジョブどうしの鍵と、ジョブから呼ぶときの文脈 (#1645)。retail には同じ処理フローを呼ぶジョブも `@identity.*` も無いので、土台と、その試験を置く | `src/jobs/job-lock.test.ts` / `src/common/caller-context.ts` / `caller-context.test.ts` |
| 流れを受けるジョブ (`schedule.kind = stream`。#1632) の土台。retail には流れを受けるジョブが無いので、土台と、その試験だけを置く | `src/jobs/sse-stream.ts` / `sse-stream.test.ts` |
| `generic-definitions/state-machine/OrderStatus.json` (状態 5・遷移 6・`stateColumn` = orders.status) | `src/state-machines/order-status.machine.ts` (表と判定) / `order-status.store.ts` (状態のカラムの唯一の更新) / `order-status.transitions.ts` (遷移の入口。`shipment-dispatch` を呼ぶ) / `order-status-store.module.ts` / `order-status.module.ts` |

遷移の条件の式 (#1646 / #1677): retail の `OrderStatus` の確認 (`pending → confirmed`、金額が 0 より大きい) と出荷の 2 遷移 (届け先がある) に `guardExpression` がある。`order-status.machine.ts` の `ORDER_STATUS_GUARDS` は `npm run export:state-machine -- examples/retail --name OrderStatus` の `ts`・`rowColumns`・`whereColumns` をそのまま写したもの。`orderStatusGuardRow` が行を物理名の鍵と number にそろえる (土台は `src/common/guard-values.ts`: `guardInteger` / `guardNumber` / `guardBoolean`)。`order-status.store.ts` は状態と一緒に `total_amount`・`shipping_address` を読み、更新の前に判定する (偽なら 409 `TRANSITION_GUARD_FAILED`)。条件つき更新の WHERE には、その遷移の式が読む列だけを足す (`guardWhere`)。`assertCanTransition` は状態を変えずに判定だけする (外への副作用の前の先の判定。配送指示の見本が使う)。設計・書き出し・見本がそろっていることは `npm run check` の `backend/src/generateCodeStateMachine.test.ts` が見張る (確かめ方の偽の Prisma の model には `total_amount Decimal`・`shipping_address String?` を足す)。

テスト (`*.spec.ts`、jest): スケジュールが設計の cron・タイムゾーンで登録される / 再実行の回数と間隔 / 重ならない・同じ処理フローの別の呼び出しを待つ / 表の遷移はすべて通り、表に無い遷移・終わりの状態からの遷移は 409 / 状態のカラムは条件つきで更新し、行けない遷移では更新しない / 処理フローのある遷移はその処理フローを呼ぶ。

## 確かめ方

このフォルダだけでは動かない (処理フローの Service・Prisma の client は、生成物の別の部分)。確かめるときは、空のフォルダに `src/` を写し、次を足して `npx tsc --noEmit` と `npx jest` を流す (`*.test.ts` は `node:test` 用なので jest と tsc から外し、下のとおり `tsx` で流す。2026-12-10 に jest 30 件がすべて通ることを確かめた。Module の組み立て — `JobsModule` と `OrderStatusModule` を一緒に compile して循環が無いこと — も含む):

- 依存: `@nestjs/common@11` `@nestjs/core@11` `@nestjs/schedule@6` `@nestjs/testing@11` `@nestjs/platform-express@11` `reflect-metadata` `rxjs` `@prisma/client@6`、開発: `prisma@6` `typescript@5` `jest@29` `ts-jest@29` `@types/jest@29` `@types/node`
- `prisma/schema.prisma` に `model Order { id BigInt @id; status String; shipping_address String?; updated_at DateTime; @@map("orders") }` → `npx prisma generate`
- 偽物: `dashboard-kpi-summary.service.ts` / `.module.ts` (`execute()`)、`shipment-dispatch.service.ts` (`OrderStatusStore` を受けて `transition(..., 'shipped')`) / `.module.ts` (`OrderStatusStoreModule` を import)、`dto/shipment-dispatch-request.dto.ts`、`src/prisma/prisma.service.ts`

## 鍵と文脈の確かめ方 (#1645)

依存が要らない。リポジトリの根で `npx tsx --test ai-skills/generate-code/golden-examples/retail-runtime-nestjs/src/jobs/job-lock.test.ts ai-skills/generate-code/golden-examples/retail-runtime-nestjs/src/common/caller-context.test.ts`。`npm run check` でも、`backend/src/generateCodeJobs.test.ts` が同じ振る舞いを確かめる。

## 流れを受ける土台の確かめ方 (#1632)

`src/jobs/sse-stream.test.ts` は依存が要らない (Node の `node:test` と `node:http`)。リポジトリの根で `npx tsx --test ai-skills/generate-code/golden-examples/retail-runtime-nestjs/src/jobs/sse-stream.test.ts` (2026-12-10 に 12 件すべて通ることを確かめた。4 回続けて流しても同じ)。偽の SSE の相手に向けて、次を確かめる。

- 名前ごとの振り分けと既定の受け手・届いた順に 1 つずつ
- 細切れに届く出来事・CRLF / CR / 混ざった改行・先頭の BOM
- 相手が閉じたら、つなぎ直しの時間だけ待ってつなぎ直し、`Last-Event-ID` を送る
- data の無いかたまりの `id:` / `retry:` を反映する・空の `id:` で送らなくなる
- 相手の `retry:` に以後ずっと従い、0 などは下限 100 ms に上げる
- つながらない失敗が続くと 2 倍ずつ延ばして上限で止める
- `text/event-stream` でない応答は失敗・204 でやめる
- 受け手の失敗で止まらない
- `stop()` のあとは読み込み済みの出来事も渡さない
- 無通信の見張り (受け手が動いている間は数えない)

土台をわざと 9 通り壊すと (retry の下限なし・stop 後も渡す・id だけのかたまりを無視・2 倍に延ばさない・種類を見ない・204 でもつなぎ直す・CR を改行と見ない・Last-Event-ID を送らない・名前で振り分けない)、9 通りとも不合格になった。

JOB.md の「起動のとき」「流れを受ける」のジョブのクラスは、NestJS 11 で起動して、起動のときに処理フローを 1 度呼ぶこと・流れの出来事が名前ごとの処理フローに渡ること・`app.close()` で流れが切れることを確かめた (作業用のフォルダで。このフォルダには置いていない)。
