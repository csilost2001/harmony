# CLAUDE.md

Claude Code 向けの補足。プロジェクト共通のルールは [AGENTS.md](./AGENTS.md) にある (Codex CLI 等も同じファイルを読む)。

@AGENTS.md

---

## Claude Code 固有の事項

### MCP 接続

- `.mcp.json` の URL エントリで backend (`http://localhost:5179/mcp`) に接続する。backend が `npm run backend` で起動済みであることが前提 (自動起動しない)
- Dev Containers 内でも同じ URL で接続できる (`localhost` = container 自身)
- ブラウザ確認用 MCP (Playwright / chrome-devtools) は既定で headless を使う。利用者が「画面を見たい」と言った時だけ `*-headed` を使う。詳細: [docs/conventions/docs-site-and-browser-smoke.md](docs/conventions/docs-site-and-browser-smoke.md)
- MCP 用ブラウザが未インストールで使えない場合は、`npm run ui:shots` / `npm run ui:audit` (frontend の Playwright を直接使う) で代替できる

### 開発環境

推奨は Dev Containers (`.devcontainer/`)、WSL2 native も可。手順: [README.md](README.md) / [docs/setup/dev-containers.md](docs/setup/dev-containers.md) / [docs/setup/wsl2-native.md](docs/setup/wsl2-native.md)

### Skills (`ai-skills/<name>/SKILL.md` が正本、`.claude/skills/` は symlink)

| コマンド | 用途 |
|---|---|
| `/issues <N>` | ISSUE を実装から PR まで完遂 |
| `/issues-cdx <N>` | ISSUE を Opus 直接実装 + Codex CLI の反復レビューで完遂 (設計判断を先に確定し、user 不在中も自律実行) |
| `/review-pr <N>` / `/review-issue <N>` | PR の独立レビュー / ISSUE 単位の網羅性監査 |
| `/create-flow` / `/review-flow <flowId>` | 処理フロー JSON の作成 / 実行セマンティクスのレビュー |
| `/generate-code` / `/generate-tests` | 設計書からのコード生成 / テスト生成 |
| `/import-md <dir>` | Markdown 設計書を Harmony JSON に変換 |
| `/rename-screen-ids` | 画面項目 ID の再命名 |
| `/document-ui [<screen>]` | UI 操作リファレンスの自動生成 |
| `/test-strategy` | テスト実装時の方針 (自動起動) |
| `/html-qa [<topic>]` | AI からの説明・質問を、ブラウザで答える HTML にする (JSON をハブへ送り、ハブが HTML にする。ハブは csilost2001/html-qa のコンテナ。画面の「AI に送る」で AI が自動で受け取る。版を重ねて継続。質問が多いときは自動起動) |
| `/release-review` | リリース前の自律レビュー |
| `/publish-dev-image <ver>` | Dev Container base image の公開 (maintainer 専用) |
| `/publish-harmony-image <ver>` | Harmony 本体の配布用 Docker image の build / smoke / ghcr push (maintainer 専用、host の WSL2 / Linux で実行) |

### Memory

- 自動メモリは `~/.claude/projects/<encoded-path>/memory/` (マシン単位、git 管理外)。`MEMORY.md` が索引
- クラウド版 Claude Code ではセッションごとに消える。複数セッションで共有すべき知見は AGENTS.md / docs/ に commit する

### クラウド版 Claude Code の push 制限

クラウド版は git proxy が push 先ブランチを制限する。push できるのは自セッションの designated branch (`claude/<...>`) と `feat/test-push-*` だけ。他のブランチへの push は HTTP 403 になる。統合ブランチに積みたい場合は `git push origin <local>:feat/test-push-<issue>-<topic>` で staging し、後続セッションか利用者が本来のブランチへ反映する。ローカル CLI 版にこの制限は無い。

### Codex plugin

実装委譲は `Agent(subagent_type="codex:codex-rescue")`、レビューは `/codex:review` / `/codex:adversarial-review`。設定は `.codex/config.toml`。

### マージ

検査がそろった PR は、利用者に承認を求めずにマージする (AGENTS.md の 6。下の「html-qa の決まり」の欄の「マージも聞く」より優先する。マージ以外の同意の扱いは、その欄のまま)。

### harbor から頼まれた作業

harbor から頼まれた作業のセッションは、harbor の聞く口が入ったら、判断の問いを harbor に出す。それまでは今どおり (html-qa)。同意の要る操作 (push・削除・設定の変更など) は、これまでどおり html-qa の承認で聞く (利用者の決定: tsunagi の議題 harbor-approvals v1 の ask-place・approve-place、2026-12-10)。

harbor の CLI とスキルは `.claude/skills/harbor/` (実体のフォルダ。ほかのスキルのような `ai-skills/` への symlink ではない。harbor 側の `cli/install.mjs` が写すもので、ここでは手で直さない。版を上げるときは `node <harbor>/cli/install.mjs .` で入れ直して PR にする)。harbor が開いたカードのセッションは `node .claude/skills/harbor/harbor.mjs show` / `report …` で使う。窓口とトークンは `.tmp/harbor/.client.json` (git に入らない)。

<!-- html-qa:begin (html-qa が入れた欄。init・update・note で書き換わる。直すなら欄の外に書く) -->
## html-qa の決まり

このプロジェクトは html-qa (AI から人への説明・質問・報告を、ブラウザで読んで答える HTML にする) を使う。手順は `ai-skills/html-qa/SKILL.md`。

- **利用者にコマンドの実行を頼まない。** ハブへの接続 (`node ai-skills/html-qa/html-qa.mjs pair`) のように承認で守られている操作は、AI が実行する。出たコードと、ハブの画面の URL を利用者に見せ、「承認」のボタンだけ押してもらう。承認そのものは AI が押さない
- 報告の「あなたの操作が要ること」には、承認と、画面での選択だけを書く。コマンドを並べて頼まない。AI が実行しない操作 (sudo・管理者の操作・ハブのコンテナの起動) を頼むときは、理由を添える
- **html-qa の問題は、利用者に聞く前に、まずログを読む。** ログを読むのは AI の役目 (`node ai-skills/html-qa/html-qa.mjs log 300`。絞り込みは `--q WARN` など)。分類と調べ方は SKILL.md の「問題が起きたとき」
- **利用者に文字を打たせない。** 決めてほしいこと・確かめたいことは、チャットで聞かず、選択肢 (勧める案に印) を並べた質問を html-qa に出して、ボタンで答えてもらう。チャットには、短い報告と議題の URL だけを書く。「よければ OK と言ってください」のように、チャットの一言を求めない。これは harbor の無いプロジェクトの形。harbor から頼まれた作業のセッションは、html-qa でなく harbor (`report ask`) に聞く (`report ask` が使えないときは html-qa)
- **同意が要る操作 (push・マージ・削除・設定の変更など) は、harbor のあるプロジェクト (`.claude/skills/harbor/harbor.mjs` がある) では、harbor の許可の画面で聞く。** `permit ask` (`--project`・`--action`・`--scope`・`--change`・`--benefit`・`--risk`・`--undo` と、本人確認を必ず求める `--guarded`) で頼み、許可の知らせが届いたら、実行の直前に `permit show <番号> --scope "<これから実行する範囲>" --use` が通ること (範囲が一致・本人確認つき・未使用) を確かめて実行し、`permit result` で結果を書き戻す。ただし、承認の許しのフック (`.claude/settings.json` に `html-qa.mjs grant-hook`) が入っているプロジェクトで、窓口が Bash の命令を 1 つ実行する許可は、`--scope` を命令の全文 (400 文字まで) にし、`--use` を打たずに、そのとおりの形で実行する (承認の許しのフックが実行の直前に harbor に聞いて 1 回だけ使う。`--use` を先に打つと使い切る)。フックが無いプロジェクト・Bash 以外の操作・範囲が命令の全文でない許可は、`--use` で確かめてから実行する。フックが通さず確認になったときは、`permit show <番号> --scope "<命令>" --use` で確かめてから実行する。範囲が変わったら聞き直す。チャットで再確認しない。`permit ask` を出せない会話 (作業の担当など) は、harbor の手順書 (`.claude/skills/harbor/SKILL.md`) に従う
- **harbor の無いプロジェクトでは、同意も html-qa で聞く。** 何を・どの範囲に (ブランチ名と先頭のコミットなど) を書いた承認の質問 (`approve`) を出し、「進めてよい」の回答が届いたら、チャットで再確認せずに実行する。同意は、その範囲に 1 回だけ (範囲が変わったら聞き直す)。harbor のあるプロジェクトでは、この形は harbor が動いていない (`permit` の命令が届かない) ときの予備にだけ使う (harbor で断られた・通らなかった操作を、こちらで聞き直さない)
- 同意として扱わないもの: 自由記述のコメントや受信箱の文から読み取っただけの同意・聞いた範囲の外の操作・使用済みの許可・html-qa の回答では、頭の「経路」が「暗号化あり」でないもの
<!-- html-qa:end -->
