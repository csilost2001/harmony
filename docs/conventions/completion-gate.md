# 完了判定 / merge gate 規約

#1299 Round 12-14 で発生した「full regression に 8 fail 残ったまま merge-ready 判定」
「単一 spec の strict-mode 違反を isolation pass = flake と誤判定」事故を受け、
private memory ベースの判定ルールを repo tracked な規約に昇格したもの (#1346 case A/B)。

全 AI orchestrator (Claude Code / Codex / Antigravity) は本規約に従う。

## 1. 原則 — 「full suite に failure が残ったまま完了報告しない」

PR を merge 可と判定する前に、以下のいずれかを満たさなければならない:

- (a) `npm run test:e2e:regression` が **全 pass**
- (b) 残 fail が `scripts/verify/regression-trace-check.mjs` で **全件 trace 済または flake 確認済** と判定される (exit 0)

(a)(b) のどちらでもないまま「merge-ready」と申告するのは禁止。第 3 の選択肢
(「次セッションで対応」「memory にメモ」「PR description に将来課題として記録」等)
は鉄則 0 違反であり、本規約でも明示的に禁止する。

## 2. trace 済の定義

failed spec を「trace 済」と判定するには、以下のいずれか:

- **OPEN ISSUE が、その spec の落ちることを書いている** (`<spec>:<行>` がある・title に spec の名前がある・spec の名前と同じ行に「落ちる」「失敗」「揺れ」などがある)。通す試験の一覧に名前が出ているだけの課題は数えない
  - 例: ISSUE #1342 が `e2e/presence-list.spec.ts:110` の trace を引き受けている
  - 機械検証は `gh issue list --state open --search "<spec-basename>"` + client side で
    title/body に spec path を実際含むものへ絞り込む (search index の noisy match を除去)
- **本 PR で実装される fix で同時に該当 fail が解消される** (= 本 PR description に
  `Closes #N` で trace されている)

CLOSED ISSUE は trace と認めない。**鉄則 0 違反防止** で、closed ISSUE への
申し送りコメントは誰も読まないため (memory `feedback_closed_issue_note_not_trace.md`)。

## 2.5 動いていない実行を通さない — skip の割合 (#1611)

E2E の skip の大半 (158 か所のうち 138) は「backend 未起動なら skip」の条件つき。backend が起動に失敗すると、E2E の大半が skip になり、**失敗 0 件のまま通ってしまう**。
`regression-trace-check.mjs` は、失敗が無くても、次のときは exit 1 にする (実行の内訳 `通過 / skip / 失敗` を 1 行出す)。

- 1 件も通っていない (全部 skip・対象なし)
- skip が全体の 3 割を超える (`--max-skipped-ratio <0〜1>` で変えられる)

そうなったら、`npm run kill` のあとにもう一度実行する (自前で起動した backend が残っていると、Playwright が E2E 用の設定で起動できない)。

## 3. flake 判定の厳格化 — isolation 3x pass 証跡必須 (#1346 case C)

「isolation pass = flake」と判定するには、以下を満たすこと:

1. spec を **isolation で 3 回連続 pass** させた証跡 JSON が
   `frontend/test-results/isolation-<sanitized>.json` に存在
2. 証跡の `runs` 配列の **末尾 3 件** が `{ "status": "passed", ... }` である
3. その間に locator が **strict-mode violation** を起こす可能性が無いことを human
   または別 AI が確認済 (本規約 §4 参照)

`runs` は累積記録 (前段に failed run があっても末尾 3 連続 pass で確定 OK)。証跡は
`--auto-isolation-rerun` flag で `regression-trace-check.mjs` に自動生成させても良い。

### Strict-mode 違反は flake 扱い禁止

以下に該当する spec は、**isolation で何度 pass しても flake と判定しない**:

- `getByText` / `getByRole` / `getByLabel` 等で **同名要素が複数描画され得る画面** を
  scope 指定なしで叩いている
- `.first()` / `.last()` / `.locator(...).filter(...)` / scope 限定の `getByTestId`
  のいずれも付与されていない

このような spec は **isolation pass / full-run fail のばらつき** が「先行 test の状態
残留 + 並列実行 race」ではなく **locator 設計バグ** に由来する可能性が高く、
isolation pass を flake 根拠にすると次の round で必ず再現する (Round 12 の
`presence-list:110` 事故そのもの)。`.first()` 等の付与または scope 修正を行い、
別 ISSUE で trace する。

参考 memory: `feedback_e2e_flake_isolation_vs_full_run.md` の補強事項。

## 4. orchestrator の機械チェック手順

PR を merge 可と判定する前に、orchestrator が必ず実行:

```bash
# 推奨: --auto-run (npm banner を介さず playwright を直接 spawn するため shell redirect 不要)
node scripts/verify/regression-trace-check.mjs --auto-run
#   flake 主張ありの場合:
node scripts/verify/regression-trace-check.mjs --auto-run \
  --flake e2e/folder-picker.spec.ts \
  --auto-isolation-rerun

# 別法: 既に regression を走らせて results.json を持っている場合
#   ※ `npm run` は banner を stdout に出す。shell redirect で file 化する時は `--silent` 必須
npm run --silent test:e2e:regression:json > .tmp/regression-results.json || true
node scripts/verify/regression-trace-check.mjs .tmp/regression-results.json
```

- exit 0 → 全 fail trace 済 / flake 確認済 → merge 可
- exit 1 → trace なし fail 残存 → **merge 不可**。trace ISSUE を起票するか、本 PR で fail を解消する
- exit 2 → 入力 / 設定エラー → 原因究明して再走、未解消で merge 不可
- `--auto-run` は、失敗した試験の trace を残す (`HARMONY_E2E_TRACE=failure` で走らせ、`playwright.config.ts` が `retain-on-failure` にする)。全試験で記録するので、所要時間を抑えるため画面の連続写真 (screenshots) と sources は省き、DOM の写し・操作・console・通信だけを記録する
  - flake の確かめの単独の実行が `frontend/test-results/` を消す前に、`.tmp/regression-traces/<時刻>/<spec>_<行>-<n>.zip` へ写し、出力 (`--json` では `traces`) に場所を出す (`npx playwright show-trace <zip>` で開く)
  - 写しは新しい照合の 5 回分だけ残し、古いものは照合のたびに消す。全部消すときは `.tmp/regression-traces/` を消してよい
  - 全件のときだけ揺れる試験は、この trace で元を調べる (#1698)

### 1 日 1 回の照合の台本 (#1850)

定時の照合は、`npm run verify:regression-daily` (`node scripts/verify/daily-regression.mjs`) を 1 行で呼ぶ。タイマー (cron・systemd タイマー・クラウドの定時実行) への登録は、この台本の外で決める。

- `git fetch origin main` のあと、`origin/main` の commit を、前回流した commit と比べる。同じなら流さず、「変わっていないので流さなかった」(`skipped-unchanged`) と残して終わる (`--force` で流す)
- この作業フォルダの HEAD が `origin/main` と違えば流さない (`skipped-head-mismatch`)。`--ff` を付けると、作業ツリーがきれいなときだけ fast-forward で進めてから流す。**仮の決め**: 台本は勝手にブランチを切り替えない。定時の照合は、main を置いた専用の作業フォルダで流す
- 流す前と後に、この作業フォルダの口のプロセスだけを止める (`scripts/kill-ports.mjs`。ほかの作業フォルダの回は止めない)
- 最長 60 分 (`--timeout-min` で変える) で打ち切る。子のプロセスの組ごと止め、`timed-out` と残す
- 結果は `logs/daily-regression/latest.json` (最新の 1 か所) と `logs/daily-regression/<日時>.json` (履歴) に書く。中身は、状態 (`passed` / `failed` / `timed-out` / `skipped-unchanged` / `skipped-head-mismatch` / `error`)・流した日時 (`ranAt` / `finishedAt`)・対象の commit (`commit` / `mainCommit`)・通った件数 (`passed`)・落ちた件数と試験の名前 (`failed` / `failedTests`)・打ち切りの有無 (`timedOut`)・前回照合を終えた commit (`lastRunCommit`)・最後に流した回の結果 (`lastRun`: 状態・日時・commit・通った数・落ちた数と試験の名前。流さなかった回も引き継ぐ)。Playwright の JSON は `logs/daily-regression/playwright-report.json`
- 打ち切った回・結果を読めなかった回 (`timed-out` / `error`。環境の問題のことが多い) は `lastRunCommit` を進めない (main が変わらなくても、次の日に流し直す)。落ちた回 (`failed`) は進める (同じ commit で流し直しても同じなので)
- 終了コードは、通ったときと、流さなかった (変わっていない) うえで前回流した回が通っていたときが 0、それ以外が 1 (落ちたままの main は、流さない日も 1 で、`latest.json` の `lastRun` と `message` に前回の結果が残る)
- 判定 (main が変わったか・打ち切り・結果の書き出し) は `scripts/verify/daily-regression.test.mjs` が、流す部分を差し替えて確かめる (`npm run check` に含まれる)

## 5. private memory との関係

本規約は以下の 3 件の private memory を repo tracked 化したもの:

- `feedback_orchestrator_completion_gate.md` (HEAD 実走 / 自己申告で完了判定しない)
- `feedback_completion_blocker_weak_assertions.md` (skip 追加 / 弱 assertion を解消と数えない)
- `feedback_derived_issue_state_cross_check.md` (派生 ISSUE state の機械照合)

private memory は per-user / per-machine のため、Codex / Antigravity / 他セッションから
強制不能。本規約 + `scripts/verify/regression-trace-check.mjs` が共通の機械化された
gate として機能する。

## 6. 関連

- 親 ISSUE: #1346 (本規約の起源)
- 元 review: https://github.com/csilost2001/harmony/issues/1299#issuecomment-4540425126
- script: `scripts/verify/regression-trace-check.mjs`
- script test: `scripts/verify/test.mjs`
- AGENTS.md §「regression suite ↔ trace ISSUE 機械照合 gate (#1346)」
