# TypeScript NestJS — ジョブ (job-definition) テンプレート

汎用定義 `job-definition` (`generic-definitions/job-definition/<Name>.json`) 1 件を、常駐のスケジューラで動く `@Injectable` クラス 1 つに写す (#1629)。ゴールデン: `golden-examples/retail-runtime-nestjs/src/jobs/`。

## フィールドマッピング

| job-definition | 生成物 |
|---|---|
| `name` | クラス名 `<Name>Job`、ファイル `src/jobs/<kebab-name>.job.ts`、スケジューラ上の名前 (`@Cron(..., { name })` / `@Interval(name, ms)`) |
| `purpose` / `responsibilities` | クラスの先頭のコメント |
| `schedule.kind = cron` | `@Cron('<expression>', { name: '<Name>', timeZone: '<timezone>' })`。式は 5 つの欄のまま (`@nestjs/schedule` は 5 欄も 6 欄も読む)。`timezone` が無ければ `timeZone` を書かない (サーバの時刻になる。設計に書くよう、生成の報告で知らせる) |
| `schedule.kind = interval` | `@Interval('<Name>', <ミリ秒>)`。`expression` (ISO 8601 の期間。例: `PT15M`) を生成のときにミリ秒へ直して数で書く (`PT15M` → `900_000`)。年・月 (`P1M` など、長さが決まらないもの) は interval にできないので、生成を止めて cron にするよう知らせる。`timezone` は使わない。**最初の 1 回は、起動してから interval 後** (起動してすぐは動かない)。上がり直したときの突き合わせがすぐ要るなら、同じ処理フローを呼ぶ `schedule.kind = startup` のジョブを設計に足す (#1633。重ならないのはジョブごとなので、起動の回が interval より長いと 2 つが重なる)。生成の報告で知らせる |
| `schedule.kind = event` | `@OnEvent('<expression>')` (`@nestjs/event-emitter`)。受け取った中身 (payload) は使わずに 1 回動かす (中身が要るなら、処理フローの入力として設計に書く)。依存と Module は下の「依存と Module」 |
| `schedule.kind = manual` | 契機のデコレータを付けない。`run()` だけを持つ (別の処理や運用の手から呼ぶ) |
| `schedule.kind = startup` (#1633) | クラスに `implements OnApplicationBootstrap`。`async onApplicationBootstrap() { await this.onSchedule(); }` (下の「起動のとき」)。デコレータと `@nestjs/schedule` は要らない |
| `schedule.kind = stream` (#1632) | クラスに `implements OnApplicationBootstrap, OnApplicationShutdown`。土台 `SseStream` (`src/jobs/sse-stream.ts`) で流れにつなぎ続ける (下の「流れを受ける」)。デコレータと `@nestjs/schedule` は要らない。`retry` は使わない (流れのつなぎ直しは土台が受け持つ) |
| `retry` | `const <NAME>_RETRY: RetryPolicy = { maxAttempts, backoff, intervalSeconds }` (`backoff` 省略は `'fixed'`、`intervalSeconds` 省略は `0`)。`retry` が無ければ `NO_RETRY` (1 回だけ) |
| `processFlowId` | その処理フローの Service (SERVICE.md のクラス名) を constructor で受け、そのアクションのメソッドを呼ぶ。アクションが 1 つなら `execute()`。複数なら、`httpRoute` を持たないアクション → 先頭のアクションの順に選び、選んだことをコメントに書く。入力 (`inputs[]`) が要る処理フローは、必須の入力が無い形で呼べないので、生成を止めて知らせる (ジョブは入力を持たない。**stream だけは例外**で、届いた出来事の中身を入力として渡す。下の「流れを受ける」) |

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

## 起動のとき (`schedule.kind = startup`。#1633)

上のテンプレートの `@Cron(...)` を外し、クラスに `implements OnApplicationBootstrap` を付けて、次を足す。重ならない・再実行・`run()` / `onSchedule()` の 2 つの入口は、ほかのジョブと同じ。

```typescript
import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';

  // アプリの起動のときに 1 度。終わるまで待つ (NestJS は onApplicationBootstrap が終わってから要求を受ける。突き合わせを先に済ませるため)
  // 使い切った失敗は onSchedule() がログに残して投げないので、起動は止まらない
  async onApplicationBootstrap(): Promise<void> {
    await this.onSchedule();
  }
```

- 待つのは、上がり直したときの突き合わせ・後片付けを、要求を受ける前に済ませるため。長くかかる処理なら、`purpose` にそう書き、生成の報告で「起動が遅くなる」ことを知らせる
- 複数台で動かすと、台の数だけ動く (重ならないのは同じプロセスの中だけ。ほかのジョブと同じ)

## 流れを受ける (`schedule.kind = stream`。#1632)

外の流れ (SSE) につなぎ続け、届いた出来事を処理フローに渡す。土台 `src/jobs/sse-stream.ts` (ゴールデンをそのまま写す。設計の値を持たない) を使う。

| 設計 | 生成物 |
|---|---|
| `schedule.systemRef` | 外部システムの目録 (プロジェクト共通の `catalogs/external.json` の `externalSystems`) の 1 件。`baseUrl` は既定値として持ち、環境の値 `<SYSTEM>_BASE_URL` (systemRef を大文字のスネークに) で上書きできるようにする。`auth` は `apiKey` → `headerName` のヘッダー、`bearer` → `Authorization: Bearer`、鍵 (`@secret.<key>`) は環境の値から受け取り、ログに出さない。ほかの `kind` は `// TODO:` を書き、生成の報告に挙げる |
| `schedule.path` | `new URL(path, baseUrl)` |
| `schedule.events[]` (`event` → `processFlowId`) | `handlers` の 1 項目ずつ。その処理フローの Service のアクションを呼ぶ (アクションの選び方は上の表の `processFlowId` と同じ) |
| `processFlowId` (ジョブの。スキーマで必須) | `fallback` (名前が `events` に無い出来事を受ける) |
| 出来事の中身 (`data:`) | JSON として読み (`JSON.parse`)、処理フローのアクションの入力 (`inputs[]`) として渡す (ジョブは入力を持たない、の決まりの例外)。JSON でないときは `{ data: <文字> }` にして渡す。中身が入力に合うかは、処理フローの validation の工程が確かめる (合わなければ、その処理フローが入力の誤りを投げ、`onHandlerError` がログに残す。流れは止まらない) |

```typescript
import { Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { SseStream, type SseEvent } from './sse-stream';

@Injectable()
export class {{Name}}Job implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger({{Name}}Job.name);
  private stream: SseStream | null = null;

  constructor(private readonly {{flow}}: {{Flow}}Service /* , events[] の処理フローの Service も */) {}

  // 待たない (流れは終わらないので、起動を止めない)
  onApplicationBootstrap(): void {
    this.stream = new SseStream({
      url: new URL('{{schedule.path}}', process.env.{{SYSTEM}}_BASE_URL ?? '{{catalog.baseUrl}}').toString(),
      headers: { /* 目録の auth (例: 'X-Api-Key': process.env.{{SECRET}} ?? '') */ },
      handlers: {
        '{{events[i].event}}': (e) => this.{{eventFlow}}.execute(this.payload(e)),
      },
      fallback: (e) => this.{{flow}}.execute(this.payload(e)),
      onHandlerError: (e, error) => this.logger.error(`{{Name}}: 出来事 ${e.event} (id ${e.id ?? '-'}) の処理に失敗しました`, error instanceof Error ? error.stack : String(error)),
      onState: (state, detail) =>
        state === 'connected' ? this.logger.log('{{Name}}: つながりました')
          : state === 'stopped' ? this.logger.warn(`{{Name}}: 相手がつなぎ直しを断りました (${detail})。流れを受けるのをやめます`)
          : this.logger.warn(`{{Name}}: 切れました (${detail})。つなぎ直します`),
      idleTimeoutMs: 90_000, // 相手が心拍のコメント (`: ping`) を送る間隔より長く。相手が送らないなら 0 (見張らない)
    });
    this.stream.start();
  }

  async onApplicationShutdown(): Promise<void> {
    await this.stream?.stop();
  }

  private payload(e: SseEvent): unknown {
    try { return JSON.parse(e.data); } catch { return { data: e.data }; }
  }
}
```

- **届いた順に 1 つずつ**処理する (前の出来事の処理が終わるまで、次を渡さない)。受け手の失敗はログに残し、流れは止めない
- **つなぎ直し**: つながってから切れたときは「つなぎ直しの時間」(既定 1 秒。相手が `retry:` を送れば、その値を以後ずっと使う。100 ms〜上限に収める) だけ待つ。つながらない失敗 (2xx 以外・`text/event-stream` でない応答・通信の失敗) が続くときは、そこから 2 倍ずつ延ばす (上限 60 秒)。`204` を受けたら、つなぎ直しをやめる。つなぎ直すときは、最後に受けた `id` を `Last-Event-ID` で送る
- **無通信の見張り** (`idleTimeoutMs`): 何も届かないまま時間が過ぎたら、切ってつなぎ直す (半開きの接続で止まったままにしないため)。相手が心拍を送る間隔より長くする。相手の仕様に心拍が無いときは 0 にして、生成の報告で「止まった接続を見張れない」ことを知らせる
- **取りこぼしは起こりうる** (切れている間の出来事・相手が `Last-Event-ID` に対応しないとき)。取りこぼしを埋めるのは、別の `interval` のジョブの見直し (相手の状態を読みに行って突き合わせる) で設計する。生成の報告で、見直しのジョブがあるかを知らせる
- 相手が決まった時間で接続を閉じる前提でよい (閉じたら、つなぎ直しの時間だけ待ってつなぎ直す)
- 複数台で動かすと、台の数だけつながり、同じ出来事を台の数だけ処理する。1 台だけで受けるか、処理フローの側で冪等にする — 生成の報告で知らせる

## 依存と Module

- `src/jobs/jobs.module.ts` (ジョブが 1 つ以上あるときだけ): `imports` に、ジョブが呼ぶ処理フローの Module (Service を `exports` している) と、**cron / interval のジョブがあるときだけ** `ScheduleModule.forRoot()`。`providers` に全ジョブ。`AppModule` が `JobsModule` を import する
- `package.json`: cron / interval のジョブがあるときだけ dependencies に `@nestjs/schedule` (startup / stream / manual / event のジョブだけなら要らない)
- stream のジョブがあるときだけ、土台 `src/jobs/sse-stream.ts` を写す
- `schedule.kind = event` のジョブがあるときは、`@nestjs/event-emitter` と `AppModule` の `EventEmitterModule.forRoot()` を足す。条件は「`eventPublish` の工程・`eventSubscribe` の工程・`schedule.kind = event` のジョブのどれかが 1 つでもあるとき」で、処理フロー側 (SERVICE.md の「eventPublish の有無で変わるもの」) と同じ 1 つの条件にする (Module を 2 回 forRoot しない)

## テスト (generate-tests / ゴールデンの `*.job.spec.ts`)

- `Test.createTestingModule({ imports: [ScheduleModule.forRoot()], providers: [<Name>Job, { provide: <Flow>Service, useValue: { execute } }] })` → `init()` のあと `SchedulerRegistry.getCronJob('<Name>')` の `cronTime.source` と `cronTime.timeZone` が設計と同じこと
- startup: `onApplicationBootstrap()` で処理フローを 1 回呼ぶ・失敗を使い切っても投げない
- stream: 土台は、偽の SSE の相手 (試験の中の `node:http` のサーバ) に向けて、振り分け・1 つずつ・つなぎ直し・`Last-Event-ID`・受け手の失敗で止まらない・`stop()` を確かめる (ゴールデンの `sse-stream.test.ts`。依存なしで `npx tsx --test` で流せる)。ジョブのクラスは、`SseStream` の代わりに偽の相手の URL を渡し、出来事が処理フローの Service に渡ることを確かめる
- `run(noWait)` で: 処理フローを 1 回呼ぶ / 失敗 → 間隔どおりに試し直す (待ち時間の列を確かめる) / 使い切ったら最後の失敗を投げる / `onSchedule()` は投げない / 動いているあいだの `run()` は `'skipped'`
