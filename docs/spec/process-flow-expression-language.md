---
description: "runIf / expression / bodyExpression の式言語 BNF (js-subset)"
status: current
category: process-flow
---

# 処理フロー式言語 (runIf / expression / bodyExpression / condition)

Issue: #253 (初版) / #533 R3 fix で IdentifierPath 規範化 / **#539 R5-3 で datetime 算術明文化** / **#1263 Phase X2 (RFC #1254 件 3) で TemplateString rename + 副作用 inline 禁止 enforce**
策定日: 2026-04-20 / **改訂日: 2026-12-02 (#1611: 三項演算子を許容)**
ステータス: **v3 確定** (schema は v3.0.2 で確定、本仕様は v3 schema 整合性を保つ)

## 1. 目的

処理フロー内の式 (`expression` / `runIf` / `bodyExpression` / `condition` / `countExpression` / `conditionExpression` / `collectionSource` / `ValidationRule.condition` / `idempotencyKey` 等) は schema 上 **`TemplateString`** (= `string`、旧 `ExpressionString` は deprecated alias、#1263 Phase X2) で表現される。`Math.floor(@subtotal * 0.10)` のような JS 風の式や `@flag == true` のような真偽式が混在するが、**どの構文が許容されるか** をスキーマから読み取れない (#253 ドッグフード評価 4/5 の主因の一つ)。

本ドキュメントで処理フロー式言語の **仕様 (BNF) と既定規約** を定義し、スキーマ上は従来通り `string` のままとする。

**TemplateString と SelectorString の区分** (#1263 Phase X2):

- **TemplateString**: 本ドキュメントで定義する式言語。リテラル + `${...}` 補間 + `@<prefix>.<key>` 参照を許容。JSONPath 不可。
- **SelectorString**: JSONPath sublanguage (`$.path.to.value`)。`Marker.anchor.fieldPath` / `TestAssertion.output.path` 等で使用。本ドキュメント対象外、独立 syntax。

**副作用 inline 禁止** (#1263 Phase X2 / RFC #1254 件 3.7、validator dispatch rule で enforce):

- ❌ `${...}` 内で `@flow.<id>(...)` / `@action.<id>(...)` / `@step.<id>(...)` / `@component.<name>.<op>(...)` を呼び出すのは禁止
- ✅ `@validation.<name>(args)` (boolean return) / `@conv.*` (メッセージは `@conv.msg.<key>(name=式)`) / `@const.*` / `@msg.*` (非推奨) / `@var.*` 等の pure 参照は inline 可
- 詳細: [process-flow-prefix-system.md](process-flow-prefix-system.md) §2

## 2. 設計判断: convention over configuration

**採用案**: ProcessFlow 全体に 1 言語を convention として採用。現時点では `js-subset` (下記 §3 で定義) 1 種のみ。

**不採用案**: `expression: { lang: "js-subset", src: "..." }` のラッパー。理由:
- 現時点で 1 言語しか使わないため、ラッパーは純粋な冗長化
- 既存データ全件の migration が必要
- 将来 2 言語以上混在する必要が出てきたら、その時点で `expressionLang: "js-subset" | "custom-dsl"` を ProcessFlow に追加すれば済む (YAGNI)

## 3. `js-subset` 許容構文 (BNF)

```ebnf
expression      = conditionalExpr
                | assignExpr

conditionalExpr = logicalOr ('?' conditionalExpr ':' conditionalExpr)?   (* 三項演算子 (§3.5) *)
logicalOr       = logicalAnd ('||' logicalAnd)*
logicalAnd      = equality ('&&' equality)*
equality        = relation (('==' | '!=') relation)*
relation        = additive (('<' | '<=' | '>' | '>=') additive)*
additive        = multiplicative (('+' | '-') multiplicative)*
multiplicative  = unary (('*' | '/' | '%') unary)*
unary           = ('!' | '-') unary
                | postfix
postfix         = primary postfixOp*
postfixOp       = '.' IDENTIFIER                   (* プロパティ参照 *)
                | '?.' IDENTIFIER                  (* optional chain *)
                | '[' expression ']'               (* インデックス *)
                | '(' argList? ')'                 (* 関数呼出 *)

primary         = '@' IDENTIFIER                   (* 変数参照 *)
                | NUMBER | STRING | 'true' | 'false' | 'null'
                | '(' expression ')'
                | arrayLiteral
                | objectLiteral
                | 'Math' '.' IDENTIFIER            (* Math 組込 (下記 §4) *)
                | 'duration' '(' STRING ')'        (* 期間リテラル (§4.4) *)

arrayLiteral    = '[' (expression (',' expression)*)? ']'
objectLiteral   = '{' (objectEntry (',' objectEntry)*)? '}'
objectEntry     = (IDENTIFIER | STRING) ':' expression
                | IDENTIFIER                       (* shorthand *)

argList         = expression (',' expression)*
```

### 3.1 リテラル

- **数値**: `42`, `0.5`, `100_000` (underscore separator 可), 10 進のみ (16 進・8 進は不可)
- **文字列**: `'...'` または `"..."`。エスケープは `\n \t \' \" \\` のみ
- **真偽値**: `true` / `false`
- **null**: `null` (undefined は不使用、常に null)
- **期間**: `duration('PnDTnHnMnS')` — ISO 8601 期間 (§4.4)

### 3.2 変数参照

- `@identifier` が変数参照の基本形。`@` はこのフロー言語固有のマーカー
- ドット/ブラケット記法でネストアクセス: `@customer.address.postalCode` / `@items[0].quantity`
- Optional chain: `@paymentAuth?.id` — undefined プロパティへのアクセス時に null を返す
- **`@inputs` / `@outputs` 全体参照**: `ActionDefinition.inputs` / `outputs` の配列全体をオブジェクトとしてアクセス可能。例: `@inputs.items` (inputs フィールド "items" へのアクセス)、`@outputs.result`。個別フィールド名 (`@items` 等) と全体参照 (`@inputs.items`) は**どちらも解決可能**だが、**全体参照スタイルを推奨** (名前衝突が生じにくい)。
- **`@sessionUserId` / `@requestId` / `@traceId` 等**: ambient 変数 (§6.5)
- **catalog 参照**: `@conv.<category>.<key>` / `@secret.<key>` / `@env.<KEY>` / `@fn.<name>(...)` (§4.5)
- **designer-time alias** (#1301): `@this.*` / `@self.*` は editor context 依存の alias。詳細は [process-flow-prefix-system.md § 11](process-flow-prefix-system.md#11-designer-time-alias-this--self-1301)

### 3.3 比較・論理

- 等値: `==` / `!=` (JS `===` / `!==` 相当、型強制なし)
- 大小: `<` `<=` `>` `>=`
- 論理: `&&` `||` (短絡評価)
- 否定: `!`

### 3.4 算術

- `+` `-` `*` `/` `%`
- `+` は文字列結合も兼ねる (JS 準拠)
- **datetime 算術** (§4.4 で詳説、`+ duration('P2D')` 形式)

### 3.5 三項演算子 (`条件 ? A : B`)

**値を選ぶ**ために使える (2026-12-01 に設計者が決定。以前は「許容されない構文」としていたが、サンプル・既存の設計が以前から使っていて、画面の検査・コード生成も通していた。仕様を実態に合わせた。#1611)。

- 使う場面: 値が無いときの既定値・2 つの値のどちらかを選ぶ。例: `@summaryRows[0] != null ? @summaryRows[0].itemCount : 0` / `@inputs.rememberMe == true ? @env.JWT_REFRESH_TTL : @env.JWT_ACCESS_TTL`
- SQL の `COALESCE(a, b)` に当たるものは、式では `(@a != null ? @a : b)` と書く (式の欄に SQL の関数は書けない。設計の点検が警告する)
- **処理を分けるためには使わない**: どちらかの工程を実行する・応答を変える、は、分岐の工程 (`branch`)・`runIf`・`inlineBranch`・outcomes で表す (「流れ」表示・設計書・テスト観点が、分岐として読めるように)。三項演算子の中に、副作用のある呼び出しを書かない
- **ほかの演算と組み合わせるときは、括弧で囲む**: `(@a != null ? @a : 0) + @b`。三項演算子は優先順位が低いので、括弧の無い `@a != null ? @a : 0 + @b` は `@a != null ? @a : (0 + @b)` と読まれ、計算結果が変わる
- 入れ子 (`a ? b : c ? d : e`) は、読みにくくなるので 1 段まで (選ぶ値は 3 つまで)。値が 4 つ以上に分かれるなら、分岐の工程にする
- 右結合 (`a ? b : c ? d : e` は `a ? b : (c ? d : e)`)。優先順位は `||` より低い

## 4. 組込関数・オブジェクト

### 4.1 `Math.*` (部分)

実装側で JavaScript `Math` が提供する関数のうち、以下のみを使用可能:

| 関数 | 用途 | 例 |
|------|------|-----|
| `Math.floor(x)` | 切り捨て | `Math.floor(@subtotal * 0.10)` |
| `Math.ceil(x)` | 切り上げ | `Math.ceil(@duration / 60)` |
| `Math.round(x)` | 四捨五入 | `Math.round(@rate * 100) / 100` |
| `Math.abs(x)` | 絶対値 | `Math.abs(@diff)` |
| `Math.min(a, b, ...)` | 最小 | `Math.min(@requested, @stock)` |
| `Math.max(a, b, ...)` | 最大 | `Math.max(0, @balance)` |

それ以外 (`Math.random`, `Math.pow`, `Math.sqrt`, 三角関数等) は **使用禁止**。処理フローは決定的であるべき (random は非決定、pow/sqrt は金額計算で不適切な丸めを招く)。

### 4.2 配列メソッド (関数呼出的に使用)

| 記法 | 用途 | 例 |
|------|------|-----|
| `.length` | 要素数 (プロパティ、関数でない) | `@items.length` |
| `.every(fn)` | 全要素真? | `@items.every(i => i.quantity >= 1)` |
| `.some(fn)` | 1 つでも真? | `@items.some(i => i.quantity > 100)` |
| `.filter(fn)` | 絞込 | `@items.filter(i => i.stock == 0)` |
| `.map(fn)` | 変換 | `@items.map(i => i.itemId)` |
| `.find(fn)` | 最初の要素 | `@items.find(i => i.id == @targetId)` |
| `.includes(v)` | 含む? | `@validStatuses.includes(@status)` |

### 4.3 アロー関数 (配列メソッドの引数のみ)

```
(param) => expression       // 単項
(a, b) => expression        // 多項
```

**制限**: body は単一 expression のみ。`{ ... return ... }` ブロック形式・複数文は禁止。

### 4.4 datetime 算術 (#539 R5-3 で明文化)

`deadlineExpression` / `escalateAfter` / `idempotencyKey` 等で日時を扱う場面で使う。

#### 推奨形式: `duration('PnDTnHnMnS')` リテラル

ISO 8601 期間表記。Tier 0 仕様。

```
duration('P2D')        // 2 日
duration('PT24H')      // 24 時間
duration('PT15M')      // 15 分
duration('P1DT12H')    // 1 日 12 時間
duration('P14D')       // 14 日 (公示期間例)
```

datetime 値との算術:

```
@createdAt + duration('P2D')           // 2 日後
@deadline - duration('PT1H')           // 1 時間前
@scheduledShipAt + duration('P14D')    // 14 日後
```

#### shorthand (`+ N days` / `- N (s|m|h|d)`) の扱い

dogfood サンプル (#523〜#537) では shorthand (`+ 14 days` / `- 24h`) を使用していた箇所がある。本仕様では:

- **dogfood サンプル限定で許容**: 既存サンプルとの互換性のため、parser は shorthand も受け付ける
- **新規記述は `duration('...')` 形式を推奨**: spec 公式形式、TS 型の datetime ヘルパー / parser 実装も `duration()` のみを必須サポート対象とする
- shorthand → `duration()` 形式への変換 migration script は v3.1 で検討 (現状は手動で揃える)

#### 受容する形式 (parser 実装ガイド)

| 形式 | 例 | 状態 |
|---|---|---|
| `duration('P2D')` 等 | ISO 8601 期間リテラル | **推奨**、必須対応 |
| `duration('P2D').plus(@x)` 等 method chain | 期間に対する操作 | v3.1 候補、現状不要 |
| `+ N days` / `- N hours` 等 shorthand | dogfood サンプル互換 | 既存互換のみ、新規禁止 |
| `+ "P2D"` 等 ISO 文字列直接加算 | 曖昧 | 不可 |

### 4.5 catalog 参照式

| 記法 | 解決先 | 例 |
|---|---|---|
| `@conv.<category>.<key>` | `Conventions` catalog (`conventions.v3.schema.json`)。built-in (msg/regex/limit/scope/currency/tax/auth/role/permission/db/numbering/tx/externalOutcomeDefaults) と `extensionCategories.<categoryName>` を **同一名前空間** で解決する (#1221)。`@conv.extensionCategories.<cat>.<key>` 形式は禁止 — 拡張カテゴリも `@conv.<categoryName>.<key>` で参照 | `@conv.regex.email` / `@conv.limit.lowStockThreshold` / `@conv.role.manager` / 拡張: `@conv.wordProgress.masteryThreshold` |
| `@conv.msg.<key>(name=式, …)[ラベル]` | 規約の msg の文に引数を渡す (#1605)。メッセージの正式な置き場所は規約の msg。名前つきの引数 `name=式` は、この参照の中だけで書ける (代入ではない)。点検が引数の名前を `params` と突き合わせる | `@conv.msg.stockShortage(productName=@item.name, available=@stock)` |
| `@secret.<key>` | `ProcessFlow.context.catalogs.secrets[<key>]` | `@secret.cicApiToken` |
| `@env.<KEY>` | `ProcessFlow.context.catalogs.envVars[<KEY>]` (UPPER_SNAKE) | `@env.STRIPE_API_BASE` |
| `@fn.<name>(...)` | `ProcessFlow.context.catalogs.functions[<name>]` | `@fn.calculateRequiredQuantity(@a, @b, @c)` |
| `@identity` / `@identity.<name>` | **組み込み** (catalog も宣言も無い)。呼び出し元 (名前が無ければ全体)。名前は §6.6 の一覧だけ (#1645) | `@identity.sub` / `@identity.claims.deviceId` / `@fn.roleAtLeast(@identity, 'writer')` |
| `@setting.<name>` | **組み込み** (宣言しない)。設定のテーブル (`setting` / `settings`) の seed-data (設定の目録) の `key` から作る名前 (#1648)。作り方は下の「設定のキー → `@setting.<name>`」の 1 つだけ | `@setting.agentProposePerCard` (キー `agent.propose.perCard`) |
| `@request.<name>` | **組み込み** (宣言しない)。要求の頭 (#1648)。名前は §6.7 の一覧だけ | `@request.tokenSha256` |

**設定のキー → `@setting.<name>` (#1648。作り方は 1 つ)**: キーを `.` で区切り、最初の部分はそのまま、2 つ目からは**先頭の 1 字だけを大文字**にして、つなぐ (残りの字は変えない)。

| キー | 式 |
|---|---|
| `retry.max` | `@setting.retryMax` |
| `agent.propose.perCard` | `@setting.agentProposePerCard` |
| `usage.stop.fiveHourPct` | `@setting.usageStopFiveHourPct` |

- 式の名前を、キーから作った名前と別に決めない (`@setting.proposePerCard` のように、前の部分を落とすと、実装が設定を読めず null になる)。実装の「キー → 名前」も、この 1 つの決まりで作る (関数は `settingExpressionName`・`shared/src/analysis/designLint.ts`)
- 点検 (check-design) は、設定の目録があるとき、目録のキーから作れない `@setting.*` を警告する (design-check.md)
- 名前の無い `@setting` はエラー (処理フローの画面の検証と `validate:samples`)。`@setting.<name>` の下は値なので、項目・添字を続けられる。`@setting?.<name>` も同じに読む
- **値の読み方**: 設定の値が文字なら JSON として読み、読めなければ文字のまま (`"3"` → 3・`"\"human\""` → `"human"`・`"null"` → null・`そのままの文` → 文字)。文字でない値はそのまま。DB に行が無いキーは、目録 (seed-data) の値を同じ読み方で読んだものを既定にする (null で読まない)。生成の部品はこの決まりで作る (`npm run export:runtime-context`。[code-generation.md](code-generation.md) 7.2.3)

**`@template.*` は名前空間にしない** (#1648): 頼み方・文面の雛形は業務ごとに表の形が違う (役ごと・版ごと・プロジェクトごとなど) ので、組み込みにしない。雛形は `dbAccess` の工程で読んで結果の変数に入れるか、組み立ての関数を `@fn` の目録に載せる。文の穴埋めは標準の関数 `@fn.fill` (§4.6) を使える。

### 4.6 標準の関数 (`@fn.<name>`。#1648)

関数の目録 (`context.catalogs.functions`) に、下の名前で、引数の数が範囲に入る関数を載せると、生成は**この表の意味で中身まで**作る (目録の `description` は読まない。意味を変えたいときは別の名前にする)。ほかの関数は、生成が手書きのファイル (`src/common/fn.handwritten.ts`) から読み込む形にする。

| 関数 | 意味 |
|---|---|
| `uuid(): string` | UUID (v4) |
| `now(): string` | いまの日時 (ISO 8601・UTC) |
| `randomDigits(n: integer): string` | n 桁の数字 (頭の 0 も残す。暗号に使える乱数)。n が 0 以上の整数でなければ例外 |
| `randomToken(bytes: integer): string` | bytes バイトの乱数の base64url。bytes が 1 以上の整数でなければ例外 |
| `slug(text: string, max: integer, fallback?: string): string` | 小文字の英数字とハイフンだけにして max 文字までに切る。何も残らなければ fallback (省くと空文字) |
| `fill(template: string, values: object, max?: integer): string` | `{{名前}}` を values の値で埋める (無い名前・継承した名前は空)。max を越えたら例外 |
| `jsonText(value: any): string` | JSON の文字列の引用符の内側に入れる形 (null は空文字。物・配列は JSON の文字にしてから) |
| `isJson(value: any): boolean` | JSON として読める**文字**か (文字でない値は false) |
| `jsonInt(value, min, max)` / `jsonBool(value)` / `jsonEnum(value, values)` / `jsonString(value, max)` / `jsonMatches(value, pattern)` / `jsonNull(value)` | JSON の文字が、整数で min〜max / 真偽 / `|` で区切った values のどれか (空の候補は数えない) / 1〜max 文字 (UTF-16 の単位) / pattern に合う文字 / null か。読めない JSON と、文字でない値は false |

- `jsonMatches` は、利用者が送った値に設計の正規表現を当てる。入れ子の繰り返し (`(a+)+` など) は、長い入力で極端に遅くなる (ReDoS)。端を固定し (`^…$`)、長さの上限 (`jsonString`・`maxLength`) を先に確かめる
- 名前が標準と同じで引数の数が範囲の外なら、手書きに回し、生成の報告に出す
- 同じ名前の関数は実装が 1 つ (生成の `fn.ts`) なので、目録ごとに signature (引数の型・省略できるか・返りの型。引数の名前は問わない。signature に返りの型が無ければ目録の `returnType`) をそろえる。プロジェクト共通の目録 (`catalogs/external.json`) と処理フローの目録で違えば `check:design` のエラー、処理フローどうしで違えば警告。
  - 処理フローどうしを警告にとどめるのは、既存の設計からの移り変わりのため。これまで処理フローの目録はそれぞれ別に書かれていて、引数の型の書き方だけが違うもの (例: `isAgent(identity: object)` と `isAgent(identity: Identity)`) がすでにある。いきなりエラーにすると、それらの設計の点検が止まる
  - 警告には、生成 (`export:runtime-context`) が使う signature (処理フローの id の順で先のもの) も出す
  - 既存の設計がそろったら、処理フローどうしの食い違いもエラーに上げる予定 (共通の目録へ寄せるのがおすすめ)
  - 同じなら共通の 1 つを使う (ほかの目録と違い、処理フローの目録で上書きしない。上書きを許すと、処理フローごとに違う実装が要るため)

## 5. 許容されない構文

- `===` / `!==` (型強制なしなので `==` で十分)
- `=` / `+=` / `-=` 等の代入 (状態変更は `outputBinding` 経由で行う)
- `++` / `--`
- `function` キーワード (アロー関数のみ許容)
- `var` / `let` / `const` (局所変数は作らない)
- `new`, `this`
- `Math` / `duration` 以外のグローバル (`Date`, `JSON`, `Object`, `Array`, `Promise` 等)
- 正規表現リテラル `/.../` — 正規表現は `ValidationRule.pattern: string` で渡す
- テンプレート文字列 `` `${...}` ``
- 分割代入 `{a, b} = expr`
- spread `...arr`
- 非同期関数 `async` / `await`

設計の点検 (`npm run check:design`) は、式の欄にこれらの書き方があると警告する ([design-check.md](design-check.md))。直し方: `===` は `==`、スプレッドは項目を名前で並べたオブジェクト、`new Date().toISOString()` は `@fn.now()` (§4.6。関数のカタログに `now` を宣言する)、テンプレート文字列は `+` での結合。

## 6. 式が現れるフィールド一覧 (v3)

スキーマ (`schemas/v3/process-flow.v3.schema.json`) 上では `TemplateString` (= `string`、旧 `ExpressionString` は deprecated alias) だが、評価時は本 §3〜§5 のルールに従う。

| フィールド | 型 | 例 |
|------|------|-----|
| `StepBaseProps.runIf` | 真偽式 | `"@paymentMethod == 'credit_card'"` |
| `ComputeStep.expression` | 任意式 | `"Math.floor(@subtotal * 0.10)"` |
| `ReturnStep.bodyExpression` | object literal 式 | `"{ code: 'STOCK_SHORTAGE', detail: @shortageList }"` |
| `ValidationStep.conditions` | 自由記述 (人間向け補足) | — |
| `ValidationRule.condition` | 真偽式。`type=custom` では**真なら違反**。ほかの type では確かめる条件 (真のときだけ確かめる。#1647) | `"@items.length == 0"` |
| `ValidationRule.pattern` | 正規表現 (type=regex 時) | `"^\\d{3}-\\d{4}$"` |
| `BranchCondition.expression` (kind=expression) | 真偽式 | `"@duplicateCustomer != null"` |
| `LoopStep.countExpression` | 数値式 | `"@items.length"` |
| `LoopStep.conditionExpression` | 真偽式 | `"@remaining > 0"` |
| `LoopStep.collectionSource` | 配列式 | `"@items"` |
| `OutputBinding.initialValue` | JSON 値 または 式文字列 | `0` / `[]` / `"@emptyArr"` |
| `ExternalCallOutcomeSpec.sideEffects[].runIf` | 真偽式 | `"@error.code == 'INSUFFICIENT_BALANCE'"` |
| `CommonProcessStep.argumentMapping[k]` | 任意式 | `"@customerId"` |
| `ExternalSystemStep.idempotencyKey` | 任意式 | `"order-@registeredOrder.id"` |
| `ExternalHttpCall.body` | 任意式 (object literal 推奨) | `"{ amount: @amount }"` |
| `EventPublishStep.payload` | object literal 式 | `"{ orderId: @order.id }"` |
| `ValidationInlineBranch.ngBodyExpression` | object literal 式 | `"{ code: 'VALIDATION', fieldErrors: @fieldErrors }"` |
| `WorkflowStep.deadlineExpression` | datetime 算術式 | `"@submittedAt + duration('P2D')"` |
| `WorkflowStep.escalateAfter` | ISO 期間または datetime 式 | `"duration('P1D')"` |
| `WorkflowStep.escalateTo.userExpression` | 任意式 | `"@managerOf(@employeeId)"` |
| `CacheHint.key` | 任意式 | `"product-@inputs.productCode"` |
| `ClosingStep.idempotencyKey` | 任意式 | `"@closingMonth"` |

## 6.5 Ambient 変数

`@requestId` / `@traceId` / `@sessionUserId` 等、**ミドルウェア・フレームワーク由来の自動注入変数**は `ProcessFlow.context.ambientVariables: StructuredField[]` で宣言する (#525 R3 fix で `context.ambientVariables` 配置に統一)。

```json
"context": {
  "ambientVariables": [
    {
      "name": "requestId",
      "type": "string",
      "required": true,
      "description": "リクエスト単位の一意 ID。ミドルウェアが注入"
    },
    { "name": "traceId", "type": "string" },
    { "name": "sessionUserId", "type": "string", "required": true,
      "description": "ログインユーザー ID。auth ミドルウェアが注入" }
  ]
}
```

`@` 参照時、**inputs / outputBinding / ループ変数 / ambientVariables / catalog のいずれにも無い変数は未定義エラー**扱い (将来の型推論バリデータで検査)。現状は運用規約として扱う。組み込みの `@identity` (§6.6) は宣言せずに参照できる。

## 6.6 呼び出し元 `@identity` (組み込み。#1645)

> **仕様の追加 (仮)**: 設計者の確かめ待ち。

処理を呼んだ相手を指す組み込みの名前。値は `techStack.auth` の認証の部品が確かめたものから作る (`signedHeader` なら印)。要求の無い呼び出し (ジョブ・出来事の受け手) では、生成物が決まった値を渡す。

| 参照 | 値 | ジョブ・出来事の受け手では |
|---|---|---|
| `@identity` (名前なし) | 呼び出し元の全体 (下の `kind`・`sub`・`role`・`scopes`・`via`・`claims` を持つもの)。主に `@fn` の引数に使う | 下の列の値を持つ全体 |
| `@identity.kind` | `'human'` / `'app'` / `'system'` / `'anonymous'` (印の無い要求) | `'system'` |
| `@identity.sub` | 相手の id (`anonymous` は null) | `'system:<ジョブか受け手の名前>'` |
| `@identity.role` | 人の役 (無ければ null) | null |
| `@identity.scopes` | アプリの範囲の配列 (無ければ空) | `[]` |
| `@identity.via` | 人の代わりに呼んだアプリ (無ければ null) | null |
| `@identity.claims.<name>` | 印のそのほかの項目 (無ければ null) | null |

- 名前はこの一覧だけ。ほかの項目は `@identity.claims.<name>` で読む。点検は、一覧に無い名前 (`@identity.deviceId` など)・名前の無い `@identity.claims`・1 つの値の下の名前 (`@identity.sub.x`・`@identity.sub.length`)・角括弧の書き方 (`@identity['sub']`) を未定義エラーにする。`@identity.scopes` は配列の操作 (`length`・`includes`) だけを、`@identity.claims.<name>` はその下の項目を続けられる (処理フローの画面の検証と `validate:samples` に出る。`check-design` には出ない)
- `ambientVariables` に宣言しない。`identity` (と `request`・`setting`。§6.7) は予約の名前で、`ambientVariables`・inputs・結果の変数 (繰り返しの変数・入力の誤りの変数を含む) の名前に使うと点検がエラーにする
- 1 つの処理フローで、呼んだ人は `@identity` か `ambientVariables` (`sessionUserId` など) の**どちらか一方**で受ける。`ambientVariables` の人の値は、要求の無い呼び出しでは埋められない (生成が止まる)
- 否定の形の条件 (`@identity.role != 'viewer'`) は、`role` が null のジョブでも真になる。役で分けるときは、許す側を書く (`@identity.role == 'admin'`) か、`@identity.kind` も見る

## 6.7 要求の頭 `@request` (組み込み。#1648)

処理を呼んだ HTTP の要求の頭。値は生成物が要求から作る (`requestHeadFrom(req)`)。要求の無い呼び出し (ジョブ・出来事の受け手) では、どれも null。

| 参照 | 値 |
|---|---|
| `@request.tokenSha256` | `Authorization: Bearer <トークン>` のトークンの sha256 (16 進の小文字)。無ければ null。トークンそのものは式から読めない (ログ・記録に残さないため) |
| `@request.method` | HTTP のメソッド (大文字) |
| `@request.path` | 要求の道 (問い合わせの `?` より前) |

- 名前はこの一覧だけ。名前の無い `@request`・一覧に無い名前・値の下の名前 (`@request.path.length`)・角括弧の書き方は、点検が未定義エラーにする (処理フローの画面の検証と `validate:samples`)
- `request`・`setting` は `identity` と同じく予約の名前で、変数 (`ambientVariables`・inputs・結果の変数など) に宣言できない。取り込みや AI の編集で入った宣言は、点検がエラーにする (#1678 のレビュー。宣言した変数が組み込みを隠す決まりは、生成と点検で同じ範囲を見るのが難しいのでやめた)
- 呼んだ相手を見分けるのは `@identity` (§6.6)。`@request.tokenSha256` は、アプリが自分で発行したトークン (エージェントの鍵など) を表の値と突き合わせるときに使う

### 6.5a `ValidationStep.fieldErrorsVar` (#1221 で明示必須化)

`ValidationStep.rules[]` の評価結果を格納する変数名を明示するフィールド。**schema-level required** (旧 `"fieldErrors"` 既定 + `@fieldErrors` 暗黙束縛は #1221 で廃止)。慣習的に `"fieldErrors"` を推奨するが、複数 validation step が並ぶ場合は step ごとに別名を付ける。

`inlineBranch.ngBodyExpression` や後続 step は **宣言された変数名そのもの** で参照する: `fieldErrorsVar: "fieldErrors"` 宣言時は `@fieldErrors`、`fieldErrorsVar: "myErrors"` 宣言時は `@myErrors`。

型は `Record<fieldName, errorMessage>`。step-local binding (`ambientVariables` への明示宣言は不要)。

## 7. runIf 連鎖規則

`runIf` はステップ実行の条件ガード。ネスト構造での評価規則を以下に規定する。

### 7.1 short-circuit

親ステップの `runIf` が false の場合、**その子ステップ (subSteps / branch 内 / loop 内 / outcomes.sideEffects 内) の runIf は一切評価されない**。子ステップの変数参照は未初期化扱い。

### 7.2 branch / loop 内の評価順序

`BranchStep.branches[i].steps[j]` の step.runIf は、

```
effective = branch.condition.evaluate() && step.runIf
```

で評価される (BranchCondition は v3 で discriminated union 化、kind=expression なら expression を、kind=tryCatch なら errorCode マッチを評価)。**branch.condition が false → step.runIf 評価不要**。

`LoopStep.steps[j]` の step.runIf は、**ループ 1 イテレーションごとに評価**される (count/condition/collection いずれでも同じ)。ループ入口で 1 回だけ評価する挙動は非採用。

### 7.3 outcomes.sideEffects

`ExternalCallOutcomeSpec.sideEffects[]` は outcome 条件 (success/failure/timeout) が matched した時のみ実行される。各 sideEffect の `runIf` は outcome matched 後に評価。

### 7.4 短絡と副作用

`runIf` 式内で副作用を起こす関数呼出は禁止 (§5 で変数代入 `=` を禁止済みのため自動的に担保)。短絡評価を前提とした同等書き換え (`@a && @a.b` 等) は安全に動作する。

## 8. idempotencyKey の評価規約

`ExternalSystemStep.idempotencyKey` は以下を満たすべし。

### 8.1 retry 間で安定

`retryPolicy.maxAttempts > 1` の場合、同一 step の複数回試行で idempotencyKey は**同じ値**でなければならない。そうでないと外部 API の冪等性保証が機能しない。

→ 実装上は step 入口で 1 回評価し、retry ループ内で再評価しない方針。

### 8.2 TX ROLLBACK 後の retry は別キー

`transactionScope` に含まれる外部呼出が ROLLBACK 後にユーザ操作で再試行された場合、**新しいリクエストとして別キー**を生成するべき。具体的には `idempotencyKey` の式が `@order.id` のような DB 永続値ではなく、`@requestId` のような**リクエスト単位の識別子**を含むのが望ましい。

### 8.3 フォールバック

`idempotencyKey` 未指定時、実装側は:
1. 外部 API が `Idempotency-Key` を必須とする場合 → UUID v4 を自動生成して送信
2. 任意の場合 → ヘッダを送信しない

スキーマでは必須化しない (多くの外部 API は Idempotency-Key をオプション扱い)。

## 9. sideEffects 内で return 禁止

`ExternalCallOutcomeSpec.sideEffects` 配列には `ReturnStep` を置けない (JSON Schema レベルで `NonReturnStep` 制約化、process-flow.v3 で discriminator も追加)。

**理由**: `outcome.action` が `"abort"` (処理中断) の意味と `return` ステップ (HTTP レスポンス返却) の意味が衝突する。

**書き方**:
- レスポンスで返したい場合: `outcome.action = "continue"` にして、外側のフロー上に ReturnStep を配置
- 処理中断する場合: `outcome.action = "abort"` のみ。body は `errorCatalog` / middleware で生成

## 10. 参照整合性

- `@identifier` が既存の `inputs[].name` / `outputBinding.name` / ループ変数 (`LoopStep.collectionItemName`) / ambient / catalog のいずれかに存在するかは、**参照整合性バリデータ** (`frontend/src/schemas/referentialIntegrity.ts`) の将来拡張で検査予定 (現状は未検査)
- catalog 階層 (`context.catalogs.errors[<key>]` 等) の存在チェックも同バリデータで実施予定
- IdentifierPath (#533 R3-1) の field 部分 (`createdOrder.order_number` の `.order_number`) は型推論側で検査

## 11. 将来の拡張余地

- `ProcessFlow.expressionLang: "js-subset" | "custom-dsl"` を追加して複数言語を併存
- 式のパース結果を AST として `parsedExpression?: AstNode` のように保持 (静的解析可能化)
- shorthand datetime 算術 (`+ 14 days`) を `duration('P14D')` への自動変換 migration script (#539 R5-3 後続)
- datetime 算術の method chain 化 (`@x.plus(duration('P2D'))`)

## 変更履歴

- 2026-12-02: §3.5 三項演算子を許容 (BNF・§5 も合わせて変更。決定は 2026-12-01、#1611)
- 2026-05-24: §3.2 designer-time alias @this/@self への言及追加 (#1301)

## 関連

- スキーマ: [`schemas/v3/process-flow.v3.schema.json`](../../schemas/v3/process-flow.v3.schema.json) (`TemplateString` ($defs) は `common.v3.schema.json#/$defs/TemplateString`、旧 `ExpressionString` は deprecated alias として retain)
- ambient 変数: [`process-flow-variables.md`](process-flow-variables.md)
- catalog: [`process-flow-runtime-conventions.md`](process-flow-runtime-conventions.md)
- workflow deadline: [`process-flow-workflow.md`](process-flow-workflow.md)
- 実例: `examples/retail/` / `examples/realestate/` (現行 canonical サンプル)
