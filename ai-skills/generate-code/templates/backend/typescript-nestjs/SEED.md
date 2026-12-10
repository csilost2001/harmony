# TypeScript NestJS — 初期データ (seed-data) の流し込み

汎用定義 `seed-data` (`<dataDir>/generic-definitions/seed-data/*.json`。`tableId` と `rows[]`) があるとき、**何度流しても同じ結果になる** `prisma/seed.ts` を作る。仕様: `docs/spec/generic-definition-layer.md` 4.2.1 節。

## `npm run export:seed` との関係

`export:seed` (Harmony のリポジトリの命令) は、設計の `seed-data` を**値の正本のまま書き出す**道具。`seed.ts` は、それを元に作る。値を手で打ち直さない。

```bash
# Harmony のリポジトリで。--out の相対パスは Harmony のリポジトリから解決され、フォルダは作られないので、先に作って絶対パスで渡す
mkdir -p <出力先の絶対パス>/.tmp
npm run export:seed -- <workspace> --format json --out <出力先の絶対パス>/.tmp/seed.json   # [{ name, table, rows }]。table と行のキーは物理名
npm run export:seed -- <workspace> --format sql --out <出力先の絶対パス>/.tmp/seed.sql     # INSERT 文
```

- JSON の `table` は物理名。`prisma.<model>` の名前は [`PRISMA_SCHEMA.md`](./PRISMA_SCHEMA.md) の「model 名・カラム名の規則」で引く (`stores` → `prisma.store`)
- 行のキー (カラムの id か物理名) は物理名にそろう。`PRISMA_SCHEMA.md` のフィールド名は物理名なので、そのまま使える
- 無いテーブル・無いカラムがあると、何も書き出さず終了コード 1。設計を直してから生成する (`npm run check:design` でも出る)
- Harmony のリポジトリが手元に無いときは、MCP の `designer__list_designs` / `designer__get_design` で seed-data とテーブル定義を読み、同じ規則 (キーを物理名にそろえる) で作る
- `--format sql` は素の `INSERT` なので、**空の DB に 1 回だけ**流す用。2 回流すと重複するか一意の制約で失敗する。識別子は `"…"` で囲むので、MySQL は `ANSI_QUOTES` が要る。アプリの起動や試験で繰り返し流すのは `seed.ts`

## `prisma/seed.ts` の形

```typescript
// 初期データ (seed-data) を入れる。何度流しても同じ (既にある行は触らない)。使い方: npm run db:seed
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  // StoreMasterSeed → stores (一意: store_code)
  for (const r of [
    { store_code: 'TOKYO', name: '東京倉庫', region: '関東', is_active: true },
  ]) {
    await prisma.store.upsert({ where: { store_code: r.store_code }, update: {}, create: r });
  }
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error(e);
    await prisma.$disconnect();
    process.exit(1);
  });
```

`package.json` に `"db:seed": "tsx prisma/seed.ts"` と `tsx` を足す。本番のイメージ (`npm ci --omit=dev`) の中でも流すなら、`tsx` は `dependencies` に入れる。

## 決まり

| 項目 | 決まり |
|---|---|
| 順 | **参照される表が先** (外部キーの親 → 子)。循環や自己参照は、参照の列を空で入れてから、あとで埋める |
| 行を見分けるキー | 行がすべて値を持つ一意なもの。主キー → 一意の列 → 一意の組、の順に選ぶ。一意の組に **null が入る行は `upsert` できない** (`Argument … must not be null`) ので、`findFirst` で探して、無ければ `create` |
| 一意なものが無い表 | 中身を見分ける列で `findFirst` し、無ければ `create`。何で見分けたかをコメントに書く |
| 既にある行 | `update: {}` (触らない)。運用で直した値を、流し直しで戻さない。設計の値で上書きしたい表があれば、利用者に確かめる |
| 参照の値 | 子の行が親を番号で指すなら、親の行も**その番号を持っていること**。持っていなければ、親を作った戻り値か一意の列で引く。どれにも当たらなければ、生成せず報告する |
| 自動採番の列に番号を指定した (postgresql) | 採番は進まないので、次の追加が重複で失敗する。入れたあとに `` await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"<表>"', 'id'), (SELECT MAX("id") FROM "<表>"))`) `` |
| `DATE` / `TIMESTAMP` | `new Date(...)` で渡す (`'2026-01-01'` の文字のままだと失敗する)。時刻帯の無い時刻は、どの時刻帯かを設計で確かめて `+09:00` / `Z` を付ける |
| `INTEGER` / `BOOLEAN` | JSON の値は設計に書いたまま (`"10"`・`"true"` の文字のこともある)。列の型を見て `Number()`・真偽値に直してから渡す (`export:seed` の SQL は直して出すが、JSON は直さない) |
| `DECIMAL` / `BIGINT` | 数か、数の文字で渡す。精度が落ちる大きさの `DECIMAL` は文字で |
| 書かない列 | 行に無い列は書かない (DB の既定値になる)。`CURRENT_TIMESTAMP` などの式は、値として書かず列を省く |
| 状態の列 | 状態遷移 (`state-machine`) の列に入れる値は、状態の一覧にあること。作るときに使える状態の決まりがあれば、それにも合わせる ([`STATE_MACHINE.md`](./STATE_MACHINE.md)) |
| 秘密 | パスワード・鍵を seed-data の値のまま入れない。パスワードの列はハッシュにして入れ、元の値は環境の値で渡す |

## いつ流すか・確かめ

- 表を作ったあと: `npx prisma migrate deploy` (版が無ければ `db push`) → `npm run db:seed`
- **2 回流して、2 回とも通り、行の数が変わらない**ことを確かめる。使い捨ての DB で流せないときは、流していないと報告する
- 本番に最初の行を入れる方法 (`seed.ts` を流すか、SQL を 1 回流すか) は、README に書く
- 本番の DB で行の値を直す・消すのは、初期データの流し直しではできない。移行の版で書く ([`MIGRATION.md`](./MIGRATION.md))

## 記録

`prisma/seed.ts` は `designer__record_generation` に `{ kind: "table", id }` (入れる表) を元にして載せる。**seed-data の変更は、記録の検出に入らない**ので、seed-data を直したら `seed.ts` を作り直す。
