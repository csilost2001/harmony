# AGENTS.md

本リポジトリを扱う AI コーディングエージェント (Claude Code / Codex CLI 等) 共通のガイダンス。
Claude Code 固有の補足は `CLAUDE.md`、Codex 固有の設定は `.codex/config.toml` を参照。

詳細な規約は以下に分けて置いている。本ファイルは「毎回必要な要点」だけを書く。

| 内容 | 参照先 |
|---|---|
| ISSUE 起票・PR 作成・レビュー・シリーズ PR の詳細 | [docs/conventions/issue-and-pr-policy.md](docs/conventions/issue-and-pr-policy.md) |
| docs-site (HTML 仕様書) と AI ブラウザ確認 | [docs/conventions/docs-site-and-browser-smoke.md](docs/conventions/docs-site-and-browser-smoke.md) |
| 品質・性能の検査と道具 (ビルドサイズ予算 / 型の食い違い / カバレッジ / E2E 報告 / 使い回し) | [docs/conventions/quality-and-performance-tooling.md](docs/conventions/quality-and-performance-tooling.md) |
| 設計の分析 (影響分析・対応表・未使用・用語・命名規約・SLA / ジョブ・進捗・テスト雛形・OpenAPI)・点検の設定 (抑制・独自ルール) | [design-analysis.md](docs/spec/design-analysis.md) / [design-check.md](docs/spec/design-check.md) |
| 操作性全般 (コマンドパレット・変更履歴・一括変更・設計全体の検索置換・表で編集・ツアーとヘルプ・並べて表示・エラー復旧 ほか) | [ux-operations.md](docs/spec/ux-operations.md) |
| 連携と運用 (Word / Excel 書き出し・設計書の体裁・Git・レビューと承認・利用者と権限・取り込み・生成の管理・技術スタックのプリセット・版とリリースノート・資料の鮮度検査) | [integration-ops.md](docs/spec/integration-ops.md) |
| マーカー (AI への指示・質問。どの設計にも付けられる。画面と MCP が `authoring.markers` を共通に読み書き) | [ui-markers.md](docs/spec/ui-markers.md) |
| キーボード・移動 (画面内の検索・参照元・表の行操作・F6・部品の追加・ダイアログのフォーカス) | [ui-keyboard.md](docs/spec/ui-keyboard.md) |
| ドラッグ・直接操作・一括 (その場編集・複数選択・列の設定・並べ替え・図の操作・ファイルのドロップ・参照の一括付け替え) | [ui-direct-manipulation.md](docs/spec/ui-direct-manipulation.md) |
| 入力の信頼性・見通し (欄の直下の指摘・式の書き間違い・保存の状態・取り消せる削除・処理フローの目次・入力専用モード・操作数の予算) | [ui-input-reliability.md](docs/spec/ui-input-reliability.md) |
| 一覧・探索・見通し (タブ・画面の履歴・パンくず・保存した絞り込み・まとめての操作・CSV / Excel・今日やること) | [ui-lists-navigation.md](docs/spec/ui-lists-navigation.md) |
| 図・可視化 (図の検索・強調・整列・ER のカラム表示・書き出し・基準との差分・つながり図・処理フローの流れ図とシーケンス図) | [ui-diagrams.md](docs/spec/ui-diagrams.md) |
| 編集体験の深掘り (画面デザイナ・処理フローの畳み / 変数 / 囲む / 判定表 / 式の試し実行 / 机上演習・テーブルの型変更の影響・クリップボード履歴) | [ui-editing-depth.md](docs/spec/ui-editing-depth.md) |
| 履歴・比較・共有・書き出し (設計のあゆみ・版を比べる・コミット文 / レビュー依頼文・個人メモ・この設計だけの書き出し・印刷用スタイル) | [ui-history-sharing.md](docs/spec/ui-history-sharing.md) |
| アクセシビリティ・設定・学習・性能 (フォーカスリング・高コントラスト・動きを減らす・ショートカット・ヘルプの検索・長い一覧の窓表示) | [ui-a11y-settings-perf.md](docs/spec/ui-a11y-settings-perf.md) |
| 初めての人が迷いやすいところの改善 (一覧の開き方の案内・「編集を終える」・追加ボタンの名前・衝突の判定と「前回の編集の続き」) | [ui-first-run-ux.md](docs/spec/ui-first-run-ux.md) |
| 画面の言葉の対応表 (設計データの英語の名前を見出しに出さない・成熟度は 下書き / 暫定 / 確定・「プロジェクト」でなく「ワークスペース」。英語の名前が戻ったら落ちる検査) | [ui-terms.md](docs/spec/ui-terms.md) |
| 処理フローの「流れ」表示 (AI が作った複雑な処理を人が読み、細かい仕様を人が書く画面: 入れ子・言葉の条件・確認済み ✓・その場で直す・判定表) | [process-flow-story-view.md](docs/spec/process-flow-story-view.md) |
| 入力補助 (参照の補完・SQL の表名とカラム名・定義へ移動・検索できる選択・ID の候補・工程のおすすめ) | [ui-input-assist.md](docs/spec/ui-input-assist.md) |
| AI 向けの入口 (やりたいこと → 読む資料・使う MCP tool・手順。接続して最初に `designer__get_project_context`。資料は MCP の Resources `harmony://docs/…`・`harmony://spec/…`) | [docs/AI-INDEX.md](docs/AI-INDEX.md) / [llms.txt](llms.txt) / [mcp-design-access.md](docs/spec/mcp-design-access.md) / [ai-recipes.md](docs/spec/ai-recipes.md) / [設計判断の記録](docs/decisions/README.md) / [コードの地図](docs/codemap.md) |
| 完了判定 (回帰テストの trace 照合) | [docs/conventions/completion-gate.md](docs/conventions/completion-gate.md) |
| 進行中の再設計計画と設計者判断 | [docs/plans/redesign-2026-10.md](docs/plans/redesign-2026-10.md) |
| サーバの守り (接続トークン・要求の上限・MCP の権限とプロファイル)・保存前の版・外部更新の検知・ファイルの健全性 | [server-security.md](docs/spec/server-security.md) / [file-backup.md](docs/spec/file-backup.md) / [external-change-detection.md](docs/spec/external-change-detection.md) / [workspace-health.md](docs/spec/workspace-health.md) |

各仕様書の要約・状態は [docs/spec/index.json](docs/spec/index.json) (MCP では `harmony://spec/index`)。大きな仕様書は `harmony://spec/<名前>/sections` で章ごとに読める。

## Project Overview

**Harnize Harmony** (社内呼称: Harmony) — 日本の Web システム開発の設計書 (画面 / 処理フロー / テーブル / 規約 等) を Web 上で WYSIWYG に編集・閲覧するツール。設計書の原本は AI が読みやすい JSON / Markdown で保持し、プログラムはその時点の AI が設計書から推論して生成する。

- **frontend/** — React + Vite + ReactFlow による設計 UI (画面デザインは業務部品デザイナ。旧エディタ GrapesJS / Puck は廃止)
- **backend/** — MCP server + WebSocket bridge + ファイル永続化 + lock / draft 管理 (port 5179)
- **shared/** — frontend / backend 共通の型・定数 (`@harmony/shared`)
- **schemas/v3/** — 設計書の JSON Schema (一次成果物)

## 必ず守ること

1. **schema などの仕様は AI に任されている** (2026-12-10 に利用者が指示。#511 の「設計者の専権」を置き換え)。`schemas/v3/*.json` を変えるかどうか・どこに足すか・欄の形は、AI が最善を選んで決め、利用者に聞かない。決めた理由と選ばなかった案を、PR と仕様書に書く。守ること: 業務の設計で表せるなら、まず既存の欄・拡張機構 (`extensions/<namespace>/*.json`) で表す / テストを通すためだけの schema の拡張はしない / schema を変えたら、仕様書・型・点検・画面・生成の手順までそろえ、独立レビューを通す。詳細: [docs/spec/schema-governance.md](docs/spec/schema-governance.md)
2. **発見した課題は放置しない**。本 PR で対応するのが原則。別 ISSUE 化は「別機能 / 再設計 / 大規模 / 別チーム」のいずれかに明確に該当する場合だけ。フォローアップのさらにフォローアップは user 承認なしに起票しない。「記録だけして後で」は禁止。詳細: [issue-and-pr-policy.md](docs/conventions/issue-and-pr-policy.md)
3. **`main` に直接コミットしない**。`origin/main` からブランチを切る (`feat/issue-<N>-<slug>` / `feat/<topic>` / `fix/<slug>` / `docs/<slug>`)。PR は squash merge、タイトルに ISSUE 番号。複数 ISSUE を閉じるときは 1 行ずつ `Closes #N`。
4. **画面やデータを開いただけで原本を書き換えない** (明示保存モデル)。保存は利用者の操作か AI の明示的な変更だけ。
5. **ユーザー向けテキストはすべて日本語** (UI 文言 / 進捗報告 / commit / PR / ISSUE)。コマンド・URL・エラー原文・固有名詞は原文のまま。
6. **マージは聞かずに行う。確認・報告が複数ある返事は、必ず `/html-qa` で返す。** 完了の定義 (下の「完了の定義」: `npm run check`・関連 E2E・UI は `npm run ui:audit`・回帰 E2E の照合・大規模や spec 絡みは独立レビューの Must-fix 解消) がそろった PR は、**利用者に承認を求めずにマージする** (2026-12-10 に利用者が指示)。マージしたことは短く報告する。完了の定義がそろっていない・方針が決まっていない PR はマージしない。利用者の実機の確認だけが残っているときは、待たずにマージし、「実機は未確認」と課題に書いて報告する (2027-01-02 に利用者が指示)。**この決まりは、下の「html-qa の決まり」の欄の「同意が要る操作 (push・マージ…) も聞く」より優先する** (マージだけ。push・削除・設定の変更などの扱いは、その欄のまま)。スキーマを変えるかどうかは聞かない (項目 1)。チャットに長い報告や選択肢を書かない。チャットは議題名・問いの数・URL の 3 行程度にとどめる。チャットのままでよいのは、利用者が直接聞いた 1 つの質問への短い答えと、1 行の確認だけ ([ai-skills/html-qa/SKILL.md](ai-skills/html-qa/SKILL.md))

## Commands

```bash
npm install            # repo root で 1 回 (npm workspaces。subdir で install しない)
                       # 例外: packages/ai-client は workspaces に入れず自分の lock を持つ (npm run check が中で npm ci する。docs/spec/ai-client.md)
npm run backend        # ターミナル A: backend (port 5179、常駐)
npm run frontend       # ターミナル B: frontend (port 5173)
npm run check          # コミット前の一括検証 (型検査 / 直書き色検査 / 単体テスト)
npm run kill           # 5173 / 5179 を握るプロセスを停止
```

| 用途 | コマンド |
|---|---|
| frontend 単体テスト | `npm run test:unit` |
| backend 単体テスト | `npm run test:backend` |
| shared 単体テスト (frontend / backend 共通の関数) | `npm run test:shared` |
| E2E (Playwright がサーバも起動) | `cd frontend && npx playwright test <spec>` |
| 回帰 E2E の trace 照合 (1 日 1 回か、変更が 2〜3 たまったときに、まとめて 1 回。落ちたらまとめて直し、もう 1 回流す。PR ごとには流さず、触った所に直に当たる E2E だけを流す。項目 6 と completion-gate.md の「回帰の照合」は、このまとめた回で行う) | `node scripts/verify/regression-trace-check.mjs --auto-run` |
| 配布 image が組み立てられるかの確かめ (Docker なし。回帰の全部の照合と一緒に、まとめて流す。Dockerfile・`frontend/vite.config.ts`・`scripts/lib/`・依存を変えた PR でも流す) | `npm run verify:image-build` |
| サンプル JSON の runtime 契約検証 | `cd frontend && npm run validate:samples -- ../examples/<project-id>` |
| 全画面スクリーンショット (dev server が未起動なら自動で起動・終了時に停止) | `npm run ui:shots -- --out .tmp/screenshots/<名前> [--theme dark]` |
| 配色監査 (コントラスト / テーマ不一致。同上。指摘があれば終了コード 1) | `npm run ui:audit` |
| 狭い画面 (タブレット幅 1024 / 768px とスマホ幅 390px) で崩れる画面の検出 (同上。指摘があれば終了コード 1) | `npm run ui:narrow [-- --width 1024,768,390]` |
| 設計の要確認事項の検査 (終了コードで判定。`npm run check` に含まれる。検査の種類ごとのまとめも出る。`--kind <種類>` でその種類だけ・`--since <YYYY-MM-DD>` でその日より後に入った検査を分ける) | `npm run check:design -- examples/<project-id> [--strict] [--info] [--kind <種類>] [--since <日>]` |
| 処理フローの机上演習 (選ぶ道を並べて辿る。MCP の `designer__walk_flow` と同じ) | `npm run walk:flow -- examples/<project-id> <処理フローの id> [--choose 1,else] [--json]` |
| テスト観点表の書き出し (画面入力の境界値・処理の分岐。ID つき。テストコード生成の入力) | `npm run export:tests -- examples/<project-id> --format json` |
| 入力の検証のコードの書き出し (class-validator の DTO と画面の確かめ。[code-generation.md](docs/spec/code-generation.md) 7.2.1) | `npm run export:validation -- examples/<project-id> --out .tmp/validation` |
| 式の名前空間 (`@identity` / `@request` / `@setting` / `@fn`) を読む部品の書き出し (NestJS。[code-generation.md](docs/spec/code-generation.md) 7.2.3) | `npm run export:runtime-context -- examples/<project-id> --out .tmp/runtime-context` |
| 初期データ (汎用定義 seed-data) の書き出し (INSERT 文 / JSON) | `npm run export:seed -- examples/<project-id> [--format sql\|json]` |
| 見た目の決めごと (汎用定義 design-tokens) の書き出し (CSS の変数 / Tailwind の theme。作るコードは色を直書きせずこれで受ける) と、作ったコードの直書きの色を数える ([generic-definition-layer.md](docs/spec/generic-definition-layer.md) 4.2.3) | `npm run export:design-tokens -- examples/<project-id> [--format css\|tailwind] [--out <file>]` / `npm run check:hardcoded-colors -- <dir>` |
| 設計書 HTML の書き出し | `npm run export:doc -- examples/<project-id> --out .tmp/doc.html` |
| 大きなプロジェクトでの性能 (画面 約 300 / 処理フロー 約 150 / テーブル 約 170。回帰には含めない) | `cd frontend && npx playwright test e2e/perf-large-project.spec.ts` (大きなワークスペースは `scripts/dev/make-large-workspace.mjs` が作る) |
| 差分の行のカバレッジ (PR 本文に載せる) / E2E の遅い試験・flake の一覧 | `npm run coverage:changed` / `npm run e2e:report` ([quality-and-performance-tooling.md](docs/conventions/quality-and-performance-tooling.md)) |
| backend の重い読み出しの時間 (規模を増やしたときの確認) | `npx tsx scripts/dev/bench-backend.mts <workspace-dir>` (同上) |
| 初回セットアップ (診断して、足りないものをそろえる。`-- --check` は診断だけ、`-- --sample retail` でサンプルを複製) | `npm run setup` |
| 資料の鮮度検査 (相対リンク・`npm run` の名前・Routing の表と画面の経路・UI 操作リファレンス・スキル表。`npm run check` に含まれる) / スクリーンショットの撮り直し / リリースノート (git の履歴から `docs/release-notes.md`) | `npm run check:docs [-- --info]` / `npm run docs:shots [-- --all]` / `npm run release:notes` |
| スキーマの版の移行 (予行が既定。`--apply` で書く。登録された移行はいまは空) | `npm run migrate:schema -- <workspace-dir> [--apply]` ([schema-migration.md](docs/spec/schema-migration.md)) |
| いまの設計のファイルを、1 回で共通の書き方 (欄の並び・字下げ・改行) にそろえる (予行が既定。`--apply` で書く。意味の同じ JSON のファイルだけ) | `npm run format:design -- <workspace-dir> [--apply]` (MCP からは `designer__format_design_files`。[design-file-format.md](docs/spec/design-file-format.md)) |
| AI (MCP) から: 設計の点検・参照元・改名・テスト観点 | `designer__check_design` (設計を直したら、完了報告の前に呼び error / warning 0 件にする。要確認は、画面か design-check.json で人が理由つきで抑制するもので、AI は黙らせない) / `designer__analyze_design` (影響分析・対応表・未使用・用語ほか。読み取りのみ) / `designer__find_references` (誰が参照しているか) / `designer__rename_entity` (既定は予行、`apply: true` で実行) と `designer__undo_rename` / `designer__replace_references` (参照元を選んで別の設計へ付け替え。既定は予行) と `designer__undo_replace_references` / `designer__get_test_viewpoints` / コード生成のあとは `designer__record_generation` (どの設計からどのファイルを作ったか) → 再生成の前は `designer__check_generation_drift` と `designer__get_regeneration_diff` / レビューの指摘は `designer__add_review_findings` (位置つきのコメント) と `designer__list_review_comments` |

- E2E は自前で起動した backend を再利用すると E2E 用環境変数が効かず失敗する。E2E 実行前は `npm run kill` して Playwright にサーバを起動させる。
- 待ち受けの口は作業フォルダごとに決まる (`scripts/lib/dev-ports.mjs`)。本体の作業ツリーは `5173` / `5179`。linked worktree (harbor のカードの作業フォルダ `.claude/worktrees/…` など) は道から決まる別の口 (20000〜29999) で、E2E・`npm run backend` / `frontend`・`ui:audit` などもその口を使う。`npm run kill` は、自分の作業フォルダの口と、自分の作業フォルダの中のプロセスだけを止める (本体やほかの worktree の回を止めない)。口は `VITE_PORT`・`DESIGNER_MCP_PORT` で上書きできる。`npm run backend` / `frontend` は、起動の前にその口へ接続できるかを確かめ、すでに回が動いていれば、起動せずに案内して止まる (終了コード 1。止めるなら `npm run kill`)。`.mcp.json` の MCP は `5179` (本体の backend) に繋ぐ
- WSL で E2E を流すときは、Windows の VS Code が開発コンテナのポートの転送で `127.0.0.1:5173`・`5179` を握っていることがある (WSL の localhost は Windows に届く)。そのとき Playwright はポートが使用中とみて止まる (照合の `--auto-run` が終わらない。ふつうは 12〜14 分)。Windows 側で `netstat -ano | findstr :5179` を見て、握っているのが `Code.exe` なら、開発コンテナの転送を止めるか、別のネットワーク名前空間 (例: `unshare`) で流す
- AI が検証のために dev server を起動した場合は、作業の終わりに必ず `npm run kill` で止める。

## 配置ルール

| 種別 | 置き場所 |
|---|---|
| スクリーンショット | `.tmp/screenshots/` |
| AI の中間ファイル・レビュー出力 | `.tmp/` (レビューは `.tmp/review-cache/`) |
| ログ | `logs/` |
| ドッグフード用ワークスペース | `workspaces/dogfood-<目的-YYYYMMDD>/` (`data/` は本体専用、使わない) |
| worktree (並行作業が必要な場合のみ) | `.tmp/worktrees/<name>/` (harbor のランナーがカードを開くときの作業フォルダは `.claude/worktrees/<name>/`) |

プロジェクトルート直下に一時ファイルを置かない。

## Architecture

```
AI Agent ──(http://localhost:5179/mcp)──┐
                                        ▼
                                   backend ←──(ws://0.0.0.0:5179)──→ Browser
                                        ▼
                          data/extensions/ (本体、git tracked)
                          workspaces/<id>/ (利用者プロジェクト、gitignored)
```

- active workspace の `harmony.json` の `dataDir` 配下に `screens/` `process-flows/` `tables/` 等の JSON を保存する
- 編集中の作業コピーはサーバ側 `data/.drafts/<wsId>/` に置き、ロックで排他する: [docs/spec/edit-session-draft.md](docs/spec/edit-session-draft.md)
- 上書きされる前の設計ファイルは `<ワークスペース>/.harmony-backups/` に世代で残る (`.harmony-journal/` は複数ファイル操作の復旧用)。編集中の作業の控え (`.edit-sessions/`) と編集の履歴 (`.edit-sessions-history/`) もワークスペースの中に置く。これらはすべて自分の `.gitignore` を持つ (業務アプリの git に載らない。作り方は `backend/src/workDirs.ts` にそろえてある)。backend の外での書き換えはファイル監視で検知して画面へ知らせる
- 設計途中でも保存でき、schema 違反は UI で警告表示する (draft-state): [docs/spec/draft-state-policy.md](docs/spec/draft-state-policy.md)
- ワークスペース: [docs/spec/workspace.md](docs/spec/workspace.md) / 同時並行編集: [docs/spec/workspace-multi.md](docs/spec/workspace-multi.md)

### Routing (実 URL は `/w/:wsId/<path>`。`/workspace/*` と `/ai-settings` のみ top-level)

| Path | 画面 |
|---|---|
| `/` | ダッシュボード (「設計の要確認」パネルあり)。どの画面でも `Ctrl+K` で画面・テーブル・処理フロー等へ飛べる ([quick-open.md](docs/spec/quick-open.md)) |
| `/document` | 設計書 (読み取り専用の紙面。HTML / Word / Excel 保存・印刷。体裁と改訂履歴の設定) |
| `/markers` | マーカー一覧 (全設計の AI への指示・質問。絞り込み・まとめて解決・AI に渡す文のコピー) |
| `/analysis` | 設計の分析 (要確認・影響分析・対応表・整理・運用・進捗・ルール・書き出し) |
| `/operations` | 連携と運用 (レビューと承認・変更の記録・Git・通知・生成の管理・取り込み・利用者と権限・版と更新) |
| `/screen/flow` `/screen/list` | 画面フロー / 画面一覧 |
| `/screen/design/:screenId` `/screen/items/:screenId` | 画面デザイナ / 画面項目 |
| `/table/list` `/table/edit/:tableId` `/table/er` | テーブル一覧 / 編集 / ER 図 (メニューの「データ」のタブ) |
| `/process-flow/list` `/process-flow/edit/:processFlowId` | 処理フロー一覧 / 編集 |
| `/sequence/*` `/view/*` `/view-definition/*` | シーケンス / DB のビュー / ビュー定義 (一覧は「データ」のタブ) |
| `/business-flow/list` `/business-flow/edit/:id` | 業務フロー (スイムレーン) 一覧 / 編集 |
| `/report/list` `/report/edit/:id` | 帳票 一覧 / 編集 |
| `/page-layout/list` `/page-layout/edit/:id` `/gadget/list` | ページレイアウト / ガジェット (一覧は「画面の部品」のタブ) |
| `/generic-definition[/:kind[/:name]]` | 汎用定義 (メッセージ・ドメイン型・状態遷移・初期データ・DB の関数・見た目の決めごと 等 23 種。一覧は「プロジェクトの決まり」のタブ) |
| `/conventions/catalog` `/extensions` `/project/tech-stack` | 規約 / 拡張 / 技術スタック (「プロジェクトの決まり」のタブ) |
| `/workspace/*` | ワークスペースの一覧・選択 (top-level) |
| `/ai-settings` | AI 設定 (top-level) |

URL は `/category/feature[/:id]`。HeaderMenu から到達する画面と個別リソース編集画面はすべてタブで開く (一覧は singleton、編集はリソースごと)。メニューは 14 項目で、似た一覧は「データ」「プロジェクトの決まり」「画面の部品」の 1 項目にまとめ、一覧の画面の上の区分のタブで切り替える (URL・アプリのタブ・Ctrl+K はページごとのまま。定義は `frontend/src/components/menuItems.ts`。[ui-lists-navigation.md](docs/spec/ui-lists-navigation.md))。実装: `frontend/src/components/AppShell.tsx` の `<Routes>`。

### Key Directories

- `frontend/src/styles/tokens.css` — アプリ UI の唯一の色定義 (ライト / ダーク)。画面の CSS に色を直書きしない (`npm run verify:colors` で検査)
- `frontend/src/components/` — 各画面。一覧系 UI は [docs/spec/list-common.md](docs/spec/list-common.md) を先に読む
- `frontend/src/components/screen-layout/` — 業務部品デザイナ (画面デザイン・プロジェクト独自部品の登録 / 編集)。仕様: [docs/spec/screen-layout.md](docs/spec/screen-layout.md) / [docs/spec/layout-components.md](docs/spec/layout-components.md)
- `frontend/src/mcp/mcpBridge.ts` / `backend/src/wsBridge.ts` — ブラウザ ⇄ backend の WebSocket
- `backend/src/tools.ts` — MCP tool 定義
- `shared/src/` — 共通型・定数。変更後は consumer の build が shared を先に build する

## 処理フロー (ProcessFlow) — 一次成果物は JSON Schema

変更順序: 仕様書 [`docs/spec/process-flow-*.md`](docs/spec/README.md) → schema → TypeScript 型 (`frontend/src/types/`) → UI。サンプルは `examples/<project-id>/` に業務アプリ単位で置く。業務設計者向けの使い方: [docs/user-guide/](docs/user-guide/README.md)

## テスト

- Vitest: `frontend/src/**/*.test.ts(x)` / `backend/src/**/*.test.ts` / `shared/src/**/*.test.ts`
- Playwright: `frontend/e2e/**/*.spec.ts` (MCP 連携は `e2e/mcp/`)
- 既存テストを仕様変更なしに書き換えない。UI 文言・構造の意図的な変更に伴うセレクタ追従は可 (commit に明記)
- e2e の失敗は isolation 再実行で flake か実バグかを切り分ける。strict-mode 違反は flake ではない

## 試験の流し方 (利用者の決め・2026-12-30。ほかの文と食い違うときは、この欄を優先する)

- 作業・差し戻しの直し: 流すのは、直した所に関わる試験だけ。全部の試験・広い範囲・同じ試験の繰り返し・長い結合の試験は流さない
- E2E (画面の試験): 無いと困る流れだけにする。画面も絞る。流すのは、課題の「確かめ」に名前で書いたものを最後に 1 回だけ
- 結果の渡し方: 作業は、ツールの出す形 (JUnit・JSON・ログ) で結果をファイルに残し、命令・commit・通った数と落ちた数・置き場を報告に書く
- レビュー: 試験は 1 つも流さない (型・単体も)。作業の結果と差分を読む
- 全部の試験: レビューで指摘が無くなったあと、main へ入れる前に 1 回だけ (窓口が流す。E2E の全部は入れない)。同じ commit で済んでいれば流さない。落ちて直したら、落ちた試験だけを流し直す
- 残り (E2E の全部・長い結合・繰り返し) は、1 日 1 回の定時の試験で見る。main が変わっていなければ流さない。落ちたら 1 つの課題にまとめ、次の束で直す
- このリポジトリの「全部」は `npm run check`。作業の間は、その中の関わる分 (型検査・触ったファイルの単体の試験) だけを流す。画面を変えたときの `npm run ui:audit` は、触った画面だけを最後に 1 回。回帰 E2E の照合は定時に流す

## 完了の定義

- 触った所の試験と、名前で書いた E2E が通る / UI 変更は、触った画面の `npm run ui:audit` で両テーマ 0 件 / `npm run check` は、レビューのあと、マージの前に 1 回だけ (「試験の流し方」の欄)
- 大規模変更・spec 絡みは別セッションで独立レビューを行い、Must-fix を解消してから merge
- 機能は「設計者が UI で実際に使える」まで到達して完了 (schema / validator だけでは未完了)

<!-- html-qa:begin (html-qa が入れた欄。init・update・note で書き換わる。直すなら欄の外に書く) -->
## html-qa の決まり

このプロジェクトは html-qa (AI から人への説明・質問・報告を、ブラウザで読んで答える HTML にする) を使う。手順は `ai-skills/html-qa/SKILL.md`。

- **利用者にコマンドの実行を頼まない。** ハブへの接続 (`node ai-skills/html-qa/html-qa.mjs pair`) のように承認で守られている操作は、AI が実行する。出たコードと、ハブの画面の URL を利用者に見せ、「承認」のボタンだけ押してもらう。承認そのものは AI が押さない
- 報告の「あなたの操作が要ること」には、承認と、画面での選択だけを書く。コマンドを並べて頼まない。AI が実行しない操作 (sudo・管理者の操作・ハブのコンテナの起動) を頼むときは、理由を添える
- **html-qa の問題は、利用者に聞く前に、まずログを読む。** ログを読むのは AI の役目 (`node ai-skills/html-qa/html-qa.mjs log 300`。絞り込みは `--q WARN` など)。分類と調べ方は SKILL.md の「問題が起きたとき」
- **利用者に文字を打たせない。** 決めてほしいこと・確かめたいことは、チャットで聞かず、選択肢 (勧める案に印) を並べた質問を html-qa に出して、ボタンで答えてもらう。チャットには、短い報告と議題の URL だけを書く。「よければ OK と言ってください」のように、チャットの一言を求めない。これは harbor の無いプロジェクトの形。harbor から頼まれた作業のセッションは、html-qa でなく harbor (`report ask`) に聞く (`report ask` が使えないときは html-qa)
- **同意が要る操作 (push・マージ・削除・設定の変更など) は、harbor のあるプロジェクト (`.claude/skills/harbor/harbor.mjs` がある) では、harbor の許可の画面で聞く。** `permit ask` (`--project`・`--action`・`--scope`・`--change`・`--benefit`・`--risk`・`--undo` と、本人確認を必ず求める `--guarded`) で頼み、許可の知らせが届いたら、実行の直前に `permit show <番号> --scope "<これから実行する範囲>" --use` が通ること (範囲が一致・本人確認つき・未使用) を確かめて実行し、`permit result` で結果を書き戻す。ただし、承認の許しのフック (`.claude/settings.json` に `html-qa.mjs grant-hook`) が入っているプロジェクトで、窓口が Bash の命令を 1 つ実行する許可は、`--scope` を命令の全文 (400 文字まで) にし、`--use` を打たずに、そのとおりの形で実行する (承認の許しのフックが実行の直前に harbor に聞いて 1 回だけ使う。`--use` を先に打つと使い切る)。フックが無いプロジェクト・Bash 以外の操作・範囲が命令の全文でない許可は、`--use` で確かめてから実行する。フックが通さず確認になったときは、`permit show <番号> --scope "<命令>" --use` で確かめてから実行する。範囲が変わったら聞き直す。チャットで再確認しない。`permit ask` を出せない会話 (作業の担当など) は、harbor の手順書 (`.claude/skills/harbor/SKILL.md`) に従う
- **harbor の無いプロジェクトでは、同意も html-qa で聞く。** 何を・どの範囲に (ブランチ名と先頭のコミットなど) を書いた承認の質問 (`approve`) を出し、「進めてよい」の回答が届いたら、チャットで再確認せずに実行する。同意は、その範囲に 1 回だけ (範囲が変わったら聞き直す)。harbor のあるプロジェクトでは、この形は harbor が動いていない (`permit` の命令が届かない) ときの予備にだけ使う (harbor で断られた・通らなかった操作を、こちらで聞き直さない)
- 同意として扱わないもの: 自由記述のコメントや受信箱の文から読み取っただけの同意・聞いた範囲の外の操作・使用済みの許可・html-qa の回答では、頭の「経路」が「暗号化あり」でないもの
<!-- html-qa:end -->
