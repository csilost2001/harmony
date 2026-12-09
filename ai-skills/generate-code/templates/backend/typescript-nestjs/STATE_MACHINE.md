# TypeScript NestJS — 状態遷移 (state-machine) テンプレート

汎用定義 `state-machine` (`generic-definitions/state-machine/<Name>.json`) 1 件を、次の 3 つに写す (#1629)。ゴールデン: `golden-examples/retail-runtime-nestjs/src/state-machines/`。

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
| `states[].label` | `<NAME>_LABELS: Record<<Name>, string>` (エラーの文に使う。無ければ name) |
| `transitions[]` | `<NAME>_TRANSITIONS: readonly <Name>Transition[]`。`from` / `to` / `trigger` / `guard` / `processFlowId` / `actionId` を**設計の順に、そのまま**写す (足したり減らしたりしない) |
| — | `is<Name>(v)` / `<name>TransitionsFrom(from)` / `find<Name>Transition(from, to)` / `assert<Name>Transition(from, to)` (行けなければ `Invalid<Name>TransitionError`) |
| — | `class Invalid<Name>TransitionError extends ConflictException` (409。本文は `{ code: 'INVALID_STATE_TRANSITION', stateMachine, from, to, message }`) |

- 知らない状態 (DB に表にない値が入っている) も `Invalid…Error` にする
- `guard` (遷移できる条件) は**言葉**なので、machine.ts では判定しない。遷移を起こす処理フロー (`processFlowId`) の工程 (branch / validation) が確かめる。処理フローの無い遷移に `guard` があるときは、生成の報告で「条件を確かめる処理が無い」と知らせる (設計に処理フローを足すか、`guard` を外す)

## store.ts — 状態のカラムの更新を 1 か所にまとめる

`stateColumn` (`tableId` / `columnId`) の表とカラムを、`techStack.backend.orm` に合わせて更新する。手順はいつも同じ:

1. 行を読む (無ければ `NotFoundException` 404)
2. `assert<Name>Transition(今の状態, to)` (行けなければ 409。**更新しない**)
3. **条件つき更新**: `WHERE <主キー> = ? AND <状態のカラム> = <1 で読んだ状態>`。更新が 0 行なら、読んだあとに別の要求が変えたので `ConflictException` (409。`code: 'CONCURRENT_UPDATE'`)。表に `updated_at` 相当のカラムがあれば一緒に更新する

| orm | 読む | 条件つき更新 | transactionScope の中から呼ぶとき |
|---|---|---|---|
| `prisma` (既定) | `db.<model>.findUnique({ where: { id }, select: { <col>: true } })` | `db.<model>.updateMany({ where: { id, <col>: from }, data: { <col>: to } })` の `count` | 第 3 引数に `tx` を渡す (`db: Pick<Prisma.TransactionClient, '<model>'> = this.prisma`) |
| `typeorm` | `manager.findOne(<Entity>, { where: { id }, select: [...] })` | `manager.update(<Entity>, { id, <col>: from }, { <col>: to })` の `affected` | 第 3 引数に `manager` を渡す (`db: EntityManager = this.dataSource.manager`) |

主キーの型は、表の主キーのカラムの型に合わせる (Prisma の `BIGINT` は `bigint`。SERVICE.md の「BigInt の列の扱い」)。

### 処理フローの UPDATE も、store を通す

処理フローの `dbAccess` (UPDATE) が状態のカラムを変える (`SET <状態のカラム> = ...`) とき、その工程は ORM の update を直接書かず、`<name>Store.transition(id, '<to>', tx)` を呼ぶ。`to` は SQL の値 (リテラル) から取る。SQL の `WHERE ... AND <状態のカラム> IN (...)` の条件は、遷移の表の確かめと条件つき更新が代わりにするので、写さない。状態のカラムを変える INSERT は、値が `initial` の状態であることを確かめる (違えば生成の報告で知らせる)。

## transitions.ts — 遷移として動かす入口

```typescript
async perform(id, from: string, to: <Name>, inputs: <Name>FlowInputs = {}): Promise<<Name>Transition> {
  const transition = assert<Name>Transition(from, to);          // 行けなければ、処理フローを呼ばずに 409
  switch (transition.processFlowId) {
    case '<flow-id>': return (await this.<flow>.<action>({ ...inputs['<flow-id>'], <id の入力名>: id }), transition);
    default: return this.store.transition(id, to);              // 処理フローの無い遷移は、状態だけ
  }
}
```

- 処理フローのある遷移では、状態の更新は**処理フローの中** (上の「処理フローの UPDATE も、store を通す」) で起きる。`perform` は store を呼ばない (2 回更新しない)
- `<Name>FlowInputs` は、遷移に出てくる処理フローごとに、その処理フローの入力 DTO から主キーの入力を除いた型。処理フローの入力のうち、どれが主キーかは、`stateColumn.tableId` の主キーと同じ名前の入力 (例: `orderId`) で決める
- constructor は store と、遷移に出てくる処理フローの Service だけを受ける

## Module (循環させない)

| Module | 中身 | import する側 |
|---|---|---|
| `<kebab-name>-store.module.ts` (`<Name>StoreModule`) | `providers` / `exports`: `<Name>Store` だけ | 状態のカラムを UPDATE する処理フローの Module と、下の `<Name>Module` |
| `<kebab-name>.module.ts` (`<Name>Module`) | `imports`: `<Name>StoreModule` と遷移に出てくる処理フローの Module。`providers` / `exports`: `<Name>Transitions` | `AppModule` |

store を `<Name>Module` に入れると、「`<Name>Module` → 処理フローの Module → (store のため) `<Name>Module`」と循環する (Nest は起動で失敗する)。そのため store だけの Module に分ける。

## テスト (ゴールデンの `*.spec.ts`)

- machine: 表の遷移はすべて通る (`it.each`) / 表に無い遷移・終わりの状態からの遷移・知らない状態は `Invalid…Error` で 409 / 表には状態の一覧にある状態だけ
- store: 行ける遷移は条件つきで更新 / 行けない遷移は**更新せずに** 409 / 行が無ければ 404 / 読んだあとに変わっていたら 409 (上書きしない)
- transitions: 処理フローのある遷移はその処理フローを呼ぶ (store は呼ばない) / 無い遷移は store / 行けない遷移は処理フローを呼ばない
