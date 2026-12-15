# Harmony Dev Container OVERLAY (#1118 Phase 1)
#
# 目的: 頻繁更新ツールを base image に焼かず、薄い overlay 層に閉じ込めて
#       rebuild 時のコストを最小化。
#
# 階層構造:
#   .devcontainer/base/Dockerfile  ← Playwright + Chromium + apt (稀更新)
#   .devcontainer/Dockerfile       ← codex 等の頻繁更新ツール (本ファイル)
#
# 更新タイミング (頻繁、月単位):
#   - @openai/codex version bump (このファイルを編集 → Rebuild Container)
#   - 将来追加の頻繁更新 CLI も本ファイルに追記
#
# 計測:
#   - Phase 1 warm rebuild (Ryzen): 15 秒 (Phase 0 と同等、regression なし)
#   - Phase 2 cold start (新規開発者): ghcr.io から base image pull のみで完了
#
# base image 更新時の maintainer 手順は docs/setup/dev-containers.md の
# 「Maintainer: base image の更新と publish」を参照。
# `/publish-dev-image <version>` AI skill は **host bash で実行** すること
# (#1122 で container 内 docker CLI 廃止、ai-skills/publish-dev-image/SKILL.md)

FROM ghcr.io/csilost2001/harmony-devcontainer-base:0.4

USER root

# ripgrep (rg) — AI エージェント (Claude Code / Copilot CLI) が内部的にコード検索で
# 使うため同梱 (#1416)。Debian trixie main の apt パッケージ。codex 行の「上」に置くことで
# layer cache が効き、月次の codex version bump では再 install されない (再実行は base image
# bump / 本行編集 / cache クリア時のみ)。base image (#1120 Phase 5 inline) ではなく overlay に
# 置くのは、ghcr publish なしで次の Rebuild Container に即反映させるため (cold start の差は
# 数 MB の apt 1 パッケージ分で軽微)。
RUN apt-get update \
  && apt-get install -y --no-install-recommends ripgrep \
  && rm -rf /var/lib/apt/lists/*

# npm を最新にそろえる (#1571)。base image 同梱の npm が古いと、package-lock.json の libc の欄が
# 消えるなど、端末ごとに lock が書き換わる。ただし Docker の cache が効くと、古い npm のまま残る。
# `npm run check:deps -- runtime` で npm が古いと出たら、Dev Containers: Rebuild Without Cache を使う。
RUN npm install -g npm@latest

# rtk (コマンドの出力を縮めて、AI の言葉の数を減らす CLI。https://github.com/rtk-ai/rtk)。
# Claude Code の PreToolUse (Bash) のフック `rtk hook claude` が呼ぶので、無いとフックが毎回失敗する
# (フックと ~/.claude の設定はホストに残る。本体はコンテナを作り直すと消えるので、ここで入れる)。
# 公式のリリースの musl 版を落とし、sha256 を固定の値で確かめてから置く (checksums.txt の値と同じ。
# 版を上げるときは、RTK_VERSION と 2 つの RTK_SHA256_* を一緒に変える)
ARG RTK_VERSION=1.3.0
ARG RTK_SHA256_X86_64=cdef84131115926a1a9c42aa4ec24cdadfac430d757f90424d3c07876aa83163
ARG RTK_SHA256_AARCH64=82c3f2e3e60dc11f7e2c55656ca262fd52108ebe521f5cd3cae90c6a17691dc9
RUN set -eu \
  && case "$(dpkg --print-architecture)" in \
       amd64) target=x86_64; sha="${RTK_SHA256_X86_64}" ;; \
       arm64) target=aarch64; sha="${RTK_SHA256_AARCH64}" ;; \
       *) echo "rtk: 対応していない機械の種類: $(dpkg --print-architecture)" >&2; exit 1 ;; \
     esac \
  && tmp="$(mktemp -d)" \
  && curl -fsSL -o "$tmp/rtk.tar.gz" "https://github.com/rtk-ai/rtk/releases/download/v${RTK_VERSION}/rtk-${target}-unknown-linux-musl.tar.gz" \
  && echo "${sha}  $tmp/rtk.tar.gz" | sha256sum -c - \
  && tar -xzf "$tmp/rtk.tar.gz" -C "$tmp" rtk \
  && install -m 0755 "$tmp/rtk" /usr/local/bin/rtk \
  && rm -rf "$tmp" \
  && rtk --version

# @openai/codex (頻繁更新ツール、本 overlay 層に閉じ込め)
RUN npm install -g @openai/codex@0.130.0

USER node
