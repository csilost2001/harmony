# html-qa の書き方の詳細 (REFERENCE.md)

`SKILL.md` の「書き方の要点」に無いものを書くときに読む。手順・決まりは `SKILL.md` にある。

## 書く量を減らす

AI が書いた文字は、そのまま出力の費用になる。次の 4 つを使う (どれもクライアントが送る前に展開する。publish の出力に `書いた量 → 送った量` が出る)。

| 仕組み | 書き方 (JSON / Markdown) | 展開されるもの |
|---|---|---|
| ファイルを指す | `{ "type": "code", "file": "src/a.ts", "lines": "10-40" }` / `@file src/a.ts:10-40` | そのファイルの、その行の `code` (言語と説明は自動) |
| | `{ "type": "table", "file": "data.csv", "maxRows": 50 }` / `@table data.csv maxRows=50` | CSV・TSV の `table` (1 行目が列名。既定 200 行まで) |
| | `{ "type": "text", "file": "notes.md" }` / `@text notes.md` ・ `{ "type": "app", "file": "report.html" }` / `@app report.html` | 文章・`app` の中身 |
| 差分を指す | `{ "type": "diff", "base": "main", "paths": ["src/"] }` / `@diff main -- src/` (`staged` `stat` も可。base を省くと作業中の変更) | `git diff` の結果の `code` (+/- を色分け) |
| 型のブロック | `decision` (案を比べて選ぶ): `{ "type": "decision", "id", "q", "options": [{ "label", "md", "pros": [], "cons": [], "recommended" }] }` | `compare` と `choice` (同じ選択肢を 2 回書かない) |
| | `approve` (進めてよいか): `{ "type": "approve", "id", "q"?, "scope"?, "steps"?: [], "risks"?: [] }` | `scope` (同意の対象。push などの同意を取るときは必ず書く)・`steps`・注意の囲み・「進めてよい / 直してから / やめる」の質問 |
| | `progress` (進み具合): `{ "type": "progress", "done": [], "doing": [], "next": [], "blocked": [] }` | 数のタイルと、それぞれの一覧 |
| | `report` (作業の報告): `{ "type": "report", "done": [], "verified": [], "unverified": [], "risks": [], "next": [], "diff"?: "main" }` | 色分けした囲み (+ `diff` を書くと、変えたファイルの一覧) |
| | `tests` (試験の結果): `{ "type": "tests", "passed": 53, "failed": 1, "skipped"?: 2, "failures"?: [{ "name", "md" }], "command"?: "npm test" }` | 数のタイルと、落ちた試験の一覧 |
| | `bug` (不具合): `{ "type": "bug", "symptom", "cause", "fix", "impact"?, "repro"?: [] }` | 項目と値の表 (+ 再現の手順) |
| | `risks` (気になること): `{ "type": "risks", "items": [{ "title", "level": "高" \| "中" \| "低", "md": 対策 }] }` | 表 (「高」の行に色) |
| | `yesno`: `{ "type": "yesno", "id", "q", "recommended"?: "yes" \| "no", "yes"?: 文, "no"?: 文 }` | はい / いいえ の質問 |
| | `matrix` (案 × 観点): `{ "type": "matrix", "id"?, "q"?, "criteria": [], "options": [{ "label", "values": [], "recommended" }] }` | 表と、選択の質問 (`id` を省くと表だけ) |
| | `changes` (変更の確認): `{ "type": "changes", "id", "q"?, "base"?: "main", "paths"?: [] }` | ファイルごとに折りたたんだ `git diff` と、ファイルごとに採用・不採用・保留を聞く `review` |
| グラフの値を指す | `{ "type": "chart", "file": "data.csv", "x"?: "月", "y"?: ["売上"], "kind"?: "bar" }` / `@chart data.csv kind=bar x=月 y=売上,利益` | CSV の列から `chart` (`x` を省くと 1 列目、`y` を省くと残りの列) |
| 前の版と同じ章 | `{ "title": "背景", "same": true }` / `## = 背景` (質問も写すなら `"same": "all"` / `## == 背景`) | 前の版の、同じ題の章のブロック (続けて書いたブロックは、その後ろに足される) |

- `file` は、プロジェクトのフォルダからの相対パス。プロジェクトの外・秘密らしい名前 (`.env` `*.pem` `*.key` `*credential*` `*secret*`・`.git/` `.ssh/` など)・1MB を超えるファイル・バイナリは埋め込まず、送る前に止まる。`diff` でも、秘密らしい名前のファイルの中身は出さない
- 埋め込んだ中身は HTML に入り、共有されうる。**指す前に、見せてよいファイルかを考える**

## Markdown の記法 (`v<N>.md`)

JSON より短く書ける。`topic` と `version` は、フォルダ名とファイル名から決まる (書かなくてよい)。

````markdown
# 題名
要旨 (最初の「## 章」までの文章)。

::: decisions
- この版で新しく決まったこと — 理由 (任意)
:::

## 章の見出し
ふつうの文章・箇条書き・`### 小見出し` は、そのまま text になる。

> [!warn] 囲みの題 (info tip warn danger ok)
> 囲みの本文

| 列 A | 列 B |
|---|---|
| 表 | になる |

```ts 説明 (任意)
コード (```mermaid は図、```svg は SVG、```app は隔離した画面、```block は JSON のブロックをそのまま)
```
![説明](画像のパス)
@file src/a.ts:10-40

::: compare
### [x] A 案
説明の文
+ 長所
- 短所
### B 案
:::

::: steps
1. 最初 — 説明 (任意)
2. 次
:::

::: details 折りたたみの題
中に、文章やほかのブロックを書ける。
:::

### ? auth-method: 認証はどれにしますか
説明の文 (任意)。
@ required ref=screen:login

- [x] SSO — 選択肢の説明 (任意)。[x] が推奨
- パスワード

### ?scale effort: 手間はどのくらいですか
@ min=1 max=5 unit=点
````

- 質問は `### ?<種類> <id>: 質問文`。種類は `choice` (省ける) `multi` `input` `scale` `rank` `review` `decision` `approve`。続く行が説明、`@ ` で始まる行が設定 (`required` `ref=…` `min=…` `allowOther=false` など。値に空白を含めるときは `yes="開けた (続けてよい)"` のように引用符で囲む)、空行のあとの箇条書きが選択肢
- `review` の項目は `- <id>: 題 — 説明`。`decision` の選択肢は、字下げした `+ 長所` `- 短所` を続けて書ける。`approve` の箇条書きは手順になる。同意の対象は `@ scope="…"`
- ほかの `:::` : `kv` (`項目: 値`)・`metrics` (`名前: 値 — 補足`)・`bars 題 unit=ms` (`名前: 数`)・`progress` (`done: …` `doing: …` `next: …` `blocked: …`)・`report diff=main` (`done: …` `verified: …` `unverified: …` `risks: …` `next: …`)・`tests passed=53 failed=1` (中の箇条書きが、落ちた試験)・`bug` (`symptom: …` `cause: …` `fix: …` `impact: …` `repro: …`)・`risks` (`- [高] 題 — 対策`)
- グラフ: `::: chart line 題 unit=ms` の中に表を書く (1 列目が横軸、残りの列が系列。種類は `line` `area` `bar` `stack`)
- 質問の型: `### ?yesno <id>: 質問文` (`@ recommended=yes`)・`### ?changes <id>: 質問文` (`@ base=main paths=src/`)・`### ?matrix <id>: 質問文` (続けて表を書く。1 列目が案で `[x]` が推奨、残りの列が観点)
- Markdown で表せないブロックは、` ```block ` の中に JSON で書く

### 議題ごとの依頼 (答えてほしい人・同意を頼む人)

会社のハブで、マシンの持ち主でない人に答えや同意を頼むときは、最初の `## 章` より前に 1 行書く:

```
# 本番の設定を変えてよいか
@ answer_by="email:sato@example.jp, group:sales" consent_by="email:boss@example.jp"
```

- 値は `user:<tsunagi の人の id>`・`group:<tsunagi の組の id>`・`email:<アドレス>` をカンマで区切る (20 個まで)。JSON では `"request": { "answerBy": [...], "consentBy": [...] }`
- `consent_by` に書いた人は、答える人にも入る
- **`approve` の「進めてよい」を出せるのは、`consent_by` の人だけ** (書かなければ、マシンの持ち主だけ)。ほかの人の画面では選べず、送ってもハブが断る
- 頼んだ人には、ハブが tsunagi の通知で知らせる (同じ議題の未読の知らせは、版を重ねても置き換わる)
- 持ち主でない人に見えるのは、どれかの版で `answer_by`・`consent_by` に入っている議題だけ (その議題のほかの版も見える)。ほかの議題・セッションの画面・端末の設定・AI への伝言は使えない。見せたくないことは、頼む議題に書かない
- 回答の経路の印 (`v<N>.answer.via.json`) に `consent` (true のときだけ同意)・`relation` (owner・requested・viewer)・`user` (答えた人) が入る。同意として扱うのは `consent: true` の回答だけにする

## JSON の形

```json
{
  "topic": "login-redesign",
  "version": 2,
  "title": "ログイン画面の作り直し",
  "lead": "1〜3 行の要旨。何を決めたいか",
  "newDecisions": [{ "title": "認証は SSO を使う", "md": "理由など (任意)" }],
  "sections": [
    { "title": "章の見出し", "blocks": [ { "type": "text", "md": "…" } ] }
  ]
}
```

文章 (`md`) は小さな Markdown: 段落・`-` / `1.` の箇条書き・`###` 見出し・`**太字**`・`` `コード` ``・`[文字](URL)`。表のセルや選択肢の短い文も `**` と `` ` `` が使える。

リンク: `[文字](URL)` のほか、文の中の裸の URL (`https://…` `http://…`) もそのまま押せるリンクになる (日本語の文字・句読点は URL に含めない。`` ` `` で囲んだ URL はリンクにせず、コピー用の文字のまま)。外へのリンクは、どの端末でも議題の画面を残して開く: PC と iPhone・iPad の Safari では別のタブ。iPhone・iPad の「ホーム画面に追加」したハブでは、リンクの横に **Safari↗** の印が自動で付き、押すと Safari で開く。ホーム画面のアプリで初めから Safari で開かせたいリンクは `[文字](x-safari-https://…)` と書く (アプリの外では、ふつうの `https://…` として別のタブで開く)。`::: steps` の箇条の題の中の URL・リンクも押せる。

### 説明のブロック

| type | 必須 | 任意 | 用途 |
|---|---|---|---|
| `text` | `md` | | 文章 |
| `note` | `md` | `kind` (`info` `tip` `warn` `danger` `ok`), `title` | 囲み (結論・注意) |
| `table` | `rows` (行の配列) | `columns`, `caption`, `highlight` (`["行"]` か `["行,列"]`、0 始まり) | 表 |
| `code` | `code` | `lang` (`diff` は +/- を色分け), `caption` | コード |
| `kv` | `items` (`[["項目","値"], …]`) | | 項目と値 |
| `compare` | `options` (`[{ title, md?, pros?: [], cons?: [], recommended?, tag? }]`) | | 案を横に並べて比べる |
| `steps` | `items` (文字列か `{ title, md? }`) | | 流れ (→ でつなぐ) |
| `metrics` | `items` (`[{ label, value, note? }]`) | | 数字のタイル |
| `bars` | `items` (`[{ label, value }]`) | `title`, `unit`, `max` | 横棒グラフ |
| `chart` | `labels` (横軸), `series` (`[{ name, data: [数…] }]`。8 つまで。値が無い所は `null`) | `kind` (`line` 既定・`area`・`bar`・`stack`), `title`, `unit`, `caption` | 折れ線・面・縦棒・積み上げ。なぞると値が出る・表でも見られる。円グラフは無い (割合は `bars` か `stack`) |
| `image` | `src` (JSON からの相対パスか URL) | `caption`, `alt` | 画像。8MB まで HTML に埋め込む |
| `svg` | `svg` (SVG の文字列) | `caption` | 図。色は `currentColor` にするとダーク表示でも見える |
| `mermaid` | `code` (Mermaid の記法) | `caption` | 流れ図・シーケンス図などを文字から描く。ネットが無い・書き方の誤りのときは、コードを文字のまま出す |
| `details` | `title` | `md`, `blocks`, `open` | 折りたたみ (補足・根拠) |
| `html` | `html` | | 上で表せないときだけの逃げ道。スクリプト (`<script>`・`onclick` など) は動かない |
| `app` | `html` (HTML・CSS・JS) | `height`, `caption`。質問にするなら `id` と `q` (`md` `required` `ref` も) | 自由な画面 (グラフ・操作できる図・試せる見本)。隔離した枠の中で動く |

`app` の決まり:

- 隔離した枠 (別のオリジン) の中で動く。**ネットワーク (fetch・外の画像・CDN) は使えない**。画像は data: で埋め込む。大きな画面は `"file": "report.html"` で指す
- 色は `var(--text)` `var(--muted)` `var(--panel)` `var(--line)` `var(--accent)` `var(--ok)` `var(--warn)` `var(--danger)` を使うと、ライト / ダークに合う (`qa.theme` は `"light"` か `"dark"`)
- 高さは中身に合わせて伸びる (`height` を書くと固定。`qa.resize(高さ)` でも変えられる)
- `id` と `q` を付けると質問になる。枠の中で **`qa.answer(値, 表示名)`** を呼ぶと回答になり (値は JSON にできるもの。表示名は返答文に出る)、`qa.value` で前に答えた値を読める。例: `<button onclick="qa.answer({x:3,y:5}, '3 行 5 列')">決める</button>`
- 部品で表せるもの (表・比較・選択) は部品で書く。`app` は書く量が多いので、部品で表せないときだけ使う

画像と図 (`svg` `mermaid`) はクリックで拡大できる。`mermaid` は CDN (cdn.jsdelivr.net) から描画部品を読むので、**ネットが無いと図にならず、コードが文字のまま出る** (議題に `mermaid` がある版だけ読む)。大事な図でネット接続を当てにできないときは `svg` を使う。

### 質問のブロック (どれも `id` と `q` が必須。任意で `md` 説明・`required`・`ref`)

| type | 必須 | 任意 | 答え方 |
|---|---|---|---|
| `choice` | `options` | `allowOther` (既定 true) | 1 つ選ぶ |
| `multi` | `options` | `allowOther` | いくつでも選ぶ |
| `input` | | `placeholder`, `lines` | 自由に書く |
| `scale` | | `min` `max` `step` `default` `unit` `minLabel` `maxLabel` | スライダー |
| `rank` | `items` | | 並べ替え (優先順位) |
| `review` | `items` (`[{ id, title, md?, ref? }]`) | | 項目ごとに採用・不採用・保留 + コメント |

`options` / `items` (rank) は文字列か `{ "value": "a", "label": "A 案", "md": "説明", "recommended": true }`。`value` を省くと `label` が値になる。

`ref` は、その質問がどの設計に関わるかを指す文字列 (Harmony の設計に答えを取り込むときに使う。下の「Harmony で使うとき」)。質問の見出しの横に小さく出て、返答文にも `(id: x, ref: y)` と載る。`review` は項目ごとにも `ref` を付けられる。

どの質問にも「補足を書く」「おまかせ」「あとで答える」が自動で付く。

## 画面でできること (利用者向けの説明に使う)

- 「AI に送る」(サーバ経由のとき・Ctrl+Enter) か「返答をコピー」。AI が待ち受け中か・受け取ったかが下に出る
- 入力は自動でブラウザに保存 (閉じても F5 でも消えない)。「回答を消す」で消せる
- 送った・コピーした文は「過去の返答」に 50 件まで残る
- 版の切り替え、古い版を開くと最新への案内、前の版の入力の引き継ぎ
- **発表** (上の帯のボタン): 会議用に 1 枚ずつ大きく出す。表紙 (題名・要旨・決まったこと・版の違い) → 各章 → 全体へのコメント。← → / PageUp PageDown / Space / Home End・横スワイプ・下の ‹ › で進み、Esc で終わる。質問には発表中も答えられる。位置は URL の `#present-番号` に残る (F5 で同じ画面。その URL を開くとその章から始まる。章を進めても履歴は増えないので、ブラウザの「戻る」は前のページへ戻る)。印刷では全章が出る
- **版の違い**: 前の版があると「v<N> からの変化」の章が出る (増えた・消えた・変わった質問と、増えた・消えた決定。比べる版は選べる)。質問の見出しと目次に「新規」「変更」の印。消えた質問は、前の版で答えた内容を添える
- 文字の拡大縮小、ライト / ダーク、目次に回答状況の色、印刷 (会議資料・PDF)
- ハブの一覧 (`/`) に全プロジェクトの議題 (新しい順・回答済みか)。題名・質問・回答の文字で検索でき、回答待ち / 回答済みで絞れる。プロジェクトの一覧は `/<project>/`
- ハブの一覧の上に「接続の依頼」(承認・断る) と「接続中のプロジェクト」(トークンごとの取り消し) が出る
- **AI に指示を送る** (プロジェクトの一覧 `/<project>/` の上と、議題の画面の下の「AI に指示」): 質問が無くても、AI に文を送れる。AI が待ち受けていればすぐ、そうでなければ次のチャットの発言のときに届く。盗み見されない経路 (HTTPS か、ハブの PC の localhost) で開いたときだけ送れる
- **画像を添える**: 「AI に指示を送る」と、議題の「全体へのコメント」の入力欄に、画像を貼り付ける (または「画像を添える」で選ぶ) と、欄の上に小さな絵が並び、文と一緒に送られる。PNG・JPEG・GIF・WebP、1 枚 8MB まで (大きい写真は送る前に縮める)、1 回に 6 枚まで。暗号化された経路 (HTTPS か localhost) の画面からだけ。ハブは `<data>/attach/<project>/` に預かり (新しい 300 枚・60 日)、`wait` と hook が `.tmp/html-qa/.attach/` に受け取る
- **端末** (ハブの一覧の上の「この画面を開ける端末」): 画面を開けるブラウザの一覧。端末ごとに取り消せる。「端末を足す」で、1 回だけ・10 分だけ使える URL を作れる (鍵つきの URL をスマホに送らずに済む)
- **通知** (ハブの一覧の上の「通知」): AI が新しい質問や資料を publish すると、その端末に知らせる。HTTPS か localhost で開いたときだけ使える (iPhone・iPad は、ホーム画面に追加して開いたとき)

## Harmony で使うとき (スキルの外の追加機能)

このスキル本体は Harmony に依存しない。Harmony の設計に答えを取り込みたいときだけ、次を使う。

1. 質問に `ref` を付けて聞く。形は `<種類>:<ID>` (設計全体: `screen:login`) / `processFlow:<ID>#<stepId>` (処理フローの工程) / `<種類>:<ID>@<fieldPath>` (設計の中の位置。fieldPath は `$` で始める: `table:orders@$.columns[col-02]`)。種類は `processFlow` `screen` `table` `view` `viewDefinition` `sequence` `pageLayout`
2. 回答が届いたら `node scripts/dev/html-qa-markers.mjs .tmp/html-qa/<topic> [--version N]` を動かす。`vN.answer.json` を、`designer__add_marker` に渡す引数の JSON 配列にして出す (回答・おまかせ → todo / human、保留 → question / ai。`ref` の無い質問・未回答は出さない。`ref` の誤りは終了コード 1、`vN.answer.json` が無い (返答をコピーした回答) ときは 2)
   `ref` の形の誤りは、この変換で分かる (ハブの検査では文字列かどうかしか見ない)。1 件でも誤りがあると何も出力されず終了コード 1 になるので、`ref` の形を間違えないこと
3. 登録の前に `designer__find_all_markers` で、本文 1 行目の印 (`[html-qa <topic> v<N> <質問 id>]`) が既にあるか確かめ、あるものは登録しない (二重に付けない)。出力の残りを `designer__add_marker` で 1 件ずつ登録する
