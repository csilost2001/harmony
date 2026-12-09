// 生成したクライアントを、偽のキャリア API (この試験の中で立てる HTTP サーバ) に向けて、結果の分かれを確かめる (#1630)。
// 流し方: npx tsx --test ai-skills/generate-code/golden-examples/retail-external-nestjs/test/carrier-api.client.test.ts
import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { CarrierApiClient } from '../src/external/carrier-api.client';

type Reply = { status: number; body?: unknown; delayMs?: number };
let replies: Reply[] = [];
let received: Array<{ method?: string; url?: string; headers: http.IncomingHttpHeaders; body: string }> = [];
let server: http.Server;
let baseUrl = '';

before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      received.push({ method: req.method, url: req.url, headers: req.headers, body });
      const r = replies.shift() ?? { status: 500 };
      const send = () => {
        if (res.destroyed) return;
        res.writeHead(r.status, { 'content-type': 'application/json' });
        res.end(r.body === undefined ? '' : JSON.stringify(r.body));
      };
      if (r.delayMs) setTimeout(send, r.delayMs); else send();
    });
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((ok) => { server.closeAllConnections(); server.close(() => ok()); }));
beforeEach(() => { replies = []; received = []; });

const ORDER = { carrierId: 'yamato', orderNumber: 'ORD-2026-000001', shippingAddress: '東京都新宿区新宿 1-2-3', preferredDate: undefined, timeSlot: 'morning' };
const client = (o: { timeoutMs?: number; breakerTimeoutMs?: number } = {}) =>
  new CarrierApiClient({ baseUrl, apiKey: 'test-key', timeoutMs: o.timeoutMs ?? 500, initialDelayMs: 10, breakerTimeoutMs: o.breakerTimeoutMs });

describe('配送指示 (step-05) の結果の分かれ', () => {
  it('成功: 201 なら success。応答の本体が入り、鍵と冪等キーのヘッダーが付き、省いた項目は送らない', async () => {
    replies = [{ status: 201, body: { trackingNumber: 'T-123', estimatedDelivery: '2026-12-12' } }];
    const r = await client().dispatchShipment(ORDER, ORDER.orderNumber);
    assert.deepEqual(r, { kind: 'success', status: 201, body: { trackingNumber: 'T-123', estimatedDelivery: '2026-12-12' } });
    assert.equal(received.length, 1);
    assert.equal(received[0].method, 'POST');
    assert.equal(received[0].url, '/v1/shipments');
    assert.equal(received[0].headers['x-carrier-api-key'], 'test-key');
    assert.equal(received[0].headers['idempotency-key'], 'ORD-2026-000001');
    const sent = JSON.parse(received[0].body);
    assert.equal('preferredDate' in sent, false); // undefined は送らない (runtime-conventions §2.3)
    assert.equal(sent.timeSlot, 'morning');
  });

  it('成功の判定に合わない 2xx (200) は failure (criteria)。再試行しない', async () => {
    replies = [{ status: 200, body: { trackingNumber: 'T-1' } }];
    const r = await client().dispatchShipment(ORDER, ORDER.orderNumber);
    assert.equal(r.kind, 'failure');
    assert.equal(r.kind === 'failure' && r.reason, 'criteria');
    assert.equal(received.length, 1);
  });

  it('4xx は failure (status)。再試行しない', async () => {
    replies = [{ status: 400, body: { message: 'bad address' } }];
    const r = await client().dispatchShipment(ORDER, ORDER.orderNumber);
    assert.deepEqual(r, { kind: 'failure', reason: 'status', status: 400, body: { message: 'bad address' } });
    assert.equal(received.length, 1);
  });

  it('5xx のあと成功: 再試行 (目録の maxAttempts 2) で success', async () => {
    replies = [{ status: 503 }, { status: 201, body: { trackingNumber: 'T-9' } }];
    const r = await client().dispatchShipment(ORDER, ORDER.orderNumber);
    assert.equal(r.kind, 'success');
    assert.equal(received.length, 2);
    assert.equal(received[1].headers['idempotency-key'], 'ORD-2026-000001'); // 同じ冪等キーで出し直す
  });

  it('5xx が続くと、2 回で failure (status)', async () => {
    replies = [{ status: 502 }, { status: 502 }];
    const r = await client().dispatchShipment(ORDER, ORDER.orderNumber);
    assert.equal(r.kind === 'failure' && r.status, 502);
    assert.equal(received.length, 2);
  });

  it('冪等キーが無い POST は、5xx でも再試行しない (同じ依頼を 2 度出さない)', async () => {
    replies = [{ status: 503 }, { status: 201, body: { trackingNumber: 'T-2' } }];
    const r = await client().dispatchShipment(ORDER, '');
    assert.equal(r.kind, 'failure');
    assert.equal(received.length, 1);
  });

  it('時間切れ: 応答が timeoutMs より遅いと timeout (再試行も時間切れ)', async () => {
    replies = [{ status: 201, body: {}, delayMs: 400 }, { status: 201, body: {}, delayMs: 400 }];
    const r = await client({ timeoutMs: 100 }).dispatchShipment(ORDER, ORDER.orderNumber);
    assert.deepEqual(r, { kind: 'timeout', timeoutMs: 100 });
    assert.equal(received.length, 2);
  });

  it('つながらない相手は failure (network)', async () => {
    const dead = new CarrierApiClient({ baseUrl: 'http://127.0.0.1:1', apiKey: 'k', timeoutMs: 500, initialDelayMs: 1 });
    const r = await dead.dispatchShipment(ORDER, ORDER.orderNumber);
    assert.equal(r.kind === 'failure' && r.reason, 'network');
  });
});

describe('回路の遮断 (step-05 の circuitBreaker: 5 回続けて失敗で開く)', () => {
  it('5 回続けて 5xx で開き、開いている間は呼ばずに failure (circuitOpen)。timeout が過ぎると 1 回だけ試し、成功で閉じる', async () => {
    const c = client({ breakerTimeoutMs: 200 });
    replies = Array.from({ length: 6 }, () => ({ status: 500 }));
    // 冪等キーなし = 1 回の呼び出しで 1 回だけ送る
    for (let i = 0; i < 5; i++) await c.dispatchShipment(ORDER, '');
    assert.equal(c.circuitState, 'open');
    const before = received.length;
    const blocked = await c.dispatchShipment(ORDER, '');
    assert.equal(blocked.kind === 'failure' && blocked.reason, 'circuitOpen');
    assert.equal(received.length, before); // 相手に送っていない

    await new Promise((r) => setTimeout(r, 250));
    assert.equal(c.circuitState, 'halfOpen');
    replies = [{ status: 201, body: { trackingNumber: 'T-ok' } }];
    const ok = await c.dispatchShipment(ORDER, '');
    assert.equal(ok.kind, 'success');
    assert.equal(c.circuitState, 'closed');
  });

  it('4xx は回路の遮断に数えない (相手は答えている)', async () => {
    const c = client();
    replies = Array.from({ length: 6 }, () => ({ status: 404 }));
    for (let i = 0; i < 6; i++) await c.dispatchShipment(ORDER, '');
    assert.equal(c.circuitState, 'closed');
  });
});
