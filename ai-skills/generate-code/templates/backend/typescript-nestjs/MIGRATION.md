# TypeScript NestJS — 表の版 (prisma migrate) の足し方 (`orm: prisma`)

表の定義 (`tables/<tableId>.json`) → `prisma/schema.prisma` までは [`PRISMA_SCHEMA.md`](./PRISMA_SCHEMA.md) の写し方で作れる。本ファイルは、その先の **DB の表を、行を残したまま変える手順** (`prisma/migrations/` の版) を書く。

移行の SQL は、生成だけでは決まらない (列の改名か、削除と追加かは、前後の定義からは分からない)。**道具が出した SQL を下書きにして、読んで直してから版にする**。

## 実の DB に流してよい命令

**消えては困る DB に流してよいのは `prisma migrate deploy` と `prisma migrate resolve` だけ。** `migrate reset`・`migrate dev`・`db push --accept-data-loss`・`db push --force-reset` は、中身を捨ててよい使い捨ての DB だけ。起動や適用が失敗しても、これらを足して通さない (行が消える)。ずれを見つけて reset を求められたら、断って、版を書いて直す。

## いつ `db push` から移行に切り替えるか

| 状況 | 表の作り方 |
|---|---|
| 設計途中で、DB の中身を捨ててよい (開発の使い捨ての DB) | `npx prisma db push` (版を持たない。[`PRISMA_SCHEMA.md`](./PRISMA_SCHEMA.md)「DB の初期化」) |
| 消えては困る行を持つ DB がある、または作る直前 (本番・共有の検証環境) | 版を持つ (本ファイル)。以後、その DB には `db push` を流さない |

出力先に `prisma/migrations/` があれば、版を持っている。再生成で表が変わったときは、`schema.prisma` の更新だけで終わらせず、下の手順で版を足す。

## 最初の版 `0001_init`

`prisma/migrations/` が**無いときだけ**作る。DB は要らない。

```bash
mkdir -p prisma/migrations/0001_init
npx prisma migrate diff --from-empty --to-schema-datamodel prisma/schema.prisma --script > prisma/migrations/0001_init/migration.sql
printf 'provider = "postgresql"\n' > prisma/migrations/migration_lock.toml   # techStack.database.type に合わせる (mysql / sqlite / sqlserver)
```

作ったあと、下の表の最後の行のもの (CHECK・部分索引・trigger など) を、このファイルに手で足す (baseline する場合は、下のとおり次の版に書く)。

### すでに `db push` で作った DB がある場合 (baseline)

その DB に最初の版をそのまま当てると、`P3005` (空でない) で止まる。

1. `0001_init` は、**その DB が今持っている形**の `schema.prisma` から作る (表を変える前に作る。変えたあとなら、git の前の版の `schema.prisma` を取り出して `--to-schema-datamodel` に渡す)
2. 形が合うことを確かめる: `npx prisma migrate diff --from-url "$DATABASE_URL" --to-schema-datamodel <1 で使った schema> --exit-code` が 0。sqlite の `--from-url` の相対パスは、流したフォルダから解決される (`DATABASE_URL=file:./dev.db` のまま渡すと `P1003`)。`file:./prisma/dev.db` か絶対パスで渡す
3. 流さずに「当てた」と記録する: `npx prisma migrate resolve --applied 0001_init`
4. 以後は `npx prisma migrate deploy`

baseline するときは、手書きの分 (CHECK・部分索引・trigger) を `0001_init` に入れず、次の版 `0002_…` に書く。`db push` の DB にはその分が無いので、版にしておけば、空の DB にも baseline した DB にも同じように当たる。

## 版を足す

表を変えるたびに 1 つ足す。名前は `NNNN_<英小文字とアンダースコア>` (4 桁の連番)。Prisma は**名前の順**に当てる。すでに `prisma migrate dev` の日時の名前を使っている出力先は、その形を続ける (混ぜると順が崩れる)。

1. `prisma/schema.prisma` を、変わった表の定義に合わせる
2. 比べるための**空の使い捨ての DB** (shadow) を用意する。中身は毎回作り直されるので、**実の DB を指定しない** (`DATABASE_URL` をそのまま使わない)。postgresql は、開発の DB サーバに別の DB を 1 つ作り (`psql` は要らない)、URL の DB 名だけを変える

   ```bash
   echo 'CREATE DATABASE app_shadow;' | npx prisma db execute --url "$DATABASE_URL" --stdin   # 1 回だけ
   export SHADOW_DATABASE_URL="${DATABASE_URL%/*}/app_shadow"                                  # ?schema=… などの指定があれば付け直す
   ```

3. 下書きを出す (前の版を shadow に当てた形と、`schema.prisma` の差)

   ```bash
   mkdir -p prisma/migrations/0002_add_store_kind
   npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma \
     --shadow-database-url "$SHADOW_DATABASE_URL" --script > prisma/migrations/0002_add_store_kind/migration.sql
   ```

   sqlite は `--shadow-database-url "file:./shadow.db"` (流したフォルダからの相対。終わったら消す)
4. **SQL を全部読んで**、下の表に当たる所を直す。手で足した・直した行には `-- 手書き: <理由>` を書く
5. 下の「確かめる」を通してから commit する

`npx prisma migrate dev` は対話の道具で、AI の実行や CI のような非対話の環境では `non-interactive, which is not supported` で止まる。人が端末で使うなら、**使い捨ての DB に向けて** `migrate dev --create-only` で下書きを出し (ずれがあると、その DB の作り直しを求められる)、4 以降は同じ。

## 生成だけに任せない範囲

| 変更 | 道具が出す SQL | 直し方 |
|---|---|---|
| 列・表の**改名** | `DROP COLUMN` + `ADD COLUMN` (**値が消える**) | `ALTER TABLE … RENAME COLUMN …` / `RENAME TO …` に書き換える。設計の改名 (`designer__rename_entity`・カラムの物理名の変更) があったかを確かめる。索引・制約の名前の差は、下書きを出し直して見る |
| 行がある表への **NOT NULL の列**の追加 (既定値なし) | `ADD COLUMN … NOT NULL` (適用で失敗) | NULL 可で足す → `UPDATE` で埋める → `SET NOT NULL`。埋める値が設計に無ければ、利用者に聞く |
| NULL 可 → NOT NULL | `SET NOT NULL` (NULL の行があると失敗) | 先に `UPDATE … WHERE … IS NULL` |
| 型の変更・長さを縮める | `ALTER COLUMN … TYPE` (失敗か切り捨て) | `USING` で変換を書く。入らない値が無いかを先に数える |
| 値を別の列・表へ**移す** | 新しい列・表の作成と、古い列の削除 | 作成 → `INSERT … SELECT` / `UPDATE` で移す → 削除、の順に書く |
| 一意の追加 | `CREATE UNIQUE INDEX` (重複があると失敗) | 先に重複を直す。どの行を残すかは利用者に聞く |
| 列・表の**削除** | `DROP …` (`migrate diff --script` の出力には**警告が出ない**) | 下書きを `grep -nE "DROP|new_"` で調べ、消してよいことを利用者に確かめる |
| 表の定義の `kind=check`・部分索引・trigger・関数・DB の拡張 | **何も出ない** (Prisma の schema で表せない) | 手で書く |

**SQLite** は、列の改名や型の変更が表の作り直し (`new_<表>` を作り、`INSERT … SELECT` で写し、古い表を `DROP`) で出る。改名した列は `INSERT` と `SELECT` の両方から落ちるので、**写す列の並びが前の表の列より少なくないか**を見て、`INSERT INTO "new_Store" ("id", "title") SELECT "id", "name" FROM "Store"` のように足す。

最後の行のものは、`migrate diff` の差にも出ない (手で足しても差は 0 のまま。落としても、足し忘れても気づけない)。表の定義の `constraints[]` と突き合わせて確かめる。`db push` で作った DB にも無いので、試験の DB も `migrate deploy` で作る。

## 確かめる (版を足したら必ず)

1. **版と schema の差が 0**: 終了コード 0 (差があると 2)。review や CI の点検にもこれを使う

   ```bash
   npx prisma migrate diff --from-migrations prisma/migrations --to-schema-datamodel prisma/schema.prisma \
     --shadow-database-url "$SHADOW_DATABASE_URL" --exit-code
   ```

2. **空の DB** に `npx prisma migrate deploy` が通る
3. **行のある DB** に当てて、値が残る・移る: 使い捨ての場所に、`schema.prisma` と**新しい版を除いた** `migrations/` を写し、空の DB に `migrate deploy --schema <写し>/schema.prisma` → 直す前の形の行を `INSERT` → 本物の `migrate deploy` → `SELECT` で確かめる。改名・移し替え・NOT NULL 化がある版は、この確かめを省かない
4. 初期データ ([`SEED.md`](./SEED.md)) を 2 回流して通る

## DB の関数 (`db-function`)

汎用定義 `db-function` があるときの手順 (対象は PostgreSQL だけ)。**`prisma db push` も `migrate diff` も関数を作らない・見ない**ので、関数は版の SQL に自分で入れ、`db push` の出力先 (試験の DB・開発の DB) には書き出しの SQL を流す。

```bash
# Harmony のリポジトリで。--out は絶対パス。prisma/db-functions.sql は git に載せる固定の場所 (.tmp には置かない)
npm run export:db-functions -- <workspace> --out <出力先の絶対パス>/prisma/db-functions.sql
```

出力は、呼ばれる側が先の並びで、先頭に `SET check_function_bodies = false;` が付く。設計の関数を直したら、書き出し直して commit する。

- 版にする: **表を作る版より後**の版 (例 `0003_db_functions`) に、書き出した SQL をそのまま写す。`-- 手書き` の印は要らない (書き出しが正本)。関数の本体を直したときは、次の版に、直した関数の `CREATE OR REPLACE FUNCTION` だけを足す
- 引数の数・型・名前や返りの型を変えるときは、`CREATE OR REPLACE` では足りない。名前・返りの型は「cannot change」で通らず、**引数の数・型は別の関数 (オーバーロード) が増えて、古い関数が残る**。同じ版の先頭に、**前の引数の型の並びで** `DROP FUNCTION IF EXISTS <名前>(<前の引数の型>, …);` を書く。その関数を呼ぶ別の関数・view があれば、先にそちらを直す
- 版を持たない (`db push` のまま) ときは、**push のあとに**書き出しの SQL を流す: `npx prisma db execute --file prisma/db-functions.sql --schema prisma/schema.prisma` (ファイルがあるときだけ)。試験の DB の準備 (`globalSetup`。[`generate-tests` の SETUP.md](../../../../generate-tests/templates/e2e/playwright/SETUP.md)) と、本番用 `docker-compose.yml` の `command` も、`db push` → 関数 → 初期データ ([`SEED.md`](./SEED.md)) の順にする
- 版を持つ出力先でも、`prisma/db-functions.sql` は残す (現在の関数の全体。試験の DB の準備が、版を使わないときの流し込みに使う)。版との食い違いは、空の DB に版を当てた形と、`db-functions.sql` を流した形の関数の一覧で比べて確かめる
- 「確かめる」の 2 のあと、関数ができたかを見る: `SELECT proname FROM pg_proc WHERE proname = '<名前>'`

## 流し済みの版は書き換えない

- どこかの DB に当てた版は、消さない・直さない (`migrate deploy` は当て済みの版を飛ばすので、直しても反映されない)。直しは、次の版で書く
- 適用が途中で失敗すると、次の `deploy` は `P3009` で止まる。DB に半端な変更が残っていないかを見て (残っていれば戻す)、`npx prisma migrate resolve --rolled-back <版の名前>` のあと、SQL を直して `deploy` する。直してよいのは、**どの DB にも成功していない版**だけ
- 並行するブランチで同じ番号ができたら、まだ流していない方の番号を後ろに振り直し、「確かめる」をやり直す

## 切り替えたら直す所

生成の雛形は `db push` の形なので、版を持つ出力先では次を直す (雛形は「無いときだけ」作るので、直したものは再生成で戻らない)。

| ファイル | 直し |
|---|---|
| `docker-compose.yml` の `command` (雛形は `db push`。名前付きボリュームに行が残る) | `npx prisma db push --skip-generate` → `npx prisma migrate deploy` (済みの版は飛ばすので、起動のたびに流してよい。Dockerfile は `prisma/` を写すので、版も入る) |
| `README.md` の DB の初期化 | `migrate deploy` と、版の足し方 (本ファイルの要点) |
| `.devcontainer/devcontainer.json` の `postCreateCommand` に `db push` を足していたら | `migrate deploy` |
| 試験の DB の準備 (`globalSetup` など) | `migrate deploy` |

版のファイルは `designer__record_generation` の `outputs` に載せない (足すだけのもので、設計から作り直さない)。

## 生成の報告に書くこと

- 足した版の名前と、手で直した所 (改名・値の移し替え・CHECK など)
- 「確かめる」の 1〜4 の結果 (流せなかったものは、流せなかったと書く)
- 消える値がある変更は、その列・表

`orm: typeorm` は、同じ決まり (道具の SQL は下書き・流し済みは書き換えない・上の確かめ) に従う。TypeORM の道具 (`typeorm migration:generate`) の細かい手順は、まだ本手順に無い (報告に書く)。
