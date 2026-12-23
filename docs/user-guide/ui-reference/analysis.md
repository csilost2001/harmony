# 設計の分析

> **対象画面**: `DesignAnalysisView` (`frontend/src/components/analysis/DesignAnalysisView.tsx`)
> **ルート**: `/w/:wsId/analysis`
> **仕様**: [design-analysis.md](../../spec/design-analysis.md) / [design-check.md](../../spec/design-check.md)

## 概要

設計の抜け・矛盾・影響・進み具合を、機械が調べる画面。設計は書き換えない (点検の設定 `design-check.json` だけ書く)。

## 画面構成

![設計の分析](../../ui-screenshots/ui-reference/analysis/01-default.png)

| タブ | 用途 |
|---|---|
| 要確認 | 設計の要確認事項の一覧 (要確認の一覧は、ここの 1 か所)。指摘の文は列・項目・工程の表示名で書く (内部の ID・欄の道は AI (MCP) と `npm run check:design` の 2 行目に出る)。絞り込みは すべて / エラーと警告 / エラー / 警告 / 情報。`?tab=issues&sev=problems` の URL (ダッシュボード・設計書の「見る」) で開ける。読めなかったファイルもエラーの行に出る (抑制はできない)。理由つきで抑制できる (期限つき)。行の「直す」で、対象の画面を開き、直す項目・列・工程を選び、欄に印を付ける (開くだけで、編集は始まらない。欄まで届かない種類は、ボタンの説明に理由。種類ごとの表は [design-check.md](../../spec/design-check.md)「要確認の飛び先」。2026-12-24 に実画面で確かめた) |
| 影響分析 | 改名・削除・型変更の影響を、画面→処理→テーブルへ推移的にたどる |
| 対応表 | 画面・処理・テーブルの対応 (トレーサビリティ・CRUD ほか) |
| 整理 | 未使用の定義・用語の揺れ・メッセージ |
| 運用 | SLA・ジョブ・外部システムの契約 |
| 進捗 | 成熟度 (下書き / 暫定 / 確定) の集計と推移 |
| ルール | 命名規約・独自の検査ルール |
| 書き出し | テスト雛形・テストデータ・OpenAPI・**図 (Mermaid / PlantUML / SVG)** |

## 書き出し → 図

ER 図・画面遷移図・処理フロー図・業務フロー図を、Mermaid / PlantUML で書き出す (処理フロー・業務フローは SVG も)。コピーするか、ファイルに保存する。他のドキュメント (Markdown・Wiki) にそのまま貼れる。

## 関連仕様書

- [design-analysis.md](../../spec/design-analysis.md)
- [integration-ops.md](../../spec/integration-ops.md) (図の書き出し)
