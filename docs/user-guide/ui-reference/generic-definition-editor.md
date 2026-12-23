# 汎用定義編集

> **対象画面**: `GenericDefinitionEditor` (`frontend/src/components/generic-definition/GenericDefinitionEditor.tsx`)
> **ルート**: `/w/:wsId/generic-definition/:kind/:name`
> **種別**: マルチインスタンスタブ

> **実画面で確認した日**: 2026-12-24 (頁の見出し・「… その他」だけ。1366×768 ダークで目と E2E で確かめた)

## 概要

汎用定義 (Generic Definition) 1 件を編集する画面。kind に応じた form を出し分け、`component-definition` ならコンポーネント仕様 / `constants` なら定数集合 / `data-contract` ならフィールド契約 / `glossary-term` なら用語集エントリ などを編集する。

## 到達経路

- 汎用定義一覧 (kind 別) (`/generic-definition/:kind`) → 行クリック
- 汎用定義カタログ (`/generic-definition`) のエントリプレビューリンク
- 直接 URL: `/w/<wsId>/generic-definition/<kind>/<name>` (例: `/generic-definition/component-definition/OrderValidator`)

## 画面構成

![汎用定義編集](../../ui-screenshots/ui-reference/generic-definition-editor/01-default.png)

### 主要エリア

1. **頁の見出し** (タブのすぐ下の 1 行。#1765) — 左にパンくず「プロジェクトの決まり › <種類>一覧 › <種類>編集 <名前>」(一覧の名前を押すと一覧へ 1 回で戻る。整理前の「← 一覧」はやめた)。右に取り消し・やり直し・履歴 (編集中)・検証の件数・「削除」(編集中だけ押せる)。整理前の「一覧に戻る」は、パンくずの「<種類>一覧」にした。右の端に編集の切り替え (正規版。ほかの人が編集中なら印) と **閲覧中 / 編集開始**・保存・破棄 (編集を終える)・保存の状態 (どの編集画面でも同じ所)
2. **メタ情報** — 名前 / 論理名 / 説明 / source / 成熟度
3. **kind 固有 form** — kind ごとに動的に出し分け
   - `component-definition`: props / lifecycle / responsibilities / examples
   - `constants`: key-value 表
   - `data-contract`: fields (name / type / required / description) 表
   - `domain-event`: payload / triggers / consumers
   - `application-rule`: condition / action
   - `policy`: scope / criteria / consequence
   - `glossary-term`: term / definition / aliases / examples
   - `rfc`: status / authors / decision / rationale
4. **JSON プレビュー** (折りたたみ) — schema 準拠の生 JSON

## 主要操作

| 操作 | 手段 | 結果 |
|---|---|---|
| 編集を始める | 上部の帯の「編集開始」 | 開いただけでは入力欄は触れない (他の画面と同じ「閲覧中 → 編集中」)。ほかの人も同時に編集を始められ、保存のときに衝突を検出する (あとから保存する人が、上書きするかを選ぶ)。「削除」も、編集中だけ押せる |
| フィールド編集 | 各 form 要素 (編集中のみ) | inline 編集 |
| 表型フィールド (data-contract / constants) | 「行追加」 / 行ドラッグ / 「削除」 | 表編集 (`DataList` 共通 UI) |
| 保存 / 変更点 / 破棄 | `Ctrl+S` (変更がないあいだは押せない) / 「変更点」(保存前に差を確かめる) / 「破棄」(最後に保存した内容へ戻って閲覧に戻る) | edit-session 経由。未保存の変更はタブの ● に出る |
| rename | (この画面には ID を変えるボタンは無い。名前は作るときに決める。参照の書き換えは MCP の `designer__rename_entity`) | 汎用定義の名前は kind 内で unique |

## データ前提

- **新規**: 空フォーム、kind の必須フィールドを入れた時点で意味
- **意味のある状態**: retail の `OrderValidator` (component-definition) は注文確定時のバリデーション仕様

## 関連仕様書

- [`docs/spec/generic-definition-layer.md`](../../spec/generic-definition-layer.md) — kind 毎の必須スキーマ
- [`docs/spec/draft-state-policy.md`](../../spec/draft-state-policy.md) — schema 違反保存可 + warning 可視化

## 関連 skill

- `/import-md` — 既存 markdown を data-contract / glossary-term に変換

## 既知の制約・注意

- kind 変更は **想定外** (kind は新規作成時に固定、変更したい場合は別 kind で新規作成 + 旧を delete)
- 表型フィールドは `DataList` 共通 UI なので、画面項目編集等と同様の操作 (rename / コピペ / 並び替え)
- source `framework` / `extension` の定義は read-only
