---
description: "運用の記録 (承認・レビューのコメント・生成の記録)・点検の設定 (抑制・独自ルール)・拡張を 1 件 1 ファイル (approvals/・review-comments/・generation/・design-check/・extension-entries/) で保存する形。ファイルの名前・並び (order)・両方の形・移す命令と戻す命令・使う側が変える所・速さ"
status: current
category: ops
---

# 運用の記録・点検の設定・拡張を 1 件 1 ファイルで保存する (#1832)

承認 (`approvals.json`)・レビューのコメント (`review-comments.json`)・生成の記録 (`generation.json`)・点検の設定 (`design-check.json`)・拡張 (`extensions/<種類>.json`) は、それぞれ 1 つのファイルに全部が入っている。枝を分けて、別々の設計を承認する・別々の指摘を書く・別々の生成物を記録する・別々の要確認を抑制する・別々の拡張を足すと、同じ配列・表の末尾が両方の枝で変わり、git の取り込みでぶつかる ([設計のファイルの分け方の報告書](../reports/design-file-layout-2026-12.md) 2 章・7 章の案 L・G・K)。そこで、これらを 1 件 1 ファイルで保存できる形を作る。読む側 (画面・MCP・点検・書き出し) の返りは変わらない。

仕組みは、画面の遷移・図の配置の 1 件 1 ファイル ([diagram-layout-storage.md](diagram-layout-storage.md)) と同じ (shared の `collectionFiles.ts`・backend の `collectionStorage.ts`)。この文書は、違う所と、この種類に固有の所を書く。書いていない決まり (読む・両方の形・書く・移す命令の書く順) は、その文書の 2〜4 章のとおり。

## 1. 種類と 2 つの形

| 種類 (印の名前) | 前の形 | 新しい形 (1 件 1 ファイル) | 1 件の名前 (ファイル名) |
|---|---|---|---|
| `approvals` (承認) | `<dataDir>/approvals.json` の `items[]` | `<dataDir>/approvals/<名前>.json` | 設計の種類と id (`screen.cart`) |
| `review-comments` (レビューのコメント) | `<dataDir>/review-comments.json` の `threads[]` | `<dataDir>/review-comments/<名前>.json` | スレッドの id |
| `generation` (生成の記録) | `<dataDir>/generation.json` の `outputs[]` | `<dataDir>/generation/<名前>.json` | 生成物の道の後ろの部分 + `--` + 道全体から作る 16 桁の印 (1.1) |
| `design-check` (点検の設定) | `<dataDir>/design-check.json` の `suppressions[]` (抑制) と `rules[]` (独自ルール) | `<dataDir>/design-check/suppressions/<名前>.json`・`<dataDir>/design-check/rules/<名前>.json` | 抑制は指摘の印 (`key`)、ルールは `id` |
| `extension-steps` (拡張の工程の種類) | `<dataDir>/extensions/steps.json` の `steps` | `<dataDir>/extension-entries/steps/<名前>.json` | キー |
| `extension-field-types` (拡張の項目の型) | `extensions/field-types.json` の `fieldTypes[]` | `extension-entries/field-types/<名前>.json` | `kind` |
| `extension-triggers` (拡張のきっかけ) | `extensions/triggers.json` の `triggers[]` | `extension-entries/triggers/<名前>.json` | `value` |
| `extension-db-operations` (拡張の DB 操作) | `extensions/db-operations.json` の `dbOperations[]` | `extension-entries/db-operations/<名前>.json` | `value` |
| `extension-response-types` (拡張の応答の型) | `extensions/response-types.json` の `responseTypes` | `extension-entries/response-types/<名前>.json` | キー |

- 新しい形の印は `harmony.json` の `storageFormat.split` に種類の名前 ([schema-migration.md](schema-migration.md)「保存の形の印」)。どの種類も別々に移せる (移す命令の `only`)。**記録・点検の設定・拡張は別々に選べる**: 移す命令では、まとめの名前 `ops-records` (= `approvals`・`review-comments`・`generation`)・`extensions` (= `extension-*` の 5 つ) でも選べる (印には、まとめの名前でなく、ひとつずつの名前が入る)
- 新しく作るワークスペースは、いまは前の形のまま (この組の課題がそろうまで、新しいワークスペースの既定の形を何度も変えない)。新しい形にするのは、移す命令で選んだときだけ。この課題で組がそろったので、既定を変えるかの案を 8 章に書く (この課題では変えない)
- 前の形は、今までどおり読める・直せる・点検できる。開いただけでは書き換えない
- 1 件のファイルの中身は `{ order, value }` (拡張だけ `{ $schema, order, value }`)。`value` は前の形の 1 件の値そのまま (配列の 1 件は、id の元の欄も含む。ファイル名は `value` から作った名前と同じこと)
- **運用の記録・点検の設定の 1 件のファイルには `$schema` を付けない**: 前の形のファイルも、スキーマ (schemas/v3) に載せず、shared の検証 (`parseApprovals`・`parseReviewComments`・`parseGeneration`・`parseCheckSettings`) で読むものだから ([design-check.md](design-check.md)・[integration-ops.md](integration-ops.md))。拡張は前の形が `extensions.v3` のスキーマで検証されるので、1 件のファイルにも `schemas/v3/extension-entry.v3.schema.json` を付ける
- 前の形のファイルの、集まりの外の欄 (`version`・拡張の `namespace`) は前の形のファイルに残る。集まりの欄は中身の無い `[]` / `{}` にして残す (欄の場所が残るので戻すと 1 文字も違わない。中身が無いので 2 つの枝でぶつからない)

```json
// harmony/approvals/screen.cart.json
{
  "order": 30,
  "value": {
    "kind": "screen",
    "id": "cart",
    "state": "approved",
    "hash": "3f1c…",
    "history": [{ "state": "review", "by": "人", "at": "2026-12-20T01:00:00.000Z" }, { "state": "approved", "by": "承認者", "at": "2026-12-21T02:00:00.000Z" }]
  }
}
```

### 1.1 生成の記録のファイル名

生成物の道 (`src/app/user.service.ts`) をそのままファイル名にすると、長い道・日本語の道でファイル名の上限 (多くのファイルシステムで 255 バイト。Windows は道全体の長さにも上限がある) を越え、大文字と小文字だけ違う道 (`App.ts` と `app.ts`) が Windows・Mac では同じファイルになる。どちらも「移せない」で止めないため、名前を次の決まりで作る (shared の `generationEntryName`):

- `<人が読む部分>--<印>`。人が読む部分は、基準 (`generated-code` のときだけ `generated-code_` を頭に) と道の `/` を `_` にしたもの。ファイル名の書き方 (`%XX`) にしたあと 80 バイトを越えるときは、後ろ (ファイル名の側) を残す
- 印は、基準と道全体 (大文字と小文字を区別) から作る 64 bit の FNV-1a を 2 本 (要確認の印 `issueKey` と同じ作り方。16 桁の 16 進)。大文字と小文字だけ違う道・後ろの部分が同じ道も、別の名前になる
- 元の道は、ファイルの中 (`value.path`・`value.base`) に必ず持つ。読むときに名前から道へ戻さない (名前は中身から作り直して、ファイル名と同じかを確かめるだけ)
- ファイル名の長さは、80 バイト + 18 字 + `.json` で、データフォルダからの道が長くならない

### 1.2 拡張の置き場所

1 件のファイルは `extensions/` の中に置かず、`extension-entries/<種類のファイル名>/` に置く。`extensions/` には、人が置く拡張のファイルがある: 名前空間ごとの統合の形 (`extensions/<名前空間>.v3.json`。同梱のサンプル) と、名前空間ごとのフォルダ (`extensions/<名前空間>/*.json`。AGENTS.md の案内)。`extensions/steps/` のように種類と同じ名前にすると、名前空間が `steps` のフォルダと区別できない。`extension-entries/` に分けたので、Harmony は名前空間のフォルダ・統合の形のファイルを、読み違えず、移す命令でも消さず書き換えない (試験 `recordsStorage.test.ts` が、名前空間 `steps` のフォルダと統合の形のファイルを置いて、移して戻しても 1 文字も変わらないことを確かめる)。

## 2. 読む・書く

- 読む所は 1 つずつ (承認・コメント・生成の記録は `backend/src/ops/opsFiles.ts` の `makeOpsStore`、点検の設定は `designCheckSettings.ts`、拡張は `projectStorage.ts` の `readExtensionsBundle`・`readExtensionFile`)。印があれば、1 件ずつのファイルを前の形と同じ形の全体にまとめて (`readCollectionRecords`)、今までと同じ検証に通す。画面・MCP・点検の入口は形を気にしない
- 承認の方針 (確定には承認が要る) の確かめ (`ops/policy.ts`) も、同じまとめを読む
- 書く所も同じ 1 つずつ。読んで・直して・書くあいだは、その種類の鍵 (前の形のファイルの鍵と同じ) を持つ。鍵を取る前に、保存の形を移す命令が終わるのを待つ
- 新しい形の書き込みは、値か `order` が変わった 1 件のファイルだけを書き、無くなった 1 件のファイルを消す (消す・上書きする直前の中身は保存前の版に残る)。前の形のファイルは、集まりの外の欄が変わったときだけ書き、無ければ作らない。ただし、集まりの外に中身のある欄を書くとき (拡張の最初の 1 件で名前空間を持つとき) は作る (作らないと名前空間が消える)
- **1 件も無いワークスペース**では、移しても印が付くだけで、ファイルは増えない (前の形のファイルが無ければ作らない・中身の無い前の形のファイルはそのまま)。1 件目を足すと、そのファイルだけができる
- 読めない 1 件のファイル (JSON の誤りなど) は、点検で error を出し、ほかは読み続ける。その種類の書き込みは断る (前の形のファイルの JSON が壊れているときと同じ: 書くと、その 1 件が消えたように見えるため)。直すと書ける
- 両方の形 (印が新しい形なのに、前の形のファイルに中身がある) のときは、読めるが、その種類の書き込みを断る ([diagram-layout-storage.md](diagram-layout-storage.md) 2.1)。断りの文に片付け方 (移す命令をもう一度流す) を書く
- 点検の区分: 承認・コメント・生成の記録は「運用の記録の保存」、点検の設定は「点検の設定の保存」、拡張は「拡張の保存」(検査の種類は `diagram-storage`。画面の遷移・図の配置と同じ仕組みの指摘)。読めない 1 件のファイルは、この区分で 1 回だけ出す (「読み込み」の区分には重ねて出さない)

## 3. 移す命令と戻す命令

種類をまとめて移す命令 ([entity-lists-from-files.md](entity-lists-from-files.md) 4 章) に、9 つの種類と 2 つのまとめの名前を足した。書く順・止まったときの扱い・返りは [diagram-layout-storage.md](diagram-layout-storage.md) 4 章の配置と同じ。

- MCP: `designer__migrate_storage` (`only: ["ops-records", "design-check", "extensions"]` のように選ぶ。`to: "split"` / `"single"`、`apply: true` で書く。既定は予行)
- コマンド: `npm run migrate:storage -- <workspace-dir> --only ops-records,design-check,extensions [--to split|single] [--apply] [--list-files]`
- `only` を省くと、全部の種類 (この組の 15 種類) を移す。**1 回目 (設計の一覧・規約・遷移・配置) を済ませたワークスペース**で省いて流すと、済んだ種類は `noop` (もう新しい形) になり、この課題の種類だけが移る
- 予行の `notices` に、直に読むアプリ・道具への注意を出す (この種類の前の形のファイルの名前つき。手引きの 0 章)
- 前の形 → 新しい形 → 前の形 で、前の形のファイルは 1 文字も変わらない (同梱のサンプル 6 つに記録・抑制・ルール・拡張を足して、試験が確かめる)
- 移せないとき (何も書かない): 読めない・形の違う 1 件のファイル・読めない前の形のファイル・名前の元の欄の無い 1 件 (`id`・`kind`・`value`・`key`)・同じ名前が 2 つ・ファイル名にできない長さの名前・大文字と小文字だけ違う名前 (生成の記録は 1.1 の決まりで起きない)

## 4. ほかの所の扱い

| 所 | 扱い |
|---|---|
| 画面 (連携と運用・設計の分析の要確認とルール・拡張の管理) | 読みも書きも backend の同じ関数を通るので、形を気にしない。両方の形のときは保存が断られ、文に片付け方が出る |
| MCP の読み取り (`list_review_comments`・`check_generation_drift`・`get_regeneration_diff`・`list_extensions`・`get_project_context`・`check_design`・設計書・DDL・テスト観点ほか) | 同じ全体を読む。返りの形・中身は前の形と同じ (試験 `backend/src/recordsStorage.test.ts` が、同梱のサンプル全部で移す前と後の返りを比べる) |
| 改名 (`rename_entity`) | 承認・コメント・生成の記録の中の設計の id を直す (今までどおり)。新しい形では、承認の名前 (`<種類>.<id>`) が変わるので、承認のファイルを消して新しい名前で作る (git では名前の変更) |
| 削除 (`remove_extension` ほか) | 拡張の 1 件を消すとき、新しい形ではその 1 件のファイルを消す (版に残る)。返りの `restore` で戻せる。拡張の参照を探すときは、`extension-entries/` も拡張のファイル自身として見ない |
| 保存前の版 (`list_versions` / `restore_version`) | `extension` は、id を種類 (`fieldTypes`) にすると種類のファイルの全体、`<種類>/<名前>` (`fieldTypes/postalCode`) で 1 件。1 件の版は、いまの形の置き場所が主で、もう一方の形の版も一覧に出て戻せる。`entry` を付けた 1 件の戻し (#1798) は、どちらの形の版からも戻せる。新しい形で種類の全体の版を戻すとき、版が集まりの外の欄 (名前空間) だけなら、1 件ずつはいまのまま外の欄だけを戻す |
| 外の書き換えの検出 | `approvals/`・`review-comments/`・`generation/` は `opsChanged`、`design-check/<集まり>/` は `designCheckChanged`、`extension-entries/<種類>/` と前の形の `extensions/<種類>.json` は `extensionsChanged` (種類つき)。前の形の拡張のファイルの外の書き換えは、これまで見張っていなかったので足した ([external-change-detection.md](external-change-detection.md)) |
| 編集の画面の上書き確認 (編集セッションの版) | 拡張は、新しい形では種類ごとのまとめた全体の版で比べる |
| 点検・設計書の入力の写しの鍵 (`dataSignature`) | 新しい形のフォルダは、1 件ずつ調べず、読み出しの写しの代で代える |
| 書き出し・点検のコマンド (`scripts/lib/load-workspace.mjs`) | 点検の設定は、印があれば `readCollectionFromWorkspace(<ワークスペース>, "design-check")` でまとめて読む。記録・拡張を直に読む自作の道具も、同じ関数で読める (種類の名前を渡す) |
| スキーマの版の移行 (`migrate:schema`)・書き方をそろえる (`format:design`) | 1 件のファイルは移行の対象 `collectionEntry`。拡張の 1 件のファイルは `extension-entry.v3` の欄の並び |
| 同梱のサンプル (`examples/*`) | 前の形のまま。新しい形での読み・点検・書き出しは、複製を移して試験で確かめる |

## 5. 決めた理由と、選ばなかった案

- **1 件 1 ファイル**: 別々の設計の承認・別々の指摘・別々の生成物の記録・別々の抑制とルール・別々の拡張が別々のファイルになり、git の取り込みがぶつからない (終わりの条件 1。試験 `recordsStorage.test.ts` の「2 つの枝で…」が実際の git で確かめる。前の形は 5 つのファイルの配列の末尾でぶつかる)
- **ファイルごとに種類 (印の名前) を分けた** (記録で 1 つ・拡張で 1 つにしない): 1 つの印を複数のファイルで共有すると、前の形へ戻す途中で印を外したところで、まだ戻していないファイルが「前の形なのに 1 件ずつのファイルがある」と読まれ、中身の無い前の形のファイルを読んで、記録が消えたように見える。ファイルごとの印なら、どこで止まっても失わない。まとめて選びたいときのために、移す命令にまとめの名前 (`ops-records`・`extensions`) を足した
- **承認の名前を `<種類>.<id>`**: 承認は設計 1 件ごとに 1 件 (`kind` と `id` の組が重ならない)。設計の id は英数字と `._-` だけ (`ID_RE`) なので、名前はそのまま読める。種類ごとのフォルダ (`approvals/screen/cart.json`) にしない: 仕組みを 1 段の集まりのまま使え、承認を全部見るのにフォルダを渡らずに済む
- **生成の記録の名前に印を付けた** (道そのものにしない): 1.1 のとおり。道だけでは長さと大文字・小文字で「移せない」が起きる。印だけ (`<印>.json`) にしない: git の差分・取り込みの画面で、どの生成物の記録かが読めない
- **抑制の名前を指摘の印 (`key`)**: 抑制は印ごとに 1 件 (同じ印は置き換える)。印は `i-` と 16 桁の 16 進で、どの機械でも同じ名前になる
- **拡張は `extension-entries/` に置いた** (`extensions/<種類>/` にしない): 1.2 のとおり
- **記録・点検の設定の 1 件のファイルにスキーマを付けない**: 前の形も schemas/v3 に無く、shared の検証が正本。1 件のファイルのためだけにスキーマを足すと、検証が 2 つになり食い違う (schema-governance.md「テストを通すためだけの schema の拡張はしない」)
- **生成した時点の設計の写し (`.harmony-ops/gen-snapshots/`) は動かさない**: 業務アプリの git に載せない控えで、ぶつかりの元にならない
- 選ばなかった案:
  - 業務アプリのリポジトリに記録を入れない (`.gitignore`) → 承認と生成の記録は、設計と一緒に版を残すもの (報告書 2 章)
  - 記録を設計のファイルの中に持つ (承認を画面のファイルに) → 承認の操作で設計のファイルと更新日時が変わり、設計の直しとぶつかる。承認の印 (内容の hash) も、自分自身を含むと決められない
  - 生成の記録を生成物の隣 (`src/app/x.ts.harmony.json`) に置く → 生成物の置き場所 (`.tmp/generated-code/` も選べる) は設計のフォルダの外で、設計と一緒に版を残せない

## 6. 使う側が変える所

移しの手順は [保存の形を移す手引き](../user-guide/storage-migration.md) (1 回目を済ませた人は、手引きの「2 回目」の節)。

- **前の版の Harmony は新しい形を開けない** (印で断る)。前の版と並べて使う間は、移さないか、`to: "single"` で前の形に戻す
- **生成の記録を直に読む道具** (作り直しの判断・生成物の一覧を作る道具) は、`generation/` の 1 件ずつのファイルも読む (読み方の見本: 手引きの 0 章。MCP の `check_generation_drift`・`get_regeneration_diff`、`scripts/lib/load-workspace.mjs` の `readCollectionFromWorkspace(<ワークスペース>, "generation")` は、どちらの形も同じに読める)。新しい形の `generation.json` の `outputs` は `[]` なので、直さないと「記録が無い」と読み違える
- 承認・コメント・点検の設定・拡張のファイルを直に読む道具も同じ (`approvals/`・`review-comments/`・`design-check/`・`extension-entries/`)。拡張は、統合の形 (`extensions/<名前空間>.v3.json`) と名前空間のフォルダはそのまま (動かない)
- これらのファイルを直に書く自作の道具は、新しい形では書いた集まりが「両方の形」になり、書き込みが断られる。MCP の道具 (`record_generation`・`add_review_findings`・`add_*_extension` など) を使うか、1 件のファイルを直に直す
- 移すと、ファイルの数が増える (記録・抑制・ルール・拡張の数だけ)

## 7. 速さ (記録の多いワークスペース)

`scripts/dev/make-large-workspace.mjs` で作った大きなワークスペース (同梱のサンプル retail の 30 倍: 画面 434・テーブル 248) に、承認 682・コメントのスレッド 600・生成の記録 1,000・抑制 1,000・独自ルール 50・項目の型の拡張 100・工程の種類の拡張 30 を足して測った (backend の関数と MCP の道具を直に呼ぶ。1 回目のほかは 5 回の中央値。ms)。「直す前」は、この変更の前の main のコードで前の形を測ったもの。

| 操作 | 直す前 (前の形) | 前の形 | 新しい形 |
|---|---|---|---|
| 開く (承認・コメント・生成の記録・点検の設定・拡張を読む。起動し直した直後の 1 回目) | 16.9 | 19.0 | 17.5 |
| 開く (2 回目から) | 12.3 | 12.8 | 11.6 |
| 点検 (`check_design`。起動し直した直後の 1 回目) | 2,451 | 2,440 | 2,414 |
| 点検 (`check_design`。抑制を 1 件足したあと) | 1,018 | 1,025 | 1,045 |
| 抑制を 1 件足す | 13.3 | 14.3 | 25.0 |
| 生成の記録を 1 件足す (`record_generation`) | 24.5 | 27.9 | 44.8 |

- **点検の速さは、分けたあとも前と変わらない** (抑制を 1 件足したあとの点検: 1,018 → 1,045 ms。3 % ほどで、測るたびの揺れの中)。点検の時間のほとんどは設計の読みと検査で、点検の設定の読みは数 ms
- 遅くなる所は、新しい形の 1 件を足す書き込み (抑制 13 → 25 ms・生成の記録 25 → 45 ms)。書くファイルを決めるため、いまの 1 件ずつの全部と比べる。1,000 件で 10〜20 ms ほど
- 新しい形の開くは、まとめた結果を、1 件ずつのファイルが変わるまで使い回す (2 回目から 11.6 ms)。はじめに作ったときは、まとめ直しを読むたびに行っていて 61 ms かかったので、写しを足した
- 測り方: 測る道具は `scripts/dev/make-large-workspace.mjs` で作ったワークスペースに記録を足し、`approvalsStore.read`・`commentsStore.read`・`generationStore.read`・`readCheckSettings`・`readExtensionsBundle` と、メモリ上でつないだ MCP の `check_design`・`suppressIssue`・`recordGeneration` の時間を取ったもの。「直す前」は、この変更の前の main のコードを取り出して、同じ入力・同じ測り方で測った

## 8. 新しいワークスペースの既定の形 (案。この課題では変えない)

この課題で、報告書の勧める組 (一覧を持たない・遷移と配置・規約・拡張・点検の設定・運用の記録・独自部品) がそろった。新しく作るワークスペースの既定を、全部の種類を新しい形にするかの案:

- **勧める案: 次の版で、新しいワークスペースを全部の種類の新しい形で作る** (印に 15 の名前を書いて作る。1 件も無いので、ファイルは増えない)。理由: 新しいワークスペースは前の版の Harmony と並べて使う事情が無く、あとで移す手間 (使う側の 1 回の移し) が要らない。独自部品はすでに新しい形で作っている
- 変えるときに確かめること: 新しいワークスペースを作る所 (画面の「新しいワークスペースを作る」・`npm run setup`・サンプルを開く) が印を書く / 同梱のサンプルを複製して開く道は前の形のまま (サンプルは前の形の見本) / 試験の多くが前の形の新しいワークスペースを前提にしている
- この課題で変えない理由: この組の課題がそろう前に既定を何度も変えない決め (#1829 から)。使う側の 2 回目の移しを先に済ませ、移しの手順が実際のワークスペースで通ったのを見てから、既定を 1 回だけ変える
