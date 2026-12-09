// 鍵を取ってから呼ぶ (client credentials) の部品を、呼び出しの土台 (external-call.ts) につないで確かめる (#1631)。
// 偽の鍵の取り先と、偽の相手 (API) の 2 つの HTTP サーバを、この試験の中で立てる。
// 流し方: npx tsx --test ai-skills/generate-code/golden-examples/retail-external-nestjs/test/client-credentials.call.test.ts
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { ClientCredentialsTokens } from '../src/external/client-credentials';
import { CircuitBreaker, callExternal, joinUrl, type CallSpec } from '../src/external/external-call';

let tokenReplies: Array<{ status: number; body?: unknown }> = [];
let apiReplies: Array<{ status: number; body?: unknown }> = [];
let tokenHits = 0;
let apiAuth: Array<string | undefined> = [];
const servers: http.Server[] = [];
let tokenUrl = '';
let apiBase = '';
const listen = async (handler: http.RequestListener) => {
  const s = http.createServer(handler);
  servers.push(s);
  await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
};
const reply = (res: http.ServerResponse, r: { status: number; body?: unknown } | undefined) => {
  const x = r ?? { status: 500 };
  res.writeHead(x.status, { 'content-type': 'application/json' });
  res.end(x.body === undefined ? '' : JSON.stringify(x.body));
};
before(async () => {
  tokenUrl = `${await listen((req, res) => { req.resume(); req.on('end', () => { tokenHits += 1; reply(res, tokenReplies.shift()); }); })}/oauth2/token`;
  apiBase = await listen((req, res) => { req.resume(); req.on('end', () => {
    apiAuth.push(req.headers.authorization);
    // 決まった返事が無ければ、古い鍵 t1 は 401・ほかは 200 (並んだ呼び出しの試験)
    reply(res, apiReplies.shift() ?? (req.headers.authorization === 'Bearer t1' ? { status: 401 } : { status: 200, body: {} }));
  }); });
});
after(() => Promise.all(servers.map((s) => new Promise<void>((ok) => { s.closeAllConnections(); s.close(() => ok()); }))));
beforeEach(() => { tokenReplies = []; apiReplies = []; tokenHits = 0; apiAuth = []; });

/** 生成したクライアントが組み立てる呼び出し (EXTERNAL_SYSTEM.md の「鍵を取ってから呼ぶ」) */
const spec = (tokens: ClientCredentialsTokens, extra: Partial<CallSpec> = {}): CallSpec => ({
  method: 'POST',
  url: joinUrl(apiBase, '/v1/runs'),
  body: { card: 1 },
  timeoutMs: 500,
  auth: { headers: async () => ({ authorization: `Bearer ${await tokens.get()}` }), onUnauthorized: (sent) => tokens.invalidate(sent.authorization?.replace(/^Bearer /, '')) },
  ...extra,
});
const tokens = () => new ClientCredentialsTokens({ tokenUrl, clientId: 'harbor', clientSecret: 's' });

describe('鍵を取ってから呼ぶ (client credentials) × 呼び出しの土台', () => {
  it('鍵を取って Authorization: Bearer で呼ぶ。2 回目は鍵を使い回す', async () => {
    tokenReplies = [{ status: 200, body: { access_token: 't1', token_type: 'Bearer', expires_in: 600 } }];
    apiReplies = [{ status: 200, body: { ok: 1 } }, { status: 200, body: { ok: 2 } }];
    const t = tokens();
    assert.equal((await callExternal(spec(t))).kind, 'success');
    assert.equal((await callExternal(spec(t))).kind, 'success');
    assert.deepEqual(apiAuth, ['Bearer t1', 'Bearer t1']);
    assert.equal(tokenHits, 1);
  });

  it('相手が 401 なら、鍵を捨てて 1 度だけ取り直して呼び直す (再試行の回数には数えない)', async () => {
    tokenReplies = [{ status: 200, body: { access_token: 'old', expires_in: 600 } }, { status: 200, body: { access_token: 'new', expires_in: 600 } }];
    apiReplies = [{ status: 401 }, { status: 200, body: { ok: 1 } }];
    const r = await callExternal(spec(tokens(), { retry: { maxAttempts: 1 } }));
    assert.equal(r.kind, 'success');
    assert.deepEqual(apiAuth, ['Bearer old', 'Bearer new']);
  });

  it('古い鍵で並んだ呼び出しが次々 401 でも、取り直しは 1 回だけ (新しい鍵を捨てない)', async () => {
    tokenReplies = [{ status: 200, body: { access_token: 't1', expires_in: 600 } }, ...Array.from({ length: 10 }, (_, i) => ({ status: 200, body: { access_token: `t${i + 2}`, expires_in: 600 } }))];
    const t = tokens();
    await t.get(); // t1 を持たせる
    // t1 は 401、それ以外は 200 を返す相手
    apiReplies = [];
    const results = await Promise.all(Array.from({ length: 10 }, () => callExternal(spec(t, {
      auth: {
        headers: async () => ({ authorization: `Bearer ${await t.get()}` }),
        onUnauthorized: (sent) => t.invalidate(sent.authorization?.replace(/^Bearer /, '')),
      },
    }))));
    assert.equal(results.filter((r) => r.kind === 'success').length, 10);
    assert.equal(tokenHits, 2); // 最初の t1 と、取り直しの 1 回
  });

  it('取り直しても 401 なら、それ以上は繰り返さず failure (status 401)。回路の遮断には数えない', async () => {
    tokenReplies = [{ status: 200, body: { access_token: 'a', expires_in: 600 } }, { status: 200, body: { access_token: 'b', expires_in: 600 } }];
    apiReplies = [{ status: 401 }, { status: 401 }];
    const breaker = new CircuitBreaker({ failureThreshold: 1, timeout: 10_000 });
    const r = await callExternal(spec(tokens()), breaker);
    assert.equal(r.kind === 'failure' && r.status, 401);
    assert.equal(apiAuth.length, 2);
    assert.equal(breaker.state, 'closed');
  });

  it('鍵を取れなければ、相手を呼ばずに failure (auth)。鍵の取り先の本文は載せない。遮断にも数えない', async () => {
    tokenReplies = [{ status: 401, body: { error: 'invalid_client', echo: 's' } }];
    const breaker = new CircuitBreaker({ failureThreshold: 1, timeout: 10_000 });
    const r = await callExternal(spec(tokens(), { retry: { maxAttempts: 3 }, idempotencyKey: 'k' }), breaker);
    assert.equal(r.kind === 'failure' && r.reason, 'auth');
    assert.ok(r.kind === 'failure' && !String(r.error).includes('invalid_client'));
    assert.equal(apiAuth.length, 0);
    assert.equal(tokenHits, 1);
    assert.equal(breaker.state, 'closed');
  });
});
