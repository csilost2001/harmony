---
description: "PR #676 で導入した「複数ワークスペース管理機能」の正規仕様。"
status: current
category: ops
---

# ワークスペース仕様 (v1)

PR #676 で導入した「複数ワークスペース管理機能」の正規仕様。

---

## 1. 用語定義

| 用語 | 説明 |
|------|------|
| ワークスペース | `harmony.json` を含むフォルダ 1 つ。UI 表記は「ワークスペース」(カタカナ)、実装識別子・JSON key は `workspace` を用いる。 |
| `harmony.json` | ワークスペースフォルダの root に配置する marker ファイル。`schemas/v3/harmony.v3.schema.json` 準拠。`dataDir` フィールドで設計データ格納先のサブディレクトリを指定する。 |
| `dataDir` | 設計データ (`screens/` / `tables/` / `process-flows/` 等) を格納するサブディレクトリのパス (ワークスペースルートからの相対パス)。推奨慣習は `"harmony"`。 |
| active ワークスペース | `backend` が現在 read/write 対象とする 1 つのワークスペース。1 サーバ = 1 active が原則。env `DESIGNER_DATA_DIR` 指定時は lockdown 固定。 |
| recent | 最近開いたワークスペースの履歴リスト (`~/.harmony/recent-workspaces.json`)。表示順は `lastOpenedAt` 降順。UI 表記は「最近使ったワークスペース」。 |
| workspace root | ワークスペースの候補を探すためにユーザーが明示登録する場所。UI 表記は「ワークスペースを探す場所」(「探索ルート」「プロジェクト」とは書かない。[ui-terms.md](ui-terms.md))。この場所の下のワークスペースは候補表示のみ行い、自動 import / active 化しない。 |
| lockdown モード | env `DESIGNER_DATA_DIR` が設定されている場合に起動する動作モード。active は env 値に固定され、切替操作は全て `LockdownError` となる。 |
| 既定のフォルダ | 最初の画面の「新しいワークスペースを作る」「サンプルを開いて見る」が、ワークスペースを作る場所 (#1782)。env `HARMONY_NEW_WORKSPACES_DIR`、無ければ `HARMONY_WORKSPACES_DIR` (配布の image は `/data/workspaces`)、無ければホームの `harmony-workspaces`。作るのはこの**直下だけ**で、押したときにだけ作る。そこがワークスペースか git のリポジトリの根なら作らない。§3.10 |

`data/` ディレクトリはデザイナー本体の組み込み拡張定義 (`data/extensions/`) 専用。ユーザープロジェクトは Harmony 本体 repo の外にある任意フォルダへ置くことを推奨する。`harmony/workspaces/` は dogfood / sample / temporary 用の互換領域であり、通常実プロジェクトの標準保存先にはしない (#1473)。

**実装**: `backend/src/workspaceState.ts:1-97`

---

## 2. 物理レイアウト

### 2.1 recent-workspaces.json

保存先: `~/.harmony/recent-workspaces.json`
(env `DESIGNER_RECENT_FILE` で上書き可能 — テスト / VS Code 拡張 sandbox 用途)

```json
{
  "$schema": "harmony-recent-workspaces-v1",
  "version": 1,
  "workspaces": [
    {
      "id": "<uuid>",
      "path": "<絶対パス>",
      "name": "<表示名>",
      "lastOpenedAt": "<ISO 8601>"
    }
  ],
  "workspaceRoots": [
    {
      "id": "<uuid>",
      "path": "<絶対パス>",
      "label": "<表示名>",
      "registeredAt": "<ISO 8601>"
    }
  ],
  "lastActiveId": "<uuid | null>"
}
```

- `version`: 常に `1`
- `workspaces[]`: `WorkspaceEntry` の配列。順序は追加順 (UI 側で `lastOpenedAt` 降順にソートして表示)
- `workspaceRoots[]`: 探索基点の配列。配下 project は候補表示のみ行い、自動 import しない
- `lastActiveId`: 前回 active だったエントリの id。null = 前回も未選択

**実装**: `backend/src/recentStore.ts:1-193`

### 2.2 ワークスペース内ディレクトリ構造

ワークスペースルートは任意の絶対パス。既存互換として相対パスも受け付けるが、通常利用では Harmony 本体 repo 外の project フォルダを絶対パスで指定する。

```
<workspace-root>/                       # 例: /path/to/projects/customer-a/harmony-design
  harmony.json                          # 必須 — schemas/v3/harmony.v3.schema.json 準拠 (marker file)
  <dataDir>/                            # harmony.json の dataDir 値 (推奨慣習: "harmony")
    screens/                            # 画面定義 (*.json / *.design.json)
    tables/                             # テーブル定義
    process-flows/                      # 処理フロー定義 (旧 actions/、#849 シリーズで rename)
    conventions/                        # 規約カタログ (catalog.json)
    sequences/                          # シーケンス定義
    views/                              # ビュー定義 (DB ビュー)
    view-definitions/                   # ViewDefinition (UI viewer)
    page-layouts/                       # ページレイアウト (RFC #1021)
    generic-definitions/                # 汎用定義 catalog (#1063-, kind 別サブディレクトリ)
    extensions/                         # 拡張定義 (<namespace>.v3.json combined format)
    catalogs/                           # 任意 — project-level 共有カタログ (external.json 等)
    er-layout.json                      # 任意 — ER 図レイアウト
    custom-blocks.json                  # 任意 — カスタムブロック
    screen-flow-positions.json          # 任意 — 画面フロー UI 座標
```

`harmony.json` はワークスペースフォルダの **root に固定**で配置する。設計データは `<dataDir>/` 配下に格納され、他ツール (Git / IDE 等) の管理対象ファイルと混在しない。

`harmony/workspaces/` は Harmony 開発 repo 内の dogfood / sample / temporary 用として扱う。ユーザーの業務 project を長期配置する標準ディレクトリにはしない。

`screen-items/` ディレクトリは Phase 4-β migration 後に廃止。`ensureDataDir` では再作成しない。

**実装**: `backend/src/workspaceInit.ts:119-175` (initializeWorkspace) / `backend/src/projectStorage.ts:92-104` (ensureDataDir)

---

## 3. ライフサイクル

### 3.1 起動時 auto-activate カスケード

`backend` 起動時に `autoActivateOnStartup()` が以下の順で active を確定する:

1. env `DESIGNER_DATA_DIR` が定義されている → lockdown active として確定 (recent は読み書きしない)
2. それ以外で `recent.lastActiveId` が指す workspace の `inspectWorkspacePath` が `ready` → `setActivePath` で復元
3. 全て miss → active = null (UI は `/workspace/select` へ redirect)

`ready` 判定は `<root>/harmony.json` の存在で行う (旧: `project.json`)。`data/` は `data/extensions/` 専用であり、ユーザープロジェクト領域ではない。

**実装**: `backend/src/workspaceInit.ts:211-234`

### 3.2 workspace.open

```
workspace.open(path, init?)
```

- `path` または `id` (recent エントリ) のいずれかを指定する (排他)
- `init` 省略 / `false`: `inspectWorkspacePath` で `ready` 状態を確認してから active 化。`ready` でない場合は error を返す
- `init=true`: 対象フォルダを作成し `harmony.json` + `<dataDir>/` 配下のサブディレクトリ群を初期化してから active 化 (lockdown 時は error)。`dataDir` のデフォルト値は `"harmony"`
- 成功すると `recent` に `upsert` し `lastActiveId` を更新、`workspace.changed` を broadcast。あわせて「新しい接続の既定のワークスペース」も同じ場所に更新する (MCP は stateless で要求ごとに接続を作るため、続く MCP の要求もこのワークスペースで動く。閉じる / recent から外すときは既定も外す。[workspace-multi.md](workspace-multi.md) §5.2)

**実装**: `backend/src/wsHandlers/workspace.ts` (`workspace.open`)

### 3.3 workspace.close

```
workspace.close()
```

- active = null にする (recent からは削除しない)
- lockdown 時は `LockdownError` を返す
- `workspace.changed` を broadcast (`activeId: null`)

**実装**: `backend/src/wsHandlers/workspace.ts` (`workspace.close`)

### 3.4 workspace.remove

```
workspace.remove(id)
```

- recent からエントリを除外する (ファイルシステムは変更しない)
- lockdown 時は error を返す

**実装**: `backend/src/wsHandlers/workspace.ts` (`workspace.remove`)

### 3.5 workspace root と candidate discovery

workspace root は project 候補を探すための探索基点であり、active workspace ではない。

```
workspace.root.add(path)
workspace.root.discover(rootId | path)
workspace.root.remove(id)
```

- `workspace.root.add`: root path を登録する。フォルダが存在しない場合は error
- `workspace.root.discover`: root 配下を浅く探索し、`harmony.json` を含む project 候補を返す
- candidate は UI に表示するだけで、recent への追加や active 化はしない
- ユーザーが candidate の `Open` を明示した場合のみ `workspace.open(path)` を呼び、recent / active に反映する
- root 外 project も `workspace.open(path)` で明示的に開ける。workspace root はアクセス制限ではない
- lockdown 時は `workspace.roots` が空配列を返し、`workspace.root.add/remove/discover` は error を返す。recent file は読まない

### 3.6 AI エージェント編集境界

AI エージェントを業務 project 開発に使う場合、Harmony 本体 repo と project 成果物を同じ writable scope にしない。

推奨境界:

```
AI writable:
  /path/to/customer-system/
    harmony-design/
    app/

AI readonly reference:
  @harmony/spec
  Harmony schemas/docs/examples

AI prohibited:
  Harmony 本体 repo
    frontend/
    backend/
    shared/
    schemas/
    docs/
```

Harmony 本体の不備を見つけた場合は、業務 project 内で回避するか、Harmony 本体側の別タスクとして扱う。業務 project 作業中に Harmony 本体 source を直接修正しない。

### 3.7 workspace.inspect

```
workspace.inspect(path) → { status, path, name? }
```

3 状態を返す:

| status | 意味 |
|--------|------|
| `ready` | `harmony.json` が存在する |
| `needsInit` | フォルダは存在するが `harmony.json` がない (空フォルダ含む) |
| `notFound` | path 自体が存在しない、またはフォルダでない |

**実装**: `backend/src/workspaceInit.ts:87-101`

### 3.8 workspace.hostInfo

```
workspace.hostInfo() → { platform, isWSL, homeDir }
```

backend が動作しているホスト OS 情報を返す。`AddWorkspaceDialog` が path 入力欄の placeholder / WSL 検出ヒント表示に使う (#858)。

| field | 型 | 内容 |
|-------|----|------|
| `platform` | `"linux" \| "win32" \| "darwin" \| "other"` | `process.platform` を 4 値に正規化 |
| `isWSL` | `boolean` | `process.platform === "linux"` かつ `/proc/version` に `Microsoft` または `WSL` 文字列を含む場合 `true` (大文字小文字無視) |
| `homeDir` | `string` | `os.homedir()` (placeholder の "/home/<user>/projects/my-app" 等を組み立てるのに使用) |

- backend session 内でキャッシュされる (`/proc/version` を毎回読まない)
- `inspectWorkspacePath` のような厳密判定ではなく**情報提供 API**。frontend は描画切替の hint として使うのみで、認可判断には使わない

**実装**: `backend/src/hostInfo.ts:32-49` / `backend/src/wsBridge.ts:1373-1376`

### 3.9 init=true 時の初期化内容

`initializeWorkspace(path)` が実行する処理:

1. フォルダを `mkdir -p` で作成 (既存なら無視)
2. `<dataDir>/screens/` `<dataDir>/tables/` ... の 8 サブディレクトリを `<dataDir>/` 配下に作成
3. `harmony.json` を生成 — `schemas/v3/harmony.v3.schema.json` を Ajv2020 で検証してから書き込む。検証失敗時は throw (schema を勝手に変更して通過させることは禁止)
4. 初期 `harmony.json` の構造: `schemaVersion: "v3"` / `dataDir: "harmony"` / `meta.name` (既定はフォルダ名。名前で作る §3.10 では入れた名前) / `meta.mode: "upstream"` / `meta.maturity: "draft"` / `extensionsApplied: []` / `entities` に空配列

**実装**: `backend/src/workspaceInit.ts:119-175`

### 3.10 最初の画面の「サンプルを開く」「名前で新しく作る」(#1782)

画面から渡すのは、**同梱のサンプルの名前とワークスペースの名前だけ**。フォルダの道は受け取らない (`path` などの引数があれば断る)。守りの詳細は [server-security.md](server-security.md) の「ワークスペースを作る・サンプルを複製する」。

```
workspace.starters() → { lockdown, samples: [{ id, name, recommended, previous? }], samplesUnavailable, createUnavailable, location }
workspace.createPreview({ name }) → { ok, folder, displayName, location } | { ok: false, reason, location, exists? }
workspace.create({ name }) → { active }                      // 作って開く
workspace.openSample({ sampleId, mode: "new" | "continue" }) → { active }   // 複製して開く / 前の複製を開く
```

| RPC | 内容 |
|---|---|
| `workspace.starters` | 同梱のサンプル (`examples/` の直下の、`harmony.json` が読めるフォルダ。リンクは載せない。`retail` を先頭に勧める) と、各サンプルの前に作った複製 (`previous`: フォルダ名・場所・作った日時)、作られる場所 (`location`。ホームの中は `~`)。**何も作らない**。サンプルが無いとき (`samplesUnavailable`) は、画面がその理由を出してボタンを押せなくする。既定のフォルダがワークスペースか git のリポジトリの根のとき (`createUnavailable`) は、複製・作成を押せなくし理由を出す (「続きから開く」は使える)。固定モードではサンプルを返さない |
| `workspace.createPreview` | 名前からのフォルダ名と、作れない理由 (使えない文字・同じ名前など)。**何も作らない** |
| `workspace.create` | 既定のフォルダの直下に、名前のフォルダを作り、`harmony.json` (表示名 = 入れた名前) と設計のフォルダを置いて、開く。同じ名前 (大文字と小文字だけが違うものも) があれば断る |
| `workspace.openSample` | `new`: サンプルを `<id>` (あれば `<id>-2` …) に複製して開く。`continue`: 前に作った複製 (いちばん新しく、いまも開けるもの) を開く (中身は変えない。道は記録から引く) |

- 開いたあとは `workspace.open` と同じ (この接続の作業先・最近使った一覧・新しい接続の既定・`workspace.changed` の知らせ)
- **フォルダ名の決め方 (仮の決め)**: 名前を NFC にそろえ、前後の空白を除き、空白の並び (全角を含む) を「-」1 つにする。日本語はそのまま使う。`/ \ : * ? " < > |`・制御文字・先頭と末尾の「.」・Windows の予約名 (`CON` `NUL` `COM1` など) は、置き換えずに断る。64 文字・フォルダ名で 200 バイトまで。表示名 (`meta.name`) は入れたまま
- 前に作った複製の記録: サーバの状態のフォルダ (最近使った一覧と同じ場所。`DESIGNER_RECENT_FILE` のフォルダ・`HARMONY_HOME`・`~/.harmony`) の `sample-copies.json` (`{ version: 1, copies: [{ sampleId, path, createdAt }] }`、新しい 200 件まで)。記録に失敗しても、複製は使える (次に「続きから」が出ないだけ)
- 固定モードでは `create` / `openSample` を断る
- いま開いているワークスペースに利用者と権限の設定 (`access.json`) があれば、`create` / `openSample` に「編集」以上の役割が要る

**実装**: `backend/src/workspaceStarter.ts` / `backend/src/wsHandlers/workspace.ts` / `frontend/src/components/workspace/WorkspaceSelectView.tsx` / `frontend/src/components/workspace/CreateWorkspaceDialog.tsx`

---

## 一覧 (harmony.json の `entities`) と実体ファイル

**原本は実体ファイル** (`screens/` `tables/` `process-flows/` の JSON)。`harmony.json` の `entities.<種類>` は、並び順 (`no`)・一覧画面に出す要約・画面フロー (`screenGroups` / `screenTransitions`) を持つ。

- 実体ファイルが一覧に載っていなくても (手で置いた・AI が作った)、設計書・検査 (`check:design`)・スキーマ違反の検査・一覧画面は**黙って落とさず**、一覧の後ろに足して扱う。足すのは読み出すときだけで、`harmony.json` は書き換えない (`backend/src/registryMerge.ts`)。
- 足した分は、利用者がその設計を保存したとき・プロジェクトを保存したときに一覧へ書かれる。
- CLI (`scripts/lib/load-workspace.mjs`) は、載っていないものを「情報」で知らせる (設計書・検査には含める)。
- 画面フローの内容 (`screenGroups` / `screenTransitions`) は一覧側にだけある原本で、ファイルからは導けない。

### uuid の無いファイル

手で置いた・AI が作ったファイルに `uuid` が無くても、**読んだだけでは書き換えない** (画面・テーブル・処理フローなどを開く・一覧を見る・検索する・設計書を作る)。

- 設計を開く・一覧にする読み出しは、`uuid` を**種類 + id + プロジェクト固有の値** (`harmony.json` の `meta.uuid`、無ければ `meta.id`) から決めた値 (v4 の形) で、メモリ上だけで補って返す。何度読んでも同じ値で、別のプロジェクトでは同じ id でも別の値になる (`backend/src/projectStorage.ts` の `deriveStableUuid`)。
- 検索・設計書・検査の入力の読み出しは、`uuid` を補わず、**無いまま返す** (読み取り専用。`listEntitiesReadOnly` / `readEntityReadOnly`)。
- 保存 (`writeX`) のとき、渡された `uuid` がそのままファイルに残る。`uuid` が渡されず、ファイルにも無いときは、読んだときと同じ派生値を付ける (読んだ値を持つ下書きの保存が、不変性の違反で失敗しない)。ファイルが無い新規作成だけ、乱数 (v4) を採番する。
- この派生方式 (種類 + id + プロジェクト固有の値) は、設計者から一任された (2026-10-13) うえで確定とする。
- 派生値は、保存するまでの暫定値。外部システムからの一意参照に使うなら、いったん保存して値をファイルに残してから使う。

読んだだけで原本が変わる読み出しは**無い**。旧形式 (GrapesJS) の画面、または旧デザイン (`.design.json`)・旧画面項目 (`screen-items`) だけが残っていて実体が無い画面は、読み出しではメモリ上で変換するだけで (uuid も、種類 + id から決めた値)、保存・削除など、これから書き込む操作のときに初めて、旧形式を `<id>.design.json` へ退避して実体を書く。詳細: [workspace-health.md](workspace-health.md)。

---

## 4. lockdown モード

### 4.1 有効化条件

起動時に env `DESIGNER_DATA_DIR` が非空文字で定義されていれば lockdown 入り。
`initWorkspaceState()` が idempotent に判定する (複数回呼び出し可)。

**実装**: `backend/src/workspaceState.ts:39-49`

### 4.2 無効化される操作

| 操作 | 挙動 |
|------|------|
| `workspace.open` | `LockdownError` を返す (新規 init も含む) |
| `workspace.close` | `LockdownError` を返す |
| `workspace.remove` | error を返す |
| `workspace.create` / `workspace.openSample` | error を返す (§3.10。`workspace.starters` はサンプルを返さない) |
| `setActivePath()` | `LockdownError` を throw |
| `clearActive()` | `LockdownError` を throw |
| recent read/write | 完全 skip (ファイルを読まず書かない) |

**実装**: `backend/src/workspaceState.ts:73-89`

### 4.3 UI での表示

- `WorkspaceIndicator`: ボタンに鍵アイコン (`bi-lock-fill`, 色 `#fbbf24`) を表示し、tooltip に `DESIGNER_DATA_DIR` の値を表示
- `WorkspaceListView`: lockdown バナー (黄色) を表示し、追加・開く・リストから外すボタンを disabled 化。workspace root panel は表示しない
- `WorkspaceSelectView`: lockdown バナーを表示し、サンプル・新しく作る・場所を選んで開く・一覧の導線を非表示化

**実装**: `frontend/src/components/workspace/WorkspaceIndicator.tsx` / `frontend/src/components/workspace/WorkspaceListView.tsx` / `frontend/src/components/workspace/WorkspaceSelectView.tsx`

### 4.4 主な用途

- CI / E2E テスト: `DESIGNER_DATA_DIR=./data npx ...` で単一プロジェクトに固定
- VS Code 拡張ホスト (将来): 拡張が管理するフォルダを固定
- recent への副作用を完全排除したい any シナリオ

---

## 5. UI 規約

### 5.1 ルート

| Path | コンポーネント | 性質 |
|------|---------------|------|
| `/workspace/list` | `WorkspaceListView` | ワークスペースの外の画面 — ワークスペースを開いているときは、ヘッダーとアプリのタブバーを出し (AI 設定と同じ `OutsideWorkspaceTabBar`)、タブで元の画面へ戻れる。「戻る」で来た画面 (履歴が無ければ開いているワークスペースのダッシュボード、開いていなければ `/workspace/select`) へ (#1782) |
| `/workspace/select` | `WorkspaceSelectView` | フルスクリーンの最初の画面 — ヘッダー・タブバーなし。サンプルを開く・名前で新しく作る・場所を選んで開く・最近使ったもの (§3.10) |

`/workspace/select` はタブ対象外 (`AppShell.tsx` の singleton ルートリストに含まれない)。
`/workspace/list` のタブ種別 (type: `"workspace-list"`) は残るが、この画面はワークスペースの外 (`/w/:wsId` の外) にあるため、開いてもタブは増えない。

**実装**: `frontend/src/components/AppShell.tsx:330-357`

### 5.2 WorkspaceIndicator

`CommonHeader` 内、HeaderMenu / ロゴ / タイトルに続く 4 番目の要素として配置。

**実装**: `frontend/src/components/CommonHeader.tsx:14-19`

表示要素:
- lockdown 時: 鍵アイコン (`bi-lock-fill`) + アクティブ名またはパス
- 通常時: フォルダアイコン (`bi-folder2`) + アクティブ名 (未選択時はグレーアウト)
- ドロップダウン展開時: ワークスペース一覧へのリンク / 最近 5 件 / ワークスペースを閉じる

**実装**: `frontend/src/components/workspace/WorkspaceIndicator.tsx:10-204`

### 5.3 redirect 条件

`AppShell` のルーティングガードが以下を全て満たす場合に `/workspace/select` へ navigate する:

- `workspaceState.active === null`
- `workspaceState.loading === false`
- `workspaceState.error !== "e2e bypass"` (e2e テスト用 bypass 中は guard スキップ)
- `workspaceState.lockdown === false` (lockdown 時は常にアクティブ扱いのためガード不要)
- 現在パスが `/workspace/list` でも `/workspace/select` でもない

backend offline 時 (port 5179 未接続) は `connectionFailed` が立ち、AppShell 上位で
`ConnectionFailedView` (再試行ボタン + backend 起動コマンド案内) が表示される
(#923 シリーズで localStorage fallback を廃止、`docs/spec/edit-session-draft.md` D-8 と整合)。

**実装**: `frontend/src/components/AppShell.tsx`

### 5.4 ワークスペース切替時の cleanup

`AppShell` が `workspaceState.active?.id` の変化 (non-null → 別値 or null) を検知して実行:

1. dirty なタブがあれば `console.warn` で名前を出力 (確認ダイアログは未実装、follow-up)
2. `clearPersistedTabs()` で `localStorage` の `harmony-open-tabs` / `harmony-active-tab` を削除
3. `gjs-` プレフィックスの `localStorage` キーを全削除 (旧 GrapesJS autosave 残骸の除去、`legacyLocalStorageRescue` 救済対象)
4. `window.location.reload()` で完全リロード

初回 hydration (null → non-null) はリロードしない (無限ループ防止)。

**実装**: `frontend/src/components/AppShell.tsx`

---

## 6. プロトコル

### 6.1 WebSocket リクエストメソッド (browser → backend)

`mcpBridge.request(method, params)` 経由で呼び出す。実体は `wsBridge._handleBrowserRequest`。

| method | params | レスポンス |
|--------|--------|-----------|
| `workspace.list` | (なし) | `{ workspaces: WorkspaceEntry[], lastActiveId, active: { id, path, name } \| null, lockdown, lockdownPath }` |
| `workspace.status` | (なし) | `{ active: { path, name } \| null, lockdown, lockdownPath }` |
| `workspace.inspect` | `{ path: string }` | `{ status: "ready" \| "needsInit" \| "notFound", path, name? }` |
| `workspace.roots` | (なし) | `{ roots: WorkspaceRootEntry[] }` |
| `workspace.root.add` | `{ path: string, label?: string }` | `{ root: WorkspaceRootEntry }` または error |
| `workspace.root.remove` | `{ id: string }` | `{ removed: boolean }` または error |
| `workspace.root.discover` | `{ rootId?: string, path?: string, maxDepth?: number, limit?: number }` | `{ rootPath: string, candidates: WorkspaceCandidate[] }` または error |
| `workspace.open` | `{ path?: string, id?: string, init?: boolean }` | `{ active: { id, path, name } }` または error |
| `workspace.close` | (なし) | `{ success: true }` または error |
| `workspace.remove` | `{ id: string }` | `{ removed: boolean }` または error |
| `workspace.starters` | (なし) | `{ lockdown, samples: [{ id, name, recommended, previous? }], samplesUnavailable, createUnavailable, location }` (§3.10) |
| `workspace.createPreview` | `{ name: string }` | `{ ok, folder, displayName, location }` / `{ ok: false, reason, location, exists? }` (何も作らない) |
| `workspace.create` | `{ name: string }` (ほかの引数は断る) | `{ active: { id, path, name } }` または error |
| `workspace.openSample` | `{ sampleId: string, mode: "new" \| "continue" }` (ほかの引数は断る) | `{ active: { id, path, name } }` または error |

**実装**: `backend/src/wsHandlers/workspace.ts` (サンプル・新しく作るの守りは `backend/src/workspaceStarter.ts`)

`workspace.create` / `workspace.openSample` の成功時も、`workspace.open` と同じ `workspace.changed` を知らせる。

### 6.2 broadcast イベント (backend → 全ブラウザ)

| イベント | payload |
|---------|---------|
| `workspace.changed` | `{ activeId: string \| null, path: string \| null, name: string \| null, lockdown: boolean }` |

`workspace.open` 成功時と `workspace.close` 成功時に broadcast される。
UI 側は `workspaceStore.subscribeWorkspaceChanges()` で subscribe し、自動的に `loadWorkspaces()` を再実行する。

lockdown 時の `workspace.list.active.id` は recent に依存せず固定値 `"lockdown"` を返す。これにより `/w/:wsId/*` の URL 正規化は recent エントリが存在しない環境でも `/w/lockdown/` として成立する。

**実装**: `backend/src/wsBridge.ts:772-777, 789-791` (broadcast) / `frontend/src/store/workspaceStore.ts:163-190` (subscribe)

### 6.3 MCP tools (AI エージェント用)

`backend/src/tools.ts` に定義された AI エージェント向けツール (6 件):

| tool name | 説明 | 主なパラメータ |
|-----------|------|---------------|
| `designer__workspace_list` | recent 一覧 + active + lockdown 状態を返す | なし |
| `designer__workspace_status` | 現在 active のパス・名前・lockdown を返す | なし |
| `designer__workspace_open` | 指定 path または id を active 化。`init=true` で初期化も実行 | `path` / `id` / `init` |
| `designer__workspace_inspect` | path の状態を判定 (`ready` / `needsInit` / `notFound`) | `path` (必須) |
| `designer__workspace_close` | active を閉じる (recent には残す) | なし |
| `designer__workspace_remove` | recent からエントリを除外 (fs は変更しない) | `id` (必須) |

合計 6 エントリが MCP tool として公開されている: `_list` / `_status` / `_open` / `_inspect` / `_close` / `_remove`。

**実装**: `backend/src/tools.ts:1233-1284`

---

## 7. 並行制御

### 7.1 recentStore の write 直列化

`recentStore.ts` の write 系関数 (`upsertWorkspace` / `setLastActive` / `removeWorkspace`) は `withWriteLock` で直列化される。

仕組み:
- モジュールレベルの `_writeChain: Promise<unknown>` を前段 Promise の tail に繋いでいく Promise chain
- 前段の成否に関わらず次段を実行 (`continue-on-error` セマンティクス) — 1 回の例外で chain が永続停滞して後続 RMW がブロックされるのを防ぐ
- 各 fn は `readRecent → modify → writeRecent` の独立 RMW — 前段が失敗しても次段は fresh な file を読む

これにより `upsertWorkspace` と `setLastActive` が並行して呼ばれても `recent-workspaces.json` が壊れない。

**実装**: `backend/src/recentStore.ts:96-118`

### 7.2 projectStorage の root スナップショット規約

`projectStorage.ts` の公開関数は関数開始時に `requireActivePath()` または引数 `root` で workspace ルートを一度だけスナップショットし、以降の全 I/O をその snapshot した path に対して実施する。

目的: workspace 切替が in-flight の read/write 操作を中断しない。切替後の新 active path には、切替前に開始した I/O の書き込み先が流れない。

**実装**: `backend/src/projectStorage.ts:14-26` (getter 関数化の解説コメント)

### 7.3 workspace.changed broadcast の冪等性

`workspace.changed` は接続している全ブラウザに broadcast される。UI 側 (`workspaceStore`) は受信時に `loadWorkspaces()` を再実行するため、同一 broadcast が複数回届いても状態は収束する (冪等)。再 mount で recoverable を前提とすること。

**実装**: `frontend/src/store/workspaceStore.ts:163-190`

---

## 8. 既知の制約 / 未対応

### 8.1 同時複数ワークスペースの並行編集 (v2)

v1 では「1 サーバ = 1 active」が原則だったが、v2 (#679 シリーズ) で per-session active state を導入し、ブラウザタブ単位で独立した active workspace を持てるようになる。詳細は [workspace-multi.md](workspace-multi.md) を参照。

### 8.2 harmony.json スキーマガバナンス

`harmony.json` の schema は `schemas/v3/harmony.v3.schema.json`。このスキーマは **フレームワーク製作者 (設計者) の専権事項** であり、AI が勝手に変更してはならない。詳細は [schema-governance.md](schema-governance.md) を参照。

### 8.3 未実装機能

以下の機能は v1 では未対応。必要に応じて別 ISSUE で設計・実装する:

- **workspace export/import**: ワークスペースを zip 化してポータブルにする機能
- **テンプレート機能**: 業界別サンプルから新規ワークスペースを初期化する機能 (同梱のサンプルを複製して開くのは §3.10 で実装済み。サンプルを土台にして名前を付けて作る形は未対応)
- **共有 workspace**: URL からリモートワークスペースを開く機能
- **dirty タブの確認ダイアログ**: 切替時に未保存タブを `console.warn` で記録するのみ (ユーザー確認は未実装)

---

## 付録: ソースファイル対照表

| spec 節 | 実装ファイル |
|---------|------------|
| 用語定義 / lockdown state | `backend/src/workspaceState.ts:1-97` |
| recent 永続化 / write lock | `backend/src/recentStore.ts:1-193` |
| inspect / initializeWorkspace / autoActivate | `backend/src/workspaceInit.ts:1-240` |
| WS リクエストハンドラ | `backend/src/wsHandlers/workspace.ts` |
| MCP tools 定義 | `backend/src/tools.ts:1233-1284` |
| root スナップショット規約 | `backend/src/projectStorage.ts:14-104` |
| フロントエンドストア | `frontend/src/store/workspaceStore.ts:1-190` |
| WorkspaceIndicator | `frontend/src/components/workspace/WorkspaceIndicator.tsx:1-204` |
| WorkspaceListView | `frontend/src/components/workspace/WorkspaceListView.tsx:1-586` |
| WorkspaceSelectView | `frontend/src/components/workspace/WorkspaceSelectView.tsx` |
| サンプルを開く・名前で作る (§3.10) | `backend/src/workspaceStarter.ts` / `frontend/src/components/workspace/CreateWorkspaceDialog.tsx` |
| redirect / cleanup / splash | `frontend/src/components/AppShell.tsx:76-423` |
| CommonHeader への配置 | `frontend/src/components/CommonHeader.tsx:1-30` |

## 改訂履歴

- 2026-12-24: 最初の画面に「サンプルを開いて見る」(複製して開く・前の複製を続きから開く) と「新しいワークスペースを作る」(名前だけ。既定のフォルダ `HARMONY_WORKSPACES_DIR` の直下) を足した。開く窓から「確認」のボタンを外した。ワークスペース一覧に、ワークスペースを開いているときのヘッダーとタブ、「戻る」を足した (#1782)
- 2026-05-06: workspace folder 構造を root + dataDir に分離。`project.json` → `harmony.json` rename。`harmony.v3.schema.json` スキーマ新設。シリーズ #849-#854 (PR #856) で統合実施。
