# SETUP.md — 画面の e2e の立て方 (実際のブラウザ)

シナリオの書き方は [`SCENARIO.md`](./SCENARIO.md)。本ファイルは、**試験が DB・backend・web を自分で立てて、終わったら消す**所を扱う (人や AI が手でサーバを起動しておかない)。

対象は generate-code の NestJS + Next.js の出力先 (package.json が 1 つ、`orm: prisma`、PostgreSQL か SQLite)。下の 4 つのファイルは、この形の小さな見本で通した (2026-12-10)。実際の出力先で形が違う所 (フォルダが `server/` と `web/` に分かれる) は、`cwd` とコマンドを合わせる。

## 置き場所と流し方

```
<アプリのルート>/
  playwright.config.ts
  e2e/
    env.ts               — 番号
    global-setup.ts      — DB・backend・web を立てて、終わったら消す
    <シナリオ>.e2e.spec.ts
    helpers/auth.ts      — ログイン (SCENARIO.md 11 章)
    helpers/db.ts        — 試験の行を作る・消す (SCENARIO.md 9・12 章)
    README.md            — PLACEHOLDER の解決表
```

アプリのルートで `npx playwright test` (別の場所に出力したときは `playwright.config.ts` と `e2e/` を写してから)。

## 準備

```bash
npm i -D @playwright/test
npx playwright install chromium    # @playwright/test の版に合うブラウザ。版を変えたら入れ直す
```

`.gitignore` に `.tmp/`・`test-results/`・`playwright-report/` を足す。Jest の E2E (backend) とファイル名が重ならないように、Jest の側の対象から `*.e2e.spec.ts` の画面の試験を外す (置き場所を分けるのが簡単)。

## 画面から backend に届くことを先に確かめる

生成する画面は、相対の `/api/…` を `fetch` する。web と backend の番号が違う構成では、`next.config` の `rewrites` (か前段の中継) が要る。generate-code が下の形で書く。無ければ足し (本番でも要る。最終レポートに書く)、`http://localhost:3001` のような向け先が書き込まれていれば、環境の値 `API_URL` を読む形に直す (直さないと、試験の画面が開発の backend につながる)。

```javascript
// next.config.mjs
export default { async rewrites() { return [{ source: '/api/:path*', destination: `${process.env.API_URL ?? 'http://127.0.0.1:3001'}/api/:path*` }]; } };
```

## ファイル

### `e2e/env.ts`

```typescript
// 番号は環境の値で変えられる (同じ PC で別の作業の試験と重ならないように)
export const API_PORT = Number(process.env.E2E_API_PORT ?? 43101);
export const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 43100);
```

### `playwright.config.ts`

```typescript
import { defineConfig } from '@playwright/test';
import { WEB_PORT } from './e2e/env';

export default defineConfig({
  testDir: './e2e',
  testMatch: '**/*.e2e.spec.ts',
  globalSetup: './e2e/global-setup.ts',
  workers: 1,
  fullyParallel: false,
  timeout: 30_000,
  reporter: 'list',
  use: { baseURL: `http://127.0.0.1:${WEB_PORT}`, browserName: 'chromium', headless: true, trace: 'retain-on-failure' },
});
```

### `e2e/global-setup.ts`

```typescript
// DB・backend・web を立てて、終わったら消す。自分が起動したものだけを止める。
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import { API_PORT, WEB_PORT } from './env';

const PG_IMAGE = 'postgres:15'; // techStack.database.version に合わせる (省略時 15)
const NEXT = 'node_modules/next/dist/bin/next';
const run = (cmd: string, args: string[], env: NodeJS.ProcessEnv = process.env) => execFileSync(cmd, args, { stdio: 'pipe', env });

async function waitFor(ok: () => Promise<boolean> | boolean, what: string, ms = 60_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { if (await ok()) return; } catch { /* まだ */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`${what} が上がらない`);
}

/** 番号が使われていたら止める (別のサーバに試験を当てないように) */
const assertFree = (port: number) => new Promise<void>((ok, ng) => {
  const s = net.createServer().once('error', () => ng(new Error(`番号 ${port} が使用中`)));
  s.listen(port, '127.0.0.1', () => s.close(() => ok()));
});

type Db = { url: string; dispose: () => void };

/** 試験用の DB を用意する。開発の DB は使わない (試験の後片付けや移行で中身が変わる) */
async function prepareDatabase(): Promise<Db> {
  // 1. 指定があればそれ。2. 開発コンテナ (docker が無い) は、開発の DB と同じサーバの `<名前>_e2e`。DB が無ければ prisma が作る
  const given = process.env.E2E_DATABASE_URL ?? sibling(process.env.DATABASE_URL);
  if (given) {
    if (!new URL(given).pathname.endsWith('_e2e')) throw new Error('試験の DB の名前は _e2e で終える');
    return { url: given, dispose: () => {} };
  }
  // 3. どちらも無ければ、使い捨てのコンテナ。ホスト側の番号は docker に選ばせる
  const name = `app-e2e-pg-${process.pid}`; // 同時に流しても重ならない名前
  const dispose = () => { try { run('docker', ['rm', '-f', name]); } catch { /* 立てる前に失敗した */ } };
  try {
    run('docker', ['run', '-d', '--rm', '--name', name, '-e', 'POSTGRES_USER=app', '-e', 'POSTGRES_PASSWORD=app', '-e', 'POSTGRES_DB=app_e2e', '-p', '127.0.0.1::5432', PG_IMAGE]);
    await waitFor(() => !!run('docker', ['exec', name, 'pg_isready', '-h', '127.0.0.1', '-U', 'app']), 'PostgreSQL');
    const port = run('docker', ['port', name, '5432/tcp']).toString().trim().split(':').pop();
    return { url: `postgresql://app:app@127.0.0.1:${port}/app_e2e`, dispose };
  } catch (e) {
    dispose();
    throw e;
  }
}

const sibling = (url?: string) => {
  if (!url) return undefined;
  const u = new URL(url);
  u.pathname = `${u.pathname.replace(/_e2e$/, '')}_e2e`;
  return u.toString();
};

export default async function globalSetup() {
  const children: ChildProcess[] = [];
  let db: Db | undefined;
  const teardown = async () => {
    // 終わるまで待つ (待たないと番号が空く前に次の試験が始まる)
    await Promise.all(children.map((c) => new Promise<void>((ok) => {
      if (c.exitCode !== null || c.signalCode !== null) return ok();
      c.once('exit', () => ok());
      c.kill();
    })));
    db?.dispose();
  };
  const start = (args: string[], env: NodeJS.ProcessEnv, log: string) => {
    const fd = fs.openSync(`.tmp/e2e/${log}`, 'w');
    children.push(spawn(process.execPath, args, { env, stdio: ['ignore', fd, fd] }));
  };
  try {
    fs.mkdirSync('.tmp/e2e', { recursive: true });
    await assertFree(API_PORT);
    await assertFree(WEB_PORT);

    db = await prepareDatabase();
    process.env.DATABASE_URL = db.url; // 試験のファイル (helpers/db.ts) もこの値を読む
    const env = { ...process.env, API_URL: `http://127.0.0.1:${API_PORT}` };

    // Prisma Client を作ってから、表と初期データ。版があれば版で作る (本番と同じ形にする)。DB の関数があれば、表のあと・初期データの前に流す
    run('npx', ['prisma', 'generate'], env);
    run('npx', ['prisma', ...(fs.existsSync('prisma/migrations') ? ['migrate', 'deploy'] : ['db', 'push', '--skip-generate'])], env);
    // DB の関数 (db-function) は db push が作らないので、push のあと・初期データの前に流す (ファイルがあるときだけ。CREATE OR REPLACE なので、版で作る出力先でも流してよい)
    if (fs.existsSync('prisma/db-functions.sql')) run('npx', ['prisma', 'db', 'execute', '--file', 'prisma/db-functions.sql', '--schema', 'prisma/schema.prisma'], env);
    if (fs.existsSync('prisma/seed.ts')) run('npx', ['tsx', 'prisma/seed.ts'], env);

    // backend と web は組み立ててから起動する (古い dist を試験しない)。npx / npm を挟まず node で起動すると、確実に止められる
    run('npm', ['run', 'build'], env);
    start(['dist/src/main'], { ...env, PORT: String(API_PORT) }, 'api.log');
    await waitFor(async () => !!(await fetch(`http://127.0.0.1:${API_PORT}/`)), 'backend');
    run(process.execPath, [NEXT, 'build'], env); // rewrites の向け先は、組み立てのときに埋まる
    start([NEXT, 'start', '-H', '127.0.0.1', '-p', String(WEB_PORT)], env, 'web.log');
    await waitFor(async () => (await fetch(`http://127.0.0.1:${WEB_PORT}/`)).status < 500, 'web');
  } catch (e) {
    await teardown();
    throw e;
  }
  return teardown;
}
```

### `e2e/<シナリオ>.e2e.spec.ts` (例)

```typescript
import { test, expect } from '@playwright/test';
test('入口から店舗一覧を開くと、初期データの店舗が出る', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await page.getByRole('link', { name: '店舗一覧' }).click();
  await expect(page.getByRole('heading', { name: '店舗一覧' })).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: '東京倉庫' })).toBeVisible();
  expect(errors).toEqual([]);
});
```

### DB の選び方

| 状況 | 使う DB |
|---|---|
| `E2E_DATABASE_URL` がある | その DB (postgresql は名前が `_e2e` で終わること) |
| 開発コンテナ (中に docker が無く、`DATABASE_URL` がある) | compose の `db` と同じサーバの `<名前>_e2e` (例 `app_e2e`)。無ければ `db push` / `migrate deploy` が作る。**開発の DB (`app`) は使わない** |
| どちらも無い | `docker run` の使い捨てのコンテナ |

手元の `DATABASE_URL` が共有・検証用のサーバを指しているときは、そのサーバに `<名前>_e2e` ができてしまうので、`E2E_DATABASE_URL` を指定する。

`PG_IMAGE` は `techStack.database.version` (省略時 15) に合わせる。`_e2e` の DB は流すたびに残るので、版を持たない出力先で表の形が合わなくなったら、その DB だけを消して流し直す。

**SQLite** (`database.type: sqlite`) は、`prepareDatabase`・`sibling`・`PG_IMAGE` を次の 1 つに置き換える (`import path from 'node:path';` を足す)。

```typescript
async function prepareDatabase(): Promise<Db> {
  const file = path.resolve('.tmp/e2e/test.db'); // 絶対パス (相対だと schema.prisma のフォルダからになる)
  fs.rmSync(file, { force: true });
  return { url: `file:${file}`, dispose: () => {} };
}
```

MySQL は流していない。雛形の `db` の利用者 `app` は `app` 以外の DB を作れないので、root で `app_e2e` を作って権限を与え、`E2E_DATABASE_URL` に指定する。

## 初期データと後片付け

DB の関数 (`db-function`) は、`db push` が作らないので、`global-setup.ts` が **push のあと・初期データの前に** `prisma/db-functions.sql` を流す (上の `global-setup.ts` の形。ファイルがあるときだけ。生成の手順: [`generate-code` の SKILL.md](../../../../generate-code/SKILL.md)「DB の関数」)。

初期データ (`seed-data`) は `global-setup.ts` が 1 回だけ入れる。試験の後片付けは**自分が作った行だけ**で、テーブルを丸ごと消さない ([`SCENARIO.md`](./SCENARIO.md) 9 章)。

流すのは `npx playwright test`。上がらないときは `.tmp/e2e/api.log`・`web.log` を読む。`next build` は `.next/` を作り直すので、同じ出力先で `next dev` を動かしたまま流さない。

## 認証 (`techStack.auth.method`)

| method | 立て方 |
|---|---|
| `none` | 何もしない |
| `session` | 試験用の利用者を seed する (パスワードはハッシュ)。画面からログインする helper (`loginViaUI`) |
| `jwt` | 同じく利用者を seed し、ログインの API で取る。試験の秘密鍵は `global-setup.ts` で環境の値に入れる (実の鍵を使わない) |
| `signedHeader` (前段の署名) | 試験の鍵を作る前段の偽物を `global-setup.ts` で立て (`API_URL` を偽物に向ける)、要求ごとに印を付けて backend へ中継する。終わったら閉じる |

`jwt` の鍵は、`global-setup.ts` の `env` に足す (backend と seed に渡る)。名前はアプリが読むものに合わせる。

```typescript
import { randomBytes } from 'node:crypto';
const env = { ...process.env, API_URL: `http://127.0.0.1:${API_PORT}`, JWT_SECRET: randomBytes(32).toString('hex') };
```

役ごとに見え方が違う画面は、**使えない役で 403 になること**も 1 本入れる。

## 試験の書き方

- **主な流れを 1 本通す**: 入口の画面から、リンクとボタンだけで目的の画面まで行く。`page.goto` で直接開くだけだと、画面どうしのリンクの欠けに気づけない
- 要素は `getByRole` / `getByLabel` で引く。`data-testid` は、生成した画面にあるときだけ使う (無ければ足さずに役と名前で引く)
- 操作の結果は、画面の表示と、DB の行 (`process.env.DATABASE_URL` を Prisma に渡して読む) の両方で確かめる
- DB は試験のファイル全体で 1 つ。試験ごとに自分の行を作り、ほかの試験と重ならないキーを使う。seed-data の行は読むだけで、書き換えない。状態を順に進める流れは `test.describe.configure({ mode: 'serial' })`
- 画面の読み直し (`refreshIntervalSeconds`) は、待たずに `page.clock` で時間を進める
- 固定の時間の待ち (`waitForTimeout`) を書かない。`expect(...).toBeVisible()` などの待つ確かめを使う
- 画面の例外 (`page.on('pageerror')`) が 0 であることを見る

## 落ちたとき

- 1 本だけを流し直して、揺れか本当の不具合かを分ける (`npx playwright test -g '<名前>'`)。`trace` は `npx playwright show-trace <zip>`
- 不具合が設計の欠け (リンクが無い・項目が無い) なら、生成物を手で直さず、設計を直して作り直す
- 番号が使用中で止まるときは、`E2E_API_PORT` / `E2E_WEB_PORT` を変える。**ほかの人や作業のプロセスは止めない**
