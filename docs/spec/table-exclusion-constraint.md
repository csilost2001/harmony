---
description: "テーブルの排他制約 (期間の重なりを断る・PostgreSQL の EXCLUDE)。設計の形・DDL の書き出しと取り込み・点検・画面・MCP"
status: current
category: design
---

# テーブルの排他制約 (期間の重なりを断る)

「同じ対象について、有効期間 (開始日〜終了日) が重なる行を作らせない」という規則を、テーブルの設計に書く (#1846)。チェック制約は 1 行の中の式しか書けず、行をまたぐ期間の重なりは表せない。PostgreSQL では排他制約 (`EXCLUDE USING gist (...)`) で守れるので、それをテーブルの制約の 1 つの種類 `exclusion` として持つ。

## 1. 設計の形 (`schemas/v3/table.v3.schema.json` の `ExclusionConstraint`)

```json
{
  "id": "no-overlap",
  "kind": "exclusion",
  "physicalName": "contracts_no_overlap",
  "method": "gist",
  "elements": [
    { "columnId": "target-id", "operator": "=" },
    { "expression": "daterange(valid_from, valid_to, '[]')", "operator": "&&" }
  ],
  "where": "deleted_at IS NULL",
  "description": "同じ対象で、有効期間が重ならない"
}
```

| 欄 | 意味 |
|---|---|
| `elements` (必須、1 つ以上) | 比べる要素と演算子の組。どの 2 行も、全部の組が真になってはいけない。要素は列 (`columnId`) か式 (`expression`) のどちらか 1 つ |
| `operator` | 比べる演算子。点検が確かめる一覧: `=` (同じ値)・`<>` `!=` (違う値)・`&&` (範囲が重なる)・`-|-` (範囲が隣り合う)・`~=` (同じ形)。PostgreSQL の EXCLUDE は交換できる演算子 (a op b と b op a が同じ) だけを受け付けるので、`<<` `>>` `&<` `&>` `@>` `<@` は入れない。スキーマは演算子の文字の形だけを見る |
| `method` (任意) | 使う索引の種類。`gist` (既定) か `spgist` |
| `where` (任意) | 条件つきの範囲 (WHERE の式)。満たす行だけを比べる |
| `physicalName`・`description` | ほかの制約と同じ |

**決めた理由**: 業務の設計で表せる最小の形にした。期間は多くの業務で「開始日・終了日の 2 列」なので、列 1 つでは表せない (範囲の型の列を持たない)。そこで要素を「列か式」にし、期間は式 (`daterange(開始, 終了, '[]')`) で書く。式は CHECK 制約と同じく SQL をそのまま持つ。

**選ばなかった案**:

- 既存の欄・拡張で表す … CHECK 制約の式は 1 行の中しか表せず、DDL に出しても PostgreSQL が受け付けない。拡張 (`extensions/`) は処理フローの工程・型の仕組みで、テーブルの制約には無い。インデックスの `where` と `method: gist` では一意しか表せず、重なりは表せない
- 「対象の列・開始の列・終了の列」を持つ期間専用の形 … 分かりやすいが、範囲の端の含み方 (`[]` / `[)`)・時刻の範囲 (`tstzrange`)・対象の列が 2 つ以上・`<>` などに広げるたびに欄が増える。専用の形は、画面の「期間の重なりを断る形にする」の補助で作る (下の 4 章)
- 演算子をスキーマの enum にする … PostgreSQL の演算子は拡張で増える。スキーマは形だけを見て、使える一覧は点検が持つ (一覧にない演算子は点検のエラー)

## 2. DDL の書き出し (`shared/src/ddl.ts`)

- **PostgreSQL**: `ALTER TABLE contracts ADD CONSTRAINT contracts_no_overlap EXCLUDE USING gist (target_id WITH =, (daterange(valid_from, valid_to, '[]')) WITH &&) WHERE (deleted_at IS NULL);`。列は物理名 (引用符つき)、式は括弧で囲む
  - gist で、範囲でない値 (列・範囲を作る関数 `daterange(…)` などでない式) に `=` / `<>` / `!=` を使うときは、拡張 `btree_gist` が要る。版の差分 (ALTER の差分) で排他制約を足すときも同じ案内を出す。その前に、案内のコメントと宣言の文 (`-- CREATE EXTENSION IF NOT EXISTS btree_gist;`) を出す。**仮の決め**: 宣言はコメントにする (拡張を入れるのはデータベースに 1 回だけで、権限の要る操作のため、DDL を流すたびには実行させない)
- **PostgreSQL のほか** (MySQL・Oracle・SQL Server・SQLite・標準 SQL): 出さない。代わりに `-- 排他制約 … は、この DB (mysql) では表せないので出していません (PostgreSQL だけが表せます。アプリの処理で守ってください)` のコメントを出す。版の差分 (ALTER の差分) も同じ
- 画面の DDL の表示・`designer__generate_ddl`・設計書の DDL は、同じ関数を使う

## 3. DDL の取り込み (`shared/src/importers/ddl.ts`)

- `CREATE TABLE` の中の `[CONSTRAINT 名前] EXCLUDE …` と、`ALTER TABLE … ADD [CONSTRAINT 名前] EXCLUDE …` (pg_dump の形) を、排他制約にする。要素が列の名前なら `columnId`、ほかは式 (外側の括弧を外す)。`WHERE (…)` は `where` に。`gist` は既定なので `method` を書かない
- 読めない形は、取り込まずに「読み飛ばしたもの」に理由つきで出す (`designer__import_ddl` の予行の `skipped`): 演算子クラス・並びつきの要素 (`col gist_int4_ops`・`lower(code) DESC`)・gist / spgist でない索引の種類・一覧にない演算子・`INCLUDE (…)`・`WITH (…)`・`USING INDEX TABLESPACE`・`DEFERRABLE` などの後ろの句・テーブルに無い列

## 4. 点検・画面・MCP

- **点検** (`shared/src/analysis/designLint.ts`。種類 `table-exclusion`): 要素が無い・列と式の両方 / どちらも無い・列がテーブルに無い・演算子が一覧に無い・索引の種類が gist / spgist でない は **エラー**。ワークスペースの DB (`techStack.database.type`) が PostgreSQL でないときは「この DB では表せない」の **警告** (DB が決まっていなければ、DB の点検はしない)
- **画面** (テーブルの編集 → 制約 → 「制約を追加」→「排他制約」): 要素 (列か式・演算子) を足す・直す・消す、索引の種類、条件つきの範囲を書ける。「期間の重なりを断る形にする」で、対象の列・開始の列・終了の列を選ぶと、`対象 WITH =` と `<範囲の関数>(開始, 終了, '[]') WITH &&` の 2 つの要素にする (範囲の関数は開始の列の型で決める: DATE は `daterange`・TIMESTAMP は `tsrange`・INTEGER は `int4range`・BIGINT は `int8range`・DECIMAL は `numrange`)。閉じるときは、空の要素 (列も式も無い) だけを外し、要素が 1 つも無ければ制約ごと消す。列を消しても、排他制約は黙って変えない (要素を外すと規則の意味が変わるため。消した列を指す要素は、点検が「列がありません」のエラーで知らせる)。一覧には `EXCLUDE` の印と要約を出す
- **生成**: コード生成の手引き (`generationBrief`) に、排他制約の規則と「PostgreSQL のほかの DB では、登録・更新の処理で重なる行が無いことを確かめる」を出す。テストデータの生成は排他制約を考慮せず、その旨を警告する。DB の関数の使われ方は、要素の式と条件も見る
- **MCP**: 制約の 1 つとして、`designer__patch_design` (`kind: "table"`・`/constraints/[id=…]`) で足す・直す・消せる (スキーマの形で確かめる)。`designer__get_table` などの読み取りは、そのまま返す

## 5. 限りと残り

- 点検は、式の中で使っている列が消えたかどうかを見ない (式は SQL をそのまま持つため)。DDL を流すときに PostgreSQL が知らせる
- `spgist` で範囲でない値を比べるときの演算子クラスは、点検も案内もしない (btree_gist は gist だけの拡張)

## 6. 試験

- スキーマ: `frontend/src/schemas/exclusion-constraint.schema.test.ts`
- DDL の書き出し・取り込み・点検: `shared/src/exclusionConstraint.test.ts`
- 画面: `frontend/src/components/table/ConstraintsTab.test.tsx` (排他制約)・`frontend/src/store/tableStore.test.ts` (列を消したとき)・E2E `frontend/e2e/table-edit.spec.ts` の「排他制約」
- MCP: `backend/src/designPart.test.ts` (排他制約を足す・直す・消す)
