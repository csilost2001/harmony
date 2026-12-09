// 鍵を取ってから呼ぶ (client credentials) の部品と、秘密情報の読み方を確かめる (#1631)。
// 流し方: リポジトリの根で npx tsx --test ai-skills/generate-code/golden-examples/retail-external-nestjs/test/client-credentials.test.ts
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ClientCredentialsTokens, TokenError } from '../src/external/client-credentials';
import { readSecret, secretEnvName } from '../src/external/secrets';

type Reply = { status: number; body?: unknown; delayMs?: number };
let replies: Reply[] = [];
let received: Array<{ auth?: string; ctype?: string; body: string }> = [];
let server: http.Server;
let tokenUrl = '';
before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ auth: req.headers.authorization, ctype: req.headers['content-type'], body });
      const r = replies.shift() ?? { status: 500 };
      const send = () => { if (res.destroyed) return; res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(r.body === undefined ? '' : JSON.stringify(r.body)); };
      if (r.delayMs) setTimeout(send, r.delayMs); else send();
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  tokenUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/oauth2/token`;
});
after(() => new Promise<void>((ok) => { server.closeAllConnections(); server.close(() => ok()); }));
beforeEach(() => { replies = []; received = []; });

const make = (now?: () => number, extra: Partial<ConstructorParameters<typeof ClientCredentialsTokens>[0]> = {}) =>
  new ClientCredentialsTokens({ tokenUrl, clientId: 'harbor', clientSecret: 's3cr:et', audience: 'https://runner.example', scope: 'runner:invoke', ...extra }, now);

describe('鍵を取ってから呼ぶ (client credentials)', () => {
  it('client の id と secret を Basic で送り、grant_type・audience・scope を form で送る', async () => {
    replies = [{ status: 200, body: { access_token: 'tok-1', token_type: 'Bearer', expires_in: 600 } }];
    assert.equal(await make().get(), 'tok-1');
    assert.equal(received[0].auth, `Basic ${Buffer.from('harbor:s3cr%3Aet').toString('base64')}`);
    assert.equal(received[0].ctype, 'application/x-www-form-urlencoded');
    const p = new URLSearchParams(received[0].body);
    assert.deepEqual([p.get('grant_type'), p.get('audience'), p.get('scope')], ['client_credentials', 'https://runner.example', 'runner:invoke']);
  });

  it('期限の少し前まで使い回し、過ぎたら取り直す (10 分の鍵なら 60 秒前)', async () => {
    let t = 0;
    const tokens = make(() => t);
    replies = [{ status: 200, body: { access_token: 'a', expires_in: 600 } }, { status: 200, body: { access_token: 'b', expires_in: 600 } }];
    assert.equal(await tokens.get(), 'a');
    t = 539_000; // 期限 600 秒の 61 秒前
    assert.equal(await tokens.get(), 'a');
    assert.equal(received.length, 1);
    t = 540_000; // 60 秒前
    assert.equal(await tokens.get(), 'b');
    assert.equal(received.length, 2);
  });

  it('短い鍵 (60 秒) は、期限の 1 割前に取り直す', async () => {
    let t = 0;
    const tokens = make(() => t);
    replies = [{ status: 200, body: { access_token: 'a', expires_in: 60 } }, { status: 200, body: { access_token: 'b', expires_in: 60 } }];
    await tokens.get();
    t = 53_000;
    assert.equal(await tokens.get(), 'a');
    t = 54_000;
    assert.equal(await tokens.get(), 'b');
  });

  it('同時に呼ばれても、取りに行くのは 1 本だけ', async () => {
    replies = [{ status: 200, body: { access_token: 'one', expires_in: 600 }, delayMs: 50 }];
    const tokens = make();
    const got = await Promise.all([tokens.get(), tokens.get(), tokens.get()]);
    assert.deepEqual(got, ['one', 'one', 'one']);
    assert.equal(received.length, 1);
  });

  it('invalidate() (相手が 401 を返した) のあとは、期限の前でも取り直す', async () => {
    replies = [{ status: 200, body: { access_token: 'old', expires_in: 600 } }, { status: 200, body: { access_token: 'new', expires_in: 600 } }];
    const tokens = make();
    assert.equal(await tokens.get(), 'old');
    tokens.invalidate();
    assert.equal(await tokens.get(), 'new');
  });

  it('取り先の誤りは TokenError。応答の本文は文言に載せない', async () => {
    replies = [{ status: 401, body: { error: 'invalid_client', secret_echo: 's3cr:et' } }];
    await assert.rejects(make().get(), (e: unknown) => e instanceof TokenError && e.status === 401 && !e.message.includes('s3cr'));
    replies = [{ status: 200, body: { token_type: 'Bearer' } }];
    await assert.rejects(make().get(), /access_token がありません/);
    replies = [{ status: 200, body: { access_token: 'x', token_type: 'mac' } }];
    await assert.rejects(make().get(), /bearer ではありません/);
  });

  it('取り先が本文の途中で止まっても、時間切れで TokenError (取得を終わらせる)', async () => {
    const stall = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"access_token":'); }); });
    await new Promise<void>((ok) => stall.listen(0, '127.0.0.1', ok));
    try {
      const t = new ClientCredentialsTokens({ tokenUrl: `http://127.0.0.1:${(stall.address() as AddressInfo).port}/token`, clientId: 'a', clientSecret: 'b', timeoutMs: 100 });
      const t0 = Date.now();
      await assert.rejects(t.get(), /時間内に答えませんでした/);
      assert.ok(Date.now() - t0 < 1000);
    } finally { stall.closeAllConnections(); stall.close(); }
  });

  it('invalidate(拒まれた鍵) は、いまの鍵と同じときだけ捨てる', async () => {
    replies = [{ status: 200, body: { access_token: 'a', expires_in: 600 } }, { status: 200, body: { access_token: 'b', expires_in: 600 } }];
    const tokens = make();
    await tokens.get();
    tokens.invalidate('old-one');
    assert.equal(await tokens.get(), 'a');
    tokens.invalidate('a');
    assert.equal(await tokens.get(), 'b');
  });

  it('expires_in が数字の文字でも使い回す', async () => {
    replies = [{ status: 200, body: { access_token: 'a', expires_in: '3599' } }];
    const tokens = make();
    await tokens.get();
    assert.equal(await tokens.get(), 'a');
    assert.equal(received.length, 1);
  });

  it('取り先が時間内に答えなければ TokenError。失敗のあとは次の get() で取り直す', async () => {
    replies = [{ status: 200, body: { access_token: 'late' }, delayMs: 300 }, { status: 200, body: { access_token: 'ok', expires_in: 600 } }];
    const tokens = make(undefined, { timeoutMs: 50 });
    await assert.rejects(tokens.get(), /時間内に答えませんでした/);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(await tokens.get(), 'ok');
  });
});

describe('秘密情報の読み方 (@secret.<key>)', () => {
  it('名前は大文字のスネーク', () => {
    assert.equal(secretEnvName('runnerClientSecret'), 'RUNNER_CLIENT_SECRET');
    assert.equal(secretEnvName('carrierApiKey'), 'CARRIER_API_KEY');
    assert.equal(secretEnvName('stripe-api-key'), 'STRIPE_API_KEY');
  });

  it('<KEY>_FILE を優先して中身を読み (末尾の改行を取る)、両方あれば 1 度だけ警告する。値はログに出さない', () => {
    const warns: string[] = [];
    const env = { RUNNER_CLIENT_SECRET_FILE: '/run/secrets/runner', RUNNER_CLIENT_SECRET: 'from-env' };
    const read = (p: string) => { assert.equal(p, '/run/secrets/runner'); return 'from-file\n'; };
    assert.equal(readSecret('RUNNER_CLIENT_SECRET', env, (m) => warns.push(m), read), 'from-file');
    assert.equal(readSecret('RUNNER_CLIENT_SECRET', env, (m) => warns.push(m), read), 'from-file');
    assert.equal(warns.length, 1);
    assert.ok(!warns[0].includes('from-env') && !warns[0].includes('from-file'));
  });

  it('<KEY>_FILE が無ければ <KEY>。どちらも無ければ undefined', () => {
    assert.equal(readSecret('CARRIER_API_KEY', { CARRIER_API_KEY: 'k' }), 'k');
    assert.equal(readSecret('CARRIER_API_KEY', {}), undefined);
  });
});
