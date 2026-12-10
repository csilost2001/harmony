# TypeScript NestJS — 状態遷移 (state-machine) テンプレート

汎用定義 `state-machine` (`generic-definitions/state-machine/<Name>.json`) 1 件を、次の 3 つに写す (#1629)。ゴールデン: `golden-examples/retail-runtime-nestjs/src/state-machines/`。版を持つ表と、状態と一緒に他のカラムを変える UPDATE の見本は `golden-examples/state-update-nestjs/` (#1644)。

| ファイル | 役目 | 生成する条件 |
|---|---|---|
| `src/state-machines/<kebab-name>.machine.ts` | 状態の一覧・遷移の表・「今の状態から行けるか」の判定。Nest の DI を使わない純粋な部品 (例外だけ `ConflictException` を継ぐ) | いつも |
| `src/state-machines/<kebab-name>.store.ts` | 状態のカラム (`stateColumn`) を変える、**ただ 1 つの入口** (`transition(id, to, db?)`) | `stateColumn` があるとき |
| `src/state-machines/<kebab-name>.transitions.ts` | 遷移として動かす入口 (`perform(id, from, to, inputs)`)。遷移に処理フローがあればそれを呼び、無ければ store で状態だけを変える | `stateColumn` があるとき |
| `src/state-machines/<kebab-name>-store.module.ts` / `<kebab-name>.module.ts` | Module (下の「Module (循環させない)」) | `stateColumn` があるとき |

## machine.ts (フィールドマッピング)

| state-machine | 生成物 |
|---|---|
| `states[].name` | `export const <NAME>S = ['a', 'b', ...] as const` と `type <Name> = (typeof <NAME>S)[number]`。値は `name` をそのまま (DB の状態のカラムの値と同じにする) |
| `states[].initial` / `final` | `<NAME>_INITIAL` / `<NAME>_FINAL` |
| `states[].creatable` (#1644) | `<NAME>_CREATABLE: readonly <Name>[]` = **先頭に最初の状態**、続けて `creatable` の印のある状態を設計の順に (印が 1 つも無ければ `[<NAME>_INITIAL]` だけ)。`assert<Name>Creatable(value, source: 'input' \| 'setting' = 'input'): <Name>` (集合にあればその状態を返す。無ければ、`input` は `Invalid<Name>CreateStateError`、`setting` は `Invalid<Name>CreateStateSettingError`) |
| `states[].label` | `<NAME>_LABELS: Record<<Name>, string>` (エラーの文に使う。無ければ name) |
| `transitions[]` | `<NAME>_TRANSITIONS: readonly <Name>Transition[]`。`from` / `to` / `trigger` / `guard` / `guardExpression` / `processFlowId` / `actionId` を**設計の順に、そのまま**写す (足したり減らしたりしない) |
| `transitions[].guardExpression` (#1646) | `<NAME>_GUARDS` / `<NAME>_GUARD_COLUMNS` / `assert<Name>Guard` / `<Name>GuardFailedError` (409) / `<Name>GuardContextMissingError` (500)。下の「条件の式」 |
| — | `is<Name>(v)` / `<name>TransitionsFrom(from)` / `find<Name>Transition(from, to)` / `assert<Name>Transition(from, to)` (行けなければ `Invalid<Name>TransitionError`) |
| — | `class Invalid<Name>TransitionError extends ConflictException` (409。本文は `{ code: 'INVALID_STATE_TRANSITION', stateMachine, from, to, message }`) |
| — | `class Invalid<Name>CreateStateError extends UnprocessableEntityException` (422。入力の値が作るときに使えない状態。本文は `{ code: 'INVALID_CREATE_STATE', stateMachine, state, allowed: <NAME>_CREATABLE, message }`) |
| — | `class Invalid<Name>CreateStateSettingError extends InternalServerErrorException` (500。設定の値が作るときに使えない状態 = 利用者ではなく設定の誤り。本文は `{ code: 'INVALID_CREATE_STATE_SETTING', stateMachine, state, allowed, message }`) |

- 知らない状態 (DB に表にない値が入っている) も `Invalid…Error` にする
- `guard` (遷移できる条件) は**言葉**なので、machine.ts では判定しない。遷移を起こす処理フロー (`processFlowId`) の工程 (branch / validation) が確かめる。処理フローも `guardExpression` も無い遷移に `guard` があるときは、生成の報告で「条件を確かめる処理が無い」と知らせる (設計に式か処理フローを足すか、`guard` を外す)
- `guardExpression` (遷移できる条件の**式**。#1646) は、下の「条件の式」のとおり machine.ts に写し、store が判定する

## 条件の式 (`transitions[].guardExpression`。#1646)

式から生成のコードへの写しは、AI が書き写さず **`npm run export:state-machine -- <workspace> [--name <Name>]`** の出力 (`guards[]`) をそのまま使う (`shared/src/stateMachineGen.ts`)。出力の `errors` が空でない遷移があれば (終了コード 1)、生成を止めて報告する (設計を直す)。

| 出力 (`guards[]`) | 生成物 (machine.ts) |
|---|---|
| `from` / `to` / `guardExpression` | `<NAME>_GUARDS['<from>><to>'].expression` (設計の式のまま。エラーの本文に使う) |
| `ts` | `test: (g) => <ts>,` (**そのまま**。`==`→`===` (null と比べるときは `==` のまま)・参照の先は `?.`) |
| `rowColumns` | `columns: [...]`。すべての遷移の和を `<NAME>_GUARD_COLUMNS` (物理名) |
| `rowColumnSpecs[]` (`column`・`prismaField`・`typeormProperty`・`kind`) | `<name>GuardRow(row)` (下の「行をそろえる」) |
| `settings` / `identity` / `inputs` (空でないもの) | `needs: ['setting' \| 'identity' \| 'inputs']` |

- 式が 1 つも無い状態遷移でも、`<NAME>_GUARDS` は空の `{}`・`<NAME>_GUARD_COLUMNS` は `[]` で作り、store の形をそろえる
- `export` の `errors` に「同じ元と先の遷移が複数」があれば生成を止める (`<NAME>_GUARDS` の鍵がぶつかり、`find(from, to)` も 1 つしか引けない。点検も warning を出す)
- `assert<Name>Guard(transition, ctx)`: 式のある遷移だけ判定する。`needs` の値を呼び手が渡していなければ `<Name>GuardContextMissingError` (`InternalServerErrorException` 500、`code: 'GUARD_CONTEXT_MISSING'`)。偽とみなさない (否定の形の式 `@identity.role != 'viewer'` が通ってしまう)。偽なら `<Name>GuardFailedError` (`ConflictException` 409、本文は `{ code: 'TRANSITION_GUARD_FAILED', stateMachine, from, to, guard, guardExpression, message }`)

### 行をそろえる (`<name>GuardRow`。#1677)

式は `@row.<物理名>` で書き、値は式の言葉の値 (数は number) として比べる。ORM の行はそのままでは合わない (TypeORM のプロパティ名は camelCase、Prisma の BIGINT は bigint・DECIMAL は Decimal、pg を直接使うと BIGINT・DECIMAL は文字列。`@row.total == 1000` が偽になる)。そこで、store は行を読んだら `<name>GuardRow(row)` で**鍵を物理名・数の列を number** にそろえてから式に渡す。

| `kind` | 写し方 (`<column>: …`) |
|---|---|
| `integer` (INT・BIGINT など) | `guardInteger(row.<名前>, '<column>')` (整数でない・安全な整数の範囲の外は `RangeError` = 500) |
| `number` (DECIMAL・NUMERIC・FLOAT など) | `guardNumber(row.<名前>, '<column>')` (数でない文字は `RangeError`。DECIMAL は number にするので、細かい桁は丸まる) |
| `boolean` (BOOLEAN・TINYINT(1)・BIT) | `guardBoolean(row.<名前>, '<column>')` (MySQL の TINYINT(1) は 0 / 1 の数、BIT は Buffer で来る。ほかの値は `RangeError`) |
| `datetime` / `string` | `row.<名前>` のまま (日時は `Date`。日時どうしを `==` で比べると、いつも偽になる。`<` `>` は比べられる) |

- `<名前>` は orm で決める: prisma は `prismaField` (PRISMA_SCHEMA.md の既定 = 物理名。camelCase と `@map` にしたプロジェクトは `npm run export:state-machine -- <ws> --prisma-naming camel` で camelCase が出る)、typeorm は `typeormProperty`。select (prisma) / `select: [...]` (typeorm) にも同じ名前を使う
- `guardInteger` / `guardNumber` / `guardBoolean` は依存の無い土台 `src/common/guard-values.ts` (見本の `golden-examples/retail-runtime-nestjs/src/common/guard-values.ts` を写す)

### 判定する所 (store と、副作用の前の先の判定)

- **store の判定 (最後の守り)**: `transition(id, to, db?, guard?)` が、状態と一緒に `<NAME>_GUARD_COLUMNS` を読み、`assert<Name>Transition` のあと、更新の前に `assert<Name>Guard(transition, { ...guard, setting, row: <name>GuardRow(row) })` を呼ぶ。偽なら**更新しない**。状態のカラムを変える唯一の入口なので、処理フローの UPDATE からも、`perform` からも、同じ判定が通る
- **条件つき更新に、その遷移の式が読んだ列も入れる** (#1677): `WHERE <主キー> = ? AND <状態> = <読んだ状態> AND <式の列> = <読んだ値>`。入れる列は export の `whereColumns` (その遷移の式が読む列から日時を除いたもの。`rowColumnSpecs` と同じ形)。`<NAME>_GUARDS` の `where` には **ORM の名前** (prisma は `prismaField`、typeorm は `typeormProperty`。物理名の `column` ではない。camelCase の ORM では ORM の行に物理名の鍵が無い) を写し、`guardWhere(transition, row)` で足す (prisma は `where: { id, status: row.status, ...guardWhere(transition, row) }`。null は Prisma が `IS NULL` にする。typeorm は `IsNull()`)。読んだあとに別の要求が式の列を変えていれば 0 行 → `CONCURRENT_UPDATE` (409)。式の無い遷移 (キャンセルなど) は、式の列が変わっても止めない
  - TypeORM のときは、`guardWhere` が読んだ値の null を `IsNull()` に直して返す (`(out as any)[p] = row[p] === null ? IsNull() : row[p]`。TypeORM の `where` に `null` をそのまま渡すと、条件が無いのと同じになる)。見本の `guardWhere` は Prisma の形 (null をそのまま渡すと Prisma が `IS NULL` にする)
  - 日時の列を WHERE に入れない理由: JS の `Date` はミリ秒、pg の TIMESTAMP は 6 桁なので、読んだ値と一致せず、いつも 0 行になりうる。日時を読む式で競合を防ぐなら、呼び手のトランザクションで行の鍵 (`SELECT … FOR UPDATE`) を取ってから store を呼ぶ (版の列は、全部の表にあるとは限らないので使わない)
- **先の判定 (#1677 の M1)**: `store.assertCanTransition(id, to, db?, guard?)` = 読む → `assert<Name>Transition` → `assert<Name>Guard` (状態は変えない)。`export` の `flowInputs[].precheck` がある処理フローの Service は、**`precheck.beforeStepId` の工程の直前**で呼ぶ: `await this.<name>Store.assertCanTransition(<dto.idInput>, <'toLiteral' か dto.toInput>, tx, { identity: ctx.identity, inputs: dto })`。外への副作用 (externalSystem・eventPublish・ほかの処理の呼び出し・AI・DB の書き込み) は戻せないので、そのあとの store の判定で偽になると、外への指示だけが残る。`precheck` は、この処理フローの遷移に条件の式があり、最初の副作用が状態の更新でないときだけ出る。
  - 副作用に数える工程: externalSystem・eventPublish・commonProcess・workflow・aiAgent・aiCall・cdc・**audit・auditLog** (断られた指示を、監査に「指示した」と残さない)・dbAccess の SELECT と LOCK 以外
  - **tx を渡さない**: `beforeStepId` は一番上の工程なので、最初の副作用が `transactionScope` の中にあっても、先の判定はその前 (トランザクションの外) で走る。`assertCanTransition(id, to, undefined, { identity, inputs })` と呼ぶ (読むだけ。最後の守りは、トランザクションの中の store の判定)
  - 先に確かめられないときは `precheck` を出さず、`notes` と点検の warning に出るので、生成の報告で知らせる: 主キーの入力が無い / **状態を変える UPDATE が複数あり値が違う** (枝ごとに別の状態へ変える。最初の UPDATE の状態で判定すると、別の枝の正しい遷移 (却下など) が止まる) / **状態の更新までの工程が、式の読む列を書く** (状態を変える UPDATE 自身の SET が書く場合も。書く前の値で判定してしまう。失敗の後片付けは、下の行き先の数えと同じく見ない) / 状態に入れる値が CASE など (下の「状態に入れる値が CASE のとき」)
  - 行き先の数え方: catch の枝 (`tryCatch`)・外の呼び出しの失敗 / 時間切れの枝 (`externalOutcome` の failure / timeout) と `outcomes` の failure / timeout の `sideEffects`・`onRollback` の UPDATE は数えない。失敗の後に走る後片付け (`SET status = 'failed'` など) で、先の判定は本筋の行き先のためのもの

#### 状態に入れる値が CASE のとき

状態に入れる値が CASE など (リテラルでも入力でもない) の処理フローは、先の判定を出さず warning にする。下の「処理フローの UPDATE も、store を通す」の手順 1 の SELECT (行ごとの `to_state`) を副作用の前に先に流せば、行ごとの行き先で先に判定できるが、生成が処理の順を組み替えることになるので、今回はしない。外への副作用が要るなら、設計で状態の値を決めてから (分岐で枝ごとにリテラルの UPDATE に分ける) 副作用を置く
  - 遷移の `processFlowId` に無いのに状態のカラムを変える処理フローは、先の判定と `@inputs` の対象外 (store の判定だけ)。点検が info で知らせる
- 第 4 引数 `guard: <Name>GuardInput = {}` (`{ identity?, inputs? }`) は、式が `@identity`・`@inputs` を読む状態遷移でだけ意味を持つ。版を持つ表の `{ bumpVersion }` と合わせるときは、1 つの物 `{ bumpVersion?, identity?, inputs? }` にまとめる
  - `identity`: 処理フローの Service から呼ぶときは、その処理の呼び出し元 (`ctx.identity`。#1645 の `@identity`)。ジョブからは `systemContext(...)` の値 (`role` は null)。**状態のカラムを変える処理フローの工程は、どれも identity を渡す** (渡さないと、式が `@identity` を読む遷移で 500)
  - `inputs`: **遷移を起こす処理フロー (`processFlowId`) だけ**が、自分の入力 (DTO) を渡す。式の `@inputs.<名前>` は、その処理フローの入力の名前 (点検が照らす)。ほかの処理フロー・ジョブは渡さない (式が `@inputs` を読む遷移をそれらが起こすと 500。設計で、その遷移を起こす処理フローを結ぶ)
  - `setting`: **呼び手は渡さない**。式が `@setting` を読む状態遷移では、store が生成物の設定の部品 (`@setting.*` を読む部品) を constructor で受け、`needs` に `setting` がある遷移の判定の前に、式が読む名前 (`export` の `settings`) だけを読んで `setting` に入れる (#1677 で一意に決めた)
- `@row` は、**更新の直前の行** (同じトランザクションで先に変えた他の欄を含む。「処理フローの UPDATE も、store を通す」の手順 2 のあと)。例: 回数を 1 増やしてから遷移する処理では、`@row.review_rounds` は増やしたあとの値 (先の判定は増やす前の値で判定する。どちらでも通る式にする)
- **複数の行をまとめて変える処理フロー** (「処理フローの UPDATE も、store を通す」の手順 3) で、1 行でも式が偽なら、409 でトランザクション全体を戻す (止める。#1677 で決めた)。見直しの周回のジョブのように、条件に合わない行を飛ばして続けたいときは、同じ条件を元の SQL の `WHERE` にも書く (合わない行は 0 行として読まれず、store を呼ばない)
- 式で書けない条件 (別の表の値・件数を数える条件・外の相手への問い合わせ) は `guard` (言葉) のまま、遷移を起こす処理フローの工程が確かめる。言葉の `guard` のうち式で書ける部分だけを `guardExpression` に書いてよい (式は必要条件。残りは処理フロー)

## store.ts — 状態のカラムの更新を 1 か所にまとめる

`stateColumn` (`tableId` / `columnId`) の表とカラムを、`techStack.backend.orm` に合わせて更新する。署名は `transition(id, to, db?, options?)`。手順はいつも同じ:

1. 行を読む (無ければ `NotFoundException` 404)
2. `assert<Name>Transition(今の状態, to)` (行けなければ 409。**更新しない**)
3. **条件つき更新**: `WHERE <主キー> = ? AND <状態のカラム> = <1 で読んだ状態>` (条件の式があれば、式が読んだ列の読んだ値も。上の「判定する所」)。更新が 0 行なら、読んだあとに別の要求が変えたので `ConflictException` (409。`code: 'CONCURRENT_UPDATE'`)。表に `updated_at` 相当のカラムがあれば一緒に更新する。**版を持つ表**なら版も 1 上げる (下の「版を持つ表」)

### 版を持つ表

`stateColumn` の表に、物理名が `version` か `lock_version` の整数のカラムがあれば、版を持つ表とする。状態が変われば版も変わらないと、画面や API が持つ古い版での更新が通ってしまうので、store の条件つき更新は版も上げる。

- 4 つ目の引数 `options: { bumpVersion?: boolean } = {}` を持ち、**既定は上げる** (prisma: `data: { ..., version: { increment: 1 } }`、typeorm: `version: () => 'version + 1'`)
- 呼ぶ側の SQL がもう版を上げている (下の「処理フローの UPDATE も、store を通す」の「他の SET」に `version = version + 1` がある) ときだけ `{ bumpVersion: false }` を渡す (2 回上げない)
- 版の無い表の store には、`options` を作らない

| orm | 読む | 条件つき更新 | transactionScope の中から呼ぶとき |
|---|---|---|---|
| `prisma` (既定) | `db.<model>.findUnique({ where: { id }, select: { <col>: true } })` | `db.<model>.updateMany({ where: { id, <col>: from }, data: { <col>: to } })` の `count` | 第 3 引数に `tx` を渡す (`db: Pick<Prisma.TransactionClient, '<model>'> = this.prisma`) |
| `typeorm` | `manager.findOne(<Entity>, { where: { id }, select: [...] })` | `manager.update(<Entity>, { id, <col>: from }, { <col>: to })` の `affected` | 第 3 引数に `manager` を渡す (`db: EntityManager = this.dataSource.manager`) |

主キーの型は、表の主キーのカラムの型に合わせる (Prisma の `BIGINT` は `bigint`。SERVICE.md の「BigInt の列の扱い」)。

### 処理フローの UPDATE も、store を通す

処理フローの `dbAccess` (UPDATE) が状態のカラムを変える (`SET <状態のカラム> = ...`) 工程は、状態のカラムを ORM の update や SQL で直接書かず、`<name>Store.transition(...)` で変える。INSERT (状態のカラムに値を入れて行を作る工程) は、入れる値を「作るときに使える状態」(`<NAME>_CREATABLE` = 最初の状態と `creatable` の印のある状態。#1644) で確かめる:

- 値がリテラル: 生成のときに集合と照らす。外れていれば、**その処理フローの Service を生成せず**、生成の報告で知らせる (設計の状態機械に `creatable` の印を足すか、INSERT の値を直す)
- 値が設定 (`@setting.<名前>`): 生成のときに、設定の初期データ (seed-data) のその行の値も集合と照らす。外れていれば、リテラルと同じく生成せずに報告する (印の付け忘れを、動かす前に見つける)。実行のときは、INSERT の前に `assert<Name>Creatable(値, 'setting')` を呼ぶ (外れれば 500 `INVALID_CREATE_STATE_SETTING`、行を作らない。動いている途中で設定を変えた場合の守り)
- 値が入力・変数 (`@inputs.<x>` など): INSERT の前に `assert<Name>Creatable(値)` を呼ぶ (外れれば 422 `INVALID_CREATE_STATE`、行を作らない)
- 起動のとき: 設定の値を使う INSERT があれば、`<kebab-name>.module.ts` の `<Name>Module` の `onApplicationBootstrap()` で 1 回だけ設定を読み、集合に無ければ `Logger.error` で知らせる。**起動は止めない** (止めると、その設定を画面から直せなくなる。守りは INSERT の前の確かめ)。アプリに設定を変える処理があれば、変えるときにも `assert<Name>Creatable(値, 'setting')` で確かめる

元の SQL の形は、次の 2 つに分かれる。

| 元の SQL | 写し方 |
|---|---|
| `SET` が状態のカラムだけ (`updated_at` は数えない) で、値がリテラル、`WHERE` が主キーだけ | `await <name>Store.transition(id, '<to>', tx, { identity: ctx.identity })` の 1 行 (遷移を起こす処理フローなら `inputs: dto` も) |
| それ以外 (他の `SET` がある / 値が `CASE`・`@inputs.<x>`・変数 / `WHERE` に状態や版の条件がある / `UPDATE … FROM` / `RETURNING` / `affectedRowsCheck` がある) | 下の手順 |

**`WHERE` の条件は、状態の条件 (`state IN (...)` など) も含めて写す。** 落とすと、元は 0 行で何もしなかった行 (状態がもう進んでいたカードなど) が store の 409 になり、見直しの周回のジョブがそこで止まる。0 行なら store を呼ばない。

#### 手順 (1 つのトランザクションの中で)

1. **行と `to` を読む**: `SELECT <主キー>, <状態のカラム>, <状態に入れる式> AS to_state FROM <表> WHERE <元の WHERE> FOR UPDATE`。`<状態に入れる式>` は元の `SET <状態のカラム> =` の右辺をそのまま (`CASE` など)。右辺がリテラルや `@inputs.<x>` だけなら `to_state` は読まず、その値を `to` にする (知らない値は store が 409)。**必ず 2 の更新より先に読む** (SQL の `SET` の右辺は更新前の値を見る。後で読むと `attempts + 1` や `version = @inputs.version` がずれる)。`FOR UPDATE` は postgresql / mysql だけ (sqlite は書き手が 1 つなので付けない)。`UPDATE … FROM u` は `FROM <表> a, u … FOR UPDATE OF a` にする
2. **他の `SET` を、元の `WHERE` のまま更新する** (状態のカラムの代入だけを除く。右辺の `CASE` も SQL のまま)。`affectedRowsCheck` はこの更新の件数で確かめる。件数が手順 1 で読んだ行数と違えば、`ConflictException` (`code: 'CONCURRENT_UPDATE'`) で全部を戻す。他の `SET` が無ければ、この更新は書かず、`affectedRowsCheck` は手順 1 で読んだ行数で確かめる
3. **読んだ行ごとに、`to_state` が今の状態と違うときだけ** `transition(行の主キー, to_state, tx, { identity: ctx.identity })` を呼ぶ (遷移を起こす処理フローなら `inputs: dto` も。上の「判定する所」) (同じなら呼ばない。表に自分への遷移が無ければ、呼ぶと 409 になる)。手順 2 の `SET` に `version = version + 1` があれば `{ bumpVersion: false }` を渡す
4. `RETURNING` があれば、手順 2 か 3 のあとに同じ主キーの行を読んで返す (状態のカラムを返すなら、手順 3 のあと)。0 行なら、元と同じく結果は空

`transactionScope` の中の工程はその `tx` を使う。**外の工程は `this.prisma.$transaction(async (tx) => { ... })` で包む** (typeorm は `this.dataSource.transaction(async (manager) => { ... })`)。包まないと、他の `SET` だけが書かれて状態が変わらない行が残る。

```typescript
// 元の SQL: UPDATE card SET state = CASE WHEN attempts + 1 > @setting.retryMax THEN 'Stopped' ELSE 'Ready' END,
//           attempts = attempts + 1, version = version + 1 WHERE id = @r.cardId AND state IN ('Working', 'Reviewing')
await this.prisma.$transaction(async (tx) => {
  const rows = await tx.$queryRaw<{ id: bigint; state: string; to_state: CardState }[]>`
    SELECT id, state, CASE WHEN attempts + 1 > ${retryMax} THEN 'Stopped' ELSE 'Ready' END AS to_state
      FROM card WHERE id = ${cardId} AND state IN ('Working', 'Reviewing') FOR UPDATE`;
  const count = await tx.$executeRaw`
    UPDATE card SET attempts = attempts + 1, version = version + 1
     WHERE id = ${cardId} AND state IN ('Working', 'Reviewing')`;
  if (count !== rows.length) throw new ConflictException({ code: 'CONCURRENT_UPDATE', message: '…' });
  for (const row of rows) {
    if (row.to_state !== row.state) await this.cardStateStore.transition(row.id, row.to_state, tx, { bumpVersion: false, identity: ctx.identity });
  }
});
```

## transitions.ts — 遷移として動かす入口

```typescript
async perform(id, from: string, to: <Name>, inputs: <Name>FlowInputs = {}, identity?: CallerContext): Promise<<Name>Transition> {
  const transition = assert<Name>Transition(from, to);          // 行けなければ、処理フローを呼ばずに 409
  switch (transition.processFlowId) {
    case '<flow-id>': return (await this.<flow>.<action>({ ...inputs['<flow-id>'], <id の入力名>: id }), transition);
    default: return this.store.transition(id, to, undefined, { identity }); // 処理フローの無い遷移は、状態だけ (式が @identity を読むときのため、呼び手を渡す)
  }
}
```

- 処理フローのある遷移では、状態の更新は**処理フローの中** (上の「処理フローの UPDATE も、store を通す」) で起きる。`perform` は store を呼ばない (2 回更新しない)
- `<Name>FlowInputs` は、遷移に出てくる処理フローごとに、その処理フローの入力 DTO から、**主キーの入力** (`idInput`) と**状態に入れる入力** (`toInput`) を除いた型 (`Omit<Dto, '<idInput>' | '<toInput>'>`)。どちらも **`npm run export:state-machine` の `flowInputs[]`** をそのまま使う (#1646)
  - `idInput`: 表の主キーと同じ名前の入力 (`id`)、または `<表>Id` (`orders` → `orderId`)
  - `toInput`: その処理フローの UPDATE が `SET <状態のカラム> = @inputs.<x>` と書く入力 (例: harbor の `card-transition` の `to`)。`perform` が引数の `to` で埋める (呼び手が二度書かない・食い違わない)。状態をリテラルで入れる処理フロー (`SET status = 'shipped'`) には無い
  - `callerInputs`: 残りの入力 (版 `version`・理由など)。型に残り、呼び手が渡す。`required` のものが 1 つでもあれば、`perform` はその処理フローの入力が無いとき `TypeError` で止める (見本の `shipment-dispatch`)
  - 呼ぶ形: `this.<flow>.<action>({ ...input, <idInput>: id, <toInput>: to }, ctx)`。`notes` が空でないときは、生成の報告で知らせる (主キーの入力が無い処理フローは、遷移の入口から呼べない)
- `perform` は、処理フローの無い遷移で store を呼ぶとき、呼び手の `identity` (式が読むとき) を第 4 引数で渡す。処理フローのある遷移では、処理フローが store を呼ぶときに渡す
- constructor は store と、遷移に出てくる処理フローの Service だけを受ける

## Module (循環させない)

| Module | 中身 | import する側 |
|---|---|---|
| `<kebab-name>-store.module.ts` (`<Name>StoreModule`) | `providers` / `exports`: `<Name>Store` だけ | 状態のカラムを UPDATE する処理フローの Module と、下の `<Name>Module` |
| `<kebab-name>.module.ts` (`<Name>Module`) | `imports`: `<Name>StoreModule` と遷移に出てくる処理フローの Module。`providers` / `exports`: `<Name>Transitions` | `AppModule` |

store を `<Name>Module` に入れると、「`<Name>Module` → 処理フローの Module → (store のため) `<Name>Module`」と循環する (Nest は起動で失敗する)。そのため store だけの Module に分ける。

## テスト (ゴールデンの `*.spec.ts`)

- machine: 表の遷移はすべて通る (`it.each`) / 表に無い遷移・終わりの状態からの遷移・知らない状態は `Invalid…Error` で 409 / 表には状態の一覧にある状態だけ / 作るときに使える状態は通り、ほかは入力なら 422・設定なら 500 (#1644)
- 状態を入れて作る処理フロー (#1644): 作るときに使えない状態では INSERT しない
- store: 行ける遷移は条件つきで更新 / 行けない遷移は**更新せずに** 409 / 行が無ければ 404 / 読んだあとに変わっていたら 409 (上書きしない) / 版を持つ表では版も上がる (`bumpVersion: false` なら上げない)
- 状態のカラムを他の `SET` と一緒に変える処理フロー: 0 行なら store を呼ばない / `to` が今と同じなら呼ばない / `affectedRowsCheck` の違反では何も呼ばない
- transitions: 処理フローのある遷移はその処理フローを呼ぶ (store は呼ばない) / 無い遷移は store / 行けない遷移は処理フローを呼ばない
- 条件の式 (#1646): 見本の `<NAME>_GUARDS` が設計の式と `export:state-machine` の `ts` にそろう (`backend/src/generateCodeStateMachine.test.ts`) / 真なら通り、偽なら**更新せずに** 409 `TRANSITION_GUARD_FAILED` / 式の無い遷移は判定しない / `needs` の値が無ければ 500 / 数の列は文字列・Decimal でも数として比べる / 読んだあとに式の列が変われば 409 `CONCURRENT_UPDATE` / `assertCanTransition` は状態を変えない / 先の判定のある処理フローは、偽のとき外への副作用も監査も起こさない (見本の `retail-external-nestjs`) / 式の無い遷移は、式の列が変わっても止めない / 真偽の列は Buffer・0 / 1 でも boolean で比べる
