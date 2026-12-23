---
description: "画面の言葉の対応表 (設計データの英語の名前 → 画面の名前。成熟度・画面の種別・処理フローの種別・契機・ページレイアウト・ビュー定義・汎用定義の種類・ワークスペース)。英語の名前が戻ったら落ちる検査と、まだ直していない編集画面の一覧"
status: current
category: ui
---

# 画面の言葉の対応表

画面の見出し・選択肢・列名・ボタン名に、設計データの英語の名前 (`draft` / `provisional` / `committed`、`region`、`kind` など) を出さず、どの画面でも同じ日本語の名前にそろえるための表 (課題 [#1785](https://github.com/csilost2001/harmony/issues/1785) の条件 3・4。もとの報告は [使いやすさの見直し](../reports/ui-simplification-2026-12.md) の問題 6・案 5)。

- **変えるのは画面に出す名前だけ。** 原本の値 (JSON の `maturity: "draft"` など)・スキーマ・AI (MCP) の tool の名前と説明は、設計データの名前のまま
- 知らない値 (拡張で足した種類など) は、原本の値をそのまま出す (消さず・隠さない)
- 名前の表は 1 か所に置き、画面と設計書 (HTML・Word・Excel) が同じ表を引く。表を写さない

## 1. 対応表

### 1.1 成熟度 (`maturity`)

| 設計データの名前 | 画面の名前 | 表 |
|---|---|---|
| `draft` (未設定も) | 下書き | `MATURITY_LABELS` (`shared/src/analysis/progress.ts`)。名前を引く関数は `maturityLabel` (`shared/src/uiTerms.ts`) |
| `provisional` | 暫定 | 同上 |
| `committed` | 確定 | 同上 |

一覧の成熟度の絞り込み (処理フロー一覧)・グループ表示 (「成熟度でまとめる」)・成熟度バッジの説明・帳票と業務フローの一覧の列・完了の確認・設計書の「成熟度」は、この名前を使う。以前の「作成中 / レビュー中」「確定 (committed)」は使わない。

### 1.2 画面・処理フロー・アクション

| 欄 | 設計データの名前 → 画面の名前 | 表 (`shared/src/uiTerms.ts`) |
|---|---|---|
| 画面の種別 (`Screen.kind`) | `login` ログイン・`dashboard` ダッシュボード・`list` 一覧・`detail` 詳細・`form` 入力フォーム・`search` 検索・`confirm` 確認・`complete` 完了・`error` エラー・`modal` モーダル・`wizard` ウィザード・`other` その他 | `SCREEN_KIND_LABELS` (frontend の `types/flow.ts` は、これを渡すだけ) |
| 画面の認証 (`Screen.auth`) | `required` ログインが要る・`optional` ログインは任意・`none` ログイン不要 | `SCREEN_AUTH_LABELS` |
| 処理フローの種別 (`meta.flowType`) | `screen` 画面・`batch` バッチ・`scheduled` 定期実行・`system` システム・`common` 共通・`other` その他 | `PROCESS_FLOW_TYPE_LABELS` (frontend の `utils/processFlowMetadata.ts` は、これを渡すだけ) |
| アクションの契機 (`Action.trigger`) | `click` クリック・`submit` 送信・`select` 選択・`change` 変更・`load` 読込・`unload` 終了・`timer` タイマー・`manual` 手動・`other` その他 | `ACTION_TRIGGER_LABELS` |

設計書は、画面一覧・画面の詳細・処理一覧・処理の詳細・バッチの一覧で、これらの名前を出す (以前は `form`・`screen` などの原本の値)。

### 1.3 ほかの設計

| 画面 | 設計データの名前 → 画面の名前 | 表 |
|---|---|---|
| ビュー定義の一覧 (追加の窓)・カンバンの点検の指摘 | `viewer` 種別 → 表示の種類。`list` 一覧・`detail` 詳細・`kanban` カンバン・`calendar` カレンダー | `VIEW_DEFINITION_KIND_LABELS` (`shared/src/uiTerms.ts`) |
| ページレイアウトの一覧 | `regions` → 領域 (列「領域の数」)・`assignments` → 割り当て (列「割り当ての数」)・`ProcessFlow あり` → 処理フローあり | 一覧の列の名前 |
| ガジェットの一覧 | 使用先 PL → 使用先 (ページレイアウト) | 一覧の列の名前 |
| 汎用定義の種類 (`kind`) | `component-definition` コンポーネント定義・`exception-type` 例外型・`global` グローバル設定 ほか 22 種 | `GENERIC_DEFINITION_KIND_LABELS` (`frontend/src/types/v3/generic-definition.ts`) |
| 画面の設計の欄・イベント・結びの種類 | `placeholder` 入力例・`helperText` 補足説明・`handlerFlowId` 呼ぶ処理フロー・`routeParam` 画面の経路の値 など | `shared/src/screenEditorTerms.ts`。名前は [screen-unified-editor.md](screen-unified-editor.md) 2.5 |
| 文の中の英語 | `ProcessFlow` → 処理フロー・`Generic Definition Catalog` → 汎用定義カタログ・`kind` → 種類 | — |

### 1.4 ワークスペース

| 今までの言い方 | 画面の名前 | 場所 |
|---|---|---|
| プロジェクト / project (ワークスペースの意味) | ワークスペース | ダッシュボードの副題とはじめかた・設計の分析 (運用・ルール)・設計書の表紙 (Word・Excel) と体裁の設定・ワークスペースの一覧・テーブル一覧の書き出しのファイル名の既定 |
| プロジェクト探索ルート / 探索ルート / workspace root | ワークスペースを探す場所 (ボタンは「場所を追加」) | ワークスペースの一覧 |
| recent | 最近使ったワークスペース | ワークスペースの一覧 |
| 不正な Harmony project | 読めないワークスペース | ワークスペースの一覧の候補 |

**そのままの名前**: メニューで決めた名前 (「プロジェクトの決まり」など。`frontend/src/components/menuItems.ts`) は変えない。設計の中身としての「プロジェクト独自部品」「規約」などの言い方は、編集画面の弾 (下の 3) で決める。

## 2. 検査

`frontend/src/utils/uiTermsAudit.test.ts` (frontend の単体テスト。`npm run check` に入る)。

- 対象の画面 (一覧の画面と一覧の共通の部品・汎用定義の一覧・設定・設計の分析・連携と運用・マーカー・ダッシュボード・設計書・ワークスペース・設計のあゆみ) のソースを構文木で読み、**画面に出る文字** (JSX の文字・`title` / `label` / `placeholder` / `aria-label` などの属性・`header` / `label` / `hint` などの欄・日本語を含む文字列) に、出してはいけない言葉 (上の表の英語の名前と、ワークスペースの意味の「プロジェクト」「探索ルート」) が無いことを見る。原本の値 (`value="draft"`・`m === "draft"`) は見ない
- `PENDING` — 対象の中で、まだ直していない所 (道と理由)。言葉が残っていてよいが、残りが 0 になったら外す (外し忘れも落ちる)
- `ALLOWED` — 原本の値をそのまま打つ欄の入力例 (設計の分析の「独自の検査ルール」の候補・等しい値)。ここに足すのは、原本の値を打たせる欄だけ
- 新しい言葉をそろえたら、表 (1) と検査の言葉の一覧の両方に足す

## 3. まだ直していない所 (編集画面)

編集画面の見出しと欄の名前は、あとの弾 ([#1766](https://github.com/csilost2001/harmony/issues/1766)・[#1768](https://github.com/csilost2001/harmony/issues/1768)) で直す。検査の `EDITORS_NOT_YET` に、道と理由 (残っている言葉の例) を書いてある。直したら、そのファイルを検査の対象 (`SCOPE`) へ移し、`EDITORS_NOT_YET` から消す。

主なもの: 項目定義 (結びの種類 Form / DTO / Route Param / Session・`readonly` などの見出し)・画面デザイナ・処理フローの編集 (BLOCKS / FLOW / INSPECTOR・Ambient 変数 `ambientVariables`・Secrets・エラーカタログ `errors`・draft / provisional の数)・テーブル / ビュー / ビュー定義 / シーケンス / ページレイアウト / 帳票 / 業務フローの編集 (成熟度の選択肢が「作成中 / レビュー中」や `provisional — 仮確定` のもの)・規約カタログ・拡張の管理・汎用定義の編集・画面フローの編集 (プロジェクト名)。
