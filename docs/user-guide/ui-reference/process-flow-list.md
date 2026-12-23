# 処理フロー一覧

> **対象画面**: `ProcessFlowListView` (`frontend/src/components/process-flow/ProcessFlowListView.tsx`)
> **ルート**: `/w/:wsId/process-flow/list`
> **種別**: シングルトンタブ

> **実画面で確認した日**: 2026-12-23 — 「処理フローを追加」の窓 (「新しい処理フロー」)・仮の ID (#1763)

## 概要

プロジェクトの全処理フロー (ProcessFlow リソース) を一覧する。本プロジェクトの **一次成果物 (JSON Schema)** にあたる処理フローを俯瞰でき、各フローの成熟度 / Step 数 / 検証警告件数 などをカード or 表で確認。`/create-flow` / `/review-flow` / `/generate-code` / `/generate-tests` スキルへの起点となる中央 hub 的画面。

## 到達経路

- ヘッダー左の ☰ メニュー → 「処理」 → 「処理フロー一覧」
- Ctrl+K で、この画面の名前を入れて開く (到達経路は 2026-12-23 に画面で確かめた)
- ダッシュボード「処理フロー成熟度」パネル → 「一覧へ」
- 直接 URL: `/w/<wsId>/process-flow/list`

## 画面構成

![処理フロー一覧](../../ui-screenshots/ui-reference/process-flow-list/01-default.png)

### 主要エリア

1. **ヘッダー** — タイトル「処理フロー一覧」 + 件数 + 「**処理フローを追加**」ボタン (0 件のときの中央の案内にも同じ名前のボタン)
2. **フィルタ** — 名前 / namespace / kind (entrypoint / sub / handler) で絞込み
3. **ソート** — 名前 / 成熟度 / Step 数 / 更新日時
4. **一覧** — 各カード/行に成熟度バッジ + 警告件数バッジ + draft マーク (●)

## 主要操作

| 操作 | 手段 | 結果 |
|---|---|---|
| 新規作成 | 右上「処理フローを追加」 (右クリックのメニューは「新規作成」) | 「**新しい処理フロー**」の窓。**名前** (必須)・**種別** (画面 / バッチ / 定期実行 / システム / 共通 / その他)・**紐付け画面** (種別が「画面」のときだけ出る)・説明・**ID** (kebab-case。辞書にある言葉だけの名前ならその ID、英語にできない名前なら仮の ID `flow-001` などが自動で入り、仮の印と直し方が出る)。「**作成して開く**」で、編集中の状態 (深さは「詳細」=テーブル・操作・遷移先を選べる (「ラフ」だと、これらの欄まで隠れる。「実装」との差は、「詳細メタ情報」の欄だけ)。編集画面の切り替えで変えられる) の `ProcessFlowEditor` (`/process-flow/edit/<id>`) が新タブで開く。紐付け画面を選ばないと、「画面に紐付いていない」要確認が出る (あとから基本情報で選べる) |
| AI 作成 | (上記後) `/create-flow <flowId> <業務概要>` skill を呼ぶ | AI が品質ガード付きで初期 JSON を生成 |
| フロー編集 | カード / 行を**ダブルクリック** (または選んで `Enter`) | `/process-flow/edit/:id` 新タブ |
| AI レビュー | 右クリック → 「レビュー…」 | `/review-flow <flowId>` skill のヒント表示 |
| 削除 | 右クリック → 「削除」 / `Delete` | 参照ありの場合は警告 |
| rename | 右クリック → 「ID 変更…」 / `F2` | RenameEntityDialog |
| 並び替え | カード / 行ドラッグ | renumber 後保存 |

## データ前提

- **空状態**: 「処理フローが未登録です」+ `/create-flow` skill 案内
- **意味のある状態**: retail で `cart-add` / `order-confirm` / `shipment-dispatch` 等 7 フロー
- draft 中マーク (●) : `data/.drafts/<wsId>/process-flow/<id>.json` 検知時

## 関連仕様書

- [`docs/spec/list-common.md`](../../spec/list-common.md)
- [`docs/spec/process-flow-workflow.md`](../../spec/process-flow-workflow.md) — フロー設計の業務手順
- [`docs/spec/process-flow-maturity.md`](../../spec/process-flow-maturity.md) — 成熟度バッジ判定

## 関連 skill

- `/create-flow <flowId> <業務概要> [namespace]` — 新規作成
- `/review-flow <flowId>` — 10 観点専門レビュー
- `/generate-code <flowId>` / `/generate-tests <flowId>` — code / test 生成

## 既知の制約・注意

- フロー一覧から **直接 trigger 構造を可視化はしない** (Step 詳細は Editor で確認)
- 成熟度の絞り込み (すべて / 下書き / 暫定 / 確定) で、下書きのフローと確定したフローを切り分けると、レビューしやすい
