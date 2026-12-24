---
description: "画面の言葉の対応表 (設計データの英語の名前 → 画面の名前。成熟度・画面の種別・処理フローの種別・契機・ページレイアウト・ビュー定義・汎用定義の種類・ワークスペース・編集画面の欄)。英語の名前は欄の「?」で見せる。英語の名前が戻ったら落ちる検査・まだ直していない画面の設計の一覧・「基本だけ / すべて」"
status: current
category: ui
---

# 画面の言葉の対応表

画面の見出し・選択肢・列名・ボタン名に、設計データの英語の名前 (`draft` / `provisional` / `committed`、`region`、`kind`、`runIf` など) を出さず、どの画面でも同じ日本語の名前にそろえるための表 (課題 [#1785](https://github.com/csilost2001/harmony/issues/1785) の条件 3・4、[#1766](https://github.com/csilost2001/harmony/issues/1766) の条件 1・2。もとの報告は [使いやすさの見直し](../reports/ui-simplification-2026-12.md) の問題 6・案 5・案 6)。

- **変えるのは画面に出す名前だけ。** 原本の値 (JSON の `maturity: "draft"` など)・スキーマ・AI (MCP) の tool の名前と説明は、設計データの名前のまま
- 知らない値 (拡張で足した種類など) は、原本の値をそのまま出す (消さず・隠さない)
- 名前の表は 1 か所に置き、画面と設計書 (HTML・Word・Excel) が同じ表を引く。表を写さない
- **設計データの名前が要る人には、欄の「?」で見せる。** 欄の名前の後ろに小さな「?」(`<KeyName>runIf</KeyName>`。`components/common/KeyName.tsx`) を置き、ポインタを合わせると「設計データの名前: runIf」と出る。見出しの文字には英語を出さない (以前は「条件実行 (runIf)」のように括弧で添えていた。#1766 で「?」に移した)。表の列の見出しは、`title="設計データの名前: …"` で同じことをする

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

画面フローの編集 (ワークスペース名の変更・読み込み中・取り込みの失敗)・ER 図の既定の名前・規約カタログ (「ワークスペース全体の既定値にする」)・汎用定義 (外部システムの目録)・契機「その他」の説明も「ワークスペース」にそろえた (#1766)。

**そのままの名前**: メニューで決めた名前 (「プロジェクトの決まり」など。`frontend/src/components/menuItems.ts`) は変えない。画面デザイナの「プロジェクト独自部品」は、画面の設計を 1 つにする弾 ([#1768](https://github.com/csilost2001/harmony/issues/1768)) で「独自部品」にした (説明の文は「このワークスペース専用の部品」。下の 3)。

### 1.5 編集画面の欄 (#1766)

見出しは日本語だけにし、設計データの名前は「?」へ移した。主なもの:

| 画面 | 今までの見出し → 画面の名前 (「?」で出る設計データの名前) |
|---|---|
| 処理フローの区画の見出し | `Blocks` / `Flow` / `Inspector` (小さな英語の見出し) → 消した (日本語の「ブロック」「○○ の処理」「詳細」だけ)。`13 steps / 4 inputs / 3 outputs` → 「工程 13・入力 4・出力 3」 |
| 処理フローの工程のカード | 条件実行 (runIf) → 条件実行 (`runIf`)・結果変数名 (outputBinding) → 結果変数名 (`outputBinding`)・引数マッピング (argumentMapping、…) → 引数の受け渡し (`argumentMapping`)・コンポーネント参照 (componentRef) → 呼ぶコンポーネント・影響行数チェック (affectedRowsCheck) → 影響行数チェック・`modelRef` → 使うモデル・`maxIterations` → 繰り返しの上限・`operationRef` → 呼ぶ操作 (OpenAPI の道)・`operationId` → 操作の ID・`requestBodyRef` → 送る本文の型・`responseRef` → 受け取る応答の型・`bodyExpression` → 返す本文 (式)・`tryCatch` の札 → 例外を受ける・構造化データ (structuredData、…) → 構造化データ |
| トランザクションの工程 | 分離レベル (isolationLevel)・タイムアウト (timeoutMs)・rollback トリガー (rollbackOn) → 取り消す契機・TX 外参照可な変数 (outputBinding.expose) → トランザクションの外から読める変数・TX 内のステップ (steps) → トランザクションの中の工程 |
| 処理フローの右の欄 | Ambient 変数 (ambientVariables: N 件) → 自動で入る変数 (N 件)・Secrets (secrets: N 件) → 秘密の値 (N 件)・環境変数 (envVars: N 件) → 環境変数 (N 件)・外部システム (externalSystems: N 件) → 外部システム (N 件)・エラーカタログ (errors: N 件) → エラーカタログ (N 件)。下流モードの警告の `draft` / `provisional` / `committed` → 下書き / 暫定 / 確定。アクションの説明の `inputs / outputs / responses` → 入力 / 出力 / 応答、契機の定義の例 (`trigger: click / inputs: …`) → 「契機: クリック / 入力: …」 |
| 選択肢 | 認証の方式 (`none` / `bearer` / `basic` / `apiKey` / `oauth2` / `iamRole` / `azureAd`) → なし / Bearer トークン / Basic 認証 / API キー / OAuth 2.0 / IAM ロール / Azure AD (`EXTERNAL_AUTH_KIND_LABELS`)。認証の要否 (`required` / `optional` / `none`) → 認証が要る / 認証は任意 / 認証不要。外部呼び出しの段階 → 与信 / 売上の確定 / 取り消し / その他。結果の副作用の種類 → 工程の種類の名前。工程の挿入のメニューの右の英語 (`dbAccess` など) → 消した (「?」と同じく、ポインタを合わせると出る) |
| ビュー定義の編集 | viewer 種別 → 表示の種類 (一覧と同じ表)・`list — 一覧` → 一覧・`Level 1 — Simple` → 段階 1 — 1 つのテーブル (2・3 も)・型 (`string` など) → 文字 / 整数 / 数値 / 真偽 / 日付 / 日時 / JSON・絞り込みの演算子 (`eq` / `startsWith` など) → 等しい (=) / で始まる など・`groupBy` → まとめる列・`parameterRefs` → 受け取る値 |
| ページレイアウト・帳票・業務フロー | 成熟度の選択肢 (`draft — 作業中` / `provisional — 仮確定`・作成中 / レビュー中) → 下書き / 暫定 / 確定。`processFlowId` → 処理フロー。ページレイアウトの「region 構成」→ 領域の構成 |
| 画面の設計の右の詳細 (#1768 の PR 3) | 見出しは [screen-unified-editor.md](screen-unified-editor.md) 2.5 の名前 (表は `shared/src/screenEditorTerms.ts`): `placeholder` → 入力例・`helperText` → 補足説明・`readonly` / `disabled` → 読み取り専用 / 使えない・`visibleWhen` / `enabledWhen` → 表示する条件 / 使える条件・`displayFormat` → 表示書式・Binding 設定 → 値の出所と保存先 (種類は テーブルの列 / ビューの列 / 処理フローの変数 / 一覧の絞り込み (URL の問い合わせ) など。`queryParam` などは出さない)・`errorMessages` の 5 つ → 入力の誤りのときの文 (必須 / 短すぎる / 長すぎる / 形式の誤り / 範囲の外)・イベントの `id` / `handlerFlowId` / `handlerActionId` / `argumentMapping` / `effects` → イベントの種類 / 呼ぶ処理フロー / アクション / 渡す値 / 終わったあとにすること・効果の名前の括弧 (`(setReadonly)` など) → 効果の名前だけ (表で見るのイベントの行も同じ部品)・「行を選べる (ボタンからは selectedRow)」→「行を選べる (ボタンから選んだ行の値を渡せる)」・「プロジェクト独自部品として登録」の説明 → 「独自部品として登録」。名前を付けていないイベントの種類 (`click-create` など) は、原本の値をそのまま名前として出し、「名前を付けていない種類」の札を付ける (消さず・隠さない) |
| 汎用定義・規約 | 継承 (extends) などの関係の種類 → 継承 / 実装 / 利用 / 変換元 / 変換先 / 適用対象・マッピングヒント (mappingHints) → マッピングヒント・「不正な kind です」→「開けません: 汎用定義の種類が分かりません」。規約の丸め方・範囲・結果・動作・再試行の選択肢 (`floor` / `own` / `success` / `abort` / `exponential` など) → 切り捨て / 自分のものだけ / 成功 / 中止する / 間隔を延ばしながら など (`conventions/internal/sharedOptions.ts`) |


## 2. 検査

`frontend/src/utils/uiTermsAudit.test.ts` (frontend の単体テスト。`npm run check` に入る)。

- 対象の画面 (一覧の画面と一覧の共通の部品・汎用定義の一覧・設定・設計の分析・連携と運用・マーカー・ダッシュボード・設計書・ワークスペース・設計のあゆみ) のソースを構文木で読み、**画面に出る文字** (JSX の文字・`title` / `label` / `placeholder` / `aria-label` などの属性・`header` / `label` / `hint` などの欄・日本語を含む文字列) に、出してはいけない言葉 (上の表の英語の名前と、ワークスペースの意味の「プロジェクト」「探索ルート」) が無いことを見る。原本の値 (`value="draft"`・`m === "draft"`) は見ない
- 編集画面 (処理フロー・画面フロー・テーブル・DB のビュー・ビュー定義・シーケンス・ページレイアウト・帳票・業務フロー・ガジェット・汎用定義・規約・拡張) も対象 (#1766)。次も当たりにする: 欄の名前の後ろに括弧で添えた設計データの名前 (「条件実行 (runIf)」「(errors: 3 件)」)・設計データの名前そのままの見出しや選択肢 (`httpStatus`)・区画の英語の見出し (`Blocks` / `Flow` / `Inspector`)・`steps` / `inputs` / `outputs`・成熟度の古い名前 (「レビュー中」「仮確定」)
- 見ない所: 欄の「?」(`<KeyName>` の中と、`設計データの名前: ` で始まる `title`)・`<code>` と `<kbd>` の中 (打つ文字・式・予約語を見せる所)
- `PENDING` — 対象の中で、まだ直していない所 (道と理由)。言葉が残っていてよいが、残りが 0 になったら外す (外し忘れも落ちる)
- `ALLOWED` — 原本の値をそのまま打つ欄の入力例 (設計の分析の「独自の検査ルール」の候補・等しい値・参照の道の入力例)・AI に送る頼みの文 (AI には設計データの名前で頼む)・言語の名前 (PL/pgSQL)。ここに足すのは、この種類だけ
- 検査は、ソースに書いた文字だけを見る。表 (`Record`) を引いて出す選択肢 (`{OPS.map((o) => <option>{o}</option>)}` のような原本の値のまま出すもの) は見られないので、選択肢を足すときは、名前の表を通して出す (#1766 で直したもの: 上の 1.5 の「選択肢」)
- 新しい言葉をそろえたら、表 (1) と検査の言葉の一覧の両方に足す

## 3. まだ直していない所 (画面の設計)

**今は 0 件** (2026-12-24、[#1768](https://github.com/csilost2001/harmony/issues/1768) の 4 段目)。画面の設計 (項目定義・画面デザイナ) は、1 つの画面にまとめて欄を作り直したときに直し、フォルダの全部 (`frontend/src/components/screen-items/`・`screen-layout/`・`screen-editor/`) を検査の対象 (`SCOPE`) に入れた。検査の外の一覧 (`EDITORS_NOT_YET`) は空にした。あとで検査の外に置く編集画面ができたら、道と理由をここと `EDITORS_NOT_YET` に書き、直したら `SCOPE` へ移す。

4 段目で直した言葉:

| 画面 | 今までの見出し → 画面の名前 |
|---|---|
| 表で見る (前の項目定義の表) | ラベル → 項目名・方向 → 入出力・最小長 / 最大長 → 最小桁 / 最大桁・入力の形式 (正規表現) → 入力書式・説明 → 説明 (設計書用) ([screen-unified-editor.md](screen-unified-editor.md) 2.5)。型の値 `string` など → 文字 / 整数 / 数値 / 日付 / 日時 / 真偽 / JSON (構造の型は「配列」など)。行を開く欄 (詳細の `readonly`・`placeholder`・`helperText`・`visibleWhen`・`enabledWhen`・`min`・`step`、結びの種類 `Form / DTO / Route Param / Session`、イベントの `handlerFlowId`・`handlerActionId`・`argumentMapping`) は欄ごとやめ、右の詳細の日本語の欄で直す |
| 一括変更の窓 (画面項目) | 入出力 `in (画面→外部)` / `out (外部→画面)` / `both (双方向)` → 入力 / 表示 / 入力と表示・無効 → 使えない・最小長 / 最大長 → 最小桁 / 最大桁・パターン → 入力書式・型の値 → 日本語の名前 |
| 画面デザイナ | プロジェクト独自部品 → 独自部品 (説明は「このワークスペース専用の部品」)・「英小文字で始まる英数字 (lowerCamelCase)」→「英小文字で始まる英数字 (例: saveButton)」 |

ほかの編集画面は、#1766 で検査の対象に入れた (上の 2)。

## 4. はじめは基本だけを見せる (「基本だけ / すべて」。#1766)

「表示の設定」(帯の「その他」→「表示の設定」) の「**見せる機能**」で選ぶ。ブラウザごとの設定で、設計の原本には関係しない (localStorage `harmony.featureLevel`。設定の書き出し・読み込みの「表示の設定」に入る)。実装: `frontend/src/store/featureLevelStore.ts`。

| 所 | 「基本だけ」のとき | 隠れた機能に届く道 |
|---|---|---|
| メニュー | よく使う 8 項目 (画面フロー・画面一覧・処理フロー一覧・データ・プロジェクトの決まり・設計書・設計の分析・ワークスペース)。一番下に「**すべて表示** (ほかに N 項目)」を文字で出し、1 回押せば全部出る (このタブを開いているあいだ。設定は書き換えない) | 開いている画面の項目は、隠す区分でもメニューに出る (Ctrl+K・URL・リンクから来たときも)。隠す区分 (画面の部品・業務フロー・帳票・マーカー) に設計が 1 件でもあれば、その項目を出す (AI や取り込みで増えた設計を見落とさない。マーカーは未解決のもの。種類ごとに 1 回ずつ数える: `store/menuDesignCounts.ts`。ワークスペースが決まった時点で前もって数え、メニューを開いたときにも数え直す。開いたあとに項目が差し込まれてポインタの下がずれないように)。Ctrl+K はいつも全部を探せる |
| 処理フローのブロック (左のブロック・工程の挿入のメニュー・中の工程の追加・アウトラインの挿入) | 8 種 (入力チェック・DBアクセス・分岐・ループ・計算/代入・共通処理・画面遷移・レスポンス返却) + 開いている処理フローがすでに使っている種類 (入れ子の中も)。最後に「**すべてのブロック** (ほかに N 種)」(この画面を開いているあいだ全部を出す。設定は書き換えない) | 探す欄 (左のブロックの検索・挿入のメニュー) に打つと、隠した種類も出る。流れで読む表示の「ほかの種類」はいつも全部 |
| 画面デザイナの右 | めったに使わない設定を「**詳しい設定**」に畳む: 画面の読み直しの間隔・サーバの流し (SSE)・この幅では出さない (見た目)・入力書式・表示書式・読み取り専用・使えない・表示する条件・使える条件 (データ)。入力の誤りのときの文も畳む (#1768 の PR 3。一覧の絞り込み (問い合わせの名前) は「データ」の値の出所と保存先の下に畳まずに出す) | 中の設定に値が入っていれば、はじめから開いて「値あり N 件」を出す (閉じても件数は残る)。あとから値が入ったときも開く。一度開いたら自動では閉じない (値を全部消して打ち直している途中で畳みが閉じ、打っている欄が隠れないように)。閉じるのは利用者の操作だけ。要確認の「直す」が畳みの中の欄へ飛んだときは、畳みを開く (選んだ設定は書き換えない。`utils/issueJump.ts` の `markJumpField`) |

- **どちらで始まるか**: 覚えた値が無ければ「すべて」(すでに使っている人の見え方は変わらない)。「基本だけ」で始まるのは、**初めて使うブラウザで、画面から新しいワークスペースを作ったとき** (最初の画面の「新しいワークスペースを作る」・一覧の「作成して開く」) だけ。初めて使うブラウザ = 開いたとき、Harmony の保存値が 1 つも無い (印 `harmony.freshBrowser` を残し、作る前に読み直しても初めてのまま扱う)。サンプルを開いたとき・覚えた値があるとき・ほかの保存値があるときは変えない。**作る以外の道でワークスペースに入った (サンプル・既にあるワークスペース・共有の backend の 2 人目など) ら、初めての印を外す** (そのあと何週間か使ってから作っても「すべて」のまま)
- 「すべて」は、今までと同じ見え方 (詳しい設定の畳みは、枠も見出しも出さない)。切り替えても、畳みの中の欄は作り直さない (打ちかけの値が消えない)
- **新しい処理フローの深さは「詳細」のまま** (「ラフ」はテーブル・操作・遷移先を選ぶ欄まで隠れるため、#1528 で始めには使わないと決めた。[ui-first-run-ux.md](ui-first-run-ux.md) 2 章)。報告書の案 6 の「ラフから」は採らなかった
- 試験: `store/featureLevelStore.test.ts` (覚えた値がある・無い・初めてのブラウザ)・`components/HeaderMenu.basic.test.tsx` (メニュー)・`process-flow/internal/stepKindVisibility.test.tsx` (ブロック)・`common/AdvancedFold.test.tsx` (畳み・「直す」・切り替え)・`frontend/e2e/feature-level-basic.spec.ts` (ブラウザで: 上級のブロックを使ったサンプル・Ctrl+K・畳みで打ちかけの値が消えない)・`frontend/e2e/workspace-starter.spec.ts` の末尾 (名前で作ったときに基本だけ・覚えた設定があるとき / サンプルを開いて使ったあとに作ったときは「すべて」のまま。作る先のフォルダが同じなので、同じ順に流れる組に置く)
