#!/usr/bin/env bash
# 全部の開発コンテナで共通に使う Claude Code の許可 (permissions.allow だけ) を、1 か所から配る (#1597)。
#
# 開発コンテナの initializeCommand から、ホストで動く (コンテナを起こす前)。
#   正本: ~/.agent-containers/.shared/claude/managed-settings.json (git には入れない。同じ PC の中だけ)
#   配り先: 各コンテナの /etc/claude-code/managed-settings.json (読み取り専用で差し込む。Claude Code の組織の管理設定の置き場)
#
# すること:
#   1. 正本が無ければ、空の許可 {"permissions":{"allow":[]}} を置く (差し込みの元が無いとコンテナが起動しないため)
#   2. 中身を確かめる。permissions.allow (文字の配列) のほかのキーがある・JSON が壊れている、なら止める (終了コード 1。コンテナは起動しない)
#      - この場所の設定は組織の方針として扱われ、プロジェクト側から上書きできない。deny やほかの設定が混ざると、全部のコンテナで解除できなくなる
#      - Claude Code は、この場所の JSON が壊れていると起動を拒む。壊れたまま配らず、起こす前に止めて直し方を出す
#   確かめは node か python3 で行う。どちらも無いホストでは、空の許可そのものの中身のときだけ通す
#
# 共有の PC など、配らないときは: devcontainer.json の initializeCommand からこのスクリプトの呼び出しを外し、
# 差し込み (Harmony は devcontainer.json の mounts、生成するアプリの雛形は compose.yml の volumes) の 1 行を消す。
set -euo pipefail

dir="${HARMONY_SHARED_CLAUDE_DIR:-$HOME/.agent-containers/.shared/claude}"
file="$dir/managed-settings.json"
empty='{"permissions":{"allow":[]}}'

mkdir -p "$dir"
if [ ! -e "$file" ]; then
  printf '%s\n' "$empty" > "$file"
  echo "[共通の許可] $file が無かったので、空の許可を置きました (通る操作は何も増えません)"
fi

fail() {
  echo "[共通の許可] $file を配れません: $1" >&2
  echo "  直し方: このファイルには {\"permissions\":{\"allow\":[\"Bash(git fetch origin)\", ...]}} の形だけを書きます (permissions.allow のほかのキーは書けません)。" >&2
  echo "  分からなければ、ファイルを消すと、次に起こすときに空の許可から作り直します。" >&2
  exit 1
}

if command -v node >/dev/null 2>&1; then
  msg="$(node -e '
    const fs = require("fs");
    let j;
    try { j = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); } catch (e) { console.log("JSON として読めません (" + e.message + ")"); process.exit(0); }
    const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
    if (!isObj(j)) { console.log("中身が JSON のオブジェクトではありません"); process.exit(0); }
    const top = Object.keys(j).filter((k) => k !== "permissions");
    if (top.length) { console.log("permissions のほかのキーがあります: " + top.join(", ")); process.exit(0); }
    if (!isObj(j.permissions)) { console.log("permissions がオブジェクトではありません"); process.exit(0); }
    const sub = Object.keys(j.permissions).filter((k) => k !== "allow");
    if (sub.length) { console.log("permissions に allow のほかのキーがあります: " + sub.join(", ")); process.exit(0); }
    const a = j.permissions.allow;
    if (!Array.isArray(a)) { console.log("permissions.allow が配列ではありません"); process.exit(0); }
    if (a.some((x) => typeof x !== "string" || x.trim() === "")) { console.log("permissions.allow に、空でない文字でない項目があります"); process.exit(0); }
  ' "$file")"
elif command -v python3 >/dev/null 2>&1; then
  msg="$(python3 - "$file" <<'PY'
import json, sys
try:
    j = json.load(open(sys.argv[1], encoding="utf-8"))
except Exception as e:
    print(f"JSON として読めません ({e})"); sys.exit(0)
if not isinstance(j, dict):
    print("中身が JSON のオブジェクトではありません"); sys.exit(0)
top = [k for k in j if k != "permissions"]
if top:
    print("permissions のほかのキーがあります: " + ", ".join(top)); sys.exit(0)
p = j.get("permissions")
if not isinstance(p, dict):
    print("permissions がオブジェクトではありません"); sys.exit(0)
sub = [k for k in p if k != "allow"]
if sub:
    print("permissions に allow のほかのキーがあります: " + ", ".join(sub)); sys.exit(0)
a = p.get("allow")
if not isinstance(a, list):
    print("permissions.allow が配列ではありません"); sys.exit(0)
if any((not isinstance(x, str)) or x.strip() == "" for x in a):
    print("permissions.allow に、空でない文字でない項目があります"); sys.exit(0)
PY
)"
else
  # 確かめる道具が無い: 空の許可そのもの (空白は問わない) のときだけ通す
  if [ "$(tr -d ' \t\r\n' < "$file")" = "$empty" ]; then msg=""; else msg="中身を確かめる道具 (node か python3) がホストに無く、空の許可のほかは配れません"; fi
fi

[ -z "$msg" ] || fail "$msg"
