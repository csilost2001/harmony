// 応答の伏せ字の土台 (redact.ts) と、呼び出しの土台に redact を渡したとき (#1653)。
// 流し方: npx tsx --test ai-skills/generate-code/golden-examples/retail-external-nestjs/test/redact.test.ts
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { makeRedactor, makeStreamLineRedactor, SECRET_LIKE_PATTERNS, type ResponseRedaction } from '../src/external/redact';
import { callExternal } from '../src/external/external-call';
// 意味の正本 (Harmony の shared)。土台が正本とずれていないかを、同じ入力で比べる
import { applyResponseRedaction, redactStreamLine, SECRET_LIKE_PATTERNS as SHARED_PATTERNS } from '../../../../../shared/src/responseRedaction';

const screen = { screen: ['$ ls', 'export API_TOKEN=abc', 'id ata_123 end\r', 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdo', 'commit 3f786850e387550fdab836ed7e6dc881de23001b', '\x1b[31mto\x1b[0mken=1', '\x1b]8;;https://x/\x1b\\link\x1b]8;;\x1b\\', 'ok'].join('\n'), cols: 80, items: [{ text: 'password: x' }, { text: 'fine' }] };
const decls: ResponseRedaction[] = [
  { preset: 'secretLike' },
  { preset: 'secretLike', fields: ['screen'] },
  { patterns: ['ata_\\w+'], scope: 'match', replacement: '***' },
  { patterns: ['PASSWORD'], ignoreCase: false, fields: ['items.text'] },
  { patterns: ['password'], fields: ['items.text', 'nothing.here'] },
  { preset: 'secretLike', patterns: ['ata_', 'atd_'], fields: ['screen'], terminal: true },
  { preset: 'secretLike', scope: 'match', terminal: true },
];

describe('redact.ts は正本 (shared の applyResponseRedaction) と同じ結果', () => {
  it('決まった型の組が同じ', () => assert.deepEqual([...SECRET_LIKE_PATTERNS], [...SHARED_PATTERNS]));
  for (const d of decls) {
    it(JSON.stringify(d), () => {
      assert.deepEqual(makeRedactor(d)(screen), applyResponseRedaction(screen, d));
      assert.deepEqual(makeRedactor(d)(screen.screen), applyResponseRedaction(screen.screen, d));
      assert.equal(makeStreamLineRedactor(d)(JSON.stringify(screen)), redactStreamLine(JSON.stringify(screen), d));
      assert.equal(makeStreamLineRedactor(d)('plain token line'), redactStreamLine('plain token line', d));
    });
  }
});

describe('呼び出しの土台に redact を渡す', () => {
  let server: http.Server;
  let base = '';
  before(async () => {
    server = http.createServer((req, res) => {
      res.writeHead(req.url === '/bad' ? 500 : 200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ screen: 'hello\ntoken=abc', status: 'ok' }));
    });
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(() => new Promise<void>((ok) => { server.closeAllConnections(); server.close(() => ok()); }));

  it('成功の判定の前に伏せ、結果の body は伏せたもの。失敗の body も伏せる', async () => {
    const redact = makeRedactor({ preset: 'secretLike', fields: ['screen'] });
    let seen: unknown;
    const ok = await callExternal({ method: 'POST', url: `${base}/ok`, timeoutMs: 500, redact, isSuccess: (s, b) => { seen = b; return s === 200; } });
    assert.equal(ok.kind, 'success');
    assert.deepEqual(ok.kind === 'success' && ok.body, { screen: 'hello\n[伏せた]', status: 'ok' });
    assert.deepEqual(seen, { screen: 'hello\n[伏せた]', status: 'ok' });
    const bad = await callExternal({ method: 'POST', url: `${base}/bad`, timeoutMs: 500, redact });
    assert.deepEqual(bad.kind === 'failure' && bad.body, { screen: 'hello\n[伏せた]', status: 'ok' });
  });
});
