# Java Spring Boot — ジョブ (job-definition) テンプレート

汎用定義 `job-definition` 1 件を、`@Component` のクラス 1 つに写す (#1629)。振る舞い (重ならない・再実行・入口を 2 つに分ける) は NestJS (`../typescript-nestjs/JOB.md`) と同じ。ゴールデンは NestJS (`golden-examples/retail-runtime-nestjs/`)。

## フィールドマッピング

| job-definition | 生成物 |
|---|---|
| `name` | クラス `<Name>Job` (`job/<Name>Job.java`) |
| `schedule.kind = cron` | `@Scheduled(cron = "<6 欄の式>", zone = "<timezone>")`。**Spring の cron は秒を含む 6 欄**なので、設計の 5 欄の式の前に `0 ` を付ける (`0 6 * * *` → `0 0 6 * * *`)。`timezone` が無ければ `zone` を書かない |
| `schedule.kind = interval` | `@Scheduled(fixedDelayString = "<ISO 8601 の期間>")` (Spring 6 は `PT15M` をそのまま読む)。`fixedRate` ではなく `fixedDelay` (前の回の終わりから数える。重ならない) |
| `schedule.kind = event` | `@EventListener` で、同じ名前 (topic) の `eventPublish` が出すイベントのクラス (`<Topic>Event`) を受ける。`@Async` は付けない |
| `schedule.kind = manual` | 契機のアノテーションを付けない。`run()` だけ |
| `schedule.kind = startup` (#1633) | `@EventListener(ApplicationReadyEvent.class)` で `run()` を 1 度。使い切った失敗はログに残し、起動は止めない (方針だけ。見本と試験は TypeScript NestJS のみ) |
| `schedule.kind = stream` (#1632) | `WebClient` の `bodyToFlux(ServerSentEvent.class)` で流れを受け、`event()` の名前で処理フローに振り分ける。切れたら `retryWhen(Retry.backoff(...))` でつなぎ直す (方針だけ。見本と試験は TypeScript NestJS のみ) |
| `exclusionGroup` (#1645) | ジョブの鍵の並びに `group:<exclusionGroup>` を足す (NestJS の JOB.md と同じ) |
| `retry` | `private static final RetryPolicy RETRY = new RetryPolicy(maxAttempts, Backoff.EXPONENTIAL, intervalSeconds)` と、生成物に 1 つの `job/RetryPolicy.java` / `job/Retry.java` (`Retry.run(Callable, RetryPolicy, Sleeper)`)。spring-retry には頼らない (依存を増やさない) |
| `processFlowId` | その処理フローの Service (SERVICE.md) を constructor で受け、アクションのメソッドを呼ぶ (選び方は NestJS と同じ) |

## 決まった振る舞い

- **同じ処理フローを呼ぶジョブどうし** (#1645): 生成物に 1 つの `job/JobLock.java` (`ConcurrentHashMap<String, Semaphore>` に `new Semaphore(1, true)` を持つ。`ReentrantLock` は同じスレッドが二度取れて TypeScript の振る舞いと違うので使わない。複数の鍵は名前の順に取り、逆順に放す) を通して呼ぶ。鍵の作り方 (`flow:<processFlowId>`・`exclusionGroup` があれば `group:<exclusionGroup>`)・飛ばさず待つ・試行の間だけ持つ・呼ぶ文脈 (`common/CallerContext.java` の record と `systemContext`)・複数台の方針は NestJS の JOB.md と同じ (方針だけ。見本と試験は TypeScript NestJS のみ)。流れのジョブ (`WebClient`) の受け手で鍵を待つと reactor のスレッドが止まるので、`publishOn(Schedulers.boundedElastic())` のあとの `concatMap` で 1 つずつ呼ぶ。`@Scheduled` のスレッドが 1 本のままだと、待つ回がほかのジョブを止めるので、鍵を分け合うジョブがあれば `spring.task.scheduling.pool.size` をジョブの数にする
- **重ならない**: `private final AtomicBoolean running = new AtomicBoolean(false)`。`if (!running.compareAndSet(false, true)) { log.warn(...); return RunResult.SKIPPED; }`。Spring の cron / fixedDelay は同じメソッドを並べて動かさないが、手での `run()` と重なるのを防ぐ。複数台で動かすときの注意は NestJS と同じ (生成の報告で知らせる)
- **再実行**: 待ち時間は `none` = 0 / `fixed` = `intervalSeconds` 秒 / `exponential` = `intervalSeconds` × 2^(n-1) 秒。待ちは `Sleeper` (既定は `Thread.sleep`。テストで差し替える)
- **入口**: `@Scheduled` のメソッド `onSchedule()` は `run()` を呼び、使い切った失敗を `log.error` に残して投げない。`run()` は失敗を投げる

## 依存と設定

- `@EnableScheduling` を、cron / interval のジョブがあるときだけ `job/SchedulingConfig.java` (`@Configuration`) に付ける (Application クラスに付けない。テストで外しやすくするため)
- `application.yml` は、鍵を分け合うジョブが無ければ変えない (既定の 1 本のスレッドで足りる。ジョブが長く、ほかのジョブを待たせるときは `spring.task.scheduling.pool.size` を増やすよう、生成の報告で知らせる)

## テスト

- `@SpringBootTest` を使わず、`new <Name>Job(mockService, new JobLock(), noSleep)` で: 1 回呼ぶ / 間隔どおりに試し直す / 使い切ったら投げる / `onSchedule()` は投げない / 動いているあいだの `run()` は `SKIPPED`
- cron の式: `CronExpression.parse("<6 欄>")` の `next(<日本時間の日時>)` が設計どおりの時刻 (例: 6:00) になること
