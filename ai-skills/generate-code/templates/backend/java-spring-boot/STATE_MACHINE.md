# Java Spring Boot — 状態遷移 (state-machine) テンプレート

汎用定義 `state-machine` 1 件を写す (#1629)。役目の分け方 (表と判定 / 状態のカラムの唯一の更新 / 遷移の入口)・確かめる順・処理フローの UPDATE を store に通す決まりは、NestJS (`../typescript-nestjs/STATE_MACHINE.md`) と同じ。

| ファイル | 中身 |
|---|---|
| `statemachine/<Name>.java` | `enum <Name> { PENDING("pending", "注文済み"), ... }` (`value` は設計の `name` = DB の値、`label`)。`static <Name> fromValue(String)` (知らない値は `Invalid<Name>TransitionException`)。`INITIAL` / `isFinal()`。`static final List<<Name>> CREATABLE` (先頭に最初の状態、続けて `creatable` の印のある状態を設計の順に。#1644) と `static <Name> assertCreatable(String value, boolean fromSetting)` (外れていれば、入力は `Invalid<Name>CreateStateException`、設定は `Invalid<Name>CreateStateSettingException`) |
| `statemachine/<Name>Transitions.java` | `record Transition(<Name> from, <Name> to, String trigger, String guard, String processFlowId, String actionId)` の `List.of(...)` (設計の順に、そのまま)。`find(from, to)` / `from(state)` / `assertTransition(String from, String to)` |
| `statemachine/Invalid<Name>TransitionException.java` | `@ResponseStatus(HttpStatus.CONFLICT)`、`RuntimeException` を継ぐ。メッセージは「注文の状態を「確認済み」から「注文済み」には変えられません」の形 |
| `statemachine/Invalid<Name>CreateStateException.java` (#1644) | `@ResponseStatus(HttpStatus.UNPROCESSABLE_ENTITY)` (422)、`RuntimeException` を継ぐ。メッセージは「注文を「出荷済み」の状態では作れません (作れる状態: 注文済み・確認済み)」の形。`code` は `INVALID_CREATE_STATE` |
| `statemachine/Invalid<Name>CreateStateSettingException.java` (#1644、設定の値を使う INSERT があるとき) | `@ResponseStatus(HttpStatus.INTERNAL_SERVER_ERROR)` (500)。`code` は `INVALID_CREATE_STATE_SETTING`。設定の誤りなので利用者の入力のせいにしない |
| `statemachine/<Name>Store.java` (`stateColumn` があるとき) | `@Service`。`@Transactional public Transition transition(<主キーの型> id, <Name> to)` (版を持つ表では `boolean bumpVersion` を足し、2 引数の形は `true` で呼ぶ): 読む (無ければ 404 の例外) → `assertTransition` → 条件つき更新 → 0 行なら 409 |
| `statemachine/<Name>TransitionService.java` (`stateColumn` があるとき) | `perform(id, from, to, inputs)`。処理フローのある遷移はその Service を呼び、無い遷移は store |
| `statemachine/<Name>Guards.java` (#1646、`guardExpression` のある遷移があるとき。方針だけ) | `Map<String, Guard>` (キーは `<from>><to>`)。`Guard` は `expression`・読むカラム・`Predicate<GuardContext>`。式は `npm run export:state-machine` の `ts` を Java に直す (`?.` は null の確かめ)。**数の比べ方** (#1677): 行の数の列 (`rowColumnSpecs[].kind` が integer / number)・数のリテラル・数の設定は、すべて `BigDecimal` にそろえて `compareTo` で比べる (`==` は `compareTo(...) == 0`。`Objects.equals(5L, 5)` は偽になるので数には使わない)。数でない値どうしの `==` は `Objects.equals`、null との `==` は `== null`。先の判定は `assertCanTransition` (NestJS の「判定する所」と同じ。副作用に audit を数える・枝ごとに別の状態へ変える処理では出さない)。真偽の列 (TINYINT(1)・BIT) は `Boolean` にそろえる。条件つき更新の WHERE は、その遷移の式が読む列 (`whereColumns`。日時を除く) だけ。偽なら `<Name>GuardFailedException` (409、`code` は `TRANSITION_GUARD_FAILED`)。store が `assertTransition` のあと、更新の前に呼ぶ (NestJS の「条件の式」と同じ) |

## 条件つき更新 (Repository に足すメソッド)

```java
@Modifying
@Query("UPDATE <Entity> e SET e.<stateField> = :to, e.updatedAt = CURRENT_TIMESTAMP WHERE e.id = :id AND e.<stateField> = :from")
int updateStatusIf(@Param("id") Long id, @Param("from") String from, @Param("to") String to);
```

戻り値が 0 なら、読んだあとに別の要求が変えたので `ResponseStatusException(HttpStatus.CONFLICT, ...)`。`updatedAt` 相当のカラムが無ければ、その部分を書かない。処理フローの UPDATE (状態のカラムを変える工程) は、この Repository のメソッドを直接呼ばず、`<Name>Store.transition(...)` を呼ぶ (同じトランザクションの中で動く)。

**作るときの状態** (#1644): INSERT の値の確かめ方は NestJS と同じ (リテラルと設定の初期データの値は生成のときに `CREATABLE` と照らす。入力・設定の値は INSERT の前に `assertCreatable`)。起動のときの確かめは `@EventListener(ApplicationReadyEvent.class)` の 1 か所で設定を読み、外れていれば `log.error` で知らせる (起動は止めない。`@PostConstruct` は `@Transactional` の proxy が効く前に動くので DB を読む処理に使わない)。

**版を持つ表** (判定は NestJS の「版を持つ表」) では、`SET` に `e.version = e.version + :bump` を足す (`bumpVersion` が真なら 1、偽なら 0。JPQL の一括更新は `@Version` を自動では上げない)。呼ぶ側の SQL がもう版を上げているときだけ `false` を渡す。

状態と一緒に他のカラムを変える UPDATE (`CASE`・状態の条件・版・`RETURNING`・`affectedRowsCheck`) の写し方は、NestJS の「処理フローの UPDATE も、store を通す」の手順と同じ: `SELECT … FOR UPDATE` (native query) で行と `to_state` を先に読む → 他の `SET` を元の `WHERE` のまま `@Modifying` の native query で更新 → `to_state` が今と違う行だけ `transition`。工程のメソッドは `@Transactional`。native query で書き換えた行を store が古いまま読まないように、`@Modifying(clearAutomatically = true, flushAutomatically = true)` を付ける。

Spring では Bean が互いを constructor で受けても、`<Name>Store` と `<Name>TransitionService` を別のクラスにしておけば循環しない (処理フローの Service → Store、TransitionService → 処理フローの Service と Store)。

## テスト

- 表: JUnit 5 の `@ParameterizedTest` + `@MethodSource` で、表の遷移はすべて通る / 表に無い遷移・終わりの状態から・知らない値は `Invalid…Exception`
- Store: Repository を Mockito で偽物にし、行ける遷移は `updateStatusIf(id, from, to)` を呼ぶ / 行けない遷移は呼ばない / 0 行なら 409 / 版を持つ表では版が上がる
- 状態のカラムを他の `SET` と一緒に変える処理フロー: 0 行なら Store を呼ばない / `to_state` が今と同じなら呼ばない
