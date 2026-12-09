// 呼び出しの土台 (external-call.ts) を、偽の相手に向けて直接確かめる (#1630)。クライアントを通した試験は carrier-api.client.test.ts。
// 流し方: npx tsx --test ai-skills/generate-code/golden-examples/retail-external-nestjs/test/external-call.test.ts
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { CircuitBreaker, callExternal, formEncode, joinUrl } from '../src/external/external-call';

type Reply = { status: number; body?: unknown; delayMs?: number; headers?: Record<string, string> };
let replies: Reply[] = [];
let received: Array<{ method?: string; url?: string; headers: http.IncomingHttpHeaders; body: string; at: number }> = [];
let server: http.Server;
let base = '';
before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ method: req.method, url: req.url, headers: req.headers, body, at: Date.now() });
      const r = replies.shift() ?? { status: 500 };
      const send = () => { if (res.destroyed) return; res.writeHead(r.status, { 'content-type': 'application/json', ...r.headers }); res.end(r.body === undefined ? '' : JSON.stringify(r.body)); };
      if (r.delayMs) setTimeout(send, r.delayMs); else send();
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((ok) => { server.closeAllConnections(); server.close(() => ok()); }));
beforeEach(() => { replies = []; received = []; });

describe('送る中身', () => {
  it('Date は日付の文字のまま送る ({} にしない)。undefined は送らず null は送る', async () => {
    replies = [{ status: 200, body: {} }];
    await callExternal({ method: 'POST', url: `${base}/x`, body: { at: new Date('2026-12-12T00:00:00Z'), a: undefined, b: null, nested: { c: undefined, d: 1 } }, timeoutMs: 500 });
    assert.deepEqual(JSON.parse(received[0].body), { at: '2026-12-12T00:00:00.000Z', b: null, nested: { d: 1 } });
  });

  it('Content-Type が form なら (大文字・小文字を問わず)、§2.2 の形で送り、ヘッダーは 1 つだけ', async () => {
    replies = [{ status: 200, body: {} }];
    await callExternal({ method: 'POST', url: `${base}/x`, headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: { amount: 100, metadata: { customer_id: 42 }, items: [1, 2], skip: undefined }, timeoutMs: 500 });
    assert.equal(received[0].headers['content-type'], 'application/x-www-form-urlencoded');
    assert.equal(decodeURIComponent(received[0].body), 'amount=100&metadata[customer_id]=42&items[]=1&items[]=2');
  });

  it('formEncode と joinUrl', () => {
    assert.equal(decodeURIComponent(formEncode({ a: { b: { c: 1 } }, n: null })), 'a[b][c]=1&n=');
    assert.equal(joinUrl('https://api.example.com/v3', '/mail/send'), 'https://api.example.com/v3/mail/send');
    assert.equal(joinUrl('https://api.example.com/v3/', 'mail/send'), 'https://api.example.com/v3/mail/send');
  });

  it('転送 (3xx) は追わずに failure (status)', async () => {
    replies = [{ status: 302, headers: { location: 'http://127.0.0.1:1/elsewhere' } }];
    const r = await callExternal({ method: 'POST', url: `${base}/x`, headers: { 'X-Api-Key': 'k' }, body: {}, timeoutMs: 500 });
    assert.equal(r.kind === 'failure' && r.status, 302);
    assert.equal(received.length, 1);
  });
});

describe('再試行', () => {
  it('exponential は 1 倍・2 倍…と待つ', async () => {
    replies = [{ status: 503 }, { status: 503 }, { status: 200, body: {} }];
    const r = await callExternal({ method: 'GET', url: `${base}/x`, timeoutMs: 500, retry: { maxAttempts: 3, backoff: 'exponential', initialDelayMs: 40 } });
    assert.equal(r.kind, 'success');
    const gaps = [received[1].at - received[0].at, received[2].at - received[1].at];
    assert.ok(gaps[0] >= 35 && gaps[0] < 75, `1 回目の待ち ${gaps[0]}`);
    assert.ok(gaps[1] >= 75, `2 回目の待ち ${gaps[1]}`);
  });

  it('GET・PUT は冪等キーが無くても再試行する (POST・PATCH だけが冪等キーを要る)', async () => {
    replies = [{ status: 503 }, { status: 200, body: {} }];
    assert.equal((await callExternal({ method: 'GET', url: `${base}/x`, timeoutMs: 500, retry: { maxAttempts: 2 } })).kind, 'success');
    replies = [{ status: 503 }, { status: 200, body: {} }];
    assert.equal((await callExternal({ method: 'PUT', url: `${base}/x`, body: {}, timeoutMs: 500, retry: { maxAttempts: 2 } })).kind, 'success');
    replies = [{ status: 503 }, { status: 200, body: {} }];
    assert.equal((await callExternal({ method: 'PATCH', url: `${base}/x`, body: {}, timeoutMs: 500, retry: { maxAttempts: 2 } })).kind, 'failure');
  });
});

describe('回路の遮断', () => {
  it('再試行の途中で回路が開いたら、前の回の結果 (timeout) をそのまま返す (circuitOpen にしない)', async () => {
    replies = [{ status: 200, body: {}, delayMs: 200 }, { status: 200, body: {} }];
    const breaker = new CircuitBreaker({ failureThreshold: 1, timeout: 10_000 });
    const r = await callExternal({ method: 'GET', url: `${base}/x`, timeoutMs: 50, retry: { maxAttempts: 2 } }, breaker);
    assert.deepEqual(r, { kind: 'timeout', timeoutMs: 50 });
    assert.equal(received.length, 1);
  });

  it('半開きで失敗したら、また開く。halfOpenMaxCalls 0 は 1 として扱う (二度と閉じない、にしない)', async () => {
    let t = 0;
    const b = new CircuitBreaker({ failureThreshold: 1, timeout: 100, halfOpenMaxCalls: 0 }, () => t);
    b.failure();
    assert.equal(b.allow(), false);
    t = 100;
    assert.equal(b.allow(), true); // 半開きで 1 回
    assert.equal(b.allow(), false); // それ以上は通さない
    b.failure();
    assert.equal(b.state, 'open');
    t = 150;
    assert.equal(b.allow(), false);
    t = 200;
    assert.equal(b.allow(), true);
    b.success();
    assert.equal(b.state, 'closed');
  });
});
