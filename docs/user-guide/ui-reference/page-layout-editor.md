# ページレイアウト編集

> **対象画面**: `PageLayoutEditor` (`frontend/src/components/page-layout/PageLayoutEditor.tsx`)
> **ルート**: `/w/:wsId/page-layout/edit/:pageLayoutId`
> **種別**: マルチインスタンスタブ

> **実画面で確認した日**: 2026-12-24 (頁の見出し・「… その他」だけ。1366×768 ダークで目と E2E で確かめた)

## 概要

PageLayout をレイアウトマネージャとして編集する画面。共通ヘッダー、サイドバー、フッターなどの固定 region に Gadget を割り当て、`main` content slot に page Screen 本文が動的に入る構造を定義する。

PageLayout 画面では Gadget や page Screen 本体を編集しない。中身の編集は各 Screen Designer で行い、本画面では read-only 合成プレビューで配置結果を確認する。

## 到達経路

- ページレイアウト一覧 (`/page-layout/list`) → 行を開く
- 直接 URL: `/w/<wsId>/page-layout/edit/<pageLayoutId>`
- 旧 URL `/page-layout/design/:id` からの互換 redirect

## 画面構成

![ページレイアウト編集](../../ui-screenshots/ui-reference/page-layout-editor/01-default.png)

### 主要エリア

1. **頁の見出し** (タブのすぐ下の 1 行。#1765) — 左にパンくず「画面の部品 › ページレイアウト一覧 › レイアウトマネージャ: 名前」(一覧の名前を押すと一覧へ 1 回で戻る。整理前の「← 一覧」はやめた)。右に参照元・**… その他** (ID を変更)。右の端に編集の切り替え (正規版。ほかの人が編集中なら印) と **閲覧中 / 編集開始**・保存・破棄 (編集を終える)・保存の状態 (どの編集画面でも同じ所)
2. **基本情報** — 名前、説明、成熟度、editorKind / cssFramework の参照表示
3. **レイアウトパターン** — `header-main-footer` / `header-sidebar-main-footer` などの定型分割を選択
4. **合成プレビュー** — region に割り当てた Gadget と sample page を read-only で合成表示
5. **領域 (Regions)** — 領域の名前、説明、並び順の詳細調整
6. **割り当て (Assignments)** — 本文の領域 (content slot) 以外の領域に、ガジェットを置く
7. **ProcessFlow 連携** — ガジェット間連携 orchestrator の任意指定

## 主要操作

| 操作 | 手段 | 結果 |
|---|---|---|
| レイアウト分割を選ぶ | レイアウトパターン selector | `regions[]` を定型構成に更新 |
| Gadget を配置 | 「割り当て」の selector | `assignments[region]` に gadget Screen ID を保存 |
| content slot を確認 | 合成プレビューの `main` 領域 | page Screen 本文の差し込み位置を確認 |
| sample page 表示 | サンプル表示画面 selector | preview 専用に page Screen 本文を read-only 表示 |
| region 詳細調整 | 「領域」の表 | region 説明、順序、追加 region を編集 |
| 保存 / 破棄 | `Ctrl+S` / 「破棄」 | edit-session 経由で保存・破棄 |
| rename | 見出しの「… その他」→「ID を変更」 | RenameEntityDialog |

## データ前提

- 固定 region に配置できるのは `Screen{purpose:"gadget"}` のみ
- `main` は content slot の canonical 予約名で、PageLayout 側に具体 page Screen ID は保存しない
- `content` は既存データ互換 alias として UI 上 content slot 扱いにする
- sample page selector は preview 専用で、PageLayout entity には保存しない

## 関連仕様書

- [`docs/spec/page-layout.md`](../../spec/page-layout.md) — PageLayout / gadget / content slot 仕様
- [`docs/spec/list-common.md`](../../spec/list-common.md)

## 既知の制約・注意

- Gadget / page Screen 本体の編集は Screen Designer で行う
- preview は read-only 合成表示であり、Gadget 内のボタンや入力操作は編集対象外
- design HTML を取得できない Screen は名前 / ID の fallback 表示になる
