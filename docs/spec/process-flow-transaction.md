---
description: "TransactionScopeStep (複数 DB 操作を 1 TX でまとめる meta-step、v3 で TX 表現一本化、旧 txBoundary は #1221 で廃止)"
status: current
category: process-flow
---

# Process Flow — Transaction Scope (`TransactionScopeStep`)

ISSUE: #415 / 親 #396 (Power Platform Changeset / EF Core TransactionScope 由来)
**改訂日: 2026-12-11 (#1686 で commonProcess と取引の決まり・アクションの `transaction: "mandatory"` を §2.2 に追加。旧: 2026-04-28 #539 で v3 反映)**

複数 DB 操作を atomic な TX 単位でラップする meta-step。「注文登録 + 在庫減算」のように、一連の DB 書き込みを「全部成功するか、何も無かったかにする」のを宣言的に表現する。一次成果物は `schemas/v3/process-flow.v3.schema.json` の `TransactionScopeStep` ($defs)。

## §1 動機

業務システムでは「複数の DB 操作を 1 TX でまとめる」が頻出。例:

- 注文登録: `orders` INSERT + `order_items` INSERT + `inventory` UPDATE
- 残高振替: `accounts` UPDATE × 2 (引落+入金)
- ユーザー削除: 関連テーブル群の cascade UPDATE

v3 では TX 表現は `TransactionScopeStep` に一本化されている (旧 `StepBaseProps.txBoundary` / `transactional` フィールドは #1221 で廃止)。範囲は `steps[]` 配列で構造的に明示し、AI / 実装側はこれを 1 まとまりで TX として扱う。

旧 `txBoundary` の平坦モデル (同一 `txId` の step 群が 1 TX) に対する利点:

- 範囲が `steps[]` で構造的に明示され、step を移動・複製した時に整合性が崩れない
- ネストが表現できる (`propagation` で挙動制御)
- `onCommit` / `onRollback` を明示できる

## §2 スキーマ

```jsonc
{
  "id": "tx-001",
  "kind": "transactionScope",                          // v3: type → kind
  "description": "注文登録 + 在庫減算",
  "isolationLevel": "READ_COMMITTED",                  // optional・既定 "READ_COMMITTED"
  "propagation": "REQUIRED",                           // optional・既定 "REQUIRED"
  "timeoutMs": 5000,                                   // optional
  "rollbackOn": ["VALIDATION", "STOCK_SHORTAGE"],      // optional・context.catalogs.errors のキー参照
  "steps": [ /* TX 内で実行する step 列 */ ],
  "onCommit": [ /* commit 後の追加処理、optional */ ],
  "onRollback": [ /* rollback 後の補償処理、optional */ ]
}
```

`steps[]` 内には任意の Step を再帰的に置ける (LoopStep / BranchStep / 別の TransactionScopeStep もネスト可)。

### §2.1 `isolationLevel`

| 値 | 意味 |
|---|---|
| `READ_COMMITTED` (既定) | commit 済データのみ可視。phantom read / non-repeatable read を許容 |
| `REPEATABLE_READ` | 同一 TX 内で同じ行を再読すると常に同じ結果 (phantom は許容) |
| `SERIALIZABLE` | 直列実行と等価。phantom read も防止 (実装で blocking / abort のいずれか) |

選定指針: 業務系 DB 書込は通常 `READ_COMMITTED` で十分。在庫引当・残高振替など **「同じ行を読んで条件付き書込」** をする TX は `REPEATABLE_READ` 以上 (または `affectedRowsCheck` による楽観ロックで補完) を推奨。

### §2.2 `propagation`

Spring `@Transactional` / EF Core `TransactionScopeOption` 由来。既存 TX が呼び出し側にある場合の挙動を制御:

| 値 | 既存 TX が無い場合 | 既存 TX がある場合 |
|---|---|---|
| `REQUIRED` (既定) | 新規 TX 開始 | 既存 TX に参加 (内側の rollback は外側にも波及) |
| `REQUIRES_NEW` | 新規 TX 開始 | 既存 TX を一時停止し、新規 TX を独立に開始/commit (内側の結果は外側に影響しない) |
| `NESTED` | 新規 TX 開始 | 既存 TX 内で savepoint を作る (内側だけ部分 rollback 可能) |

選定指針: 大半は `REQUIRED`。**監査ログ・通知記録など「呼び元 TX とは独立に必ず残したい」処理**は `REQUIRES_NEW`。**try-catch で部分 rollback したい**場合は `NESTED`。

#### 共通処理 (`commonProcess`) と取引 (#1686)

`transactionScope` の `steps[]` の中の `commonProcess` が呼ぶ処理フローは、**呼び元の取引の中で、同じ接続で動く**。

- **呼ぶ先の `dbAccess` は、既定で呼び元の取引に入る** (`REQUIRED`)。呼ぶ先が失敗して rollback すれば、呼び元の書き込みも戻る。呼び元の `transactionScope` が rollback すれば、呼ぶ先の書き込みも戻る
- **呼ぶ先の中に `transactionScope` があれば、その `propagation` に従う** (`REQUIRED` なら呼び元の取引に参加、`REQUIRES_NEW` なら呼び元を一時停止して独立に commit、`NESTED` なら savepoint)。呼ぶ先に `transactionScope` が無ければ、上の既定どおり呼び元の取引に入る
- **呼び元が取引の外 (どの `transactionScope` の `steps[]` にも入っていない) なら、呼ぶ先は取引なしで動く**。呼ぶ先の `transactionScope` だけが、自分の取引を開く
- **理由**: Spring の `@Transactional` の既定 (`REQUIRED`) と同じで、呼び元が「この範囲を 1 つの取引で」と囲んだ意図に合う。共通処理に分けただけで取引の外に出ると、利用者には見えない形で、**部分的な書き込みが残る** (呼び元が rollback しても、呼ぶ先の書き込みだけ残る)
- **選ばなかった案**: 「既定で呼び元の取引に入らない (呼ぶ先ごとに別の取引)」。囲んだ意図に反して部分的な書き込みが残る。取引を分けたい処理 (監査ログなど) は、呼ぶ先に `propagation: "REQUIRES_NEW"` の `transactionScope` を書いて表す (取引の分け方が設計に見える)

#### アクションの `transaction: "mandatory"` (取引の中でだけ呼ばれる処理)

アクション (`actions[]`) に `transaction: "mandatory"` を付けると、「呼び元の取引の中でだけ呼ばれる処理」を表す (Spring の `Propagation.MANDATORY`)。取引が無いときに呼ばれたら、それは設計の誤り。

| 値 | 意味 |
|---|---|
| (省略) | 取引の中でも外でも呼べる |
| `mandatory` | 取引の中でだけ呼べる。生成するコードは、取引が無ければ例外にする |

- **設計の点検** (`designer__check_design`。[design-check.md](design-check.md)):
  - **error**: `mandatory` の処理を、`commonProcess` で取引の外から呼んでいる。「取引の中」とは、呼ぶ工程が `transactionScope` の `steps[]` の中 (入れ子の分岐・繰り返しの中も含む) にあるか、呼び元のアクション自身も `mandatory` のとき。`onCommit`・`onRollback` の中は、取引の外。呼ぶ先の処理フローのアクションが複数あるときは、すべて `mandatory` のときだけ数える (どのアクションを呼ぶかは `commonProcess` からは決まらない)
  - **warning**: 取引の中で呼ぶ共通処理 (その中でさらに呼ぶ共通処理もたどる) が、`externalSystem` を含む。DB の取引に外部の呼び出しは巻き込めず (§2.5)、外部が遅いと取引が長くなり、取引が戻っても外部の結果は戻らない。呼ぶ先の `onCommit`・`onRollback` の中の外部呼び出しと、`fireAndForget: true` の外部呼び出しは、取引の外で動くので除く。文言には、呼ぶ先の処理フローと外部呼び出しの工程が入る。補足:
    - **対象は `externalSystem` だけ** (`aiCall`・`eventPublish` など、ほかの外へ出る工程は見ない)
    - **呼ぶ先のアクションが複数あるときは、どのアクションに外部呼び出しがあっても出す** (error は、すべてのアクションが `mandatory` のときだけ。warning は、取引の中で外部を呼ぶ可能性があれば知らせる側に倒す)
    - **呼ぶ先の `onCommit`・`onRollback` の下に、さらに `transactionScope` を書くと、その取引の中の外部呼び出しは対象になる** (そこは新しい取引の中なので)
  - **指摘しないもの**: `mandatory` を、画面の起動や HTTP の入口 (`httpRoute` を持つ) のアクションに付けても指摘しない。呼ばれ方は設計から決まらない場合があり (入口を、別の処理の取引の中から呼ぶ作りもある)、`mandatory` が実際に働くのは `commonProcess` で呼ばれるときだけなので
- **画面**: 処理フローの編集で、アクションの設定の「取引の中でだけ呼ばれる」(チェック) を選ぶ
- **生成**: [ai-skills/generate-code/SKILL.md](../../ai-skills/generate-code/SKILL.md) の「commonProcess と取引」。呼ぶ先を呼び元の取引の中で同じ接続で動かし、`mandatory` の処理は取引が無ければ例外にする
- **選ばなかった案**: `propagation` と同じ列挙 (`REQUIRED` など) をアクションに持たせる。アクションの取引の入り方は `transactionScope` の `propagation` で既に書けるので、足りないのは「取引の外から呼ぶと誤り」という 1 つの約束だけ。列挙にすると、同じ概念の表現が 2 か所になる。値が `mandatory` だけの理由は、これが取引の有無を呼び元に要求する唯一の約束だから (必要になれば、列挙の値を足す)

### §2.3 `timeoutMs`

TX 全体のタイムアウト (ms)。経過後はランタイムが TX を rollback する。未指定はランタイム既定 (DB / フレームワークが決める)。

### §2.4 `rollbackOn`

rollback を引き起こす `errorCode` の配列。`ProcessFlow.context.catalogs.errors` のキー参照 (v3 で catalog 階層化、v1/v2 の `errorCatalog` から移動)。

- 列挙されたコードが TX 内で throw された場合のみ rollback
- 未指定時は **「すべての例外で rollback」** がランタイム既定 (Spring の `RuntimeException` 既定挙動と同じ)
- `affectedRowsCheck.errorCode` (例: `STOCK_SHORTAGE`) を含めると、影響行数違反でも rollback できる

例:

```jsonc
"rollbackOn": ["STOCK_SHORTAGE"]
```

→ `affectedRowsCheck.onViolation: "throw"` で `errorCode: "STOCK_SHORTAGE"` が投げられた時に TX 全体が rollback。それ以外の例外は実装側の例外伝播ルールに委ねる。

### §2.5 `steps[]`

TX 内で実行する step 列。順序通りに実行され、TX が始まってから commit / rollback の判定までを含む。

- 任意の Step type を置ける (DbAccessStep / LoopStep / BranchStep / TransactionScopeStep ネスト可)
- `ExternalSystemStep` を入れた場合の意味論は **実装依存** (DB TX に外部 HTTP は本質的に巻き込めない)。Saga 的に補償をかけるか、TX 外に出すのが基本

### §2.6 `onCommit[]`

TX が commit 成功した**後**に実行する step 列。任意。例:

- 通知メール送信 (`ExternalSystemStep` with `fireAndForget: true`)
- キャッシュ無効化
- 監査ログ (`AuditStep`)

`onCommit` の step は **TX の外** で実行されるため、ここでの失敗は元の TX を巻き戻さない (best-effort)。

### §2.7 `onRollback[]`

TX が rollback された**後**に実行する step 列。任意・補償処理 (Saga compensation) として使う:

- Stripe `authorize` の `cancel` (DB rollback で予約取消したので決済も取消)
- 運用通知 (Slack 等)
- ログ記録 (`LogStep`)

`onRollback` の step は **TX の外** で実行されるため、ここでの失敗は元の rollback を撤回しない。

#### `@error` ambient

`onRollback[]` 内の step では、rollback の原因を表す暗黙変数 `@error` を参照できる。`@error` は `onRollback[]` 専用 ambient であり、`transactionScope.steps[]`、`onCommit[]`、transactionScope 外の root steps から参照した場合は `UNKNOWN_IDENTIFIER` として扱う。

`@error` の型と具体的なフィールドは処理フローエンジン側で定義する。本バリデータは識別子 `error` がそのスコープで参照可能かだけを検証し、型検証は行わない。

## §3 廃止された旧 TX フィールド (#1221)

v3 では以下の旧 TX 表現は **schema から削除済**。読み込み時に `migrateProcessFlow` が strip するため、レガシー JSON を投入してもエラーにならず無視される:

- `StepBaseProps.txBoundary` (`{role: "begin"|"member"|"end", txId}`) — 平坦モデル
- `StepBaseProps.transactional` (簡易フラグ)

理由: リリース前段階で TX 表現を一本化することで、AI / 実装側が同一概念に複数の表現を選び続けるリスクを除去する。旧フィールドを使った設計は `TransactionScopeStep` に置き換える。

## §4 ランタイム規約

[`process-flow-runtime-conventions.md`](process-flow-runtime-conventions.md) を補足する形で、TX スコープに関するランタイム挙動:

1. **commit タイミング**: `steps[]` の最後の step が成功で抜けた時点で commit。途中の throw は (`errorHandling.rollbackOn` にマッチすれば) rollback (#1263 Phase X3: `rollbackOn` は `errorHandling` object 内に移動)
2. **`onCommit` / `onRollback` の独立性**: これらは TX の外で実行され、自身の失敗は元の TX 結果を覆さない
3. **ネスト時の `REQUIRES_NEW`**: 親 TX が動いている時に `REQUIRES_NEW` の TransactionScopeStep に入ると、親 TX が一時停止して内側 TX が独立 commit/rollback する。内側 commit 後に親 TX が rollback しても、内側の commit は取り消されない
4. **ネスト時の `NESTED`**: savepoint を使う。内側 rollback は親 TX の savepoint 復元、親 rollback は savepoint も含めて全 rollback
5. **`outputBinding.expose` による TX 結果の明示宣言** (#1263 Phase X2 / #1264 verdict 観点 4 / #1267 Round 7 option C): `transactionScope` step に `outputBinding: { "name": "txResult", "expose": [...] }` を指定する (`rollbackOn` は #1263 Phase X3 で `errorHandling.rollbackOn` に移動)。expose の各要素は以下のいずれか:
   - **3 予約値** (常に利用可能、expose に明示不要):
     - `committed` → `@var.action.txResult.committed` (boolean、TX commit 成否)
     - `error` → `@var.action.txResult.error` (`{ code, message }`、rollback 時のみ)
     - `diagnostics` → `@var.action.txResult.diagnostics` (TX 実行 metrics)
   - **任意 inner var 名**: TX 内 step の `outputBinding.name` を列挙すると TX 外参照可能化 (例: `expose: ["committed", "error", "newOrder"]` で TX 内 INSERT 結果 `newOrder` を TX 外から `@var.action.txResult.newOrder.id` で参照可)
6. **TX 境界での変数挙動** (#1264 verdict 観点 4 折衷案 / Round 7 option C):
   - TX commit 成功時: TX 内 binding は **ランタイムが破棄せず親 scope に残す (lifecycle semantics)**。ただし TX 外からアクセス可能な API は `outputBinding.expose` の宣言値のみ
   - TX rollback 時: TX 内で新たに bind された変数は完全破棄 (メモリ汚染防止)
   - **TX 内 → TX 外 mutation は static 禁止**。TX 内 inner var の shorthand 直接参照 (`@<innerVar>`) は禁止、`@var.action.<txName>.<innerVar>` 経由のみ許容 (validator Check 32 で静的検出、§8.1 参照)
7. **`tryCatch` Branch との組合せ**: `outputBinding.expose` なし / `tryCatch` branch による捕捉は以前から可能 (下位互換)。新規フローでは §8.5 の `outputBinding.expose` + `expression` パターンを推奨する

## §5 サンプル (v3)

実機検証済の TransactionScopeStep 典型パターン:

- **SERIALIZABLE TX + affectedRowsCheck + onRollback パターン**: 複数 `dbAccess` ステップを `TransactionScopeStep.steps[]` でくくり、`isolationLevel: "SERIALIZABLE"` を指定。各 `dbAccess` に `affectedRowsCheck` で行数検証 (例: 残高不足で 0 行 UPDATE → rollback)。`onRollback` ブランチで監査ログ記録 + エラーレスポンス分岐 (422/500) を配置する。
- 現行 canonical サンプルは `examples/retail/process-flows/efa7ac6e-...json` (在庫操作 TX) / `examples/retail/process-flows/f81dd9e0-...json` (注文確定 TX) / `examples/realestate/process-flows/d4b5c6e7-...json` (物件登録 TX) を参照。
- 旧サンプル (finance / manufacturing 業界) は削除済み — `git log` で参照可。

## §6 UI

`frontend/src/components/process-flow/TransactionScopeStepPanel.tsx` で編集 (TS 同期完了後の v3 化を予定):

- `isolationLevel` / `propagation` / `timeoutMs`: dropdown / number input
- `rollbackOn`: `context.catalogs.errors` のキーを multi-select (チェックボックス)
- `steps[]`: 子 StepCard の InlineStepList で再帰編集
- `onCommit[]` / `onRollback[]`: 折りたたみで InlineStepList

## §7 関連参照

- 親 ISSUE: #396 (処理フロー仕様拡張計画メタ)
- 関連: `affectedRowsCheck` (`schemas/v3/process-flow.v3.schema.json` `DbAccessStep`)
- 関連: `BranchCondition.kind = "tryCatch"` (TX rollback エラー捕捉、v3 で discriminated union 化 + #525 F-4 で discriminator keyword 追加)
- 関連: `StepBaseProps.compensatesFor` (Saga 補償の手動マーキング)
- 業界フレームワーク: Power Platform Dataverse "Changeset", EF Core `TransactionScope`, Spring `@Transactional`

## §8 実装ガイドライン (ドッグフード由来)

シナリオ #2-#6 (PR #468-#472) の実装レビューで繰り返し検出された誤りパターンを以下にまとめる。新規フロー実装前に必読。

### §8.1 TransactionScope 内外の変数アクセスパス (#1263 Phase X2 で再定義、#1267 Round 7 option C で確定)

`TransactionScopeStep` の inner step で `outputBinding` した変数を、TX 外の後続 step が参照する際のセマンティクス。

**重要 (#1264 verdict 観点 4 + Round 7 option C)**: TX 外から TX inner outputBinding 変数を **shorthand 直接参照することは禁止**。TX 外参照は `outputBinding.expose` で明示宣言した key のみ、`@var.action.<txName>.<key>` または shorthand `@<txName>.<key>` 経由のみ許容。

- **`outputBinding.expose` で明示宣言**: 各 key は 3 予約値 (`committed` / `error` / `diagnostics`) または任意 inner var 名 (TX 内 step の outputBinding.name)
- **TX commit 経路の inner データを TX 外で使いたい場合**: expose に inner var 名を列挙し、`@var.action.<txName>.<innerVar>.<field>` で参照する
- **TX rollback 経路では inner 変数は完全破棄**: rollback 時は inner var を参照しない (`@var.action.<txName>.committed === false` でガード)

新仕様での推奨パターン (option C):

```json
{
  "id": "step-tx", "kind": "transactionScope",
  "outputBinding": { "name": "txResult", "expose": ["committed", "error", "newRow"] },
  "rollbackOn": ["STOCK_SHORTAGE", "ORDER_NUMBER_CONFLICT"],
  "steps": [
    { "id": "step-tx-insert", "kind": "dbAccess", "operation": "INSERT", "outputBinding": { "name": "newRow" } },
    { "id": "step-tx-publish", "kind": "eventPublish", "topic": "order.created", "payload": "{ id: @newRow.id }" }
  ]
},
{ "id": "step-after-success", "kind": "return", "runIf": "@var.action.txResult.committed == true", "responseId": "201-created", "bodyExpression": "{ orderId: @var.action.txResult.newRow.id }" },
{ "id": "step-after-failure", "kind": "return", "runIf": "@var.action.txResult.committed == false && @var.action.txResult.error.code == 'STOCK_SHORTAGE'", "responseId": "409-stock-shortage" }
```

ポイント:
- TX 内の step-tx-publish は **TX 内** で `@newRow.id` を shorthand 参照 (TX 内 inner var の shorthand は同 TX 内で valid)
- TX 外の step-after-success は **expose 経由** で `@var.action.txResult.newRow.id` を参照 (canonical form)
- `newRow` を expose に列挙していなければ、TX 外参照は validator Check 32 で違反検出される

旧仕様 (Round 7 前) では `@newRow.id` 直接参照を許容していたが、TX 内 → TX 外 mutation static 禁止原則と整合させるため、option C (expose 拡張 + canonical access) に統一された。

### §8.2 外部呼び出しと TX の位置関係 (anti-pattern と例外)

- **原則**: `externalSystem` step は `TransactionScopeStep` の inner に入れない (DB 接続長時間占有 / 外部障害で TX タイムアウト)
- **例外ケース**: 補償処理が困難な場合 (例: 取引所への約定送信) でも、外部呼び出しは TX 外で行い `outcomes.failure: "compensate"` で逆操作を補償処理として記述する
- **検出パターン**: TX inner step で `@外部呼び出しResult` を前方参照する誤りは `/review-flow` 観点 1 で検出 (シナリオ #1 で実例あり)

推奨パターン:

```json
{ "id": "step-tx", "kind": "transactionScope", "steps": [
  { "id": "step-db-insert", "kind": "dbAccess", "operation": "INSERT", "outputBinding": { "name": "newRow" } }
]},
{ "id": "step-external", "kind": "externalSystem", "runIf": "@var.action.txResult.committed == true",
  "outcomes": { "failure": { "action": "compensate" } } }
```

### §8.3 TX rollback 時の制御フロー

**TX rollback 発生後の後続 step** (TX の外側) は**明示的 `runIf` ガードが必要**。エンジン仕様で「自動 skip」は保証されない。

推奨パターン:

- TX に `outputBinding: { "name": "txResult", "expose": ["committed", "error"] }` を付与する (v3 で string 短縮形 `"txResult"` は廃止、`expose` 明示宣言が #1264 verdict 観点 4 の要求)
- TX commit 経路の後続 step: `runIf: "@var.action.txResult.committed == true"`
- TX rollback 経路のエラー返却 step: `runIf: "@var.action.txResult.committed == false"`

```json
{
  "id": "step-tx", "kind": "transactionScope",
  "outputBinding": { "name": "txResult", "expose": ["committed", "error"] },
  "steps": [ ... ]
},
{ "id": "step-success", "kind": "return", "runIf": "@var.action.txResult.committed == true",
  "responseId": "201-success" },
{ "id": "step-rollback-error", "kind": "return", "runIf": "@var.action.txResult.committed == false",
  "responseId": "409-conflict" }
```

参考: シナリオ #6 (#473 で修正) では `runIf: "@creditTxResult.committed == false"` で 409 INVALID_STATE_TRANSITION を返す step を追加して解決。

### §8.4 rollbackOn の発火可能性チェック

**rollbackOn には TX inner step から実際に発生しうるエラーコードのみ列挙する。**

- TX 外 step が返すエラーコード (例: `EXCHANGE_REJECTED` が `externalSystem` step 由来) を `rollbackOn` に書くと**死コード**になる
- inner step の `affectedRowsCheck.errorCode` / `ValidationStep` が throw するコードのみが rollback トリガーになりえる
- **検出パターン**: `/review-flow` 観点 8 で「rollbackOn の発火可能性」を体系チェック (シナリオ #1/#2/#3/#6 で実例)

```jsonc
// NG: externalSystem step の結果コードを rollbackOn に列挙 (TX 内に externalSystem がない場合)
"rollbackOn": ["EXCHANGE_REJECTED", "STOCK_SHORTAGE"]

// OK: TX inner の dbAccess が throw するコードのみ列挙
"rollbackOn": ["STOCK_SHORTAGE"]
```

### §8.5 `outputBinding` による TX 結果の expose と expression branch パターン (#782)

`transactionScope` step の `outputBinding` は `StepBaseProps` を通じて他の step と同様に使用できる。TX の場合は特別な semantics が追加される:

| 状態 | `@<name>.committed` | `@<name>.error` |
|---|---|---|
| TX commit 成功 | `true` | `undefined` (参照時は null 扱い) |
| TX rollback (rollbackOn のエラー) | `false` | `{ code: "<エラーコード>", message: "<例外メッセージ>" }` |
| TX rollback (rollbackOn 外の汎用エラー) | `false` | `{ code: "UNHANDLED", message: "<例外メッセージ>" }` |

この semantics により、TX 外の `branch` step の `condition.kind: "expression"` で具体的なエラーコードを参照できる:

```json
{
  "id": "step-tx",
  "kind": "transactionScope",
  "outputBinding": { "name": "txResult", "expose": ["committed", "error"] },
  "rollbackOn": ["STOCK_SHORTAGE", "ORDER_NUMBER_CONFLICT"],
  "steps": [ ... ]
},
{
  "id": "step-error-branch",
  "kind": "branch",
  "description": "TX 失敗時のエラー分岐",
  "branches": [
    {
      "id": "br-stock-shortage",
      "code": "A",
      "label": "在庫不足エラー",
      "condition": {
        "kind": "expression",
        "expression": "@var.action.txResult.error.code === 'STOCK_SHORTAGE'"
      },
      "steps": [
        { "id": "step-return-422", "kind": "return", "responseId": "422-stock-shortage" }
      ]
    },
    {
      "id": "br-conflict",
      "code": "B",
      "label": "番号競合エラー",
      "condition": {
        "kind": "expression",
        "expression": "@var.action.txResult.error.code === 'ORDER_NUMBER_CONFLICT'"
      },
      "steps": [
        { "id": "step-return-422b", "kind": "return", "responseId": "422-conflict" }
      ]
    },
    {
      "id": "br-unhandled",
      "code": "C",
      "label": "予期しない TX エラー (catch-all)",
      "condition": {
        "kind": "expression",
        "expression": "@var.action.txResult.error.code === 'UNHANDLED'"
      },
      "steps": [
        { "id": "step-return-500", "kind": "return", "responseId": "500-internal" }
      ]
    }
  ],
  "elseBranch": {
    "id": "br-tx-success",
    "code": "D",
    "label": "TX 成功 — 後続処理へ",
    "steps": []
  }
},
{
  "id": "step-after-tx",
  "kind": "return",
  "runIf": "@var.action.txResult.committed == true",
  "responseId": "200-ok"
}
```

**`tryCatch` branch との役割分離**:

| 方式 | 用途 | 推奨度 |
|---|---|---|
| `condition.kind: "tryCatch"` | step 単位の throw catch (TX 外でも使用可、TX 内の catch は `NESTED` + `tryCatch` の組合せ) | 下位互換として継続利用可 |
| `outputBinding` + `expression: "@<name>.error.code === ..."` | TX 全体の失敗後に TX 外 branch でエラーコード別分岐 | **新規フローで推奨** |

**重要**: 両方を同じ TX に対して使用しないこと。`outputBinding` + `expression` パターンを採用したら、同一 TX の `tryCatch` branch は削除する。
