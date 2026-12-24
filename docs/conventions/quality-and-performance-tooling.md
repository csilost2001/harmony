# 品質・性能の検査と道具 (改善提案 第 2 弾, #1496)

`npm run check` に入っている検査と、必要なときに手で回す道具の一覧。数値の根拠 (なぜその値か) は各スクリプトの冒頭コメントにある。

## `npm run check` に入っている検査

| 検査 | スクリプト | 見るもの |
|---|---|---|
| ビルドサイズの予算 | `scripts/verify/bundle-budget.mjs` | 最初に読む JS (入口) 850 kB 以下 / 他の 1 チャンク 400 kB 以下。実測 (2026-12-01): 入口 約 500 kB / 最大のチャンク 約 330 kB (処理フローの共通の処理 `processFlow-*.js`) / 全体 約 3.7 MB・133 個。図のライブラリ (@xyflow/react と、それだけが使う依存) は `frontend/vite.config.ts` で自分のチャンク (`diagram-lib`。約 175 kB) に分け、画像の書き出しのライブラリ (html2canvas。約 200 kB) は、書き出すときに初めて読む (`frontend/src/utils/diagramExport.ts` の動的 import)。分ける前は、この 2 つが、図を使う画面の共通のコードと同じチャンクに入って 398 kB あり、予算まで 2 kB だった (いまは、共通のコードは約 34 kB)。React などの共通の依存は巻き込まない設定にして、最初の読み込みには入れない。ライブラリだけが使う依存は、分ける対象に全部並べる (1 つでも外に残ると、チャンクどうしが互いに読み合う形になり、読む順によって実行時に落ちる)。画面は `frontend/src/routing/lazyViews.ts` 経由で遅延読み込みする。画面を静的に import し直すと入口が膨らんで失敗する。`@harmony/shared` は `package.json` の `"sideEffects": false` で、使わない関数が入口に入らない (これを外すと、shared に足した書き出し・取り込み・図などが、すべて入口に入る: 実測 709 kB → 885 kB)。shared に、import しただけで実行される処理 (登録・設定の書き換え) を足すときは、この前提を崩さないこと |
| 資料の鮮度検査 | `scripts/verify/docs-freshness.mjs` (`npm run check:docs`) | 資料の相対リンク・`npm run` の名前・AGENTS.md の Routing の表と画面の経路 (両方向)・UI 操作リファレンスの対象画面 / ルート / スクリーンショット・CLAUDE.md のスキル表・AI 向けの手引き (AI-INDEX.md・ai-recipes.md・mcp-design-access.md) と MCP の道具 (両方向: 手引きの無い道具の名前・どの手引きにも名前の出ない道具) を、実物と突き合わせる。知らせ (`-- --info`): 資料のない画面・古いスクリーンショット (`npm run docs:shots` で撮り直す)・索引にない仕様書。画面を足したら、Routing の表と UI 操作リファレンスを足す |
| スキーマと型の食い違い | `scripts/verify/types-drift.mjs` | `schemas/v3` の `$defs` と、手書きの `frontend/src/types/v3` の interface の項目名の差。既存の差は `types-drift.baseline.json`。新しい差は失敗。スキーマは設計者の専権なので、直すのは型の側 |
| フォーカス輪郭の検査 | `scripts/verify/no-new-outline-none.mjs` | キーボードのフォーカスの輪郭を消す宣言 (`outline: none` / `0`) を、ファイルごとに baseline (`no-new-outline-none.baseline.json`) より増やさない。新しい部品は、共通のフォーカスリング (`styles/a11y.css`) に任せる。消すなら、同じ規則に代わりの見た目 (box-shadow・border-color) を書き、`-- --update` で baseline を更新 |
| E2E の無条件 skip | `scripts/verify/no-unconditional-e2e-skip.mjs` | 題名だけの常時 skip (`test.skip("題名", …)` / `test.describe.skip` / `test.fixme`) を失敗にする。条件つきの skip は可 |
| 型検査の抑止 | `scripts/verify/no-type-suppression.mjs` | テスト以外の `@ts-nocheck` / `@ts-ignore` / `@ts-expect-error` を失敗にする |
| 秘密の混入の検査 | `scripts/verify/no-secrets.mjs` | git が管理するファイルに、API キー (AWS・GitHub・Anthropic・OpenAI・Slack・Google)・秘密鍵・JWT の形の文字列がないか。試験・検査自身は除く。見つけても全文は出さない |
| コードの衛生の検査 | `scripts/verify/hygiene.mjs` | git に入れてはいけないもの (node_modules・絶対の道のリンク) を見つける。予算で守る: 理由 (`-- 理由`) のない `eslint-disable` (39 件まで)・backend の `console.*` 直書き (48 件まで。ログは `serverLog` 経由)・1500 行を超える既存ファイル (いまの行数より増やさない)。`.only(` と、`TODO(#番号)` でない TODO / FIXME は 0 件。数を下げたら、予算も下げる (`--print` でいまの数) |
| frontend lint | `scripts/verify/check.mjs` | ESLint の警告は 0 件 (`--max-warnings 0`。#1611 で 18 件を直した)。増えたら、その場で直す |
| Dockerfile の検査 | `scripts/verify/dockerfile-check.mjs` | 配布 image を作らずに分かる誤り: 実行の段が root のまま・HEALTHCHECK が無い・土台の Node の版が engines と違う / `latest`・COPY の元が無い / `.dockerignore` で除かれている・URL からの ADD・秘密らしい ENV。実際に image を作って動かす確認は `scripts/smoke-harmony-image.sh` (host で) |
| 配布 image の組み立ての検査 | `scripts/verify/image-build.mjs --static` | 組み立ての段で COPY していないファイルを読む import (リポジトリの中では動くのに、image が組み立てられなくなる)。通しの確かめは `npm run verify:image-build` (Docker なしで、COPY の対象だけを並べて組み立て、起動して `/health`・画面・MCP が返るかまで見る。1〜3 分)。回帰の全部の照合と一緒に流す |
| shared 単体テスト | `cd shared && npx vitest run` (`npm run test:shared`) | frontend / backend 共通の純粋な関数 (設計の検査・図・DDL ほか) の試験。src を直接読む (ビルドした dist ではない)。#1611 で用意した。shared の関数の試験は、ここに置く |
| html-qa の試験 | `node --test scripts/dev/html-qa-markers.test.mjs` | 回答を設計のマーカーにする変換 (Harmony 専用)。html-qa の本体 (ハブ・クライアント) の試験は csilost2001/html-qa の `npm test` (#1608) |
| 検査スクリプトの試験 | `scripts/verify/test.mjs` | `check-design.mjs` ほか、検査スクリプト自身の試験 (4 秒)。以前は `npm run check` に入っておらず、仕様の変更に追従していない試験が見つからなかった |

## 手で回す道具

| 用途 | コマンド |
|---|---|
| 差分の行のカバレッジ (PR 本文に載せる) | `npm run coverage:changed` (全体の割合も見るときは `npm run coverage`) |
| E2E の遅い試験・flake の一覧と履歴 | `(cd frontend && HARMONY_E2E_RETRIES=1 npx playwright test) && npm run e2e:report` |
| 遅い単体試験 (vitest。shared・frontend・backend) の上位の一覧 (試験 1 件ごと・ファイルごと) | `npm run test:slow [-- --top 40] [-- --only backend,shared] [-- --no-run]` (`scripts/verify/test-slow.mjs`。3 つの vitest を `--reporter=json` で流す (約 1 分)。結果は `.tmp/test-slow/` の JSON (`summary.json` と `<workspace>.json`)。`--no-run` は前回の結果から出し直す。`check` には含めない。時間は並べて流した中の経過なので、傾向を見る目安) |
| 依存の健全性 (脆弱性・ライセンス・ロックの整合・未使用・古さ・Node の版) | `npm run check:deps` (`scripts/dev/deps-report.mjs`。ネットワークを使うので `check` には含めない。high 以上の脆弱性は 0 件が予算。`-- audit license` のように絞れる) |
| 単体試験を複数のタイムゾーンで (時刻・日付に依存する試験とコードを見つける) | `npm run test:tz [-- --only backend\|frontend] [-- --tz UTC,Asia/Tokyo]` (`scripts/verify/tz-check.mjs`。UTC・日本・夏時間のある地域・日付が最も先の地域の 4 つ。単体試験を 4 回動かすので約 4 分。`check` には含めない。日付・時刻を扱う変更のあとと、リリースの前に) |
| MCP tool の契約 (名前・必須の引数・引数の型) の記録の更新 | `cd backend && UPDATE_TOOL_CONTRACT=1 npx vitest run src/mcpRobustness.test.ts` (下の「MCP tool の頑丈さ」) |
| `.tmp/` の掃除 (作り直せるものだけ: E2E の試験用のワークスペース・カバレッジ・ビルドの確認・撮影用のワークスペース・性能の確認用) | `npm run clean:tmp` (消すものと大きさを出すだけ) / `npm run clean:tmp -- --apply` (消す。`--screenshots` で `.tmp/screenshots` も)。html-qa の議題と回答・レビューの出力・worktree は消さない。E2E・dev server が動いていないときに。回帰 E2E (`regression-trace-check --auto-run`) は、通ったら `.tmp/e2e-workspaces` を自動で消す (`--keep-workspaces` で残す) |
| E2E の並列数 | `HARMONY_E2E_WORKERS=<n>` (既定 2) |
| 他のブラウザ (任意。`@smoke` のみ) | `cd frontend && npm run e2e:cross-browser` (Firefox / WebKit のシステムライブラリが要る) |
| 規模を変えた性能 (回帰には含めない) | `npx playwright test e2e/perf-scale.spec.ts` / `e2e/perf-large-project.spec.ts` |
| backend の重い読み出しの時間 | `node scripts/dev/make-large-workspace.mjs examples/retail .tmp/perf/retail-x100 100` → `npx tsx scripts/dev/bench-backend.mts .tmp/perf/retail-x100` |
| スキーマの版の移行 | `npm run migrate:schema -- <workspace-dir> [--apply]` (`scripts/migrate-schema.mts`。top-level await を使うので `.mts`) |

## 実測の記録 (2026-12-01。#1611)

次に測り直すときの、比べる元。開発コンテナ (WSL2・Node 26) で測った。

| 測ったもの | 値 | 測り方 |
|---|---|---|
| `npm run check` の全体 | 約 2 分 30 秒 (27 工程) | `npm run check` の表の「秒」の合計 |
| うち重い工程 | frontend 型検査 39 秒 / frontend 単体テスト 37 秒 (4442 件) / frontend lint 35 秒 / backend 単体テスト 12 秒 (1993 件) / 検査スクリプトの試験 9 秒 (216 件) / backend 型検査 5 秒 | 同上。この 6 工程で全体の 9 割 |
| 回帰 E2E | 約 8 分 (532 件。通過 531・skip 1) | `node scripts/verify/regression-trace-check.mjs --auto-run` |
| E2E 全体 | 約 16 分 (649 件。並列 2) | `cd frontend && npx playwright test` |
| 本番ビルド | 入口 503 kB / 最大のチャンク 332 kB (処理フローの共通の処理) / 図のライブラリ 約 175 kB / 画像の書き出しのライブラリ 約 200 kB (書き出すときだけ) / 図の画面の共通のコード 34 kB / 全体 3.7 MB・133 個 | `node scripts/verify/bundle-budget.mjs` |
| 最初の画面で読む JS | 23 個。図のライブラリは読まない (画面フロー・ER 図を開いたときに読む)。画像の書き出しのライブラリは、図を開いても読まず、PNG を書き出したときに読む | 本番ビルドを backend から配り (`HARMONY_STATIC_DIR`)、ブラウザで開いて確かめた |
| backend の起動 | 約 0.5 秒 (接続を受けられるまで。ワークスペース固定・retail) | `/health` の `startupMs` |
| 大きなプロジェクト (画面 約 300・処理フロー 約 150・テーブル 約 170) で、画面を開いたときの backend への問い合わせ | ダッシュボード 56 回 / 画面一覧 25 / テーブル一覧 24 / 処理フロー一覧 30 / ER 図 21 / 設計書 13 / 画面デザイナ 33 / 画面項目 60 / 処理フロー編集 65 / テーブル編集 36 (どれも、設計の数に比例しない) | `cd frontend && npx playwright test e2e/perf-large-project.spec.ts` (19 件通過) |
| `designer__get_project_context` (上と同じ規模) | 約 1.5 秒 (点検と直近の変更の走査を含む) | 第 2 弾のレビューでの実測 |

## MCP tool の頑丈さ (契約・空のワークスペース・壊れた設計・文字の往復)

`backend/src/mcpRobustness.test.ts` (backend の単体試験に含まれる) が、全部の tool を実際に呼んで確かめる。

- **契約**: tool の名前・必須の引数・引数の型・選べる値 (enum)・入れ子の形を `backend/src/mcpToolContract.baseline.json` に記録している。外の業務プロジェクトが MCP だけで使っているので、**壊す向きの変更** (tool が消えた・必須が増えた・引数が消えた・受ける型が減った・選べる値が減った・自由だった引数に型や選べる値が付いた・型が anyOf / oneOf の組み合わせに変わった・入れ子の形が変わった) は試験が失敗する。意図した変更なら、先に廃止予定 (`deprecated`) で知らせる。**足す向きの変更** (新しい tool・任意の引数・必須が減った・受ける型や選べる値が増えた) は、記録が古いことだけを知らせるので、上のコマンドで記録を更新して差分をレビューに出す。記録の更新でも、壊す変更があれば失敗する (確かめたうえで通すときだけ `ALLOW_BREAKING_TOOL_CONTRACT=1` を足す)
- **空のワークスペース・存在しない id**: 全部の tool を最小の引数で呼び、プログラムの誤りの文 (`Cannot read properties of …`・`is not iterable` など) で失敗しないこと。業務の言葉の失敗 (「見つかりません」) はよい
- **壊れた設計**: 設計のファイルが JSON として壊れている・一覧であるはずの項目が文字や null になっている、のどちらでも、読み取りの tool が落ちないこと。落ちないだけで崩れは隠さない (点検は違反として知らせ、1 件を読む tool は原本のまま返し、ファイルは書き換えない)。読む側は、`shared/src/sanitizeDesign.ts` で写しを読める形にそろえてから歩く (点検・設計書の入力と、流れの文章・分岐の分析・DDL・ER 図・一覧)
- **日本語・絵文字・長い文字**: 異体字・結合した絵文字・半角カナ・制御文字・1 万文字の説明を保存して読み直し、同じ文字が返ること (検索・DDL のコメントも)

新しい tool を足したら、この試験が自動で対象にする (呼ばない tool は、外へ問い合わせるものとワークスペースを切り替えるものだけ。試験の `SKIP`)。

## RPC の名前の台帳

ブラウザと backend の RPC メソッド名は `shared/src/rpcMethods.ts` に集約している。`mcpBridge.request` の第 1 引数は `RpcMethod` 型で、台帳に無い名前は型エラーになる。`backend/src/rpcMethods.test.ts` が、台帳と backend の実装の突き合わせを検査する。新しい RPC は、台帳 → backend → frontend の順に足す。

## backend の使い回し (キャッシュ)

- `backend/src/fileMemo.ts` — ファイルの stat (サイズ・更新時刻) の印が変わらない間、読み出し結果を使い回す。
- `resolveDataRoot` — stat の印で結果を使い回す (以前は呼び出しごとに探索して O(n²))。
- `backend/src/prewarm.ts` — ワークスペースを開いた直後に、重い読み出しを裏で温める (`wsBridge.ts` の `schedulePrewarm`。ワークスペースごとにプロセスで 1 回。`HARMONY_NO_PREWARM=1` で無効にできる)。
- `schemaIssues.ts` / `workspaceHealth.ts` — ファイルごとに `fileMemo` で、変わったファイルだけ再検査する。全体は `dataSignature` (`memoizeBySignature`) で、何も変わらないあいだは丸ごと使い回す。結果が別のファイルにも依存するもの (旧形式の画面 = 旧デザイン・画面項目・`harmony.json` の登録簿) は、依存先も印に渡す。`fileMemo` は削除されたファイルの項目を上限 (20,000 件) まで残す (上限を超えると古いものから捨てる)
- ブラウザ側の `frontend/src/utils/sharedInflight.ts` — 同じ RPC が同時に飛んだら 1 回にまとめる (結果は `structuredClone` して渡す)。読み出し以外の RPC の成功後と、サーバーの変更通知 (broadcast) の受信時は、`mcpBridge` が全部を `invalidateAllInflight` する (改名・削除・MCP 経由の変更のあとに、変更前の進行中の読み出しへ相乗りさせない。結線は `mcp/mcpBridge.inflight.test.ts` が、読み出しかどうかの分類 (名前の接頭辞の規則 `isReadOnlyRpc`) は、書き込みを表す名前の RPC が読み出し扱いにならないことを台帳に対して検査する)。

## 測って「要らない」と判断したもの

| 案 | 測った結果 | 判断 |
|---|---|---|
| backend の worker thread 化 | 重い読み出し中のイベントループの最大停止が 75〜120 ms | 不要 |
| 一覧の仮想スクロール | 1,500 行で 2.3 秒 | 不要 (再測定は perf-scale) |
| ディスクキャッシュ | prewarm + 使い回しで足りる | 不要 |

規模がさらに大きくなったら、`bench-backend.mts` で測り直してから判断する。

## 配布後の古いタブ

画面のチャンクはハッシュつきで、配布側 (`backend/src/staticAssets.ts`) は `assets/` (Vite)・`_astro/` 直下を `Cache-Control: immutable` で返し (index.html は `no-cache`)、存在しない拡張子つきのパスは 404 にする。更新のあと、開いたままのタブで古いチャンクが取れなかったときは、`utils/preloadErrorReload.ts` (`vite:preloadError`) が 1 回だけ再読み込みする (10 秒以内に再読み込み済みなら、通常のエラー画面)。

## 循環 import の注意

`mcpBridge` ⇄ `codexClient` は循環している。新しい import は既存の import 行の**後ろ**に足す (`importCycle.test.ts` が検査する)。
