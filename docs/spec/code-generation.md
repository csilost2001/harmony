---
description: "AI コード生成プロトコル (project.techStack に基づく指針。/generate-code skill)"
status: current
category: design
---

# AI コード生成プロトコル

`project.techStack` に基づく AI コード生成の指針を定義する。

実装状況: `project.techStack` スキーマは #826 で導入済み。
`/generate-code <flowId|screenId>` スキル本体は #832 で実装済 (`ai-skills/generate-code/`)。

PageLayout + Gadget の code generation 対応 (RFC #1021 pl-7、Phase 2) は #1028 で完了。
両 techStack (Spring Boot/Thymeleaf + NestJS/Next.js) で examples/retail 実機ビルド + 起動 pass 達成
(`examples/retail/generated/` 参照)。

---

## 1. 概要

業務システムデザイナーの `project.techStack` フィールドは、AI がプロジェクトの実装コードを生成する際のターゲット技術環境を明示する。AI はこのフィールドを読み取ることで:

- バックエンドコードを適切な言語/フレームワークで生成する
- フロントエンドコードをターゲットテンプレートエンジンで生成する
- 認証/デプロイ関連の設定ファイルを対応する形式で生成する

---

## 2. techStack フィールド構造

```json
{
  "techStack": {
    "designer": {
      "editorKind":   "grapesjs | puck",
      "cssFramework": "bootstrap | tailwind"
    },
    "backend": {
      "language":  "java | typescript | python | go | kotlin",
      "framework": "spring-boot | nestjs | express | fastapi | gin",
      "orm":       "prisma | typeorm (language が typescript のときだけ。省略時は prisma = 推奨)"
    },
    "database": {
      "type":    "postgresql | mysql | sqlite | oracle | sqlserver",
      "version": "バージョン文字列 (省略可)"
    },
    "frontend": {
      "library":   "react | vue | thymeleaf | blade | none",
      "framework": "next | nuxt | vite | none (省略可)"
    },
    "auth": {
      "method": "jwt | session | oauth2 | saml | signedHeader | none",
      "headerName": "signedHeader のとき: 印を載せるヘッダー (省略可)",
      "jwks": "signedHeader のとき: 公開鍵 (JWKS) の URL かファイルの道 (省略可)"
    },
    "deployment": {
      "target": "docker | vm | lambda | cloud-run | kubernetes"
    }
  }
}
```

---

## 3. カテゴリ別 AI 実装ガイドライン

### 3.1 デザイナー (techStack.designer)

- `editorKind: "puck"` → フロントエンドは必ず React コンポーネントを生成する
- `editorKind: "grapesjs"` → Thymeleaf / Blade テンプレートまたは React JSX を生成する
- `cssFramework: "tailwind"` → ユーティリティクラスを直接使用する、CDN 版不可
- `cssFramework: "bootstrap"` → Bootstrap 5 クラスを使用する

### 3.2 バックエンド (techStack.backend)

| 言語 | フレームワーク | 生成ファイル例 |
|------|--------------|----------------|
| java | spring-boot  | `@RestController`, `@Service`, `@Repository`, `application.yml` |
| kotlin | spring-boot | 上記の Kotlin 版 |
| typescript | nestjs | `@Controller`, `@Injectable`, `@Module`, `.module.ts` |
| typescript | express | `router.ts`, `middleware.ts` |
| python | fastapi | `@app.get`, `Pydantic model`, `requirements.txt` |
| go | gin | `gin.Context`, `main.go`, `go.mod` |

### 3.3 データベース (techStack.database)

- `type: "postgresql"` → `SERIAL` / `BIGSERIAL` 採番、`VARCHAR` / `TEXT` 型
- `type: "mysql"` → `AUTO_INCREMENT` 採番、`VARCHAR` / `LONGTEXT` 型
- `type: "oracle"` → `SEQUENCE` 採番、`VARCHAR2` / `CLOB` 型
- `version` フィールドが指定されている場合、バージョン固有の構文を優先する

### 3.4 フロントエンド (techStack.frontend)

- `library: "thymeleaf"` → `th:text`, `th:each`, `th:if` を使用
- `library: "blade"` → `{{ }}`, `@foreach`, `@if` を使用
- `library: "react"` → TSX コンポーネント、`useState`/`useEffect` hooks
- `library: "vue"` → SFC (`.vue`), `<template>/<script setup>/<style>`
- `framework: "next"` → `app/` ディレクトリルーター、Server Components 優先
- `framework: "nuxt"` → `pages/` ディレクトリルーター、`<NuxtLink>`

### 3.5 認証 (techStack.auth)

- `method: "jwt"` → `Authorization: Bearer <token>` ヘッダー、リフレッシュトークンパターン
- `method: "session"` → Cookie セッション、CSRF トークン
- `method: "oauth2"` → Authorization Code フロー、`/oauth2/authorization/{provider}`
- `method: "saml"` → SP-initiated SSO、metadata XML
- `method: "signedHeader"` → 前段 (逆プロキシ) が要求ごとに付ける署名つきの印 (EdDSA の JWT) を確かめる。ログインの画面とセッションは作らない。`headerName`・`jwks` を読む (7.3 節)

### 3.6 デプロイ (techStack.deployment)

- `target: "docker"` → `Dockerfile`, `docker-compose.yml`
- `target: "kubernetes"` → `Deployment.yaml`, `Service.yaml`, `ConfigMap.yaml`
- `target: "cloud-run"` → Cloud Run `service.yaml`, `cloudbuild.yaml`
- `target: "lambda"` → Lambda function handler, `serverless.yml` / SAM テンプレート

---

## 4. 典型組合せパターン

### 4.1 Java Spring Boot + Thymeleaf (エンタープライズ標準)

```json
{
  "designer":   { "editorKind": "grapesjs", "cssFramework": "bootstrap" },
  "backend":    { "language": "java", "framework": "spring-boot" },
  "database":   { "type": "postgresql" },
  "frontend":   { "library": "thymeleaf" },
  "auth":       { "method": "session" },
  "deployment": { "target": "docker" }
}
```

生成物: Spring MVC コントローラ + Thymeleaf テンプレート + Spring Security セッション認証

### 4.2 TypeScript NestJS + React Next.js (SPA/SSR)

```json
{
  "designer":   { "editorKind": "puck", "cssFramework": "tailwind" },
  "backend":    { "language": "typescript", "framework": "nestjs" },
  "database":   { "type": "postgresql" },
  "frontend":   { "library": "react", "framework": "next" },
  "auth":       { "method": "jwt" },
  "deployment": { "target": "docker" }
}
```

生成物: NestJS REST API + Next.js App Router + JWT 認証

### 4.3 Python FastAPI + React Vite (軽量 API)

```json
{
  "designer":   { "editorKind": "puck", "cssFramework": "tailwind" },
  "backend":    { "language": "python", "framework": "fastapi" },
  "database":   { "type": "postgresql" },
  "frontend":   { "library": "react", "framework": "vite" },
  "auth":       { "method": "jwt" },
  "deployment": { "target": "cloud-run" }
}
```

### 4.4 Go Gin + なし (純 API バックエンド)

```json
{
  "designer":   { "editorKind": "grapesjs", "cssFramework": "bootstrap" },
  "backend":    { "language": "go", "framework": "gin" },
  "database":   { "type": "postgresql" },
  "frontend":   { "library": "none" },
  "auth":       { "method": "jwt" },
  "deployment": { "target": "kubernetes" }
}
```

### 4.5 Kotlin Spring Boot + Serverless (Lambda)

```json
{
  "designer":   { "editorKind": "grapesjs", "cssFramework": "bootstrap" },
  "backend":    { "language": "kotlin", "framework": "spring-boot" },
  "database":   { "type": "mysql" },
  "frontend":   { "library": "thymeleaf" },
  "auth":       { "method": "oauth2" },
  "deployment": { "target": "lambda" }
}
```

---

## 5. `/generate-code` スキルのフロー

`/generate-code <flowId|screenId> [出力先]` スキル (`SKILL.md` 参照) が実行する手順:

```
Step 0: 引数解析 — EntityId 判定、出力先デフォルト (.tmp/generated-code/<entity-id>/)
Step 1: 入力読込
  1-1. active workspace の harmony.json から techStack 取得
  1-2. EntityId を processFlows / screens / pageLayouts で照合して入力種別判定
  1-3. 入力 JSON を Read で取得
  1-4. PageLayout 入力なら Step 3-D へ (#1028 pl-7)
  1-5. Screen 入力なら purpose を判定:
       - purpose=gadget → Step 3-C へ
       - purpose=page (default) → Step 3-B へ
Step 2: techStack 制約検証 (validateTechStackConstraints 相当)
  - editorKind=puck → react 必須
  - backend lang × framework matrix
  - thymeleaf/blade → grapesjs 必須
  - vue → {nuxt, vite, none}
  - react → {next, vite, none}
  - 違反あれば中止
  2-4. PageLayout 解決 (pl-7): Screen.pageLayoutId 指定時は page-layouts/<id>.json を load + assignments の gadget を解決
  2-5. cssFramework ミスマッチ検出 (pl-7): PageLayout / 各 gadget / 各 page の cssFramework 混在を警告
Step 3: 入力種別別 dispatch
  3-A ProcessFlow → backend code 生成 (step kind ごとのマッピング)
  3-B Screen (purpose=page) → frontend code 生成 (screen.kind ごとのテンプレート分岐)
       pageLayoutId 指定時は Layout Decorate / Wrap モードで生成
  3-C Screen (purpose=gadget) → fragment + Controller / client component + Route Handler 生成 (pl-7)
  3-D PageLayout → Thymeleaf passive layout / Next.js AppLayout component 生成 (pl-7)
Step 4: テンプレート参照 (ai-skills/generate-code/templates/)
  - thymeleaf-bootstrap/: PAGE.md + LAYOUT.md (pl-7) + FRAGMENT.md (pl-7)
  - react-tailwind-next/: PAGE.md + LAYOUT.md (pl-7) + COMPONENT.md (pl-7)
Step 5: コード生成 + 出力先への書き出し
Step 6: smoke 検証 (Java 構文目視 / Thymeleaf XML パース / tsc dry)
最終レポート出力
```

詳細は `ai-skills/generate-code/SKILL.md` を参照すること。

---

## 6. 組合せ制約 (techStackConstraints.ts)

コード生成前に `validateTechStackConstraints(project.techStack)` を呼び出し、
違反がある場合はエラーメッセージを返す。詳細は
`frontend/src/utils/techStackConstraints.ts` を参照。

主要制約:
1. `editorKind=puck` → `frontend.library="react"` 必須
2. バックエンド言語 × フレームワーク matrix (java→spring-boot のみ、等)
3. `thymeleaf | blade` → `editorKind=grapesjs` 必須
4. `vue` → `framework ∈ {nuxt, vite, none}`
5. `react` → `framework ∈ {next, vite, none}`

---

## 7. ProcessFlow → backend mapping ルール

ProcessFlow JSON の step kind ごとのコード生成方針。詳細は `ai-skills/generate-code/SKILL.md` Step 3-A を参照。

| step.kind | Java Spring Boot | TypeScript NestJS |
|---|---|---|
| `dbAccess` (SELECT) | JPA Repository `findBy...()` または `@Query(nativeQuery=true)` | ORM で分ける (下の「NestJS の ORM と DB」) |
| `dbAccess` (INSERT) | `repository.save(entity)` | 同上 |
| `dbAccess` (UPDATE) | `@Modifying @Query` + affectedRowsCheck | 同上 |
| `dbAccess` (DELETE) | `@Modifying @Query deleteBy...()` | 同上 |
| `transactionScope` | `@Transactional(isolation, timeout)` + rollbackOn → 例外 throw | ORM で分ける (Prisma: `prisma.$transaction(async (tx) => …)` / TypeORM: `dataSource.transaction(async (manager) => …)`) |
| `screenTransition` | `return "redirect:/path"` (MVC Controller) / REST API では出力しない | `res.redirect('/path')` |
| `branch` | `if (condition) { ... } else { ... }` + `throw XxxException` | `if (condition) { throw new HttpException(...) }` |
| `loop` (collection) | `for (ItemType item : collection) { ... }` | `for (const item of collection) { ... }` |
| `eventPublish` | `ApplicationEventPublisher.publishEvent(new XxxEvent(...))` | `EventEmitter2.emit('topic', payload)` (eventPublish の工程がある Service だけ `EventEmitter2` を注入。依存 `@nestjs/event-emitter` と `AppModule` の `EventEmitterModule.forRoot()` は、eventPublish・eventSubscribe・`schedule.kind=event` のジョブのどれかがあるときだけ。7.2 節) |
| `compute` | ローカル変数計算 (`stream().mapToLong().sum()` 等) | ローカル変数計算 (`reduce`, `map` 等) |
| `validation` | Bean Validation DTO アノテーション + `@Valid` Controller 引数 | `class-validator` DTO デコレータ |
| `return` | `ResponseEntity.<T>status(N).body(body)` | `return responseDto` または `throw new HttpException(body, status)` |
| `log` | `log.error(message, structuredData)` | `this.logger.error(message, structuredData)` |
| `other` | `// TODO: {{step.description}}` + outputSchema で型推定 (注: schema の `kind` に `other` は存在しない。extension step では `type: "other"` を使う別階層の概念であるため混同注意) | 同左 |

### 7.1 汎用定義の振る舞い → 常駐の部品 (#1629)

job-definition と state-machine (`generic-definitions/`) は、処理フローとは別に、常駐して動く部品へ写す (`/generate-code` の Step 3-E。`--all` で一緒に作る。1 件だけなら `/generate-code job-definition/<Name>` / `state-machine/<Name>`)。テンプレートは `ai-skills/generate-code/templates/backend/<stack>/JOB.md` / `STATE_MACHINE.md`、ゴールデンは `golden-examples/retail-runtime-nestjs/` (retail の `DashboardKpiNightly` / `OrderStatus`)。

| 設計 | Java Spring Boot | TypeScript NestJS |
|---|---|---|
| `job-definition` の `schedule.kind = cron` | `@Scheduled(cron = "0 <5 欄>", zone = "<timezone>")` (Spring の cron は秒を含む 6 欄) | `@Cron('<5 欄>', { name, timeZone })` (`@nestjs/schedule`) |
| `schedule.kind = interval` (ISO 8601 の期間) | `@Scheduled(fixedDelayString = "PT15M")` | `@Interval(name, <ミリ秒>)` (生成のときに直す) |
| `schedule.kind = event` | `@EventListener` (同じ名前の eventPublish のイベントのクラス) | `@OnEvent('<名前>')` (`@nestjs/event-emitter`) |
| `schedule.kind = manual` | 契機なし。`run()` だけ | 同左 |
| `schedule.kind = startup` (#1633) | `@EventListener(ApplicationReadyEvent.class)` で 1 度 (方針だけ) | `OnApplicationBootstrap` で 1 度。終わるまで待ってから要求を受ける。失敗は投げずにログ |
| `schedule.kind = stream` (#1632。systemRef・path・events) | `WebClient` + `ServerSentEvent` + `Retry.backoff` (方針だけ) | 土台 `SseStream` (`sse-stream.ts`) で、出来事の名前ごとに処理フローへ振り分け (無い名前はジョブの `processFlowId`)。届いた順に 1 つずつ。切れたらつなぎ直しの時間 (既定 1 秒・相手の `retry:` に従う) 待ち、つながらない失敗が続けば 2 倍ずつ (上限 60 秒) 延ばす。`Last-Event-ID` を送る。204 でやめる。無通信の見張り (`idleTimeoutMs`)。取りこぼしは interval のジョブの見直しで埋める |
| `retry` (maxAttempts は最初の 1 回を含む・none / fixed / exponential) | 生成物の `Retry.run(...)` (spring-retry は使わない) | 生成物の `runWithRetry(...)` |
| 重ならない (同じジョブ) | `AtomicBoolean` で、動いているあいだの回を飛ばす | `running` の印で同じ |
| 重ならない (同じ処理フローを呼ぶジョブどうし。#1645) | `JobLock` (方針だけ) で順に待つ | `JobLock` (`job-lock.ts`) で順に待つ (飛ばさない)。鍵は `flow:<processFlowId>`、`exclusionGroup` (同時に動かさない組) があれば `group:<exclusionGroup>` で別の処理フローともまとめる |
| ジョブが処理フローを呼ぶ文脈 (#1645) | `CallerContext` の record (方針だけ) | `@identity.*` には `systemContext('<ジョブ名>')` (`sub` = `system:<ジョブ名>`・役と権限なし)。必須の `ambientVariables` が人の値なら生成を止める |
| `processFlowId` | その処理フローの Service のメソッドを呼ぶ | 同左 |
| `state-machine` の `states[]` / `transitions[]` | enum + 遷移の表 (`record Transition`) + `assertTransition` (行けなければ 409 の例外) | `as const` の状態の一覧 + 遷移の表 + `assert<Name>Transition` (`ConflictException` を継ぐ 409) |
| `stateColumn` | `<Name>Store.transition(id, to)`: 読む → 表で確かめる → 条件つき更新 (`WHERE id = ? AND <カラム> = <読んだ状態>`、0 行なら 409) | 同左 (Prisma: `updateMany` の `count` / TypeORM: `update` の `affected`) |
| 処理フローの UPDATE が状態のカラムを変える工程 | ORM の update を直接書かず、`<Name>Store.transition(...)` を呼ぶ (**状態のカラムの更新は 1 か所**) | 同左 |
| `transitions[].processFlowId` | `<Name>TransitionService.perform(...)` が、遷移の処理フローを呼ぶ (無い遷移は store で状態だけ) | `<Name>Transitions.perform(...)` (同左) |
| `transitions[].guardExpression` (#1646) | `<Name>Guards` の判定を store が呼ぶ (方針だけ) | `<NAME>_GUARDS` と `assert<Name>Guard` を store が更新の前に呼ぶ (409 `TRANSITION_GUARD_FAILED`) |

- 「重ならない」は同じプロセスの中だけ。複数台で動かすときは、ジョブを動かす台を 1 台にするか、処理フローの transaction の中で DB の鍵 (PostgreSQL の `pg_advisory_xact_lock`) と条件つきの更新で守る (生成の報告で知らせる)。正本は `templates/backend/typescript-nestjs/JOB.md`「重なりの単位」「処理フローを呼ぶ文脈」「複数台で動かすとき」
- 遷移の `guard` (条件) は言葉なので、生成するコードでは判定しない。遷移を起こす処理フローの工程が確かめる。`guardExpression` (条件の式。#1646) は、store が更新の前に判定する (偽なら 409 `TRANSITION_GUARD_FAILED`)。式からコードへの写しと、処理フローを持つ遷移の入力の分け方 (主キー・状態に入れる入力・残り) は `npm run export:state-machine` が作る
- カンバン (ビュー定義 kind = kanban の `kanban`。#1636): 列 (状態をまとめた見出し)・人が引いて動かせる遷移 (`transitions[].manual`)・その呼び先は `npm run export:kanban -- <ws> --out <web>/components/kanban` が React の部品 (`Kanban.tsx`・`kanban-model.ts`) と設定 (`<id>.kanban.ts`) に書き出す。409 なら元に戻して読み直す。携帯の幅では列を縦に並べる。手順は `templates/frontend/react-tailwind-next/KANBAN.md`、仕様は [view-definition.md「カンバン」](view-definition.md)
- NestJS の依存: `@nestjs/schedule` と `ScheduleModule.forRoot()` は cron / interval のジョブがあるときだけ。`@nestjs/event-emitter` と `EventEmitterModule.forRoot()` は「`eventPublish` の工程・`eventSubscribe` の工程・`schedule.kind = event` のジョブのどれかがあるとき」だけ (1 回)

### 7.2 外部システムとイベント → クライアントと受け手 (#1630)

`externalSystem` の工程と `eventSubscribe` の工程の写し方。正本は [`ai-skills/generate-code/templates/backend/typescript-nestjs/EXTERNAL_SYSTEM.md`](../../ai-skills/generate-code/templates/backend/typescript-nestjs/EXTERNAL_SYSTEM.md)、見本は `ai-skills/generate-code/golden-examples/retail-external-nestjs/` (retail の `shipment-dispatch` から作り、偽の相手に向けた試験で確かめた)。

| step.kind | Java Spring Boot | TypeScript NestJS |
|---|---|---|
| `externalSystem` | 目録 1 件につき `RestClient` のクライアント + Resilience4j (方針だけ。見本と試験は無い) | 目録 1 件につきクライアント 1 つ + 土台 `external-call.ts` (時間切れ・再試行・回路の遮断・successCriteria) と、応答の伏せ字 (`responseRedaction`) があれば土台 `redact.ts`。結果を success / failure / timeout で返し、Service が `errorHandling.outcomes` で分ける |
| `eventSubscribe` (アクションの最初の工程) | `@EventListener` (方針だけ) | そのアクションを `@OnEvent('<topic>', { async: true })` の受け手にする |

- **結果の分かれ**: success は応答を結果の変数に入れて続ける。failure / timeout で `continue` なら、`sideEffects` を流して結果の変数を `null` にして続ける。`abort` は例外にする (`sla.errorCode` があればその状態、無ければ 502)。`outcomes` が無いときは failure / timeout を `abort` にする
- **再試行と回路の遮断**: 数える失敗は、時間切れ・通信の失敗・5xx・429 だけ (4xx は相手が答えているので数えず、再試行もしない)。POST / PATCH は `idempotencyKey` があるときだけ再試行する
- **写さないもの** (`// TODO:` と最終レポート): `compensate` / `jumpTo`・アクションの途中の `eventSubscribe`・`auth.kind` が `iamRole` / `azureAd`・`successCriteria` の `jsonpath` / `xpath`・`bulkhead` / `cache`
- **鍵を取ってから呼ぶ** (#1631): `auth.kind` が `oauth2` で `tokenUrl` があれば、鍵 (アクセストークン) を取り、期限の少し前まで使い回し、401 で 1 度だけ取り直す (土台 `client-credentials.ts`)。鍵を取れなければ相手を呼ばずに failure (auth)
- **鍵の読み方**: `@secret.<key>` は、目録 `secrets.<key>.name` (source=env) の環境の値。`<NAME>_FILE` (ファイルの道) を優先し、無ければ `<NAME>`。両方なら警告 1 行
- **EventEmitter の有無**: `eventPublish` の工程・`eventSubscribe` の工程・`schedule.kind=event` のジョブのどれかがあるときだけ、依存 `@nestjs/event-emitter` と `EventEmitterModule.forRoot()` を足す

### 7.2.1 入力の検証 → DTO と画面の確かめ (#1647)

検証の工程の `rules` と画面項目の制約は、入力が一意に決まる変換なので、AI が書き写さず `npm run export:validation -- <workspace> --out <dir>` で作る (`shared/src/validationGen.ts`。対象は TypeScript の NestJS と React)。

| 設計 | 出力 |
|---|---|
| アクションの `inputs[]` と、無条件に通る検証の工程の `rules` (分岐の中・`runIf`・先に成功で返る道のあとの工程は含めない) | class-validator の Request DTO と、設計の NG の応答 (status と本文) を返す ValidationPipe |
| 画面項目の制約 (`required` / `minLength` / `maxLength` / `min` / `max` / `pattern` / `options`) と、イベントが呼ぶアクションの `rules` | 依存の無い画面の確かめ (厳しい方) |
| `custom` の式・条件つきの rules・分岐の中の検証・入れ子の欄・ファイル・`severity` が `msg` / `default` のもの | 生成しない。`validation-report.md` と DTO の注釈に出し、Service に書く |

- `rules[].condition`: `custom` では**真なら違反**。ほかの種類では「確かめる条件」で、生成できるのは「値があるときだけ」(`@inputs.x != null` / `!= ''`) の形だけ
- `severity` を書かない rules は `error` として扱う。`noaccept` (値を受け付けない) も止める側として生成する
- NG の応答は `inlineBranch.ngResponseId` / `ngBodyExpression` と NG の道の `return` (`responseId` / `bodyExpression`) から読む。本文は、物・配列・文字列・数・真偽・null・`@<fieldErrorsVar>`・`@conv.msg.*` だけの式なら写す。読めないとき・定義が無いときは `{ fieldErrors }` で返し、報告に出す。NG の道に返す以外の処理がある検証と、先の検証と応答が違う検証は、DTO にせず Service に回す
- `inlineBranch` に NG の道も `ngResponseId` も無いときは、直後の分岐 (`@<fieldErrorsVar>` を見るもの) から読む。NG と見るのは、誤りが**ある**ときに通る道だけ: 条件が「ある」(`@fieldErrors`・`!= null`・`.length > 0`・`Object.keys(…).length > 0` など) の道と、「ない」(`.length == 0`・`!@fieldErrors` など) の道より後ろの道と「それ以外」。status が 400 未満の `return` は NG の応答にしない。どちらとも読めない条件の道は NG と見ず、400 `{ fieldErrors }` にして報告に出す
- NG の本文が物・配列でないとき (文字列だけの式など) は、NestJS が `{statusCode, message}` に包むので写さず、`{ fieldErrors }` で返して報告に出す
- 任意の欄の空文字は、画面もサーバも未指定と見なす。`condition: "@inputs.x != null"` だけの rules は空文字も確かめる
- ファイルの入力があるアクションは multipart として、ほかの値は文字列から型を直す。ファイルは DTO に入れない
- `date` / `datetime` は文字列であることだけを確かめる (形は確かめない。形が要るときは `regex` の rules を書く)
- `domain`・`extension` などの型の入力は、値の型を確かめない (知らせに出す)
- 検証の工程に `rules` が無い (文章だけの) ときは、`check:design` が警告する ([design-check.md](design-check.md))

### 7.2.3 式の名前空間の読み替え → 呼び出し元・要求の頭・設定・関数 (#1648)

式の `@identity.*`・`@request.*`・`@setting.*`・`@fn.*` を実行のときに読む部品は、設計から一意に決まるので、AI が書き写さず `npm run export:runtime-context -- <workspace> --out <server の根>` で作る (`shared/src/runtimeContextGen.ts`。対象は TypeScript の NestJS と Prisma)。見本: `ai-skills/generate-code/golden-examples/runtime-context-nestjs/`。

| 式 | 設計 | 出力 |
|---|---|---|
| `@identity.*` / `@request.*` | 組み込み (式の仕様 §6.6・§6.7) | `src/common/caller-context.ts`: `CallerContext`・`callerFrom`・`systemContext`・`claimValue` と `RequestHead`・`requestHeadFrom`・`NO_REQUEST` |
| `@setting.*` | 設定のテーブル (`setting` / `settings`。列 `key` と `value` か `value_json`) の seed-data | `src/common/settings.service.ts`: キー → 名前 (`settingName`)・`SETTING_KEYS`・目録の既定値 `SETTING_DEFAULTS`・`settingsFromRows`・`SettingsService.all()` |
| `@fn.*` | 処理フローの `context.catalogs.functions` と、プロジェクト共通の目録 (`catalogs/external.json` の `functions`) | `src/common/fn.ts`: 標準の関数 (式の仕様 §4.6) は中身まで、ほかは `./fn.handwritten` から読み込む。`src/common/fn.handwritten.ts` は手書きの雛形で、**無いときだけ**書く (あれば触らない) |
| (報告) | | `runtime-context-report.md`: 名前空間ごとの使われ方・設定の表 (キー・式・既定値・使う処理フロー)・関数の実装の分け・知らせ |

- **設定の既定値と型**: DB に行が無いキーは、目録の値で読む。目録から作れない `@setting.*` は報告に出す (実行のときは null。`check:design` の警告と同じ)。値の型 (`Settings`) は目録の既定値から決める (数・文字・真偽。null の既定は `string | null`、配列・物は `unknown`)。DB の値の型は読むときに確かめないので、設定を保存する口で型と範囲を確かめる (`@fn.jsonInt` など)
- **秘密を設定に置かない**: 目録の値は `settings.service.ts` と報告にそのまま書き出される。鍵・パスワードは `@secret` で読む
- **生成物の前提**: Node 18 以上・TypeScript の lib ES2020 以上 (e2e の雛形 `generate-tests` の `E2E_SPEC.md` と同じ)。生成物は `Object.hasOwn` など ES2022 の機能を使わない (見本の試験が ES2020 の lib で型検査する)
- **関数の手書き**: 手書きのファイルに無い関数は、生成した `fn.ts` の読み込みが型検査で落ちる (黙って undefined にならない)。雛形の引数・返りの型は目録の signature から作る (`integer` → `number`・`Promise<T>` はそのまま・中括弧の型 `{ width: integer }` は中の型の名前だけ直して写す・`object` / `any` は `Record<string, any>` / `any`・分からない名前 (`User` など) は `any`。signature に返りの型が無ければ目録の `returnType`)。**写すのは型に使える文字と形だけ** (英数字・`_`・空白・`: , ; ? { } [ ] < > |` と、引用符で囲んだ英数字だけの文字の型。名前・`名前<型, …>`・中括弧の型・`[型, …]`・文字の型を、`[]` と `|` でつないだ形として読み、一番外の型は 1 つ。`{ a: string } { }` のように 2 つ並べたものは、2 つ目が関数の本体になるので読まない)。外れた型 (かっこ・`=`・改行など) は `Record<string, any>` にして報告に出す。分からない総称型 (`Map<string, User>`) は `<…>` ごと `any`、`typeof`・`keyof` を含む型は `any` にし、報告に知らせを出す (ただの分からない名前 `User` は、黙って `any`)。signature は取り込みや AI の編集からも入るので、設計の文字をコードとして生成物に入れない (tsx・esbuild は型検査をせずに実行する)。非同期の関数は Service が `await` を付けて呼ぶ。生成した `fn.ts` は名前を読み込むだけで、型の食い違いは確かめない。手書きの関数の返りの型を変えない (同期の関数を `async` にすると、`if (!fn.x(…))` が型検査を通ったまま常に偽になる)。非同期にするときは、目録の返りの型を `Promise<…>` に直して作り直す
- **Service の引数**: `@identity.*` を読むアクションは `ctx: CallerContext`、`@request.*` を読むアクションは `request: RequestHead` を `ctx` のあとに受ける。Controller は `callerFrom(req.principal)` と `requestHeadFrom(req)`、ジョブと出来事の受け手は `systemContext('<名前>')` と `NO_REQUEST` を渡す (SERVICE.md「呼び出し元の文脈」)
- **作り直しで消えないもの**: 道具は書くだけで消さない。目録や設定の表を消して作り直したら、前に作った `settings.service.ts` / `fn.ts` / `caller-context.ts` は手で消す (報告の表に「生成したもの」が出ない名前空間の部品が、消してよいもの)
- **報告に出る知らせ** (設計を直す): 目録から作れない `@setting.*`・式で 1 つの名前にならない設定のキー (`-` を含むなど)・数にすると精度が落ちる既定値 (±2^53-1 の外)・目録に無い `@fn.*`・標準と引数の数が違う関数・処理フローで signature の違う関数・予約語の関数の名前・型に使える文字でない型 (`Record<string, any>` にした)
- **`@template.*`** は名前空間にしない (式の仕様 §4.5)
- **スキーマは変えていない**。決めたことと選ばなかった案:

| 決めたこと | 選ばなかった案 | 理由 |
|---|---|---|
| 同じ名前の関数の signature は、目録ごとに違えば点検で知らせる (共通と処理フローならエラー) | ほかの目録と同じく、処理フローの目録で上書きする | 実装は 1 つなので、上書きを許すと処理フローごとに別の実装が要る。黙ってどちらかを使うと、片方の呼び方で型が合わない |
| `identity`・`request`・`setting` は予約の名前 (宣言はエラー) | 同じ名前の変数を宣言したら、その変数を指す | 隠す範囲 (処理フロー・アクション・工程の位置) を、生成と点検でそろえるのが難しい。名前を予約すれば食い違わない |
| 標準の関数は名前と引数の数で決め、意味は仕様 (§4.6) に置く | 関数の目録 (`FunctionEntry`) に `standard: true` や実装の欄 (`HandwrittenFunctionRef`) を足す | 既存の設計は手を入れずに生成に乗る。意味の違う同名の関数は、別の名前にすれば済む (業務の設計で表せるなら、まず既存の欄で表す: AGENTS.md の 1) |
| 手書きの関数は 1 つのファイル (`fn.handwritten.ts`) から読み込む | 関数ごとに置き場所 (`module` / `export`) を目録に書く | 置き場所の決まりが 1 つなら、設計に書く欄が要らない。分けたいときは、手書きのファイルの中で re-export する |
| `@request` を組み込みにし、名前を 3 つに絞る | `ambientVariables` に宣言させる / 頭を自由に読ませる (`@request.headers.<名前>`) | 宣言させると、要求の無い呼び出しで埋められない値が増える。頭を自由に読ませると、秘密 (トークン・クッキー) が式・記録に流れる |
| `@template` は名前空間にしない | 雛形の表 (役 → 本文) を組み込みにする | 雛形の表の形は業務ごとに違い、一般の決まりにできない。`dbAccess` と `@fn` で表せる |

### 7.2.2 表の版 (移行)・初期データ・画面の e2e (#1651)

| もの | 決まり | 手順の正本 |
|---|---|---|
| 表の版 | 中身を捨ててよい DB は `db push`。消えては困る行を持つ DB は版 (`prisma/migrations/`) を持ち、表が変わるたびに足す。流し済みは書き換えない。道具の SQL は下書きで、改名・値の移し替え・CHECK / 部分索引 / trigger は手で書く | `templates/backend/typescript-nestjs/MIGRATION.md` |
| 初期データ | `seed-data` から、何度流しても同じ `prisma/seed.ts` を作る。値は `npm run export:seed` を元にする | 同 `SEED.md` |
| 画面の e2e | `/generate-tests --scenario`。試験が DB・backend・web を立てて消し、実際のブラウザで主な流れを通す | `ai-skills/generate-tests/templates/e2e/playwright/SETUP.md` |

### NestJS の ORM と DB (#1560 / #1570)

NestJS の DB 層は、`techStack.backend.orm` (`prisma` / `typeorm`。**省略時は `prisma`**) と `techStack.database.type` (**省略時は `postgresql`**) で決まる。**1 つの生成物の中で 2 つの ORM を混ぜない** (`orm: typeorm` のときは `prisma/` `@prisma/client` `PrismaService` を一切出さず、`orm: prisma` のときは `typeorm` `@nestjs/typeorm` `*.entity.ts` を一切出さない)。

| step | `orm: prisma` (既定・省略時) | `orm: typeorm` |
|---|---|---|
| 生成する DB 層 | `prisma/schema.prisma` (model は physicalName の snake_case → PascalCase の最後の語を単数形、`@@map("<physicalName>")`、`provider` は `database.type` から)、`src/prisma/prisma.service.ts` / `prisma.module.ts` | `entity/*.entity.ts`、`src/database/typeorm.config.ts` (`TypeOrmModule.forRootAsync` と全 Entity の列挙。`type` は `database.type` から) |
| Service が受け取る | `PrismaService` | `DataSource` と `Repository<Entity>` |
| `dbAccess` SELECT | `prisma.<model>.findUnique()` / `findMany()`、生 SQL は `$queryRaw` | `repository.findOneBy()` / `find()`、生 SQL は `dataSource.query()` |
| `dbAccess` INSERT / UPDATE / DELETE | `create()` / `update()` / `delete()` | `save()` / `update()` / `delete()` |
| `transactionScope` | `this.prisma.$transaction(async (tx) => { … })`。中では `tx` を使う | `this.dataSource.transaction(async (manager) => { … })`。中では `manager` を使う |
| SQL のバインド変数 | `$queryRaw` のタグ付きテンプレートの `${var}` | postgresql は `$N`、mysql / sqlite は `?` |
| 表づくり (dev) | `npx prisma db push` | アプリ起動時の `synchronize` (`DB_SYNCHRONIZE=true`) |

本番の配置の雛形 (全組合せの `docker-compose.yml`) は、DB のパスワードを `.env` の `DB_PASSWORD` から読み (git に入れない。`.env.example` を持つ)、公開は `127.0.0.1` だけにする。コンテナの中は `0.0.0.0` で待つ (NestJS の `main.ts` は環境の値 `HOST` を読む)。server と web が別の `package.json` の形は `nestjs-nextjs-split` の雛形を使う (`server` / `web` / 道具の 3 段の Dockerfile と compose。それぞれが自分の lock を持つ別々の形。#1649)。1 つの `package.json` の `nestjs-nextjs` も、本番は `app` (NestJS、3001) と `web` (Next.js、3000) の 2 サービスで、`/api/*` の渡し先は build のときの `API_URL`。

開発コンテナの雛形 (`templates/devcontainer/nestjs-*`) は、`database.type` (postgresql / mysql / sqlite) と `orm` ごとのブロックを持ち、写すときに合うものだけ残す。`docker-compose.yml` の DB サービスと `DATABASE_URL`、`.devcontainer/compose.yml` の開発用 DB、README の「DB 初期化」が、この選択で変わる。`.devcontainer/devcontainer.json` の `postCreateCommand` (`prisma generate`) と拡張 `Prisma.prisma` は `orm` だけで変わり、`orm: typeorm` の生成物には Prisma の記述が出ない。sqlite のときの DB のファイルは、本番用 `docker-compose.yml` では `data/dev.db` (名前付きボリューム `app-data` を `/app/data` に載せる。Prisma の `DATABASE_URL` は schema.prisma 相対の `file:../data/dev.db`、TypeORM は `file:./data/dev.db`)。ボリュームを schema.prisma のある `prisma/` に載せない (イメージの schema.prisma が古いボリュームに隠れ、起動時の `prisma db push` が古い schema を使うため)。開発コンテナでは Prisma は `prisma/dev.db`、TypeORM は `data/dev.db`。DB のファイルを業務アプリの git に入れないよう、generate-code は sqlite のとき `.gitignore` に `prisma/dev.db*` (Prisma のみ)・`data/` を足す。詳細は `ai-skills/generate-code/SKILL.md` の「DB と ORM の読み方」「DB ごとのブロック」。`database.type` が `sqlserver` / `oracle` の DB サービスは雛形の対象外。Prisma は `oracle` に対応していないので、そのときは生成を止めて知らせる。

generate-tests の DB 検証・seed も同じ ORM で書く (`ai-skills/generate-tests/SKILL.md` の「DB 検証の ORM 別の書き方」)。

### ambientVariables → フレームワーク引数

`context.ambientVariables` で宣言された変数は、Controller / Router 層でリクエスト文脈から取得する:

| ambientVariable | Java Spring Boot | TypeScript NestJS |
|---|---|---|
| `sessionCustomerId` | `HttpSession.getAttribute("customerId")` | `(req.session as any).customerId` |
| `requestId` | `HttpServletRequest.getHeader("X-Request-ID")` | `req.headers['x-request-id']` |

組み込みの `@identity.*` (呼び出し元) は `ambientVariables` ではない。Service は最後の引数の `CallerContext` から読み、Controller は `callerFrom(req.principal)`、ジョブと出来事の受け手は `systemContext('<名前>')` を渡す (#1645。式の仕様 `process-flow-expression-language.md` §6.6)。

### httpRoute → Controller メソッドシグネチャ

```
action.httpRoute.method: "POST"  → @PostMapping / @Post()
action.httpRoute.path: "/api/retail/orders"
  → @RequestMapping("/api/retail") + @PostMapping("/orders")
action.httpRoute.auth: "required" → Spring Security 設定 / @UseGuards(SessionGuard)
```

---

### 7.3 認証: 前段の署名つきの印 (`techStack.auth.method = signedHeader`。#1634)

逆プロキシが要求ごとに付ける署名つきの印 (EdDSA の JWT) で、人とアプリを見分ける。`techStack.auth.headerName` (印を載せるヘッダー) と `techStack.auth.jwks` (公開鍵の置き場所。URL かファイルの道) を読む。正本は `ai-skills/generate-code/templates/backend/typescript-nestjs/AUTH_SIGNED_HEADER.md`、見本は `ai-skills/generate-code/golden-examples/signed-header-nestjs/` (試験つき)。

| 確かめ・照らし方 | TypeScript NestJS |
|---|---|
| 署名 | EdDSA (Ed25519) だけ。kid で JWKS の鍵を選び、無ければ読み直す (10 秒に 1 度まで) |
| 印の項目 | aud (このアプリの名前)・exp と iat (ずれ 30 秒まで)・method と path (query を除く)・jti (exp + 30 秒まで覚えて 2 度目は拒否) |
| 人とアプリ | sub が `app:` ならアプリ (scopes)。act があれば人の代わりのアプリ (act.sub は `app:` だけ) |
| 権限 | 人は役 (app_role) を規約の role (inherits を含む) に展開。アプリは scopes に権限のキーそのもの。act は両方の積 |
| 守り (任意) | Origin (あれば許した名前だけ)・Host (許した名前だけ) |
| 拒否 | 401 (理由は本文に出さない)・権限が足りなければ 403 |

Java Spring Boot は方針だけ (`OncePerRequestFilter`)。見本と試験は無い。

## 8. Screen → frontend mapping ルール

Screen JSON の `kind` フィールドとテンプレート分岐。詳細は `ai-skills/generate-code/SKILL.md` Step 3-B を参照。

| screen.kind | Thymeleaf テンプレートパターン | React/Next.js テンプレートパターン |
|---|---|---|
| `search` | 検索フォーム (`<form method="get">`) + `<table th:each>` 結果表示 | Client Component フォーム + Server Component テーブル |
| `list` | `<table th:each="row : ${rows}">` 一覧 | Server Component テーブル + pagination |
| `form` | `<form method="post">` + 入力コントロール群 | `<form action={serverAction}>` + 入力コントロール群 |
| `confirm` | フォーム内容確認表示 (読み取り専用) + submit | confirm ページ + Server Action |
| `complete` | 完了メッセージ + 遷移リンク (`<a th:href>`) | 完了ページ + `<Link href>` |
| `dashboard` | ダッシュボード (固定セクション配置) | ダッシュボードページ (Server Component) |
| 業界拡張 kind (例: `retail:cart`) | extensions/ 配下の定義を参照。未定義なら `list` 扱い | 同左 |

### screen.items[] → UI 要素マッピング

| direction / presentation | type | Thymeleaf | React |
|---|---|---|---|
| `in` | `string` (no options) | `<input type="text" th:value="${param.X}">` | `<input type="text" value={X} onChange={...}>` |
| `in` | `string` + options[] | `<select><option th:each="opt : ${options}">` | `<select>` + options map |
| `in` | `datetime` | `<input type="datetime-local">` | `<input type="datetime-local">` |
| `out` / `both` | scalar | `<span th:text="${X}">` | `<span>{x}</span>` |
| `out` / `both` + `presentation.kind=table` | array + `presentation.viewDefinitionId` | `<table th:each="row : ${rows}"><tr><td th:text>` | TanStack Table / データテーブルコンポーネント |

### editorKind 解決順序 (multi-editor-puck.md § 2.3)

```
1. screen.design.editorKind (画面個別指定)
2. project.techStack.designer.editorKind (project default)
3. デフォルト: "grapesjs"
```

解決後の editorKind が `"puck"` で Thymeleaf 出力をリクエストした場合はスキップして報告する
(Puck 画面は React コンポーネント生成が前提であり、Thymeleaf 非対応)。

---

## 9. 出力ディレクトリ規約

生成コードは `.tmp/generated-code/` (または `/generate-code` 第2引数) に書き出す。
プロジェクトルート直置き禁止 (AGENTS.md 一時ファイル配置ルール準拠)。

### Java Spring Boot

```
<出力先>/src/main/java/com/example/<projectName>/
  service/     — <Name>Service.java
  controller/  — <Name>Controller.java
  entity/      — <TableName>.java
  repository/  — <TableName>Repository.java
  dto/         — <ActionName>Request.java, <ActionName>Response.java
<出力先>/src/main/resources/
  db/migration/  — V1__create_<tableName>.sql (Flyway)
  templates/     — <path>/<screenName>.html (Thymeleaf)
```

### TypeScript NestJS + Next.js

```
<出力先>/
  <name>.service.ts        — NestJS Service
  <name>.controller.ts     — NestJS Controller
  <name>.module.ts         — NestJS Module
  dto/                     — <action>-request.dto.ts, <action>-response.dto.ts
  entity/                  — <table>.entity.ts
  app/<path>/page.tsx      — Next.js App Router ページ
  components/<domain>/     — React コンポーネント
```

---

## 9.5 生成の前後を支える道具 (MCP / CLI)

| 場面 | 道具 |
|---|---|
| 生成の前に、設計から情報を集める | `designer__get_generation_brief` — 処理フロー (`processFlowId`) / 画面 (`screenId`) ごとに、何を作るか・技術スタック・処理の流れ (言葉)・使うテーブルのカラム・規約の参照 (`@conv.*` の値つき)・呼び出す画面の項目・テスト観点・記録の呼び方を 1 つの文書 (Markdown) にまとめる。大きさに上限がある (テーブル 30・項目 80・観点 60・部品 300 まで。超えた分は件数で知らせる) |
| 生成したら | `designer__record_generation` — 作ったファイルと元にした設計を記録する。**テストのファイルは、パスに `test` か `spec` を含める** |
| テストが観点表をどれだけ覆うか | `designer__check_test_coverage` — 記録されたテストのうち、本文に観点の ID が書かれているものを数える (割合・覆っていない観点)。ID をテスト名に書く約束は [test-viewpoints.md](test-viewpoints.md) §5。`screenIds` / `flowIds` の一方だけ指定したら、もう一方は対象にしない |
| 設計が変わったときの再生成の範囲 | `designer__check_generation_drift` → `designer__get_regeneration_diff`。変更に絞ったテスト観点は `designer__get_test_viewpoints` の `since` |
| CI・コミット前の確認 | `npm run check:generation -- <ワークスペース> [--coverage [--min <割合>]] [--require-records] [--json]` — ずれ (設計が変わった・生成物が書き換わった・消えた) か、記録の読み込みの問題があれば終了コード 1。記録が 0 件のときは何も検査していないので 0 (`--require-records` で 1 にできる)。`--coverage --min` で観点の覆い方の下限も見る |

画面の指示書の「部品の並び」(#1855): レイアウトの部品の木を、上から順に字下げ (入れ子) の一覧で出す。1 行は部品の ID・種類・言葉 (見出し・文・ボタンの文字など。80 字で切る)・強さ (ボタンの主 / 副 / 危険、文の控えめ / 注意など)・段の数や幅・行き先の画面。項目に結ばない部品 (見出し・文・区画・ボタン) も出し、項目に結んだ部品は「→ 項目 `<ID>`」で「画面項目」の節を指すだけにする (制約は重ねて書かない)。独自部品は中身を展開して 1 段下に出す (ID は `<部品の ID>__<中の ID>`)。サンプルの画面で、指示書は平均 +29%・最大 +1,608 字 (retail の dashboard) 増える。

`get_generation_brief` と `check_test_coverage` は読み取りだけ (読み取り専用モード・プロファイル `read` でも使える)。`check_test_coverage` が読むのは、記録された生成物だけ (ワークスペースか `.tmp/generated-code/` の中の通常のファイル。外へ出るパス・外を指すシンボリックリンク・2 MiB を超えるものは読まない)。

## 10. 検証方法

### `/generate-code` スキルの smoke 検証 (Step 6)

| 検証対象 | 方法 | 合否基準 |
|---|---|---|
| Java ファイル | 構文チェックポイント目視 + (javac 利用可能なら) `javac *.java` | 構文エラー 0 件 |
| Thymeleaf HTML | `[xml](Get-Content *.html)` (PowerShell XML パース) | パース成功 = well-formed |
| TypeScript ファイル | `npx tsc --noEmit` (tsc 利用可能なら) | 型エラー 0 件 |

### CI 自動化について

本スキルは AI 対話駆動のため **CI (GitHub Actions / Vitest) の自動化対象外**とする。

理由:
1. 生成コードはプロジェクト固有のパッケージ名・依存関係を必要とし、汎用 CI では build 不可
2. スキル実行は `/generate-code <id>` の明示的な呼び出しで行われ、コミット対象でない
3. golden-examples の回帰テストは `ai-skills/generate-code/golden-examples/` を手動 diff で確認する

ゴールデン出力改善時は同ディレクトリのファイルを更新し、PR diff レビューで品質を担保する。
