# Java Spring Boot — 状態遷移 (state-machine) テンプレート

汎用定義 `state-machine` 1 件を写す (#1629)。役目の分け方 (表と判定 / 状態のカラムの唯一の更新 / 遷移の入口)・確かめる順・処理フローの UPDATE を store に通す決まりは、NestJS (`../typescript-nestjs/STATE_MACHINE.md`) と同じ。

| ファイル | 中身 |
|---|---|
| `statemachine/<Name>.java` | `enum <Name> { PENDING("pending", "注文済み"), ... }` (`value` は設計の `name` = DB の値、`label`)。`static <Name> fromValue(String)` (知らない値は `Invalid<Name>TransitionException`)。`INITIAL` / `isFinal()` |
| `statemachine/<Name>Transitions.java` | `record Transition(<Name> from, <Name> to, String trigger, String guard, String processFlowId, String actionId)` の `List.of(...)` (設計の順に、そのまま)。`find(from, to)` / `from(state)` / `assertTransition(String from, String to)` |
| `statemachine/Invalid<Name>TransitionException.java` | `@ResponseStatus(HttpStatus.CONFLICT)`、`RuntimeException` を継ぐ。メッセージは「注文の状態を「確認済み」から「注文済み」には変えられません」の形 |
| `statemachine/<Name>Store.java` (`stateColumn` があるとき) | `@Service`。`@Transactional public Transition transition(<主キーの型> id, <Name> to)`: 読む (無ければ 404 の例外) → `assertTransition` → 条件つき更新 → 0 行なら 409 |
| `statemachine/<Name>TransitionService.java` (`stateColumn` があるとき) | `perform(id, from, to, inputs)`。処理フローのある遷移はその Service を呼び、無い遷移は store |

## 条件つき更新 (Repository に足すメソッド)

```java
@Modifying
@Query("UPDATE <Entity> e SET e.<stateField> = :to, e.updatedAt = CURRENT_TIMESTAMP WHERE e.id = :id AND e.<stateField> = :from")
int updateStatusIf(@Param("id") Long id, @Param("from") String from, @Param("to") String to);
```

戻り値が 0 なら、読んだあとに別の要求が変えたので `ResponseStatusException(HttpStatus.CONFLICT, ...)`。`updatedAt` 相当のカラムが無ければ、その部分を書かない。処理フローの UPDATE (状態のカラムを変える工程) は、この Repository のメソッドを直接呼ばず、`<Name>Store.transition(...)` を呼ぶ (同じトランザクションの中で動く)。

Spring では Bean が互いを constructor で受けても、`<Name>Store` と `<Name>TransitionService` を別のクラスにしておけば循環しない (処理フローの Service → Store、TransitionService → 処理フローの Service と Store)。

## テスト

- 表: JUnit 5 の `@ParameterizedTest` + `@MethodSource` で、表の遷移はすべて通る / 表に無い遷移・終わりの状態から・知らない値は `Invalid…Exception`
- Store: Repository を Mockito で偽物にし、行ける遷移は `updateStatusIf(id, from, to)` を呼ぶ / 行けない遷移は呼ばない / 0 行なら 409
