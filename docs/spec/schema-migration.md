---
description: "スキーマの版の移行の枠組み (予行・世代・冪等)"
status: current
category: schema
---

# スキーマの版の移行

スキーマの版 (`harmony.json` の `schemaVersion`) が上がったとき、既存の設計データ (JSON) を新しい版へ書き換える枠組み。

> スキーマそのもの (`schemas/v3/*.json`) を変えるかどうかは、[schema-governance.md](schema-governance.md) の手順で決める (AI が決め、決めた理由と選ばなかった案を PR と仕様書に書く。AGENTS.md の 1・[0011](../decisions/0011-schema-decisions-by-ai.md))。この枠組みは、決めた版の変更を既存データへ反映する道具で、何を移行するかは決めない。リリース前は後方互換を持たない方針のため、**登録された移行はいまは空** (最新の版 v3 では「移行は不要」と返る)。

## 使い方

- コマンド: `npm run migrate:schema -- <workspace-dir> [--apply]` (既定は予行。書かずに、書き換わるファイルと変わる項目を表示する)
- AI (MCP): `designer__migrate_schema` (`apply: true` で実行。編集中のセッションがあるときは実行できない)
- 書き換える前の内容は、保存と同じ世代 ([file-backup.md](file-backup.md)) に残るので、戻せる
- 移行は冪等にする。各設計を先に書き、最後に `harmony.json` の `schemaVersion` を上げるので、途中で止まっても、もう一度実行できる
- **読めないファイルがあるとき、apply は実行しない** (版を上げると、そのファイルは旧版のまま、あとから移行されなくなるため)。予行は、飛ばしたファイルを知らせる
- 対象は、設計の実体 (画面・テーブル・処理フロー・シーケンス・ビュー・ビュー定義・ページレイアウト) のほか、業務フロー・帳票・画面項目 (`screen-items`)・汎用定義・規約 (`conventions/catalog.json` と、1 件 1 ファイル `conventions/<区分>/<キー>.json`。#1830)・独自部品 (1 つのファイル `layout-components.json` と、1 件 1 ファイル `layout-components/<id>.json`。#1801)・`harmony.json`・上のどれにも当たらない JSON (画面フローの座標・ER 図の配置・拡張・カタログ・旧デザイン。隠しフォルダを除く)。`targets` で種類を絞れる (`businessFlow` / `report` / `screenItems` / `genericDefinition` / `conventions` / `conventionEntry` (規約 1 件のファイル。中身は `{ order, value }`) / `collectionEntry` (画面の遷移・画面フローの配置・ER 図の配置・運用の記録・点検の設定・拡張の 1 件のファイル。中身は `{ order, value }`。#1831・#1832) / `layoutComponents` (1 つのファイル) / `layoutComponent` (1 件 1 ファイル。中身は `{ version, order, component }`) / `other` / `project`)
- コマンドの `--apply` は、backend が動いているあいだは拒否する (編集中の画面が古い内容で上書きして、移行を巻き戻さないため。確かめた上で実行するなら `--even-if-running`)。MCP の `designer__migrate_schema` は、編集中のセッションが無いことを確かめてから実行する

## 移行を足すとき

`backend/src/schemaMigration.ts` の `MIGRATIONS` に、次を足す (スキーマの版を上げる変更と同じ PR で)。

```ts
{
  id: "v3-to-v4/rename-name",         // 一意の名前
  from: "v3", to: "v4",
  description: "name → title",
  targets: ["table"],                 // 省略時はすべての種類。"project" は harmony.json
  migrate(data, { target, id }) { ... return 新しい値 },   // 渡された値は書き換えない
}
```

版は順にたどる (v3 → v4 → v5)。途中の版が欠けていると、実行せずに止まる。あわせて `LATEST_SCHEMA_VERSION` を上げる。テスト (`hardening.test.ts` の「スキーマの版の移行の枠組み」) の例を参考にする。

## 保存の形の印 (#1828)

設計のファイルの分け方 (保存の形) が変わったワークスペースを、前の版の Harmony が黙って読み違えない (一覧が空に見える・古い形のファイルを作る) ための印。判定は `shared/src/workspaceFormat.ts` の `checkWorkspaceFormat` の 1 か所で、画面・MCP・コマンドのどれもそれを使う。

### 印の形

`harmony.json` のいちばん外の `storageFormat` (`schemas/v3/harmony.v3.schema.json`)。

```json
"storageFormat": { "version": 2, "split": ["registry", "conventions"], "writtenBy": "1.1.0" }
```

| 欄 | 意味 |
|---|---|
| `version` (必須・1 以上の整数) | 保存の形の数。**印が無ければ 1** (いまの形: 設計の一覧を `harmony.json` に持つ形) |
| `split` (任意・種類の名前の配列) | 1 件 1 ファイルに分けた種類の名前 (例: 一覧 `registry`・規約 `conventions`)。無ければ分けた種類なし。同じ名前が 2 回あっても 1 つとして読む |
| `writtenBy` (任意) | その保存の形へ移した Harmony の版 (移す命令は文字で書く)。前の版が断るときの文に入れる (「Harmony 1.1.0 で書かれたもの」。先頭 40 字)。**人に見せるだけで、判定に使わない** (型・長さも問わない。文字でなければ見せない。スキーマも制限しない)。移す命令が 1 回書き、**保存のたびには書き換えない** (差分にしない) |

**数だけでなく、分けた種類の名前を持つ理由**: 分ける種類は、この後の課題で 1 つずつ増え、移す命令は種類を選べる (報告書の 8 章)。数だけだと、一覧の分けは読めるが規約の分けは読めない途中の版が、規約を分けたワークスペースを「知っている版」とみて読み違える。種類の名前で持てば、読む側は自分の知らない分け方を名前で見分けて断れる。

この版は、保存の形 1 と分けた種類 `entity-lists` (設計の一覧を `harmony.json` に持たず、各設計のファイルから作る形。[entity-lists-from-files.md](entity-lists-from-files.md)。#1829)・`conventions` (規約を 1 件 1 ファイル `conventions/<区分>/<キー>.json` で持つ形。[conventions-storage.md](conventions-storage.md)。#1830)・`screen-transitions`・`screen-flow-positions`・`er-layout` (画面の遷移・画面フローの配置・ER 図の配置を 1 件 1 ファイルで持つ形。[diagram-layout-storage.md](diagram-layout-storage.md)。#1831)・`approvals`・`review-comments`・`generation`・`design-check`・`extension-steps`・`extension-field-types`・`extension-triggers`・`extension-db-operations`・`extension-response-types` (運用の記録・点検の設定・拡張を 1 件 1 ファイルで持つ形。[records-storage.md](records-storage.md)。#1832) を知っている。印を書くのは、保存の形を移す命令 (`designer__migrate_storage` / `npm run migrate:storage`) だけで、ふつうの保存では印を書き換えない (渡された印は使わず、いまのファイルの印を残す)。新しく作るワークスペースには書かない (印が無い = 1・分けた種類なし。この組の課題がそろうまで、新しいワークスペースの既定の形は変えない)。すでに入っている独自部品の 1 件 1 ファイルの形 (`layout-components/`。#1801) には印が無く、**そのまま読む** (印を後から求めて、いまのワークスペースを断るようにはしない)。

### この版が断るもの

| 場合 | 断りの code (`checkWorkspaceFormat`) |
|---|---|
| `storageFormat.version` が、この版の読める数 (`SUPPORTED_STORAGE_FORMAT`。いまは 1) より大きい | `storage-format-newer` |
| `storageFormat.split` に、この版の知らない名前 (`KNOWN_STORAGE_SPLITS`。いまは `entity-lists`・`conventions`・`screen-transitions`・`screen-flow-positions`・`er-layout`) が 1 つでもある。文に、知らない名前を出す | `storage-format-unknown-split` |
| 形が違う: `storageFormat` がオブジェクトでない・`version` が 1 以上の整数でない・`split` が文字の配列でない・知らない欄がある (読めない印は、新しい形かもしれないので読まない) | `storage-format-unreadable` |
| `schemaVersion` が `vN` の形で、この版の知っている版より新しい (知っている版 = 移行の枠組みの最新の版 `LATEST_SCHEMA_VERSION`。shared の `SUPPORTED_SCHEMA_VERSION` と同じ `v3`。移行を、より新しい版を最新として流したときは、その版まで知っているとみなす) | `schema-version-newer` |

判定の順は、形 → `version` → `split` → `schemaVersion`。スキーマ (`harmony.v3.schema.json`) の `storageFormat` の制限は、この「形が違う」の決まりと同じにそろえる (判定が通した印を、画面・MCP の開く道のスキーマの検証が断ると、入口で食い違う。試験 `backend/src/workspaceFormatGuard.test.ts` が見張る)。断る文は、何が新しいか (保存の形の数・知らない分け方の名前・スキーマの版)・どの版で書かれたか (`writtenBy`。無ければ「この版より新しい Harmony」)・この Harmony の版と読める数・**1 文字も書いていないこと**・どうすればよいか (Harmony を新しくするか、新しい版の Harmony の「前の形へ戻す」命令 `--to single` で前の形へ戻す) を入れる。

### どこで断るか

読む前・書く前に断り、ファイルを 1 文字も変えない。

| 入口 | 断る所 |
|---|---|
| 画面でフォルダを選んで開く・最近開いた一覧から開く・URL (`/w/:wsId`) で直接開く | `workspace.open` (`inspectWorkspacePath` が、スキーマの検証より先に `invalid` と `unsupportedFormat` を返す)。フォルダを選ぶ窓は「harmony.json が不正」ではなく「新しい形で書かれていて、この版では開けない (何も書き換えていない)」と出し、開くボタンを出さない。最近開いた一覧は断りの文をそのまま出す。URL で開いたときは選択画面へ戻し、そこに断りの文を出す (通知の履歴にも残す)。サンプルの「続きから開く」など inspect を通らない道も、作業先にする前 (`activateWorkspace`) で断る。試験: `frontend/e2e/workspace-format-unsupported.spec.ts` |
| MCP の `designer__workspace_open` / `designer__workspace_inspect` | 同じ inspect |
| MCP の接続の URL (`/mcp?workspace=`) | 作業先を決めるとき (`resolveWorkspacePin`)。その接続の呼び出しは、すべて `WORKSPACE_UNAVAILABLE` で断る |
| 起動時の「最後に開いたワークスペース」の復元 | inspect が ready でないので、復元しない |
| 固定モード (`DESIGNER_DATA_DIR`) | 起動の時点で、文を出して起動しない |
| コマンド (点検 `check:design`・書き出し `export:*`) | `scripts/lib/load-workspace.mjs` が `harmony.json` を読んだ直後に、文を出して終了コード 2 で止まる |
| コマンド (移行 `migrate:schema`・保存の形を移す `migrate:storage` (`migrate:layout-components` を含む)・形をそろえる `format:design`) と、同じ MCP の道具 | 各関数の最初 (`migrateWorkspace` の頭・`resolveDataRoot`) |
| backend のほぼすべての読み書き | `resolveDataRoot` (`storageCore.ts`) が、データフォルダを決める前に断る |
| backend の試験 | `backend/src/workspaceFormatGuard.test.ts` (上のすべての入口と、開いているあいだの変化。ファイルが 1 文字も変わらないことを、隠しフォルダも含めて比べる) |
| 書き込み | `writeJSON` の直前の検査 (`workspaceFormatWriteGuard`)。書く先のファイルを含むワークスペースの、いまディスクにある `harmony.json` を見る。`harmony.json` を書くときは、書く中身に読めない印があっても断る。途中で止まった操作の巻き戻し (`.harmony-journal`) もしない |

### 開いているあいだに印が変わったとき

git の取り込みなどで、開いているワークスペースの `harmony.json` の印が、この版の知らないものに変わったとき:

- **次の保存を断る** (上の書く前の検査は、毎回ディスクの `harmony.json` を見る。状態 (大きさ + 更新時刻) が変われば読み直す)。画面には、保存の失敗として同じ文が出る
- **書いている最中に印が付いても、印を消さない**: `writeJSON` は、書き始める前のほか、一時ファイルを書いたあと・置き換え (rename) の直前にも確かめる。本物の backend で、3 つの接続が書き続ける最中に外で印を付けて試したとき、確かめが書き始める前だけだと、`harmony.json` を古い中身で置き換えて印を消すことがあった (そのあとは印が無いので書き込みが続く)。置き換えの直前にも確かめるようにしてからは、試した回で印は消えず、印のあとはファイルが 1 文字も変わらない。ただし、ファイルの置き換えを外の書き込みと不可分にはできない (最後の確かめと置き換えのあいだのすきまは残る)。そのため、印を書く「移す命令」は、今の移行の命令 (`migrate:schema` の `--apply`) と同じく、backend が動いているあいだは書かない
- **画面に知らせる**: ファイルの監視 ([external-change-detection.md](external-change-detection.md)) が、ワークスペースの根の `harmony.json` も見張り、印が読めない形に変わったら `workspaceFormatUnsupported { message, code }` を、そのワークスペースを開いている画面へ 1 回送る。画面は失敗の通知 (通知の履歴にも残る) で知らせる
- **AI に知らせる**: MCP の道具 (ワークスペースの管理の道具を除く) と `harmony://project/…` の資料は、呼ばれるたびに印を確かめ、`WORKSPACE_FORMAT_UNSUPPORTED` の code つきの文で断る (MCP は押し出しの通知をしない。[0007](../decisions/0007-mcp-stateless.md))

### 後の版がいつ印を上げるか

- 保存の形を変える版 (設計のファイルを 1 件ずつに分ける変更。[設計のファイルの分け方の報告書](../reports/design-file-layout-2026-12.md) の 8 章) は、種類を 1 つ分けるたびに、その種類の名前を `KNOWN_STORAGE_SPLITS` に足し (読めるようにする)、**移す命令 (`--apply`) が、その種類の新しい形のファイルを全部書いて読み直し、前と同じ中身だと確かめた最後に** `storageFormat.split` にその名前を足す (途中で止まったら印は変わらず、前の版でも読める)。`version` は、分け方の名前で表せない変わり方 (読み方の決まりそのものが変わる) のときだけ上げ、あわせて `SUPPORTED_STORAGE_FORMAT` を上げる
- 移す命令が種類を選んで移すので、`split` の中身はワークスペースごとに違ってよい (分けた種類だけが入る)。前の版は、自分の知らない名前が 1 つでもあれば断る
- `storageFormat` に欄を足すと、前の版は「形が違う」として断る。足すのは、前の版が断ってよい変わり方のときだけにする
- 新しく作るワークスペースを新しい形で作るなら、作るときに印を書く
- 前の形へ戻す命令 (`--to single`) は、前の形に戻し終えてから、戻した種類の名前を `split` から消す (空になれば印ごと消してよい)
- 印を上げる版は、この仕組みの入った版 (この章が入った版) が使う側に行き渡ってから出す。それより前の版は、印を知らない (下の「仕組みが入る前の版」)
- スキーマの版 (`schemaVersion`) を上げるときも同じ: この版は `v3` より新しい `vN` を断る

### 仕組みが入る前の版の動き

この仕組みが入る前の版 (2026-12-25 の main) で、新しい形のワークスペースを開いて確かめた (同梱のサンプルの複製から、`harmony.json` の 7 種類の一覧を外して新しい形を真似た):

| 新しい形の `harmony.json` | 画面・MCP で開く | コマンド (点検・書き出し) | 移行・形をそろえる (予行) | 固定モード |
|---|---|---|---|---|
| 印なし (一覧を外しただけ。ほかの欄はいまのまま) | **開ける**。画面の一覧は空 (0 件) に見え、テーブルなどはファイルから足して見える | 黙って読む | 予行が通る (`format:design` は全部のファイルを書き換える予定を出す) | 開く |
| `storageFormat` あり | スキーマの検証で断る (`additionalProperties` の文。新しい形だとは分からない) | 黙って読む | 予行が通る | 開く (起動時はファイルがあるかだけを見る) |
| `schemaVersion: "v4"` | スキーマの検証で断る (`enum` の文) | 黙って読む | 移行は「v4 から v3 への移行が登録されていません」で止まる。形をそろえるは通る | 開く |

このため、新しい形へ移す版は、印 (`storageFormat`) を必ず書き、この仕組みの入った版が行き渡ってから出す。印のある新しい形は、仕組みの入る前の版でも、画面・MCP からはスキーマの検証で開けない (文は分かりにくい) が、コマンドと固定モードは読んでしまう。
