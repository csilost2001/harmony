// 流れを受ける土台 (sse-stream.ts) を、偽の SSE の相手 (この試験の中で立てる HTTP サーバ) に向けて確かめる (#1632)。
// 流し方: リポジトリの根で npx tsx --test ai-skills/generate-code/golden-examples/retail-runtime-nestjs/src/jobs/sse-stream.test.ts
// (ほかの *.spec.ts は jest + NestJS の依存が要る。これは依存なしで流せる)
import { afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SseStream, parseSseBlock, type SseEvent } from './sse-stream';

type Conn = { lastEventId?: string; res: http.ServerResponse };
let server: http.Server | null = null;
let stream: SseStream | null = null;
afterEach(async () => {
  await stream?.stop();
  stream = null;
  if (server) { server.closeAllConnections(); await new Promise<void>((ok) => server!.close(() => ok())); server = null; }
});

/** 偽の相手。つながるたびに onConnect が呼ばれる (何本目か・Last-Event-ID) */
async function fakeServer(onConnect: (n: number, c: Conn) => void, status = 200): Promise<string> {
  let n = 0;
  server = http.createServer((req, res) => {
    n += 1;
    if (status !== 200 && n === 1) { res.writeHead(status); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
    onConnect(n, { lastEventId: req.headers['last-event-id'] as string | undefined, res });
  });
  await new Promise<void>((ok) => server!.listen(0, '127.0.0.1', ok));
  return `http://127.0.0.1:${(server!.address() as AddressInfo).port}/v1/events/stream`;
}
const until = async (cond: () => boolean, ms = 2000) => {
  const end = Date.now() + ms;
  while (!cond()) { if (Date.now() > end) throw new Error('時間切れ'); await new Promise((r) => setTimeout(r, 10)); }
};

describe('SSE のかたまりを読む', () => {
  it('event・data (複数行)・id・retry・コメント', () => {
    assert.deepEqual(parseSseBlock('event: task.completed\ndata: {"id":1}\nid: 7'), { event: 'task.completed', data: '{"id":1}', id: '7' });
    assert.deepEqual(parseSseBlock('data: a\ndata: b'), { event: 'message', data: 'a\nb' });
    assert.deepEqual(parseSseBlock('retry: 500\ndata: x'), { event: 'message', data: 'x', retry: 500 });
    assert.equal(parseSseBlock(': keep-alive'), null);
  });
});

describe('流れを受ける (schedule.kind = stream)', () => {
  it('名前ごとの受け手に振り分け、無い名前は既定の受け手。届いた順に 1 つずつ', async () => {
    const url = await fakeServer((_, c) => {
      c.res.write(': hello\n\n');
      c.res.write('event: task.completed\ndata: {"taskId":1}\nid: 1\n\n');
      c.res.write('event: task.failed\ndata: {"taskId":2}\nid: 2\n\n');
      c.res.write('event: task.completed\ndata: {"taskId":3}\nid: 3\n\n');
    });
    const log: string[] = [];
    let busy = false;
    const handle = (name: string) => async (e: SseEvent) => {
      assert.equal(busy, false, '前の出来事の処理中に次が渡された');
      busy = true;
      await new Promise((r) => setTimeout(r, 20));
      log.push(`${name}:${JSON.parse(e.data).taskId}`);
      busy = false;
    };
    stream = new SseStream({ url, handlers: { 'task.completed': handle('completed') }, fallback: handle('fallback') });
    stream.start();
    await until(() => log.length === 3);
    assert.deepEqual(log, ['completed:1', 'fallback:2', 'completed:3']);
  });

  it('相手が閉じたら、間隔を置いてつなぎ直し、最後に受けた id を Last-Event-ID で送る', async () => {
    const seen: Array<string | undefined> = [];
    const url = await fakeServer((n, c) => {
      seen.push(c.lastEventId);
      if (n === 1) { c.res.write('event: a\ndata: 1\nid: 41\n\n'); c.res.end(); }
      else c.res.write('event: a\ndata: 2\nid: 42\n\n');
    });
    const got: string[] = [];
    const states: string[] = [];
    stream = new SseStream({ url, handlers: { a: async (e) => { got.push(e.data); } }, fallback: async () => {}, onState: (s) => states.push(s), initialDelayMs: 30 });
    stream.start();
    await until(() => got.length === 2);
    assert.deepEqual(seen, [undefined, '41']);
    assert.deepEqual(states.slice(0, 3), ['connected', 'disconnected', 'connected']);
  });

  it('2xx 以外の応答のときも、つなぎ直す', async () => {
    const url = await fakeServer((_, c) => c.res.write('data: ok\n\n'), 503);
    const got: string[] = [];
    const reasons: Array<string | undefined> = [];
    stream = new SseStream({ url, handlers: {}, fallback: async (e) => { got.push(e.data); }, onState: (s, d) => { if (s === 'disconnected') reasons.push(d); }, initialDelayMs: 20 });
    stream.start();
    await until(() => got.length === 1);
    assert.equal(reasons[0], 'status 503');
  });

  it('受け手が失敗しても、流れは止めずに次の出来事を渡す', async () => {
    const url = await fakeServer((_, c) => { c.res.write('event: a\ndata: 1\n\n'); c.res.write('event: a\ndata: 2\n\n'); });
    const got: string[] = [];
    const errors: string[] = [];
    stream = new SseStream({
      url,
      handlers: { a: async (e) => { if (e.data === '1') throw new Error('だめ'); got.push(e.data); } },
      fallback: async () => {},
      onHandlerError: (e, err) => errors.push(`${e.data}:${(err as Error).message}`),
    });
    stream.start();
    await until(() => got.length === 1);
    assert.deepEqual(errors, ['1:だめ']);
    assert.deepEqual(got, ['2']);
  });

  it('stop() で切れ、つなぎ直さない', async () => {
    let conns = 0;
    const url = await fakeServer(() => { conns += 1; });
    stream = new SseStream({ url, handlers: {}, fallback: async () => {}, initialDelayMs: 10 });
    stream.start();
    await until(() => conns === 1);
    await stream.stop();
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(conns, 1);
  });
});
