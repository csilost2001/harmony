---
description: "画面の遷移・画面フローの配置・ER 図の配置を 1 件 1 ファイル (screen-transitions/・screen-flow-positions/・er-layout/) で保存する形。ファイルの名前・並び (order)・両方の形・3 方向の書き込み・移す命令と戻す命令・使う側が変える所"
status: current
category: ops
---

# 画面の遷移・画面フローの配置・ER 図の配置を 1 件 1 ファイルで保存する (#1831)

画面の遷移 (`harmony.json` の `entities.screenTransitions[]`)・画面フローの配置 (`screen-flow-positions.json`)・ER 図の配置 (`er-layout.json`) は、それぞれ 1 つのファイルに全部が入っている。枝を分けて、別々の遷移を足す・別々の画面やテーブルの箱を足すと、同じ配列・表の末尾が両方の枝で変わり、git の取り込みでぶつかる ([設計のファイルの分け方の報告書](../reports/design-file-layout-2026-12.md) 2 章・6 章の案 D・C)。そこで、3 つを 1 件 1 ファイルで保存できる形を作る。読む側 (画面・MCP・点検・書き出し) の返りは変わらない。

## 1. 3 つの種類と 2 つの形

| 種類 (印の名前) | 前の形 | 新しい形 (1 件 1 ファイル) |
|---|---|---|
| `screen-transitions` (画面の遷移) | `harmony.json` の `entities.screenTransitions[]` | `<dataDir>/screen-transitions/<遷移の id>.json` |
| `screen-flow-positions` (画面フローの配置) | `<dataDir>/screen-flow-positions.json` の `positions` (画面・グループの位置) と `transitions` (遷移の線の付け所) | `<dataDir>/screen-flow-positions/positions/<画面・グループの id>.json`・`<dataDir>/screen-flow-positions/transitions/<遷移の id>.json` |
| `er-layout` (ER 図の配置) | `<dataDir>/er-layout.json` の `positions` (テーブルの位置) と `logicalRelations[]` (外部キーの無い関連) | `<dataDir>/er-layout/positions/<テーブルの id>.json`・`<dataDir>/er-layout/logical-relations/<関連の id>.json` |

- 新しい形の印は `harmony.json` の `storageFormat.split` に種類の名前 ([schema-migration.md](schema-migration.md)「保存の形の印」)。3 つは別々に移せる (移す命令の `only`)
- 新しく作るワークスペースは、いまは前の形のまま (この組の課題がそろうまで、新しいワークスペースの既定の形を何度も変えない)。新しい形にするのは、移す命令で選んだときだけ
- 前の形は、今までどおり読める・直せる・点検できる。開いただけでは書き換えない

```json
// harmony/screen-transitions/tr-dashboard-to-search.json (形は schemas/v3/screen-transition-entry.v3.schema.json)
{
  "$schema": "../../../schemas/v3/screen-transition-entry.v3.schema.json",
  "order": 40,
  "value": {
    "id": "tr-dashboard-to-search",
    "sourceScreenId": "dashboard",
    "targetScreenId": "product-search",
    "label": "商品検索 (S-1)",
    "trigger": "click",
    "kind": "navigation"
  }
}
// harmony/screen-flow-positions/positions/cart.json (形は screen-flow-position-entry.v3.schema.json)
{ "$schema": "…", "order": 30, "value": { "x": 100, "y": 460, "width": 200, "height": 80 } }
// harmony/er-layout/positions/orders.json・er-layout/logical-relations/rel-a.json (形は er-layout-entry.v3.schema.json)
```

- 1 件のファイルの中身は `{ $schema, order, value }`。`value` は前の形の 1 件の値そのまま (配列の 1 件 = 遷移・関連は `id` も含み、`value.id` はファイル名の id と同じ)
- **ファイルの名前**: id の英数字・`_`・`-`・`.` と、日本語などの文字・数字はそのまま、ほかは `%XX` (UTF-8)。規約の 1 件 1 ファイルと同じ書き方 (shared の `encodeCollectionId` = `encodeConventionName`)。どの機械でも同じ名前になり、もとの id に戻せる
- 前の形のファイルの、集まりの外の欄 (`screen-flow-positions.json`・`er-layout.json` の `$schema`・`updatedAt`) は前の形のファイルに残る。集まりの欄は中身の無い `{}` / `[]` にして残す (欄の場所が残るので戻すと 1 文字も違わない。中身が無いので 2 つの枝でぶつからない)。`harmony.json` の `entities.screenTransitions` も `[]` で残る
- 新しい形では、前の形のファイルの `updatedAt` を進めず、前の形のファイルが無ければ作らない (2 つの枝で作ると、作った日時の 1 行でぶつかる)。そのため `screen-flow-positions.v3`・`er-layout.v3` の `updatedAt` は必須の欄でなくした
- 1 件のファイルは、ファイルの更新日時を持たない (報告書の決め)

## 2. 読む

読む決まりは 1 つ (shared の `mergeCollectionSources`・`assembleCollectionDoc`)。backend (`backend/src/collectionStorage.ts`)・コマンド (`scripts/lib/load-workspace.mjs` の `readCollectionFromWorkspace`・`readHarmonyWithEntityLists`)・サンプルの検証 (`frontend/scripts/validate-samples.ts`) が同じものを使う。

- 画面の遷移: `harmony.json` を読む所 (`readProject`) が、遷移のファイルから `entities.screenTransitions` を作って入れる。画面・MCP (`get_flow`・`list_screens`・`find_references` ほか)・点検・書き出しは、今までどおり `harmony.json` の形で読む
- 画面フローの配置・ER 図の配置: 読む所 (`readScreenFlowPositions`・`readErLayout`) が、前の形のファイルと同じ形の全体を返す (集まりの欄はいちばん外の欄の決まった場所。`$schema`・集まり・`updatedAt` の順)
- 並び: 集まりごとに、各ファイルの `order` の小さい順 (同じ `order` は id の文字コードの順)。移すときに前の形の並びの順に `order` を振るので、移す前と同じ並びで返る
- 全部のファイルを毎回読まないよう、ファイルごとに (更新時刻・大きさ・inode) と中身を覚え、フォルダの状態が変わらず知らせが無ければ前の結果を使う (規約・設計の一覧の写しと同じ決まり: 監視の無いワークスペースは 5 秒たつと見直す)。Harmony が書いたあとは、書いたファイルだけを読み直す
- 前の形では、1 件ずつのフォルダを読まない (今までどおり前の形のファイルだけ)
- 読めないファイル・形の違うファイル (`{ order, value }` でない)・名前から id に戻せないファイル・中の id とファイル名の違うファイル・同じ id が 2 つ・大文字と小文字だけ違うファイルは、点検で error を出し、ほかは読み続ける。`order` の無いファイルは警告を出し、最後に並べる (区分「画面の遷移・図の配置の保存」・検査の種類 `diagram-storage`)

### 2.1 両方の形があるとき

移す途中で止まった・移す前に作った枝を取り込んだ、などで、印が新しい形なのに前の形のファイルに中身のある集まりもあるとき:

1. 両方の和。同じ id は、ファイル (新しい形) の値 (新しい形のあとは 1 件ずつのファイルが原本。取り込みで戻った前の枝の古い値は見せない)
2. 並びは前の形の並びを土台にし、ファイルにしか無いものを、その後ろに `order` の順で並べる
3. 点検は警告「… が、前の形 … と新しい形 … の両方にあります」と、値の違うものごとの警告を出す
4. その種類の保存を断る (画面の遷移は harmony.json の保存ごと断る。どちらに書いても食い違いが増えるため)。断りの文に片付け方 (移す命令をもう一度流す) を書く。読むのは止めない

印が前の形 (無い) なのに 1 件ずつのファイルがあるとき (前の形へ戻す途中で止まった) は、前の形として読み、点検で「片付け忘れ」を知らせる。

## 3. 書く (読んだときの値から変えた所だけ)

**3 方向の比べ** (shared の `mergeCollectionPartChange`・`mergeCollectionDocChange`): 書く側が読んだときの値 (`base`) を添えると、書くのは「読んだときから変えた 1 件」だけ。読んだときのままの 1 件は、いまの値を残す (読んだあとに、ほかの人・AI・git の取り込みが直した値を戻さない。ほかで消されていれば無いまま)。並びは、いまの並び (保存の並びでは並べ替えない)。足した 1 件は、書くものでの直前の 1 件の後ろ。前の形でも同じ決め方で書く。

| 書く所 | 読んだときの値 (`base`) |
|---|---|
| 画面フロー (`saveProject` で harmony.json・`saveScreenFlowPositions` で配置) | 画面フローを読んだときの一覧・遷移の写し (`registryBase` に遷移も入る)・配置の全体 (`positionsBase`) |
| ER 図 (`saveErLayout`) | ER 図を最後に読んだ・保存したときの全体 |
| MCP の画面・遷移の道具 (`add_screen`・`add_edge`・`update_edge`・`remove_edge`・`remove_screen`) | 鍵の中で読んだ値 |
| MCP の `save_er_layout` (全体の置き換え) | 読んだ版 `baseVersion` を確かめ、いまの全体を `base` にして、渡した全体との違いを書く。新しい形の版は、まとめた全体の JSON の SHA-256 (どの 1 件のファイルが変わっても変わる)。`get_er_layout`・`get_design_part` (kind: `erLayout`)・`patch_design` も同じ版 |
| 版の戻し (`restore_version`) | いまの全体 (戻す 1 件だけが変わる) |

- **読んだときの値が分からない道** (`base` の無い保存) は、渡した全体で置き換える (今までどおり)。並びも渡した並びで書く (遷移・関連。位置の表は並びに意味が無いので、いまの並びのまま)
- harmony.json の保存で、渡した中身に遷移の欄が無いとき・読んだときの値が無く遷移の欄がいまのファイルの中身の無い `[]` と同じとき (harmony.json をファイルのまま読んで書き戻す道。設計全体の検索置換など) は、遷移は変えない (新しい形。全体の置き換えにすると、遷移のファイルを全部消す)
- **上書き確認で「上書きする」を選んだとき** (画面フロー・ER 図): 読んだときの値を添えず、画面に持っている全体で置き換える (規約と同じ)。確認の窓に、上書きすると消える、ほかで足された遷移・画面とグループの位置・テーブルの位置・関連の件数と名前 (5 件まで) を出す。消える・置き換わる 1 件のファイルは、直前の中身を保存前の版 (`.harmony-backups/`) に残すので、版の道具で 1 件ずつ戻せる (5 章「保存前の版」。試験: AI が遷移と画面を足す → 人が上書き → 版から 1 件ずつ戻す。画面の試し `diagram-layout-split.spec.ts`: ER 図の編集中に AI が箱を足す → 窓に名前が出る → 上書き → 版から戻す)
- 前の形の `screen-flow-positions.json`・`er-layout.json` は、今までどおり `updatedAt` を書く (スキーマで任意にしたのは新しい形のため。前の形のファイルは前の版の Harmony のスキーマにも合う。前の形へ戻すときに前の形のファイルを作る道も、`$schema` と `updatedAt` を入れる: 4 章)

**新しい形で書くファイル** (shared の `planCollectionFiles`):

- 値か `order` が変わった 1 件のファイルだけを書く。全体に無くなった 1 件のファイルを消す
- 新しく足す 1 件の `order`: 足した位置の前後の `order` の間の値。いまの `order` は変えない (間が足りなければ集まりの中を 10 おきに振り直す。独自部品・設計の一覧・規約と同じ決め方)。末尾に足すときは、いまの最大の次の 10 の倍数
- 前の形のファイルは、集まりの外の欄が変わったときだけ書く。`updatedAt` は書き換えない。ファイルが無ければ作らない
- 値の欄の並びは、前の形のファイルのスキーマの並びにそろえる。書き込みは共通の所 (`writeJSON`。[design-file-format.md](design-file-format.md)) を通る: 中身が同じなら書かない・保存前の版を残す
- 書けないもの (何も書かず理由を返す): id の無い遷移・関連・同じ id が 2 つ・ファイル名にできない長さの id・大文字と小文字だけ違う id

## 4. 移す命令と戻す命令

種類をまとめて移す命令 ([entity-lists-from-files.md](entity-lists-from-files.md) 4 章) に、種類 `screen-transitions`・`screen-flow-positions`・`er-layout` を足した。

- MCP: `designer__migrate_storage` (`only: ["screen-transitions", "screen-flow-positions", "er-layout"]` のように選ぶ、`to: "split"` = 1 件 1 ファイル / `to: "single"` = 前の形、`apply: true` で書く。既定は予行)
- コマンド: `npm run migrate:storage -- <workspace-dir> --only screen-transitions,screen-flow-positions,er-layout [--to split|single] [--apply] [--list-files]`
- **返りは既定で短い**: 種類ごとの件数 (`counts`)・番号が変わる数・違う値 (`differences`)・移せない理由 (`blockers`) と、書く・作る・消すファイルの名前は種類ごとに先頭の 5 件だけ (残りは「… ほか N ファイル」の 1 行、数は `fileCounts`)。全部の名前は `listFiles: true` (コマンドは `--list-files`)。大きなワークスペースで返りが何万文字にもならないため (この組のほかの種類も同じ)

| 種類 | 向き | 書く順 (どこで止まっても失わない) |
|---|---|---|
| 画面の遷移 | → 新しい形 | (1) 1 本ずつのファイルを書く (`harmony.json` の並びの順に 0 から 10 おきの `order`。値は `harmony.json` の中の文字のまま、字下げだけをずらす) (2) 読み直して、まとめた遷移が前と同じかを確かめる (3) 印の `split` に足し、`entities.screenTransitions` を `[]` にする (`harmony.json` の 1 回の書き込み。ほかの欄の文字は変えない) |
| 画面の遷移 | → 前の形 | (1) まとめた遷移を `entities.screenTransitions` に戻し、印から外す (1 回の書き込み。値は 1 本ずつのファイルの中の文字のまま) (2) 読み直して確かめてから、1 本ずつのファイルとフォルダを消す |
| 配置 (2 つ) | → 新しい形 | (1) 1 件ずつのファイルを書く (2) 読み直して確かめる (3) 印に足す (ここで止まると両方の形) (4) 前の形のファイルの集まりを `{}` / `[]` にする |
| 配置 (2 つ) | → 前の形 | (1) 前の形のファイルの集まりに戻す (ここで止まると両方の形) (2) 印から外す (3) 読み直して確かめてから、1 件ずつのファイルとフォルダを消す |

- 止まったときの読み方は 2.1 のとおり (両方の形・片付け忘れ)。どれも、もう一度流すと続きから片付く
- 消す・書き換えるファイルは、直前の内容を保存前の版 (`.harmony-backups/`) に残す
- 前の形のファイルも 1 件も無いワークスペースでは、移しても戻しても前の形のファイルを作らない (印を付けて外すだけ)
- 前の形のファイルが無く、1 件ずつのファイルだけがあるとき (新しい形で、前の形のファイルを作らないまま箱を置いた) は、前の形へ戻すときに、前の版の Harmony のスキーマにも合う前の形のファイルを作る: `$schema`・`updatedAt` (戻した日時)・集まり (無いものは中身の無い `{}` / `[]`) を入れる (試験が、戻して作ったファイルが main のスキーマの必須の欄を満たすことを確かめる)
- 両方の形から移すときに値が違うものは、黙って片方を捨てない。予行の返り (`differences`: 集まり・id・前の形の値・ファイルの値・残す側) に全部出す。新しい形へ移すときはファイルの値、前の形のときの片付け忘れのファイルは前の形の値を残し、使わなかった側の控えの場所を実行の返り (`backups`) に書く
- 移すあいだ、同じワークスペースへのほかの書き込み (画面の保存・ほかの AI) は、移し終わるまで待ち、移したあとの形で書く。ただし、harmony.json の書き込みの鍵を持ったまま遷移を書こうとした保存は、移す命令が遷移の鍵を持っていれば待たずに断る (待つと、harmony.json を書こうとする移す命令と待ち合いになる。断りの文は「保存の形を移している最中です」。何も書かない)。移す命令は、読んだ harmony.json を差し替えて書く直前に、読んだあとにほかの書き込みが入っていないか・書いた遷移と harmony.json の遷移が同じかを確かめ、違えば書かずに止まる (もう一度流すと続きから片付く) (60 秒を越えたら「保存の形を移している最中です」で断り、何も書かない)。移す命令は、一覧の鍵 → ほかの書き込みを待たせる印 → この種類の鍵 の順に取る。配置の書き込みは、配置の鍵を取る前に待つ (鍵を持ったまま待つ書き込みが無いので、待ち合いにならない)。コマンドは、backend が動いているあいだは `--apply` しない (`--even-if-running` で実行)
- 移せないとき (何も書かない。理由を返す): 読めない・形の違う 1 件のファイル・読めない前の形のファイル・id の無い遷移や関連・同じ id が 2 つ・ファイル名にできない長さの id・大文字と小文字だけ違う id
- 前の形 → 新しい形 → 前の形 で、`harmony.json`・`screen-flow-positions.json`・`er-layout.json` は 1 文字も変わらない (同梱のサンプル 6 つの全部で試験が確かめる。止まらずに流したとき)。印の `writtenBy` は、印を新しく付けるときだけ今の版にする

## 5. ほかの所の扱い

| 所 | 扱い |
|---|---|
| 画面 (画面フロー・ER 図) | 読みは backend の同じ関数を通るので、形を気にしない。保存は読んだときの値を添える (3 章)。両方の形のときは保存が断られ、文に片付け方が出る |
| MCP の読み取り (`get_flow`・`list_screens`・`get_er_layout`・`get_er_diagram`・`generate_er_mermaid`・`get_design_part`・`get_project_context`・`check_design`・`find_references`・`analyze_design`・設計書・DDL・テスト観点ほか) | 同じ全体を読む。返りの形・中身は前の形と同じ (試験 `backend/src/collectionStorage.test.ts` が、同梱のサンプル全部で移す前と後の返りを比べる)。`get_er_layout` の `_version` は、新しい形ではまとめた全体の版 |
| 改名 (`rename_entity`) | 画面の改名は、遷移のファイルの遷移元・遷移先と、位置のファイルの名前 (`positions/<画面の id>.json`) を直す。テーブルの改名は、ER 図の位置のファイルの名前と関連のファイルを直す。予行の返りの参照の場所 (`references`) は前の形と同じ場所で出る。**移す前と後で違うのは、予行の `fileRenames` に位置のファイルの名前の変更が増えることだけ** (実際に名前が変わるファイルなので出す)。取り消し (`undo_rename`) も同じく戻る |
| 点検 (`check_design`・`npm run check:design`) | 両方の形・読めないファイル・片付け忘れなどを知らせる (区分「画面の遷移・図の配置の保存」・検査の種類 `diagram-storage`) |
| 書き出し (設計書・入力の検証・テスト観点。`scripts/lib/load-workspace.mjs`) | 同じ決まりで遷移を作る。移す前と後で中身が同じ (同じ試験) |
| 保存前の版 (`list_versions` / `restore_version`) | `screen-flow` は id を省くと配置の全体 (`screen-flow-positions.json`)、`positions/<id>`・`transitions/<遷移の id>` でその位置 1 つ、`screen-transitions/<遷移の id>` で遷移 1 本。`er-layout` は全体、`positions/<テーブルの id>`・`logical-relations/<関連の id>`。1 件の版は、いまの形の置き場所が主で、もう一方の形の版も一覧に出て戻せる。新しい形で全体の版を戻すとき、版が集まりの外の欄だけなら、位置・関連はいまのまま外の欄だけを戻す。集まりのある版 (移す前の版) は、全体の置き換えとして戻す |
| 外の書き換えの検出 | `screen-transitions/`・`screen-flow-positions/<集まり>/`・`er-layout/<集まり>/` を見張る。遷移・画面フローの配置の変更は `projectChanged` (`reload: true`。画面フローが読み直す)、ER 図の配置は `erLayoutChanged`。前の形の `screen-flow-positions.json`・`er-layout.json` の外の書き換えも、これまで見張っていなかったので同じ知らせを足した ([external-change-detection.md](external-change-detection.md)) |
| 編集の画面の上書き確認 (編集セッションの版) | ER 図は、新しい形ではまとめた全体の版で比べる。画面フローは、harmony.json の遷移を含めた写しの版 (今までどおり) |
| スキーマの版の移行 (`migrate:schema`) | 1 件のファイルは移行の対象 `collectionEntry` ([schema-migration.md](schema-migration.md)) |
| 書き方をそろえる (`format:design`) | 1 件のファイルは `$schema` (各 entry のスキーマ) の欄の並び |
| 点検・設計書の入力の写しの鍵 (`dataSignature`) | 新しい形の 3 つのフォルダは、1 件ずつ調べず、読み出しの写しの代で代える |
| 同梱のサンプル (`examples/*`) | 前の形のまま (前の形が読める・直せることの見本と、試験の入力を兼ねる)。新しい形での読み・点検・書き出しは、複製を移して試験で確かめる |

## 6. 決めた理由と、選ばなかった案

- **1 件 1 ファイル**: 別々の遷移の追加・直し・削除と、別々の箱の追加・移動が別々のファイルになり、git の取り込みがぶつからない (終わりの条件 1。試験 `collectionStorage.test.ts` の「2 つの枝で…」が実際の git で確かめる。前の形は、遷移を足す・消すで `harmony.json` が、箱を足すで `screen-flow-positions.json`・`er-layout.json` の末尾がぶつかる)
- **3 つの種類に分けた** (1 つの種類にしない): 画面の遷移は `harmony.json` の中、配置は別のファイルで、前の形のファイルも、読む所も、使う人も違う。別々に移せると、配置だけ先に移す・自作の道具が遷移を直に読むので遷移は後で移す、が選べる
- **中身を `{ $schema, order, value }` の包みにした**: 並びを保つ `order` が要る (戻すと 1 文字も違わない・MCP の返りの並びを変えない)。値の形 (ScreenTransitionEntry・Position など。`additionalProperties: false`) に `order` を足すと、1 つのファイルの形でも意味の無い欄が増える。規約・独自部品の 1 件 1 ファイルと同じ考え
- **遷移・関連の `value` に `id` を残した** (規約はキーをファイル名だけに持つ): 遷移・関連は配列の 1 件で、`id` は値の一部 (前の形の 1 件そのまま)。外すと、戻すときに欄の並びを作り直すことになり、1 文字も違わないを保ちにくい。ファイル名との食い違いは点検が error で知らせる
- **配置の位置にも `order` を持つ**: 位置は id → 値の表で、並びに意味は無いが、持たないと戻したときに `screen-flow-positions.json` の行が並べ替わる (戻すと 1 文字も違わない、を満たさない)。位置を足すときに 1 回振るだけで、箱を動かしても変わらない
- **集まりの欄を中身の無い `{}` / `[]` で残す**: 欄を消すと、欄の場所 (並び) がわからなくなり、決まった並びと違うファイル (同梱のサンプルにもある) を戻すと行が動く。中身が無いので、2 つの枝でぶつからない
- **新しい形では前の形のファイルの `updatedAt` を進めず、無ければ作らない**: 進める・作ると、別々の箱を動かした 2 つの枝が、その 1 行でぶつかる (報告書の「ファイルの更新日時は持たない」)
- **書き込みは「読んだときから変えた所だけ」**: 画面フロー・ER 図は全体を読んで全体を保存する。全体の置き換えでは、読んだあとに AI が足した画面の位置・遷移を、古い全体で消す。設計の一覧・規約と同じ 3 方向の比べにした
- **画面の遷移の id は番号で振らない** (済み。#1827): 遷移元と遷移先から作るので、2 つの枝で足しても同じ id にならない (同じファイル名でぶつからない)
- 選ばなかった案:
  - 遷移を遷移元の画面のファイルに持つ → 画面の編集中 (編集セッションの鍵) は遷移を足せなくなり、画面の設計の差分に遷移が混ざる (報告書 2 章)
  - 遷移元ごとのファイル → 同じ画面から出る遷移を 2 人が足すとぶつかる
  - 画面の設計のファイルに座標を持つ → 箱を動かすだけで設計のファイルと更新日時が変わり、画面の設計の直しとぶつかる
  - 遷移の線の付け所を遷移のファイルに持つ → 遷移 (`screen-transitions`) と配置 (`screen-flow-positions`) を別々に移せなくなる (前の形では別のファイル)
  - 位置のファイル名に並びの番号を付ける → 並べ替えでファイル名が変わり、git では消して作った扱いになる

## 7. 使う側が変える所

1 回目の移しの手順 (予行の読み方・1 つのコミット・開いている枝・戻し方・移したあとの確かめ) は [保存の形を移す手引き](../user-guide/storage-migration.md)。

- **前の版の Harmony は新しい形を開けない** (印で断る。[schema-migration.md](schema-migration.md))。前の版と並べて使う間は、移さないか、`to: "single"` で前の形に戻す
- `harmony.json` の `entities.screenTransitions` を直接読む自作の道具・生成の手順 (画面の移り先を作るアプリなど) は、遷移のファイルも読む (読み方の見本: 手引きの 0 章。`scripts/lib/load-workspace.mjs` の `readHarmonyWithEntityLists`・`readCollectionFromWorkspace`、MCP の `get_flow` を使えば、どちらの形も同じに読める)。新しい形の `harmony.json` の `screenTransitions` は `[]` (空) なので、直さないと「遷移が無い」と読み違える
- `screen-flow-positions.json`・`er-layout.json` を直接読む道具は、1 件ずつのファイルも読む (同じ `readCollectionFromWorkspace`。MCP の `get_er_layout`)
- これらのファイルを直接書く自作の道具は、新しい形では書いた集まりが「両方の形」になり、保存が断られる。MCP の道具 (`add_edge`・`update_edge`・`save_er_layout` など) を使うか、1 件のファイルを直接直す
- 画面の保存 (`saveScreenFlowPositions`・`saveErLayout`・`saveProject`) に読んだときの値 (`base`) を添えない自作のつなぎは、今までどおり全体の置き換えになる
- 移すと、ファイルの数が増える (同梱のサンプル retail で 12 + 24 件。大きなワークスペースでは遷移と画面の数だけ)
- `screen-flow-positions.json`・`er-layout.json` の `updatedAt` は、新しい形では進まない (前の形も、画面フローは #1827 から進めていない)
- 移す道具の返りは、既定でファイルの名前を種類ごとに先頭の 5 件だけにした (全部は `listFiles: true`)。返りの `write` を全部読んでいた自作の道具は `listFiles: true` を付ける

## 8. 速さ (遷移の多いワークスペース)

`scripts/dev/make-large-workspace.mjs` で作った大きなワークスペース (同梱のサンプル retail の 30 倍: 画面 434・テーブル 248) に、画面の遷移を数百本 (640 本)・遷移の線の付け所 214・テーブルの位置 248・関連 60 を足して測った (backend の読み書きの関数を直に呼ぶ。1 回目のほかは 5 回の中央値。ms)。「直す前」は、この変更の前の main のコードで前の形を測ったもの。

| 操作 | 直す前 (前の形) | 前の形 | 新しい形 |
|---|---|---|---|
| 画面フローを開く (harmony.json と配置を読む。起動し直した直後の 1 回目) | 11 | 12 | 226 |
| 画面フローを開く (2 回目から) | 1.9 | 2.4 | 6.1 |
| 箱を 1 つ動かして保存 (画面フローの配置) | 6.4 | 11.3 | 17.1 |
| 遷移を 1 本直して保存 (画面フローの保存。harmony.json) | 36.9 | 40.9 | 24.6 |
| 遷移を 1 本足す (MCP の add_edge) | 22.5 | 23.3 | 22.3 |
| ER 図の箱を 1 つ動かして保存 | 4.5 | 7.2 | 10.0 |

- 遅くなる所は、新しい形で、サーバを起動し直した直後の 1 回目の開く (12 → 226 ms)。1,600 ほどの 1 件ずつのファイルを 1 回ずつ読むため。2 回目からは、フォルダの状態の確かめで済む
- 新しい形の遷移の保存が速い (41 → 25 ms) のは、harmony.json が小さくなり (遷移の分)、変えた遷移のファイル 1 つだけを書くため
- 前の形の配置の保存が直す前より遅い (6 → 11 ms) のは、読んだときの全体と比べる 3 方向の決め (3 章) のため
