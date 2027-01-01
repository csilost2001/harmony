---
description: "Status: 🟡 draft v0.2 (RFC) — schema 即時固定化を伴わない整理段階 / Q1-Q11 決定反映 (2026-05-13) 起票 ISSUE: #1060 関連 memory: project_framework_research_2026_04_25.md (拡張仕様 19 項目との突合) 起票日:…"
status: current
category: schema
---

# 汎用設計定義レイヤー (Generic Definition Layer)

**Status**: 🟡 **draft v0.2 (RFC)** — schema 即時固定化を伴わない整理段階 / Q1-Q11 決定反映 (2026-05-13)
**起票 ISSUE**: #1060
**関連 memory**: `project_framework_research_2026_04_25.md` (拡張仕様 19 項目との突合)
**起票日**: 2026-05-13
**変換ガイドライン**: [`conversion-guideline-for-ai.md`](conversion-guideline-for-ai.md) — Markdown → Harmony JSON 変換の AI 向けマニュアル
**スキル起点**: [`ai-skills/import-md/SKILL.md`](../../ai-skills/import-md/SKILL.md)

---

## 1. 背景と目的

既存 Markdown 設計書を Harmony JSON に取り込むドッグフードで、現行 schema (`screen` / `processFlow` / `screenTransition` / `table` / `viewDefinition`) では受けきれない設計情報があることが判明した。

**取り込めなかったもの (実例)**:

- 例外体系、親子関係、例外ごとの責務
- DTO / Result / Utility / Validator / Formatter / Advice などの汎用クラス定義
- セキュリティ設定、ログ設定、AOP、共通ミドルウェア相当のアプリケーション設定
- 共通 UI 振る舞い、画面横断 JavaScript、入力連動ルール
- 画面 / Service / Mapper / Model / DTO / JS / CSS / Template の責務分割を示す構成情報

これらを「Markdown 原文に残しておく」「説明文に埋め込む」「AI コード生成時に毎回推論させる」のいずれかで凌いでいたが、設計書としての追跡可能性と再現性が弱い。

本仕様は、これらを **言語非依存** で受ける「汎用設計定義レイヤー」を導入するための整理。

### 非ゴール (本ドラフトで決めないこと)

- 各言語 (Java / TypeScript / Python) の具体クラス形・継承構文・アノテーションの再現
- schema の即時固定化 (まずメタモデルと境界を整理する)
- 既存 entity の破壊的変更 (拡張は加えるが旧 field の意味は維持)

---

## 2. 全体構成

提案は 3 層に分かれる。レイヤー間で責務を分けることで、新規 schema 量を最小化する。

```
┌─────────────────────────────────────────────────────────────────┐
│ Layer 1: 既存 entity の構造化拡張                                │
│   screen / screenItem / processFlow / table / screenTransition  │
│   → 自然に属するものは既存 entity 側に「構造化フィールド」を追加 │
├─────────────────────────────────────────────────────────────────┤
│ Layer 2: Generic Definition Catalog (新規)                       │
│   既存 entity に自然に属さないものを汎用メタモデルで受ける       │
│   8 kind: data-contract / domain-type / exception-type / ...    │
│   配置: examples/<project>/<dataDir>/generic-definitions/<kind>/*.json    │
├─────────────────────────────────────────────────────────────────┤
│ Layer 3: AI 向け変換マニュアル + 生成 importer (新規)             │
│   Harmony 側 = AI 向けマニュアル (entity 構造 / 落とし方 / audit /│
│                 TS scaffold / 既知落とし穴) → conversion-        │
│                 guideline-for-ai.md                              │
│   Project 側  = MD (構造は project 自由) + (option) profile     │
│   AI         = マニュアル参照しつつ 1 回限り変換 or importer 生成│
└─────────────────────────────────────────────────────────────────┘
```

### 配置決定 (Q1-Q3 確定)

- **Generic Definition Catalog**: 独立ディレクトリ `examples/<project>/<dataDir>/generic-definitions/<kind>/*.json` を切る (Q1)。`extensions/` 機構には載せない (extensions = opt-in 拡張 / generic-definitions = project 全体の再利用資産、性格が異なる)
- **`process-flow-extensions.md` と Generic Definition Catalog**: 両者独立、ProcessFlow から `$ref` で generic-definitions を参照 (Q3)。process-flow-extensions = ProcessFlow 内側の step 拡張型、generic-definitions = project 全体の再利用資産

---

## 3. Layer 1 — 既存 entity の構造化拡張

「既存 entity で済むものは無理に新 entity 化しない」原則 (本 spec §6 設計指針 4 = ISSUE #1060 本文「設計指針 §4」) に従い、まず既存側で吸収する。

### 3.1 ScreenItem の binding metadata 構造化

**現状の不足**: binding 情報を `description` に `attribute=... / mapping=... / source=...` の自由記述で埋め込みやすい。codegen の正式入力として弱い。

**追加候補フィールド (構造化案)**:

| フィールド | 値域 (案) | 役割 |
|---|---|---|
| `binding.kind` | `form` / `dto` / `json` / `tableColumn` / `viewColumn` / `flowVariable` / `catalog` / `expression` / `fragmentParam` / `session` / `routeParam` / `queryParam` | bind 先の正式分類 |
| `binding.path` | string (式または plain path) | bind 対象 |
| `binding.optionSource` | catalog ref | options 出所 |
| `binding.formatHint` | string | 表示整形 hint |
| `binding.parseHint` | string | 入力 parse hint |
| `binding.sourceNote` | string | 元文書上の出典メモ |

**判断**: ScreenItem 側に `binding` サブオブジェクトを追加。`description` 埋め込みからの移行は draft-state policy (`docs/spec/draft-state-policy.md`) の warning で誘導。

### 3.2 ScreenItemEvent の UI 効果 (UI effects) formal 化

**現状の不足**: event は `handlerFlowId` (=処理起動) に偏っていて、画面側の純粋な UI 効果が弱い。設計書に頻出するのは:

- 値クリア / readonly 切替 / enabled 切替 / visible 切替
- options 差し替え
- dialog 表示 / message area 更新
- リスト再描画
- Ajax 結果に応じた複数項目更新

**追加候補**: `event.effects[]` を導入。各 effect は `{ kind, target, value? }` 形式。

| effect kind (案) | target | value |
|---|---|---|
| `clear` | itemId | — |
| `setReadonly` / `setEnabled` / `setVisible` | itemId | boolean / expression |
| `setOptions` | itemId | catalogRef / expression |
| `showDialog` | dialogRef | messageRef / expression |
| `setMessage` | messageAreaRef | messageRef / expression |
| `refreshList` | listItemId | — |
| `applyAjaxResult` | mapping[] | response path → itemId |

**判断**: `event` 配下に `effects[]` を追加。既存 `handlerFlowId` は維持し、effect の一種扱いにはしない (UI ローカル効果と処理起動は概念分離)。

**行う時** (#1768 で決めた。[screen-unified-editor.md](screen-unified-editor.md) 2.3.4): 効果は、呼んだアクション (`handlerFlowId` / `handlerActionId`) が終わったあとに、並んだ順に行う。画面の名前は「終わったあとにすること」(右の詳細の「動き」で、イベントの行の中に畳んで出す)。処理の前の確認の窓は、効果でなく処理フロー (または画面横断の振る舞い) で書く。

### 3.3 ProcessFlow の internal reusable call 抽象 (#1066 で AJV gate 対象化済)

**追加済**: `#1066` で ProcessFlow に `componentCall` step kind を追加。Generic Definition Catalog の `component-definition` を参照する。

```jsonc
// generic-definitions/component-definition/<Name>.json を componentRef で参照
{
  "id": "step-01",
  "kind": "componentCall",
  "description": "OrderValidator コンポーネントで入力検証",
  "componentRef": "generic-definitions/component-definition/OrderValidator",
  "operation": "validate",
  "argumentMapping": { "order": "@inputs.order" },
  "returnMapping": { "errors": "validationErrors" }
}
```

**判断確定**: schema に追加済 (#1066)。既存の `compute` step + 説明文への退避をやめ、共有ロジックの責務分割を formal にした。`componentRef` pattern は `^generic-definitions/component-definition/[A-Za-z][A-Za-z0-9_]*$` で AJV gate 対象化済 (= **形式 pattern のみ**)。`<Name>` 部の **実在検証** (catalog に該当 component-definition が存在するか) は AJV では行えないため、`frontend/src/schemas/referentialIntegrity.ts` の `checkReferentialIntegrity` で `UNKNOWN_COMPONENT_REF` として検出する (#1090、severity=warning)。

### 3.4 ProcessFlow の error semantics 拡張 (#1066 で AJV gate 対象化済)

**追加済**: `#1066` で `exception-type` kind 別 schema を新設し、ProcessFlow の `ErrorCatalogEntry` / `ValidationRule` に `exceptionTypeRef` フィールドを追加。

- `ErrorCatalogEntry.exceptionTypeRef` — errorCode が業務例外として上位レイヤへ伝達される際の意味論を catalog 側に保持
- `ValidationRule.exceptionTypeRef` — severity='error' 時に違反を業務例外として throw する際の意味論を catalog から引く

`exceptionTypeRef` pattern は `^generic-definitions/exception-type/[A-Za-z][A-Za-z0-9_]*$` で AJV gate 対象化済 (= **形式 pattern のみ**)。`<Name>` 部の **実在検証** (catalog に該当 exception-type が存在するか) は `referentialIntegrity.ts` で `UNKNOWN_EXCEPTION_TYPE_REF` として検出する (#1090、severity=warning)。`ErrorCatalogEntry.exceptionTypeRef` と `ValidationRule.exceptionTypeRef` の両経路を validator が辿る。

**判断確定**: 階層 (parent / children) と semantic kind は Catalog 側 (`exception-type`) に置き、ProcessFlow からは ref のみ。失敗種別 (business-abort / validation-error 等) / recoverable / defaultHandling 等の kind 固有 field は将来 ISSUE で kind 別 schema に追加予定。

### 3.5 再利用 named contract の参照導線

**現状の不足**: Action の `inputs` / `outputs` / `responses.bodySchema` は inline 構造で書く前提で、複数 step や複数 ProcessFlow で同じ DTO を共有する仕組みが弱い。

**追加候補**: Generic Definition Catalog の `data-contract` を導入し、`inputs.$ref` / `outputs.$ref` / `responses.bodySchemaRef` で参照する。

**判断**: 既存 inline 形式は維持 (移行を強制しない)。`$ref` を opt-in で許容するのが最小変更。

### 3.6 再利用 UI 部品 (廃止: ui-fragment → Gadget / custom block へ移行)

**#1436 で廃止**: `ui-fragment` kind は Gadget (Screen.purpose="gadget") または GrapesJS custom block に置き換えられた。
- **Gadget**: API/Controller 等の処理定義を持つ再利用 UI 部品 → Screen.purpose="gadget" で管理
- **custom block**: インライン要素など小規模 HTML スニペット → GrapesJS カスタムブロックで管理

`screen.fragments[]` フィールドおよび `ui-fragment` kind は削除済み。

---

## 4. Layer 2 — Generic Definition Catalog

既存 entity に自然に属さない設計情報を受ける、新規メタモデル。

### 4.1 共通メタモデル

```json
{
  "$id": "generic-definitions/<kind>/<name>",
  "kind": "data-contract" | "domain-type" | "exception-type"
        | "application-rule" | "ui-behavior" | "runtime-policy"
        | "component-definition",
  "name": "string",
  "purpose": "string (1-2 行)",
  "responsibilities": ["..."],
  "fields": [ { "name": "...", "type": "...", "constraints": [...] } ],
  "operations": [ { "name": "...", "inputs": [...], "outputs": [...] } ],
  "relations": [ { "kind": "extends|implements|uses|transformsFrom|transformsTo|appliesTo", "ref": "..." } ],
  "constraints": ["不変条件・事前/事後条件"],
  "mappingHints": {
    "backend.spring": { ... },
    "backend.nestjs": { ... },
    "frontend.next": { ... }
  },
  "targets": ["backend" | "frontend" | "shared" | "runtime"]
}
```

**設計指針: 言語非依存の本体 vs `mappingHints` の位置付け**:

- **言語非依存の本体** (必須): `kind` / `name` / `purpose` / `responsibilities` / `fields` / `relations` / `constraints` / `targets`。設計書として保持すべき意味・責務・契約・制約を表現する
- **`mappingHints` は完全 optional / advisory** (任意): 特定 techStack (Spring / Nest / Next 等) への codegen 時のヒント。設計書の本質ではなく **AI 生成側のチューニング材料**。本 spec の Spring/Nest/Next 例はあくまでサンプルで、Django / Rails / Vue 等への展開も自由
- `mappingHints` が無くても **言語非依存の本体だけで設計意図は完結する** こと。逆に `mappingHints` だけで設計意図を表現するのは禁止 (本体に migrate する)

### 4.2 23 種類の kind

初期 7 種 (#1064-#1068) → Phase X2 で 14 種 (#1263) → #1303 で 17 種に拡張 → #1310 で 18 種に拡張 → #1436 で `ui-fragment` 廃止 (17 種) → #1499 で 21 種 → #1687 で 22 種 (`db-function`) → #1859 で 23 種 (`design-tokens`)。#1318 で `messageArea` kind を `message-area` に kebab-case 統一 (prefix `@messageArea.<name>` は維持、kind=kebab/prefix=camelCase は log-event/logEvent と同じ分離パターン)。

| kind | 用途 | 主な参照元 |
|---|---|---|
| `data-contract` | DTO / Form / Result / ViewModel など、層間契約 | ScreenItem / ProcessFlow.inputs/outputs |
| `domain-type` | Entity / Model などドメイン型 (永続化を含む) | table 補完 / ProcessFlow |
| `exception-type` | 例外種別・階層・semantic kind | errorCode catalog |
| `application-rule` | 認証認可ポリシー / ログ / 監査 / 例外変換 / 横断ルール | project-level config |
| `validation-rule` | 業務検証ルール (条件 + メッセージ + severity) | `@validation.<name>` |
| `ui-behavior` | 画面横断振る舞い (dirty check / dialog / datepicker / 二重送信防止) | ScreenItem.event.effects[] / screen.commonBehaviors[] |
| `runtime-policy` | retry / timeout / circuit breaker / cache (横断適用ポリシー) | ProcessFlow step / external system |
| `component-definition` | service / mapper / repository / validator / formatter / facade / adapter / helper 等の責務 | ProcessFlow.componentCall |
| `constants` | ドメイン定数集 | `@const.<key>` |
| `message` | メッセージカタログ (i18n source)。**非推奨 (#1605)**: メッセージの文は規約の msg (`@conv.msg.<key>`) に置く ([process-flow-prefix-system.md §4.1](process-flow-prefix-system.md)) | `@msg.<key>` |
| `domain-event` | ドメインイベント定義 | `@event.<topic>` |
| `log-event` | ログイベント定義 (構造化ログ) | `@logEvent.<key>` |
| `log-config` | ログ設定 (log level / sink / format) | `@logConfig.<key>` |
| `dialog` | confirm / alert / custom dialog の定義 (ScreenItemEvent.effects[].showDialog.target 参照先) | `@dialog.<name>` |
| `message-area` | 画面横断 message area の定義 (ScreenItemEvent.effects[].setMessage.target 参照先、#1318 で `messageArea` → `message-area` kebab-case 統一、prefix は `@messageArea.` を維持 = log-event/logEvent 前例と同様の kind=kebab/prefix=camelCase 分離) | `@messageArea.<name>` |
| `options` | 選択肢カタログ (ScreenItemEvent.effects[].setOptions 動的差し替え参照先) | `@options.<name>` |
| `global` | workspace/project 横断の mutable 設定 slot (`@var.global.<key>` 参照元、Spring `@Value` / `@SessionScope` 相当、#1310)。catalog で 1 instance = 1 設定群を定義 (`fields[]` で field schema 記述)、write は `setGlobal` step kind (#1322 Phase B-3e) で行う。lifetime は `application` / `session` / `request` 3 値 (catalog 側 `mappingHints.scope` で default 指定、step 側 `lifetime` で override)。詳細: [process-flow-variables.md §3.6](process-flow-variables.md) globals write 節。 | `@var.global.<key>` |
| `state-machine` | 状態と、状態の遷移 (契機・条件・遷移を起こす処理フロー)。#1499 | 処理フロー / テーブルの状態のカラム |
| `seed-data` | テーブルに最初から入れておく行 (マスタ・初期値)。#1499 | テーブル |
| `requirement` | 非機能要件の目標値。対象の処理フローと結びつける。#1499 | 処理フローの SLA |
| `job-definition` | 定期・出来事を契機に動く処理 (時刻・再実行・処理フロー)。#1499 | 処理フロー |
| `db-function` | DB の関数 (PostgreSQL のストアドの関数。引数・返りの型・本体の SQL)。#1687。§4.2.2 | 処理フローの dbAccess の SQL |
| `design-tokens` | 見た目の決めごと (色の役割の明るい / 暗い配色・字の大きさの段・余白の段・角の丸み・押せる大きさ・押した反応)。#1859。§4.2.3 | 画面デザイナの見本・設計書・生成の指示書・作るコードの CSS の変数 |

### 4.2.1 振る舞いの 4 種類 (#1499)

状態遷移・初期データ・非機能要件・ジョブは、親 schema (`generic-definition.v3.schema.json`) に足した任意の項目で表す。種類ごとに必須の項目は、種類の schema (`generic-definitions/<kind>.v3.schema.json`) が決める。

| kind | 項目 (親 schema の任意の項目) | 必須 | 点検 (`designer__check_design`) |
|---|---|---|---|
| `state-machine` | `states[]` (名前・呼び名・initial・creatable・final)・`transitions[]` (from・to・trigger・guard・guardExpression・processFlowId・actionId・manual)・`stateColumn` (tableId・columnId) | states・transitions | 最初の状態が 1 つ・状態の重複・存在しない状態への遷移・終わりからの遷移・行き止まり・たどり着けない状態 (最初の状態と作るときに使える状態から)・同じ契機で条件なしの遷移が複数・処理フロー / アクション / テーブル / カラムの有無・最初の状態に付けた不要な creatable (info)・条件の式 (読めない式・読めない参照・表に無いカラム・処理フローの入力に無い `@inputs`・設定の目録に無い `@setting`)・確かめる所の無い言葉の条件 (info) |
| `seed-data` | `tableId`・`rows[]` (キーはカラムの id か物理名) | tableId・rows | テーブルの有無・ないカラム・必須の欠け / null・数でない値・長さ超過・主キーの重複・同じテーブルへの初期データが複数 |
| `requirement` | `measure` (metric・operator・value・unit・percentile)・`processFlowId` | measure | 測るものが空・対象の処理フローに SLA の宣言がない (知らせ) |
| `job-definition` | `schedule` (kind=cron / interval / event / manual / startup / stream・expression・timezone。stream のときは systemRef・path・events)・`retry` (maxAttempts・backoff・intervalSeconds)・`processFlowId`・`exclusionGroup` (同時に動かさない組の名前。#1645) | schedule・processFlowId | 同時に動かさない組のジョブが 1 つだけ (info。名前の書き間違い)・cron が 5 つの欄・interval が ISO 8601 の期間・event の名前・stream のつなぐ先 (systemRef・path) と出来事の名前の空・重なり・処理フローの有無・再実行の間隔 |

- 画面: 汎用定義の一覧から種類を選んで開く。編集画面に、種類ごとの入力欄 (状態の表・遷移の表・テーブルと行・目標値・時刻と再実行) が出る (`KindSections.tsx`)
- 設計書: 「状態遷移・初期データ・要件・ジョブ」の章。状態遷移は Mermaid の図 (`stateMachineToMermaid`)
- 書き出し: `npm run export:seed -- <workspace>` で、初期データを INSERT 文 / JSON に (`--format sql|json`)
- コード生成: 状態遷移とジョブは、`/generate-code` が常駐の部品 (遷移の表と不正な遷移を弾く判定・状態のカラムの唯一の更新・スケジューラのジョブ) に写す ([code-generation.md](code-generation.md) 7.1 節、#1629)
- サンプル: `examples/retail/harmony/generic-definitions/` の `OrderStatus` `StoreMasterSeed` `OrderConfirmResponseTime` `DashboardKpiNightly`
- 経緯: 改善提案 第 3 弾 (#1498) で、スキーマの追加が要るため見送った部分を、設計者の承認 (2026-10-29) のもとで実施した (#1499)

#### 作るときに使える状態 (`states[].creatable`。#1644、設計者承認 2026-12-10)

状態機械の最初の状態 (`initial`) は、行を作るときの既定の状態。作るときの状態を設定の値や入力で変える処理 (例: 起票の口が `@setting.agentProposeTarget` (既定 `Ready`) で作り、最初の状態は `Draft`) のために、ほかに作るときに入れてよい状態へ `creatable: true` の印を付ける。

- 作るときに使える状態 = 最初の状態 + `creatable` の印のある状態。最初の状態に印は要らない (付けると info)
- 点検: たどり着けるかは、最初の状態と作るときに使える状態から数える
- 画面: 汎用定義の状態遷移の「状態」の表に「作るときに使える」の列 (最初の状態の行は印が付いた形で変えられない)
- 設計書: 状態の「種類」に「作るときに使える」。図 (Mermaid) は始まりからの矢印に「作るとき」を付ける
- 生成: 作るときに使える状態の並びは、先頭に最初の状態、続けて印のある状態を設計の順に。INSERT の状態の値がリテラル、または設定 (`@setting.*`) の初期データの値なら、生成のときに集合と照らす (外れればその処理フローを生成せずに報告)。入力・設定の値は INSERT の前に実行のときにも確かめる (入力は 422 `INVALID_CREATE_STATE`、設定は 500 `INVALID_CREATE_STATE_SETTING`。設定は利用者の誤りではないため)。起動のときは 1 か所で設定を読み、外れていれば知らせるだけで起動は止めない (止めると設定を画面から直せなくなる) (ai-skills/generate-code/templates/backend/*/STATE_MACHINE.md)
- 点検が INSERT の値と照らさない理由: 状態のカラムへの INSERT は、処理フローの工程の SQL の文字 (列の並びと値の並び・`INSERT … SELECT`・式) から読み取る必要があり、点検で確実には読めない。誤検知を出さないため、照らすのは生成のとき (AI が SQL と設定の初期データを読むとき) にする。状態の名前を変えたときに SQL のリテラルや設定の値が追わない (改名の前からある振る舞い) のも、生成のときの照らし合わせで見つかる
- 画面で最初の状態を別の状態へ移すと、元の最初の状態は印の無い状態に戻る (作るときに使えなくなる)。続けて作るなら、元の最初の状態に「作るときに使える」の印を付ける

#### 遷移の条件の式 (`transitions[].guardExpression`。#1646、2026-12-11)

遷移の `guard` は言葉なので、生成のコードでは判定できなかった (処理フローの無い遷移では、どこでも確かめない)。言葉のうち、**行の値・設定・呼び出し元・遷移の入力だけで決まる部分**を、式で `guardExpression` に書けるようにした。式は真のときだけ遷移できる (必要条件)。

| 参照 | 値 | 例 |
|---|---|---|
| `@row.<カラム>` | 状態の表 (`stateColumn.tableId`) の今の行。**物理名で書く** (列の id で書くと点検が error。#1677)。更新の直前の値 (同じトランザクションで先に変えた他の欄を含む)。数の列 (INT・BIGINT・DECIMAL など) は number として比べる (ORM や DB の値の形によらない)。`stateColumn` が要る | `@row.title != null && @row.title.trim() != ''` |
| `@setting.<名前>` | 設定 (式の言葉 §4.5。名前はキーから作る) | `@row.review_rounds <= @setting.reviewMaxRounds` |
| `@identity.<名前>` | 呼び出し元 (式の言葉 §6.6 の `kind`・`sub`・`role`・`scopes`・`via`・`claims.<名前>`)。ジョブからは `role` が null | `['operator', 'admin'].includes(@identity.role)` |
| `@inputs.<名前>` | 遷移を起こす処理フロー (`processFlowId`・`actionId`) の入力。`processFlowId` が要る | `@inputs.reason != null` |

- 書ける演算: リテラル・上の参照・`.名前` / `?.名前` (`length` など)・`includes` / `startsWith` / `endsWith` / `trim` / `toLowerCase` / `toUpperCase`・配列のリテラル・`Math.min` / `max` / `floor` / `ceil` / `round` / `abs`・`!` `-`・四則と `%`・比べる (`==` `!=` は型を変えない。`null` と比べるときは、値が無い (undefined を含む) を同じに読む)・`&&` `||`・`?:`・括弧 (`shared/src/stateMachineGen.ts`)。`@fn`・アロー関数・添字は書けない (役の上下は、許す役を `includes` で並べる)
- **式で書けるもの / 書けないものの基準**: 判定に要る値が、(1) 状態の表のその行の列、(2) 設定、(3) 呼び出し元、(4) 遷移を起こす処理フローの入力、だけで決まるなら式で書ける。次のどれかが要るなら書けない — **言葉の `guard` のまま、判定は遷移を起こす処理フローの工程** (branch / validation) が行う:
  - 別の表の値 (例: カードの行ではなくプロジェクトの行の列「確認待ちを入れるプロジェクト」)
  - 件数を数える・集める問い合わせ (例: 「空きの条件をすべて満たす」= 動いているセッションの数)
  - 外の相手への問い合わせ・時間のかかる判定
  - 言葉の条件の一部だけが書けるなら、その部分を式にし、残りを言葉のまま処理フローで確かめる (式は必要条件)
- 判定する所: 生成のコードは、状態のカラムを変える唯一の入口 (store) で、読んだ行で判定する。偽なら更新せずに 409 `TRANSITION_GUARD_FAILED`。式が読む `@identity` / `@inputs` を呼び手が渡していなければ 500 `GUARD_CONTEXT_MISSING` (偽とみなすと、否定の形の式が通るため)。`@setting` は store が設定から読む
- **外への副作用の前の先の判定** (#1677): 遷移を起こす処理フローに、状態の更新より前の外への副作用 (外部システム・出来事・ほかの処理の呼び出し・AI・DB の書き込み) があると、store の判定で偽になってもトランザクションしか戻らず、外への指示は残る。そこで生成のコードは、最初の副作用の工程の前で、同じ判定を先に行う (状態は変えない)。どこで行うかは `npm run export:state-machine` の `flowInputs[].precheck` が決める。先に判定できない (主キーの入力が無い・状態に入れる値が CASE などで決まらない) ときは、点検が warning を出す
- 先の判定を出さない場合 (点検の warning): 主キーの入力が無い / 状態を変える UPDATE が複数あり値が違う (枝ごとに別の状態へ変える) / 状態の更新までの工程が、式の読む列を書く (状態を変える UPDATE 自身の SET も) / 状態に入れる値が CASE など。行き先の数えには、catch の枝・外の呼び出しの失敗 / 時間切れの枝と sideEffects・onRollback の UPDATE を入れない (失敗の後の後片付けで、先の判定は本筋の行き先のためのもの)。副作用に数えるのは、外部システム・出来事・ほかの処理・ワークフロー・AI・CDC・監査 (audit・auditLog)・SELECT と LOCK 以外の DB 操作
  - 選ばなかった案: **枝ごとの先の判定** (枝の中の UPDATE の状態で、枝ごとに判定する)。枝の条件が副作用の前に決まるとは限らない (副作用の結果で枝を選ぶ処理がある) ので、今回はしない。**CASE の状態を先に求める** (手順 1 の SELECT を先に流し、行ごとの `to_state` で判定する) も、処理の順を生成が組み替えることになるので、今回は warning にとどめる
- 遷移の `processFlowId` に無いのに状態のカラムを変える処理フローは、先の判定と `@inputs` の対象外 (状態を変えるときの store の判定だけ)。式のある状態遷移では、点検が info で知らせる
- 競合: store は条件つき更新の `WHERE` に、状態と、**その遷移の式が読んだ列** (日時の列を除く。鍵は ORM の名前) の読んだ値を入れる。読んだあとに別の要求が変えていれば 409 `CONCURRENT_UPDATE`。式の無い遷移は、式の列が変わっても止めない。日時の列は精度の差 (JS はミリ秒・pg は 6 桁) で一致しないことがあるので入れず、守りが要るときは行の鍵 (`FOR UPDATE`) を使う (版の列は全部の表にあるとは限らないので使わない)
- 値の形: 数の列 (INT・BIGINT・DECIMAL など) は number、真偽の列 (BOOLEAN・TINYINT(1)・BIT) は boolean にそろえてから比べる (ORM や DB の値の形によらない)
- 複数の行をまとめて変える処理で 1 行でも式が偽なら、トランザクション全体を戻す (止める)。周回のジョブで合わない行を飛ばしたいときは、同じ条件を SQL の `WHERE` にも書く
- 式の値の決まり: `?.` の先や無い値は「値が無い」(null と同じ)。`null` と比べる `==` / `!=` は、値が無いことを確かめる。ほかの `==` は型を変えずに比べるので、**値が無いものどうし** (`@row.a == @row.b` で両方 null) は真になり、`!@row.tags.includes('x')` は `tags` が null だと真になる (素通りする側)。値が無いときに通したくない式は、`@row.tags != null && …` と書く。日時どうしの `==` はいつも偽になる (`<` `>` は比べられる)
- 点検: 読めない式・読めない参照・表に無いカラム・列の id で書いた `@row`・`processFlowId` の無い遷移の `@inputs`・処理フローの入力に無い名前は **error** (生成できない。#1677)。設定の目録に無い `@setting.*` は warning (処理フローの式と同じ。文字のリテラルの中は数えない)。同じ元と先の遷移が複数・外への副作用の前に先に判定できない処理フローは warning。言葉の `guard` だけで、処理フローも式も無い遷移は info (「確かめる所がありません」)。式のある遷移は「条件なしの遷移が複数」に数えない
- 画面: 汎用定義の状態遷移の「遷移」の表に「条件の式」の列 (言葉の「条件」の隣)
- 設計書: 遷移の「条件」の欄に、言葉の下に式。図 (Mermaid) は言葉が無いときに式を出す
- 生成: 式からコードへの写しは `npm run export:state-machine -- <workspace>` が決まった形で作る (AI が書き写さない)。ai-skills/generate-code/templates/backend/typescript-nestjs/STATE_MACHINE.md「条件の式」

**決めた理由と選ばなかった案** (スキーマの判断は AI に任されている。AGENTS.md の 1):

| 案 | 採否 | 理由 |
|---|---|---|
| A. 遷移に `guardExpression` (文字列の式) を足す。言葉の `guard` は残す | **採用** | 言葉は人が読む説明として残り、式は機械が判定する部分だけを持つ。言葉の一部だけが式で書ける条件 (harbor の「review.mode = human。確認待ちを入れるプロジェクト」) も表せる。既存のデータを変えずに足せる |
| B. `guard` を「文字列か `{ text, expression }`」にする | 不採用 | 既存の読み手 (設計書・図・検索・点検・画面) がすべて形の分かれを扱う必要があり、利点は A と同じ |
| C. スキーマを変えず、処理フローの branch で確かめる (今まで) | 不採用 | 処理フローの無い遷移 (人がボードで動かすだけ・store だけで変わる遷移) では、どこでも確かめない。harbor で 10 件の guard が生成の報告に「確かめる処理が無い」と出ていた |
| D. 参照を `@row` と `@setting` だけにする | 不採用 | harbor の意見 (2026-12-11): 「operator 以上」のような役の条件は `@identity` が要る。版・理由の条件は `@inputs` が要る |
| E. 別の表を読む参照 (`@table.<表>.<列>`) や件数の関数を足す | 不採用 | 結合のキー・問い合わせの形を式に持たせることになり、SQL の工程 (処理フロー) の領分と重なる。store の判定が問い合わせを増やし、ロックの範囲も広がる。処理フローの工程のほうが読みやすく、試験もしやすい |
| F. 判定を `perform` (遷移の入口) でだけ行う | 不採用 | 処理フローの UPDATE は `perform` を通らず store を呼ぶ。store で判定すれば、どの道からも同じ判定が通る |

#### 処理フローを持つ遷移の入力の型 (#1646、スキーマの変更なし)

遷移の入口 `<Name>Transitions.perform(id, from, to, inputs)` が処理フローを呼ぶとき、処理フローの入力を次の 3 つに分ける (`npm run export:state-machine` の `flowInputs[]`。`shared/src/stateMachineGen.ts`)。

- 主キーの入力 (`idInput`): 表の主キーと同じ名前 (`id`) か `<表>Id` (`orders` → `orderId`)。`perform` の `id` で埋める
- 状態に入れる入力 (`toInput`): その処理フローの UPDATE が `SET <状態のカラム> = @inputs.<x>` と書く入力 (harbor の `card-transition` の `to`)。`perform` の `to` で埋める。状態をリテラルで入れる処理フローには無い
- 残り (`callerInputs`): 版 (`version`)・理由など。型 `Omit<Dto, idInput | toInput>` に残り、呼び手が渡す

スキーマに「どの入力が何か」を書く欄を足す案は採らなかった: 主キーと状態のカラムは表から、状態に入れる入力は処理フローの SQL から、決まった形で読める (設計者が二重に書かなくてよい)。読めないとき (主キーの入力が無いなど) は、書き出しの `notes` と生成の報告に出す。

#### 人が起こせる遷移 (`transitions[].manual`。#1636、2026-12-11)

`manual: true` の遷移は、人が画面から起こせる。カンバン (ビュー定義の `kanban`) で、カードを引いて動かせるのはこの印のある遷移だけ ([view-definition.md「カンバン」](view-definition.md))。
オーケストレーター・外の報告・時刻で動く遷移には付けない。印の無い状態遷移を結び付けたカンバンは動かせず、点検が warning で知らせる。

- 画面: 状態遷移の遷移の表の「人が動かす」の印
- 生成: カンバンの設定 (`npm run export:kanban`) が、この印のある遷移だけを動きに入れる。サーバの拒否 (人でない遷移の 403) は、遷移を起こす処理フローが確かめる (harbor の `card-transition` の `agentOnlyTransition`)

選ばなかった案: ビュー定義に動かせる遷移を並べる (同じ決まりを画面ごとに書き写す) / 印が無いときは全部を動かせる (割り当て・報告の遷移まで人が動かせてしまう) / 契機の言葉 (「人が…」) から読む (言葉に頼る判定は壊れやすい)。

### 4.2.2 DB の関数 (`db-function`。#1687、2026-12-11)

複数の処理の SQL が同じ判断を使うとき、PostgreSQL の関数にして共有する。置き場が無いと、手書きの移行に隠れて、点検が引数を確かめられず、設計の画面にも出ず、`prisma db push` の試験の DB にもできない。汎用定義の 1 つの種類にして、一覧・編集の画面・MCP (`list_designs` / `get_design` / `save_design`、`definitionKind: "db-function"`)・保存は、汎用定義の仕組みをそのまま使う。

**対象は PostgreSQL だけ**。ほかの DB は、必要になったら足す (そのため、方言 (`dialect`) の欄は持たない)。

| 欄 (親 schema の任意の項目) | 内容 |
|---|---|
| `name` (必須) | 関数の名前。DB の識別子: 小文字の英数字と `_`、英字で始まる、63 文字まで。PostgreSQL の予約語 (`user`・`select`・`position` など) と、SQL の中の呼び出しとして読めない語 (`update`・`insert`・`delete`・`set`・`if`・`return`・`returns`・`over`・`by`・`join`・`like`・`conflict` など。点検の読み取りが関数と見なさない語) は使えない。ファイル名と一致 |
| `params[]` | 引数の並び。`{ name, type }`。`name` は小文字の英数字と `_` (IN / OUT / INOUT / VARIADIC と予約語は使えない・重複は不可)。`type` は SQL の型の文字列 (`integer` / `text` / `timestamptz` / `uuid` / `numeric(10,2)` / `text[]` / `timestamp with time zone` / `double precision`)。並びが、呼び出しの引数の順 |
| `returns` (必須) | 返りの型の文字列。型・`setof <型>`・`TABLE(名前 型, …)` だけ (`boolean` / `setof record` / `TABLE(id integer, name text)`) |
| `volatility` | `immutable` / `stable` / `volatile`。省略は `volatile` (PostgreSQL と同じ) |
| `language` | `sql` / `plpgsql`。省略は `sql` |
| `body` | 本体の SQL (`$$` の中に入れる文)。文字列 1 つか、行の配列 ([process-flow-runtime-conventions.md 1.6](process-flow-runtime-conventions.md)。読む側は `textOf`) |
| `description` | 説明 (長い文章。1〜2 行の要約は共通の `purpose`) |

型・名前の欄は、書き出す SQL に入る。**文法で検証する**ので、関数の属性や別の引数を紛れ込ませられない (スキーマの `pattern` と書き出し `dbFunctionProblems` が、同じ文法。`shared/src/dbFunction.ts`。食い違いは `dbFunction.test.ts` が止める)。
- 型 = 決まった形だけ。通常 (`識別子(.識別子)[(数[,数])]`)・参照 (`users.id%TYPE`・`public.users.id%TYPE`。表.列 かスキーマ.表.列。`%ROWTYPE` は plpgsql の宣言の中だけで関数の宣言には書けない (PostgreSQL が断る)。表の行の型は表の名前をそのまま書く)・時刻 (`timestamp(3) with time zone`・`time without time zone`)・可変長 (`character varying(20)`・`bit varying(8)`・`national character varying`)・`double precision`・区間 (`interval`・`interval year to month`・`interval day to second(3)`)。どの型も、続けて `[]` を重ねられる。語の重ねがけ (`int with with with`)・語だけ (`precision`・`varying`)・合わない組み合わせ (`int with time zone`) は誤り。トップレベルのカンマ・`DEFAULT`・`STRICT`・`SECURITY`・`SET`・`LANGUAGE`・`;` `'` `"` `$` `-` は入らない (`int STRICT SECURITY DEFINER` も `int, b int` も `int DEFAULT 5` も誤り)
- **表せないもの**: 引用符つきの型名 (`"My Type"`)・引用符つきの列名・大文字の列名 (`TABLE(Id int)`。引用符なしの名前は小文字にそろえられるので、小文字で書く)。必要になったら、文法に足す
- 返りの型 = 型 / `setof` 型 / `TABLE(名前 型, …)` (列の名前は小文字の英数字と `_`・予約語は不可)
- 予約語 = PostgreSQL の「予約」と「列名のみ」の語 (`pg_get_keywords()` の R・C) に、IN / OUT / INOUT / VARIADIC を足したもの。引用符で囲んで通す直し方はしない (呼ぶ SQL がすべて引用符つきになるため)。関数の名前には、これに加えて、予約語ではないが点検の呼び出しの読み取りが関数と見なさない語 (`update`・`insert`・`join`・`like` など。引数の名前には使える) も使えない。スキーマ・書き出し・画面の新規作成の 3 か所が、同じ語の一覧で断る

**点検** (`designer__check_design`。`shared/src/analysis/genericChecks.ts`・呼び出しの読み取りは `shared/src/dbFunction.ts`):

- 呼び出しの引数の数 (**エラー**): 処理フローの dbAccess の `sql` (`textOf` で読む) の中の関数呼び出し `名前(…)` のうち、名前が db-function と一致するものの引数の数を、定義の `params` の数と照らす。数が違えばエラー (指摘は処理フローに付き、工程の id が分かる)。
  - 数えるのはトップレベルのカンマだけ。`()` `[]`・文字列 (`'…'`・`$$…$$`)・コメントの中のカンマは数えない。引数が空なら 0
  - スキーマ修飾 (`public.名前(…)`) は、最後の名前で照らす。引用符なしの名前は小文字にそろえて照らす
  - **トリガーの関数** (返りが `trigger` / `event_trigger`) は、引数の数を照らさない。テーブルのトリガーの `EXECUTE FUNCTION 名前(引数)` の引数は、`TG_ARGV` に入る文字列で、宣言した引数とは関係ないため。逆に、処理フローの SQL・関数の本体・CHECK 式・既定値・ビュー定義など、**トリガーの外から呼んでいたら error** (PostgreSQL も断る)
  - **定義に無い名前は知らせない** (組み込みの関数と区別できないため)。`INSERT INTO 名前 (カラム, …)` の表名と、`IN (` `VALUES (` など関数でない語は、呼び出しに数えない
  - 別の db-function の本体 (**自分自身の再帰も**)・テーブルのトリガー (本体と WHEN 句)・CHECK 制約の式・列の既定値 (`defaultValue` と `defaults[]`)・ビュー定義の query の SQL の中の呼び出しも、同じに照らす
  - 既定値つきの引数・可変長の引数 (`VARIADIC`) は、まだ表せない (引数は全部必須として数える)
  - **読み取りの限り**: `AS` を省いた別名の列名 (`FROM t h (a, b)`) は、呼び出しと見分けられない (定義と同じ名前の別名を付けたときだけ誤って数える。`AS h (a, b)` と書けば数えない)。文字列・コメント・`$$` の中は読まない。動的 SQL (plpgsql の `EXECUTE '…'`) の中の呼び出しは、文字列なので読まない
- 引数の名前の重複 (**エラー**。PostgreSQL で作れない)
- 同じ名前の関数が 2 つ (**エラー**): 名前は小文字にそろえて比べる。PostgreSQL は引数の違う同名の関数 (オーバーロード) を許すが、**いまは許さない** (呼び出しの引数の数だけでは、どの関数か決まらないため。必要になったら、型で照らす形に広げる)
- 本体が空 (**警告**)
- 未使用 (設計の分析の「未使用」): どの処理フローの SQL・別の関数の本体・テーブルのトリガー / CHECK 式 / 列の既定値・ビュー定義の query からも呼ばれない関数 (自分自身の再帰だけでは使われているとは数えない)。呼ばれていれば出さない。**返りが `trigger` の関数は出さない** (テーブルの `CREATE TRIGGER` から呼ぶため)。影響分析にも、SQL から呼ぶ処理フロー・テーブル・ビュー定義が、つながりとして出る (ビュー定義は「関数を呼ぶ側」としてだけ載る)
  - **読めないもの**: DB ビュー (`view`)・シーケンスの SQL は、設計書の入力に無いので読めない。そこからだけ呼ばれる関数は、未使用に出る (消す前に、画面の検索 (`designer__search_design`) で確かめる)

**名前の変更と参照元**: 汎用定義は `designer__rename_entity` / `designer__find_references` の対象外 (画面・テーブル・処理フロー・シーケンス・ビュー・ビュー定義・ページレイアウトだけ)。**関数の名前を変えても、SQL の中の呼び出しは直らない**。呼び出しの名前が定義と合わなくなると、その呼び出しは「定義に無い名前」になり、**点検は黙る** (組み込みの関数と区別できないため)。名前を変えるときは、先に `designer__analyze_design` の影響分析 (関数 → 呼ぶ処理フロー・テーブル) で参照元を見て、SQL の呼び出しを手で直す。関数を消す・名前を変えたあと、実行のときに「function does not exist」で初めて分かる、という失敗が起こりうる。

**画面**: 汎用定義の一覧から「DB の関数」を選んで新規作成する (名前は小文字の英数字と `_`)。編集画面に、引数の表 (名前と型・足す・消す・上へ・下へ)・返りの型・印・言語の選択・本体 (複数行の欄。書かれた形 = 文字列か行の配列を保つ)・説明が出る (`KindSections.tsx`)。設計書は「DB の関数」の章。設計全体の検索 (`designer__search_design`) は、本体 (`body`) も探す。

**書き出し**: `npm run export:db-functions -- <workspace> [--out <file>] [--name <名前>]`。名前の順に、1 つの関数を 1 つの文にする。

```sql
CREATE OR REPLACE FUNCTION get_stock(p_item_id integer, p_at timestamptz) RETURNS integer LANGUAGE sql STABLE AS $$
SELECT …
$$;
```

並びは、**呼ばれる側が先** (独立なものは名前の順。循環は名前の順)。先頭に `SET check_function_bodies = false;` を出す (pg_dump と同じ。sql 言語の関数の本体は、作るときに検査されず、呼ぶときに決まる)。本体に `$$` が含まれるときは、ぶつからない区切り (`$fn$`、それも含まれるなら `$fn1$` …) にする。閉じる区切りの前には改行を入れる。書き出せない関数 (名前・型・予約語・印・言語の誤り・本体が空・同じ名前・引数の名前の重複・関数どうしの呼び出しの引数の数の食い違い) や、`--name` の誤り (値が無い・無い名前) があれば、理由を出して何も書かない (終了コード 1)。
書き出した SQL は、実際の PostgreSQL (PGlite) に流して、作れて呼べることを確かめている (`shared/src/dbFunction.pglite.test.ts`)。
`CREATE OR REPLACE` は、返りの型と引数の名前を変えられず、**引数の数・型を変えると別の関数 (オーバーロード) が増えて、古い関数が残る**。変えるときは移行で、**前の型の並びで** `DROP FUNCTION IF EXISTS 名前(前の型, …)` してから作る。書き出した SQL は、git に載る固定の場所 `prisma/db-functions.sql` に置く。移行に入れる手順と、`prisma db push` の試験の DB への流し込み (push のあと・初期データの前) は、[ai-skills/generate-code/SKILL.md](../../ai-skills/generate-code/SKILL.md) の「DB の関数」。

**決めた理由と、選ばなかった案** (schema は AI が決める: [schema-governance.md](schema-governance.md)。依頼元 harbor のカード 273、ISSUE #1687)

| 案 | 結果 | 理由 |
|---|---|---|
| A. 汎用定義の 1 つの種類 `db-function` | **採用** | 一覧・編集の画面・MCP・保存・点検の入口・設計書・未使用の検出が、汎用定義のものをそのまま使える。業務の設計で表せる (既存の拡張機構 = 汎用定義の種類) ので、置き場は足さない |
| B. 新しい置き場 `harmony/db-functions/` | 不採用 | 画面の一覧・編集・MCP の tool (`list_designs` など)・保存・検索・バックアップの置き場を、新しい種類として作り直すことになる。得るものは名前だけ。(名前の変更・参照元の検索は、汎用定義の種類のままでも対象外なので、置き場を分けても得るものにならない) |
| C. テーブル定義に持たせる | 不採用 | 関数は表に属さない (複数の表・処理から呼ぶ)。表を消すと関数が消える形になる |
| D. 本体を別ファイルの `.sql` にする | 不採用 | 設計データが 2 か所に分かれ、保存・検索・版・点検・書き出しがそれぞれ 2 つのファイルを読むことになる。長い SQL の差分と衝突は、行の配列 (`body`) で足りる |
| E. `dialect` の欄を持つ | 不採用 | いまは PostgreSQL だけ。使わない欄を先に足さない (必要になったら足す) |
| F. 同名のオーバーロードを許し、型で照らす | 保留 | 式の型を SQL から読むのは、点検の範囲を超える。いまは同じ名前を 2 つ持てないことにして、引数の数で照らす |

### 4.2.3 見た目の決めごと (`design-tokens`。#1859、2027-01-02)

画面ごとに色や px を書かず、プロジェクトに 1 つの「見た目の決めごと」を置く。画面デザイナの見本 (紙面)・設計書・生成の指示書・作るコードが、ここを読む。**1 か所を変えると、全部の画面の見本と、作ったコードの見た目が変わる** (作るコードは、ここから書き出した CSS の変数で受け、色を直書きしない)。一覧・編集の画面・MCP (`list_designs` / `get_design` / `save_design`、`definitionKind: "design-tokens"`)・保存は、汎用定義の仕組みをそのまま使う。

**足す欄はすべて省ける**。決めごとが無いプロジェクトは、今までの見た目・今までの指示書のまま (紙面の変数の既定の値は、今までの値と同じ)。

| 欄 (親 schema の任意の項目) | 内容 |
|---|---|
| `colors` | 色の役割 → `{ light (必須), dark, description }`。色は `#rrggbb`。標準の役割は `background` (画面の地)・`surface` (カード・一覧の地)・`text`・`textMuted`・`border`・`primary`・`onPrimary`・`danger`・`onDanger`・`warning`・`success`・`focus`。役割の名前は英小文字で始まる英数字 (`^[a-z][A-Za-z0-9]*$`)。標準にない役割 (例 `dangerSoft`) も書け、作るコードの変数 (`--color-danger-soft`) になる (紙面の見本は使わない)。書かない役割は既定の値。`dark` を書かない役割は、暗い配色でも明るい色のまま |
| `fontFamily` | 字の形 (CSS の font-family の値。`; { } < > \ / *` と改行は書けない。引用符は閉じる。書き出す CSS の注記や宣言を壊さないため) |
| `typeScale` | 字の大きさの段 (px): `small` / `body` / `h3` / `h2` / `h1` |
| `spacing` | 余白の段 (px): `xs` / `sm` / `md` / `lg` / `xl` |
| `radius` | 角の丸み (px): `small` / `medium` / `large` |
| `touchTarget.minSize` | 押せる部品の最小の大きさ (px。16〜96) |
| `pressed` | 押した反応: `effect` (`darken` / `opacity` / `scale` / `none`)・`durationMs` (0〜1000) |

- **紙面 (画面デザイナの見本)**: 決めごとがあれば、紙面の変数 (`--pv-*`) を上書きする (`designTokensPreviewVars`)。紙面の「表示」の「配色」で、明るい / 暗いを切り替える (暗いは、決めごとに暗い色を書いたときだけ選べる。保存しない)。明るい配色は書いた役割だけを上書きし (今までの見た目を保つ)、暗い配色は全部の標準の役割を作るコードと同じ値 (書いていない役割は既定の暗い色) で描く (地だけ暗く文字は暗いまま、にならないように)。押した反応・押せる大きさ・角・字の大きさの段も紙面に効く
- **設計書**: 「見た目の決めごと」の章 (色の見本つきの表。書いていない値は「既定」の印。字の大きさ・余白・角は段ごと)
- **生成の指示書** (`designer__get_generation_brief` の画面): 決めごとがあるプロジェクトだけ「見た目の決めごと」の節 (変数の名前と値・書き出しの命令・使う class)。無いプロジェクトの指示書は変わらない
- **書き出し**: `npm run export:design-tokens -- <ワークスペース> [--format css|tailwind] [--out <file>]`。css は `:root` の変数 (`--color-*` `--font-family` `--font-size-*` `--space-*` `--radius-*` `--touch-min` `--pressed-duration`)・暗い配色 (`prefers-color-scheme: dark` と `<html data-theme="dark">`。`data-theme="light"` で明るいに固定)・`.touch-target` / `.pressable`・`:focus-visible`。tailwind は `theme.extend` の module (`bg-primary` `text-text-muted` `rounded-medium` `p-md` `min-h-touch` など)。作ったコードの直書きの色は `npm run check:hardcoded-colors -- <dir>` で数える (注記・変数・変数の予備の値 `var(--x, #hex)`・4 桁の数字だけの `#1234` は数えない。3 桁・6 桁の数字だけの `#123` は色としてよく使うので数える)。書き出すファイルの注記には、決めごとの名前が英数字の形のときだけ名前を書く (注記を閉じる文字で、コードが紛れ込まないように)
- **点検** (`design-tokens`。`shared/src/designTokens.ts` の `designTokensProblems`): 決めごとが 2 つ以上 (名前の順の最初だけ使う)・色の形の誤り・役割の名前の誤り・暗い配色を一部の役割だけに書いた・文字と地の明るさの比が 4.5 未満 (書いた役割の組だけ。WCAG 2.x AA)・押せる大きさが 24px 未満 (warning。WCAG 2.2 の 2.5.8)・44px 未満 (info)・標準にない役割 (info)
- **前の版で開いたとき** (この種類を知らない版): 点検に `schema-generic-kind` の warning が 1 件出るだけで、開く・保存は止まらない。汎用定義の一覧には出ない (ファイルはそのまま残る)。試した結果は課題 #1859 に書いた

選ばなかった案と理由:

| 案 | 判断 | 理由 |
|---|---|---|
| A. 汎用定義の 1 つの種類 `design-tokens` | **採用** | 一覧・編集の画面・MCP・保存・点検の入口・設計書が、汎用定義のものをそのまま使える。既存の拡張機構 (汎用定義の種類) で表せるので、置き場は足さない (AGENTS.md の 1) |
| B. `harmony.json` の `techStack.designer` に色を持つ | 不採用 | 技術スタックは「何で作るか」の決めごとで、見た目の値の置き場ではない。画面の一覧・編集・点検・版の比べ・設計書の章を別に作ることになる |
| C. 規約 (conventions) のカタログに置く | 不採用 | 規約は `@conv.*` で式から読む文字・数の値で、明るい / 暗いの組や段の形を持てない。紙面と書き出しが読むには形が緩すぎる |
| D. 画面ごとに色・px を持つ (部品の `props.color` など) | 不採用 | 画面ごとに値が散り、1 か所で変えられない。原本に描き方を持たない原則 (screen-layout.md §2.2 の 3) に反する |
| E. W3C Design Tokens の形式 (`$value` / `$type` の入れ子) をそのまま持つ | 不採用 | 入れ子が深く、画面の表で編集しにくい。点検・紙面が読む形に毎回直すことになる。必要になれば書き出しの形式を足す |
| F. 役割を固定して、標準にない役割を書けないようにする | 不採用 | 業務ごとに要る役割 (支出・収入の薄い地など) があり、書けないと作ったコードで直書きが戻る。標準にない役割は書けるが、紙面の見本は使わないことを点検 (info) で知らせる |
| G. 決めごとが無いときも、指示書に既定の値の節を出す | 不採用 | 前の設計の指示書が変わる (課題の「前の設計は今までどおり」に反する)。決めごとを書いたプロジェクトだけに出す |

### 4.3 既存仕様との関係

| 既存 spec | 関係 |
|---|---|
| `docs/spec/process-flow-extensions.md` | extensions namespace を catalog 種別の格納先として使う検討余地あり |
| `docs/spec/page-layout.md` | PageLayout = ページ全体の骨格、再利用 UI 部品は Gadget (§3.6 参照) |
| `docs/spec/process-flow-sla.md` | SLA / Timeout 宣言は `runtime-policy` の subset として位置付け可能 |
| `docs/spec/process-flow-tier-c.md` | circuitBreaker / bulkhead / health / readiness も `runtime-policy` 系 |
| `docs/spec/process-flow-workflow.md` | WorkflowPattern は `component-definition` ではなく既存 first-class 維持 |

### 4.4 schema governance との関係

本 layer の schema 追加は **`docs/spec/schema-governance.md`** の対象 (= 設計者承認必須)。本ドラフトは整理段階であり、schema 切り出しは別 ISSUE で段階的に実施する。

### 4.5 GenericDefinition と EntityMeta の関係 / maturity 不採用の理由

GenericDefinition は他リソース (ProcessFlow / Screen / Table) と性質が根本的に異なるため、
EntityMeta (`id: EntityId`, `uuid: Uuid`, `createdAt`, `updatedAt`, `maturity`) を採用しない。
`kind` + `name` を identifier とし、設計者が手で命名・参照する「定義語彙」として扱う。

| 観点 | 業務リソース実体 (ProcessFlow / Screen / Table) | GenericDefinition |
|---|---|---|
| 役割 | 業務システムの実体 | 定義語彙 / 参照カタログ |
| identifier | `id: EntityId` (human-readable) + `uuid: Uuid` (immutable) | `kind + name` (human-readable) |
| EntityMeta | 採用 | 不採用 |
| 自然な進化モデル | draft → provisional → committed (制作進行) | stable ↔ experimental ↔ deprecated (lifecycle) |

このため `draft-state-policy.md` §2.5 「成熟度表示は必須」は GenericDefinition には適用しない
(§2.5 自体で例外化済)。

将来 lifecycle 管理 (例: `status: stable / experimental / deprecated`) が業務上必要になった時点で、
別 ISSUE を起票し設計者承認の上で C 案として field を追加する。本 RFC 段階では YAGNI に従い導入しない。

---

## 5. Layer 3 — AI 向け変換マニュアル + 生成 importer

**方針 (Q7-Q11 決定)**: Harmony 側に固定 importer ツールは持たない。MD は project 構造がバラバラなので、**AI 向けマニュアル** を一次成果物として整備し、AI がそれを読みつつ (a) 1 回限り変換 or (b) project 専用 importer 生成 のいずれかで対応する。

### 5.1 責務分担

| 担当 | 持ち物 |
|---|---|
| **Harmony 側** | AI 向け変換マニュアル ([`conversion-guideline-for-ai.md`](conversion-guideline-for-ai.md)) / catalog 8 kind の共通メタモデル / audit / warning 規範 / TS scaffold テンプレ / 既知落とし穴集約 / (option) project profile JSON 推奨フォーマット |
| **Project 側** | 自由形式の Markdown 設計書 + (optional) `import-project-profile.json` |
| **AI** | マニュアル参照しつつ 1 回限り変換 or `scripts/import/*.ts` 生成 |

### 5.2 提供形態 (Q10 決定)

`docs/spec/` + `ai-skills/` の両方:

- **[`docs/spec/conversion-guideline-for-ai.md`](conversion-guideline-for-ai.md)** — 一次ソース。人間と AI 両方が読む詳細マニュアル
- **[`ai-skills/import-md/SKILL.md`](../../ai-skills/import-md/SKILL.md)** — 起動点 (`/import-md <project>` で発火 or auto-trigger キーワード "Markdown 設計書" "Harmony JSON 変換")。中身は spec への誘導

### 5.3 マニュアルに含める要素 (Q9 = 全部入り)

[`conversion-guideline-for-ai.md`](conversion-guideline-for-ai.md) に集約:

1. **§1 出力先 Harmony JSON の全体構造** — 既存 entity 一覧 + Generic Definition Catalog 8 kind の配置
2. **§2 入力 MD の archetype 10 種類** — 判定アルゴリズム (file name → 見出し → 表ヘッダ)
3. **§3 archetype 別 落とし方ガイド** — before/after pair を 7 archetype 分掲載
4. **§4 Generic Definition Catalog の共通メタモデル**
5. **§5 audit / warning 規範** — 12 種の warning kind + audit summary 形式
6. **§6 パターン (A) 1 回限り変換 の進め方** — 10 step フロー
7. **§7 パターン (B) Importer 生成 の進め方** — TS scaffold + Step 別 純TS/AI 補完区分
8. **§8 既知落とし穴 (memory 集約)** — ProcessFlow / ScreenItem / SQL / silent pass 等
9. **§9 Decision flowchart** — (A) vs (B) 判定
10. **§10 変換完了判定基準**
11. **§11 関連 spec / memory リンク**

### 5.4 Project Profile schema (optional)

profile は **optional** (project が継続変換するなら使う、1 回限りなら不要)。

- 推奨 schema: [`schemas/import-project-profile.v1.schema.json`](../../schemas/import-project-profile.v1.schema.json)
- サンプル: [`examples/retail/import-project-profile.json`](../../examples/retail/import-project-profile.json)
- 14 セクション構造の詳細は [`conversion-guideline-for-ai.md` §7.3](conversion-guideline-for-ai.md)

profile を使うと §7.1 の各 step に project 固有ルールを注入できる。profile を使わない場合、AI が毎回マニュアルを参照しつつ判断する。

### 5.5 importer 生成の物理配置

AI が生成する project 専用 importer は `<project>/scripts/import/*.ts` に配置。詳細スキャフォールドは [`conversion-guideline-for-ai.md` §7.2](conversion-guideline-for-ai.md)。

---

## 6. 設計指針 (本 ISSUE §設計指針 を統合)

1. **具体クラス定義の再現を目的にしない** — 言語非依存の設計意味を保持する
2. **例外は「クラス本体」より「意味と契約」を優先する** — semantic kind / recoverable / handling 方針が中核
3. **DTO / Result / Utility も「責務」が本体** — 名前そのものではなく purpose / responsibilities が一次情報
4. **既存 entity で済むものは無理に新 entity 化しない** — Layer 1 で吸収、Layer 2 は最後手段
5. **AI 補完を前提にしてよいが、境界は明示する** — 設計書で保持: 意味/責務/契約/制約/UI 振る舞い、AI に委ねる: 具体クラス形/フレームワーク記法
6. **専用 schema 追加の前に generic definition を親概念にする** — `exceptionCatalog` / `classCatalog` を細かく切るより、上位の generic definition + profile / view で対応

---

## 7. 既存 framework research との突合

`project_framework_research_2026_04_25.md` (memory) の追加仕様 19 項目との overlap を整理:

| #1060 提案 | framework-research 19 項目 | 統合方針 |
|---|---|---|
| `application-rule` (認証認可 / ログ / 監査 / 例外変換) | #1 ログ/監査ステップ, #2 RBAC | 一部重複 — `application-rule` は横断ポリシー、ProcessFlow `LogStep`/`AuditStep` は flow 内の個別行為。両立可 |
| `exception-type` Catalog | (なし) | **新規**。framework-research に欠けていた領域 |
| `runtime-policy` (retry / timeout / circuit breaker / cache) | #5 SLA/Timeout, #13 Circuit Breaker/Bulkhead | **既に spec 化済** (`process-flow-sla.md` / `process-flow-tier-c.md`) — 横断適用ポリシーの kind を catalog に追加する形で吸収。#1068 で kind 別 schema 追加済 (parent + kind const のみ)、SLA / Tier-C の現行 inline 宣言形式は本 PR では変更せず、catalog 化への移管は別 ISSUE で検討予定 |
| `data-contract` (DTO / Form / Result / ViewModel) | (なし、Domain は近い) | **新規**。GeneXus の Domain は型+制約だが、本提案の data-contract は契約 (層間 IO) を含む |
| `domain-type` | Priority 2-#4 Domain 概念 (GeneXus) | **重複** — 統合して 1 つの Catalog kind とする |
| `ui-behavior` Catalog | (なし) | **新規**。設計書に頻出する dirty check / dialog / datepicker 等の formal 化 |
| `ui-fragment` | (なし、PageLayout は別) | **#1436 で廃止**。Gadget / custom block に移行 |
| `component-definition` | (なし) | **新規**。共有 service / mapper / validator の責務分離 |
| ScreenItem binding 構造化 | Tier D-#18 ScreenItem 派生値 (Formula) | 別観点 — binding 構造化と Formula は併存可 |
| ScreenItemEvent UI effects | (なし) | **新規** |
| Importer 手順書 + Project Profile | (なし) | **新規**。framework-research は schema 拡張側、本提案は取り込み runtime 側 |

**統合判断**: framework-research 19 項目と #1060 提案は **大半が直交**。重複は `domain-type` ↔ Priority 2-#4 Domain の 1 件のみで、これは 1 つの catalog kind に統合する。

---

## 8. 実装優先度 (Q4 確定: 親 schema 優先 / 依存順)

P0 内部の切り出し順序は **下層が上層に依存しない依存順** (Q4 決定):

### P0 (最優先、依存順)

1. **Generic Definition 親 schema** (Layer 2 §4.1) — kind / name / fields / relations / mappingHints の共通メタモデル
2. **`data-contract` / `domain-type` catalog** (Layer 2) — 親 schema を継承
3. **ScreenItem binding 拡張** (Layer 1 §3.1) — `data-contract` への `$ref` を使う
4. **ScreenItemEvent UI effects** (Layer 1 §3.2) — UI ローカル効果の formal 化

各ステップは下位の schema が確定してから上位を切り出すことで、後戻りを防ぐ。

### P1

5. ✅ ProcessFlow `componentCall` step + `component-definition` (Layer 1 §3.3 + Layer 2) — **#1066 で AJV gate 対象化済**
6. ✅ `exception-type` catalog + ProcessFlow error semantics 拡張 (Layer 1 §3.4 + Layer 2) — **#1066 で AJV gate 対象化済**
7. `ui-fragment` catalog + `screen.fragments` 参照 (Layer 1 §3.6 + Layer 2)

### P2

8. `application-rule` / `runtime-policy` / `ui-behavior` catalog 完全実装 (Layer 2)
9. `mappingHints` (free-form object, Q6 確定) と各 techStack codegen 連携 (`/generate-code` skill 拡張)
10. AI 向け変換マニュアル ([`conversion-guideline-for-ai.md`](conversion-guideline-for-ai.md)) の継続更新 (新 archetype / 新 warning / 新落とし穴の追加)

---

## 9. 期待する成果

- 設計書として保持すべき情報と、AI に委ねる実装詳細を **設計レベルで分離** できる
- 実装言語が Java / TypeScript / Python でも共通の設計資産として再利用可能
- AI コード生成時に、Markdown 原文依存を減らし Harmony JSON から一貫生成しやすくなる
- 既存 JSON の説明文埋め込みを減らし、機械利用性を上げる
- 将来的に専用 schema (exception-only / class-only など) を増やす場合も、本 layer を親概念として据えられる

---

## 10. 受け入れ条件 (本 ISSUE §受け入れ条件)

- ☑ 既存の `screen` / `processFlow` / `table` / `viewDefinition` で表現しづらい設計情報を分類できること
- ☑ 画面 binding / UI behavior / reusable contract / exception semantics の少なくとも 4 領域で、現行の欠落点と拡張方針を定義できること (§3 / §4)
- ☑ 例外定義 / 汎用クラス定義 / アプリケーション設定 / UI 振る舞いの少なくとも 4 類型を Generic Definition Catalog 上で表現できること (§4.2)
- ☑ 実装言語固有の構文に閉じないこと (§6 設計指針 §1, §6)
- ☑ 「必須設計情報」と「AI 補完可の実装詳細」の境界をガイドとして定義すること (§6 設計指針 §5)

---

## 11. 解消済 Open Questions (Q1-Q11 ISSUE #1060 discussion 2026-05-13)

| # | 論点 | 決定 |
|---|---|---|
| Q1 | catalog 配置 | 独立ディレクトリ `examples/<project>/<dataDir>/generic-definitions/<kind>/*.json` を切る |
| Q2 | PageLayout vs ui-fragment 境界 | Page-level vs Component-level で切る (PageLayout = 骨格、ui-fragment = 部品) |
| Q3 | process-flow-extensions との統合 | 両者独立、ProcessFlow から `$ref` で generic-definitions を参照 |
| Q4 | P0 schema 切り出し順序 | 親 schema → data-contract/domain-type → ScreenItem binding → Event UI effects |
| Q5 | import-procedure.md 独立性 | conversion-guideline-for-ai.md (AI 向けマニュアル) に統合、独立 spec 廃止 |
| Q6 | mappingHints 標準形 | free-form object (techStack 別キー、中身は AI 解釈) |
| Q7-Q8 | Importer 必要性 / Layer 3 形態 | AI 向けマニュアル型に転換。Harmony 側に固定 importer 持たず、AI がマニュアル参照しつつ 1 回限り変換 or project 専用 importer 生成 |
| Q9 | マニュアルに含める要素 | 全部入り (entity 構造 / archetype ガイド / audit / TS scaffold / profile テンプレ / 既知落とし穴 / decision flowchart) |
| Q10 | マニュアル配置 | `docs/spec/conversion-guideline-for-ai.md` + `ai-skills/import-md/SKILL.md` 両方 |
| Q11 | 既生成物 (import-procedure / RFC schema / sample profile) | マニュアルの中に再利用、profile schema と sample は optional フォーマットとして保持 |

---

## 12. 後続作業 (子 ISSUE 起票計画)

本ドラフト確定後、`#1060` を親メタ ISSUE として扱い、以下を **本 PR merge と同タイミングで一括起票** する。AGENTS.md 鉄則 0 (放置禁止) + 鉄則 1 (本 PR 吸収優先) を遵守するため、本 PR 内では「将来化」を許容しない:

| 順 | 作業 | 対応箇所 | 起票方針 | 起票済 ISSUE |
|---|---|---|---|---|
| 1 | Generic Definition 親 schema 切り出し | `schemas/v3/generic-definition.v3.schema.json` (新設) | 単独 ISSUE (子 1)、本 PR merge と同時起票 | 子 1 → #1063 |
| 2 | data-contract / domain-type catalog schema | `schemas/v3/generic-definitions/data-contract.v3.schema.json` 等 | 単独 ISSUE (子 2)、子 1 完了後着手 | 子 2 → #1064 |
| 3 | ScreenItem `binding` 構造化拡張 | `schemas/v3/screen-item.v3.schema.json` 変更 | 単独 ISSUE (子 3)、子 2 完了後着手 | 子 3 → #1065 |
| 4 | ScreenItemEvent `effects[]` 拡張 | 同 schema 変更 | 子 3 と統合 (同 schema / 同画面項目領域、鉄則 3 同根統合) | (子 3 に統合) |
| 5 | ProcessFlow `componentCall` step kind + component-definition + DB step `dbQuery/Insert/Update` 細分化検討 (→ 細分化は採用しないと決定) | `schemas/v3/process-flow.v3.schema.json` 変更 | 単独 ISSUE (子 4)、子 2 完了後着手 | 子 4 → #1066 **完了済 (本 PR でマージ)** |
| 6 | exception-type catalog + ProcessFlow error semantics 拡張 | 同上 + catalog 新設 | 子 4 と統合 (同 schema / error 領域、鉄則 3) | (子 4 に統合) **完了済 (#1066)** |
| 7 | ui-fragment catalog + `screen.fragments[]` | `schemas/v3/screen.v3.schema.json` 変更 + catalog 新設 | 単独 ISSUE (子 5)、子 2 完了後着手 | 子 5 → #1067 **完了済 (本 PR でマージ)** |
| 8 | application-rule / runtime-policy / ui-behavior catalog | catalog 各 schema 新設 | 単独 ISSUE (子 6)、子 2 完了後着手 | 子 6 → #1068 **完了済 (本 PR でマージ)** |
| 9 | UI 側の表示・編集対応 (新規 catalog 種別ごとの ListView / Editor) | frontend | 単独 ISSUE (子 7)、子 2-6 完了後着手 | 子 7 → #1069 |
| 10 | conversion-guideline-for-ai.md 継続更新 (新 archetype / 新 warning / 新落とし穴) | docs | 本 PR では起票せず、運用継続タスクとして親 ISSUE #1060 にチェックリスト化 | (親 #1060 で管理) |

**統合後の子 ISSUE 数**: 7 件 (子 1-7) + 親メタ #1060 で運用継続項目 (#10) を管理。

**起票運用** (AGENTS 鉄則 0 を放置不能にする gate):

- 本 PR の **PR description に「Pre-merge checklist」を明記** し、その checklist には以下が含まれる:
  - [ ] 子 ISSUE 1-7 の draft body を本 PR description 末尾に貼った
  - [ ] merge 実施者は merge 直前 (同一作業セッション内) に `gh issue create` で全 7 件を起票
  - [ ] 各起票 ISSUE 番号を本 spec §12 表に追記 (`子 N → #YYYY` 形式)
  - [ ] 子 1-7 のいずれかが起票不能なら **merge しない** (放置を物理的に発生させない)
- 後追い起票 (merge 後に「後でやる」) は鉄則 0 違反として禁止
- 個別 ISSUE 番号確定後、本 spec §12 を編集して `子 1 → #YYYY` のように back-fill する

各作業の schema 変更は schema governance に従い、起票時点で設計者承認を取る。

### 子 ISSUE 1-7 の draft body

本 PR description 末尾に同内容を貼り、merge 時にそのまま `gh issue create --body-file` できる状態にする。

(本 spec ではテンプレ参照: 各子は `## 背景` / `## 受け入れ条件` / `## 親メタ #1060 とのリンク` を最低含む。具体 body は merge 時に PR description から起票するもので、spec 内には冗長に複製しない。)
