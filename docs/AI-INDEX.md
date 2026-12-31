---
description: "AI 向けの入口。やりたいこと → 読む資料・使う MCP tool・使う手順 (スキル) の対応"
---

# AI 向けの入口

Harmony の設計 (画面・処理フロー・テーブル・規約) を、AI が読み書きするときの最初の 1 枚。全部を読む必要はない。**やりたいことの行だけ**を読む。

MCP につながっていれば、この文書は Resource `harmony://docs/ai-index` で読める。仕様書の索引は `harmony://spec/index`、JSON Schema は `harmony://schema/<種類>`。

## 最初にやること

1. ワークスペースが開かれているか確かめる (`designer__workspace_status`)。開かれていなければ `designer__workspace_list` → `designer__workspace_open`
2. `designer__get_project_context` を 1 回呼ぶ。設計の件数・名前・規約・**未解決のマーカー (人から AI への指示・質問)**・設計の点検の件数 (`check`)・直近 24 時間に変わった設計 (`recentChanges`) が分かる。`harmony` に、この Harmony の版・commit・ブランチ (ブランチ名が main でない、`dirty: true` の image は古い・未コミットの可能性がある)。最新の main との差は `designer__check_harmony_update` (呼んだときだけ GitHub に問い合わせる)
3. 設計を作る・直したら、完了を報告する前に `designer__check_design` を呼び、error / warning を 0 件にする。要確認を黙らせるのは人 (画面か `design-check.json`)。AI は黙らせない。直す手順は Prompt `fix-check-issues`。失敗の文の末尾の `[code: …]` (安定した code) の意味・時間切れ・応答の大きさの上限は [mcp-design-access.md](spec/mcp-design-access.md) の「呼び出しの共通の決まり」

## 守ること

- **業務の設計 (MCP) では、JSON Schema (`schemas/v3/*.json`) を変えない**。表せないときは、拡張 (`extensions/`) → 既存の項目での代替 → 利用者に相談、の順。スキーマを変えるのは Harmony を作る側の作業で、[schema-governance.md](spec/schema-governance.md) の手順による ([0011](decisions/0011-schema-decisions-by-ai.md))
- 画面やデータを開いただけで原本を書き換えない。保存は利用者の操作か、AI の明示的な変更だけ
- 処理フローの分岐は**上から順に調べ、最初に成り立った道だけを実行する** ([process-flow-runtime-conventions.md](spec/process-flow-runtime-conventions.md) §11.5)

## やりたいこと → 読む資料・使うもの

| やりたいこと | 読む資料 | 使う tool / 手順 |
|---|---|---|
| 設計の全体をつかむ | — | `get_project_context`、設計書の章ごと: `get_design_document`、探す: `search_design` |
| 人が直した分を知る | — | `get_changes_since` |
| 保存する前に確かめる | [mcp-design-access.md](spec/mcp-design-access.md) | `validate_design` (保存しない) |
| 既にある設計を丸ごと置き換える (ほかの人・AI の変更を消さない) | [mcp-design-access.md](spec/mcp-design-access.md)「丸ごと置き換える道具の版の確かめ」 | 1 件ずつ読む道具 (`get_table` など) の返りの `_version` / `version` を、置き換える道具 (`update_table`・`save_design`・`set_screen_layout` など 11 個) の `baseVersion` に渡す。無い・違うと書かずに「ほかの変更があります。読み直してください」と、いまの版と読み直す道具を返す (中身を読み直してから呼び直す)。作るだけなら `create: true`、消してよいと決めたときだけ `overwrite: true`。返りの `addedSchemaErrors`・`addedDuplicateIds`・`editing` を見る |
| 設計の一部だけを読む・直す (列 1 つ・画面項目 1 つ・部品 1 つ) | [mcp-design-access.md](spec/mcp-design-access.md)「設計の一部だけを読む・直す」 | `get_design_part` (種類・ID・場所。`outline: true` で形だけ) で読み、返りの `version` を `patch_design` の `baseVersion` に。`ops` は insert / replace / remove / move の並び (全部か何もしないか)。場所は `/columns/[id=col-price]`・`/layout/nodes/**[id=btn-save]` のように ID で指す。既定は予行、`apply: true` で保存。返りは変わった所と増えたスキーマ違反だけ。直す場所に触らないほかの変更とは両方が残る。ID を変える操作は断る (`rename_entity`・`rename_screen_item`) |
| 設計を写す・作るときの ID・業務フロー / 帳票 / 汎用定義の ID の変更 | [mcp-design-access.md](spec/mcp-design-access.md)「作る・写す・ID の変更・細かい直し・書き出し」 | 作る道具 (`add_table`・`add_process_flow`・`add_page_layout`・`add_screen`) は `id` を渡すとその ID で作る (省くと仮の ID と変え方の案内)。写すのは `copy_design` (既定は予行。uuid はふり直し、ほかの設計への参照は元のまま、自己参照は `selfReferences`)。ID の変更は `rename_entity` (`businessFlow`・`report`・`genericDefinition` も。汎用定義は `@const.<名前>` などの式の参照も付け替わる) |
| 細かい直し・設計書の書き出し | 同上 | レビューの指摘の解決 `resolve_review_comments`・遷移の直し `update_edge`・アクションの並べ替え `move_action`・ER 図の配置 `get_er_layout` / `save_er_layout` (1 か所なら `patch_design` の `kind: "erLayout"`)・Word / Excel / HTML の書き出し `export_design_document` (書き先は作業先の `.harmony-exports/` だけ)。編集セッションの書く道具は MCP では使えないので外した (`patch_design` を使う) |
| シーケンス・ビュー・汎用定義・規約・技術スタックを読み書きする | [mcp-design-access.md](spec/mcp-design-access.md) / [generic-definition-layer.md](spec/generic-definition-layer.md) | `list_designs` / `get_design` / `save_design` / `delete_design`、`get_conventions` (絞り込み・検索) / `update_convention_entries` (1 件ずつ) / `save_conventions`、`get_tech_stack` / `save_tech_stack` |
| DDL・OpenAPI から取り込む | [mcp-design-access.md](spec/mcp-design-access.md) | `import_ddl` / `import_openapi` (既定は予行、`apply: true` で保存) |
| 処理フローを新しく作る | [process-flow-variables.md](spec/process-flow-variables.md) / [process-flow-expression-language.md](spec/process-flow-expression-language.md) / [process-flow-runtime-conventions.md](spec/process-flow-runtime-conventions.md) / [conversion-guideline-for-ai.md](spec/conversion-guideline-for-ai.md) | 手順 `create-flow` → `add_process_flow` / `add_action` / `add_step` |
| 工程をまとめて直す (全部成功か何も保存しない) | [mcp-design-access.md](spec/mcp-design-access.md) | `edit_steps` (既定は予行、`apply: true` で保存) |
| アクション・処理フロー本体を直す (全体を送り直さない) | [mcp-design-access.md](spec/mcp-design-access.md) | `update_action` / `remove_action` / `update_flow_meta` (既定は予行)。工程の id が重複していたら `renumber_step_ids` |
| 処理フローを直す | [process-flow-story-view.md](spec/process-flow-story-view.md) (人が見る「流れ」の言葉) | まず `get_flow_story` (全体を文章で) → `list_steps` → `get_step` (1 工程) → `update_step` / `move_step` / `nest_step` / `remove_step` / `add_step_note`。分岐の抜けは `analyze_branches` |
| 処理フローをレビューする | [process-flow-runtime-conventions.md](spec/process-flow-runtime-conventions.md) | 手順 `review-flow`、`add_review_findings` |
| 画面を作る・直す | [screen-layout.md](spec/screen-layout.md) / [layout-components.md](spec/layout-components.md) / [screen-items.md](spec/screen-items.md) / 画面の設計の画面 (デザインと表で見るの 1 つの編集) は [screen-unified-editor.md](spec/screen-unified-editor.md) | `list_screens` / `get_screen_layout` / `set_screen_layout` (`get_screen_layout` の `version` を `baseVersion` に) / `add_screen` / `update_screen`。項目・部品 1 つだけなら `get_design_part` / `patch_design`。処理を呼ぶボタンは、型を足さずに画面項目の `type: "string"` と `events` で書く ([ai-recipes.md](spec/ai-recipes.md) の 4.1)。画面フロー全体 (画面と遷移) は `get_flow` |
| 独自部品・ページレイアウト | [layout-components.md](spec/layout-components.md) / [page-layout.md](spec/page-layout.md) | `list_layout_components` / `save_layout_component` / `delete_layout_component`、保存の形 (1 ファイルか 1 件 1 ファイル) を移すのは `migrate_storage` の `only: ["layout-components"]` (`migrate_layout_components` も同じ。既定は予行)。ページレイアウトは `list_page_layouts` / `add_page_layout` / `get_page_layout` / `save_page_layout` |
| 画面項目の名前を整える | [screen-items.md](spec/screen-items.md) | 手順 `rename-screen-ids` (`get_rename_context` で未命名の項目と手がかり → `apply_rename_mapping` でまとめて変える)、1 つだけなら `rename_screen_item`、先に `check_screen_item_refs` |
| ブラウザの画面を動かす (人に見せる) | — | `list_tabs` / `open_tab` / `switch_tab` / `close_tab`、`navigate_screen` (画面の設計を開く)。ブラウザの未保存の画面項目の編集を保存するのは `save_screen` / `save_all`。設計を直すのにブラウザは要らない (書く道具はファイルに直接書く) |
| テーブルを作る・直す | `schemas/v3/table.v3.schema.json` | `list_tables` / `get_table` / `add_table` / `update_table` (`get_table` の `_version` を `baseVersion` に)、列・制約・インデックス 1 つだけなら `get_design_part` / `patch_design`、`generate_ddl` / `generate_er_mermaid`。試しのデータは `generate_test_data` (書き込まない) |
| 帳票・業務フロー・ページレイアウト | [report.md](spec/report.md) / [business-flow.md](spec/business-flow.md) / [page-layout.md](spec/page-layout.md) | `get_report` / `save_report`、`get_business_flow` / `save_business_flow`、`get_page_layout` / `save_page_layout` (置き換えは読んだ版を `baseVersion` に。新しく作るときは `create: true`) |
| 名前を変える・参照を付け替える | [references.md](spec/references.md) | `find_references` → `rename_entity` (既定は予行、`apply: true` で実行) / `replace_references`、取り消しは `undo_rename` / `undo_replace_references` |
| 作った処理が意図どおりに進むか確かめる | [mcp-design-access.md](spec/mcp-design-access.md) | `walk_flow` (MCP の外・CI からは `npm run walk:flow -- <ワークスペース> <処理フローの id> --choose 1,else`。選ぶ道を `choices` に並べる。通る工程と変数が返る)、`get_flow_story` (文章で読む) |
| 詰まった・分かりにくかった | — | `report_confusion` (作業を止めずに短く。次の改善に使われる) |
| 設計を点検する | [design-document.md](spec/design-document.md) / [design-check.md](spec/design-check.md) | `check_design`。返りは合計・種類ごとのまとめ (`kinds`: 件数・入った版・代表・直し方。多い順) で、1 件ずつは `kind` か `designId` で絞って呼ぶ (`howToOpen`。版を上げて増えた警告を分けるなら `since: "<版を上げる前の日>"`)。コマンドは `npm run check:design -- <ワークスペース> [--kind <種類>] [--since <日>]`。指摘の 1 件は `message` (人向けの文)・`detail` (機械向けの文。ID と欄の道を含む)・`location` (`field` 直す欄・`path` 設計の中の位置・`ids`) と、あれば直し方 `hint`。影響・未使用・用語などは `analyze_design` ([design-analysis.md](spec/design-analysis.md)) |
| 人からの指示・質問に答える | [ui-markers.md](spec/ui-markers.md) | `find_all_markers` (全部の設計) / `list_markers` (1 つの設計) → 対応したら `resolve_marker`、新しい質問は `add_marker` |
| 成熟度を変える・人に報告する | [ui-terms.md](spec/ui-terms.md) | `set_maturity`。値と画面の言葉: `draft` = 下書き / `provisional` = 暫定 / `committed` = 確定。人への報告は画面の言葉で書く |
| コードを生成する | [code-generation.md](spec/code-generation.md) | まず `get_generation_brief` (必要な情報が 1 文書に) → 手順 `generate-code` → 生成したら `record_generation`(テストのパスに test / spec)。再生成の前は `check_generation_drift` / `get_regeneration_diff`。テストの覆い方は `check_test_coverage`。CI は `npm run check:generation` |
| 開発コンテナの雛形が古くないか見る・取り込む | [integration-ops.md](spec/integration-ops.md) §14 / [app-devcontainer-sidecar.md](setup/app-devcontainer-sidecar.md) | `check_design` の info「開発コンテナの雛形」か `get_project_context` の `scaffold` で知る → `get_scaffold_update` (差分の材料と手順 `guide`) → 利用者に差分を見せて OK を取って書く → `record_scaffold` |
| テストを作る | [test-viewpoints.md](spec/test-viewpoints.md) / [process-flow-testing.md](spec/process-flow-testing.md) | `get_test_viewpoints` (ID つきの観点表。`since` で変更に絞る)、手順 `generate-tests` / `test-strategy`。テスト名に観点の ID を書く → `check_test_coverage` |
| Markdown の設計書から取り込む | [conversion-guideline-for-ai.md](spec/conversion-guideline-for-ai.md) | 手順 `import-md` |
| 外部の仕様 (OpenAPI など) へ書き出す | [integration-ops.md](spec/integration-ops.md) | `export_openapi` / `export_arazzo` / `export_spec` |
| 設計を消す・消したものを戻す | [mcp-design-access.md](spec/mcp-design-access.md)「設計を消す道具と戻す道具」 / [file-backup.md](spec/file-backup.md) / [ai-recipes.md](spec/ai-recipes.md) の 5.5 | **消す前に `find_references` で参照元を確かめる**。消す道具 (`remove_screen` / `remove_table` / `delete_process_flow` / `delete_report` / `delete_business_flow` / `remove_page_layout` / `delete_design` / `remove_extension` / `delete_layout_component` ほか) は既定が予行 (参照元・編集中の人を返す)。`apply: true` で消す (参照元があれば `force: true`)。消したあとの返りの `restore` をそのまま `restore_version` に渡すと戻る |
| 前の版に戻す・壊れた設計を直す | [file-backup.md](spec/file-backup.md) / [workspace-health.md](spec/workspace-health.md) | `list_versions` → `restore_version` (いまもある設計へ戻すときは `overwrite: true`)、`repair_registry`、`persist_uuids`。ファイルの書き方 (欄の並び・字下げ) だけを 1 回でそろえるのは `format_design_files` (既定は予行。**手で書いた設計を直す前に流してコミットしておくと、中身の差分に並びの差分が混ざらない**。混ざったときは書く道具の返りの `layoutOnlyChanges` が知らせる)。枝を合わせたあとの並びの番号 (order) の重なりだけを直すのは `fix_order_overlaps` (既定は予行) |
| 保存の形を移す (harmony.json に設計の一覧を持たない形・独自部品・規約・画面の遷移・画面フローと ER 図の配置・運用の記録・点検の設定・拡張の 1 件 1 ファイル) | [entity-lists-from-files.md](spec/entity-lists-from-files.md) / [conventions-storage.md](spec/conventions-storage.md) / [diagram-layout-storage.md](spec/diagram-layout-storage.md) / [records-storage.md](spec/records-storage.md) / [schema-migration.md](spec/schema-migration.md) / [移しの手引き (1 回目・2 回目)](user-guide/storage-migration.md) | `migrate_storage` (`to: "split"` か `"single"`、`only` で種類、既定は予行。違う値は `differences`)。一覧は `list_screens` などがどちらの形でも同じに返す。両方の形・読めないファイルは `check_design` の区分「設計の一覧の保存」「規約の保存」「画面の遷移・図の配置の保存」「運用の記録の保存」「点検の設定の保存」「拡張の保存」。まとめの名前 `ops-records`・`extensions` で選べる。規約はどちらの形でも `get_conventions`、遷移と配置は `get_flow`・`get_er_layout` が同じに返す。返りのファイルの名前は既定で先頭の数件 (全部は `listFiles: true`) |
| 拡張 (独自の工程・型) を足す | [process-flow-extensions.md](spec/process-flow-extensions.md) / [plugin-system.md](spec/plugin-system.md) | 読む: `list_extensions` / `list_extension_packages` / `get_extension_package`。足す: `add_step_extension` / `add_field_type_extension` / `add_trigger_extension` / `add_db_operation_extension`、応答の型は `list_response_type_extensions` / `get_response_type_extension` / `add_response_type_extension` / `update_response_type_extension`。消すのは `remove_extension` (下の「設計を消す」と同じ予行) |
| 処理フローのカタログ (関数・エラー・秘密情報など) を 1 件ずつ直す | [mcp-design-access.md](spec/mcp-design-access.md) | `add_catalog_entry` / `remove_catalog_entry` (`processFlowId` を省くとワークスペース共通のカタログ) |
| ワークスペースを調べる・一覧から外す | [workspace.md](spec/workspace.md) | `workspace_inspect` (開けるかを調べるだけ) / `workspace_remove` (最近使った一覧から外す。ファイルは消さない) |

手順 (`create-flow` など) は MCP の Prompts で取れる。`prompts/list` で一覧、`prompts/get` で本文。引数は `arguments` に 1 本の文字列で渡す。手順の本文にある `ai-skills/<名前>/<パス>` (テンプレート・手本など) は、Resource `harmony://skill/<名前>/<パス>` で読める。一覧は `harmony://skill/<名前>/files` ([mcp-design-access.md](spec/mcp-design-access.md))。

## 資料の探し方

- **用語**: `docs/glossary.json` (`harmony://docs/glossary`) — 日本語の用語 ↔ スキーマの定義 ↔ MCP tool ↔ 仕様書
- **スキーマ**: `harmony://schema/<種類>` (全体)・`harmony://schema/<種類>/<定義名>` (定義 1 つと依存だけ。例: `harmony://schema/process-flow/BranchStep`)。`$defs` ごとの要約・必須の項目は `docs/spec/schema-index.json` (`harmony://spec/schema-index`)。工程の種類の一覧は [process-flow-step-kinds.md](spec/process-flow-step-kinds.md)
- **作業の手順**: [ai-recipes.md](spec/ai-recipes.md) (作業別の呼び順と、よくある失敗の逆引き)。処理フローの self-check ルールの一覧は [process-flow-pitfalls.md](spec/process-flow-pitfalls.md)
- **AI の出来を測る**: [evals/README.md](evals/README.md) — 依頼 → 期待の事例と、LLM なしの採点 (`npm run eval:design`)
- **例**: [examples/PATTERNS.md](../examples/PATTERNS.md) — 工程の種類・書き方ごとに、近いサンプルの場所
- **なぜそうなっているか**: [decisions/](decisions/README.md) — 設計判断の記録 (分岐は上から順・SQL は工程に書く・スキーマなどの仕様は AI が決める (0011。0004 を置き換え) ほか)
- **実装を読む・直すとき**: [codemap.md](codemap.md) — 用語・機能 → ファイル
- **設計書 (このプロジェクトの紙面)**: `harmony://project/document/sections` で章の一覧、`harmony://project/document/<n>` で 1 章 (大きな章は `<n>.<m>` で 1 節。[mcp-design-access.md](spec/mcp-design-access.md))
- **大きな仕様書**: 全体を読まず、`harmony://spec/<名前>/sections` で章の一覧を見て、`harmony://spec/<名前>/<n>` で 1 章ずつ読む

- 仕様書は `docs/spec/` に 90 本余り。各ファイルの先頭の `description` (要約)・`status` (current / deprecated / record)・`category` を、`docs/spec/index.json` にまとめてある。**まず索引で選ぶ**
- `status: record` は過去の時点の記録 (評価・監査・ドッグフード)。現行の仕様ではない。`deprecated` は廃止済み (記録として残す)
- 判断の経緯: [plans/redesign-2026-10.md](plans/redesign-2026-10.md)
- 人向けの使い方 (操作の手順): [user-guide/](user-guide/README.md)
- サンプル: `examples/<project-id>/` (retail・diary・household-budget ほか)。作り方に迷ったら、近い業務の例を読む

## MCP の tool を絞る

tool は 100 個を超え、説明が毎回文脈に載る。作業に合わせて見せる tool を絞れる (権限の仕組みではなく、見える数を減らす設定):

| 接続の URL | 見える tool |
|---|---|
| `http://localhost:5179/mcp` | すべて |
| `…/mcp?profile=flow` | 処理フローを作る・直す |
| `…/mcp?profile=table` | テーブルを作る・直す |
| `…/mcp?profile=screen` | 画面・画面項目・ページレイアウト |
| `…/mcp?profile=doc` | 業務フロー・帳票・シーケンス・ビュー・汎用定義・規約・技術スタック・拡張 |
| `…/mcp?profile=maint` | 保守 (一括保存・版の復旧・登録簿の修復・スキーマ移行・パック) |
| `…/mcp?profile=review` | 読む + レビューの指摘・マーカー |
| `…/mcp?profile=read` | 読み取りだけ |
| `http://localhost:5179/mcp-readonly` | 読み取りだけの入口 — 書く tool もワークスペースの切り替えも持たない (環境変数・プロファイルで緩められない)。ただし権限の分離ではない: 同じ接続トークンで `/mcp` にも入れる |

作業先のワークスペースを接続ごとに決めるなら `?workspace=<絶対の道>` (`?profile=flow&workspace=/workspaces/app/design` のように重ねられる。git の worktree など、2 つの作業フォルダが同じ backend を使うときは、作業フォルダごとの `.mcp.json` に書く。開けない作業先は、別の作業先へ落とさずに断る。[workspace-multi.md](spec/workspace-multi.md) 5.5)。カンマで複数 (`?profile=flow,table`)。説明を短くするなら `?detail=brief` (約 4 割減。詳細は `designer__get_tool_guide` で引く。`?profile=flow&detail=brief` のように重ねられる)。すべての tool は、どれかのプロファイルに入る。どのプロファイルにも、ワークスペース・`get_project_context`・`check_design`・`analyze_design`・`find_references`・マーカー・タブの tool は入る。権限の制限 (`HARMONY_MCP_MODE` / `HARMONY_MCP_DENY`) は別に掛かる。詳しくは [server-security.md](spec/server-security.md)。
