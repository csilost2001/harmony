---
description: "画面レイアウト (業務部品の木)・業務部品デザイナ・旧デザインからの自動変換"
status: current
category: ui
---

# 画面レイアウト (業務部品の木) — 仕様書

**Status**: 実装済 (2026-10、再設計 段階 1)
**関連**: [docs/plans/redesign-2026-10.md](../plans/redesign-2026-10.md) / [screen-items.md](screen-items.md) / [schema-governance.md](schema-governance.md)

## 1. 目的

画面の設計を「業務部品の入れ子」として JSON で持つ。旧形式 (GrapesJS の HTML 文字列 / Puck Data) では、

- 画面の見た目 (HTML) と画面項目 (items) が二重管理になり、同期処理が原本を汚していた
- HTML 文字列は AI にも人にも意味が読み取りにくく、差分レビューができなかった
- 描画方式 (GrapesJS / Puck × Bootstrap / Tailwind) ごとに保存形式が分かれていた

業務部品の木は、**配置 (layout) と項目定義 (items) を分け、配置は項目を ID で参照するだけ**にする。描画方式は持たない (どう描くかはプレビューと、コード生成時の AI の責務)。

## 2. データ形式

`screens/<id>.json` の `layout` に置く (schemas/v3/screen.v3.schema.json `ScreenLayout`)。

```json
{
  "id": "product-search",
  "items": [
    { "id": "productCode", "label": "商品コード", "type": "string", "direction": "in", "maxLength": 20 },
    { "id": "inventoryRows", "label": "在庫一覧", "type": { "kind": "array", "itemType": "json" },
      "direction": "out", "presentation": { "kind": "table", "viewDefinitionId": "inventory-list" } }
  ],
  "layout": {
    "version": 1,
    "nodes": [
      { "id": "heading", "type": "heading", "props": { "text": "商品検索", "level": 1 } },
      { "id": "searchPanel", "type": "search-panel", "props": { "columns": 2 }, "children": [
        { "id": "productCode", "type": "field", "itemRef": "productCode" },
        { "id": "buttons", "type": "button-bar", "props": { "align": "right" }, "children": [
          { "id": "searchButton", "type": "button", "itemRef": "searchButton", "props": { "label": "検索", "variant": "primary" } }
        ] }
      ] },
      { "id": "inventoryRows", "type": "table", "itemRef": "inventoryRows" }
    ]
  }
}
```

### 2.1 部品の種別

| 種別 | 名前 | 子 | 主な props |
|---|---|---|---|
| `section` | 区画 | 任意 | `title`, `variant` (card / panel / plain), `collapsible` |
| `form` | 入力フォーム | field / button / text / columns / button-bar / section 等 | `title`, `columns` (1–4) |
| `search-panel` | 検索条件 | form と同じ | `title`, `columns` |
| `columns` / `column` | 段組 / 段 | columns の子は column のみ | column: `span` (12 分割) |
| `tabs` / `tab` | タブ群 / タブ | tabs の子は tab のみ | tab: `title` |
| `button-bar` | ボタン群 | button / link のみ | `align` |
| `heading` | 見出し | — | `text`, `level` (1–3) |
| `text` | 文章 | — | `text`, `tone` (normal / muted / note / warning) |
| `field` | 項目 | — | `itemRef` 必須 |
| `table` | 一覧表 | — | `itemRef` 必須 (presentation.kind=table/list の項目) |
| `button` | ボタン | — | `itemRef` (click イベントを持つ項目) または `label`, `variant`, `screenRef` |
| `link` | リンク | — | `label`, `screenRef` |
| `message-area` | メッセージ領域 | — | — |
| `image` | 画像 | — | `src`, `alt` |
| `divider` | 区切り線 | — | — |
| `html` | 自由 HTML | — | `html` (旧形式から変換できなかった部分。置き換え候補) |
| `component` | プロジェクト独自部品の参照 | — | `componentRef`, `args` ([layout-components.md](layout-components.md)) |

配置可否は `canContain()` (shared/src/screenLayout.ts) が唯一の定義。

部品の意味の欄 (§6.5。すべて省ける): `emptyText` / `emptyAction` (table・field・component)、`loading` / `loadingText` (table・field・section・form・component)、`longText` / `maxLines` (field・text・table・heading)、`importance` (field・table・section・text・heading・component)。使える種類は `SEMANTIC_PROP_TYPES` (shared/src/screenLayout.ts) が唯一の定義。

一覧表の見本 (列の名前と見本の行) は、列を次の順に探して描く (#1854): 画面項目の `presentation.columns` → `presentation.viewDefinitionId` が指すビュー定義の `columns` (見出しは `displayName`) → 項目の型が object の配列なら、その欄。どれも無い・ビュー定義が見つからないときだけ、理由の文つきの枠になる。設計の画面の紙面と設計書は、同じ関数 (`shared/src/listPreview.ts` の `resolveListColumns` / `listPreviewBody`) で作るので、サンプル値 (長い値など) と画面の状態 (データなしなど) の切り替えも同じ表に効く。横にはみ出す列は、表の枠の中で横にスクロールする。

### 2.2 原則

1. **項目の定義は items[] にだけ書く**。部品は `itemRef` で参照する。同じ項目を複数の部品から参照してよい
2. **部品 ID は画面内で一意な lowerCamelCase**。項目を参照する部品は、項目 ID と同じ ID を基本にする
3. **props は意味だけを持つ**。色・CSS クラス・ピクセル値は持たない。見た目の値はプロジェクトの見た目の決めごと (汎用定義 `design-tokens`。[generic-definition-layer.md §4.2.3](generic-definition-layer.md)) に置き、部品には空のとき・読み込み中・長い文・大事さの意味だけを書く (§6.5)
4. 検証 (`validateLayout`) は保存を妨げない (draft-state)。重複 ID / 存在しない項目 / 置けない位置は error、項目未割当は warning、未配置の項目・空の容器・自由 HTML は info

## 3. 業務部品デザイナ (UI)

`/screen/design/:screenId`。layout を持つ画面で開く。

> **これから変わる所**: 画面デザイナと項目定義 (`/screen/items/:screenId`) を 1 つの画面 (「デザイン | 表で見る」) にまとめ、右の詳細を「見た目 / データ / 動き / チェック」のタブにする。形・操作の対応の表・編集セッション・入力の項目の結びの意味は [screen-unified-editor.md](screen-unified-editor.md) (ISSUE #1768。実装の前)。この章は、実装が終わるまで今の画面の説明のまま

- 左: 部品パレット / 画面項目 (未配置の項目) / テーブル (列から項目を作成) / 構成ツリー
- 中央: 紙面プレビュー (設計対象アプリの見本。アプリのテーマに関係なく明色)。表示幅 (PC / タブレット / スマホ)・密度・設計情報 (項目 ID・型・桁) を切替
- 右: 選択した部品の属性と、参照する画面項目の定義 (型・桁・必須・書式・選択肢・一覧の列)。未選択時は画面全体の検証結果と「画面の設定」(読み直しの間隔)
- 操作: ドラッグ & ドロップ / クリックで追加 (ドラッグ & ドロップと同じ「入れてよい場所」の規則。選択中が入れられる容器なら末尾、入れられなければ直後、そこにも置けなければ置ける祖先の直後) / Alt+↑↓ 移動 / Ctrl+D 複製 / Delete 削除 / Ctrl+Z・Y 取り消し / Ctrl+S 保存
- テーブル列をドラッグすると、型・桁数・必須 (NOT NULL かつ自動採番・既定値なし)・表示名・DB 列参照 (`binding.kind=tableColumn`) を引き継いだ入力項目を作る
- 保存は画面項目と同じ編集セッション (`screen-item`) で items と layout を同時に確定する。画面を開いただけでは原本を書き換えない

### 3.1 未配置の項目の自動配置

画面項目 (items) はあるのに画面のどこにも置かれていない項目は、左パネル「項目」タブの「未配置の項目を自動で配置」で、種類に応じた容器へまとめて置ける (`autoPlaceItems`、shared/src/layoutAutoPlace.ts)。置いたあとで動かせる。

| 項目の種類 | 置き場所 |
|---|---|
| 一覧 (presentation が table / list 等、配列型) | 最上位の末尾に一覧表 |
| ボタン (型 / ID が `…Button` / 表示名が `…ボタン` / click イベント) | 入力フォーム (または検索条件) の中のボタン群。無ければ作る。強調は保存・検索等=主、削除=危険、他=通常 |
| 表示専用 (`direction: out`) | 項目を持つ区画 → 入力フォームを含まない区画 (注文サマリ等) → 入力フォーム → 無ければ「表示項目」の区画を作る |
| 入力 (`in` / `both`) | `…Filter` / 「絞り込み」は検索条件、それ以外は入力フォーム。無ければ「入力」フォームを作る |

- 項目は、容器の中のボタン / ボタン群より前に置く
- 独自部品の中 (差し込み値) で使われている項目は配置済みとみなす
- 画面項目の「画面に表示しない」(`nonVisual: true`。画面の内部状態・隠し値) は自動配置せず、未配置の警告にも数えない。文言 (説明) による判定はしない
- コマンドで一括適用する場合: `node scripts/dev/auto-place-items.mjs <workspace> [--apply]` (既定は確認のみ)

## 4. 旧形式との関係

- layout を持たず旧デザイン (`design.designFileRef` / `puckDataRef`) だけを持つ画面は、旧デザイナで開き、上部に移行の案内を出す
- 移行は案内から業務部品デザイナの開始画面に切り替え、「旧デザインから自動変換」または「空の画面から作る」を選ぶ。保存するまで原本は変わらない
- 旧デザインファイルは移行後も削除しない (旧デザイナの廃止時にまとめて整理する)

## 5. 旧デザイン HTML からの自動変換

`designToLayout()` (shared/src/designToLayout.ts) が決定的に変換する。一括変換は `node scripts/dev/convert-screens-to-layout.mjs <workspace> [--apply]`。

| HTML | 部品 |
|---|---|
| `<main>` の外 (ヘッダ / サイドバー / フッタ) | 除外 (ページレイアウトの責務)。ガジェット画面では除外しない |
| `h1`〜`h6`, `.page-title` | heading (level は 3 まで) |
| `form`, `.search-area` | form / search-panel (検索ボタンや class 名で判定)。`.row > .col-*` の列数を columns に |
| ラベル + 入力欄 1 つのまとまり | field。`data-item-id` → `name` → 表示名一致の順で既存項目に結び付け、無ければ項目を作る (型・必須・桁・選択肢を引き継ぐ) |
| `<table>` (見出し行あり) | table。結び付く項目が無ければ列見出しから一覧項目を作る。名前は直前の見出しから |
| `data-item-id` を持つ空要素 (viewer 差し込み位置) | 項目の presentation に応じて table / field。直後の見本表は重複させない |
| `button`, `a.btn` | button。連続するものは button-bar にまとめる。`href` が画面 path なら `screenRef` |
| `.card`, `section`, `fieldset` | section (見出しを title に) |
| `.alert`, `[role=alert]` | message-area |
| `p`, 文字だけの `div` | text (`text-muted` / `small` は tone=muted) |
| `ul` / `ol` / `dl` / `svg` 等 | html (原文を保持) |

## 6. コード生成との関係

`/generate-code` は layout を画面構造の一次情報として読む (ai-skills/generate-code/SKILL.md Step 3-B)。layout が無い画面は従来どおり items と旧デザインから生成する。

### 6.1 読み直しの間隔 (`refreshIntervalSeconds`。#1635、設計者承認 2026-12-10)

画面の最上位の任意の欄。1 以上の整数 (秒)。画面を開いている間、開いたときに読む値 (表示用のデータ) を、この間隔でもう一度読む。書かなければ読み直さない。

- 利用者が入力している値は消さない (読み直すのは表示用の値だけ)
- 画面が見えていない間 (別のタブ・最小化) は止め、見えたら 1 回読んで再開する
- 画面: 画面デザイナで何も選んでいないときの右の欄「画面の設定」の「読み直しの間隔 (秒)」。空欄は読み直さない。1 未満・整数でない値は、入力中に知らせ、欄を離れると反映せず元の値に戻す。保存は画面項目と同じ編集セッション (保存の payload に欄があれば反映、`null` は取り除く、欄が無ければ原本の値を残す)
- AI (MCP): `designer__set_screen_layout` の `refreshIntervalSeconds` (省略は保持・`null` で取り除く)。`designer__get_screen_layout` と生成の指示書 (`designer__get_generation_brief`) に出る。画面の複製で引き継ぐ
- 設計書: 画面の章の項目に「読み直し: N 秒ごと (画面が見えている間)」(書いたときだけ)
- 生成: ai-skills/generate-code/SKILL.md Step 3-B の「読み直しの間隔」
- 2 段目 (流しにつなぎ、出来事の名前ごとに部品を描き直す) は §6.2

### 6.2 流し (SSE) で描き直す (`stream`。#1635 の 2 段目、設計者承認 2026-12-10)

サーバの出来事で、画面をその場で新しくする。4 つを 1 つの形にまとめた (議題 `stream-1635` v1: 4 つを 1 つの形に・中継はアクションの応答に・行ごとの関数は手書きの `{ module, export }`・画面の最上位に `stream` を 1 つ)。

**(a) サーバ: アクションの応答の `stream`** (`process-flow.v3.schema.json` の `ResponseStream`)

```json
{ "id": "200-stream", "status": 200, "contentType": "text/event-stream",
  "stream": { "relay": { "systemRef": "runner", "path": "/rpc/sessions.read" },
              "lineFilter": { "module": "server/src/stream/redact.ts", "export": "redactSecrets" },
              "events": ["screen", "run", "bye"], "heartbeatSeconds": 15, "maxDurationSeconds": 600 } }
```

- `relay`: 中継する上流 (外部システムの目録のキーと、上流の流しの道)。経路・役の確かめはアクションの工程のまま
- `lineFilter`: 行ごとに当てる手書きの関数 (#1659 の手書きの部品と同じ書き方。生成は作らずに読み込む)。省くとそのまま流す。秘密らしい行を伏せるだけなら、宣言の `relay.redaction` (#1653) に書く (`lineFilter` より先に当てる。外部システムの工程の `responseRedaction` と同じ形。`lineFilter` と分けた理由: [process-flow-external-system.md](process-flow-external-system.md)「応答の伏せ字」)
- `events`: 流す出来事の名前。`heartbeatSeconds`: ping の間隔。`maxDurationSeconds`: 1 回のつながりを閉じるまでの時間

**(b) 出来事の中身の型**: 処理フローの `context.catalogs.events` (名前 → `payload` の JSON Schema) に書く (新しい形は足さない)

**(c)(d) 画面: 最上位の `stream`** (`screen.v3.schema.json` の `ScreenStream`)

```json
"stream": { "processFlowId": "session-screen-stream", "actionId": "stream",
  "on": [ { "event": "screen", "set": [{ "target": "console.text", "from": "$.text" }] },
          { "event": "run", "set": [{ "target": "runStatus", "from": "$.status" }] },
          { "event": "bye", "reload": true } ],
  "fallback": { "useRefreshInterval": true, "retryAfterSeconds": 60 } }
```

- `processFlowId` / `actionId`: 流しを返すアクション (応答に `stream` を持つもの)。道の `:名前` は画面の経路の同じ名前の値
- `on[]`: 出来事ごとに、`set[]` (中身の `from` を `target` の値に置き換える)、`reload` (開いたときに読む値を読み直す)
  - 出来事の中身 = SSE の `data` を JSON として読んだもの。`from` の `$` はこの中身そのもの (中継は包み直さない)。中身の型は (b) の `payload`
  - `target`: 画面項目の ID (表示の値) / 「部品の ID.差し込み口の ID」(独自部品・手書きの部品のその差し込み口。手書きの部品ならその名前の prop) / 部品の ID だけ (その部品の `value`)
  - 画面項目・部品の ID を改名すると (画面デザイナ・`designer__rename_screen_item`)、`target` も付け替わる
- 上流の行の伏せ字 (`relay.redaction`。#1653): 行ごとの関数より先に、`data:` の行 1 本ずつに当てる (行が JSON なら読んだ値に当てて JSON に戻す)
- 行ごとの関数 (`lineFilter`): SSE の出来事の `data:` の行 1 本ずつに `(line, { event }) => string | null` で当てる。`null` の行は流さない
- 相手が時間 (`maxDurationSeconds`) で閉じるときは、閉じる前に `bye` (`reason: "timeout"`) を送る。画面はそれを受けたらすぐつなぎ直し、`bye` 無しで切れたら `retryAfterSeconds` 待つ
- `fallback`: つながっていない間は間隔の読み直し (`refreshIntervalSeconds`) を使い (`useRefreshInterval` 省略時 true)、`retryAfterSeconds` (省略時 60 秒) 後につなぎ直す

**画面**

- 処理フロー: アクションの「HTTP 契約」の応答ごとに「流し (SSE) を中継する」。入れると、上流 (外部システムの目録から選べる。目録に無ければ知らせる)・行ごとの関数・出来事・ping・閉じるまでを書ける。入れると `contentType` は `text/event-stream` になり、外すと取り除く
- 画面デザイナ: 何も選んでいないときの右の欄「画面の設定」の「サーバの流し (SSE) で描き直す」。つなぐ処理フロー (流しの応答を持つものだけ)・アクション・出来事ごとの置き換え (先は画面項目と部品から選ぶ)・読み直す・つながらないとき。保存は画面項目と同じ編集セッション (payload に欄があれば反映、`null` は取り除く、欄が無ければ原本の値を残す)
- 点検 (`designer__check_design` と画面の要確認): 応答の流しは、上流・道が無い / 上流の道の `:名前` がアクションの経路に無い / 関数の置き場所の誤り / 1 以上の整数でない時間 / `text/event-stream` でない contentType / 出来事の型がカタログに無い (info)。画面の流しは、処理フロー・アクションが無い / 流しの応答が無い / アクションの経路が無い / 経路の `:名前` が画面の経路に無い / 流さない出来事 / 重なる出来事 / 置き換える先が無い / `$` で始まらない元 / 読み直しの間隔が無い (info)。`designer__set_screen_layout` も、保存したあとの流しの点検を issues に返す
- AI (MCP): `designer__set_screen_layout` の `stream` (省略は保持・`null` で取り除く)、`designer__get_screen_layout` と生成の指示書に出る。処理フローの応答はふだんの処理フローの保存で書く
- 設計書: 画面の章に「流し (SSE)」、処理フローのアクションに「流しの応答 (SSE)」
- 生成: ai-skills/generate-code/SKILL.md の Step 3-A「流しの応答」と Step 3-B「画面の流し」

### 6.3 流しの形の足し (#1673、2026-12-10)

harbor がコンソールの画面の流しを設計データに移したときに、手書きで補った 4 つを形にした (方針・形とも AI の判断。AGENTS.md の 1)。

| | 欄 | 中身 |
|---|---|---|
| (a) | 応答の `stream.relay.query` | 上流につなぐときの問い合わせ (名前 → 式)。式はアクションの工程のあとの値 (工程の結果の変数・`@inputs`。経路の `:名前` も `@inputs.<名前>`) で評価する。文字の定数は `'tail'` のように引用符で囲む (数はそのまま)。例: `{ "id": "@session.id", "lines": "300", "mode": "'tail'" }` |
| (b) | 応答の `stream.sources[]` | 上流に無い出来事を、表を定期的に読んで作る源。`event`・`tableId`・`where` (値に工程のあとの式)・`watchColumns` (この組が変わったら出す。最初の 1 回も出す)・`intervalSeconds`・`payload` (名前 → 列。日時は ISO の文字列。省くと見る列)・`closeOnChange` (`column`・`reason`。最初に読んだ値を基準にし、変わるか行が無くなったら `bye {reason}` で閉じる) |
| (c) | 画面の `stream.liveTarget` | つながっているか (真偽) を渡す先 (画面項目・「部品の ID.差し込み口の ID」・部品の ID)。切れたら false で、部品は古い値で止まらず読み直しに戻れる |
| (d) | 画面の `stream.query` | つなぐ道の問い合わせ (名前 → 値)。値は定数 (引用符は要らない)・`@route.<経路の名前>`・`@item.<画面項目>`。つなぐアクションは、同じ名前の入力 (`inputs`) で受け取る |

- 問い合わせの値の渡し方 ((a) の式の値・(d) の `@item` の値。#1673 の続き): 文字はそのまま、数は 10 進、真偽は文字の `true` / `false`、日時は ISO 8601 の文字列。`null` と値の無いもの (undefined) は、その問い合わせを付けない。物・配列は渡せない (生成を止めて知らせる)。相手が `1` / `0` を求めるときは、式で書く (例: `@x ? 1 : 0`)。false を「付けない」にしないのは、相手の既定が真のとき false を渡せなくなるため
- 生成の守り: `where` の式の値は必ずバインド変数にし、列は表の定義から物理名に直したものだけを使う (SQL の差し込みを防ぐ)。列は id を先に探し、無ければ物理名。`payload` を省いたときの名前は物理名。`where` を省くと表全体を見る (行が 1 つの表だけに使う)。複数行なら最初の 1 行。`closeOnChange` の基準は、つないで最初に読んだ値 (工程で読んだ値と、最初の読みの間に替わった場合は、上流の流しが閉じることで閉じる)。`closeOnChange` が無い源で行が無くなっても何も出さない。源の `bye` は `events` の絞り込みの外
- 選ばなかった案: (b) を処理フローの別アクション (定期的に呼ぶ) で書く案は、流しのつながりと寿命をそろえられず (つながっている間だけ読む・閉じたら止める)、表の変化を見る決まりも書けないので採らなかった
- 点検: (a)(d) の名前の形と空の値・(a) と (b) の `where` の式の変数 (アクションの入力・工程の結果の変数にあるか。処理フローの画面の検証)・(a) の値が引用符の無い文字 (式ではない) か・(d) の `@route` が画面の経路にあるか・`@item` の画面項目があるか・(d) の名前がつなぐアクションの入力にあるか・(b) の出来事・表・列 (見る列・中身・閉じる列) があるか・間隔・`events` に源の出来事があるか・源の出来事が出来事のカタログにあるか (info)・(c) の渡す先があるか。式の変数の点検は、ほかの工程の式と同じく処理フローの画面の検証 (`validate:samples` を含む) に出る (`designer__check_design` には出ない)
- 画面: 処理フローの応答の流しに「上流の問い合わせ」「定期的に読む出来事の源」、画面デザイナの「画面の設定」の流しに「つなぐ道の問い合わせ」「つながっているかを渡す先」
- 改名: 画面項目・部品の改名で `liveTarget` と `@item.<旧>` も付け替える
- AI (MCP): 画面の `stream` は `designer__set_screen_layout` の `stream` (query・liveTarget を含む)。応答の stream はふだんの処理フローの保存


### 6.4 一覧とリンク: 絞り込みの入力・行の選択・行のリンク・リンクの引数・幅ごとの出し分け (#1650、2026-12-11)

harbor が画面を生成したとき、手で書くしかなかった 4 つ (一覧の絞り込みの欄・一覧の行から詳細へのリンク・行き先の引数を元の画面が持たないリンク・スマホでは出さない部品) を形にした。方針・形とも AI の判断 (AGENTS.md の 1)。

| | 欄 | 中身 |
|---|---|---|
| (a) 一覧の絞り込みの入力 | 画面項目の `binding: { kind: "queryParam", path }` (**既存の欄。スキーマは変えない**) | 入力欄の値を画面の URL の問い合わせ `?<path>=値` に持ち、画面を開いたときに読むアクションの、同じ名前の入力に渡す。`path` を省くと項目の ID |
| (b) 行の選択 | 一覧の画面項目の `presentation.selection` (`none` / `single`) | `single` で 1 行を選べる。同じ画面のボタンのイベントの `argumentMapping` では、`@screen.<画面>.item.<この一覧>.selectedRow.<道>` (`@this.item.<この一覧>.selectedRow.<道>`) で選んだ行の値を渡す |
| (c) 行のリンク | 一覧の画面項目の `presentation.rowLink` (`screenRef`・`params`・`column`) | 行 (`column` があればその列のセル) を、行き先の画面へのリンクにする |
| (d) リンクの引数 | `link` / `button` の部品の `props.params` | 行き先の道の `:名前` (Next.js の書き方 `[名前]` も) に入れる値。道に無い名前は問い合わせの文字列 |
| (e) 幅ごとの出し分け | 部品の `props.hideOn` (`narrow` / `medium` / `wide` の配列) | その幅では部品を出さない。narrow = 768px 未満 (スマホ)・medium = 768〜1023px (タブレット)・wide = 1024px 以上 |

```json
{ "id": "sessions", "presentation": { "kind": "list", "viewDefinitionId": "session-list", "selection": "single",
  "rowLink": { "screenRef": "session-detail", "params": { "id": "@row.id" }, "column": "title" } } }
{ "id": "toBoard", "type": "link", "props": { "label": "ボード", "screenRef": "board", "params": { "projectId": "@item.cards.0.projectId" } } }
{ "id": "usage", "type": "section", "props": { "title": "使用量", "hideOn": ["narrow"] } }
```

- **値の書き方** (`params`): 定数 (引用符は要らない)・`@route.<この画面の経路の名前>`・`@item.<画面項目の ID>[.<道>]` (いまの値)・行のリンクだけ `@row.<行の中の道>`。画面の流しの問い合わせ (§6.3 (d)) と同じ。処理フローの式の `@inputs` は画面では使わない (書くと点検が `@route.<名前>` を勧める)。値の渡し方も §6.3 と同じ (真偽は `true` / `false`・`null` は付けない・物 (オブジェクト) は渡せない (href の関数は例外にする)。配列は下の「配列の値」のとおり)
- **一覧で選んだ行の参照** (ボタンのイベントの `argumentMapping`): 既存の階層参照 (process-flow-prefix-system.md §3) に、一覧の項目の `selectedRow.<行の中の道>` を足した形 `@screen.<画面>.item.<一覧>.selectedRow.<道>`。画面の編集中は `@this.item.<一覧>.selectedRow.<道>` と書け、既存の designer-time alias の展開 (`@this.item.<id>.<道>` → `@screen.<画面>.item.<id>.<道>`) でそのまま解ける。一覧を名指すので、行を選べる一覧が 1 つの画面に複数あっても決まる。`@self` はその項目自身 (同 §11.2) なので、行には使わない (`@self.row` と書くと点検が書き方を示す)。リンクの引数 (`params`) では `@item.<一覧>.selectedRow.<道>` と書き、同じ点検をかける。自分の画面は id でも uuid でも書ける。補完は、画面項目のイベントの式の欄で、行を選べる一覧の後ろ (`@this.item.<一覧>.` / `@screen.<この画面>.item.<一覧>.`) に `selectedRow` を出す。画面デザイナのリンクの引数の欄でも、`@item.<画面項目>` と、行を選べる一覧の後ろの `selectedRow` を補完する
- **画面を開いたときに読むアクション**: 画面項目が結びつく処理フロー (`binding.kind = "flowVariable"` の `processFlowId`。省いた結びつきは、`meta.screenId` がこの画面の処理フロー) の、`trigger = "load"` のアクション。load のアクションが無い処理フロー (送信の結果を出す項目など) は、開いたときには呼ばない (絞り込みの点検もしない)
- **行き先の道の引数**: `params` に無い名前は、この画面の経路の同じ名前の値を使う (この画面の経路の省ける引数 `:名前?` は数えない。値が無いことがあるため)。どちらにも無ければ点検が警告し、生成は仮の値を入れずに最終レポートに挙げる
- **配列の値**: Next.js の残りの道 `[...名前]` / `[[...名前]]` に配列を渡すと、1 つずつ道の区切りにする (`["a","b"]` → `/a/b`)。ほかの道の引数に配列は渡せない (生成した href の関数は例外にする)。問い合わせの配列は名前を繰り返す (`?tag=a&tag=b`)
- **省ける引数**: `:名前?` と Next.js の `[[...名前]]` は省ける。渡さなくても警告しない。href では、値が無ければ前の `/` ごと消す (`/post/edit/:postId?` → `/post/edit`)
- **行き先を替えたとき** (画面デザイナ): 前の行き先の道の引数で、新しい行き先の道に無い名前は落とす (残すと、新しい行き先では黙って問い合わせになるため)。問い合わせとして足した名前は残す。行き先を外したら引数も消す
- **読むアクションの入力に渡せるもの**: 画面の経路の `:名前`・絞り込みの入力・経路かセッションに結んだ画面項目 (`binding.kind = "routeParam"` / `"session"` で、ID が入力の名前と同じもの)。そのアクションを呼ぶイベント (`handlerFlowId` が同じで、`handlerActionId` が同じか省いたもの) の `argumentMapping` のキー (変更で読み直す月の欄など)。既定値 (`defaultValue`) のある入力は、渡さなくてよい
- **点検** (`designer__check_design`・画面デザイナの要確認・`designer__get/set_screen_layout` の issues。`shared/src/screenNav.ts`):
  - 行き先の道の引数を渡せない (`link-param-missing`)・値の誤り (経路に無い `@route`・無い画面項目・部品のリンクの `@row`・読めない値・`@inputs`)・行き先の無い引数 / 無い画面
  - どの幅でも隠れる部品 (`hidden-everywhere`。親の `hideOn` は子にも効くので、親子を合わせて全部の幅になるものも)・必須の入力 (`required`) を含む部品を、ある幅で隠す (`hidden-required-input`。その幅では入力も送信もできない。祖先が既に隠している幅は祖先で知らせ、子では新しく隠す幅だけを知らせる)
  - 一覧でない項目の選択・行のリンク (`row-not-list`)・一覧の列に無い `column` (`row-link-bad-column`)
  - 選んだ行の参照 (`selectedRow`) の一覧が無い・行を選べない・ほかの画面の一覧 (`selected-row-not-selectable`)・`@self.row` の書き方 (`self-row`)
  - 読むアクションの入力に無い絞り込みの名前 (`filter-unknown-input`)・読むアクションの必須の入力を、経路の `:名前`・絞り込みの入力・経路に結んだ画面項目 (`binding.kind = "routeParam"` で ID が入力の名前と同じもの) のどれでも渡せない (`load-input-missing`。サンプルの diary は経路を `:id` → `:postId` に直した)。処理フローを読むので `designer__check_design` と生成の指示書だけ
- **画面**: 画面デザイナの右の欄。リンク / ボタンで行き先の画面を選ぶと「引数」(行き先の道の `:名前` ごとの欄と、問い合わせの名前を足す欄。渡せない引数はその場で知らせる)。一覧の部品は「行を選べる」「行のリンク」(行き先・リンクにする列・引数)。入力の項目は「一覧の絞り込み (問い合わせの名前)」(Binding 設定が別の種類 (form など) の項目には、検索条件 (`search-panel`) の中にあるか、同じ画面に絞り込みの入力が既にあるときだけ、案内と「一覧の絞り込みにする」ボタンを出す。経路・セッション (`routeParam` / `session`) は、読むアクションの入力を渡す役なので出さない。押すと Binding 設定を `{ kind: "queryParam", path: 項目の ID }` に付け替える (いまの `path`・`formatHint` などは消える。元に戻すで戻せる)。入力の項目には Binding 設定の欄が出ないため、ここで付け替えられるようにした)。どの部品にも「この幅では出さない」。紙面の部品の右上に、隠れる幅 (狭・中・広)・リンクの引数・行を選べる・行のリンクの印を出す
- **改名**: 画面項目の改名 (`designer__rename_screen_item`) で、`params` の `@item.<旧>` も付け替える
- **AI (MCP)**: 部品の `props` と画面項目の `presentation` として `designer__set_screen_layout` で書く。生成の指示書 (`designer__get_generation_brief`) に「一覧とリンク」の節 (引数を書いたリンクと、この画面の経路から同じ名前を暗に渡すリンクも出す)。`designer__get/set_screen_layout` の issues は `code: "screen-nav"` で、元の印 (`link-param-missing` など) を `detail` に持つ
- **生成**: ai-skills/generate-code/SKILL.md Step 3-B「一覧とリンク」
- **選ばなかった案**:
  - (a) 一覧の項目に `filters: [{ input, item }]` を足す案: 既存の `queryParam` の結びつき (画面項目 ↔ URL の問い合わせ) と、読むアクションの入力の名前で一意に決まるので、新しい欄は要らない (AGENTS.md の 1「既存の欄で表せるならまず既存で」)。名前の食い違いは点検で見つける
  - (b) 選んだ行を `@self.row.<道>` と書く案 (PR #1682 の最初の形): `@self` は designer-time alias で「その項目自身」(process-flow-prefix-system.md §11.2) と決まっており、`@self.row` を足すと、生成前の展開 (SKILL Step 3-B §0) が解けずに止まる。選べる一覧が複数あると、どれの行かも決まらない。正式に `@self` の欄に足す案も、「ボタン自身の欄」ではない実行時の値を `@self` に混ぜることになるので採らなかった
  - (b) 新しい接頭辞 (`@selectedRow.<道>` など) を足す案: 式の名前空間が増え、補完・点検・生成の各所に足す必要がある。既存の階層参照 `@screen.<画面>.item.<id>.<道>` の道として書けば、展開はそのまま使え、補完は `selectedRow` の候補を 1 つ足すだけで済む
  - (c)(d) 行き先の道を文字で書く (`href: "/sessions/{id}"`) 案: 画面の経路を変えたときに追従できず、行き先の必須の引数の点検もできない
  - (d) 値を処理フローと同じ `@inputs.<名前>` にする案: 画面の式は §6.3 (d) で `@route` / `@item` に決めてあり、画面の中で 2 つの書き方が混ざる
  - (e) 部品に `showOn` (出す幅) を持つ案: 要望は「スマホでは出さない」の形で、省いたら全部の幅で出す既定と、隠す幅だけ書く方が短い。CSS のクラスを直接持つ案は、描画方式を原本に持たない原則 (§2.2) に反する

### 6.5 部品の意味の欄: 空のとき・読み込み中・長い文・大事さ (#1859、2027-01-02)

スマホの業務画面で崩れやすい所 (0 件・読み込み中・長い値) と、何を目立たせるかを、部品に**意味だけ**書く。色・px は書かない (見た目はプロジェクトの見た目の決めごとが決める。[generic-definition-layer.md §4.2.3](generic-definition-layer.md))。**足す欄はすべて省ける**。書かない部品は、今までどおりの見本・指示書・設計書。

| 欄 | 形 | 意味 |
|---|---|---|
| `emptyText` | 文字 | 値が無いとき (一覧が 0 件・表示の項目が空) に出す文 |
| `emptyAction` | `{ label (必須), screenRef? }` | 空のときの次の操作 (主のボタン)。`screenRef` はその画面へ移る |
| `loading` | `skeleton` / `spinner` | 読み込み中の出し方。省くと骨組み (skeleton) |
| `loadingText` | 文字 | 読み込み中に添える文 |
| `longText` | `wrap` / `clamp` | 長い文を、折り返して全部出す / 行数で切る (続きは …) |
| `maxLines` | 1〜20 | 切る行数。`clamp` で省くと 2。`maxLines` だけ書くと `clamp` とみなす |
| `importance` | `high` / `normal` / `low` | 目立たせる / ふつう / 控えめ |

- **画面デザイナ**: 右の詳細の「見た目」の「状態と大事さ」で書く (その部品の種類で使える欄だけ出る)。紙面の「表示」の「状態」(データなし・読み込み中) と「サンプル」(長い値) で、書いた結果を見本で確かめる。「配色」で暗い配色の見本も見る
- **設計書**: 部品の下に「※ 空のとき「…」 / 読み込み中: … / 長い文: 2 行で切る / 大事さ: 目立たせる」と書き添える
- **生成の指示書**: 部品の並びの行に書き添える。生成の手順は ai-skills/generate-code/SKILL.md Step 3-B「部品の意味の欄」
- **点検** (`screen-semantics`。warning): その種類で使わない欄 (例: 見出しの `emptyText`)・`wrap` と `maxLines` の同時指定・`emptyAction` の文言なし。`emptyAction.screenRef` の画面が無いときは `missing-screen`
- **前の版で開いたとき** (欄を知らない版): 点検に `schema-unknown-field` の warning が欄ごとに出るだけで、開く・保存は止まらない。画面デザイナは欄を無視して今までの見本を描き、ほかの欄を直して保存しても、足した欄は消えない。試した結果は課題 #1859 に書いた
- **選ばなかった案**:
  - (a) 画面の状態ごとの部品の木 (空のときの木・読み込み中の木) を持つ案: 木が 2〜3 倍になり、同じ部品を何度も直すことになる。要るのは「その部品が空のとき何を出すか」で、部品の欄で足りる
  - (b) 空のときの文を画面項目 (`items[]`) に持つ案: 同じ項目を複数の部品から参照でき (§2.2 の 1)、部品ごとに出し方が違ってよい。見本の出し方の決めごとは部品の `props` にそろえる
  - (c) `importance` の代わりに `emphasis: "bold"` や字の大きさを持つ案: 見た目の値を部品に持つことになる (§2.2 の 3)。意味 (目立たせる / 控えめ) だけを持ち、色・大きさは決めごとが決める
  - (d) `longText` を持たず `maxLines` だけにする案: 「折り返して全部出す」(入力の控え・住所など) を、書いていない (= 作る AI の判断) と区別できない
  - (e) 読み込み中の出し方を画面に 1 つだけ持つ案: 一覧は骨組み、選択肢の読み込みは回る印のように、部品ごとに違う

## キーボード操作 (第 4 弾)

画面デザイナは「部品の入れ子」で、座標を持たない (整列ガイド・スナップは対象外)。キーボードだけで、部品の選択と入れ子の組み替えができる:

| キー | 動き |
|---|---|
| `↑` `↓` | 見た目の順 (木を上から下へ辿った順) の前後の部品を選ぶ |
| `←` / `→` | 親の部品 / 最初の子の部品を選ぶ |
| `Alt+↑` `Alt+↓` | 同じ入れ物の中で、前後へ動かす |
| `Alt+←` | 入れ物の外へ出す (親の直後へ)。出た先に置けない部品 (column・tab など) は出せない |
| `Alt+→` | 直前の兄弟の中へ入れる (最後の子として)。入れられない組み合わせは、動かさずに理由を通知 |
| `Ctrl+D` / `Delete` / `Esc` | 複製 / 削除 / 選択を外す |

移動先の可否は `canContain` (shared) が決める。右の欄の「外へ出す / 中へ入れる」ボタンも同じ動き。詳細は [ux-operations.md](ux-operations.md) §8。
