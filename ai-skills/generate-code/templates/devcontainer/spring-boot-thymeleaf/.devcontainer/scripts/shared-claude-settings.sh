#!/usr/bin/env bash
# 全部の開発コンテナで共通に使う Claude Code の許可 (permissions.allow だけ) を、1 か所から配る (#1597)。
#
# 開発コンテナの initializeCommand から、ホストで動く (コンテナを起こす前)。
#   正本: ~/.agent-containers/.shared/claude/managed-settings.json (git には入れない。同じ PC の中だけ)
#   配り先: 各コンテナの /etc/claude-code/managed-settings.json (読み取り専用で差し込む。Claude Code の組織の管理設定の置き場)
#   正本の場所は $HOME だけで決める (差し込みの devcontainer.json・compose.yml と同じ。別の場所を確かめて、差し込む方を確かめ損ねないため)
#
# すること:
#   1. 正本が無ければ、空の許可 {"permissions":{"allow":[]}} を置く (差し込みの元が無いとコンテナが起動しないため)
#   2. 中身を確かめる。次のときは止める (終了コード 1。コンテナは起動しない)
#      - permissions.allow (空でない文字の配列) のほかのキーがある。同じキーが 2 回ある
#        (この場所の設定は組織の方針として扱われ、プロジェクト側から上書きできない。deny やほかの設定が混ざると、全部のコンテナで解除できなくなる)
#      - JSON が壊れている (Claude Code は、この場所の JSON が壊れていると起動を拒む。壊れたまま配らない)
#      - 正本がふつうのファイルでない (フォルダ・シンボリックリンク。正本は 1 か所に保つ)
#   確かめは node か python3 で行い、通ったときに OK と出したときだけ通す (確かめ役が何も出さずに終わっても、通さない)。
#   どちらも無いホストでは、空の許可そのものの中身のときだけ通す
#
# 正本を書き換えたら: 起動中のコンテナにも、その場で書き換わる編集ならすぐ届く。書き損じると、全部のコンテナで Claude Code が起動しなくなるので、
# 書き換えたら、まずこのスクリプトを手で流して確かめる (bash .devcontainer/scripts/shared-claude-settings.sh)。
#
# 共有の PC など、配らないときは: devcontainer.json の initializeCommand からこのスクリプトの呼び出しを外し、
# 差し込み (Harmony は devcontainer.json の mounts、生成するアプリの雛形は compose.yml の volumes) を消す。
set -euo pipefail

dir="$HOME/.agent-containers/.shared/claude"
file="$dir/managed-settings.json"
empty='{"permissions":{"allow":[]}}'

fail() {
  echo "[共通の許可] $file を配れません: $1" >&2
  echo "  直し方: このファイルには {\"permissions\":{\"allow\":[\"Bash(git fetch origin)\", ...]}} の形だけを書きます (permissions.allow のほかのキーは書けません)。" >&2
  echo "  分からなければ、ファイルを消すと、次に起こすときに空の許可から作り直します。" >&2
  exit 1
}

mkdir -p "$dir"
if [ -L "$file" ]; then fail "シンボリックリンクです (正本は 1 か所に置きます。リンクを消して、ふつうのファイルにしてください)"; fi
if [ -e "$file" ] && [ ! -f "$file" ]; then
  fail "ふつうのファイルではありません (フォルダなど。差し込みの元が無いまま compose を直に起こすと、docker が root 持ちのフォルダを作ることがあります。sudo rm -r \"$file\" で消してから、もう一度起こしてください)"
fi
if [ ! -e "$file" ]; then
  printf '%s\n' "$empty" > "$file"
  echo "[共通の許可] $file が無かったので、空の許可を置きました (通る操作は何も増えません)"
fi

# node の確かめ: 通れば OK、通らなければ理由を 1 行出す。重複したキーは、JSON.parse では後の値が勝って見えなくなるので、
# 生の文の "permissions": と "allow": の数で見る (文字の中の \"allow\": は引用符が逃がされているので数えない)
NODE_CHECK='
const fs = require("fs");
const raw = fs.readFileSync(process.argv[1], "utf8");
let j;
try { j = JSON.parse(raw); } catch (e) { console.log("JSON として読めません (" + e.message + ")"); process.exit(0); }
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const say = (m) => { console.log(m); process.exit(0); };
if (!isObj(j)) say("中身が JSON のオブジェクトではありません");
const top = Object.keys(j).filter((k) => k !== "permissions");
if (top.length) say("permissions のほかのキーがあります: " + top.join(", "));
if (!isObj(j.permissions)) say("permissions がオブジェクトではありません");
const sub = Object.keys(j.permissions).filter((k) => k !== "allow");
if (sub.length) say("permissions に allow のほかのキーがあります: " + sub.join(", "));
const a = j.permissions.allow;
if (!Array.isArray(a)) say("permissions.allow が配列ではありません");
if (a.some((x) => typeof x !== "string" || x.trim() === "")) say("permissions.allow に、空でない文字でない項目があります");
const count = (re) => (raw.match(re) || []).length;
if (count(/"permissions"\s*:/g) !== 1 || count(/"allow"\s*:/g) !== 1) say("同じキーが 2 回書かれています (後の値だけが効くとは限りません)");
console.log("OK");
'

# python3 の確かめ: 同じ決まり。重複したキーは object_pairs_hook で見る
PY_CHECK='
import json, sys
def pairs(ps):
    keys = [k for k, _ in ps]
    if len(keys) != len(set(keys)):
        raise ValueError("DUP")
    return dict(ps)
def say(m):
    print(m); sys.exit(0)
try:
    j = json.load(open(sys.argv[1], encoding="utf-8"), object_pairs_hook=pairs)
except ValueError as e:
    if str(e) == "DUP": say("同じキーが 2 回書かれています (後の値だけが効くとは限りません)")
    say("JSON として読めません (" + str(e) + ")")
except Exception as e:
    say("JSON として読めません (" + str(e) + ")")
if not isinstance(j, dict): say("中身が JSON のオブジェクトではありません")
top = [k for k in j if k != "permissions"]
if top: say("permissions のほかのキーがあります: " + ", ".join(top))
p = j.get("permissions")
if not isinstance(p, dict): say("permissions がオブジェクトではありません")
sub = [k for k in p if k != "allow"]
if sub: say("permissions に allow のほかのキーがあります: " + ", ".join(sub))
a = p.get("allow")
if not isinstance(a, list): say("permissions.allow が配列ではありません")
if any((not isinstance(x, str)) or x.strip() == "" for x in a): say("permissions.allow に、空でない文字でない項目があります")
print("OK")
'

if command -v node >/dev/null 2>&1; then
  msg="$(node -e "$NODE_CHECK" "$file")" || fail "確かめ (node) が途中で止まりました"
elif command -v python3 >/dev/null 2>&1; then
  msg="$(python3 -c "$PY_CHECK" "$file")" || fail "確かめ (python3) が途中で止まりました"
else
  # 確かめる道具が無い: 空の許可そのもの (空白は問わない) のときだけ通す
  if [ "$(tr -d ' \t\r\n' < "$file")" = "$empty" ]; then msg="OK"; else msg="中身を確かめる道具 (node か python3) がホストに無く、空の許可のほかは配れません"; fi
fi

[ "$msg" = "OK" ] || fail "${msg:-確かめ役が何も答えませんでした}"
