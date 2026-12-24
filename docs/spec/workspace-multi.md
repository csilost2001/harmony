---
description: "PR #679 シリーズで導入する「同時複数ワークスペース対応」の正規仕様。 本書は v1 仕様 [workspace.md](workspace.md) の拡張 (v2) として位置付ける。"
status: current
category: ops
---

# マルチワークスペース対応仕様 (workspace-multi)

PR #679 シリーズで導入する「同時複数ワークスペース対応」の正規仕様。
本書は v1 仕様 [workspace.md](workspace.md) の拡張 (v2) として位置付ける。

---

## 1. 背景

PR #676 (workspace v1) では「1 サーバ = 1 active workspace」を原則とし、`docs/spec/workspace.md` 8.1 で同時複数 workspace 対応を「将来対応」と明記した。

#683 シリーズ (サーバ側 draft 管理 + 全エディタ明示保存) の完了により、localStorage がほぼ廃止されサーバ側の `data/.drafts/` に作業コピーを保持するモデルへ移行した。これにより #679 の設計が大幅に簡素化され、本書で再構成した v2 設計を確定する。

具体的な変化点:
- v1 では「1 サーバ = 1 active」が原則
- #683 で localStorage 依存がほぼ消え、サーバ側 draft 管理導入
- 本仕様 (v2) で per-session active state + URL への wsId 埋め込みを導入し、ブラウザタブ単位で独立した active workspace を持てるようにする (MCP は stateless で要求ごとの一時的な接続になる。作業先は、接続の URL に `?workspace=` があればその作業先、無ければ「最後に明示的に開いたワークスペース」。§ 5.2・§ 5.5)

---

## 2. 用語定義 (v1 からの追加・変更)

v1 用語定義は [workspace.md § 1](workspace.md) を参照。本書は差分のみ定義する。

| 用語 | 説明 |
|------|------|
| connection / clientId | WS 接続 1 本 (= ブラウザタブ 1 つ) または MCP の 1 要求。`wsBridge` が払い出す文字列 ID。MCP は stateless なので、要求ごとに新しい ID で接続し、終わったら切る |
| per-session active workspace | connection ごとに持つ active workspace。v1 の global active に代わる。ブラウザタブは互いに独立。MCP の要求は、接続時の初期値 (最後に開いたワークスペース) を引き継ぐだけで、要求をまたいで独立した作業先は持てない |
| wsId | recent エントリの `workspace.id` (UUID)。URL に埋め込まれ、broadcast の宛先絞り込みキーになる |
| ConnectionContext | `{ clientId, activePath, lockdown }` の 3 フィールドを持つ per-session state オブジェクト |
| WorkspaceContextManager | `Map<clientId, ConnectionContext>` を管理する backend クラス |
| VSCode モデル | 1 ブラウザタブ = 1 active workspace。切替時はアプリタブ全 close → 新 wsId URL navigate。並行編集は新ブラウザタブで行う |

---

## 3. URL 設計 (D-1)

### 3.1 新 URL 規約

全ページ URL に wsId を埋め込む: `/w/:wsId/<元ページパス>`

| 旧 URL | 新 URL (例) |
|--------|-------------|
| `/screen/list` | `/w/abc-123-uuid/screen/list` |
| `/table/edit/customer` | `/w/abc-123-uuid/table/edit/customer` |
| `/process-flow/edit/order-flow` | `/w/abc-123-uuid/process-flow/edit/order-flow` |

### 3.2 横断ページ (wsId なし)

workspace 一覧・選択画面は workspace-agnostic のため wsId を持たない:
- `/workspace/list` — ワークスペース一覧
- `/workspace/select` — ワークスペース選択 (フルスクリーン welcome)

### 3.3 Backward compat

**旧 URL の backward compat は実装しない。** リリース前のためブックマーク互換は考慮しない (`feedback_no_backward_compat_pre_release.md` と整合)。

### 3.4 リロード時の復元

1. URL の `:wsId` を `workspace.open(id=...)` で active 化
2. recent miss (該当 wsId がない) の場合は `/workspace/select` へ redirect

実装対象 PR: R-4 (#702)

---

## 4. タブと workspace の関係 (D-2、VSCode モデル)

### 4.1 1 ブラウザタブ = 1 active workspace

- 1 つのブラウザタブは常に 1 つの workspace のみを active として持つ
- ブラウザタブ内で並行に複数 workspace を表示することはできない
- 別 workspace を並行で見たい場合は **新ブラウザタブで開く**

### 4.2 ブラウザタブ内の workspace 切替フロー

1. WorkspaceIndicator のドロップダウンまたは `/workspace/list` から別 workspace を選択
2. アプリ側が現在のアプリタブを全 close (`clearPersistedTabs()` + `gjs-*` 削除)
3. 新 wsId の URL `/w/<新wsId>/<同じページ or デフォルト>` へ navigate
4. backend に `workspace.open(id=新wsId)` を request、broadcast 受信で active 復元

### 4.3 関連既存実装

現行 `frontend/src/components/AppShell.tsx:106-148` で「workspace 切替時に `clearPersistedTabs()` + `gjs-*` 削除 + `window.location.reload()`」を実装している。本仕様 (R-4) でこれを `reload()` → `navigate(新wsId URL)` に書き換える。

---

## 5. Backend per-session active state (D-3)

### 5.1 ConnectionContext

```ts
type ConnectionContext = {
  clientId: string;       // WS connection ID (MCP は要求ごとに払い出す一時的な ID)
  activePath: string | null;
  lockdown: boolean;      // global flag のコピー (env DESIGNER_DATA_DIR 由来)
};
```

`WorkspaceContextManager` が `Map<clientId, ConnectionContext>` を管理する。

### 5.2 ライフサイクル

| イベント | 処理 |
|----------|------|
| WS 接続時 | clientId 払い出し + context 作成。初期 `activePath` は「新しい接続の既定」(`_globalDefaultPath`、最後に開いたワークスペース) or null |
| WS 切断時 | `Map` から remove |
| MCP 要求 | MCP は stateless で、要求ごとに新しい clientId で接続を作り、終わったら切る (`sessionIdGenerator: undefined`)。作業先 = 接続の URL に `?workspace=<絶対の道>` があれば**その作業先** (§ 5.5。要求ごとに URL を読む)、無ければ**最後に明示的に開いたワークスペース** (画面の選択・一覧・切り替え、または MCP の `designer__workspace_open`。`recent.lastActiveId`)。起動時にも復元される。1 要求の中では作業先は一貫する (要求ごとに接続して `activePath` を持つ)。書く道具の返りには作業先 (名前と道) が必ず出る。AI は、書く前に `designer__get_project_context` (結果の `workspace`) か `designer__workspace_status` で作業先を確かめ、取り違えを止めたいときは書く道具に `expectWorkspace` を付ける (MCP の `instructions` にも書く) |
| 最後に開いたワークスペース | 画面か MCP でワークスペースを**明示的に開く**と、`recent.lastActiveId` と「新しい接続の既定」(`_globalDefaultPath`) を同時に更新する (`markLastActive`)。recent から外したものが最後に開いたものだったときも既定を外す (`removeRecentWorkspace`)。**閉じる**ときは、閉じるワークスペースが最後に開いたものと同じときだけ、既定を外す (`clearLastActiveIfSame`。別のタブが別のワークスペースを開いているなら、既定はそのまま)。MCP の close は、その要求の作業先が無ければ何もしない (「開いているワークスペースはありません」)。すでに開いている接続 (ブラウザのタブ) の `activePath` は変えない。lockdown では何もしない |
| 画面の復元の open | ブラウザタブの再読込・WebSocket の再接続・URL の同期で、画面が送る `workspace.open` には `restore: true` が付く。そのタブの接続の `activePath` だけを決め、最後に開いたワークスペース (= AI の作業先) は変えない。古いタブが再接続しただけで、AI の書き込み先が動かないようにするため。ただし最後に開いたワークスペースが空のときだけは、取り違える相手がいないので、復元したワークスペースで埋める (画面で見ているのに AI の作業先が無い、を避ける) |
| lockdown | env `DESIGNER_DATA_DIR` 設定時、全 context の `activePath` が env 値固定 |

### 5.3 公開 API の per-session 化

旧グローバル API から per-session API へ移行する:

| 旧 API | 新 API |
|--------|--------|
| `getActivePath()` | `getActivePath(clientId)` |
| `setActivePath(path)` | `setActivePath(clientId, path)` |
| `clearActive()` | `clearActive(clientId)` |
| `requireActivePath()` | `requireActivePath(clientId)` |

`recentStore` は global のまま (read/write は引き続き `withWriteLock` で直列化)。

### 5.4 projectStorage の per-session 化

`backend/src/projectStorage.ts` の全公開関数 entry で `requireActivePath(clientId)` を呼ぶ形に書き換える。

手順:
1. 関数開始時に `const root = requireActivePath(clientId)` で root スナップショット取得
2. 以降の全 I/O は `root` 変数に対して実施
3. これにより、操作中に workspace 切替が起きても書き込み先が分散しない (v1 の root スナップショット規約を per-session に拡張)

実装対象 PR: R-2 (#700)

### 5.5 MCP の接続ごとの作業先 (#1799)

2 つの AI が同じ backend に繋ぎ、別のワークスペースを開くと、作業先は後から開いた方にそろい、先の AI の書き込みが別のワークスペースに入った (調べの報告書 [mcp-coverage-2026-12.md](../reports/mcp-coverage-2026-12.md) の A2・4 章)。いちばん多い形は、同じ設計のリポジトリを git の worktree で 2 つの作業フォルダに分け、それぞれの作業フォルダの AI が同じ backend を使う形で、2 つの `harmony.json` の `meta.id` (と `meta.uuid`) は同じになる。

**決めたこと**

| # | 決め | 実装 |
|---|---|---|
| 1 | 接続の URL で作業先を決める: `/mcp?workspace=<絶対の道>` (`/mcp-readonly` も同じ。`?profile=`・`?detail=` と重ねられる)。stateless のまま、要求ごとに URL を読んで、その要求の接続の `activePath` にする。その接続の読み書き・点検・書き出し・履歴・資料 (Resources)・編集セッションは、すべてその作業先に行く | `mcpHttp.ts` → `resolveWorkspacePin` (`mcpWorkspace.ts`) → `connect(clientId, path, pin)` (`workspaceState.ts`) |
| 2 | 値は絶対の道で書く。id として受けるのは、道ごとに一意なものだけ: 最近開いた一覧の id (`designer__workspace_list` の `id`。道ごとに作る乱数なので、worktree でも重ならない) と、固定モードの `lockdown`。**`harmony.json` の `meta.id` は受けない**: 書かれたら、繋がずに断り、見つかった作業先の道 (最近開いた一覧・いま繋がっている接続の作業先) を挙げて「道で書いてください」と案内する (1 つしか見つからなくても断る)。worktree では `meta.id` が同じになり、しかも URL の道で決めた作業先は最近開いた一覧に入らないので、`meta.id` からは取り違えずに引く手段が無いため。相対の道は断る (backend の起動した場所で意味が変わるため) | `resolveWorkspaceId` |
| 3 | 開けない作業先 (無い・`harmony.json` が無い・壊れている・知らない id・`harmony.json` の id・固定モードの作業先と違う・`workspace` が 2 つ以上・空) は、**別の作業先へ落とさない**。接続は受け、道具と資料 (`harmony://project/…`) の呼び出しを、理由と直し方 (`.mcp.json` の url を直す) の文で断る (code `WORKSPACE_UNAVAILABLE`)。HTTP の段で断らないのは、接続が失敗すると AI が断りの文を読めず、利用者に直し方を伝えられないため。要求ごとに読み直すので、あとでワークスペースを作れば次の要求から通る | `WorkspacePinError` |
| 4 | URL で決めた接続の `workspace_open` は、同じ作業先なら何もせずに成功、違う作業先と `init: true` は断る。`workspace_close` は断る (code `WORKSPACE_PINNED`)。どちらも、ほかの接続の作業先・最後に開いた作業先 (`recent.lastActiveId` と新しい接続の既定)・最近開いた一覧を変えない。画面への `workspace.changed` も出さない。`workspace_status` / `workspace_list` の返りに `connection.workspaceFromUrl` (と開けない理由 `error`) が出る | `mcpServer.ts` の `pinnedWorkspaceTool` / `withPinInfo` |
| 5 | URL で決めない今の使い方は、そのまま (最後に明示的に開いたワークスペース)。書く道具は、任意の引数 `expectWorkspace` (絶対の道。最近開いた一覧の id も受ける) を受け、今の作業先と違えば**書かずに断る** (code `WORKSPACE_MISMATCH`)。`harmony.json` の `meta.id` は、決め 2 と同じ理由で一致とみなさず、道で書くよう案内する。`expectWorkspace` は handler に渡さない | `checkExpectWorkspace` |
| 6 | 書く道具の返りに、作業先 (名前・道・id、URL で決めたときは `fromUrl: true`) を必ず出す。**content の数は変えず、どの content も読めるまま**にする。content ごとに見て、JSON のオブジェクトの content があれば、その最初のものの先頭に `_workspace` (設計の中身ではない印。`_mcpSource` と同じ扱い) を入れる (返りが JSON 1 つの道具も、1 つ目 = 文・2 つ目 = JSON (`version` など) の道具も、断りの返りの JSON (`reason`・`currentVersion`) も)。無ければ、JSON でない最後の文の末尾に `作業先: 「名前」 (道、id: …)` の行を足す (断りの返りは、末尾の `[code: …]` を崩さないよう足さない)。複数の content をつなぐと 1 つの JSON になる返り・JSON の配列だけの返りは文を変えない。どの形でも結果の `_meta.workspace` にも入れる。書く道具に `_workspace` が渡されたら (返りの JSON をそのまま渡し直したとき)、引数の最上位とオブジェクトの引数の最上位から取り除いて書く | `withWorkspaceInResult` / `stripWorkspaceMarker` |
| 7 | 書く道具は、道具の定義から機械的に決める: 読み取りの許可リスト (`READ_ONLY_TOOLS`) に無く、ワークスペースの管理 (`designer__workspace_*`) でない道具。`expectWorkspace` は、その道具の `inputSchema` に一覧を作るときに足す (道具 1 つずつの定義・handler は変えない) | `isWriteTool` / `withExpectWorkspaceArg` (`tools.ts`) |
| 8 | 固定モード (`DESIGNER_DATA_DIR`) では、固定の作業先の道か、固定の id `lockdown` だけを通す (`meta.id` は決め 2 と同じく断る)。違う作業先は、URL に書いても選べない (守りを弱めない) | `resolveWorkspacePin` |

**中で ID だけを鍵にしている所の点検** (同じ `meta.id` の 2 つの作業先が混ざらないか): backend の作業先ごとの状態は、どれも作業先の**絶対の道**を鍵にしている — 接続の `activePath`・画面への知らせの `wsId`・編集セッションと下書きの履歴の入れ物 (`editSessionService`。置き場は作業先の中の `.edit-sessions/`・`.edit-sessions-history/`)・保存前の版 (`<作業先>/.harmony-backups/`)・ファイルの監視 (`ExternalChangeWatcher`。自分の書き込みの記録はファイルの絶対の道)・改名の取り消しと錠 (`renameEntityUndo`・`renameLock`)・置き換えの取り消し・複数ファイルの操作の復旧 (`operationJournal`)・データフォルダの読みの控え・派生 uuid の種の控え (`projectStorageEntityId`。鍵はフォルダの道。種そのものは `meta.uuid` で、同じ設計なら同じになるのが正しい)。最近開いた一覧の id は道ごとに作る乱数なので、worktree でも重ならない。`meta.id` で引く所は作らない (決め 2。URL と `expectWorkspace` は `meta.id` を受けない)。試験 (`mcpWorkspacePin.test.ts`) は、同じ `meta.id`・`meta.uuid` で道が違う 2 つの作業先に、2 つの接続が同時に書き続け、途中で 3 つ目の接続が作業先を切り替え続ける形で、読み書き・画面への知らせ・保存前の版・ファイルの監視・編集セッション・下書きが混ざらないことを確かめる。

**選ばなかった案**

- **全部の道具に `workspace` 引数を足す** (報告書の案 3): 1 回ごとに明示できるが、152 個の説明と入力の形が増え、付け忘れると今と同じになる。接続の URL は、作業フォルダごとの `.mcp.json` に 1 回書けば済み、付け忘れが無い
- **作業フォルダごとに backend を起動する** (案 4): コードは変えずに今日からできるが、常駐が増え、`.mcp.json` の口が作業フォルダごとに違う必要があり、配布のコンテナの形では難しい。固定モードのコンテナで 2 つ目の作業フォルダを使うときの選択肢としては残る (下の使い方)
- **MCP を stateful にして、接続 (session) に作業先を覚えさせる**: stateless の決め ([0007](../decisions/0007-mcp-stateless.md)) を崩し、接続の切れ目・再接続の扱いが増える。URL は要求ごとに付くので、stateless のままで足りる
- **開けない作業先を HTTP 400 で断る**: 断りの文が AI に届かない (接続の失敗として扱われる)。道具の呼び出しで断れば、AI が直し方を利用者に伝えられる。どちらも別の作業先へは落とさない
- **作業先を返りの別の content として足す**: content の文を全部つないで JSON として読む使い方 (並んで進めている書く道具の版の確かめ #1797 で見つかった) を壊すため、JSON の中の `_workspace` と、文の最後の行にした
- **`harmony.json` の `meta.id` を受け、同じ id が 2 つ見つかったときだけ断る**: URL の道で決めた作業先は最近開いた一覧に入らないので、2 つ目が見えないまま 1 つ目へ繋がり、取り違える (レビューで見つかった)。`meta.id` は常に断り、道で書かせる
- **同じ id が 2 つあるとき、最近開いた方を選ぶ**: 取り違えをもう一度作る
- **URL で決めた接続の `workspace_open` (違う作業先) を、その要求だけ切り替えて成功にする**: stateless では次の要求で URL の作業先に戻り、AI が「開いた」と思い込む。断って URL を直すよう案内する

**使い方 (作業フォルダごとの `.mcp.json`)**

1. URL の形: `http://localhost:5179/mcp?workspace=<絶対の道>` (例 `…?workspace=/workspaces/app/design`)。道は URL の中なので、空白・`#`・`&` などは `%20` のようにエンコードする。`harmony.json` の id では書けない (git の worktree では同じになるので、書くと断る)
2. 作業フォルダごとの `.mcp.json` の `harmony-mcp` の `url` を、その作業フォルダのワークスペースの道にする (本体の作業フォルダは `…?workspace=/workspaces/app/design`、worktree は `…?workspace=/workspaces/app/.claude/worktrees/x/design`)。`?profile=flow&workspace=…` のように重ねられる。Codex は `.codex/config.toml` の `url` を同じように直す
3. 開発コンテナ・配布のコンテナの backend では、**道はコンテナの中から見える道**で書く (ホストの道ではない)。2 つ目の作業フォルダも、コンテナの中から見える場所にマウントされている必要がある
4. 固定モード (`DESIGNER_DATA_DIR`) で動いているコンテナは、固定の作業先しか選べない。2 つ目の作業フォルダを使うには、(a) `DESIGNER_DATA_DIR` を外して起動し直し、2 つの作業フォルダをコンテナの中から見える場所にマウントして、それぞれの `.mcp.json` に `?workspace=<コンテナの中の道>` を書く、または (b) 2 つ目の作業フォルダ用に、`DESIGNER_DATA_DIR` をそちらにしたもう 1 つのコンテナを別の口 (`HARMONY_PORT`) で起動し、その作業フォルダの `.mcp.json` の url をその口にする
5. `?workspace=` を書かない今の使い方は、そのまま動く (作業先は最後に開いたワークスペース。ほかの AI・画面が別のワークスペースを開くと移る)。書く道具の返りの `_workspace` (か最後の行) で作業先を確かめ、取り違えを止めたいときは `expectWorkspace` を付ける

---

## 6. Broadcast wsId scoping (D-4)

### 6.1 シグネチャ変更

```ts
broadcast({
  wsId: string | null,
  event: string,
  data: unknown,
  excludeClientId?: string
}) → void
```

`wsId` には actor session の `activePath` (絶対パス) を渡す。実装は以下:

- `wsId` が path 文字列 → `WorkspaceContextManager.getClientIdsByPath(wsId)` で同 path を active にしている session のみに配信 (= 同 workspace を見ているブラウザタブ)
- `wsId === null` → 全 active session に配信 (用途は § 6.3 で限定列挙)

通常の resource 系 broadcast (`screenChanged` / `tableChanged` 等) では `wsId: <actorActivePath>` を渡す。

### 6.2 対象 broadcast (全 workspace scoped)

すべての resource 系 broadcast は **wsId scoping 必須** (= 同 workspace を見ているセッションのみに配信)。

| event | 配信元 | 配信先 |
|-------|--------|--------|
| `workspace.changed` | `wsBridge.workspace.open` / `workspace.close` | actor の新 / 旧 activePath を持つ session |
| `projectChanged` | `harmony.json` 書換時 | actor activePath |
| `screenChanged` | screens 書込み / 削除 / リネーム時 | actor activePath |
| `screenItemsChanged` / `screenEntityChanged` | `screens/<id>.json#items[]` 書込み時 (Phase 4-β migration 後は screen entity に embed、#712) | actor activePath |
| `tableChanged` | tables 書込み / 削除時 | actor activePath |
| `processFlowChanged` | actions 書込み / 削除時 | actor activePath |
| `viewChanged` / `viewDefinitionChanged` | views / view-definitions 書込み時 | actor activePath |
| `sequenceChanged` | sequences 書込み時 | actor activePath |
| `extensionsChanged` | `extensions/*.json` 書込み時 (steps / fieldTypes / triggers / dbOperations / responseTypes) | actor activePath |
| `customBlocksChanged` | custom-blocks.json 書込み時 | actor activePath |
| `erLayoutChanged` / `screenFlowPositionsChanged` | レイアウト保存時 | actor activePath |
| `conventionsChanged` | conventions/catalog.json 書込み時 | actor activePath |
| `editSession.created` / `attached` / `detached` / `roleChanged` / `update` / `saved` / `discarded` / `expired` | EditSession ライフサイクル全般 (#897 で旧 `draft.changed` / `lock.changed` を統合) | actor activePath |

### 6.3 `wsId === null` (全配信) の用途

`wsId === null` は **設計上のフォールバック** であり、resource 系 broadcast で使ってはならない。現状の正当な用途:

- **全 session 通知系** が将来必要になった場合の予約 (例: server 再起動予告、global error)
- 現時点で実装側に該当ケースなし

resource 系で `wsId: null` を渡してしまうと、他 workspace を見ているブラウザタブに誤配信されてストア状態が汚染される。grep audit で `wsId: null` の混入を検知すること:

```bash
grep -rn 'wsId: null' backend/src/  # resource broadcast では 0 件であること
```

実装対象 PR: R-2 (#700) で導入、R-5 (#703) と post-merge 修正で全 broadcast を scoping 化完了 (2026-05-02)。

---

## 7. Draft の隔離 (D-5)

draft は **ワークスペース毎にファイルシステム上で物理隔離** される設計を採用する。実装上の path:

```
<workspace_root>/.drafts/<resourceType>/<id>.json
```

### 7.1 wsId path prefix を採用しない理由

メタ #679 / #683 D-12 では「global `data/.drafts/<wsId>/<resourceType>/<id>.json`」を想定していたが、以下の理由で **採用しない**:

- workspace folder が物理的な isolation 境界として既に機能している (path collision 不可能)
- workspace 削除時に draft も自然に消える (lifecycle の整合)
- enumeration の必要が生じれば path から workspace を辿れる (= 性能要件は workspace の中で完結)
- per-workspace 設計の方が単純で理解しやすい

### 7.2 migration

採用 path が **既存 (#683 PR-2 から)** と同一のため、**migration は発生しない**。

### 7.3 gitignore

- リポジトリ直下の `.gitignore` で `data/.drafts/` を ignore (legacy workspace = `<repo>/data/` 用)
- 各 workspace owner は **自身の workspace folder 内に `.drafts/` ignore ルール** を必要に応じて設定する責任がある (フレームワーク側では強制しない)

### 7.4 lockdown 互換

env `DESIGNER_DATA_DIR` 設定時、active workspace は env 値固定 (`<env_path>/.drafts/`)。他 workspace は存在しないので draft 隔離は自動的に成立。

### 7.5 onBehalfOfSession (#683 D-7) との関係

owner clientId と actor clientId が異なる場合でも、active workspace は actor の context で解決される。MCP の actor は、その要求のための一時的な clientId で、初期の作業先は接続の URL の `?workspace=` の作業先 (§ 5.5)、無ければ「最後に明示的に開いたワークスペース」(§ 5.2)。draft path の隔離も actor の active workspace 単位。

実装対象 PR: R-3 (#701) — spec 修正のみ (実装は #683 PR-2 で導入済み)

---

## 8. Dirty 確認 / store 設計 (D-6)

### 8.1 Dirty 確認ダイアログ

#683 で **dirty マーク + draft 永続化** として達成済み。本シリーズでは追加対応なし。

- タブヘッダーの dirty マーク (●) は #683 で実装済み
- 強制ロック解除時の引継ぎ UI は #683 D-5 で実装済み

### 8.2 frontend store の ws-keyed 化

**不要。** AppShell が workspace 切替時に `clearPersistedTabs()` + navigate (R-4 で書き換え) するため、各 store は新 wsId で fresh に起動する。`Map<wsId, Store>` 構造の導入は本シリーズに含めない。

---

## 9. lockdown 互換

env `DESIGNER_DATA_DIR` 設定時の挙動:

| 項目 | 挙動 |
|------|------|
| 全 connection の `activePath` | env 値固定 (変更不可) |
| workspace 切替操作 | 全 session で `LockdownError` |
| broadcast | wsId scoping するが、lockdown 時は実質 1 つの wsId (`lockdown` 固定) のみ存在 |
| recent read/write | 完全 skip (v1 と同じ) |
| draft path | `data/.drafts/lockdown/<resourceType>/<id>.json` |

v1 の lockdown 仕様 ([workspace.md § 4](workspace.md)) と後方互換を保つ。

---

## 10. リスクマトリクス

| リスク | 影響度 | 対応 PR | mitigation |
|--------|--------|---------|------------|
| `requireActivePath` snapshot 規約の per-session 化漏れ → A workspace の操作が B に書込む | **致命** | R-2 | `projectStorage.ts` 全公開関数を audit、entry 時 `requireActivePath(clientId)` に置換、unit test で per-session 隔離検証 |
| broadcast 誤配信で別 workspace タブが reload | 高 | R-2 | wsId 必須化 + unit test で wsId フィルタ検証、grep で旧 broadcast 全件改修確認 |
| MCP で workspace を切り替えると、他の AI の作業先も変わる。画面で別のワークスペースを開き直したときも変わる | 中 | R-2 | MCP は stateless で、作業先は最後に**明示的に**開いたワークスペースに揃える (session 単位の隔離はしない)。画面の復元の open (`restore: true`) と、別のタブ・AI が別のワークスペースを閉じる操作は、作業先を動かさない (`wsHandlers/workspace.test.ts` で検証)。残るのは、利用者が画面で別のワークスペースを開き直す・別の AI が `workspace_open` するときで、AI は書く前に `get_project_context` の `workspace` か `workspace_status` で確かめられる (`instructions` にも明記)。AI が作業先を固定する手段は、接続の URL の `?workspace=` (§ 5.5、#1799)。URL で決めた接続は、ほかの接続の `workspace_open` で動かず、自分の `workspace_open` / `workspace_close` でほかの接続を動かさない。URL で決めない接続も、書く道具の返りの作業先と `expectWorkspace` で取り違えに気づける・止められる |
| URL `/w/:wsId/` 切替時に AppShell guard が無限ループ | 中 | R-4 | initial hydration はリロードしない既存ガード (`AppShell.tsx:114-149`) を per-session 化、e2e で navigate チェック |
| draft path isolation | 低 | R-3 | per-workspace folder が物理 isolation 境界。migration 不要。workspace 隔離を unit test で確認 (#701) |
| lockdown 時の per-session 動作 | 中 | R-2/R-4 | env `DESIGNER_DATA_DIR` 設定時 test ケース追加、全 session の activePath が env 値固定であることを assertion |
| broadcast subscriber 多重登録 | 低 | R-5 | wsId 切替時に unsubscribe → subscribe しなおす |
| `recentStore` write の per-session 競合 | 低 | R-2 | global `withWriteLock` で従来通り直列化、active 切替の write は session 識別子と一緒に upsert |

---

## 11. テスト戦略

### 11.1 unit (vitest)

- per-session active 隔離: 2 clientId で別 workspace active → 各 `getActivePath(clientId)` が独立した値を返す
- broadcast wsId フィルタ: wsId が異なる session には配信されないことを unit test で検証
- `projectStorage` per-session スナップショット: in-flight 操作中の workspace 切替で書込み先が混在しないことを確認
- draft path 隔離: 2 clientId (別 workspace) で同一 id の draft を作成 → 互いに独立、削除も独立 (`draftStore.test.ts` — workspace 隔離 describe)
- URL `/w/:wsId/` parse: wsId 抽出と workspace.open への連携

### 11.2 integration (backend/src/httpTransport.test.ts 拡張)

- MCP は stateless: ある接続で `designer__workspace_open` した後、新しい接続 (次の要求) でも同じワークスペースで動く。`designer__workspace_close` の後は未選択に戻る (`mcpServer.test.ts`)
- 接続の URL の作業先 (§ 5.5): 本物の HTTP の入口で、同じ `meta.id` で道が違う 2 つの作業先に 2 つの接続が同時に書き続け、取り違えが 0 件 (読み書き・画面への知らせ・保存前の版・ファイルの監視・編集セッション・下書き)。URL で決めた接続の open / close がほかを動かさない・開けない作業先を断る・`harmony.json` の id は 1 つしか見つからなくても断る (最近開いた一覧に本体だけがあり、worktree を道で使う形も)・`expectWorkspace` (`harmony.json` の id は断る)・返りの作業先 (content ごと。1 つ目 = 文・2 つ目 = JSON の返りと断りの返りの JSON も) (`mcpWorkspacePin.test.ts`)。固定モードでの URL の作業先 (`mcpWorkspacePin.lockdown.test.ts`)

### 11.3 e2e (Playwright)

**R-4 向け:**
- 新 URL (`/w/:wsId/screen/list`) でリロード → workspace が正しく復元される
- ブラウザタブ内 workspace 切替 → アプリタブ全 close + 新 wsId URL navigate が起きる
- recent miss の wsId でアクセス → `/workspace/select` へ redirect

**R-5 向け:**
- 2 ブラウザタブで別 workspace を並行編集 → broadcast 隔離 (片方の保存でもう一方が reload しない)
- WorkspaceIndicator がブラウザタブごとに独立した active workspace 名を表示

---

## 12. マイグレーション

| 項目 | 対応 PR | migration 内容 |
|------|---------|----------------|
| 旧 URL → 新 URL | R-4 | **migration なし** (リリース前のためブックマーク互換不要) |
| 旧 draft path → 新 draft path | R-3 | **migration なし** (採用 path が #683 PR-2 導入時と同一。per-workspace folder が isolation 境界) |
| WS broadcast 引数追加 | R-2 | 既存呼び出し全件 grep + wsId 引数追加 |
| `getActivePath()` API 変更 | R-2 | 全呼び出し点を `getActivePath(clientId)` に書換 |

---

## 13. 関連 ISSUE / 仕様書

- 親仕様: [workspace.md](workspace.md) (v1)
- 前提シリーズ: #683 (サーバ側 draft 管理) / #690 (全エディタ migration)
- サーバ側 draft 管理詳細: [edit-session-draft.md](edit-session-draft.md)
- メタ ISSUE: #679
- 子 ISSUE: #699 (R-1 spec) / #700 (R-2 backend) / #701 (R-3 draft path) / #702 (R-4 URL) / #703 (R-5 UI)
- MCP の接続ごとの作業先: #1799 (§ 5.5)

---

## 付録: ソースファイル対照表 (R-2〜R-5 実装時の参照)

| 仕様節 | 実装ファイル (現状) | 改修 PR |
|--------|-------------------|---------|
| 5.1 ConnectionContext | `backend/src/workspaceState.ts:1-97` | R-2 |
| 5.4 projectStorage per-session | `backend/src/projectStorage.ts:1-104` | R-2 |
| 6 broadcast scoping | `backend/src/wsBridge.ts:671-801` | R-2 |
| 7 draft path 隔離 | `backend/src/draftStore.ts:35-47` (#683 PR-2 で導入済) | R-3 (spec 修正のみ) |
| 3 URL routing | `frontend/src/App.tsx` (Route 定義) | R-4 |
| 4.2 切替フロー | `frontend/src/components/AppShell.tsx:106-148` | R-4 |
| 4 WorkspaceIndicator | `frontend/src/components/workspace/WorkspaceIndicator.tsx` | R-5 |
| 6 broadcast subscriber | `frontend/src/store/workspaceStore.ts:163-190` | R-5 |
