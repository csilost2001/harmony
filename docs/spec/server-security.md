---
description: "サーバの守り (Origin・パス・ログのマスク、接続トークン、要求の上限、MCP の権限)"
status: current
category: ops
---

# サーバのセキュリティ設定

backend (port 5179、MCP + WebSocket + HTTP) の、接続・要求・AI の権限の守り。既定は従来どおり (ローカルで自分だけが使う前提)。共有の環境・ポートを公開する環境では、以下の環境変数で絞る。

## すでにあるもの

- **Origin / Host の検査** (`security/originCheck.ts`): WebSocket・HTTP とも、許可した Origin (localhost の画面) と、loopback からの接続だけを通す (DNS rebinding・他サイトからの接続を防ぐ)。待ち受けの宛先は既定で `0.0.0.0` (WSL2 / Docker の経路のため)。絞るなら下の「待ち受けの宛先」
- **パスの検査** (`security/idValidator.ts`): id・名前・種類・履歴 ID を、パスに使う前に検査。保存層でも `assertPathContained`。ランダム入力のテスト (`security/pathFuzz.test.ts`) で、ワークスペースの外に触れないことを見張る
- **ログのマスク** (`serverLog.ts`): API キー・Bearer・`?token=`・パスワード・接続トークンをログに残さない。保持は既定 7 日 (`DESIGNER_LOG_RETENTION_DAYS` で変更)
- **`/health`**: 稼働の確認 (loopback 以外には `{status:"ok"}` だけ)

## 接続トークン (任意)

`HARMONY_AUTH_TOKEN=<文字列>` を付けて backend を起動すると、トークンを持たない接続を拒否する (HTTP は 401、WebSocket は close 1008 `Unauthorized`)。未設定なら認証なし。

- HTTP (MCP など): `Authorization: Bearer <トークン>` (`.mcp.json` の `headers` に書く)。HTTP は `?token=` を**受けない** (URL がログ・履歴に残りやすいため)
- WebSocket (画面): 接続 URL の `?token=<トークン>` (ブラウザの WebSocket はヘッダーを付けられないため、ここだけ受ける)。画面は、拒否されると**トークンを聞く**入力を出し、このブラウザの localStorage (`harmony.authToken`) にだけ保存する (設計データ・サーバには送らない)
- `/health` と画面の静的ファイル (`HARMONY_STATIC_DIR`) は、トークンなしで見える (画面を開くため)。設計データ・MCP・WebSocket は、トークンが要る
- 比較は、時間で推測されない方法 (`timingSafeEqual`)
- **総当たりへの対策**: 同じ送信元から、違うトークンが 5 回 (60 秒の窓) を超えて続くと、その送信元への**失敗の応答**を倍々で遅くする (最大 5 秒)。**締め出さない** (リバースプロキシ・Docker のポート転送の背後では、全利用者が同じ送信元に見えるため、締め出すと、違うトークンを送るだけで、正しいトークンを持つ全員を断てる)。正しいトークンの要求は遅らせない。トークンが無い要求 (画面を開いただけ) は数えない。トークンは、推測できない長さ (32 文字以上の乱数) にする (短いと、起動時に警告を出す)。遅らせるのは「単純な総当たりを遅くする」ためで、並列の接続では効かない。強さの元は、トークンの長さ

## 待ち受けの宛先 (`HARMONY_LISTEN_HOST`・`VITE_HOST`)

Origin / Host の検査に加えて、**待ち受ける口そのもの**を絞る (#1637)。検査の取りこぼしがあっても届かない二重の守り・同じ LAN からの要求そのものを受けない・監査で「0.0.0.0 で待つ」と指摘されない、のため。**既定は今までどおり** (何も設定しなければ、今と同じ口で待つ)。

| 設定 | 既定 | 内容 |
|---|---|---|
| `HARMONY_LISTEN_HOST` | 未設定 = `0.0.0.0` (IPv4 の全部の口) | backend (5179) の待ち受けの宛先。`loopback` (= `127.0.0.1` と `::1`)・IP のリテラル (`127.0.0.1` / `::1` / `0.0.0.0` / `::` / この機器の IP)。カンマで複数 (`127.0.0.1,::1`)。空は未設定と同じ。**`::` は IPv6 だけでなく IPv4 も含めた全部の口で待つ** (既定の `0.0.0.0` より広い)。**この機器の IP (LAN の IP など) だけを書くと Harmony は使えない** (下の「loopback の無い宛先」) |
| `VITE_HOST` | 未設定 = 全部の口・Host を見ない (`host: true`・`allowedHosts: true`) | 画面の dev server (5173、開発のときだけ) の待ち受けの宛先。**1 つの IP か名前** (`127.0.0.1` など。Vite の `server.host` にそのまま渡す。`loopback` の語・カンマでの複数は使えない)。値を入れると、その宛先で待ち、Host も `localhost` / `127.0.0.1` に絞る (Vite は IP の Host を別に通す) |

- **`HARMONY_LISTEN_HOST` の不正な値では、起動しない** (理由をログ `ws-bridge` と標準エラーに出して終了する)。名前 (`localhost` など。名前解決の結果の 1 つでしか待たない)・番号つき (`127.0.0.1:5179`)・空の宛先 (`127.0.0.1,`)・全部の口 (`0.0.0.0` / `::`) とほかの宛先の並び、が不正。上の「要求の上限」の値は不正なら既定に戻るが、ここで既定へ戻すと、**絞ったつもりで広い方 (`0.0.0.0`) で待つことになるため**、違えている。古いプロセスの停止より先に確かめる (起動できないのに、動いている backend を止めない)
- IPv6 の書き方は、正規化してから判定する (`::0` → `::`、`0:0:0:0:0:0:0:1` → `::1`、IPv4 射影 `::ffff:127.0.0.1` → `127.0.0.1`)。同じ宛先の別の書き方は 1 つにまとめ (自分どうしで EADDRINUSE にならない)、全部の口とほかの並び・loopback の判定も、正規化した後の値で見る。ゾーンつき (`fe80::1%eth0`) は受けない
- **loopback の無い宛先**: 宛先に loopback が 1 つも無い (全部の口でもない。例: `HARMONY_LISTEN_HOST=172.17.0.2`) と、起動時に警告する。Host の検査は `localhost` / `127.0.0.1` だけを通すので、その口への接続は断られ (HTTP 403 / WebSocket close 1008)、`localhost` からもつながらない。LAN の口でも待つなら loopback と並べる (`loopback,192.168.1.10`。それでも LAN の IP 宛ての要求は Host の検査で断られる) か、前に逆プロキシを置いて Host を `localhost` にする
- `loopback` の `::1` は、IPv6 の無い機器 (IPv6 を無効にした WSL・ネットワークの名前空間など) では待てない。そのときは警告を出して `127.0.0.1` だけで待つ。`::1` と明示したときは、待てなければ起動しない
- 宛先が 1 つのときは、今までと同じ 1 つの server。複数のときは宛先ごとに server を作り、2 つめ以降の WebSocket の upgrade も同じ WebSocket の受け口に入れる (接続の数え方・上限・Origin / トークンの検査は 1 か所のまま)
- **使っていない接続**: HTTP の接続は、最後の応答から 120 秒は開いておく (`wsBridge.ts` の `HTTP_KEEP_ALIVE_MS`)。Node の既定の 5 秒では、AI (MCP) が考えてから次の道具を呼ぶ間にサーバが接続を閉じ、ちょうど重なった呼び出しが `fetch failed` で失敗していた。止めるとき (`npm run kill`・終了の合図) は待たずに閉じる
- 起動のログ `HTTP + WebSocket listening` と `/health` の詳細 (loopback からのみ) の `listen` (`["127.0.0.1:5179","[::1]:5179"]` など) に、実際に待っている宛先が出る
- **食い違いの警告**: `HARMONY_TRUST_LOCALHOST_PUBLISHED_PORT=1` (Docker の公開ポートの経路) と loopback だけの待ち受けが同時に設定されたら、起動時に警告する。コンテナの中で loopback に絞ると、Docker の公開ポート (コンテナの外の口から入る) からは届かないため。配布 image (compose) では `HARMONY_LISTEN_HOST` を設定せず、公開の側 (`127.0.0.1:${HARMONY_PORT}:5179`) で絞る ([compose-runtime.md](../setup/compose-runtime.md))
- 待ち受けを絞っても、Origin / Host の検査は外さない (二重の守り。逆プロキシの後ろでも Host は書き換えられうる)
- 動く組み合わせ: E2E (ブラウザ・dev server・backend が同じ名前空間の `lo` の上) は `loopback` で確かめた。WSL2 native (Windows の `localhost` 転送は WSL の loopback の待ち受けにも届く)・開発コンテナ (VS Code の `forwardPorts` はコンテナの中の `localhost` へつなぐ)・サイドカー (`network_mode: service:dev`) は、仕組みのうえでは `loopback` に絞っても動くはずだが、**実機では未確認** (既定を変える 2 段目の前に確かめる)。`.mcp.json` の `http://localhost:5179/mcp` は loopback を通るので、MCP は切れない
- 古いプロセスの停止 (`wsBridge/killStalePort.ts`) は、開発のときだけ行う。同じ口で待ち受けていて、起動の命令が Harmony の backend だと確かめられた相手だけを止める。配布 image・本番 (`NODE_ENV=production`) では何も止めない (ネットワークを共有する構成で、となりのコンテナのプロセスを止めないため)。口が使われていれば、起動の失敗として知らせる
- 試験: `backend/src/security/listenHost.test.ts` (値の読み方・正規化・警告)・`listenHost.wiring.test.ts` (`127.0.0.1` で待つと外向きの口と `::1` から断られる・`loopback` の 2 つめの口 (`::1`) でも Host / Origin / 接続トークン / 1 メッセージの上限が効く・書き方の違う同じ宛先は 1 つの口・不正な値で待たない)

## ワークスペースを作る・サンプルを複製する (最初の画面。#1782)

最初の画面の「新しいワークスペースを作る」「サンプルを開いて見る」は、サーバの中にフォルダを作る。画面 (WebSocket の要求) から、サーバの好きな場所に書かせないための守り (`backend/src/workspaceStarter.ts`・`wsHandlers/workspace.ts`)。

| 守り | 内容 |
|---|---|
| **道を受け取らない** | 受け取るのは、サンプルの名前 (`sampleId`) とワークスペースの名前 (`name`)、と `mode` だけ。ほかの引数 (`path`・`baseDir`・`examplesDir` など) があれば、何もせずに断る |
| **作る場所は 1 つ** | 既定のフォルダ (`HARMONY_NEW_WORKSPACES_DIR`、無ければ `HARMONY_WORKSPACES_DIR`、無ければホームの `harmony-workspaces`。配布の image は `/data/workspaces`) の**直下だけ**。名前は、区切り (`/` `\`)・`..`・先頭と末尾の「.」・`: * ? " < > |`・制御文字・Windows の予約名を、置き換えずに断る (64 文字・200 バイトまで)。念のため、作る道の親が既定のフォルダの実体 (`realpath`) と一致することも確かめる |
| **上書きしない** | 作るのは再帰なしの `mkdir` 1 回。同じ名前のもの (フォルダ・ファイル・**シンボリックリンク**・壊れたリンク) があれば `EEXIST` で断り、リンクの先を辿らない。**大文字と小文字だけが違う名前・Unicode の書き方 (NFC/NFD) だけが違う名前も、同じ名前とみなす** (Windows・macOS で重なるため)。作った直後に、実体がそこにある (`lstat` でリンクでない・`realpath` が同じ) ことを確かめる。ファイルは `COPYFILE_EXCL` で写す |
| **作る場所がワークスペースか git の根なら作らない** | 既定のフォルダそのものに `harmony.json` か `.git` があれば、作成・複製を断り、一覧 (`createUnavailable`)・作る前の確かめにも理由を出す (業務アプリと同居する構成で、`HARMONY_WORKSPACES_DIR` が業務アプリのリポジトリの根のとき、その git の中に作らないため)。前の複製を「続きから開く」のは使える |
| **同じ名前の同時の作成** | `mkdir` が原子的なので片方だけが通る。加えて、同じサーバの中で作っている途中の名前 (大文字と小文字を区別しない) を覚え、重ねて作らない。サンプルの複製は、取られた番号を飛ばして次の番号 (`retail-2` …) へ |
| **サンプルは一覧の名前だけ** | `examples/` の直下の、`harmony.json` が読めるフォルダの一覧と**完全一致**した名前だけを複製する (受け取った文字列を道に使わない)。サンプルのフォルダそのものがリンクなら断る。中のシンボリックリンク・FIFO などは写さない。隠しファイル・`node_modules`・`target`・下書き (`*.bak.*`)・ログは写さない。上限: 5000 ファイル・100 MiB・深さ 20。**原本は読むだけ** |
| **押したときにだけ作る** | 起動・一覧 (`workspace.starters`)・作る前の確かめ (`workspace.createPreview`) では、何も作らない (既定のフォルダも)。作る前に、画面はどこに作られるかを出す |
| **作りかけを残さない** | 途中で失敗したら (初期化・複製・確かめ)、いま作ったフォルダと、いま作った (空の) 既定のフォルダの段だけを消す。前からあったフォルダ・ほかの人が置いたものは消さない。**消す前に、その道が今も自分の作ったフォルダか** (作った直後に覚えた `dev` と `ino` が同じ・リンクでない・実体の道が同じ) を確かめ、違えば消さない。作った直後の確かめ (実体の道) が合わないとき (途中の段がすり替わったとき) は、再帰では消さず、空のフォルダだけを消す `rmdir` にする (消せなければ残し、理由に書く) |
| **書けないフォルダ** | `EACCES`・`EROFS`・`ENOSPC` などは、「<場所> に作れませんでした: 書き込む権限がありません (EACCES)。別の場所に作るなら「場所を選んで開く」を…」と理由をつけて断る |
| **固定モード** | `DESIGNER_DATA_DIR` で固定しているときは、作成・複製を断る (一覧もサンプルを返さない) |
| **権限** | いま開いているワークスペースに利用者と権限の設定 (`access.json`) があれば、作成・複製に「編集」以上の役割が要る (「閲覧」の人・名乗っていない人は断る)。設定が無ければ、今までどおり制限しない。利用者名は自己申告 (本人確認ではない。[integration-ops.md](integration-ops.md) §7) |
| **前の複製を開く** | 「続きから開く」(`mode: "continue"`) は、サーバの記録 (`sample-copies.json`) から道を引き、いまも開けるものだけを開く。中身は変えない |

- 画面の「場所を選んで開く」(`workspace.open` の `path`) は、今までどおり道を受け取る (場所を選びたい人の入口。守りは従来の検査)。上の守りは、名前だけで作る入口のもの
- 選べるフォルダの範囲 (`HARMONY_ALLOWED_BROWSE_ROOTS`) の既定に、`HARMONY_WORKSPACES_DIR` (設定があれば) を足した (既定のフォルダに作ったワークスペースを「参照」でも選べるように)
- 試験: `backend/src/workspaceStarter.test.ts` (名前の決まり・`..`・リンク・壊れたリンク・大文字と小文字・同時の作成・書けないフォルダ・作りかけの片付け・すり替わったときに先のフォルダの中身が残る・作る場所がワークスペースか git の根・原本を変えない・配布の image の中身) / `backend/src/wsHandlers/workspaceStarter.handlers.test.ts` (道の引数を断る・固定モード・権限の無い利用者・続きから開く)

## 要求の上限

| 設定 | 既定 | 内容 |
|---|---|---|
| `HARMONY_MAX_WS_PAYLOAD_BYTES` | 32 MiB | WebSocket の 1 メッセージ。超えると接続を切る (ws の `maxPayload`) |
| `HARMONY_MAX_HTTP_BODY_BYTES` | 8 MiB | HTTP の 1 リクエストの本文。`Content-Length` が超えれば 413。chunked 転送 (Content-Length なし) は、本文を読みながら数えて打ち切る (`readLimitedBody`。AI 命名のルートで使用)。MCP の SDK は別に 4 MB で打ち切る |
| `HARMONY_MAX_WS_REQUESTS_PER_10S` | 3000 | 1 つの接続が 10 秒間に出せる要求の数。超えた要求は「要求が多すぎます」で断る (単一スレッドの backend が占有されないように) |

不正な値 (正の整数でない) は、既定に戻る。

### 重い読み取りの同時実行の上限

要求の数の上限とは別に、**全件を読む・検査する重い読み取りの、同時に走る本数**にも上限がある (`security/heavyReads.ts`)。複数の画面のタブと AI がいっせいに求めても、単一スレッドの backend の順番待ちが積み上がって、保存などの軽い操作まで待たされないようにするため。

| 設定 | 既定 | 内容 |
|---|---|---|
| `HARMONY_MAX_HEAVY_READS` | 4 | 同時に走らせる重い読み取りの本数 (正の整数)。超えた分は、先に来た順に順番待ち |
| `HARMONY_HEAVY_READ_WAIT_MS` | 60000 | 順番待ちの上限 (ミリ秒。0 で無期限)。超えると「重い読み取りが混み合っています…処理は始まっていません」で断る (code は `TIMEOUT`) |

- 対象: 設計書の入力 (`loadDesignInputFromRoot`)・スキーマ違反の検査・ファイルの健全性・検索の副の対象の読み込み・検索の走査・データの署名 (全ファイルの stat) の計算。データが変わらないあいだ使い回す結果を返すだけの呼び出しは、順番を待たない (署名の確かめだけは、計算とは別の枠で数える)
- 対象外 (上限の外): 1 件の読み書き・保存・一覧など軽い操作。順番が来た重い読み取りは、先に I/O の待ちへ番を譲ってから走る
- 測った結果 (retail を 100 倍にした約 2,900 件のワークスペースで、検索・検査・健全性を 50 本いっせいに求めたとき): 軽い操作の最大の待ちは、上限なしで 4.5 秒、上限ありで 0.24 秒。イベントループの最大の停止は 4.0 秒から 0.27 秒。重い読み取りの全部が終わるまでは、9 秒から 24 秒に延びる (順番待ちの代わり)。測り方: `scripts/dev/bench-concurrency.mts`

## AI (MCP) の権限

| 設定 | 内容 |
|---|---|
| `HARMONY_MCP_MODE=readonly` | 読み取りの tool だけを使える (設計を読む・点検する用途)。書き込み・削除・改名・保存・編集セッションの作成はできない。tools/list にも出ない。`designer__workspace_open` は通る (新規作成の `init: true` を除く) |
| `HARMONY_MCP_DENY=a,b` | 使わせない tool の名前 (`designer__` は省略できる。例: `remove_table,rename_entity`) |

読み取りの tool は、**許可リスト** (`security/mcpAccess.ts` の `READ_ONLY_TOOLS`) で決める。名前の規則では決めない (将来 `get_` で始まる書き込みの tool が増えても、読み取り専用の環境で通ってしまわないように、足すときに 1 件ずつ中身を確かめて足す)。リストに無い tool は、読み取り専用では使えない。リストはテスト (`hardening.test.ts`) でも固定している。

| 設定 | 内容 |
|---|---|
| `HARMONY_MCP_PROFILE` | AI に見せる tool の絞り込み (下の節。権限ではない) |
| `HARMONY_DOCS_DIR` | Resources / Prompts が資料 (`docs/spec`・`schemas/v3`・`ai-skills`) を探す場所。既定はリポジトリの根。見つからなければ警告を出して既定へ戻る |

## 接続の URL で作業先を決める (`?workspace=`、#1799)

`/mcp?workspace=<絶対の道>` (`/mcp-readonly` も同じ) で、接続ごとに作業先のワークスペースを決められる。決め方・使い方は [workspace-multi.md](workspace-multi.md) 5.5。守りの点:

- **守りは弱めない**: 接続トークン (`HARMONY_AUTH_TOKEN`)・Host・Origin の検査は、今までどおり、この URL を読む前 (HTTP の受け口) で効く。トークンを `?token=` で渡すときも同じ URL に重ねられる (ログでは隠す)
- **開けるフォルダは `workspace_open` と同じ**: `harmony.json` のある、準備のできたフォルダだけ (旧形式の項目だけが原因で直せるものは通す)。相対の道は断る。最近開いた一覧に足さず、最後に開いた作業先も変えない (共有の状態を変えない)。そのため、作業先の切り替えを使わせない `/mcp-readonly` でも使える
- **固定モード (`DESIGNER_DATA_DIR`) では、固定の作業先と同じものだけ**: 違う作業先は URL に書いても選べない
- **開けないときは、別の作業先へ落とさずに断る**: 接続は受け、道具と設計の資料 (`harmony://project/…`) の呼び出しを、理由と直し方の文で断る (code `WORKSPACE_UNAVAILABLE`)。`harmony.json` の `meta.id` で書かれたときも、繋がずに断る (worktree では同じになるため。見つかった道を挙げて、道で書くよう案内する)
- URL で決めた接続の `workspace_open` (違う作業先・`init: true`) / `workspace_close` は断る (code `WORKSPACE_PINNED`)。ほかの接続の作業先は変えない
- 書く道具は、任意の引数 `expectWorkspace` を受け、今の作業先と違えば書かずに断る (code `WORKSPACE_MISMATCH`)。書く道具の返りには作業先 (名前と道) が必ず出る
- 試験: `backend/src/mcpWorkspacePin.test.ts`・`mcpWorkspacePin.lockdown.test.ts`

## 書き込みが絶対にできない入口 (`/mcp-readonly`)

`http://localhost:5179/mcp-readonly` は、`/mcp` と同じ tool を、**読み取りだけ**で出す入口。顧客のレビュー用の AI など、書き込みが起きてはならない接続に使う。

- 環境変数 `HARMONY_MCP_MODE` が `full` でも、プロファイル (`?profile=flow` など) を重ねても、読み取り専用のまま (緩められない)。書く tool は一覧に出ず、呼んでも断られる。`workspace_open` の `init: true` (新規作成) も断る
- 読む tool・Resources・Prompts は使える。接続トークン (`HARMONY_AUTH_TOKEN`)・Origin の検査は `/mcp` と同じ
- **ワークスペースの切り替え (`workspace_open` / `workspace_close`) も使わせない**: 設計は変えないが、最近開いた一覧・ほかの画面への通知という共有の状態を変えるため。作業するワークスペースは、接続の側で決まる (接続の URL の `?workspace=`、固定モード `DESIGNER_DATA_DIR`、または画面で開いているもの)。一覧・状態・検査 (`workspace_list` `workspace_status` `workspace_inspect`) は使える
- **権限の分離ではない**: 同じ接続トークンで `/mcp` にも入れる。「書き込みが絶対にできない」のは、**この入口を通る接続**が、書く tool を持たない (一覧にも出ず、呼んでも断る) という意味。AI に `/mcp` の URL を渡さないこと、書ける接続が要らない環境では `HARMONY_MCP_MODE=readonly` と固定モード (`DESIGNER_DATA_DIR`) を併せて使うこと
- `?detail=brief` / `?profile=read` は重ねられる
- 試験: `backend/src/aiAids.test.ts`

## AI に見せる tool の絞り込み (プロファイル)

tool は 100 個を超え (144 個、`tools/list` の応答で約 93KB)、説明が毎回 AI の文脈に載る。作業の種類に合う tool だけを見せると、AI は選び間違えにくく、読む量も減る。**権限の仕組みではない** (権限は上の `HARMONY_MCP_MODE` / `HARMONY_MCP_DENY`。両方が掛かる)。

| 指定 | 見える tool | 数 (KB) | `detail=brief` の KB |
|---|---|---|---|
| 未指定 / `full` | すべて | 144 (93) | 58 |
| `flow` | 処理フローを作る・直す (+ 画面・テーブルを読む) | 77 (55) | 32 |
| `table` | テーブルを作る・直す (DDL・ER・テストデータ) | 62 (43) | 26 |
| `screen` | 画面・画面項目・ページレイアウト (+ 処理フロー・テーブルを読む) | 77 (51) | 31 |
| `doc` | 業務フロー・帳票・シーケンス・ビュー・汎用定義・規約・技術スタック・拡張を作る・直す | 82 (53) | 33 |
| `maint` | 保守 (一括保存・版の復旧・登録簿の修復・スキーマ移行・パック・ワークスペースの削除) | 46 (33) | 19 |
| `review` | 読み取り + レビューの指摘・コメント・マーカー | 73 (43) | 27 |
| `read` | 読み取りだけ (書き込みの tool とマーカーの書き込みは出ない。`workspace_open` の `init: true` も断る) | 68 (38) | 24 |

- 指定の方法: 接続の URL `http://localhost:5179/mcp?profile=flow`(カンマで複数: `?profile=flow,table` は和集合)、または環境変数 `HARMONY_MCP_PROFILE`。URL が優先
- `flow` `table` `screen` `doc` には、設計を直す共通の操作 (生成の記録 `record_generation`・改名・参照の付け替え・版を戻す) も入る。**すべての tool は、どれかのプロファイルに入る** (試験が見張る)
- `read` / `review` だけの接続は、`workspace_open` の `init: true` (フォルダと `harmony.json` の新規作成) も断る
- 空の `?profile=` は未指定として扱う (環境変数 `HARMONY_MCP_PROFILE` を使う)。環境変数に知らない名前を入れると、全接続が 400 になる
- どのプロファイルにも入る土台: ワークスペースの操作・`get_project_context`・`check_design`・`analyze_design`・`find_references`・マーカーを読む・版の一覧・タブの操作 (`read` 以外は、マーカーの書き込みも)
- 絞った接続は、一覧に出ない tool を呼んでも断る (名前を知っていても使えない。AI と利用者が、見えているものを同じにするため)。知らないプロファイル名は、接続を 400 で断る
- KB は 2026-10-24 の実測 (`tools/list` の応答の、UTF-8 のバイト数。日本語は 1 文字 3 バイトなので、文脈に載る量の目安になる。注釈を含む)。tool が増えれば変わる。規則 (`security/mcpProfiles.ts`) の各行がいまの tool に当たっていること、`read` に書き込みの tool がないことは、試験 (`mcpServer.test.ts`) が見張る

## tool の説明を短くする (`detail=brief`) と、注釈

- **`?detail=brief`** (または環境変数 `HARMONY_MCP_DETAIL=brief`。URL が優先): `tools/list` の説明を最初の 1 文にし、引数の説明 (`description`) を省く。型・必須・列挙・注釈は残る。ただし、保存の既定が予行の tool の `apply` と、使い方が説明にしかない `edits` の説明は残し、説明に「既定は予行」を足す。説明の最初の 1 文は、括弧の中の「。」では切らない。**全 tool で約 4 割減 (93KB → 58KB)**。詳しく知りたい tool は **`designer__get_tool_guide`** (`name` を指定。完全な説明・引数・注釈・入っているプロファイル。省略すると名前の一覧) で引く。`?profile=` と重ねられる (`?profile=flow&detail=brief`)。知らない値は 400
- **注釈** (`annotations`): 全 tool に付く。`readOnlyHint` (読み取り専用の許可リストと同じ。ただし、画面の表示・作業の状態を変える `open_tab` `close_tab` `switch_tab` `navigate_screen` `workspace_open` `workspace_close` は false — `init: true` の新規作成や `force: true` の破棄が、「読むだけは確認なしで許可」の環境で通らないように)・`destructiveHint` (足すだけの `add_*` などは false、上書き・削除は true)・`idempotentHint` (同じ引数で繰り返しても結果が変わらない `save_*` `update_*` `delete_*` など)・`openWorldHint: false`。AI の実行環境が、読むだけの tool を確認なしで許可するなどに使う。注釈が増える分 `tools/list` は約 11KB 大きくなる
- **呼び出しの記録**: tool を呼ぶたびに、サーバのログ (`logs/harmony-mcp-YYYY-MM-DD.log`。保持は既定 7 日) に 1 行 `{ category: "mcp", tool, ok, ms, error? }` を残す。**引数と結果は残さない**。残るのは tool の名前 (80 文字まで)・成否・時間と、失敗したときの文の先頭 120 文字だけ (失敗の文には、id・パスが入り得る。トークンなどの秘密はマスクされる)。断られた呼び出し (読み取り専用・プロファイル) も残る。集計は `npm run mcp:report [-- --days 7]` — tool ごとの回数・失敗率・p50 / p95 と、多い失敗。5 回以上呼ばれて 3 割以上失敗する tool は、説明・資料が分かりにくい可能性として挙げる
- **エラーの直し方**: 失敗の文に `直し方: …` を添える (id の形・一覧で確かめる tool・ワークスペースの探し方・保存前の `validate_design`)。すでに案内のある文、設計の id と関係のない「見つかりません」(git・履歴・通知先など) には足さない
- `designer__get_tool_guide` は、`HARMONY_MCP_DENY` で拒否した tool・読み取り専用で使えない tool を、一覧にも詳細にも出さない

## AI が読む資料と手順 (Resources と Prompts)

tool とは別に、AI が自分で探して読めるようにする。**読み取り専用**。

- **接続時の案内** (`initialize` の `instructions`): 最初に `designer__get_project_context` を呼ぶこと、資料の入口、直したら `check_design` を 0 件にすること、schema は設計者の判断であること
- **`designer__get_project_context`** (読み取りの tool): 設計全体の要約。プロジェクト名・技術スタック・件数・種類ごとの設計の id と名前 (既定 60 件まで。`limit` で 500 まで)・規約の数・未解決のマーカー (人から AI への指示・質問、先頭 10 件)・次に使う tool と資料。工程やカラムの中身は載せない
- **Resources**: `harmony://docs/<名前>` (`ai-index` `glossary` `codemap` `recipes` `patterns` `decisions` の許可リスト)・`harmony://decisions/<名前>` (設計判断の記録)・`harmony://spec/<名前>/sections` と `harmony://spec/<名前>/<n>` (大きな仕様書を章ごとに読む。0 = 前書き)・`harmony://spec/schema-index` (スキーマの索引)・`harmony://project/context` (上と同じ。tool と同じ権限・プロファイルで守る — `HARMONY_MCP_DENY=get_project_context` なら読めない)・`harmony://docs/ai-index` ([AI-INDEX.md](../AI-INDEX.md))・`harmony://spec/index` (仕様書の索引 `docs/spec/index.json`)・`harmony://spec/<名前>` (仕様書)・`harmony://schema/index` と `harmony://schema/<種類>` (JSON Schema)・`harmony://schema/<種類>/<定義名>` (定義 1 つと、それが参照する定義だけ — 処理フローのスキーマ 92KB を、必要な部分だけ読む。工程 26 種類のような大きな union は中身まで辿らず、名前だけ示す)。`resources/list` に全部が出る (仕様書は状態と要約つき。Prompts として出すスキルのうち SKILL.md があるものすべての付属ファイルの一覧 `harmony://skill/<名前>/files` も含む。SKILL.md だけのスキルの分も出る)
- **スキルの付属ファイル**: `harmony://skill/<名前>/files` (一覧) と `harmony://skill/<名前>/<パス>` (1 ファイル。パスは複数の階層)。Prompts の本文が参照する `ai-skills/<名前>/templates/**`・`golden-examples/**` を、リポジトリを持たない外の業務プロジェクトから読むため。守り: ① `<名前>` は Prompts として出すスキル (下記) だけ ② フォルダは lstat 相当で辿り、シンボリックリンクは (ファイルもフォルダも) 辿らない・一覧に載せない ③ 読むのは「列挙した一覧にあるパスと完全一致」したときだけ (URI の文字列をパスに直接使わない。`..`・絶対パス・一覧にないパスは断る) ④ 上限: 2000 件・深さ 12・1 ファイル 1 MiB (超えたものは載せず、一覧の `note` に件数を書く) ⑤ NUL を含むファイルはテキストでないとして断る。mimeType は拡張子から (`.md` markdown・`.json` json・他は text/plain)。使い方: [mcp-design-access.md](mcp-design-access.md)
- **Prompts**: 設計の作成・点検用のスキルだけ — `create-flow` `review-flow` `generate-code` `generate-tests` `import-md` `rename-screen-ids` `test-strategy`。リポジトリの開発用 (`issues` `review-pr` `publish-*` など) は出さない。引数は `arguments` に 1 本の文字列 (スキルの `$ARGUMENTS` に入る)
- **安全**: 読めるのは、ディレクトリの中身から作った許可リストにある名前だけ。URI の中の名前を、パスに直接使わない (`..` やパスの区切りは、断る)。資料が同梱されていない配置 (`HARMONY_DOCS_DIR` も見つからない) では、資料の一覧は `project/context` だけになる
- **資料の置き場**: リポジトリの根 (`docs/AI-INDEX.md`・`docs/spec`・`schemas/v3`・`ai-skills`)。配布 image では、Dockerfile がこれらを `/app` に同梱する。別の場所に置くなら `HARMONY_DOCS_DIR`

## 古い画面の検知 (版の食い違い)

配布 image を新しい版に差し替えても、開きっぱなしのブラウザのタブは古い画面のままサーバにつながる。古い画面は、ワークスペースの開き方などが新しいサーバと食い違い、AI が閉じたワークスペースを古いタブが開き直す、といった不整合を起こす (#1572)。

- **版の識別子**: `vite build` のたびに 1 つ作る ID (時刻 + 乱数)。画面のバンドルに `__HARMONY_BUILD_ID__` として埋め込み、`dist/build-id.txt` にも書く。同じ dist から出た画面とサーバは、必ず同じ値になる
- **サーバ側**: `HARMONY_STATIC_DIR/build-id.txt` を読んで自分の版とする (`backend/src/buildId.ts`)。静的配信なし (dev) やファイルが無い・空・不正な形のときは版なし。WebSocket の `register` を受けたら `{ "type": "registered", "buildId": "…" }` を返す (版なしなら `buildId` を省く)。`/health` の詳細 (loopback のみ) にも `buildId` が出る
- **画面側**: `registered` の `buildId` を自分の ID と比べる (`frontend/src/utils/buildVersion.ts`)。**両方あって違うときだけ**古い画面とする。dev・単体テスト (画面の ID なし) やサーバが版を持たないときは比べない
- **古い画面の間**: 画面上部に「Harmony が更新されました。再読み込みしてください」と再読み込みボタンのバナーを出し、ルーティングの見張りの `workspace.open` (初回の復元と URL に合わせた切替) を発行しない。再読み込みで新しい画面になれば解消する
- 自動で再読み込みはしない (編集中の内容を失わせないため)。ID は秘密ではない (`build-id.txt` は画面の静的ファイルとして、トークンなしで見える)

## 限界 (正直に)

- WebSocket の 1 メッセージが上限を超えると、接続が切れる (close 1009)。画面は再接続するが、そのとき超えた内容を保存できていない (20 MB を超える設計 JSON は、健全性の検査でも「大きすぎる」と知らせる)。上限は `HARMONY_MAX_WS_PAYLOAD_BYTES` で上げられる
- 通信は暗号化しない (`ws://` / `http://`)。公開するなら、前段にリバースプロキシ (TLS) を置く
- 接続トークンは 1 つの共通の値。利用者ごとの権限・監査はない ([ロードマップ] 第 5 弾)
- 待ち受けの宛先の**既定**は `0.0.0.0` のまま (WSL2 の経路のため。#302)。絞るのは `HARMONY_LISTEN_HOST` を設定したときだけ (上の「待ち受けの宛先」)。設定しない環境では、ファイアウォール・コンテナの公開ポートの設定で絞る。既定そのものを `loopback` に変えるのは 2 段目の候補 (利用者の WSL2 の実機で `HARMONY_LISTEN_HOST=loopback` をしばらく使って確かめてから。変えるなら配布 image の `Dockerfile` に `ENV HARMONY_LISTEN_HOST=0.0.0.0` が要る)
- Origin の許可リストの `5183` (lockdown の E2E 用の画面の番号) は、配布 image (`NODE_ENV=production`) でも外していない (E2E の経路に触れるため。Host と同じ localhost の Origin は別の条件で通るので、実害は小さい)
