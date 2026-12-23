---
description: "点検の設定 design-check.json (要確認の抑制・独自の検査ルール)"
status: current
category: design
---

# 点検の設定 (`design-check.json`)

要確認事項の**抑制**と、プロジェクト独自の**検査ルール**を置く設定ファイル。場所は `<データフォルダ>/design-check.json` (例: `examples/retail/harmony/design-check.json`)。設計の原本ではなく運用の設定なので、`schemas/v3` には載せず、コード側 (`@harmony/shared` の `parseCheckSettings`) で検証する。git で、設計と一緒にチームで共有できる。

```json
{
  "version": 1,
  "suppressions": [
    { "key": "i-f307b62378933667", "reason": "ログアウトは、誰でも実行できる操作のため", "expiresOn": "2027-03-31", "by": "設計者", "at": "2026-10-14T00:00:00.000Z",
      "severity": "warning", "section": "処理フロー ヘッダーガジェット処理", "message": "更新を伴う操作「ログアウト処理」…" }
  ],
  "rules": [
    { "id": "table-description", "name": "テーブルの説明は必須", "target": "table", "path": "description", "check": { "type": "required" }, "severity": "warning" }
  ]
}
```

## 検査の内容 (要確認事項)

`designer__check_design` / `npm run check:design` / 設計書の「要確認事項」は、同じ検査を使う。主なもの:

- **設計どうしの参照の整合** (`shared/src/analysis/integrity.ts`): 処理フローの `meta.screenId`・DB アクセスの `tableId`・画面遷移の `targetScreenId`・`return` の `responseId`、画面項目の結びつき先のテーブルとカラム・イベントが呼ぶ処理フロー / アクション、テーブルの外部キーの参照先、規約の参照 (`@conv.limit.*` `regex` `msg` `role` `permission`。その種類の定義が 1 つもないときは見ない — 規約が読めていないと全部が未定義になるため。`@conv.limit.max-1` のように式が続く参照・`product:view` の形の権限キーも扱う)、`inlineBranch.ngResponseId` が `responses` にあること、分岐の道の条件が空、同じアクションでの工程 id の重複、外部システムの工程の応答の伏せ字 (`responseRedaction`。型も決まった組も無い・正規表現として読めない・空に合う型・`fireAndForget` の工程に書いている・preset と `scope: match` を一緒に書いている。#1653) (警告)。伏せ字の見る欄 (`fields`) が道の形でないとき (例: `a-b`) は**エラー** (その欄は使われず、何も伏せずに秘密が流れるため。流しの `relay.redaction` も同じ)。アクションをまたぐ同じ工程 id は**情報** (動作は壊れないが、工程を id で指す操作は、最初に見つかったアクションに当たる)
- **スキーマの参照の宣言 (`x-ref-kind`)**: スキーマで「テーブル・画面・処理フローを指す id」と宣言された項目は、どこに書かれていても (テストの前提データの中でも) ないものを指せば指摘する。同じ設計の中で同じ参照が何度もあれば 1 件にまとめて「ほか N か所」と書く。項目と種類の一覧は `docs/spec/schema-refs.json` ([ADR 0009](../decisions/0009-ref-kind-annotation.md))
- **設計の書き間違い** (`shared/src/analysis/designLint.ts`。試験は `shared/src/analysis/designLint.test.ts`): そのまま DDL・実装にすると動かない、または意図と違う結果になる書き方
  - テーブル: 桁数 (`length`) か小数の桁数 (`scale`) のない `DECIMAL` / `NUMERIC` (DDL では `DECIMAL(10, 2)` / `DECIMAL(<length>, 2)` になり、率が丸まる)・外部キーの列と参照先の列の型 / 長さ / 列の数の食い違い・同じ索引 (列の並び・並び順・方式・部分索引の条件・一意かどうかまで同じ)・カラムの物理名の重複 (以上は警告)。**情報**: 一意の索引と同じ形の一意でない索引、主キー / 一意制約と同じ並びの索引、主キー / 一意制約 / ほかの索引の先頭と同じ並びの索引 (代用先は、要らないと指摘していないものから選ぶ)。部分索引 (`where`)・B-tree 以外の方式 (`method`)・降順を含む複数列の索引は、ほかで代用できるとは限らないので、情報の対象にしない。一意の索引は、制約の役目があるので、代用の指摘をしない
  - 仮の ID (#1763): 作成の窓が入れた仮の ID (`screen-001` など。以前の「仮の ID を付ける」の `<頭>-<16 進 8 桁>` も) が残っている画面・テーブル・処理フロー・業務フロー・帳票・ビュー定義、仮の物理名 (`table_001`。DB のテーブル名になる) のテーブル (**情報**。直し方は「ID 変更」。シーケンス・DB ビュー・ページレイアウトはサーバの点検 `collectTemporaryIdIssues` が同じ文で出す)。決まりは [ui-first-run-ux.md](ui-first-run-ux.md) 3.1
  - 名前: 画面・処理フロー・テーブルの表示名の重複 (同じ種類の中だけ。画面「注文」とテーブル「注文」は指摘しない)・テーブルの物理名の重複 (大文字・小文字だけが違うものも。文言を分ける)・同じ画面の中の画面項目の ID の重複 (警告)
  - 処理フローの式: 式の欄 (`expression` `condition` `runIf` `bodyExpression` `ngBodyExpression` `countExpression` `conditionExpression` `collectionSource` `deadlineExpression` `payload` `userExpression` `escalateAfter` `idempotencyKey` `initialValue` と、`argumentMapping` の値) に、式の言語 ([process-flow-expression-language.md](process-flow-expression-language.md) §4) にない関数 (前に `.` `@` の付かない `名前(`。`duration(` は可) を書いている (警告)。SQL の `COALESCE(...)` を式に書く誤りが多いので、SQL の関数には案内を変える。`new Date()` のような生成・文字列の値の中・人向けの自由記述 (`validation.conditions`・説明)・外部の呼び出しの成功判定 (`successCriteria`。regex / jsonpath / xpath の式) は見ない。入れ子の工程 (道の中・検証の ok / ng・失敗時の副作用) の式は、その工程の指摘として 1 回だけ出す。業務の関数は、関数のカタログに宣言して `@fn.<名前>(…)` と書く。HTTP の `body`・キャッシュの `key` は、欄の名前がほかの意味でも使われるので見ていない
  - 処理フローの式 (書けない書き方): 同じ式の欄 (上の行の欄と同じ) に、式の仕様 [§5「許容されない構文」](process-flow-expression-language.md) の書き方 (スプレッド `...`・`===` / `!==`・代入 `=` `+=` など・`++` / `--`・`function`・`var` / `let` / `const`・`new` / `this`・`Math` と `duration` 以外のグローバル (`Date` `JSON` `Object` など)・正規表現リテラル `/…/`・テンプレート文字列 (バッククォート)・`async` / `await`) を書いている (警告。HM-335)。種類ごとに、同じ欄で 1 件 (`===` と `!==` は 1 件)。文字の値の中・SQL・人向けの自由記述は見ない。`@conv.msg.<key>(name=式)` の `name=` は代入ではないので見ない。直し方は警告の文に書く (`===` → `==`、スプレッド → 項目を名前で並べたオブジェクト、`new Date().toISOString()` → `@fn.now()` (関数のカタログに `now` を宣言。[標準の関数](process-flow-expression-language.md))、テンプレート文字列 → `+` での結合)。見本 (`examples/`) は、この警告が 0 件になるよう §5 の中の書き方にそろえてある。仕様の側 (§5) を広げるかどうかは、この点検の対象外 (方針の判断)
  - 処理フローの式の `@setting.<名前>` が、設定の目録 (設定のテーブル `setting` / `settings` の seed-data の `key` 欄) のキーから作れない (警告。#1648)。名前は、キーを `.` で区切り、2 つ目からの先頭の 1 字を大文字にしてつなぐ (`agent.propose.perCard` → `@setting.agentProposePerCard`。[process-flow-expression-language.md](process-flow-expression-language.md) §4.5)。近いキーがあれば案内する。目録 (設定の seed-data) が設計に無いときは、突き合わせない。式の欄だけでなく、処理フローの文字の値のどこに書いても見る
  - 関数の目録 (`@fn.*`) の同じ名前の関数の signature が、プロジェクト共通の目録 (`catalogs/external.json`) と処理フローの目録で違う (エラー)、処理フローどうしで違う (警告。#1648)。実装は 1 つなので、そろえる。引数の名前の違いは問わない。signature に返りの型が無ければ目録の `returnType` で比べる
  - 処理フローの SQL: DB アクセスの `sql` の中に JavaScript の一覧の関数 (`.map(` `.filter(` など) がある (警告。SQL のコメント・文字列の値の中は見ない)。矢印 (`=>`) だけでは指摘しない (PostgreSQL / Oracle の名前つき引数 `make_interval(days => 1)` は正しい SQL)
  - 処理フローの入力: アクションの入力のうち、どの工程からも読まれていないもの (**情報**。入力ごとに 1 件)。読み方は `@名前`・`@inputs.名前`・`@inputs['名前']`・検証の `rules[].field` (`@` なしの名前)。`@inputs` をまるごと渡す工程があるとき・工程が 1 つもないときは見ない
  - 入力の検証 (#1647): 検証の工程に `rules` が無く文章 (`conditions`・説明) だけ、`rules` に確かめる値が無い (`regex` に `pattern` / `patternRef` が無いなど)、`custom` に `condition` が無い (いずれも警告)。`custom` の式が 1 つの欄の長さ・範囲の比較だけなら、`rules` の `maxLength` / `minLength` / `range` で書ける (info)。`rules` から DTO と画面の確かめを作るのは `npm run export:validation` ([code-generation.md](code-generation.md))
- **共通処理と取引 (#1686。`shared/src/analysis/transactionChecks.ts`)**: アクションが `transaction: "mandatory"` (取引の中でだけ呼ばれる処理) の共通処理を、`commonProcess` で取引の外から呼んでいる (**エラー**。取引の中 = `transactionScope` の `steps[]` の中、または呼び元のアクション自身も `mandatory`)。取引の中で呼ぶ共通処理 (さらに呼ぶ先もたどる) が `externalSystem` を含む (**警告**。呼ぶ先の `onCommit`・`onRollback` の中と `fireAndForget: true` は除く)。仕様: [process-flow-transaction.md](process-flow-transaction.md) §2.2
- **画面の動きと結び (#1768。`shared/src/analysis/screenBehavior.ts`。試験は `screenBehavior.test.ts`)**: 仕様は [screen-unified-editor.md](screen-unified-editor.md) 2.3.3・5 章。文の終わりの `(binding)` / `(props.screenRef)` は欄のキーで、画面の右の詳細の飛び先を引く (`shared/src/screenEditorTerms.ts` の `issueFieldKey` → `screenItemFieldTarget`)
  - 入力の項目の結び (どれも**情報**。入力 `in` の項目だけを見る。表示・入力と表示の項目には出さない): (1) 列に結んだ入力の項目の表ごとに、その画面のどのイベントの処理 (呼ぶ共通処理 `commonProcess` もたどる) も、その表を追加・更新していない (`SELECT` / `DELETE` / `LOCK` のほかの操作は、書くとみなす)。イベントの無い画面も出す (2) 呼ぶアクションが、項目の値 (渡す値 `argumentMapping` が `@this.item.<ID>` / `@screen.<この画面>.item.<ID>` だけの入力。その項目自身のイベントでは `@self` / `@self.value` も同じ項目の値とみなす) を、結びと同じ表の別の列に書く。`INSERT … (列) VALUES (…)` と `UPDATE … SET 列 = …` の SQL から読み取れるときだけ比べ (自然文だけ・`INSERT … SELECT` などは比べない)、結んだ列にも書くなら出さない。物理名の無い列 (書きかけ) に結んだ項目は比べない (3) ビューの列・計算式・カタログを、入力の項目に結んでいる。結びは宣言で、実際に書くのは処理フローの工程なので、知らせは情報だけ
  - ボタンの終わったら (項目にイベントがあり、部品に行き先の画面 `props.screenRef` もあるボタン): 呼ぶアクションで**必ず通る**画面遷移の工程があり、行き先が違う (**警告**。処理フローの遷移が先に効き、ボタンの行き先は使われない)。必ず通るのは、最上位 (分岐の外。条件の無い取引の囲み `transactionScope` の本体の中も最上位と同じ。確定のあと・取り消しのとき `onCommit` / `onRollback` の中は除く) にあり、条件 (`runIf`) が無く、その手前に途中で終わる・飛ぶかもしれない工程 (条件つきの `return`・`return` や `jump` を中に含む分岐などの工程・`jump`) が無いものだけ。手前に条件の無い最上位の `return` があれば、そのあとの画面遷移は通らないので見ない。行き先が同じ・通らない道があるかもしれない画面遷移だけがある (**情報**。それがどれもボタンの行き先と同じなら「重なっています」)。イベントと行き先の両方を持つボタンそのもの (**情報**。前の版では、この行き先の意味 (押す前に移るか・処理が成功したあとに移るか) が決まっていなかった。いまは成功したあとに移ると読む)。独自部品の中のボタンも見る
  - 書きかけの設計 (一覧の中の null・ID や物理名の無い項目・物でない欄) でも例外にならず、読める所だけを点検する。SQL は正規表現の後戻りを使わず、長さに比例する時間で読む
- **共通処理の呼び出しの契約**: `commonProcess` の `argumentMapping` が、呼び先の入力に無い名前を渡していないか、呼び先のアクションが 1 つのとき必須の入力 (既定値なし) に渡しているか
- **状態遷移・初期データ・非機能要件・ジョブ** (`shared/src/analysis/genericChecks.ts`): 最初の状態が 1 つ・たどり着けない状態・行き止まり・初期データのカラム / 必須 / 型 / 長さ / 主キーの重複・cron の形 など。項目の一覧は [generic-definition-layer.md](generic-definition-layer.md) §4.2.1
- **DB の関数 (#1687。`shared/src/analysis/genericChecks.ts`)**: 処理フローの dbAccess の SQL・別の (または自分自身の) 関数の本体・テーブルのトリガー / CHECK 式 / 列の既定値・ビュー定義の query の中の `名前(…)` のうち、名前が db-function と一致するものの引数の数が定義と違う (**エラー**)、同じ名前の db-function が 2 つ・引数の名前の重複 (**エラー**。オーバーロードは、いまは許さない)、本体が空 (警告)。トリガーの関数 (返りが trigger) は引数の数を照らさず (トリガーの引数は TG_ARGV の文字列)、トリガーの外から呼んでいたら error。定義に無い名前 (組み込みの関数) は知らせない。どこからも呼ばれない関数 (返りが trigger のものを除く) は、設計の分析の「未使用」に出る。詳細: [generic-definition-layer.md](generic-definition-layer.md) §4.2.2
- **結果の形 (`outputBinding.shape`)**: 一覧と宣言した変数を項目名で読む・1 件と宣言した変数を添字や `.map` で読む食い違い
- **スキーマ違反** (警告): 画面・テーブル・処理フローに加え、シーケンス・DB ビュー・ビュー定義・ページレイアウト・業務フロー・帳票・汎用定義も検査する (#1638)。工程は、その**種類 (kind) の定義に対してだけ**検査し直した違反を出す (工程は 26 種類の oneOf で、そのまま検査すると 1 つの項目の不足で 100 件以上並ぶ)。種類の綴り間違いは kind の違反 1 件
- 画面・テーブル・業務フロー・帳票・権限・CRUD・SQL の重複 など (各仕様書)

細かい契約 (式の中の変数・SQL の列・画面項目の型 ほか) は `cd frontend && npm run validate:samples -- ../examples/<project-id>` と画面の欄の直下の指摘が見る。

**直し方 (`hint`)**: `designer__check_design` の指摘には、直し方の案内が付く (`shared/src/analysis/issueHints.ts`。指摘の**機械向けの文** (`detail`、下の「指摘の文と位置」) の型から決める機械的な案内で、付かない指摘もある)。`shared/src/analysis/integrity.test.ts` が、規則ごとに実際の文言を通して、付くことを見張る。

## 指摘の文と位置 (#1785)

指摘は 3 つを持つ。どの点検の指摘も同じ形 (設計の点検・独自ルール・スキーマの検査・仮の ID・ファイルの健全性・読めなかったファイル)。

| 欄 | 中身 | 使う所 |
|---|---|---|
| `message` (人向けの文) | 列・項目・工程・処理を**表示名**で書く。内部の ID (`col-06`・`step-03`・`act-001`) と欄の道 (`binding.ref.columnId`)・設計の中の位置 (`/actions/0/steps/2`) は出さない。名前の無いものは「名前の無い項目 (3 番目)」「名前の無い列 (2 番目)」、工程は処理記述表と同じ番号「工程 4-A-1「返す」」で書く。指している先が無い列・応答は「列」「返す応答」とだけ書く (どれかは文の残りで分かる)。画面・テーブル・処理フローの ID は、作るときに利用者が付けて一覧に出る名前なので、無いものを指すときは ID で書く | 画面 (設計の分析・編集画面の指摘)・書き出す設計書・端末の 1 行目 |
| `detail` (機械向けの文) | これまでの文そのまま (ID と欄の道を含む)。1 文字も変えない | AI (MCP)・端末の 2 行目・**抑制の印** (`issueKey`)・**直し方の案内** (`issueHint`) |
| `location` (位置) | `field` (直す欄の道。例 `binding.ref.columnId`・`events[0].handlerFlowId`)・`path` (設計の中の位置。JSON Pointer)・`ids` (文に出てくる ID と、当たる設計の ID。例 `{ itemId: "phone", columnId: "col-06", screenId: "customer-edit" }`) | AI (MCP)・端末の 2 行目・要確認の「直す」の飛び先 (`screenEditorTerms.ts` の `issueFieldKey` → `screenItemFieldTarget`) |

- **2 つの文は同じ値から作る**: 点検は 1 つの雛形 (`shared/src/analysis/issueText.ts` の `issueText` タグつきテンプレート) で書き、値の部品 (`itemPart`・`FlowPlace.step`・`missingRef`・`field` など) が機械向けと人向けの書き方を両方持つ。別々に書かないので、2 つの文が別の事を言わない。雛形を使っていない点検の指摘は、`finalizeIssue` が、機械向けの文 = いまの文・人向けの文 = 欄の道の括弧を外した文・位置 = 文の頭の JSON Pointer と終わりの欄の道、にそろえる
- 業務フロー・帳票・カンバン・汎用定義 (状態遷移)・独自ルール・権限の表・画面を開いたときに読む処理の点検は、点検の側が問題ごとに人向けの文 (`human`。工程・レーン・部・項目・列・処理を名前で書く) を、機械向けの文と同じ値から作る。工程・レーン・部・項目の ID は位置の `ids` に入る (同じ名前の工程が 2 つあっても、直す所が 1 つに決まる)。編集画面 (業務フロー・帳票の編集) の指摘の欄は、これまでどおり機械向けの文を出す (編集画面は別の弾で直す)
- **対象** (`section`。「処理フロー 注文確定」など) は、抑制の印の一部なので変えない。権限の表の「処理 <処理フローの名前> / <アクションの ID>」だけは、対象にアクションの ID を含む (変えると、前から保存されている抑制が外れるため)
- **抑制・案内・飛び先は、人向けの文に頼らない**: 印と案内は機械向けの文から、飛び先は位置の `field` から引く。人向けの文はあとで言い回しを直してよい (抑制は外れない)。画面から新しく付ける抑制も、機械向けの文から作る印で、前の版と同じ形 (`message` = 機械向けの文) で保存する。人向けの文は表示用の控え `text` に残す (無い抑制は、欄の道の括弧を外して見せる)
- **端末の出力** (`npm run check:design`): 指摘の行は前の版と同じ「`    [対象] 文`」(空白 4 つのあとに「[」) で、文は人向けの文。そのすぐ次の行に「`      位置: 機械向けの文 ｜ 欄 … ｜ 場所 … ｜ ID …`」(空白 6 つ) を出す。同じ名前の項目・テーブルが 2 つあっても、この行の ID で直す所が 1 つに決まる。機械向けの文・欄・場所・ID のどれも人向けの文に足すものが無い指摘は、2 行目を出さない。まとめの行「`  要確認: エラー N / 警告 N / 情報 N …`」は変えない。行を文字で読む道具があるため、`scripts/check-design.test.mjs` (`npm run check` に入る) で見張る。`--json` と AI (MCP) の結果の指摘は、`message`・`detail`・`location` を必ず持つ
- 試験: `shared/src/analysis/issueText.test.ts` が、いろいろな種類の指摘を出す設計で、人向けの文に内部の ID・欄の道・位置が残っていないこと、前から保存されている抑制がそのまま効くこと、案内と飛び先が引けることを見る。変更前の版の点検と、機械向けの文・印が 1 文字も変わらないことは、PR #1785 の作業で、同じ設計と同梱のサンプルに対して突き合わせた

## 要確認の一覧の置き場所 (#1785)

- 要確認の**一覧**は「設計の分析」の「要確認」タブの 1 か所。ダッシュボードの「設計の要確認」と設計書の見出しは、**件数と「見る」だけ**を出す (指摘の文は並べない)。「見る」は、設計の分析の要確認を、エラーと警告の絞り込み (`/analysis?tab=issues&sev=problems`。エラー・警告が無ければ `sev=all`) で開く。書き出す設計書の「要確認事項」の章は、成果物として残す (人向けの文で書く)
- ダッシュボードの「今日やること」(下書き・メモ・マーカー・要確認を 1 本にした、やることの集約) は、1 件ずつのやることのまま。要確認のエラー・警告の件数は、設計の分析と同じ (読めなかったファイルを入れ、同じ印の指摘も 1 件ずつ数える)
- 件数は 3 か所とも同じ数え方 (`shared/src/analysis/issueSummary.ts` の `issueCounts`。読めなかったファイルはエラーに数え、設計の分析では、抑制できないエラーの行として出す)。AI (MCP) の `designer__check_design` も同じ指摘 (`skippedIssues`) を返す
- 設計の分析の絞り込みは「すべて / エラーと警告 / エラー / 警告 / 情報」。URL の `?tab=`・`?sev=` で開ける (開いたままのタブへ来たときも、URL に合わせる)。URL に無ければ、前に開いたタブ

**回帰試験**: `backend/src/designMutation.test.ts` が、正しい設計 (retail) をわざと壊し (テーブルの削除・参照先の誤り・工程 id の重複・規約の参照切れ・必須項目の欠落・JSON の破損 ほか 15 種)、検査が見つけることと、雑音で原因が埋もれないことを確かめる。検査に穴を見つけたら、壊し方をここに足す。

## 抑制

- 「意図どおり」の要確認を、**理由 (必須) つき**で止める。期限 (`expiresOn`、YYYY-MM-DD) を付けると、その日の翌日から効かなくなり、要確認に戻る。
- 指摘の `key` は、重大度・対象・**機械向けの文** (`detail`) から決まる (`issueKey`)。機械向けの文が変わると別の指摘になり、抑制は効かなくなる (該当がなくなった抑制として、整理の対象に出る)。人向けの文 (`message`) を変えても、抑制は外れない (上の「指摘の文と位置」)。
- 抑制すると、設計書の要確認・ダッシュボード・`npm run check:design`・MCP `designer__check_design` から外れる。件数は「理由つきで抑制中 N 件」と出る。
- 操作: 設計の分析の「要確認」タブ (抑制… → 理由・期限)。外す・期限切れの記録を消す・該当のなくなった抑制をまとめて整理するのも、同じタブ。
- **AI (MCP) に出さないのは「抑制する tool」であって、ファイルの保護ではない。** AI がファイルを直接編集できる環境 (Claude Code / Codex のファイル編集) では `design-check.json` を書けてしまう。抑制の変更は git の差分に出るので、レビューで見る。
- backend は、`key` と内容が合わない抑制 (別の指摘を止めてしまう) と、理由の無い抑制を受け付けない。**AI (MCP) には、抑制する tool を出さない。**

## 独自の検査ルール

コードではなく宣言で書く (任意のコードは実行しない)。

| 項目 | 意味 |
|---|---|
| `target` | 対象の種類: screen / screenItem / processFlow / action / table / column / businessFlow / report |
| `path` | 対象の JSON の中の項目の場所 (`description`・`meta.maturity`・`length` など。英数字と `.`。`__proto__` `constructor` `prototype` は不可) |
| `check` | `required` (空でない) / `forbidden` (空である) / `pattern` (正規表現) / `oneOf` (候補) / `range` (min・max) |
| `when` | 適用の条件 (`path` の値が `equals` と等しい、または `notEmpty`)。省略なら対象すべて |
| `severity` / `message` / `enabled` | 重大度 / 違反の文言 (省略なら自動) / `false` で止める |

正規表現は、ReDoS (入力しだいで極端に遅くなる) を避けるため、許す形を絞る: 長さ 200 文字まで・フラグは i m s u だけ・後方参照は不可・繰り返し (`*` `+` `?` `{n,m}`) の「最悪の試行の数」(各繰り返しの上限 + 1 の積。終わりのないものは 300 とみなす) が 5 千万以下 (終わりのない繰り返しが 3 つまで、に相当)・**2 回以上の繰り返しをつけたグループは、区切りになる 1 文字を持つ形だけ** (選択・入れ子を含まず、繰り返しのついていない 1 文字が、グループ内の他の要素と ASCII の文字を共有しない。例: `(_[a-z0-9]+)*`・`([A-Z][a-z0-9]*)+`・`([a-z0-9]+-)*`。`(a|aa)+`・`(a+)+`・`(.*a){5}` は不可)。先読み・後読みは使える (中の繰り返しは数える)。値は 300 文字までを検査し、それより長い値は検査しない。命名規約の正規表現にも、同じ検査を使う。完全な ReDoS 対策ではない (多項式の遅さは、積の上限と値の長さの上限で抑える)。 違反は要確認 (指定の重大度) に出る。編集は設計の分析の「ルール」タブで、保存前に、いまの設計への当てはまり (試し打ち) を見られる。

## 読み込みと書き込み

- 読み込み: JSON として壊れたファイルは、**空とは読まず**、理由 (行・桁) を問題として返す (画面の警告・要確認・`check:design` のエラー)。壊れた項目 (理由が空・期限が日付でない・ルールの形が不正・ID の重複・危険な正規表現) は**捨てて**、理由を問題として返す (画面の警告・`check:design` の警告)。ファイルが JSON として壊れていれば、`check:design` はエラーにして、抑制・ルールを適用しない。
- 書き込み: 検証に通らなければ書かずにエラー。**読み込みで捨てる項目があるファイルへは、書き込まない** (書くと、その項目が消えるため。ファイルを直してから)。例外: 画面の「ルール」タブの保存は、読めない項目を一覧して、利用者が確認したときだけ、読めない項目を捨てて書き直せる (`discardUnreadable`)。JSON の構文が壊れているファイルは、これでも書かない。上書き前の内容は、ほかの設計と同じく世代で残る ([file-backup.md](file-backup.md))。
- ほかの人・外部の編集で変わったら、`designCheckChanged` を画面へ通知する。

## 命名規約 (規約カタログ)

`design-check.json` ではなく、規約カタログの `regex` で決める (スキーマの変更なし)。キーは決まっている: `namingTable` / `namingColumn` / `namingScreen` / `namingProcessFlow` / `namingScreenItem`。詳細は [design-analysis.md](design-analysis.md)。

## 既存プロジェクトへの影響 (第 3 弾の導入時)

次の検査が、設計書の要確認・`npm run check:design` に加わった。`--strict` で警告を失敗にしているプロジェクトでは、新しく失敗することがある。

- 権限の仕組み (役割・権限・画面 / アクションの必要な権限) を使っているプロジェクトで、**画面または HTTP の契約から呼ぶ、更新を伴う操作**に権限が決まっていないもの (警告)
- DB 規約の `namingConvention` が読み取れる形 (snake_case など) のとき、それに合わないテーブル・カラムの物理名 (警告)
- 規約カタログに `namingTable` などの正規表現があるとき、それに合わない物理名・ID (警告)

意図どおりのものは、理由つきで抑制する (retail の `design-check.json` を参照)。

## 既存プロジェクトへの影響 (画面の設計を 1 つにまとめる 1 段目、#1768)

上の「画面の動きと結び」の検査が、設計書の要確認・`npm run check:design`・`designer__check_design` に加わった。警告は 1 つ (ボタンの終わったらが、処理フローの最上位の画面遷移で使われない) だけで、ほかは情報。

- 同梱のサンプルでは、誤り・警告の件数は変わらない (画面遷移の工程も、イベントと行き先の両方を持つボタンも 0 件。2026-12-24)。情報が `english-learning` と `english-learning-tailwind` に 1 件ずつ増える (「プロフィール/設定」の入力の項目 3 つがテーブル「ユーザー」の列に結ばれているが、この画面に保存のイベントが無い)
- `--strict` で警告を失敗にしているプロジェクトでは、イベントと行き先の両方を持つボタンが、最上位で別の画面へ移る処理を呼んでいると、新しく失敗する。行き先を 1 か所にするか、意図どおりなら理由つきで抑制する
