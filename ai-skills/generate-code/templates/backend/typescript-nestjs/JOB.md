# TypeScript NestJS — ジョブ (job-definition) テンプレート

汎用定義 `job-definition` (`generic-definitions/job-definition/<Name>.json`) 1 件を、常駐のスケジューラで動く `@Injectable` クラス 1 つに写す (#1629)。ゴールデン: `golden-examples/retail-runtime-nestjs/src/jobs/`。

## フィールドマッピング

| job-definition | 生成物 |
|---|---|
| `name` | クラス名 `<Name>Job`、ファイル `src/jobs/<kebab-name>.job.ts`、スケジューラ上の名前 (`@Cron(..., { name })` / `@Interval(name, ms)`) |
| `purpose` / `responsibilities` | クラスの先頭のコメント |
| `schedule.kind = cron` | `@Cron('<expression>', { name: '<Name>', timeZone: '<timezone>' })`。式は 5 つの欄のまま (`@nestjs/schedule` は 5 欄も 6 欄も読む)。`timezone` が無ければ `timeZone` を書かない (サーバの時刻になる。設計に書くよう、生成の報告で知らせる) |
| `schedule.kind = interval` | `@Interval('<Name>', <ミリ秒>)`。`expression` (ISO 8601 の期間。例: `PT15M`) を生成のときにミリ秒へ直して数で書く (`PT15M` → `900_000`)。年・月 (`P1M` など、長さが決まらないもの) は interval にできないので、生成を止めて cron にするよう知らせる。`timezone` は使わない |
| `schedule.kind = event` | `@OnEvent('<expression>')` (`@nestjs/event-emitter`)。受け取った中身 (payload) は使わずに 1 回動かす (中身が要るなら、処理フローの入力として設計に書く)。依存と Module は下の「依存と Module」 |
| `schedule.kind = manual` | 契機のデコレータを付けない。`run()` だけを持つ (別の処理や運用の手から呼ぶ) |
| `retry` | `const <NAME>_RETRY: RetryPolicy = { maxAttempts, backoff, intervalSeconds }` (`backoff` 省略は `'fixed'`、`intervalSeconds` 省略は `0`)。`retry` が無ければ `NO_RETRY` (1 回だけ) |
| `processFlowId` | その処理フローの Service (SERVICE.md のクラス名) を constructor で受け、そのアクションのメソッドを呼ぶ。アクションが 1 つなら `execute()`。複数なら、`httpRoute` を持たないアクション → 先頭のアクションの順に選び、選んだことをコメントに書く。入力 (`inputs[]`) が要る処理フローは、必須の入力が無い形で呼べないので、生成を止めて知らせる (ジョブは入力を持たない) |

## 決まった振る舞い (すべてのジョブで同じ)

- **重ならない**: `private running = false`。動いているあいだに次の契機が来たら、その回を飛ばし (`'skipped'`)、警告のログを 1 行出す。これは**同じプロセスの中**の重なりだけを防ぐ。アプリを複数台で動かすと、台の数だけ動くので、そのときは DB の行ロックなど (処理フローの中の工程) で防ぐ — 生成の報告で知らせる
- **再実行**: `runWithRetry(task, policy, onRetry, wait)` (`src/jobs/run-with-retry.ts`。生成物に 1 つ)。`maxAttempts` は最初の 1 回を含む。待ち時間は `none` = 0 / `fixed` = `intervalSeconds` 秒 / `exponential` = `intervalSeconds` × 2^(n-1) 秒
- **入口を 2 つに分ける**: 契機のデコレータを付けたメソッド (`onSchedule()` / `onEvent()`) は `run()` を呼び、使い切った失敗は**投げずに** `logger.error` に残す (スケジューラに例外を返さない)。`run(wait?)` は 1 回分の本体で、失敗を投げる (手での起動・テストの入口。`wait` はテストで待ちを差し替える)

## テンプレート本体

```typescript
import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';                       // interval: Interval / event: OnEvent (@nestjs/event-emitter) / manual: なし
import { {{Flow}}Service } from '../../{{flow-id}}.service';
import { runWithRetry, type RetryPolicy } from './run-with-retry';

export const {{NAME}}_RETRY: RetryPolicy = { maxAttempts: {{retry.maxAttempts}}, backoff: '{{retry.backoff}}', intervalSeconds: {{retry.intervalSeconds}} };

@Injectable()
export class {{Name}}Job {
  private readonly logger = new Logger({{Name}}Job.name);
  private running = false;

  constructor(private readonly {{flow}}: {{Flow}}Service) {}

  @Cron('{{schedule.expression}}', { name: '{{Name}}', timeZone: '{{schedule.timezone}}' })
  async onSchedule(): Promise<void> {
    try { await this.run(); }
    catch (error) { this.logger.error('{{Name}} が失敗しました (再実行を使い切りました)', error instanceof Error ? error.stack : String(error)); }
  }

  async run(wait?: (ms: number) => Promise<void>): Promise<'done' | 'skipped'> {
    if (this.running) { this.logger.warn('{{Name}}: 前の回が終わっていないので、この回を飛ばします'); return 'skipped'; }
    this.running = true;
    try {
      await runWithRetry(() => this.{{flow}}.execute(), {{NAME}}_RETRY,
        (attempt, error, waitMs) => this.logger.warn(`{{Name}}: ${attempt} 回目が失敗。${waitMs / 1000} 秒後に試し直します (${error instanceof Error ? error.message : String(error)})`),
        wait);
      return 'done';
    } finally { this.running = false; }
  }
}
```

`run-with-retry.ts` はゴールデン (`golden-examples/retail-runtime-nestjs/src/jobs/run-with-retry.ts`) をそのまま写す。

## 依存と Module

- `src/jobs/jobs.module.ts` (ジョブが 1 つ以上あるときだけ): `imports` に、ジョブが呼ぶ処理フローの Module (Service を `exports` している) と、**cron / interval のジョブがあるときだけ** `ScheduleModule.forRoot()`。`providers` に全ジョブ。`AppModule` が `JobsModule` を import する
- `package.json`: cron / interval のジョブがあるときだけ dependencies に `@nestjs/schedule`
- `schedule.kind = event` のジョブがあるときは、`@nestjs/event-emitter` と `AppModule` の `EventEmitterModule.forRoot()` を足す。条件は「`eventPublish` の工程・`eventSubscribe` の工程・`schedule.kind = event` のジョブのどれかが 1 つでもあるとき」で、処理フロー側 (SERVICE.md の「eventPublish の有無で変わるもの」) と同じ 1 つの条件にする (Module を 2 回 forRoot しない)

## テスト (generate-tests / ゴールデンの `*.job.spec.ts`)

- `Test.createTestingModule({ imports: [ScheduleModule.forRoot()], providers: [<Name>Job, { provide: <Flow>Service, useValue: { execute } }] })` → `init()` のあと `SchedulerRegistry.getCronJob('<Name>')` の `cronTime.source` と `cronTime.timeZone` が設計と同じこと
- `run(noWait)` で: 処理フローを 1 回呼ぶ / 失敗 → 間隔どおりに試し直す (待ち時間の列を確かめる) / 使い切ったら最後の失敗を投げる / `onSchedule()` は投げない / 動いているあいだの `run()` は `'skipped'`
