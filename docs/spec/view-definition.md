---
description: "ViewDefinition (画面 一覧 UI 表示定義) — 3 レベル DSL (Simple / Structured / Raw SQL) / items[] の presentation.viewDefinitionId 連携 / kind 別レイアウト / validator 11 観点"
status: current
category: ui
---

# ViewDefinition (画面 一覧 UI 表示定義)

**ステータス**: v3 整合 (schema v3、3 レベル DSL #745 反映済)
**初版日**: 2026-05-03
**関連 issue**: #649 (Phase 4 子 1 — schema / type / validator 新設) / #666 (UI 編集機能 — ListView / Editor / store) / #745 (Level 2 Structured / Level 3 Raw SQL の 3 レベル DSL 化) / #761 (本 spec docs 整備)

本書は `ViewDefinition` (画面側の一覧 UI 表示設定) の仕様を定める。`schemas/v3/view-definition.v3.schema.json` の機械可読仕様を補完し、設計者および AI 実装者が「どのレベルで書くか」「Screen とどう連携するか」「どの validator が何を検出するか」を判断できるよう情報を集約する。

## 位置づけ

`ViewDefinition` は画面 UI 上で配列データを「表 / カード / カンバン / カレンダー」として表現する **表示設定** である。同じ「View」という単語が DB にも存在するため軸を明確にする:

| 概念 | 場所 | axis | 役割 |
|---|---|---|---|
| **ViewDefinition** (本書) | `view-definitions/<id>.json` | 画面 UI | 列を画面表示型 (FieldType) で表現。Screen は items[] の `presentation.viewDefinitionId` から 1:N 参照する |
| DB View | `views/<id>.json` (`schemas/v3/view.v3.schema.json`) | DB (永続化層 SELECT) | SQL VIEW / Materialized View の物理定義。複数アクションから共通の SELECT として参照される |

両者は名前が似ているが axis が異なるため独立 schema として分離されている (#649 設計判断)。ViewDefinition は ViewColumn の値を「画面で見せる時の型 (FieldType)」で記述し、DB View は永続化された SELECT 結果のスキーマ (DataType) を持つ。ViewDefinition の Level 2 / Level 3 は DB View を介さず query を直接記述する (DB View の薄い置換ではなく、画面ごとに固有の集計が必要な場合の primary な手段)。

### 一次成果物

- JSON Schema: [`schemas/v3/view-definition.v3.schema.json`](../../schemas/v3/view-definition.v3.schema.json) ([README](../../schemas/README.md))
- TypeScript 型: [`frontend/src/types/v3/view-definition.ts`](../../frontend/src/types/v3/view-definition.ts)
- validator: [`frontend/src/schemas/viewDefinitionValidator.ts`](../../frontend/src/schemas/viewDefinitionValidator.ts)

## データモデル

### ViewDefinition

```typescript
interface ViewDefinition {
  /** 業務識別子 (kebab-case EntityId)。同プロジェクト内で一意。 */
  id: ViewDefinitionId;
  /** 不変識別子 (UUID v4)。 */
  uuid: Uuid;
  /** 表示名 (DisplayName)。 */
  name: DisplayName;
  /** 説明。 */
  description?: Description;
  /** 成熟度 (draft / review / committed)。draft-state policy に従う。 */
  maturity: Maturity;
  createdAt: string;  // ISO 8601
  updatedAt: string;  // ISO 8601

  /** viewer 種別。組み込み 4 種 + 拡張参照。 */
  kind: "list" | "detail" | "kanban" | "calendar"
      | `${string}:${string}`;  // namespace:kindName

  /** Level 1 (Simple): 主要ソーステーブル ID。query と排他。 */
  sourceTableId?: TableId;

  /** Level 2 / Level 3 の query 定義。sourceTableId と排他。 */
  query?: ViewQuery;

  /** 必須: viewer に表示する列定義 (1 件以上、表示順は配列順)。 */
  columns: ViewColumn[];

  /** 既定ソート (複数列対応、columnName は columns[].name 参照)。 */
  sortDefaults?: SortSpec[];

  /** 初期フィルタ (静的)。動的 filter binding は spec 範囲外 (#762)。 */
  filterDefaults?: FilterSpec[];

  /** ページング初期件数 (1〜1000)。 */
  pageSize?: number;

  /** kanban / グルーピング表示時の集約キー (columns[].name 参照)。 */
  groupBy?: Identifier;

  /** authoring 情報 (decisions / glossary 等)。 */
  authoring?: Authoring;
}
```

### ViewColumn

```typescript
interface ViewColumn {
  /** 列識別子 (camelCase、ViewDefinition 内で一意)。
   *  sortDefaults / filterDefaults / groupBy が参照する。 */
  name: Identifier;

  /** 参照する table カラム (Pattern B 複合参照)。
   *  Level 1: sourceTableId と一致するべき。違うと JOIN_NOT_DECLARED warning。
   *  Level 2: query.from / query.joins[] のいずれかに含まれる tableId であること。
   *  Level 3: 省略可 (SQL 結果として name + type のみで宣言)。 */
  tableColumnRef?: TableColumnRef;

  /** 列ヘッダー表示名。 */
  displayName?: DisplayName;

  /** 必須: 画面表示型 (FieldType)。
   *  Level 1/2 では参照先 Column.dataType と互換であること (validator 検査)、
   *  Level 3 では SQL 結果と一致することを設計者が保証する。 */
  type: FieldType;

  /** 表示書式 (例: '#,##0' / 'YYYY-MM-DD' / '¥#,##0')。 */
  displayFormat?: string;

  /** 列幅 (CSS 表記、例: '120px' / '1fr' / 'auto')。 */
  width?: string;

  align?: "left" | "center" | "right";
  sortable?: boolean;
  filterable?: boolean;

  /** 列表示条件式 (式言語)。 */
  visibleWhen?: TemplateString;

  /** セル click で navigate する path (例: '/orders/:id'、:colon で同行値を埋め込み)。 */
  linkTo?: string;
}
```

### SortSpec / FilterSpec

```typescript
interface SortSpec {
  /** ViewColumn.name 参照。 */
  columnName: Identifier;
  order: "asc" | "desc";
}

interface FilterSpec {
  /** ViewColumn.name 参照。 */
  columnName: Identifier;
  operator: "eq" | "neq" | "gt" | "gte" | "lt" | "lte"
          | "contains" | "startsWith" | "in" | "between";
  /** リテラル値 (operator 依存: in は array、between は [min, max] 等)。 */
  value?: unknown;
  /** 比較値を式で渡す場合 (例: '@conv.numbering.lowStockThreshold')。 */
  valueExpression?: TemplateString;
}
```

## 3 レベル DSL の使い分け (#745)

`sourceTableId` と `query` は排他関係。次の判断フローでレベルを選ぶ:

```
1 テーブルだけで完結?
├─ Yes → Level 1 (Simple、sourceTableId)
└─ No  → 複数テーブル JOIN が必要
         │
         window / CTE / 再帰 / UNION 等が必要?
         ├─ No  → Level 2 (Structured、query.from + joins + where/groupBy/...)
         └─ Yes → Level 3 (Raw SQL、query.sql + parameterRefs)
```

### Level 1 (Simple)

1 ベース table をそのまま列挙する最小構成。マスタ画面・単純な明細一覧で多用される。

実例: [`examples/retail/harmony/view-definitions/product-master-list-viewer.json`](../../examples/retail/harmony/view-definitions/product-master-list-viewer.json) (商品マスター一覧 5 列)

```jsonc
{
  "kind": "list",
  "sourceTableId": "product-table",  // products テーブル
  "columns": [
    {
      "name": "productCode",
      "tableColumnRef": { "tableId": "product-table", "columnId": "col-product-code" },
      "displayName": "商品コード",
      "type": "string",
      "width": "120px",
      "sortable": true,
      "filterable": true,
      "linkTo": "/master/products/:id"
    }
    // ...
  ],
  "sortDefaults": [{ "columnName": "productCode", "order": "asc" }],
  "filterDefaults": [{ "columnName": "isActive", "operator": "eq", "value": true }],
  "pageSize": 50
}
```

**Level 1 で済むケース**: 1 テーブル単独。ただし FK 参照のために `tableColumnRef.tableId` が `sourceTableId` と異なる列を混ぜると暗黙 join となり `JOIN_NOT_DECLARED` warning。多い場合は Level 2 にアップグレード。

### Level 2 (Structured)

`query.from` (起点テーブル + alias) + `query.joins[]` (INNER/LEFT/RIGHT/FULL) + `where` / `groupBy` / `having` / `orderBy` を SQL fragment 配列で記述する。alias を SQL 内で参照できる。

```jsonc
{
  "kind": "list",
  "query": {
    "from": { "tableId": "orders", "alias": "o" },
    "joins": [
      {
        "kind": "INNER",
        "tableId": "customers",
        "alias": "c",
        "on": ["o.customer_id = c.id"]
      }
    ],
    "where": ["o.status != 'cancelled'"],
    "orderBy": ["o.ordered_at DESC"]
  },
  "columns": [
    {
      "name": "orderNumber",
      "tableColumnRef": { "tableId": "orders", "columnId": "col-order-number" },
      "displayName": "注文番号",
      "type": "string"
    },
    {
      "name": "customerName",
      "tableColumnRef": { "tableId": "customers", "columnId": "col-name" },
      "displayName": "顧客名",
      "type": "string"
    }
    // ...
  ]
}
```

**Level 2 を選ぶ判断基準**:
- 2 テーブル以上の JOIN が必要
- WHERE で同テーブル内の列で絞り込みたい (e.g. `o.status != 'cancelled'`)
- GROUP BY / HAVING で集計が必要 (ただし window 関数や CTE は Level 3)

`alias` の pattern は `^[a-z][a-z0-9_]*$` (先頭小文字 + 小文字英数 / アンダースコア)、`from.alias` と `joins[].alias` の組合せ重複は不可 (validator `DUPLICATE_QUERY_ALIAS` が検査)。

### Level 3 (Raw SQL)

`query.sql` に完全 SQL 文を直接書く escape hatch。window 関数 / CTE / 再帰 / UNION / 複雑な ROW_NUMBER 等、Level 2 では表現できない場合に使う。validator は SQL 構文を解析せず `columns[]` の宣言を信頼する (実行時保証)。

実例: [`examples/retail/harmony/view-definitions/top-products-by-category.json`](../../examples/retail/harmony/view-definitions/top-products-by-category.json) (カテゴリ別売れ筋商品 上位 N、ROW_NUMBER + CTE)

```jsonc
{
  "kind": "list",
  "query": {
    "sql": "WITH ranked AS (SELECT id, name, category, unit_price, ROW_NUMBER() OVER (PARTITION BY category ORDER BY unit_price DESC) AS rn FROM products WHERE is_active = true) SELECT id, name, category, unit_price, rn FROM ranked WHERE rn <= @param.topN ORDER BY category ASC, rn ASC",
    "parameterRefs": [
      {
        "name": "topN",
        "fieldType": "integer",
        "description": "各カテゴリで取得する上位件数。"
      }
    ]
  },
  "columns": [
    { "name": "rn", "type": "integer", "displayName": "順位" }
    // ... tableColumnRef は省略可
  ]
}
```

**SQL 内の補間記法**:
- `@<var>` — フロー変数 (呼び出し側 context)
- `@conv.*` — 規約カタログ参照
- `@env.*` — 環境変数
- `@param.<name>` — `parameterRefs[]` で宣言した外部パラメータ (画面 filter / Screen binding 等から)

**注意**: parameterRefs は静的な型宣言のみ。画面の input 項目から動的に filter パラメータを渡す場合は、
ScreenItem の `binding` でフロー変数や JSON state へ結線し、一覧 UI は `presentation.viewDefinitionId` で ViewDefinition を参照する。
`@param.*` への直接 binding は廃止予定。詳細は [screen-items.md#F-一覧-presentation-配列データ表示の宣言方式-762--1445](screen-items.md) を参照。

## kind 別の典型レイアウト

| kind | レイアウト想定 | 必須/推奨フィールド |
|---|---|---|
| **list** | テーブル (行 = レコード、列 = ViewColumn) | columns / sortDefaults / pageSize |
| **detail** | 1 レコードのフォーム表示 | columns (フィールド表示順)、sortDefaults / pageSize は無効 |
| **kanban** | カラム = groupBy 値 (状態遷移に結び付けたときは `kanban.lanes`)、カード = レコード | groupBy 必須、columns はカード本文に表示。引いて動かすなら `kanban` (下の「カンバン」) |
| **calendar** | カレンダー上に時系列でレコードを配置 | 日時列を columns に含める (validator 上の必須化はないが慣習) |
| `namespace:kindName` | 業界拡張 (例: `retail:storefront`) | extensions の `viewDefinitionKinds` で別途定義 |

組み込み 4 種以外の kind を使う場合、`extensions/<namespace>/view-definition-kinds.json` で `kind / requiredFields / layoutHint` を宣言する。

## カンバン (列を状態遷移に結び付け、カードを引いて動かす) (#1636)

`kind: "kanban"` のビュー定義に `kanban` を書くと、列を状態遷移 (汎用定義 `state-machine`) に結び付け、カードを別の列へ引いて動かせる。
書かなければ、従来どおり `groupBy` の値ごとの列で、動かせない。

```jsonc
// view-definitions/board-kanban.json (harbor のボードを縮めたもの。全体は ai-skills/generate-code/golden-examples/kanban-react/design.json)
{
  "id": "board-kanban", "kind": "kanban", "sourceTableId": "card",
  "columns": [ { "name": "id", ... }, { "name": "title", ... }, { "name": "state", ... }, { "name": "version", ... } ],
  "groupBy": "state",
  "kanban": {
    "stateMachine": "CardState",
    "keyColumn": "id",
    "versionColumn": "version",
    "moveAction": { "processFlowId": "card-transition", "actionId": "act-001" },
    "cardLink": { "screenId": "card-detail", "params": { "cardId": "id" } },
    "readOnlyWhen": { "column": "claimedBy" },
    "narrowLayout": "scroll",
    "lanes": [
      { "id": "draft", "label": "起票", "states": ["Draft"] },
      { "id": "needsHuman", "label": "人の手が要る", "states": ["Waiting", "Stopped"] },
      { "id": "review", "label": "レビュー", "states": ["ReviewReady", "Reviewing"] }
    ]
  }
}
```

| 欄 | 意味 |
|---|---|
| `stateMachine` | 列の元にする状態遷移の名前。`groupBy` の列の値が、その状態の名前 (`groupBy` の列は状態遷移の `stateColumn` を指す) |
| `lanes[]` | 列の並び。`states` に並べた状態のカードを 1 列にまとめる (例: 判断待ち + 止まった)。1 つの状態は 1 つの列にだけ置く。無ければ状態 1 つにつき 1 列 (状態の一覧の順)。どの列にも無い状態のカードは出さない |
| `keyColumn` | カードの行を指す鍵の列。動かす呼び出しの主キーの入力に渡す |
| `versionColumn` | 版の列 (楽観ロック)。動かす呼び出しに同じ名前の入力で渡す。呼び先は版が合わなければ 409 を返す |
| `moveAction` | 処理フローを持たない遷移で呼ぶ、状態を変える共通の口 (入力: 鍵・先の状態・版) |
| `cardLink` | カード全体を、別の画面へのリンクにする (下の「カードのリンク」)。`screenId` (画面の id。`x-ref-kind: screen`) と、省ける `params` (引数の名前 → 列) |
| `readOnlyWhen` | 読むだけのカード (動かせないカード) の条件 (下の「読むだけのカード」)。`column` と、省ける `values` |
| `narrowLayout` | 携帯の幅 (md 未満) での列の並べ方。`stack` (縦に積む。既定) / `scroll` (横に並べ、スナップ付きで横に送る) / `tabs` (列の名前のタブで 1 列ずつ切り替える。#1691) |

### カードのリンク (`cardLink`。#1684)

カード全体を、行き先の画面 (詳しい画面) へのリンクにする。例: カードを押すと `/cards/12` の画面へ行く。

- 行き先は **画面の id** (`screenId`) で指す。画面の `path` (例: `/cards/:cardId`。Next.js の `[cardId]` も同じに読む) が行き先の URL の型になる
- path の `:名前` は、行の値で埋める。**`params` の `{ 名前: 列 }` を先に**使い、`params` に無い `:名前` は **同じ名前の列があればそれで** 埋める (暗に渡す。名前が同じなら `params` は要らない)。`:名前?` (省ける) は、列が無い・値が空なら、前の `/` ごと消す
- path に無い名前を `params` に書くと、**問い合わせの文字列** (`?名前=値`) としてリンクに付く (値が空のものは付けない)
- 値は `encodeURIComponent` で埋める。道の区切りの途中 (`/cards/item-:cardId`) の `:名前` も埋める (shared の `buildScreenHref` と同じ解釈。試験で突き合わせる)。省けない `:名前` の値が行で空 (null・undefined・空の文字) なら、そのカードはリンクにしない (壊れた URL を作らない)
- 値は文字・数・真偽だけ。**物・Date・配列の値は、そのカードをリンクにしない** (`buildScreenHref` は例外にするが、部品は描画を止めない)。`[...名前]` / `[[...名前]]` (残りの道すべて) は、材料では `:名前` / `:名前?` にそろえ、値を 1 つの区切りとして埋める (配列を区切りに展開しない)
- 部品は `next/link` の `Link` で出す (basePath を守り、ページを読み直さずに遷移する。行のリンクの `<Link href>` と同じ)
- 設計の分析 (影響分析・対応表・未使用) では、viewer の項目が指すビュー定義の `cardLink` が、その画面から行き先の画面への辺 (「カードのリンク」) になる。カードのリンク先にしかならない画面は、未使用に出ない
- 生成の材料 (`buildKanbanPlan` の `cardLink`) には、解いた道 (`/cards/:id` の形) と、引数 → 列の対応を出す。部品は行の値で埋めて `<a href>` にする
- 画面の参照なので、`designer__find_references` (画面の参照元) と `designer__rename_entity` (画面の id の改名) に **`kanban.cardLink.screenId` が乗る** (スキーマの `x-ref-kind: screen` の宣言を、改名・参照元の走査が読む。試験: `backend/src/references.test.ts`)

### 読むだけのカード (`readOnlyWhen`。#1684)

行の値で、動かせないカードを決める。

- `values` が無ければ、`column` の値が **真 (JavaScript の truthy)** のとき読むだけ。**偽になるのは 空の文字 `""`・`0`・`false`・`null`・未設定**。例: 「担当」の列に文字が入っていれば読むだけ・空の文字なら動かせる (`"0"` や `"false"` の文字は、文字なので真)
- `values` があれば、`column` の値が **そのどれかと厳密に等しい** (文字・数・真偽。`7` と `"7"` は別) とき読むだけ。`values` が空の配列、物・null など文字・数・真偽でない値があるときは error (文言は分ける)。列が `groupBy` (状態の列) で `values` が無ければ warning (状態の値は空でない文字なので、すべてのカードが読むだけになる)
- 読むだけのカードは、**引けない** (`draggable` にしない)・**「移す先」の選択が出ない**・**見た目で分かる** (錠の印と、読み上げの説明「読むだけ (動かせません)」)。リンク (`cardLink`) は付く
- これは画面の見た目の決まりで、**守りではない**。人でない・権限の無い遷移を断る (403 / 409) のは呼び先の処理フローで、画面は、サーバが断るのを待たずに最初から動かせなくするだけ (従来は、引いて動かすと 409 で戻っていた)

### 携帯の幅の並べ方 (`narrowLayout`。#1684・#1691) と押すものの大きさ

- `stack` (既定): 携帯で列を縦に積み、md 以上で横。`scroll`: 携帯でも列を横に並べ、スナップ付き (`snap-x snap-mandatory`) で横に送る (列の幅は画面の 85%)
- scroll のとき、md 以上は横に並ぶだけなので、スナップは外す (`md:snap-none`)
- `tabs` (#1691): 携帯で、列の名前のタブ (件数つき) を並べ、選んだ列だけを出す (最初は先頭の列)。md 以上はタブを隠し、`stack` と同じに横に並べる。タブは `role="tablist"` / `role="tab"` (`aria-selected`・`aria-controls` は列)、矢印キー (左右。端から反対の端へ回る)・`Home`・`End` で移る (選んだタブだけがフォーカスの順に入る)。列は `role="tabpanel"`。見えている列が 1 つなので、列の間は「移す先」で移すか、カードをタブへ落とす。「移す先」で動かしたら、仮に移した直後にフォーカスを選んでいるタブへ置き (stack / scroll では、移した先の列の見出しへ)、動かせたら「『<列>』へ移しました」を `role="status"` で知らせ、失敗したら元のカードの「移す先」へフォーカスを戻す。カードの無い列の tabpanel は `tabIndex=0`。列が多く、縦に積むと長い・横に送ると今どこか分からないときに使う
- **押すもの (「移す先」の選択・カードのリンクの面・タブ) は、どれでも 44px (`min-h-11`) 以上**。`narrowLayout` に依らず、いつもそう生成する

### 引いて動かせる動き

- 動かせるのは、状態遷移の **人が起こせる遷移** (`transitions[].manual: true`) だけ。オーケストレーター・外の報告・時刻で動く遷移は、列を引いても起こせない (落とせない)
- カードを列に落とすと、いまの状態から、その列の `states` の順で、人が起こせる遷移のある最初の状態へ動かす。同じ列の中の動き (例: 判断待ち → 止まった) は、引いて表せないので対象外
- 呼び先: 遷移に `processFlowId` があればその処理フローのアクション、無ければ `moveAction`。アクションは `httpRoute` (method・path) を持つ
- 渡す入力: 鍵 (アクションの入力のうち `keyColumn` と同じ名前、無ければ主キーの入力の候補 `id` / `<表>Id` など。候補が複数あればパスの `:名前` に出るものを先にし、ほかの必須の候補にも同じ鍵の値を渡す (`keyAliases`))・先の状態 (状態のカラムへの `SET <状態> = @inputs.<x>` の `x`、無ければ `to`。呼び先が `SET <状態> = '<リテラル>'` で決めるなら渡さない)・版 (`versionColumn` と同じ名前の入力)。パスの `:名前` はパスに埋め (渡す入力で埋められない名前があれば点検の error)、残りは本文 (GET / DELETE は問い合わせの文字列)
- 呼び先に、ほかの必須の入力 (配送の業者など) がある人の遷移は、入力の画面から起こす遷移として、カンバンの動きから外す (点検は info。`manual` は正しいままでよい)。同じ列のほかの状態への遷移があれば、そちらを使う
- (元の状態, 落とす列) に人の遷移が 2 つ以上あれば、列の `states` の順で前のものを使い、残りは使わない (点検は info)
- 画面は落とした時点で、仮の状態 (鍵 → 先の状態) を最新の行に重ねて見せる。失敗なら仮の状態を消す (呼び出し中に届いた新しい行は消さない)
- 409 は応答の `code` で分ける: `TRANSITION_GUARD_FAILED` (状態遷移の条件の式が偽。[generic-definition-layer.md](generic-definition-layer.md) §4.2.1) は「条件に合わないので動かせません」と本文の `message` を出す (読み直さない)。ほかの 409 (`CONCURRENT_UPDATE`・`INVALID_STATE_TRANSITION`・処理フローの版の食い違いの `errorCode` など) は「ほかの人か処理に先に動かされました」と出して読み直す。ほかの失敗は状態の番号と `message` を出す
- 成功したら読み直す (新しい版を読む)。読み直しが失敗しても、動かしたことは戻さず「読み直せませんでした」とだけ知らせる
- 呼び出しは 1 つずつ。呼び出し中にほかのカードを落とすと「動かしている途中です」と知らせ、呼ばない

### 点検 (check_design・節は「ビュー定義 <id>」)

| 重さ | 内容 |
|---|---|
| warning | (#1684) カードのリンク先の画面がガジェット / 読むだけの条件の列が `groupBy` で `values` が無い |
| error | (#1684) カードのリンク先の画面が無い・画面に path が無い・path の `:名前` (省けないもの) を `params` か同じ名前の列で埋められない・`params` の列が `columns` に無い / 読むだけの条件の列が `columns` に無い・`values` が空 / `groupBy` が無い・列に無い / 状態遷移が無い / 状態の無い列 / 列の状態が状態遷移に無い・2 つの列にある / 列の id の重なり / 鍵の列・版の列が `columns` に無い / 人が起こせる遷移に呼び先が無い (`processFlowId` も `moveAction` も無い) / 呼び先の処理フロー・アクション・`httpRoute` が無い / 鍵・先の状態を受ける入力が無い / 呼び先が状態をリテラルで決め、その値が遷移の先と違う / パスの `:名前` を渡す入力 (鍵・先の状態・版) で埋められない |
| warning | `groupBy` の列が状態遷移の状態のカラムを指していない / 人が起こせる遷移が 1 つも無い / 版の列があるのに呼び先に版の入力が無い / `kanban` があるのに kind が kanban でない |
| info | (#1684) `params` の名前が画面の道に無く、問い合わせにする / どの列にも無い状態 (カードを出さない) / 元か先が列に無い人の遷移 / 呼び先にカンバンから渡せない必須の入力がある人の遷移 (入力の画面から起こす。動きから外す) / 同じ元と列への 2 つ目の人の遷移 (使わない) / 使われない `moveAction` |

同じ誤り (同じ呼び先の誤りが動きの数だけ出るもの) は 1 件にまとめる。

画面 (ビュー定義の編集の「カンバン」の欄) は、カードの欄 (リンク先の画面・道の引数ごとの列・問い合わせの引数・読むだけにする列と値・携帯の幅の並べ方。#1684) と、列の順 (上へ・下へ) と列の中の状態の順 (チェックした順に後ろへ足す・前へ送る) を変えられ、同じ判定 (`@harmony/shared` の `buildKanbanPlan`) で、動きの一覧と指摘をその場で出す。

### 生成

`npm run export:kanban -- <ワークスペース> --out <web>/components/kanban` が、React の部品 (`Kanban.tsx`・`kanban-model.ts`。雛形の写し) と設定 (`<ビュー定義の id>.kanban.ts`) を書く。
携帯の幅の並べ方は `narrowLayout` (既定は列を縦に並べ、md 以上で横)、触れる端末とキーボードでは、カードの「移す先」で行ける列を選ぶ。`cardLink`・`readOnlyWhen`・`narrowLayout` は設定 (`<ビュー定義の id>.kanban.ts`) に入り、部品が読む。
見た目は生成先で差し替える (#1691): 色・角丸・影は CSS 変数 (`--kanban-*`。既定の値つきの Tailwind の任意値。変数の組は KANBAN.md の表)、カードの中身・列の見出しの中身・カードの印は `Kanban` の props (`renderCard`・`renderColumnHeader`・`badges`)。引く・落とす・「移す先」・読むだけ・リンクの仕組みは部品の側に残る。
カードごとの操作 (メニューのボタンなど。#1696) は `renderCardActions` (`(row, ctx) => ReactNode`。`ctx` は `renderCard` と同じ) で渡す。部品は、カードの枠の中・リンクの外 (`z-10`。既定は右上、`--kanban-actions-*` で位置を変える) に描く (`renderCard` の中身はリンクの中なので、ボタンを入れると入れ子の操作部品になる)。読むだけのカード・動かしている途中も描き、使えるかは関数が `ctx.readOnly`・`ctx.moving` で決める。操作の中で押しても、リンクもカードのドラッグも動かない。Tab の順は リンク → 操作 → 「移す先」。メニューを開いている間 (フォーカスがある・`open` の要素がある) は、操作とカードを `z-20` に上げる (または生成先がポータルに出す)。関数なので設計データ (スキーマ) には入れない。
手順: [KANBAN.md](../../ai-skills/generate-code/templates/frontend/react-tailwind-next/KANBAN.md)。見本: [golden-examples/kanban-react](../../ai-skills/generate-code/golden-examples/kanban-react/)。

### 決めたこと・選ばなかった案

- **列のまとめは、ビュー定義の `kanban.lanes` に書く** (状態遷移には書かない)。どの状態を 1 列にまとめるかは見せ方で、同じ状態遷移を別の画面で別の列にまとめたいことがある。
  選ばなかった案: 状態遷移の状態に「群」(`states[].group`) を持たせる — 見せ方を業務の定義に混ぜ、画面ごとに変えられない
- **人が起こせるかは、状態遷移の遷移の印 `manual` に書く** (ビュー定義には書かない)。誰が遷移を起こすかは業務の決まりで、サーバの拒否 (403) やほかの画面とも共有する。
  選ばなかった案: (1) ビュー定義に「動かせる遷移」の一覧を持つ — 同じ決まりを画面ごとに書き写す / (2) 印の無いときは全部を動かせる — 印を付け忘れた遷移 (割り当て・報告) まで人が動かせてしまう。印の無い状態遷移では動かせず、点検が warning で知らせる / (3) 契機の言葉 (「人が…」) から読む — 言葉に頼る判定は壊れやすい
- **呼び先は、遷移の `processFlowId` を先に、無ければ `moveAction`**。遷移ごとの処理 (配送の指示など) を持つ設計と、状態を変える共通の口 (harbor の `card-transition`) で版と人の決まりをまとめて守る設計の、どちらも書ける。
  選ばなかった案: 呼び先を必ず `moveAction` にする — 遷移ごとの処理フローを持つ設計 (見本 retail の配送の指示) が使えない
- **渡す入力は 鍵・先の状態・版 だけ**。ほかの必須の入力 (配送の業者など) が要る遷移は、カードを引くだけでは決まらないので、カンバンの動きから外して info で知らせる (入力の画面から起こす。`manual` は「人が画面から起こせる」で、どの画面かは問わないので、正しい設計で error を 0 件にできる)。
  選ばなかった案: error にする (正しい設計でも消せず、`manual` を外して定義を偽るか抑制するしかない。PR #1683 のレビューの指摘 4) / 入力の画面を開く (範囲外)
- **409 は応答の `code` で分ける**。条件の式の不成立 (`TRANSITION_GUARD_FAILED`) は読み直しても変わらないので、競合と同じ「先に動かされました」にしない (レビューの指摘 1)。版の食い違いの `code` はプロジェクトごとに違う (harbor は `CARD_CONFLICT`) ので、`TRANSITION_GUARD_FAILED` 以外の 409 は競合として扱う
- **カードのリンクは、生の文字列 (`/cards/:id`) ではなく、画面の id で指す** (`cardLink.screenId`) (#1684)。画面の参照として追え (参照元・改名)、画面の path を変えたとき・画面の id を改名したときに壊れない。引数は、画面の path の `:名前` と列の対応 (`params`) で表す。
  行のリンク (`presentation.rowLink` の `screenRef` と `params`。値は `@row.<列>` などの参照) と形を変えた理由: 行のリンクは、表の列・行ごとのリンクで、画面項目 (`presentation`) の中にあり、値を `@row` / `@route` / `@item` の参照で書く。カンバンのカードは、ビュー定義の `kanban` の中で、値の出どころが「そのカードの行の列」だけなので、引数 → 列 (`params`) の短い形にした (`@row.` の接頭辞が要らない・列の存在を点検できる)。行き先を画面の id で指す点は同じ
  選ばなかった案: (1) 生の文字列 `/cards/:id` — 参照として追えず、画面の path を変えると黙って壊れる / (2) 列の `linkTo` の寄せ集めをカード全体に使う — 列ごとのリンクで、カード全体のリンクにならない
- **読むだけの条件は、列と値 (`readOnlyWhen`) で表し、式にしない** (#1684)。式 (状態遷移の `guardExpression` と同じ文法) にすると、生成の画面に式の評価器か、式からコードへの変換が要り、設計の文字をコードに入れる面が増える。列の値が真か、値のどれかと等しいか、で足りる。「担当が入っていれば読むだけ」の使い方で、空の文字 `""` は動かせる (JavaScript の truthy と同じ)。
  選ばなかった案: 式 — 上のとおり。複雑な条件は、読むだけの列を問い合わせ (SQL の `CASE` など) で作って、その列を指す
- **携帯の幅の並べ方は設計の欄 (`narrowLayout`) で選べ、押すものの大きさは選べない** (#1684)。並べ方は好みと列の数で変わるが、押すものが 44px 未満では触れないので、いつも 44px 以上にする。
- **携帯の幅で 1 列ずつ切り替える並べ方は、`narrowLayout` の値 `tabs` として足す** (#1691)。並べ方の 1 つで、`stack`・`scroll` と同時には使わないので、同じ欄の値にした (`stack`・`scroll` も残す)。
  選ばなかった案: (1) 別の欄 (`narrowTabs: true` など) — `scroll` と同時に指定でき、意味の無い組み合わせができる / (2) 生成先の props で決める — 列の数を見て設計で決めることで、画面 (KanbanSection) で選べ、設計書にも残る方がよい
- **見た目 (色・角丸・影・カードの中身・列の見出し・印) は設計データに入れず、生成先で差し替える** (#1691)。色は生成先の見た目の決めごとで、設計 (業務の列と遷移) とは変わる理由が違う。カードの中身や印は関数で、設計データで表せない。部品は写すだけで直さないので、差し替え口を部品に設ける: 色・角丸・影は CSS 変数 (既定の値つきの任意値。決めなければ今の見た目)、中身は props の描く関数。
  選ばなかった案: (1) 役の名前のクラス (`bg-surface` など) — 生成先の `tailwind.config` に色を足さないと何も出ないので、写すだけでは動かない / (2) 部品を生成先で直す — 書き出し直すと消え、見本の照合 (部品は雛形の写し) とも合わない / (3) 色をビュー定義に持つ — 上のとおり

## Screen との連携

Screen は `items[]` の `presentation.viewDefinitionId` で ViewDefinition を 1:N 参照する。

```jsonc
// screens/<id>.json
{
  "id": "customer-list-screen",
  "uuid": "11111111-1111-4111-8111-111111111111",
  "kind": "list",
  "items": [
    {
      "id": "myList",
      "label": "一覧",
      "type": { "kind": "array", "itemType": "json" },
      "direction": "out",
      "binding": { "kind": "json", "path": "customerRows" },
      "presentation": {
        "kind": "table",
        "viewDefinitionId": "customer-list-view"
      }
    }
  ]
}
```

**1:N で複数一覧を使う典型**: `kind="list"` の画面で、タブ切替や絞込パネル切替で複数一覧を提示する場合 (例: 「全件 / アクティブのみ / 廃番含む」をそれぞれ別 ViewDefinition に分け、画面が切替制御を持つ) は、`presentation.kind="table"` の screen-item を複数定義する。

**画面項目 (items[]) との関係**: items[] の `direction: in/out/both` 項目がすべて同一配列に共存する。同じ画面内で検索条件 (`in`) × N + 一覧 (`out` + table presentation) × M を同居させる構成が一般的。

`kind="list"` の Screen で `items[]` 内に一覧 presentation の screen-item が 0 件の場合、`runtimeContractValidator [EMPTY_SCREEN_ITEMS]` が warning を発報する (画面が空白なため、空白意図ならコメントを残すか、設計途中なら maturity=draft で許容)。

## 設計上の決定事項

### (D-1) Screen と ViewDefinition は 1:N (#649 設計判断)

- 1:1 にすると「タブ切替 / 表示モード切替」を Screen 側に詰め込む必要が出る。
- 1:N で別 entity に分離することで viewer ごとの独立した authoring (decisions / glossary) を持てる。

### (D-2) DB View (`view.v3.schema.json`) と axis 分離 (#649)

- DB View は永続化層 SELECT (1 つの SQL VIEW を複数フローから参照)。
- ViewDefinition は画面 viewer (1 つの table またはカスタム query を画面で見せる時の列定義)。
- 同じ "View" 名でも責務が異なるため独立 schema 化。共通点があれば将来 mixin で抽出する余地は残す。

### (D-3) 3 レベル DSL の段階的拡張 (#745)

- Level 1 → Level 2 → Level 3 と段階的に表現力を上げる。
- Level 1 の暗黙 join は `JOIN_NOT_DECLARED` warning として検出し、Level 2 アップグレードを促す (旧 `COLUMN_REF_NOT_IN_SOURCE_TABLE` を再定義)。

### (D-4) `tableColumnRef` は Level 3 で省略可 (#745)

- Level 3 では SQL 結果に対応する table 列が必ずしも 1:1 で対応しないため (例: ROW_NUMBER の rn 列は table 由来ではない)。
- 省略時は `name + type` のみで列を宣言する。型整合は設計者が保証 (validator は走らせない)。

### (D-5) SQL SELECT 句の列は `AS "<camelCase>"` alias 必須 (#775)

ProcessFlow の `dbAccess.sql` で SELECT した列が ViewDefinition の `columns[].name` (camelCase Identifier) へ直接バインドされる場合 (`binding.kind="flowVariable"` 経由) は、**SQL 内で明示 alias により名前を一致させる**。

> **規約**: SQL SELECT 句で DB 物理名 (snake_case) と `columns[].name` (camelCase) が異なる列は `AS "<camelCase>"` で alias 必須。
>
> 例: `SELECT p.unit_price AS "unitPrice", p.product_code AS "productCode" FROM products p`

**理由**: snake_case 物理名 (`unit_price`) と camelCase Identifier (`unitPrice`) を runtime で暗黙変換すると validator で検出不能なバインドミスが発生する。明示 alias で SQL ↔ ViewDefinition binding を構文上確定させ、sqlColumnValidator の整合チェック対象に含める。

**適用範囲**:
- `dbAccess` の SQL 出力が ViewDefinition `columns[].name` と直接バインドされる SELECT 句のみ
- 中間 compute step を挟む場合は compute 式の key で変換してもよいが、SQL alias で統一する方が明示的
- 既存フローへの適用例: `examples/retail/process-flows/267e94bf-...json` / `examples/realestate/process-flows/d4b5c6e7-...json`

## validator 観点 (11 件、#745 反映)

`viewDefinitionValidator.ts` が次の観点を検出する。Phase 4 PR #656 で 9 件登録され、PR #745 で Level 2 / Level 3 対応に伴い 2 件追加 (合計 11 観点)。`validate:samples` の登録 9 番目 (`npm run validate:samples -- <projectDir>`)。

| issue code | severity | 検出内容 |
|---|---|---|
| `UNKNOWN_SOURCE_TABLE` | error | `sourceTableId` / `query.from.tableId` / `query.joins[].tableId` が同プロジェクト内に存在しない |
| `UNKNOWN_TABLE_COLUMN_REF` | error | `ViewColumn.tableColumnRef` が存在しないテーブル列を参照 |
| `UNKNOWN_TABLE_REF_IN_VIEW` | error | Level 2: `ViewColumn.tableColumnRef.tableId` が `query.from` / `query.joins[]` のいずれにも含まれない (#745) |
| `JOIN_NOT_DECLARED` | warning | Level 1: `tableColumnRef.tableId` が `sourceTableId` と異なる (暗黙 join、Level 2 アップグレード推奨。#745、旧 `COLUMN_REF_NOT_IN_SOURCE_TABLE` を再定義) |
| `DUPLICATE_QUERY_ALIAS` | error | Level 2: `query.from.alias` と `query.joins[].alias` の組合せに重複 (#745) |
| `DUPLICATE_VIEW_COLUMN_NAME` | error | ViewDefinition 内で `ViewColumn.name` が重複 |
| `FIELD_TYPE_INCOMPATIBLE` | warning | `ViewColumn.type` が参照先テーブル列の DataType と互換なし |
| `UNKNOWN_SORT_COLUMN` | error | `sortDefaults` が `ViewDefinition.columns` に存在しない列を参照 |
| `UNKNOWN_FILTER_COLUMN` | error | `filterDefaults` が `ViewDefinition.columns` に存在しない列を参照 |
| `FILTER_OPERATOR_TYPE_MISMATCH` | warning | `filterDefaults.operator` が列 type と不整合 (text に between、数値に contains 等) |
| `UNKNOWN_GROUP_BY_COLUMN` | error | `groupBy` が `ViewDefinition.columns` に存在しない列を参照 |

テスト 24 ケース ([`viewDefinitionValidator.test.ts`](../../frontend/src/schemas/viewDefinitionValidator.test.ts))。

## maturity / draft-state policy との関係

ViewDefinition は通常リソース同様に maturity を持ち、`schema 違反でも保存可能、UI で警告可視化、committed への昇格時に解消する` という [`draft-state-policy.md`](draft-state-policy.md) の 5 原則に従う。

- `draft`: 列定義不完全 / 想定列数未達 でも保存可
- `review`: validator error 0 件、warning は許容
- `committed`: validator error 0 件 + warning も解消が望ましい (cf. retail 6 件の committed view-definition)

## 関連仕様

- [`screen-items.md`](screen-items.md) — 画面項目定義 (`Screen.items[]` の direction / binding / presentation)
- [`schema-governance.md`](schema-governance.md) — `schemas/v3/view-definition.v3.schema.json` 等のグローバル schema 変更ガバナンス
- [`schema-design-principles.md`](schema-design-principles.md) — schema をどう書くかの規範 (本 schema は Pattern B 複合参照を採用)
- [`draft-state-policy.md`](draft-state-policy.md) — maturity による設計途中許容
- [`sample-project-structure.md`](sample-project-structure.md) — `view-definitions/<id>.json` のディレクトリ配置

## Screen との連携 — presentation パターン (#762 / #1445)

`Screen.items[]` に `presentation.kind="table"` の screen-item を追加することで、
ViewDefinition の列定義を使い ProcessFlow 出力を画面に表示する。

```jsonc
// screens/<id>.json
{
  "id": "property-search-screen",
  "uuid": "22222222-2222-4222-8222-222222222222",
  "items": [
    { "id": "keyword", "label": "キーワード", "type": "string", "direction": "in", "binding": { "kind": "form", "path": "search.keyword" } },
    {
      "id": "searchButton",
      "label": "検索",
      "type": { "kind": "extension", "extensionRef": "realestate:button" },
      "direction": "out",
      "events": [
        {
          "id": "click",
          "handlerFlowId": "property-search-flow",
          "argumentMapping": { "keyword": "@screen.property-search-screen.item.keyword" }
        }
      ]
    },
    {
      "id": "resultRows",
      "label": "検索結果",
      "type": { "kind": "array", "itemType": "json" },
      "direction": "out",
      "binding": {
        "kind": "flowVariable",
        "processFlowId": "property-search-flow",
        "path": "rows"
      },
      "presentation": {
        "kind": "table",
        "viewDefinitionId": "property-list-view"
      }
    }
  ]
}
```

**設計方針**: ViewDefinition は「列定義・ソート・kind」専任、データ取得は ProcessFlow が担い、
ScreenItem の `binding` と `presentation` が両者を仲介する。ViewDefinition 側に filter/parameter binding ロジックは持たせない。

詳細は [`screen-items.md#F-viewer-項目`](screen-items.md) を参照。

## 範囲外 (別 ISSUE で進行中)

- **#763**: design.json の preview-only ダミーデータ vs 実バインディングのマーキング規約 — viewer screen-item で一覧バインディングしている場合に design.json 内のサンプル行をどう扱うか、関連話題

## 今後の拡張候補

- 業界拡張 `kind` の登録機構 (`extensions/<namespace>/view-definition-kinds.json`、現状 schema は受け入れるが extensions 側の宣言フォーマットは未確定)
- detail / calendar 各 kind 固有の必須フィールド早見表 (現状は list 中心の検証、他 kind は実例不足。kanban は上の「カンバン」)
