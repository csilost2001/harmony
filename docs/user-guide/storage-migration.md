# 保存の形を移す手引き

設計を git で管理して枝を分けると、別々の設計を足す・直すだけでも、1 つのファイル (`harmony.json` の設計の一覧と画面の遷移・`conventions/catalog.json`・`layout-components.json`・`screen-flow-positions.json`・`er-layout.json`・`approvals.json`・`review-comments.json`・`generation.json`・`design-check.json`・`extensions/<種類>.json`) の同じ所が両方の枝で変わり、取り込みでぶつかります。Harmony は、これらを 1 件 1 ファイルに分けた「新しい保存の形」を読み書きできます。この手引きは、いまのワークスペースを新しい形へ移す手順です。

**どこから読むか**:

| あなたのワークスペース | 読む所 | 流す命令 |
|---|---|---|
| まだ 1 度も移していない (`harmony.json` に `storageFormat` が無い) | 0 章から順に。**全部の種類を 1 回でまとめて移します** (移す回数は 1 回で済みます) | `designer__migrate_storage { "to": "split" }` (種類を省く) |
| 1 回目 (設計の一覧・規約・遷移・配置) を済ませた (`storageFormat.split` に `entity-lists` などがある) | 6 章「2 回目 (1 回目を済ませた人)」。0 章の表と 1 章・2 章は、6 章から必要な所だけを指します | 同じ命令 (種類を省くと、済んだ種類は「もう新しい形」になり、残りだけが移ります) |

どちらの人も、移すのは **1 つの命令・1 つのコミット** です。種類を選んで、何回かに分けて移すこともできます (`only` / `--only`)。

| 種類の名前 | 移すと | 仕様 |
|---|---|---|
| `entity-lists` | `harmony.json` に設計の一覧 (画面・テーブル・処理フローなど 7 種類) を持たず、各設計のファイルの `order` で並べる | [entity-lists-from-files.md](../spec/entity-lists-from-files.md) |
| `layout-components` | 独自部品を `layout-components/<id>.json` に 1 件ずつ | [layout-components.md](../spec/layout-components.md) 2.3 |
| `conventions` | 規約を `conventions/<区分>/<キー>.json` に 1 件ずつ (`@conv.<区分>.<キー>` の参照は変わらない) | [conventions-storage.md](../spec/conventions-storage.md) |
| `screen-transitions` | 画面の遷移を `screen-transitions/<遷移の id>.json` に 1 本ずつ | [diagram-layout-storage.md](../spec/diagram-layout-storage.md) |
| `screen-flow-positions` | 画面フローの配置 (画面・グループの位置・線の付け所) を `screen-flow-positions/positions/`・`transitions/` に 1 つずつ | 同上 |
| `er-layout` | ER 図の配置 (テーブルの位置・外部キーの無い関連) を `er-layout/positions/`・`logical-relations/` に 1 つずつ | 同上 |
| `approvals`・`review-comments`・`generation` (まとめの名前 `ops-records`) | 承認・レビューのコメント・生成の記録を `approvals/`・`review-comments/`・`generation/` に 1 件ずつ | [records-storage.md](../spec/records-storage.md) |
| `design-check` | 点検の抑制・独自ルールを `design-check/suppressions/`・`design-check/rules/` に 1 件ずつ | 同上 |
| `extension-steps`・`extension-field-types`・`extension-triggers`・`extension-db-operations`・`extension-response-types` (まとめの名前 `extensions`) | 拡張を `extension-entries/<種類>/<名前>.json` に 1 件ずつ (名前空間のフォルダ・`extensions/<名前空間>.v3.json` は動かない) | 同上 |

移す命令は 1 つです。AI (MCP) からは `designer__migrate_storage`、コマンドでは `npm run migrate:storage -- <ワークスペースのフォルダ>`。配布の image だけで使っているときは、コマンドは入っていないので、MCP の道具を使います。**既定は予行** (何も書かずに、何が起きるかを返す) で、実行するときだけ `apply: true` (コマンドは `--apply`) を付けます。種類を省くと全部の種類を移します (`only` / `--only` で選べます)。

## 0. 移す前に

- チームの全員が、新しい形を読める版の Harmony を使っていることを確かめる。**前の版の Harmony は、新しい形のワークスペースを開かずに断ります** (黙って読み違えはしません)。前の版と並べて使う間は、移さずに待ちます
- 編集中の画面を閉じ、保存していない変更を保存する (編集中のセッションがあると、移す命令は実行しません)
- 作業ツリーに、コミットしていない変更が無いことを確かめる (`git status`)。移す変更だけを 1 つのコミットにするためです

### 設計のファイルを直に読むアプリ・道具を、先に直す

移すと、次のファイルの中身が 1 件ずつのファイルへ動きます。**業務のアプリや自作の道具がこれらを直に読んでいると、エラーにならずに空を読み、文言や一覧が黙って消えることがあります。** 移す前に探して、新しい形も読めるように直し、その版を先に動かしてください。

| 前のファイル | 動く中身 | 動いた先 |
|---|---|---|
| `harmony.json` の `entities` | 画面・テーブル・処理フロー・ビュー・ビュー定義・シーケンス・ページレイアウトの一覧 (画面のまとまりは残る。遷移は下の行) | 各設計のファイル (名前・`order`) |
| `conventions/catalog.json` | 規約の区分 (`msg` など。版・説明などは残る) | `conventions/<区分>/<キー>.json` の `value` |
| `layout-components.json` | 独自部品 | `layout-components/<id>.json` の `component` |
| `harmony.json` の `entities.screenTransitions` | 画面の遷移 (欄は中身の無い `[]` で残る) | `screen-transitions/<遷移の id>.json` の `value` |
| `screen-flow-positions.json` | 画面・グループの位置 (`positions`)・線の付け所 (`transitions`)。欄は `{}` で残る | `screen-flow-positions/positions/<id>.json`・`screen-flow-positions/transitions/<遷移の id>.json` の `value` |
| `er-layout.json` | テーブルの位置 (`positions`)・外部キーの無い関連 (`logicalRelations`)。欄は `{}` / `[]` で残る | `er-layout/positions/<テーブルの id>.json`・`er-layout/logical-relations/<関連の id>.json` の `value` |
| `approvals.json` | 承認 (`items`。欄は `[]` で残る) | `approvals/<種類>.<id>.json` の `value` |
| `review-comments.json` | レビューのスレッド (`threads`) | `review-comments/<スレッドの id>.json` の `value` |
| `generation.json` | 生成の記録 (`outputs`)。**作り直しの判断の道具が直に読むことがある** (下の見本) | `generation/<道の後ろ>--<印>.json` の `value` (元の道は `value.path`) |
| `design-check.json` | 抑制 (`suppressions`)・独自ルール (`rules`) | `design-check/suppressions/<印>.json`・`design-check/rules/<id>.json` の `value` |
| `extensions/<種類>.json` (`steps.json`・`field-types.json` など) | 拡張の 1 件ずつ (`namespace` は残る)。`extensions/<名前空間>.v3.json`・名前空間のフォルダは動かない | `extension-entries/<種類>/<名前>.json` の `value` |

**動かないもの** (直に読んでいても、直さなくてよい):

| ファイル | 移したあと |
|---|---|
| 各設計のファイル (`screens/`・`tables/`・`process-flows/`・`views/`・`view-definitions/`・`sequences/`・`page-layouts/`) | 置き場所も名前も同じ。並びの `order` が 1 行足されるだけ (処理フローは `meta` の中) |
| `business-flows/`・`reports/`・`generic-definitions/` | 同じ |
| `catalogs/external.json` (外部のサービスの一覧) | 同じ |
| `extensions/<名前空間>.v3.json`・`extensions/<名前空間>/` (人が置く拡張) | 同じ |
| `harmony.json` の名前・説明・技術スタック・画面のまとまりなど (`meta`・`techStack`・`entities.screenGroups` ほか) | 同じ。形の印 (`storageFormat`) が足される |
| `conventions/catalog.json` の版・説明 (`version`・`description` ほか) | 同じ |

探し方 (アプリと道具のソース・ビルドの設定・CI の台本・Dockerfile を見る。リポジトリの一番上で流す):

```bash
git grep -nE 'harmony\.json|catalog\.json|layout-components\.json|screen-flow-positions\.json|er-layout\.json|screenTransitions' -- ':!*.md'
git grep -nE "conventions['\"/]|layout-components['\"/]|screen-flow-positions['\"/]|er-layout['\"/]" -- ':!*.md'      # 道を組み立てて読む所
git grep -nE 'approvals\.json|review-comments\.json|generation\.json|design-check\.json|(steps|field-types|triggers|db-operations|response-types)\.json' -- ':!*.md'   # 記録・点検の設定・拡張 (2 回目の種類)
```

読む所が見つかったら、どちらの形でも同じ中身になるようにします。規約の例 (Node.js):

```js
import fs from "node:fs";
import path from "node:path";

/** 規約を、1 つのファイルの形でも、1 件 1 ファイルの形でも、同じ { 区分: { キー: 値 } } で返す */
export function readConventions(dataDir) {
  const dir = path.join(dataDir, "conventions");
  const all = JSON.parse(fs.readFileSync(path.join(dir, "catalog.json"), "utf8"));
  for (const category of fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory())) {
    const files = fs.readdirSync(path.join(dir, category.name)).filter((f) => f.endsWith(".json"));
    const entries = files.map((f) => [decodeURIComponent(f.slice(0, -".json".length)), JSON.parse(fs.readFileSync(path.join(dir, category.name, f), "utf8"))]);
    entries.sort(([a, x], [b, y]) => x.order - y.order || (a < b ? -1 : 1));
    if (entries.length) all[decodeURIComponent(category.name)] = Object.fromEntries(entries.map(([key, file]) => [key, file.value]));
  }
  return all;
}
```

画面の遷移の例 (Node.js)。業務のアプリが、画面の移り先 (ボタンを押したらどの画面へ行くか) を `harmony.json` から作っているときは、これに置き換えます。新しい形の `harmony.json` の `screenTransitions` は `[]` なので、直さないと「遷移が 1 本も無い」と読み違えます:

```js
import fs from "node:fs";
import path from "node:path";

/** 画面の遷移を、harmony.json の形でも、1 本 1 ファイルの形でも、同じ並びの配列で返す */
export function readScreenTransitions(workspaceDir) {
  const harmony = JSON.parse(fs.readFileSync(path.join(workspaceDir, "harmony.json"), "utf8"));
  const list = harmony.entities?.screenTransitions ?? [];
  if (!harmony.storageFormat?.split?.includes("screen-transitions")) return list;
  const dir = path.join(workspaceDir, harmony.dataDir, "screen-transitions");
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith(".")) : [];
  const entries = files.map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")));
  entries.sort((x, y) => x.order - y.order || (x.value.id < y.value.id ? -1 : 1));
  // 両方の形 (取り込みで前の形の遷移が戻った) でも抜けないよう、前の形の遷移のあとに、ファイルにしかないものを足す (同じ id はファイルの値)
  const byId = new Map(entries.map((e) => [e.value.id, e.value]));
  return [...list.map((t) => byId.get(t.id) ?? t), ...entries.map((e) => e.value).filter((t) => !list.some((x) => x.id === t.id))];
}
```

生成の記録の例 (Node.js)。作り直しの判断 (設計が変わった生成物を探す) などで `generation.json` を直に読んでいるときは、これに置き換えます。新しい形の `generation.json` の `outputs` は `[]` なので、直さないと「記録が 1 件も無い (作り直すものが無い)」と読み違えます。**ファイル名から道を作らず、中の `value.path` を使います** (名前は長い道を短くしたものです):

```js
import fs from "node:fs";
import path from "node:path";

/** 生成の記録を、generation.json の形でも、1 件 1 ファイルの形でも、同じ並びの配列 (outputs) で返す */
export function readGenerationOutputs(workspaceDir) {
  const harmony = JSON.parse(fs.readFileSync(path.join(workspaceDir, "harmony.json"), "utf8"));
  const dataDir = path.join(workspaceDir, harmony.dataDir);
  const single = path.join(dataDir, "generation.json");
  const list = fs.existsSync(single) ? JSON.parse(fs.readFileSync(single, "utf8")).outputs ?? [] : [];
  if (!harmony.storageFormat?.split?.includes("generation")) return list;
  const dir = path.join(dataDir, "generation");
  const files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(".json") && !f.startsWith(".")) : [];
  const entries = files.map((f) => ({ name: f, ...JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")) }));
  entries.sort((x, y) => x.order - y.order || (x.name < y.name ? -1 : 1));
  // 両方の形 (取り込みで前の形の記録が戻った) でも抜けないよう、前の形の記録のあとに、ファイルにしかないものを足す (同じ生成物はファイルの値)
  const key = (o) => `${o.base ?? "workspace"}:${o.path}`;
  const byKey = new Map(entries.map((e) => [key(e.value), e.value]));
  return [...list.map((o) => byKey.get(key(o)) ?? o), ...entries.map((e) => e.value).filter((o) => !list.some((x) => key(x) === key(o)))];
}
```

- 承認・コメント・点検の設定・拡張を読む道具も、同じ形で読みます (`approvals/`・`review-comments/`・`design-check/suppressions/`・`design-check/rules/`・`extension-entries/<種類>/`。前の形のファイルの集まりの欄は `items`・`threads`・`suppressions`・`rules`・`steps` など)
- 画面フロー・ER 図の配置 (`screen-flow-positions.json`・`er-layout.json`) を読む道具も、同じ形で `positions/<id>.json` などを読みます。Node.js なら `scripts/lib/load-workspace.mjs` の `readCollectionFromWorkspace(<ワークスペース>, "<種類の名前>")` が、どちらの形も前の形のファイルと同じ形で返します
- 拡張の区分 (`extensionCategories`) を使っているときは、その区分のフォルダも同じ並びにできます ([conventions-storage.md](../spec/conventions-storage.md))
- アプリの image やビルドの成果物に設計のファイルを写しているときは、フォルダごと写しているかも見ます (`catalog.json` だけを写していると、1 件ずつのファイルが入りません)
- 読めなかったときに黙って空にしない: 規約が 0 件なら、起動のときに止めるか、ログに残すようにしておくと、次の変更でも気づけます
- MCP の道具 (`list_*`・`get_conventions`・`get_flow`・`get_er_layout`・`list_review_comments`・`check_generation_drift`・`get_regeneration_diff`・`list_extensions`) と `scripts/lib/load-workspace.mjs` は、どちらの形も同じに読めるので、直す必要はありません
- 直したら、写しを移して (`npm run migrate:storage -- <写しのフォルダ> --apply`)、アプリがその写しでも同じに動くことを確かめます

## 1. 予行を流して、読む

```
designer__migrate_storage  { "to": "split" }
npm run migrate:storage -- <ワークスペース>           (同じ。backend を止めて流す)
```

返り (コマンドは表示) の読み方:

| 返りの欄 | 意味 | どうする |
|---|---|---|
| `notices` | 移す前に確かめること (設計のファイルを直に読むアプリ・道具) | 上の「先に直す」が済んでいるかを見る |
| `blocked: true` / `blockers` | 移せない理由 (読めないファイル・ファイル名にできない id やキー・大文字と小文字だけ違う名前など。生成の記録は、長い道・大文字と小文字だけ違う道でも移せます)。**何も書いていません** | 書かれた設計を直してから、もう一度予行を流す |
| `results[].noop` | その種類は、もう新しい形 | 何もしない |
| `write` / `create` / `remove` | 書く・作る・消すファイル。**既定では種類ごとに先頭の 5 件だけ**で、残りは「… ほか N ファイル」の 1 行 (全部の名前は `listFiles: true`、コマンドは `--list-files`) | 数 (`fileCounts`) が多すぎないか (設計の数と合うか) を見る |
| `fileCounts` | 書く・作る・消すファイルの数 (名前の一覧を短くしたときも、全部の数) | 同上 |
| `differences` | 前の形と新しい形 (または一覧と設計のファイル) で違う値。`used` が、移したあとに残る側 | 残る側の値でよいかを見る。残らない側の値は保存前の版に残り、実行の返りの `backups` に場所が出る |
| `renumbered` (`entity-lists`) | 移すと番号 (No) が変わる設計の数 | 下の「番号が変わる理由」を読む |
| `counts` | 設計・規約の数 | 移す前の数と同じかを見る |

### 番号が変わる理由

- **設計の一覧 (`entity-lists`)**: 新しい形は番号 (No) を保存せず、並びの順に 1..N と数えます。前の形の一覧の番号に欠番・重なりがあると (設計を消した・取り込みで番号が重なった)、その後ろの番号が詰まり、設計書・画面の一覧の No が変わって見えます。**並びは変わりません**。予行の `renumbered` が、番号が変わる設計の数です
- **規約 (`conventions`)・独自部品 (`layout-components`)・画面の遷移と図の配置 (`screen-transitions`・`screen-flow-positions`・`er-layout`)・記録・点検の設定・拡張**: 番号は持ちません。並びを保つ数 (`order`) を、いまの並びの順に 0・10・20… と振ります。設計書・`get_conventions` の並びは移す前と同じです

## 2. 実行して、1 つのコミットにする

```
designer__migrate_storage  { "to": "split", "apply": true }
npm run migrate:storage -- <ワークスペース> --apply
```

- 移すあいだ、同じワークスペースへのほかの書き込み (画面の保存・ほかの AI) は、移し終わるまで待ってから、移したあとの形で書かれます (60 秒を越えると断られ、何も書かれません)
- 途中で止まっても (電源・強制終了)、設計は失いません。もう一度同じ命令を流すと、続きから移します
- 移した変更は、**ほかの直しと混ぜずに、1 つのコミットにします** (例: `git add -A && git commit -m "保存の形を移す"`)。差分は、設計のファイルに `order` の 1 行が足される・`harmony.json` から一覧が外れて印 (`storageFormat`) が付く・規約と独自部品・画面の遷移・図の配置・記録・点検の設定・拡張のファイルが 1 件ずつになり、`harmony.json` の `screenTransitions`・`screen-flow-positions.json`・`er-layout.json`・`approvals.json`・`review-comments.json`・`generation.json`・`design-check.json`・`extensions/<種類>.json` の集まりの欄が中身の無い `[]` / `{}` になる、だけです
- 記録・抑制・拡張が 1 件も無い種類は、印が付くだけで、ファイルは増えません

## 3. 開いている枝の扱い

- **開いている枝が少ないときに移します**。移す前に作った枝 (前の形) を、移したあとの `main` に取り込むと、前の形の一覧・`catalog.json` の区分が戻り、「両方の形」になります
- 両方の形のときも、読むのは止まりません (同じ設計・規約は、新しい形の値)。点検 (`check_design`) が「両方にあります」と知らせ、片付くまで保存を断ります。**取り込んだあと、移す命令 (`to: "split"`, `apply: true`) をもう一度流すと片付きます** (前の枝で足した設計・規約も残ります。違う値は `differences` に出ます)
- 開いている枝の側で先に移す必要はありません (取り込んだあとに 1 回流せば足ります)。枝の側で移したときも、同じ命令で片付きます
- 印 (`storageFormat`) の無い枝に、移した枝の 1 件ずつのファイルだけが取り込まれたとき (`design-check/` だけが入ったなど) は、前の形として読み、点検が「片付け忘れ」を知らせます。このまま移す命令を流すと、前の形のファイルの値を残して 1 件ずつのファイルを消します。消す前に予行の `differences` を見て、1 件ずつのファイルにしか無い値があれば、先に前の形へ入れるか、印のある枝を取り込みます

## 4. 戻し方

- 前の形へ戻すときは `to: "single"` (コマンドは `--to single`) で流します。予行・実行・止まったときの扱いは同じです
- **種類を選ばずに (`only` を省いて) 戻すと、全部の種類が前の形に戻ります**。独自部品がもう新しい形 (`layout-components/`) のワークスペース (独自部品は、新しく作ったワークスペースでは、はじめから新しい形です) で種類を選ばずに戻すと、独自部品も `layout-components.json` に戻ります。1 つの種類だけを戻すときは、`only` で選びます:

  ```
  designer__migrate_storage  { "to": "single", "only": ["conventions"], "apply": true }
  npm run migrate:storage -- <ワークスペース> --to single --only conventions --apply
  ```

  戻したくない種類があるときは、予行の `results` に出る種類 (と `noop` でないもの) を見てから、`only` で戻す種類だけを並べます
- 前の形 → 新しい形 → 前の形 で、`harmony.json`・`conventions/catalog.json`・設計のファイルは 1 文字も元と変わりません (一覧と設計のファイルが食い違っていたワークスペースは、食い違いを直した分だけ変わります。`differences` に出ます)。独自部品だけは、部品の中の欄の並びが決まった並びにそろうことがあります (中身は同じ。ふつうの保存でも起きる、書き方をそろえる仕組みの分)。無かったファイルは、戻しても作りません
- 移した直後なら、`git revert` で移したコミットを戻してもかまいません (移したあとに足した設計があるときは、`to: "single"` で戻します)

## 5. 移したあとに確かめること

1. `designer__check_design` (か `npm run check:design -- <ワークスペース>`) で、区分「設計の一覧の保存」「規約の保存」「独自部品の保存」「画面の遷移・図の配置の保存」「運用の記録の保存」「点検の設定の保存」「拡張の保存」の指摘が 0 件
2. 画面の一覧・処理フロー一覧・規約カタログ・設計書で、設計と規約の数と並びが移す前と同じ (予行の `counts` と比べる)
3. 規約カタログで 1 件を直して保存し、`git status` で変わったのがその規約のファイル 1 つだけ。画面フローで箱を 1 つ動かして保存し、変わったのがその画面の位置のファイル 1 つだけ。設計の分析の要確認で 1 件を抑制し、増えたのが `design-check/suppressions/` のファイル 1 つだけ
4. `harmony.json` の `storageFormat.split` に、移した種類の名前がある
5. 前の版の Harmony を使う人がいれば、その人に新しい版へ上げてもらう (前の版は、このワークスペースを開かずに断ります)

## 6. 2 回目 (1 回目を済ませた人)

1 回目 (設計の一覧・独自部品・規約・画面の遷移・図の配置) を済ませたワークスペースに、運用の記録 (承認・レビューのコメント・生成の記録)・点検の設定 (抑制・独自ルール)・拡張を足して移します。手順は 1 回目と同じで、確かめることが少なくなります。

1. **移す前に** (0 章): チームの全員が、この版の Harmony を使っていることを確かめる (前の版は、移したワークスペースを開かずに断ります)。編集中の画面を閉じ、`git status` が空であること
2. **直に読む道具を直す** (0 章の表の下の 5 行): 生成の記録 (`generation.json`) を直に読む道具 (作り直しの判断・生成物の一覧など) があれば、0 章の「生成の記録の例」に置き換えます。承認・コメント・点検の設定・拡張のファイルを直に読む道具も同じです。探し方は 0 章の 3 つ目の `git grep`
3. **予行を流す**: `designer__migrate_storage { "to": "split" }` (種類を省く)。返りの `results` で、1 回目の種類が `noop: true` (もう新しい形)、この回の種類 (`approvals`・`review-comments`・`generation`・`design-check`・`extension-*`) だけに `write` があることを見ます。種類を選ぶときは `{ "to": "split", "only": ["ops-records", "design-check", "extensions"] }` (コマンドは `--only ops-records,design-check,extensions`)
4. **実行して、1 つのコミットにする** (2 章): `apply: true` を付けて流し、`git add -A && git commit -m "保存の形を移す (2 回目)"`
5. **開いている枝** (3 章): 1 回目と同じです。取り込んで「両方の形」になったら、同じ命令をもう一度流すと片付きます
6. **確かめる** (5 章): 区分「運用の記録の保存」「点検の設定の保存」「拡張の保存」の指摘が 0 件。連携と運用の画面の承認・レビューのコメント・生成の管理と、設計の分析の要確認 (抑制) とルール、拡張の画面の数が、移す前と同じ

戻すときは、この回の種類だけを選んで戻します (種類を省くと、1 回目の種類も前の形に戻ります。4 章):

```
designer__migrate_storage  { "to": "single", "only": ["ops-records", "design-check", "extensions"], "apply": true }
```
