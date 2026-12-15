#!/usr/bin/env bash
# 開発コンテナの git の名前と push の資格をそろえる (postCreateCommand から呼ぶ)。
# - 名前とメール: ホストの ~/.gitconfig を読むだけで ~/.gitconfig-host に mount し、
#   コンテナの ~/.gitconfig から include する (ホストの設定は書き換えない)。
#   ~/.gitconfig そのものに mount しないのは、Dev Containers の git の設定の写しと二重になり、
#   起動に失敗することがあるため (#1417)
# - push の資格: gh がログイン済みなら `gh auth setup-git` で、git の https の資格に gh を使う
#   (gh の設定 ~/.config/gh はホストから mount 済み)
# どちらも、できなければ知らせるだけで、コンテナの作成は止めない
set -u
host_cfg="$HOME/.gitconfig-host"
if [ -s "$host_cfg" ]; then
  if ! git config --global --get-all include.path 2>/dev/null | grep -qxF "$host_cfg"; then
    git config --global --add include.path "$host_cfg"
  fi
else
  echo "[setup-git] ホストの ~/.gitconfig が空か無いので、git の名前とメールは引き継がない (git config --global user.name / user.email で入れる)" >&2
fi
if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
  gh auth setup-git || echo "[setup-git] gh auth setup-git に失敗した (push の資格は手で入れる)" >&2
else
  echo "[setup-git] gh にログインしていないので、push の資格は入れない (gh auth login のあと gh auth setup-git)" >&2
fi
exit 0
