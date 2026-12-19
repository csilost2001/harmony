# Dev Containers セットアップ (推奨)

VSCode Dev Containers 拡張で Harmony を開発する手順書。**本プロジェクトの推奨開発環境**。

WSL2 native のみのセットアップも引き続きサポート対象です ([`wsl2-native.md`](./wsl2-native.md))。Harmony 本体を Docker image として配布する将来構想は [`distribution-roadmap.md`](./distribution-roadmap.md) を参照。

## なぜ Dev Containers が推奨か

- **複数プロジェクト共存**: 1 つの WSL2 に Node / Java / Python が混在しても、プロジェクト間で完全 isolation
- **JDK / Node バージョンのプロジェクト別固定**: `devcontainer.json` の宣言で再現可
- **onboarding コスト**: 新規開発者 / 他チーム / OSS contributor は `git clone && Reopen in Container` だけで dev 環境完成
- **WSL2 distro を汚さない**: Node / npm / playwright browsers / 各種 CLI はすべて container 内、ホスト WSL2 は git + docker クライアントだけで足りる

すでに WSL2 native で安定運用していて移行する必要がない場合は、そのまま使い続けて問題ありません ([`wsl2-native.md`](./wsl2-native.md) 経路もサポート対象)。

## 前提条件

- **Windows 11 + WSL2** (Ubuntu 推奨)
- **Docker Desktop** (Settings → Resources → WSL Integration → Ubuntu ON)
  - または WSL2 内 Docker Engine (Docker Desktop ライセンスを避けたい場合)
- **VSCode** + **Dev Containers 拡張** (`ms-vscode-remote.remote-containers`)

WSL2 + Ubuntu + Node 等の基本セットアップが未完了の場合は [`wsl2-native.md`](./wsl2-native.md) Step 1-0〜1-1 を共通の前提セットアップとして参照してください (本書の手順は Docker Desktop と VSCode Dev Containers 拡張が入っていることのみを前提とします)。

## Quick Start (新規 / fresh clone)

```bash
# WSL2 シェルで
cd ~/projects
git clone git@github.com:csilost2001/harmony.git
cd harmony

# VSCode 起動 (Remote-WSL で開く)
code .
```

`csilost2001/harmony` は本リポジトリの canonical 出典。fork して作業する場合は自分の fork URL に置き換えてください。

VSCode 起動後:

1. 右下 (or `Ctrl+Shift+P` → `Dev Containers: Reopen in Container`) のポップアップで **「Reopen in Container」** をクリック
2. 初回は image pull + `postCreateCommand` 実行で **数分〜10 分** かかる (Phase 5 #1120 以降は features install 廃止、cold start 短縮)
3. 完了すると VSCode 内蔵ターミナルが container 内 bash で開く
4. ターミナルで以下を実行:

```bash
# backend を起動 (タブ 1、常駐)
npm run backend

# frontend を起動 (タブ 2 — ターミナル分割 or 新規)
npm run frontend
```

> root で `npm run backend` / `npm run frontend` (#1400)。subdir で `cd backend && npm run dev` も等価。
> 旧 `npm run dev` (frontend + backend を concurrently で束ねる) は Ctrl+C 不能問題 (#1400) で撤去済み。

5. Windows ブラウザで `http://localhost:5173` を開く (ポート 5173 / 5179 は Dev Containers が自動 forward)

## 初回起動で WSL2 host 側に何が作られるか

Reopen in Container を実行すると、以下が自動で WSL2 host 側に作られます。**利用者の事前準備は不要**です (`devcontainer.json` の `initializeCommand` が container 起動「前」に host 側で `mkdir -p` を実行、#1340。Dev Containers は内部で docker `--mount type=bind` を使い、legacy `-v` と違って missing source path を自動作成しないため、明示 mkdir が必要):

```
~/.agent-containers/                       ← AI agent 用データ root
└── harmony/                               ← project 名で自動分離 (${localWorkspaceFolderBasename})
    ├── .claude/                           ← Claude Code: sessions / settings / memory / .credentials.json / .config.json
    ├── .codex/                            ← Codex CLI: auth.json / config.toml / sessions
    ├── .copilot/                          ← Copilot CLI: session-state / command-history-state.json / memory (#1114)
    └── .harmony/                          ← Harmony 本体: recent-workspaces.json
```

これらは bind mount で container 内 `/home/node/.{claude,codex,copilot,harmony}/` と双方向同期され、**rebuild しても永続化されます**。backup したい場合は通常の `cp -r` / `rsync` / `git` で WSL2 host から直接触れます。

> ⚠️ **WSL2 host の `~/.claude/` (= WSL2 native claude 用) は本構成では一切触りません**。`~/.agent-containers/<project>/` という別名前空間にすることで、WSL2 native claude と container claude を**同時稼働させても干渉しません**。詳細は本書「AI CLI の扱い」節を参照。

別の project (例: `other-app`) を Dev Container で開けば自動で `~/.agent-containers/other-app/` 配下が作られます。

## 初回起動時に必要な手作業 (一度だけ)

container 起動後、以下の認証作業を 1 度だけ行います (rebuild 跨ぎで永続化されるため 2 度目以降は不要):

1. **Claude Code OAuth**: container 内ターミナルで
   ```bash
   claude /login
   ```
   ブラウザで OAuth を完遂すると `.credentials.json` が `~/.agent-containers/<project>/.claude/` に書き込まれる (`refreshToken` で 60〜90 日は自動更新)。
2. **Codex CLI OAuth**:
   ```bash
   codex login
   ```
   同様に `~/.agent-containers/<project>/.codex/auth.json` に保存される。
3. **GitHub Copilot CLI**: 認証は `gh auth` (= `~/.config/gh/`) を共有するため、host で `gh auth login` 済みなら追加 OAuth 不要。Copilot CLI が初回起動時に必要な権限を付与するよう促す場合あり。session / memory / history は `~/.agent-containers/<project>/.copilot/` に永続化される (#1114)。
4. **(任意) 個人 alias (`ccd` / `cdx` 等)**: VS Code user settings.json に dotfiles 3 行を追加。詳細は本書「個人 alias」節を参照。
5. **(git の author identity が必要な場合のみ)** `~/.gitconfig` は optional 扱いで、host からの bind mount はしない (#1417 — 空ファイルの touch + Dev Containers の git config copy が二重処理になり起動失敗する事象を回避)。identity は次のいずれかで設定する:
   - **repo local config (推奨・永続)**: リポジトリ内で `git config user.email <addr>` / `git config user.name <name>`。`.git/config` に保存され rebuild を跨いで残る
   - **container global (rebuild で揮発)**: container 内で `git config --global ...`。`/home/node/.gitconfig` に書かれるが host へは戻らず rebuild で消えるため、毎回設定する人向け
   - 未設定でも clone / status / diff 等の読み取り系は動作する。困るのは commit 時の `Author identity unknown` のみ

OAuth が必要なのは初回 + refreshToken expire 後 (60〜90 日) のみ。日々の rebuild では認証は維持されます。

## 過去 WSL2 native だった人向け移行手順

すでに [`wsl2-native.md`](./wsl2-native.md) の手順で WSL2 native 開発をしている場合の移行ステップ。**WSL2 native のままでも問題ない**ため、以下の利点を求める場合のみ移行を検討してください:

- 複数プロジェクトを WSL2 上で開発し、Node / JDK / Python のバージョン衝突が発生
- B チーム / OSS contributor に dev 環境を配布する必要が出てきた
- 新規開発者の onboarding を短縮したい
- WSL2 distro の汚れ (~/.npm / ~/.cache / 各種 SDK) を整理したい

### Step M-1: 現状を保全 (退却ポイント)

移行が合わなければ即元に戻せるよう保全する。

```bash
cd ~/projects/harmony

# 作業中の変更を一旦 stash or commit
git status
git stash push -m "before-devcontainer-migration"   # 必要に応じて

# 念のため main を最新化
git fetch origin
git log --oneline origin/main..HEAD                  # 未 push commit を確認
```

WSL2 native の `node_modules` / `~/.npm` / `~/.nvm` は **そのまま残す**。移行後も WSL2 native で動かしたければ即戻れる。

### Step M-2: Docker Desktop の動作確認

```bash
docker version
docker run --rm hello-world
```

`hello-world` が出ない場合、Docker Desktop の Settings → Resources → WSL Integration で Ubuntu 統合を有効化。

### Step M-3: VSCode Dev Containers 拡張をインストール

VSCode で:

1. 拡張機能パネル (`Ctrl+Shift+X`)
2. `Dev Containers` で検索 → Microsoft 公式 (`ms-vscode-remote.remote-containers`) を install
3. すでに Remote-WSL 拡張を使っていれば、両方併用で問題なし

### Step M-4: Reopen in Container

1. VSCode で `~/projects/harmony` を開く (Remote-WSL 接続状態)
2. 右下に「Folder contains a Dev Container configuration file. Reopen folder to develop in a container.」のポップアップ
3. **「Reopen in Container」** をクリック
   - ポップアップを見逃したら `Ctrl+Shift+P` → `Dev Containers: Reopen in Container`
4. 初回は image pull (~1.3 GB、Phase 5 #1120 以降は **base image に gh / claude-code / copilot-cli + playwright chromium を inline**、overlay には codex CLI のみ、#1122 で docker CLI は host 実行運用に切替て除外) + npm install (root, workspaces) で **数分〜10 分** (features install は Phase 5 で廃止)
5. 完了後、VSCode の左下が `Dev Container: Harmony Dev` 表示になる

### Step M-5: 動作確認

container 内ターミナルで:

```bash
# Node / npm / git / gh が container 内に存在することを確認
node --version    # v26.x.x (.nvmrc のメジャー)
npm --version
gh --version

# 起動 (root から、#1400)
npm run backend     # タブ 1 (常駐、port 5179)
npm run frontend    # タブ 2 (port 5173、Ctrl+C で頻繁に再起動)
```

Windows ブラウザで `http://localhost:5173` がデザイナー UI を表示すれば OK。

### Step M-6: 既存 `node_modules` の扱い

- **基本: 残す**。WSL2 native へ戻る選択肢を保持
- container 内では root `npm install` 済 (postCreateCommand、PR #1378 で npm workspaces 化以降は root 1 発で shared / frontend / backend を一括解決)
- 容量が気になるなら、安定運用 1 週間後に WSL2 native 側の `node_modules` を削除:

```bash
# 移行を確定する時のみ
cd ~/projects/harmony
rm -rf node_modules frontend/node_modules backend/node_modules shared/node_modules
```

### Step M-7: WSL2 distro のクリーンアップ (任意 / 移行確定後)

完全に Dev Containers に切り替えるなら、WSL2 native の Node 関連を削除可能:

```bash
# 慎重に: 他の WSL2 プロジェクトで Node を使っているなら残す
rm -rf ~/.npm ~/.cache/playwright
# nvm / Node 本体は他プロジェクトで使うなら残す
```

これは**やらなくても良い**。複数プロジェクトを WSL2 native と DevContainer で使い分けるなら nvm + Node は残しておくのが普通。

### Step M-8: WSL2 native に戻りたい場合

```bash
# VSCode で
Ctrl+Shift+P → "Dev Containers: Reopen Folder Locally"
```

WSL2 native 開発に即戻る。`.devcontainer/` は repo に残っているが、Reopen in Container しない限り影響なし。

## 両モード併用 (任意)

`.devcontainer/` が repo にあっても、WSL2 native セットアップは引き続き動作します。以下のように使い分けることも可能:

- WSL2 native の `npm run backend` (root) / `cd backend && npm run dev` は引き続き動く
- `~/.claude/`, `~/.gitconfig`, `~/.ssh/` は WSL2 native のものをそのまま使う (Remote-WSL モード時)
- VSCode で開く時に **WSL モードか Container モードを選択** できる

| モード | 起動方法 | source の場所 | tools の場所 |
|---|---|---|---|
| WSL2 native | `code .` → Remote-WSL | WSL2 ext4 | WSL2 distro 内 (nvm / Node) |
| Dev Container | `code .` → Reopen in Container | WSL2 ext4 (bind mount) | container 内 (image に同梱、Phase 5 #1120 以降 features 不使用) |

`/workspaces/harmony` (container 内 path) と `~/projects/harmony` (WSL2 path) は **同じ実体** (bind mount) なので、片方で編集したファイルはもう片方からも見える。同時起動はポート競合するので避ける。

任意: 開発コンテナの中でも、待ち受けを loopback に絞れる (`HARMONY_LISTEN_HOST=loopback npm run backend` / `VITE_HOST=127.0.0.1 npm run frontend`)。`forwardPorts` は VS Code がコンテナの中の `localhost` へつなぐ転送なので、ホストのブラウザから今までどおり届くはず (実機では未確認。既定を変える 2 段目の前に確かめる)。詳細: [server-security.md](../spec/server-security.md)「待ち受けの宛先」

## AI CLI (Claude Code / Codex) の扱い

> [!IMPORTANT]
> **DevContainers + Claude Code は世界的にハマりやすい組合せ**。Anthropic 公式 docs だけでは「rebuild の度に wizard / re-login が要求される」「Remote Control が動かない」等の罠を踏む。本 repo は **#1097 でこれらを完全解消した構成** を採用しているため、**本節の内容を変更しないでください**。変更が必要な場合は #1097 と本 doc 末尾の改訂履歴を読んでから検討する。

### TL;DR — 本環境の構成 (要点)

| 項目 | 採用構成 | 落とし穴 |
|---|---|---|
| Claude Code install | base image inline (`.devcontainer/base/Dockerfile` の `npm install -g @anthropic-ai/claude-code`、#1120 Phase 5) | 元は公式 feature `ghcr.io/anthropics/devcontainer-features/claude-code:1.0` だったが Phase 5 で cold start 短縮のため base image に焼き込み。版上げは base image bump 経由 (publish-dev-image)。Auto-update は `DISABLE_AUTOUPDATER=1` で container 起動後の上書き禁止 |
| `~/.claude/` 永続化 | host bind mount: `~/.agent-containers/<project>/.claude/` ↔ container `/home/node/.claude/` | host の `~/.claude/` を直接 mount すると WSL2 native claude と statsig 等で write 競合 → **必ず別名前空間** (`~/.agent-containers/`) を使う |
| `~/.claude.json` (state file) | volume 外 → wizard 毎回発火する問題 | **`~/.claude/.config.json` を空 `{}` で先に作成しておくと claude が state file の保存先を `.config.json` に切替える** (undocumented、Claude 2.x で動作確認) |
| 認証 token | container 内で 1 度 `claude /login` (ブラウザ OAuth) → `~/.agent-containers/<project>/.claude/.credentials.json` に永続化、`refreshToken` で 60〜90 日は自動更新 | `CLAUDE_CODE_OAUTH_TOKEN` env var は **inference scope only / Remote Control 不可** で罠。本構成では使わない |
| `~/.codex/` 永続化 | 同じく host bind mount: `~/.agent-containers/<project>/.codex/` ↔ container `/home/node/.codex/` | codex は `~/.codex.json` のような `$HOME` 直下ファイルを持たないので `.config.json` workaround 不要 |
| `~/.copilot/` 永続化 | 同じく host bind mount: `~/.agent-containers/<project>/.copilot/` ↔ container `/home/node/.copilot/` | Copilot CLI 公式 default location ([cli-config-dir-reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-config-dir-reference))、session-state + command-history-state.json + memory を保持。`COPILOT_HOME` env で上書き可だが本構成では default を使用 |
| `~/.harmony/` 永続化 | 同じく host bind mount: `~/.agent-containers/<project>/.harmony/` ↔ container `/home/node/.harmony/` | Harmony 本体の state file 用 |
| 個人 alias (ccd / cdx) | VS Code user 設定の `dotfiles.installCommand` (公式 dotfiles 機能) | `postAttachCommand` で install.sh を呼ぶハックは禁止 (lifecycle 違反) |

#### host 側ディレクトリ構造 (人間が触る場所)

```
~/.agent-containers/                    ← AI agent (claude / codex / copilot 等) container 用データ root
└── harmony/                            ← Harmony project の container 専用
    ├── .claude/                        ← Claude Code: sessions / settings / memory / .credentials.json / .config.json
    ├── .codex/                         ← Codex CLI: auth.json / config.toml / history / sessions
    ├── .copilot/                       ← Copilot CLI: session-state / command-history-state.json / memory (#1114)
    └── .harmony/                       ← Harmony 本体: recent-workspaces.json
```

別 project (例: `other-app`) を Dev Container で開くと自動で `~/.agent-containers/other-app/.claude/` 等が作られる (`${localWorkspaceFolderBasename}` 変数で project 名解決)。

**WSL2 host の `~/.claude/` (WSL2 native claude 用) は本構成では一切触らない** — 別名前空間にすることで WSL2 native claude と container claude を同時稼働しても data 破損しない。

### Claude Code

#### 1. CLI install: base image inline (#1120 Phase 5)

`.devcontainer/base/Dockerfile` で base image に焼き込み済:

```dockerfile
RUN npm install -g @anthropic-ai/claude-code
```

base image (`ghcr.io/csilost2001/harmony-devcontainer-base:<version>`) の pull 完了時点で Claude Code は使用可能。版上げは base image bump (publish-dev-image) 経由で行う。

> [!NOTE]
> Phase 4 以前は公式 feature `ghcr.io/anthropics/devcontainer-features/claude-code:1.0` を `devcontainer.json` の `features` に書いていたが、Dev Containers の features は image build 後に install されるため ghcr publish に含まれず、cold start 毎に install が走っていた (Note PC で ~50-60 秒の固定オーバーヘッド)。Phase 5 でこれを解消。
>
> 他プロジェクトに本構成を参考にする場合、cold start 重視なら base image inline 化、構成柔軟性重視なら従来の features 経由でも OK。

#### 2. 認証: `.credentials.json` を bind mount で永続化

container 内で 1 度 `claude` (もしくは `claude /login`) を起動して **ブラウザ OAuth を完遂**すると、`.credentials.json` が host の bind mount target (`~/.agent-containers/<project>/.claude/.credentials.json`) に書き込まれる。以降の rebuild では:
- container 内 claude が起動時に `.credentials.json` から OAuth token を読む
- token は `refreshToken` を含む完全な OAuth credential で、`user:sessions:claude_code` scope も含むため **Remote Control も動作する**
- token 期限が近づくと claude が自動 refresh する (refreshToken が valid な間は手作業不要)

`devcontainer.json`:

```jsonc
"containerEnv": {
  "DISABLE_AUTOUPDATER": "1"
}
```

`DISABLE_AUTOUPDATER: "1"` は公式推奨 (container 内で claude が自動更新で勝手にバージョン変わるのを防止)。

##### `CLAUDE_CODE_OAUTH_TOKEN` env var は **使わない**

`claude setup-token` で発行する 1 年トークンを env var で渡す方式 (公式 docs の「CI pipelines and scripts」向け) を以前試したが、**inference scope のみで Remote Control 不可** という制限がある (公式 docs に明記):

> This token authenticates with your Claude subscription and requires a Pro, Max, Team, or Enterprise plan. **It is scoped to inference only and cannot establish Remote Control sessions.**

env var (precedence 5) は `.credentials.json` (precedence 6) より優先されるため、env var を設定していると **Remote Control 用の full-scope token が無視される**。Remote Control を使う構成ではこの env var 方式を採用しない。

##### 完全 re-login の頻度

`refreshToken` の有効期限が切れた時のみ (典型的に 60〜90 日)、container 内で `claude /login` を再実行してブラウザ OAuth を通す必要あり。env var (1 年) と比べると頻度が高めだが、Remote Control 含む全機能が動く対価。

#### 3. データ永続化: host subdir bind mount + `.config.json` workaround

`~/.claude/` (sessions / settings / projects 配下の memory) を **WSL2 host の project 別 subdir に bind mount** する。Named Volume ではなく bind mount を選んだ理由は後述の比較表参照:

```jsonc
"mounts": [
  "source=${localEnv:HOME}/.agent-containers/${localWorkspaceFolderBasename}/.claude,target=/home/node/.claude,type=bind,consistency=cached",
  "source=${localEnv:HOME}/.agent-containers/${localWorkspaceFolderBasename}/.codex,target=/home/node/.codex,type=bind,consistency=cached",
  "source=${localEnv:HOME}/.agent-containers/${localWorkspaceFolderBasename}/.copilot,target=/home/node/.copilot,type=bind,consistency=cached",
  "source=${localEnv:HOME}/.agent-containers/${localWorkspaceFolderBasename}/.harmony,target=/home/node/.harmony,type=bind,consistency=cached"
]
```

- `${localEnv:HOME}` = WSL2 host の `~/` (例: `/home/hidekatsu`)
- `${localWorkspaceFolderBasename}` = project フォルダ名 (例: `harmony`) → 複数 project の自動分離
- 結果: host 側に `~/.agent-containers/harmony/.claude/`、`~/.agent-containers/harmony/.codex/`、`~/.agent-containers/harmony/.copilot/`、`~/.agent-containers/harmony/.harmony/` のディレクトリ群が作られ、container 内 `/home/node/.{claude,codex,copilot,harmony}/` と双方向同期される

**重要**: WSL2 host の `~/.claude/` (= WSL2 native claude の保管場所) は **触らない**。`~/.agent-containers/<project>/.claude/` という別の名前空間を使うことで、WSL2 native claude と container 内 claude を **同時稼働させても干渉しない** (host `~/.claude/` 直接 bind は同時稼働で statsig 等の write 競合が起きる、bcaccd7 → 235caeb で確認済)。

##### `~/.claude.json` 問題と `.config.json` workaround (継続)

bind mount でも **`~/.claude.json` ファイル (= `$HOME` 直下、`.claude/` の外) は mount 対象外** で、rebuild 毎に消える → `hasCompletedOnboarding` flag が消えて wizard が毎回発火する問題は残る。

**解決策 (undocumented だが claude binary に実装済の機能)**: `~/.claude/.config.json` (mount target 内) を存在させると、claude は **`~/.claude.json` の代わりに `~/.claude/.config.json` を state file として使う**。`postCreateCommand` で空ファイルを初期化:

```jsonc
"postCreateCommand": "... && ([ -f ~/.claude/.config.json ] || echo '{}' > ~/.claude/.config.json)"
```

挙動:
- 初回 rebuild: 空 `.config.json` が作られる → claude 起動 → wizard 発火 (`hasCompletedOnboarding` 未設定) → user が wizard 完了 → flag が `.config.json` に書かれる (host bind mount 内、永続)
- **2 回目以降の rebuild**: `.config.json` が host 側に残っている → flag を読んで wizard skip

出典: [Zenn — Dev Container で Claude Code を使う](https://zenn.dev/nstock/articles/2c1ea72861f87c)。公式 docs には未記載なので Anthropic アップデートで仕様変更の可能性ありだが、現状 (Claude Code 2.x) で動作確認済。

##### Named Volume vs host subdir bind mount の比較

| 観点 | Named Volume (旧構成) | host subdir bind mount (現構成) |
|---|---|---|
| データの所在 | Docker-managed (`/var/lib/docker/volumes/...`) | WSL2 host `~/.agent-containers/<project>/` |
| host から閲覧 | `docker run` 経由で見るしかない | 普通の `ls`/`cat`/`vi` 可能 |
| WSL2 native claude との競合 | なし (完全分離) | なし (host `~/.claude/` は触らない、別名前空間) |
| backup | `docker volume export` 等 | rsync / git / 通常手段 |
| `docker volume prune` で消える | はい (誤操作リスク) | いいえ (host filesystem) |
| project 自動分離 | `${devcontainerId}` (hash) | `${localWorkspaceFolderBasename}` (人間可読、`~/.agent-containers/<name>/`) |
| 公式 docs 推奨度 | ◎ named volume を例示 | △ 明示言及なし (host `~/.claude/` 直接 bind は warning ありだが本構成は別名前空間なので該当せず) |

bind mount に切り替えた狙い: **host から見えて backup / 障害復旧が楽**、`docker volume prune` で誤消失しない、`~/.agent-containers/<project>/` で人間可読な project 分離。

##### Named Volume からの migration (旧構成からの初回切替)

旧 `harmony-claude` / `harmony-codex` / `harmony-state` named volume を使っていた人は、bind mount 切替前に host へデータ移管する:

```bash
# host 側で受け入れ先作成 (UID は user で問題なし、node も UID 1000 想定)
mkdir -p ~/.agent-containers/harmony/.claude \
         ~/.agent-containers/harmony/.codex \
         ~/.agent-containers/harmony/.harmony

# Named Volume → host にコピー
docker run --rm -v harmony-claude:/src:ro -v ~/.agent-containers/harmony/.claude:/dst alpine sh -c 'cp -aT /src /dst'
docker run --rm -v harmony-codex:/src:ro  -v ~/.agent-containers/harmony/.codex:/dst  alpine sh -c 'cp -aT /src /dst'
docker run --rm -v harmony-state:/src:ro  -v ~/.agent-containers/harmony/.harmony:/dst alpine sh -c 'cp -aT /src /dst'

# 後で旧 volume が不要になったら (動作確認後)
# docker volume rm harmony-claude harmony-codex harmony-state
```

- rebuild しても host 側のデータは container 破棄に影響されない
- WSL2 host の `~/.claude/` とは独立 (memory / sessions は WSL2 native claude と container claude で別々に育つ。公式が明確に「machine-local、cross-machine 共有非対応」と宣言: [Memory docs](https://code.claude.com/docs/en/memory))

#### 全部の開発コンテナで共通の許可 (#1597)

「今後も許可」で足される許可 (`permissions.allow`) は、上のとおりコンテナごとに別々に育つ。同じ PC の全部の開発コンテナ (Harmony 本体と、`/generate-code` が置く雛形) で共通に使う許可だけを、1 か所から配れる。

- 正本: ホストの `~/.agent-containers/.shared/claude/managed-settings.json` (git には入れない。同じ PC の中だけ)
- 配り先: 各コンテナの `/etc/claude-code/managed-settings.json` (読み取り専用。Claude Code の組織の管理設定の置き場で、利用者・プロジェクトの許可と合わさる)
- 書けるのは `{"permissions":{"allow":["Bash(git fetch origin)", ...]}}` の形だけ。最初は空 (`allow: []`) で、通る操作は何も増えない
- 中身が空でも、ファイルがあるだけで、Claude Code は「管理設定のある PC」とみなし、組み込みの守りのプラグイン (cc-plugin-sec-default) を一番外側で動かす (2026-12-19 に claude 2.1.314 の記録で確かめた。組織のフックや設定を個人のプラグインから守るもので、独自の決まりは足さないと説明されている)
- コンテナを起こす前に、initializeCommand の `.devcontainer/scripts/shared-claude-settings.sh` が中身を確かめる
  - ファイルが無ければ、空の許可を置く (差し込みの元が無いとコンテナが起動しないため)
  - `permissions.allow` (空でない文字の配列) のほかのキーがある・JSON が壊れている、ならコンテナを起こさず、直し方を出して止める。この場所の設定はプロジェクト側から上書きできないので、`deny` やほかの設定が混ざると全部のコンテナで解除できなくなる。また Claude Code は、この場所の JSON が壊れていると起動しない
  - 同じキーが 2 回ある・正本がふつうのファイルでない (フォルダ・シンボリックリンク) ときも止める
- 雛形の `compose.yml` は、正本が無いときにフォルダを作らないよう `create_host_path: false` を書いているが、Docker Desktop (WSL) では効かない (2026-12-19 に Docker 29.10.1・Compose v5.8.1 で確かめた)。initializeCommand を通さずに `docker compose up` などで直に起こすと、root 持ちのフォルダが `managed-settings.json` の名前ででき、コンテナの中の Claude Code は「Unable to read managed policy settings.」で動かない。直に起こす前に `bash .devcontainer/scripts/shared-claude-settings.sh` を 1 回流す。フォルダができていたら `sudo rm -r ~/.agent-containers/.shared/claude/managed-settings.json` で消す (次に開発コンテナとして起こすと、スクリプトがフォルダを見つけて止め、この消し方を出す)
  - 確かめは、ホストの node か python3 で行う。どちらも無いホストでは、空の許可のときだけ通す
- 正本を書き換えたら、まず手で確かめる (`bash .devcontainer/scripts/shared-claude-settings.sh`)。確かめるのはコンテナを起こす前だけなので、その場で書き換わる編集は、起動中の全部のコンテナにもすぐ届く (書き損じると、全部のコンテナで Claude Code が起動しなくなる)。逆に、別のファイルに書いて名前を替える編集 (vim の既定など) は、作り直すまで古い中身のまま
- 許可は形を絞って書く。例えば `Bash(git fetch *)` は `git fetch --upload-pack=<コマンド>` にも効くので、`Bash(git fetch origin)` のように書く
- 共有の PC など、配らないとき: `devcontainer.json` の initializeCommand から `shared-claude-settings.sh` の呼び出しを外し、差し込みの 1 行 (Harmony 本体は `devcontainer.json` の `mounts`、雛形は `compose.yml` の `volumes`) を消す
- 今あるコンテナに効かせるには、コンテナの作り直し (Rebuild Container) が要る

### Codex CLI

公式 Dev Container Feature が存在しないため、**overlay Dockerfile (`.devcontainer/Dockerfile`) で `npm install -g @openai/codex@<version>` を実施**。version bump はこのファイルを編集 + Rebuild Container で反映する (overlay は base 比で軽量・頻繁更新に最適)。auth は `~/.codex/auth.json` (= host bind mount target `~/.agent-containers/<project>/.codex/auth.json`) に格納されるため、container 内で 1 度 `codex login` するだけで rebuild 跨ぎで保持される。codex は `~/.codex.json` のような `$HOME` 直下のファイルを持たないので claude のような `.config.json` workaround は不要。

### 認証フロー全体図

```
host (WSL2)                              container (Dev Container)
─────────────────────────                ──────────────────────────
~/.claude/                               /home/node/.claude/
  .credentials.json (host claude)        (bind mount from host
                                          ~/.agent-containers/<project>/.claude/)
                                          ↓
                                         .credentials.json (container claude)
WSL2 native claude が読む                 container 内 claude が読む
  ↓                                       ↓
独立した OAuth credential (各環境別、memory / sessions も別保管)
```

host と container は **別 OAuth credential で独立**動作。それぞれの環境で初回 `/login` が必要だが、`.credentials.json` の `refreshToken` で 60〜90 日は自動更新される。WSL2 native claude と container claude を **同時稼働させても干渉しない** (別ディレクトリのため)。

### 個人 alias (ccd / cdx 等): VS Code 公式 dotfiles 機能

[VS Code Dev Containers Personalizing 公式](https://code.visualstudio.com/docs/devcontainers/containers) の dotfiles 機能を使う。**user 側 1 回限りの setup** として、VS Code user settings.json (Ctrl+, → 右上アイコン → "Open Settings (JSON)") に 3 行追加:

```json
{
  "dotfiles.repository": "<your-github-id>/dotfiles",
  "dotfiles.targetPath": "~/dotfiles",
  "dotfiles.installCommand": "install.sh"
}
```

これで VS Code が **rebuild 毎に自動で**:
1. dotfiles repo を `~/dotfiles/` に clone
2. `~/dotfiles/install.sh` を実行 (各自の dotfiles repo に置く)

`install.sh` は `ln -sfn ~/dotfiles/.bash_aliases ~/.bash_aliases` 等の idempotent symlink installer を想定。base image の `~/.bashrc` には標準で `[ -f ~/.bash_aliases ] && . ~/.bash_aliases` が含まれているため、symlink さえ作れば alias は次のシェル起動時から効く (**既に開いている terminal は新規開き直す必要あり**)。

参考実装: [`csilost2001/dotfiles`](https://github.com/csilost2001/dotfiles) (`ccd` / `cdx` 例)。

### バージョン更新

- **Claude Code**: Phase 5 (#1120) 以降は base image inline (`.devcontainer/base/Dockerfile` の `npm install -g @anthropic-ai/claude-code`) で install。base image bump 時に最新版が pull される。`DISABLE_AUTOUPDATER: "1"` を入れているので **container 起動後の自動更新は止まる**。特定版に pin したい場合は base/Dockerfile の RUN 行を `npm install -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@X.Y.Z` に変えて (`--allow-scripts` は npm 12 が止める postinstall を許すために必須。外すと native binary が入らない) publish-dev-image で新版を push。
- **Codex**: overlay Dockerfile (`.devcontainer/Dockerfile:28`) の `RUN npm install -g @openai/codex@<version>` を編集し、VSCode から `Dev Containers: Rebuild Container` を実行して反映。container 内で `npm install -g` を個別実行する必要はない (rebuild した時点で overlay 層から再 install される)。

- **Node と npm**: Node は base image の `FROM` のタグ (`typescript-node:26-trixie`) で決まる。npm は base と overlay の両方で最新にする。base (と配布 image の build の段) は `ARG NPM_VERSION` で版を受け取り、`publish-dev-image.sh`・`build-base.sh`・`scripts/build-harmony-image.sh` が `--pull --build-arg NPM_VERSION=$(npm view npm version)` を付けて build する (npm の新版が出たときだけ npm の層が作り直され、`--pull` で Node のパッチも最新になる。ホストに npm が無い・`npm view` が失敗したときは `latest`)。overlay は VS Code が build するので `npm install -g npm@latest` のままで、Docker の cache が効くと古い npm のまま残ることがある。`npm run check:deps -- runtime` で「古い」と出たら `Dev Containers: Rebuild Without Cache` を実行する。配布 image の実行の段は npm を使わないので、npm を消してある (使わない npm の脆弱性を残さず、image も小さくするため)。端末の Node と npm が合っているかは `npm run setup -- --check` でも見られる。なお、Node のパッチは元の image (`typescript-node:26-trixie`) が出るまで数日遅れることがある (2026-10-30 時点で Node は v26.13.0、image は v26.12.1)。そのため `check:deps -- runtime` は、新しいパッチが出てから 14 日までは「知らせ」にとどめ、過ぎたら失敗にする。
- **npm 12 は、依存の install スクリプトを既定で止める**: `npm install` の最後に `install scripts blocked` の警告が出る。どれを許すかは `package.json` の `allowScripts` に残してある (ルートは `esbuild`・`fsevents` (macOS だけで使う。実行ファイルは同梱)、`docs-site` は `esbuild`・`sharp` を拒否。どれも platform 別の実行ファイルを optionalDependencies で取るので、スクリプトなしで動く)。依存を足して警告が出たら、`npm install-scripts ls` で止まったものを見て、動くのに要るものだけ `npm install-scripts approve <pkg>`、要らないものは `npm install-scripts deny <pkg>` を実行する (`allowScripts` は手で書かず、npm に書かせる)。base image の `claude-code` だけは native binary を置く postinstall が要るので、`.devcontainer/base/Dockerfile` で `--allow-scripts` をつけて入れている。

## 仕組み解説: devcontainer.json の構造 (#1118 Phase 1+2 以降)

```
ghcr.io/csilost2001/harmony-devcontainer-base:<version>  ← Phase 2 で確立した base
  ├── mcr.microsoft.com/devcontainers/typescript-node:26-trixie  (Node は最新の LTS。npm は npm@latest で最新に: #1571)
  ├── Playwright + Chromium + apt deps (稀更新、~285 MiB)
  └── #1120 Phase 5: github-cli / claude-code / copilot-cli を inline
      (元 features、~80-110 MiB 増)
      #1122 で docker-outside-of-docker は host 実行運用に切替て除外
                  ↓ FROM
.devcontainer/Dockerfile (overlay)
  ├── ripgrep (rg) — apt、codex 行の上に置き cache 安定 (#1416)
  ├── npm@latest — npm を最新にそろえる (#1571)
  └── @openai/codex@<version> (頻繁更新、月単位)
                  ↓
container 起動 → onCreate → postCreate (npm install + .config.json)
```

| 要素 | 役割 | Harmony での設定 |
|---|---|---|
| `build` | overlay Dockerfile を build | `.devcontainer/Dockerfile` (FROM = ghcr.io の base image) |
| base image | 稀更新の重い install を内包 | `ghcr.io/csilost2001/harmony-devcontainer-base:<version>` (#1118 Phase 2、#1120 Phase 5 で features inline 追加) |
| `features` | (Phase 5 で廃止) ツール後付け (宣言的)。Dev Containers の features は image build 後に apply されるため ghcr に含まれず cold start オーバーヘッド (~50-60 秒 on Note PC) を発生させていたため base image inline に移行。さらに features は user RUN の下流に置かれる仕様のため overlay 変更 (codex 月 bump 等) で全 feature が再 install される構造的不利あり (#1122 で計測確認、rebuild +35-40 秒) | (使用しない) |
| `postCreateCommand` | プロジェクト固有 setup | `npm install` (root 1 発で shared / frontend / backend を npm workspaces で一括解決) + `.claude/.config.json` 初期化のみ (軽量) |

配置指針:
- **base image** (ghcr、稀更新): playwright chromium / gh / claude-code / copilot-cli (Phase 5 以降の CLI inline)
- **overlay Dockerfile** (`.devcontainer/Dockerfile`、頻繁更新): codex CLI (月 bump 想定、base 再 build 回避目的で分離) + ripgrep (#1416 — ghcr publish なしで rg を即配布、codex 行の上に置き cache 安定)
- **postCreateCommand** (source 依存): root `npm install` (npm workspaces) + `.claude/.config.json` 初期化

Phase 4 まで使用していた features 機構は ghcr publish に含まれない制約で廃止 (Phase 5)。docker CLI は #1122 で構成比較した結果、Maintainer 専用機能 (publish-dev-image、年数回) のためだけに常時コストを払う設計を見直し、host 実行運用に切替て base image から除外 (P5b 採用)。

Phase 0 (postCreate やめて Dockerfile 化) で warm rebuild 56→15 秒 (Ryzen) / 94→21 秒 (Note PC)、Phase 1 (base + overlay 階層化) で codex 更新時の base 再 build 回避、Phase 2 (ghcr 配布) で新規開発者の cold start を大幅短縮 (Playwright DL 不要)。

詳細: ISSUE [#1118](https://github.com/csilost2001/harmony/issues/1118) / [`distribution-roadmap.md`](./distribution-roadmap.md)。

## Maintainer: base image の更新と publish (#1118 Phase 2)

base image (`ghcr.io/csilost2001/harmony-devcontainer-base:<version>`) を更新するのは maintainer のみ。**頻度は数ヶ月に 1 回程度** (Playwright メジャー / マイナー更新、Node メジャー更新、Debian release 切替時)。

> **本セクションは maintainer 限定**。通常の Harmony 開発者・利用者は読まなくて良い。`/publish-dev-image <version>` AI skill は **host bash で実行** すること (#1122 で container 内 docker CLI 廃止のため、Dev Container 内からは実行不可。Claude Code が container 内から呼ばれた場合は利用者に host 実行を依頼する)。

### 初回セットアップ (1 回だけ)

1. **GitHub PAT 発行** — https://github.com/settings/tokens/new
   - Note: `harmony-devcontainer-ghcr` (任意)
   - Expiration: 90 days 推奨
   - Scope: **`write:packages`** にチェック (`read:packages` も自動付与)
   - **Generate token** 押下 → `ghp_xxxxxxxx...` 文字列をコピー (このページを離れると二度と見られない)

2. **WSL2 ターミナルで Docker login** (Dev Container 内ではなく **host 側**で実行):
   ```bash
   docker login ghcr.io -u <github-username>
   # Password に上記 PAT を貼り付け → "Login Succeeded"
   ```
   → `~/.docker/config.json` に credential が保存され、以降の `docker push` で再認証不要。

### 更新手順 (毎回)

1. `.devcontainer/base/Dockerfile` を編集 (Playwright version 更新等。`playwright@<版>` は `package-lock.json` の `playwright-core` の版と必ず一致させる。ずれると `npm run check:docs` が失敗する)
2. WSL2 ターミナルで publish:
   ```bash
   bash .devcontainer/scripts/publish-dev-image.sh <new-version>
   # 例: bash .devcontainer/scripts/publish-dev-image.sh 0.2
   ```
   → `ghcr.io/csilost2001/harmony-devcontainer-base:<new-version>` が push される (数分)
3. **初回 push 後 1 回だけ**、image を public 設定にする:
   - URL: https://github.com/users/csilost2001/packages/container/harmony-devcontainer-base/settings
   - **Danger Zone** → **Change package visibility** → **Public**
   - これをやらないと、他の利用者が pull する時に認証が必要になる
4. `.devcontainer/Dockerfile` の FROM 行を新 version に更新:
   ```dockerfile
   FROM ghcr.io/csilost2001/harmony-devcontainer-base:<new-version>
   ```
5. commit + push
6. (任意) Rebuild Container で動作確認 — 初回は ghcr.io から pull (~30 秒)

### Fork ユーザ向け

`HARMONY_GHCR_USER` 環境変数で自 GitHub username に上書き可能:

```bash
HARMONY_GHCR_USER=myusername bash .devcontainer/scripts/publish-dev-image.sh 0.2
```

(Fork した場合は `.devcontainer/Dockerfile` の FROM も自 ghcr URL に置換が必要)

### Local 動作確認用 (ghcr に push しない)

`.devcontainer/scripts/build-base.sh` で local build のみ:

```bash
bash .devcontainer/scripts/build-base.sh
# → harmony-devcontainer-base:local タグの image が local に作られる
# overlay FROM を一時的に :local に書き換えて Rebuild すればテスト可
```

通常は publish-dev-image.sh が build + push まで一気にやるので不要。push 前の dry-run 用。

## トラブルシューティング

| 症状 | 原因 / 対処 |
|---|---|
| `Reopen in Container` ポップアップが出ない | `.devcontainer/devcontainer.json` がリポジトリ root にあるか確認。`Ctrl+Shift+P` → `Dev Containers: Reopen in Container` を手動実行 |
| 初回 build が完了しない / network エラー | Docker Desktop が起動しているか / インターネット接続 / 社内 proxy 設定。`docker pull mcr.microsoft.com/devcontainers/typescript-node:26` を WSL2 シェルで先に試す |
| `invalid mount config ... /run/user/1000/wayland-0` で container start に失敗 | WSLg の Wayland socket が broken symlink になっている状態で、Dev Containers 拡張が Wayland socket を自動 bind mount すると発生する。この自動 mount は VS Code user setting 側の挙動なので、VS Code user settings に `"dev.containers.mountWaylandSocket": false` を追加してから `Dev Containers: Rebuild Container` を実行する。Harmony の devcontainer は `WAYLAND_DISPLAY` / `XDG_RUNTIME_DIR` を設定せず、headed browser は X11 fallback (`DISPLAY=:0`) に寄せている |
| `postCreateCommand` で `npm install` が失敗 | bind mount された `node_modules` (WSL2 native で install したもの) が container と互換性なく失敗するケースあり。一度 WSL2 側で `rm -rf node_modules frontend/node_modules backend/node_modules shared/node_modules` してから rebuild container |
| Playwright browsers が見つからない / install が必要 | Phase 5 (#1118 / #1120) 以降 Playwright chromium は **base image (ghcr) に同梱済**。`postCreateCommand` での `playwright install` は廃止。base image の build (`/publish-dev-image`) で `npx playwright install` が走るため、container 起動後は `~/.cache/ms-playwright/` に既に存在する。version mismatch (E2E が `Executable doesn't exist ... chromium_headless_shell-NNNN` で落ちる) は、base の Dockerfile の `playwright@<版>` が `package-lock.json` の `playwright-core` の版と違うときに起きる。この食い違いは `npm run check:docs` が検出する。直すには Dockerfile の版を lock にそろえて base image を出し直す。急ぎなら container 内で `npx playwright install chromium` を手動実行 |
| Vite HMR がブラウザに反映されない | bind mount + inotify の問題。`frontend/vite.config.ts` の watch options に `{ usePolling: true, interval: 100 }` を追加。または container 内で `export CHOKIDAR_USEPOLLING=1` |
| port 5173 / 5179 が forward されない | VSCode 下部の `PORTS` パネルで forward 状態を確認。`portsAttributes` で auto-forward 設定済 |
| `~/.gitconfig` / `~/.ssh/` が container 内で使えない | `~/.gitconfig` は #1417 で **意図的に bind mount しない** (起動失敗回避)。git identity は repo local config (`git config user.email/.name`) か container 内 `git config --global` で設定 (本書「初回起動時に必要な手作業」item 5 参照)。どうしても host の `~/.gitconfig` を共有したい場合のみ `devcontainer.json` の `mounts` に明示追加。`~/.ssh/` も同様に必要なら `mounts` 追加 |
| `codex login` / `claude` 起動で `Permission denied (os error 13)` | Named volume mount target (`/home/node/.claude` / `.codex`) の所有権が root になっている。`devcontainer.json` の `onCreateCommand` で `sudo chown -R node:node` を実行する仕組みあり (container 新規作成時 1 回だけ走る)。手動で直す場合: `sudo chown -R node:node ~/.claude ~/.codex` |
| backend 起動時に `port 5179 already in use` | WSL2 native 側で backend が動いている。`pkill -f tsx` で WSL2 native プロセスを停止してから container 内で起動 |
| Claude Code が container 内で MCP に繋がらない | `.mcp.json` の `http://localhost:5179/mcp` は container 内では localhost = container 自身。backend が container 内で `npm run backend` 起動中であることを確認 |
| container が起動するが永続化が消える | host subdir bind mount が正しく動いていない。`ls ~/.agent-containers/<project>/.claude/` で host 側にファイルがあるか確認。空なら旧 Named Volume からの migration 未完了の可能性 — 本 doc「Named Volume からの migration」節参照。VSCode `Dev Containers: Show Container Log` で mount エラーも確認 |
| rebuild の度に Claude が wizard を要求する | `~/.agent-containers/<project>/.claude/.config.json` が host に無い (postCreateCommand 未実行/失敗) → 本 doc「3. データ永続化」節を参照 |
| Claude が `/login` を要求する (`.credentials.json` あるのに) | refreshToken が expire (典型 60〜90 日) → container 内で `claude /login` を再実行してブラウザ OAuth |
| Remote Control failed to connect: Session creation failed | 過去の構成で `CLAUDE_CODE_OAUTH_TOKEN` env var が残っているか確認: `echo $CLAUDE_CODE_OAUTH_TOKEN` (container 内)。本構成では `devcontainer.json` の `containerEnv` から削除済みだが、user 個人の `.bashrc` 等で設定していると container にも漏れる可能性。env var はクリアして rebuild |
| rebuild の度に `ccd` / `cdx` 等の個人 alias が消える | VS Code user settings.json に `dotfiles.repository` / `dotfiles.installCommand` の 3 行が未設定。本 doc「個人 alias: VS Code 公式 dotfiles 機能」節を参照 |
| Docker Desktop ライセンスを使いたくない | rootless Docker (`apt install docker.io` を WSL2 内) でも動作。ただし Windows ホストからの port forward に追加設定要 |

### Headed browser と WSLg

Dev Container 内の headed browser は、既定では WSLg の X11 socket (`/tmp/.X11-unix`) と `DISPLAY=:0` を使う。Wayland 専用 env (`WAYLAND_DISPLAY`, `XDG_RUNTIME_DIR`) は設定しない。

理由: Windows 11 + WSL2 + Docker Desktop 環境では、`/run/user/<uid>/wayland-0` が `/mnt/wslg/runtime-dir/wayland-0` への broken symlink になることがある。この状態で VS Code Dev Containers 拡張の `dev.containers.mountWaylandSocket=true` が働くと、Docker の bind mount source 解決で container start 前に失敗する。

このエラー自体は container start 前の VS Code / Docker 側で発生するため、repo の `containerEnv` だけでは無効化できない。`/run/user/<uid>/wayland-0` の bind mount エラーが出た環境では、VS Code user settings で `dev.containers.mountWaylandSocket=false` を明示する。

headed 動作が不要な場合はこのまま headless browser を使う。headed 動作が必要で X11 も使えない環境では、必要に応じて `.devcontainer/devcontainer.json` の WSLg mount (`/tmp/.X11-unix`, `/mnt/wslg`) をローカルで comment out する。

## CI 連携 (将来)

Dev Containers の image を CI でも使うと、ローカル / CI 完全一致が達成できる。本リポジトリは現状 CI 未導入だが、将来的に検討する場合は [`@devcontainers/cli`](https://github.com/devcontainers/cli) を CI で使い、image build + 内部コマンド実行をスクリプト化できる。

## `/generate-code` 出力アプリへの同梱 (#1048)

本 doc は **Harmony 本体** (Harnize Harmony 自身の開発環境) の Dev Containers 設定について解説する。

`/generate-code` skill が出力する**業務アプリ**には、同じ思想 (pre-build しない、MS 公式 base image + features 構成) で `.devcontainer/devcontainer.json` + `Dockerfile` + `docker-compose.yml` を同梱する (#1048)。techStack の組合せ (spring-boot × thymeleaf / nextjs、nestjs × thymeleaf / nextjs。nestjs × nextjs は server と web が別の `package.json` の形 `nestjs-nextjs-split` もある) のテンプレが `ai-skills/generate-code/templates/devcontainer/` 配下に配置されており、`/generate-code` 実行時に techStack を判定して該当テンプレをコピー出力する。詳細は [`SKILL.md` Step 5.5](../../ai-skills/generate-code/SKILL.md) を参照。

**`<出力先>` の運用想定**: `/generate-code <id> <出力先>` の `<出力先>` は **業務アプリ project root** を指す (project-root model)。Harmony 利用者は意味のある folder 名 (例: `~/projects/retail-app/`) を独立した project root として作り、それを `<出力先>` に指定して VS Code / Dev Container で開く。`examples/<id>/generated/<techStack>/` は Harmony 同梱サンプル / dogfood 参照物であり、常用の project root として開く運用は想定しない (`${localWorkspaceFolderBasename}` が `generated` で衝突するため)。詳細は [`SKILL.md` Step 5.5](../../ai-skills/generate-code/SKILL.md) の「出力先の運用想定 (project-root model)」を参照。設定駆動 (`harmony.json` の `outputDir` 等) は [#1116](https://github.com/csilost2001/harmony/issues/1116) で検討中。

### Node のメジャーを上げる手順

Harmony は Node と npm を **常に最新の LTS** にそろえる (#1571)。新しい LTS は毎年 10 月ごろに Active LTS になる。`npm run check:deps -- runtime` が「新しい LTS のメジャーが出ています」と知らせたら、次を **まとめて** 変える (どれか 1 つでも残ると、端末ごとに Node の版が違い、`package-lock.json` が書き換わる元になる)。

| 変える所 | 内容 |
|---|---|
| `.nvmrc` | メジャーの数字 1 行 (例: `26` → `28`) |
| `package.json` の `engines` | `node` / `npm` の下限。そのあと、新しい Node + npm で `npm install` して `package-lock.json` を作り直す (lock を消して全部を解決し直さない。2 回目の `npm install` で差分が出ないことを確かめる)。`docs-site/package-lock.json` も同じ |
| `.devcontainer/base/Dockerfile` | `FROM ...typescript-node:<新>-trixie`。続けて上の「更新手順」で `publish-dev-image` に新しい版 (例: 0.5) を出す |
| `.devcontainer/Dockerfile` (overlay) | `FROM ...harmony-devcontainer-base:<新しい版>`。**ghcr への公開が先** (公開前に merge すると、利用者の Dev Containers が build できない) |
| `Dockerfile` (配布用) | build / runtime 両方の `node:<新>-alpine` |
| `ai-skills/generate-code/templates/devcontainer/` の 5 組 | compose の `typescript-node:<新>`、各 `Dockerfile` の `node:<新>-alpine`、spring の 2 組は `devcontainer.json` の `features/node:1` の `version`。あわせて `ai-skills/generate-code/SKILL.md` の表と構成の説明 |
| 資料 | この文書・`wsl2-native.md`・`distribution-roadmap.md`・`frontend/README.md`・`docs-site/README.md` の Node の記述 |

そのあと `npm run check`・回帰 E2E・配布 image の smoke (`bash scripts/smoke-harmony-compose.sh local`) を通す。ホストの nvm も `nvm install <新>` と `nvm alias default <新>` で上げ、VS Code を開き直す ([`wsl2-native.md`](./wsl2-native.md))。

## 関連ドキュメント

- [`AGENTS.md`](../../AGENTS.md) — プロジェクト全般のガイダンス
- [`CLAUDE.md`](../../CLAUDE.md) — Claude Code 固有
- [`wsl2-native.md`](./wsl2-native.md) — WSL2 native セットアップ手順 (代替パターン)
- [`distribution-roadmap.md`](./distribution-roadmap.md) — Harmony 本体の Docker image 配布構想 (#1055 L2/L3)
- ISSUE [#847](https://github.com/csilost2001/harmony/issues/847) — Dev Containers 移行 roadmap
- ISSUE [#1048](https://github.com/csilost2001/harmony/issues/1048) — `/generate-code` 出力アプリへの Dev Containers 同梱 (#847 B セクション)

## 改訂履歴

| 日付 | 改訂内容 |
|---|---|
| 2026-05-12 | 初版 (#847 A セクション着手) |
| 2026-05-12 | `/generate-code` 出力アプリへの同梱方針セクション追記 (#1048) |
| 2026-05-14 | #1097 で AI CLI 永続化を完全再設計: host bind mount (`~/.agent-containers/<project>/`) + `.config.json` workaround + `.credentials.json` 経由 auth。`CLAUDE_CODE_OAUTH_TOKEN` env var / symlink トリック / `${devcontainerId}` named volume 等の中間試行は全撤去。詳細は本節「TL;DR — 本環境の構成」参照 |
| 2026-05-15 | Dev Containers を「推奨」に明示昇格 (#1109)。Quick Start 直後に「ホスト側に何が作られるか」+「初回 OAuth 1 回」セクション追加。「Phase 1」「並行運用可」「両モード併用が標準」等の WSL2 native と並列のトーンを「推奨は Dev Containers、WSL2 native も代替として valid」に再整理。`wsl2-docker-migration.md` → `wsl2-native.md` / `distribution-roadmap.md` リンク更新 |
