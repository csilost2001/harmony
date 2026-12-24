---
description: "プロジェクト独自部品 (登録・差し込み口・展開・管理 UI)"
status: current
category: ui
---

# プロジェクト独自部品 (layout components) — 仕様書

**Status**: 実装中 (2026-10、再設計 段階 1 の続き)
**関連**: [screen-layout.md](screen-layout.md) / [design-document.md](design-document.md) / [docs/plans/redesign-2026-10.md](../plans/redesign-2026-10.md) / [schema-governance.md](schema-governance.md)

## 1. 目的

業務部品 (入力フォーム・一覧表・ボタン群 等) の組み合わせのうち、プロジェクトの中で繰り返し使うもの (例: 「キーワード検索パネル」「注文サマリ」「承認ボタン群」) に名前を付けて登録し、どの画面にも 1 つの部品として置けるようにする。

- JSON を手で書かなくても、**画面デザイナで組んだ部品を選んで登録する**だけで作れる (WYSIWYG)
- 画面ごとに変える箇所 (画面項目・文言・遷移先) は「差し込み口」として決めておく
- 定義を直すと、使っているすべての画面に反映される (コピーが散らばらない)
- 旧エディタ (GrapesJS / Puck) のカスタムブロック・登録コンポーネントに代わる仕組み

外部の React コードで動く部品は対象外 (WYSIWYG では作れない)。設計書では「部品の名前・差し込み口・見た目の仕様」だけを定義し、実装はコード生成の段階で扱う。

## 2. データ形式

### 2.1 定義: `<dataDir>/layout-components/<部品の id>.json` か `<dataDir>/layout-components.json` (プロジェクト共通)

部品の定義の形は schemas/v3/layout-components.v3.schema.json の `LayoutComponent`。保存の形は 2 つあり (1 件 1 ファイル / 1 つのファイル)、どちらでも中身は同じ。保存の形の決まりは [2.3](#23-保存の形-1-件-1-ファイル--1-つのファイル-1801)。下は 1 つのファイルの形の例。

```json
{
  "$schema": "../schemas/v3/layout-components.v3.schema.json",
  "version": 1,
  "components": [
    {
      "id": "keyword-search",
      "label": "キーワード検索",
      "category": "検索",
      "description": "キーワード 1 つで絞り込む検索パネル",
      "params": [
        { "id": "title", "label": "表題", "kind": "text", "default": "検索条件" },
        { "id": "keyword", "label": "キーワード項目", "kind": "item" },
        { "id": "searchButton", "label": "検索ボタン", "kind": "item" }
      ],
      "nodes": [
        { "id": "panel", "type": "search-panel", "props": { "title": "{{title}}" }, "children": [
          { "id": "keywordField", "type": "field", "itemRef": "{{keyword}}" },
          { "id": "bar", "type": "button-bar", "props": { "align": "right" }, "children": [
            { "id": "go", "type": "button", "itemRef": "{{searchButton}}", "props": { "variant": "primary" } }
          ] }
        ] }
      ]
    }
  ]
}
```

- `nodes` は screen.v3 の `LayoutNode` と同じ形の部品の木 (テンプレート)
- 差し込み口 (`params`) の種類:

| kind | 差し込み先 | 画面側 `args` の値 |
|---|---|---|
| `text` | 部品の `props.title / text / label / html / src / alt` (文字列の一部でも可) | 文言 |
| `item` | `itemRef` (値全体が `{{id}}`) | 画面の `items[].id` |
| `screen` | `props.screenRef` | 画面 id |

- テンプレート内の `{{paramId}}` が、画面側の `args[paramId]` (無ければ `default`) で置き換わる。`text` の未指定は空文字、`item` / `screen` で `args` も `default` も無いと警告
- 独自部品の中に別の独自部品 (`type: "component"`) を入れ子にできる。入れ子は 5 段まで、循環は不可

#### 手書きの部品 (`implementation`。#1659、設計者承認 2026-12-10)

生成できない部品 (端末の画面の表示・会話のチャット・版の差分など) を、手で書いた部品として置くための印。

```json
{ "id": "console", "label": "端末の表示", "params": [{ "id": "runId", "label": "実行", "kind": "item" }], "nodes": [],
  "implementation": { "kind": "handwritten", "module": "web/components/Console.tsx", "export": "Console" } }
```

- `kind`: いまは `handwritten` だけ (生成しない)
- `module`: 手書きの部品の置き場所 (生成するアプリの根からの相対の道)。`export`: その中の部品の名前 (省くと default export)
- 生成はこの部品を作らず、`module` の部品を読み込んで置く。差し込み口 (`params`) は部品の引数になる
- `nodes` は画面デザイナ・設計書での仮の見た目 (空でもよい。空なら「ここに手書きの部品が入ります」と出す)
- Thymeleaf の断片にするときは、`module` をテンプレートの根 (`src/main/resources/templates/`) の下に置き、`export` に断片の名前を書く (省くと独自部品の id を使うため、独自部品を改名すると手書きの `th:fragment` と食い違う)
- 点検: 画面に置いた手書きの部品は、部品の木が空でも、差し込み口に渡した値を直接確かめる (`item` は画面項目があるか・あれば「配置済み」に数える、`screen` は遷移先があるか)。定義の `implementation` の形の誤り (`kind` が `handwritten` でない・使えない欄・置き場所が無い / 絶対の道 / URL / `..`・名前の形でない `export`) は `bad-implementation` のエラーで、保存しない
- 手書きの部品は「展開して通常の部品にする」を出さない (仮の見た目が本物の部品として残り、手書きとのつながりが切れるため)
- 画面: 独自部品の編集の「実装」で「手書きの部品 (生成しない)」を切り替え、置き場所と部品の名前を入れる。一覧・パレット・画面に置いた部品の右の欄に「手書き」の印

### 2.3 保存の形 (1 件 1 ファイル / 1 つのファイル。#1801)

枝を分けて並行に設計すると、1 つのファイルに全部の部品があると、別々の部品を直しただけでも git の取り込みのたびにぶつかる。そこで、部品を 1 件 1 ファイルで保存できるようにした。

| 形 | 置き場所 | 中身 | 並び |
|---|---|---|---|
| 新しい形 (1 件 1 ファイル) | `<dataDir>/layout-components/<部品の id>.json` | `{ "$schema", "version": 1, "order": <数>, "component": { 部品の定義 } }` (schemas/v3/layout-component.v3.schema.json) | `order` の小さい順。同じ `order` は id の文字コードの順 (動かす機械の言語に左右されない) |
| 前の形 (1 つのファイル) | `<dataDir>/layout-components.json` | `{ "$schema", "version": 1, "components": [ ... ] }` | 配列の順 |

```json
{
  "$schema": "../../schemas/v3/layout-component.v3.schema.json",
  "version": 1,
  "order": 10,
  "component": { "id": "keyword-search", "label": "キーワード検索", "params": [], "nodes": [] }
}
```

- 新しい形のフォルダには目印 `.gitkeep` を置く (部品が 0 件でもフォルダが git に残り、形が前の形に戻らない。隠しファイルなので部品としては読まない)
- 版 (`designer__list_layout_components` の `versions`)・一部だけ直す道具 (`designer__patch_design`) の道 (`/label` など) は、どちらの形でも部品の定義 (`component`) を指す (包みの `order`・`$schema` は版に入らない)。移すときに書き方 (欄の並び。[design-file-format.md](design-file-format.md)) をそろえると版が変わることがあるので、移したあとは読み直す
- 書き込みは、前の形と同じ共通の関数 (`writeJSON`) を通る。中身が同じなら書かず、欄の並び・書き方をそろえる (#1803)。`$schema` の道も、前の形と同じ決め方 (ワークスペースの書き方に合わせる)

#### どちらで書くか

| ワークスペースにあるもの | 保存・削除で書く先 |
|---|---|
| どちらも無い (新しいワークスペース) | 新しい形 |
| 新しい形のフォルダだけ | 新しい形 |
| 前の形のファイルだけ | 前の形 (移す命令を動かすまで前の形のまま。勝手に移さない) |
| 両方 | 書かない (保存・削除を断る。断りの文に片付け方を書く) |

- 1 件の保存・直しで書くファイルは、その 1 件のファイルだけ。ほかの部品の `order` を振り直さない。新しく足す部品の `order` は、いまの最大の次の 10 の倍数 (0・10・20…)
- id はファイル名になるので、英数字・`-`・`_` の 64 文字までの id だけを保存する。大文字と小文字だけが違う id (Windows・Mac で同じファイルになる) は断る

#### 両方の形があるときに読む決まり (これ 1 つ)

移す途中で止まった・枝の取り込みで両方が入った、のどちらでも、読み手 (画面・MCP・点検・書き出し・改名) は同じ決まりで読む (共通の関数 shared の `mergeLayoutComponentSources`):

1. 部品は両方の形の和。同じ id は**新しい形の中身**を使う
2. 並びは**前の形のファイルの並び**を土台にし、新しい形にだけある部品を、その後ろに `order` の順 (同じ `order` は id の文字コードの順) で並べる
3. 両方あるときは警告「独自部品が … 両方にあります」(区分「独自部品の保存」)。同じ id で中身が違えば、部品ごとの警告も出す
4. 保存・削除は断る。移す命令 (to は残したい形) をもう一度流すと片付く

読み出しの指摘 (点検・`designer__check_design` の区分「独自部品の保存」): 両方の形がある・中身の食い違い (警告) / 読めないファイル・形の違うファイル・新しい形の中の同じ id・大文字と小文字だけ違う id (error) / 中の `component.id` とファイル名の食い違い・`order` の無いファイル (警告。`order` の無い部品は最後に並べる)。

#### 移す命令 (既定は予行)

- MCP: `designer__migrate_storage` の `only: ["layout-components"]` (`to: "split"` = 1 件 1 ファイル / `to: "single"` = 1 つのファイル、`apply: true` で書く)。前からの `designer__migrate_layout_components` も同じ動き (種類をまとめて移す命令に広げた。[entity-lists-from-files.md](entity-lists-from-files.md) 4 章)
- コマンド: `npm run migrate:storage -- <workspace-dir> --only layout-components [--to split|single] [--apply]` (`npm run migrate:layout-components -- <workspace-dir> …` も同じ)

| 向き | 書く順 |
|---|---|
| → 新しい形 | 部品を 1 件ずつ新しい形に書く (並びを保つ `order`。0 から 10 おき)。全部を読み直して中身が同じことを確かめてから、前の形のファイルを消す |
| → 前の形 | まとめた並びで前の形のファイルを書き、読み直して確かめてから、新しい形のファイルとフォルダを消す |

- 先に新しい方を全部書き、最後に古い方を消すので、どこで止まっても「両方ある」状態になるだけで部品を失わない。もう一度流すと片付く
- 消すファイルは、消す直前の内容を保存前の版 (`.harmony-backups/`) に残す
- 両方の形にあって中身が違う部品は、黙って片方を捨てない。予行の返りに、部品の id と違う欄 (`differences`) を出す。実行では、使わない側 (前の形のファイル) の中身を版の控えに残してから片付け、返りの `backups` に控えの場所を書く。中身が同じならそのまま片付ける
- 新しい形にもう部品があるとき (移しかけの続き) は、いまの `order` をできるだけ残し (増える並びの最長の列)、残せない部品だけに前後の間の値を振る。間に空きが無ければ、全部を 0 から 10 おきに振り直す
- 読めないファイル・形の違うファイル・ファイル名にできない id・大文字と小文字だけ違う id・ファイル名と id の食い違い (→ 新しい形のとき) があると、移さない (何も書かない。理由を返す)
- 前の形 → 新しい形 → 前の形 で、Harmony が書いた前の形のファイルは 1 文字も変わらない。新しい形 → 前の形 → 新しい形 では、部品の中身と並びは同じで、`order` は 0 から 10 おきに振り直す

#### ほかの所の扱い

| 所 | 扱い |
|---|---|
| 画面 (業務部品デザイナ・独自部品の管理) | 読み書きは backend の同じ関数を通るので、形を気にしない |
| 点検・書き出し (`npm run check:design` / `export:doc` ほか、`scripts/lib/load-workspace.mjs`) | 両方の形を同じ決まりで読む |
| 保存前の版 (`designer__list_versions` / `restore_version`、`layout-component`) | いまの形の置き場所が主。もう一方の形の版も一覧に出て戻せる (形を移す前の版も戻せる) |
| 外の書き換えの検出 | `layout-components/` のフォルダも見張り、独自部品の変更として知らせる ([external-change-detection.md](external-change-detection.md)) |
| 画面の改名 | 両方の形の、差し込み口 (種類 = 画面) の既定値と定義の中の `args` を書き換える |
| スキーマの版の移行 (`migrate:schema`) | 新しい形のファイルは移行の対象 `layoutComponent` ([schema-migration.md](schema-migration.md)) |
| 同梱のサンプル (`examples/retail`) | 前の形のまま (前の形が読める・直せることの見本と、試験の入力を兼ねる)。新しい形での読み・点検・書き出しは、複製を移して試験で確かめる |

#### 決めた理由と、選ばなかった案

- **1 件 1 ファイル + 各ファイルの `order`**: 別々の部品の追加・直しが別々のファイルになり、git の取り込みがぶつからない (試験 `layoutComponentsStorageForms.test.ts` が実際の git で確かめる)。2 つの枝で同じ `order` になっても、id の順で毎回同じに並ぶ
- 選ばなかった案: 並びを持つ一覧のファイル (`layout-components/index.json`) を別に置く → 2 つの枝で部品を足すと、一覧のファイルの同じ所 (末尾) がぶつかる / ファイル名に番号を付ける (`010-keyword-search.json`) → 並べ替えでファイル名が変わり、git では消して作った扱いになり、履歴と版が切れる / 並びを持たず id の順にする → 前の形の並びを失う (終わりの条件 1 に反する)
- 部品の定義の形 (`LayoutComponent`) は変えず、外側に `order` と `component` の包みを付けた: 定義に並びの欄を足すと、1 つのファイルの形でも意味の無い欄が増える
- 新しいワークスペースは新しい形: 失う物が無く、前の形で始めると、あとで必ず移す手間と、ぶつかる困りごとが残る。前の形のワークスペースは、移す命令を動かすまで前の形のまま (勝手に書き換えない)
- 両方あるときに書かない: どちらに書いても食い違いが増える。読みは止めない (部品が消えて見えると、画面が壊れる)

#### 使う側が変える所 (前の版の Harmony・MCP だけで使うプロジェクト)

- **前の版の Harmony は新しい形を読めない**。同じワークスペースを前の版と新しい版で並べて使うと、前の版では新しい形の部品が見えない (前の版で保存すると、前の形のファイルができて「両方ある」状態になる)。並べて使う間は、新しい版でも `to: "single"` で前の形に戻しておく
- 新しいワークスペースでは、独自部品は `layout-components/<id>.json` にできる。`layout-components.json` を直接読む外の仕組み (自作のスクリプトなど) は、両方の形を読むように変える (読む決まりは上の「両方の形があるときに読む決まり」。中身の形は schemas/v3/layout-component.v3.schema.json)
- 両方の形があるあいだ、`designer__save_layout_component` / `designer__delete_layout_component` (画面の保存・削除も) は断る。断りの文のとおり、`designer__migrate_layout_components` を `apply: true` で流す
- `designer__list_layout_components` の返りに `storage` (`mode`・部品ごとのファイル・保存の形の指摘) が増えた。ほかの欄は変わらない

#### ほかにぶつかりやすいファイル (案だけ。この課題では変えない)

`harmony.json` の `entities.<種類>[]` (設計の一覧) は、枝を分けた並行の設計でぶつかりやすい:

- 2 つの枝で同じ種類の設計を足すと、配列の同じ所 (末尾) に行が増えてぶつかる。番号 (`no`) も両方の枝で同じ次の番号になる
- 一覧の行には、設計を保存するたびに変わる写しの値 (`updatedAt`・`columnCount`・`hasDesign` など) があり、別々の設計を直しても、近い行どうしでぶつかる
- 画面の遷移 (`entities.screenTransitions`) も 1 つの配列

設計の一覧は、#1829 で「一覧を持たない形」(各設計のファイルの `order`。独自部品と同じ決まり) にした ([entity-lists-from-files.md](entity-lists-from-files.md))。画面の遷移は後の課題で分ける。

### 2.2 参照: 画面の `layout` に置く部品 (`type: "component"`)

```json
{ "id": "productSearch", "type": "component", "componentRef": "keyword-search",
  "args": { "title": "商品を探す", "keyword": "productName", "searchButton": "searchButton" } }
```

- `componentRef`: 定義の `id`。`args`: 差し込み口に入れる値
- 画面項目の定義は従来どおり画面の `items[]` に置く。独自部品の中の `field` / `table` / `button` は、`args` で渡された項目 id を介して `items[]` を参照する (項目定義の一元化は変わらない)
- 置ける場所: 画面の最上位、`section` / `form` / `search-panel` / `column` / `tab` の中 (`button-bar` / `columns` / `tabs` の直下は不可)

## 3. 展開

描画・検証・設計書出力のときは、参照部品を定義で展開した通常の部品の木にしてから扱う (`expandLayout` / `expandComponentNode`、shared/src/layoutComponents.ts)。

- 展開後の部品 ID は `<参照部品の ID>__<定義内の部品 ID>`。展開後の部品に起きた問題は、画面上の参照部品の問題として報告する
- 元の木は書き換えない。展開は決定的で、同じ入力から同じ結果になる
- 「展開して通常の部品にする」は、展開結果を画面の部品として直接置き、定義とのつながりを切る (ID は画面内で重ならないよう振り直す)

## 4. UI

### 4.1 画面デザイナ (`/screen/design/:screenId`)

- 左パレット「部品」タブの下に「独自部品」の区画。ドラッグ / クリックで置く。「独自部品の管理…」で管理画面を開く
- キャンバスでは定義を展開して表示する (点線の枠と名前付き)。中の部品は選択・移動できず、参照部品ごと 1 つとして扱う
- 右パネル (参照部品を選択): 差し込み口ごとの入力 (文言 = 入力欄 / 画面項目 = 画面項目の選択 / 遷移先 = 画面の選択)、「定義を編集」、「展開して通常の部品にする」
- 右パネル (通常の部品を選択): 「独自部品として登録…」。名前・ID・分類・説明と、差し込み口にする箇所 (参照している画面項目は既定で選択、文言・遷移先は任意) を選んで登録する。登録すると元の部品は参照部品に置き換わる
- 画面項目の「配置済み」判定には、独自部品の中で `args` 経由で使われている項目も含める

### 4.2 管理・編集 (モーダル)

- 一覧: 名前・ID・差し込み口の数・使用箇所 (画面数 / 部品数)。新規作成 (名前と ID)・編集・削除。使用中の部品は削除前に使用箇所を示して確認する
- 編集: 画面デザイナと同じパレット・キャンバス・詳細パネル。差し込み口 (画面項目) はキャンバス上で仮の項目「{{id}}」として扱い、パレットの「項目」から入力欄・一覧・ボタンにドラッグして割り当てる。文言は部品を選んで「差し込み口を使う」から入れる。未選択時の右パネルで差し込み口 (表示名・ID・種類・既定値) と分類・説明を編集する
- 保存済みの差し込み口の ID と種類は変えられない (使っている画面の `args` が参照するため)。追加は自由
- 取り消し / やり直し、未保存の変更がある状態で閉じるときの確認あり

### 4.3 保存と同時編集

定義は 1 件ずつ保存する (backend が「読む → 差し替える → 書く」を直列に行う)。別の部品の編集を上書きしない。新しい形 (1 件 1 ファイル) では、その部品のファイルだけを書く ([2.3](#23-保存の形-1-件-1-ファイル--1-つのファイル-1801))。同じ部品を複数人が同時に保存した場合は後勝ち。編集セッション (排他ロック) は使わない。

## 5. 検証 (保存は妨げない: draft-state)

| 対象 | コード | 重大度 |
|---|---|---|
| 画面 | `unknown-component` 定義が見つからない / `component-cycle` 循環 / `component-depth` 入れ子が深い | error |
| 画面 | `missing-arg` 差し込み口 (画面項目・遷移先) が未設定 / `missing-screen` 遷移先の画面が存在しない (画面一覧が分かるとき) | warning |
| 画面 | `invalid-child` 参照部品を置けない場所 | error |
| 定義 | `duplicate-component` ID 重複 / `bad-component-id` kebab-case でない / `duplicate-param` 差し込み口の ID が重複・不正 / `undeclared-param` 未定義の差し込み口を使っている / `component-cycle` / `invalid-child` | error |
| 定義 | `unused-param` 使われていない差し込み口 (手書きの部品では出さない。差し込み口は部品の引数) | warning |
| 定義 | `bad-implementation` 手書きの部品の置き場所が無い・絶対の道や URL・アプリの外 (`..`)・部品の名前 (`export`) の形が違う | error |

展開後の部品の木には、通常の `validateLayout` (項目の存在・必須割当・未配置の項目 等) をそのまま適用する。

## 6. 改名との関係

| 改名するもの | 画面の `layout` | 独自部品の `args` |
|---|---|---|
| 画面項目 ID (`designer__rename_screen_item` / UI の ID 変更) | 通常の部品の `itemRef` を更新 | 差し込み口の種類が `item` のものだけ更新 (文言の `args` は触れない) |
| 画面 ID (entity rename) | button / link の `props.screenRef` を更新 | 差し込み口の種類が `screen` のものだけ更新 (種類が `text` / `item` の値は、同じ文字でも触れない)。独自部品の定義 (`layout-components.json` と `layout-components/<id>.json` の両方の形) の、種類 `screen` の既定値と、定義の中で他の独自部品を使う `args` も更新する。種類が分からない (定義が無い) 値は触れず、存在しない遷移先は検証で警告 (`missing-screen`)。元に戻すと定義も戻る |
| 独自部品 ID | 未対応 (登録後は変えられない) | — |

定義の中の項目参照は常に `{{差し込み口}}` なので、画面項目の改名は定義に影響しない。

## 7. AI 向け MCP ツール

| ツール | 内容 |
|---|---|
| `designer__get_screen_layout` | 画面の layout / items / 検証結果 |
| `designer__set_screen_layout` | layout (と任意で items) を保存。検証結果は保存を妨げず返す。`get_screen_layout` の `version` を `baseVersion` に渡す (#1797) |
| `designer__list_layout_components` | 独自部品の定義一覧 (使用箇所・定義の検証結果つき)。`storage.mode` は保存の形 (`single` / `split` / `both` / `none`)、`storage.files` は部品ごとのファイル、`storage.issues` は保存の形の指摘 |
| `designer__save_layout_component` | 1 件追加 / 置換。定義にエラーがあると保存しない。置き換えは `list_layout_components` の `versions[部品の id]` を `baseVersion` に (#1797) |
| `designer__delete_layout_component` | 削除。使用中は `force: true` が必要 |
| `designer__migrate_layout_components` | 保存の形を移す (`to: "split"` / `"single"`。既定は予行、`apply: true` で書く)。両方の形があるときの片付けにも使う ([2.3](#23-保存の形-1-件-1-ファイル--1-つのファイル-1801)) |

## 8. 設計書・コード生成との関係

- 設計書ビュー / HTML 出力は、画面レイアウトを展開して描く。章「独自部品」に定義の一覧・差し込み口・使用箇所を出す (docs/spec/design-document.md)
- `/generate-code` は展開後の部品の木を画面構造の一次情報として読み、独自部品は再利用可能なコンポーネントとして生成する
- 手書きの部品 (`implementation.kind = handwritten`) は生成せず、`module` の部品を読み込んで置く。`module` のファイルは生成でも再生成でも作らない・上書きしない (ai-skills/generate-code/SKILL.md)
- 設計書の「独自部品」の章に、手書きの部品の置き場所を出す
