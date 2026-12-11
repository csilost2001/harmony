// SETUP.md の global-setup.ts (SQLite の版)。diary は単一の package.json の形にそろえた前提 (PLACEHOLDER: apps/api・apps/web に分かれる場合は cwd とコマンドを合わせる)
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { API_PORT, WEB_PORT } from './env';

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

async function prepareDatabase(): Promise<Db> {
  const file = path.resolve('.tmp/e2e/test.db'); // 絶対パス (相対だと schema.prisma のフォルダからになる)
  fs.rmSync(file, { force: true });
  return { url: `file:${file}`, dispose: () => {} };
}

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
    // 認証は JWT。試験だけの秘密鍵を毎回作る (実の鍵を使わない)。PLACEHOLDER: アプリが読む環境の値の名前に合わせる
    const env = { ...process.env, API_URL: `http://127.0.0.1:${API_PORT}`, JWT_SECRET: randomBytes(32).toString('hex') };

    // Prisma Client を作ってから、表と初期データ。版があれば版で作る (本番と同じ形にする)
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
