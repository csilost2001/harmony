---
description: "MCP の道具だけで、画面と同じように設計を作り・直し・点検し・書き出せるかの調べ (2026-12-24、#1795)。画面の操作との対応の表・守りの 5 つの試し・通しの試しの記録・不足の一覧・古くなった説明と手引き"
status: current
category: report
---

# MCP の道具だけで設計ができるかの調べ (2026-12-24)

課題 #1795。使いやすさの見直し (#1763〜#1767・#1771・#1782・#1785) と内容を失う不具合の直し (#1775・#1793) で画面の動きが大きく変わったので、MCP の道具 152 個 (`designer__` 142・`editSession__` 10) が今も画面と同じことをできるか・守りが効くか・説明が古くないかを、**実際に呼んで**確かめた。この課題では調べるだけで、コード・道具・手引きは変えていない。

- 確かめた版: main の `ba669d9c` (2026-12-24)
- 確かめ方: 作業フォルダの backend (`npm run backend`。worktree の口) に、MCP SDK の client (Streamable HTTP) で直に接続して呼んだ。試すワークスペースは `.tmp/` の下に新しく作った (`workspace_open` の `init: true`)。examples の原本は触っていない。画面 (ブラウザ) は開いていない (画面が開いているときだけ動く道は「未確認」と書く)
- 道具の一覧の大きさ: `tools/list` は 152 個で **82,488 文字**。`?detail=brief` で 54,613、`?profile=table` で 65 個・37,252、`?profile=flow&detail=brief` で 84 個・31,398

## 0. まとめ

- 作る・読む・点検・書き出し・ID の変更 (つながりの付け替え) は、ほとんどの種類で MCP だけでできた。ID の変更は、テーブル 2・処理フロー・画面の 4 回の改名のあと、古い ID の残りが 0 件だった (外部キー・ビューの依存・一覧の列定義・採番の使い先・帳票の出どころ・画面項目の型・イベントの呼び先・業務フロー・画面フローまで付け替わった)
- **内容を失う・壊すもの**が 5 つ見つかった (6 章の A1〜A5): 丸ごと置き換えの道具に版の確かめが無い / 2 つの AI が別のワークスペースを使うと書き込みが入れ替わる / 消す道具は参照を確かめず、消す直前の内容を版に残さない (戻せるのは最後の保存の 1 つ前まで。画面はそれも MCP から戻せない) / テーブルの丸ごと置き換えで作成日時が落ちる
- 作れないものの大きい所: **一部だけ直す道具が、処理フロー・規約のほかに無い** (画面項目・部品の木・テーブルの列・業務フロー・帳票・ビュー・汎用定義は全体の置き換えだけ)・**写す道具が無い**・`editSession__*` は MCP の接続の形では使えない・業務フロー・帳票・汎用定義の改名が無い
- 2 つの作業フォルダで同時に設計を直すことは、今はできない (4 章)。いちばん小さい守りと本命の案を書いた

## 1. 画面の操作と MCP の道具の対応の表

印: **◎** できる (この調べで呼んで確かめた) / **○** できる (道具はあるが、この調べでは呼んでいない) / **△** 一部だけ (全体の置き換えでしかできない、など) / **×** できない (道具が無い) / **⚠** 道具はあるが、今の仕様と合わない。「—」はその操作が意味を持たない。

括弧の中は、呼んだ道具 (`designer__` を省く) と、気づいたこと。番号 (W-…・G-…) は 3 章・2 章の記録の番号。

### 1.1 画面とその部品

| 種類 | 作る | 読む | 一部だけ直す | 並べ替える | 名前・ID を変える | 写す | 消す | 元に戻す |
|---|---|---|---|---|---|---|---|---|
| 画面 | ◎ `add_screen` (W-10) | ◎ `list_screens`・`get_screen_layout` | ◎ 画面の情報は `update_screen` (G5-0)。中身は △ `set_screen_layout` の全体置き換え | — | ◎ `rename_entity` (W-43) | × | ◎ `remove_screen` (参照を確かめない・消す直前の内容を版に残さない。G5-2) | × (`list_versions` が画面に対応しない。G5-8) |
| 画面項目 | ◎ `set_screen_layout` の items (W-15) | ◎ `get_screen_layout` | △ items の全体置き換えだけ | △ 全体置き換え | ◎ `rename_screen_item` (W-44)・○ `apply_rename_mapping` | × | △ 全体置き換えから外す | × |
| 部品 (部品の木) | ◎ `set_screen_layout` の layout | ◎ `get_screen_layout` | △ 全体置き換えだけ | △ 全体置き換え | △ 全体置き換え | × | △ 全体置き換え | × |
| 独自部品 (画面の部品) | ◎ `save_layout_component` (1 件ずつ) | ◎ `list_layout_components` | △ 1 件の全体置き換え | — | × (消して作り直す) | × | ◎ `delete_layout_component` | × |
| 画面フロー (遷移) | ◎ `add_edge` (W-12) | ◎ `get_flow` | × (遷移を直す道具が無い。消して足す) | — (位置は `add_screen` の position だけ) | — | × | ○ `remove_edge` (画面を消すと遷移も消える) | × |
| ページレイアウト | ◎ `add_page_layout` (ID は指定できない) | ◎ `list_page_layouts`・`get_page_layout` | ○ `update_page_layout`・`save_page_layout` (全体置き換えが 2 つある) | — | ◎ `rename_entity` | × | ◎ `remove_page_layout` (参照を確かめない) | ○ `restore_version` |
| ガジェット | ◎ `add_screen` の `purpose: gadget` | ○ `list_screens` の purpose | 画面と同じ | — | 画面と同じ | × | 画面と同じ | × |

### 1.2 処理とデータ

| 種類 | 作る | 読む | 一部だけ直す | 並べ替える | 名前・ID を変える | 写す | 消す | 元に戻す |
|---|---|---|---|---|---|---|---|---|
| 処理フロー | ◎ `add_process_flow` (ID は指定できず仮の ID。W-17) | ◎ `get_process_flow`・`get_flow_story`・`list_steps`・`get_step` | ◎ `update_flow_meta`・○ `update_process_flow` (全体) | — | ◎ `rename_entity` (W-42) | ⚠ `solution_pack` / `solution_unpack` (今の形を読めない。5 章) | ◎ `delete_process_flow` (参照を確かめない・消す直前の内容を版に残さない。G5-3) | △ `restore_version` (消したあとに戻せるのは、最後の保存の 1 つ前の版。G5-10・G5-14) |
| アクション | ◎ `add_action` | ◎ | ◎ `update_action` (予行) | × (アクションを並べ替える道具が無い) | × (id は変えられない) | × | ○ `remove_action` (予行で確かめた) | 処理フローの版で戻す |
| 工程 | ◎ `edit_steps` の add (W-21)・`add_step` | ◎ `get_step`・`walk_flow` | ◎ `update_step` (W-36)・`edit_steps` の update | ◎ `move_step`・○ `edit_steps` の move | ○ `renumber_step_ids` (重なりの振り直しだけ) | × | ○ `remove_step`・`edit_steps` の remove | 処理フローの版で戻す |
| 入れ子の工程 | ◎ `nest_step` | ◎ | ◎ `update_step` | ◎ `nest_step` (字下げ / 戻す) | — | × | ○ | 同上 |
| テーブル | ◎ `add_table` (ID は指定できず仮の ID。W-3) | ◎ `list_tables`・`get_table` | △ `update_table` は全体置き換えだけ (作成日時が落ちる。A4) | — | ◎ `rename_entity` (W-40・41) | × | ◎ `remove_table` (参照を確かめない・消す直前の内容を版に残さない。G5-1) | △ `restore_version` (最後の保存の 1 つ前の版まで。G5-9・G5-14) |
| 列・制約・インデックス | ◎ `update_table` の全体 (W-7・8) | ◎ `get_table` | △ 全体置き換えだけ | △ 全体置き換え | △ 全体置き換え (列の id を変える道具は無い) | × | △ | テーブルの版で戻す |
| ビュー | ◎ `save_design` (W-26) | ◎ `list_designs`・`get_design` | △ 全体置き換え | — | ◎ `rename_entity` | × | ○ `delete_design` | ○ `restore_version` |
| ビュー定義 | ◎ `save_design` (W-27) | ◎ | △ 全体置き換え | — | ○ `rename_entity` | × | ◎ `delete_design` (G5-5) | ○ `restore_version` |
| シーケンス | ◎ `save_design` (W-28) | ◎ | △ 全体置き換え | — | ◎ `rename_entity` | × | ◎ `delete_design` (W-45) | △ `restore_version` (最後の保存の 1 つ前の版まで。1 回だけ保存して消すと版は 0 件。W-55・G5-14) |
| ER 図 | — (テーブルの外部キーから) | ◎ `get_er_diagram`・`generate_er_mermaid` | × (図の配置を直す道具が無い) | × | — | — | — | × |
| 業務フロー | ◎ `save_business_flow` (W-30) | ◎ `list_business_flows`・`get_business_flow` | △ 全体置き換え | △ | × (`rename_entity` が対応しない) | × | ○ `delete_business_flow` | ◎ `restore_version` (上書きの前の版。空で上書きされたものを戻せた)。消したときは他と同じく最後の内容は残らない |
| 帳票 | ◎ `save_report` (W-31) | ◎ `list_reports`・`get_report` | △ 全体置き換え | △ | × (`rename_entity` が対応しない) | × | ◎ `delete_report` | △ `restore_version` (最後の保存の 1 つ前の版まで。最後に書いた説明は戻らなかった) |
| 汎用定義 (22 種) | ◎ `save_design` の genericDefinition (22 種すべてで確かめた。1.5) | ◎ `list_designs` (種類で絞る)・`get_design` (22 種) | △ 全体置き換え (22 種) | — | × (名前を変える道具が無い) | × | ◎ `delete_design` (22 種) | × (`list_versions` が対応しない。22 種) |

### 1.3 プロジェクトの決まり・確かめ・運用

| 種類 | 作る | 読む | 一部だけ直す | 並べ替える | 名前・ID を変える | 写す | 消す | 元に戻す |
|---|---|---|---|---|---|---|---|---|
| 規約 | ◎ `update_convention_entries` の set | ◎ `get_conventions` | ◎ `update_convention_entries` (1 件ずつ、予行つき) | — | × (消して足す) | × | ◎ 同 remove | × (版が無い) |
| 拡張 | ◎ `add_field_type_extension` ほか 5 種 | ◎ `list_extensions` | △ 応答の型だけ `update_response_type_extension` | — | × | × | ◎ `remove_extension` (引数の使い分けが分かりにくい。C6) | × |
| 技術スタック | ◎ `save_tech_stack` | ◎ `get_tech_stack` | △ 全体置き換えだけ | — | — | — | — | × |
| マーカー | ◎ `add_marker` (テーブルの列に付けた) | ◎ `list_markers`・`find_all_markers` | ○ `resolve_marker` (解決にする) | — | — | — | ○ `remove_marker` | — |
| レビュー | ◎ `add_review_findings` | ◎ `list_review_comments` | × (解決済みにする道具が無い。画面だけ) | — | — | — | × | — |
| 分析 | — | ◎ `analyze_design` (traceability・unused。13 種) | — | — | — | — | — | — |
| 点検 | — | ◎ `check_design`・`validate_design` | — (抑制は画面か design-check.json) | — | — | — | — | — |
| 書き出し | — | ◎ `generate_ddl`・`generate_er_mermaid`・`export_spec`・`get_design_document` (text / html)・`export_openapi`・`get_test_viewpoints` (W-48〜53)。○ `export_arazzo`・`generate_test_data`。× Word・Excel の書き出し (画面と `npm run` だけ) | — | — | — | — | — | — |
| 取り込み | ◎ `import_ddl`・`import_openapi` (予行) | — | — | — | — | — | — | — |
| 履歴と復元 | — | ◎ `list_versions` (8 種だけ)・`get_changes_since` | — | — | — | — | — | ◎ `restore_version`・`undo_rename` (5 分以内。過ぎると断る) |
| ワークスペース | ◎ `workspace_open` の init (W-1) | ◎ `workspace_list`・`workspace_status`・`workspace_inspect`・`get_project_context`・`compare_workspaces` | — | — | × | × | ○ `workspace_remove` (一覧から外す)・◎ `workspace_close` | — |
| タブ・画面の保存 | ○ `open_tab` | × `list_tabs` は画面が開いていないと使えない (案内の URL が本体の口のまま。C9) | — | — | — | — | ○ `close_tab` | — |
| 編集セッション | ⚠ `editSession__create` は通る | ⚠ `editSession__list` は通る | ⚠ `editSession__update` は必ず断られる (B1) | — | — | — | ⚠ `editSession__discard` は通る | — |

### 1.4 連携と運用・設計書・ダッシュボード・AI 設定

メニューの「連携と運用」(タブ 8 つ。`frontend/src/components/operations/OperationsView.tsx:18-27`)・「設計書」・「ダッシュボード」・「AI 設定」。画面は `frontend/src/utils/opsApi.ts` の口を使い、そのうち MCP の道具に当たるものだけを書いた (道具の名前に Git・承認・通知・利用者・体裁に当たるものは無い)。

| 種類 (画面の場所) | 作る | 読む | 直す | 消す | 元に戻す | 気づいたこと |
|---|---|---|---|---|---|---|
| レビューと承認 (連携と運用) | ◎ 指摘は `add_review_findings` | ◎ `list_review_comments` | × 解決済みにする・承認の状態を進める道具が無い (画面の `commentResolve`・`approvalTransition` だけ) | × | — | AI は指摘を残せるが、承認の流れには入れない |
| 変更の記録 (連携と運用) | — | △ `get_changes_since` (ファイルの更新日時だけ。誰が直したか・期間のまとめは無い) | — | — | — | 画面の「変更の記録」(`auditList`)・期間のまとめに当たる道具が無い |
| Git (連携と運用) | × | × (状態・差分・履歴) | × (コミット・ブランチの切り替え・git init) | — | — | AI はふつう自分の端末の git を使うので、要るかは要判断 |
| 通知 (連携と運用) | × | × | × | × | — | 通知先の設定は画面だけ |
| 生成の管理 (連携と運用) | ◎ `record_generation` (生成物の記録) | ◎ `check_generation_drift`・`get_regeneration_diff`・`get_generation_brief`・`get_scaffold_update`・○ `record_scaffold` | — | — | — | 記録 → 設計を直す → 「設計が変わった」と差まで出た。ただし、テーブルにマーカーを 1 つ足しただけでも「再生成が必要」になり、差にマーカーが出る (C12) |
| 取り込み (連携と運用) | ◎ `import_ddl`・`import_openapi` (予行で確かめた。○ 保存の `apply`) | — | — | — | — | 画面の SQL ファイルのドロップと同じ中身 |
| 利用者と権限 (連携と運用) | × | × | × | × | — | 画面だけ (`accessLoad`・`accessSave`) |
| 版と更新 (連携と運用) | — | ◎ `workspace_status` (Harmony の版・commit)・`check_harmony_update` (GitHub と比べる) | — | — | — | なし |
| 設計書 (紙面) | — | ◎ `get_design_document` (目次・章・text / html) | × 体裁と改訂履歴の設定 (`templateLoad`・`templateSave`・`revisionsSuggest`) は画面だけ | — | — | Word・Excel の書き出しも無い (B9) |
| ダッシュボード | — | ◎ `get_project_context` (件数・要確認・未解決のマーカー・最近の変更) | — | — | — | 要確認の件数は `check_design` と同じだった (指摘が残るワークスペースで error 1・warning 6・info 3 が一致) |
| AI 設定 | × | × | × | — | — | AI の接続先の設定で、MCP に出さないのは自然 (要判断ではない) |

### 1.5 汎用定義の種類ごと

22 種すべてで、`save_design` (作る) → `list_designs` (種類で絞って一覧に出る) → `get_design` (読む) → 同じ名前でもう一度 `save_design` (置き換え) → `list_versions` → `delete_design` → `get_design` (消えたこと) を呼んだ。中身は全種に共通の欄 (purpose・responsibilities・targets) だけの最小の形で、種類ごとの欄 (constants の fields など) は入れていない (保存は点検の結果によらず通る。W-29 の constants は種類ごとの欄まで書いて確かめた)。

| 種類 | 作る | 一覧 | 読む | 置き換え | 版の一覧 | 消す |
|---|---|---|---|---|---|---|
| application-rule・component-definition・constants・data-contract・db-function・dialog・domain-event・domain-type・exception-type・global・job-definition・log-config・log-event・message-area・message・options・requirement・runtime-policy・seed-data・state-machine・ui-behavior・validation-rule (22 種) | ◎ | ◎ | ◎ | ◎ | × (`generic-definition` は非対応と断る) | ◎ |

- 種類によって道具の動きが違う所は無かった。改名 (名前を変える)・一部だけ直す・版の一覧と戻しは、22 種とも道具が無い (B2・B5・B6)
- 1.2 の表で 1 行にまとめたのは、この結果のため

## 2. 守りの 5 つを実際に呼んだ結果

画面では守られるのに、MCP からだと守られない所を確かめた。人の代わりに、MCP の client を 2 つ・3 つ同時に使った (人 1・AI 2)。

| # | 守り | 試したこと | 結果 | 判定 |
|---|---|---|---|---|
| G1 | 編集中の人の変更 | 人が `editSession__create` で編集を始めたテーブル・処理フロー・ビュー・帳票・業務フローに、AI が `update_table`・`update_step`・`edit_steps`・`save_design`・`save_report`・`save_business_flow` で書く | **全部そのまま書けた** (断らない・警告も返さない)。`rename_entity` だけは「ほかの人・AI がこの設計を編集中です」で止めた。`edit_steps` などの「画面で開いている処理フローは断る」は、ブラウザが開いている時だけ効く (ブラウザに聞く形。ここでは未確認) | △ AI 側は止まらない。人の側は G2 で守られる |
| G2 | ほかの人の保存の上書き | (a) 人の編集中に AI が `update_table` → 人が `editSession__save` / (b) AI 2 つが同じテーブルを読み、A が列を足して保存 → B が古い版をもとに説明だけ変えて保存 / (c) (b) をビューの `save_design` で / (d) `update_step` 2 つ | (a) 人の保存は `ok: false, conflict.other.kind: "external"` で止まり、AI の列は残った (#1775 の守りが効く)。**(b)(c) は A の変更が黙って消えた**。(d) は両方残った | **A1 (内容を失う)** |
| G3 | ID の変更でつながりも変わる | テーブル 2・処理フロー・画面・ページレイアウト・ビュー・シーケンスを `rename_entity` で改名 / 画面項目を `rename_screen_item` / 改名の取り消し | 予行で参照元と数が出て、実行後に古い ID の残りは 0 件 (3 章の W-40〜43)。`undo_rename` も 5 分以内は戻せた。編集中の設計は止める | ◎ |
| G4 | 同じ ID の重なり | 同じ画面 ID・同じ物理名・既存 ID への改名・工程 id の重なり・画面項目の改名先の重なり → 断った。**既存の id で `save_design`・`save_business_flow` を呼ぶと、作るつもりでも黙って置き換わる** (業務フローは空の中身で上書きされた)。`save_design` の `id` と `design.id` が違っても保存した (ファイルの id は引数の方)。`set_screen_layout` は画面項目の id の重なりを返さずに保存した (部品の id の重なりは error で返した。点検には両方出る)。ページレイアウトは同じ名前で 2 つ作れた | 断るもの・黙って置き換えるものが道具ごとに違う | **A1 の一部**・C1 |
| G5 | 参照されているものを消す | 外部キー・処理フロー・画面・ビュー・一覧の列定義から参照されているテーブル、処理フロー・画面フローから参照されている画面、画面項目のイベントから参照されている処理フロー、画面が使うページレイアウト、を消す | **どれも確かめずに消した** (返りは「削除しました」だけ)。消したあとの点検には、外部キー・画面項目の型・呼び出す画面の参照切れが出た。テーブル・処理フロー・帳票・シーケンスは `restore_version` で書き戻せたが、**戻ったのはどれも最後の保存の 1 つ前の版**だった (テーブルは消す直前に足した列が無い・処理フローは最後の工程の直しが無い・帳票は最後の説明が無い・シーケンスは改名の前の版で、古いテーブルの ID を指したまま)。消す道具は消す直前の内容を版に残さない (`projectStorage.ts:564-576`・`654-661` はファイルを消すだけ。版は `fileBackup.ts:66` の上書きの前にだけ残る)。G5-14 で確かめ直した: シーケンスを v1 → v2 と保存して消し、戻すと v1。1 回だけ保存して消すと版は 0 件。**画面は、上書きの前の版はディスク (`.harmony-backups/`) に残るが MCP からは一覧も戻しもできず、消す直前の内容はそもそも残らない** | **A3 (内容を失う)** |

## 3. 通しの試しの記録

小さな見本のアプリ「備品の貸出」(テーブル 2・画面 2・処理フロー 1・ビュー・一覧の列定義・シーケンス・汎用定義・業務フロー・帳票・ページレイアウト) を、MCP だけで、新しく作る → 直す → 名前と ID を変える → 消す → 点検 → 書き出し、まで通した。ファイルの直接の書き換えはしていない (読み → 直す → 書くは `get_*` と `update_*`・`save_*` の組で行った)。

### 3.1 呼んだ回数と返りの大きさ

| 段 | 呼んだ道具と回数 | 返りの大きさ (文字) | つまずき |
|---|---|---|---|
| 作業先を作る | `workspace_open` 1・`get_project_context` 1 | 109・2,136 | なし |
| テーブル | `add_table` 2・`list_tables` 1・`get_table` 3・`update_table` 4 | add 43〜47・get 266〜1,320 | ID を渡せず `table-8e2f5b2f` のような仮の ID になる (点検が「仮の ID」と言う)。列を足すには全体を送る。全体を送ると作成日時が落ち、点検に警告が 2 件出た。直すのにもう一度、読み → 全体を送る が 2 回要った |
| 画面 | `add_screen` 3 (1 は重なりの確かめ)・`add_edge` 1・`get_screen_layout` 1・`list_layout_components` 1・`set_screen_layout` 4 | 23〜264 | 1 回目の `set_screen_layout` は「issues: []」で保存したが、点検で警告が **30 件**出た (項目の型・方向・部品の id の形)。ボタンの項目の型が組み込みに無く、何で書くか迷った (`string` とイベントで書いた)。2 回目で 0 件 |
| 処理フロー | `add_process_flow` 1・`list_process_flows` 1・`add_action` 1・`edit_steps` 2 (予行と実行)・`get_flow_story` 1・`update_step` 1 | 46〜446 | ID を渡せず仮の ID。検証の工程は文章だけだと警告 (rules が要る)。まとめての工程の追加は 1 回で 4 件、予行つきで分かりやすい |
| そのほかの設計 | `save_design` 5・`save_business_flow` 1・`save_report` 3・`get_report` 2・`add_page_layout` 1 | 107〜1,405 | `save_design` は点検の結果を返さず、汎用定義の必須の欄 3 つの抜けに、点検まで気づけない。帳票の「明細部」は道具の返りで分かる (`save_report` は返す)。帳票の明細を 1 つ足すにも、読み → 全体を送る |
| 点検 | `check_design` 6 (+ 項目の集計のための呼び出し) | 251〜**18,878** (36 件の指摘のうち、同じ key の重なりが 14 件。同じ文が 8 回並ぶ) | 指摘の hint が種類違い (テーブルの必須の欄に `update_step` を案内)。仮の ID の指摘が「編集画面の『ID 変更』で」と画面の操作を案内し、AI の `rename_entity` を出さない |
| ID を変える | `find_references` 2・`rename_entity` 5 (予行 1・実行 4)・`rename_screen_item` 1 | 501〜632 | なし。予行の返りで影響が分かる。`rename_screen_item` の返りに、無くなった「画面 HTML」の行が出る |
| 消す・戻す | `delete_design` 1・`list_versions` 1・`restore_version` 1・`list_designs` 1 | 127〜187 | 消したシーケンスを版から書き戻せたが、戻ったのは改名の前の版で、古いテーブルの ID を指したままだった (消す直前の内容は残らない。G5)。消すときに参照元は返らない (「find_references で確かめてください」の一言だけ) |
| 書き出し・分析 | `generate_ddl`・`generate_er_mermaid`・`export_spec`・`get_design_document`・`export_openapi`・`get_test_viewpoints`・`analyze_design` 3・`search_design`・`get_changes_since` 各 1 | 234〜4,764 | `analyze_design` の種類に CRUD が無く (点検の情報に出る)、1 回まちがえた |

- 合計: 道具の呼び出し **約 75 回** (記録した 61 回と、読み → 直す → 書くの組の 8 回、点検の集計 6 回)。失敗の返りは 2 回 (重なりの確かめの 1 回は意図どおり)。返りの合計は約 5 万 4 千文字で、うち 35% が `check_design` の 1 回
- 何回も呼ばないとできなかった所: テーブルの列を足す (読み + 全体を送る。作成日時の直しでもう 1 組)・テーブル・処理フローの意味のある ID (作る + 改名で 2 回。予行もすると 3 回)・帳票の明細を足す (読み + 全体)
- 道具の一覧 (`tools/list`) だけで 82,488 文字。最初に毎回 AI の文脈に載る

## 4. 2 つの作業を同時に進める (作業先のワークスペースが 1 つだけ)

### 4.1 今の作り

- MCP は要求ごとに接続を作り直す (stateless。[0007](../decisions/0007-mcp-stateless.md))。要求の作業先は「最後に明示的に開いたワークスペース」(`recent.lastActiveId`) で、サーバ全体で 1 つ ([workspace-multi.md](../spec/workspace-multi.md) 5.2)。画面はタブごとに別の作業先を持てるが、MCP は持てない
- 道具の引数に作業先は無い。書き込みの返りにも作業先は出ない

### 4.2 確かめた結果 (壊す)

AI X が walk を開く → AI Y が walk2 を開く → X が (walk のつもりで) `add_table` → **テーブルは walk2 に入った**。X の次の `workspace_status` も walk2 を指した。X は返りから気づけない。2 つの作業フォルダ (git の worktree など) が同じ backend に繋ぐと、後から開いた方に書き込みがそろう。

使う側では、これを避けるために、並行の作業では MCP を使わずに設計の JSON を直に直す・作業を 1 枚ずつ順に進める、という回り道が取られていた。並行の作業では、1 つのファイルにまとまった一覧 (独自部品の一覧・台帳の目次の番号) が、取り込みのたびにぶつかって直す手間も出ていた。

### 4.3 案と大きさ

| 案 | 中身 | 大きさ | よい所 | 気になる所 |
|---|---|---|---|---|
| 1 (すぐの守り) | 書き込みの道具の返りに作業先 (名前と道) を必ず出す。任意の引数 `expectWorkspace` (id か道) を受け、今の作業先と違えば書かずに断る | 小 | データの形を変えない。取り違えに気づける・止められる | 並行はできないまま |
| 2 (本命) | 接続の URL で作業先を決める (`/mcp?workspace=<id|道>`)。その要求の `activePath` を、最後に開いたものでなく URL の値にする。作業フォルダごとの `.mcp.json` に書ける | 中 | stateless のまま (要求ごとに読むだけ)。道具の引数を増やさない。2 つの作業フォルダが同じ backend を共有できる | 編集セッション・下書き・ファイル監視・画面への知らせを、ワークスペースごとに分ける所の点検が要る (画面のタブは既に分かれているので、多くは同じ道を通る)。workspace-multi.md の「設計者の判断待ち」(R-2) を決める |
| 3 | 全部の道具に `workspace` 引数を足す | 中〜大 | 1 回ごとに明示できる | 152 個の説明・入力の形が増える (一覧がさらに大きくなる)。付け忘れると今と同じ |
| 4 (運用) | 作業フォルダごとに backend を起動する (口は作業フォルダから決まる仕組みが既にある) | 小 (コードは変えない) | 今日からできる | 常駐が増える。`.mcp.json` の口が作業フォルダごとに違う必要がある。配布のコンテナの形では難しい |

勧める順: 1 を先に入れて取り違えを止め、2 で並行を可能にする。

## 5. 画面の設計を 1 つにした (#1768) あとに、MCP の側で要る変更

[screen-unified-editor.md](../spec/screen-unified-editor.md) (4.1・4.6・4.7・7.21) と、この調べの結果を突き合わせた。

| # | 要る変更 | 理由 |
|---|---|---|
| S1 | 編集セッションの種類 (`editSession__create` などの `resourceType`) に、1 つにした画面の種類を足す / 今の `screen-item` を言い換える | 今の列挙は `screen-item` だけで、画面 (部品の木と項目をまとめたもの) に当たる種類が無い。仕様書は 1 つの編集・1 つの下書きにする |
| S2 | `set_screen_layout`・`update_screen`・`rename_screen_item`・`apply_rename_mapping` が、原本の版 (更新日時) を必ず進め、`harmony.json` の一覧の要約 (名前・更新日時・デザインあり) も直す | 仕様書 4.6 は「保存の前に原本の版を比べ、セッションを通らない書き込みがあれば上書き確認を出す」とする。4.1 の表の 4 のとおり、今の `set_screen_layout` は一覧の要約を直さない (`handlers/layout.ts:94`) |
| S3 | 画面の一部だけを直す道具 (項目 1 つ・部品 1 つ・欄 1 つ) | 7.21 は「画面で直せない欄は AI が `set_screen_layout` で直す」とするが、今は全体の置き換えだけで、版の確かめも無い (A1) |
| S4 | 画面の保存前の版の一覧と戻し (`list_versions`・`restore_version` に画面を足す)。消す前に今の内容を版に残す | 上書きの前の版はディスクに残るが、MCP から戻せない。消す直前の内容は残らない (A3) |
| S5 | `get_rename_context` の「周辺 HTML」・`rename_screen_item` の「画面 HTML」の行・`navigate_screen` の「編集の前に呼ぶ」を外す | 旧エディタの名残 (6 章) |
| S6 | 道具の説明の欄の名前を、デザインと表で同じにした名前 (仕様書 2.5) にそろえる | 1 つにした後は、画面の言葉と説明の言葉がずれると、AI が人に話すときに食い違う |
| S7 | `set_screen_layout` の返りの検証に、画面項目のスキーマ (型・方向・id の形) と項目の id の重なりを入れる | 今は部品の木だけを見る (3.1 で 30 件の警告を「issues: []」で保存) |

## 6. 不足の一覧 (順番: A 内容を失う → B 作れない → C 遠回り)

「形」は、設計データの形 (schemas/v3) を変えるかどうか。

### A 内容を失う・壊す

| # | 困ること | 大きさ | 形 | 直し方の案 |
|---|---|---|---|---|
| A1 | 丸ごと置き換えの道具 (`update_table`・`save_design`・`save_report`・`save_business_flow`・`set_screen_layout`・`update_process_flow`・`update_page_layout`・`save_tech_stack` ほか) に版の確かめが無い。2 つの AI (や人と AI) が同じ設計を読み、古い版をもとに書くと、先の変更が黙って消える (G2 b・c)。また `save_design`・`save_business_flow` は、作るつもりの呼び出しでも既存を黙って置き換える (G4) | 中 | 変えない | 読む道具の返りに版 (更新日時か内容の要約の値) を出し、書く道具に任意の `baseVersion` を受け、違えば書かずに「ほかの変更があります」と返す。作るだけの印 (`create: true`) か、置き換えたときは `replaced: true` を返す |
| A2 | 2 つの AI が別のワークスペースを開くと、作業先が後から開いた方にそろい、先の AI の書き込みが別のワークスペースに入る (4.2) | 中〜大 | 変えない | 4.3 の案 1 (返りに作業先・`expectWorkspace`) と案 2 (接続の URL の作業先) |
| A3 | 消す道具 (`remove_screen`・`remove_table`・`delete_process_flow`・`delete_report`・`delete_business_flow`・`delete_design`・`remove_page_layout`) が、参照を確かめずに消し、**消す直前の内容を版に残さない**。`restore_version` で戻るのは最後の保存の 1 つ前の版で、最後に保存した内容は失われる。作って 1 回も上書きしていなければ何も戻らない (G5・G5-14)。画面は上書きの前の版もディスクにあるだけで、MCP からは一覧も戻しもできない (`list_versions` が画面に対応しない) | 中 | 変えない | 消す前に、今の内容を版に残す (`backupBeforeOverwrite` と同じ置き場に、消す直前の版を足す)。画面を `list_versions`・`restore_version` に足す。消す道具を予行が既定にし、参照元を返し、参照元があれば `force` が無い限り断る (`delete_layout_component` と同じ形) |
| A4 | `update_table` で、渡した定義に作成日時が無いと、元の作成日時が消える (uuid は残る)。点検に「必須の項目 createdAt がありません」が出る (W-7) | 小 | 変えない | 書く前に、既存の `createdAt`・`uuid` を引き継ぐ (`handlers/table.ts` の update_table) |
| A5 | 戻した版が古い参照を指したまま戻る。消す直前の内容が無いので、改名の前の版が戻り、もう無い ID (改名前のテーブルの ID) を指す (W-55)。`restore_version` は参照の食い違いを返さない | 小 | 変えない | 消す前の版を残せば (A3) ほぼ起きない。加えて、書き戻したあとに増えた参照切れを返りに出す |
| A6 | (未確認。コードを読んだ推測) 画面で処理フローを**見ているだけ** (編集を始めていない) のとき、`add_step`・`update_step` などはブラウザのメモリに当たり「保存で確定」と返すが、見ているだけの画面には保存の道が無く、読み直すと消えうる (`handlers/processFlow.ts:565-569`・`ProcessFlowEditor.tsx:287-314`) | 小〜中 | 変えない | ブラウザが編集中のときだけ画面に当て、見ているだけならファイルに書く。まず E2E で確かめる |

### B 作れない

| # | 困ること | 大きさ | 形 | 直し方の案 |
|---|---|---|---|---|
| B1 | `editSession__*` が MCP では使えない。`create` のあと `update`・`save` が必ず「participant は EditSession に存在しません」で断られる (参加者の id が要求ごとに変わる。stateless の接続と合わない)。手引き (`mcpKnowledge.ts:323` の Prompt) は画面項目を create → update → save で直すよう案内している | 中 | 変えない | `create` / `attach_as_view` の返りに参加者の鍵を出し、以後の呼び出しで渡す形にする。使わないなら道具を一覧から外し、手引きを直す |
| B2 | 一部だけ直す道具が、処理フロー (工程・アクション・メタ)・規約・画面の情報のほかに無い。画面項目・部品の木・テーブルの列 / 制約 / インデックス・業務フロー・帳票・ビュー・ビュー定義・汎用定義・技術スタック・ページレイアウトは全体の置き換えだけ。大きい設計の 1 か所を直すのに全体を読み書きする (返りが大きく、A1 の危険もある)。使う側でも、大きい処理フローの説明 1 か所を直さずに残した例があった | 中〜大 | 変えない | 共通の `patch_design` (種類・id・JSON Pointer の道・op: set / remove / insert・`baseVersion`)。予行と、増えたスキーマ違反の返りを `update_action` と同じ形で |
| B3 | 写す (複製) 道具が、どの種類にも無い | 小〜中 | 変えない | `copy_entity` (種類・元の id・新しい id。中の参照は写さない・uuid は振り直す) |
| B4 | `add_table`・`add_process_flow`・`add_page_layout` が ID を受け取れず、仮の ID で作る。意味のある ID にするには、必ず `rename_entity` をもう 1 回 (予行も入れると 2 回) 呼ぶ | 小 | 変えない | `add_screen` と同じく任意の `id` を受ける (重なりは断る) |
| B5 | 業務フロー・帳票・汎用定義 (名前) の ID の変更が無い (`rename_entity` の種類に無い) | 中 | 変えない | `rename_entity` の種類に足す (業務フロー・帳票は参照元が少ない。汎用定義は `@const.` などの式の参照の付け替えが要る) |
| B6 | 保存前の版の一覧と戻しが 8 種だけ。画面・汎用定義・規約・技術スタック・独自部品・画面フローの位置・拡張は MCP から戻せない | 小 | 変えない | `list_versions` / `restore_version` の種類を、`.harmony-backups/` に版が残る種類まで広げる |
| B7 | `solution_unpack` が今の処理フローの形 (id が `meta.id`) を読めず、全部「SKIP (no id)」になる。説明は書き先を `data/actions/` と書き、重なりの確かめも古い `actions/` を見る (`handlers/processFlow.ts:940-972`)。`solution_pack` は zip を設計のフォルダの中に置く | 小 | 変えない | `meta.id` を読み、重なりは `process-flows/` で見る。直さないなら道具を外す |
| B8 | レビューの指摘を解決済みにする道具・ER 図の配置を直す道具・画面フローの遷移を直す道具 (消して足すしかない)・アクションを並べ替える道具が無い | 小 | 変えない | それぞれ 1 つずつ足す |
| B9 | 設計書の Word・Excel の書き出しが MCP に無い (HTML は `get_design_document` の `format: html`) | 小 | 変えない | `export:doc` の書き出しを道具にする (書き先は作業先の `.tmp` か返りの中身) |

### C 遠回り

| # | 困ること | 大きさ | 形 | 直し方の案 |
|---|---|---|---|---|
| C1 | `set_screen_layout`・`save_design` の返りが、画面項目・汎用定義のスキーマ違反を返さない (`save_business_flow`・`save_report`・`update_action` は返す)。点検まで気づけず、3.1 で 30 件の警告を見落とした | 小 | 変えない | 書く道具は、すべて「この書き込みで増えたスキーマ違反」を返す |
| C2 | `check_design` の返りが大きく、同じ指摘が重なる (同じ key が 8 回。36 件のうち 22 種。18,878 文字) | 小 | 変えない | key で重ねない。oneOf の枝ごとの「型が違います」を 1 件にまとめる。種類・設計の id で絞る引数 |
| C3 | 道具の一覧が 82,488 文字。説明に経緯 (「RFC #1284 / #1332」「#1263 Phase X1」「Codex 9 巡目 M3」など) と英語の内部名が混じる | 小 | 変えない | 説明から経緯を外す。既定を `detail=brief` にするかを決める |
| C4 | 点検のヒントが AI 向けでない所がある: テーブルの必須の欄の抜けに `update_step` を案内する (`shared/src/analysis/issueHints.ts:29`)・仮の ID の指摘が画面の「ID 変更」だけを案内する (`shared/src/analysis/temporaryId.ts:102`) | 小 | 変えない | ヒントを種類ごとに分け、AI には道具の名前 (`update_table`・`rename_entity`) を出す |
| C5 | 直接の書き込みの道具は、人の編集中でも何も言わずに書く。人の保存は衝突の確認で止まるので内容は守られるが、AI は知らずに人に確認の手間をかける (G1) | 小 | 変えない | 書いたとき、その設計に編集中の人がいれば、返りに「編集中の人がいます (保存のときに確認が出ます)」を足す |
| C6 | `remove_extension` の引数の使い分け (`key` と `value`) が分かりにくい。fieldTypes は `value` に kind を渡すが、エラーが出るまで分からない | 小 | 変えない | 種類ごとの例を説明に書く |
| C7 | 利用者の誤りが `INTERNAL` の分類で返る (`rename_screen_item` の重なり・`list_versions` の非対応の種類・`solution_pack` の道の外) | 小 | 変えない | `INVALID_ARGS` / `NOT_FOUND` に直す |
| C8 | ボタンの画面項目の型が組み込みに無く (同梱のサンプルは拡張の型で書く)、AI が型に迷う | 小 | 要判断 (変えるなら schema-governance.md の手順) | 手引きに「ボタンは `string` と `events` で書く」か、組み込みの型を足すかを決める |
| C9 | `list_tabs` などの「ブラウザで開いてください」の案内の URL が本体の口 (5173) のまま (`backend/src/uiUrl.ts:12`)。作業フォルダの口では違う | 小 | 変えない | 起動の環境変数 (`VITE_PORT`) から作る |
| C10 | 並行の作業で 1 つのファイルにまとまった一覧 (独自部品の一覧・`harmony.json` の目次の番号) がぶつかり、取り込みのたびに手で直す。工程の id の振り直しも手でしている (使う側の声) | 中 | 要判断 (ファイルの分け方) | 独自部品を 1 件 1 ファイルに分ける案・目次の番号を取り込みで振り直す道具 (`renumber_step_ids` の仲間) |
| C11 | MCP の外 (CI・コマンド) から点検と机上演習を呼ぶ正式の口が無く、内部の関数を直に呼ぶ例があった (使う側の声) | 小 | 変えない | `npm run check:design` のように、机上演習 (`walk_flow`) もコマンドにする |
| C12 | 生成の管理で、マーカー (AI への指示・質問) を足しただけでも「設計が変わった: 再生成が必要」になり、再生成の差にマーカーが出る (1.4) | 小 | 変えない | 生成の差を比べるとき、`authoring` (マーカーなど) を外す |

## 7. 道具の説明・手引きの古い所

ファイルと行は main `ba669d9c` のもの。主な行は、ファイルを開いて確かめた。

| ファイル:行 | 古い所 | 今の動き・名前 | 根拠 |
|---|---|---|---|
| backend/src/toolsProcessFlow.ts:33 | `add_process_flow` は「生成される ID は kebab-case (例: user-login-flow)」 | 実際は `flow-<16 進 8 桁>` で、点検が仮の ID とみなす。ID の引数も無い | W-17・#1763 |
| backend/src/toolsTable.ts:33 | `add_table` は ID の付き方を書かない | `table-<16 進 8 桁>` の仮の ID になる | W-3 |
| docs/spec/ai-recipes.md:22・52 | 処理フロー・テーブルを `add_*` で作る手順だけ | 作った後に `rename_entity` で意味のある ID にする手順が要る | 同上 |
| backend/src/toolsScreenItem.ts:42-43 | `rename_screen_item` は「画面 HTML の name/id 属性にも反映」 | 旧エディタの HTML は廃止。今は項目・部品の木・イベントの参照・処理フローの参照を付け替える | W-44 |
| backend/src/handlers/screenItem.ts:48 | 返りに「画面 HTML: 更新済み / 変更なし」の行 | 同上 | W-44 |
| backend/src/toolsScreenItem.ts:8-10・ai-skills/rename-screen-ids/SKILL.md:58 | `get_rename_context` の「周辺 HTML コンテキスト」 | ブラウザに頼む先の命令が今の画面に無く、必ずファイルから組み直す | `frontend/src/mcp/mcpBridge.ts` に該当の命令が無い |
| backend/src/toolsScreenItem.ts:140 | `solution_unpack` は「data/actions/ に取り込みます」 | 書き先は `process-flows/`。しかも今の形を読めない (B7) | 5 章の試し |
| backend/src/toolsFlowDiagram.ts:164 | `navigate_screen` は「画面のデザインを編集する前に呼びます」 | `set_screen_layout` はブラウザなしでファイルに書く。前に呼ぶ必要は無い | W-15 |
| backend/src/toolsTab.ts:69・84 | `save_screen` / `save_all` は「ブラウザのキャッシュをサーバーのファイルに書き込みます」 | 実際は、その画面の編集セッションの 1 つ目を保存する | `mcpBridge.ts:784-819` |
| backend/src/toolsEditSession.ts:15-167 | 編集セッションの説明が英語の内部名だらけ (EditSession・participant・payload・Forward-Compat・spec §9.3 last-save-wins・take-over)。衝突の相手の `kind` (session / external) も書かない | 手引きのどれにも、いつ使うかが無い。MCP では使えない (B1) | G2 a・B1 |
| backend/src/mcpKnowledge.ts:323 (Prompt `fix-check-issues`) | 画面項目は「editSession__create → update → save」で直す | MCP では update で断られる。AI-INDEX.md:37・ai-recipes.md は `set_screen_layout` を案内しており食い違う | B1 |
| backend/src/mcpKnowledge.ts:319 | 指摘の 1 件は「severity・section・message (何が問題か)・ref・hint」 | #1785 で `message` は人向けの文になり、機械向けは `detail`、位置は `location` (field・path・ids) | 3.1 の `check_design` の返り |
| docs/spec/mcp-design-access.md:160・docs/AI-INDEX.md:44 | check_design の指摘は「直し方 hint が付く」だけ | 同上 (`message` / `detail` / `location`) | 同上 |
| backend/src/toolsDesign.ts:292 | check_design は「設計書ビュー…と同じ検査」 | #1785 で要確認の一覧は「設計の分析」の 1 か所 | #1785 |
| docs/spec/mcp-design-access.md:9・20・.claude/commands/designer-work.md:91 | 「保存は画面へ通知する (開いている画面が更新される)」 | 編集中の画面は自動では更新しない。帯を出し、保存の前に上書きの確認を出す (#1775) | G2 a |
| backend/src/toolsScreenLayout.ts:19-21・toolsTable.ts:60 ほか書く道具 | 「保存します」だけで、人の編集中の扱いが無い | 人の保存は衝突の確認になる (G2 a)。AI には何も返らない (C5) | G1・G2 |
| backend/src/toolsTable.ts:77-79・toolsProcessFlow.ts:78-80・toolsFlowDiagram.ts:94-96・toolsReport.ts:38 | 削除の説明は「削除します」だけ (`remove_screen` は「関連する遷移エッジとデザインデータも削除」) | 参照を確かめずに消し、消す直前の内容を版に残さない。画面は MCP から戻せない (A3) | G5 |
| shared/src/analysis/issueHints.ts:30・backend/src/mcpKnowledge.ts:26・332・docs/AI-INDEX.md:19・docs/spec/ai-recipes.md:110・llms.txt:11 | 「スキーマは設計者の専権」「schema の変更は設計者の判断」 | AGENTS.md の 1・schema-governance.md (2026-12-10) で、条件つきで AI が決める形になった。ただし MCP で業務の設計をする AI に当てはめるか (業務の設計は既存の欄・拡張で表す) を、文の上で分けて書く必要がある (要判断) | AGENTS.md・schema-governance.md |
| shared/src/analysis/issueHints.ts:29 | テーブルの必須の欄の抜けにも `update_step` を案内 | テーブルは `update_table` | W-9 (C4) |
| shared/src/analysis/temporaryId.ts:102 | 仮の ID の直し方は画面の「ID 変更」だけ | AI には `rename_entity` | W-23 (C4) |
| backend/src/toolsProcessFlow.ts:33・44・48・95・125 | 説明に経緯の番号と英語の内部名 (RFC #1284 / #1332・Phase X1・Codex 9 巡目 M3・discriminator) | 今の動きに関係しない (C3) | — |
| backend/src/toolsTable.ts:8・93・toolsFlowDiagram.ts:8・154・toolsEr.ts:18 ほか | 「プロジェクト」「フロー図」「画面遷移図」「PageLayout」 | 画面の言葉は「ワークスペース」「画面フロー」「ページレイアウト」「ガジェット」(#1766・#1771・ui-terms.md)。道具の説明は対象外と決めてあるが、AI が人に話すときに食い違う | ui-terms.md |
| backend/src/toolsProcessFlow.ts:211 (`set_maturity`) | draft / provisional / committed だけ | 画面の名前は 下書き / 暫定 / 確定 (#1785)。AI が人に報告するときの言い換えの案内が手引きに無い | ui-terms.md |
| backend/src/toolsProcessFlow.ts:339 (`list_markers`) | 「/designer-work の最初に呼ぶ想定」 | /designer-work は Claude Code のコマンドで、MCP の Prompts には無い (ほかの AI から見えない) | `mcpKnowledge.ts` の Prompts の一覧 |
| backend/src/uiUrl.ts:12 | 画面の URL が `http://localhost:5173` 固定 | 作業フォルダの口では違う (C9) | `list_tabs` の返り |
| docs/AI-INDEX.md:37 | 「画面を作る・直す」の資料に、今の画面の設計の仕様書が無い | `screen-unified-editor.md` (#1768) を足す (仕様書の 1060 行目で予定済み) | — |
| docs/codemap.md:69-87 | 用語 → ファイルの表に、最近の機能が無い | メニューと区分のタブ (#1771)・指摘の文と位置 (#1785・#1767)・画面の言葉の表・仮の ID (#1763)・最初の画面 (#1782)・画面の設計の土台 (#1768)・外の書き込みの検出 (#1775) | 各ファイル |
| MCP の Resources (`harmony://spec/multi-editor-puck`・`dogfood-2026-05-05-multi-editor-puck`・`dogfood-2026-05-29-puck-external-components` ほか) | 廃止したエディタの記録が、今の資料と同じ並びで AI に出る | 記録であることが一覧から分からない | `resources/list` (146 件) |
| docs/mcp-server-step1-plan.md:16-18・51・145-174・289-368 | 旧エディタの道具 (get_html・set_components・screenshot・list_blocks ほか) の計画 | どれも無い。廃止・記録の印が無い | — |

手引き (docs/AI-INDEX.md・docs/spec/ai-recipes.md・docs/spec/mcp-design-access.md) のどれにも名前が出ない道具が 60 個ある (例: `remove_screen`・`remove_table`・`delete_process_flow`・`delete_report`・`add_edge`・`remove_edge`・`list_page_layouts`・`add_page_layout`・`save_layout_component`・`solution_pack`・`workspace_close`・`editSession__*` の 9 個)。消す道具がまとめて抜けているので、消す前の確かめ (`find_references`) の手順も手引きに無い。

## 8. この調べでしなかったこと

- 画面 (ブラウザ) を開いた状態での確かめ (画面で開いている処理フローに対する `edit_steps` の断り・A6)。E2E を流していない
- 汎用定義の 22 種の、種類ごとの欄まで書いた保存 (共通の欄だけで確かめた。1.5)
- `import_md` (スキル)・`migrate_schema`・`repair_registry`・`persist_uuids`・`record_scaffold` などの保守の道具
