# Harmony を Compose で起動する

Harmony を **開発せず、設計ツールとして起動して使う** 場合の手順。Harmony 本体のコードを編集する開発者は [`dev-containers.md`](./dev-containers.md) を使う。

## 判断表

| 目的 | 使うもの | コマンド |
|---|---|---|
| Harmony 本体を開発する | VS Code Dev Containers | `npm run backend` + `npm run frontend` |
| Harmony を GUI ツールとして使う | Docker Compose | `docker compose up` |
| Docker ではなく Podman で使う | Podman Compose | `podman compose up` |
| image を作る maintainer 作業 | host の Docker / Podman | `bash scripts/build-harmony-image.sh local` |
| 外の業務アプリの開発コンテナと一緒に Harmony を使う (MCP で設計・生成) | Dev Containers (compose 形式、dev + harmony) | [`app-devcontainer-sidecar.md`](./app-devcontainer-sidecar.md) |

Compose は複数コンテナ専用ではなく、単一コンテナの起動設定をファイル化する用途にも使う。Harmony の配布 runtime は 1 container なので、`compose.yml` は長い `docker run` を利用者に打たせないための起動レシピ。

## 前提

- Docker Compose v2 (`docker compose`) または Podman Compose (`podman compose` / `podman-compose`)
- 起動する image が pull 済み、または local build 済み
- host 側 workspace directory

checked-in default の `HARMONY_IMAGE` は `ghcr.io/csilost2001/harmony:local` なので、公開済み tag を指定しない場合は先に local image を作る。

```bash
bash scripts/build-harmony-image.sh local
```

Podman で build する場合:

```bash
CONTAINER_ENGINE=podman bash scripts/build-harmony-image.sh local
```

### image に残る版の記録 (#1577)

build script は、作った時点の commit (完全な SHA)・ブランチ・コミットしていない変更の有無・作った日時 (UTC)・取得元 (`origin` が GitHub のときの `owner/repo`) を build-arg で渡し、image に次の 2 つで残す。git の作業コピーでないとき (git が無い・`.git` が無い) は空で渡し、image は作れるが記録は残らない。

- OCI の label: `org.opencontainers.image.revision` / `created` / `source` (`docker inspect <image>` で読める)
- `/app/build-info.json`: `{ "commit", "branch", "dirty", "builtAt", "repo" }` (空の項目は書かない)

作る前に、「main ではなくブランチ X から作る」「コミットしていない変更がある」ときは注意を表示する。作った image を起動すると、画面「連携と運用 → 版と更新」に、配布 image・commit・作った日時・取得元が出る。main 以外のブランチ・コミットしていない変更から作った image は ⚠ の注意が出る。「更新を確認する」を押すと、記録した commit を GitHub の main と比べて「main より N commit 古い」を表示する (GitHub への読み取りの問い合わせだけ。認証なし)。AI (MCP) からは `designer__workspace_status` の `harmony` と `designer__check_harmony_update`。仕様: [integration-ops.md](../spec/integration-ops.md) §14。

リリースノート (画面「版と更新」に出る一覧) は、commit 済みの `docs/release-notes.md` ではなく、**作るときの履歴 (`HEAD` まで) から作り直して** image に入れる。commit 済みのファイルは、その PR 自身の題名を含められず、いつも 1 つ遅れるため。build script が `node scripts/release/notes.mjs --ref HEAD --stdout` の出力を一時フォルダ (終わったら消す) に書き、`--build-context releasenotes=<フォルダ>` で渡す (Dockerfile の `FROM scratch AS releasenotes` の段と差し替わる)。**`docker build` だけで作ると、commit 済みのファイルのまま**になる (最新のリリースノートが欲しいときは、build script で作る)。git・node が無いとき、`--build-context` に対応しない engine のときは、注意を出して commit 済みのファイルで作る。podman は、`build --help` に `--build-context` があれば同じように渡す (新しい版のみ。無ければ commit 済みのファイル)。ブランチから作ると、ブランチの commit の題名も並ぶ。

**注意**: 記録されるのは commit だけで、コミットしていない変更の中身は残らない。配布用の image は、変更をコミットした `main` (または PR のブランチ) から作る。

## 起動

local default のまま起動する:

```bash
bash scripts/build-harmony-image.sh local
docker compose up
```

公開済み image tag を使う場合は `.env` に tag を指定してから起動する。

```bash
cp .env.example .env
# .env の HARMONY_IMAGE を ghcr.io/csilost2001/harmony:<version> に変更
docker compose up
```

ブラウザで開く:

```text
http://127.0.0.1:5179/
```

background 起動:

```bash
docker compose up -d
docker compose logs -f harmony
docker compose down
```

Podman の場合:

```bash
podman compose up
```

環境によって `podman compose` ではなく `podman-compose` の場合がある。

## 設定変更

必要な場合だけ `.env.example` を `.env` にコピーして編集する。

```bash
cp .env.example .env
```

| 変数 | 既定値 | 用途 |
|---|---|---|
| `HARMONY_IMAGE` | `ghcr.io/csilost2001/harmony:local` | 起動する image。local default は事前 build 必須 |
| `HARMONY_PORT` | `5179` | host 側公開 port |
| `HARMONY_UI_URL` | `http://localhost:${HARMONY_PORT}` | 「ブラウザで開いてください」と MCP のエラーに添える URL。通常は変えない (`HARMONY_PORT` に追従する)。別のホスト名で開く場合だけ指定 |
| `HARMONY_WORKSPACES` | `./workspaces` | host 側 workspace directory |
| `HARMONY_WORKSPACES_MOUNT_OPTIONS` | empty | Podman + SELinux 用 mount option |

host 側 port を変える例:

```text
HARMONY_PORT=5180
```

起動 URL は `http://127.0.0.1:5180/` になる。

workspace directory を変える例:

```text
HARMONY_WORKSPACES=/home/me/harmony-workspaces
```

最初の画面の「新しいワークスペースを作る」「サンプルを開いて見る」は、コンテナの中の `/data/workspaces` (= host 側の `HARMONY_WORKSPACES`) の直下に作る (image の `HARMONY_WORKSPACES_DIR=/data/workspaces`)。サンプルは image に同梱した `examples/` から複製する (原本は変わらない)。host 側のフォルダがコンテナの利用者 (node) から書けないと、「… に作れませんでした: 書き込む権限がありません (EACCES)」と出る (#1782)

## セキュリティ境界

`compose.yml` は port を `127.0.0.1:${HARMONY_PORT}:5179` に bind する。LAN へ公開しないこと。

`HARMONY_TRUST_LOCALHOST_PUBLISHED_PORT=1` は no-Origin MCP client を Docker / Podman の published port 経由で使うための opt-in。これは `127.0.0.1` bind とセットで使う前提で、`0.0.0.0:5179:5179` のような公開 bind とは組み合わせない。

`HARMONY_LISTEN_HOST` (backend の待ち受けの宛先) は、コンテナの中では設定しない (特に `loopback` / `127.0.0.1` にしない)。Docker の公開ポートはコンテナの外の口から入るので、コンテナの中を loopback に絞ると届かなくなる (backend は起動時に警告を出す)。絞るのは公開の側 (`127.0.0.1:${HARMONY_PORT}:5179`) で行う。詳細: [server-security.md](../spec/server-security.md)「待ち受けの宛先」

## Podman 補足

Image は Docker 専用機能に依存していないため、Podman でも動作する想定。ただし会社環境の Podman 構成差があるため、以下を確認する。

- `podman compose version` が通るか
- 通らない場合は `podman-compose` が使えるか
- SELinux 有効 host では bind mount に `:Z` が必要か

SELinux で workspace bind mount が permission denied になる場合:

```text
HARMONY_WORKSPACES_MOUNT_OPTIONS=:Z
```

## Smoke

Compose 起動経路を smoke する:

```bash
bash scripts/smoke-harmony-compose.sh local
```

Podman で smoke する:

```bash
CONTAINER_ENGINE=podman bash scripts/smoke-harmony-compose.sh local
```

公開済み tag を smoke する場合は `<version>` を渡す。

```bash
bash scripts/smoke-harmony-compose.sh <version>
```

確認内容:

- `/health`
- 配布 image には HEALTHCHECK が入っている (`/health` に応答があるか。30 秒ごと・起動後 30 秒は猶予)。`docker ps` の STATUS に `(healthy)` / `(unhealthy)` が出る。ほかのサービスから `depends_on: { harmony: { condition: service_healthy } }` で起動を待てる (#1611)
- SPA HTML
- `/mcp` initialize
- host 側からの WebSocket handshake

## Dev Containers との違い

| 項目 | Dev Containers | Compose runtime |
|---|---|---|
| 目的 | Harmony 本体を開発する | Harmony を起動して使う |
| 対象者 | contributor / AI coding agent | 業務アプリ設計者 |
| 起動 | VS Code 拡張が Docker を裏で操作 | 利用者が `docker compose up` |
| frontend | Vite dev server port 5173 | backend が static SPA を port 5179 で配信 |
| backend | `npm run backend` | image 内 `node backend/dist/index.js` |
| repo clone | 必須 | 公開済み image と compose file があれば不要。local build / smoke では checkout が必要 |
