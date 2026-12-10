# SETUP.md — 画面の e2e の立て方 (実際のブラウザ)

シナリオの書き方は [`SCENARIO.md`](./SCENARIO.md)。本ファイルは、**試験が DB・backend・web を自分で立てて、終わったら消す**所を扱う (人や AI が手でサーバを起動しておかない)。

対象は generate-code の NestJS + Next.js の出力先 (package.json が 1 つ、`orm: prisma`、PostgreSQL)。下の 4 つのファイルは、この形の小さな見本で通した (2026-12-10)。実際の出力先で形が違う所 (フォルダが `server/` と `web/` に分かれる、DB が違う) は、`cwd` とコマンドを合わせる。

## 準備

```bash
npm i -D @playwright/test
npx playwright install chromium    # @playwright/test の版に合うブラウザ。版を変えたら入れ直す
```

`.gitignore` に `.tmp/`・`test-results/` を足す。Jest の E2E (backend) とファイル名が重ならないように、Jest の側の対象から `*.e2e.spec.ts` の画面の試験を外す (置き場所を分けるのが簡単)。

## 画面から backend に届くことを先に確かめる

生成する画面は、相対の `/api/…` を `fetch` する。web と backend の番号が違う構成では、`next.config.mjs` の `rewrites` (か前段の中継) が無いと届かない。無ければ足す (本番でも要る。最終レポートに書く)。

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

const NAME = `app-e2e-pg-${process.pid}`; // 同時に流しても重ならない名前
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

export default async function globalSetup() {
  const children: ChildProcess[] = [];
  const teardown = async () => {
    // 終わるまで待つ (待たないと番号が空く前に次の試験が始まる)
    await Promise.all(children.map((c) => new Promise<void>((ok) => {
      if (c.exitCode !== null || c.signalCode !== null) return ok();
      c.once('exit', () => ok());
      c.kill();
    })));
    try { run('docker', ['rm', '-f', NAME]); } catch { /* 立てる前に失敗した */ }
  };
  const start = (args: string[], env: NodeJS.ProcessEnv, log: string) => {
    const fd = fs.openSync(`.tmp/e2e/${log}`, 'w');
    children.push(spawn(process.execPath, args, { env, stdio: ['ignore', fd, fd] }));
  };
  try {
    fs.mkdirSync('.tmp/e2e', { recursive: true });
    await assertFree(API_PORT);
    await assertFree(WEB_PORT);

    // DB: 使い捨て。ホスト側の番号は docker に選ばせる
    run('docker', ['run', '-d', '--rm', '--name', NAME, '-e', 'POSTGRES_USER=app', '-e', 'POSTGRES_PASSWORD=app', '-e', 'POSTGRES_DB=app', '-p', '127.0.0.1::5432', 'postgres:16']);
    await waitFor(() => !!run('docker', ['exec', NAME, 'pg_isready', '-h', '127.0.0.1', '-U', 'app']), 'PostgreSQL');
    const dbPort = run('docker', ['port', NAME, '5432/tcp']).toString().trim().split(':').pop();
    process.env.DATABASE_URL = `postgresql://app:app@127.0.0.1:${dbPort}/app`; // 試験のファイルからも読める
    const env = { ...process.env, API_URL: `http://127.0.0.1:${API_PORT}` };

    // 表と初期データ。版があれば版で作る (本番と同じ形にする)
    run('npx', ['prisma', ...(fs.existsSync('prisma/migrations') ? ['migrate', 'deploy'] : ['db', 'push', '--skip-generate'])], env);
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

流すのは `npx playwright test`。上がらないときは `.tmp/e2e/api.log`・`web.log` を読む。`next build` は `.next/` を作り直すので、同じ出力先で `next dev` を動かしたまま流さない。

## 認証 (`techStack.auth.method`)

| method | 立て方 |
|---|---|
| `none` | 何もしない |
| `session` | 試験用の利用者を seed する (パスワードはハッシュ)。画面からログインする helper (`loginViaUI`) |
| `jwt` | 同じく利用者を seed し、ログインの API で取る。試験の秘密鍵は `global-setup.ts` で環境の値に入れる (実の鍵を使わない) |
| `signedHeader` (前段の署名) | 試験の鍵を作る前段の偽物を `global-setup.ts` で立て (`API_URL` を偽物に向ける)、要求ごとに印を付けて backend へ中継する。終わったら閉じる |

役ごとに見え方が違う画面は、**使えない役で 403 になること**も 1 本入れる。

## 試験の書き方

- **主な流れを 1 本通す**: 入口の画面から、リンクとボタンだけで目的の画面まで行く。`page.goto` で直接開くだけだと、画面どうしのリンクの欠けに気づけない
- 要素は `getByRole` / `getByLabel` で引く。`data-testid` は、生成した画面にあるときだけ使う (無ければ足さずに役と名前で引く)
- 操作の結果は、画面の表示と、DB の行 (`process.env.DATABASE_URL` を Prisma に渡して読む) の両方で確かめる
- DB は試験のファイル全体で 1 つ。試験ごとに自分の行を作り、ほかの試験と重ならないキーを使う。状態を順に進める流れは `test.describe.configure({ mode: 'serial' })`
- 画面の読み直し (`refreshIntervalSeconds`) は、待たずに `page.clock` で時間を進める
- 固定の時間の待ち (`waitForTimeout`) を書かない。`expect(...).toBeVisible()` などの待つ確かめを使う
- 画面の例外 (`page.on('pageerror')`) が 0 であることを見る

## 落ちたとき

- 1 本だけを流し直して、揺れか本当の不具合かを分ける (`npx playwright test -g '<名前>'`)。`trace` は `npx playwright show-trace <zip>`
- 不具合が設計の欠け (リンクが無い・項目が無い) なら、生成物を手で直さず、設計を直して作り直す
- 番号が使用中で止まるときは、`E2E_API_PORT` / `E2E_WEB_PORT` を変える。**ほかの人や作業のプロセスは止めない**
