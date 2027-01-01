---
description: "AI (MCP) が設計を読む・書く・探す・検証する tool の仕様 (作るときの ID・写す・業務フロー / 帳票 / 汎用定義の ID の変更・細かい直し・設計書の書き出し・一部だけを読む・直す・シーケンス・ビュー・汎用定義・規約・技術スタック・取り込み・検索・工程単位の取得・流れの文章・分岐の分析・検証だけ・変更の差分・比較・設計書の章)"
status: current
category: ops
---

# AI (MCP) の設計へのアクセス

画面で人が扱える設計を、AI も同じ原本で扱えるようにする tool 群。**どれも画面と同じ原本 (JSON) を読み書きする**。設計の途中でも保存でき (draft-state)、スキーマに合わない点は保存を妨げず、`designer__check_design` の要確認に出る。入口と使い分けは [AI-INDEX.md](../AI-INDEX.md)、権限・プロファイルは [server-security.md](server-security.md)。

## 読み書き: 画面・処理フロー・テーブル・帳票などのほかの設計

| tool | 内容 |
|---|---|
| `designer__list_designs` / `get_design` / `save_design` / `delete_design` | `kind` = `sequence` (シーケンス図) / `view` (DB ビュー) / `viewDefinition` (ビュー定義) / `genericDefinition` (メッセージ・ドメイン型・見た目の決めごとなど 23 種)。汎用定義は `definitionKind` + `name`、ほかは `id` |
| `designer__get_conventions` / `save_conventions` | 規約 (`conventions.json`: ロール・権限・上限値・正規表現・DB 規約・メッセージ)。保存は**全体の置き換え** (先に読み、直した全体と、読んだ `_version` を `baseVersion` に渡す)。読むときの絞り込みは下の「規約を 1 件ずつ扱う」 |
| `designer__update_convention_entries` | 規約を 1 件ずつ追加・変更・削除する (まとめて渡せる。既定は予行)。下の「規約を 1 件ずつ扱う」 |
| `designer__get_tech_stack` / `save_tech_stack` | 技術スタック (`harmony.json` の `techStack`。コード生成の指針)。保存は全体の置き換え (読んだ `_version` を `baseVersion` に渡す) |

- 保存は、画面へ変更を通知する。人が編集していない画面は読み直す。人が編集中の画面は自動では読み直さず、「別のクライアントでデータが変更されました」の帯を出し、人が保存するときに上書きの確認を出す ([external-change-detection.md](external-change-detection.md))。書いた設計に編集中の人がいれば、書く道具の返りの `editing` に出る
- `save_design` は、引数の `id` と `design` の中の `id` が違えば、書かずに断る (#1797。以前は引数の `id` で黙って保存していた)。中の `id` は省いてよい (引数の `id` が入る)
- 既にある設計を置き換えるときは、読んだときの版を `baseVersion` に渡す。下の「丸ごと置き換える道具の版の確かめ」
- id・名前に、パスをたどる文字は使えない (tool の入口の検査 `assertEntityIdMcp` / `assertSafeName` と、保存層の検査の二重で断る)
- 汎用定義の保存は、`kind` を `definitionKind` にそろえる。`name` と `design.name`、`design.kind` と `definitionKind` が食い違えば断る
- 一覧 (`list_designs`) は読むだけ (フォルダを作らない)。ないものの削除は `deleted: false` (`exists: false`)。消すときは下の「設計を消す道具と戻す道具」
- 規約・技術スタックが未設定のときは、JSON ではなく「未設定です」という文を返す (そのまま保存に渡して、注記が原本に入らないように)

## 丸ごと置き換える道具の版の確かめ (#1797)

2 つの AI (や人と AI) が同じ設計を読み、古い中身をもとに丸ごと置き換えると、先の変更が黙って消える。そこで、丸ごと置き換える道具は、読んだときの版を確かめてから書く。

### 対象の道具と、読み直す道具

| 置き換える道具 | 版を返す読む道具 | 版の欄 | 新しく作る (`create`) |
|---|---|---|---|
| `update_table` | `get_table` | `_version` | ○ |
| `update_process_flow` | `get_process_flow` | `_version` (画面で開いている中身を返したときも、原本のファイルの版) | ○ |
| `set_screen_layout` | `get_screen_layout` | `version` | × (画面は `add_screen` で作る) |
| `save_layout_component` | `list_layout_components` | `versions` (部品の id ごと) | ○ |
| `save_design` | `get_design` | `_version` | ○ |
| `save_conventions` | `get_conventions` | `_version` (全体を返すときだけ。大きいときは `full: true`。絞り込み・件数だけの返りには版を付けない) | ○ |
| `save_tech_stack` | `get_tech_stack` | `_version` (harmony.json の `techStack` の部分の版) | ○ |
| `save_business_flow` | `get_business_flow` | `version` | ○ |
| `save_report` | `get_report` | `version` | ○ |
| `update_page_layout` | `get_page_layout` | `_version` | × (`add_page_layout` で作る) |
| `save_page_layout` | `get_page_layout` | `_version` | ○ |
| `save_er_layout` | `get_er_layout` | `_version` (ER 図の配置。#1804) | ○ |

一覧の正本は `backend/src/mcpReplaceTools.ts` の `REPLACE_TOOLS`。ほかの書く道具 (一部だけ直す・作るだけ・予行と `overwrite` を既に持つ・編集セッション) は、同じファイルの `WRITE_TOOL_CLASSES` に、理由の分類つきで入れる。試験 (`mcpReplaceGuard.test.ts`) が道具の一覧と突き合わせるので、新しい書く道具を足して分け忘れると落ちる。丸ごと置き換えの道具には、AI 2 つ・人と AI の組の試しが要る (付け忘れると落ちる)。

### 版

- 版は、原本のファイルの中身の SHA-256 の先頭 16 桁。中身で決まるので、同じ中身の書き直しでは変わらない。1 つのファイルの一部だけが 1 件のもの (技術スタック・独自部品の 1 件) は、その部分の版
- 原本をそのまま返す読む道具は、いちばん外に `_version` を足す (`_mcpSource` と同じく、設計の中身でない印)。包んで返す読む道具 (`{ flow, issues }` など) は `version`。返りの欄は 1 つのまま (返りの文をつないで JSON として読む使い方を壊さない)
- 書く道具は、渡された設計のいちばん外の `_version`・`_mcpSource` を取り除いてから書く。書き込みの共通の関数 (`writeJSON`) も、いちばん外にあれば取り除く (一部だけ直す道具・取り込み・画面からの保存の道でも、原本に 1 度も書かない。中の同じ名前の欄は設計の中身として残す)
- 一覧・検索・一部だけ読む道具 (`list_*`・`search_design`・`get_step` など) の返りには版が無い。置き換える前に、上の表の読む道具で中身を読み直す
- 読んだ中身を変えずに書き戻したとき (更新日時・欄の並びだけが違うときも) は、ファイルを書かない。返りの版は、読んだときの版のまま (書き方と変えない保存の決まりは [design-file-format.md](design-file-format.md))

### 置き換えの決まり

| 呼び方 | 既にある設計 | まだ無い設計 |
|---|---|---|
| `baseVersion` がいまの版と同じ | 書く (`replaced: true`) | — |
| `baseVersion` がいまの版と違う | 書かない (`reason: "version-mismatch"`) | 書かない (`reason: "deleted"`。読んだあとに消された) |
| `baseVersion` なし | **書かない** (`reason: "version-required"`) | 書く (`created: true`) |
| `overwrite: true` | 版を確かめずに書く (ほかの変更を消してよいと決めたときだけ) | 書く |
| `create: true` | 書かない (`reason: "exists"`) | 書く。`baseVersion`・`overwrite` とは一緒に使えない (引数の誤り) |

- 断るときの返り: 1 つ目の欄は「ほかの変更があります。読み直してください」で始まる文 (末尾に `[code: CONFLICT, tool: …]`)。いまの版・読み直す道具 (と引数。規約は `{ full: true }`: 引数なしだと、大きい規約は件数のまとめ (版なし) になるため)・「中身を読み直してから、直したい所をいまの中身に当て直し、その返りの <版の欄> を baseVersion に付けて呼び直す」を書く。版の欄の名前は道具ごとに書く (上の表の「版の欄」。独自部品は `versions["<部品の id>"]`)。版だけを書き写して中身を読み直さない使い方を避けるため、「版だけを書き写さず、必ず中身を読み直してから」を書く。2 つ目の欄は機械が読む欄 `{ refused: true, reason, currentVersion, baseVersion?, readWith, versionField, readArgs?, written: false }`。何も書いていない
- 確かめてから書くまでの間に、ほかの書き込みは入らない。書き込みの共通の関数は、同じファイルへの書き込みを 1 本ずつ行い (鍵)、置き換えの道具が見た版を、書く直前にその鍵の中でもう一度確かめる。違っていれば書かずに `reason: "changed-while-writing"` で断る。鍵は、画面の保存・編集セッションの保存・改名・検索置換・取り消し・復旧の書き込みにも同じように効く。消す・動かす (削除の道具・改名で元のファイルを消す・旧形式の画面の退避・壊れたファイルの退避・復旧の消し) も同じ鍵の中で行う (確かめと書き込みの間に消しが割り込むと、消したはずの設計がよみがえり、改名では同じ uuid のファイルが 2 つ残るため)
- 鍵は、ファイルを書く間だけ持つ (ほかの鍵を取らない・人やブラウザを待たない)。書き込みの失敗・版の食い違い・道具の側の待ちや時間切れのどれでも、次の書き込みは待たされない (試験 `writeExpectations.test.ts`)
- 引数の id と中身の id が違えば、書かずに断る (`update_table` の `definition.id`・`save_design` の `design.id`・`save_business_flow` の `flow.id`・`save_report` の `report.id`・`update_page_layout` の `definition.id`・`save_page_layout` の `data.id`・`update_process_flow` の `definition.meta.id`)。id を変えるのは `rename_entity`
- 既にある設計の作成日時 (`createdAt`) と `uuid` は、渡されなくても引き継ぐ (違う値が渡されたときも元の値。処理フローは `meta` の中)

### 書いたあとの返り

- `version` (書いたあとの版。続けて書くときは、これを `baseVersion` に渡せる)・`replaced` (既にあった設計を置き換えた)・`created`
- `addedSchemaErrors` (この書き込みで増えたスキーマ違反。もとからある違反は出さない。配列の番号はそろえて比べる)・`addedDuplicateIds` (この書き込みで増えた id の重なり。同じ形の場所の `id`、処理フローは工程の id をアクションをまたいで、画面は部品の木を入れ子をまたいで見る)。保存は妨げない (draft-state)
- `editing`: その設計を画面で編集中の人がいれば「編集中の人がいます (保存のときに確認が出ます)」。人の保存は、編集セッションの外の書き込みとして上書きの確認になる ([edit-session-protocol.md](edit-session-protocol.md) 9.3.1)
- 文で返していた道具 (`update_table`・`update_process_flow`・`update_page_layout`・`save_page_layout`) は、1 つ目の欄の文のあとに 2 つ目の欄で上の欄を返す。JSON で返していた道具は、同じ JSON に欄を足す (増えた問題か編集中の人があるときは `attention` に短い文)

### 画面で見ているだけの処理フローへの工程の書き込み (#1797 A6)

`add_step`・`update_step`・`remove_step`・`move_step`・`nest_step` は、その処理フローを画面で**編集中**の人がいるときだけ、画面の編集中の中身に当てる (返りは「ブラウザで…しました（保存で確定）」)。見ているだけの画面 (編集を始めていない) には当てない (保存の道が無く、読み直すと消えたため)。原本のファイルに書いて、画面に知らせる (`processFlowChanged`。変更の無い画面は読み直して出す)。試験は `processFlowViewOnly.test.ts` と、ブラウザでの再現 `frontend/e2e/process-flow-view-only-mcp.spec.ts`。

### 使う側が変える所 (以前の呼び方からの移行)

- 既にある設計を置き換える呼び出しには、読む道具の返りの `_version` / `version` を `baseVersion` に付ける。付けないと「ほかの変更があります。読み直してください」で断る (断りの文だけ読めば直せるように、読み直す道具と引数・いまの版を書いてある)
- 作るつもりの呼び出しには `create: true` を付ける (同じ id があれば断る)。付けなくても、まだ無い設計なら今までどおり作る
- 引数の id と中身の id を同じにする (違うと断る)
- 戻す・取り込み直すなど、ほかの変更を消してよいと決めているときだけ `overwrite: true`

## 設計の一部だけを読む・直す (#1800)

テーブルの列 1 つ・画面項目 1 つを直すのに、全体を読んで全体を書くと、大きい設計ほどやりとりが大きく、古い中身でほかの変更を上書きする危なさもある。そこで、種類・ID・場所で、設計の一部だけを読み、一部だけを直す道具を置く。

| tool | 内容 |
|---|---|
| `designer__get_design_part` | 種類・ID・場所 (`path`) で、一部だけを返す (`value`)。`outline: true` は値の代わりに形 (配列は 1 つずつの `id`・名前、物は欄ごとの型)。値が 10 万文字を超えるときも形を返す。返りの `version` は**設計全体の版** (1 件ずつ読む道具の `_version` / `version` と同じ値) |
| `designer__patch_design` | 種類・ID と、操作の並び (`ops`) を受けて直す。既定は予行 (`apply: true` で保存)。1 回の `ops` は、全部できるか全部しないか (1 つでも当たらなければ何も書かない) |

対象の種類 (`kind`): `screen` (画面項目 `items`・部品の木 `layout`・`refreshIntervalSeconds`・`stream`)・`table` (列 `columns`・制約 `constraints`・インデックス `indexes` ほか)・`processFlow`・`businessFlow`・`report`・`view`・`viewDefinition`・`sequence`・`pageLayout`・`genericDefinition` (`definitionKind` と、`id` に名前)・`techStack` (`id` は要らない)・`layoutComponent` (独自部品)。場所は**原本の JSON の道** (読む道具が包んで返す形ではない。画面は `screens/<id>.json`、独自部品はその 1 件、技術スタックは `harmony.json` の `techStack`)。画面の名前・説明・道 (URL) は `update_screen` で直す (この道具では断る)。

### 場所の書き方

JSON Pointer に、ID で指す書き方を足したもの。

| 書き方 | 意味 |
|---|---|
| `/columns/2/name` | 欄の名前と、配列の番号 (0 から)。欄の名前の `/` は `~1`、`~` は `~0` |
| `/columns/[id=col-price]` | 配列の中で、欄 `id` が `col-price` の 1 つ。`[physicalName=price]` のように、ほかの欄でも指せる |
| `/layout/nodes/**[id=btn-save]` | その下のどの深さでも、`id` が `btn-save` の 1 つ (部品の木のような入れ子) |
| `/columns/-` | 配列の最後 (入れる先にだけ書ける) |

- 当たるものが無い・2 つ以上当たるときは断る (無いときは、いまある `id` などを並べる。2 つ以上のときは番号を並べる)
- **番号でなく ID で指す**: 番号だと、読んだあとに並べ替えられると別のものを直してしまう。配列の中を番号だけで指した操作は、読んだ版といまの版が違えば、必ず断る (下の版の確かめ)

### 操作 (`ops`)

| op | 引数 | 内容 |
|---|---|---|
| `insert` | `path`・`value`・`where?` | 入れる。`path` が配列の 1 つ (番号・`[id=…]`) なら、その前 (`where: "after"` で後ろ)、`-` は最後、物の新しい欄は足す。既にある欄・配列そのものを指すと断る (替えるのは `replace`) |
| `replace` | `path`・`value` | 替える (あるものだけ。欄が無いときは、新しく足すなら `insert` を使うと断りの文で案内する) |
| `remove` | `path` | 消す (あるものだけ) |
| `move` | `from`・`path`・`where?` | 動かす。`from` を取り除いたあとの中身で、`path` (入れる先。`insert` と同じ) を探す。自分の中へは動かせない |

- 前から順に当てる (前の操作のあとの中身で、次の場所を探す)。1 回 100 個まで。全体 (`""`) は替えない・消さない (全体を置き換えるときは、上の「丸ごと置き換える道具」)
- **ID を変える操作は断る**: ID とみなすのは、設計の id (処理フローは `meta.id`、汎用定義は `name`)・配列の要素の `id` (画面項目・列・制約・部品・工程など)・どこにあっても `uuid`。配列の要素でない物の中の `id` (工程の `resource.id` のような式・値) と、`@` で始まる式は ID とみなさず、ふつうに直せる。これらの ID を変える・消す操作と、`id` を持つ物を、違う `id` (か `id` なし) の物で替える操作。配列 (`/items`・`/columns`)・部品の木 (`/layout`)・`id` を持たない物を丸ごと替えるときも、替える前の値の中にあった `id`・`uuid` が、替えたあとの値の中から無くなっていれば断る (親の `id` は同じで、中の子の `id` だけ変えるものも。1 つを消すときは `remove`、足すときは `insert`。並べ替え・文言の直しのように `id` が全部残る替え方は通る)。断りの文で、参照もまとめて直す道具を案内する (設計の id は `designer__rename_entity` と `entityType`、画面項目は `designer__rename_screen_item`、ほかの `id` は `designer__find_references` で参照を確かめる)。`uuid` を持つ物を替えるとき、`uuid` を省けば元の値を引き継ぐ
- 同じ配列に、同じ `id` の物を入れる操作も断る

### 版の確かめ (ほかの変更と両方を残す)

- 保存 (`apply: true`) には `baseVersion` (読んだときの版) が要る。無いと書かずに断る (`reason: "version-required"`)。`overwrite: true` は、版を確かめずに、いまの中身に当てる
- `baseVersion` がいまの版と同じなら、そのまま当てる
- **違うときも、直す場所と、場所を指す手がかりがその間に変わっていなければ、いまの中身に当てる** (直す場所に触らないほかの変更とは、両方が残る)。次のどれかなら、書かずに断る (`reason: "conflict"`、何が変わったかを `detail` に):
  - 替える・消す・動かす元の値が変わった
  - 場所を指す手がかり (`[id=…]` で指した要素・それがある並び・その親) が、消えた・別の親へ動いた・2 つになった (同じ並びの中で、ほかの要素が足されて番号がずれただけ・入れる先の要素の中身が変わっただけは、当ててよい)
  - 配列の中を番号だけで指した操作がある (並べ替え・足し引きで、番号の指すものが変わりうるため。最後 `-` は番号ではない)
- 両方を残して書いたときは、返りに `merged: true`・`baseVersion` (読んだ版)・`changedSinceRead` (読んだあとにほかの人・AI が変えていた場所。`id` を持つ物の配列は `[id=…]` で書く。`changed` / `added` / `removed` / `reordered`。30 個まで、残りは `changedSinceReadMore`) を出す。**両方を合わせた結果**で増えた問題 (`addedSchemaErrors`・`addedCheckIssues`・`addedDuplicateIds`) を返す (ほかの人が消した列を、こちらの変更が指す、など)
- 読んだ版の中身は、サーバが**設計 1 件ごと** (作業先・種類・ID。1 つのファイルの一部が 1 件のもの (独自部品・技術スタック) は、その 1 件ごと) に覚えている。メモリだけ。1 件あたり 8 版、1 版 8 MiB、合わせて 64 MiB (バイト) まで。古いものから忘れる。覚えていない版 (サーバの再起動のあと・大きすぎる設計・古い版) では確かめられないので断る (`reason: "version-unknown"`)。**版がいまの版と同じなら、覚えていなくても書ける**。どちらも「ほかの変更があります。読み直してください」で始まる文と、機械が読む欄 `{ refused: true, reason, currentVersion, baseVersion, detail?, readWith: "designer__get_design_part", readArgs, written: false }` を返す
- 書き込みは、その種類の丸ごと置き換える道具 (`update_table`・`set_screen_layout`・`save_report` など) に、直したあとの全体と、**いま読んだ版**を渡して行う。登録簿 (harmony.json) の名前の写し・画面への知らせ・作成日時と `uuid` の引き継ぎ・書く直前の版の確かめ (上の「丸ごと置き換える道具の版の確かめ」) は、置き換えの道具と同じに効く。読んでから書くまでの間に、ほかの書き込みが入ったときは、読み直して当て直す (5 回まで。直す場所が変わっていれば断る)。5 回とも入られたときは `reason: "changed-while-writing"` で断り、「読み直さずに、同じ引数のままもう一度呼ぶ」を案内する (直す場所が変わっていなければ、ほかの変更と合わせて書くので、多くはそれで通る)

### 返り

- 予行・保存とも: `changed` (操作ごとに `op`・`path`・解いた場所 `at`・`before` / `after`。1500 文字を超える値は形だけ)・`addedSchemaErrors` (この変更で増えたスキーマ違反)・`addedDuplicateIds` (増えた id の重なり)・`addedCheckIssues` (この変更で増えた要確認: 設計の点検 `check_design` と同じ点検で、この設計 1 件を直す前と後で比べたもの、と、設計の中の参照 (`…Id` / `…Ids` の欄。インデックスが指す列など) が指す先を失ったもの)。**全体は返さない**。中で使う置き換えの道具の返りの中身 (点検の指摘の一覧など) も、そのまま返さない (版・増えた問題・件数だけ。断りの文は 1500 文字まで)
- 予行のとき: `applyWith` = 保存するときに、そのまま `patch_design` に渡せる引数 (同じ種類・ID・操作と、この予行で確かめた版 `baseVersion`・`apply: true`)。予行のあと、保存までの間にほかの変更が入ったときも、上の版の確かめと同じに扱う (直す場所と手がかりが変わっていなければ両方を残し、変わっていれば断る)
- 保存のとき: `version` (書いたあとの版。続けて直すときは、これを `baseVersion` に)・`editing` (画面で編集中の人がいるとき)・`counts` (帳票・業務フロー・画面の点検の件数)
- 当てても中身が変わらないときは、書かずに `applied: false`

### 種類ごとの例

| 種類 | 例 |
|---|---|
| テーブル (列を 1 つ足す) | `{ kind: "table", id: "order", ops: [{ op: "insert", path: "/columns/[id=col-status]", where: "after", value: { id: "col-memo", physicalName: "memo", name: "メモ", dataType: "TEXT" } }] }` |
| テーブル (制約・インデックス) | `{ op: "replace", path: "/constraints/[id=uq-customer]/description", value: "…" }`・`{ op: "remove", path: "/indexes/[id=idx-old]" }` |
| 画面 (項目を 1 つ直す) | `{ kind: "screen", id: "cart", ops: [{ op: "replace", path: "/items/[id=addQuantity]/label", value: "数量" }] }` |
| 画面 (部品を 1 つ動かす) | `{ kind: "screen", id: "cart", ops: [{ op: "move", from: "/layout/nodes/**[id=addToCartButton]", path: "/layout/nodes/**[id=addProductCode]", where: "after" }] }` |
| 処理フロー | `{ kind: "processFlow", id: "cart-add", ops: [{ op: "replace", path: "/meta/description", value: "…" }] }` (工程は `edit_steps`・`update_step` も使える) |
| 業務フロー | `{ kind: "businessFlow", id: "order-to-shipment", ops: [{ op: "replace", path: "/lanes/[id=staff]/name", value: "店員" }] }` |
| 帳票 | `{ kind: "report", id: "delivery-note", ops: [{ op: "insert", path: "/sections/[id=shipTo]/fields/[id=shipPostal]", where: "after", value: { id: "shipTel", kind: "text", label: "電話" } }] }` |
| ビュー・ビュー定義・シーケンス | `{ kind: "viewDefinition", id: "cart-item-viewer", ops: [{ op: "replace", path: "/pageSize", value: 30 }] }` |
| ページレイアウト | `{ kind: "pageLayout", id: "main-layout", ops: [{ op: "replace", path: "/regions/[name=header]/description", value: "…" }] }` (`id` の無い配列は、ほかの欄で指す) |
| 汎用定義 | `{ kind: "genericDefinition", definitionKind: "constants", id: "OrderConstants", ops: [{ op: "replace", path: "/purpose", value: "…" }] }` |
| 技術スタック | `{ kind: "techStack", ops: [{ op: "replace", path: "/database/version", value: "18" }] }` |
| 独自部品 | `{ kind: "layoutComponent", id: "master-search-panel", ops: [{ op: "replace", path: "/label", value: "…" }] }` |

どれも、先に `get_design_part` で直す場所 (か `outline: true` で全体の形) を読み、返りの `version` を `baseVersion` に、`apply: true` を付けて保存する。予行から始めるときは、予行の返りの `applyWith` をそのまま渡す。

### やりとりの大きさの比べ

サンプル retail で、全体を読んで全体を送り直す (前) と、一部を読んで操作だけを送る (後) の、読む返り + 送る引数 + 書く返り の文字数 (試験 `backend/src/designPart.test.ts` の「やりとりの大きさ」が測る。`DESIGN_PART_SIZES_OUT=<書き出す先>` で数字を書き出す)。

| すること | 前 (全体) | 後 (一部) | 後の内訳 (読む + 送る + 返り) |
|---|---|---|---|
| 列を 1 つ足す (テーブル order。列の並びの形を読む) | 11,009 | 2,769 (約 25%) | 1,969 + 199 + 601 |
| 項目を 1 つ直す (画面 cart の項目のラベル) | 13,991 | 994 (約 7%) | 235 + 156 + 603 |
| 部品を 1 つ動かす (画面 cart のボタン) | 13,997 | 1,330 (約 10%) | 421 + 197 + 712 |

前の内訳は、読む返り 6,209〜8,941・送る全体 4,569〜4,683・返り 231〜373。設計が大きいほど、差は広がる (後はほぼ一定)。

### 使う側が変える所

今の呼び方で断られるようになる所は無い (新しい道具を足しただけ。丸ごと置き換える道具の動きは変えていない)。読んだ版の中身を覚えるのは、版を返す読む道具すべて (`get_table` など) で行うので、それらの返りの版を `patch_design` の `baseVersion` に渡してもよい。一部だけ直すときは、全体を読んで置き換える代わりに、`get_design_part` → `patch_design` (予行 → `apply: true` と `baseVersion`) を使える。

## 予行の返りの知らせ

引数に `apply` のある道具 (既定が予行) を `apply: true` なしで呼ぶと、返りの頭に「予行です。何も書いていません。書くときは、同じ引数に apply: true を足して…」が出る (JSON の返りは先頭の欄 `_dryRun`、文の返りは先頭の行)。予行の返りは書いたときとよく似ていて、予行のまま直したつもりになることがあるため。返りを組み立てる共通の所 (`backend/src/mcpDryRunNotice.ts`) で付けるので、道具を足したときも自動で付く。断り・誤りの返りと、先頭でもう「何も消していません」と言っている返りには付けない。

## 設計を消す道具と戻す道具 (#1798)

消す道具は、どれも同じ形で動く。消す前に参照元を確かめ、消す直前の内容を保存前の版 ([file-backup.md](file-backup.md)) に残し、`designer__restore_version` で戻せる。

### 消す道具と、戻すときの種類

| 消す道具 | 消すもの | 戻す (`designer__restore_version`) の `resourceType` / `id` | 参照元の探し方 |
|---|---|---|---|
| `designer__remove_screen` | 画面 (項目・部品の木・一覧の登録・遷移・フロー図の位置) | `screen` / 画面の id | 改名と同じ走査 (`find_references`。遷移・処理フロー・業務フロー・帳票ほか) |
| `designer__remove_table` | テーブル | `table` / id | 同上 (外部キー・処理フロー・画面項目・ビュー・一覧の列定義など) |
| `designer__delete_process_flow` | 処理フロー | `process-flow` / id | 同上 (画面のイベント・業務フロー・ほかの処理フローの呼び出しなど) |
| `designer__remove_page_layout` | ページレイアウト | `page-layout` / id | 同上 (画面の `pageLayoutId`) |
| `designer__delete_design` | シーケンス (`kind: sequence`)・DB ビュー (`view`)・ビュー定義 (`viewDefinition`)・汎用定義 (`genericDefinition`) | `sequence` / `view` / `view-definition` / id、汎用定義は `generic-definition` / `種類/名前` | シーケンス・ビュー・ビュー定義は同上。汎用定義は参照のつながり (`analyze_design` の影響分析と同じ) |
| `designer__delete_report` | 帳票 | `report` / id | 参照のつながり |
| `designer__delete_business_flow` | 業務フロー | `business-flow` / id | 参照のつながり |
| `designer__remove_extension` / `designer__delete_response_type_extension` | 拡張の 1 件 (工程・項目の型・きっかけ・DB 操作・応答の型) | `extension` / 拡張の種別 (`steps` など) + `entry` (消した 1 件の名前)。消した 1 件だけを、いまのファイルへ戻す | 設計の中で、その拡張の名前 (`名前空間:名前` など) を値に持つ所 |
| `designer__delete_layout_component` | 独自部品 1 件 | `layout-component` / 部品の id (その部品だけを戻す) | 画面・ほかの独自部品の部品の木の `componentRef` |

名前に delete / remove が付くが、設計の中の一部を直す道具 (`remove_step`・`remove_action`・`remove_edge`・`remove_marker`・`remove_catalog_entry`) は、この形の外 (直す前の内容は、その設計のファイルの版に残る)。どの道具がどちらかは `backend/src/mcpDeleteTools.ts` の一覧で、試験 (`mcpDeleteGuard.test.ts`) が道具の一覧と突き合わせる (新しい消す道具を足して分け忘れると落ちる。消す道具の種類には、予行・消す・版・戻すの試しが要る)。

### 消すときの決まり

- **既定は予行** (消さない)。返りは `dryRun: true`・消す対象 (`target`)・参照元の一覧 (`references`: 種類 `kind` / `kindLabel`・id・名前・場所 `where` (参照元の中の JSON Pointer など)・数)・そのうち消えずに残って参照切れになるもの (`remainingReferences`)・編集中の人の数 (`editing`)・消せるか (`canDelete`) と止める理由 (`blockers`)
- 画面の予行は、一緒に消えるもの (`deletedTogether`: つながる遷移 `transitions`・フロー図の位置 `position`・項目の数 `items`・部品の木の数 `layoutNodes`・一覧の登録) と、消えずに残るもの (`remainingReferences`: その画面の処理フロー (`meta.screenId`)・業務フロー・帳票・ほかの画面など) を分けて出す。遷移は画面と一緒に消えるので、参照切れにはならない (戻すと一緒に戻る)
- `apply: true` で消す
  - 参照元があれば、`force: true` が無い限り消さない (断りの文に参照元と `force: true` が書いてある。code は `CONFLICT`)
  - ほかの人・AI が編集中 (編集セッションがある) なら、`force` があっても消さない (code は `CONFLICT`)
  - 消す前に、いまの内容を保存前の版に残す。**残せなかったら消さない** (空き容量・`.harmony-backups/` に書けるか)
- 消したあとの返り: `deleted: true`・`target`・`versionKept` (残した版)・`restore` (戻す道具の名前 `tool` と、そのまま渡せる引数 `args` = `resourceType`・`id`・`versionId`。拡張は `entry` も)。`force` で消したときは、消えずに残って参照切れになった参照元と場所 (`referencesBroken`)。画面は一緒に消えたもの (`deletedTogether`) も
- 消す対象が無いときは、断らずに、**返りの最初の欄を「何も消していません。その ID の設計がありません (…)。似た ID: …」の文だけにする** (ID の打ち間違いを、消せたと取り違えないため)。2 つ目の欄が JSON (`message`・`deleted: false`・`exists: false`・`similarIds`)。似た ID は、大文字小文字・区切りの違い・数文字の違い・含む ID (汎用定義は、ほかの種類の同じ名前も) を近い順に 5 つまで
- 画面から消す道も、同じく消す直前の版が残り、版を残せないときは消さずに失敗を知らせる。道は 2 つの形がある:
  - ファイルを消す設計 (画面・テーブル・処理フロー・帳票・業務フロー・ページレイアウト・シーケンス・ビュー・ビュー定義・汎用定義): ファイルを消す共通の関数 (`unlinkLocked`) が、消す前に版を残す。改名・取り込みの巻き戻しで古いファイルを消す道も同じ
  - ファイルの一部を書き直して消す設計 (独自部品・拡張): 書き直す関数が、1 件でも外すときに、書く前に版を残す (独自部品は `deleteLayoutComponent`。画面の RPC `deleteLayoutComponent` もここを通る。拡張は `writeExtensionsFile`。画面の拡張の保存 RPC `saveExtensionPackage`・MCP の `remove_extension` もここを通る)。足す・直すだけの書き込みは、上書きの前の版 (失敗しても保存は止めない) のまま
- 汎用定義の参照元は、パス `generic-definitions/<種類>/<名前>` の参照 (名前の文字は保存の検査と同じ `[A-Za-z0-9_-]`) と、DB の関数の SQL の呼び出しで探す。名前で参照されることがある種類 (`component-definition`・`exception-type`・`global`・`db-function` のほか。message・domain-type など) は、参照元を確かめきれないので、予行に `referencesNote` と、名前をそのまま文字で探した結果 `nameMatches` (`hits`: 当たったファイルと場所を 5 件まで・`total`: 当たった数。定義そのものは数えない。参照とは限らない) が出る。消すのを止めはしない

### 戻すときの決まり (`designer__list_versions` / `designer__restore_version`)

- 版を引ける種類: `table` / `process-flow` / `view` / `view-definition` / `sequence` / `business-flow` / `report` / `page-layout` / `screen` / `generic-definition` (id は `種類/名前`) / `convention` (規約。id は省ける) / `tech-stack` (技術スタック。`harmony.json` の `techStack` だけを戻す。id は省ける) / `layout-component` (独自部品 1 件) / `screen-flow` (画面フローの位置。id は省ける) / `er-layout` (ER 図の配置。id は省ける。#1804) / `extension` (id は拡張の種別)
- `list_versions` の返りの `exists` は、その設計がいまあるか。消す直前に残した版には `deleted: true` が付く
- **戻し先がいまもあるときは、`overwrite: true` が要る** (無いと、版といまの内容の違う所 (いちばん外の欄) を挙げて、書かずに断る。code は `CONFLICT`)。いまの内容と版を確かめてから付ける。置き換えた内容も版に残る (`replaced: true`)
- **拡張は、既定で、消した 1 件だけを、いまのファイルへ戻す** (`entry`。ファイル全体を戻すと、消したあとのほかの人の変更が消えるため)。いまのファイルにその 1 件が無ければ足す。同じ中身なら書かない (`unchanged: true`)。同じ名前の 1 件が別の中身であれば、違う所を挙げて断る (`overwrite: true` で、その 1 件だけを置き換える)。`entry` を省くとファイル全体を版に戻す (`overwrite: true` が要る)
- 消した設計を戻すと、消す直前の内容 (uuid も) に戻り、一覧 (`harmony.json` の `entities`) の登録を元の並びの位置へ戻す (`registry: "restored"`。一覧に同じ id がもうあれば `already`)。画面は、遷移 (`transitionsRestored`) とフロー図の位置 (`positionRestored`) も戻す。つながる先の画面がいまは無い遷移・同じ id の遷移がもうあるときは戻さず、理由を返す (`transitionsSkipped`)
- ほかの人・AI が編集中の設計には書き戻さない。戻したあとは `designer__check_design` で参照の食い違いを確かめる

### 使う側が変える所 (以前の呼び方からの移行)

- 消す道具は、`apply: true` を付けないと消さなくなった (予行の返りが来る)。以前と同じに消すには `apply: true` を付ける
- 参照されている設計を消すには、参照元を直すか、`force: true` を付ける (`delete_layout_component` は以前から `force` があった。予行が既定になったのは同じ)
- `remove_screen`・`remove_table`・`delete_process_flow`・`remove_page_layout`・`remove_extension`・`delete_response_type_extension` の消したあとの返りは、文から JSON (`deleted`・`restore` など) になった。以前の文は `message` に入る
- 無いものを消すと、断らずに、最初の欄に「何も消していません。その ID の設計がありません」の文、2 つ目の欄に JSON (`deleted: false`・`exists: false`・`similarIds`) を返す。以前は `delete_design` などが 1 つ目の欄に JSON を返していた (JSON は 2 つ目の欄を読む)。`remove_screen` は以前は断っていた
- `restore_version` は、戻し先がいまもあるとき `overwrite: true` が要る (以前は黙って置き換えた)。`list_versions`・`restore_version` の `id` は、1 つしかない種類では省ける
- `add_step_extension` は、工程のキーを名前だけ (`StepName`) で書く (以前は `名前空間:名前` をキーにして、名前空間を渡すと必ずスキーマ違反で書けなかった)。処理フローからの参照は `名前空間:名前` のまま

## 作る・写す・ID の変更・細かい直し・書き出し (#1804)

MCP の道具だけで設計を進めるときに足りなかった道具 ([調べの報告書](../reports/mcp-coverage-2026-12.md) の B1・B3〜B5・B7〜B9)。どれも、ほかの書く道具と同じ共通の仕組みを通る: 書く道具の返りに作業先 (`_workspace`、#1799)・`expectWorkspace` の確かめ・丸ごと置き換えは版の確かめ (`baseVersion`、#1797)・一部だけ直すのは `patch_design` (#1800)。予行が既定の道具は `apply: true` で書く。

### 使う側が変える所 (#1804。以前の呼び方からの移行。まず読む)

| 前の呼び方 | 今 | 直し方 (断りの文にも書いてある) |
|---|---|---|
| editSession__create → update → save など、編集セッションの書く 8 つ (外した道具) | 断る (code `UNKNOWN_TOOL`)。断りの文に、渡した設計の種類と id を埋めた次の 1 手の引数が書いてある | `designer__get_design_part {kind, id, path}` で読み、返りの `version` を `baseVersion` にして `designer__patch_design {kind, id, ops, baseVersion}` (既定は予行、返りの `applyWith` を渡すと保存)。全体なら置き換えの道具に `baseVersion`。編集中の人は `editSession__list` |
| `solution_pack` の `outputPath` にフォルダを含む道 (例: `output/x.zip`) | 断る | ファイル名だけを渡す (`.harmony-exports/` に書く)。`outputPath` は必須でなくなった |
| `solution_unpack` を引数のまま呼ぶと取り込む | 予行 (書かない) | `apply: true` を付ける |
| `add_*` の返りの文 | 後ろに版と (仮の ID のとき) 案内が付く | 「…（ID: …）」を読む使い方はそのまま |
| `add_screen` で `id` を省く | 作るのは同じ。返りに仮の ID の案内が付く | 意味のある ID は `id` で渡す |
| (新しい道具) `copy_design` の自己参照 | 既定は写した設計を指す (`selfReferences: "copy"`) | 元の設計を指したままにするなら `selfReferences: "original"` |

### 作る道具の ID

- `add_table`・`add_process_flow`・`add_page_layout` (と前から受けていた `add_screen`) は、任意の `id` を受ける (kebab-case の EntityId)。形の誤り・同じ種類の重なり (一覧の登録と、登録に無い実体のファイルの両方を見る) は、何も作らずに断る。重なりの確かめは harmony.json の鍵の中で行う (同じ ID の同時の 2 件も防ぐ)
- `id` を渡さないときは、今までどおり仮の ID で作り、返りの文に「仮の ID で作ったこと」と、意味のある ID に変える道具 (`designer__rename_entity` の引数の形) を足す
- 返りの文に、作った設計の版 (`版: …`) を足す。続けて `designer__patch_design` で列などを足すとき、そのまま `baseVersion` に渡せる。返りの欄 (content) は今までどおり 1 つ (「…を追加しました（ID: …）」を読む使い方を壊さない)
- 処理の場所: `backend/src/mcpCreateId.ts`

### 設計を写す (`designer__copy_design`)

- 種類 (`kind`)・元の `id` (汎用定義は `definitionKind` と名前)・新しい `newId` で、設計 1 件を写す。種類: 画面・テーブル・処理フロー・業務フロー・帳票・DB のビュー・ビュー定義・シーケンス・ページレイアウト・汎用定義・独自部品 (技術スタック・ER 図の配置は 1 つしかないので写さない)
- uuid は入れ子の中までふり直す (元の uuid の文字列がほかの欄にそのまま入っていれば、それも新しい uuid に)。名前は「<元の名前> のコピー」(`name` で変える)。作成日時・更新日時は写した時刻。テーブルは物理名も変える (`physicalName`。省略は `<元の物理名>_copy`、使われていれば `_copy2` …)
- **ほかの設計への参照は元のまま残す** (参照先の設計は写さない)。予行の返りの `otherReferences` に件数と先頭 10 か所
- 元の設計自身を指す参照 (自己参照。写した画面の「検索して自分に戻る」の遷移先・自分を指す外部キー・自分を呼ぶ工程など、ID の改名と同じ欄の表で見る。汎用定義は式・道の参照) は `selfReferences` で選ぶ: **`copy` (既定。写した設計を指す)** / `original` (元の設計を指したまま)。既定を `copy` にしたのは、自己参照が元の設計を指すと、写した画面から元の画面へ飛び、気づきにくいため。予行の返りの `selfReferences` に、付け替える場所 (先頭 20 か所) と件数
- **写さないもの**: 保存前の版・承認・変更の記録 (履歴)・レビューのコメント (どれも設計の外に、元の ID で残る)・マーカー (`authoring.markers`。元の設計への指示・質問)・画面フローの遷移 (画面のとき。要るなら `add_edge`)。返りの `notCopied` に書く (マーカーは件数も)
- 既定は予行。返りは、写したあとの ID・名前・ふり直した uuid の数・自己参照・増えるスキーマ違反 (`addedSchemaErrors`)・id の重なり、と保存にそのまま渡せる `applyWith`
- `apply: true` で、その種類の丸ごと置き換える道具に `create: true` で渡して書く (同じ ID があれば断る・一覧の登録・画面への知らせ・書く直前の版の確かめが、置き換えの道具と同じ)。画面だけは、作る道具 (`add_screen` と同じ書き込み) で、実体・一覧の登録 (説明・ページレイアウトの指定などの欄も写す)・フロー図の位置をまとめて書く
- 独自部品は、保存の共通の関数 (`projectStorageLayoutComponents.ts`) を通るので、前の形 (`layout-components.json`) と新しい形 (1 件 1 ファイル) のどちらでも動き、両方あるときは予行でも断る (#1801)
- 処理の場所: `backend/src/handlers/designCopy.ts`

### ID の変更 (業務フロー・帳票・汎用定義)

`designer__rename_entity` の `entityType` に `businessFlow`・`report`・`genericDefinition` を足した。予行 → `apply: true` → `designer__undo_rename` (5 分以内、改名のあとに関わったファイルが変えられていなければ) の流れは、ほかの種類と同じ。編集中の人がいる設計は改名しない。

- 業務フロー・帳票: ファイル (`business-flows/<id>.json`・`reports/<id>.json`) と中の `id` を変える。スキーマに、業務フロー・帳票を ID で指す欄は無いので、ほかの設計は書き換えない。レビューのコメント・変更の記録は前の ID のまま残る (予行の `warnings`)
- 汎用定義: `definitionKind` と名前、または `oldId` を「種類/名前」で指定する。ファイル (`generic-definitions/<種類>/<名前>.json`) と中の `name` を変え、設計のファイルの中の参照を付け替える:
  - 式の参照 `@<頭>.<名前>` (頭は種類ごと: message → `msg`・constants → `const`・domain-type → `type` など。[process-flow-prefix-system.md](process-flow-prefix-system.md) 3 章。表は `backend/src/genericDefinitionRefs.ts`)
  - 道の参照 `generic-definitions/<種類>/<名前>`
  - どちらも、名前の後ろが名前の続きの文字でないときだけ当てる (`@const.Order` は `@const.OrderX` に当たらない)
  - 名前と同じ文字列が、式でも道でもない欄にそのまま入っている所は、別の意味のことがあるので書き換えず、予行の `unconfirmedRefs` (ファイルと場所。返りを重くしないよう、先頭 10 ファイル・各 5 か所まで) と `unconfirmedCount` (全部の場所とファイルの数) に出す。参照なら `includeExactMatches: true` で一緒に替える
  - 取り消し (`designer__undo_rename`) は、汎用定義でも効く (名前・ファイル・付け替えた参照をまとめて戻す)
- どの種類の改名も、取り消すと、作業用の隠しフォルダ (`.harmony-backups` など) を除くワークスペースのファイルが、改名の前と 1 文字も違わない (#1804): 付け替えた業務フロー・帳票は、書き換える前の中身を控えておき、そのまま書き戻す (更新日時・欄の並びも元のまま)。運用の記録 (承認・レビューのコメント・生成の記録) は、中身が変わらないときは書かない (無かったファイルを空で作らない)。改名のあとに、付け替えたファイルが編集されていたら、取り消しを断る (編集を消さない)。試験: `backend/src/renameUndoExact.test.ts`
- DB の関数 (`db-function`) は改名しない (名前が SQL の中の呼び出しと同じで、SQL を書き換えると別の関数・列を壊しうるため)。断りの文に、写して SQL を直してから古いものを消す手順を書く
- 処理の場所: `backend/src/renameDocDesign.ts` (7 種の改名 `renameEntity.ts` と同じく、書き換える前の版を残し、複数のファイルの操作の記録で、途中で止まっても戻る)

### 編集セッションの道具 (一覧から外した)

編集セッションの書く 8 つ (editSession__create・attach_as_view・detach・set_role・transfer_edit・update・save・discard) を、MCP の一覧から外した。読む `editSession__list`・`editSession__fetch_payload` は残す。

- 理由: MCP の接続は HTTP の要求ごとに切れる (stateless) ため、`create` で作った参加者が次の要求では別人になり、`update`・`save` が必ず「participant は EditSession に存在しません」で断られていた (報告書の B1)。参加者の鍵を返して渡し続ける形にもできるが、AI の書き込みには、版の確かめ (`baseVersion`) と一部だけ直す道具 (`patch_design`) が既にあり、同じことを 2 つの仕組みで持つことになる。人の編集との食い違いは、書く道具の返りの `editing` (編集中の人がいる) と、人の保存のときの確認 (#1775) で扱える
- 外した名前で呼ぶと、「未知のツール」ではなく、外した理由と代わりの道具 (`get_design_part` → `patch_design`、置き換えの道具の `baseVersion`、`editSession__list`) を返して断る (code: `UNKNOWN_TOOL`)。表は `backend/src/mcpRemovedTools.ts`
- 手引き (要確認の直し方の文 `shared/src/analysis/issueHints.ts`・Prompt `fix-check-issues`) は、画面項目を `get_design_part` → `patch_design` (ID は `rename_screen_item`) で直すように直した

### 処理フローの束 (`designer__solution_pack` / `designer__solution_unpack`)

- 今の処理フローの形 (id は `meta.id`) で行って戻る。前は、取り込みが最上位の `id` を見ていて、今の形の処理フローを全部「SKIP (no id)」にし、重なりの確かめも古い `actions/` を見ていた
- `solution_pack` の書き先は、作業先の `.harmony-exports/` だけ (下の「書き出す道具の書き先」)。`fileName` (か前の `outputPath`) は、ファイル名だけ
- `solution_unpack` は**既定は予行** (zip の処理フローごとに、新しく作る・上書き・別の id・取り込まないのどれになるかを返す)。`apply: true` で取り込む。書き込みは `update_process_flow` (`create: true`・上書きは `overwrite: true`) を通るので、一覧の登録・画面への知らせ・増えたスキーマ違反の返りがほかの道具と同じ
  - 重なりは、処理フローの一覧 (`process-flows/`・古い `actions/` の両方) で見る。`conflictResolution`: `skip` (既定) / `overwrite` / `rename` (`<publisherPrefix>-<元の id>`。uuid もふり直す)
  - `inputPath`: `.harmony-exports/` に置いた zip のファイル名 (無ければ前の置き場の設計のフォルダ) か、ワークスペースの中の道 (相対は、前と同じく設計のフォルダから。無ければワークスペースの根から)
  - 1 件ごとの行は前の形 (「OK: <id>」「SKIP (<わけ>): <ファイル>」) に合わせた
  - `meta` の無い前の形の処理フローは取り込まない (元のワークスペースで `designer__migrate_schema` を流してからパックし直す)

### 細かい直しの道具

| 道具 | 内容 |
|---|---|
| `designer__resolve_review_comments` | レビューのコメントのスレッド (`list_review_comments` の `threads[].id`) を解決済みにする / `resolved: false` で未解決に戻す。`reply` で返事を添えてから解決済みにする。記録は「AI」の操作 (利用者の権限は見ない。コメントを書く `add_review_findings` と同じ) |
| `designer__update_edge` | 画面フローの遷移 1 本の、遷移元・遷移先・ラベル・きっかけのうち、渡した欄だけを直す (遷移の id とフロー図の線の形はそのまま。消して足し直さなくてよい)。無い画面は断る。harmony.json のスキーマに合わなければ書かずに断る |
| `designer__move_action` | 処理フローのアクションの並べ替え (`before` / `after` / `toIndex` のどれか 1 つ)。中では `patch_design` の `move` を当てる (既定は予行・保存には `baseVersion`・返りも `patch_design` と同じ形) |
| `designer__get_er_layout` / `designer__save_er_layout` | ER 図の配置 (テーブルの位置 `positions`・論理リレーション `logicalRelations`)。読む道具の `_version` を置き換えの `baseVersion` に渡す。1 か所だけなら `patch_design` (`kind: "erLayout"`。例: `{ op: "replace", path: "/positions/orders", value: { x: 100, y: 200 } }`)。保存前の版を引ける種類 (`er-layout`) にも足した |

### 書き出す道具の書き先

- `designer__export_design_document`: 設計書 (画面の「設計書」と同じ内容) を Word (`docx`)・Excel (`xlsx`)・HTML で書き出す。中身は画面の Word・Excel の保存と同じ関数 (`shared/src/export/designOffice.ts`。#1804 で frontend から移した)。図と画面の紙面の見本は Word・Excel には入らない (HTML には入る)。返りに、書いたファイルの道・大きさ・章の数・要確認の件数
- 書き先は**作業先のワークスペースの `.harmony-exports/` だけ** (`backend/src/mcpExportDir.ts`)。引数はファイル名だけ (英数字・`.`・`_`・`-` の 120 文字まで。フォルダを含むと、直し方つきで断る)。フォルダには自分の `.gitignore` (`*`) を置く (業務アプリの git に載らない。ほかの作業用のフォルダと同じ `workDirs.ts`)
- 書き出しは設計を変えないので、版の確かめは無い。書く道具の作業先の表示 (`_workspace`) と `expectWorkspace` の確かめは通る
- `includeContent: true` で、小さいファイル (1 MB まで。base64 で約 140 万文字で、応答の上限 200 万文字の内) は、返りの 3 つ目の欄 (MCP の埋め込みの `resource`。`blob` が base64・`mimeType`) でも中身を渡す。ファイルを読める所に居ない AI (コンテナの外など) のため。上限を超えたら、書いた場所だけを返し、文にそう書く (`solution_pack` も同じ)

## 規約を 1 件ずつ扱う (#1624)

規約は大きくなる (メッセージが数百件・数万文字)。全体を読む・全体を置き換えるだけでは、AI クライアントの結果の上限を超えて読めず、全体を写して渡すこともできない。そこで、1 件ずつ読む・探す・直す。

**読む・探す (`designer__get_conventions`)**

- 引数なしは全体。ただし全体が 4 万文字を超えるときは、全体ではなく区分ごとの件数 (`tooLarge: true`・`categories`・`extensionCategories`) と、絞って読む案内を返す。どうしても全体が要るときだけ `full: true`
- `category` (区分)・`keyPrefix` (キーの前方一致)・`query` (キーか値の文の一部。大文字小文字は区別しない。空白で区切ると AND)・`keysOnly` (値を省く)・`limit` / `offset` のどれかを付けると、1 件ずつの一覧 `{ category, key, value }` を返す。応答は `total`・`offset`・`limit`・`hasMore`・`entries`
- 件数の既定は 100 (`keysOnly` のとき 500)、最大 1000
- 既存のメッセージを使い回すときは `category: "msg"` と `query` で探す。`designer__search_design` は規約を探さない
- 区分は、規約のスキーマの区分 (`msg` `regex` `limit` `scope` `currency` `tax` `auth` `role` `permission` `db` `numbering` `tx` `externalOutcomeDefaults` `fieldKeys`) と、規約にある拡張の区分 (`extensionCategories` の下の名前)。無い区分を指定すると、使える区分の一覧つきで断る

**足す・直す・消す (`designer__update_convention_entries`)**

- `entries` に `{ op, category, key, value }` を並べる。`op` は `set` (追加・変更。値は全体置換。既定) か `remove` (削除)。順に当て、同じキーを 2 度指定すると、あとのものが勝つ。1 回 500 件まで
- 値は区分ごとに規約のスキーマ (`conventions.v3.schema.json` の `properties/<区分>`) で検査する。拡張の区分の値は JSON のオブジェクトであることだけを見る
- 拡張の区分は、規約にすでにあるものだけを受ける (打ち間違いで新しい区分ができないように。新しい拡張の区分は、拡張の定義と `save_conventions` で作る)
- **既定は予行** (何も書かない)。結果は 1 件ごとに `added` / `updated` / `unchanged` / `removed` / `notFound` / `invalid` と、前後の値 (`before` / `after`)。`apply: true` で書く
- 1 件でも `invalid` (形の違反) か `notFound` (消すものが無い) があれば、**何も書かない** (全部か、何もしないか)
- ほかの区分・キーは変えない。同じファイルへの更新 (`save_conventions` を含む) は 1 本ずつ当てる。書いたら画面に知らせる (人が編集していない規約の画面は読み直す。編集中なら帯を出す。上の「読み書き」の通知と同じ)。上書きされる前のファイルは、ほかの保存と同じく世代で残る
- 規約が無いワークスペースでは、`version: "1.0.0"` だけの規約を作ってから当てる

## 工程のまとめての編集

| tool | 内容 |
|---|---|
| `designer__edit_steps` | 工程の追加・更新・削除・移動・入れ子の移動を、1 回の呼び出しで適用する。`edits` を先頭から順に適用し、**全部成功するか、何も保存しないか**のどちらか。既定は予行 (`apply: true` で保存)。1 回 100 件まで |

- `edits[].op` = `add` { `actionId` `kind` `description?` `detail?` `id?` `position?` `parentStepId?` } / `update` { `stepId` `patch` } / `remove` { `stepId` } / `move` { `stepId` `newIndex` } / `nest` { `stepId` `direction`: `indent` | `outdent` }。`add` の `id` を指定すると、後ろの編集がその工程を指せる (指定しなければ `step-NN` を採番)
- **保存済みのファイルだけが対象**。画面で開いている処理フローは断る (未保存の内容を壊さないため)。ただし確かめられるのは、**最後に接続した 1 つのブラウザ**が開いているものだけ (複数のタブ・ウィンドウで開いている場合、応答が遅れた場合は、断れずにファイルへ書く。ほかの工程の tool のファイル書き込みも同じ)。別のワークスペースで同じ id が開いていても断るその場合は 1 工程ずつの tool (`add_step` `update_step` など。画面に適用され、保存で確定する)
- 失敗した編集の番号 (`edits[2]`) を言い、この呼び出しの編集はすべて破棄する。工程の id が重複するときも保存しない。成功したときは、**この編集で増えたスキーマ違反**だけを `newSchemaIssues` に出す (もとからある違反は言わない。配列の番号は無視して比べるので、工程を動かしただけでは増えない。10 件まで、残りは `moreSchemaIssues` の件数)
- 更新日時は `meta.updatedAt` に入る (トップレベルの `updatedAt` はスキーマにない項目。`add_step` などの保存も同じ処理で、これまで書いていたトップレベルの値は取り除く)
- `apply` は true / false だけ
- 監査ログでは処理フローの変更として数える。予行は残さない
- `update` / `remove` / `move` / `nest` は `actionId` を任意で受ける (下の「工程の id がアクションをまたいで重複するとき」)

## アクション・処理フロー本体の部分更新 (#1603)

処理フロー全体を `update_process_flow` で送り直さずに、アクションと本体 (meta) を直す。どれも `edit_steps` と同じく、既定は予行 (`apply: true` で保存)・保存済みのファイルだけが対象 (画面で開いている処理フローは断る)・この編集で増えたスキーマ違反を `newSchemaIssues` で返す。名前・アクションの数は harmony.json の一覧にも写す。

| tool | 内容 |
|---|---|
| `designer__update_action` | アクション 1 つに `patch` を合わせる (一番上の項目ごとに置き換え、値が `null` の項目は消す)。`id` と `steps` は変えられない (工程は工程の tool で) |
| `designer__remove_action` | アクション 1 つを中の工程ごと消す。消す前に `find_references` で参照を確かめる |
| `designer__update_flow_meta` | 本体 (meta) に `patch` を合わせる。`id` は変えられない (改名は `rename_entity`) |

## 工程の id がアクションをまたいで重複するとき (#1603)

工程の id はアクションごとに採番された古い処理フローで、`step-01` などが重複していることがある。以前は工程を id で指す tool が黙って最初のアクションの工程に当たり、別の工程を書き換える事故が起きた。

- `update_step` / `remove_step` / `move_step` / `nest_step` と `edit_steps` の `update` / `remove` / `move` / `nest` は、`actionId` を任意で受ける。**重複している id を `actionId` なしで指すと断る** (重複していなければ、今までどおり `actionId` なしで指せる)。`get_step` / `list_steps` も `actionId` を受ける
- 点検 (`check_design`) は、アクションをまたぐ重複を warning にする
- `designer__renumber_step_ids` で振り直せる。最初に出てきた工程は元の id のまま、2 つ目以降に `step-NN` を付ける。別のアクションで重複していた工程は、そのアクションの中の参照 (`compensatesFor`・分岐の条件の `stepId`) も付け替える。同じアクションの中の重複は、参照がどちらを指すか分からないので付け替えない。既定は予行

## 取り込み (既定は予行)

| tool | 内容 |
|---|---|
| `designer__import_ddl` | DDL (`CREATE TABLE`。`pg_dump -s` / `mysqldump --no-data` の出力でもよい) → テーブル定義。画面の取り込みと同じ解釈 (`shared/src/importers/ddl.ts`) |
| `designer__import_openapi` | OpenAPI 3.x / swagger 2 → 処理フローの雛形 (操作ごとに 1 本。HTTP の経路・入力・出力・応答だけ。**工程は空**) |

- `apply: true` のときだけ保存する。同じ id がすでにあるものは、`overwrite: true` でなければ置き換えない (`keptExisting` に出る)。置き換えは**中身を丸ごと入れ替える**が、作成日時は引き継ぐ (予行の `exists` で、置き換わるものが分かる)
- 保存の前に、すべての id を検査する。使えない形の id (例: 長すぎる `operationId`) が 1 件でもあれば、**何も保存せず**断る。予行の `invalidIds` に出る。`ids` で、取り込むものを選べる
- 上限: DDL は 512 KiB (解析が列数の 2 乗に近いため。超えるときはテーブルごとに分ける)、1 回に保存するのは 500 件まで (OpenAPI の取り込み上限と同じ)。予行の応答は 100 件で切り、残りは `moreTables` / `moreFlows` の件数にする
- 保存した取り込みは、監査ログに「保存した設計の id」を対象として残る。何も書かなかった呼び出し (すべて既存) は残さない

## 探す・部分で読む・言葉で読む (読み取り専用)

| tool | 内容 |
|---|---|
| `designer__search_design` | 設計全体の本文検索 (画面の検索と同じ)。名前・id で探すのは `list_*` |
| `designer__list_steps` | 処理フローの工程の一覧 (番号・id・種類・要点・対象・備考・入れ子の深さ)。丸ごと読まずに構造をつかむ。分岐の道・繰り返し・TX・**検証の OK / NG 側・承認 / 却下 / 期限切れの後・失敗系の結果ごとの副作用**の中も出る |
| `designer__get_step` | 1 工程の原本 + 親の経路 (どの分岐の道・繰り返しの中か) + 実行条件 (`runIf`) の言葉 |
| `designer__get_flow_story` | 処理フローを「流れ」の文章 (Markdown) で返す。条件は言葉 (『store が ない のとき』)。画面の「流れ」・設計書と同じ読み方 ([process-flow-story-view.md](process-flow-story-view.md)) |
| `designer__analyze_branches` | 分岐の判定表 (条件 × 道の ○ × －) と指摘 (隠れる道・同時に成り立つ道・どの道にも入らない組み合わせ)。分岐は上から順に調べ、最初に成り立った道だけを実行する ([process-flow-runtime-conventions.md](process-flow-runtime-conventions.md) §11.5) |
| `designer__get_design_document` | 設計書の目次と、章ごとの本文。章を指定すると、読みやすい文章 (`format: text`) か HTML。1 回の本文は 60,000 文字まで |

処理フローの画面で開いて未保存の内容があるときは、その内容を読む (`get_process_flow` と同じ)。

## 生成の前後 (読み取り専用)

| tool | 内容 |
|---|---|
| `designer__get_generation_brief` | コードを生成する前に集める情報を 1 つの文書にまとめる (処理フロー / 画面)。詳細は [code-generation.md](code-generation.md) §9.5 |
| `designer__check_test_coverage` | 生成したテストが、テスト観点表のどれだけを覆うか |

## 承認の状態と、承認の依頼 (#1857)

| tool | 内容 |
|---|---|
| `designer__get_approval_status` | 承認の状態を読む (読み取り専用。`kind` と `id` を両方渡すとその 1 件、どちらも渡さないと全部)。状態 (下書き・承認待ち・承認済み・差し戻し・承認後に変更)・最後の操作・差し戻しの理由・承認の控えがあるか |
| `designer__request_approval` | 理由 (`reason`、必須) をつけて、人に承認を頼む (状態を「承認待ち」にするだけ)。すでに承認待ち・承認済みで変わっていない設計は断る。承認のあとに変わった設計は、下書きに戻してから頼む (履歴に 2 行) |

承認・差し戻しの道具は無い (人だけが画面で行う)。読み取り専用のモード (`HARMONY_MCP_MODE=readonly`) では `get_approval_status` だけが出る。詳細: [integration-ops.md](integration-ops.md) §6

## この Harmony の版 (読み取り専用)

| tool | 内容 |
|---|---|
| `designer__workspace_status` / `designer__get_project_context` | 返り値の `harmony` (`version`・`commit`・`branch`・`dirty`・`builtAt`・`source`: `git` / `image`)。どのブランチ・commit から作られた Harmony かが分かる。ネットワークは使わない |
| `designer__check_harmony_update` | この Harmony が GitHub の最新の main より古くないかを確かめる (`status`: `current` / `behind` / `unknown`、`behindBy` / `aheadBy`)。呼んだときだけ GitHub に読み取りで問い合わせる。配布 image の結果は 60 秒覚える (GitHub の回数制限のため。git の作業コピーは毎回問い合わせる)。ワークスペースが開いていなくても使える。仕様: [integration-ops.md](integration-ops.md) §14 |

### 設計書の章 (Resource)

いま開いているワークスペースの設計書 (画面の `/document`・`npm run export:doc` と同じ紙面。`buildDesignDocument`) は、大きなプロジェクトでは tool を何度も呼ぶか、全体を読んで応答の上限に当たる。章ごとに読むための Resource (読み取り専用)。

| Resource | 内容 |
|---|---|
| `harmony://project/document/sections` | 章の一覧 (JSON: `{ chapters: [{ n, id, title, chars, uri, sections?: [{ m, id, title, chars, uri }] }] }`)。`n` は目次の level 1 の順 (1 から)、`sections` はその下の level 2 の節 |
| `harmony://project/document/<n>` | 第 n 章 (節をまとめて) |
| `harmony://project/document/<n>.<m>` | 第 n 章の第 m 節だけ (大きな章を節ごとに読む) |

- 形は、HTML のタグを落とした文章 (`text/plain`。見出しは `#`、表は ` | ` 区切り)。`designer__get_design_document` の `format: text` と同じ変換。Markdown にしなかったのは、設計書の中身が表と入れ子の一覧で、HTML から Markdown への変換は表が崩れやすいため (tool と同じ文をそろえて読める)
- 入力は `loadDesignInputFromRoot` (データが変わらないあいだ使い回す・重い読み取りの上限の中)。章への分割も、同じ入力が使い回されるあいだは作り直さない
- ワークスペースが選ばれていない・無い番号・形の違う URI は、案内つきの失敗 (`InvalidParams`)
- 1 章が応答の上限 (`HARMONY_MCP_MAX_RESPONSE_CHARS`) を超えるとき: 章の頭の文と、節ごとの読み方 (`<n>.<m>` の URI・大きさ) の案内を返す。節 1 つも超えるとき (節の無い章も) は、上限で切って、切ったことを末尾に書く (切った本文を、切ったと分からず渡さない)
- 権限・プロファイルは `designer__get_design_document` と同じ (拒否リストに入れれば Resource でも読めない)

### 生成のスキルの付属ファイル (Resource)

`generate-code` などの手順 (Prompts) の本文は、`ai-skills/<名前>/templates/**` や `golden-examples/**` を参照する。外の業務プロジェクトはリポジトリを持たないので、これらは MCP の Resource で読む (読み取り専用)。

| Resource | 内容 |
|---|---|
| `harmony://skill/<名前>/files` | スキルのフォルダにある通常のファイルの一覧 (JSON: `{ skill, files: [{ path, size, uri }], note }`)。`path` は `/` 区切り |
| `harmony://skill/<名前>/<パス>` | 1 ファイル。パスは複数の階層 (例 `harmony://skill/generate-code/templates/devcontainer/nestjs-nextjs/.devcontainer/compose.yml`)。上の一覧にあるパスだけ読める |

`<名前>` は Prompts として出すスキル (`create-flow` `review-flow` `generate-code` `generate-tests` `import-md` `rename-screen-ids` `test-strategy`) だけ。Prompt の本文の冒頭にも、この読み方を書いてある (付属ファイルのあるスキル、いまは `generate-code` と `generate-tests` だけ)。守りは [server-security.md](server-security.md) の「AI が読む資料と手順」。Prompts を出さない AI クライアント (VS Code の Claude Code 拡張など) では、Resource `harmony://skill/<名前>/SKILL.md` を読めば同じ手順になる (Prompt は SKILL.md の本文と同じ)。外の業務プロジェクトで Harmony を同居させる構成は [app-devcontainer-sidecar.md](../setup/app-devcontainer-sidecar.md)。

## 開発コンテナの雛形 (generate-code が写した雛形の更新)

| tool | 内容 |
|---|---|
| `designer__get_scaffold_update` | 開発コンテナの雛形 (generate-code の `templates/devcontainer/<組合せ>/`) の更新の材料 (**読み取りのみ**)。`status`: `current` / `outdated` / `no-record` / `not-applicable` (`not-applicable` には理由の文 `reason` と種類 `reasonCode`: `tech-stack-undecided` / `no-scaffold-record` / `template-missing` / `image-not-used`。`designer__get_project_context` の `scaffold` も同じ)、記録の版 `recordedVersion` といまの版 `currentVersion`、`files[]` (`template`・`path`・`kind`: `file` / `section`・`state`: `unchanged` / `template-changed` / `new-in-template` / `removed-from-template`・`base` (写したとき。無ければ 2 方向)・`app` (いまのアプリのファイル)・`latest`・`appEdited`・人に見せる差分 `diff` (いまのアプリ → 新しい雛形) / `templateDiff` (写したとき → 新しい雛形 = 雛形の変更。base があるとき) / `appChanges` (写したとき → いまのアプリ = 利用者の手入れ。base があるとき) を unified diff の文字列で。README の節 (`kind: section`) は、README から切り出した節 `appSection` (snippet の最初の見出しから、同じか上のレベルの次の見出しの前まで。無ければ null)・見出しの行 `sectionHeading`・README の中の位置 `appSectionRange` (`startLine` / `endLine`、1 始まり) も返し、差分と `appEdited` は節で見る)、当て方の手順 `guide`。中身は変わったファイルだけ・1 ファイル 200KB まで (`truncated`)。差分は片方が 3000 行を超えると作らず `diffTooLarge`、200KB を超えると行の境界で切って `diffTruncated`。ワークスペースが要る。仕様: [integration-ops.md](integration-ops.md) §14 |
| `designer__record_scaffold` | **書き込み**。雛形を写した・更新を当てたあとに、記録 (`design/scaffold.json`) を「いまの雛形の版」で書き直す (`combo?` / `outDir?` / `skipped?`)。雛形の中身は backend が雛形から読んで記録する。`outDir` は安全な相対パス、`skipped` は雛形にあるパスだけ。**当てなかったファイルは必ず `skipped` に渡す** (渡さないと、そのファイルの「写したときの中身」が最新の雛形に置き換わり、次の更新で手入れと雛形の変更を取り違える) |

## 机上の実行と、指摘の直し方

| tool | 内容 |
|---|---|
| `designer__walk_flow` | 処理フローを開始から順に**机上で辿る** (条件は評価しない)。分岐・繰り返しで選ぶ道を `choices` に並べて渡すと、通る工程・選んだ道・そこまでに定義された変数を返す。`choices` が足りなければ、そこで止まり (`status: awaiting`)、選べる道を返す。選び方は番号 (1 始まり。**最優先**)・選択肢の id (`b0` `else` `enter` `skip` `again` `exit`)・ラベルの先頭 (`A`。1 つに決まるときだけ。複数に当たれば断る)。応答の `log` は、長いときは先頭と末尾の 150 件ずつだけ (間は件数で知らせる)。画面の「机上演習」と同じ計算 (`shared/src/flowWalkthrough.ts`)。辿るのは分岐の道・繰り返し・トランザクションの中・配下の工程 (検証の OK / NG 側・承認後・失敗系の副作用の中は辿らない)。5000 工程で止める |

`designer__check_design` は、合計 (`summary`・`ok`)・1 件ずつ見る呼び方 (`howToOpen`)・検査の種類ごとのまとめ (`kinds`) を返し、1 件ずつの `issues` は `kind` / `designId` で絞ったとき・`all: true`・20 件以下のときだけ返す (エラーは `errors` に先頭 5 件を必ず)。`since` (YYYY-MM-DD) で、その日より後に入った検査を「増えた検査」として先に分ける。詳しくは [design-check.md](design-check.md)「検査の種類ごとのまとめ」。机上の実行は、MCP の外 (CI・コマンド) から `npm run walk:flow -- <ワークスペース> <処理フローの id> [--action <id>] [--choose <道>]... [--json]` でも行える (返りは `walk_flow` と同じ。終わりまで辿れたら終了コード 0、選ぶ道が足りなければ 1、誤りは 2)。

`designer__check_design` の指摘の 1 件は、`message` (人向けの文。ID と欄の道を外し、表示名で書く)・`detail` (機械向けの文。ID と欄の道を含む)・`location` (`field`: 直す欄の道・`path`: 設計の中の位置・`ids`: 出てくる ID) を持つ。直す場所は `detail` と `location` で決める。指摘には、機械的な**直し方** (`hint`) が付く (`shared/src/analysis/issueHints.ts`。参照の切れ・工程 id の重複・空の条件・レスポンスの不足・スキーマの必須の項目 / 値 / 型 / 余計な項目・設計ファイルの JSON の破損・一覧の食い違い ほか。規則ごとに実際の文言を通す試験がある)。付かない指摘もある。直したら、もう一度 `check_design`。

## 詰まった点の記録

`designer__report_confusion` — 資料・スキーマ・tool の説明で詰まった点を残す (`topic` 必須。`detail` `tool` `doc` `expected`)。ワークスペースの `.harmony-ops/ai-feedback.json` に残り、**git には載らない** (500 件まで、古いものから捨てる。文字数の上限あり)。書く tool なので、読み取り専用の接続・プロファイル `read` には出ない。利用者は `npm run ai:feedback -- <ワークスペース>` で、tool ごと・資料ごとに集計して、改善の優先順位に使う。作業を止めずに、短く書く。

## 検証だけ・変更の差分・比較 (読み取り専用)

| tool | 内容 |
|---|---|
| `designer__validate_design` | **保存せずに** (フォルダも作らない)、JSON が合うかを確かめる。`processFlow` / `screen` / `table` はスキーマ、`report` / `businessFlow` は検証。作ってから保存する前の確認に使う (`dryRun` を各 `save_*` に付ける代わり) |
| `designer__get_changes_since` | ある時刻より後に変わった設計ファイル (種類・id・更新時刻)。人が画面で直した分を知る。`since` は ISO の日時 (省略すると直近 24 時間)。`.` で始まるフォルダ (`.harmony-backups` など) は含めない。200 件まで |
| `designer__compare_workspaces` | いまのワークスペースと、**登録済み**の別のワークスペース (id またはパス) を、画面・テーブル・処理フロー・業務フロー・帳票の id で比べる (シーケンス・ビュー・汎用定義は比べない)。登録されていないパスは読まない |

## 呼び出しの共通の決まり (引数・時間切れ・応答の大きさ・エラーの code・廃止予定)

どの tool にも同じに効く (`backend/src/mcpGuard.ts`。試験は `backend/src/mcpGuard.test.ts`)。

- **引数の「無い・型が違う」**: tool の inputSchema の必須と、最上位の引数の型 (文字列・数値・真偽値・オブジェクト・配列) を、handler に渡す前に確かめる。誤りは `<tool 名>: 必須の引数がありません: a、b。必須: …。使える引数: …` / `引数「x」は 文字列 で指定してください (渡されたのは 数値)` の形で返す。宣言にない引数は断らない (読まないだけ)。`null` は「渡した」として各 tool に任せる。数値・真偽値を文字列で渡した呼び出し (`"5"`・`"true"`) は断らない (これまで通っていた呼び出しを落とさない。各 tool は、数値・真偽値でなければ既定の値で動く)。id の形・選べる値・入れ子の中身は、各 tool が業務の言葉で確かめる
- **時間切れ**: 1 回の呼び出しが 120 秒 (`HARMONY_MCP_TOOL_TIMEOUT_MS`。`0` で無効) たっても終わらなければ、待つのをやめて失敗を返す。**処理は裏で続いていることがある** (途中で止める仕組みは無い)。書き込みの tool が時間切れになったら、同じ呼び出しを繰り返す前に、設計を読み直して反映されたかを確かめる。裏で書き込みが済んだときは、変更の記録 (監査ログ) と画面への知らせは、済んだ時点で残る (ログには `tool-late` の行)
- **応答の大きさ**: 読み取りの tool の応答が 200 万文字 (`HARMONY_MCP_MAX_RESPONSE_CHARS`。`0` で無効) を超えたら、中身の代わりに、絞り込みに使える引数の案内を返す (途中で切った JSON は読めないので、切った中身は返さない)。書き込みの tool の応答は差し替えない (書き込みは済んでいる)
- **エラーの code**: 失敗の文の末尾に `[code: <CODE>, tool: <tool 名>]` が付く。文面は直すことがあるが、code は変えない。AI は code で分岐する。McpError のときは `data.code` / `data.tool` にも入る

  | code | 意味 | AI の次の手 |
  |---|---|---|
  | `INVALID_ARGS` | 引数の誤り (必須がない・型が違う・値が決まりに合わない) | 文にある引数を直して呼び直す。`designer__get_tool_guide` で引数を確かめる |
  | `UNKNOWN_TOOL` | その名前の tool がない | tools/list か `designer__get_tool_guide` で名前を確かめる |
  | `NOT_ALLOWED` | この接続では使えない (読み取り専用・拒否リスト・プロファイル) | 繰り返さず、利用者に接続の設定を確かめてもらう |
  | `WORKSPACE_UNSET` | ワークスペースが選ばれていない | `designer__workspace_list` → `designer__workspace_open` |
  | `WORKSPACE_UNAVAILABLE` | 接続の URL (`?workspace=`) で決めた作業先を開けない (無い・ワークスペースでない・`harmony.json` の id で書いた・固定モードの作業先と違う)。別の作業先へは落とさない | 繰り返さず、文にある直し方 (URL を絶対の道に直す・外す) を利用者に伝える |
  | `WORKSPACE_PINNED` | 接続の URL で作業先を決めた接続で、`workspace_open` (別の作業先) / `workspace_close` を呼んだ。ほかの接続の作業先は変えていない | 別の作業先で作業するなら、接続の URL の `?workspace=` を変える (別の接続を足す) |
  | `WORKSPACE_MISMATCH` | 書く道具の `expectWorkspace` が今の作業先と違う。書いていない | `designer__workspace_status` で作業先を確かめ、開き直すか、接続の URL に `?workspace=` を付ける |
  | `WORKSPACE_FORMAT_UNSUPPORTED` | 作業先が、この版の Harmony の知らない保存の形 (`harmony.json` の `storageFormat`) かスキーマの版。読みも書きもしていない | 利用者に知らせる。Harmony を新しくするか、新しい版の Harmony の「前の形へ戻す」命令で前の形へ戻す ([schema-migration.md](schema-migration.md)「保存の形の印」) |
  | `CONFLICT` | いまの状態ではできない (編集中のセッションがある・ほかの保存と競合した) | 文にある相手 (編集セッション・保存) を確かめる。編集セッションは `editSession__list`。利用者の編集中なら、利用者に確かめる |
  | `NOT_FOUND` | 指定した設計・工程などが見つからない | `list_*` で id を確かめる |
  | `TIMEOUT` | 時間切れ | 上の「時間切れ」 |
  | `RESPONSE_TOO_LARGE` | 応答が大きすぎる | 文にある引数で絞る・1 つずつ読む |
  | `INTERNAL` | 上のどれでもない失敗 | 文を読む。同じ失敗が続くなら `designer__report_confusion` で残し、利用者に知らせる |

  `NOT_ALLOWED` は、接続の設定 (権限・プロファイル) の確認で断ったときだけ付く。それ以外は、handler が投げた失敗の種類 (JSON-RPC の code) と文から決める。`NOT_FOUND` と `INVALID_ARGS` の境目は文で決めるので、「見つからない」が `INVALID_ARGS` になることがある (どちらも、引数を直して呼び直す)
- **作業先 (#1799)**: 接続の URL の `?workspace=<絶対の道>` で、接続ごとに作業先を決められる (無ければ、最後に開いたワークスペース)。書く道具 (読み取りの許可リストに無く、`designer__workspace_*` でない道具。道具の定義から機械的に決める) は、返りに作業先を必ず出す (content の数は変えない。JSON のオブジェクトの content があればその中の `_workspace`、無ければ文の最後の行の `作業先: 「名前」 (道、id: …)`。1 つ目 = 文・2 つ目 = JSON の返りは 2 つ目の JSON に、断りの返りの JSON にも入る。書く道具に `_workspace` を渡すと取り除いて書く)。また、任意の引数 `expectWorkspace` (絶対の道。`harmony.json` の id は受けない) を受ける。違えば書かずに `WORKSPACE_MISMATCH` で断る。`expectWorkspace` は handler に渡さない (設計に混ざらない)。詳しくは [workspace-multi.md](workspace-multi.md) 5.5
- **ワークスペースの切り替えと実行中の呼び出し**: 作業先は、呼び出しの最初に 1 回決めて、最後までそれを使う。実行中に画面 (または `designer__workspace_open`) でワークスペースを切り替えても、その呼び出しの読み書きは、始めたときのワークスペースのまま。次の呼び出しからは、切り替えたあとのワークスペース。続けて書く前に、`designer__get_project_context` の `workspace` で作業先を確かめる
- **廃止予定の tool**: tool の定義に `deprecated: { since, use?, removeAfter?, note? }` を付けると、tools/list の説明の先頭に `[廃止予定 (<since> から)。代わりに <use>]` が付き、呼ばれたときは応答の末尾に案内が 1 つ足される (動作は変えない)。消すのは `removeAfter` を過ぎてから。いま廃止予定の tool は無い

## 形の崩れた設計と、読み取りの tool

設計は途中でも保存でき、一覧であるはずの項目 (工程・カラム・画面項目) が文字や null になっているファイルもある。読み取りの tool は、そのファイルのせいで落ちない (ほかの設計まで読めなくならない)。

- 全体を読む tool (`check_design`・`get_design_document`・`get_test_viewpoints` ほか) と、流れを読む tool (`list_steps`・`get_flow_story`・`analyze_branches`・`walk_flow`・`export_arazzo`)・テーブルを読む tool (`generate_ddl`・`get_er_diagram`・`generate_er_mermaid`・`export_spec`)・一覧 (`list_business_flows`・`list_reports`) は、**写しを読める形にそろえてから**読む (一覧でないものは空の一覧、一覧の中の項目でないものは捨てる。`shared/src/sanitizeDesign.ts`)
- **崩れは隠さない**: `check_design` は、原本のファイルを検査して知らせる。画面・テーブル・処理フローはスキーマ違反として、帳票・業務フロー (スキーマの検査の対象でない種類) は「形の違う項目があります (`sections[0].fields: 一覧であるはずが、文字` …)」として、崩れの場所つきのエラーにする (`backend/src/schemaIssues.ts` の `collectDocShapeIssues`)。`get_table`・`get_process_flow` などの 1 件を読む tool は、原本のまま返す (AI が崩れた所を見て直せる)。読んだだけでは、ファイルを書き換えない
- 業務フロー・帳票で、必ずある一覧 (`lanes` / `steps`・`sections`) が一覧でないファイルは、「読めない」ものとして `unreadable` に出る (保存のときに求める形と同じ条件)。一覧の中に項目でないもの (null など) が混じっているだけのファイルは、読める (一覧から消さない)
- `get_er_diagram` / `generate_er_mermaid`: テーブル・カラムは物理名、リレーションは外部キーの制約 (`constraints` の `kind: foreignKey`) から出す。制約を張らない外部キー (`noConstraint`) と、ER 図の配置の論理リレーション (`logicalRelations`) は「(論理)」として出す (Mermaid では点線。表の名前の付け方は、画面・設計書と同じ `erToMermaid` に任せる)。`export_spec` の `relations` も、同じ読み方 (物理名・制約から)

## 一覧の件数制限

`list_designs` と `list_steps` は `limit` (既定 200 / 工程は 300、最大 1000) と `offset` を取り、`count` / `total`・`offset`・`hasMore` を返す。ほかの一覧は、すでに上限がある (`search_design` 30〜100・`get_changes_since` 200・取り込みの予行 100)。`list_process_flows` などの従来の一覧 (文章で返すもの) は変えていない。

## 判断した点・限界

- **tool を種類ごとに増やさず、`kind` で 1 組にした** (シーケンス・ビュー・ビュー定義・汎用定義)。tool の説明は毎回 AI の文脈に載るため。画面・処理フロー・テーブル・帳票・業務フロー・ページレイアウトの既存の tool は、そのまま
- `remove_*` と `delete_*` の混在は、名前を変えない (既存の呼び出し・スキル・資料が広く使っている)。新しい tool は `delete_*` に揃えた
- 各 `save_*` / `update_*` への `dryRun` 引数と、更新の応答に「影響を受ける設計」を添えることは、していない。代わりに `validate_design` (保存前の確認)・`edit_steps` と取り込みの予行・`find_references` (影響) を使う
- 処理フローの雛形を作る専用の tool は作らない。手順は Prompt `create-flow` が持ち、HTTP の骨組みは `import_openapi` が作る
- `get_changes_since` は、ファイルの更新時刻で見る (誰が変えたかは分からない。誰が・なぜは「設計のあゆみ」)

## 読み取り専用の tool

`HARMONY_MCP_MODE=readonly` と、プロファイル `read` / `review` で使える。次は何も書かない (試験 `designAccess.test.ts` が、書く tool を断ることを確かめる): `list_designs` `get_design` `get_design_part` `get_conventions` `get_tech_stack` `search_design` `list_steps` `get_step` `get_flow_story` `analyze_branches` `get_design_document` `validate_design` `get_changes_since` `compare_workspaces` `get_tool_guide` `get_generation_brief` `check_test_coverage` `walk_flow` `check_harmony_update` `get_scaffold_update`。書く tool は `save_design` `delete_design` `patch_design` `save_conventions` `update_convention_entries` `save_tech_stack` `import_ddl` `import_openapi` `edit_steps`。
