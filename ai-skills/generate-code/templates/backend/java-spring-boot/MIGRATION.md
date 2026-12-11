# Java Spring Boot — Flyway Migration SQL テンプレート

ProcessFlow の `lineage.writes` で参照されるテーブルについて、Flyway 形式の DDL を生成する。
テーブル定義 JSON から列定義を読んで CREATE TABLE 文を構築する。

## フィールドマッピング

| ProcessFlow / テーブル定義 | Flyway SQL |
|---|---|
| `tables[].physicalName` | `CREATE TABLE {{physicalName}} (...)` |
| `tables[].columns[].physicalName` | 列名 |
| `tables[].columns[].dataType` | DB 型 (`techStack.database.type` で分岐) |
| `tables[].columns[].notNull: true` | `NOT NULL` |
| `tables[].columns[].unique: true` | `UNIQUE` / `CONSTRAINT uq_... UNIQUE (...)` |
| `tables[].columns[].primaryKey: true` | `PRIMARY KEY` |
| `tables[].columns[].foreignKey` | `REFERENCES other_table(id)` |
| `tables[].constraints[]` | `CHECK`, `UNIQUE` 制約 |

## テンプレート本体 (PostgreSQL)

```sql
-- Flyway migration: V1__create_{{table.physicalName}}.sql
-- ProcessFlow: {{processFlow.meta.id}} ({{processFlow.meta.name}})
-- 生成: /generate-code スキルにより自動生成

CREATE TABLE {{table.physicalName}} (
    id          BIGSERIAL PRIMARY KEY,
    -- カラム (テーブル定義の columns[] から展開):
    -- 例: order_number  VARCHAR(20)     NOT NULL UNIQUE,
    -- 例: customer_id   BIGINT          NOT NULL REFERENCES customers(id),
    -- 例: status        VARCHAR(20)     NOT NULL DEFAULT 'pending',
    -- 例: total_amount  BIGINT          NOT NULL,
    -- 例: payment_method VARCHAR(30),
    -- 例: note          TEXT,
    -- 例: ordered_at    TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
    created_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- インデックス (よく参照される FK カラム)
CREATE INDEX idx_{{table.physicalName}}_customer_id ON {{table.physicalName}}(customer_id);

-- CHECK 制約 (tables[].constraints[] から展開)
-- 例: ALTER TABLE {{table.physicalName}}
--     ADD CONSTRAINT chk_{{table.physicalName}}_payment_method
--     CHECK (payment_method IN ('credit_card', 'bank_transfer', 'cod'));

COMMENT ON TABLE {{table.physicalName}} IS '{{table.name}} — ProcessFlow {{processFlow.meta.name}}';
```

## テンプレート本体 (MySQL — database.type=mysql)

```sql
-- Flyway migration: V1__create_{{table.physicalName}}.sql

CREATE TABLE {{table.physicalName}} (
    id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
    -- カラム:
    -- 例: order_number  VARCHAR(20)     NOT NULL,
    -- 例: customer_id   BIGINT UNSIGNED NOT NULL,
    -- 例: status        VARCHAR(20)     NOT NULL DEFAULT 'pending',
    created_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at  DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    -- CONSTRAINT ck_...
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
```

## techStack.database.type 別の型変換

| 論理型 | PostgreSQL | MySQL |
|---|---|---|
| 自動連番主キー | `BIGSERIAL PRIMARY KEY` | `BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY` |
| 文字列 | `VARCHAR(n)` / `TEXT` | `VARCHAR(n)` / `LONGTEXT` |
| 整数 | `INTEGER` / `BIGINT` | `INT` / `BIGINT UNSIGNED` |
| 真偽値 | `BOOLEAN` | `TINYINT(1)` |
| 日時 | `TIMESTAMP` | `DATETIME` |
| 金額 | `BIGINT` (税込円、小数なし) / `NUMERIC(15,2)` | 同左 |

## シーケンス (sequences[] がある場合)

```sql
-- PostgreSQL シーケンス (harmony.json entities.sequences[] から展開)
CREATE SEQUENCE seq_order_number START 1 INCREMENT 1;
```

## Flyway バージョン番号規約

- `V1__create_<table>.sql` — テーブル作成 (初回)
- `V2__add_<column>_to_<table>.sql` — カラム追加
- `V3__create_index_<table>_<column>.sql` — インデックス追加

## 版を足すときの決まり

- すでに版があるときは、`V1__` を書き直さず、**次の番号の版を足す**。どこかの DB に当てた版は直さない (Flyway は中身の違いを見つけて起動を止める)
- 版の SQL は、前の版の形と、今の表の定義の差から書く。列の改名は `RENAME COLUMN` (削除 + 追加にすると値が消える)。行がある表への NOT NULL の列は「NULL 可で足す → 埋める → NOT NULL」。値を移すときは「作る → 写す → 消す」の順。消える値があるときは、利用者に確かめる
- 行を入れた DB (1 つ前の版まで当てたもの) に新しい版を当てて、値が残る・移ることを確かめる

## DB の関数 (db-function)

汎用定義 `db-function` (PostgreSQL だけが対象) があれば、`npm run export:db-functions -- <workspace> --out <絶対パス>/.tmp/db-functions.sql` (Harmony のリポジトリの命令。呼ばれる側が先の並びで、先頭に `SET check_function_bodies = false;` が付く) で書き出した `CREATE OR REPLACE FUNCTION` を、**表を作る版より後**の版 `V<次の番号>__db_functions.sql` に写す。直したときは、次の版に直した関数だけを足す。繰り返しの版 `R__db_functions.sql` (中身が変わると流し直される) にしてもよい。**引数の数・型・名前、返りの型を変えるときは、`CREATE OR REPLACE` では足りない** (名前・返りの型は通らず、引数の数・型は別のオーバーロードが増えて古い関数が残る)。同じ版の先頭に、前の引数の型の並びで `DROP FUNCTION IF EXISTS <名前>(<前の引数の型>, …);`。DB が PostgreSQL でなければ作らず、報告に書く。

## 初期データ (seed-data)

値は `npm run export:seed -- <workspace> --format sql` (Harmony のリポジトリの命令。行のキーを物理名にそろえ、無いテーブル・カラムがあれば失敗する) を元にし、打ち直さない。何度流しても同じになる形 (PostgreSQL は `INSERT … ON CONFLICT DO NOTHING`、MySQL は `INSERT … ON DUPLICATE KEY UPDATE <列> = <列>`。`INSERT IGNORE` は重複以外の誤りも警告にしてしまうので使わない。`export:seed` は識別子を `"…"` で囲むので、MySQL はバッククォートに直すか `ANSI_QUOTES` にする。一意の制約が無い表は `WHERE NOT EXISTS`) に直して、版 `V<次の番号>__seed_<table>.sql` にする。参照される表が先。あとで値を変えるときは、次の版で書く。この手順は、まだ見本で確かめていない (生成の報告に書く)。
