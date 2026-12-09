# 外部システムの呼び出しと、イベントの発行・購読 (TypeScript NestJS)

ProcessFlow の `externalSystem` 工程 (外の API を呼ぶ)・`eventPublish` 工程 (出来事を出す)・`eventSubscribe` 工程 (出来事を受ける) の写し方 (#1630)。

- 見本: [`golden-examples/retail-external-nestjs/`](../../../golden-examples/retail-external-nestjs/) (retail の `shipment-dispatch` から作った。偽の相手に向けた試験つき。置き場所は SKILL.md の生成ファイル一覧のとおり: Service・Module・DTO・受け手は出力先の直下、土台とクライアントは `src/external/`)
- 実行の決まり: [`docs/spec/process-flow-runtime-conventions.md`](../../../../../docs/spec/process-flow-runtime-conventions.md) (body の直列化 §2・TX と outcomes §3・fireAndForget §4・sideEffects §6) と [`docs/spec/process-flow-extensions.md`](../../../../../docs/spec/process-flow-extensions.md) §3 (outcomes)

## 1. 作るもの

| 作るもの | 置き場所 | 数 |
|---|---|---|
| 呼び出しの土台 `external-call.ts` (時間切れ・再試行・回路の遮断・成功の判定・結果の 3 分け) | `src/external/external-call.ts` | プロジェクトに 1 つ。見本の `external-call.ts` をそのまま写す (設計の値を持たない) |
| 外部システムのクライアント `<systemRef>.client.ts` | `src/external/<kebab(systemRef)>.client.ts` | **外部システムの目録 1 件につき 1 つ** (`context.catalogs.externalSystems` と、プロジェクト共通の `catalogs/external.json`。同じキーは処理フローの側が優先)。その目録を参照する `externalSystem` 工程ごとに、メソッドを 1 つ |
| クライアントの登録 | その工程を持つ Service の Module の `providers` (`useFactory`) | 目録 1 件につき 1 つ (singleton。回路の遮断の状態を共有するため) |
| 出来事の受け手 `<processFlowName>-<アクション id>.listener.ts` (クラス `<ProcessFlowName><アクション id>Listener`) | Service と同じ所 (`<出力先>/` の直下。SKILL.md の生成ファイル一覧) | `eventSubscribe` で始まるアクション 1 つにつき 1 つ |

クライアントはフレームワークに依存させない (NestJS の decorator を付けない)。Module の `useFactory` で作って登録する。こうすると、偽の相手に向けた試験が NestJS 無しで書ける。

## 2. 目録と工程から、クライアントへの写し方

| 設計 | クライアントでの書き方 |
|---|---|
| 目録 `baseUrl` | 既定値。環境の値 `<SYSTEM>_BASE_URL` (systemRef を大文字のスネークに。例: `carrierApi` → `CARRIER_API_BASE_URL`) で上書きできるようにする。`baseUrl` はパスを含んでよい (`https://api.example.com/v3`)。道とは `joinUrl(baseUrl, path)` でつなぐ (`new URL(path, baseUrl)` は baseUrl のパスを捨てるので使わない) |
| 目録・工程 `auth` (`kind`・`tokenRef`・`headerName`) | `apiKey`: `headerName` のヘッダーに鍵 / `bearer`: `Authorization: Bearer <鍵>` / `basic`: `Authorization: Basic …` / `none`: 付けない。鍵の読み方は下の「鍵の読み方」。**ログに出さない** / それ以外の `kind` (`oauth2`・`iamRole`・`azureAd`): 鍵の取り方を設計に書けないので、`// TODO:` を書き、最終レポートに挙げる |
| 工程 `httpCall.method` / `path` / `query` | `method` と `joinUrl(baseUrl, path)`。`path` の中の式 (`@x.id`) はメソッドの引数にし、`encodeURIComponent` して埋める。`query` は `URLSearchParams` |
| 工程 `httpCall.body` | メソッドの引数 (型つき)。**undefined の項目は送らない・null は送る** (runtime-conventions §2.3)。`Content-Type` (目録か工程の `headers`。大文字・小文字は問わない) が `application/x-www-form-urlencoded` なら §2.2 の形 (`parent[child]`・`parent[]`) で、それ以外は JSON で送る。どちらも土台が受け持つ (Date は日付の文字で送る) |
| 工程 `headers` / 目録 `headers` | 固定のヘッダー (工程が優先) |
| 工程 `timeoutMs` (無ければ目録の `timeoutMs`、それも無ければ 10000) | `timeoutMs`。土台が `AbortController` で切る |
| 工程 `errorHandling.retryPolicy` (無ければ目録の `retryPolicy`) | `retry` (`maxAttempts`・`backoff`・`initialDelayMs`)。再試行するのは **時間切れ・通信の失敗・5xx・429 だけ** (4xx は再試行しない) |
| 工程 `idempotencyKey` | メソッドの引数。ヘッダー `Idempotency-Key` で送る。**POST / PATCH は、これがあるときだけ再試行する** (同じ依頼を 2 度出さないため。無ければ `maxAttempts` があっても 1 回) |
| 工程 `circuitBreaker` (`failureThreshold`・`timeout`・`halfOpenMaxCalls`) | クライアントが `CircuitBreaker` を 1 つ持つ (目録 1 件につき 1 つ)。続けて `failureThreshold` 回失敗すると開き、`timeout` ミリ秒は呼ばずに失敗 (`circuitOpen`) にする。過ぎたら `halfOpenMaxCalls` 回 (0 や省略は 1) だけ試し、成功で閉じ、失敗でまた開く。数える失敗は再試行と同じ (時間切れ・通信・5xx・429)。4xx は数えない (相手は答えている)。再試行の途中で開いたときは、前の回の結果 (timeout など) を返す。同じ目録を呼ぶ工程どうしで設定が違うときは、最初の工程の設定を使い、最終レポートで知らせる |
| 工程 `successCriteria` | `isSuccess(status, body)` の判定に写す (`type: simple` の `$statusCode == 201` → `status === 201`、`$response.body#/status == 'ok'` → `body.status === 'ok'`。`regex` は `RegExp#test`、`jsonpath` / `xpath` は `// TODO:` にして最終レポートに挙げる)。無ければ 2xx を成功とする |
| 工程 `operationRef` / `operationId` (OpenAPI 駆動) | 目録の `openApiSpec` から、その operation の method・path・body の型を読んで、`httpCall` と同じに書く。spec が読めないときは `// TODO:` にして最終レポートに挙げる |
| 工程 `bulkhead` / `cache` / `apiVersion` | この版では写さない。`// TODO:` を書き、最終レポートに挙げる |

### 鍵の読み方 (`@secret.<key>`)

- 鍵の置き場所は、目録 `secrets.<key>` (処理フローの `context.catalogs.secrets` か、プロジェクト共通の `catalogs/external.json`) が決める。`source: env` なら、環境の値 `secrets.<key>.name` を読む (例: `carrierApiKey` → `{ source: env, name: CARRIER_API_KEY }`)。目録に無ければ、`<key>` を大文字のスネークにした名前
- `source` が `vault` / `file` などは、この版では写さない (`// TODO:` と最終レポート)
- 旧形式の `ENV:XXX` / `SECRET:<path>` (v3 で廃止) が書かれていたら、生成を止めて `@secret.<key>` に直すよう知らせる
- 鍵が無いときは、起動のときに例外で止める (`useFactory` の中。空の鍵を送り続けないため)

### そのほか

- 転送 (3xx) は追わない (`redirect: 'manual'`)。3xx は failure (status)。別の相手に鍵のヘッダーを送らない・POST が GET に変わらないように
- `idempotencyKey` の式は設計が決める。注文番号のように 1 つの業務に 1 つの値にすると、相手が同じキーの依頼を 2 度受け付けない (中身が違う出し直しも断られることがある) ので、設計の説明 (description) に意図を書く

## 3. Service での結果の分かれ (`errorHandling.outcomes`)

クライアントのメソッドは例外にせず、`{ kind: 'success' | 'failure' | 'timeout' }` を返す。Service は、それを工程の `outcomes` に従って分ける。

| outcome の `action` | Service での書き方 |
|---|---|
| `continue` (success) | 応答の本体を結果の変数 (`outputBinding.name`) に入れて、次の工程へ |
| `continue` (failure / timeout) | `sideEffects` を順に流し (下の注意)、**結果の変数を `null` にして**、次の工程へ (後ろの分岐が null で判定する。retail の step-06) |
| `abort` | `sideEffects` を流したあと、例外にして止める。`HttpException` の状態と本体は、工程の `sla.errorCode` があれば、その `context.catalogs.errors` の `httpStatus`・`defaultMessage`。無ければ 502 `EXTERNAL_CALL_FAILED`。`transactionScope` の中なら、これで TX が ROLLBACK される (runtime-conventions §3.2) |
| `compensate` | この版では写さない。`// TODO: compensate (補償する工程: compensatesFor)` を書いて `abort` と同じに扱い、最終レポートに挙げる |
| `jumpTo` | この版では写さない (`goto` が無い)。`// TODO:` を書いて最終レポートに挙げる |
| `sameAs` | 指した outcome と同じ書き方 (`timeout: { sameAs: failure }` なら `case 'failure': case 'timeout':` にまとめる) |
| `outcomes` が無い | success は continue、failure / timeout は `abort` (黙って続けない) |

- `sideEffects` の中の DB の工程は、外の TX とは別に (autocommit で) 流す。失敗しても本筋は止めない (best-effort。runtime-conventions §6)
- `fireAndForget: true` の工程は `await` しない。`promise.then(...)` で、failure / timeout のときだけ `sideEffects` を流す (success は見ない。runtime-conventions §4)。`timeoutMs` は効く
- 回路が開いていて呼ばなかったとき (`reason: 'circuitOpen'`) も failure として扱う

## 4. 出来事の発行と購読

| 設計 | NestJS での書き方 |
|---|---|
| `eventPublish` (topic・payload) | `this.eventEmitter.emit('<topic>', <payload>)`。payload の型は `context.catalogs.events[<topic>].payload` から作る |
| アクションの**最初の工程**が `eventSubscribe` (topic・filter・outputBinding) | そのアクションは HTTP の口ではなく、**出来事の受け手**にする。`@Injectable()` のクラスに `@OnEvent('<topic>', { async: true })` のメソッドを 1 つ。引数の名前は `outputBinding.name` (無ければ `event`)。`filter` があれば、最初に `if (!(<filter>)) return;`。残りの工程は、Service と同じ写し方で、このメソッドの中に書く |
| アクションの途中にある `eventSubscribe` (出来事を待つ) | この版では写さない (同じプロセスの出来事で「待つ」は作らない)。`// TODO:` を書いて最終レポートに挙げる |

- 受け手の中の失敗は、ログに残して止める (例外を外に出さない)。発行した側の応答は、受け手の成否で変わらない
- 受け手のクラスは、その処理フローの Module の `providers` に足す
- 同じプロセスの中だけでつなぐ (`@nestjs/event-emitter`)。別のプロセス・別のアプリとつなぐ (メッセージの仲立ち) のは、この版の範囲の外

### EventEmitter の有無で変わるもの

`eventPublish` の工程・`eventSubscribe` の工程・`schedule.kind=event` のジョブ (`job-definition`) の**どれかが 1 つでもある**とき**だけ**、次を足す。どれも無いときは足さない (使わない依存になり、`tsc` か起動で落ちる。SERVICE.md の「eventPublish の有無で変わるもの」と同じ考え)。

- `package.json` の `dependencies` に `@nestjs/event-emitter` (`^3.x`)
- `AppModule` の `imports` に `EventEmitterModule.forRoot()` (プロジェクトに 1 つ)
- `EventEmitter2` の注入は、`eventPublish` の工程がある Service だけ

## 5. 試験 (generate-tests への申し送り)

- クライアントは、偽の相手 (試験の中で立てる `node:http` のサーバ) に向けて、**success・failure (4xx・5xx・成功の判定に合わない 2xx・つながらない)・timeout・再試行・回路の遮断** を確かめる。見本: `golden-examples/retail-external-nestjs/test/carrier-api.client.test.ts`
- 土台そのものは `test/external-call.test.ts` (送る中身・form・Date・転送・待ち時間・回路の遮断の細部)
- Service と受け手は、NestJS で起動し、偽の相手と偽の DB の層で、発行 → 受け手までつながることを確かめる。見本: `test/shipment-dispatch.nest.test.ts` (tsx では NestJS の DI が動かないので、`tsc` で JavaScript にしてから `node --test`)
